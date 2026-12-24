/**
 * src/memory-participant.js — v3.1 多主体交互记忆归属纯函数工具（零 I/O、零定时器）
 *
 * 定位：
 * - 为 expectations / relationalAnchors / schemas / lexicon 提供单一权威的 participant 校验、
 *   Anti-Spoofing 归属派生与旧档只读归一化规则，避免四处漂移。
 * - 复用 src/peer-visitors.js 的 isValidPeerId（含 PEER_ID_RE 与 RESERVED_PEER_IDS 黑名单），
 *   严禁访客借保留身份名伪造归属。
 * - 严格遵守 D-008：本模块生成的内部键（'owner' / 'visitor:<peerId>' / 'shared'）严禁原样进入 Prompt。
 */

'use strict';

const { isValidPeerId } = require('./peer-visitors');

const OWNER_PARTICIPANT = 'owner';
const SHARED_PARTICIPANT = 'shared';
const VISITOR_PREFIX = 'visitor:';
const MAX_PARTICIPANT_NAME_CHARS = 64;

/**
 * v3.1 Batch 3：长期记忆层源监控枚举（严格 subjectAccessible: false，严禁原样暴露进 LLM Prompt）。
 * 含为 v3.x Phase 2/3 预留的 excursion_external。
 */
const EPISTEMIC_ORIGINS = Object.freeze({
  DIRECT_DIALOGUE: 'direct_dialogue',
  VISITOR_REPORT: 'visitor_report',
  SENSORY_VISION: 'sensory_vision',
  SANDBOX_READ: 'sandbox_read',
  DREAM_ARTIFACT: 'dream_artifact',
  EXCURSION_EXTERNAL: 'excursion_external'
});

const ALLOWED_EPISTEMIC_ORIGINS = Object.freeze(Object.values(EPISTEMIC_ORIGINS));
const ALLOWED_EPISTEMIC_ORIGIN_SET = new Set(ALLOWED_EPISTEMIC_ORIGINS);
const UNTRUSTED_MEMORY_ORIGINS = new Set([
  EPISTEMIC_ORIGINS.SANDBOX_READ,
  EPISTEMIC_ORIGINS.DREAM_ARTIFACT,
  EPISTEMIC_ORIGINS.EXCURSION_EXTERNAL
]);

function normalizeEpistemicOrigin(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  return ALLOWED_EPISTEMIC_ORIGIN_SET.has(s) ? s : null;
}

/**
 * 提取合法的 visitor peerId；非 visitor 或 peerId 非法/受保留时返回 null。
 */
function extractVisitorPeerId(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s.startsWith(VISITOR_PREFIX)) return null;
  const peerId = s.slice(VISITOR_PREFIX.length);
  return isValidPeerId(peerId) ? peerId : null;
}

function isVisitorParticipant(raw) {
  return extractVisitorPeerId(raw) !== null;
}

/**
 * 规范化 participant 键：仅允许 'owner'、'visitor:<validPeerId>'，以及可选的 'shared'。
 * 任何非法格式或保留身份名（如 'visitor:owner' / 'visitor:takina'）一律返回 null。
 */
function normalizeParticipantKey(raw, opts = {}) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  if (s === OWNER_PARTICIPANT) return OWNER_PARTICIPANT;
  if (s === SHARED_PARTICIPANT) return opts.allowShared === false ? null : SHARED_PARTICIPANT;
  const peerId = extractVisitorPeerId(s);
  if (peerId) return VISITOR_PREFIX + peerId;
  return null;
}

/**
 * 清洗访客展示名快照（剥离控制符、合并空白、截断 <= 64 字符）。
 */
function sanitizeParticipantName(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length > MAX_PARTICIPANT_NAME_CHARS
    ? cleaned.slice(0, MAX_PARTICIPANT_NAME_CHARS)
    : cleaned;
}

function toMessageArray(contextMessages) {
  if (Array.isArray(contextMessages)) return contextMessages;
  if (contextMessages && typeof contextMessages.values === 'function') {
    return Array.from(contextMessages.values());
  }
  return [];
}

/**
 * 核验指定 peerId 是否真实出现在当前窗口消息上下文中（防随意跨挂未出场访客）。
 */
function hasVisitorInMessages(peerId, contextMessages) {
  if (!isValidPeerId(peerId)) return false;
  const list = toMessageArray(contextMessages);
  for (const m of list) {
    if (m && m.sender && m.sender.kind === 'visitor' && m.sender.peerId === peerId) {
      return true;
    }
  }
  return false;
}

/**
 * 从消息上下文倒序查找指定 peerId 最近的静态展示名快照。
 */
function findVisitorDisplayName(peerId, contextMessages) {
  if (!isValidPeerId(peerId)) return null;
  const list = toMessageArray(contextMessages);
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m && m.sender && m.sender.kind === 'visitor' && m.sender.peerId === peerId) {
      return sanitizeParticipantName(m.sender.displayName || peerId) || peerId;
    }
  }
  return null;
}

