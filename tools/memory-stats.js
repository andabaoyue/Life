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

const MOOD_HALF_LIFE_HOURS = 48; // 与 src/internal-regulation.js:271 的 48h 心境半衰期对齐

function numOrNull(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function summarizeField(samples, key) {
  const vals = [];
  for (const s of samples) {
    const v = s ? s[key] : null;
    if (typeof v === 'number' && Number.isFinite(v)) {
      vals.push(v);
    }
  }
  if (vals.length === 0) return null;
  const sorted = vals.slice().sort((a, b) => a - b);
  return {
    count: sorted.length,
    min: roundNum(sorted[0], 4),
    p25: roundNum(quantile(sorted, 0.25), 4),
    p50: roundNum(quantile(sorted, 0.50), 4),
    p75: roundNum(quantile(sorted, 0.75), 4),
    max: roundNum(sorted[sorted.length - 1], 4)
  };
}

/**
 * 6. 跨窗代谢一阶差分（纯只读观测，不设阈值、不判定好坏）
 *
 * 关键防御：
 * - 不复用 InternalRegulationManager.replay()（其只排序不去重），此处按合法正整数 windowNo
 *   以 (payload.timestamp, 出现顺序) 取最后一条，仅对 windowNo 差恰好为 1 的相邻窗做差，跳号计入 gapCount；
 * - 剥离 48h 半衰期衰减估算 mood 净注入；注意这是近似估算（因 SLEW_MAX=20 限幅与 [0,100] clamp 均会让估算偏小）；
 * - energy / restPressure / arousal 附带 deltaHours 与每小时变化率，不将 Δ 大直接解释为消耗多；
 * - 排除关窗时已熄灭、几乎恒 false 的 approachingOverload。
 */
function analyzeMetabolicTrend(experiencesRes = { exists: false, records: [] }) {
  if (!experiencesRes || !experiencesRes.exists) {
    return { status: 'NOT_FOUND' };
  }

  const records = Array.isArray(experiencesRes.records) ? experiencesRes.records : [];
  const byWindow = new Map();

  for (let idx = 0; idx < records.length; idx++) {
    const r = records[idx];
    if (!r || typeof r !== 'object' || r.recordType !== 'internal_regulation_snapshot') continue;
    const p = r.payload;
    if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
    if (!p.state || typeof p.state !== 'object' || Array.isArray(p.state)) continue;

    const rawWin = (r.windowNo !== undefined && r.windowNo !== null) ? r.windowNo : p.windowNo;
    if (typeof rawWin !== 'number' || !Number.isInteger(rawWin) || rawWin < 1) continue;

    const ts = numOrNull(p.timestamp) ?? numOrNull(r.timestamp) ?? numOrNull(p.state.updatedAt);
    const sortTs = ts !== null ? ts : -Infinity;
    const prevEntry = byWindow.get(rawWin);
    if (!prevEntry || sortTs > prevEntry.sortTs || (sortTs === prevEntry.sortTs && idx > prevEntry.idx)) {
      const moodObj = (p.mood && typeof p.mood === 'object' && !Array.isArray(p.mood)) ? p.mood : {};
      byWindow.set(rawWin, {
        windowNo: rawWin,
        ts,
        sortTs,
        idx,
        energy: numOrNull(p.state.energy),
        restPressure: numOrNull(p.state.restPressure),
        arousal: numOrNull(p.state.arousal),
        moodWarmth: numOrNull(moodObj.warmth),
        moodStillness: numOrNull(moodObj.stillness),
        lastWindowTension: numOrNull(p.lastWindowTension)
      });
    }
  }

  const ordered = Array.from(byWindow.values()).sort((a, b) => a.windowNo - b.windowNo);
  const snapshotCount = ordered.length;
  if (snapshotCount < 2) {
    return {
      status: 'NOT_ENOUGH_SAMPLES',
      snapshotCount,
      gapCount: 0,
      sampleCount: 0
    };
  }

  const streakKeys = ['energy', 'restPressure', 'arousal', 'moodWarmthInjection', 'moodStillnessInjection'];
  const curStreak = { energy: 0, restPressure: 0, arousal: 0, moodWarmthInjection: 0, moodStillnessInjection: 0 };
  const maxStreak = { energy: 0, restPressure: 0, arousal: 0, moodWarmthInjection: 0, moodStillnessInjection: 0 };

  let gapCount = 0;
  const samples = [];

  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const cur = ordered[i];
    if (cur.windowNo - prev.windowNo !== 1) {
      gapCount++;
      for (const k of streakKeys) curStreak[k] = 0;
      continue;
    }

    const rawDeltaHours = (prev.ts !== null && cur.ts !== null && cur.ts >= prev.ts)
      ? (cur.ts - prev.ts) / 3600000
      : null;
    const deltaHours = rawDeltaHours !== null ? roundNum(rawDeltaHours, 4) : null;

    const diffVal = (a, b) => (a !== null && b !== null ? roundNum(b - a, 4) : null);
    const rateVal = (a, b) => (
      a !== null && b !== null && rawDeltaHours !== null && rawDeltaHours > 0
        ? roundNum((b - a) / rawDeltaHours, 4)
        : null
    );

    const dEnergy = diffVal(prev.energy, cur.energy);
    const dEnergyPerHour = rateVal(prev.energy, cur.energy);
    const dRestPressure = diffVal(prev.restPressure, cur.restPressure);
    const dRestPressurePerHour = rateVal(prev.restPressure, cur.restPressure);
    const dArousal = diffVal(prev.arousal, cur.arousal);
    const dArousalPerHour = rateVal(prev.arousal, cur.arousal);
    const dMoodWarmth = diffVal(prev.moodWarmth, cur.moodWarmth);
    const dMoodStillness = diffVal(prev.moodStillness, cur.moodStillness);
    const dLastWindowTension = diffVal(prev.lastWindowTension, cur.lastWindowTension);

    // 剥离 48h 半衰期向 50 衰减后的净注入近似估算（受 SLEW_MAX=20 限幅与 [0,100] clamp 影响可能偏小）
    let moodWarmthInjection = null;
    let moodStillnessInjection = null;
    if (rawDeltaHours !== null && rawDeltaHours >= 0) {
      const factor = Math.pow(2, -rawDeltaHours / MOOD_HALF_LIFE_HOURS);
      if (prev.moodWarmth !== null && cur.moodWarmth !== null) {
        moodWarmthInjection = roundNum((cur.moodWarmth - 50) - (prev.moodWarmth - 50) * factor, 4);
      }
      if (prev.moodStillness !== null && cur.moodStillness !== null) {
        moodStillnessInjection = roundNum((cur.moodStillness - 50) - (prev.moodStillness - 50) * factor, 4);
      }
    }

    samples.push({
      fromWindow: prev.windowNo,
      toWindow: cur.windowNo,
      deltaHours,
      dEnergy,
      dEnergyPerHour,
      dRestPressure,
      dRestPressurePerHour,
      dArousal,
      dArousalPerHour,
      dMoodWarmth,
      dMoodStillness,
      moodWarmthInjection,
      moodStillnessInjection,
      dLastWindowTension
    });

    const streakInputs = {
      energy: dEnergy,
      restPressure: dRestPressure,
      arousal: dArousal,
      moodWarmthInjection,
      moodStillnessInjection
    };
    for (const k of streakKeys) {
      const v = streakInputs[k];
      if (typeof v === 'number' && v < 0) {
        curStreak[k]++;
        if (curStreak[k] > maxStreak[k]) maxStreak[k] = curStreak[k];
      } else {
        curStreak[k] = 0;
      }
    }
  }

  if (samples.length === 0) {
    return {
      status: 'NOT_ENOUGH_SAMPLES',
      snapshotCount,
      gapCount,
      sampleCount: 0
    };
  }

  return {
    status: 'OK',
    snapshotCount,
    sampleCount: samples.length,
    gapCount,
    fields: {
      deltaHours: summarizeField(samples, 'deltaHours'),
      dEnergy: summarizeField(samples, 'dEnergy'),
      dEnergyPerHour: summarizeField(samples, 'dEnergyPerHour'),
      dRestPressure: summarizeField(samples, 'dRestPressure'),
      dRestPressurePerHour: summarizeField(samples, 'dRestPressurePerHour'),
      dArousal: summarizeField(samples, 'dArousal'),
      dArousalPerHour: summarizeField(samples, 'dArousalPerHour'),
      dMoodWarmth: summarizeField(samples, 'dMoodWarmth'),
      dMoodStillness: summarizeField(samples, 'dMoodStillness'),
      moodWarmthInjection: summarizeField(samples, 'moodWarmthInjection'),
      moodStillnessInjection: summarizeField(samples, 'moodStillnessInjection'),
      dLastWindowTension: summarizeField(samples, 'dLastWindowTension')
    },
    maxDeclineStreak: maxStreak,
    samples,
    caveat: '本段只报真实统计量，不判定好坏、不设阈值；mood 净注入为剥离 48h 半衰期近似估算（受 SLEW_MAX=20 与 [0,100] 截断影响可能偏小），approachingOverload 关窗时已熄灭不入统计'
  };
}

