/**
 * 换装系统数据层测试
 *
 * 覆盖：槽位/层序、互斥规则、身份锁定、非法输入、AI 提案诚实性、
 *       持久化往返、脏文件降级、衣柜资源真实存在。
 *
 * 这些是「语言状态 ≠ 程序状态」这条铁律的守门人：
 * 只要有人以后把换装改成「模型说换了就算换了」，这里会红。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Wardrobe, CATALOG, PRESETS, SLOTS, SLOT_IDS, validate } = require('../src/wardrobe');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}
const _tmpDirs = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-test-'));
  _tmpDirs.push(d);
  return d;
};
// [实测] D-8a 收尾实测：本文件 12 处 tmp() 调用、**0 处清理** ⇒ 单次跑净留 12 个 %TEMP% 沙盒（10-01 起累积 2984 个）。
// 与 brain/config 同样改为「工厂登记 + 退出时统一清」，本文件以 process.exit() 收尾，故用 exit 钩子。
process.on('exit', () => {
  for (const d of _tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
});

/* ---------- 结构与资源 ---------- */
check('9 个槽位齐备',
  SLOT_IDS.length === 9 &&
  ['hair', 'hairAccessory', 'top', 'bottom', 'dress', 'socks', 'shoes', 'outerwear', 'accessory']
    .every(s => SLOT_IDS.includes(s)));

check('每个槽位都有中文名（面板要用）', SLOTS.every(s => !!s.name));

check('衣柜里每个 file 在磁盘上真实存在',
  Object.entries(CATALOG).every(([, it]) =>
    fs.existsSync(path.join(__dirname, '..', 'assets', 'character', it.file))),
  Object.entries(CATALOG).filter(([, it]) =>
    !fs.existsSync(path.join(__dirname, '..', 'assets', 'character', it.file)))
    .map(([k]) => k).join(','));

check('衣柜条目的 slot 都是合法槽位',
  Object.values(CATALOG).every(it => SLOT_IDS.includes(it.slot)));

check('预设引用的 itemId 都在衣柜里',
  Object.values(PRESETS).every(p =>
    Object.entries(p.equip).every(([s, v]) =>
      v === null || (CATALOG[v] && CATALOG[v].slot === s))));

/* ---------- 默认状态 ---------- */
let dir = tmp();
let w = new Wardrobe(dir);
check('初始为默认套装', w.preset === 'default');
check('equip getter 返回对象而非函数（曾被子类方法同名覆盖）',
  typeof w.equip === 'object' && w.equip !== null);
check('默认套装 7 层可见（项圈为非默认可选件）', w.layers().length === 7, 'layers=' + w.layers().length);
check('layers 按 z 升序（叠放顺序稳定）',
  w.layers().every((l, i, a) => i === 0 || a[i - 1].z <= l.z));
check('袜子在鞋子之下、外套在衣物之上',
  w.layers().findIndex(l => l.slot === 'socks') < w.layers().findIndex(l => l.slot === 'shoes')
  && w.layers().findIndex(l => l.slot === 'outerwear') > w.layers().findIndex(l => l.slot === 'top'));

/* ---------- 互斥：dress vs top/bottom ---------- */
check('validate 拒绝 dress+top',
  validate({ ...w.equip, dress: 'gothic_black_01', top: 'gray_tee_01' }) !== null);
check('validate 接受 dress 单独穿',
  validate({ ...w.equip, dress: 'gothic_black_01', top: null, bottom: null }) === null);

const r1 = w.setEquip('dress', 'gothic_black_01');
check('已有 top 时直接穿连衣裙被拒', r1.ok === false && !!r1.error, r1.error);
check('被拒后状态一字未动', w.equip.top === 'lace_corset_01' && w.equip.dress === null);

