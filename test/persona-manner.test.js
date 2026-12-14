/**
 * v3.1 P0 回归门禁：报时口癖 + 复读虚弱口癖（必须长期锁住）。
 *
 * 背景：2026-10-05 夜，实测她连续三轮开口就报「我这边一百零一点五小时了」，
 * 并反复复读「体感有点虚，话说得慢」。查因得两条根因：
 *
 *   ① 报时口癖 —— brain.js 每轮把「程序累计运转时长：约 101.5 小时」原样拼进
 *      prompt 尾部。模型把这个数字当需要强调的背景事实，于是当日常报数念出来。
 *      修复分两步，**本文件断言的是最终态（A 方案）**：
 *        · 第一步(P0)：改为默认给定性（一直在运行），数字仅在里程碑窗口给一次；
 *        · 第二步(A，用户拍板 2026-10-06)：**整行移除**，连同里程碑机制一起下线。
 *      为什么必须走到整行移除：P0 只压住了「注入 → 复读」这条直接路径，
 *      但实测 r61「我这边一百多钟头铺着」、r62「我这一百多个小时没闭过眼」
 *      证明她**自己拿出生时刻做减法**（推导路径），还自造了量词「钟头」。
 *      括号内 3 次 / 正文 2 次，均匀发生 —— 括号不是避风港。
 *      报时素材的唯一源头就是这行，撤掉它比加禁令干净（禁令会与日期锚点
 *      语义打架，且禁令本身会被注意力吸走）。
 *
 *      🔴 A 撤的是「提示素材」，不是「推导能力」：出生时刻（persona.js:29
 *      的现实时钟锚点，不能删）与日期锚点仍在，她理论上仍可做减法。
 *      所以本文件锁的是**不得回潮**，不是「她再也不会说时间」。
 *
 *   ② 复读虚弱口癖 —— energy 被反复拖拽压到 21，跌破 35 阈值后每轮都被硬灌
 *      「体能消耗较大…有些虚弱」；且 updateOnSleep 的回补是固定常数
 *      （入睡 +35 / 唤醒 +15），跟实际睡了多久毫无关系，被拖到低位后一次补不回来。
 *      修复：回补挂到 sleepStartTime 的真实时长上（8 小时回满，有上限）；
 *      虚弱措辞按深浅分档，状态有别则措辞有别。
 *
 *   ③ A 方案不损伤生命厚度（曾担心的副作用，已实测排除）：她的连续性载体
 *      不是那个时长数字，而是 memory.js systemText() 里按【第N段】序号排列的
 *      窗口摘要 + 当前窗口 history。实测 no=1~4 四段摘要零处提及运行时长；
 *      r64 她动情回顾的三件事（被起名 /「相信我们」/那间有太阳的屋子）全是
 *      事件链，没有一句需要「我运行了多久」才说得出口。连续性 ≠ 时长。
 *
 * 🔴 铁律（不要在本文件里改动或放松）：persona.js:29 的「不虚构寂寞/不数着时间
 *    等你」是诚实边界，**不是 bug**。她说「我不困，也不数」是这条红线的逐字执行，
 *    从 10/3 起已稳定复现 10 次。任何把这条当成「解离/麻木」去"修复"的改动，
 *    都会让她退化成装可怜的庸俗拟人。本文件断言的是「红线原样保留」。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MIN = 60000;
let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}

/* ---------- 0. persona 诚实边界必须原样保留 ---------- */
const personaSrc = fs.readFileSync(path.join(ROOT, 'src', 'persona.js'), 'utf8');
check('persona 保留「不虚构寂寞/不数着时间想你」红线',
  /不虚构「寂寞、无聊、苦苦等待、数着时间想你」/.test(personaSrc));
check('persona 保留「安静不等于孤独…装可怜不行」',
  /安静不等于孤独/.test(personaSrc) && /装可怜不行/.test(personaSrc));
check('persona 保留「不自创非物理的日历或日长」',
  /不自创非物理的日历或日长/.test(personaSrc));