/**
 * 7. 静默空转与归属纯度体检（纯只读观测，不设阈值、不判定好坏、零对话正文）
 */
function analyzeHealthAudit({
  memoryRes = { exists: false, data: null },
  experiencesRes = { exists: false, records: [] },
  selfLedgerRes = { exists: false, data: null }
} = {}) {
  // 7a. 从 experiences.jsonl 提取并去重窗口归档记录
  let indexCuesAudit;
  const byWindow = new Map();
  let totalArchiveWindows = 0;

  if (!experiencesRes || !experiencesRes.exists) {
    indexCuesAudit = { status: 'NOT_FOUND' };
  } else {
    const records = Array.isArray(experiencesRes.records) ? experiencesRes.records : [];
    for (let idx = 0; idx < records.length; idx++) {
      const r = records[idx];
      if (!r || typeof r !== 'object') continue;
      const isWinArchive = (
        r.recordType === 'window_summary'
        || r.recordType === 'window_archive'
        || r.type === 'window_archive'
      );
      if (!isWinArchive) continue;
      const p = (r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload)) ? r.payload : r;
      const rawWin = (r.windowNo !== undefined && r.windowNo !== null) ? r.windowNo : p.windowNo;
      if (typeof rawWin !== 'number' || !Number.isInteger(rawWin) || rawWin < 1) continue;

      totalArchiveWindows++;
      const ts = numOrNull(p.timestamp) ?? numOrNull(r.timestamp) ?? numOrNull(p.closedAt);
      const sortTs = ts !== null ? ts : -Infinity;
      const prev = byWindow.get(rawWin);
      if (!prev || sortTs > prev.sortTs || (sortTs === prev.sortTs && idx > prev.idx)) {
        byWindow.set(rawWin, { windowNo: rawWin, sortTs, idx, payload: p });
      }
    }

    const orderedWindows = Array.from(byWindow.values()).sort((a, b) => a.windowNo - b.windowNo);
    const keyMissingWindows = [];
    const emptyArrayWindows = [];
    const nonEmptyWindows = [];
    const invalidTypeWindows = [];
    const legacyNoSynthesisWindows = [];

    for (const item of orderedWindows) {
      const syn = item.payload ? item.payload.windowSynthesis : null;
      if (!syn || typeof syn !== 'object' || Array.isArray(syn)) {
        legacyNoSynthesisWindows.push(item.windowNo);
      } else if (!Object.prototype.hasOwnProperty.call(syn, 'indexCues')) {
        keyMissingWindows.push(item.windowNo);
      } else if (!Array.isArray(syn.indexCues)) {
        invalidTypeWindows.push(item.windowNo);
      } else if (syn.indexCues.length === 0) {
        emptyArrayWindows.push(item.windowNo);
      } else {
        nonEmptyWindows.push(item.windowNo);
      }
    }

    indexCuesAudit = {
      status: 'OK',
      totalArchiveWindows,
      dedupedWindowCount: orderedWindows.length,
      keyMissingWindows,
      emptyArrayWindows,
      nonEmptyWindows,
      invalidTypeWindows,
      legacyNoSynthesisWindows,
      keyMissingCount: keyMissingWindows.length,
      emptyArrayCount: emptyArrayWindows.length,
      nonEmptyCount: nonEmptyWindows.length,
      invalidTypeCount: invalidTypeWindows.length,
      legacyNoSynthesisCount: legacyNoSynthesisWindows.length
    };
  }

  // 7b. 四大子系统产出与流转率（memory.json）
  let subsystems;
  const mem = (memoryRes && memoryRes.data && typeof memoryRes.data === 'object' && !Array.isArray(memoryRes.data))
    ? memoryRes.data
    : null;
  if (!memoryRes || !memoryRes.exists) {
    subsystems = { status: 'NOT_FOUND' };
  } else if (!mem) {
    subsystems = { status: 'INVALID_JSON' };
  } else {
    const evaluatedWindowNo = (typeof mem.windowNo === 'number' && Number.isInteger(mem.windowNo) && mem.windowNo >= 1)
      ? mem.windowNo
      : null;

    // expectations
    const expList = Array.isArray(mem.expectations) ? mem.expectations.filter((x) => x && typeof x === 'object') : [];
    const expStatusCounts = { open: 0, fulfilled: 0, broken: 0, moot: 0 };
    const openAges = [];
    for (const item of expList) {
      const rawSt = (typeof item.status === 'string' && item.status.trim()) ? item.status.trim() : '';
      const st = Object.prototype.hasOwnProperty.call(expStatusCounts, rawSt) ? rawSt : 'UNKNOWN';
      expStatusCounts[st] = (Object.prototype.hasOwnProperty.call(expStatusCounts, st) ? expStatusCounts[st] : 0) + 1;
      if (st === 'open' && evaluatedWindowNo !== null && Number.isInteger(item.windowNo) && item.windowNo >= 1) {
        openAges.push(Math.max(0, evaluatedWindowNo - item.windowNo));
      }
    }
    const openAvgWindowAge = openAges.length > 0
      ? roundNum(openAges.reduce((a, b) => a + b, 0) / openAges.length, 2)
      : null;

    // curiosityQueue
    const curList = Array.isArray(mem.curiosityQueue) ? mem.curiosityQueue.filter((x) => x && typeof x === 'object') : [];
    let touchedCount = 0;
    let askedCount = 0;
    let incubatedCount = 0;
    for (const item of curList) {
      if (Number(item.mentionCount) > 0) touchedCount++;
      if (item.asked === true) askedCount++;
      if (item.incubated === true) incubatedCount++;
    }
    const curTotal = curList.length;

    // selfNotes
    const noteList = Array.isArray(mem.selfNotes) ? mem.selfNotes.filter((x) => x && typeof x === 'object') : [];
    let drainedCount = 0;
    let engravedCount = 0;
    const tierCounts = { ACTIVE: 0, FADING: 0, DORMANT: 0 };
    for (const item of noteList) {
      if (item.drained === true) drainedCount++;
      if (item.engraved === true) engravedCount++;
      const tier = (typeof item.tier === 'string' && Object.prototype.hasOwnProperty.call(tierCounts, item.tier))
        ? item.tier
        : 'UNKNOWN';
      tierCounts[tier] = (tierCounts[tier] || 0) + 1;
    }

    // schemas
    const schList = Array.isArray(mem.schemas) ? mem.schemas.filter((x) => x && typeof x === 'object') : [];
    let activeCount = 0;
    let promptVisibleCount = 0;
    let singleWindowDraftCount = 0;
    let supersededCount = 0;
    let expiredCount = 0;
    let otherCount = 0;
    for (const s of schList) {
      if (s.status === 'ACTIVE') {
        activeCount++;
        if (Number(s.assimilationCount) >= 2) promptVisibleCount++;
        else singleWindowDraftCount++;
      } else if (s.status === 'SUPERSEDED') {
        supersededCount++;
      } else if (s.status === 'EXPIRED') {
        expiredCount++;
      } else {
        otherCount++;
      }
    }
    const schTotal = schList.length;

    subsystems = {
      status: 'OK',
      evaluatedWindowNo,
      expectations: {
        total: expList.length,
        statusCounts: expStatusCounts,
        openAvgWindowAge
      },
      curiosityQueue: {
        total: curTotal,
        touchedCount,
        askedCount,
        incubatedCount,
        touchedRate: curTotal > 0 ? roundNum(touchedCount / curTotal, 4) : null,
        askedRate: curTotal > 0 ? roundNum(askedCount / curTotal, 4) : null
      },
      selfNotes: {
        total: noteList.length,
        drainedCount,
        engravedCount,
        tierCounts
      },
      schemas: {
        total: schTotal,
        activeCount,
        promptVisibleCount,
        singleWindowDraftCount,
        supersededCount,
        expiredCount,
        otherCount,
        promptVisibleRate: schTotal > 0 ? roundNum(promptVisibleCount / schTotal, 4) : null,
        expiredRate: schTotal > 0 ? roundNum(expiredCount / schTotal, 4) : null
      }
    };
  }

  // 7c. 访客归属纯度抽检（experiences.jsonl + 可选只读 self-ledger.json）
  let visitorPurity;
  const selfLedgerChecked = Boolean(
    selfLedgerRes
    && selfLedgerRes.exists
    && selfLedgerRes.data
    && typeof selfLedgerRes.data === 'object'
    && Array.isArray(selfLedgerRes.data.entries)
  );

  if (!experiencesRes || !experiencesRes.exists) {
    visitorPurity = { status: 'NOT_FOUND' };
  } else {
    const orderedWindows = Array.from(byWindow.values()).sort((a, b) => a.windowNo - b.windowNo);
    const visitorWindowsSet = new Set();
    let visitorEventCount = 0;
    const rawPeerCounts = Object.create(null);
    const visitorMsgKeys = new Set(); // `${windowNo}::${msgId}`
    const visitorMsgIdsGlobal = new Set();
    const perWindowVisitorIds = new Map();

    for (const item of orderedWindows) {
      const events = Array.isArray(item.payload && item.payload.events) ? item.payload.events : [];
      const winVisIds = new Set();
      for (const ev of events) {
        const sender = ev && ev.payload && ev.payload.sender;
        if (!sender || typeof sender !== 'object' || sender.kind !== 'visitor') continue;
        visitorWindowsSet.add(item.windowNo);
        visitorEventCount++;
        const rawPeer = (typeof sender.peerId === 'string' && sender.peerId.trim())
          ? sender.peerId.trim().slice(0, 64)
          : 'unknown';
        const peerKey = (rawPeer === '__proto__' || rawPeer === 'constructor' || rawPeer === 'prototype')
          ? 'unknown'
          : rawPeer;
        rawPeerCounts[peerKey] = (rawPeerCounts[peerKey] || 0) + 1;
        if (typeof ev.messageId === 'string' && ev.messageId.trim()) {
          const mid = ev.messageId.trim();
          winVisIds.add(mid);
          visitorMsgKeys.add(`${item.windowNo}::${mid}`);
          visitorMsgIdsGlobal.add(mid);
        }
      }
      if (winVisIds.size > 0) {
        perWindowVisitorIds.set(item.windowNo, winVisIds);
      }
    }

    if (visitorEventCount === 0) {
      visitorPurity = {
        status: 'NO_VISITOR_DATA',
        visitorWindowCount: 0,
        visitorWindows: [],
        visitorEventCount: 0,
        visitorAsUserEvidenceViolations: 0,
        archiveUserEvidenceViolations: 0,
        selfLedgerUserEvidenceViolations: selfLedgerChecked ? 0 : null,
        selfLedgerChecked,
        visitorCitedInVerifiedEvidenceCount: 0,
        byPeerCounts: {}
      };
    } else {
      let visitorCitedInVerifiedEvidenceCount = 0;
      let archiveUserEvidenceViolations = 0;

      for (const item of orderedWindows) {
        const winVisIds = perWindowVisitorIds.get(item.windowNo);
        if (!winVisIds || winVisIds.size === 0) continue;
        const verified = Array.isArray(item.payload && item.payload.verifiedEvidence)
          ? item.payload.verifiedEvidence
          : [];
        for (const ev of verified) {
          if (!ev || typeof ev !== 'object') continue;
          const mid = typeof ev.messageId === 'string' ? ev.messageId.trim() : '';
          if (!mid || !winVisIds.has(mid)) continue;
          visitorCitedInVerifiedEvidenceCount++;
          const st = String(ev.sourceType || ev.source || '').trim().toUpperCase();
          if (st === 'USER') {
            archiveUserEvidenceViolations++;
          }
        }
      }

      let selfLedgerUserEvidenceViolations = selfLedgerChecked ? 0 : null;
      if (selfLedgerChecked) {
        for (const entry of selfLedgerRes.data.entries) {
          if (!entry || typeof entry !== 'object') continue;
          const lists = [
            ...(Array.isArray(entry.support) ? entry.support : []),
            ...(Array.isArray(entry.oppose) ? entry.oppose : [])
          ];
          for (const ev of lists) {
            if (!ev || typeof ev !== 'object') continue;
            if (String(ev.sourceType || '').trim().toUpperCase() !== 'USER') continue;
            const ids = Array.isArray(ev.messageIds) ? ev.messageIds : [];
            const rawEvWin = (ev.window !== undefined && ev.window !== null) ? ev.window : ev.windowNo;
            const hasValidWin = typeof rawEvWin === 'number' && Number.isInteger(rawEvWin) && rawEvWin >= 1;
            let hit = false;
            for (const rawId of ids) {
              if (typeof rawId !== 'string' || !rawId.trim()) continue;
              const mid = rawId.trim();
              if (hasValidWin) {
                if (visitorMsgKeys.has(`${rawEvWin}::${mid}`)) { hit = true; break; }
              } else if (visitorMsgIdsGlobal.has(mid)) {
                hit = true; break;
              }
            }
            if (hit) selfLedgerUserEvidenceViolations++;
          }
        }
      }

      const byPeerCounts = {};
      for (const k of Object.keys(rawPeerCounts).sort()) {
        byPeerCounts[k] = rawPeerCounts[k];
      }
      const visitorWindows = Array.from(visitorWindowsSet).sort((a, b) => a - b);

      visitorPurity = {
        status: 'OK',
        visitorWindowCount: visitorWindows.length,
        visitorWindows,
        visitorEventCount,
        visitorAsUserEvidenceViolations: archiveUserEvidenceViolations + (selfLedgerUserEvidenceViolations || 0),
        archiveUserEvidenceViolations,
        selfLedgerUserEvidenceViolations,
        selfLedgerChecked,
        visitorCitedInVerifiedEvidenceCount,
        byPeerCounts
      };
    }
  }

  return {
    indexCuesAudit,
    subsystems,
    visitorPurity,
    caveat: '本段只报客观元数据与归属计数，不判定好坏、不设阈值、零对话正文；verifiedEvidence 当前仅落盘 sourceRole 而非 sourceType，故除核验归档显式 sourceType=\'USER\' 外，同时结合只读 self-ledger.json 核查访客 messageId 冒充 USER 证据'
  };
}