w.setEquip('top', null);
w.setEquip('bottom', null);
const r2 = w.setEquip('dress', 'gothic_black_01');
check('清空上下装后能穿连衣裙', r2.ok === true, r2.error);
check('穿着连衣裙时再穿上装被拒', w.setEquip('top', 'gray_tee_01').ok === false);
check('正确解法：先脱连衣裙再穿上装',
  w.setEquip('dress', null).ok === true && w.setEquip('top', 'gray_tee_01').ok === true);

/* ---------- 发型脱下与外饰摘除 ---------- */
check('发型支持自由脱下（解除锁定）', (() => {
  const r = w.setEquip('hair', null);
  const ok = r.ok === true && w.equip.hair === null;
  w.setEquip('hair', 'silver_wavy_01');
  return ok;
})());
check('蝴蝶结可以作为外饰摘下', w.setEquip('hairAccessory', null).ok === true);
check('摘下发饰不影响核心发型', w.equip.hair === 'silver_wavy_01' && w.equip.hairAccessory === null);
check('off_hairAccessory 提案与面板脱下走同一执行路径', (() => {
  w.setEquip('hairAccessory', 'black_bow_01');
  const r = w.applyProposal('off_hairAccessory');
  return r.ok === true && w.equip.hairAccessory === null;
})());
check('off_hair 提案支持脱下发型', (() => {
  w.setEquip('hair', 'silver_wavy_01');
  const r = w.applyProposal('off_hair');
  const ok = r.ok === true && w.equip.hair === null;
  w.setEquip('hair', 'silver_wavy_01');
  return ok;
})());
check('提案脱下未知槽位如实返回没有该槽位',
  w.applyProposal('off_nonsense').ok === false && /没有这个槽位/.test(w.applyProposal('off_nonsense').error));
check('普通衣服可以脱空', w.setEquip('outerwear', null).ok === true && w.equip.outerwear === null);

/* ---------- 非法输入 ---------- */
check('未知 itemId 被拒', w.setEquip('top', 'nope_99').ok === false);
check('跨槽位被拒（鞋穿不到上装）', w.setEquip('shoes', 'gray_tee_01').ok === false);
check('未知槽位被拒', w.setEquip('nonsense', 'gray_tee_01').ok === false);
check('重复装备返回 changed=false 且不写盘',
  w.setEquip('shoes', 'black_boots_01').changed === false);

/* ---------- 预设切换：曾卡死的回归 ---------- */
dir = tmp();
w = new Wardrobe(dir);
check('默认 -> 休闲', w.applyPreset('casual').ok === true);
const g = w.applyPreset('gothic');
check('休闲 -> 哥特不卡死（校验最终态而非中间态）', g.ok === true, g.error);
check('哥特态数据真实', w.equip.dress === 'gothic_black_01' && w.equip.top === null && w.equip.bottom === null);
check('未知预设被拒', w.applyPreset('nope').ok === false);
check('哥特 -> 默认 可回', w.applyPreset('default').ok === true && w.equip.top === 'lace_corset_01');
check('重复应用同一预设 changed=false（不白刷屏幕、不多写盘）',
  w.applyPreset('default').changed === false);
check('changed=false 时不写盘（哨兵法，不依赖 mtime 精度）', (() => {
  const p = path.join(dir, 'wardrobe.json');
  const real = fs.readFileSync(p, 'utf8');
  fs.writeFileSync(p, 'SENTINEL', 'utf8');
  w.applyPreset('default');                 // 无变化 → 不该覆盖文件
  const after = fs.readFileSync(p, 'utf8');
  fs.writeFileSync(p, real, 'utf8');        // 还原，别影响后面的往返测试
  return after === 'SENTINEL';
})());
check('自由组合后重打同一预设 changed=true（状态确有变化）', (() => {
  w.setEquip('shoes', 'white_sneakers_01');
  return w.applyPreset('default').changed === true;
})());

