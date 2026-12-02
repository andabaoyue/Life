/**
 * test/v2222221-brain-routing-hardening.test.js
 *
 * Life v2.2.2.2.2.1 工程债与 CI 维护专项回归测试（16 项）：
 *   1. A4①：localOfflineNotice 冷却到期后不再误注入半开云端探测请求（4 项）
 *   2. A4②：Brain.ask() 入口快照 requestWindowNo 防中途关窗漂移（4 项）
 *   3. A4③：readBodyCapped truncate 分支按字符截断不切坏中文多字节（1 项）
 *   4. A4④：Brain.refreshConfig() 路由变化重建 Adapter/熔断器与在飞延后（5 项）
 *   5. 8.8：.github/workflows/ci.yml Actions 全量钉死 40 位 SHA 且双 Job 一致（2 项）
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { DEFAULTS } = require('../src/config');
const { Brain } = require('../src/brain');
const { createCircuitBreaker } = require('../src/circuit-breaker');
const { createFallbackAdapter } = require('../src/fallback-adapter');
const { readBodyCapped } = require('../src/openai-transport');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}

const tempDirs = [];
function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v2222221-'));
  tempDirs.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of tempDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

(async () => {
  console.log('--- Test Suite: v2.2.2.2.2.1 Brain Routing Hardening & CI Actions SHA ---');

  /* ============ 一、A4① localOfflineNotice 冷却恢复判定（4 项） ============ */
  function buildNoticeBrain(mode = 'experimental') {
    let fakeNow = 10000;
    const dir = tmpDir();
    const b = new Brain(dir, {
      ...DEFAULTS,
      apiKey: 'sk-a41-test',
      keepTailMessages: 0,
      experimentMode: mode
    });
    let primaryMsgs = null;
    let localMsgs = null;
    let primaryFail = false;

    const breaker = createCircuitBreaker({
      failureThreshold: 1,
      cooldownMs: 5000,
      now: () => fakeNow
    });
    const primary = {
      providerId: 'deepseek',
      providerType: 'cloud-direct',
      cfg: { provider: 'deepseek', baseURL: 'https://api.deepseek.com', model: 'deepseek-flash' },
      stream: async (msgs, onDelta) => {
        primaryMsgs = msgs;
        if (primaryFail) {
          const err = new Error('cloud down');
          err.retryable = true;
          throw err;
        }
        onDelta('云端恢复');
        return { text: '云端恢复', observedModel: 'deepseek-flash', usage: { prompt_tokens: 10, completion_tokens: 4 } };
      },
      complete: async () => ({ text: '{}', usage: {} })
    };
    const localSec = {
      providerId: 'local',
      providerType: 'local',
      cfg: { provider: 'local', baseURL: 'http://127.0.0.1:11434/v1', model: 'qwen2.5' },
      stream: async (msgs, onDelta) => {
        localMsgs = msgs;
        onDelta('本地陪伴');
        return { text: '本地陪伴', observedModel: 'qwen2.5', usage: { prompt_tokens: 10, completion_tokens: 4 } };
      },
      complete: async () => ({ text: '{}', usage: {} })
    };

    b.providerBreaker = breaker;
    b.api = createFallbackAdapter({
      primary,
      secondary: localSec,
      breaker,
      onFallback: (info) => b._noteFallback(info)
    });

    return {
      b,
      breaker,
      setNow: (t) => { fakeNow = t; },
      setPrimaryFail: (v) => { primaryFail = v; },
      getPrimaryMsgs: () => primaryMsgs,
      getLocalMsgs: () => localMsgs
    };
  }

  // 1. 熔断 open 且冷却未到期 -> isPrimaryDegraded() === true，且本地轮注入 localOfflineNotice
  const n1 = buildNoticeBrain('experimental');
  n1.setPrimaryFail(true);
  await n1.b.ask('第一轮触发熔断', () => {});
  const degradedCooling = n1.b.api.isPrimaryDegraded();
  await n1.b.ask('第二轮冷却中走本地', () => {});
  const coolingUser = n1.getLocalMsgs()[n1.getLocalMsgs().length - 1].content;
  check('1 A4① 熔断 open 且冷却未到期时 isPrimaryDegraded=true 并注入离线告知',
    degradedCooling === true && coolingUser.includes('【系统环境事实】当前云端链路暂不可用'),
    `degraded=${degradedCooling}`);

  // 2. 冷却已到期（fakeNow >= cooldownUntil）-> 即将走云端半开探测，isPrimaryDegraded=false，不注入离线告知
  n1.setNow(20000);
  const degradedExpired = n1.b.api.isPrimaryDegraded();
  n1.setPrimaryFail(false);
  await n1.b.ask('第三轮冷却到期走云端探测', () => {});
  const probeUser = n1.getPrimaryMsgs()[n1.getPrimaryMsgs().length - 1].content;
  check('2 A4① 冷却到期将走云端半开探测时 isPrimaryDegraded=false 且不注入离线告知',
    degradedExpired === false && !probeUser.includes('【系统环境事实】当前云端链路暂不可用'),
    `degradedExpired=${degradedExpired}`);

  // 3. half-open（探测中）与 closed 均不报降级
  let tHalf = 20000;
  const probeBreaker = createCircuitBreaker({ failureThreshold: 1, cooldownMs: 5000, now: () => tHalf });
  probeBreaker.recordFailure();
  const fakeApiHalf = createFallbackAdapter({
    primary: { cfg: { baseURL: 'https://api.deepseek.com' } },
    secondary: { cfg: { baseURL: 'http://127.0.0.1:11434/v1' } },
    breaker: probeBreaker
  });
  tHalf = 26000;
  probeBreaker.allowAttempt(); // 冷却到期，正式转为 half-open
  const enteredHalfOpen = probeBreaker.getState().state === 'half-open';
  const halfOpenDegraded = fakeApiHalf.isPrimaryDegraded();
  probeBreaker.recordSuccess(); // 转为 closed
  const closedDegraded = fakeApiHalf.isPrimaryDegraded();
  check('3 A4① half-open 与 closed 状态下 isPrimaryDegraded 均为 false',
    enteredHalfOpen && probeBreaker.getState().state === 'closed' && halfOpenDegraded === false && closedDegraded === false,
    `enteredHalfOpen=${enteredHalfOpen}, halfOpen=${halfOpenDegraded}, closed=${closedDegraded}`);

  // 4. baseline 模式下冷却期内行为不变（仍诚实注入离线事实行）
  const nBase = buildNoticeBrain('baseline');
  nBase.setPrimaryFail(true);
  await nBase.b.ask('基线第一轮触发熔断', () => {});
  await nBase.b.ask('基线第二轮冷却中', () => {});
  const baseCoolingUser = nBase.getLocalMsgs()[nBase.getLocalMsgs().length - 1].content;
  check('4 A4① baseline 模式下冷却期内仍正常注入离线事实行',
    baseCoolingUser.includes('【系统环境事实】当前云端链路暂不可用'));

  /* ============ 二、A4② Brain.ask() 入口 requestWindowNo 快照（4 项） ============ */
  function buildAskWindowBrain() {
    const dir = tmpDir();
    const b = new Brain(dir, {
      ...DEFAULTS,
      apiKey: 'sk-a42-test',
      keepTailMessages: 0,
      experimentMode: 'experimental'
    });
    b.api.stream = async (_msgs, onDelta) => {
      onDelta('好呀');
      return { text: '好呀', observedModel: 'deepseek-flash', usage: { prompt_tokens: 10, completion_tokens: 2 } };
    };
    return b;
  }

  // 5. 正常单轮：5 处用同一窗口号
  const wNorm = buildAskWindowBrain();
  wNorm.memory.data.windowNo = 7;
  const seenNorm = {};
  const origReactNorm = wNorm.memory.reactivateByContext.bind(wNorm.memory);
  wNorm.memory.reactivateByContext = (txt, win) => {
    seenNorm.reactivateWin = win;
    origReactNorm(txt, win);
    return [{ traceId: 'tr-n1', sourceWindowNo: 2, tier: 'DORMANT' }];
  };
  wNorm.memory.triggerInvoluntaryRecall = (win) => { seenNorm.invWin = win; return null; };
  wNorm.memory.takeAssociativeCue = (win) => { seenNorm.cueWin = win; return '【联想浮现】第 2 段'; };
  wNorm.memory.consumeLastHop2Observation = () => ({ hop2HitCount: 1, dormantHop2Count: 1, queuedCueWindowNo: 2, cueBlockedByWindowFlood: false, sourceWindowNo: 2 });
  await wNorm.ask('正常单轮窗口一致性', () => {});
  const telNorm = fs.readFileSync(wNorm.telemetryPath, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const reconNorm = telNorm.find((r) => r.recordType === 'reconsolidation_candidate_observed');
  const assocNorm = telNorm.find((r) => r.recordType === 'associative_cue_observed');
  check('5 A4② 正常单轮 ask() 内 5 处均使用同一窗口号 7',
    seenNorm.reactivateWin === 7 && reconNorm?.reactivatedWindowNo === 7 && seenNorm.invWin === 7
    && seenNorm.cueWin === 7 && assocNorm?.windowNo === 7,
    JSON.stringify({ ...seenNorm, recon: reconNorm?.reactivatedWindowNo, assoc: assocNorm?.windowNo }));

  // 6. 模拟中途关窗（reactivateByContext 内把 memory.data.windowNo 从 5 推进到 6），后 4 处仍全用旧窗口号 5
  const wDrift = buildAskWindowBrain();
  wDrift.memory.data.windowNo = 5;
  const seenDrift = {};
  wDrift.memory.reactivateByContext = (_txt, win) => {
    seenDrift.reactivateWin = win;
    // 模拟异步期间并发关窗推进到 W6
    wDrift.memory.data.windowNo = 6;
    return [{ traceId: 'tr-d1', sourceWindowNo: 1, tier: 'FADING' }];
  };
  wDrift.memory.triggerInvoluntaryRecall = (win) => { seenDrift.invWin = win; return null; };
  wDrift.memory.takeAssociativeCue = (win) => { seenDrift.cueWin = win; return '【联想浮现】第 1 段'; };
  wDrift.memory.consumeLastHop2Observation = () => ({ hop2HitCount: 1, dormantHop2Count: 1, queuedCueWindowNo: 1, cueBlockedByWindowFlood: false, sourceWindowNo: 1 });
  await wDrift.ask('中途关窗防漂移', () => {});
  const telDrift = fs.readFileSync(wDrift.telemetryPath, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const reconDrift = telDrift.find((r) => r.recordType === 'reconsolidation_candidate_observed');
  const assocDrift = telDrift.find((r) => r.recordType === 'associative_cue_observed');
  check('6 A4② 模拟中途关窗 (5->6) 后 5 处仍锁定入口快照 5',
    seenDrift.reactivateWin === 5 && reconDrift?.reactivatedWindowNo === 5 && seenDrift.invWin === 5
    && seenDrift.cueWin === 5 && assocDrift?.windowNo === 5,
    JSON.stringify({ ...seenDrift, recon: reconDrift?.reactivatedWindowNo, assoc: assocDrift?.windowNo }));

  // 7. 真实 triggerInvoluntaryRecall 在模拟关窗后仍被同窗门禁（lastInvoluntaryWindow === 5）挡住
  const wGate = buildAskWindowBrain();
  wGate.memory.data.windowNo = 5;
  wGate.memory.data.windows.push({ no: 1, text: '窗一往事', turns: 1 });
  wGate.memory.engramManager.registerTrace({ traceId: 'tr-g1', sourceWindowNo: 1, createdWindow: 1 });
  wGate.memory.engramManager.traces.get('tr-g1').tier = 'DORMANT';
  wGate.memory.data.lastInvoluntaryAt = 0;
  wGate.memory.data.lastInvoluntaryWindow = 5; // W5 本窗已触发过一次
  wGate.memory.reactivateByContext = () => {
    wGate.memory.data.windowNo = 6; // 若不快照会变成 6 从而绕过 lastInvoluntaryWindow === 5
    return [];
  };
  let capturedGateUser = '';
  wGate.api.stream = async (msgs, onDelta) => {
    capturedGateUser = msgs[msgs.length - 1].content;
    onDelta('嗯');
    return { text: '嗯', observedModel: 'deepseek-flash', usage: { prompt_tokens: 10, completion_tokens: 1 } };
  };
  await wGate.ask('同窗防洪验证', () => {});
  check('7 A4② 模拟中途关窗后 triggerInvoluntaryRecall 同窗门禁仍有效阻断',
    !capturedGateUser.includes('突然想起') && wGate.memory.data.lastInvoluntaryWindow === 5);

  // 8. data.windowNo 非数字时回落 1，不抛异常
  const wNan = buildAskWindowBrain();
  wNan.memory.data.windowNo = NaN;
  let seenNanWin = null;
  wNan.memory.reactivateByContext = (_txt, win) => { seenNanWin = win; return []; };
  await wNan.ask('非数字窗口号兜底', () => {});
  check('8 A4② data.windowNo 非数字时 requestWindowNo 安全回落 1', seenNanWin === 1, `seen=${seenNanWin}`);

  /* ============ 三、A4③ readBodyCapped truncate 多字节不切坏（1 项） ============ */
  const truncOut = await readBodyCapped(
    { text: async () => '你好世界你好世界' },
    4,
    { truncate: true }
  );
  check('9 A4③ readBodyCapped truncate 分支按字符截断不切坏多字节中文',
    truncOut === '你好世界' && !truncOut.includes('\uFFFD'),
    `truncOut=${truncOut}`);

  /* ============ 四、A4④ refreshConfig() 按路由变化重建 Adapter/熔断器（5 项） ============ */
  function writeCfgFile(dir, overrides) {
    fs.writeFileSync(path.join(dir, 'life-config.json'), JSON.stringify({ ...DEFAULTS, ...overrides }, null, 2));
  }

  // 10. 只改 windowTurns -> 不重建 this.api 与 this.providerBreaker
  const rDir = tmpDir();
  writeCfgFile(rDir, {});
  const rBrain = new Brain(rDir, { ...DEFAULTS, apiKey: 'sk-keep-secret' });
  const apiRef0 = rBrain.api;
  const breakerRef0 = rBrain.providerBreaker;
  writeCfgFile(rDir, { windowTurns: 50 });
  rBrain.refreshConfig();
  check('10 A4④ 仅改非路由项 (windowTurns) 时不重建 this.api 与 providerBreaker',
    rBrain.api === apiRef0 && rBrain.providerBreaker === breakerRef0 && rBrain.memory.windowTurns === 50);

  // 11. 改 provider/baseURL/credentialType -> 重建 this.api，primary 指向新 provider 且 apiKey 保留
  writeCfgFile(rDir, {
    provider: 'custom',
    baseURL: 'https://example.invalid/v1',
    credentialType: 'apiKey',
    model: 'custom-model-1'
  });
  rBrain.refreshConfig();
  const apiRef1 = rBrain.api;
  const breakerRef1 = rBrain.providerBreaker;
  check('11 A4④ 改 provider/baseURL/credentialType 时重建 this.api 且保留 apiKey',
    apiRef1 !== apiRef0 && apiRef1.providerId === 'custom' && apiRef1.cfg.baseURL === 'https://example.invalid/v1' && rBrain.cfg.apiKey === 'sk-keep-secret',
    `providerId=${apiRef1.providerId}`);

  // 12. 改 fallbackCooldownMs -> 重建且新熔断器冷却生效；14. 旧熔断器 open 状态不继承
  rBrain.providerBreaker.recordFailure();
  rBrain.providerBreaker.recordFailure();
  rBrain.providerBreaker.recordFailure(); // 旧 breaker 进入 open
  const oldBreakerWasOpen = rBrain.providerBreaker.getState().state === 'open';
  writeCfgFile(rDir, {
    provider: 'custom',
    baseURL: 'https://example.invalid/v1',
    credentialType: 'apiKey',
    model: 'custom-model-1',
    fallbackFailureThreshold: 1,
    fallbackCooldownMs: 12345
  });
  rBrain.refreshConfig();
  const apiRef2 = rBrain.api;
  const breakerRef2 = rBrain.providerBreaker;
  const freshStateBeforeFail = breakerRef2.getState();
  const tBefore = Date.now();
  breakerRef2.recordFailure();
  const openedState = breakerRef2.getState();
  const cooldownDelta = openedState.cooldownUntil - tBefore;
  check('12 A4④ 改 fallbackCooldownMs/fallbackFailureThreshold 后新熔断器参数立即生效',
    apiRef2 !== apiRef1 && openedState.state === 'open' && cooldownDelta >= 11000 && cooldownDelta <= 14000,
    `delta=${cooldownDelta}`);

  // 13. 有在飞请求时改路由配置 -> 不立即重建，置 pending，在飞完成后自动补建
  const inflightDir = tmpDir();
  writeCfgFile(inflightDir, {});
  const fBrain = new Brain(inflightDir, { ...DEFAULTS, apiKey: 'sk-inflight' });
  let releaseStream;
  const streamReady = new Promise((res) => { releaseStream = res; });
  let streamStartedResolve;
  const streamStarted = new Promise((res) => { streamStartedResolve = res; });
  const fApi0 = fBrain.api;
  fBrain.api.stream = async (_msgs, onDelta) => {
    streamStartedResolve();
    await streamReady;
    onDelta('完成');
    return { text: '完成', observedModel: 'deepseek-flash', usage: { prompt_tokens: 10, completion_tokens: 2 } };
  };
  const askPromise = fBrain.ask('在飞测试', () => {});
  await streamStarted;
  writeCfgFile(inflightDir, {
    provider: 'local',
    baseURL: 'http://127.0.0.1:11434/v1',
    credentialType: 'apiKey',
    model: 'qwen2.5'
  });
  fBrain.refreshConfig();
  const keptDuringInflight = (fBrain.api === fApi0) && (fBrain._pendingApiRebuild === true);
  releaseStream();
  await askPromise;
  const rebuiltAfterInflight = (fBrain.api !== fApi0) && (fBrain._pendingApiRebuild === false) && (fBrain.api.providerId === 'local');
  check('13 A4④ 有在飞请求时延后重建，请求结束后自动完成重建',
    keptDuringInflight && rebuiltAfterInflight,
    `during=${keptDuringInflight}, after=${rebuiltAfterInflight}`);

  check('14 A4④ 重建后 providerBreaker 为全新实例（不继承旧熔断器 open 状态）',
    oldBreakerWasOpen && breakerRef2 !== breakerRef1
    && freshStateBeforeFail.state === 'closed' && freshStateBeforeFail.consecutiveFailures === 0,
    `oldOpen=${oldBreakerWasOpen}, fresh=${freshStateBeforeFail.state}/${freshStateBeforeFail.consecutiveFailures}`);

  /* ============ 五、8.8 CI Actions 升级至 Node 24 SHA 与双 Job 一致性（2 项） ============ */
  const ciText = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
  const usesLines = ciText.split(/\r?\n/).filter((l) => /\buses:\s*/.test(l));
  const allShaPinned = usesLines.length === 5 && usesLines.every((l) => /uses:\s*actions\/[a-z-]+@[0-9a-f]{40}\s*#\s*v7\.\d+\.\d+/.test(l));
  check('15 8.8 ci.yml 全部 5 处 Action 引用均钉死 40 位 SHA 且为 Node 24 主版本线 (# v7.x)',
    allShaPinned,
    `count=${usesLines.length}`);

  const checkoutMatches = [...ciText.matchAll(/uses:\s*(actions\/checkout@[0-9a-f]{40})/g)].map((m) => m[1]);
  const nodeMatches = [...ciText.matchAll(/uses:\s*(actions\/setup-node@[0-9a-f]{40})/g)].map((m) => m[1]);
  check('16 8.8 test 与 package-closure 两个 job 的 checkout 与 setup-node SHA 严格一致',
    checkoutMatches.length === 2 && checkoutMatches[0] === checkoutMatches[1]
    && nodeMatches.length === 2 && nodeMatches[0] === nodeMatches[1],
    `checkout=${checkoutMatches.length}, setup-node=${nodeMatches.length}`);

  console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
  process.exit(failures ? 1 : 0);
})();
