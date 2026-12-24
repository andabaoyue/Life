/**
 * src/openai-transport.js — OpenAI-compatible 线协议通用传输层（v0.9.8 P5-B1/B2）
 *
 * 从 deepseek.js 提取真正通用的能力：endpoint 解析、HTTP retry、预算门禁、
 * 错误归一化。DeepSeek 与 Generic adapter 共用本层（deepseek.raw() 委托至此，
 * 行为保持兼容）；provider-specific 的 mint / usage / cache / cost 语义不在本层。
 *
 * B-2 baseURL 标准化硬约束：只允许 trim / URL 合法性校验 / 去除结尾 '/'。
 * 绝不删除有意义 path（/v1 保留）；绝不产生 '//chat/completions'。
 */

const { redactSecrets } = require('./redact');

/* ---- endpoint resolver（B-2） ---- */
function normalizeBaseURL(baseURL) {
  const s = String(baseURL == null ? '' : baseURL).trim();
  let u;
  try {
    u = new URL(s);
  } catch {
    const err = new Error('INVALID_BASE_URL');
    err.name = 'InvalidBaseUrlError';
    throw err;
  }
  if (!/^https?:$/.test(u.protocol)) {
    const err = new Error('INVALID_BASE_URL_PROTOCOL');
    err.name = 'InvalidBaseUrlError';
    throw err;
  }
  return s.replace(/\/+$/, ''); // 仅去尾部斜杠，path（/v1 等）原样保留
}

function resolveChatCompletionsURL(baseURL) {
  const norm = normalizeBaseURL(baseURL);
  // 避免用户粘贴完整 `.../chat/completions`（含大小写或尾斜杠）时重复拼接成 `.../chat/completions/chat/completions`
  return /\/chat\/completions$/i.test(norm) ? norm : norm + '/chat/completions';
}

/* ---- Provider HTTP Error 归一化（P1-2 语义原样保留） ---- */
function classifyProviderHttpError(status) {
  if (status === 429) return { errorType: 'rate_limited', retryable: true };
  if (status === 500 || status === 502 || status === 503 || status === 504) return { errorType: 'server_error', retryable: true };
  if (status === 401 || status === 403) return { errorType: 'auth_failed', retryable: false };
  if (status === 400 || status === 404) return { errorType: 'request_rejected', retryable: false };
  return { errorType: 'http_error', retryable: false };
}

function extractSafeDetail(text) {
  // 只允许读取可解析 JSON 的结构化 error.message / error.msg / 顶层 message
  //（redacted + 120 字符上限）；非合法 JSON 的 body 一律不作为 detail（P1.1-B）。
  try {
    const raw = String(text || '');
    let detail = '';
    try {
      const j = JSON.parse(raw);
      detail = (j && j.error && (j.error.message || j.error.msg)) || (j && typeof j.message === 'string' ? j.message : '');
    } catch {
      return '';
    }
    return redactSecrets(String(detail)).slice(0, 120);
  } catch { return ''; }
}

/* ---- SEC-03: 响应体硬上限（防恶意/异常 endpoint 无界内存增长） ---- */
// 共享上限：Generic adapter 与 DeepSeek production path 共用同一套常量，不复制第二套
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;   // complete 原始 body 10MB（JSON parse 前即受限）
const MAX_STREAM_TEXT_CHARS = 500 * 1024;      // stream 累计文本 500K 字符
const MAX_SSE_BUFFER_BYTES = 1 * 1024 * 1024;  // SSE 未解析 buffer 1MB
const MAX_ERROR_BODY_BYTES = 64 * 1024; // error body 64KB：足够提取安全摘要，绝不无界读取

/* ---- v3.x Phase 2B: 原生 Tool Calling 传输层共享硬上限与校验 ---- */
const MAX_TOOLS_PER_REQUEST = 32;
const MAX_TOOL_CALLS_PER_RESPONSE = 16;
const MAX_TOOL_ARGUMENTS_CHARS = 64 * 1024;
const TOOL_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const DANGEROUS_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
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
  const keys = Object.keys(val);
  for (const k of keys) {
    if (DANGEROUS_PROTO_KEYS.has(k)) return true;
    if (hasDangerousProtoKey(val[k], seen)) return true;
  }
  if (Object.prototype.hasOwnProperty.call(val, '__proto__')) return true;
  return false;
}

function stripDangerousProtoKeys(val) {
  if (Array.isArray(val)) {
    return val.map((item) => stripDangerousProtoKeys(item));
  }
  if (isPlainObject(val)) {
    const out = {};
    for (const k of Object.keys(val)) {
      if (DANGEROUS_PROTO_KEYS.has(k)) continue;
      out[k] = stripDangerousProtoKeys(val[k]);
    }
    return out;
  }
  return val;
}

