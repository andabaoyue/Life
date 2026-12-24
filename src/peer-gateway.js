/**
 * src/peer-gateway.js — v2.2.3-b 纯本地 HTTP+SSE 他者来信网关与反冒充/防环底座
 *
 * 铁律（详见 PLAN-v2.2.3-interfaces-and-voice.md §2.1 & §2.2）：
 *   1. 硬绑定本地回环地址（127.0.0.1 / ::1 / localhost），拒绝 0.0.0.0 或公网地址；
 *   2. 强认证硬身份信封：彻底忽略请求体里的 peerId / sender / isOwner / role 伪造字段，
 *      只由鉴权结果注入 actorKind='external_agent' 与 event.payload.sender；
 *   3. 第 2 批接线口径：信封声明 source='external-agent'、sourceType='OBSERVATION' 与不可覆盖的
 *      isolation={ skipTurnsInWindow: false, skipAllostasis: true }（进 100 轮但跳过单轨节奏先验）；
 *   4. 提供 assertVisitorNotUserEvidence() 防访客发言充当 owner USER 证据；
 *   5. FIFO 单飞串行队列 + 同 peerId 频率冷却与 hopCount 防互回死循环。
 */
const http = require('http');
const {
  computeFamiliarity,
  hasPeerCapability,
  formatVisitorTransientContext
} = require('./peer-visitors');

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const DEFAULT_MAX_BODY_BYTES = 16 * 1024;
const DEFAULT_MAX_TEXT_LEN = 2000;
const DEFAULT_MAX_HOPS = 2;

// 版本协商（Life-Peer 轻量 REST+SSE 协议；采用 A2A supportedInterfaces 结构但不虚标 a2aVersion）
const DEFAULT_PROTOCOL_VERSION = '1.0';
const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(['1.0']);
const SUPPORTED_MCP_VERSIONS = Object.freeze(['2024-11-05', '2025-06-18', '2025-11-25', '2026-07-28']);

// 结构化信封分类、所需能力门禁与分层归档推导
const VALID_MESSAGE_KINDS = new Set(['message', 'observation', 'event', 'receipt']);
const KIND_REQUIRED_CAPABILITY = Object.freeze({
  message: 'peer.message.send',
  observation: 'peer.observation.push',
  event: 'peer.event.emit',
  receipt: 'peer.event.emit'
});

const MAX_DATA_DEPTH = 6;
const UNSAFE_DATA_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const IDEMPOTENCY_KEY_RE = /^[\x21-\x7E]{1,128}$/;

function isLoopbackBindHost(host) {
  if (typeof host !== 'string') return false;
  return ALLOWED_LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

/**
 * 校验并深拷贝结构化 data 载荷：
 *   1. 必须是纯 JSON 对象（非 null/数组/原始值）；
 *   2. 递归拒绝 __proto__ / constructor / prototype 原型污染键；
 *   3. 严格限制最大嵌套深度 <= maxDepth（默认 6 层）。
 */
function validateStructuredData(data, maxDepth = MAX_DATA_DEPTH) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, errorType: 'INVALID_DATA', error: 'data 必须是纯 JSON 对象' };
  }

  function walk(node, depth) {
    if (depth > maxDepth) {
      return { ok: false, errorType: 'DATA_TOO_DEEP', error: `data 嵌套深度不得超过 ${maxDepth} 层` };
    }
    if (Array.isArray(node)) {
      const arr = [];
      for (let i = 0; i < node.length; i++) {
        const el = node[i];
        if (el !== null && typeof el === 'object') {
          const r = walk(el, depth + 1);
          if (!r.ok) return r;
          arr.push(r.value);
        } else {
          if (typeof el === 'number' && !Number.isFinite(el)) {
            return { ok: false, errorType: 'INVALID_DATA', error: 'data 数值必须有限' };
          }
          arr.push(el);
        }
      }
      return { ok: true, value: arr };
    }

    const keys = Object.getOwnPropertyNames(node);
    const out = {};
    for (const k of keys) {
      if (UNSAFE_DATA_KEYS.has(k)) {
        return { ok: false, errorType: 'UNSAFE_DATA_KEY', error: `禁止危险属性键: ${k}` };
      }
      const val = node[k];
      if (val === undefined || typeof val === 'function' || typeof val === 'symbol') continue;
      if (val !== null && typeof val === 'object') {
        const r = walk(val, depth + 1);
        if (!r.ok) return r;
        out[k] = r.value;
      } else {
        if (typeof val === 'number' && !Number.isFinite(val)) {
          return { ok: false, errorType: 'INVALID_DATA', error: 'data 数值必须有限' };
        }
        out[k] = val;
      }
    }
    return { ok: true, value: out };
  }

  return walk(data, 1);
}

