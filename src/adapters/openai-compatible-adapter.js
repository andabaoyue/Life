/**
 * src/adapters/openai-compatible-adapter.js — Generic OpenAI-compatible Adapter（v0.9.8 P5-B1）
 *
 * 统一 Contract 实现（complete/stream/validateConfig/capabilities/normalizeError/usage）。
 * 红线：
 * - 不做 runtime evidence mint（不进入 attestation 信任根，产出不得冒充 provider_response evidence）；
 * - 不绕过 provider-policy / budget-guard / timeout / abort / retry（均走 openai-transport）；
 * - caller metadata 不升级为 provider truth。
 * 不复制 deepseek.js：HTTP/retry/错误归一化用 openai-transport，SSE 用 sse-parser。
 *
 * 【implemented+tested；production-wired：经 Registry 可被 Brain dispatch 使用，
 * 但本轮未接真实第三方服务（架构验证用途）】
 */

const {
  resolveChatCompletionsURL,
  makeProviderError,
  requestChatCompletion,
  readBodyCapped,
  makeResponseTooLargeError,
  MAX_RESPONSE_BYTES,
  MAX_STREAM_TEXT_CHARS,
  MAX_SSE_BUFFER_BYTES,
  normalizeRequestTools,
  parseCompletionToolCalls,
  createToolCallStreamAccumulator
} = require('../openai-transport'); // SEC-03 上限为共享常量（transport 单一来源，Generic 与 DeepSeek 共用）
const { createSSEParser } = require('../sse-parser');
const {
  validateAdapterContract,
  providerTypeFor,
  assertCapability,
  resolveToolCallingCapability,
  toUnifiedError
} = require('../provider-adapter');
const { normalizeUsage } = require('../usage-normalizer');
const { redactSecrets } = require('../redact');
const { providerFor } = require('../provider-policy');
const { probeLocalEndpoint } = require('../local-probe');

