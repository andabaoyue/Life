/**
 * src/excursion-handoff.js — v3.x Phase 3C Batch D
 * 多 Agent 交接包协议（ExcursionHandoffPacket v1.0）
 *
 * 安全红线：
 *   1. 零 Electron 依赖、零 setInterval（严守 D-001）；
 *   2. 白名单目标（beihe | antigravity | acha | hajimi）与 replyPolicy（report_back | stop_at_user）；
 *   3. 强制人工确认派发（严禁无人值守自动派活）；人工确认后恒强制重置 hopCount = 0；
 *   4. 无人值守自动 peer 转发严格校验 hopCount <= 2（防多 Agent 回环死锁）；
 *   5. 全量 redactSecrets() 脱敏，contextPointers 仅允许安全相对路径，绝不夹带凭据或宿主绝对路径。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeJsonAtomic } = require('./atomic');
const { redactSecrets } = require('./redact');
const { isSensitiveEntryName } = require('./local-ro-mounts');

const EXCURSION_ID_RE = /^exc_[a-z0-9_]{4,32}$/;
const HANDOFF_ID_RE = /^ho_[a-z0-9_]{4,36}$/;
const HANDOFFS_DIR = 'excursion-handoffs';
const PACKET_VERSION = '1.0';
const ALLOWED_TARGET_AGENTS = Object.freeze(['beihe', 'antigravity', 'acha', 'hajimi']);
const ALLOWED_REPLY_POLICIES = Object.freeze(['report_back', 'stop_at_user']);
const MAX_AUTO_HOPS = 2;

function isValidExcursionId(id) {
  return typeof id === 'string' && EXCURSION_ID_RE.test(id);
}

function generateHandoffId(nowMs = Date.now()) {
  const ts = Math.floor(nowMs).toString(36);
  const rand = crypto.randomBytes(4).toString('hex');
  return `ho_${ts}_${rand}`.slice(0, 36);
}

function sanitizeTextList(arr, maxItems, maxChars) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const item of arr) {
    if (out.length >= maxItems) break;
    if (typeof item !== 'string') continue;
    const clean = redactSecrets(item).replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, maxChars);
    if (clean) out.push(clean);
  }
  return out;
}

function validateContextPointers(raw) {
  if (raw === undefined || raw === null) return { ok: true, pointers: [] };
  if (!Array.isArray(raw)) return { ok: false, code: 'INVALID_CONTEXT_POINTER' };
  const pointers = [];
  const seen = new Set();
  for (const item of raw) {
    if (pointers.length >= 8) break;
    if (typeof item !== 'string') return { ok: false, code: 'INVALID_CONTEXT_POINTER' };
    const s = item.trim().replace(/\\/g, '/');
    if (!s || s.length > 160 || s.includes('\0') || /[\u0000-\u001F\u007F]/.test(s)) {
      return { ok: false, code: 'INVALID_CONTEXT_POINTER' };
    }
    if (path.isAbsolute(s) || s.startsWith('/') || /^[a-zA-Z]:/.test(s) || s.includes(':')) {
      return { ok: false, code: 'INVALID_CONTEXT_POINTER' };
    }
    const segs = s.split('/').filter(Boolean);
    if (segs.length === 0) return { ok: false, code: 'INVALID_CONTEXT_POINTER' };
    for (const seg of segs) {
      if (seg === '.' || seg === '..') return { ok: false, code: 'INVALID_CONTEXT_POINTER' };
      if (isSensitiveEntryName(seg)) return { ok: false, code: 'INVALID_CONTEXT_POINTER' };
    }
    const norm = segs.join('/');
    if (!seen.has(norm)) {
      seen.add(norm);
      pointers.push(norm);
    }
  }
  return { ok: true, pointers };
}

/**
 * 构造人工拍板派发的 ExcursionHandoffPacket：无论入参传何值，hopCount 恒强制重置为 0。
 */
function buildHumanHandoffPacket(raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, code: 'INVALID_HANDOFF_PACKET' };
  }
  const excursionId = typeof raw.excursionId === 'string' ? raw.excursionId.trim() : '';
  if (!isValidExcursionId(excursionId)) {
    return { ok: false, code: 'INVALID_EXCURSION_ID' };
  }
  const targetAgent = typeof raw.targetAgent === 'string' ? raw.targetAgent.trim().toLowerCase() : '';
  if (!ALLOWED_TARGET_AGENTS.includes(targetAgent)) {
    return { ok: false, code: 'INVALID_TARGET_AGENT' };
  }
  const replyPolicy = raw.replyPolicy === undefined
    ? 'report_back'
    : (typeof raw.replyPolicy === 'string' ? raw.replyPolicy.trim() : '');
  if (!ALLOWED_REPLY_POLICIES.includes(replyPolicy)) {
    return { ok: false, code: 'INVALID_REPLY_POLICY' };
  }
  const objective = redactSecrets(String(raw.objective || '')).replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, 240);
  if (!objective) {
    return { ok: false, code: 'OBJECTIVE_REQUIRED' };
  }
  const ptrCheck = validateContextPointers(raw.contextPointers);
  if (!ptrCheck.ok) {
    return { ok: false, code: ptrCheck.code };
  }
  const createdAt = Number.isFinite(nowMs) ? nowMs : Date.now();
  const handoffId = (typeof raw.handoffId === 'string' && HANDOFF_ID_RE.test(raw.handoffId.trim()))
    ? raw.handoffId.trim()
    : generateHandoffId(createdAt);

  return {
    ok: true,
    code: 'OK',
    packet: {
      packetVersion: PACKET_VERSION,
      handoffId,
      excursionId,
      targetAgent,
      hopCount: 0, // 人工拍板派发恒重置 hopCount = 0
      replyPolicy,
      objective,
      contextPointers: ptrCheck.pointers,
      constraints: sanitizeTextList(raw.constraints, 8, 200),
      acceptanceCriteria: sanitizeTextList(raw.acceptanceCriteria, 8, 200),
      dispatchMode: 'human_confirmed',
      createdAt
    }
  };
}

