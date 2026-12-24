const fs = require('fs');
const { isPeakHour } = require('./deepseek');
const { getCostStrategy } = require('./cost-strategy');
const { normalizeUsage } = require('./usage-normalizer');
const { writeJsonAtomic } = require('./atomic');
const { DeferredWriter } = require('./deferred-writer');
const { redactSecrets } = require('./redact');

/**
 * 从 Brain 抽离的遥测、缓存破坏归因与统计账本模块。
 * 保持 stats / telemetryPath / telemetrySeq / pendingCacheBreakReason 字段仍在 brain 实例上，
 * 兼容外部测试与热替换钩子直接读取。
 */
class TelemetryTracker {
  constructor(brain) {
    this.brain = brain;
  }

  createStatsWriter() {
    const b = this.brain;
    return new DeferredWriter(() => writeJsonAtomic(b.statsPath, b.stats), { delayMs: 3000 });
  }

  restoreTelemetrySequence() {
    const b = this.brain;
    if (!b.telemetryPath || !fs.existsSync(b.telemetryPath)) return 0;
    let maxSeq = 0;
    try {
      for (const line of fs.readFileSync(b.telemetryPath, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const record = JSON.parse(line);
          if (record && Number.isInteger(record.telemetrySeq) && record.telemetrySeq > 0) {
            maxSeq = Math.max(maxSeq, record.telemetrySeq);
          }
        } catch {
          // 跳过受损的尾部行
        }
      }
    } catch {
      return 0;
    }
    return maxSeq;
  }

  recordCacheBreak(reason) {
    this.brain.pendingCacheBreakReason = reason || 'unknown';
  }

  appendTelemetry(data = {}) {
    const b = this.brain;
    if (!b.dir) return null;
    try {
      b.telemetrySeq = (b.telemetrySeq || 0) + 1;
      const rec = {
        telemetrySeq: b.telemetrySeq,
        timestamp: data.timestamp || Date.now(),
        windowNo: (typeof data.windowNo === 'number' && !Number.isNaN(data.windowNo))
          ? data.windowNo
          : (b.memory ? b.memory.data.windowNo : 1),
        recordType: data.recordType || 'llm_call',
        requestType: data.requestType || (data.recordType ? null : 'chat'),
        promptTokens: typeof data.promptTokens === 'number' ? data.promptTokens : 0,
        promptCacheHitTokens: typeof data.promptCacheHitTokens === 'number' ? data.promptCacheHitTokens : 0,
        promptCacheMissTokens: typeof data.promptCacheMissTokens === 'number' ? data.promptCacheMissTokens : 0,
        completionTokens: typeof data.completionTokens === 'number' ? data.completionTokens : 0,
        cacheHitRate: typeof data.cacheHitRate === 'number' ? data.cacheHitRate : 0,
        cacheBreakReason: data.cacheBreakReason || null
      };
      if (data.recordType === 'perception_attach') {
        rec.category = data.category || null;
        rec.salience = typeof data.salience === 'number' ? data.salience : null;
        if (data.perceptionId) rec.perceptionId = data.perceptionId;
        if (typeof data.turnNo === 'number') rec.turnNo = data.turnNo;
      }
      if (data.recordType === 'provider_fallback') {
        rec.reason = data.reason || null;
        rec.primaryFailed = Boolean(data.primaryFailed);
        rec.primaryConnectionId = data.primaryConnectionId || null;
        rec.fallbackConnectionId = data.fallbackConnectionId || null;
      }
      if (data.recordType === 'reconsolidation_candidate_observed') {
        rec.traceId = data.traceId || null;
        rec.sourceWindowNo = Number.isFinite(data.sourceWindowNo) ? data.sourceWindowNo : null;
        rec.reactivatedWindowNo = Number.isFinite(data.reactivatedWindowNo) ? data.reactivatedWindowNo : null;
        rec.prevTier = data.prevTier || null;
      }
      if (data.recordType === 'associative_cue_observed') {
        rec.hop2HitCount = Number.isFinite(data.hop2HitCount) ? Math.max(0, Math.floor(data.hop2HitCount)) : 0;
        rec.dormantHop2Count = Number.isFinite(data.dormantHop2Count) ? Math.max(0, Math.floor(data.dormantHop2Count)) : 0;
        rec.cueSurfaced = Boolean(data.cueSurfaced);
        rec.cueBlockedByMutex = Boolean(data.cueBlockedByMutex);
        rec.sourceWindowNo = Number.isFinite(data.sourceWindowNo) ? data.sourceWindowNo : null;
      }
      if (!fs.existsSync(b.dir)) {
        fs.mkdirSync(b.dir, { recursive: true });
      }
      fs.appendFileSync(b.telemetryPath, JSON.stringify(rec) + '\n', 'utf8');
      return rec;
    } catch (e) {
      console.error('[Brain] appendTelemetry failed:', redactSecrets(e.message));
      return null;
    }
  }

