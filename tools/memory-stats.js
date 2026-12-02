#!/usr/bin/env node
/**
 * tools/memory-stats.js
 *
 * Life 类脑记忆架构（v2.2.2.2.2+）纯只读真机分布统计工具
 *
 * 硬边界：
 * 1. 纯只读、零写盘：绝不对目标数据目录执行任何写入、清理或状态推进。
 * 2. 零第三方依赖：仅使用 Node 内置模块与仓内 src/memory-dynamics.js 纯函数。
 * 3. 认识论诚实：缺失文件标 NOT_FOUND、样本不足标 NOT_ENOUGH_SAMPLES，绝不伪造 0。
 *
 * 用法：
 *   node tools/memory-stats.js                  # 自动探测本机 userData 目录
 *   node tools/memory-stats.js <userDataDir>    # 指定数据目录统计
 *   node tools/memory-stats.js --self-test      # 运行纯内存内置自检
 *   node tools/memory-stats.js --json           # 输出结构化 JSON（可与其他参数组合）
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { computeEffectiveSuppression } = require('../src/memory-dynamics');

function roundNum(val, digits = 2) {
  if (!Number.isFinite(val)) return null;
  return Number(val.toFixed(digits));
}

function quantile(sorted, q) {
  if (!Array.isArray(sorted) || sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const lo = sorted[base];
  const hi = sorted[Math.min(sorted.length - 1, base + 1)];
  return lo + rest * (hi - lo);
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return { exists: false, data: null, error: null };
  try {
    return { exists: true, data: JSON.parse(fs.readFileSync(filePath, 'utf8')), error: null };
  } catch (e) {
    return { exists: true, data: null, error: e && e.message ? e.message : 'parse_error' };
  }
}

function readJsonlSafe(filePath) {
  if (!fs.existsSync(filePath)) return { exists: false, records: [], malformedLines: 0 };
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const records = [];
  let malformedLines = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed));
    } catch {
      malformedLines++;
    }
  }
  return { exists: true, records, malformedLines };
}

function bucketSuppression(val, dist) {
  if (val >= 1.0) dist['1.00']++;
  else if (val >= 0.85) dist['[0.85,1.00)']++;
  else if (val >= 0.70) dist['[0.70,0.85)']++;
  else dist['[0.50,0.70)']++;
}

function analyzeMemoryStats({
  memoryRes = { exists: false, data: null },
  graphRes = { exists: false, data: null },
  telemetryRes = { exists: false, records: [] },
  experiencesRes = { exists: false, records: [] }
} = {}) {
  const mem = memoryRes.data && typeof memoryRes.data === 'object' ? memoryRes.data : null;

  // 1. 相邻关窗时间间隔分布（小时）
  let windowGaps;
  if (!memoryRes.exists || !mem) {
    windowGaps = { status: memoryRes.exists ? 'INVALID_JSON' : 'NOT_FOUND' };
  } else {
    const windows = Array.isArray(mem.windows) ? mem.windows : [];
    const ordered = windows
      .filter((w) => w && Number.isFinite(Number(w.at)) && Number(w.at) > 0)
      .slice()
      .sort((a, b) => (Number(a.no) || 0) - (Number(b.no) || 0) || Number(a.at) - Number(b.at));
    if (ordered.length < 2) {
      windowGaps = {
        status: 'NOT_ENOUGH_SAMPLES',
        windowCount: windows.length,
        validTimestampCount: ordered.length
      };
    } else {
      const diffs = [];
      for (let i = 1; i < ordered.length; i++) {
        const deltaMs = Number(ordered[i].at) - Number(ordered[i - 1].at);
        if (Number.isFinite(deltaMs) && deltaMs >= 0) {
          diffs.push(deltaMs / 3600000);
        }
      }
      if (diffs.length === 0) {
        windowGaps = {
          status: 'NOT_ENOUGH_SAMPLES',
          windowCount: windows.length,
          validTimestampCount: ordered.length
        };
      } else {
        const sorted = diffs.slice().sort((a, b) => a - b);
        windowGaps = {
          status: 'OK',
          windowCount: windows.length,
          count: sorted.length,
          minHours: roundNum(sorted[0], 2),
          p50Hours: roundNum(quantile(sorted, 0.50), 2),
          p75Hours: roundNum(quantile(sorted, 0.75), 2),
          p90Hours: roundNum(quantile(sorted, 0.90), 2),
          maxHours: roundNum(sorted[sorted.length - 1], 2)
        };
      }
    }
  }

  // 2. indexCues 产出率
  let indexCues;
  const totalWindows = mem && Array.isArray(mem.windows) ? mem.windows.length : null;
  if (!graphRes.exists || !graphRes.data) {
    indexCues = {
      status: graphRes.exists ? 'INVALID_JSON' : 'NOT_FOUND',
      totalWindows
    };
  } else {
    const concepts = (graphRes.data.concepts && typeof graphRes.data.concepts === 'object' && !Array.isArray(graphRes.data.concepts))
      ? graphRes.data.concepts
      : {};
    const conceptKeys = Object.keys(concepts);
    const indexedWins = new Set();
    let totalCueWindowLinks = 0;
    for (const k of conceptKeys) {
      const wins = Array.isArray(concepts[k]) ? concepts[k] : [];
      for (const w of wins) {
        if (Number.isInteger(w) && w > 0) {
          indexedWins.add(w);
          totalCueWindowLinks++;
        }
      }
    }
    const conceptCount = conceptKeys.length;
    const indexedWindowCount = indexedWins.size;
    indexCues = {
      status: 'OK',
      conceptCount,
      indexedWindowCount,
      totalWindows,
      windowCoverageRate: (totalWindows !== null && totalWindows > 0)
        ? roundNum(indexedWindowCount / totalWindows, 4)
        : null,
      avgConceptsPerIndexedWindow: indexedWindowCount > 0
        ? roundNum(totalCueWindowLinks / indexedWindowCount, 2)
        : null,
      avgConceptsPerTotalWindow: (totalWindows !== null && totalWindows > 0)
        ? roundNum(conceptCount / totalWindows, 2)
        : null
    };
  }

  // 3. 2 跳唤醒与【联想浮现】频次
  const lastAssociativeCueWindow = (mem && Number.isFinite(Number(mem.lastAssociativeCueWindow)))
    ? Number(mem.lastAssociativeCueWindow)
    : null;
  const hop2Caveat = '本埋点上线前的历史运行无此事件源，eventCount=0 不等同于历史未触发';
  let hop2Associative;
  if (!telemetryRes.exists) {
    hop2Associative = {
      status: 'NOT_FOUND',
      lastAssociativeCueWindow,
      caveat: hop2Caveat
    };
  } else {
    const obsEvents = (telemetryRes.records || []).filter((r) => r && r.recordType === 'associative_cue_observed');
    let totalHop2Hits = 0;
    let totalDormantHop2Hits = 0;
    let cueSurfacedCount = 0;
    let cueBlockedByMutexCount = 0;
    for (const ev of obsEvents) {
      totalHop2Hits += Number.isFinite(Number(ev.hop2HitCount)) ? Math.max(0, Number(ev.hop2HitCount)) : 0;
      totalDormantHop2Hits += Number.isFinite(Number(ev.dormantHop2Count)) ? Math.max(0, Number(ev.dormantHop2Count)) : 0;
      if (ev.cueSurfaced === true) cueSurfacedCount++;
      if (ev.cueBlockedByMutex === true) cueBlockedByMutexCount++;
    }
    hop2Associative = {
      status: 'OK',
      eventCount: obsEvents.length,
      totalHop2Hits,
      totalDormantHop2Hits,
      cueSurfacedCount,
      cueBlockedByMutexCount,
      lastAssociativeCueWindow,
      caveat: hop2Caveat
    };
  }

  // 4. 图式状态与同化深度分布
  const expRecords = experiencesRes.exists ? (experiencesRes.records || []) : null;
  const reconsolidationCount = expRecords
    ? expRecords.filter((r) => r && r.recordType === 'schema_reconsolidation').length
    : null;
  let schemas;
  if (!memoryRes.exists || !mem) {
    schemas = {
      status: memoryRes.exists ? 'INVALID_JSON' : 'NOT_FOUND',
      reconsolidationCount
    };
  } else {
    const list = Array.isArray(mem.schemas) ? mem.schemas : [];
    const statusCounts = { CANDIDATE: 0, ACTIVE: 0, SUPERSEDED: 0, EXPIRED: 0 };
    const assimilationHistogram = {};
    let maxAssimilationCount = null;
    for (const s of list) {
      if (!s || typeof s !== 'object') continue;
      const st = typeof s.status === 'string' && s.status ? s.status : 'UNKNOWN';
      statusCounts[st] = (statusCounts[st] || 0) + 1;
      const cnt = Number.isFinite(Number(s.assimilationCount)) ? Math.max(0, Math.floor(Number(s.assimilationCount))) : 0;
      const key = String(cnt);
      assimilationHistogram[key] = (assimilationHistogram[key] || 0) + 1;
      if (maxAssimilationCount === null || cnt > maxAssimilationCount) {
        maxAssimilationCount = cnt;
      }
    }
    schemas = {
      status: 'OK',
      total: list.length,
      statusCounts,
      assimilationHistogram,
      maxAssimilationCount,
      reconsolidationCount
    };
  }

  // 5. suppressionFactor 锚定值与有效值分布
  let suppression;
  if (!experiencesRes.exists) {
    suppression = { status: 'NOT_FOUND' };
  } else {
    let latestSnap = null;
    for (let i = (expRecords || []).length - 1; i >= 0; i--) {
      const r = expRecords[i];
      if (r && r.recordType === 'memory_dynamics_snapshot' && r.payload && r.payload.snapshot) {
        latestSnap = r.payload.snapshot;
        break;
      }
    }
    if (!latestSnap || !Array.isArray(latestSnap.traces)) {
      suppression = { status: 'NOT_FOUND' };
    } else {
      const traces = latestSnap.traces.filter((t) => t && typeof t === 'object');
      const snapshotWindowNo = Number.isFinite(Number(latestSnap.windowNo)) ? Number(latestSnap.windowNo) : null;
      const evaluatedWindowNo = (mem && Number.isFinite(Number(mem.windowNo)))
        ? Number(mem.windowNo)
        : snapshotWindowNo;
      const snapCfg = (latestSnap.config && typeof latestSnap.config === 'object') ? latestSnap.config : undefined;

      const anchoredDistribution = { '[0.50,0.70)': 0, '[0.70,0.85)': 0, '[0.85,1.00)': 0, '1.00': 0 };
      const effectiveDistribution = { '[0.50,0.70)': 0, '[0.70,0.85)': 0, '[0.85,1.00)': 0, '1.00': 0 };
      let anchoredSuppressedCount = 0;
      let effectiveSuppressedCount = 0;
      let spontaneouslyRecoveredCount = 0;
      let minAnchored = null;
      let minEffective = null;

      for (const tr of traces) {
        const rawAnchor = Number(tr.suppressionFactor);
        const anchor = Number.isFinite(rawAnchor) ? Math.max(0.50, Math.min(1.0, rawAnchor)) : 1.0;
        const effective = computeEffectiveSuppression(tr, evaluatedWindowNo, snapCfg);

        bucketSuppression(anchor, anchoredDistribution);
        bucketSuppression(effective, effectiveDistribution);
        if (anchor < 1.0) anchoredSuppressedCount++;
        if (effective < 1.0) effectiveSuppressedCount++;
        if (anchor < 1.0 && effective >= 1.0) spontaneouslyRecoveredCount++;
        if (minAnchored === null || anchor < minAnchored) minAnchored = roundNum(anchor, 4);
        if (minEffective === null || effective < minEffective) minEffective = roundNum(effective, 4);
      }

      suppression = {
        status: 'OK',
        snapshotWindowNo,
        evaluatedWindowNo,
        totalTraces: traces.length,
        anchoredSuppressedCount,
        effectiveSuppressedCount,
        spontaneouslyRecoveredCount,
        minAnchored,
        minEffective,
        anchoredDistribution,
        effectiveDistribution
      };
    }
  }

  return {
    windowGaps,
    indexCues,
    hop2Associative,
    schemas,
    suppression
  };
}

function collectMemoryStats(userDataDir) {
  const dir = path.resolve(String(userDataDir || ''));
  return {
    targetDir: dir,
    memoryPresent: fs.existsSync(path.join(dir, 'memory.json')),
    graphPresent: fs.existsSync(path.join(dir, 'engram-graph.json')),
    telemetryPresent: fs.existsSync(path.join(dir, 'experiment-telemetry.jsonl')),
    experiencesPresent: fs.existsSync(path.join(dir, 'experiences.jsonl')),
    ...analyzeMemoryStats({
      memoryRes: readJsonSafe(path.join(dir, 'memory.json')),
      graphRes: readJsonSafe(path.join(dir, 'engram-graph.json')),
      telemetryRes: readJsonlSafe(path.join(dir, 'experiment-telemetry.jsonl')),
      experiencesRes: readJsonlSafe(path.join(dir, 'experiences.jsonl'))
    })
  };
}

function resolveDefaultUserDataDir() {
  const home = os.homedir();
  const candidates = [
    process.env.APPDATA ? path.join(process.env.APPDATA, 'Life') : null,
    home ? path.join(home, '.config', 'Life') : null,
    home ? path.join(home, 'Library', 'Application Support', 'Life') : null,
    path.join(process.cwd(), 'userdata'),
    path.join(process.cwd(), 'data')
  ].filter(Boolean);

  for (const d of candidates) {
    if (
      fs.existsSync(path.join(d, 'memory.json')) ||
      fs.existsSync(path.join(d, 'experiences.jsonl')) ||
      fs.existsSync(path.join(d, 'engram-graph.json'))
    ) {
      return d;
    }
  }
  return null;
}

function formatReport(stats) {
  const lines = [];
  lines.push('====================================================');
  lines.push('   Life 类脑记忆分布统计（纯只读 / 零写盘）');
  lines.push('====================================================');
  if (stats.targetDir) {
    lines.push(`目标目录: ${stats.targetDir}`);
  }
  lines.push('');

  lines.push('1. 相邻关窗时间间隔分布（小时）');
  if (stats.windowGaps.status !== 'OK') {
    lines.push(`   状态: ${stats.windowGaps.status}`);
  } else {
    const g = stats.windowGaps;
    lines.push(`   窗口总数=${g.windowCount}, 间隔样本数=${g.count}`);
    lines.push(`   min=${g.minHours}h  P50=${g.p50Hours}h  P75=${g.p75Hours}h  P90=${g.p90Hours}h  max=${g.maxHours}h`);
  }

  lines.push('2. indexCues 产出率');
  if (stats.indexCues.status !== 'OK') {
    lines.push(`   状态: ${stats.indexCues.status} (totalWindows=${stats.indexCues.totalWindows ?? 'null'})`);
  } else {
    const ic = stats.indexCues;
    lines.push(`   concepts=${ic.conceptCount}, indexedWindows=${ic.indexedWindowCount}, totalWindows=${ic.totalWindows ?? 'null'}`);
    lines.push(`   覆盖率=${ic.windowCoverageRate ?? 'null'}, 每被索引窗概念数=${ic.avgConceptsPerIndexedWindow ?? 'null'}, 均摊每窗概念数=${ic.avgConceptsPerTotalWindow ?? 'null'}`);
  }

  lines.push('3. 2 跳唤醒与【联想浮现】频次');
  const h2 = stats.hop2Associative;
  if (h2.status !== 'OK') {
    lines.push(`   状态: ${h2.status}, lastAssociativeCueWindow=${h2.lastAssociativeCueWindow ?? 'null'}`);
  } else {
    lines.push(`   事件数=${h2.eventCount}, 总2跳命中=${h2.totalHop2Hits}, DORMANT2跳=${h2.totalDormantHop2Hits}, 实际浮现=${h2.cueSurfacedCount}, 互斥/防洪挡下=${h2.cueBlockedByMutexCount}`);
    lines.push(`   lastAssociativeCueWindow=${h2.lastAssociativeCueWindow ?? 'null'}`);
  }
  lines.push(`   注: ${h2.caveat}`);

  lines.push('4. 图式状态与同化深度');
  const sc = stats.schemas;
  if (sc.status !== 'OK') {
    lines.push(`   状态: ${sc.status}, schema_reconsolidation=${sc.reconsolidationCount ?? 'null'}`);
  } else {
    lines.push(`   总数=${sc.total}, 状态=${JSON.stringify(sc.statusCounts)}`);
    lines.push(`   assimilationHistogram=${JSON.stringify(sc.assimilationHistogram)}, max=${sc.maxAssimilationCount ?? 'null'}, schema_reconsolidation=${sc.reconsolidationCount ?? 'null'}`);
  }

  lines.push('5. suppressionFactor 锚定与有效分布');
  const sp = stats.suppression;
  if (sp.status !== 'OK') {
    lines.push(`   状态: ${sp.status}`);
  } else {
    lines.push(`   快照窗=${sp.snapshotWindowNo}, 评估窗=${sp.evaluatedWindowNo}, 印痕总数=${sp.totalTraces}`);
    lines.push(`   锚定受抑=${sp.anchoredSuppressedCount} (min=${sp.minAnchored ?? 'null'}), 当前有效受抑=${sp.effectiveSuppressedCount} (min=${sp.minEffective ?? 'null'}), 已自然消退=${sp.spontaneouslyRecoveredCount}`);
    lines.push(`   锚定分布=${JSON.stringify(sp.anchoredDistribution)}`);
    lines.push(`   有效分布=${JSON.stringify(sp.effectiveDistribution)}`);
  }

  return lines.join('\n');
}

function runSelfTest() {
  const synthetic = analyzeMemoryStats({
    memoryRes: {
      exists: true,
      data: {
        windowNo: 8,
        lastAssociativeCueWindow: 7,
        windows: [
          { no: 1, at: 1000 * 3600000 },
          { no: 2, at: 1002 * 3600000 },
          { no: 3, at: 1008 * 3600000 }
        ],
        schemas: [
          { id: 'sch-1', status: 'ACTIVE', assimilationCount: 3 },
          { id: 'sch-2', status: 'CANDIDATE', assimilationCount: 1 }
        ]
      }
    },
    graphRes: {
      exists: true,
      data: {
        concepts: {
          咖啡: [1, 2],
          雨夜: [2]
        }
      }
    },
    telemetryRes: {
      exists: true,
      records: [
        {
          recordType: 'associative_cue_observed',
          hop2HitCount: 2,
          dormantHop2Count: 1,
          cueSurfaced: true,
          cueBlockedByMutex: false
        }
      ]
    },
    experiencesRes: {
      exists: true,
      records: [
        { recordType: 'schema_reconsolidation' },
        {
          recordType: 'memory_dynamics_snapshot',
          payload: {
            snapshot: {
              windowNo: 6,
              traces: [
                { traceId: 'tr-1', suppressionFactor: 0.85, lastSuppressedWindow: 3 }, // W8 suppGap=5 -> 1.0
                { traceId: 'tr-2', suppressionFactor: 0.70, lastSuppressedWindow: 6 }  // W8 suppGap=2 -> 0.75
              ]
            }
          }
        }
      ]
    }
  });

  const ok = synthetic.windowGaps.status === 'OK'
    && synthetic.windowGaps.count === 2
    && synthetic.windowGaps.minHours === 2
    && synthetic.windowGaps.maxHours === 6
    && synthetic.indexCues.conceptCount === 2
    && synthetic.indexCues.indexedWindowCount === 2
    && synthetic.hop2Associative.cueSurfacedCount === 1
    && synthetic.schemas.total === 2
    && synthetic.schemas.reconsolidationCount === 1
    && synthetic.suppression.anchoredSuppressedCount === 2
    && synthetic.suppression.effectiveSuppressedCount === 1
    && synthetic.suppression.spontaneouslyRecoveredCount === 1
    && synthetic.suppression.minEffective === 0.75;

  return { ok, stats: { targetDir: '(self-test)', ...synthetic } };
}

function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const isSelfTest = args.includes('--self-test') || args.includes('-t');

  if (isSelfTest) {
    const res = runSelfTest();
    if (asJson) {
      console.log(JSON.stringify(res.stats, null, 2));
    } else {
      console.log(formatReport(res.stats));
      console.log(`\nSELF-TEST: ${res.ok ? 'PASS' : 'FAIL'}`);
    }
    process.exit(res.ok ? 0 : 1);
  }

  const positional = args.filter((a) => !a.startsWith('-'));
  const targetDir = positional[0] ? path.resolve(positional[0]) : resolveDefaultUserDataDir();
  if (!targetDir || !fs.existsSync(targetDir)) {
    const emptyOut = {
      targetDir: targetDir || null,
      status: 'NOT_FOUND',
      ...analyzeMemoryStats()
    };
    if (asJson) {
      console.log(JSON.stringify(emptyOut, null, 2));
    } else {
      console.log('未发现有效的 Life userData 数据目录（可通过 node tools/memory-stats.js <userDataDir> 指定）。');
      console.log(formatReport(emptyOut));
    }
    process.exit(0);
  }

  const stats = collectMemoryStats(targetDir);
  if (asJson) {
    console.log(JSON.stringify(stats, null, 2));
  } else {
    console.log(formatReport(stats));
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  analyzeMemoryStats,
  collectMemoryStats,
  formatReport,
  resolveDefaultUserDataDir,
  runSelfTest
};