/**
 * recordType / sourceType 分层推导（严守 experience-schema.js:458-468 闭集）。
 * 🔴 绝不可将 sourceType 推导为 'EVENT'（SOURCE_TYPE_ROLE_COMPATIBILITY 无该键会变 fail-open）。
 */
function deriveRecordAndSourceType(kind) {
  const k = typeof kind === 'string' && VALID_MESSAGE_KINDS.has(kind.trim()) ? kind.trim() : 'message';
  const recordType = k === 'observation' ? 'observation' : 'event';
  const sourceType = (k === 'observation' || k === 'receipt') ? 'PROGRAM_OBSERVATION' : 'OBSERVATION';
  return { kind: k, recordType, sourceType };
}

/**
 * 内存有界幂等缓存（按 peerId + ':' + idempotencyKey 隔离命名空间，防跨访客泄漏）。
 * 只缓存成功的 200 结果；维护在飞状态（inFlight）拦截并发重试穿透。
 */
function createIdempotencyCache(opts = {}) {
  const maxEntries = Number.isInteger(opts.maxEntries) && opts.maxEntries > 0 ? opts.maxEntries : 500;
  const ttlMs = Number.isFinite(Number(opts.ttlMs)) && Number(opts.ttlMs) > 0
    ? Number(opts.ttlMs) : (24 * 60 * 60 * 1000);
  const nowFn = typeof opts.nowFn === 'function' ? opts.nowFn : (() => Date.now());

  const entries = new Map();
  const inFlight = new Set();

  function makeCompositeKey(peerId, key) {
    return `${String(peerId || '')}:${String(key || '')}`;
  }

  function pruneExpired(now) {
    for (const [k, v] of entries.entries()) {
      if (now - v.createdAt >= ttlMs) {
        entries.delete(k);
      }
    }
  }

  function checkAndStart(peerId, key) {
    const ck = makeCompositeKey(peerId, key);
    const now = nowFn();
    pruneExpired(now);
    const hit = entries.get(ck);
    if (hit) {
      return { status: 'hit', value: hit.value };
    }
    if (inFlight.has(ck)) {
      return { status: 'in_flight' };
    }
    inFlight.add(ck);
    return { status: 'miss', compositeKey: ck };
  }

  function complete(compositeKey, value) {
    inFlight.delete(compositeKey);
    const now = nowFn();
    pruneExpired(now);
    if (entries.size >= maxEntries && !entries.has(compositeKey)) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    entries.set(compositeKey, { value, createdAt: now });
  }

  function abort(compositeKey) {
    inFlight.delete(compositeKey);
  }

  return {
    checkAndStart,
    complete,
    abort,
    size: () => entries.size
  };
}

/**
 * 构造主进程权威身份信封（不信任请求体自报家门）。
 * 🔴 payload.data 绝不拼入 text 或 transientContext，保持自然语言与结构化事实锚点分离。
 */
