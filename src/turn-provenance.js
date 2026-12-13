/**
 * v2.2.3-c（批 1）：turnProvenance 触发溯源纯离线底座。
 *
 * 职责边界：
 *   - 回答「这一轮是谁触发的、是否沾染未核验外部观测」，与 D-9 intentMotive/intentOrigin 严格正交。
 *   - 纯函数、零 I/O、零全局可变状态、输出全部 Object.freeze 深度冻结。
 *   - 一律 fail-closed：缺字段、非严格布尔、互斥伪造（ownerDirect && visitorTriggered）或未知危险等级
 *     均向最严格态收口，确保执行器侧强制走 UserConfirmationGate。
 */

'use strict';

const ALLOWED_SOURCE_PREFIXES = Object.freeze(['owner:', 'visitor:', 'subject:', 'obs:']);
const MAX_PROVENANCE_SOURCES = 16;
const MAX_VISITOR_NAME_LEN = 40;
const MAX_SOURCE_ITEM_LEN = 64;
const HIGH_RISK_DANGER_LEVELS = Object.freeze(['high', 'critical', 'unknown']);
const KNOWN_DANGER_LEVELS = Object.freeze(['low', 'medium', 'high', 'critical', 'unknown']);

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;

const DEFAULT_UNTRUSTED_PROVENANCE = Object.freeze({
  ownerDirect: false,
  visitorTriggered: false,
  untrustedObservation: true,
  visitorName: null,
  sources: Object.freeze([]),
  failClosed: true,
});

function stripControlChars(str) {
  return String(str).replace(CONTROL_CHARS_RE, '').trim();
}

function sanitizeVisitorName(rawName) {
  if (typeof rawName !== 'string') return null;
  const cleaned = stripControlChars(rawName).slice(0, MAX_VISITOR_NAME_LEN);
  return cleaned.length > 0 ? cleaned : null;
}

function sanitizeSources(rawSources) {
  if (!Array.isArray(rawSources) || rawSources.length === 0) {
    return Object.freeze([]);
  }
  const seen = new Set();
  const out = [];
  for (const item of rawSources) {
    if (out.length >= MAX_PROVENANCE_SOURCES) break;
    if (typeof item !== 'string') continue;
    const cleaned = stripControlChars(item);
    if (!cleaned || cleaned.length > MAX_SOURCE_ITEM_LEN) continue;
    const matchedPrefix = ALLOWED_SOURCE_PREFIXES.find((p) => cleaned.startsWith(p));
    if (!matchedPrefix) continue;
    // 冒号后必须非空（拒绝裸前缀如 "owner:" / "visitor:"）
    if (cleaned.length <= matchedPrefix.length) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return Object.freeze(out);
}

/**
 * 规范化并深度冻结 turnProvenance 四元组。
 * @param {object|null|undefined} raw
 * @returns {Readonly<{ownerDirect:boolean, visitorTriggered:boolean, untrustedObservation:boolean, visitorName:string|null, sources:readonly string[], failClosed:boolean}>}
 */
function normalizeTurnProvenance(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return DEFAULT_UNTRUSTED_PROVENANCE;
  }

  const hasValidOwner = typeof raw.ownerDirect === 'boolean';
  const hasValidVisitor = typeof raw.visitorTriggered === 'boolean';
  const hasValidUntrusted = typeof raw.untrustedObservation === 'boolean';

  let failClosed = !(hasValidOwner && hasValidVisitor && hasValidUntrusted) || raw.failClosed === true;
  let ownerDirect = hasValidOwner ? raw.ownerDirect : false;
  let visitorTriggered = raw.visitorTriggered === true;
  let untrustedObservation = hasValidUntrusted ? raw.untrustedObservation : true;

  // 互斥伪造防御：绝不允许同时声称「主人直发」与「访客触发」
  if (ownerDirect === true && visitorTriggered === true) {
    ownerDirect = false;
    visitorTriggered = true;
    untrustedObservation = true;
    failClosed = true;
  }

  // fail-closed 态严禁保留 ownerDirect=true，并强制标记为未核验
  if (failClosed) {
    ownerDirect = false;
    untrustedObservation = true;
  }

  const visitorName = visitorTriggered ? sanitizeVisitorName(raw.visitorName) : null;
  const sources = sanitizeSources(raw.sources);

  return Object.freeze({
    ownerDirect,
    visitorTriggered,
    untrustedObservation,
    visitorName,
    sources,
    failClosed,
  });
}

