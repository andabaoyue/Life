/**
 * src/mcp-client.js — v3.x Phase 2C 零外部依赖受控 MCP Client
 *
 * 定位：仅按静态宿主配置（config.mcpServers）连接用户显式授权的本地 MCP Server，
 * 支持 stdio JSON-RPC 2.0 子进程与本机回环 loopback-http 两种传输。
 *
 * 安全红线：
 *   1. shell: false，绝不展开 ...process.env，envWhitelist 硬过滤敏感密钥名；
 *   2. loopback-http 严格仅允许 http://127.0.0.1 / localhost / [::1] 且禁 URL 凭据（防 SSRF）；
 *   3. Tool Poisoning 防御：仅暴露 allowedTools 白名单，description 剥控制符/脱敏/<=200 字，
 *      inputSchema 拒原型污染键；
 *   4. 所有结果统一包装为「第三方未核验转述信封」，带 untrustedObservation + excursion_external；
 *   5. 严守 D-001：零 setInterval；单次请求 setTimeout 必在 finally clearTimeout 且 unref()。
 */

'use strict';

const { spawn } = require('child_process');
const { redactSecrets } = require('./redact');

const MCP_SERVER_ID_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,15}$/;
const MCP_TOOL_ALIAS_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,19}$/;
const CONFIG_CAP_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*){0,2}$/;
const ENV_KEY_RE = /^[A-Z0-9_]{1,64}$/i;

const MAX_MCP_SERVERS = 8;
const MAX_ALLOWED_TOOLS_PER_SERVER = 32;
const MAX_STDIO_LINE_BYTES = 512 * 1024;
const MAX_HTTP_RESPONSE_BYTES = 512 * 1024;
const MAX_STDERR_CHARS = 2048;
const MAX_TOOL_DESC_CHARS = 200;
const DEFAULT_MAX_RESPONSE_CHARS = 4000;
const MIN_RESPONSE_CHARS = 256;
const MAX_RESPONSE_CHARS = 8000;
const DEFAULT_TIMEOUT_MS = 15000;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 60000;

const SUPPORTED_MCP_VERSIONS = Object.freeze(['2024-11-05', '2025-06-18', '2025-11-25', '2026-07-28']);
const CLIENT_INFO = Object.freeze({ name: 'life-chulan-mcp-client', version: '0.1.0' });
const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const DANGEROUS_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const SENSITIVE_ENV_EXACT = new Set([
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'LIFE_PEER_TOKEN'
]);
const SENSITIVE_ENV_SUFFIX_RE = /(API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY)$/i;

const MINIMAL_WINDOWS_ENV_KEYS = ['SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'PATH', 'Path'];
const MINIMAL_POSIX_ENV_KEYS = ['PATH', 'HOME', 'TMPDIR'];

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function hasControlChars(s) {
  return /[\x00-\x1f\x7f]/.test(String(s || ''));
}

function stripControlChars(s) {
  return String(s == null ? '' : s).replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function clampInt(val, fallback, min, max) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  const n = Math.floor(val);
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function hasDangerousProtoKey(val, seen = new WeakSet()) {
  if (!val || typeof val !== 'object') return false;
  if (seen.has(val)) return false;
  seen.add(val);
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      if (hasDangerousProtoKey(val[i], seen)) return true;
    }
    return false;
  }
  if (Object.prototype.hasOwnProperty.call(val, '__proto__')) return true;
  for (const k of Object.keys(val)) {
    if (DANGEROUS_PROTO_KEYS.has(k)) return true;
    if (hasDangerousProtoKey(val[k], seen)) return true;
  }
  return false;
}

function isSensitiveEnvKey(name) {
  const s = String(name || '').trim();
  if (!s) return true;
  if (SENSITIVE_ENV_EXACT.has(s.toUpperCase())) return true;
  if (SENSITIVE_ENV_SUFFIX_RE.test(s)) return true;
  return false;
}

/**
 * 校验本机回环 loopback-http MCP 端点（与 peer-mcp-server.js 同标准，防 SSRF）。
 */
function validateLoopbackMcpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, code: 'INVALID_MCP_URL' };
  }
  let u;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    return { ok: false, code: 'INVALID_MCP_URL' };
  }
  if (u.protocol !== 'http:') {
    return { ok: false, code: 'NON_HTTP_MCP_URL' };
  }
  if (u.username || u.password) {
    return { ok: false, code: 'CREDENTIALS_IN_URL' };
  }
  const host = String(u.hostname || '').toLowerCase();
  if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {
    return { ok: false, code: 'NON_LOOPBACK_MCP_URL' };
  }
  return { ok: true, url: u.href, origin: u.origin };
}

/**
 * 构造最小子进程环境变量（绝不展开 ...process.env，硬过滤敏感密钥环境变量名）。
 */
function buildMinimalChildEnv(envWhitelist = [], sourceEnv = process.env) {
  const out = {};
  const src = sourceEnv && typeof sourceEnv === 'object' ? sourceEnv : {};
  const baseKeys = process.platform === 'win32' ? MINIMAL_WINDOWS_ENV_KEYS : MINIMAL_POSIX_ENV_KEYS;
  for (const k of baseKeys) {
    if (typeof src[k] === 'string') out[k] = src[k];
  }
  if (Array.isArray(envWhitelist)) {
    for (const rawKey of envWhitelist) {
      if (typeof rawKey !== 'string') continue;
      const k = rawKey.trim();
      if (!ENV_KEY_RE.test(k)) continue;
      if (isSensitiveEnvKey(k)) continue;
      if (typeof src[k] === 'string') out[k] = src[k];
    }
  }
  return out;
}

/**
 * 纯词法清洗 config.mcpServers（零 I/O、零原型污染、默认关闭且缺省 riskTier 落 mutating）。
 */