/**
 * 无人值守自动 peer 转发校验：严守 0 <= hopCount <= MAX_AUTO_HOPS (2)。
 */
function validateAutoRelayHandoff(packet) {
  if (!packet || typeof packet !== 'object') {
    return { ok: false, code: 'INVALID_HANDOFF_PACKET' };
  }
  const targetAgent = typeof packet.targetAgent === 'string' ? packet.targetAgent.trim().toLowerCase() : '';
  if (!ALLOWED_TARGET_AGENTS.includes(targetAgent)) {
    return { ok: false, code: 'INVALID_TARGET_AGENT' };
  }
  const replyPolicy = typeof packet.replyPolicy === 'string' ? packet.replyPolicy.trim() : '';
  if (!ALLOWED_REPLY_POLICIES.includes(replyPolicy)) {
    return { ok: false, code: 'INVALID_REPLY_POLICY' };
  }
  const ptrCheck = validateContextPointers(packet.contextPointers);
  if (!ptrCheck.ok) {
    return { ok: false, code: ptrCheck.code };
  }
  const hop = packet.hopCount;
  if (!Number.isInteger(hop) || hop < 0 || hop > MAX_AUTO_HOPS) {
    return { ok: false, code: 'AUTO_HOP_LIMIT_EXCEEDED', maxAutoHops: MAX_AUTO_HOPS };
  }
  return { ok: true, code: 'OK' };
}

function saveHandoffRecord(userDataDir, packet) {
  if (!userDataDir || !packet || !HANDOFF_ID_RE.test(String(packet.handoffId || ''))) return false;
  const dir = path.join(userDataDir, HANDOFFS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  writeJsonAtomic(path.join(dir, `${packet.handoffId}.json`), packet);
  return true;
}

function listHandoffRecords(userDataDir, limit = 20) {
  if (!userDataDir) return [];
  const dir = path.join(userDataDir, HANDOFFS_DIR);
  if (!fs.existsSync(dir)) return [];
  let files;
  try { files = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of files) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (!HANDOFF_ID_RE.test(id)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (data && typeof data === 'object') out.push(data);
    } catch {}
  }
  out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return out.slice(0, Math.max(1, Math.min(100, Number(limit) || 20)));
}

/**
 * 强制人工确认的派发守门函数：
 *   - 无 requestConfirmation 回调一律 fail-closed 拒（HANDOFF_CONFIRMATION_REQUIRED）；
 *   - 经用户显式批准后强制重置 hopCount = 0 并落盘留痕；
 *   - 拒批或中止零落盘。
 */
async function dispatchHandoffPacket(rawPacket, opts = {}) {
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const built = buildHumanHandoffPacket(rawPacket, nowMs);
  if (!built.ok) return built;
  const packet = built.packet;

  if (typeof opts.requestConfirmation !== 'function') {
    return { ok: false, code: 'HANDOFF_CONFIRMATION_REQUIRED' };
  }

  const proposalId = `exc_ho_${packet.excursionId}_${crypto.randomBytes(3).toString('hex')}`;
  const confirmReq = {
    kind: 'handoff_dispatch',
    excursionId: packet.excursionId,
    proposalId,
    handoffId: packet.handoffId,
    targetAgent: packet.targetAgent,
    replyPolicy: packet.replyPolicy,
    hopCount: 0,
    objective: packet.objective,
    riskTier: 'mutating',
    triggerLabel: typeof opts.triggerLabel === 'string' && opts.triggerLabel ? opts.triggerLabel : 'owner'
  };

  if (typeof opts.onEvent === 'function') {
    try { opts.onEvent({ type: 'awaiting_confirmation', ...confirmReq }); } catch {}
  }

  const decision = await new Promise((resolve) => {
    let settled = false;
    const signal = opts.signal;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      resolve(val);
    };
    const onAbort = () => finish('aborted');
    if (signal && signal.aborted) { finish('aborted'); return; }
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    Promise.resolve(opts.requestConfirmation(confirmReq, signal))
      .then((d) => finish(d), () => finish('rejected'));
  });

  if (decision === 'aborted') {
    return { ok: false, code: 'USER_STOPPED_DURING_CONFIRMATION' };
  }
  if (decision !== 'approved') {
    return { ok: false, code: 'USER_REJECTED_CONFIRMATION' };
  }

  // 人工拍板获批后再次锁死 hopCount = 0 并落盘
  packet.hopCount = 0;
  packet.dispatchMode = 'human_confirmed';
  if (opts.userDataDir) {
    saveHandoffRecord(opts.userDataDir, packet);
  }
  return { ok: true, code: 'OK', packet };
}

module.exports = {
  HANDOFFS_DIR,
  PACKET_VERSION,
  ALLOWED_TARGET_AGENTS,
  ALLOWED_REPLY_POLICIES,
  MAX_AUTO_HOPS,
  buildHumanHandoffPacket,
  validateAutoRelayHandoff,
  saveHandoffRecord,
  listHandoffRecords,
  dispatchHandoffPacket
};
