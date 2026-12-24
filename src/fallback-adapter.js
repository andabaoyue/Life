/**
 * src/fallback-adapter.js — Provider 容灾自动回落与熔断包装（v1.5-a）
 *
 * 职责：
 * 1. 包装 Primary 与 Secondary Adapter，透明接线既有 CircuitBreaker；
 * 2. 单次调用最多回落一次（maxFallbacksPerCall = 1，绝不跨端点无限循环）；
 * 3. 复用 transport 错误分类的 err.retryable === true 作为唯一回落判据；
 * 4. 显式排除用户主动取消（AbortError / signal.aborted），取消按钮绝不换端点重发；
 * 5. §8.2 流式防重播硬屏障：emitted > 0（已上屏）坚决阻断回落，杜绝半句残影拼接错乱；
 * 6. 未配置备用端点时（secondary === null），退化为纯熔断快速失败保护。
 */

const { createCircuitBreaker } = require('./circuit-breaker');
const { providerFor } = require('./provider-policy');

/**
 * P4-02: 未冻结且可扩展时原地附加回落元信息，保留原始对象引用以维持 WeakSet runtime attestation 身份。
 */
function annotateFallbackResult(r, extra) {
  if (!r || typeof r !== 'object') return r;
  if (!Object.isFrozen(r) && Object.isExtensible(r)) {
    return Object.assign(r, extra);
  }
  return { ...r, ...extra };
}

function makeLocalFallbackDeferredError(cause = null) {
  const err = new Error('LOCAL_FALLBACK_DEFERRED');
  err.code = 'LOCAL_FALLBACK_DEFERRED';
  err.deferredByLocalGuard = true;
  err.primaryError = cause || null;
  return err;
}

function secondarySupportsToolCalling(secondary) {
  try {
    return Boolean(secondary && typeof secondary.capabilities === 'function' && secondary.capabilities().toolCalling === true);
  } catch {
    return false;
  }
}

function makeFallbackUnsupportedToolCallingError(cause = null) {
  const err = new Error('FALLBACK_UNSUPPORTED_TOOL_CALLING');
  err.name = 'UnsupportedCapabilityError';
  err.code = 'FALLBACK_UNSUPPORTED_TOOL_CALLING';
  err.errorType = 'unsupported_capability';
  err.requestStage = 'capability';
  err.retryable = false;
  err.primaryError = cause || null;
  return err;
}

/**
 * 回落判据（单一真源）
 *
 * @param {Error|object} err 错误对象
 * @param {AbortSignal} [signal] 请求控制信号
 * @returns {boolean} 是否应当触发回落
 */
function shouldFallback(err, signal) {
  if (!err) return false;
  // ① 用户主动取消：绝不回落（防取消按钮演变成切端点重发）
  if (err.name === 'AbortError') return false;
  if (signal && signal.aborted) return false;
  // ② 主端点超时（非用户主动取消）放行回落并由熔断器计错
  if (err.name === 'TimeoutError') return true;
  // ③ 复用 transport 层的归一化分类，不维护第二套状态码白名单
  return err.retryable === true;
}

/**
 * 构造 Provider Fallback Adapter 包装层
 *
 * @param {object} params
 * @param {object} params.primary 主 adapter
 * @param {object|null} [params.secondary] 备用 adapter（null = 未配置）
 * @param {object} [params.breaker] CircuitBreaker 实例
 * @param {(info: object) => void} [params.onFallback] 遥测回调
 * @param {number} [params.maxFallbacksPerCall=1] 单次请求最大回落次数（固定为 1）
 * @returns {object} 符合 REQUIRED_ADAPTER_METHODS 的 Adapter 实例
 */