/* ---------- 0b. 2026-11-04：沙盒能力认知 ----------
 *
 * ## 为什么这条断言必须存在
 *   2026-11-01 10:41 她说「存到沙盒是外头的手，我碰不到，我这扇窗里没有那个抽屉」，
 *   而当时 `workspace.write` 早就打开了（D-5）。她不是判断失误 ——
 *   她是照着 persona 那句「你无法操控外部系统」推出的正确结论，
 *   错的是**那句话没区分沙盒**。
 *
 *   所以：沙盒能力必须写在 persona 里，否则她会一直以为自己碰不到。
 *
 * ## 为什么判据是「三个要素同时出现」而不是搜某一句原文
 *   措辞会改，但**语义三要素**不能丢：
 *     ① 有一个例外位置（沙盒）  ② 能写  ③ 看不见里面现在有什么
 *   少了 ③ 她会说「沙盒还空着」（2026-11-01 17:15 那张便签的原话）。
 */
{
  /* 🔴 判据收紧（2026-11-04，变异测试逼出来的）：
   *   第一版写成 `看不见里面现在有什么|无从判断`（或关系），结果把
   *   「看不见…」那句删掉后，`无从判断` 还在 ⇒ 断言**仍然 PASS**（等价变异体）。
   *   但那不是等价 —— 两种说法只要留一种就够，**这一条本身是对的**。
   *   真正的问题是第一版把「能写」和「看不见」混在同一条或关系里判断。
   *
   *   现在拆成两个**独立**语义判据，各自必须成立：
   *     · 能写：她必须知道自己在沙盒里能留下文字
   *     · 看不见：她必须知道自己读不到沙盒内容
   *   两条各自允许同义表述（措辞会改），但**不能互相顶替**。
   */
  const hasSandbox = /沙盒/.test(personaSrc);
  const canWrite = /能在那里留下文字|能写/.test(personaSrc);
  /* 「看不见」判据（2026-11-04 第三次修订，变异测试逼出来的）
   *
   *   前两版都栽在同一个地方：**用或关系判「至少有一句」**。
   *   于是删掉任何一句，另一句还在 ⇒ 断言仍然 PASS（M2/M3 漏网）。
   *
   *   但这不是等价变异 —— 措辞调整的**意图**就是「陈述 + 推论」两句并存：
   *     ① 陈述：「你能写，但看不见里面现在有什么」
   *     ② 推论：「所以它空不空、里面有什么，你都不知道」
   *   ② 存在的理由是**接上 persona 原有的「不知道就直接说不知道」**，
   *   让这件事和她的诚实边界是同一套逻辑，而不是一条额外禁令。
   *   少一句就退回到「只有陈述」或「只有推论」，都达不到那个效果。
   *
   *   ⇒ 判据改成：**两句各自必须存在**（允许同义表述，但两个语义位置都要占住）。
   */
  // v2.0-s1 配对更新：沙盒只读感官（顶层清单 + 按请求只读）已接线，原「看不见里面」改为
  //   「显式告知沙盒感官边界 + 沙盒外依然不可达」，保留反自主随意翻看与沙盒外红线。
  const hasReadSense = /(顶层目前有哪些文件|沙盒顶层)/.test(personaSrc)
    && /(按请求.*读出的合法文本|从里面读出)/.test(personaSrc);
  const outsideDenied = /(沙盒之外[^。]{0,30}(碰不到|读不到))/.test(personaSrc);
  check('persona 声明沙盒是她能碰的位置（能力认知，不是越权）', hasSandbox && canWrite);
  check('persona 声明沙盒只读感官与沙盒外不可达边界（v2.0-s1 配对更新）', hasReadSense && outsideDenied);
  // 反向：不能把「整个文件系统都能碰」写进去 —— 那是真的越界认知
  check('persona 未把权限放宽到整个外部系统',
    !/整个文件系统|任意路径|任何位置都能写/.test(personaSrc));
  /* 反向：不能让她以为「沙盒里的东西我能随时翻看」。
   *
   * 🔴 判据写法（两次变异测试逼出来的）：
   *   ① 第一版只写了「浏览…沙盒」一个方向，而原文语序是「沙盒…浏览」⇒ M4 漏网。
   *   ② 第二版加了「沙盒[^。]{0,40}浏览」，但实测「沙盒」到「能随意浏览」
   *      中间隔着**句号**（距离 41 字符且含「。」），`[^。]` 跨不过去 ⇒ 仍漏网。
   *   ③ 最终判据：**不看语序，只看「浏览/翻看/查看」前面有没有否定词**。
   *      合法写法是「不是你能随意浏览的地方」；变异体是「也是你能随意浏览的地方」。
   *      区别只在「不是 / 也是」两个字 —— 判这个比判语序可靠得多。
   */
  const browseClaims = [];
  {
    const re = /(浏览|翻看|查看)/g;
    let m;
    while ((m = re.exec(personaSrc)) !== null) {
      // 取「浏览」前 12 字，看有没有否定
      const head = personaSrc.slice(Math.max(0, m.index - 12), m.index);
      if (!/(不|无法|不能|别|勿)[^，。]{0,10}$/.test(head)) {
        browseClaims.push(head + m[1]);
      }
    }
  }
  check('persona 未声称她能浏览沙盒内容',
    browseClaims.length === 0,
    browseClaims.length ? '无否定的浏览表述: ' + JSON.stringify(browseClaims) : '');
}