function safeOptsObj(opts) {
  return (opts && typeof opts === 'object' && !Array.isArray(opts)) ? opts : {};
}

/**
 * 权威工厂：主人在本地桌面直接发起的轮次。
 */
function makeOwnerProvenance(source = 'owner:chat', opts = {}) {
  const safeOpts = safeOptsObj(opts);
  const cleanedSrc = typeof source === 'string' ? stripControlChars(source) : '';
  const primary = (cleanedSrc.startsWith('owner:') && cleanedSrc.length > 'owner:'.length)
    ? cleanedSrc
    : 'owner:chat';
  const extra = Array.isArray(safeOpts.extraSources) ? safeOpts.extraSources : [];
  return normalizeTurnProvenance({
    ownerDirect: true,
    visitorTriggered: false,
    untrustedObservation: safeOpts.untrustedObservation === true,
    visitorName: null,
    sources: [primary, ...extra],
  });
}

/**
 * 权威工厂：外来访客来信触发的轮次。
 */
function makeVisitorProvenance(peerId, displayName, opts = {}) {
  const safeOpts = safeOptsObj(opts);
  const cleanedId = typeof peerId === 'string' ? stripControlChars(peerId) : '';
  const safeId = cleanedId || 'unknown';
  const chosenName = (typeof displayName === 'string' && stripControlChars(displayName))
    ? displayName
    : (cleanedId || null);
  const extra = Array.isArray(safeOpts.extraSources) ? safeOpts.extraSources : [];
  return normalizeTurnProvenance({
    ownerDirect: false,
    visitorTriggered: true,
    untrustedObservation: safeOpts.untrustedObservation !== false,
    visitorName: chosenName,
    sources: [`visitor:${safeId}`, ...extra],
  });
}

/**
 * 权威工厂：主体自发行为（如 selfNote / observerJournal）。
 */
function makeSubjectProvenance(source = 'subject:self_note', opts = {}) {
  const safeOpts = safeOptsObj(opts);
  const cleanedSrc = typeof source === 'string' ? stripControlChars(source) : '';
  const primary = (cleanedSrc.startsWith('subject:') && cleanedSrc.length > 'subject:'.length)
    ? cleanedSrc
    : 'subject:self_note';
  const extra = Array.isArray(safeOpts.extraSources) ? safeOpts.extraSources : [];
  return normalizeTurnProvenance({
    ownerDirect: false,
    visitorTriggered: false,
    untrustedObservation: safeOpts.untrustedObservation === true,
    visitorName: null,
    sources: [primary, ...extra],
  });
}

/**
 * 执行器闸门纯函数判定：是否必须覆盖免确认旁路、强制走 UserConfirmationGate。
 * 返回值绝不放宽既有 requiresConfirm。
 *
 * @param {object|null|undefined} provenance
 * @param {string} [dangerLevel='unknown']
 * @returns {Readonly<{forceConfirm:boolean, reason:string}>}
 */
function evaluateProvenanceConfirmation(provenance, dangerLevel = 'unknown') {
  const p = normalizeTurnProvenance(provenance);
  const normDanger = (typeof dangerLevel === 'string' && KNOWN_DANGER_LEVELS.includes(dangerLevel))
    ? dangerLevel
    : 'unknown';

  if (p.failClosed === true) {
    return Object.freeze({ forceConfirm: true, reason: 'PROVENANCE_FAIL_CLOSED' });
  }
  if (p.visitorTriggered === true) {
    return Object.freeze({ forceConfirm: true, reason: 'VISITOR_TRIGGERED_CONFIRM_REQUIRED' });
  }
  if (p.untrustedObservation === true && HIGH_RISK_DANGER_LEVELS.includes(normDanger)) {
    return Object.freeze({ forceConfirm: true, reason: 'UNTRUSTED_OBSERVATION_HIGH_RISK' });
  }
  if (p.ownerDirect === true) {
    return Object.freeze({ forceConfirm: false, reason: 'OWNER_DIRECT_TRUSTED' });
  }
  return Object.freeze({ forceConfirm: false, reason: 'NORMAL_GATE' });
}

module.exports = {
  ALLOWED_SOURCE_PREFIXES,
  MAX_PROVENANCE_SOURCES,
  MAX_VISITOR_NAME_LEN,
  HIGH_RISK_DANGER_LEVELS,
  DEFAULT_UNTRUSTED_PROVENANCE,
  normalizeTurnProvenance,
  makeOwnerProvenance,
  makeVisitorProvenance,
  makeSubjectProvenance,
  evaluateProvenanceConfirmation,
};
