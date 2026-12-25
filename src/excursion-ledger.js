/**
 * src/excursion-ledger.js — v3.x Phase 3C Batch D
 * Layer 2 结构化 7 字段决策账本（跨外勤只读召回 + superseded 自动流转）
 *
 * 设计红线：
 *   1. 零 Electron 依赖、零 setInterval（严守 D-001）；
 *   2. 全部持久化经 writeJsonAtomic 原子落盘至 userDataDir/excursion-decisions/<excursionId>.json
 *      与索引 userDataDir/excursion-decisions-index.json；
 *   3. 固定 7 字段（topic / decisions / rejectedAlternatives / openQuestions / artifacts / status / updatedAt），
 *      全出口经 redactSecrets() 脱敏，artifacts 严禁宿主绝对路径与敏感凭据路径；
 *   4. recallActiveDecisions 硬过滤 status === 'active'，被 superseded/archived 的旧结论永不召回。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./atomic');
const { redactSecrets } = require('./redact');
const { isSensitiveEntryName } = require('./local-ro-mounts');

const EXCURSION_ID_RE = /^exc_[a-z0-9_]{4,32}$/;
const DECISIONS_DIR = 'excursion-decisions';
const DECISIONS_INDEX_FILE = 'excursion-decisions-index.json';
const DECISION_STATUSES = Object.freeze(['active', 'superseded', 'archived']);

function isValidExcursionId(id) {
  return typeof id === 'string' && EXCURSION_ID_RE.test(id);
}

function sanitizeStringList(arr, maxItems, maxItemChars) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const item of arr) {
    if (out.length >= maxItems) break;
    if (typeof item !== 'string') continue;
    const clean = redactSecrets(item).replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, maxItemChars);
    if (clean) out.push(clean);
  }
  return out;
}

function sanitizeArtifactRelPath(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().replace(/\\/g, '/');
  if (!s || s.length > 160 || s.includes('\0') || /[\u0000-\u001F\u007F]/.test(s)) return null;
  if (path.isAbsolute(s) || s.startsWith('/') || /^[a-zA-Z]:/.test(s) || s.includes(':')) return null;
  const segs = s.split('/').filter(Boolean);
  if (segs.length === 0) return null;
  for (const seg of segs) {
    if (seg === '.' || seg === '..') return null;
    if (isSensitiveEntryName(seg)) return null;
  }
  return segs.join('/');
}

function sanitizeArtifacts(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    if (out.length >= 16) break;
    const clean = sanitizeArtifactRelPath(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function normalizeDecisionRecord(raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const excursionId = typeof raw.excursionId === 'string' ? raw.excursionId.trim() : '';
  if (!isValidExcursionId(excursionId)) return null;
  const topic = redactSecrets(String(raw.topic || '')).replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, 120);
  const status = DECISION_STATUSES.includes(raw.status) ? raw.status : 'active';
  const updatedAt = Number.isFinite(raw.updatedAt) ? raw.updatedAt : (Number.isFinite(nowMs) ? nowMs : Date.now());
  const rec = {
    schemaVersion: 1,
    excursionId,
    topic: topic || excursionId,
    decisions: sanitizeStringList(raw.decisions, 10, 240),
    rejectedAlternatives: sanitizeStringList(raw.rejectedAlternatives, 8, 200),
    openQuestions: sanitizeStringList(raw.openQuestions, 8, 200),
    artifacts: sanitizeArtifacts(raw.artifacts),
    status,
    updatedAt
  };
  if (typeof raw.supersededBy === 'string' && isValidExcursionId(raw.supersededBy.trim())) {
    rec.supersededBy = raw.supersededBy.trim();
  }
  return rec;
}

function readDecisionsIndex(userDataDir) {
  if (!userDataDir) return [];
  const file = path.join(userDataDir, DECISIONS_INDEX_FILE);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed && parsed.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

function writeDecisionsIndex(userDataDir, entries) {
  if (!userDataDir) return false;
  const sorted = entries.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  writeJsonAtomic(path.join(userDataDir, DECISIONS_INDEX_FILE), {
    schemaVersion: 1,
    updatedAt: Date.now(),
    entries: sorted
  });
  return true;
}

function toIndexSummary(rec) {
  const out = {
    excursionId: rec.excursionId,
    topic: rec.topic,
    decisions: rec.decisions.slice(0, 5),
    artifacts: rec.artifacts.slice(0, 6),
    status: rec.status,
    updatedAt: rec.updatedAt
  };
  if (rec.supersededBy) out.supersededBy = rec.supersededBy;
  return out;
}

function readDecisionRecord(userDataDir, excursionId) {
  if (!userDataDir || !isValidExcursionId(excursionId)) return null;
  const file = path.join(userDataDir, DECISIONS_DIR, `${excursionId}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    return normalizeDecisionRecord(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

function saveDecisionRecord(userDataDir, rawRecord, opts = {}) {
  if (!userDataDir) return { ok: false, code: 'USER_DATA_REQUIRED' };
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const record = normalizeDecisionRecord(rawRecord, nowMs);
  if (!record) return { ok: false, code: 'INVALID_DECISION_RECORD' };

  const dir = path.join(userDataDir, DECISIONS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  writeJsonAtomic(path.join(dir, `${record.excursionId}.json`), record);

  const index = readDecisionsIndex(userDataDir).filter((e) => e && e.excursionId !== record.excursionId);
  index.push(toIndexSummary(record));

  let supersededId = null;
  const rawSup = (opts && opts.supersedesExcursionId) || (rawRecord && rawRecord.supersedesExcursionId);
  const cleanSup = typeof rawSup === 'string' ? rawSup.trim() : '';
  if (isValidExcursionId(cleanSup) && cleanSup !== record.excursionId) {
    const oldRec = readDecisionRecord(userDataDir, cleanSup);
    if (oldRec) {
      oldRec.status = 'superseded';
      oldRec.supersededBy = record.excursionId;
      oldRec.updatedAt = nowMs;
      writeJsonAtomic(path.join(dir, `${oldRec.excursionId}.json`), oldRec);
      const filtered = index.filter((e) => e && e.excursionId !== oldRec.excursionId);
      filtered.push(toIndexSummary(oldRec));
      writeDecisionsIndex(userDataDir, filtered);
      supersededId = oldRec.excursionId;
      return { ok: true, code: 'OK', record, supersededId };
    }
  }

  writeDecisionsIndex(userDataDir, index);
  return { ok: true, code: 'OK', record, supersededId };
}

function updateDecisionStatus(userDataDir, excursionId, status, opts = {}) {
  const cleanId = typeof excursionId === 'string' ? excursionId.trim() : '';
  if (!isValidExcursionId(cleanId)) {
    return { ok: false, code: 'INVALID_EXCURSION_ID' };
  }
  if (!DECISION_STATUSES.includes(status)) {
    return { ok: false, code: 'INVALID_DECISION_STATUS' };
  }
  const existing = readDecisionRecord(userDataDir, cleanId);
  if (!existing) {
    return { ok: false, code: 'DECISION_NOT_FOUND' };
  }
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  existing.status = status;
  existing.updatedAt = nowMs;
  if (typeof opts.supersededBy === 'string' && isValidExcursionId(opts.supersededBy.trim())) {
    existing.supersededBy = opts.supersededBy.trim();
  }
  const dir = path.join(userDataDir, DECISIONS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  writeJsonAtomic(path.join(dir, `${existing.excursionId}.json`), existing);

  const index = readDecisionsIndex(userDataDir).filter((e) => e && e.excursionId !== existing.excursionId);
  index.push(toIndexSummary(existing));
  writeDecisionsIndex(userDataDir, index);
  return { ok: true, code: 'OK', record: existing };
}

function loadAllDecisionRecords(userDataDir) {
  if (!userDataDir) return [];
  const dir = path.join(userDataDir, DECISIONS_DIR);
  if (!fs.existsSync(dir)) return [];
  let files;
  try { files = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of files) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (!isValidExcursionId(id)) continue;
    const rec = readDecisionRecord(userDataDir, id);
    if (rec) out.push(rec);
  }
  out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return out;
}

function listDecisions(userDataDir, opts = {}) {
  const all = loadAllDecisionRecords(userDataDir);
  const statusFilter = typeof opts.status === 'string' && DECISION_STATUSES.includes(opts.status) ? opts.status : null;
  const query = typeof opts.query === 'string' ? opts.query.trim().toLowerCase() : '';
  const limit = Math.max(1, Math.min(100, Number.isFinite(opts.limit) ? Math.floor(opts.limit) : 20));

  const filtered = all.filter((r) => {
    if (statusFilter && r.status !== statusFilter) return false;
    if (query) {
      const hay = `${r.topic} ${(r.decisions || []).join(' ')}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
  return filtered.slice(0, limit);
}

/**
 * 跨外勤只读召回：硬过滤 status === 'active'，绝不召回 superseded / archived 旧结论。
 */