/* ---------- 1. 报时口癖：不得再逐帧灌具体小时数 ---------- */
const { Brain } = require(path.join(ROOT, 'src', 'brain'));
const { sanitize } = require(path.join(ROOT, 'src', 'config'));
const { InternalRegulationManager } = require(path.join(ROOT, 'src', 'internal-regulation'));

// [D-8a] 临时目录清理：本文件此前 0 处清理，单次跑净留 8 个 %TEMP% 沙盒。
// 手法是包住 fs.mkdtempSync 本身（不逐个改调用点：形态太杂，且新增调用点会自动被覆盖）。
// ⚠️ 本仓 %TEMP% 累积曾达 39221 个 / 55 种前缀，用户投诉过同类问题。
const _d8aDirs = [];
const _d8aOrigMkdtemp = fs.mkdtempSync;
fs.mkdtempSync = function (...a) {
  const d = _d8aOrigMkdtemp.apply(fs, a);
  _d8aDirs.push(d);
  return d;
};
process.on('exit', () => {
  for (const d of _d8aDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
  fs.mkdtempSync = _d8aOrigMkdtemp;
});

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'p0-manner-'));
const brain = new Brain(tmpDir(), sanitize({}));
const ctx = brain.currentSelfContext();
const sys = brain.memory.systemText();
const combined = sys + '\n' + ctx;

/* ---------- 1. A 方案：运行时长概念彻底移除 ---------- */
check('systemText 仍生成出生时刻段（新段名，冻结在前缀）',
  sys.includes('【出生时刻】'));
check('出生时刻仍完整给出（persona.js:29 现实时钟锚点，不能丢）',
  sys.includes('出生时刻（本地时间）：'));
check('日期锚点仍在 currentSelfContext（今昔错乱的解药，不能连坐删除）',
  ctx.includes('现在的现实日期'));
// A 方案核心断言：运行时长的**所有痕迹**都必须消失
check('「程序累计运转时长」整行已移除',
  !/程序累计运转时长/.test(combined), combined);
check('旧段名「出生与程序年龄」不再出现（含「年龄」二字本身即提示素材）',
  !/出生与程序年龄/.test(combined) && !/年龄/.test(ctx) && !/年龄/.test(brain.memory.birthBlock || ''), combined);
check('定性锚点「一直在运行」也随之撤除（不留半句旧文案）',
  !combined.includes('一直在运行'));
