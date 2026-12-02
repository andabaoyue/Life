/**
 * test/v23-memory-stats-metabolic-trend.test.js
 *
 * Life v2.3 Batch 2 专项回归测试（13 项）：
 *   tools/memory-stats.js 第 6 块「跨窗代谢一阶差分」（纯只读观测）
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const {
  MOOD_HALF_LIFE_HOURS,
  analyzeMetabolicTrend,
  collectMemoryStats,
  formatReport
} = require('../tools/memory-stats');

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

function makeSnap(windowNo, timestamp, {
  energy = 100,
  restPressure = 0,
  arousal = 50,
  warmth = 50,
  stillness = 50,
  lastWindowTension = 0,
  approachingOverload = undefined
} = {}) {
  const state = { energy, restPressure, arousal };
  if (approachingOverload !== undefined) {
    state.approachingOverload = approachingOverload;
  }
  return {
    recordType: 'internal_regulation_snapshot',
    windowNo,
    payload: {
      timestamp,
      state,
      mood: { warmth, stillness },
      lastWindowTension
    }
  };
}

(() => {
  console.log('--- Test Suite: v2.3 Batch 2 跨窗代谢一阶差分只读观测 ---');

  /* ============ 1–3. 内部正对照（4 窗手算精确相等）+ 反向判别力 + 分位数/连串 ============ */
  const H = 3600000;
  const fourWinRecords = [
    makeSnap(1, 1000 * H, { energy: 80, restPressure: 20, arousal: 50, warmth: 70, stillness: 66, lastWindowTension: 0.2 }),
    makeSnap(2, 1048 * H, { energy: 68, restPressure: 32, arousal: 44, warmth: 60, stillness: 74, lastWindowTension: 0.5 }),
    makeSnap(3, 1072 * H, { energy: 56, restPressure: 44, arousal: 50, warmth: 50, stillness: 50, lastWindowTension: 0.1 }),
    makeSnap(4, 1120 * H, { energy: 62, restPressure: 38, arousal: 56, warmth: 62, stillness: 42, lastWindowTension: 0.25 })
  ];
  const res4 = analyzeMetabolicTrend({ exists: true, records: fourWinRecords });

  const s0 = res4.samples && res4.samples[0];
  const s1 = res4.samples && res4.samples[1];
  const s2 = res4.samples && res4.samples[2];

  const posExact = res4.status === 'OK'
    && MOOD_HALF_LIFE_HOURS === 48
    && res4.snapshotCount === 4
    && res4.sampleCount === 3
    && res4.gapCount === 0
    // W1 -> W2 (48h, factor = 0.5)
    && s0.fromWindow === 1 && s0.toWindow === 2 && s0.deltaHours === 48
    && s0.dEnergy === -12 && s0.dEnergyPerHour === -0.25
    && s0.dRestPressure === 12 && s0.dRestPressurePerHour === 0.25
    && s0.dArousal === -6 && s0.dArousalPerHour === -0.125
    && s0.dMoodWarmth === -10 && s0.dMoodStillness === 8
    && s0.moodWarmthInjection === 0 && s0.moodStillnessInjection === 16
    && s0.dLastWindowTension === 0.3
    // W2 -> W3 (24h, factor = SQRT1_2)
    && s1.fromWindow === 2 && s1.toWindow === 3 && s1.deltaHours === 24
    && s1.dEnergy === -12 && s1.dEnergyPerHour === -0.5
    && s1.dRestPressure === 12 && s1.dRestPressurePerHour === 0.5
    && s1.dArousal === 6 && s1.dArousalPerHour === 0.25
    && s1.dMoodWarmth === -10 && s1.dMoodStillness === -24
    && s1.moodWarmthInjection === -7.0711 && s1.moodStillnessInjection === -16.9706
    && s1.dLastWindowTension === -0.4
    // W3 -> W4 (48h, factor = 0.5)
    && s2.fromWindow === 3 && s2.toWindow === 4 && s2.deltaHours === 48
    && s2.dEnergy === 6 && s2.dEnergyPerHour === 0.125
    && s2.dRestPressure === -6 && s2.dRestPressurePerHour === -0.125
    && s2.dArousal === 6 && s2.dArousalPerHour === 0.125
    && s2.dMoodWarmth === 12 && s2.dMoodStillness === -8
    && s2.moodWarmthInjection === 12 && s2.moodStillnessInjection === -8
    && s2.dLastWindowTension === 0.15;

  check('1 内部正对照：4 窗合成快照的一阶差分、Δt 归一化与 48h 净注入估算全部精确相等',
    posExact,
    JSON.stringify({ s0, s1, s2 }));

  // 2. 反向判别力：若不剥离 48h 半衰期（factor 恒设 1），得到的是未剥离增量，必与实际结果不同
  const noDecayWarmth0 = s0.dMoodWarmth;   // -10
  const noDecayWarmth1 = s1.dMoodWarmth;   // -10
  const noDecayStill0 = s0.dMoodStillness; // 8
  const noDecayStill1 = s1.dMoodStillness; // -24
  check('2 反向判别力：factor=1（不剥离 48h 衰减）时净注入期望值与剥离版严格不同',
    s0.moodWarmthInjection !== noDecayWarmth0
    && s1.moodWarmthInjection !== noDecayWarmth1
    && s0.moodStillnessInjection !== noDecayStill0
    && s1.moodStillnessInjection !== noDecayStill1,
    `warmth=(${s0.moodWarmthInjection} vs ${noDecayWarmth0}, ${s1.moodWarmthInjection} vs ${noDecayWarmth1})`);

  // 3. 分位数与 maxDeclineStreak 精确校验
  const fE = res4.fields.dEnergy;
  const stk = res4.maxDeclineStreak;
  check('3 分位数与 maxDeclineStreak：dEnergy 分位数 [-12,-12,-12,-3,6] 及 5 项最长负向连串精确成立',
    fE.min === -12 && fE.p25 === -12 && fE.p50 === -12 && fE.p75 === -3 && fE.max === 6
    && stk.energy === 2
    && stk.restPressure === 1
    && stk.arousal === 1
    && stk.moodWarmthInjection === 1
    && stk.moodStillnessInjection === 2,
    JSON.stringify({ fE, stk }));

  /* ============ 4–5. 缺口不跨差与全跳号降级 ============ */
  const gappedRes = analyzeMetabolicTrend({
    exists: true,
    records: [
      makeSnap(1, 100 * H, { energy: 90 }),
      makeSnap(2, 110 * H, { energy: 80 }),
      makeSnap(4, 130 * H, { energy: 60 }),
      makeSnap(5, 140 * H, { energy: 50 })
    ]
  });
  const hasCrossGap = (gappedRes.samples || []).some((s) => s.fromWindow === 2 && s.toWindow === 4);
  check('4 缺口不跨差：W1,2,4,5 只产 2 个样本、gapCount===1、无 2->4 且跳号断开连串（maxStreak=1）',
    gappedRes.status === 'OK'
    && gappedRes.snapshotCount === 4
    && gappedRes.sampleCount === 2
    && gappedRes.gapCount === 1
    && !hasCrossGap
    && gappedRes.maxDeclineStreak.energy === 1,
    JSON.stringify({ count: gappedRes.sampleCount, gap: gappedRes.gapCount, streak: gappedRes.maxDeclineStreak }));

  const allGapRes = analyzeMetabolicTrend({
    exists: true,
    records: [
      makeSnap(1, 100 * H, { energy: 90 }),
      makeSnap(3, 120 * H, { energy: 80 }),
      makeSnap(5, 140 * H, { energy: 70 })
    ]
  });
  check('5 全跳号无相邻窗：W1,3,5 返回 NOT_ENOUGH_SAMPLES 且准确保留 snapshotCount=3, gapCount=2',
    allGapRes.status === 'NOT_ENOUGH_SAMPLES'
    && allGapRes.snapshotCount === 3
    && allGapRes.gapCount === 2
    && allGapRes.sampleCount === 0,
    JSON.stringify(allGapRes));

  /* ============ 6–8. 同窗末条去重、非法窗号过滤、approachingOverload 排除 ============ */
  const dedupRes = analyzeMetabolicTrend({
    exists: true,
    records: [
      makeSnap(1, 100 * H, { energy: 80 }),
      // 同窗 W2：时间戳更大的排在前面，乱序也必须取时间戳更大者 (200*H, energy=60)
      makeSnap(2, 200 * H, { energy: 60 }),
      makeSnap(2, 150 * H, { energy: 70 }),
      // 同窗 W3：相同时间戳按出现顺序取最后一条 (energy=55)
      makeSnap(3, 248 * H, { energy: 50 }),
      makeSnap(3, 248 * H, { energy: 55 })
    ]
  });
  check('6 同窗取末条：按 (payload.timestamp, 出现顺序) 取最后一条（W2=60, W3=55）',
    dedupRes.status === 'OK'
    && dedupRes.snapshotCount === 3
    && dedupRes.samples[0].dEnergy === -20
    && dedupRes.samples[1].dEnergy === -5,
    JSON.stringify(dedupRes.samples));

  const filterRes = analyzeMetabolicTrend({
    exists: true,
    records: [
      { recordType: 'schema_reconsolidation', windowNo: 1 },
      { recordType: 'internal_regulation_snapshot', windowNo: 1, payload: {} }, // 缺 state
      makeSnap(0, 100 * H, { energy: 99 }),
      makeSnap(-2, 100 * H, { energy: 99 }),
      makeSnap(1.5, 100 * H, { energy: 99 }),
      makeSnap('2', 100 * H, { energy: 99 }),
      makeSnap(null, 100 * H, { energy: 99 }),
      makeSnap(1, 100 * H, { energy: 80, approachingOverload: true }),
      makeSnap(2, 124 * H, { energy: 70, approachingOverload: false })
    ]
  });
  check('7 非法 windowNo（0/-2/1.5/"2"/null）与缺 state 杂项全过滤，仅剩 W1->W2 且零 NaN',
    filterRes.status === 'OK'
    && filterRes.snapshotCount === 2
    && filterRes.sampleCount === 1
    && filterRes.samples[0].dEnergy === -10
    && !JSON.stringify(filterRes).includes('NaN'),
    JSON.stringify(filterRes.samples));

  const serializedFilter = JSON.stringify({
    fields: Object.keys(filterRes.fields),
    streaks: Object.keys(filterRes.maxDeclineStreak),
    sampleKeys: Object.keys(filterRes.samples[0])
  });
  check('8 防御④：approachingOverload 严格不得进入 samples、fields 或 maxDeclineStreak',
    !serializedFilter.includes('approachingOverload'),
    serializedFilter);

  /* ============ 9–10. 状态码不撒谎 + 时钟回拨安全降级 ============ */
  const notFoundRes = analyzeMetabolicTrend({ exists: false, records: [] });
  const emptyExpRes = analyzeMetabolicTrend({ exists: true, records: [] });
  const singleSnapRes = analyzeMetabolicTrend({ exists: true, records: [makeSnap(1, 100 * H)] });
  check('9 认识论诚实：无文件返回 NOT_FOUND，零快照与单窗返回 NOT_ENOUGH_SAMPLES（绝不伪造 0）',
    notFoundRes.status === 'NOT_FOUND'
    && emptyExpRes.status === 'NOT_ENOUGH_SAMPLES' && emptyExpRes.snapshotCount === 0
    && singleSnapRes.status === 'NOT_ENOUGH_SAMPLES' && singleSnapRes.snapshotCount === 1,
    JSON.stringify({ notFoundRes, emptyExpRes, singleSnapRes }));

  const rollbackRes = analyzeMetabolicTrend({
    exists: true,
    records: [
      makeSnap(1, 200 * H, { energy: 80, warmth: 70, stillness: 60 }),
      makeSnap(2, 150 * H, { energy: 70, warmth: 65, stillness: 55 }) // curTs < prevTs
    ]
  });
  const rb0 = rollbackRes.samples[0];
  check('10 时钟回拨安全降级：deltaHours / 每小时率 / moodInjection 均为 null，dEnergy 正常产出且零 NaN',
    rollbackRes.status === 'OK'
    && rb0.deltaHours === null
    && rb0.dEnergy === -10
    && rb0.dEnergyPerHour === null
    && rb0.moodWarmthInjection === null
    && rb0.moodStillnessInjection === null
    && !JSON.stringify(rollbackRes).includes('NaN'),
    JSON.stringify(rb0));

  /* ============ 11–13. 严格只读不读 internal-regulation.json + 报告第 6 段 + CLI 端到端 ============ */
  const roDir = tmpDir();
  const memPath = path.join(roDir, 'memory.json');
  const graphPath = path.join(roDir, 'engram-graph.json');
  const telPath = path.join(roDir, 'experiment-telemetry.jsonl');
  const expPath = path.join(roDir, 'experiences.jsonl');
  const regPath = path.join(roDir, 'internal-regulation.json');

  fs.writeFileSync(memPath, JSON.stringify({ windowNo: 4, windows: [{ no: 1, at: 1000 * H }, { no: 2, at: 1048 * H }] }));
  fs.writeFileSync(graphPath, JSON.stringify({ schemaVersion: 1, edges: {}, concepts: { 茶: [1, 2] } }));
  fs.writeFileSync(telPath, '');
  fs.writeFileSync(expPath, fourWinRecords.map((r) => JSON.stringify(r)).join('\n') + '\n');
  // 故意写损坏 JSON 的运行态文件：若误读并抛出则会导致失败，验证不读 internal-regulation.json
  fs.writeFileSync(regPath, '{BROKEN_RUNTIME_STATE');

  const beforeMeta = [memPath, graphPath, telPath, expPath].map((p) => ({
    mtimeMs: fs.statSync(p).mtimeMs,
    hash: sha256File(p)
  }));
  const colRes = collectMemoryStats(roDir);
  const afterMeta = [memPath, graphPath, telPath, expPath].map((p) => ({
    mtimeMs: fs.statSync(p).mtimeMs,
    hash: sha256File(p)
  }));
  const roUnchanged = beforeMeta.every((m, idx) => m.mtimeMs === afterMeta[idx].mtimeMs && m.hash === afterMeta[idx].hash);

  check('11 严格只读且不读 internal-regulation.json：4 核心文件 mtime 与 SHA-256 不变且第 6 块 status=OK',
    roUnchanged && colRes.metabolicTrend && colRes.metabolicTrend.status === 'OK' && colRes.metabolicTrend.sampleCount === 3,
    `roUnchanged=${roUnchanged}, status=${colRes.metabolicTrend && colRes.metabolicTrend.status}`);

  const reportText = formatReport(colRes);
  check('12 formatReport() 第 6 段标题与「不判定好坏、不设阈值」说明字面准确',
    reportText.includes('6. 跨窗代谢一阶差分（只读观测 / 不判定好坏）')
    && reportText.includes('本段只报真实统计量，不判定好坏、不设阈值'),
    '');

  let selfTestOk = false;
  let cliJsonOk = false;
  try {
    execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'memory-stats.js'), '--self-test'], { stdio: 'pipe' });
    selfTestOk = true;
    const rawJson = execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'memory-stats.js'), '--json', roDir], { encoding: 'utf8' });
    const parsed = JSON.parse(rawJson);
    cliJsonOk = parsed && parsed.metabolicTrend
      && parsed.metabolicTrend.status === 'OK'
      && parsed.metabolicTrend.sampleCount === 3
      && parsed.metabolicTrend.samples[1].moodWarmthInjection === -7.0711;
  } catch (e) {
    selfTestOk = false;
    cliJsonOk = false;
  }
  check('13 CLI 端到端：--self-test 退出码 0 且 --json <tmpDir> 输出第 6 块精确分布',
    selfTestOk && cliJsonOk,
    `selfTestOk=${selfTestOk}, cliJsonOk=${cliJsonOk}`);

  console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
  process.exit(failures ? 1 : 0);
})();
