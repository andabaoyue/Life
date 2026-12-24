/**
 * src/memory-expectations.js — 预期与承诺时间矢量子存储（从 src/memory.js 拆出）
 *
 * 维护 data.expectations 的引证入库（单中心 FIFO 上限 10；v3.1 多主体分桶上限 6/人、最多 12 活跃主体、无 shared 槽位）
 * 与跨窗结算状态流转（fulfilled/broken/moot）。
 */

const {
  OWNER_PARTICIPANT,
  UNTRUSTED_MEMORY_ORIGINS,
  deriveParticipantFromMessage,
  deriveEpistemicOrigin,
  legacyParticipantFor
} = require('./memory-participant');

const EXPECTATION_GLOBAL_CAP = 10;
const EXPECTATION_PER_PARTICIPANT_CAP = 6;
const EXPECTATION_MAX_PARTICIPANTS = 12;

// 同桶超限淘汰优先级：优先清最早已结案条目（moot -> fulfilled -> broken），全为 open 时才 FIFO 挤出最旧 open
const EVICTION_STATUS_RANK = Object.freeze({
  moot: 0,
  fulfilled: 1,
  broken: 2,
  open: 3
});

function resolveContextMessages(mem, msg, opts) {
  const fromOpts = (opts && Array.isArray(opts.messages) && opts.messages.length > 0) ? opts.messages : null;
  const fromHistory = (mem && mem.data && Array.isArray(mem.data.history) && mem.data.history.length > 0) ? mem.data.history : null;
  if (fromOpts && msg && msg.messageId && fromOpts.some((m) => m && m.messageId === msg.messageId)) {
    return fromOpts;
  }
  if (fromHistory && msg && msg.messageId && fromHistory.some((m) => m && m.messageId === msg.messageId)) {
    return fromHistory;
  }
  return fromOpts || fromHistory || [];
}

function normalizeExpectationParticipant(item) {
  return legacyParticipantFor('expectations', item);
}

function evictExpectationsByParticipant(list, targetParticipant) {
  // 1. 仅在当前写入的同 participant 桶内收敛至 <= EXPECTATION_PER_PARTICIPANT_CAP（绝不跨桶驱逐其他主体）
  while (true) {
    const bucketIndices = [];
    for (let i = 0; i < list.length; i++) {
      if (normalizeExpectationParticipant(list[i]) === targetParticipant) {
        bucketIndices.push(i);
      }
    }
    if (bucketIndices.length <= EXPECTATION_PER_PARTICIPANT_CAP) break;
    let victimIdx = bucketIndices[0];
    let victimRank = EVICTION_STATUS_RANK[list[victimIdx] && list[victimIdx].status] ?? 3;
    for (let k = 1; k < bucketIndices.length; k++) {
      const idx = bucketIndices[k];
      const rank = EVICTION_STATUS_RANK[list[idx] && list[idx].status] ?? 3;
      if (rank < victimRank) {
        victimIdx = idx;
        victimRank = rank;
      }
    }
    list.splice(victimIdx, 1);
  }

  // 2. 活跃参与者桶封顶（最多 12 个；owner 桶永保底，超限时淘汰最久未活跃的访客桶）
  const bucketActivity = new Map();
  for (const item of list) {
    const p = normalizeExpectationParticipant(item);
    const resolvedWin = item && item.outcome && Number.isFinite(item.outcome.resolvedWindowNo)
      ? item.outcome.resolvedWindowNo
      : 0;
    const createdWin = item && Number.isFinite(item.windowNo) ? item.windowNo : 0;
    const actWin = Math.max(resolvedWin, createdWin);
    const prev = bucketActivity.get(p);
    if (prev === undefined || actWin > prev) bucketActivity.set(p, actWin);
  }
  if (bucketActivity.size > EXPECTATION_MAX_PARTICIPANTS) {
    const evictable = Array.from(bucketActivity.entries())
      .filter(([p]) => p !== OWNER_PARTICIPANT)
      .sort((a, b) => {
        if (a[1] !== b[1]) return a[1] - b[1];
        return a[0].localeCompare(b[0]);
      });
    const toDropCount = bucketActivity.size - EXPECTATION_MAX_PARTICIPANTS;
    const dropSet = new Set(evictable.slice(0, toDropCount).map(([p]) => p));
    if (dropSet.size > 0) {
      for (let i = list.length - 1; i >= 0; i--) {
        if (dropSet.has(normalizeExpectationParticipant(list[i]))) {
          list.splice(i, 1);
        }
      }
    }
  }
}