function createFallbackAdapter({
  primary,
  secondary = null,
  breaker = null,
  onFallback = null,
  maxFallbacksPerCall = 1
} = {}) {
  if (!primary) {
    throw new Error('PRIMARY_ADAPTER_REQUIRED');
  }

  const activeBreaker = breaker || createCircuitBreaker();
  const isSecondaryLocal = Boolean(secondary && secondary.cfg && providerFor(secondary.cfg.baseURL) === 'local');
  let lastUsage = null;

  async function doFallbackComplete(cause, msgs, opts) {
    try {
      const r = await secondary.complete(msgs, opts);
      if (r && r.usage) lastUsage = r.usage;
      /* 🔴 2026-12-01 审计 B3（P1）：回落成功后必须透出"实际是谁执行的"。
       *   否则遥测固定按主配置（deepseek）算人民币成本 —— 回落到本地 Ollama 时
       *   会记出一笔根本不存在的账单，回落到第三方则记成别的厂商的价。
       *   与 `usedLocalFallback` 分开：那个只说"是不是本地"，这个说"是哪个 provider"。 */
      const executedProvider = (secondary && secondary.providerId)
        || (secondary && secondary.cfg && secondary.cfg.provider)
        || null;
      if (typeof onFallback === 'function') {
        onFallback({
          reason: cause ? (cause.errorType || (cause.name === 'TimeoutError' ? 'timeout' : 'server_error')) : 'breaker_open',
          primaryFailed: Boolean(cause),
          at: Date.now(),
          ...(isSecondaryLocal ? { usedLocalFallback: true } : {}),
          ...(executedProvider ? { executedProvider } : {})
        });
      }
      if (executedProvider && r && typeof r === 'object') {
        return annotateFallbackResult(r, { executedProvider });
      }
      return r;
    } catch (fallbackErr) {
      const e = new Error('PRIMARY_AND_FALLBACK_FAILED');
      e.code = 'PRIMARY_AND_FALLBACK_FAILED';
      e.primaryError = cause || null;
      e.fallbackError = fallbackErr;
      throw e;
    }
  }

  async function doFallbackStream(cause, msgs, onDelta, opts) {
    try {
      const r = await secondary.stream(msgs, onDelta, opts);
      if (r && r.usage) lastUsage = r.usage;
      const executedProvider = (secondary && secondary.providerId)
        || (secondary && secondary.cfg && secondary.cfg.provider)
        || null;
      if (typeof onFallback === 'function') {
        onFallback({
          reason: cause ? (cause.errorType || (cause.name === 'TimeoutError' ? 'timeout' : 'server_error')) : 'breaker_open',
          primaryFailed: Boolean(cause),
          at: Date.now(),
          ...(isSecondaryLocal ? { usedLocalFallback: true } : {}),
          ...(executedProvider ? { executedProvider } : {})
        });
      }
      // 🔴 审计 B3：`usedLocalFallback` 与 `executedProvider` 同时标出，两类消费者各取所需。
      if ((isSecondaryLocal || executedProvider) && r && typeof r === 'object') {
        return annotateFallbackResult(r, {
          ...(isSecondaryLocal ? { usedLocalFallback: true } : {}),
          ...(executedProvider ? { executedProvider } : {})
        });
      }
      return r;
    } catch (fallbackErr) {
      const e = new Error('PRIMARY_AND_FALLBACK_FAILED');
      e.code = 'PRIMARY_AND_FALLBACK_FAILED';
      e.primaryError = cause || null;
      e.fallbackError = fallbackErr;
      throw e;
    }
  }

  const adapter = {
    get providerId() { return primary.providerId; },
    get providerType() { return primary.providerType; },
    get cfg() { return primary.cfg; },
    get primary() { return primary; },
    get secondary() { return secondary; },
    get breaker() { return activeBreaker; },
    get isSecondaryLocal() { return isSecondaryLocal; },

    isPrimaryDegraded() {
      if (!activeBreaker) return false;
      if (typeof activeBreaker.isCoolingDown === 'function') {
        return activeBreaker.isCoolingDown();
      }
      if (typeof activeBreaker.getState !== 'function') return false;
      const st = activeBreaker.getState();
      if (!st || st.state !== 'open') return false;
      if (Number.isFinite(st.cooldownUntil) && Date.now() >= st.cooldownUntil) return false;
      return true;
    },

    validateConfig() {
      return typeof primary.validateConfig === 'function'
        ? primary.validateConfig()
        : { ok: true, problems: [] };
    },

    capabilities() {
      return typeof primary.capabilities === 'function'
        ? primary.capabilities()
        : {};
    },

    normalizeError(err) {
      return typeof primary.normalizeError === 'function'
        ? primary.normalizeError(err)
        : err;
    },

    usage() {
      return lastUsage !== null
        ? lastUsage
        : (typeof primary.usage === 'function' ? primary.usage() : null);
    },

    async complete(msgs, opts = {}) {
      /* 🔴 2026-12-01 审计 B2（P1）：本地回落门禁由"显式 false 才拦"改为 **fail-closed**。
       *
       * ## 原来的 bug（已复现）
       *   `opts.allowLocalFallback === false` 才算"拦"，不传 = 放行。
       *   于是任何一个漏传的调用点都会在云端降级时悄悄改用本地 SLM 生成正文 ——
       *   而自主拟稿的三处（selfNote / observerJournal / proposalDraft）恰恰全漏传，
       *   正文会写进沙盒、下次关窗永久铸入 experiences.jsonl 与 growSelf。
       *
       * ## 为什么改成"只有显式 true 才放行"
       *   漏传是**最可能发生的错误**，默认值必须落在安全那侧。
       *   现在三处自主拟稿、关窗小结、合并、成长、梦境**都已显式传参**（读同一个配置开关
       *   `deferCloseWindowOnLocalFallback === false`），所以本改动对既有路径零行为变化；
       *   将来新加的调用点若忘了传，得到的是"安静延后"而不是"本地小模型冒充她"。
       *
       * ⚠️ 只收 complete()，**不动 stream()**：流式对话走本地 SLM 是 v2.2-c 的设计本意
       *    （离线轻陪伴），那里要的是"她还能说话"，不是"她写下的东西进档案"。
       */
      const blockLocalFallback = Boolean(isSecondaryLocal && !(opts && opts.allowLocalFallback === true));
      const hasTools = Boolean(opts && opts.tools !== undefined && opts.tools !== null);
      const blockToolFallback = Boolean(hasTools && !secondarySupportsToolCalling(secondary));

      // 未配置备用：退化为纯熔断保护（快速失败，不改变既有单端点行为）
      if (!secondary) {
        if (!activeBreaker.allowAttempt()) {
          const err = new Error('CIRCUIT_BREAKER_OPEN');
          err.code = 'CIRCUIT_BREAKER_OPEN';
          throw err;
        }
        let settled = false;
        try {
          const r = await primary.complete(msgs, opts);
          activeBreaker.recordSuccess();
          settled = true;
          if (r && r.usage) lastUsage = r.usage;
          return r;
        } catch (e) {
          if (shouldFallback(e, opts && opts.signal)) {
            activeBreaker.recordFailure();
            settled = true;
          }
          throw e;
        } finally {
          if (!settled && typeof activeBreaker.releaseHalfOpenProbe === 'function') {
            activeBreaker.releaseHalfOpenProbe();
          }
        }
      }

      // 主端点处于放行或半开探测状态
      if (activeBreaker.allowAttempt()) {
        let settled = false;
        try {
          const r = await primary.complete(msgs, opts);
          activeBreaker.recordSuccess();
          settled = true;
          if (r && r.usage) lastUsage = r.usage;
          return r;
        } catch (err) {
          if (!shouldFallback(err, opts && opts.signal)) {
            throw err;
          }
          activeBreaker.recordFailure();
          settled = true;
          if (blockLocalFallback) {
            throw makeLocalFallbackDeferredError(err);
          }
          if (blockToolFallback) {
            throw err;
          }
          return await doFallbackComplete(err, msgs, opts);
        } finally {
          if (!settled && typeof activeBreaker.releaseHalfOpenProbe === 'function') {
            activeBreaker.releaseHalfOpenProbe();
          }
        }
      }

      // 主端点熔断中（open）：直接走备用端点（若不支持 toolCalling 优先报精确原因，其次走本地兜底守卫）
      if (blockToolFallback) {
        throw makeFallbackUnsupportedToolCallingError(null);
      }
      if (blockLocalFallback) {
        throw makeLocalFallbackDeferredError(null);
      }
      return await doFallbackComplete(null, msgs, opts);
    },

    async stream(msgs, onDelta, opts = {}) {
      let emitted = 0;
      const countingDelta = (d) => {
        emitted++;
        if (typeof onDelta === 'function') onDelta(d);
      };
      const wrappedOpts = (opts && typeof opts.onToolCallDelta === 'function')
        ? { ...opts, onToolCallDelta: (td) => { emitted++; opts.onToolCallDelta(td); } }
        : opts;
      const hasTools = Boolean(opts && opts.tools !== undefined && opts.tools !== null);
      const blockToolFallback = Boolean(hasTools && !secondarySupportsToolCalling(secondary));

      // 未配置备用：退化为纯熔断保护
      if (!secondary) {
        if (!activeBreaker.allowAttempt()) {
          const err = new Error('CIRCUIT_BREAKER_OPEN');
          err.code = 'CIRCUIT_BREAKER_OPEN';
          throw err;
        }
        let settled = false;
        try {
          const r = await primary.stream(msgs, countingDelta, wrappedOpts);
          activeBreaker.recordSuccess();
          settled = true;
          if (r && r.usage) lastUsage = r.usage;
          return r;
        } catch (e) {
          if (shouldFallback(e, opts && opts.signal)) {
            activeBreaker.recordFailure();
            settled = true;
          }
          throw e;
        } finally {
          if (!settled && typeof activeBreaker.releaseHalfOpenProbe === 'function') {
            activeBreaker.releaseHalfOpenProbe();
          }
        }
      }

      // 主端点处于放行或半开探测状态
      if (activeBreaker.allowAttempt()) {
        let settled = false;
        try {
          const r = await primary.stream(msgs, countingDelta, wrappedOpts);
          activeBreaker.recordSuccess();
          settled = true;
          if (r && r.usage) lastUsage = r.usage;
          return r;
        } catch (err) {
          if (shouldFallback(err, opts && opts.signal)) {
            activeBreaker.recordFailure();
            settled = true;
          }
          // §8.2 核心守则：
          // 若已吐出至少一个 chunk（emitted > 0），已在用户屏幕渲染，
          // 坚决阻断回落并如实抛错，杜绝气泡发生首尾重复拼接错乱。
          if (emitted > 0) {
            throw err;
          }
          if (!shouldFallback(err, opts && opts.signal)) {
            throw err;
          }
          if (blockToolFallback) {
            throw err;
          }
          return await doFallbackStream(err, msgs, onDelta, opts);
        } finally {
          if (!settled && typeof activeBreaker.releaseHalfOpenProbe === 'function') {
            activeBreaker.releaseHalfOpenProbe();
          }
        }
      }

      // 主端点熔断中（open）：直接走备用端点
      if (blockToolFallback) {
        throw makeFallbackUnsupportedToolCallingError(null);
      }
      return await doFallbackStream(null, msgs, onDelta, opts);
    }
  };

  return adapter;
}

module.exports = {
  createFallbackAdapter,
  shouldFallback
};