function buildPeerEnvelope(peer, text, meta = {}) {
  const safePeer = peer && typeof peer === 'object' ? peer : {};
  const peerId = String(safePeer.peerId || 'unknown');
  const displayName = String(safePeer.displayName || peerId);
  const actorKind = typeof safePeer.actorKind === 'string' && safePeer.actorKind.trim()
    ? safePeer.actorKind.trim() : 'external_agent';
  const interactionCount = Number.isInteger(safePeer.interactionCount) && safePeer.interactionCount > 0
    ? safePeer.interactionCount : 0;
  const familiarity = computeFamiliarity(interactionCount);
  const hopCount = Number.isInteger(meta.hopCount) && meta.hopCount >= 0 ? meta.hopCount : 0;
  const receivedAt = Number.isFinite(Number(meta.receivedAt)) ? Number(meta.receivedAt) : Date.now();
  const { kind, recordType, sourceType } = deriveRecordAndSourceType(meta.kind);

  const payload = {
    kind,
    provenance: Object.freeze({
      verified: false,
      trustTier: 'external_untrusted'
    }),
    sender: {
      kind: 'visitor',
      actorKind,
      peerId,
      displayName,
      familiarity
    }
  };
  if (meta.data !== undefined && meta.data !== null) {
    payload.data = meta.data;
  }

  return {
    actorKind,
    kind,
    recordType,
    source: 'external-agent',
    sourceType,
    text: String(text || ''),
    hopCount,
    receivedAt,
    transientContext: formatVisitorTransientContext({
      peerId,
      displayName,
      actorKind,
      roleHint: safePeer.roleHint || '',
      interactionCount,
      lastSeenWindow: safePeer.lastSeenWindow || null,
      lastSeenAt: safePeer.lastSeenAt || null
    }, { now: receivedAt }),
    payload,
    // v2.2.3-b 第 2 批：访客消息正常进入 100 轮（skipTurnsInWindow=false）；
    // skipAllostasis=true 收窄为「仅跳过单轨 allostasisPrior（lastUserTurnAt/recentGapsMs）」，
    // 精力与当下生理状态调节（updateOnInteractionTurn）由 brain.js 照常放行。
    isolation: Object.freeze({
      skipTurnsInWindow: false,
      skipAllostasis: true
    })
  };
}

/**
 * 防访客言论充当 owner USER 证据（供 experience-schema checkMessageReference 复用）。
 */
function assertVisitorNotUserEvidence(message, sourceType) {
  const cleanType = typeof sourceType === 'string' ? sourceType.trim().toUpperCase() : '';
  const senderKind = (message && message.sender && message.sender.kind)
    || (message && message.payload && message.payload.sender && message.payload.sender.kind)
    || null;
  if (senderKind === 'visitor' && cleanType === 'USER') {
    return { ok: false, reason: 'VISITOR_MSG_NOT_USER_EVIDENCE' };
  }
  return { ok: true };
}

/**
 * FIFO 单飞串行队列：同一时刻至多 1 个入站对话任务运行，防并发写坏记忆/状态。
 */
function createSerialQueue(opts = {}) {
  const maxQueueSize = Number.isInteger(opts.maxQueueSize) && opts.maxQueueSize >= 0 ? opts.maxQueueSize : 8;
  const pending = [];
  let running = false;

  function pump() {
    if (running || pending.length === 0) return;
    running = true;
    const item = pending.shift();
    Promise.resolve()
      .then(() => item.fn())
      .then((res) => {
        running = false;
        item.resolve(res);
        pump();
      })
      .catch((err) => {
        running = false;
        item.reject(err);
        pump();
      });
  }

  function enqueue(fn) {
    if (running && pending.length >= maxQueueSize) {
      const err = new Error('QUEUE_FULL');
      err.code = 'QUEUE_FULL';
      return Promise.reject(err);
    }
    return new Promise((resolve, reject) => {
      pending.push({ fn, resolve, reject });
      pump();
    });
  }

  return {
    enqueue,
    getState: () => ({ running, pending: pending.length, maxQueueSize })
  };
}

/**
 * 防多 Agent 互回死循环与高频刷屏熔断器。
 */