/* ---------- AI 提案：语言状态 ≠ 程序状态 ---------- */
dir = tmp();
w = new Wardrobe(dir);
check('提案预设生效', w.applyProposal('casual').ok === true && w.preset === 'casual');
// 选一件休闲套里确实没穿的单品（accessory 沿用默认，提案它不会改动状态）
check('提案单品生效并清掉预设标记',
  w.applyProposal('lace_corset_01').ok === true && w.preset === null
  && w.equip.top === 'lace_corset_01');
check('提案一件已经穿着的单品：无改动则预设标记也不动',
  w.applyProposal('lace_corset_01').changed === false && w.preset === null);
check('提案幻觉 id 如实失败', w.applyProposal('maid_dress_01').ok === false);
check('提案 null/对象/数字都不崩',
  w.applyProposal(null).ok === false && w.applyProposal({}).ok === false
  && w.applyProposal(123).ok === false);
check('提案带空格也能识别', w.applyProposal('  gothic  ').ok === true);
check('失败提案不改动任何状态', (() => {
  const snap = JSON.stringify(w.equip);
  w.applyProposal('ghost_item');
  return JSON.stringify(w.equip) === snap;
})());

/* ---------- 持久化往返 ---------- */
dir = tmp();
w = new Wardrobe(dir);
w.applyPreset('gothic');
const snap = JSON.stringify(w.equip);
const w2 = new Wardrobe(dir);
check('重启后 equip 逐字段一致', JSON.stringify(w2.equip) === snap);
check('重启后 preset 标记保留', w2.preset === 'gothic');

/* ---------- 脏文件降级 ---------- */
function reloadWith(json) {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'wardrobe.json'), json);
  return new Wardrobe(d);
}
check('坏 JSON 不崩，回退默认',
  reloadWith('{{{坏文件').preset === 'default');
check('空对象不崩，回退默认', reloadWith('{}').preset === 'default');
check('非法组合（dress+top）回退默认',
  reloadWith(JSON.stringify({ equip: { hair: 'silver_wavy_01', hairAccessory: 'black_bow_01', top: 'gray_tee_01', dress: 'gothic_black_01' } })).preset === 'default');
check('未知 id 被丢弃后用默认补齐',
  (() => {
    const x = reloadWith(JSON.stringify({ equip: { hair: 'not_exist', top: 'gray_tee_01' } }));
    return x.equip.hair === 'silver_wavy_01';
  })());
check('v1.0 choker 重新立项后，旧存档里的 choker_key_01 能原样读回（退役迁移已撤销）', (() => {
  const d = tmp(); fs.writeFileSync(path.join(d, 'wardrobe.json'), JSON.stringify({
    schemaVersion: 1, equip: { hair: 'silver_wavy_01', accessory: 'choker_key_01' }, preset: null }));
  const w2 = new Wardrobe(d);
  return w2.equip.accessory === 'choker_key_01' && CATALOG['choker_key_01'].slot === 'accessory';
})());

check('无发时穿着块如实写「无发／素体形态」而不是「没穿」', (() => {
  const d = tmp(); const w3 = new Wardrobe(d);
  w3.setEquip('hair', null);
  const t = w3.outfitText();
  return /发型：（无发／素体形态）/.test(t) && !/发型：（没穿）/.test(t);
})());
check('合法的自由组合能原样读回',
  (() => {
    const x = reloadWith(JSON.stringify({
      preset: null,
      equip: { hair: 'silver_wavy_01', hairAccessory: 'black_bow_01', top: 'gray_tee_01',
               bottom: 'sport_shorts_01', dress: null, socks: 'white_thighhigh_01',
               shoes: 'white_sneakers_01', outerwear: null, accessory: null }
    }));
    return x.equip.top === 'gray_tee_01' && x.preset === null;
  })());

/* ---------- 面板数据 ---------- */
dir = tmp();
w = new Wardrobe(dir);
const cat = w.catalog();
check('catalog 返回 9 槽位与 9 组条目',
  cat.slots.length === 9 && Object.keys(cat.items).length === 9);