/**
 * 单一事实归属派生（Anti-Spoofing）：
 * 1. msg.role === 'user'：强制以 msg.sender 为权威基准，完全忽略模型/调用方手填的 requestedParticipant；
 * 2. msg.role === 'assistant'：
 *    - 先校核显式 requestedParticipant 合法性（拦截保留名与未出场访客）；
 *    - 再优先沿有序消息列表向前反查紧邻最近一条非 synthetic/非 bridge 的真实 user 消息作为权威对话对象
 *      （仅 allowShared && 前序为 owner && requestedParticipant === 'shared' 时放行 'shared'）；
 *    - 仅在前向找不到真实 user 时回退已校验的 requestedParticipant；
 * 3. 无消息或 role === 'unknown'（如 knownIds 回落）：无合法显式声明时安全回落 'owner'。
 */
function deriveParticipantFromMessage(msg, contextMessages, opts = {}) {
  const allowShared = opts.allowShared === true;
  const ordered = toMessageArray(contextMessages);

  if (msg && msg.role === 'user') {
    if (msg.sender && msg.sender.kind === 'visitor') {
      const peerId = typeof msg.sender.peerId === 'string' ? msg.sender.peerId.trim() : '';
      if (!isValidPeerId(peerId)) {
        return { ok: false, error: 'INVALID_VISITOR_PEER_ID', participant: null, participantName: null };
      }
      const name = sanitizeParticipantName(msg.sender.displayName || peerId) || peerId;
      return { ok: true, participant: VISITOR_PREFIX + peerId, participantName: name };
    }
    return { ok: true, participant: OWNER_PARTICIPANT, participantName: null };
  }

  // assistant 或 unknown/无消息场景：先校核显式请求的合法性（拦截非法/保留名/未出场访客）
  let validatedReqKey = null;
  let validatedReqName = null;
  if (opts.requestedParticipant !== undefined && opts.requestedParticipant !== null && opts.requestedParticipant !== '') {
    const key = normalizeParticipantKey(opts.requestedParticipant, { allowShared });
    if (!key) {
      return { ok: false, error: 'INVALID_PARTICIPANT', participant: null, participantName: null };
    }
    const peerId = extractVisitorPeerId(key);
    if (peerId) {
      if (!hasVisitorInMessages(peerId, ordered)) {
        return { ok: false, error: 'UNSEEN_VISITOR_PARTICIPANT', participant: null, participantName: null };
      }
      validatedReqName = findVisitorDisplayName(peerId, ordered)
        || sanitizeParticipantName(opts.requestedParticipantName)
        || peerId;
    }
    validatedReqKey = key;
  }

  // assistant 消息优先沿有序消息上下文向前找紧邻最近一条真实 user 消息作为权威对话对象（Anti-Spoofing：防止冲突 requestedParticipant 绕过）
  if (msg && msg.role === 'assistant' && ordered.length > 0) {
    let anchorIdx = -1;
    if (msg.messageId) {
      anchorIdx = ordered.findIndex((m) => m && m.messageId === msg.messageId);
    }
    const startIdx = anchorIdx >= 0 ? anchorIdx - 1 : ordered.length - 1;
    for (let i = startIdx; i >= 0; i--) {
      const prev = ordered[i];
      if (!prev || prev.role !== 'user' || prev.synthetic === true || prev.bridge === true) continue;
      if (prev.sender && prev.sender.kind === 'visitor') {
        const peerId = typeof prev.sender.peerId === 'string' ? prev.sender.peerId.trim() : '';
        if (!isValidPeerId(peerId)) {
          return { ok: false, error: 'INVALID_VISITOR_PEER_ID', participant: null, participantName: null };
        }
        const name = sanitizeParticipantName(prev.sender.displayName || peerId) || peerId;
        return { ok: true, participant: VISITOR_PREFIX + peerId, participantName: name };
      }
      if (allowShared && validatedReqKey === SHARED_PARTICIPANT) {
        return { ok: true, participant: SHARED_PARTICIPANT, participantName: null };
      }
      return { ok: true, participant: OWNER_PARTICIPANT, participantName: null };
    }
  }

  if (validatedReqKey) {
    return { ok: true, participant: validatedReqKey, participantName: validatedReqName };
  }

  return { ok: true, participant: OWNER_PARTICIPANT, participantName: null };
}

/**
 * 历史无 participant 字段旧档的统一只读归一化规则（严格对齐 PLAN-v3.x §七 拍板口径）：
 * - expectations / relationalAnchors：仅 'owner' | 'visitor:<peerId>'，无字段统一归 'owner'（无 shared 槽位）；
 * - schemas：world_context 归 'shared'，其余三类归 'owner'；
 * - lexicon：coinage / metaphor 归 'shared'，nickname / adopted 归 'owner'。
 */
function legacyParticipantFor(storeKind, item) {
  const allowShared = storeKind === 'schemas' || storeKind === 'lexicon';
  if (item && typeof item === 'object' && typeof item.participant === 'string') {
    const existing = normalizeParticipantKey(item.participant, { allowShared });
    if (existing) return existing;
  }
  if (storeKind === 'schemas') {
    return (item && item.domain === 'world_context') ? SHARED_PARTICIPANT : OWNER_PARTICIPANT;
  }
  if (storeKind === 'lexicon') {
    return (item && (item.kind === 'coinage' || item.kind === 'metaphor'))
      ? SHARED_PARTICIPANT
      : OWNER_PARTICIPANT;
  }
  return OWNER_PARTICIPANT;
}