function createPeerRateLimiter(opts = {}) {
  const minIntervalMs = Number.isFinite(Number(opts.minIntervalMs)) && Number(opts.minIntervalMs) >= 0
    ? Number(opts.minIntervalMs) : 3000;
  const windowMs = Number.isFinite(Number(opts.windowMs)) && Number(opts.windowMs) > 0
    ? Number(opts.windowMs) : 60000;
  const maxPerWindow = Number.isInteger(opts.maxPerWindow) && opts.maxPerWindow > 0
    ? opts.maxPerWindow : 10;
  const maxHops = Number.isInteger(opts.maxHops) && opts.maxHops >= 1
    ? opts.maxHops : DEFAULT_MAX_HOPS;
  const nowFn = typeof opts.nowFn === 'function' ? opts.nowFn : (() => Date.now());

  const history = new Map();

  function checkAndRecord(peerId, meta = {}) {
    const hopCount = Number.isInteger(meta.hopCount) && meta.hopCount >= 0 ? meta.hopCount : 0;
    if (hopCount >= maxHops) {
      return { ok: false, reason: 'LOOP_DETECTED', hopCount, maxHops };
    }

    const now = nowFn();
    const id = String(peerId || '');
    const list = (history.get(id) || []).filter((t) => now - t < windowMs);
    const lastAt = list.length > 0 ? list[list.length - 1] : 0;

    if (lastAt > 0 && minIntervalMs > 0 && (now - lastAt) < minIntervalMs) {
      history.set(id, list);
      return { ok: false, reason: 'RATE_LIMITED', retryAfterMs: minIntervalMs - (now - lastAt) };
    }
    if (list.length >= maxPerWindow) {
      const retryAfterMs = Math.max(100, windowMs - (now - list[0]));
      history.set(id, list);
      return { ok: false, reason: 'RATE_LIMITED', retryAfterMs };
    }

    list.push(now);
    history.set(id, list);
    return { ok: true };
  }

  return { checkAndRecord };
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function extractBearerToken(req) {
  const raw = req && req.headers ? req.headers.authorization : '';
  if (typeof raw !== 'string') return '';
  const m = raw.match(/^\s*Bearer\s+(\S+)\s*$/i);
  return m ? m[1] : '';
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const finish = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const contentLen = Number(req && req.headers ? req.headers['content-length'] : NaN);
    if (Number.isFinite(contentLen) && contentLen > maxBytes) {
      finish({ ok: false, status: 413, errorType: 'PAYLOAD_TOO_LARGE' });
      try { req.resume(); } catch {}
      return;
    }

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        chunks.length = 0;
        finish({ ok: false, status: 413, errorType: 'PAYLOAD_TOO_LARGE' });
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      const rawText = Buffer.concat(chunks).toString('utf8').trim();
      if (!rawText) {
        finish({ ok: false, status: 400, errorType: 'EMPTY_BODY' });
        return;
      }
      try {
        const parsed = JSON.parse(rawText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finish({ ok: false, status: 400, errorType: 'INVALID_JSON' });
          return;
        }
        finish({ ok: true, data: parsed });
      } catch {
        finish({ ok: false, status: 400, errorType: 'INVALID_JSON' });
      }
    });

    req.on('error', () => {
      finish({ ok: false, status: 400, errorType: 'REQUEST_ERROR' });
    });
  });
}