function addExpectation(mem, entry = {}, opts = {}) {
  const kind = String(entry.kind || '');
  if (!['external', 'pledge'].includes(kind)) return { ok: false, error: 'INVALID_KIND' };
  const source = String(entry.source || '');
  if (!['user', 'chulan'].includes(source)) return { ok: false, error: 'INVALID_SOURCE' };
  const text = String(entry.text || entry.content || '').trim();
  if (!text) return { ok: false, error: 'EMPTY_TEXT' };
  const messageId = String(entry.messageId || '');
  const msg = mem._resolveMessage(messageId, opts);
  if (!msg) return { ok: false, error: 'UNRESOLVED_MESSAGE_ID' };

  const transactive = Boolean(mem && mem.transactiveMemoryEnabled);
  let participant = null;
  let participantName = null;
  let epistemicOrigin = null;
  if (transactive) {
    // 终版口径（PLAN-v3.x §七）：expectations 全部归具体参与者，绝不留 'shared' 槽位
    const ctxMsgs = resolveContextMessages(mem, msg, opts);
    epistemicOrigin = deriveEpistemicOrigin(msg, ctxMsgs, { epistemicOrigin: entry.epistemicOrigin });
    if (UNTRUSTED_MEMORY_ORIGINS.has(epistemicOrigin)) {
      return { ok: false, error: 'UNTRUSTED_EPISTEMIC_ORIGIN' };
    }
    const derived = deriveParticipantFromMessage(msg, ctxMsgs, {
      allowShared: false,
      requestedParticipant: entry.participant,
      requestedParticipantName: entry.participantName
    });
    if (!derived.ok) return { ok: false, error: derived.error };
    participant = derived.participant;
    participantName = derived.participantName;
  }

  const list = Array.isArray(mem.data.expectations) ? mem.data.expectations : (mem.data.expectations = []);
  const n = list.reduce((a, x) => Math.max(a, Number(String((x && x.id) || '').replace(/\D/g, '')) || 0), 0) + 1;
  const rec = {
    id: 'exp-' + String(n).padStart(6, '0'),
    kind, text, source, messageId,
    windowNo: Number.isFinite(entry.windowNo) ? entry.windowNo : mem.data.windowNo,
    createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : null,
    dueHint: entry.dueHint == null ? null : String(entry.dueHint),
    status: 'open',
    outcome: null,
    ...(transactive ? { participant } : {}),
    ...(transactive && participantName ? { participantName } : {}),
    ...(transactive && epistemicOrigin ? { epistemicOrigin } : {})
  };
  list.push(rec);
  if (transactive) {
    evictExpectationsByParticipant(list, participant);
  } else if (list.length > EXPECTATION_GLOBAL_CAP) {
    list.splice(0, list.length - EXPECTATION_GLOBAL_CAP);
  }
  mem.save();
  return { ok: true, entry: rec };
}

function resolveExpectation(mem, id, outcome = {}, opts = {}) {
  const list = Array.isArray(mem.data.expectations) ? mem.data.expectations : [];
  const hit = list.find((x) => x && x.id === id);
  if (!hit) return { ok: false, error: 'NOT_FOUND' };
  if (hit.status !== 'open') return { ok: false, error: 'ALREADY_RESOLVED' };
  const status = String(outcome.status || '');
  if (!['fulfilled', 'broken', 'moot'].includes(status)) return { ok: false, error: 'INVALID_STATUS' };
  const messageId = outcome.messageId == null ? null : String(outcome.messageId);
  const outcomeMsg = status !== 'moot' ? mem._resolveMessage(messageId || '', opts) : null;
  if (status !== 'moot' && !outcomeMsg) return { ok: false, error: 'UNRESOLVED_MESSAGE_ID' };
  const transactive = Boolean(mem && mem.transactiveMemoryEnabled);
  if (transactive && status !== 'moot') {
    const ctxMsgs = resolveContextMessages(mem, outcomeMsg, opts);
    const outcomeOrigin = deriveEpistemicOrigin(outcomeMsg, ctxMsgs, { epistemicOrigin: outcome.epistemicOrigin });
    if (UNTRUSTED_MEMORY_ORIGINS.has(outcomeOrigin)) {
      return { ok: false, error: 'UNTRUSTED_EPISTEMIC_ORIGIN' };
    }
    const outcomePart = deriveParticipantFromMessage(outcomeMsg, ctxMsgs, { allowShared: false });
    if (!outcomePart.ok) return { ok: false, error: outcomePart.error };
    const targetPart = normalizeExpectationParticipant(hit);
    if (outcomePart.participant !== targetPart) {
      return { ok: false, error: 'CROSS_PARTICIPANT_RESOLUTION_DENIED' };
    }
  }
  const resolvedWindowNo = Number.isFinite(outcome.windowNo)
    ? outcome.windowNo
    : (Number.isFinite(opts.windowNo) ? opts.windowNo : mem.data.windowNo);
  hit.status = status;
  hit.outcome = {
    at: Number.isFinite(outcome.at) ? outcome.at : null,
    messageId,
    note: String(outcome.note || ''),
    resolvedWindowNo
  };
  mem.save();
  return { ok: true, entry: hit };
}

module.exports = {
  EXPECTATION_GLOBAL_CAP,
  EXPECTATION_PER_PARTICIPANT_CAP,
  EXPECTATION_MAX_PARTICIPANTS,
  normalizeExpectationParticipant,
  addExpectation,
  resolveExpectation,
};