function createOpenAICompatibleAdapter(cfg = {}, opts = {}) {
  const providerId = String(opts.providerId || cfg.provider || 'generic');
  let lastUsage = null;
  let lastNormalizedUsage = null;

  const adapter = {
    providerId,

    get providerType() { return providerTypeFor(cfg && cfg.baseURL); },

    get cfg() { return cfg; },

    /** adapter 自身配置完整性检查（不替代 provider-policy 组合准许判定）；B-2: baseURL 必须可解析 */
    validateConfig() {
      const problems = [];
      try {
        resolveChatCompletionsURL(cfg && cfg.baseURL);
      } catch {
        problems.push('baseURL invalid');
      }
      if (!cfg || typeof cfg.model !== 'string' || !cfg.model.trim()) problems.push('model missing');
      const isLocal = providerFor(cfg && cfg.baseURL) === 'local';
      if (!isLocal && (!cfg || typeof cfg.apiKey !== 'string' || !cfg.apiKey.trim())) problems.push('apiKey missing');
      return { ok: problems.length === 0, problems };
    },

    /** 只声明真实实现的能力；vision/jsonMode 未实现 -> false，tools/toolCalling 按 fail-closed 判定 */
    capabilities() {
      const tc = resolveToolCallingCapability({
        providerId,
        providerType: providerTypeFor(cfg && cfg.baseURL),
        cfg
      });
      return {
        streaming: true,
        usage: true,
        systemMessage: true,
        vision: false,
        tools: tc,
        toolCalling: tc,
        jsonMode: false
      };
    },

    async complete(messages, callOpts = {}) {
      if (callOpts && callOpts.tools !== undefined && callOpts.tools !== null) {
        assertCapability(adapter, 'toolCalling');
      }
      // P5-B-01: requestTimeoutMs 覆盖完整生命周期（fetch + response 解析）——
      // caller signal 转发到生命周期 controller；timeout 不因 caller signal 存在而失效；
      // transport 仍负责网络 retry / policy / budget；TimeoutError / AbortError 语义保持。
      const callerSignal = callOpts.signal;
      const ctrl = new AbortController();
      const forwardAbort = () => {
        const reason = callerSignal && callerSignal.reason;
        ctrl.abort(reason instanceof Error ? reason : Object.assign(new Error(reason || 'aborted'), { name: 'AbortError' }));
      };
      if (callerSignal) {
        if (callerSignal.aborted) forwardAbort();
        else callerSignal.addEventListener('abort', forwardAbort, { once: true });
      }
      const requestTimeoutMs = Number.isFinite(cfg.requestTimeoutMs) ? cfg.requestTimeoutMs : 60000;
      let timeoutTimer = null;
      const lifecycleTimeout = requestTimeoutMs > 0
        ? new Promise((_, reject) => {
            timeoutTimer = setTimeout(() => {
              const err = new Error('request timeout');
              err.name = 'TimeoutError';
              ctrl.abort(err);   // 终止底层连接
              reject(err);       // response 解析挂起时同样 fail-fast
            }, requestTimeoutMs);
          })
        : null;
      // 若 fetch/网络阶段先失败，此 promise 可能无人消费 —— 挂 no-op catch 防未处理拒绝
      if (lifecycleTimeout) lifecycleTimeout.catch(() => {});

      try {
        const normTools = normalizeRequestTools(callOpts.tools, callOpts.toolChoice);
        const reqBody = {
          model: cfg.model,
          messages,
          stream: false,
          temperature: callOpts.temperature ?? 0.3,
          max_tokens: callOpts.maxTokens ?? 400
        };
        if (normTools.hasTools) {
          reqBody.tools = normTools.tools;
          if (normTools.toolChoice !== undefined) reqBody.tool_choice = normTools.toolChoice;
        }
        const requestPromise = requestChatCompletion({
          cfg,
          provider: providerId,
          body: reqBody,
          signal: ctrl.signal
        });
        // P5-B-01: 生命周期 race 覆盖整个请求（含 retry/backoff）。
        // loser-promise 显式 rejection sink —— 不依赖 Promise.race 的隐式处理：
        // timeout 先行后 requestPromise 的后续 reject 不形成 unhandled rejection，resolve 不再影响 complete。
        requestPromise.catch(() => {});
        const res = lifecycleTimeout ? await Promise.race([requestPromise, lifecycleTimeout]) : await requestPromise;
        let j;
        try {
          // SEC-03: 流式有界读取 + JSON.parse 前即限制原始 body 大小
          const jsonPromise = readBodyCapped(res, MAX_RESPONSE_BYTES, { stage: 'response' })
            .then((text) => JSON.parse(text));
          jsonPromise.catch(() => {});
          j = lifecycleTimeout ? await Promise.race([jsonPromise, lifecycleTimeout]) : await jsonPromise;
        } catch (parseErr) {
          if (parseErr && parseErr.name === 'TimeoutError') throw parseErr;
          if (parseErr && parseErr.name === 'ResponseTooLargeError') {
            ctrl.abort(parseErr); // 超限立即 abort 连接，fail-closed 不再消费 body
            throw parseErr;
          }
          throw makeProviderError({
            status: 200,
            provider: providerId,
            requestStage: 'response_parse',
            errorType: 'response_parse_error',
            retryable: false,
            safeDetail: '',
            retryState: { attempts: res.attempts || 1 },
            cause: parseErr
          });
        }
        const choice = j.choices?.[0];
        const finishReason = (choice && typeof choice.finish_reason === 'string' && choice.finish_reason)
          ? choice.finish_reason : null;
        const toolCalls = parseCompletionToolCalls(choice && choice.message);
        const usage = j.usage || null;
        lastUsage = usage;
        lastNormalizedUsage = normalizeUsage(usage, providerId);
        return {
          text: (choice?.message?.content || '').trim(),
          usage,
          observedModel: (typeof j.model === 'string' && j.model.trim()) ? j.model.trim() : null,
          attempts: res.attempts || 1,
          toolCalls,
          finishReason
        };
      } catch (e) {
        throw toUnifiedError(e, providerId);
      } finally {
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (callerSignal) callerSignal.removeEventListener('abort', forwardAbort);
      }
    },

    /**
     * 流式：请求建立阶段（pre-yield）经 transport 可 retry；
     * 一旦 onDelta 交付过内容，后续失败只带 partial 上抛，绝不从头重启（P1 stream 边界）。
     * SSE 按 sse-parser 真 framing 解析，任意 chunk 边界安全。
     */
    async stream(messages, onDelta, callOpts = {}) {
      assertCapability(adapter, 'streaming');
      if (callOpts && callOpts.tools !== undefined && callOpts.tools !== null) {
        assertCapability(adapter, 'toolCalling');
      }
      const callerSignal = callOpts.signal;
      const ctrl = new AbortController();
      const forwardAbort = () => ctrl.abort(callerSignal && callerSignal.reason);
      if (callerSignal) {
        if (callerSignal.aborted) forwardAbort();
        else callerSignal.addEventListener('abort', forwardAbort, { once: true });
      }
      const requestTimeoutMs = Number.isFinite(cfg.requestTimeoutMs) ? cfg.requestTimeoutMs : 60000;
      let requestTimer = null;
      if (requestTimeoutMs > 0) {
        requestTimer = setTimeout(() => {
          const err = new Error('request timeout');
          err.name = 'TimeoutError';
          ctrl.abort(err);
        }, requestTimeoutMs);
      }

      let full = '';
      let usage = null;
      let observedModel = null;
      let streamError = null;
      let yielded = false;
      let finishReason = null;
      const toolAcc = createToolCallStreamAccumulator();

      try {
        const normTools = normalizeRequestTools(callOpts.tools, callOpts.toolChoice);
        const reqBody = {
          model: cfg.model,
          messages,
          stream: true,
          stream_options: { include_usage: true },
          temperature: callOpts.temperature ?? 1.0,
          max_tokens: callOpts.maxTokens ?? 1200
        };
        if (normTools.hasTools) {
          reqBody.tools = normTools.tools;
          if (normTools.toolChoice !== undefined) reqBody.tool_choice = normTools.toolChoice;
        }
        const res = await requestChatCompletion({
          cfg,
          provider: providerId,
          body: reqBody,
          signal: ctrl.signal
        });

        const parser = createSSEParser({
          maxBufferBytes: MAX_SSE_BUFFER_BYTES,
          onEvent: (ev) => {
            if (streamError || ev.done) return;
            if (ev.malformed) {
              streamError = new Error('malformed SSE data');
              streamError.name = 'ProviderError';
              streamError.errorType = 'malformed_stream_data';
              streamError.requestStage = 'stream';
              streamError.retryable = false;
              return;
            }
            const j = ev.json || {};
            if (j.error) {
              const e = j.error;
              const why = redactSecrets(e.message || e.msg || JSON.stringify(e));
              streamError = new Error(why + (e.type || e.code ? '（' + (e.type || e.code) + '）' : ''));
              return;
            }
            if (typeof j.model === 'string' && j.model.trim()) observedModel = j.model.trim();
            if (j.usage) usage = j.usage;
            const choice0 = j.choices?.[0];
            if (choice0 && typeof choice0.finish_reason === 'string' && choice0.finish_reason) {
              finishReason = choice0.finish_reason;
            }
            const tcDelta = choice0?.delta?.tool_calls;
            if (Array.isArray(tcDelta) && tcDelta.length > 0) {
              try {
                const deltas = toolAcc.feed(tcDelta);
                yielded = true;
                if (typeof callOpts.onToolCallDelta === 'function') {
                  for (const td of deltas) callOpts.onToolCallDelta(td);
                }
              } catch (tcErr) {
                ctrl.abort(tcErr);
                streamError = tcErr;
                return;
              }
            }
            const d = choice0?.delta?.content;
            if (d) {
              // SEC-03 / P1-12: 累计文本上限 —— 先判后拼，不得先无界 full += d
              if (full.length + d.length > MAX_STREAM_TEXT_CHARS) {
                const tooLarge = makeResponseTooLargeError(MAX_STREAM_TEXT_CHARS, 'stream');
                ctrl.abort(tooLarge);
                streamError = tooLarge;
                return;
              }
              full += d;
              yielded = true;
              if (onDelta) onDelta(d);
            }
          }
        });

        const reader = res.body.getReader();
        const dec = new TextDecoder();
        const streamIdleTimeoutMs = Number.isFinite(cfg && cfg.streamIdleTimeoutMs)
          ? cfg.streamIdleTimeoutMs : 20000;
        const hasIdleTimeout = streamIdleTimeoutMs > 0;
        let streamFinished = false;
        try {
          for (;;) {
            if (ctrl.signal.aborted) {
              const reason = ctrl.signal.reason;
              const err = reason instanceof Error ? reason : new Error(reason || 'aborted');
              err.name = (err.name === 'TimeoutError' || err.message === 'request timeout' || err.message === 'stream idle timeout')
                ? 'TimeoutError' : 'AbortError';
              throw err;
            }
            let idleTimer = null;
            let onAbortHandler = null;
            let chunk;
            try {
              const readPromise = reader.read();
              readPromise.catch(() => {});
              const abortPromise = new Promise((_, reject) => {
                onAbortHandler = () => {
                  const reason = ctrl.signal.reason;
                  const err = reason instanceof Error ? reason : new Error(reason || 'aborted');
                  err.name = (err.name === 'TimeoutError' || err.message === 'request timeout' || err.message === 'stream idle timeout')
                    ? 'TimeoutError' : 'AbortError';
                  reject(err);
                };
                ctrl.signal.addEventListener('abort', onAbortHandler, { once: true });
              });
              const raceList = [readPromise, abortPromise];
              if (hasIdleTimeout) {
                raceList.push(new Promise((_, reject) => {
                  idleTimer = setTimeout(() => {
                    const err = new Error('stream idle timeout');
                    err.name = 'TimeoutError';
                    reject(err);
                    try { ctrl.abort(err); } catch {}
                  }, streamIdleTimeoutMs);
                }));
              }
              chunk = await Promise.race(raceList);
            } finally {
              if (idleTimer) clearTimeout(idleTimer);
              if (onAbortHandler) ctrl.signal.removeEventListener('abort', onAbortHandler);
            }
            const { done, value } = chunk;
            if (done) {
              streamFinished = true;
              break;
            }
            /* 🔴 2026-12-01 后续收口 P2-7b（P2）：parser.feed 抛错时必须掐断底层连接。
             *
             * ## 原来的 bug（已复现）
             *   `parser.feed(...)` 在 SSE buffer 超限时会抛 `ResponseTooLargeError`
             *   （sse-parser.js:54-61）。原来这个异常直接冲出 `for (;;)`，
             *   只靠外层 `finally` 里的 `reader.cancel()` 收尾 —— 而**请求本身没有 abort**：
             *   上游还在继续推流，连接挂在后台直到空闲超时。
             *   超限是明确的安全边界（防无界缓冲），此刻应当立刻断开而不是"读完再断"。
             *
             * ## 为什么 abort 之后还要 rethrow
             *   `ctrl.abort(err)` 只是让 signal 带上原因，不会自己终止当前栈；
             *   不重抛的话这个循环会接着读下一块。重抛走外层 catch，
             *   那里会 `toUnifiedError` 归一并带上 partial/outputYielded。
             */
            try {
              parser.feed(dec.decode(value, { stream: true }));
            } catch (sseErr) {
              try { ctrl.abort(sseErr); } catch { /* abort 失败也要把原始错误抛出去 */ }
              throw sseErr;
            }
            if (streamError) {
              // 已报错就不再读（也避免挂到连接超时）；post-yield 绝不重启
              try { await reader.cancel(); } catch {}
              break;
            }
          }
        } finally {
          if (!streamFinished) {
            try { await reader.cancel(); } catch {}
          }
        }
        /* 🔴 收口 P2-7b：出错之后**不得再喂尾巴**。
         *
         * 原来的写法是无条件执行 `dec.decode()` + `parser.feed(tail)` + `parser.flush()`。
         * 一旦 `streamError` 已置（malformed / provider error / too-large），
         * 这三步不仅没有意义，还可能**用新的异常覆盖原始 streamError**
         * （比如 flush 里再次触发 buffer 上限，或 decoder 抛），
         * 于是上层看到的是一个跟真实原因无关的错误。
         * 判据：错误已经确定时，收尾动作必须是"什么都不做并如实抛出"。
         */
        if (!streamError) {
          const tail = dec.decode();
          if (tail) parser.feed(tail);
          parser.flush();
        }

        if (streamError) {
          streamError.partial = full;
          streamError.outputYielded = yielded;
          throw streamError;
        }
        lastUsage = usage;
        lastNormalizedUsage = normalizeUsage(usage, providerId);
        const toolCalls = toolAcc.finalize();
        return { text: full, usage, observedModel, attempts: res.attempts || 1, toolCalls, finishReason };
      } catch (e) {
        let outErr = e;
        if (ctrl.signal.aborted && ctrl.signal.reason && ctrl.signal.reason.name === 'TimeoutError'
            && (!outErr || (outErr.name !== 'TimeoutError' && outErr.name !== 'AbortError'))) {
          outErr = ctrl.signal.reason;
        }
        if (outErr && outErr.partial === undefined) outErr.partial = full;
        if (outErr && outErr.outputYielded === undefined) outErr.outputYielded = yielded;
        throw toUnifiedError(outErr, providerId);
      } finally {
        if (requestTimer) clearTimeout(requestTimer);
        if (callerSignal) callerSignal.removeEventListener('abort', forwardAbort);
      }
    },

    normalizeError(err) {
      return toUnifiedError(err, providerId);
    },

    /** provider raw usage（P3 Usage Normalizer 负责统一字段；本层不伪造） */
    usage() {
      return lastUsage;
    },

    /** P5-A2: 以 providerId 为键的 usage 归一化（不套用 DeepSeek 推导语义） */
    normalizedUsage() {
      return lastNormalizedUsage;
    }
  };

  // v2.2-c: 仅当端点属于回环本地（Ollama / llama-server 等）时挂载零推理原生探活 healthCheck；
  // 非本地端点坚决保持无 healthCheck 声明（兼容 test/connection-ipc.test.js）。
  if (providerFor(cfg && cfg.baseURL) === 'local') {
    adapter.healthCheck = async (probeOpts = {}) => {
      const res = await probeLocalEndpoint(cfg && cfg.baseURL, {
        expectedModel: cfg && cfg.model,
        timeoutMs: probeOpts.timeoutMs,
        fetchImpl: probeOpts.fetchImpl
      });
      if (res.reachable && res.modelMatched !== false) {
        return {
          ok: true,
          serverKind: res.serverKind,
          models: res.models,
          modelMatched: res.modelMatched
        };
      }
      return {
        ok: false,
        reason: res.reachable && res.modelMatched === false
          ? 'LOCAL_MODEL_NOT_FOUND'
          : (res.reason || 'LOCAL_SERVER_UNREACHABLE'),
        serverKind: res.serverKind,
        models: res.models,
        modelMatched: res.modelMatched
      };
    };
  }

  const contract = validateAdapterContract(adapter);
  if (!contract.ok) {
    throw new Error('OpenAI-compatible adapter contract incomplete: ' + contract.missing.join(','));
  }
  return adapter;
}

module.exports = { createOpenAICompatibleAdapter };
