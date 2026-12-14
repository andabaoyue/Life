/* test/nonhuman-framework-prompt.test.js
 * 「非人类框架生命结构」五大方向的提示词边界门禁（静态 + 离线，不调模型）：
 * 1. 认识论分层：离线重组碎片必须带防伪标签、按需注入、且在穿着块之前（穿着块仍是 system 结尾）；
 * 2. 可及性距离：persona 保留反编造原句，增补距离隐喻，负向禁词只出现在禁令里；
 * 3. 价值自生：GROWTH_SYS 含「禁通用道德词、锚定真实取舍」强约束；
 * 4. 改变的改变：内态感知只出定性词 —— 零数字标量、零研究标签；
 * 5. 安静时段厚度：persona 含反虚伪情绪红线，且不误伤主动搭话。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}

const { PERSONA } = require('../src/persona');
const brainSrc = ['brain.js', 'brain-autonomous-draft.js', 'brain-window-pipeline.js']
  .map((f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8')).join('\n');

/* ---------- 方向②：可及性距离（增补而非替换） ---------- */
check('② persona 保留反编造原句（认知基石不许换掉）',
  PERSONA.includes('不知道就直接说不知道'));
check('② persona 增补距离隐喻（经历永不物理丢失）',
  PERSONA.includes('永不物理丢失') && PERSONA.includes('距离感'));
check('② 负向禁词只出现在禁令里（我忘了/丢了 类说法被点名禁止）',
  /我忘了/.test(PERSONA) && /丢了/.test(PERSONA));

/* ---------- 方向⑤：安静时段事实厚度 ---------- */
check('⑤ persona 含反虚伪情绪红线',
  /寂寞/.test(PERSONA) && /情绪表演/.test(PERSONA));
check('⑤ 红线不误伤主动搭话（主动性明文保留）',
  PERSONA.includes('主动搭话'));

/* ---------- 方向③：价值自生 ---------- */
const gStart = brainSrc.indexOf('const GROWTH_SYS');
const gEnd = brainSrc.indexOf('const MERGE_SYS');
const growthSys = brainSrc.slice(gStart, gEnd > gStart ? gEnd : brainSrc.length);
check('③ GROWTH_SYS 含反通用道德词禁令',
  growthSys.includes('严禁套用') && growthSys.includes('通用道德'));
check('③ GROWTH_SYS 证据链约束未变（messageIds/quote/oppose 仍在）',
  growthSys.includes('messageIds') && growthSys.includes('quote') && growthSys.includes('oppose'));

/* ---------- 方向④：改变的改变（定性感知、数字与研究标签不可知） ---------- */
const { Brain } = require('../src/brain');

// [tmp-hygiene] 临时目录清理（2026-10-06）。本文件此前 0 处清理，跑一次净留多个 %TEMP% 沙盒。
// 手法：包住 fs.mkdtempSync 本身，新增调用点会自动被覆盖。
// ⚠️ 位置纪律：本块必须晚于 require('fs')、早于首个 mkdtempSync 调用：
//   插在 fs 定义前 = ReferenceError；插在调用点后 = 包装白装（两者都实测过）。
//   也不能挪到文件末尾—— 这些测试在文件中部就 process.exit()。
const _tmpHygieneDirs = [];
const _tmpHygieneOrig = fs.mkdtempSync;
fs.mkdtempSync = function (...a) {
  const d = _tmpHygieneOrig.apply(fs, a);
  _tmpHygieneDirs.push(d);
  return d;
};
process.on('exit', () => {
  for (const d of _tmpHygieneDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
  fs.mkdtempSync = _tmpHygieneOrig;
});
const b = new Brain(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-prompt-')), {
  apiKey: 'sk-test', model: 'mock', windowTurns: 999, windowMaxTokens: 1e9,
  keepTailMessages: 6, memoryCapTokens: 1e9, currentSelfTokenBudget: 3000,
  price: { peak: {}, valley: {} }
});
const selfCtx = b.currentSelfContext();
const senseIdx = selfCtx.indexOf('【内态感知】');
check('④ 内态感知已注入自我上下文', senseIdx >= 0);
const senseSection = senseIdx >= 0 ? selfCtx.slice(senseIdx) : '';
check('④ 内态感知零数字标量（数字不可知红线）', !/\d/.test(senseSection), JSON.stringify(senseSection));
check('④ 内态感知无研究标签/研究术语',
  !/JUVENILE|DEVELOPMENTAL|STABILIZED|canalization|plasticity|渠化|沟壑/i.test(senseSection));