  loadStats() {
    // 老版本的 stats.json 可能缺字段，用默认值兜一层再合并，
    // 否则 undefined++ 会变 NaN，面板上一串 NaN。
    const base = {
      requests: 0, hit: 0, miss: 0, out: 0, cost: 0,
      compressions: 0, merges: 0, summaryCalls: 0, growthCalls: 0,
      // v0.9.9 观测补盲：关窗失败率 / 带病归档占比 / 补关发生率（长期健康度指标）
      windowCloseFailures: 0, summaryUncertified: 0, delayedCloses: 0, truncatedCalls: 0,
      lastHitRate: 0, history: []
    };
    try { return { ...base, ...JSON.parse(fs.readFileSync(this.brain.statsPath, 'utf8')) }; }
    catch { return base; }
  }

  saveStats(immediate = false) {
    this.brain.statsWriter.markDirty();
    if (immediate) {
      this.brain.statsWriter.flush();
    }
  }

  /**
   * summary=true 时只累计花费，不计入命中率。
   * 小结/合并是另一套前缀，混进主线会让命中率的数字失真。
   *
   * @param {object|null} usage provider 原始 usage
   * @param {boolean} [summary]
   * @param {string} [bucket]
   * @param {?string} [executedProvider] 审计 B3：**实际执行**这次请求的 providerId。
   *   回落到本地 SLM 或第三方端点时由 fallback-adapter 透出；主路正常时为 undefined。
   */
  track(usage, summary = false, bucket = summary ? 'summary' : 'chat', executedProvider = null) {
    const b = this.brain;
    // v2.2-c: 本地 SLM / OpenAI 兼容流式响应可能省略 usage（返回 null）；
    // 仅如实累计请求次数，不崩溃、也不伪造 0 token / 0 成本遥测或覆盖命中率。
    if (!usage || typeof usage !== 'object') {
      if (summary) {
        if (bucket === 'summary') {
          b.stats.summaryCalls = (b.stats.summaryCalls || 0) + 1;
        } else if (bucket === 'excursion') {
          b.stats.excursionCalls = (b.stats.excursionCalls || 0) + 1;
        }
      } else {
        b.stats.requests++;
      }
      b.saveStats();
      return;
    }
    /* 🔴 2026-12-01 审计 B3（P1）：两处失真，同一个根因 —— **没人问"这次到底谁回答的"**。
     *
     * ## 失真一：账单
     *   原来恒用 `b.cfg.provider`（主配置）选 Cost Strategy。
     *   回落到本地 Ollama 后按 deepseek 单价记了一笔人民币成本 —— 用户看到的是虚假账单；
     *   回落到第三方端点则记成别家的价（同样错，只是错得不那么显眼）。
     *   现在优先用 `executedProvider`。
     *
     * ## 失真二：命中率
     *   原来直读 `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`。
     *   OpenAI 标准格式把命中数放在 `prompt_tokens_details.cached_tokens` 里，
     *   直读那两个字段恒得 0/0 ⇒ 命中率被算成 0，与 `normalizeUsage` 已有的映射脱节。
     *   现在命中/未命中/输出**统一经 normalizeUsage** 取值（它只做字段映射，
     *   不做推断、不猜数字；provider 没返回就是 null）。
     *
     * ⚠️ 成本与命中率用**同一个** effectiveProvider：
     *   用 A 的口径算 token、用 B 的单价算钱，又会造出一种新的不一致。
     */
    const effectiveProvider = executedProvider
      || b.cfg.provider
      || require('./provider-policy').providerFor(b.cfg.baseURL);
    const normalized = normalizeUsage(usage, effectiveProvider);
    const hit = normalized.cacheHitTokens || 0;
    const miss = normalized.cacheMissTokens || 0;
    const out = normalized.completionTokens || 0;
    // P5-A: 成本统计由**实际执行** provider 的 Cost Strategy 决定（不再由主配置记账）。
    const providerIdForCost = effectiveProvider;
    const costStrategy = getCostStrategy(providerIdForCost);
    let c = null;
    if (costStrategy) {
      const peakValleyPrice = (b.cfg.price && (isPeakHour() ? b.cfg.price.peak : b.cfg.price.valley)) || {};
      const pricingContext = {
        ...peakValleyPrice,
        pricingVersion: (b.cfg.price && b.cfg.price.pricingVersion) || undefined
      };
      c = costStrategy.calculate(normalized, pricingContext).cost;
    }
    // E-02: 未知成本（null）不得伪装为 0 —— 不累加、history 显式记 null
    const costKnown = c !== null;
    const hitRateRatio = (hit + miss) ? hit / (hit + miss) : 0;

    let breakReason = null;
    if (miss > 0) {
      if (bucket === 'chat') {
        breakReason = b.pendingCacheBreakReason || (hit === 0 ? 'unknown' : null);
        b.pendingCacheBreakReason = null;
      } else {
        // v0.9.9: 小结/合并/成长/梦境各是独立提示词家族，不消费 chat 的缓存破坏归因
        breakReason = hit === 0 ? 'unknown' : null;
      }
    }

    b.appendTelemetry({
      timestamp: Date.now(),
      windowNo: b.memory ? b.memory.data.windowNo : 1,
      requestType: bucket,
      // 🔴 审计 B3：promptTokens 同样取归一化结果 —— 原始字段缺失时 DeepSeek 语义由
      //   normalizeUsage 内部按 hit+miss 做过算术，这里再手写一遍会两套口径。
      promptTokens: normalized.promptTokens != null ? normalized.promptTokens : (hit + miss),
      promptCacheHitTokens: hit,
      promptCacheMissTokens: miss,
      completionTokens: out,
      cacheHitRate: +(hitRateRatio.toFixed(4)),
      cacheBreakReason: breakReason
    });

    b.stats.history.push({
      t: Date.now(), hit, miss, out, cost: costKnown ? +c.toFixed(6) : null,
      rate: (hit + miss) ? +(hit / (hit + miss) * 100).toFixed(1) : 0,
      kind: bucket,
      prompt: normalized.promptTokens != null ? normalized.promptTokens : (hit + miss)
    });
    if (b.stats.history.length > 300) b.stats.history.shift();

    if (costKnown) b.stats.cost += c;
    if (summary) {
      // v0.9.9: 计数按桶如实分账 —— summaryCalls 只数「summary」小结调用；v3.x Phase 3A 新增 excursion 分桶
      if (bucket === 'summary') {
        b.stats.summaryCalls = (b.stats.summaryCalls || 0) + 1;
      } else if (bucket === 'excursion') {
        b.stats.excursionCalls = (b.stats.excursionCalls || 0) + 1;
      }
      b.stats[bucket + 'PromptTokens'] = (b.stats[bucket + 'PromptTokens'] || 0)
        + (normalized.promptTokens != null ? normalized.promptTokens : (hit + miss));
      b.stats[bucket + 'OutputTokens'] = (b.stats[bucket + 'OutputTokens'] || 0) + out;
      if (costKnown) b.stats[bucket + 'Cost'] = (b.stats[bucket + 'Cost'] || 0) + c;
    } else {
      b.stats.requests++;
      b.stats.hit += hit;
      b.stats.miss += miss;
      b.stats.out += out;
      b.stats.lastHitRate = (hit + miss) ? hit / (hit + miss) : 0;
    }
    b.saveStats();
  }

