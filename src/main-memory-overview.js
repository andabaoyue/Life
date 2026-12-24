/**
 * src/main-memory-overview.js — Phase 0A 设置页「我的记忆」只读全量视图聚合器
 *
 * 铁律（见 PLAN-v3.x-capability-expansion-and-memory-evolution.md §2.3 & §五 Phase 0A）：
 *   1. 纯只读、零写盘、零 API 调用、零触发 save() 或 touchLastSeen()；
 *   2. 窗口衰减状态直接复用 brain.memory.observationSnapshot()（src/memory.js:1297-1344），
 *      严禁另起炉灶重算，彻底杜绝 UI 与内核双口径漂移；
 *   3. visitors.json 直接在主进程纯只读 fs.readFileSync + 严格白名单投影
 *      （即使 peerGatewayEnabled !== true 也能展示历史来访者，且完全不触碰 secure-credentials / safeStorage）；
 *   4. 仅下发 9 个客观白名单字段，Token / 哈希 / credentialRef / capabilities 等绝不出主进程；
 *   5. 严守 D-005（F-099-01）全页只读，不提供任何修改/删除入口。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { isLexiconEntryReused } = require('./memory-lexicon');
const {
  EXPECTATION_PER_PARTICIPANT_CAP,
  EXPECTATION_MAX_PARTICIPANTS,
  normalizeExpectationParticipant
} = require('./memory-expectations');
const {
  OWNER_PARTICIPANT,
  SHARED_PARTICIPANT,
  VISITOR_PREFIX,
  extractVisitorPeerId,
  isVisitorParticipant,
  sanitizeParticipantName,
  legacyParticipantFor
} = require('./memory-participant');

const VISITORS_FILE = 'visitors.json';
const EXPECTATION_CAP = 10;

// 严格主进程侧白名单字段（共 9 项，Token / 哈希 / 凭据引用绝不出主进程）
const VISITOR_WHITELIST_KEYS = Object.freeze([
  'peerId',
  'displayName',
  'actorKind',
  'roleHint',
  'interactionCount',
  'lastSeenAt',
  'lastSeenWindow',
  'familiarity',
  'status'
]);

const VALID_ACTOR_KINDS = new Set(['external_agent', 'sensor', 'device', 'robot']);
const VALID_VISITOR_STATUSES = new Set(['active', 'revoked']);
const VALID_FAMILIARITY = new Set(['stranger', 'acquaintance', 'familiar']);

function computeVisitorFamiliarity(interactionCount) {
  const n = Number.isInteger(interactionCount) && interactionCount > 0 ? interactionCount : 0;
  if (n >= 5) return 'familiar';
  if (n >= 1) return 'acquaintance';
  return 'stranger';
}

/**
 * 对单条访客记录执行严格白名单投影（纯函数、无副作用）。
 * 任何白名单之外的字段（token / tokenHash / credentialRef / secret / capabilities 等）一律丢弃。
 */
function projectVisitorRecord(raw, peerIdHint) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawId = typeof raw.peerId === 'string' && raw.peerId.trim()
    ? raw.peerId.trim()
    : (typeof peerIdHint === 'string' && peerIdHint.trim() ? peerIdHint.trim() : '');
  if (!rawId) return null;

  const displayName = typeof raw.displayName === 'string' && raw.displayName.trim()
    ? raw.displayName.trim().slice(0, 64)
    : rawId;
  const actorKind = typeof raw.actorKind === 'string' && VALID_ACTOR_KINDS.has(raw.actorKind.trim())
    ? raw.actorKind.trim()
    : 'external_agent';
  const roleHint = typeof raw.roleHint === 'string' ? raw.roleHint.trim().slice(0, 64) : '';
  const interactionCount = Number.isInteger(raw.interactionCount) && raw.interactionCount >= 0
    ? raw.interactionCount
    : 0;
  const lastSeenAtNum = Number(raw.lastSeenAt);
  const lastSeenAt = Number.isFinite(lastSeenAtNum) && lastSeenAtNum > 0 ? lastSeenAtNum : null;
  const lastSeenWindow = Number.isInteger(raw.lastSeenWindow) && raw.lastSeenWindow >= 1
    ? raw.lastSeenWindow
    : null;
  const familiarity = typeof raw.familiarity === 'string' && VALID_FAMILIARITY.has(raw.familiarity.trim())
    ? raw.familiarity.trim()
    : computeVisitorFamiliarity(interactionCount);
  const status = typeof raw.status === 'string' && VALID_VISITOR_STATUSES.has(raw.status.trim())
    ? raw.status.trim()
    : 'active';

  // 严格只构造 VISITOR_WHITELIST_KEYS 中的 9 个字段
  return {
    peerId: rawId,
    displayName,
    actorKind,
    roleHint,
    interactionCount,
    lastSeenAt,
    lastSeenWindow,
    familiarity,
    status
  };
}