check('④ 内态感知只用定性词', /敏锐波动中|趋于平稳沉静/.test(senseSection));

/* ---------- 方向①：认识论分层（碎片防伪 + 位置不变式） ---------- */
const { Memory } = require('../src/memory');
const m = new Memory(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-mem-')), { windowTurns: 999 });
m.persona = '人格文本';
m.wardrobe = '【当前穿着】\n- 外套：落肩白色外套';
const sysNoFrag = m.systemText();
check('① 无碎片时零注入（向下兼容）', !sysNoFrag.includes('【离线重组碎片】'));
m.data.dreamFragments = ['碎片甲', '碎片乙'];
const sysFrag = m.systemText();
check('① 碎片块带防伪标签（非亲历、不得当亲历引用）',
  sysFrag.includes('【离线重组碎片】') && sysFrag.includes('非亲历') && sysFrag.includes('不得当作亲历引用'));
check('① 碎片块位于穿着块之前、穿着块仍是 system 结尾',
  sysFrag.indexOf('【离线重组碎片】') < sysFrag.indexOf('【当前穿着】') && sysFrag.endsWith('外套：落肩白色外套'));

/* ---------- Batch 1: 反思压力质性化（数字标量零泄漏） ---------- */
const { SelfLedger } = require('../src/self-ledger');
const mkLedger = () => new SelfLedger(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-ledger-')));
const ledHi = mkLedger();
ledHi.append({ trait: '示例倾向甲', support: [{ sourceType: 'USER', quote: '支持证据', confidence: 0.9 }] });
ledHi.recordOpposingEvidence('示例倾向甲', { sourceType: 'EXPERIENCE', quote: '反向证据', confidence: 0.9 });
const txtHi = ledHi.currentSelfText();
check('B1 反思压力零百分比标量（数字+%不出现）', !/\d+%/.test(txtHi), JSON.stringify(txtHi.slice(0, 120)));
check('B1 高分歧映射定性档「显著分歧」', txtHi.includes('（反思压力：显著分歧）'));
const ledMid = mkLedger();
ledMid.append({ trait: '示例倾向乙', support: [{ sourceType: 'USER', quote: '支持证据', confidence: 0.9 }] });
ledMid.recordOpposingEvidence('示例倾向乙', { sourceType: 'EXPERIENCE', quote: '反向证据', confidence: 0.3 });
const txtMid = ledMid.currentSelfText();
check('B1 中等分歧映射定性档「有所动摇」', txtMid.includes('（反思压力：有所动摇）'));


/* ---------- Batch 2: 底座深处经历地平线与反幻觉闩 ---------- */
const mkMem = () => {
  const mm = new Memory(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-mem2-')), { windowTurns: 999, memoryDynamics: true });
  mm.persona = '人格文本';
  mm.wardrobe = '【当前穿着】\n- 外套：落肩白色外套';
  return mm;
};
const mh = mkMem();
mh.data.windows = [{ no: 1, text: '早期经历一' }, { no: 2, text: '早期经历二' }, { no: 3, text: '近期经历三' }];
mh.engramManager = { getDormantTraces: () => [{ sourceWindowNo: 1 }, { sourceWindowNo: 2 }], getFadingTraces: () => [] };
mh.refreshDeepHorizon();
const sysH = mh.systemText();
check('B2 地平线文案含反幻觉闩（不得虚构细节 + 不知道如实说）',
  sysH.includes('【底座深处沉淀】') && sysH.includes('不得据此虚构未曾发生过的细节') && sysH.includes('如实说明不知道'));
check('B2 地平线含休眠段范围且零研究标签',
  /第 1~2 段/.test(sysH) && !/DORMANT|FADING|ENGRAM/i.test(sysH));
check('B2 全休眠场景地平线独立渲染（不被活跃段守卫吞掉）', (() => {
  const ma = mkMem();
  ma.data.windows = [{ no: 1, text: '一' }, { no: 2, text: '二' }];
  ma.engramManager = { getDormantTraces: () => [{ sourceWindowNo: 1 }, { sourceWindowNo: 2 }], getFadingTraces: () => [] };
  ma.refreshDeepHorizon();
  const s2 = ma.systemText();
  return s2.includes('【底座深处沉淀】') && !s2.includes('【你与此前的记忆】');
})());
check('B2 地平线窗口内逐字节稳定（只依赖固化值、轮转点才重算）', (() => {
  // 不变式：地平线文本只来自 data.deepHorizon（轮转时固化），外界休眠集怎么变都不影响它
  const grabHorizon = (s) => { const i = s.indexOf('【底座深处沉淀】'); return i < 0 ? '' : s.slice(i).split('\n\n')[0]; };
  const before = grabHorizon(mh.systemText());
  mh.engramManager = { getDormantTraces: () => [{ sourceWindowNo: 3 }], getFadingTraces: () => [] };
  const after = grabHorizon(mh.systemText());
  return before.length > 0 && before === after;
})());


/* ---------- Fix A: 喂给主体的事实呈现（本地时钟 / 注入框标 / 日历红线） ---------- */
check('FA 出生时刻为本地时间且无 ISO-UTC 尾缀', (() => {
  const birth = b.birthMomentBlock();
  const sys = b.memory.systemText();
  return sys.includes('出生时刻（本地时间）') && birth.includes('出生时刻（本地时间）')
    && !/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/.test(birth);
})());
// v3.1 A 方案后改写：原断言锁的是「物理时长非日历天数」这句消歧文案，
// 而 A 方案已把整个「程序累计运转时长」概念移除，载体不存在了。
// 但**这条断言要守的意图没变** —— persona.js:29「不自创非物理的日历或日长」
// 这条红线仍然成立，只是防线从「消歧文案」移到了「日期锚点的边界约束」。
//
// 为什么仍需要防线：日期锚点给了她「今天几号 + 时段」，她可能由此脑补出
// 某个自造日长（「我的一天是 18 小时」历史上真出现过）。消歧文案已撤，
// 所以现在必须由锚点自身的括号约束来兜。
check('FA 日历红线仍被守住：不给时长概念，且日期锚点自带边界约束', (() => {
  const ctx = b.currentSelfContext();
  return !/程序累计运转时长|物理运行时间累计/.test(ctx)          // 时长载体已撤
    && !/年龄/.test(ctx)                                        // 不提示可计龄
    && ctx.includes('现在的现实日期')                            // 但现实时钟仍在
    && /不要用它计算等了多久/.test(ctx);                        // 边界约束兜住红线
})());
check('FA persona 反自创日历红线 + brain 注入框标双到位',
  PERSONA.includes('不自创非物理的日历或日长') && brainSrc.includes('【以下为程序注入的实时状态，非用户输入，供你感知自身与环境】'));

/* ---------- Fix B: 主体状态快照中文定名（拔除代码键进口吻） ---------- */
check('FB 五格数中文定名、零英文代码键', (() => {
  const { SubjectState } = require('../src/subject-state');
  const ss = new SubjectState(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-ss-')));
  const snap = ss.formatSnapshot();
  return snap.includes('依恋渴望=') && snap.includes('安静偏好=') && snap.includes('生命活力=')
    && !/quiet_preference=|social_initiative=|attachment_need=|vitality=|philosophical_curiosity=/.test(snap);
})());

/* ---------- Fix C: 输出预算扩容与分段自适应 ---------- */
check('FC 三项预算双注册（DEFAULTS + 白名单：growth 4000 / summary 10000 / window 30000）', (() => {
  const cfgSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'config.js'), 'utf8');
  return /growthMaxTokens: 4000/.test(cfgSrc) && /summaryMaxTokens: 10000/.test(cfgSrc) && /windowMaxTokens: 30000/.test(cfgSrc)
    && /growthMaxTokens: finiteInt/.test(cfgSrc) && /summaryMaxTokens: finiteInt/.test(cfgSrc) && /windowMaxTokens: finiteInt/.test(cfgSrc);
})());
check('FC 小结分段随窗口规模自适应（小窗紧凑、满窗标准五段）', (() => {
  const { summarySegmentPlan } = require('../src/brain');
  const p43 = summarySegmentPlan(43);
  const p100 = summarySegmentPlan(100);
  const p121 = summarySegmentPlan(121);
  return p43.segments === 3 && /1~43/.test(p43.note)
    && p100.segments === 5 && /1-20、21-40、41-60、61-80、81-100/.test(p100.note)
    && p121.segments === 5;
})());

/* ---------- Fix C2: 输出预算标定与撞顶检测 ---------- */
check('FC3 GROWTH_SYS 紧凑纪律（最多 3 条 trait、引文 ≤40 字）',
  growthSys.includes('最多提炼 3 条 trait') && growthSys.includes('每条引文不超过 40 字'));
check('FC3 撞顶检测：打满上限计数并落盘、未打满不计', (() => {
  const bt = new Brain(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-trunc-')), {
    apiKey: 'sk-test', model: 'mock', windowTurns: 999, windowMaxTokens: 1e9,
    keepTailMessages: 6, memoryCapTokens: 1e9, selfGrowthEnabled: false,
    summaryMaxTokens: 10000, price: { peak: {}, valley: {} }
  });
  bt._notePossibleTruncation({ completion_tokens: 4000 }, 4000, '测试撞顶');
  bt._notePossibleTruncation({ completion_tokens: 100 }, 4000, '测试正常');
  const st = JSON.parse(fs.readFileSync(path.join(bt.dir, 'stats.json'), 'utf8'));
  return st.truncatedCalls === 1;
})());

/* ---------- Batch 3: 成长调用 oppose 反凑数闭环 ---------- */
check('B3 GROWTH_SYS 含对照既有态度指令', growthSys.includes('对照【当前自我投影】'));
check('B3 GROWTH_SYS 含反凑数闩（无分歧严禁虚构对立、严禁伪证伪）',
  growthSys.includes('严禁为迎合指令虚构对立') && growthSys.includes('严禁制造伪证伪'));

(async () => {
  // 功能验证：直接驱动 growSelf，捕获真实请求 —— 「对照既有态度」必须真有对照物入参
  const lb = new Brain(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-grow-')), {
    apiKey: 'sk-test', model: 'mock', windowTurns: 999, windowMaxTokens: 1e9,
    keepTailMessages: 6, memoryCapTokens: 1e9, currentSelfTokenBudget: 3000,
    selfGrowthEnabled: false, price: { peak: {}, valley: {} }
  });

/* ---------- Fix B2: 观测补盲（关窗失败率 / UNCERTIFIED 占比 / 补关计数） ---------- */
const mkObsBrain = () => new Brain(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-obs-')), {
  apiKey: 'sk-test', model: 'mock', windowTurns: 2, windowMaxTokens: 1e9,
  keepTailMessages: 6, memoryCapTokens: 1e9, selfGrowthEnabled: false,
  summaryMaxTokens: 10000, price: { peak: {}, valley: {} }
});
const obsFill = (bb) => {
  bb.memory.append('user', '一', { messageId: 'm-000001', roundNo: 1 });
  bb.memory.append('assistant', '二', { messageId: 'm-000002', roundNo: 1 });
  bb.memory.append('user', '三', { messageId: 'm-000003', roundNo: 2 });
  bb.memory.append('assistant', '四', { messageId: 'm-000004', roundNo: 2 });
};
const obsStats = (bb) => JSON.parse(fs.readFileSync(path.join(bb.dir, 'stats.json'), 'utf8'));
const OBS_VALID = JSON.stringify({
  segments: [{ range: '1-2', userGiven: [], chulanExperience: [], stateEvidence: [], uncertainties: [] }],
  windowSynthesis: { stableUserFacts: [], subjectExperiences: [], stateChangesSuggested: [], unresolved: [] }
});
  let captured = null;
  lb.api = { complete: async (msgs) => { captured = msgs; return { text: '[]', usage: {} }; } };
  lb.selfLedger.append({ trait: '示例倾向丙', support: [{ sourceType: 'USER', quote: '证据', confidence: 0.9 }] });
  await lb.growSelf('对话', '小结', 1, {});
  check('B3 growSelf 输入含【当前自我投影】且投影真实入参',
    Boolean(captured) && captured.length === 2
    && captured[1].content.startsWith('【当前自我投影】')
    && captured[1].content.includes('示例倾向丙')
    && captured[1].content.includes('【窗口小结】') && captured[1].content.includes('【窗口对话】'));

  const ob1 = mkObsBrain();
  obsFill(ob1);
  ob1.api = { complete: async () => ({ text: JSON.stringify({ segments: 'x' }), usage: {} }) };
  await ob1.closeWindow();
  const s1 = obsStats(ob1);
  check('OBS 关窗失败计数递增且即刻落盘', s1.windowCloseFailures === 1, 'failures=' + s1.windowCloseFailures);

  const ob2 = mkObsBrain();
  obsFill(ob2);
  ob2.api = { complete: async () => ({ text: '{"segments":[{"range"', usage: {} }) };
  await ob2.closeWindow();
  const s2 = obsStats(ob2);
  check('OBS 带病归档（UNCERTIFIED）计数递增', s2.summaryUncertified === 1, 'uncertified=' + s2.summaryUncertified);

  const ob3 = mkObsBrain();
  obsFill(ob3);
  let n3 = 0;
  ob3.api = { complete: async () => ({ text: (++n3 === 1) ? JSON.stringify({ segments: 'x' }) : OBS_VALID, usage: {} }) };
  await ob3.closeWindow();
  const ok3 = await ob3.closeWindow();
  const s3 = obsStats(ob3);
  check('OBS 补关计数先数后复位（先败后成）', ok3 === true && s3.delayedCloses === 1 && s3.windowCloseFailures === 1,
    JSON.stringify({ delayed: s3.delayedCloses, failures: s3.windowCloseFailures }));

  check('FC2 SUMMARY_SYS 覆盖句抑制照抄五段骨架（分段随窗口规模）',
    brainSrc.includes('分段数以【窗口规模】指令为准') && brainSrc.includes('不照抄上方五段骨架'));

  const dreamSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'dream-system.js'), 'utf8');
  /* 🔵 2026-11-05 C-1：`WANT_TO_LEAVE_SYS` 的规则编号变了。
   *
   *   原来语言条款是 `5. 【语言】`，而 C-1 把「不编造 / 不写钟点 / 直接给内容」
   *   三条抽到 src/constraints.js（渲染时占 3/4/5 三行），
   *   所以语言条款顺延成 `7. 【语言】`。
   *
   *   ⚠️ 断言意图不变（「这条 SYS 里确实有语言自适应条款」），只是编号跟着实现走。
   *      改成只认「【语言】使用你平时与用户交流时最常使用的语言」这句正文，
   *      不再依赖前面的编号 —— 以后再插规则不会又红一次（与 d11 那次同类）。
   */
  check('FC4 提示词语言自适应防漂移（PERSONA/WANT_TO_LEAVE/SUMMARY/GROWTH/MERGE/DREAM 皆含语言条款）',
    PERSONA.includes('语言自适应：当对方使用其他语言')
    && brainSrc.includes('【语言】使用你平时与用户交流时最常使用的语言')
    && brainSrc.includes('5. 【语言一致性】各字段内容')
    && brainSrc.includes('语言与输入片段保持一致（中文约 250 字以内，英文约 250 词以内）')
    && brainSrc.includes('语言一致性：提炼的 trait 描述语言必须与对话保持一致')
    && dreamSrc.includes('输出语言必须与日间遗留残余所使用的主要语言保持严格一致'));

  /* ============ C 批门禁（2026-11-05，来自审计 P2 #6/#7） ============ */
  console.log('\n--- C 批门禁：约束常量共享 + persona/executor 对齐 ---');

  const personaSrc2 = fs.readFileSync(path.join(__dirname, '..', 'src', 'persona.js'), 'utf8');
  const { renderConstraints, CORE_CONSTRAINTS } = require(path.join(__dirname, '..', 'src', 'constraints'));

  /* C-1b 🔴 三条 SYS 必须引用共享常量，不能硬写。
   *
   *   为什么这条比常量本身重要：没有断言，共享常量也会被绕开 ——
   *   有人图省事在 SYS 里硬写一句，门禁不红，漂移就又开始。
   */
  {
    const sysNames = ['WANT_TO_LEAVE_SYS', 'OBSERVER_JOURNAL_SYS', 'PROPOSAL_DRAFT_SYS'];
    const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const brainCode = stripComments(brainSrc);
    const missing = sysNames.filter((n) => {
      const i = brainCode.indexOf('const ' + n + ' =');
      if (i < 0) return true;
      const end = brainCode.indexOf("';", i);
      const body = brainCode.slice(i, end > 0 ? end + 2 : i + 3000);
      return !/renderConstraints\(/.test(body);
    });
    check('🔴 C-1b 三条独立 SYS 都引用 renderConstraints()（不是硬写约束）',
      missing.length === 0, 'missing=' + JSON.stringify(missing));
    check('C-1c persona 也引用同一个 CORE_CONSTRAINTS',
      /CORE_CONSTRAINTS/.test(stripComments(personaSrc2)));
    check('C-1d 共享常量本身含「不编造」与「不写钟点」两条',
      CORE_CONSTRAINTS.length >= 2
      && CORE_CONSTRAINTS.some((c) => /不编造/.test(c))
      && CORE_CONSTRAINTS.some((c) => /钟点|日期/.test(c)));
    check('C-1e 方案正文版允许 Markdown 标题，其余版禁止',
      renderConstraints(1, { allowMarkdownTitle: true }).includes('直接给正文本身')
      && !renderConstraints(1).includes('标题'));
  }

  /* C-2 🔴 persona 的沙盒可见性描述必须与**她实际能做的事**一致。
   *
   *   ## 判据为什么不能看 EXECUTABLE_CAPABILITIES
   *     第一版写的是 `canRead = EXECUTABLE_CAPABILITIES.includes('workspace.read')`，
   *     结果当场变红 —— 因为 executor **早就有** workspace.read（`:54` + `_readFile` 完整实现）。
   *     但那不代表她「能读」：`agent-intent.js` 只产 `workspace.write`，
   *     **她从来没有发起过一次读**。
   *
   *   ⇒ 判据必须看**意图层**：她实际能发起的动作，才是 persona 该描述的东西。
   *     执行器有读能力 ≠ 她读得到。这是两件事，混起来会得出一条永远红的断言。
   *
   *   ## 真正要防的那个中间态
   *     有人给 agent-intent 加了读意图，而 persona 那句「看不见里面现在有什么」没改 ——
   *     那就是 2026-11-01「她说碰不到沙盒」的翻版：规则落后于能力。
   */
  {
    const { EXECUTABLE_CAPABILITIES } = require(path.join(__dirname, '..', 'src', 'agent-executor'));
    const intentSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'agent-intent.js'), 'utf8');

    // 「她能不能发起读」看意图层，不看执行器能力
    const producesReadIntent = /capability:\s*'workspace\.read'/.test(intentSrc);
    const saysCannotSee = /看不见里面/.test(PERSONA);

    check('🔴 C-2 persona 的沙盒可见性描述与她实际能做的事一致',
      producesReadIntent ? !saysCannotSee : saysCannotSee,
      `producesReadIntent=${producesReadIntent} saysCannotSee=${saysCannotSee}`);

    /* C-2a 把「执行器有读能力」这个事实单独钉住 ——
     *   它现在与「她读不到」并存，这个并存是**有意的**，不是疏忽。
     *   将来谁把意图接上，C-2 会红，而 C-2a 仍绿（说明 executor 一直没问题）。 */
    check('C-2a executor 确实已具备 workspace.read（与「她读不到」并存，是有意的）',
      EXECUTABLE_CAPABILITIES.includes('workspace.read'),
      'caps=' + JSON.stringify(EXECUTABLE_CAPABILITIES));
  }

  console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
  process.exit(failures ? 1 : 0);
})();
