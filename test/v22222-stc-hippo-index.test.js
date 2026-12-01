/**
 * test/v22222-stc-hippo-index.test.js
 *
 * Life v2.2.2.2.2 Batch 1 专项回归测试：
 *   - Phase M1: 突触标记与回溯捕获（STC）、0.35 上限、前向敏化、清醒打标进梦境、关窗真时序
 *   - Phase M2: 海马索引二分图、2 字概念扫描、IDF 阻尼、1~2 跳主动唤醒、与 involuntarySnippet 互斥、SHY 防饱和
 *   - 全局: 配置白名单、C3 停用态隔离、Path-Dependency 第 5 维 Memory Accessibility
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { DEFAULTS, sanitize } = require('../src/config');
const { DEFAULT_EXPERIMENT_MODULES } = require('../src/experiment-types');
const {
  calculateInitialStrength,
  computeEncodingSalience,
  computeEngramDecay,
  EngramTraceManager
} = require('../src/memory-dynamics');
const { EngramGraph, MAX_EDGE_WEIGHT } = require('../src/engram-graph');
const { Memory } = require('../src/memory');
const { Brain } = require('../src/brain');
const { runPathDependencyExperiment } = require('../src/path-dependency');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}

const tempDirs = [];
function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v22222-stc-'));
  tempDirs.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of tempDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

(async () => {
  console.log('--- Test Suite: v2.2.2.2.2 Batch 1 (M1 STC + M2 Hippocampal Indexing) ---');

  /* ============ 1. M1 动态编码显著性与 0.35 上限 ============ */
  const fallbackSalience = computeEncodingSalience();
  check('1a 全信号缺失严格回落 0.10（零回归）', fallbackSalience === 0.1, 'val=' + fallbackSalience);

  const lowSalience = computeEncodingSalience({ arousalVariance: 0, windowTension: 0, gapSurprise: 0 });
  const midNoFwd = computeEncodingSalience({ arousalVariance: 15, windowTension: 0.5, gapSurprise: 1.5 });
  const midWithFwd = computeEncodingSalience({ arousalVariance: 15, windowTension: 0.5, gapSurprise: 1.5, forwardSensitized: true });
  const highSalience = computeEncodingSalience({ arousalVariance: 30, windowTension: 1, gapSurprise: 3, forwardSensitized: true });
  // R1 校准说明：原测试曾误将 0.05 作为平淡基线，实际应与旧固定基线 0.10 对齐（S0=0.60）
  check('1b 高唤醒/高张力/高惊讶度显著性落在 (0.25, 0.35]，平淡基准回落 0.10',
    highSalience > 0.25 && highSalience <= 0.35 && lowSalience === 0.1,
    `low=${lowSalience}, high=${highSalience}`);
  check('1b-edge R1 边界：中等张力 (15, 0.5, 1.5) 单独为 0.225 未达 0.25，叠加前向敏化 (+0.04) 刚好跨过 0.25 (0.265)',
    midNoFwd === 0.225 && midNoFwd < 0.25 && midWithFwd === 0.265 && midWithFwd >= 0.25,
    `mid=${midNoFwd}, midFwd=${midWithFwd}`);

  const s0High = calculateInitialStrength({ salienceBonus: 0.35 });
  check('1c calculateInitialStrength 放宽至 0.35 上限（0.50 + 0.35 = 0.85）', s0High === 0.85, 's0=' + s0High);

  const mgrStc = new EngramTraceManager({ synapticTaggingCapture: true });
  mgrStc.registerTrace({ traceId: 'tr-flat', sourceWindowNo: 1, createdWindow: 1, salienceBonus: lowSalience });
  mgrStc.registerTrace({ traceId: 'tr-hot', sourceWindowNo: 1, createdWindow: 1, salienceBonus: highSalience });
  mgrStc.decayAll(4);
  const sFlat = mgrStc.getTrace('tr-flat').currentStrength;
  const sHot = mgrStc.getTrace('tr-hot').currentStrength;
  check('1d 同等衰减步数后高显著性印痕强度显著高于平淡印痕', sHot > sFlat + 0.15, `flat=${sFlat}, hot=${sHot}`);

  /* ============ 2. M1 邻窗回溯捕获、封顶与反向对照 ============ */
  const mgrCap = new EngramTraceManager({ synapticTaggingCapture: true });
  const w1 = mgrCap.registerTrace({ traceId: 'tr-w1', sourceWindowNo: 1, createdWindow: 1, salienceBonus: 0.05 });
  // 推至 FADING
  mgrCap.decayAll(2);
  const w1Before = mgrCap.getTrace('tr-w1').currentStrength;
  // 低显著性窗 < 0.25 不应捕获
  const noCap = mgrCap.applyRetroactiveCapture(2, 0.20);
  check('2a 反向对照：低显著性窗 (< 0.25) 不触发回溯捕获', noCap.captured.length === 0 && (mgrCap.getTrace('tr-w1').captureBoost || 0) === 0);

  // 高显著性窗 3、4、5 连续触发回溯捕获（邻窗最多累计 2 次 / +0.16 封顶，不伪造 retrievalCount）
  const cap1 = mgrCap.applyRetroactiveCapture(3, 0.31);
  const cap2 = mgrCap.applyRetroactiveCapture(3, 0.31); // 同窗去重
  const cap3 = mgrCap.applyRetroactiveCapture(4, 0.33, [1]);
  const cap4 = mgrCap.applyRetroactiveCapture(5, 0.34, [1]);
  const w1Tr = mgrCap.getTrace('tr-w1');
  check('2b 高显著性窗触发邻窗回溯捕获且同窗去重、累计封顶 +0.16、retrievalCount 仍为 0',
    cap1.captured.includes('tr-w1')
    && cap2.captured.length === 0
    && cap3.captured.includes('tr-w1')
    && cap4.captured.length === 0
    && w1Tr.captureCount === 2
    && w1Tr.captureBoost === 0.16
    && w1Tr.retrievalCount === 0,
    `boost=${w1Tr.captureBoost}, count=${w1Tr.captureCount}`);

  const decWithStc = computeEngramDecay(w1Tr, 4, { ...mgrCap.config, synapticTaggingCapture: true });
  const decWithoutStc = computeEngramDecay(w1Tr, 4, { ...mgrCap.config, synapticTaggingCapture: false });
  check('2c 消融反向：关闭 synapticTaggingCapture 后 computeEngramDecay 旁路 captureBoost',
    decWithStc.currentStrength > decWithoutStc.currentStrength && w1Before > 0,
    `with=${decWithStc.currentStrength}, without=${decWithoutStc.currentStrength}`);

  /* ============ 3. M1 前向敏化、弱时间邻接边与清醒打标接梦境 ============ */
  const memM1Dir = tmpDir();
  const memM1 = new Memory(memM1Dir, {
    memoryDynamics: true,
    engramGraph: true,
    synapticTaggingCapture: true,
    hippocampalIndexing: true
  });
  const snap1 = { activeItems: [{ role: 'user', content: '第一窗高张力对话' }], items: [], drop: 0, len: 0, epoch: 0, snapshotTurnCount: 1 };
  memM1.closeWindow('第一窗摘要', snap1, { encodingSignals: { arousalVariance: 28, windowTension: 0.9, gapSurprise: 2.5 } });
  const trWin1 = memM1.engramManager.getAllTraces().find((t) => t.sourceWindowNo === 1);
  const snap2 = { activeItems: [{ role: 'user', content: '第二窗平淡对话' }], items: [], drop: 0, len: 0, epoch: 0, snapshotTurnCount: 1 };
  memM1.closeWindow('第二窗摘要', snap2, { encodingSignals: { arousalVariance: 0, windowTension: 0, gapSurprise: 0 } });
  const trWin2 = memM1.engramManager.getAllTraces().find((t) => t.sourceWindowNo === 2);
  const temporalEdge = memM1.engramGraph.getEdge(trWin1.traceId, trWin2.traceId);
  // R1 校准说明：原测试曾按 0.05 错误基线写 0.59，校准下限至 0.10 后平淡+前向敏化(+0.04)为 0.50+0.14=0.64
  check('3a 前向敏化与时间邻接边：高显著窗 W1 赋予 W2 +0.04 增益，且 W1-W2 存在时间邻接边',
    memM1.data.lastSensitizedWindow === 1
    && trWin2.initialStrength === 0.64
    && temporalEdge && temporalEdge.weight >= 0.5,
    `w2S0=${trWin2.initialStrength}, edgeW=${temporalEdge && temporalEdge.weight}`);

  const mgrDream = new EngramTraceManager({ synapticTaggingCapture: true });
  mgrDream.registerTrace({ traceId: 'tr-plain', sourceWindowNo: 1, createdWindow: 1, salienceBonus: 0.30 });
  mgrDream.registerTrace({ traceId: 'tr-tagged', sourceWindowNo: 2, createdWindow: 2, salienceBonus: 0.10 });
  mgrDream.traces.get('tr-plain').retrievalCount = 2;
  mgrDream.markAwakeTagged('tr-tagged', 3);
  const dreamResOn = mgrDream.consolidateByDream(3, { topN: 1, synapticTaggingCapture: true });

  const mgrDreamOff = new EngramTraceManager({ synapticTaggingCapture: false });
  mgrDreamOff.registerTrace({ traceId: 'tr-plain', sourceWindowNo: 1, createdWindow: 1, salienceBonus: 0.30 });
  mgrDreamOff.registerTrace({ traceId: 'tr-tagged', sourceWindowNo: 2, createdWindow: 2, salienceBonus: 0.10 });
  mgrDreamOff.traces.get('tr-plain').retrievalCount = 2;
  mgrDreamOff.markAwakeTagged('tr-tagged', 3);
  const dreamResOff = mgrDreamOff.consolidateByDream(3, { topN: 1, synapticTaggingCapture: false });
  check('3b 清醒打标接梦境：开启时优先巩固 awakeTagged；关闭时按原 retrievalCount 排序',
    dreamResOn.consolidated[0] === 'tr-tagged' && dreamResOff.consolidated[0] === 'tr-plain',
    `on=${dreamResOn.consolidated[0]}, off=${dreamResOff.consolidated[0]}`);

  /* ============ 4. M1 关窗管道真时序验证 ============ */
  const pipeDir = tmpDir();
  const pipeBrain = new Brain(pipeDir, {
    ...DEFAULTS,
    apiKey: 'sk-test-m1-pipe',
    keepTailMessages: 0,
    selfGrowthEnabled: false,
    experimentMode: 'experimental'
  });
  pipeBrain.api.complete = async () => ({
    text: JSON.stringify({
      segments: [
        { range: '1-20', userGiven: ['测试'], chulanExperience: ['平静'], stateEvidence: [], uncertainties: [] },
        { range: '21-40', userGiven: ['兴奋'], chulanExperience: ['剧烈波动'], stateEvidence: [], uncertainties: [] }
      ],
      windowSynthesis: {
        stableUserFacts: ['用户今天极度兴奋地聊起咖啡与猫咪'],
        subjectExperiences: ['感受到了强烈波动'],
        indexCues: ['咖啡', '猫咪']
      }
    }),
    observedModel: 'deepseek-chat',
    usage: { prompt_tokens: 50, completion_tokens: 30 }
  });
  // 注入跨度波动：让 internalRegulation.history 具备真实时间戳对齐的高方差，且 allostasisPrior.lastSurprise = 2.8
  const m1 = pipeBrain.memory.append('user', 'm1'); m1.t = 1000;
  const m2 = pipeBrain.memory.append('assistant', 'm2'); m2.t = 2000;
  const m3 = pipeBrain.memory.append('user', 'm3'); m3.t = 3000;
  const m4 = pipeBrain.memory.append('assistant', 'm4'); m4.t = 4000;
  pipeBrain.internalRegulation.history.push(
    { timestamp: 1000, nextValues: { arousal: 15 } },
    { timestamp: 2000, nextValues: { arousal: 18 } },
    { timestamp: 3000, nextValues: { arousal: 92 } },
    { timestamp: 4000, nextValues: { arousal: 95 } }
  );
  pipeBrain.internalRegulation.allostasisPrior.lastSurprise = 2.8;
  await pipeBrain.closeWindow({ closeReason: 'turn_limit' });
  const closedTrace = pipeBrain.memory.engramManager.getAllTraces()[0];
  check('4 关窗管道真实时序：当窗高方差与 lastSurprise 在 closeWindow 前算出并直接决定 S0 (> 0.60)',
    closedTrace && closedTrace.initialStrength > 0.75 && closedTrace.awakeTaggedWindow === 1,
    `S0=${closedTrace && closedTrace.initialStrength}, awakeTag=${closedTrace && closedTrace.awakeTaggedWindow}`);

  /* ============ 5. M2 2 字概念命中 + 2 跳多跳唤醒 + prefix-cache 不变 ============ */
  const hippoDir = tmpDir();
  const memM2 = new Memory(hippoDir, {
    memoryDynamics: true,
    engramGraph: true,
    hippocampalIndexing: true,
    engramConfig: { activeThreshold: 0.50, dormantThreshold: 0.35, dormantWindowGap: 2 }
  });
  const emptySnap = (text) => ({ activeItems: [{ role: 'user', content: text }], items: [], drop: 0, len: 0, epoch: 0, snapshotTurnCount: 1 });
  // W1: 咖啡 + 猫咪
  memM2.engramGraph.indexWindowConcepts(1, ['咖啡', '猫咪']);
  memM2.closeWindow('窗一去喝拿铁', emptySnap('u1'));
  // W2: 猫咪 + 雨夜
  memM2.engramGraph.indexWindowConcepts(2, ['猫咪', '雨夜']);
  memM2.closeWindow('窗二下着大雨', emptySnap('u2'));
  // 推进若干窗口使 W1 与 W2 进入 FADING / DORMANT
  for (let w = 3; w <= 10; w++) {
    memM2.closeWindow(`第${w}窗日常闲聊`, emptySnap(`u${w}`));
  }
  const t1 = memM2.engramManager.getAllTraces().find((t) => t.sourceWindowNo === 1);
  const t2 = memM2.engramManager.getAllTraces().find((t) => t.sourceWindowNo === 2);
  // 构造 W1 处于 DORMANT，W2 处于 FADING 的典型 2 跳场景
  t1.tier = 'DORMANT';
  t2.tier = 'FADING';
  const sysBefore = memM2.systemText();
  // 仅输入 2 字锚词 "雨夜"（n-gram ≥ 3 字完全失明，且窗 1 无 "雨夜"，需经 W2 "猫咪" 2 跳唤醒 W1）
  const woke = memM2.reactivateByContext('雨夜', memM2.data.windowNo);
  const sysAfter = memM2.systemText();
  const wokeIds = new Set(woke.map((t) => t.traceId));
  const cueAfter = memM2.takeAssociativeCue(memM2.data.windowNo, true);
  check('5a M2 2字概念命中与2跳唤醒：仅提「雨夜」唤醒 W2 并 2 跳唤醒 DORMANT 的 W1，且 systemText 逐字节不变',
    wokeIds.has(t2.traceId) && wokeIds.has(t1.traceId) && sysBefore === sysAfter && cueAfter.includes('第 1 段往事'),
    `woke=${Array.from(wokeIds).join(',')}, cueLen=${cueAfter.length}`);

  // 反向：关闭 hippocampalIndexing 后 C3 隔离生效，2 字检索不再命中
  memM2.setHippocampalIndexingEnabled(false);
  memM2.setEngramGraphEnabled(false);
  check('5b 反向对照 & C3 隔离：停用态下 matchIndexedConcepts 与 getConceptStats 返回空',
    memM2.engramGraph.matchIndexedConcepts('雨夜').length === 0
    && memM2.engramGraph.getConceptStats().conceptCount === 0
    && memM2.engramGraph.getStats().conceptCount === 0);

  /* ============ 6. M2 IDF 阻尼防 Hubness ============ */
  const idfDir = tmpDir();
  const gIdf = new EngramGraph(idfDir, { enabled: true });
  for (let w = 1; w <= 10; w++) {
    gIdf.indexWindowConcepts(w, ['日常']);
  }
  gIdf.indexWindowConcepts(1, ['极光']);
  const cand1 = { traceId: 'tr-1', sourceWindowNo: 1, createdWindow: 1, lastRetrievedWindow: 1, tier: 'FADING' };
  const cand2 = { traceId: 'tr-2', sourceWindowNo: 2, createdWindow: 2, lastRetrievedWindow: 2, tier: 'FADING' };
  const scoredHub = gIdf.spreadRecallFromCues(['日常'], [], [cand2], { currentWindow: 11, topN: 1 });
  const scoredRare = gIdf.spreadRecallFromCues(['极光'], [], [cand1], { currentWindow: 11, topN: 1 });
  check('6 M2 IDF 阻尼：特异低度概念（degree=1）1跳得分显著高于高频泛化概念（degree=10）',
    scoredRare.length === 1 && scoredHub.length === 1 && scoredRare[0].assocScore > scoredHub[0].assocScore * 1.5,
    `rare=${scoredRare[0]?.assocScore}, hub=${scoredHub[0]?.assocScore}`);

  /* ============ 7. M2 主动联想线索单窗防洪 & 与 involuntarySnippet 互斥 ============ */
  const mutexDir = tmpDir();
  const mutexBrain = new Brain(mutexDir, {
    ...DEFAULTS,
    apiKey: 'sk-test-mutex',
    keepTailMessages: 0,
    experimentMode: 'experimental'
  });
  mutexBrain.api.stream = async (messages, onDelta) => {
    mutexBrain._lastCapturedMsgs = messages;
    onDelta('好的。');
    return { text: '好的。', observedModel: 'deepseek-chat', usage: { prompt_tokens: 10, completion_tokens: 5 } };
  };
  mutexBrain.memory.data.windows.push(
    { no: 1, text: '窗一聊到抹茶蛋糕', turns: 1 },
    { no: 2, text: '窗二聊到蛋糕和夜晚', turns: 1 },
    { no: 3, text: '窗三聊到海风和灯塔', turns: 1 }
  );
  mutexBrain.memory.data.windowNo = 5;
  mutexBrain.memory.engramGraph.indexWindowConcepts(1, ['抹茶', '蛋糕']);
  mutexBrain.memory.engramGraph.indexWindowConcepts(2, ['蛋糕', '夜晚']);
  mutexBrain.memory.engramManager.registerTrace({ traceId: 'tr-m1', sourceWindowNo: 1, createdWindow: 1 });
  mutexBrain.memory.engramManager.registerTrace({ traceId: 'tr-m2', sourceWindowNo: 2, createdWindow: 2 });
  mutexBrain.memory.engramManager.registerTrace({ traceId: 'tr-m3', sourceWindowNo: 3, createdWindow: 3 });
  mutexBrain.memory.engramManager.traces.get('tr-m1').tier = 'DORMANT';
  mutexBrain.memory.engramManager.traces.get('tr-m2').tier = 'FADING';
  mutexBrain.memory.engramManager.traces.get('tr-m3').tier = 'DORMANT';
  mutexBrain.memory.engramManager.traces.get('tr-m1').lastRetrievedWindow = 1;
  mutexBrain.memory.engramManager.traces.get('tr-m2').lastRetrievedWindow = 2;
  mutexBrain.memory.engramManager.traces.get('tr-m3').lastRetrievedWindow = 3;
  // 强制本轮触发 involuntarySnippet（清零 lastInvoluntaryAt/Window）
  mutexBrain.memory.data.lastInvoluntaryAt = 0;
  mutexBrain.memory.data.lastInvoluntaryWindow = 0;
  await mutexBrain.ask('夜晚好静啊', () => {});
  const userMsgWithInv = mutexBrain._lastCapturedMsgs[mutexBrain._lastCapturedMsgs.length - 1].content;
  const hasAssocWhileInv = userMsgWithInv.includes('【联想浮现】');
  // 下一轮仍在本窗，触发 involuntary 已冷却，此时应当不双挂尾（且上一轮未消耗 assocCue 额度，因为 lastAssociativeCueWindow 仍为 0）
  // 重置 tr-m1/m2 以再测纯 assocCue 通道
  mutexBrain.memory.engramManager.traces.get('tr-m1').lastRetrievedWindow = 1;
  mutexBrain.memory.engramManager.traces.get('tr-m2').lastRetrievedWindow = 2;
  await mutexBrain.ask('夜晚真安静', () => {});
  const userMsgAssoc = mutexBrain._lastCapturedMsgs[mutexBrain._lastCapturedMsgs.length - 1].content;
  const historyLeaked = mutexBrain.memory.data.history.some((m) => String(m.content || '').includes('【联想浮现】'));
  check('7 M2 互斥与防洪：involuntarySnippet 触发当轮不双挂尾，独立轮次挂入 user 尾部且零入 history',
    !hasAssocWhileInv && userMsgAssoc.includes('【联想浮现】') && !historyLeaked,
    `hasWhileInv=${hasAssocWhileInv}, hasAssoc=${userMsgAssoc.includes('【联想浮现】')}`);

  /* ============ 8. M2 SHY 近似防饱和 & 旧版 engram-graph.json 兼容 ============ */
  const shyDir = tmpDir();
  // 先写一份没有 concepts 字段的旧版 engram-graph.json
  fs.writeFileSync(path.join(shyDir, 'engram-graph.json'), JSON.stringify({
    schemaVersion: 1,
    edges: {
      'tr-a::tr-b': { a: 'tr-a', b: 'tr-b', weight: MAX_EDGE_WEIGHT, coactivations: 5, lastCoactivatedWindow: 1, lastDecayedWindow: 1 },
      'tr-b::tr-c': { a: 'tr-b', b: 'tr-c', weight: 4.8, coactivations: 5, lastCoactivatedWindow: 1, lastDecayedWindow: 1 },
      'tr-c::tr-d': { a: 'tr-c', b: 'tr-d', weight: 4.7, coactivations: 5, lastCoactivatedWindow: 1, lastDecayedWindow: 1 },
      'tr-d::tr-e': { a: 'tr-d', b: 'tr-e', weight: 4.6, coactivations: 5, lastCoactivatedWindow: 1, lastDecayedWindow: 1 },
      'tr-e::tr-f': { a: 'tr-e', b: 'tr-f', weight: 0.27, coactivations: 1, lastCoactivatedWindow: 1, lastDecayedWindow: 1 }
    }
  }));
  const gShy = new EngramGraph(shyDir, { enabled: true });
  const loadedWithoutConcepts = gShy.edges.size === 5 && gShy.conceptToWindows.size === 0;
  // 超过 20% 高权边 (>=4.5) 在同窗 decayAllEdges 时应触发 SHY 全局相对压缩
  const shyDecay = gShy.decayAllEdges(1);
  const compressedEdge = gShy.getEdge('tr-a', 'tr-b');
  check('8 旧版 engram-graph.json 兼容加载 & SHY 高饱和触发全局温和压缩与弱边修剪',
    loadedWithoutConcepts && shyDecay.compressedByShy === true && compressedEdge.weight === 4.5 && !gShy.getEdge('tr-e', 'tr-f'),
    `w=${compressedEdge && compressedEdge.weight}, pruned=${shyDecay.pruned}`);

  /* ============ 9. Path-Dependency 第 5 维 Memory Accessibility ============ */
  const seqA = [
    { type: 'memory_window', payload: { contentRef: 'flat', encodingSignals: { arousalVariance: 0, windowTension: 0, gapSurprise: 0 } } },
    { type: 'memory_window', payload: { contentRef: 'peak', encodingSignals: { arousalVariance: 30, windowTension: 1, gapSurprise: 3 } } }
  ];
  const seqB = [seqA[1], seqA[0]];
  const pdOn = runPathDependencyExperiment({
    sequenceA: seqA,
    sequenceB: seqB,
    config: {
      experimentMode: 'experimental',
      experimentModules: { memoryDynamics: true, synapticTaggingCapture: true }
    }
  });
  const pdOff = runPathDependencyExperiment({
    sequenceA: seqA,
    sequenceB: seqB,
    config: {
      experimentMode: 'experimental',
      experimentModules: { memoryDynamics: true, synapticTaggingCapture: false }
    }
  });
  check('9a Path-Dependency 第 5 维：STC 启用下先平淡后高潮与先高潮后平淡产生可及性分化；STC 关闭时零分化',
    pdOn.valid && pdOn.pathDependencyEstablished === true
    && Math.abs(pdOn.divergence.memoryAccessibility.summary.totalStrengthDelta) > 0.01
    && pdOn.divergence.memoryAccessibility.summary.capturedCountDelta === 1
    && pdOff.valid && pdOff.pathDependencyEstablished === false
    && pdOff.divergence.memoryAccessibility.summary.totalStrengthDelta === 0,
    `onDelta=${pdOn.divergence?.memoryAccessibility?.summary?.totalStrengthDelta}, offDelta=${pdOff.divergence?.memoryAccessibility?.summary?.totalStrengthDelta}`);

  // R8（收窄）：显式传入 item.windowNo 应被尊重（而非强行覆盖为顺序 1, 2）
  const seqExplicitWinA = [
    { type: 'memory_window', windowNo: 5, payload: { contentRef: 'gap-a', encodingSignals: { arousalVariance: 0, windowTension: 0, gapSurprise: 0 } } },
    { type: 'memory_window', windowNo: 10, payload: { contentRef: 'gap-b', encodingSignals: { arousalVariance: 30, windowTension: 1, gapSurprise: 3 } } }
  ];
  const pdExplicit = runPathDependencyExperiment({
    sequenceA: seqExplicitWinA,
    sequenceB: [seqExplicitWinA[1], seqExplicitWinA[0]],
    config: {
      experimentMode: 'experimental',
      experimentModules: { memoryDynamics: true, synapticTaggingCapture: false }
    }
  });
  // gap-a 在 seqA 创于 W5 并随 W10 衰减 ΔW=5 得 0.3764（若忽略 windowNo 按顺序 1→2 仅 ΔW=1 得 0.5377）
  const gapAStrA = pdExplicit.trajectoryA.memoryAccessibility.traces['gap-a'].currentStrength;
  const gapAStrB = pdExplicit.trajectoryB.memoryAccessibility.traces['gap-a'].currentStrength;
  check('9b R8 收窄：path-dependency memory_window 尊重显式 item.windowNo（ΔW=5 衰减至 < 0.45）',
    pdExplicit.valid && gapAStrA < 0.45 && gapAStrB === 0.6,
    `gapAStrA=${gapAStrA}, gapAStrB=${gapAStrB}`);

  /* ============ 10. 全局配置清洗与 baseline 强制全关 ============ */
  const sanitizedDefault = sanitize({});
  const sanitizedBaseline = sanitize({
    experimentMode: 'baseline',
    experimentModules: {
      synapticTaggingCapture: true,
      hippocampalIndexing: true,
      semanticSchemas: true,
      peReconsolidation: true,
      interferenceSuppression: true
    }
  });
  check('10 config.js DEFAULTS 全开、experiment-types 全关、sanitize baseline 强制旁路 5 开关',
    DEFAULTS.experimentModules.synapticTaggingCapture === true
    && DEFAULT_EXPERIMENT_MODULES.synapticTaggingCapture === false
    && sanitizedDefault.experimentModules.hippocampalIndexing === true
    && sanitizedBaseline.experimentModules.synapticTaggingCapture === false
    && sanitizedBaseline.experimentModules.hippocampalIndexing === false
    && sanitizedBaseline.experimentModules.semanticSchemas === false
    && sanitizedBaseline.experimentModules.peReconsolidation === false
    && sanitizedBaseline.experimentModules.interferenceSuppression === false);

  /* ============ 11. R2/R5/R6 收口回归：重试不覆盖摘要、缺失 indexCues 不灌 3-gram、ASCII 词边界防误命中 ============ */
  // R2：已有同窗结构化摘要时不覆盖（不把原始 JSON 盖成坏摘要），且 lastRegisteredWindow 防重复新建 trace
  const r2Dir = tmpDir();
  const memR2 = new Memory(r2Dir, { memoryDynamics: true, synapticTaggingCapture: true });
  const r2Snap = { activeItems: [{ role: 'user', content: '测试重试不覆盖' }], items: [], drop: 0, len: 0, epoch: 0, snapshotTurnCount: 1 };
  memR2.closeWindow('用户事实：正常结构化摘要', r2Snap, { deferDynamics: true });
  memR2.closeWindow('{"segments":[{"range":"1-20"}]}', r2Snap, { deferDynamics: true });
  memR2.finalizeWindowClose(1, '用户事实：正常结构化摘要', r2Snap);
  // 模拟恢复逻辑再次对同一 windowNo=1 调 finalizeWindowClose 时不新建第二条 trace
  memR2.finalizeWindowClose(1, '重复结算', r2Snap);
  check('11a R2 重试不覆盖已有好摘要，且 lastRegisteredWindow 防同窗重复建 trace',
    memR2.data.windows.length === 1
    && memR2.data.windows[0].text === '用户事实：正常结构化摘要'
    && memR2.engramManager.getAllTraces().filter((t) => t.sourceWindowNo === 1).length === 1);

  // R5：给 indexCues 正常建索；缺失 indexCues 时宁缺毋滥跳过建索（conceptCount === 0）
  const r5Dir = tmpDir();
  const r5Brain = new Brain(r5Dir, { ...DEFAULTS, apiKey: 'sk-r5', keepTailMessages: 0, selfGrowthEnabled: false, experimentMode: 'experimental' });
  let r5Call = 0;
  r5Brain.api.complete = async () => {
    r5Call++;
    return {
      text: JSON.stringify({
        segments: [{ range: '1-20', userGiven: ['数字生命项目'], chulanExperience: ['倾听'], stateEvidence: [], uncertainties: [] }],
        windowSynthesis: r5Call === 1
          ? { stableUserFacts: ['用户说他在写一个叫初澜的数字生命项目'], subjectExperiences: [] }
          : { stableUserFacts: ['用户今天喝了手冲咖啡'], subjectExperiences: [], indexCues: ['手冲咖啡'] }
      }),
      observedModel: 'deepseek-chat',
      usage: { prompt_tokens: 20, completion_tokens: 10 }
    };
  };
  r5Brain.memory.append('user', '我在写一个叫初澜的数字生命项目');
  r5Brain.memory.append('assistant', '我在认真听');
  await r5Brain.closeWindow({ closeReason: 'turn_limit' });
  const countWithoutCues = r5Brain.memory.engramGraph.getConceptStats().conceptCount;
  r5Brain.memory.append('user', '今天喝了手冲咖啡');
  r5Brain.memory.append('assistant', '听起来很香');
  await r5Brain.closeWindow({ closeReason: 'turn_limit' });
  const countWithCues = r5Brain.memory.engramGraph.getConceptStats().conceptCount;
  check('11b R5 缺失 indexCues 跳过建索（conceptCount=0 不灌 3-gram 碎片），显式给出 indexCues 正常建索',
    countWithoutCues === 0 && countWithCues === 1 && r5Brain.memory.engramGraph.matchIndexedConcepts('手冲咖啡').includes('手冲咖啡'),
    `without=${countWithoutCues}, with=${countWithCues}`);

  // R6：纯 ASCII 概念词使用词边界正则，防 "said/good" 误命中 "ai/go"，中文保持子串命中
  const r6Dir = tmpDir();
  const gR6 = new EngramGraph(r6Dir, { enabled: true });
  gR6.indexWindowConcepts(1, ['ai', 'go', 'os', '咖啡']);
  const hitsMorning = gR6.matchIndexedConcepts('I said good morning');
  const hitsPost = gR6.matchIndexedConcepts('Let us go to the post office');
  const hitsMixed = gR6.matchIndexedConcepts('聊 AI 和咖啡');
  check('11c R6 纯 ASCII 词边界正则防子串误命中（said/good 不中 ai/go），中文与独立英文词正常命中',
    hitsMorning.length === 0
    && hitsPost.length === 1 && hitsPost[0] === 'go'
    && hitsMixed.includes('ai') && hitsMixed.includes('咖啡'),
    `morning=${JSON.stringify(hitsMorning)}, post=${JSON.stringify(hitsPost)}, mixed=${JSON.stringify(hitsMixed)}`);

  // 11d：reset() 后 lastRegisteredWindow 必须归零，新生命周期第 1 窗可正常注册新 trace
  const resetDir = tmpDir();
  const memReset = new Memory(resetDir, { memoryDynamics: true, synapticTaggingCapture: true });
  const snapLife1 = { activeItems: [{ role: 'user', content: '上一周期第1窗' }], items: [], drop: 0, len: 0, epoch: memReset.data.epoch, snapshotTurnCount: 1 };
  memReset.closeWindow('上一周期第1窗摘要', snapLife1);
  const beforeResetRegWin = memReset.data.lastRegisteredWindow;
  const beforeResetTraceCount = memReset.engramManager.getAllTraces().length;
  memReset.reset();
  const afterResetRegWin = memReset.data.lastRegisteredWindow;
  const afterResetTraceCount = memReset.engramManager.getAllTraces().length;
  const snapLife2 = { activeItems: [{ role: 'user', content: '新周期第1窗' }], items: [], drop: 0, len: 0, epoch: memReset.data.epoch, snapshotTurnCount: 1 };
  memReset.closeWindow('新周期第1窗摘要', snapLife2);
  const newLifeTracesW1 = memReset.engramManager.getAllTraces().filter((t) => t.sourceWindowNo === 1);
  check('11d reset() 后 lastRegisteredWindow 归零且新生命周期第 1 窗可正常注册新 trace',
    beforeResetRegWin === 1 && beforeResetTraceCount === 1
    && afterResetRegWin === 0 && afterResetTraceCount === 0
    && memReset.data.lastRegisteredWindow === 1
    && memReset.data.windows.length === 1
    && memReset.data.windows[0].text === '新周期第1窗摘要'
    && newLifeTracesW1.length === 1,
    `before=${beforeResetRegWin}/${beforeResetTraceCount}, afterReset=${afterResetRegWin}/${afterResetTraceCount}, newW1=${newLifeTracesW1.length}`);

  console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
  process.exit(failures ? 1 : 0);
})();
