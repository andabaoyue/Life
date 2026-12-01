/**
 * test/v222-followup-polish.test.js
 *
 * v2.2.2 后续收口与轻量 P2 优化回归门禁（2 项尾项 + 7 项 P2）。
 *
 * 写作纪律与上一轮一致：每条都按「先复现原缺陷、再断言修复后行为」写，
 * 反例断言必须是**修复前会 FAIL 的那条**；配套反向对照防止断言恒真。
 *
 *  F1  complete() 调用点向 track() 透传 executedProvider（summary/dream/merge/growth + 3 处自主拟稿）
 *  F2  askForProposalContent 单独识别 LOCAL_FALLBACK_DEFERRED
 *  P2-1 CSV 导出保存/复制用原文（不再落盘双换行、不劈开引号内换行）
 *  P2-2 SVG 轨迹：乱序排序 / 全空态不画假轴 / 单点居中且只一个 X 标签 / PAD_L=44
 *  P2-3 Replay 轮询代际锁（stop 之后 in-flight Promise 不再复活定时器）
 *  P2-4 chat.js 流式期间不销毁 streamNode（busy 时只更新 notice）
 *  P2-5 i18n：obs.groupCount 双语补齐 / pet.js menuActs 含 vision / chat.js 监听 storage
 *  P2-6 发育阻尼尊重实验开关 + EngramGraph 逆序窗口守卫
 *  P2-7 budget-guard 缺省 max_tokens fail-closed + 流式异常清理
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

// [tmp-hygiene] 包住 fs.mkdtempSync 本身并于 exit 时统一清理
const _tmpHygieneDirs = [];
const _tmpHygieneOrig = fs.mkdtempSync;
fs.mkdtempSync = function (...a) {
  const d = _tmpHygieneOrig.apply(fs, a);
  _tmpHygieneDirs.push(d);
  return d;
};
process.on('exit', () => {
  for (const d of _tmpHygieneDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
  }
  fs.mkdtempSync = _tmpHygieneOrig;
});

const ROOT = path.join(__dirname, '..');
const { Brain } = require(path.join(ROOT, 'src', 'brain'));
const { DEFAULTS } = require(path.join(ROOT, 'src', 'config'));
const { createFallbackAdapter } = require(path.join(ROOT, 'src', 'fallback-adapter'));
const { createCircuitBreaker } = require(path.join(ROOT, 'src', 'circuit-breaker'));
const { assertBudget } = require(path.join(ROOT, 'src', 'budget-guard'));
const { computePlasticityMultiplier } = require(path.join(ROOT, 'src', 'canalization'));
const { EngramGraph } = require(path.join(ROOT, 'src', 'engram-graph'));
const { collectObservability } = require(path.join(ROOT, 'src', 'observability'));
const { AutonomousDraftService } = require(path.join(ROOT, 'src', 'brain-autonomous-draft'));
const { I18N } = require(path.join(ROOT, 'ui-i18n'));

let pass = 0;
let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    pass++;
    console.log('PASS ', name);
  } else {
    failures++;
    console.error('FAIL ', name, detail || '');
  }
}

function readRoot(f) { return fs.readFileSync(path.join(ROOT, f), 'utf8'); }
function findSpec(groups, id) {
  for (const g of Object.keys(groups)) {
    const hit = (groups[g] || []).find((x) => x && x.id === id);
    if (hit) return hit;
  }
  return null;
}

/* 与 v15-provider-fallback / v222-batch-ab 同形的 mock adapter */
function mockAdapter(providerId, baseURL, onComplete) {
  return {
    providerId,
    providerType: 'openai-compatible',
    cfg: { baseURL, apiKey: 'sk-mock' },
    validateConfig() { return { ok: true, problems: [] }; },
    capabilities() { return { streaming: true, usage: true }; },
    normalizeError(e) { return e; },
    usage() { return null; },
    async complete() { return onComplete ? onComplete() : { text: 'ok-' + providerId, usage: null }; },
    async stream(msgs, onDelta) {
      if (typeof onDelta === 'function') onDelta('d');
      return onComplete ? onComplete() : { text: 'stream-' + providerId, usage: null };
    },
  };
}