function writeSseEvent(res, eventName, payload) {
  if (!res || res.writableEnded) return;
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function createPeerGateway(opts = {}) {
  const host = typeof opts.host === 'string' ? opts.host.trim() : '127.0.0.1';
  if (!isLoopbackBindHost(host)) {
    throw new Error('NON_LOOPBACK_HOST_REFUSED');
  }
  const port = Number.isInteger(opts.port) && opts.port >= 0 ? opts.port : 0;
  const visitorStore = opts.visitorStore;
  if (!visitorStore || typeof visitorStore.verifyPeerToken !== 'function') {
    throw new Error('PEER_GATEWAY_REQUIRES_VISITOR_STORE');
  }
  const onMessage = typeof opts.onMessage === 'function'
    ? opts.onMessage
    : (async (envelope) => ({ ok: true, reply: `[echo:${envelope.payload.sender.peerId}] ${envelope.text}` }));
  const getWindowNo = typeof opts.getWindowNo === 'function' ? opts.getWindowNo : (() => null);
  const maxBodyBytes = Number.isInteger(opts.maxBodyBytes) && opts.maxBodyBytes > 0
    ? opts.maxBodyBytes : DEFAULT_MAX_BODY_BYTES;
  const maxTextLen = Number.isInteger(opts.maxTextLen) && opts.maxTextLen > 0
    ? opts.maxTextLen : DEFAULT_MAX_TEXT_LEN;

  const serialQueue = opts.serialQueue || createSerialQueue({ maxQueueSize: opts.maxQueueSize });
  const rateLimiter = opts.rateLimiter || createPeerRateLimiter({
    minIntervalMs: opts.minIntervalMs,
    windowMs: opts.windowMs,
    maxPerWindow: opts.maxPerWindow,
    maxHops: opts.maxHops,
    nowFn: opts.nowFn
  });
  const idempotencyCache = opts.idempotencyCache || createIdempotencyCache({
    maxEntries: opts.idempotencyMaxEntries,
    ttlMs: opts.idempotencyTtlMs,
    nowFn: opts.nowFn
  });

  const server = http.createServer(async (req, res) => {
    let urlPath = '/';
    try {
      urlPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    } catch {
      sendJson(res, 400, { ok: false, errorType: 'BAD_URL' });
      return;
    }

    if (urlPath === '/.well-known/agent-card.json') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, errorType: 'METHOD_NOT_ALLOWED' });
        return;
      }
      sendJson(res, 200, {
        name: 'Chulan',
        protocol: 'life-peer-v1',
        protocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
        mcpProtocolVersionsSupported: [...SUPPORTED_MCP_VERSIONS],
        auth: 'bearer',
        capabilities: ['message', 'observation', 'event', 'receipt', 'sse', 'status'],
        endpoints: {
          status: '/v1/status',
          message: '/v1/peers/message'
        },
        supportedInterfaces: [{
          protocol: 'life-peer',
          version: DEFAULT_PROTOCOL_VERSION,
          transport: 'http+sse',
          supportsStructuredData: true,
          endpoints: {
            status: '/v1/status',
            message: '/v1/peers/message'
          }
        }]
      });
      return;
    }

    if (urlPath !== '/v1/status' && urlPath !== '/v1/peers/message') {
      sendJson(res, 404, { ok: false, errorType: 'NOT_FOUND' });
      return;
    }

    // 统一强认证（不信请求体，先验 Bearer Token）
    const token = extractBearerToken(req);
    const authRes = visitorStore.verifyPeerToken(token);
    if (!authRes || !authRes.ok || !authRes.peer) {
      sendJson(res, 401, { ok: false, errorType: 'UNAUTHORIZED', reason: (authRes && authRes.reason) || 'UNAUTHORIZED' });
      return;
    }
    const authPeer = authRes.peer;
    const authCaps = Array.isArray(authPeer.capabilities) ? [...authPeer.capabilities] : [];

    if (urlPath === '/v1/status') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, errorType: 'METHOD_NOT_ALLOWED' });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        status: 'ready',
        protocolVersion: DEFAULT_PROTOCOL_VERSION,
        peerId: authPeer.peerId,
        displayName: authPeer.displayName,
        actorKind: authPeer.actorKind,
        familiarity: authPeer.familiarity,
        capabilities: authCaps,
        peer: {
          peerId: authPeer.peerId,
          displayName: authPeer.displayName,
          actorKind: authPeer.actorKind,
          familiarity: authPeer.familiarity,
          interactionCount: authPeer.interactionCount,
          capabilities: authCaps
        },
        queue: hasPeerCapability(authPeer, 'peer.status.read') ? serialQueue.getState() : null
      });
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, errorType: 'METHOD_NOT_ALLOWED' });
      return;
    }

    // 版本协商（Life-Peer-Version，缺省 1.0；不支持回 426 + supportedVersions）
    const rawVerHeader = req.headers && req.headers['life-peer-version'];
    const reqVersion = typeof rawVerHeader === 'string' && rawVerHeader.trim()
      ? rawVerHeader.trim() : DEFAULT_PROTOCOL_VERSION;
    if (!SUPPORTED_PROTOCOL_VERSIONS.includes(reqVersion)) {
      sendJson(res, 426, {
        ok: false,
        errorType: 'VERSION_NOT_SUPPORTED',
        requestedVersion: reqVersion,
        supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS]
      });
      return;
    }

    const bodyRes = await readJsonBody(req, maxBodyBytes);
    if (!bodyRes.ok) {
      const extra = bodyRes.status === 413 ? { Connection: 'close' } : {};
      sendJson(res, bodyRes.status, { ok: false, errorType: bodyRes.errorType }, extra);
      return;
    }

    const rawBody = bodyRes.data;
    const rawKind = rawBody.kind === undefined ? 'message' : (typeof rawBody.kind === 'string' ? rawBody.kind.trim() : '');
    if (!VALID_MESSAGE_KINDS.has(rawKind)) {
      sendJson(res, 400, { ok: false, errorType: 'INVALID_KIND', supportedKinds: [...VALID_MESSAGE_KINDS] });
      return;
    }

    // 🔴 能力门禁 fail-closed：权限判定永远只看 capabilities，绝不看 actorKind
    const requiredCapability = KIND_REQUIRED_CAPABILITY[rawKind];
    if (!hasPeerCapability(authPeer, requiredCapability)) {
      sendJson(res, 403, {
        ok: false,
        errorType: 'CAPABILITY_DENIED',
        requiredCapability
      });
      return;
    }

    const text = typeof rawBody.text === 'string' ? rawBody.text.trim() : '';
    if (text.length > maxTextLen) {
      sendJson(res, 400, { ok: false, errorType: 'TEXT_TOO_LONG', maxTextLen });
      return;
    }
    if (rawKind === 'message' && !text) {
      sendJson(res, 400, { ok: false, errorType: 'MISSING_TEXT', maxTextLen });
      return;
    }

    let cleanData;
    if (rawBody.data !== undefined) {
      const dataCheck = validateStructuredData(rawBody.data, MAX_DATA_DEPTH);
      if (!dataCheck.ok) {
        sendJson(res, 400, { ok: false, errorType: dataCheck.errorType, error: dataCheck.error });
        return;
      }
      cleanData = dataCheck.value;
    } else if (rawKind !== 'message' && !text) {
      sendJson(res, 400, { ok: false, errorType: 'MISSING_PAYLOAD' });
      return;
    }

    const rawHeaderIdem = req.headers && req.headers['idempotency-key'];
    const rawBodyIdem = rawBody.idempotencyKey;
    const hasIdemInput = (typeof rawHeaderIdem === 'string' && rawHeaderIdem.trim().length > 0)
      || (rawBodyIdem !== undefined);
    let idemKey = '';
    if (hasIdemInput) {
      const candidate = typeof rawHeaderIdem === 'string' && rawHeaderIdem.trim()
        ? rawHeaderIdem.trim()
        : (typeof rawBodyIdem === 'string' ? rawBodyIdem.trim() : '');
      if (!candidate || !IDEMPOTENCY_KEY_RE.test(candidate)) {
        sendJson(res, 400, { ok: false, errorType: 'INVALID_IDEMPOTENCY_KEY' });
        return;
      }
      idemKey = candidate;
    }

    const wantSse = typeof req.headers.accept === 'string' && req.headers.accept.toLowerCase().includes('text/event-stream');

    // 幂等检查放在限流与排队之前，并严格按 peerId 隔离命名空间
    let idemSlotKey = null;
    if (idemKey) {
      const slot = idempotencyCache.checkAndStart(authPeer.peerId, idemKey);
      if (slot.status === 'hit') {
        if (wantSse) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-store',
            'X-Content-Type-Options': 'nosniff',
            'Idempotency-Replayed': 'true'
          });
          writeSseEvent(res, 'done', slot.value);
          res.end();
          return;
        }
        sendJson(res, 200, slot.value, { 'Idempotency-Replayed': 'true' });
        return;
      }
      if (slot.status === 'in_flight') {
        sendJson(res, 409, { ok: false, errorType: 'IDEMPOTENCY_IN_FLIGHT' });
        return;
      }
      idemSlotKey = slot.compositeKey;
    }

    const hopCount = Number.isInteger(rawBody.hopCount) && rawBody.hopCount >= 0 ? rawBody.hopCount : 0;
    const rateRes = rateLimiter.checkAndRecord(authPeer.peerId, { hopCount });
    if (!rateRes.ok) {
      if (idemSlotKey) idempotencyCache.abort(idemSlotKey);
      const headers = rateRes.retryAfterMs
        ? { 'Retry-After': String(Math.max(1, Math.ceil(rateRes.retryAfterMs / 1000))) }
        : {};
      sendJson(res, 429, {
        ok: false,
        errorType: rateRes.reason,
        retryAfterMs: rateRes.retryAfterMs || null
      }, headers);
      return;
    }

    // 读取最新的访客档案（不含伪造字段，仅取验证通过的 peerId）
    const latestPeer = visitorStore.getPeer(authPeer.peerId) || authPeer;
    const envelope = buildPeerEnvelope(latestPeer, text, {
      hopCount,
      kind: rawKind,
      data: cleanData
    });

    let sseStarted = false;
    const ctrl = new AbortController();
    // P3-01: Node 16+ 读完 POST body 后 req 已触发 close，必须监听响应流 res 的 close 才能捕获客户端中途断连
    const onClientAbort = () => {
      if (!res.writableEnded) {
        try { ctrl.abort(); } catch {}
      }
    };
    if (res.destroyed && !res.writableEnded) {
      onClientAbort();
    } else {
      res.once('close', onClientAbort);
    }

    try {
      const result = await serialQueue.enqueue(async () => {
        if (wantSse && !sseStarted && !res.writableEnded) {
          sseStarted = true;
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-store',
            'Connection': 'keep-alive',
            'X-Content-Type-Options': 'nosniff'
          });
          writeSseEvent(res, 'accepted', {
            peerId: authPeer.peerId,
            displayName: authPeer.displayName,
            familiarity: envelope.payload.sender.familiarity
          });
        }

        const out = await onMessage(envelope, {
          signal: ctrl.signal,
          emitDelta: (delta) => {
            if (wantSse && sseStarted && typeof delta === 'string') {
              writeSseEvent(res, 'delta', { delta });
            }
          }
        });
        return out || { ok: true, reply: '' };
      });

      // P3-02: 仅 onMessage 成功返回（ok !== false）时才记来访次数与写入 24h 幂等缓存，避免非抛错失败毒化幂等键
      const isOk = Boolean(result && result.ok !== false);
      let updatedPeer = latestPeer;
      if (isOk) {
        const visitRes = visitorStore.recordVisit(authPeer.peerId, {
          now: Date.now(),
          windowNo: getWindowNo()
        });
        if (visitRes && visitRes.ok) updatedPeer = visitRes.peer;
      }
      const isSlept = Boolean(result && result.slept === true);
      const responsePayload = isSlept
        ? {
            ok: isOk,
            slept: true,
            deferred: result.deferred !== false,
            status: result.status || 'sleeping_bedside',
            reply: '',
            messageId: result.messageId || null,
            peer: {
              peerId: updatedPeer.peerId,
              displayName: updatedPeer.displayName,
              familiarity: updatedPeer.familiarity,
              interactionCount: updatedPeer.interactionCount
            }
          }
        : {
            ok: isOk,
            reply: typeof result.reply === 'string' ? result.reply : '',
            peer: {
              peerId: updatedPeer.peerId,
              displayName: updatedPeer.displayName,
              familiarity: updatedPeer.familiarity,
              interactionCount: updatedPeer.interactionCount
            }
          };

      if (idemSlotKey) {
        if (isOk) {
          idempotencyCache.complete(idemSlotKey, responsePayload);
        } else {
          idempotencyCache.abort(idemSlotKey);
        }
      }

      if (wantSse) {
        if (!sseStarted && !res.writableEnded) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-store',
            'X-Content-Type-Options': 'nosniff'
          });
        }
        writeSseEvent(res, 'done', responsePayload);
        res.end();
        return;
      }

      sendJson(res, 200, responsePayload);
    } catch (err) {
      if (idemSlotKey) idempotencyCache.abort(idemSlotKey);
      const isQueueFull = err && err.code === 'QUEUE_FULL';
      if (wantSse && sseStarted) {
        writeSseEvent(res, 'error', { errorType: isQueueFull ? 'QUEUE_FULL' : 'GATEWAY_ERROR' });
        res.end();
        return;
      }
      sendJson(res, isQueueFull ? 429 : 500, {
        ok: false,
        errorType: isQueueFull ? 'QUEUE_FULL' : 'GATEWAY_ERROR'
      });
    } finally {
      if (typeof res.removeListener === 'function') {
        res.removeListener('close', onClientAbort);
      }
    }
  });

  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        const addr = server.address();
        resolve({
          host,
          port: addr && typeof addr === 'object' ? addr.port : port,
          url: `http://${host.includes(':') ? '[' + host + ']' : host}:${addr && typeof addr === 'object' ? addr.port : port}`
        });
      });
    });
  }

  function stop() {
    return new Promise((resolve) => {
      try {
        server.close(() => resolve(true));
      } catch {
        resolve(true);
      }
    });
  }

  return {
    server,
    start,
    stop,
    getQueueState: () => serialQueue.getState()
  };
}

module.exports = {
  ALLOWED_LOOPBACK_HOSTS,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_MAX_TEXT_LEN,
  DEFAULT_MAX_HOPS,
  DEFAULT_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  SUPPORTED_MCP_VERSIONS,
  VALID_MESSAGE_KINDS,
  KIND_REQUIRED_CAPABILITY,
  MAX_DATA_DEPTH,
  isLoopbackBindHost,
  validateStructuredData,
  deriveRecordAndSourceType,
  createIdempotencyCache,
  buildPeerEnvelope,
  assertVisitorNotUserEvidence,
  createSerialQueue,
  createPeerRateLimiter,
  createPeerGateway
};