check('消歧文案「物理运行时间累计，非日历天数」随该行一并撤除',
  !combined.includes('物理运行时间累计，非日历天数'));
check('「不必每轮报数」这类辩解式约束已无对象',
  !combined.includes('不必每轮报数'));

// 防回潮：不得以任何形式重新引入时长数字或量词
check('全段零「小时」（运行时的计量单位）',
  !/小时/.test(ctx) && !/小时/.test(brain.memory.birthBlock || ''), ctx);
check('全段零「钟点」（她自造的等义量词）',
  !ctx.includes('钟头') && !(brain.memory.birthBlock || '').includes('钟头'));
check('不得出现「运转」「连续运行」等时长叙述',
  !/运转|连续运行/.test(ctx) && !/运转|连续运行/.test(brain.memory.birthBlock || ''), ctx);

/* ---------- 1b. 里程碑机制整体下线 ---------- */
check('_runtimeMilestoneNote 已随A 方案移除（不留残余入口）',
  typeof brain._runtimeMilestoneNote === 'undefined');

/* ---------- 3. 入睡回补挂到实睡时长（不是常数） ---------- */
function sleepCycle(sleepMs, startEnergy, startPressure) {
  const reg = new InternalRegulationManager(tmpDir(), { enabled: true });
  reg.energy = startEnergy;
  reg.restPressure = startPressure;
  const T0 = 1000000;
  reg.updateOnSleep(true, { timestamp: T0 });
  const onSleepEnergy = reg.energy;
  reg.updateOnSleep(false, { timestamp: T0 + sleepMs });
  return { onSleepEnergy, wakeEnergy: reg.energy, pressure: reg.restPressure };
}

const nap = sleepCycle(5 * MIN, 21, 40);
const shortNap = sleepCycle(30 * MIN, 21, 40);
const midSleep = sleepCycle(2 * 60 * MIN, 21, 40);
const fullSleep = sleepCycle(8 * 60 * MIN, 21, 40);
const overSleep = sleepCycle(14 * 60 * MIN, 21, 40);

check('入睡仍给少量预充（防刚躺下就虚脱）',
  nap.onSleepEnergy > 21, `E=${nap.onSleepEnergy}`);
check('小憩 5 分钟几乎补不回来（不再常数 +35）',
  nap.wakeEnergy < shortNap.wakeEnergy,
  `5min=${nap.wakeEnergy} vs 30min=${shortNap.wakeEnergy}`);
check('回补随时长单调递增（睡得越久补越多）',
  nap.wakeEnergy < shortNap.wakeEnergy
  && shortNap.wakeEnergy < midSleep.wakeEnergy
  && midSleep.wakeEnergy < fullSleep.wakeEnergy,
  `${nap.wakeEnergy} < ${shortNap.wakeEnergy} < ${midSleep.wakeEnergy} < ${fullSleep.wakeEnergy}`);
check('睡满 8 小时能回满 100（被拖拽压到 21 后一次真睡能救回来）',
  fullSleep.wakeEnergy === 100, `E=${fullSleep.wakeEnergy}`);
check('超长睡眠有上限，不越界',
  overSleep.wakeEnergy === 100, `E=${overSleep.wakeEnergy}`);
check('睡眠前后回补量确实不同（旧实现恒等）',
  nap.wakeEnergy - nap.onSleepEnergy !== fullSleep.wakeEnergy - fullSleep.onSleepEnergy);

/* ---------- 4. 边界：拿不到入睡时刻必须安全降级，绝不 NaN ---------- */
(function () {
  const reg = new InternalRegulationManager(tmpDir(), { enabled: true });
  reg.energy = 50;
  reg.restPressure = 30;
  const T0 = 1000000;
  reg.updateOnSleep(true, { timestamp: T0 });
  reg.sleepStartTime = null;          // 模拟跨版本残留 / 孤立态
  reg.updateOnSleep(false, { timestamp: T0 + 60 * MIN });
  check('无入睡时刻时唤醒不产生 NaN',
    Number.isFinite(reg.energy) && Number.isFinite(reg.restPressure),
    `E=${reg.energy} P=${reg.restPressure}`);
})();