function makeInvalidToolsError(detail) {
  return makeProviderError({
    status: null,
    provider: 'transport',
    requestStage: 'request_validation',
    errorType: 'invalid_tools',
    retryable: false,
    safeDetail: detail || 'invalid tools definition'
  });
}

/**
 * 校验并浅拷贝 tools / toolChoice（绝不修改调用方入参，非法一律 fail-closed）。
 */
function normalizeRequestTools(tools, toolChoice) {
  if ((tools === undefined || tools === null) && (toolChoice === undefined || toolChoice === null)) {
    return { hasTools: false };
  }
  if (tools === undefined || tools === null) {
    throw makeInvalidToolsError('toolChoice requires tools');
  }
  if (!Array.isArray(tools) || tools.length === 0 || tools.length > MAX_TOOLS_PER_REQUEST) {
    throw makeInvalidToolsError('tools must be a non-empty array of at most ' + MAX_TOOLS_PER_REQUEST + ' items');
  }
  const seenNames = new Set();
  const cleanTools = [];
  for (let i = 0; i < tools.length; i++) {
    const item = tools[i];
    if (!isPlainObject(item) || item.type !== 'function' || !isPlainObject(item.function)) {
      throw makeInvalidToolsError('tool entry must have type="function" and a function object');
    }
    const fn = item.function;
    if (typeof fn.name !== 'string' || !TOOL_NAME_RE.test(fn.name)) {
      throw makeInvalidToolsError('tool function.name invalid');
    }
    if (seenNames.has(fn.name)) {
      throw makeInvalidToolsError('duplicate tool name: ' + fn.name);
    }
    seenNames.add(fn.name);
    if (fn.description !== undefined && typeof fn.description !== 'string') {
      throw makeInvalidToolsError('tool function.description must be a string');
    }
    if (fn.parameters !== undefined) {
      if (!isPlainObject(fn.parameters) || hasDangerousProtoKey(fn.parameters)) {
        throw makeInvalidToolsError('tool function.parameters must be a safe plain object');
      }
    }
    const cleanFn = { name: fn.name };
    if (fn.description !== undefined) cleanFn.description = fn.description;
    if (fn.parameters !== undefined) cleanFn.parameters = fn.parameters;
    cleanTools.push({ type: 'function', function: cleanFn });
  }

  let cleanToolChoice;
  if (toolChoice !== undefined && toolChoice !== null) {
    if (toolChoice === 'auto' || toolChoice === 'none' || toolChoice === 'required') {
      cleanToolChoice = toolChoice;
    } else if (
      isPlainObject(toolChoice) &&
      toolChoice.type === 'function' &&
      isPlainObject(toolChoice.function) &&
      typeof toolChoice.function.name === 'string' &&
      seenNames.has(toolChoice.function.name)
    ) {
      cleanToolChoice = { type: 'function', function: { name: toolChoice.function.name } };
    } else {
      throw makeInvalidToolsError('invalid toolChoice');
    }
  }

  const out = { hasTools: true, tools: cleanTools };
  if (cleanToolChoice !== undefined) out.toolChoice = cleanToolChoice;
  return out;
}

function parseToolCallArguments(rawStr) {
  const argumentsRaw = typeof rawStr === 'string' ? rawStr : (rawStr == null ? '' : String(rawStr));
  let parsed;
  try {
    parsed = JSON.parse(argumentsRaw);
  } catch {
    return { argumentsRaw, arguments: null, parseError: 'INVALID_TOOL_ARGUMENTS_JSON' };
  }
  if (!isPlainObject(parsed)) {
    return { argumentsRaw, arguments: null, parseError: 'TOOL_ARGUMENTS_NON_OBJECT' };
  }
  return { argumentsRaw, arguments: stripDangerousProtoKeys(parsed), parseError: null };
}

/**
 * 解析非流式 message.tool_calls，返回归一化 ToolCall[]。
 */