function sanitizeMcpServers(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  const entries = Object.entries(raw);
  let count = 0;

  for (const [rawId, item] of entries) {
    if (count >= MAX_MCP_SERVERS) break;
    if (typeof rawId !== 'string' || DANGEROUS_PROTO_KEYS.has(rawId) || !MCP_SERVER_ID_RE.test(rawId)) continue;
    if (!isPlainObject(item)) continue;

    const transport = item.transport === 'stdio' || item.transport === 'loopback-http' ? item.transport : null;
    if (!transport) continue;

    // 清洗 allowedTools（非空，上限 32，按 alias 去重，且 mcp.<serverId>.<alias> 必过 config.js:276 正则）
    if (!Array.isArray(item.allowedTools) || item.allowedTools.length === 0) continue;
    const seenAlias = new Set();
    const cleanedTools = [];
    for (const t of item.allowedTools) {
      if (cleanedTools.length >= MAX_ALLOWED_TOOLS_PER_SERVER) break;
      let alias = '';
      let remoteName = '';
      if (typeof t === 'string') {
        alias = t.trim();
        remoteName = alias;
      } else if (isPlainObject(t)) {
        alias = typeof t.alias === 'string' ? t.alias.trim() : '';
        remoteName = typeof t.remoteName === 'string' ? t.remoteName.trim() : alias;
      } else {
        continue;
      }
      if (!MCP_TOOL_ALIAS_RE.test(alias)) continue;
      if (!remoteName || remoteName.length > 64 || hasControlChars(remoteName)) continue;
      const capName = `mcp.${rawId}.${alias}`;
      if (capName.length > 41 || !CONFIG_CAP_KEY_RE.test(capName)) continue;
      if (seenAlias.has(alias)) continue;
      seenAlias.add(alias);
      cleanedTools.push({ alias, remoteName });
    }
    if (cleanedTools.length === 0) continue;

    const base = {
      serverId: rawId,
      enabled: item.enabled === true,
      transport,
      riskTier: item.riskTier === 'readonly' ? 'readonly' : 'mutating',
      maxResponseChars: clampInt(item.maxResponseChars, DEFAULT_MAX_RESPONSE_CHARS, MIN_RESPONSE_CHARS, MAX_RESPONSE_CHARS),
      timeoutMs: clampInt(item.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
      allowedTools: cleanedTools
    };

    if (transport === 'stdio') {
      if (typeof item.command !== 'string') continue;
      const command = item.command.trim();
      if (!command || command.length > 512 || hasControlChars(command)) continue;
      const args = [];
      if (Array.isArray(item.args)) {
        for (const a of item.args) {
          if (args.length >= 32) break;
          if (typeof a !== 'string' || a.length > 1024 || a.includes('\x00')) continue;
          args.push(a);
        }
      }
      const envWhitelist = [];
      const seenEnv = new Set();
      if (Array.isArray(item.envWhitelist)) {
        for (const ek of item.envWhitelist) {
          if (envWhitelist.length >= 16) break;
          if (typeof ek !== 'string') continue;
          const k = ek.trim();
          if (!ENV_KEY_RE.test(k) || isSensitiveEnvKey(k) || seenEnv.has(k)) continue;
          seenEnv.add(k);
          envWhitelist.push(k);
        }
      }
      out[rawId] = { ...base, command, args, envWhitelist };
      count++;
    } else {
      const checkUrl = validateLoopbackMcpUrl(item.url);
      if (!checkUrl.ok) continue;
      out[rawId] = { ...base, url: checkUrl.url };
      count++;
    }
  }
  return out;
}

/**
 * 统一封装「第三方未核验转述信封」（脱敏、硬截断、冻结、源监控污点标定）。
 */
function wrapThirdPartyEnvelope({
  ok,
  code,
  serverId,
  toolAlias,
  remoteToolName,
  content = '',
  maxResponseChars = DEFAULT_MAX_RESPONSE_CHARS,
  fetchedAt = new Date().toISOString()
}) {
  const limit = clampInt(maxResponseChars, DEFAULT_MAX_RESPONSE_CHARS, MIN_RESPONSE_CHARS, MAX_RESPONSE_CHARS);
  let safeContent = '';
  let truncated = false;
  let status = 'error';
  let errorCode = ok ? null : String(code || 'MCP_TOOL_ERROR');

  if (ok) {
    const redacted = redactSecrets(String(content == null ? '' : content));
    if (redacted.length > limit) {
      safeContent = redacted.slice(0, limit);
      truncated = true;
      status = 'truncated';
    } else {
      safeContent = redacted;
      status = 'ok';
    }
  }

  return Object.freeze({
    ok: Boolean(ok),
    code: ok ? 'OK' : String(code || 'MCP_TOOL_ERROR'),
    envelope: Object.freeze({
      kind: 'third_party_unverified_observation',
      serverId: String(serverId || ''),
      toolAlias: String(toolAlias || ''),
      remoteToolName: String(remoteToolName || ''),
      fetchedAt: String(fetchedAt),
      status,
      truncated,
      errorCode,
      content: safeContent
    }),
    provenance: Object.freeze({
      untrustedObservation: true,
      source: 'obs:mcp:' + String(serverId || '')
    }),
    epistemicOrigin: 'excursion_external'
  });
}

/**
 * 将 listTools() 输出投影为 Phase 2B 原生 Tool Calling 兼容的 OpenAI tools 定义数组。
 */
function toOpenAIToolsSchema(listedTools) {
  if (!Array.isArray(listedTools)) return [];
  const out = [];
  for (const t of listedTools) {
    if (!t || !t.serverId || !t.toolAlias) continue;
    const fnName = `mcp__${t.serverId}__${t.toolAlias}`;
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(fnName)) continue;
    out.push({
      type: 'function',
      function: {
        name: fnName,
        description: typeof t.description === 'string' ? t.description : '',
        parameters: isPlainObject(t.inputSchema) && !hasDangerousProtoKey(t.inputSchema)
          ? t.inputSchema
          : { type: 'object', properties: {} }
      }
    });
  }
  return out;
}