  report() {
    const b = this.brain;
    const tot = b.stats.hit + b.stats.miss;
    const m = b.memory;
    return {
      requests: b.stats.requests,
      hit: b.stats.hit,
      miss: b.stats.miss,
      out: b.stats.out,
      rate: tot ? +(b.stats.hit / tot * 100).toFixed(1) : 0,
      lastRate: +(b.stats.lastHitRate * 100).toFixed(1),
      cost: +b.stats.cost.toFixed(4),
      compressions: b.stats.compressions,
      merges: b.stats.merges || 0,
      growthCalls: b.stats.growthCalls || 0,
      growthPromptTokens: b.stats.growthPromptTokens || 0,
      growthOutputTokens: b.stats.growthOutputTokens || 0,
      growthCost: +(b.stats.growthCost || 0).toFixed(4),
      summaryCost: +(b.stats.summaryCost || 0).toFixed(4),
      mergeCost: +(b.stats.mergeCost || 0).toFixed(4),
      excursionCalls: b.stats.excursionCalls || 0,
      excursionCost: +(b.stats.excursionCost || 0).toFixed(4),
      peak: isPeakHour(),
      model: b.cfg.model,

      // 记忆状态
      windowTurns: m.data.turnsInWindow,
      windowTarget: m.windowTurns,
      windowNo: m.data.windowNo,
      totalTurns: m.data.totalTurns,
      historyLen: m.history.length,
      historyTokens: m.historyTokens(),
      segments: m.windows.length,
      memoryTokens: m.memoryTokens(),
      memoryCap: m.memoryCap,
      contextTokens: m.contextTokens(),
      selfLedgerEntries: b.selfLedger.entries.length,
      rawLedgerChars: b.selfLedger.estimatedRawChars(),
      currentSelfTokens: Math.ceil(b.selfLedger.currentSelfText().length / 2),
      birthAt: b.birthAt,
      archiveStatus: b.selfLedger.status,
      subjectState: b.subjectState ? b.subjectState.values : null,
      archiveEntries: b.experiencesArchive ? b.experiencesArchive.count() : 0,
      bridgeCount: m.history.filter(x => x.bridge).length,
      // v0.9.9 P0-2（C 半）：主链锁死导致经历溢写到 sidecar 的告警，供上层/人工检查
      archiveSpilloverCount: Array.isArray(b.archiveSpillovers) ? b.archiveSpillovers.length : 0,
      archiveSpilloverLast: (Array.isArray(b.archiveSpillovers) && b.archiveSpillovers.length)
        ? b.archiveSpillovers[b.archiveSpillovers.length - 1]
        : null
    };
  }
}

module.exports = { TelemetryTracker };