function parseCompletionToolCalls(message) {
  const rawList = message && Array.isArray(message.tool_calls) ? message.tool_calls : null;
  if (!rawList || rawList.length === 0) return [];
  if (rawList.length > MAX_TOOL_CALLS_PER_RESPONSE) {
    throw makeResponseTooLargeError(MAX_TOOL_CALLS_PER_RESPONSE, 'response');
  }
  const out = [];
  for (let i = 0; i < rawList.length; i++) {
    const tc = rawList[i];
    const fn = (tc && isPlainObject(tc.function)) ? tc.function : {};
    const rawArg = typeof fn.arguments === 'string' ? fn.arguments : (fn.arguments == null ? '' : String(fn.arguments));
    if (rawArg.length > MAX_TOOL_ARGUMENTS_CHARS) {
      throw makeResponseTooLargeError(MAX_TOOL_ARGUMENTS_CHARS, 'response');
    }
    const parsed = parseToolCallArguments(rawArg);
    const id = (tc && typeof tc.id === 'string' && tc.id.trim()) ? tc.id.trim() : ('call_' + i);
    const name = (typeof fn.name === 'string') ? fn.name.trim() : '';
    out.push({
      id,
      type: 'function',
      name,
      argumentsRaw: parsed.argumentsRaw,
      arguments: parsed.arguments,
      parseError: parsed.parseError
    });
  }
  return out;
}

/**
 * 流式 SSE delta.tool_calls 按 index 增量聚合器。
 */
function createToolCallStreamAccumulator() {
  const slots = new Map();
  return {
    feed(deltaToolCalls) {
      if (!Array.isArray(deltaToolCalls) || deltaToolCalls.length === 0) return [];
      const deltas = [];
      for (let i = 0; i < deltaToolCalls.length; i++) {
        const item = deltaToolCalls[i];
        const idx = (item && item.index !== undefined) ? item.index : 0;
        if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_TOOL_CALLS_PER_RESPONSE) {
          throw makeResponseTooLargeError(MAX_TOOL_CALLS_PER_RESPONSE, 'stream');
        }
        let slot = slots.get(idx);
        if (!slot) {
          if (slots.size >= MAX_TOOL_CALLS_PER_RESPONSE) {
            throw makeResponseTooLargeError(MAX_TOOL_CALLS_PER_RESPONSE, 'stream');
          }
          slot = { index: idx, id: '', name: '', argumentsRaw: '' };
          slots.set(idx, slot);
        }
        if (item && typeof item.id === 'string' && item.id.trim()) {
          slot.id = item.id.trim();
        }
        const fn = (item && isPlainObject(item.function)) ? item.function : null;
        if (fn && typeof fn.name === 'string' && fn.name.length > 0) {
          if (slot.name.length + fn.name.length > 256) {
            throw makeResponseTooLargeError(256, 'stream');
          }
          slot.name += fn.name;
        }
        const argChunk = (fn && typeof fn.arguments === 'string') ? fn.arguments : '';
        if (argChunk.length > 0) {
          if (slot.argumentsRaw.length + argChunk.length > MAX_TOOL_ARGUMENTS_CHARS) {
            throw makeResponseTooLargeError(MAX_TOOL_ARGUMENTS_CHARS, 'stream');
          }
          slot.argumentsRaw += argChunk;
        }
        deltas.push({
          index: idx,
          id: slot.id || ('call_' + idx),
          name: slot.name.trim(),
          argumentsDelta: argChunk
        });
      }
      return deltas;
    },
    finalize() {
      const sorted = Array.from(slots.values()).sort((a, b) => a.index - b.index);
      return sorted.map((slot) => {
        const parsed = parseToolCallArguments(slot.argumentsRaw);
        return {
          id: slot.id || ('call_' + slot.index),
          type: 'function',
          name: slot.name.trim(),
          argumentsRaw: parsed.argumentsRaw,
          arguments: parsed.arguments,
          parseError: parsed.parseError
        };
      });
    }
  };
}

function makeResponseTooLargeError(limit, stage) {
  const err = new Error('response body exceeds ' + limit + ' bytes');
  err.name = 'ResponseTooLargeError';
  err.errorType = 'response_too_large';
  err.requestStage = stage || 'response';
  err.retryable = false;
  return err;
}

/**
 * 流式有界读取 response body：累计超过 maxBytes 时
 *   - truncate: 截断返回已读内容（error body 用：保留原 HTTP 错误语义，不掩盖 status）
 *   - 否则 fail-closed 抛 ResponseTooLargeError（调用方负责 abort 连接）
 * 读取过程不把 body 内容放进错误信息（经 redact/truncate 边界）。
 */
async function readBodyCapped(res, maxBytes, opts = {}) {
  const truncate = !!opts.truncate;
  if (!res || !res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text().catch(() => '');
    if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
    if (truncate) return text.slice(0, maxBytes);
    throw makeResponseTooLargeError(maxBytes, opts.stage);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let out = '';
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value ? value.byteLength : 0;
      if (bytes > maxBytes) {
        try { await reader.cancel(); } catch {}
        if (truncate) return out;
        throw makeResponseTooLargeError(maxBytes, opts.stage);
      }
      out += dec.decode(value, { stream: true });
    }
    out += dec.decode();
    return out;
  } finally {
    try { reader.releaseLock(); } catch {}
  }
}