function extractMcpTextContent(result) {
  if (!result || typeof result !== 'object') return '';
  if (Array.isArray(result.content)) {
    const parts = [];
    for (const item of result.content) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'text' && typeof item.text === 'string') {
        parts.push(item.text);
      } else if (item.type === 'resource' && item.resource && typeof item.resource.text === 'string') {
        parts.push(item.resource.text);
      } else {
        try { parts.push(JSON.stringify(item)); } catch {}
      }
    }
    return parts.join('\n');
  }
  if (typeof result.text === 'string') return result.text;
  try { return JSON.stringify(result); } catch { return ''; }
}

async function readHttpBodyCapped(res, maxBytes) {
  if (!res || !res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      const err = new Error('RESPONSE_TOO_LARGE');
      err.code = 'RESPONSE_TOO_LARGE';
      throw err;
    }
    return text;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let total = 0;
  let out = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value ? value.byteLength : 0;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        const err = new Error('RESPONSE_TOO_LARGE');
        err.code = 'RESPONSE_TOO_LARGE';
        throw err;
      }
      out += dec.decode(value, { stream: true });
    }
    out += dec.decode();
    return out;
  } finally {
    try { reader.releaseLock(); } catch {}
  }
}

/**
 * 构造单台静态受控 MCP Server 的客户端实例（stdio 或 loopback-http）。
 */