/**
 * 纯只读读取 userData/visitors.json 并执行主进程白名单投影。
 * 文件不存在、目录缺失或 JSON 损坏时一律安全返回 []，绝不写盘、绝不触碰 safeStorage。
 */
function readVisitorsWhitelist(userDataDir) {
  if (typeof userDataDir !== 'string' || !userDataDir.trim()) return [];
  const filePath = path.join(userDataDir, VISITORS_FILE);
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const peersObj = parsed && parsed.peers && typeof parsed.peers === 'object' && !Array.isArray(parsed.peers)
      ? parsed.peers
      : null;
    if (!peersObj) return [];
    const out = [];
    for (const [key, val] of Object.entries(peersObj)) {
      const projected = projectVisitorRecord(val, key);
      if (projected) out.push(projected);
    }
    out.sort((a, b) => {
      const ta = a.lastSeenAt || 0;
      const tb = b.lastSeenAt || 0;
      if (tb !== ta) return tb - ta;
      if (b.interactionCount !== a.interactionCount) return b.interactionCount - a.interactionCount;
      return a.peerId.localeCompare(b.peerId);
    });
    return out;
  } catch {
    return [];
  }
}

function projectSchema(s) {
  if (!s || typeof s !== 'object') return null;
  const statement = typeof s.statement === 'string' ? s.statement.trim() : '';
  if (!statement) return null;
  const status = s.status === 'SUPERSEDED' || s.status === 'EXPIRED' ? s.status : 'ACTIVE';
  const sourceWindows = Array.isArray(s.sourceWindows)
    ? s.sourceWindows.filter((w) => Number.isInteger(w) && w > 0)
    : [];
  const assimilationCount = Number.isInteger(s.assimilationCount) && s.assimilationCount >= 1
    ? s.assimilationCount
    : Math.max(1, sourceWindows.length);
  const promptVisible = status === 'ACTIVE' && assimilationCount >= 2;
  let stage = 'draft';
  if (status === 'SUPERSEDED') stage = 'superseded';
  else if (status === 'EXPIRED') stage = 'expired';
  else if (promptVisible) stage = 'prompt_visible';

  const participant = legacyParticipantFor('schemas', s);
  const participantName = isVisitorParticipant(participant) ? sanitizeParticipantName(s.participantName) : null;
  return {
    id: typeof s.id === 'string' ? s.id : '',
    domain: typeof s.domain === 'string' ? s.domain : 'shared_pattern',
    statement,
    status,
    stage,
    promptVisible,
    assimilationCount,
    sourceWindows,
    createdWindow: Number.isInteger(s.createdWindow) ? s.createdWindow : (sourceWindows[0] || null),
    lastAssimilatedWindow: Number.isInteger(s.lastAssimilatedWindow)
      ? s.lastAssimilatedWindow
      : (sourceWindows[sourceWindows.length - 1] || null),
    supersedes: typeof s.supersedes === 'string' && s.supersedes.trim() ? s.supersedes.trim() : null,
    participant,
    ...(participantName ? { participantName } : {})
  };
}

function projectExpectation(x) {
  if (!x || typeof x !== 'object') return null;
  const text = typeof x.text === 'string' ? x.text.trim() : '';
  if (!text) return null;
  const status = (x.status === 'fulfilled' || x.status === 'broken' || x.status === 'moot')
    ? x.status
    : 'open';
  const outcome = x.outcome && typeof x.outcome === 'object'
    ? {
        at: Number.isFinite(x.outcome.at) ? x.outcome.at : null,
        note: typeof x.outcome.note === 'string' ? x.outcome.note : '',
        resolvedWindowNo: Number.isInteger(x.outcome.resolvedWindowNo) ? x.outcome.resolvedWindowNo : null
      }
    : null;
  const participant = legacyParticipantFor('expectations', x);
  const participantName = isVisitorParticipant(participant) ? sanitizeParticipantName(x.participantName) : null;
  return {
    id: typeof x.id === 'string' ? x.id : '',
    kind: x.kind === 'pledge' ? 'pledge' : 'external',
    text,
    source: x.source === 'chulan' ? 'chulan' : 'user',
    windowNo: Number.isFinite(x.windowNo) ? x.windowNo : null,
    createdAt: Number.isFinite(x.createdAt) ? x.createdAt : null,
    dueHint: x.dueHint == null ? null : String(x.dueHint),
    status,
    outcome,
    participant,
    ...(participantName ? { participantName } : {})
  };
}

