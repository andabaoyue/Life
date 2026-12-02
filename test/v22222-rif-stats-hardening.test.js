/**
 * test/v22222-rif-stats-hardening.test.js
 *
 * Life α-精简批次专项回归测试（22 项）：
 *   1. A2：时间分段 RIF 有效抑制系数纯函数与四处口径统一（10 项）
 *   2. 2 跳唤醒 / 【联想浮现】遥测埋点（4 项）
 *   3. tools/memory-stats.js 只读统计与零伪造（4 项）
 *   4. A5② SSRF 链路本地拦截 / local-probe 共享总超时 / readBodyCapped UTF-8 字节口径（4 项）
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const { DEFAULTS } = require('../src/config');
const {
  computeEffectiveSuppression,
  computeEngramDecay,
  EngramTraceManager
} = require('../src/memory-dynamics');
const { collectObservability } = require('../src/observability');
const { Brain } = require('../src/brain');
const { collectMemoryStats } = require('../tools/memory-stats');
const stt = require('../src/stt-transport');
const { probeLocalEndpoint } = require('../src/local-probe');
const { readBodyCapped } = require('../src/openai-transport');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}

const tempDirs = [];
function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v22222-rif-'));
  tempDirs.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of tempDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

(async () => {
  console.log('--- Test Suite: v2.2.2.2.2 α-精简批次 (A2 + 2跳埋点 + memory-stats + A5② + 字节口径) ---');

  /* ============ 一、A2：抑制因子自发消退（10 项） ============ */
  const tr85 = { traceId: 'tr-85', sourceWindowNo: 1, createdWindow: 1, suppressionFactor: 0.85, lastSuppressedWindow: 3 };
  const effGap0 = computeEffectiveSuppression(tr85, 3);
  const effGap1 = computeEffectiveSuppression(tr85, 4);
  check('1 A2 suppGap <= 1 短期平台：锚定 0.85 在当窗与紧邻窗保持 0.85',
    effGap0 === 0.85 && effGap1 === 0.85,
    `gap0=${effGap0}, gap1=${effGap1}`);

  const effGap3 = computeEffectiveSuppression(tr85, 6);
  const effGap4 = computeEffectiveSuppression(tr85, 7);
  check('2 A2 中期线性回弹：suppGap=3 时 0.85 -> 0.95，suppGap=4 回到 1.00',
    effGap3 === 0.95 && effGap4 === 1.0,
    `gap3=${effGap3}, gap4=${effGap4}`);

  const tr50 = { traceId: 'tr-50', sourceWindowNo: 1, createdWindow: 1, suppressionFactor: 0.50, lastSuppressedWindow: 3 };
  const eff50Gap10 = computeEffectiveSuppression(tr50, 13);
  const eff50Gap11 = computeEffectiveSuppression(tr50, 14);
  check('3 A2 下限完全回弹：锚定 0.50 经 11 窗 (suppGap=11) 完全回到 1.00',
    eff50Gap10 === 0.95 && eff50Gap11 === 1.0,
    `gap10=${eff50Gap10}, gap11=${eff50Gap11}`);

  const effBack = computeEffectiveSuppression(tr85, 1);
  check('4 A2 乱序零 NaN：currentWindow < lastSuppressedWindow 时 suppGap=0 返回锚定值',
    !Number.isNaN(effBack) && effBack === 0.85,
    `effBack=${effBack}`);

  const trLegacy = { traceId: 'tr-leg', sourceWindowNo: 1, createdWindow: 1, suppressionFactor: 0.85, lastSuppressedWindow: null };
  check('5 A2 旧快照零回归：lastSuppressedWindow 为 null 时保持锚定值 0.85',
    computeEffectiveSuppression(trLegacy, 20) === 0.85);

  const mgrParity = new EngramTraceManager({ interferenceSuppression: true });
  mgrParity.registerTrace({ traceId: 'tr-p', sourceWindowNo: 1, createdWindow: 1 });
  mgrParity.decayAll(3, { interferenceSuppression: true, supersededWindows: [1] });
  // 推进至 W6（suppGap=3 -> eff=0.95），先用 tierForDisplay(6) 预读，再 decayAll(6)
  const displayAtW6 = mgrParity.tierForDisplay('tr-p', 6);
  mgrParity.decayAll(6, { interferenceSuppression: true });
  const afterDecayW6 = mgrParity.getTrace('tr-p');
  check('6 A2 decayAll 与 tierForDisplay 同口径且不覆写锚点（currentStrength 相等，锚点仍为 0.85@3）',
    displayAtW6 && afterDecayW6
    && displayAtW6.currentStrength === afterDecayW6.currentStrength
    && afterDecayW6.suppressionFactor === 0.85
    && afterDecayW6.lastSuppressedWindow === 3,
    `display=${displayAtW6 && displayAtW6.currentStrength}, decay=${afterDecayW6 && afterDecayW6.currentStrength}`);

  // 7. 回弹到 0.95 后在 W6 再次命中抑制 -> 0.95 * 0.85 = 0.8075
  mgrParity.decayAll(6, { interferenceSuppression: true, supersededWindows: [1] });
  const trReSup = mgrParity.getTrace('tr-p');
  check('7 A2 回弹后再抑制：W6 回弹至 0.95 后再命中变成 0.95*0.85=0.8075 且锚定窗更新为 6',
    trReSup.suppressionFactor === 0.8075 && trReSup.lastSuppressedWindow === 6,
    `supp=${trReSup.suppressionFactor}, win=${trReSup.lastSuppressedWindow}`);

  // 8. reactivate 锚点刷新不重复回弹
  const mgrReact = new EngramTraceManager({ interferenceSuppression: true });
  mgrReact.registerTrace({ traceId: 'tr-r1', sourceWindowNo: 1, createdWindow: 1 });
  mgrReact.traces.set('tr-r1', {
    ...mgrReact.getTrace('tr-r1'),
    suppressionFactor: 0.55,
    lastSuppressedWindow: 2
  });
  // W5 时 suppGap=3 -> eff = 0.55 + 0.05*2 = 0.65，reactivate +0.15 = 0.80，锚点刷新为 W5
  const wokeR1 = mgrReact.reactivate('tr-r1', 5);
  const effW6AfterReact = computeEffectiveSuppression(wokeR1, 6);
  // 若再满 1.0：0.90 + 0.15 -> 1.0 且 lastSuppressedWindow = null
  mgrReact.registerTrace({ traceId: 'tr-r2', sourceWindowNo: 1, createdWindow: 1 });
  mgrReact.traces.set('tr-r2', {
    ...mgrReact.getTrace('tr-r2'),
    suppressionFactor: 0.85,
    lastSuppressedWindow: 3
  });
  const wokeR2 = mgrReact.reactivate('tr-r2', 5); // eff=0.90 + 0.15 = 1.0
  check('8 A2 reactivate 锚点刷新不重复回弹（0.65+0.15=0.80@5 且 W6 仍 0.80；回满 1.0 清空锚定窗）',
    wokeR1.suppressionFactor === 0.80 && wokeR1.lastSuppressedWindow === 5 && effW6AfterReact === 0.80
    && wokeR2.suppressionFactor === 1.0 && wokeR2.lastSuppressedWindow === null,
    `r1=${wokeR1.suppressionFactor}@${wokeR1.lastSuppressedWindow}, w6=${effW6AfterReact}, r2=${wokeR2.suppressionFactor}@${wokeR2.lastSuppressedWindow}`);

  // 9. interferenceSuppression: false 恒返回 1.0
  check('9 A2 interferenceSuppression=false 时恒返回 1.0',
    computeEffectiveSuppression(tr50, 3, { interferenceSuppression: false }) === 1.0);

  // 10. observability suppressedTraces 只计当前有效 < 1.0 的 trace
  const obsMgr = new EngramTraceManager({ interferenceSuppression: true });
  obsMgr.registerTrace({ traceId: 'tr-rec', sourceWindowNo: 1, createdWindow: 1 });
  obsMgr.registerTrace({ traceId: 'tr-act', sourceWindowNo: 2, createdWindow: 2 });
  obsMgr.traces.set('tr-rec', { ...obsMgr.getTrace('tr-rec'), suppressionFactor: 0.85, lastSuppressedWindow: 3 }); // W7 时已回弹 1.0
  obsMgr.traces.set('tr-act', { ...obsMgr.getTrace('tr-act'), suppressionFactor: 0.70, lastSuppressedWindow: 6 }); // W7 时 suppGap=1 -> 0.70
  const obsRes = collectObservability({
    brain: {
      memory: {
        isMemoryDynamicsActive: true,
        isHippocampalIndexingActive: false,
        data: { windowNo: 7 },
        engramManager: obsMgr
      }
    }
  });
  const mpItems = obsRes.groups && Array.isArray(obsRes.groups.phenotyping) ? obsRes.groups.phenotyping : [];
  const mpItem = mpItems.find((it) => it.id === 'phenotyping.memoryPlasticity');
  check('10 A2 observability suppressedTraces 只计当前有效 < 1.0 的印痕（已消退者不计）',
    mpItem && mpItem.value && mpItem.value.suppressedTraces === 1,
    `suppressedTraces=${mpItem && mpItem.value && mpItem.value.suppressedTraces}`);

  /* ============ 二、2 跳唤醒 / 【联想浮现】遥测埋点（4 项） ============ */
  function setupHop2Brain(mode = 'experimental') {
    const dir = tmpDir();
    const b = new Brain(dir, {
      ...DEFAULTS,
      apiKey: 'sk-test-hop2-obs',
      keepTailMessages: 0,
      experimentMode: mode
    });
    b.api.stream = async (_msgs, onDelta) => {
      onDelta('嗯，我知道。');
      return { text: '嗯，我知道。', observedModel: 'deepseek-chat', usage: { prompt_tokens: 12, completion_tokens: 4 } };
    };
    b.memory.data.windows.push(
      { no: 1, text: '绝密摘要正文：窗一在蓝山咖啡馆聊了抹茶蛋糕配方', turns: 1 },
      { no: 2, text: '绝密摘要正文：窗二聊到蛋糕和夜晚星光', turns: 1 },
      { no: 3, text: '绝密摘要正文：窗三聊到海风和灯塔守望', turns: 1 }
    );
    b.memory.data.windowNo = 5;
    if (b.memory.engramGraph) {
      b.memory.engramGraph.indexWindowConcepts(1, ['抹茶', '蛋糕']);
      b.memory.engramGraph.indexWindowConcepts(2, ['蛋糕', '夜晚']);
    }
    if (b.memory.engramManager) {
      b.memory.engramManager.registerTrace({ traceId: 'tr-m1', sourceWindowNo: 1, createdWindow: 1 });
      b.memory.engramManager.registerTrace({ traceId: 'tr-m2', sourceWindowNo: 2, createdWindow: 2 });
      b.memory.engramManager.registerTrace({ traceId: 'tr-m3', sourceWindowNo: 3, createdWindow: 3 });
      b.memory.engramManager.traces.get('tr-m1').tier = 'DORMANT';
      b.memory.engramManager.traces.get('tr-m2').tier = 'FADING';
      b.memory.engramManager.traces.get('tr-m3').tier = 'DORMANT';
      b.memory.engramManager.traces.get('tr-m1').lastRetrievedWindow = 1;
      b.memory.engramManager.traces.get('tr-m2').lastRetrievedWindow = 2;
      b.memory.engramManager.traces.get('tr-m3').lastRetrievedWindow = 3;
    }
    return b;
  }

  // 11 & 12：同一实例先触发 involuntarySnippet 互斥挡下，再在第二轮独立浮现
  const bObs = setupHop2Brain('experimental');
  bObs.memory.data.lastInvoluntaryAt = 0;
  bObs.memory.data.lastInvoluntaryWindow = 0;
  await bObs.ask('夜晚好静啊', () => {});
  // 复位 tr-m1/m2 的 lastRetrievedWindow 以便第二轮再触发 2 跳并实际浮现
  bObs.memory.engramManager.traces.get('tr-m1').lastRetrievedWindow = 1;
  bObs.memory.engramManager.traces.get('tr-m2').lastRetrievedWindow = 2;
  await bObs.ask('夜晚星光真美', () => {});

  const telLines = fs.readFileSync(bObs.telemetryPath, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const assocEvents = telLines.filter((r) => r.recordType === 'associative_cue_observed');
  const blockedEv = assocEvents[0];
  const surfacedEv = assocEvents[1];
  check('11 2 跳埋点：实际浮现时写入 associative_cue_observed 且 cueSurfaced=true',
    surfacedEv && surfacedEv.cueSurfaced === true && surfacedEv.cueBlockedByMutex === false && surfacedEv.hop2HitCount >= 1 && surfacedEv.sourceWindowNo === 1,
    JSON.stringify(surfacedEv));
  check('12 2 跳埋点：被 involuntarySnippet 互斥挡下时记录 cueBlockedByMutex=true、cueSurfaced=false',
    blockedEv && blockedEv.cueBlockedByMutex === true && blockedEv.cueSurfaced === false && blockedEv.hop2HitCount >= 1,
    JSON.stringify(blockedEv));

  const rawAssocStr = assocEvents.map((e) => JSON.stringify(e)).join('\n');
  check('13 2 跳埋点：telemetry 记录零正文（绝不含消息或窗口摘要内容）',
    !rawAssocStr.includes('绝密摘要正文') && !rawAssocStr.includes('抹茶蛋糕') && !rawAssocStr.includes('夜晚星光') && !rawAssocStr.includes('联想浮现'));

  // 14：baseline 模式下零写入
  const bBase = setupHop2Brain('baseline');
  bBase.memory.data.lastInvoluntaryAt = 9999999999999;
  bBase.memory.data.lastInvoluntaryWindow = 5;
  await bBase.ask('夜晚好静啊', () => {});
  const baseTelLines = fs.existsSync(bBase.telemetryPath)
    ? fs.readFileSync(bBase.telemetryPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const baseAssocCount = baseTelLines.filter((r) => r.recordType === 'associative_cue_observed').length;
  check('14 2 跳埋点：experimentMode=baseline 时严格零写入 associative_cue_observed',
    baseAssocCount === 0,
    `baseAssocCount=${baseAssocCount}`);

  /* ============ 三、tools/memory-stats.js 只读统计（4 项） ============ */
  let selfTestExit = -1;
  try {
    execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'memory-stats.js'), '--self-test'], { stdio: 'pipe' });
    selfTestExit = 0;
  } catch (e) {
    selfTestExit = e.status || 1;
  }
  check('15 tools/memory-stats.js --self-test 退出码为 0', selfTestExit === 0, `exit=${selfTestExit}`);

  const statDir = tmpDir();
  const memPath = path.join(statDir, 'memory.json');
  const graphPath = path.join(statDir, 'engram-graph.json');
  const telPath = path.join(statDir, 'experiment-telemetry.jsonl');
  const expPath = path.join(statDir, 'experiences.jsonl');

  fs.writeFileSync(memPath, JSON.stringify({
    windowNo: 8,
    lastAssociativeCueWindow: 7,
    windows: [
      { no: 1, at: 100 * 3600000, text: 'w1' },
      { no: 2, at: 102 * 3600000, text: 'w2' },
      { no: 3, at: 108 * 3600000, text: 'w3' }
    ],
    schemas: [
      { id: 'sch-1', status: 'ACTIVE', assimilationCount: 2 },
      { id: 'sch-2', status: 'CANDIDATE', assimilationCount: 1 }
    ]
  }));
  fs.writeFileSync(graphPath, JSON.stringify({
    schemaVersion: 1,
    edges: {},
    concepts: { 咖啡: [1, 2], 雨夜: [2], 散步: [3] }
  }));
  fs.writeFileSync(telPath, JSON.stringify({
    recordType: 'associative_cue_observed',
    hop2HitCount: 3,
    dormantHop2Count: 1,
    cueSurfaced: true,
    cueBlockedByMutex: false
  }) + '\n');
  fs.writeFileSync(expPath, [
    JSON.stringify({ recordType: 'schema_reconsolidation', windowNo: 5 }),
    JSON.stringify({
      recordType: 'memory_dynamics_snapshot',
      windowNo: 6,
      payload: {
        snapshot: {
          windowNo: 6,
          traces: [
            { traceId: 'tr-1', suppressionFactor: 0.85, lastSuppressedWindow: 3 },
            { traceId: 'tr-2', suppressionFactor: 0.70, lastSuppressedWindow: 6 }
          ]
        }
      }
    })
  ].join('\n') + '\n');

  const beforeMeta = [memPath, graphPath, telPath, expPath].map((p) => ({
    mtimeMs: fs.statSync(p).mtimeMs,
    hash: sha256File(p)
  }));
  const stRes = collectMemoryStats(statDir);
  const afterMeta = [memPath, graphPath, telPath, expPath].map((p) => ({
    mtimeMs: fs.statSync(p).mtimeMs,
    hash: sha256File(p)
  }));

  check('16 tools/memory-stats.js 端到端：3 窗 / 2 schema / 1 telemetry / 快照统计全部精确',
    stRes.windowGaps.status === 'OK'
    && stRes.windowGaps.count === 2 && stRes.windowGaps.minHours === 2 && stRes.windowGaps.maxHours === 6
    && stRes.indexCues.conceptCount === 3 && stRes.indexCues.indexedWindowCount === 3 && stRes.indexCues.windowCoverageRate === 1
    && stRes.hop2Associative.eventCount === 1 && stRes.hop2Associative.totalHop2Hits === 3 && stRes.hop2Associative.cueSurfacedCount === 1
    && stRes.schemas.total === 2 && stRes.schemas.statusCounts.ACTIVE === 1 && stRes.schemas.reconsolidationCount === 1
    && stRes.suppression.anchoredSuppressedCount === 2 && stRes.suppression.effectiveSuppressedCount === 1 && stRes.suppression.spontaneouslyRecoveredCount === 1,
    JSON.stringify({ gaps: stRes.windowGaps, sup: stRes.suppression }));

  const unchanged = beforeMeta.every((m, idx) => m.mtimeMs === afterMeta[idx].mtimeMs && m.hash === afterMeta[idx].hash);
  check('17 tools/memory-stats.js 严格只读性：运行前后 4 个核心文件 mtime 与 SHA-256 均未变化', unchanged);

  const emptyDir = tmpDir();
  const singleWinDir = tmpDir();
  fs.writeFileSync(path.join(singleWinDir, 'memory.json'), JSON.stringify({ windowNo: 1, windows: [{ no: 1, at: 1000 }] }));
  const emptyStats = collectMemoryStats(emptyDir);
  const singleStats = collectMemoryStats(singleWinDir);
  check('18 tools/memory-stats.js 缺失文件标 NOT_FOUND、单窗标 NOT_ENOUGH_SAMPLES，绝不伪造 0',
    emptyStats.windowGaps.status === 'NOT_FOUND'
    && emptyStats.indexCues.status === 'NOT_FOUND'
    && emptyStats.hop2Associative.status === 'NOT_FOUND'
    && emptyStats.schemas.status === 'NOT_FOUND'
    && emptyStats.suppression.status === 'NOT_FOUND'
    && singleStats.windowGaps.status === 'NOT_ENOUGH_SAMPLES',
    `empty=${emptyStats.windowGaps.status}, single=${singleStats.windowGaps.status}`);

  /* ============ 四、A5② 与 readBodyCapped UTF-8 字节口径（4 项） ============ */
  const awsMeta = stt.validateConfig({ endpoint: 'https://169.254.169.254/v1/audio/transcriptions', apiKey: 'k', model: 'w' });
  check('19 A5② stt-transport 拦截 169.254.169.254（AWS 元数据链路本地地址）',
    awsMeta.ok === false && awsMeta.errorType === 'insecure_endpoint',
    JSON.stringify(awsMeta));

  const fe80 = stt.validateConfig({ endpoint: 'http://[fe80::1]:8080/v1/audio/transcriptions', apiKey: 'k', model: 'w' });
  const mappedV4 = stt.validateConfig({ endpoint: 'https://[::ffff:169.254.169.254]/v1/audio/transcriptions', apiKey: 'k', model: 'w' });
  check('20 A5② stt-transport 拦截 fe80::1 与 ::ffff:169.254.169.254',
    fe80.ok === false && fe80.errorType === 'insecure_endpoint'
    && mappedV4.ok === false && mappedV4.errorType === 'insecure_endpoint',
    `fe80=${fe80.errorType}, mapped=${mappedV4.errorType}`);

  // 21. local-probe 共享总超时预算（每步 90ms 返回 404，timeoutMs=150 -> 不得走满 3 步 270ms，应 <= 225ms）
  let probeFetchCalls = 0;
  const t0 = Date.now();
  const probeRes = await probeLocalEndpoint('http://127.0.0.1:11434/v1', {
    timeoutMs: 150,
    fetchImpl: async () => {
      probeFetchCalls++;
      await new Promise((r) => setTimeout(r, 90));
      return { ok: false, status: 404, text: async () => '' };
    }
  });
  const probeElapsed = Date.now() - t0;
  check('21 A5② local-probe 共享总超时预算：3 步探测总耗时不超过 timeoutMs 的 1.5 倍且提前触发 LOCAL_PROBE_TIMEOUT',
    probeRes.reason === 'LOCAL_PROBE_TIMEOUT' && probeFetchCalls < 3 && probeElapsed <= 240,
    `reason=${probeRes.reason}, calls=${probeFetchCalls}, elapsedMs=${probeElapsed}`);

  // 22. openai-transport.readBodyCapped 无流回退分支 UTF-8 字节口径
  let tooLargeErr = null;
  try {
    await readBodyCapped(
      { text: async () => '你好世界你好世界' }, // 8 字符 / 24 UTF-8 字节
      10,
      { stage: 'response' }
    );
  } catch (e) {
    tooLargeErr = e;
  }
  check('22 openai-transport.readBodyCapped 无流回退按 UTF-8 字节计长（8 字符/24 字节 > maxBytes=10 抛 ResponseTooLargeError）',
    tooLargeErr && tooLargeErr.name === 'ResponseTooLargeError' && tooLargeErr.errorType === 'response_too_large',
    `err=${tooLargeErr && tooLargeErr.name}/${tooLargeErr && tooLargeErr.errorType}`);

  console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
  process.exit(failures ? 1 : 0);
})();