function makeProviderError({ status, provider, requestStage, errorType, retryable, safeDetail, retryState, cause }) {
  const err = new Error(
    `HTTP ${status === null || status === undefined ? 'n/a' : status} [${errorType}] provider=${provider} stage=${requestStage}` +
    (safeDetail ? ' ' + safeDetail : '')
  );
  err.name = 'ProviderError';
  err.status = status === undefined ? null : status;
  err.provider = provider;
  err.requestStage = requestStage;
  err.retryable = Boolean(retryable);
  err.errorType = errorType;
  if (retryState) err.retryState = retryState;
  if (cause) err.cause = cause;
  return err;
}

function parseRetryAfter(value) {
  if (value === null || value === undefined || value === '') return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const when = Date.parse(String(value));
  if (Number.isFinite(when)) return Math.max(0, when - Date.now());
  return null;
}

function sleepMaybeAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (!ms || ms <= 0) { resolve(); return; }
    const cleanup = () => {
      clearTimeout(t);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      const reason = signal && signal.reason;
      const err = reason instanceof Error ? reason : new Error(reason || 'aborted');
      err.name = err.name === 'TimeoutError' ? 'TimeoutError' : 'AbortError';
      reject(err);
    };
    const t = setTimeout(() => { cleanup(); resolve(); }, ms);
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * OpenAI-compatible chat/completions 请求（含 P1 全部安全边界）：
 * provider-policy 门禁 → budget guard → retry（分类/hard cap/退避上限/Retry-After）。
 * 返回 fetch Response（成功时带 res.attempts）。
 */
