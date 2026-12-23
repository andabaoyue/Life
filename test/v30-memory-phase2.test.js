/**
 * test/v30-memory-phase2.test.js
 *
 * Life v3.0 Batch 1（类脑记忆二期校准：A1 / A3 / B1 / B2）专项回归测试（25 项）：
 *   - A1 事件边界（纯消息 t 口径 + indexCues Jaccard 辅助门槛 + 跨边界断时间边 + 仅抑 N-1 + protectedWindows 豁免 + M5 门控）
 *   - A3 星形胶质多日痕迹 slowTrace（STC 门控 + 稀疏非连锁峰值 + 同窗不耗 + 跨窗半衰一次性消耗 + D-23 不改 tier + 旧快照兼容）
 *   - B1 对数阻尼与三条通路（默认键不动 + 校准组 0.08/0.10 曲线特性 + 热切通电 + 冷启动防旧快照覆写 + Replay 同源 + selfNotes 联动）
 *   - B2 睡眠双 pass 分名额（近窗优先 + 远窗保底 1 席 + topN=1/2/3 与远窗空回补 + 零建图谱边）
 *   - 前缀缓存逐字节恒等不变式 + EngramGraph.getWindowConcepts C3 隔离
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  DEFAULT_DYNAMICS_CONFIG,
  CALIBRATED_DYNAMICS_V30,
  resolveCalibratedDynamicsConfig,
  SLOW_TRACE_DEFAULTS,
  EVENT_BOUNDARY_DEFAULTS,
  computeWindowTimingStats,
  detectEventBoundary,
  computeEngramDecay,
  EngramTraceManager
} = require('../src/memory-dynamics');
const { EngramGraph } = require('../src/engram-graph');
const { Memory } = require('../src/memory');
const { Brain } = require('../src/brain');
const { DEFAULTS } = require('../src/config');
const { runPathDependencyExperiment } = require('../src/path-dependency');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}

const tempDirs = [];
function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'deskpet-test-'));
  tempDirs.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of tempDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

(async () => {
  console.log('--- Test Suite: v3.0 Batch 1 类脑记忆二期校准（A1 / A3 / B1 / B2） ---');

  /* ==================== A1 事件边界（1–6） ==================== */
  {
    const H = 3600000;
    const t0 = 1760000000000;
    // 1. 跨窗 >= 24h + 概念 Jaccard >= 0.85 → 边界；0.01h 连续聊天 → 非边界
    const statsLong = computeWindowTimingStats([
      { role: 'user', content: '新话题', t: t0 + 25 * H },
      { role: 'assistant', content: '好', t: t0 + 25 * H + 5000 }
    ], t0);
    const bLong = detectEventBoundary({
      ...statsLong,
      prevCues: ['钢琴', '和弦', '乐谱', '节拍', '练习', '曲目'],
      currentCues: ['火星', '火箭', '轨道', '探测', '引力', '燃料']
    });
    const statsCont = computeWindowTimingStats([
      { role: 'user', content: '紧接着说', t: t0 + 36000 }, // 0.01h
      { role: 'assistant', content: '嗯', t: t0 + 40000 }
    ], t0);
    const bCont = detectEventBoundary({
      ...statsCont,
      prevCues: ['钢琴', '和弦', '乐谱', '节拍', '练习', '曲目'],
      currentCues: ['火星', '火箭', '轨道', '探测', '引力', '燃料']
    });
    check('1 A1 跨窗间隔 >=24h 且概念漂移判定边界；0.01h 连续对话不判定边界',
      statsLong.interWindowGapHours === 25
        && bLong.isBoundary === true
        && bLong.reason === 'time_and_concept_shift'
        && bLong.jaccardDistance === 1
        && statsCont.interWindowGapHours === 0.01
        && bCont.isBoundary === false
        && bCont.reason === 'below_time_threshold',
      JSON.stringify({ bLong, bCont }));

    // 2. 窗内最大停聊 >= 72h，6 词共享 1 个泛词（Jaccard=0.9091 >= 0.85）判边界；共享 2 词（Jaccard=0.80 < 0.85）否决
    const statsIntra = computeWindowTimingStats([
      { role: 'user', content: '第一天', t: t0 },
      { role: 'assistant', content: '嗯', t: t0 + 5000 },
      { role: 'user', content: '四天后', t: t0 + 75 * H }
    ], t0 - 10000);
    const bShare1 = detectEventBoundary({
      ...statsIntra,
      prevCues: ['系统', '架构', '代码', '部署', '测试', '缓存'],
      currentCues: ['系统', '厨房', '食谱', '番茄', '炖汤', '餐具']
    });
    const bShare2 = detectEventBoundary({
      ...statsIntra,
      prevCues: ['系统', '架构', '代码', '部署', '测试', '缓存'],
      currentCues: ['系统', '架构', '食谱', '番茄', '炖汤', '餐具']
    });
    check('2 A1 窗内停聊 >=72h：共享 1 词 (0.9091) 判边界，共享 2 词 (0.80) 否决边界',
      statsIntra.maxIntraWindowGapHours === 75
        && bShare1.isBoundary === true
        && bShare1.jaccardDistance === 0.9091
        && bShare2.isBoundary === false
        && bShare2.jaccardDistance === 0.8
        && bShare2.reason === 'time_only_topic_continuous',
      JSON.stringify({ j1: bShare1.jaccardDistance, b1: bShare1.isBoundary, j2: bShare2.jaccardDistance, b2: bShare2.isBoundary }));

    // 3. 缺 indexCues 时降级为仅看时间断裂
    const bNoCueHit = detectEventBoundary({ ...statsLong, prevCues: [], currentCues: ['火星'] });
    const bNoCueMiss = detectEventBoundary({ ...statsCont, prevCues: [], currentCues: [] });
    check('3 A1 任一窗缺 indexCues 时降级为纯时间断裂判据',
      bNoCueHit.isBoundary === true
        && bNoCueHit.jaccardDistance === null
        && bNoCueHit.topicShift === null
        && bNoCueHit.reason === 'time_break_no_cues'
        && bNoCueMiss.isBoundary === false
        && bNoCueMiss.reason === 'below_time_threshold',
      JSON.stringify({ bNoCueHit, bNoCueMiss }));
  }

  // 4. 跨边界阻断 recordTemporalLink（即使 interferenceSuppression=false 仍阻断；对照组正常建边）
  {
    const runTemporalCase = (isBoundary) => {
      const dir = makeTempDir();
      const mem = new Memory(dir, {
        memoryDynamics: true,
        engramGraph: true,
        synapticTaggingCapture: true,
        interferenceSuppression: false
      });
      mem.engramManager.registerTrace({ traceId: 'tr-w1', sourceWindowNo: 1, createdWindow: 1, salienceBonus: 0.30 });
      mem.data.lastRegisteredWindow = 1;
      mem.data.lastSensitizedWindow = 1;
      mem.finalizeWindowClose(2, '窗口 2 小结', { activeItems: [], items: [] }, {
        eventBoundary: { isBoundary },
        encodingSignals: { windowTension: 0.9, arousalVariance: 30, gapSurprise: 2.0 }
      });
      return mem.engramGraph.getStats().edgeCount;
    };
    const edgesBoundary = runTemporalCase(true);
    const edgesNormal = runTemporalCase(false);
    check('4 A1 跨事件边界阻断 recordTemporalLink（独立于 M5 开关）；非边界对照组正常建边',
      edgesBoundary === 0 && edgesNormal === 1,
      `edgesBoundary=${edgesBoundary}, edgesNormal=${edgesNormal}`);
  }

  // 5. 边界抑制仅作用于 N-1，绝不误伤 N-2；M5 关闭时静默不抑制
  {
    const mgrOn = new EngramTraceManager({ interferenceSuppression: true });
    mgrOn.registerTrace({ traceId: 'w1', sourceWindowNo: 1, createdWindow: 1, salienceBonus: 0.20 });
    mgrOn.registerTrace({ traceId: 'w2', sourceWindowNo: 2, createdWindow: 2, salienceBonus: 0.20 });
    mgrOn.registerTrace({ traceId: 'w3', sourceWindowNo: 3, createdWindow: 3, salienceBonus: 0.20 });
    mgrOn.decayAll(3, { interferenceSuppression: true, boundaryWindows: [2] });

    const mgrOff = new EngramTraceManager({ interferenceSuppression: false });
    mgrOff.registerTrace({ traceId: 'w2', sourceWindowNo: 2, createdWindow: 2, salienceBonus: 0.20 });
    mgrOff.decayAll(3, { interferenceSuppression: false, boundaryWindows: [2] });

    check('5 A1 边界抑制仅作用于 N-1 不误伤 N-2，且受 M5 开关门控',
      mgrOn.getTrace('w2').suppressionFactor === 0.85
        && mgrOn.getTrace('w1').suppressionFactor === 1.0
        && mgrOn.getTrace('w3').suppressionFactor === 1.0
        && mgrOff.getTrace('w2').suppressionFactor === 1.0,
      `on=[${mgrOn.getTrace('w1').suppressionFactor},${mgrOn.getTrace('w2').suppressionFactor},${mgrOn.getTrace('w3').suppressionFactor}], off=${mgrOff.getTrace('w2').suppressionFactor}`);
  }

  // 6. 端到端 Brain.closeWindow：N-1 在 protectedWindows（open 预期）中时完全豁免边界抑制
  {
    const runProtectedCase = async (protectW1) => {
      const dir = makeTempDir();
      const brain = new Brain(dir, {
        ...DEFAULTS,
        apiKey: 'sk-mock-v30-a1',
        experimentMode: 'experimental',
        experimentModules: {
          ...DEFAULTS.experimentModules,
          memoryDynamics: true,
          engramGraph: true,
          hippocampalIndexing: true,
          interferenceSuppression: true,
          sleepConsolidation: false
        }
      });
      let winIdx = 0;
      brain.api.complete = async () => {
        winIdx++;
        const cues = winIdx === 1
          ? ['钢琴', '和弦', '乐谱', '节拍', '练习', '曲目']
          : ['火星', '火箭', '轨道', '探测', '引力', '燃料'];
        return {
          text: JSON.stringify({
            windowSynthesis: {
              stableUserFacts: [`第 ${winIdx} 窗事实`],
              subjectExperiences: [`第 ${winIdx} 窗经历`],
              indexCues: cues
            },
            segments: [{ range: '1-1', userGiven: ['测试'], chulanExperience: ['记录'], stateEvidence: [] }]
          }),
          observedModel: 'deepseek-flash',
          usage: { prompt_tokens: 60, completion_tokens: 30 }
        };
      };
      const t0 = 1760000000000;
      brain.memory.append('user', '聊钢琴');
      brain.memory.append('assistant', '好呀');
      // M12 防护使 append 不接受外部 meta.t，测试直写 history[].t 模拟跨 30 小时真实对话时钟
      brain.memory.data.history[0].t = t0;
      brain.memory.data.history[1].t = t0 + 1000;
      await brain.closeWindow({ closeReason: 'turn_limit' });

      if (protectW1) {
        brain.memory.data.expectations.push({
          id: 'exp-protect-w1',
          text: '下次继续练琴',
          status: 'open',
          windowNo: 1,
          createdAt: t0
        });
      }
      // 30 小时后开第 2 窗且话题彻底切换 → 触发 A1 事件边界
      const t2 = t0 + 30 * 3600000;
      brain.memory.append('user', '聊火星探测');
      brain.memory.append('assistant', '收到');
      const activeW2 = brain.memory.data.history.filter((m) => m && !m.bridge);
      activeW2[0].t = t2;
      activeW2[1].t = t2 + 1000;
      await brain.closeWindow({ closeReason: 'turn_limit' });

      const w1Trace = brain.memory.engramManager.getAllTraces().find((t) => (t.sourceWindowNo ?? t.createdWindow) === 1);
      return w1Trace ? w1Trace.suppressionFactor : null;
    };
    const suppProtected = await runProtectedCase(true);
    const suppUnprotected = await runProtectedCase(false);
    check('6 A1 端到端关窗：N-1 被 open 预期保护时豁免边界抑制，未保护时精确施加 0.85 抑制',
      suppProtected === 1.0 && suppUnprotected === 0.85,
      `protected=${suppProtected}, unprotected=${suppUnprotected}`);
  }

  /* ==================== A3 星形胶质 slowTrace（7–12） ==================== */
  {
    const t0 = 1760000000000;
    const DAY = 86400000;

    // 7. STC 关闭时零写入 slowTrace
    const dirOff = makeTempDir();
    const memOff = new Memory(dirOff, { memoryDynamics: true, synapticTaggingCapture: false });
    memOff.finalizeWindowClose(1, '峰值窗口', { activeItems: [], items: [] }, {
      now: t0,
      encodingSignals: { arousalVariance: 30, windowTension: 0.95, gapSurprise: 3.0 }
    });
    const trOff = memOff.engramManager.getAllTraces()[0];
    check('7 A3 STC 关闭时 finalizeWindowClose 零写入 slowTrace',
      trOff && trOff.slowTrace === null && trOff.slowTraceBoost === 0,
      JSON.stringify({ slowTrace: trOff && trOff.slowTrace }));

    // 8. STC 开启：非连锁峰值写入 slowTrace；普通连锁窗不滥打
    const dirOn = makeTempDir();
    const memOn = new Memory(dirOn, { memoryDynamics: true, synapticTaggingCapture: true });
    // W1：高显著非连锁峰值（rawSalience >= 0.30）
    memOn.finalizeWindowClose(1, '非连锁峰值', { activeItems: [], items: [] }, {
      now: t0,
      encodingSignals: { arousalVariance: 30, windowTension: 0.90, gapSurprise: 1.0 }
    });
    // W2：前向敏化连锁窗（lastSensitizedWindow=1），中等信号（rawSalience ~0.27 < 0.30 且未达双高阈值）
    memOn.finalizeWindowClose(2, '普通连锁窗', { activeItems: [], items: [] }, {
      now: t0 + DAY,
      encodingSignals: { arousalVariance: 24, windowTension: 0.70, gapSurprise: 0.5 }
    });
    const trW1 = memOn.engramManager.getAllTraces().find((t) => t.createdWindow === 1);
    const trW2 = memOn.engramManager.getAllTraces().find((t) => t.createdWindow === 2);
    check('8 A3 STC 开启：非连锁峰值写入 slowTrace，普通连锁窗不滥打',
      Boolean(trW1 && trW1.slowTrace && trW1.slowTrace.strength === SLOW_TRACE_DEFAULTS.strength && trW1.slowTrace.consumed === false)
        && Boolean(trW2 && trW2.slowTrace === null),
      `w1=${Boolean(trW1 && trW1.slowTrace)}, w2=${Boolean(trW2 && trW2.slowTrace)}`);

    // 9–11. 同窗不消耗 / 跨窗首次半衰期消耗 + 不改 tier + 不额外加 retrievalCount / 二次不重复 + 超长间隔零噪声
    const mgr = new EngramTraceManager({ synapticTaggingCapture: true, activeThreshold: 0.60 });
    mgr.registerTrace({
      traceId: 'st-1',
      createdWindow: 1,
      sourceWindowNo: 1,
      salienceBonus: 0.05, // s0=0.55 → FADING
      slowTrace: { strength: 0.12, halfLifeDays: 7, createdAt: t0 }
    });
    // 同窗唤醒
    mgr.reactivate('st-1', 1, { now: t0 + DAY });
    const afterSameWin = mgr.getTrace('st-1');
    check('9 A3 同窗 reactivate 不消耗 slowTrace',
      afterSameWin.slowTrace.consumed === false && afterSameWin.slowTraceBoost === 0 && afterSameWin.retrievalCount === 1,
      JSON.stringify({ consumed: afterSameWin.slowTrace.consumed, boost: afterSameWin.slowTraceBoost }));

    // 跨窗恰好 7 天（1 个半衰期 → effectiveGain = 0.06）
    const tierBefore = afterSameWin.tier;
    mgr.reactivate('st-1', 2, { now: t0 + 7 * DAY });
    const afterCross = mgr.getTrace('st-1');
    check('10 A3 跨窗首次 reactivate 按 7 天半衰期消耗 slowTrace（0.06）、不改 tier、不额外加 retrievalCount',
      afterCross.slowTrace.consumed === true
        && afterCross.slowTrace.consumedWindow === 2
        && afterCross.slowTraceBoost === 0.06
        && afterCross.tier === tierBefore
        && afterCross.retrievalCount === 2,
      JSON.stringify({ boost: afterCross.slowTraceBoost, tier: afterCross.tier, ret: afterCross.retrievalCount }));

    // 二次跨窗唤醒不重复消耗 + 超长间隔（60 天：0.12 * 0.5^(60/7) ≈ 0.0003 < 0.005）
    mgr.reactivate('st-1', 3, { now: t0 + 8 * DAY });
    const afterSecond = mgr.getTrace('st-1');
    mgr.registerTrace({
      traceId: 'st-old',
      createdWindow: 1,
      sourceWindowNo: 1,
      salienceBonus: 0.10,
      slowTrace: { strength: 0.12, halfLifeDays: 7, createdAt: t0 }
    });
    mgr.reactivate('st-old', 2, { now: t0 + 60 * DAY });
    const oldTrace = mgr.getTrace('st-old');
    check('11 A3 二次跨窗唤醒不重复消耗；超长间隔 (<0.005) 标 consumed 且零噪声写入',
      afterSecond.slowTraceBoost === 0.06
        && oldTrace.slowTrace.consumed === true
        && oldTrace.slowTraceBoost === 0,
      `secondBoost=${afterSecond.slowTraceBoost}, oldBoost=${oldTrace.slowTraceBoost}, oldConsumed=${oldTrace.slowTrace.consumed}`);

    // 12. 关窗 decayAll 留存高于无 slowTrace 对照组 + 旧快照缺字段兼容
    const mgrCtrl = new EngramTraceManager({ synapticTaggingCapture: true });
    mgrCtrl.registerTrace({ traceId: 'st-ctrl', createdWindow: 1, sourceWindowNo: 1, salienceBonus: 0.05 });
    mgrCtrl.reactivate('st-ctrl', 1, { now: t0 + DAY });
    mgrCtrl.reactivate('st-ctrl', 2, { now: t0 + 7 * DAY });
    mgrCtrl.reactivate('st-ctrl', 3, { now: t0 + 8 * DAY });
    mgr.decayAll(4);
    mgrCtrl.decayAll(4);
    const legacyMgr = new EngramTraceManager();
    const restoredOk = legacyMgr.restoreFromSnapshot({
      traces: [{ traceId: 'legacy-1', sourceWindowNo: 1, createdWindow: 1, initialStrength: 0.6, currentStrength: 0.6, retrievalCount: 1, tier: 'ACTIVE' }]
    });
    const legacyReport = legacyMgr.decayAll(2);
    check('12 A3 关窗结算后留存高于无 slowTrace 对照组；旧快照缺 slowTrace 字段恢复零报错',
      mgr.getTrace('st-1').currentStrength > mgrCtrl.getTrace('st-ctrl').currentStrength
        && restoredOk === true
        && legacyReport.totalTraces === 1
        && Number.isFinite(legacyMgr.getTrace('legacy-1').currentStrength),
      `withSlow=${mgr.getTrace('st-1').currentStrength}, ctrl=${mgrCtrl.getTrace('st-ctrl').currentStrength}`);
  }

  /* ==================== B1 对数阻尼与三条通路（13–18） ==================== */
  {
    // 13. DEFAULT_DYNAMICS_CONFIG 旧默认值不动 + kappa=0 与旧公式位级等价
    const sampleTrace = { traceId: 't0', createdWindow: 1, sourceWindowNo: 1, initialStrength: 0.60, retrievalCount: 5, dreamSupport: 2 };
    const dDefault = computeEngramDecay(sampleTrace, 10, DEFAULT_DYNAMICS_CONFIG);
    const manualOld = Number(Math.min(1, Math.max(0, (0.60 * (1 + 0.15 * Math.log(6)) * (1 + 0.05 * 2)) / Math.pow(1 + 0.10 * 9, 1.15))).toFixed(4));
    check('13 B1 DEFAULT_DYNAMICS_CONFIG 既有默认值不变且 decayRateKappa=0 与旧公式位级等价',
      DEFAULT_DYNAMICS_CONFIG.beta === 0.15
        && DEFAULT_DYNAMICS_CONFIG.lambda === 0.10
        && DEFAULT_DYNAMICS_CONFIG.alpha === 1.15
        && DEFAULT_DYNAMICS_CONFIG.activeThreshold === 0.60
        && DEFAULT_DYNAMICS_CONFIG.fadingMaxChars === 60
        && DEFAULT_DYNAMICS_CONFIG.decayRateKappa === 0
        && dDefault.currentStrength === manualOld,
      `default=${dDefault.currentStrength}, manualOld=${manualOld}`);

    // 14. 校准组 0.08/0.10：n=0 与旧曲线一致；n=1/3/8 单调更强；ΔW=30,n=8 仍淡出；真机 W1 典型参数不抬高旧痕
    const calCfg = { ...DEFAULT_DYNAMICS_CONFIG, ...CALIBRATED_DYNAMICS_V30 };
    const trN0 = { traceId: 'n0', createdWindow: 1, sourceWindowNo: 1, initialStrength: 0.85, retrievalCount: 0, dreamSupport: 0 };
    const n0Old = computeEngramDecay(trN0, 6, DEFAULT_DYNAMICS_CONFIG).currentStrength;
    const n0Cal = computeEngramDecay(trN0, 6, calCfg).currentStrength;
    const s1 = computeEngramDecay({ ...trN0, retrievalCount: 1 }, 10, calCfg).currentStrength;
    const s3 = computeEngramDecay({ ...trN0, retrievalCount: 3 }, 10, calCfg).currentStrength;
    const s8 = computeEngramDecay({ ...trN0, retrievalCount: 8 }, 10, calCfg).currentStrength;
    const farFade = computeEngramDecay({ ...trN0, retrievalCount: 8 }, 31, calCfg).currentStrength;
    const w1Typical = { traceId: 'w1', createdWindow: 1, sourceWindowNo: 1, initialStrength: 0.60, retrievalCount: 8, dreamSupport: 2 };
    const w1Old = computeEngramDecay(w1Typical, 13, DEFAULT_DYNAMICS_CONFIG).currentStrength;
    const w1Cal = computeEngramDecay(w1Typical, 13, calCfg).currentStrength;
    check('14 B1 校准组 0.08/0.10：n=0 一致、n=1/3/8 单调、ΔW=30 仍淡出、真机 W1 旧痕不抬高',
      n0Old === n0Cal
        && s1 < s3 && s3 < s8
        && farFade < 0.45
        && w1Cal <= w1Old,
      `n0=${n0Old}/${n0Cal}, mono=[${s1},${s3},${s8}], far=${farFade}, w1=${w1Old}->${w1Cal}`);

    // 15. 热切通电：Memory 先 memoryDynamics=false + 磁盘存在旧 beta:0.15 快照 → 热切后生效 0.08/0.10
    const dirHot = makeTempDir();
    const memSeed = new Memory(dirHot, { memoryDynamics: true, engramConfig: { beta: 0.15, decayRateKappa: 0 } });
    memSeed.engramManager.registerTrace({ traceId: 'old-tr', createdWindow: 1, sourceWindowNo: 1 });
    memSeed.save(true);

    const memHot = new Memory(dirHot, { memoryDynamics: false });
    memHot.setMemoryDynamicsEnabled(true, resolveCalibratedDynamicsConfig());
    check('15 B1 热切通电：磁盘含旧 beta=0.15 快照时热切后生效 0.08/0.10',
      memHot.engramManager.config.beta === 0.08
        && memHot.engramManager.config.decayRateKappa === 0.10
        && memHot.engramManager.getTrace('old-tr') !== null,
      JSON.stringify({ beta: memHot.engramManager.config.beta, kappa: memHot.engramManager.config.decayRateKappa }));

    // 16. 冷启动重载：磁盘 memory.json 存在旧 beta:0.15 快照 → Brain 冷启动后仍生效 0.08/0.10
    const brainCold = new Brain(dirHot, {
      ...DEFAULTS,
      apiKey: 'sk-mock-v30-b1',
      experimentMode: 'experimental',
      experimentModules: { ...DEFAULTS.experimentModules, memoryDynamics: true, sleepConsolidation: false }
    });
    check('16 B1 冷启动重载：磁盘旧快照 beta=0.15 不覆盖 Brain 校准组 0.08/0.10',
      brainCold.memory.engramManager.config.beta === 0.08
        && brainCold.memory.engramManager.config.decayRateKappa === 0.10
        && brainCold.memory.engramManager.getTrace('old-tr') !== null,
      JSON.stringify({ beta: brainCold.memory.engramManager.config.beta, kappa: brainCold.memory.engramManager.config.decayRateKappa }));

    // 17. Replay 同源：path-dependency.js runPathDependencyExperiment 实际构造的 engramManager.config 与 Brain._buildEngramConfig 逐项相等
    let replayCfg = null;
    const origDecayAll = EngramTraceManager.prototype.decayAll;
    EngramTraceManager.prototype.decayAll = function (...args) {
      if (!replayCfg && this && this.config) replayCfg = { ...this.config };
      return origDecayAll.apply(this, args);
    };
    try {
      const evW1 = { type: 'memory_window', windowNo: 1, contentRef: 'replay-sync-win1' };
      const evW2 = { type: 'memory_window', windowNo: 2, contentRef: 'replay-sync-win2' };
      runPathDependencyExperiment({
        sequenceA: [evW1, evW2],
        sequenceB: [evW2, evW1],
        config: { experimentMode: 'experimental', experimentModules: { memoryDynamics: true } },
        probeStimulus: { category: 'environmental_probe', salience: 42, intensity: 45 }
      });
    } finally {
      EngramTraceManager.prototype.decayAll = origDecayAll;
    }
    const brainEc = brainCold._buildEngramConfig();
    check('17 B1 Replay 同源：path-dependency 与 Brain._buildEngramConfig 的 beta/decayRateKappa 逐项相等',
      replayCfg !== null
        && replayCfg.beta === brainEc.beta
        && replayCfg.decayRateKappa === brainEc.decayRateKappa
        && replayCfg.beta === 0.08
        && replayCfg.decayRateKappa === 0.10,
      JSON.stringify({ replay: replayCfg && { beta: replayCfg.beta, kappa: replayCfg.decayRateKappa }, brain: { beta: brainEc.beta, kappa: brainEc.decayRateKappa } }));

    // 18. selfNotes 联动：n=0 的便签衰减值在 0.15/0 与 0.08/0.10 下完全相等
    const dirNoteA = makeTempDir();
    const dirNoteB = makeTempDir();
    const memNoteA = new Memory(dirNoteA, { memoryDynamics: true, engramConfig: { beta: 0.15, decayRateKappa: 0 } });
    const memNoteB = new Memory(dirNoteB, { memoryDynamics: true, engramConfig: { beta: 0.08, decayRateKappa: 0.10 } });
    memNoteA.addSelfNote({ filename: 'note-a.md', content: '测试便签正文' });
    memNoteB.addSelfNote({ filename: 'note-b.md', content: '测试便签正文' });
    memNoteA.decaySelfNotes(5);
    memNoteB.decaySelfNotes(5);
    const sA = memNoteA.data.selfNotes[0].strength;
    const sB = memNoteB.data.selfNotes[0].strength;
    check('18 B1 selfNotes 联动：n=0 便签在 0.15/0 与 0.08/0.10 下衰减值完全相等',
      Number.isFinite(sA) && sA === sB,
      `sA=${sA}, sB=${sB}`);
  }

  /* ==================== B2 睡眠新旧双 pass 分名额（19–23） ==================== */
  {
    const makeB2Manager = () => {
      const m = new EngramTraceManager({ dreamRecentWindowSpan: 2 });
      // 远窗（w=1,2）高召回 ret=8
      m.registerTrace({ traceId: 'rem-1', createdWindow: 1, sourceWindowNo: 1, salienceBonus: 0.2 });
      m.registerTrace({ traceId: 'rem-2', createdWindow: 2, sourceWindowNo: 2, salienceBonus: 0.2 });
      m.getTrace('rem-1').retrievalCount = 8;
      m.getTrace('rem-2').retrievalCount = 8;
      // 近窗（w=8,9,10，满足 >= 10 - 2 = 8）低召回
      m.registerTrace({ traceId: 'rec-8', createdWindow: 8, sourceWindowNo: 8, salienceBonus: 0.1 });
      m.registerTrace({ traceId: 'rec-9', createdWindow: 9, sourceWindowNo: 9, salienceBonus: 0.1 });
      m.registerTrace({ traceId: 'rec-10', createdWindow: 10, sourceWindowNo: 10, salienceBonus: 0.1 });
      m.getTrace('rec-8').retrievalCount = 1;
      m.getTrace('rec-9').retrievalCount = 2;
      return m;
    };

    // 19. win=10, topN=3：Pass A 稳拿 2 席近窗、Pass B 稳拿 1 席远窗
    const m3 = makeB2Manager();
    const r3 = m3.consolidateByDream(10, { topN: 3 });
    check('19 B2 win=10, topN=3：近窗稳拿 2 席、远窗稳拿 1 席（远窗不再抢光 3 席）',
      r3.consolidated.length === 3
        && r3.recentConsolidated.length === 2
        && r3.remoteConsolidated.length === 1
        && r3.recentConsolidated[0] === 'rec-9'
        && r3.recentConsolidated[1] === 'rec-8'
        && r3.remoteConsolidated[0] === 'rem-1',
      JSON.stringify(r3));

    // 20. topN=1：近窗优先 1 席；近窗空时顺延远窗
    const m1 = makeB2Manager();
    const r1 = m1.consolidateByDream(10, { topN: 1 });
    const m1RemoteOnly = new EngramTraceManager({ dreamRecentWindowSpan: 2 });
    m1RemoteOnly.registerTrace({ traceId: 'rem-only', createdWindow: 1, sourceWindowNo: 1 });
    m1RemoteOnly.getTrace('rem-only').retrievalCount = 5;
    const r1Fallback = m1RemoteOnly.consolidateByDream(10, { topN: 1 });
    check('20 B2 topN=1：近窗优先 1 席，近窗空则顺延远窗',
      r1.consolidated.length === 1 && r1.recentConsolidated[0] === 'rec-9' && r1.remoteConsolidated.length === 0
        && r1Fallback.consolidated.length === 1 && r1Fallback.remoteConsolidated[0] === 'rem-only',
      JSON.stringify({ r1, r1Fallback }));

    // 21. topN=2：近窗 1 席 + 远窗 1 席
    const m2 = makeB2Manager();
    const r2 = m2.consolidateByDream(10, { topN: 2 });
    check('21 B2 topN=2：近窗 1 席 + 远窗 1 席',
      r2.consolidated.length === 2 && r2.recentConsolidated.length === 1 && r2.remoteConsolidated.length === 1,
      JSON.stringify(r2));

    // 22. 远窗为空时全部 topN 归近窗（验证 d26 场景 win=3, w=1,2,3 零回归）
    const mD26 = new EngramTraceManager();
    mD26.registerTrace({ traceId: 'a', createdWindow: 1, sourceWindowNo: 1 });
    mD26.registerTrace({ traceId: 'b', createdWindow: 2, sourceWindowNo: 2 });
    mD26.registerTrace({ traceId: 'c', createdWindow: 3, sourceWindowNo: 3 });
    mD26.getTrace('a').retrievalCount = 3;
    mD26.getTrace('b').retrievalCount = 2;
    const rD26 = mD26.consolidateByDream(3, { topN: 3 });
    check('22 B2 远窗为空时全部 topN 归近窗（d26 场景零回归）',
      JSON.stringify(rD26.consolidated) === JSON.stringify(['a', 'b', 'c'])
        && rD26.recentConsolidated.length === 3
        && rD26.remoteConsolidated.length === 0,
      JSON.stringify(rD26));

    // 23. 梦境巩固全程零新建图谱边
    const dirB2 = makeTempDir();
    const memB2 = new Memory(dirB2, { memoryDynamics: true, engramGraph: true });
    memB2.engramManager.registerTrace({ traceId: 'g-1', createdWindow: 1, sourceWindowNo: 1 });
    memB2.engramManager.registerTrace({ traceId: 'g-2', createdWindow: 10, sourceWindowNo: 10 });
    memB2.engramManager.getTrace('g-1').retrievalCount = 4;
    const edgesBefore = memB2.engramGraph.getStats().edgeCount;
    memB2.engramManager.consolidateByDream(10, { topN: 3 });
    const edgesAfter = memB2.engramGraph.getStats().edgeCount;
    check('23 B2 梦境巩固全程零新建图谱边（严守 D-26）',
      edgesBefore === 0 && edgesAfter === 0,
      `edgesBefore=${edgesBefore}, edgesAfter=${edgesAfter}`);
  }

  /* ==================== 前缀缓存不变式 & EngramGraph.getWindowConcepts（24–25） ==================== */
  {
    const dirP = makeTempDir();
    const memP = new Memory(dirP, {
      memoryDynamics: true,
      engramGraph: true,
      hippocampalIndexing: true,
      synapticTaggingCapture: true,
      engramConfig: resolveCalibratedDynamicsConfig()
    });
    memP.wardrobe = '【当前穿着】银白长发、白裙';
    const t0 = 1760000000000;
    memP.engramManager.registerTrace({
      traceId: 'p-1',
      createdWindow: 1,
      sourceWindowNo: 1,
      salienceBonus: 0.05,
      slowTrace: { strength: 0.12, halfLifeDays: 7, createdAt: t0 }
    });
    memP.data.windows.push({ windowNo: 1, text: '窗口 1 摘要', at: t0 });
    const sysBefore = memP.systemText();
    memP.engramManager.reactivate('p-1', 2, { now: t0 + 86400000 });
    memP.engramManager.consolidateByDream(2, { topN: 3 });
    const sysAfter = memP.systemText();
    check('24 前缀缓存不变式：窗内触发 A3 reactivate 与 B2 consolidateByDream 后 systemText 逐字节恒等且穿着块仍在末尾',
      sysBefore === sysAfter && sysAfter.endsWith('【当前穿着】银白长发、白裙'),
      `equal=${sysBefore === sysAfter}`);

    const g = new EngramGraph(dirP, { enabled: true });
    g.indexWindowConcepts(2, ['火箭', '轨道', '火星']);
    const enabledCues = g.getWindowConcepts(2);
    g.setEnabled(false);
    const disabledCues = g.getWindowConcepts(2);
    check('25 EngramGraph.getWindowConcepts 启用态返回排序锚词，停用态严格返回空数组（C3 隔离）',
      enabledCues.length === 3 && disabledCues.length === 0,
      JSON.stringify({ enabledCues, disabledCues }));
  }

  /* ==================== Batch M2 (P1-02): A1 事件边界跨 epoch 隔离（26） ==================== */
  {
    const H = 3600000;
    const tOld = 1750000000000;
    const tRecent = tOld + 100 * H;
    const tNow = tRecent + 1 * H;
    const dirA1Ep = makeTempDir();
    const bA1 = new Brain(dirA1Ep, {
      ...DEFAULTS,
      apiKey: 'sk-mock-v30-p102',
      experimentMode: 'experimental',
      experimentModules: {
        ...DEFAULTS.experimentModules,
        memoryDynamics: true,
        engramGraph: true,
        hippocampalIndexing: true,
        synapticTaggingCapture: true,
        interferenceSuppression: true,
        sleepConsolidation: false
      }
    });
    bA1.api.complete = async (messages) => {
      const last = messages[messages.length - 1].content;
      if (last.includes('【对话】') || last.includes('小结')) {
        return {
          text: JSON.stringify({
            windowSynthesis: {
              stableUserFacts: ['持续讨论'],
              subjectExperiences: ['连续交流'],
              indexCues: ['火星', '火箭', '轨道', '探测', '引力', '燃料']
            },
            segments: [{ range: '1-1', userGiven: ['火星'], chulanExperience: ['记录'], stateEvidence: [] }]
          }),
          observedModel: 'deepseek-flash',
          usage: { prompt_tokens: 60, completion_tokens: 30 }
        };
      }
      return { text: '[]', observedModel: 'deepseek-flash', usage: { prompt_tokens: 10, completion_tokens: 5 } };
    };
    // 归档同时存在 epoch=0 (tOld) 与 epoch=1 (tRecent) 的 W1 记录
    bA1.experiencesArchive.appendWindowArchive({
      windowNo: 1,
      epoch: 0,
      turns: 1,
      messageCount: 1,
      rawSummaryText: '旧代 W1',
      windowSynthesis: { stableUserFacts: ['旧代'] },
      events: [{ eventId: 'ep0-e1', type: 'message', source: 'user', messageId: 'ep0-m1', timestamp: tOld, windowNo: 1, payload: { content: '旧代钢琴' } }],
      segments: [],
      verifiedEvidence: []
    });
    bA1.experiencesArchive.appendWindowArchive({
      windowNo: 1,
      epoch: 1,
      turns: 1,
      messageCount: 1,
      rawSummaryText: '新代 W1',
      windowSynthesis: { stableUserFacts: ['新代'] },
      events: [{ eventId: 'ep1-e1', type: 'message', source: 'user', messageId: 'ep1-m1', timestamp: tRecent, windowNo: 1, payload: { content: '新代钢琴' } }],
      segments: [],
      verifiedEvidence: []
    });
    bA1.memory.data.epoch = 1;
    bA1.memory.data.windowNo = 2;
    bA1.memory.data.lastRegisteredWindow = 1;
    bA1.memory.data.lastSensitizedWindow = 1;
    bA1.memory.data.windows.push({ windowNo: 1, text: '新代 W1', at: tRecent });
    bA1.memory.engramManager.registerTrace({ traceId: 'w1', createdWindow: 1, sourceWindowNo: 1 });
    bA1.memory.engramGraph.indexWindowConcepts(1, ['钢琴', '和弦', '乐谱', '节拍', '练习', '曲目']);
    bA1.memory.append('user', '接着刚才聊火星火箭');
    bA1.memory.append('assistant', '好，接着聊');
    bA1.memory.data.history[0].t = tNow;
    bA1.memory.data.history[1].t = tNow + 2000;
    await bA1.closeWindow({ closeReason: 'turn_limit' });
    const w1Trace = bA1.memory.engramManager.getTrace('w1');
    const temporalEdgeCount = bA1.memory.engramGraph.getStats().edgeCount;
    // 若误读 epoch=0 的 tOld（间隔 101h >= 24h + 概念漂移），会误判边界并施加抑制且断时间边；正确读 epoch=1 的 tRecent（间隔 1h）不应抑制且保留时间边
    check('26 BatchM2-P1-02：A1 事件边界按同代 epoch=1 匹配上窗时间戳（不误读 epoch=0 旧时间戳触发虚假抑制或断时间边）',
      w1Trace && w1Trace.suppressionFactor === 1.0 && temporalEdgeCount >= 1,
      JSON.stringify({ suppression: w1Trace && w1Trace.suppressionFactor, edgeCount: temporalEdgeCount }));
  }

  console.log(`\n总计：${failures === 0 ? '全部通过' : failures + ' 项失败'}`);
  process.exitCode = failures === 0 ? 0 : 1;
})();