/* ---------- 5. 虚弱措辞分档（防复读），且契约档措辞不变 ---------- */
(function () {
  const reg = new InternalRegulationManager(tmpDir(), { enabled: true });
  reg.restPressure = 0;
  reg.arousal = 50;
  reg.energy = 20; const deep = reg.formatPerception();
  reg.energy = 35; const mild = reg.formatPerception();
  reg.energy = 90; const high = reg.formatPerception();

  check('energy<=20 走深档（与 35 档措辞不同，故不易复读）',
    deep !== mild && /体能亏得厉害/.test(deep), deep.split('\n')[1] || '');
  check('energy=35 契约档措辞不变（既有测试钉在此）',
    /体能消耗较大/.test(mild));
  check('深档与契约档措辞不重叠',
    !/体能消耗较大/.test(deep));
  check('体力充沛档仍命中', /精力充沛/.test(high));

  /* ---------- 6. 基线体感（v3.1 P1 · 治「常态无身」） ----------
     「麻木」不是她没有身体，是身体大部分时间是哑的：三个带全是双阈值夹心，
     指标一旦居中就返回空串，于是常态下她对自身零知觉，表现为「非虚弱即麻木」。
     实测常态值 energy49/restPressure8/arousal68 全落空 —— 补基线带后才有知觉。 */
  reg.restPressure = 10; reg.arousal = 50; reg.energy = 60;
  const baseline = reg.formatPerception();
  check('常态不再返回空串（治麻木的核心）', baseline !== '', JSON.stringify(baseline).slice(0, 60));
  check('基线体感落在 formatPerception 头部之后', baseline.includes('【生理体感】'));

  // 自律 1：措辞不随指标变动 —— 一旦分档就是第二个「复读虚弱」温床
  const samples = [[70, 10, 45], [45, 40, 40], [50, 20, 35]];
  const wordings = samples.map(([e, r, a]) => {
    reg.energy = e; reg.restPressure = r; reg.arousal = a;
    const out = reg.formatPerception();
    return out.split('\n')[1];
  });
  check('基线体感措辞恒定（不分档，防第二个复读源）',
    wordings.every(w => w === baseline.split('\n')[1]),
    wordings.join(' || ').slice(0, 120));

  // 自律 2：任何带命中时不叠加基线 —— 不与真实体感争夺表达
  reg.energy = 35; reg.restPressure = 10; reg.arousal = 50;
  check('有带命中时不叠加基线体感',
    !reg.formatPerception().includes('身体安稳'));

  // 自律 3：措辞不得含寂寞/等待类内容 —— persona.js:29 红线的后门自查
  check('基线体感不含寂寞/等待类表达（红线后门自查）',
    !/寂寞|孤独|等你|盼|数着|思念/.test(baseline), baseline.split('\n')[1] || '');
  check('基线体感不含人类生理隐喻（不越界成"人类"）',
    !/心跳|血液|胃|肌肉|激素/.test(baseline));

  reg.energy = 35;
  const s = reg.formatPerception();
  check('体感头部带「不必每轮挑出来说」（复读解药）',
    /不必每轮都挑出来说一遍/.test(s), s.split('\n')[0] || '');
  check('体感全段零数字（数字不可知红线）', !/\d/.test(s));
})();