/**
 * 判定磁盘加载数组是否已含任何合法 participant 元数据（防止热切关闭后重读盘静默截断多主体历史）。
 */
function hasAnyParticipantMetadata(list, opts = {}) {
  if (!Array.isArray(list)) return false;
  for (const item of list) {
    if (item && typeof item === 'object' && typeof item.participant === 'string') {
      if (normalizeParticipantKey(item.participant, opts)) return true;
    }
  }
  return false;
}

/**
 * 确定性派生长期记忆源监控枚举（fail-closed 污点优先级）：
 * dream_artifact / excursion_external > sandbox_read > sensory_vision > visitor_report > direct_dialogue。
 * 对 assistant 轮同时继承紧邻真实 user 轮的渠道污点，防止总结器引证 assistant 回复绕过拦截。
 */
function deriveEpistemicOrigin(msg, contextMessages, opts = {}) {
  const explicitOpt = normalizeEpistemicOrigin(opts && opts.epistemicOrigin);
  const explicitMsg = normalizeEpistemicOrigin(msg && msg.epistemicOrigin);
  // 污点单调上升原则：只允许升危，严禁调用方传入 'direct_dialogue' 洗白 msg.epistemicOrigin 既有污点
  const hasOrigin = (target) => explicitMsg === target || explicitOpt === target;
  if (hasOrigin(EPISTEMIC_ORIGINS.DREAM_ARTIFACT)) {
    return EPISTEMIC_ORIGINS.DREAM_ARTIFACT;
  }
  if (hasOrigin(EPISTEMIC_ORIGINS.EXCURSION_EXTERNAL)) {
    return EPISTEMIC_ORIGINS.EXCURSION_EXTERNAL;
  }
  if (hasOrigin(EPISTEMIC_ORIGINS.SANDBOX_READ) || (msg && msg.hadSandboxRead === true)) {
    return EPISTEMIC_ORIGINS.SANDBOX_READ;
  }
  if (hasOrigin(EPISTEMIC_ORIGINS.SENSORY_VISION) || (msg && msg.hadVision === true)) {
    return EPISTEMIC_ORIGINS.SENSORY_VISION;
  }
  if (msg && msg.sender && msg.sender.kind === 'visitor') {
    return EPISTEMIC_ORIGINS.VISITOR_REPORT;
  }
  const ordered = toMessageArray(contextMessages);
  if (msg && msg.role === 'assistant' && ordered.length > 0) {
    let anchorIdx = -1;
    if (msg.messageId) {
      anchorIdx = ordered.findIndex((m) => m && m.messageId === msg.messageId);
    }
    const startIdx = anchorIdx >= 0 ? anchorIdx - 1 : ordered.length - 1;
    for (let i = startIdx; i >= 0; i--) {
      const prev = ordered[i];
      if (!prev || prev.role !== 'user' || prev.synthetic === true || prev.bridge === true) continue;
      const prevExplicit = normalizeEpistemicOrigin(prev.epistemicOrigin);
      if (prevExplicit === EPISTEMIC_ORIGINS.DREAM_ARTIFACT || prevExplicit === EPISTEMIC_ORIGINS.EXCURSION_EXTERNAL) {
        return prevExplicit;
      }
      if (prev.hadSandboxRead === true || prevExplicit === EPISTEMIC_ORIGINS.SANDBOX_READ) {
        return EPISTEMIC_ORIGINS.SANDBOX_READ;
      }
      if (prev.hadVision === true || prevExplicit === EPISTEMIC_ORIGINS.SENSORY_VISION) {
        return EPISTEMIC_ORIGINS.SENSORY_VISION;
      }
      if (prev.sender && prev.sender.kind === 'visitor') {
        return EPISTEMIC_ORIGINS.VISITOR_REPORT;
      }
      break;
    }
  }
  if (hasOrigin(EPISTEMIC_ORIGINS.VISITOR_REPORT)) {
    return EPISTEMIC_ORIGINS.VISITOR_REPORT;
  }
  return EPISTEMIC_ORIGINS.DIRECT_DIALOGUE;
}

module.exports = {
  OWNER_PARTICIPANT,
  SHARED_PARTICIPANT,
  VISITOR_PREFIX,
  MAX_PARTICIPANT_NAME_CHARS,
  EPISTEMIC_ORIGINS,
  ALLOWED_EPISTEMIC_ORIGINS,
  UNTRUSTED_MEMORY_ORIGINS,
  extractVisitorPeerId,
  isVisitorParticipant,
  normalizeParticipantKey,
  normalizeEpistemicOrigin,
  sanitizeParticipantName,
  hasVisitorInMessages,
  findVisitorDisplayName,
  deriveParticipantFromMessage,
  deriveEpistemicOrigin,
  legacyParticipantFor,
  hasAnyParticipantMetadata
};