async function requestChatCompletion({ cfg, body, signal, provider, credentialType: credentialTypeArg }) {
  const { providerFor, validateCredentialTarget } = require('./provider-policy');
  const { assertBudget } = require('./budget-guard');
  const providerId = provider || cfg.provider || providerFor(cfg.baseURL);
  // credentialType 由调用方/配置明确给出；共享层不做任何品牌分支
  const credentialType = credentialTypeArg || cfg.credentialType || 'apiKey';
  const policy = validateCredentialTarget({ provider: providerId, baseURL: cfg.baseURL, credentialType });
  if (!policy.ok) {
    // policy 失败属 non-retryable，且绝不发请求
    const err = new Error(`[Provider] Provider Policy 违规拦截: ${policy.error}`);
    err.name = 'PolicyError';
    err.retryable = false;
    err.errorType = 'policy_violation';
    err.requestStage = 'policy';
    throw err;
  }

  const url = resolveChatCompletionsURL(cfg.baseURL);
  const requestTimeoutMs = Number.isFinite(cfg.requestTimeoutMs) ? cfg.requestTimeoutMs : 60000;
  // retry 硬上限 + 指数退避 + 退避上限 + Retry-After；绝不无限 retry
  const HARD_MAX_RETRIES = 3;
  const configuredRetries = Number.isFinite(cfg.maxRetries) ? Math.max(0, Math.floor(cfg.maxRetries)) : 2;
  const maxRetries = Math.min(configuredRetries, HARD_MAX_RETRIES);
  const retryBaseDelayMs = Number.isFinite(cfg.retryBaseDelayMs) && cfg.retryBaseDelayMs >= 0 ? cfg.retryBaseDelayMs : 500;
  const RETRY_DELAY_CAP_MS = 5000;
  const MAX_RETRY_AFTER_MS = 30000;

  let attempt = 0;
  for (;;) {
    // Budget Guard —— 发送前按最坏资源消耗 fail-closed，绝不发请求；retry 不得绕过预算
    const budget = assertBudget({
      maxTokens: body && body.max_tokens,
      attempt,
      maxRetries,
      budgetMaxOutputTokens: cfg.budgetMaxOutputTokens
    });
    if (!budget.ok) {
      const err = new Error(`[Provider] Budget Guard 拦截: ${budget.reason} worstCase=${budget.worstCase} budget=${budget.budgetMaxOutputTokens}`);
      err.name = 'BudgetExceededError';
      err.retryable = false;
      err.errorType = 'budget_exceeded';
      err.requestStage = 'budget';
      throw err;
    }

    let res;
    // 如果上层未传递 signal，内部兜底建立超时保护控制器
    const fallbackCtrl = signal ? null : new AbortController();
    let timer = fallbackCtrl
      ? setTimeout(() => {
          const err = new Error('request timeout');
          err.name = 'TimeoutError';
          fallbackCtrl.abort(err);
        }, requestTimeoutMs)
      : null;
    if (timer && typeof timer.unref === 'function') timer.unref();
    const clearFallbackTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (typeof cfg.apiKey === 'string' && cfg.apiKey.trim().length > 0) {
        headers.Authorization = 'Bearer ' + cfg.apiKey;
      }
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        redirect: 'error',
        signal: signal || fallbackCtrl.signal
      });
    } catch (netErr) {
      clearFallbackTimer();
      // Abort/Timeout 保持原语义上抛（non-retryable）；重定向拒绝立即阻断（绝不重试或降级）；其余网络错误按明确暂态处理
      if (netErr && (netErr.name === 'AbortError' || netErr.name === 'TimeoutError')) {
        netErr.retryState = { attempts: attempt + 1, maxRetries };
        throw netErr;
      }
      const errMsg = String((netErr && netErr.message) || '');
      const causeMsg = String((netErr && netErr.cause && netErr.cause.message) || '');
      const errCode = String((netErr && (netErr.code || (netErr.cause && netErr.cause.code))) || '');
      if (/redirect/i.test(errMsg) || /redirect/i.test(causeMsg) || /redirect/i.test(errCode)) {
        throw makeProviderError({
          status: null,
          provider: providerId,
          requestStage: 'request',
          errorType: 'redirect_blocked',
          retryable: false,
          safeDetail: 'HTTP redirect blocked',
          retryState: { attempts: attempt + 1, maxRetries },
          cause: netErr
        });
      }
      const canRetry = attempt < maxRetries && !(signal && signal.aborted);
      if (!canRetry) {
        throw makeProviderError({
          status: null,
          provider: providerId,
          requestStage: 'request',
          errorType: 'network_error',
          retryable: true,
          safeDetail: redactSecrets(String((netErr && netErr.message) || netErr)),
          retryState: { attempts: attempt + 1, maxRetries },
          cause: netErr
        });
      }
      const delayMs = Math.min(retryBaseDelayMs * Math.pow(2, attempt), RETRY_DELAY_CAP_MS);
      attempt++;
      await sleepMaybeAbort(delayMs, signal);
      continue;
    }

    if (!res.ok) {
      let text = '';
      try {
        text = await readBodyCapped(res, MAX_ERROR_BODY_BYTES, { truncate: true }).catch(() => '');
      } finally {
        clearFallbackTimer();
      }
      const cls = classifyProviderHttpError(res.status);
      const retryAfterMs = parseRetryAfter(res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null);
      const safeDetail = extractSafeDetail(text);
      const retryAfterTooLong = retryAfterMs !== null && retryAfterMs > MAX_RETRY_AFTER_MS;
      const canRetry = cls.retryable && attempt < maxRetries && !retryAfterTooLong && !(signal && signal.aborted);
      if (canRetry) {
        const expDelay = Math.min(retryBaseDelayMs * Math.pow(2, attempt), RETRY_DELAY_CAP_MS);
        const delayMs = retryAfterMs !== null ? Math.min(retryAfterMs, RETRY_DELAY_CAP_MS) : expDelay;
        attempt++;
        await sleepMaybeAbort(delayMs, signal);
        continue;
      }
      throw makeProviderError({
        status: res.status,
        provider: providerId,
        requestStage: 'request',
        errorType: cls.errorType,
        retryable: cls.retryable,
        safeDetail,
        retryState: { attempts: attempt + 1, maxRetries, retryAfterMs }
      });
    }
    clearFallbackTimer();
    res.attempts = attempt + 1;
    return res;
  }
}

module.exports = {
  readBodyCapped,
  makeResponseTooLargeError,
  MAX_RESPONSE_BYTES,
  MAX_STREAM_TEXT_CHARS,
  MAX_SSE_BUFFER_BYTES,
  MAX_ERROR_BODY_BYTES,
  MAX_TOOLS_PER_REQUEST,
  MAX_TOOL_CALLS_PER_RESPONSE,
  MAX_TOOL_ARGUMENTS_CHARS,
  TOOL_NAME_RE,
  normalizeRequestTools,
  parseCompletionToolCalls,
  createToolCallStreamAccumulator,
  normalizeBaseURL,
  resolveChatCompletionsURL,
  classifyProviderHttpError,
  extractSafeDetail,
  makeProviderError,
  parseRetryAfter,
  sleepMaybeAbort,
  requestChatCompletion
};