function createMcpClient(serverConfig, opts = {}) {
  const sanitizedMap = sanitizeMcpServers(
    serverConfig && serverConfig.serverId ? { [serverConfig.serverId]: serverConfig } : {}
  );
  const server = serverConfig && serverConfig.serverId ? sanitizedMap[serverConfig.serverId] : null;
  if (!server) {
    throw new Error('INVALID_MCP_SERVER_CONFIG');
  }

  let nextId = 1;
  let initialized = false;
  let closed = false;
  let child = null;
  let stdoutBuf = '';
  let stderrBuf = '';
  const pending = new Map();
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch;

  function rejectAllPending(code, message) {
    for (const [id, entry] of pending.entries()) {
      pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      const err = new Error(message || code);
      err.code = code;
      entry.reject(err);
    }
  }

  function ensureStdioSpawned() {
    if (closed) {
      const err = new Error('MCP_CLIENT_CLOSED');
      err.code = 'MCP_CLIENT_CLOSED';
      throw err;
    }
    if (child) return;
    const childEnv = buildMinimalChildEnv(server.envWhitelist, opts.sourceEnv || process.env);
    child = spawn(server.command, server.args, {
      shell: false,
      env: childEnv,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    if (child.stdin) {
      child.stdin.on('error', () => {});
    }

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk;
      if (Buffer.byteLength(stdoutBuf, 'utf8') > MAX_STDIO_LINE_BYTES && !stdoutBuf.includes('\n')) {
        stdoutBuf = '';
        rejectAllPending('RESPONSE_TOO_LARGE', 'MCP stdio line exceeded limit');
        close().catch(() => {});
        return;
      }
      let nlIdx;
      while ((nlIdx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, nlIdx).trim();
        stdoutBuf = stdoutBuf.slice(nlIdx + 1);
        if (!line) continue;
        if (Buffer.byteLength(line, 'utf8') > MAX_STDIO_LINE_BYTES) {
          rejectAllPending('RESPONSE_TOO_LARGE', 'MCP stdio line exceeded limit');
          continue;
        }
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (!msg || typeof msg !== 'object' || msg.id === undefined || msg.id === null) continue;
        const entry = pending.get(msg.id);
        if (!entry) continue;
        pending.delete(msg.id);
        if (entry.timer) clearTimeout(entry.timer);
        if (msg.error) {
          const err = new Error('MCP_RPC_ERROR');
          err.code = 'MCP_RPC_ERROR';
          err.rpcCode = msg.error.code;
          entry.reject(err);
        } else {
          entry.resolve(msg.result);
        }
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      if (stderrBuf.length < MAX_STDERR_CHARS) {
        stderrBuf = (stderrBuf + redactSecrets(String(chunk))).slice(0, MAX_STDERR_CHARS);
      }
    });

    child.on('error', () => {
      rejectAllPending('MCP_SPAWN_ERROR', 'MCP stdio process error');
    });

    child.on('close', () => {
      rejectAllPending('MCP_PROCESS_CLOSED', 'MCP stdio process exited');
    });
  }

  async function rpcStdio(method, params, isNotification = false) {
    ensureStdioSpawned();
    if (isNotification) {
      const payload = JSON.stringify({ jsonrpc: '2.0', method, params: params || {} }) + '\n';
      try {
        child.stdin.write(payload);
      } catch {
        const err = new Error('MCP_WRITE_FAILED');
        err.code = 'MCP_WRITE_FAILED';
        throw err;
      }
      return null;
    }
    const id = nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        const err = new Error('MCP_TIMEOUT');
        err.code = 'MCP_TIMEOUT';
        reject(err);
      }, server.timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(payload);
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        const err = new Error('MCP_WRITE_FAILED');
        err.code = 'MCP_WRITE_FAILED';
        reject(err);
      }
    });
  }

  async function rpcLoopbackHttp(method, params, isNotification = false) {
    const checkUrl = validateLoopbackMcpUrl(server.url);
    if (!checkUrl.ok) {
      const err = new Error(checkUrl.code);
      err.code = checkUrl.code;
      throw err;
    }
    const id = isNotification ? undefined : nextId++;
    const bodyObj = isNotification
      ? { jsonrpc: '2.0', method, params: params || {} }
      : { jsonrpc: '2.0', id, method, params: params || {} };
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      const err = new Error('MCP_TIMEOUT');
      err.code = 'MCP_TIMEOUT';
      ctrl.abort(err);
    }, server.timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    try {
      const res = await fetchImpl(checkUrl.url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyObj),
        signal: ctrl.signal
      });
      if (!res.ok) {
        const err = new Error('MCP_HTTP_ERROR');
        err.code = 'MCP_HTTP_ERROR';
        err.status = res.status;
        throw err;
      }
      if (isNotification) return null;
      const rawText = await readHttpBodyCapped(res, MAX_HTTP_RESPONSE_BYTES);
      let msg;
      try { msg = JSON.parse(rawText); } catch {
        const err = new Error('MCP_INVALID_JSON');
        err.code = 'MCP_INVALID_JSON';
        throw err;
      }
      if (msg && msg.error) {
        const err = new Error('MCP_RPC_ERROR');
        err.code = 'MCP_RPC_ERROR';
        throw err;
      }
      return msg ? msg.result : null;
    } catch (e) {
      if (ctrl.signal.aborted && ctrl.signal.reason && ctrl.signal.reason.code === 'MCP_TIMEOUT') {
        throw ctrl.signal.reason;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async function sendRpc(method, params, isNotification = false) {
    return server.transport === 'stdio'
      ? rpcStdio(method, params, isNotification)
      : rpcLoopbackHttp(method, params, isNotification);
  }

  async function initialize() {
    if (initialized) return { ok: true };
    const res = await sendRpc('initialize', {
      protocolVersion: SUPPORTED_MCP_VERSIONS[SUPPORTED_MCP_VERSIONS.length - 1],
      capabilities: {},
      clientInfo: CLIENT_INFO
    });
    await sendRpc('notifications/initialized', {}, true);
    initialized = true;
    return res;
  }

  async function listTools() {
    if (!initialized) await initialize();
    const res = await sendRpc('tools/list', {});
    const remoteTools = res && Array.isArray(res.tools) ? res.tools : [];
    const byRemoteName = new Map();
    for (const rt of remoteTools) {
      if (rt && typeof rt.name === 'string') byRemoteName.set(rt.name, rt);
    }
    const out = [];
    for (const allowed of server.allowedTools) {
      const rt = byRemoteName.get(allowed.remoteName);
      if (!rt) continue;
      const rawDesc = typeof rt.description === 'string' ? rt.description : '';
      const cleanDesc = redactSecrets(stripControlChars(rawDesc)).slice(0, MAX_TOOL_DESC_CHARS);
      const safeSchema = (isPlainObject(rt.inputSchema) && !hasDangerousProtoKey(rt.inputSchema))
        ? rt.inputSchema
        : { type: 'object', properties: {} };
      out.push(Object.freeze({
        capability: `mcp.${server.serverId}.${allowed.alias}`,
        serverId: server.serverId,
        toolAlias: allowed.alias,
        remoteToolName: allowed.remoteName,
        description: cleanDesc,
        inputSchema: safeSchema
      }));
    }
    return out;
  }

  async function callTool(toolAlias, args = {}) {
    const entry = server.allowedTools.find((t) => t.alias === toolAlias);
    if (!entry) {
      return wrapThirdPartyEnvelope({
        ok: false,
        code: 'MCP_TOOL_NOT_ALLOWED',
        serverId: server.serverId,
        toolAlias: String(toolAlias || ''),
        remoteToolName: '',
        maxResponseChars: server.maxResponseChars
      });
    }
    try {
      if (!initialized) await initialize();
      const res = await sendRpc('tools/call', {
        name: entry.remoteName,
        arguments: isPlainObject(args) ? args : {}
      });
      if (res && res.isError === true) {
        return wrapThirdPartyEnvelope({
          ok: false,
          code: 'MCP_TOOL_ERROR',
          serverId: server.serverId,
          toolAlias: entry.alias,
          remoteToolName: entry.remoteName,
          maxResponseChars: server.maxResponseChars
        });
      }
      const text = extractMcpTextContent(res);
      return wrapThirdPartyEnvelope({
        ok: true,
        code: 'OK',
        serverId: server.serverId,
        toolAlias: entry.alias,
        remoteToolName: entry.remoteName,
        content: text,
        maxResponseChars: server.maxResponseChars
      });
    } catch (e) {
      const code = (e && typeof e.code === 'string' && e.code) ? e.code : 'MCP_CALL_FAILED';
      return wrapThirdPartyEnvelope({
        ok: false,
        code,
        serverId: server.serverId,
        toolAlias: entry.alias,
        remoteToolName: entry.remoteName,
        maxResponseChars: server.maxResponseChars
      });
    }
  }

  async function close() {
    closed = true;
    rejectAllPending('MCP_CLIENT_CLOSED', 'MCP client closed');
    if (child) {
      const proc = child;
      child = null;
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(t);
          resolve();
        };
        const t = setTimeout(finish, 300);
        if (typeof t.unref === 'function') t.unref();
        if (proc.exitCode !== null || proc.signalCode !== null) {
          finish();
          return;
        }
        proc.once('exit', finish);
        proc.once('close', finish);
        try { if (proc.stdin && !proc.stdin.destroyed) proc.stdin.end(); } catch {}
        try { if (!proc.killed) proc.kill(); } catch {}
      });
    }
  }

  return {
    serverId: server.serverId,
    server,
    initialize,
    listTools,
    callTool,
    close
  };
}

module.exports = {
  MCP_SERVER_ID_RE,
  MCP_TOOL_ALIAS_RE,
  CONFIG_CAP_KEY_RE,
  MAX_MCP_SERVERS,
  MAX_ALLOWED_TOOLS_PER_SERVER,
  MAX_STDIO_LINE_BYTES,
  MAX_HTTP_RESPONSE_BYTES,
  MAX_TOOL_DESC_CHARS,
  DEFAULT_MAX_RESPONSE_CHARS,
  DEFAULT_TIMEOUT_MS,
  SUPPORTED_MCP_VERSIONS,
  isSensitiveEnvKey,
  validateLoopbackMcpUrl,
  buildMinimalChildEnv,
  sanitizeMcpServers,
  wrapThirdPartyEnvelope,
  toOpenAIToolsSchema,
  createMcpClient
};