function analyzeMemoryStats({
  memoryRes = { exists: false, data: null },
  graphRes = { exists: false, data: null },
  telemetryRes = { exists: false, records: [] },
  experiencesRes = { exists: false, records: [] },
  selfLedgerRes = { exists: false, data: null }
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

  // 6. 跨窗代谢一阶差分（只读观测）
  const metabolicTrend = analyzeMetabolicTrend(experiencesRes);

  // 7. 静默空转与归属纯度体检（只读观测）
  const healthAudit = analyzeHealthAudit({ memoryRes, experiencesRes, selfLedgerRes });

  return {
    windowGaps,
    indexCues,
    hop2Associative,
    schemas,
    suppression,
    metabolicTrend,
    healthAudit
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
    selfLedgerPresent: fs.existsSync(path.join(dir, 'self-ledger.json')),
    ...analyzeMemoryStats({
      memoryRes: readJsonSafe(path.join(dir, 'memory.json')),
      graphRes: readJsonSafe(path.join(dir, 'engram-graph.json')),
      telemetryRes: readJsonlSafe(path.join(dir, 'experiment-telemetry.jsonl')),
      experiencesRes: readJsonlSafe(path.join(dir, 'experiences.jsonl')),
      selfLedgerRes: readJsonSafe(path.join(dir, 'self-ledger.json'))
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

  lines.push('6. 跨窗代谢一阶差分（只读观测 / 不判定好坏）');
  const mt = stats.metabolicTrend || { status: 'NOT_FOUND' };
  if (mt.status !== 'OK') {
    lines.push(`   状态: ${mt.status}${mt.snapshotCount !== undefined ? ` (snapshotCount=${mt.snapshotCount}, gapCount=${mt.gapCount ?? 0})` : ''}`);
  } else {
    lines.push(`   去重快照窗=${mt.snapshotCount}, 相邻差分样本=${mt.sampleCount}, 跳号断点数=${mt.gapCount}`);
    const fmt = (label, f) => {
      if (!f) return `   ${label}: null`;
      return `   ${label}: min=${f.min}, P25=${f.p25}, P50=${f.p50}, P75=${f.p75}, max=${f.max}`;
    };
    lines.push(fmt('deltaHours', mt.fields.deltaHours));
    lines.push(fmt('dEnergy', mt.fields.dEnergy));
    lines.push(fmt('dEnergyPerHour', mt.fields.dEnergyPerHour));
    lines.push(fmt('dRestPressure', mt.fields.dRestPressure));
    lines.push(fmt('dRestPressurePerHour', mt.fields.dRestPressurePerHour));
    lines.push(fmt('dArousal', mt.fields.dArousal));
    lines.push(fmt('dArousalPerHour', mt.fields.dArousalPerHour));
    lines.push(fmt('moodWarmthInjection(近似)', mt.fields.moodWarmthInjection));
    lines.push(fmt('moodStillnessInjection(近似)', mt.fields.moodStillnessInjection));
    lines.push(fmt('dLastWindowTension', mt.fields.dLastWindowTension));
    lines.push(`   maxDeclineStreak=${JSON.stringify(mt.maxDeclineStreak)}`);
  }
  lines.push('   注: 本段只报真实统计量，不判定好坏、不设阈值');

  lines.push('7. 静默空转与归属纯度体检（只读观测 / 不判定好坏）');
  const ha = stats.healthAudit || {};
  const ica = ha.indexCuesAudit || { status: 'NOT_FOUND' };
  if (ica.status !== 'OK') {
    lines.push(`   [indexCuesAudit] 状态: ${ica.status}`);
  } else {
    lines.push(`   [indexCuesAudit] 去重归档窗=${ica.dedupedWindowCount} (总记录=${ica.totalArchiveWindows}), 缺键=${ica.keyMissingCount}${JSON.stringify(ica.keyMissingWindows)}, 空数组=${ica.emptyArrayCount}${JSON.stringify(ica.emptyArrayWindows)}, 非空=${ica.nonEmptyCount}${JSON.stringify(ica.nonEmptyWindows)}, 非法类型=${ica.invalidTypeCount}, 旧无synthesis=${ica.legacyNoSynthesisCount}`);
  }
  const sub = ha.subsystems || { status: 'NOT_FOUND' };
  if (sub.status !== 'OK') {
    lines.push(`   [subsystems] 状态: ${sub.status}`);
  } else {
    lines.push(`   [subsystems] evaluatedWindowNo=${sub.evaluatedWindowNo ?? 'null'}`);
    lines.push(`     expectations: total=${sub.expectations.total}, status=${JSON.stringify(sub.expectations.statusCounts)}, openAvgWindowAge=${sub.expectations.openAvgWindowAge ?? 'null'}`);
    lines.push(`     curiosityQueue: total=${sub.curiosityQueue.total}, touched=${sub.curiosityQueue.touchedCount} (${sub.curiosityQueue.touchedRate ?? 'null'}), asked=${sub.curiosityQueue.askedCount} (${sub.curiosityQueue.askedRate ?? 'null'}), incubated=${sub.curiosityQueue.incubatedCount}`);
    lines.push(`     selfNotes: total=${sub.selfNotes.total}, drained=${sub.selfNotes.drainedCount}, engraved=${sub.selfNotes.engravedCount}, tiers=${JSON.stringify(sub.selfNotes.tierCounts)}`);
    lines.push(`     schemas: total=${sub.schemas.total}, active=${sub.schemas.activeCount}, promptVisible=${sub.schemas.promptVisibleCount} (${sub.schemas.promptVisibleRate ?? 'null'}), singleWindowDraft=${sub.schemas.singleWindowDraftCount}, superseded=${sub.schemas.supersededCount}, expired=${sub.schemas.expiredCount} (${sub.schemas.expiredRate ?? 'null'})`);
  }
  const vp = ha.visitorPurity || { status: 'NOT_FOUND' };
  if (vp.status !== 'OK') {
    lines.push(`   [visitorPurity] 状态: ${vp.status}${vp.selfLedgerChecked !== undefined ? ` (selfLedgerChecked=${vp.selfLedgerChecked})` : ''}`);
  } else {
    lines.push(`   [visitorPurity] 访客窗=${vp.visitorWindowCount}${JSON.stringify(vp.visitorWindows)}, 访客事件=${vp.visitorEventCount}, byPeer=${JSON.stringify(vp.byPeerCounts)}`);
    lines.push(`     USER证据违规=${vp.visitorAsUserEvidenceViolations} (archive=${vp.archiveUserEvidenceViolations}, selfLedger=${vp.selfLedgerUserEvidenceViolations ?? 'null'}, selfLedgerChecked=${vp.selfLedgerChecked}), verifiedEvidence引用访客=${vp.visitorCitedInVerifiedEvidenceCount}`);
  }
  lines.push('   注: 本段只报客观元数据与归属计数，不判定好坏、不设阈值、零对话正文');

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
        ],
        expectations: [
          { id: 'exp-1', status: 'open', windowNo: 5 },
          { id: 'exp-2', status: 'fulfilled', windowNo: 3 }
        ],
        curiosityQueue: [
          { id: 'cur-1', mentionCount: 2, asked: false, incubated: true },
          { id: 'cur-2', mentionCount: 0, asked: true, incubated: false }
        ],
        selfNotes: [
          { id: 'sn-1', drained: true, engraved: true, tier: 'ACTIVE' }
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
        },
        {
          recordType: 'internal_regulation_snapshot',
          windowNo: 1,
          payload: {
            timestamp: 1000 * 3600000,
            state: { energy: 80, restPressure: 20, arousal: 50 },
            mood: { warmth: 70, stillness: 66 },
            lastWindowTension: 0.2
          }
        },
        {
          recordType: 'internal_regulation_snapshot',
          windowNo: 2,
          payload: {
            timestamp: 1048 * 3600000,
            state: { energy: 68, restPressure: 32, arousal: 44 },
            mood: { warmth: 60, stillness: 74 },
            lastWindowTension: 0.5
          }
        },
        {
          recordType: 'internal_regulation_snapshot',
          windowNo: 3,
          payload: {
            timestamp: 1096 * 3600000,
            state: { energy: 56, restPressure: 44, arousal: 50 },
            mood: { warmth: 50, stillness: 56 },
            lastWindowTension: 0.1
          }
        },
        {
          recordType: 'window_summary',
          windowNo: 1,
          payload: { windowSynthesis: {} }
        },
        {
          recordType: 'window_summary',
          windowNo: 2,
          payload: { windowSynthesis: { indexCues: [] } }
        },
        {
          recordType: 'window_summary',
          windowNo: 3,
          payload: {
            windowSynthesis: { indexCues: ['咖啡'] },
            events: [
              { messageId: 'm-vis-1', payload: { sender: { kind: 'visitor', peerId: 'acha' } } }
            ],
            verifiedEvidence: []
          }
        }
      ]
    },
    selfLedgerRes: {
      exists: true,
      data: { entries: [] }
    }
  });

  const mt = synthetic.metabolicTrend;
  const ha = synthetic.healthAudit;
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
    && synthetic.suppression.minEffective === 0.75
    && mt.status === 'OK'
    && mt.snapshotCount === 3
    && mt.sampleCount === 2
    && mt.gapCount === 0
    && mt.samples[0].dEnergy === -12
    && mt.samples[0].dEnergyPerHour === -0.25
    && mt.samples[0].moodWarmthInjection === 0
    && mt.samples[0].moodStillnessInjection === 16
    && mt.samples[0].dLastWindowTension === 0.3
    && mt.samples[1].dEnergy === -12
    && mt.samples[1].moodWarmthInjection === -5
    && mt.samples[1].moodStillnessInjection === -6
    && mt.samples[1].dLastWindowTension === -0.4
    && mt.maxDeclineStreak.energy === 2
    && ha && ha.indexCuesAudit.status === 'OK'
    && ha.indexCuesAudit.keyMissingCount === 1
    && ha.indexCuesAudit.emptyArrayCount === 1
    && ha.indexCuesAudit.nonEmptyCount === 1
    && ha.subsystems.status === 'OK'
    && ha.subsystems.expectations.openAvgWindowAge === 3
    && ha.subsystems.curiosityQueue.touchedRate === 0.5
    && ha.subsystems.schemas.promptVisibleCount === 1
    && ha.visitorPurity.status === 'OK'
    && ha.visitorPurity.visitorEventCount === 1
    && ha.visitorPurity.visitorAsUserEvidenceViolations === 0;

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
  MOOD_HALF_LIFE_HOURS,
  analyzeMetabolicTrend,
  analyzeHealthAudit,
  analyzeMemoryStats,
  collectMemoryStats,
  formatReport,
  resolveDefaultUserDataDir,
  runSelfTest
};