function recallActiveDecisions(userDataDir, opts = {}) {
  const all = loadAllDecisionRecords(userDataDir);
  const activeOnly = all.filter((r) => r && r.status === 'active');
  if (activeOnly.length === 0) return [];

  const query = typeof opts.query === 'string' ? opts.query.trim().toLowerCase() : '';
  const limit = Math.max(1, Math.min(10, Number.isFinite(opts.limit) ? Math.floor(opts.limit) : 3));
  if (!query) {
    return activeOnly.slice(0, limit);
  }

  const tokens = query.split(/[\s,，。；;、/]+/).filter((w) => w.length >= 2).slice(0, 12);
  const scored = activeOnly.map((rec) => {
    const hay = `${rec.topic} ${(rec.decisions || []).join(' ')} ${(rec.openQuestions || []).join(' ')}`.toLowerCase();
    let score = 0;
    if (hay.includes(query)) score += 5;
    for (const tok of tokens) {
      if (hay.includes(tok)) score += 2;
    }
    return { rec, score };
  });
  scored.sort((a, b) => (b.score - a.score) || ((b.rec.updatedAt || 0) - (a.rec.updatedAt || 0)));
  const matched = scored.filter((s) => s.score > 0);
  const chosen = matched.length > 0 ? matched : scored;
  return chosen.slice(0, limit).map((s) => s.rec);
}

module.exports = {
  DECISIONS_DIR,
  DECISIONS_INDEX_FILE,
  DECISION_STATUSES,
  sanitizeArtifactRelPath,
  normalizeDecisionRecord,
  saveDecisionRecord,
  readDecisionRecord,
  updateDecisionStatus,
  listDecisions,
  recallActiveDecisions
};