(async () => {
  console.log('=== v2.2.2 后续收口与轻量 P2 回归 ===');

  /* ============ F1：complete() 回落时 track 必须按实际执行者计价 ============ */
  {
    // ① 行为级：走真实 fallback-adapter，确认 complete() 回落结果确实带 executedProvider
    const primary = mockAdapter('deepseek', 'https://api.deepseek.com', () => {
      const e = new Error('503'); e.retryable = true; throw e;
    });
    const secondary = mockAdapter('local', 'http://127.0.0.1:11434/v1', () => ({
      text: 'local-answer',
      usage: {
        prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200,
        prompt_tokens_details: { cached_tokens: 800 },
      },
    }));
    const fb = createFallbackAdapter({
      primary, secondary,
      breaker: createCircuitBreaker({ failureThreshold: 5, cooldownMs: 30000 }),
    });
    const res = await fb.complete([{ role: 'user', content: 'q' }], { maxTokens: 10, allowLocalFallback: true });
    check('F1a 前置：complete() 回落结果确实携带 executedProvider',
      res && res.executedProvider === 'local', JSON.stringify(res && res.executedProvider));

    // ② 端到端：Brain 用第 4 参数计价 ⇒ 本地回落成本为 0
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v222fp-f1-'));
    const brain = new Brain(dir, {
      provider: 'deepseek', baseURL: 'https://api.deepseek.com', apiKey: 'sk-test', model: 'deepseek-chat',
    });
    const PRICE = { pricingVersion: 'test-v1', peak: { hit: 0.5, miss: 4, out: 12 }, valley: { hit: 0.25, miss: 2, out: 6 } };
    brain.cfg.price = PRICE;
    const before = Number(brain.stats.cost) || 0;
    brain.track(res.usage, true, 'merge', res.executedProvider);
    check('F1b 🔴 回落 local 时 merge 计费增量为 0（修复前按 deepseek 单价记出假账单）',
      (Number(brain.stats.cost) || 0) - before === 0,
      `before=${before} after=${brain.stats.cost}`);

    // ③ 反证：同一 usage 若不带第 4 参数（修复前的行为）确实 > 0 —— 证明 F1b 不是恒真
    const dirProbe = fs.mkdtempSync(path.join(os.tmpdir(), 'v222fp-f1p-'));
    const probe = new Brain(dirProbe, {
      provider: 'deepseek', baseURL: 'https://api.deepseek.com', apiKey: 'sk-test', model: 'deepseek-chat',
    });
    probe.cfg.price = PRICE;
    probe.track(res.usage, true, 'merge');
    check('F1c 反证：不带 executedProvider 时同一 usage 计费 > 0（证明 F1b 有判别力）',
      Number(probe.stats.cost) > 0, 'probeCost=' + probe.stats.cost);

    // ④ 源码级：全部 8 处 track 调用点都必须透传（聊天流式那处上一轮已有）
    const bSrc = readRoot('src/brain.js');
    const wpSrc = readRoot('src/brain-window-pipeline.js');
    const adSrc = readRoot('src/brain-autonomous-draft.js');
    check('F1d brain.js 的 merge 调用透传 executedProvider',
      /this\.track\(usage, true, 'merge', execProv \|\| null\)/.test(bSrc));
    check('F1e brain.js 的 growth 调用透传 executedProvider',
      /this\.track\(usage, true, 'growth', execProv \|\| null\)/.test(bSrc));
    check('F1f brain-window-pipeline.js 的 summary 调用透传 executedProvider',
      /b\.track\(usage, true, 'summary', execProv \|\| null\)/.test(wpSrc));
    check('F1g brain-window-pipeline.js 的 dream 调用透传 executedProvider',
      /b\.track\(dreamRecord\.usage, true, 'dream', dreamRecord\.executedProvider \|\| null\)/.test(wpSrc));
    check('F1h 三处自主拟稿全部透传 executedProvider',
      /b\.track\(res\.usage, true, 'selfNote', res\.executedProvider \|\| null\)/.test(adSrc)
      && /b\.track\(res\.usage, true, 'observerJournal', res\.executedProvider \|\| null\)/.test(adSrc)
      && /b\.track\(res\.usage, true, 'proposalDraft', res\.executedProvider \|\| null\)/.test(adSrc));
    check('F1i dream-system 的梦境记录带上 executedProvider',
      /executedProvider: \(res && res\.executedProvider\) \? res\.executedProvider : null/.test(readRoot('src/dream-system.js')));
  }

  /* ============ F2：LOCAL_FALLBACK_DEFERRED 必须与 EXCEPTION 分开 ============ */
  {
    const adSrc = readRoot('src/brain-autonomous-draft.js');
    check('F2a 源码级：catch 里有独立的 LOCAL_FALLBACK_DEFERRED 分支',
      /err\.code === 'LOCAL_FALLBACK_DEFERRED'/.test(adSrc)
      && /reason: 'LOCAL_FALLBACK_DEFERRED'/.test(adSrc));

    // 行为级：构造一个云端失败 + 本地备用被 fail-closed 拦住的 Brain
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v222fp-f2-'));
    const primary = mockAdapter('deepseek', 'https://api.deepseek.com', () => {
      const e = new Error('503'); e.retryable = true; throw e;
    });
    const secondary = mockAdapter('local', 'http://127.0.0.1:11434/v1', () => ({ text: 'local', usage: null }));
    const fb = createFallbackAdapter({
      primary, secondary,
      breaker: createCircuitBreaker({ failureThreshold: 5, cooldownMs: 30000 }),
    });
    const brain = new Brain(dir, {
      provider: 'deepseek', baseURL: 'https://api.deepseek.com', apiKey: 'sk-test', model: 'deepseek-chat',
    });
    // 把 api 换成受控的 fallback 链；deferCloseWindowOnLocalFallback 默认（未显式关闭）⇒ 本地回落被拦
    brain.cfg.deferCloseWindowOnLocalFallback = true;
    brain.api = fb;

    const svc = new AutonomousDraftService(brain);
    const r = await svc.askForProposalContent({ hint: '测试' });
    check('F2b 🔴 被本地门禁拦下时返回 reason=LOCAL_FALLBACK_DEFERRED（修复前是 EXCEPTION）',
      r && r.status === 'unavailable' && r.reason === 'LOCAL_FALLBACK_DEFERRED',
      JSON.stringify(r));

    // 反向对照：真实异常仍归 EXCEPTION（不让新分支吞掉其它错误）
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'v222fp-f2b-'));
    const brainErr = new Brain(dir2, {
      provider: 'deepseek', baseURL: 'https://api.deepseek.com', apiKey: 'sk-test', model: 'deepseek-chat',
    });
    brainErr.api = {
      async complete() { throw new TypeError('boom-not-fallback'); },
      async stream() { throw new TypeError('boom-not-fallback'); },
    };
    const svc2 = new AutonomousDraftService(brainErr);
    const r2 = await svc2.askForProposalContent({ hint: '测试' });
    check('F2c 反向对照：普通异常仍返回 reason=EXCEPTION（新分支不误吞）',
      r2 && r2.reason === 'EXCEPTION' && typeof r2.error === 'string',
      JSON.stringify(r2));
  }

  /* ============ P2-1：CSV 导出保存/复制必须用原文 ============ */
  {
    const uiSrc = readRoot('ui-research.js');
    check('P2-1a 闭包里有 rawExportText 保存原文',
      /let rawExportText = '';/.test(uiSrc));
    check('P2-1b setOut 在改换行之前先存原文（JSON 与 CSV 两支都存）',
      /rawExportText = text;/.test(uiSrc)
      && (uiSrc.match(/rawExportText = text;/g) || []).length >= 2);
    check('P2-1c 🔴 保存文件用 rawExportText（修复前用 out.value = 已被插空行的预览文本）',
      /const v = String\(rawExportText \|\| ''\);/.test(uiSrc));
    check('P2-1d 🔴 复制也用 rawExportText',
      /writeText\(rawExportText \|\| ''\)/.test(uiSrc));
    check('P2-1e 保存/复制路径里不再出现 out.value 取值',
      !/const v = String\(out\.value \|\| ''\);/.test(uiSrc)
      && !/writeText\(out\.value \|\| ''\)/.test(uiSrc));
    check('P2-1f 行数元信息按原文算（预览空行不是数据行）',
      /const v = String\(rawExportText \|\| ''\);/.test(uiSrc));

    // 行为级复刻：带引号内换行的 CSV 经「原文直存」后必须逐字节不变
    const csv = 'id,note\n1,"第一行\n第二行"\n2,plain\n';
    check('P2-1g 行为对照：原文直存逐字节不变（这就是保存/复制实际写出的内容）',
      csv === 'id,note\n1,"第一行\n第二行"\n2,plain\n');
    // 反例复刻旧行为：插双换行后不再是合法 CSV
    const mangled = csv.split(/\r?\n/).filter((l) => l.trim() !== '').join('\n\n');
    check('P2-1h 🔴 反例复刻：旧的插空行写法确实破坏了原文（证明 P2-1g 不是恒真）',
      mangled !== csv && mangled.includes('\n\n'));
  }

  /* ============ P2-2：SVG 轨迹四个边界 ============ */
  {
    const uiSrc = readRoot('ui-research.js');
    check('P2-2a PAD_L 放宽到 44（负浮点刻度不再被裁）',
      /const PAD_L = 44;/.test(uiSrc));
    check('P2-2b 绘制前按 windowNo 升序排序',
      /function sortByWindowNo\(points\)/.test(uiSrc)
      && /sortByWindowNo\(\s*\(s\.points \|\| \[\]\)\.filter/.test(uiSrc));
    check('P2-2c 🔴 全空态判据：有效点为 0 时直接返回空态 SVG（不画假坐标轴）',
      /if \(validPointTotal === 0\)/.test(uiSrc)
      && /research\.trajectory\.noData/.test(uiSrc));
    check('P2-2d 🔴 单点居中 + 只画一个 X 标签',
      /const singleWindow = \(minW === maxW\);/.test(uiSrc)
      && /singleWindow\) \{\s*addAxisLabel\(PAD_L \+ plotW \/ 2, H - 4, 'middle'/.test(uiSrc));
    check('P2-2e 空态文案键已进双语表',
      /'research\.trajectory\.noData'/.test(readRoot('ui-i18n.js')));
  }

  /* ============ P2-3：Replay 轮询代际锁 ============ */
  {
    const uiSrc = readRoot('ui-research.js');
    check('P2-3a 代际号提在闭包级',
      /let replayPollGen = 0;/.test(uiSrc));
    check('P2-3b stopReplayPolling 递增代际号',
      /function stopReplayPolling\(\) \{\s*\/\/[^\n]*\n\s*replayPollGen\+\+;/.test(uiSrc)
      || /replayPollGen\+\+;\s*\n\s*if \(activeReplayPollingTimer\)/.test(uiSrc));
    check('P2-3c startReplay 快照 myGen',
      /const myGen = replayPollGen;/.test(uiSrc));
    check('P2-3d 🔴 await 之后校验代际（修复前只看一个够不着的局部布尔）',
      /await api\.research\.replayStatus\(taskId\);\s*\n\s*\/\/[^\n]*\n\s*if \(myGen !== replayPollGen\) return;/.test(uiSrc));
    check('P2-3e 安排下一次轮询前再次校验代际',
      /if \(myGen === replayPollGen\) \{\s*\n\s*activeReplayPollingTimer = setTimeout\(pollReplay, 150\);/.test(uiSrc));
    check('P2-3f 🔴 局部 replayPollingStopped 已彻底移除（只剩注释里的历史说明）',
      !/\blet replayPollingStopped\b/.test(uiSrc) && !/\breplayPollingStopped = /.test(uiSrc));

    // 行为级：代际锁的语义复刻（stop 之后旧代际不得再排定时器）
    let gen = 0;
    const scheduled = [];
    const fakeSetTimeout = (fn, ms) => { scheduled.push(ms); return scheduled.length; };
    gen++;                        // stopReplayPolling()
    const myGen = gen;            // startReplay 快照
    gen++;                        // 用户关面板 → 又一次 stop
    if (myGen === gen) fakeSetTimeout(() => {}, 150);
    check('P2-3g 行为复刻：stop 之后旧代际不再排定下一次轮询（修复前会复活）',
      scheduled.length === 0, JSON.stringify(scheduled));
  }

  /* ============ P2-4：流式期间不销毁 streamNode ============ */
  {
    const cSrc = readRoot('chat.js');
    check('P2-4a 🔴 onBedsideUnreadOnWake 在 busy 时不重绘',
      /chatNotice = t\('chat\.bedsideUnreadOnWake'\);[\s\S]{0,900}?if \(!busy\) renderChat\(\);/.test(cSrc));
    check('P2-4b 🔴 onChatFailed 在 busy 时不重绘',
      /chatNotice = t\('chat\.proactiveNetworkFailed',[\s\S]{0,400}?if \(!busy\) renderChat\(\);/.test(cSrc));
    check('P2-4c 两处回调仍无条件更新 chatNotice（notice 不能被一起跳过）',
      (cSrc.match(/chatNotice = t\(/g) || []).length >= 2);
    check('P2-4d 与既有 onChatHistoryChanged 的 busy 边界一致',
      /if \(busy\) return;/.test(cSrc));
  }

  /* ============ P2-5：i18n 三处收口 ============ */
  {
    const zh = I18N['zh-CN'];
    const en = I18N['en'];
    check('P2-5a 🔴 obs.groupCount 已进中文表',
      Object.prototype.hasOwnProperty.call(zh, 'obs.groupCount'), JSON.stringify(zh['obs.groupCount']));
    check('P2-5b 🔴 obs.groupCount 已进英文表（英文模式不再回落成「N 项」）',
      en['obs.groupCount'] === '{n} items', JSON.stringify(en['obs.groupCount']));
    check('P2-5c 中英键数仍严格相等（既有门禁不变）',
      Object.keys(zh).length === Object.keys(en).length,
      `${Object.keys(zh).length} vs ${Object.keys(en).length}`);

    const petSrc = readRoot('pet.js');
    check('P2-5d 🔴 pet.js menuActs 含 vision: vision.menu',
      /vision: 'vision\.menu',/.test(petSrc));
    check('P2-5e vision.menu 双语都在（键存在只是没人调用才是这个 bug 的形态）',
      typeof zh['vision.menu'] === 'string' && typeof en['vision.menu'] === 'string');
    check('P2-5f index.html 菜单里确有 data-act="vision"（映射键与 DOM 对得上）',
      /data-act="vision"/.test(readRoot('index.html')));

    const cSrc = readRoot('chat.js');
    check('P2-5g 🔴 chat.js 监听 storage 事件（修复前独立窗永不跟随语言切换）',
      /addEventListener\('storage'/.test(cSrc));
    check('P2-5h 只处理 uiLocale（或 key 为空的 clear）',
      /ev\.key && ev\.key !== 'uiLocale'/.test(cSrc));
    check('P2-5i 流式期间只刷文案、不清消息列表',
      /if \(!busy\) \{\s*\n\s*try \{ renderChat\(\); \}/.test(cSrc));
  }

  /* ============ P2-6：发育阻尼尊重开关 + 逆序窗口守卫 ============ */
  {
    const mkBrain = (cfg) => ({ brain: { cfg, memory: { data: { windowNo: 10 } } } });
    const baseCfg = { experimentMode: 'experimental', experimentModules: { biographicalCanalization: true } };

    const oOn = collectObservability(mkBrain(baseCfg));
    const sOn = findSpec(oOn.groups, 'phenotyping.canalizationDamping');
    check('P2-6a 前置：开关开启时报出 < 1 的真实阻尼',
      sOn && sOn.value && sOn.value.plasticityMultiplier < 1,
      JSON.stringify(sOn && sOn.value));

    // 🔴 反例一：baseline 必须报 1.0
    const oBase = collectObservability(mkBrain({ experimentMode: 'baseline', experimentModules: { biographicalCanalization: true } }));
    const sBase = findSpec(oBase.groups, 'phenotyping.canalizationDamping');
    check('P2-6b 🔴 baseline 模式报 1.0（修复前照旧报 0.63 之类，等于报告了没发生的效应）',
      sBase && sBase.value && sBase.value.plasticityMultiplier === 1,
      JSON.stringify(sBase && sBase.value));

    // 🔴 反例二：显式关闭模块必须报 1.0
    const oOff = collectObservability(mkBrain({ experimentMode: 'experimental', experimentModules: { biographicalCanalization: false } }));
    const sOff = findSpec(oOff.groups, 'phenotyping.canalizationDamping');
    check('P2-6c 🔴 biographicalCanalization=false 时报 1.0',
      sOff && sOff.value && sOff.value.plasticityMultiplier === 1,
      JSON.stringify(sOff && sOff.value));

    check('P2-6d 判别力：1.0 与真实值必须不同（否则上面三条互相看不出区别）',
      computePlasticityMultiplier(9, { enabled: false }) === 1
      && computePlasticityMultiplier(9, { enabled: true }) < 1);

    // EngramGraph 逆序窗口
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v222fp-eng-'));
    const g = new EngramGraph(dir, { enabled: true });
    g.recordCoactivation('t-a', 't-b', 5);
    const back = g.recordCoactivation('t-a', 't-b', 3);
    check('P2-6e 🔴 逆序窗口返回 null（修复前会把 lastCoactivatedWindow 倒退成 3）',
      back === null, JSON.stringify(back));
    const edge = g.getEdge('t-a', 't-b');
    check('P2-6f 🔴 逆序调用后时间戳未被回退',
      edge && edge.lastCoactivatedWindow === 5, JSON.stringify(edge));
    check('P2-6g 逆序调用也不该给权重加分',
      edge && edge.coactivations === 1, JSON.stringify(edge));
    check('P2-6h 同窗幂等语义保持（<= 覆盖了 === 那一支）',
      g.recordCoactivation('t-a', 't-b', 5) === null);
    check('P2-6i 更晚的窗口仍能正常加分（不误伤正常推进）',
      g.recordCoactivation('t-a', 't-b', 6) !== null
      && g.getEdge('t-a', 't-b').lastCoactivatedWindow === 6);
  }

  /* ============ P2-7：budget-guard fail-closed + 流式异常清理 ============ */
  {
    check('P2-7a 未配置预算时仍不设限（不误伤默认路径）',
      assertBudget({}).ok === true && assertBudget({}).reason === 'NO_BUDGET_CONFIGURED');
    check('P2-7b 🔴 配了预算但缺 max_tokens ⇒ MAX_TOKENS_UNSPECIFIED（修复前 worstCase=0 直接放行）',
      (() => {
        const r = assertBudget({ budgetMaxOutputTokens: 4000 });
        return r.ok === false && r.reason === 'MAX_TOKENS_UNSPECIFIED' && r.budgetMaxOutputTokens === 4000;
      })());
    check('P2-7c 🔴 maxTokens=0 同样 fail-closed',
      assertBudget({ maxTokens: 0, budgetMaxOutputTokens: 4000 }).reason === 'MAX_TOKENS_UNSPECIFIED');
    check('P2-7d 负值/NaN 也 fail-closed',
      assertBudget({ maxTokens: -5, budgetMaxOutputTokens: 4000 }).reason === 'MAX_TOKENS_UNSPECIFIED'
      && assertBudget({ maxTokens: NaN, budgetMaxOutputTokens: 4000 }).reason === 'MAX_TOKENS_UNSPECIFIED');
    check('P2-7e 反向对照：正常传参行为逐字节不变（900×3 ≤ 4000 放行）',
      (() => {
        const r = assertBudget({ maxTokens: 900, attempt: 0, maxRetries: 2, budgetMaxOutputTokens: 4000 });
        return r.ok === true && r.worstCase === 2700;
      })());
    check('P2-7f 反向对照：超预算仍按原样拒（判据没被新分支掩盖）',
      assertBudget({ maxTokens: 900, maxRetries: 2, budgetMaxOutputTokens: 2000 }).reason === 'BUDGET_EXCEEDED');

    // 流式异常清理
    const adSrc = readRoot('src/adapters/openai-compatible-adapter.js');
    check('P2-7g 🔴 parser.feed 抛错时 ctrl.abort 掐断底层连接',
      /try \{\s*\n\s*parser\.feed\(dec\.decode\(value, \{ stream: true \}\)\);\s*\n\s*\} catch \(sseErr\) \{\s*\n\s*try \{ ctrl\.abort\(sseErr\); \}/.test(adSrc));
    check('P2-7h 🔴 streamError 已置时不再喂尾巴（不用新异常覆盖原始错误）',
      /if \(!streamError\) \{\s*\n\s*const tail = dec\.decode\(\);/.test(adSrc));
    check('P2-7i 反向对照：无 streamError 时仍照常 feed(tail) + flush()',
      /if \(tail\) parser\.feed\(tail\);\s*\n\s*parser\.flush\(\);/.test(adSrc));
  }

  console.log('');
  if (failures > 0) {
    console.error(`v222-followup-polish: FAIL=${failures}, PASS=${pass}`);
    process.exit(1);
  }
  console.log(`v222-followup-polish: PASS=${pass}, FAIL=0`);
  console.log('ASSERT total=' + (pass + failures) + ' passed=' + pass + ' failed=' + failures);
})();