check('catalog 带当前 equip 与预设名表',
  !!cat.equip && Object.keys(cat.presets).length === 7);
check('每个条目有 id/name/tags（UI 渲染依赖）',
  Object.values(cat.items).flat().every(i => i.id && i.name && Array.isArray(i.tags)));

/* ---------- 人格隔离：换装不许碰 persona ---------- */
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'wardrobe.js'), 'utf8');
check('wardrobe.js 不引用 persona（服装与人格物理隔离）',
  !/require\(.*persona/.test(src));
// 只看逻辑代码：剥离注释后检索，避免「解释为什么不碰」的说明文字误伤
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
check('wardrobe.js 逻辑代码里不含任何人格相关词',
  !/病娇|女仆|语气|人格|口癖|称呼|persona/i.test(code));

/* ---------- 主体特质偏好与自决 (v0.9.9) ---------- */
const { getSubjectPreferredPreset, evaluatePresetPreference } = require('../src/wardrobe');
check('高活力特质偏好休闲运动套装',
  getSubjectPreferredPreset({ vitality: 150, quiet_preference: -20 }).preset === 'casual');
check('高安静/哲学好奇特质偏好哥特风',
  getSubjectPreferredPreset({ quiet_preference: 180, philosophical_curiosity: 120 }).preset === 'gothic');
check('高依恋特质偏好默认外套温暖包裹',
  getSubjectPreferredPreset({ attachment_need: 160, vitality: -10 }).preset === 'default');
check('中立特质平稳回退至默认套装',
  getSubjectPreferredPreset({}).preset === 'default');
check('promptBlock(traits) 包含主体着装偏好与当下心境提示', (() => {
  const blk = w.promptBlock({ quiet_preference: 200, philosophical_curiosity: 100 });
  return blk.includes('【主体着装偏好与当下心境】') && blk.includes('哥特风') && blk.includes('[wear:gothic]');
})());
check('promptBlock(null) 保持经典向下兼容', (() => {
  const blk = w.promptBlock();
  return !blk.includes('【主体着装偏好与当下心境】') && blk.includes('【当前穿着】');
})());

/* ---------- v3.1/P1-② WIP 套装收敛与解锁回归 ---------- *
 *
 * 背景：早期 `casual`/`gothic` 因 64×80 点阵未完成重做，经 `WIP_UNAVAILABLE_PRESETS`
 * 与前端 `(待制作)` 收敛提议入口。
 * P1-② 实装后：`gray_tee_01`、`sport_shorts_01`、`white_sneakers_01` 与
 * `gothic_black_01` 均已升级为 160×200 并通过漏边门禁，`WIP_UNAVAILABLE_PRESETS`
 * 现已清空解锁，同时保留 `isPresetProposable()` / `catalog().wipPresets` 机制
 * 供未来新预设扩展复用。
 */
{
  const { isPresetProposable, WIP_UNAVAILABLE_PRESETS } = require('../src/wardrobe');

  check('P1-② 解锁后 default / casual / gothic 均可主动提议',
    isPresetProposable('default') === true
    && isPresetProposable('casual') === true
    && isPresetProposable('gothic') === true);
  check('WIP 白名单已清空（P1-② 解锁后为 0 项）', WIP_UNAVAILABLE_PRESETS.size === 0);
  const catNow = w.catalog();
  check('catalog().wipPresets 暴露为空数组供前端单一事实源消费',
    Array.isArray(catNow.wipPresets) && catNow.wipPresets.length === 0);

  // 首选落在 gothic 上时，解锁后不应再追加「正在重做中」退路提醒
  const gothicBlk = w.promptBlock({ quiet_preference: 200, philosophical_curiosity: 100 });
  check('gothic 解锁后 prompt 不再追加「正在重做中 / 不适合主动提议」提醒',
    !gothicBlk.includes('正在重做中') && !gothicBlk.includes('不适合主动提议换上它'),
    gothicBlk.split('\n').slice(-1)[0] || '');
  const casualBlk = w.promptBlock({ vitality: 150, quiet_preference: -20 });
  check('casual 解锁后 prompt 推荐 [wear:casual] 且无「正在重做中」提醒',
    casualBlk.includes('[wear:casual]') && !casualBlk.includes('正在重做中'),
    casualBlk.split('\n').slice(-1)[0] || '');
  check('gothic 偏好块结构完整（保留着装偏好与 [wear:gothic]）',
    gothicBlk.includes('【主体着装偏好与当下心境】') && gothicBlk.includes('[wear:gothic]'));

  // 首选为 default 时，也不得无端出现 WIP 提醒
  const okBlk = w.promptBlock({ attachment_need: 160, vitality: -10 });
  check('首选 default 时不含任何 WIP 提醒',
    !okBlk.includes('正在重做中'), okBlk.split('\n').slice(-1)[0] || '');

  check('promptBlock(null) 也不含 WIP 提醒',
    !w.promptBlock().includes('正在重做中'));

  // 关键不变式：gothic 与 casual 两条提案通路均可用
  const applyG = w.applyProposal('gothic');
  const applyC = w.applyProposal('casual');
  check('数据层 applyProposal("gothic") 与 ("casual") 均正常生效',
    applyG && applyG.ok === true && applyC && applyC.ok === true);
  w.applyPreset('default'); // 复位，避免污染后续用例
  check('v1.0.4 promptBlock(traits) 包含审美自决与推迟换装授权提示',
    gothicBlk.includes('你拥有自己的审美与舒适偏好；在疲惫或心绪不合时，你有权温和表达异议或推迟换装。'));
}

/* ---------- P1-② 全衣柜 160×200 PNG 尺寸锁 ---------- */
(() => {
  function readPngSize(filePath) {
    const buf = fs.readFileSync(filePath);
    // PNG IHDR: bytes 16..19 width, 20..23 height (big-endian uint32)
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  const charRoot = path.join(__dirname, '..', 'assets', 'character');
  const files = new Set();
  for (const it of Object.values(CATALOG)) {
    if (it.file) files.add(it.file);
    if (it.frontFile) files.add(it.frontFile);
    if (it.backFile) files.add(it.backFile);
  }
  const badSizes = [];
  for (const rel of files) {
    const fp = path.join(charRoot, rel);
    if (!fs.existsSync(fp)) {
      badSizes.push(rel + ':missing');
      continue;
    }
    const sz = readPngSize(fp);
    if (sz.w !== 160 || sz.h !== 200) badSizes.push(`${rel}:${sz.w}x${sz.h}`);
  }
  check('Batch 4 CATALOG 全部 30 个衣柜 PNG 均存在且严格为 160×200',
    files.size === 30 && badSizes.length === 0,
    `files=${files.size} bad=${JSON.stringify(badSizes)}`);

  const w2 = new Wardrobe(tmp());
  w2.applyPreset('casual');
  const casualSrcs = w2.layers().map(l => l.src);
  const casualOk = casualSrcs.includes('assets/character/tops/gray_tee_01.png')
    && casualSrcs.includes('assets/character/bottoms/sport_shorts_01.png')
    && casualSrcs.includes('assets/character/shoes/white_sneakers_01.png');
  w2.applyPreset('gothic');
  const gothicSrcs = w2.layers().map(l => l.src);
  const gothicOk = gothicSrcs.includes('assets/character/dresses/gothic_black_01.png')
    && w2.equip.top === null && w2.equip.bottom === null;
  check('P1-② casual 3 件套与 gothic 连衣裙预设图层路径解析正确且互通不冲突',
    casualOk && gothicOk);

  // Batch 1: lazy_moonwhite 预设切换、互斥与围巾跨套保留 + 特质偏好象限
  w2.setEquip('accessory', 'soft_gray_scarf_01');
  const rLazy = w2.applyPreset('lazy_moonwhite');
  const lazySrcs = w2.layers().map(l => l.src);
  check('Batch 1 lazy_moonwhite 切换正确且省略 accessory 保留已戴围巾',
    rLazy.ok === true
    && w2.equip.dress === 'moonwhite_shirt_dress_01'
    && w2.equip.shoes === 'moonwhite_slippers_01'
    && w2.equip.hairAccessory === null && w2.equip.socks === null
    && w2.equip.top === null && w2.equip.bottom === null
    && w2.equip.accessory === 'soft_gray_scarf_01'
    && lazySrcs.includes('assets/character/dresses/moonwhite_shirt_dress_01.png')
    && lazySrcs.includes('assets/character/shoes/moonwhite_slippers_01.png')
    && lazySrcs.includes('assets/character/accessories/soft_gray_scarf_01.png'));
  check('Batch 1 犯懒低活力象限偏好 lazy_moonwhite（且既有 3 套回归不变）',
    getSubjectPreferredPreset({ quiet_preference: 120, vitality: -180, social_initiative: -60 }).preset === 'lazy_moonwhite');

  // Batch 2: quiet_mistblue 预设切换、shoes===null 光脚堆堆袜、围巾跨套保留与特质偏好象限
  const rQuiet = w2.applyPreset('quiet_mistblue');
  const quietSrcs = w2.layers().map(l => l.src);
  check('Batch 2 quiet_mistblue 切换正确（shoes===null 光脚堆堆袜、省略 accessory 保留已戴围巾）',
    rQuiet.ok === true
    && w2.equip.outerwear === 'mistblue_cardigan_01'
    && w2.equip.top === 'cream_cotton_tee_01'
    && w2.equip.bottom === 'soft_lounge_shorts_01'
    && w2.equip.socks === 'slouch_socks_01'
    && w2.equip.shoes === null && w2.equip.dress === null && w2.equip.hairAccessory === null
    && w2.equip.accessory === 'soft_gray_scarf_01'
    && quietSrcs.includes('assets/character/outerwear/mistblue_cardigan_01.png')
    && quietSrcs.includes('assets/character/tops/cream_cotton_tee_01.png')
    && quietSrcs.includes('assets/character/bottoms/soft_lounge_shorts_01.png')
    && quietSrcs.includes('assets/character/socks/slouch_socks_01.png')
    && quietSrcs.includes('assets/character/accessories/soft_gray_scarf_01.png'));
  check('Batch 2 深夜静谧自持象限偏好 quiet_mistblue',
    getSubjectPreferredPreset({ quiet_preference: 150, self_continuity: 180, attachment_need: 80, philosophical_curiosity: 60 }).preset === 'quiet_mistblue');

  // Batch 3: bright_dawnsky 预设切换、5 件齐备、围巾跨套保留与特质偏好象限
  const rBright = w2.applyPreset('bright_dawnsky');
  const brightSrcs = w2.layers().map(l => l.src);
  check('Batch 3 bright_dawnsky 切换正确（5 件齐备、省略 accessory 保留已戴围巾）',
    rBright.ok === true
    && w2.equip.outerwear === 'dawn_sky_jacket_01'
    && w2.equip.top === 'warm_ivory_top_01'
    && w2.equip.bottom === 'dawn_light_shorts_01'
    && w2.equip.socks === 'light_ankle_socks_01'
    && w2.equip.shoes === 'ivory_sneakers_01'
    && w2.equip.dress === null && w2.equip.hairAccessory === null
    && w2.equip.accessory === 'soft_gray_scarf_01'
    && brightSrcs.includes('assets/character/outerwear/dawn_sky_jacket_01.png')
    && brightSrcs.includes('assets/character/tops/warm_ivory_top_01.png')
    && brightSrcs.includes('assets/character/bottoms/dawn_light_shorts_01.png')
    && brightSrcs.includes('assets/character/socks/light_ankle_socks_01.png')
    && brightSrcs.includes('assets/character/shoes/ivory_sneakers_01.png')
    && brightSrcs.includes('assets/character/accessories/soft_gray_scarf_01.png'));
  check('Batch 3 清朗活力主动象限偏好 bright_dawnsky',
    getSubjectPreferredPreset({ vitality: 160, social_initiative: 180, meaning_presence: 120 }).preset === 'bright_dawnsky');

  // Batch 4: wrap_oatmeal 预设切换、dress+outerwear 合法叠穿、围巾跨套保留与特质偏好象限
  const rWrap = w2.applyPreset('wrap_oatmeal');
  const wrapLayers = w2.layers();
  const wrapSrcs = wrapLayers.map(l => l.src);
  const dressIdx = wrapLayers.findIndex(l => l.slot === 'dress');
  const outerIdx = wrapLayers.findIndex(l => l.slot === 'outerwear');
  check('Batch 4 wrap_oatmeal 切换正确（dress+outerwear 合法叠穿、省略 accessory 保留已戴围巾）',
    rWrap.ok === true
    && w2.equip.dress === 'cream_knit_dress_01'
    && w2.equip.outerwear === 'oatmeal_hood_cloak_01'
    && w2.equip.socks === 'warm_thick_socks_01'
    && w2.equip.shoes === 'oatmeal_plush_slippers_01'
    && w2.equip.top === null && w2.equip.bottom === null && w2.equip.hairAccessory === null
    && w2.equip.accessory === 'soft_gray_scarf_01'
    && dressIdx >= 0 && outerIdx > dressIdx
    && wrapSrcs.includes('assets/character/outerwear/oatmeal_hood_cloak_01.png')
    && wrapSrcs.includes('assets/character/dresses/cream_knit_dress_01.png')
    && wrapSrcs.includes('assets/character/socks/warm_thick_socks_01.png')
    && wrapSrcs.includes('assets/character/shoes/oatmeal_plush_slippers_01.png')
    && wrapSrcs.includes('assets/character/accessories/soft_gray_scarf_01.png'));
  check('Batch 4 依恋静谧低活力象限偏好 wrap_oatmeal',
    getSubjectPreferredPreset({ attachment_need: 160, quiet_preference: 120, vitality: -120 }).preset === 'wrap_oatmeal');
})();

/* ---------- v2.0 双层头发全正数 z-index 契约（零破坏 9 槽位） ---------- */
(() => {
  const dir2 = tmp();
  const wd = new Wardrobe(dir2);
  const hairSlot = SLOTS.find(s => s.id === 'hair');
  check('双层头发全正数 z-index 契约（hair_back=1 < base=5 < hair_front=48 < bow=50）',
    hairSlot && hairSlot.backZ === 1 && hairSlot.z === 48 && hairSlot.z < SLOTS.find(s => s.id === 'hairAccessory').z);

  const hairItem = CATALOG.silver_wavy_01;
  check('silver_wavy_01 的 frontFile / backFile 在磁盘上真实存在',
    !!hairItem.frontFile && !!hairItem.backFile
    && fs.existsSync(path.join(__dirname, '..', 'assets', 'character', hairItem.frontFile))
    && fs.existsSync(path.join(__dirname, '..', 'assets', 'character', hairItem.backFile)));

  const ls = wd.layers();
  const hl = ls.find(l => l.slot === 'hair');
  check('默认 layers() 仍为 7 条且 hair 携带双层前/后发路径与正数 backZ',
    ls.length === 7 && !!hl && hl.z === 48 && hl.backZ === 1
    && hl.src.endsWith('silver_wavy_01_front.png')
    && typeof hl.backSrc === 'string' && hl.backSrc.endsWith('silver_wavy_01_back.png'));
})();

console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
process.exit(failures ? 1 : 0);