function projectLexiconItem(x) {
  if (!x || typeof x !== 'object') return null;
  const word = typeof x.word === 'string' ? x.word.trim() : '';
  if (!word) return null;
  const status = (x.status === 'FADING' || x.status === 'DORMANT') ? x.status : 'ACTIVE';
  const participant = legacyParticipantFor('lexicon', x);
  const participantName = isVisitorParticipant(participant) ? sanitizeParticipantName(x.participantName) : null;
  return {
    word,
    kind: typeof x.kind === 'string' ? x.kind : 'coinage',
    gloss: typeof x.gloss === 'string' ? x.gloss.trim() : '',
    windowNo: Number.isFinite(x.windowNo) ? x.windowNo : null,
    lastUsedWindow: Number.isFinite(x.lastUsedWindow) ? x.lastUsedWindow : null,
    status,
    reused: isLexiconEntryReused(x),
    participant,
    ...(participantName ? { participantName } : {})
  };
}

function projectRelationalAnchor(a) {
  if (!a || typeof a !== 'object') return null;
  const participant = legacyParticipantFor('relationalAnchors', a);
  const participantName = isVisitorParticipant(participant) ? sanitizeParticipantName(a.participantName) : null;
  if (a.kind === 'nickname') {
    const label = typeof a.label === 'string' ? a.label.trim() : '';
    if (!label) return null;
    return {
      id: typeof a.id === 'string' ? a.id : '',
      kind: 'nickname',
      label,
      gloss: typeof a.gloss === 'string' ? a.gloss.trim() : '',
      firstWindowNo: Number.isFinite(a.firstWindowNo) ? a.firstWindowNo : null,
      lastConfirmedWindow: Number.isFinite(a.lastConfirmedWindow) ? a.lastConfirmedWindow : null,
      participant,
      ...(participantName ? { participantName } : {})
    };
  }
  if (a.kind === 'reciprocity') {
    const text = typeof a.text === 'string' ? a.text.trim() : '';
    if (!text) return null;
    return {
      id: typeof a.id === 'string' ? a.id : '',
      kind: 'reciprocity',
      outcomeStatus: a.outcomeStatus === 'broken' ? 'broken' : 'fulfilled',
      source: a.source === 'chulan' ? 'chulan' : 'user',
      text,
      resolvedWindowNo: Number.isFinite(a.resolvedWindowNo) ? a.resolvedWindowNo : null,
      participant,
      ...(participantName ? { participantName } : {})
    };
  }
  return null;
}

/**
 * 聚合设置页「我的记忆」只读全量视图快照。
 * @param {{ brain?: object|null, userDataDir?: string }} opts
 */