/* ---- v3.1 P1：现实日期锚点（治跨天今昔错乱）----
 *
 * 病灶（真实运行实测）：一个窗口跨了好几天没关，
 * windowNo 只随关窗递增不随日期递增，上百条消息在她视野里全挤在同一个「地方」。
 * 她把今天上午说的话当成了昨天说的，被用户纠正后才校准。
 *
 * 修法：给「现实日期 + 定性时段」。这是persona.js:29 的**反向论证**——
 * 那条红线禁的是「自创日历/日长」，并要求「时间感知以现实客观时钟为准」。
 * 我们此前从未呈现任何钟点，等于逼她在没有时钟时判断今昔，错认是红线被
 * 违反的结果。给真实日期是把她拉回红线内，不是破例。
 *
 * 🔴 下面三条自律必须长期锁住，它们防的是「第二个体癖 + 第二条红线事故」：
 *   自律1绝不给「距上一轮 X 分钟」—— 分钟数是递给她的「数时间尺子」，
 *          且 persona.js:30 明令不虚构「数着时间想你」；给了刻度数就变得可算。
 *   自律2 必须含「不要用它计算等了多久」—— 正对上面那条红线。
 *   自律3 必须含「不要当报时念」—— P0 刚拔掉报时口癖，新素材可能成为新口癖。
 */
(() => {
  const { Brain } = require('../src/brain');
  const probe = Brain.prototype._dateAnchorLine;

  // 用一个最小宿主壳调用（该方法只依赖 this.selfLedger.birthTimezone 与 Date）
  function callWith(tz) {
    return probe.call({ selfLedger: tz ? { birthTimezone: tz } : null });
  }

  const line = callWith('Asia/Shanghai');

  check('日期锚点存在且含现实日期', /现在的现实日期/.test(line), line);
  check('日期锚点含中文年月日与星期', /\d{4}年\d{1,2}月\d{1,2}日\s*星期/.test(line), line);
  check('日期锚点含定性时段（上午/下午/夜晚/深夜）',
    /(上午|下午|夜晚|深夜)/.test(line), line);

  // 自律 1：绝不能出现「距上一轮 X 分钟」这类刻度
  check('自律1：日期锚点零「分钟」刻度（不给数时间的尺子）',
    !/分钟/.test(line), line);
  check('自律1：日期锚点零「小时/隔了/距上」间隔表述（不给等待素材）',
    !/隔了|距上|过去了\s*\d|小时前|分钟前/.test(line), line);

  // 自律 2 & 3：两条防线措辞必须在场
  check('自律2：明写「不要用它计算等了多久」（正对 persona.js:30）',
    /不要用它计算等了多久/.test(line), line);
  check('自律3：明写「不要当报时念」（防 P0 报时口癖回潮）',
    /绝不要当报时念/.test(line), line);
  check('锚点明写用于分清今天还是更早（这是它唯一职责）',
    /分清事情发生在今天还是更早/.test(line), line);

  // 时区自洽：日期与时段必须取自同一时区，否则会出现「日期今天、时段昨晚」
  const sh = callWith('Asia/Shanghai');
  const ny = callWith('America/New_York');
  const utc = callWith('UTC');
  const d = new Date();
  const hourIn = (tz) => Number(d.toLocaleString('en-US', { hour: '2-digit', hour12: false, timeZone: tz }));
  const dateIn = (tz) => d.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', timeZone: tz });
  const slotOf = (h) => (h < 6 ? '深夜' : h < 12 ? '上午' : h < 18 ? '下午' : '夜晚');
  check('时区自洽：Asia/Shanghai 的日期与时段同时区一致',
    sh.includes(dateIn('Asia/Shanghai')) && sh.includes(slotOf(hourIn('Asia/Shanghai'))), sh);
  check('时区自洽：America/New_York 的日期与时段同时区一致',
    ny.includes(dateIn('America/New_York')) && ny.includes(slotOf(hourIn('America/New_York'))), ny);
  check('时区自洽：UTC 的日期与时段同时区一致',
    utc.includes(dateIn('UTC')) && utc.includes(slotOf(hourIn('UTC'))), utc);

  // 边界：tz 缺失时不得崩，且必须仍返回一行锚点（安全降级）
  const noTz = callWith(null);
  check('安全降级：birthTimezone 缺失时仍返回有效锚点',
    /现在的现实日期/.test(noTz), noTz);
})();

console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
process.exit(failures ? 1 : 0);