function buildMemoryOverview(opts = {}) {
  const brain = opts && opts.brain ? opts.brain : null;
  const userDataDir = opts && typeof opts.userDataDir === 'string' ? opts.userDataDir : '';
  const mem = brain && brain.memory ? brain.memory : null;
  const memData = (mem && mem.data) || {};

  // 1. 窗口列表 + 复用 brain.memory.observationSnapshot() 印痕状态（绝不另起炉灶重算）
  let rawList = [];
  try {
    if (mem && typeof mem.listMemory === 'function') {
      const listed = mem.listMemory();
      if (Array.isArray(listed)) rawList = listed;
    }
  } catch { rawList = []; }

  let obs = null;
  try {
    if (mem && typeof mem.observationSnapshot === 'function') {
      obs = mem.observationSnapshot();
    }
  } catch { obs = null; }

  const traceByWindow = new Map();
  if (obs && Array.isArray(obs.traces)) {
    for (const tr of obs.traces) {
      if (tr && Number.isInteger(tr.sourceWindowNo)) {
        traceByWindow.set(tr.sourceWindowNo, tr);
      }
    }
  }

  const rawWindows = Array.isArray(memData.windows) ? memData.windows : [];
  const windows = rawList.map((m, i) => {
    const idx = Number.isInteger(m && m.idx) ? m.idx : i;
    const rawWin = rawWindows[idx] && typeof rawWindows[idx] === 'object' ? rawWindows[idx] : null;
    const isEarly = !!(rawWin && rawWin.early);
    const winNo = Number.isInteger(m && m.windowNo)
      ? m.windowNo
      : (rawWin && Number.isInteger(rawWin.no) ? rawWin.no : null);
    const tr = (!isEarly && winNo !== null) ? traceByWindow.get(winNo) : null;
    return {
      index: idx,
      windowNo: winNo,
      early: isEarly,
      label: String((m && m.label) || ''),
      text: String((m && m.text) || ''),
      t: Number.isFinite(m && m.t) ? m.t : (rawWin && Number.isFinite(rawWin.t) ? rawWin.t : null),
      tier: tr ? tr.tierForDisplay : null,
      tierForPrompt: tr ? tr.tierForPrompt : null,
      driftedFromPrompt: tr ? !!tr.driftedFromPrompt : false,
      badges: tr && Array.isArray(tr.badges) ? tr.badges.slice() : []
    };
  });

  const traceSummary = {
    ACTIVE: (obs && obs.summary && Number.isFinite(obs.summary.ACTIVE)) ? obs.summary.ACTIVE : 0,
    FADING: (obs && obs.summary && Number.isFinite(obs.summary.FADING)) ? obs.summary.FADING : 0,
    DORMANT: (obs && obs.summary && Number.isFinite(obs.summary.DORMANT)) ? obs.summary.DORMANT : 0
  };

  // 2. 语义图式（schemas）
  const schemas = (Array.isArray(memData.schemas) ? memData.schemas : [])
    .map(projectSchema)
    .filter(Boolean);
  const schemaCounts = {
    total: schemas.length,
    promptVisible: schemas.filter((s) => s.promptVisible).length,
    draft: schemas.filter((s) => s.stage === 'draft').length,
    superseded: schemas.filter((s) => s.stage === 'superseded').length,
    expired: schemas.filter((s) => s.stage === 'expired').length
  };

  // 3. 约定与预期（expectations）
  const rawExps = Array.isArray(memData.expectations) ? memData.expectations : [];
  const expectations = rawExps
    .map(projectExpectation)
    .filter(Boolean);
  const transactiveOn = Boolean(mem && mem.transactiveMemoryEnabled === true);
  let effectiveExpCap = EXPECTATION_CAP;
  if (transactiveOn) {
    const bucketSet = new Set();
    for (const x of rawExps) {
      if (x && typeof x === 'object' && typeof x.text === 'string' && x.text.trim()) {
        bucketSet.add(normalizeExpectationParticipant(x));
      }
    }
    effectiveExpCap = EXPECTATION_PER_PARTICIPANT_CAP * Math.max(1, Math.min(EXPECTATION_MAX_PARTICIPANTS, bucketSet.size));
  }
  const expectationQuota = {
    used: expectations.length,
    cap: effectiveExpCap,
    ...(transactiveOn ? { perParticipantCap: EXPECTATION_PER_PARTICIPANT_CAP } : {}),
    open: expectations.filter((x) => x.status === 'open').length,
    fulfilled: expectations.filter((x) => x.status === 'fulfilled').length,
    broken: expectations.filter((x) => x.status === 'broken').length,
    moot: expectations.filter((x) => x.status === 'moot').length
  };

  // 4. 语言指纹词库（lexicon）
  const lexicon = (Array.isArray(memData.lexicon) ? memData.lexicon : [])
    .map(projectLexiconItem)
    .filter(Boolean);

  // 5. 互惠关系锚定（relationalAnchors）
  const relationalAnchors = (Array.isArray(memData.relationalAnchors) ? memData.relationalAnchors : [])
    .map(projectRelationalAnchor)
    .filter(Boolean);

  // 6. 来访者往来（visitors.json 主进程只读白名单投影）
  const visitors = readVisitorsWhitelist(userDataDir);

  // 7. v3.1 Batch 3：按对象筛选只读汇总列表（纯只读、零写盘）
  const visitorNameMap = new Map();
  for (const v of visitors) {
    if (v && v.peerId) {
      visitorNameMap.set(VISITOR_PREFIX + v.peerId, v.displayName || v.peerId);
    }
  }
  const collectVisitor = (item) => {
    if (!item || !isVisitorParticipant(item.participant)) return;
    if (!visitorNameMap.has(item.participant)) {
      const pid = extractVisitorPeerId(item.participant);
      visitorNameMap.set(item.participant, item.participantName || pid || item.participant);
    }
  };
  schemas.forEach(collectVisitor);
  expectations.forEach(collectVisitor);
  lexicon.forEach(collectVisitor);
  relationalAnchors.forEach(collectVisitor);

  const participantOptions = [
    { key: 'all', kind: 'all', label: '' },
    { key: OWNER_PARTICIPANT, kind: 'owner', label: '' },
    { key: SHARED_PARTICIPANT, kind: 'shared', label: '' }
  ];
  const sortedVisitorKeys = Array.from(visitorNameMap.keys()).sort((a, b) => a.localeCompare(b));
  for (const key of sortedVisitorKeys) {
    participantOptions.push({
      key,
      kind: 'visitor',
      label: visitorNameMap.get(key) || extractVisitorPeerId(key) || key
    });
  }

  return {
    ok: true,
    readOnly: true,
    windowNo: Number.isFinite(memData.windowNo) ? memData.windowNo : 0,
    traceSummary,
    windows,
    schemas,
    schemaCounts,
    expectations,
    expectationQuota,
    lexicon,
    relationalAnchors,
    visitors,
    participantOptions
  };
}

module.exports = {
  VISITOR_WHITELIST_KEYS,
  EXPECTATION_CAP,
  computeVisitorFamiliarity,
  projectVisitorRecord,
  readVisitorsWhitelist,
  buildMemoryOverview
};
