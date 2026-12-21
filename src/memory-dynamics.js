/**
 * src/memory-dynamics.js
 * 
 * 《生物科学与数字生命的哲学范畴》
 * 零 API 成本记忆衰减与突触修剪动力学模型 (v0.9.7)
 * 
 * 核心哲学与工程边界：
 * 1. 档案不可篡改性（Archive Immutability）：遗忘绝非物理删除历史！
 *    experiences.jsonl 与底层 Evidence 永远完整保留。
 *    被衰减和修剪的仅是记忆条目的“当前可及性（Accessibility）”与 Prompt 上下文进入优先级。
 * 2. 纯本地代数运算（Zero API Cost）：
 *    基于改进型艾宾浩斯幂律方程在本地计算，严禁调用 LLM 评估“是否遗忘”。
 * 3. 缓存保护与关系时间（Relational Temporality）：
 *    动力学衰减严格且仅在窗口关闭（Window Close）边界执行一次，
 *    绝不在每条消息或对话期间随意变动记忆文本，杜绝制造额外的前缀缓存破坏。
 * 4. 三级活跃度分级与重新激活（Engram Tiers & Reactivation）：
 *    - ACTIVE: 活跃态（正常进入 Prompt Memory）
 *    - FADING: 衰退态（低优先级/概括印象）
 *    - DORMANT: 休眠态（移出活跃 Prompt 预算；遇到相关强刺激可唤醒复活）
 */

'use strict';

const { ENGRAM_TIERS } = require('./experiment-types');

const DEFAULT_DYNAMICS_CONFIG = Object.freeze({
  beta: 0.15,               // 召回增强系数
  lambda: 0.10,             // 跨窗口衰减基数
  alpha: 1.15,              // 幂律衰减指数
  activeThreshold: 0.60,    // ACTIVE 状态门限
  dormantThreshold: 0.35,   // DORMANT 状态门限
  // 🔴 D-26 深睡突触巩固：γ = 每笔巩固的留存支持系数；cap = 累计封顶。
  //   数值刻意又小又低 —— 巩固是「减缓遗忘」，不是「刻骨铭心」；调参只动这两个常量。
  dreamSupportGamma: 0.05,
  dreamSupportCap: 3,
  // v2.2.2.2.2 A2：时间分段 RIF 消退速率（suppGap >= 2 起每窗向 1.0 线性恢复步长）
  rifRecoveryPerWindow: 0.05,
  dormantWindowGap: 5,      // 进入休眠所需的未召回窗口跨度
  baseStrength: 0.50,       // 基础记忆强度初始值
  // 🔴 丙（2026-10-07）：FADING 段的截断字数。
  //
  //   ## 为什么默认仍是 60（不在这里改）
  //     本常量是**所有调用方共享的默认值**；真实生效值走 `config` 覆盖
  //     （构造器 `{...DEFAULT, ...config}`），由 brain.js 从用户配置传入。
  //     在这里改会让「没传配置」的调用方（含既有单测）行为突变 ——
  //     默认值必须稳，行为变更走显式配置。
  //
  //   ## 为什么要有这个键
  //     实测（真实数据）：5 段小结全被截成 63 字，其中一段原文 5168 字。
  //     60 字连一句完整的话都放不下，读起来是**断句碎片**而不是「渐褪」。
  //     300 字 ≈ 5~6 条核心事实，才是一次真正的「印象速写」。
  fadingMaxChars: 60,
  // v3.0 B1：提取降有效衰减率对数阻尼系数（默认 0 保既有单测与 D-011 零回归）
  decayRateKappa: 0,
  // v3.0 A3：星形胶质多日痕迹消耗增益封顶（有界工程启发初值）
  slowTraceBoostCap: 0.12,
  // v3.0 B2：睡眠双 pass 近窗跨度（createdWindow >= win - 2，含本窗及前 2 窗）
  dreamRecentWindowSpan: 2
});

/**
 * v3.0 首轮真机校准参数组（2026-12-22 实测 13 窗 / W1-W13 印痕重算标定）。
 * - 实测背景：100 轮窗口下旧印痕 retrievalCount 普遍达 7-8，且 W8-W13 初始强度 s0=0.82-0.85；
 * - 采用对数阻尼 λ_eff = λ / (1 + κ·ln(1+n)) + beta=0.08 / kappa=0.10：
 *   n=0 与旧曲线完全一致；W1/W2 旧高 n 痕不抬高（0.3544→0.3530 / 0.3739→0.3705），
 *   长窗召回仍保持单调更平缓衰减且不致永久饱和。
 * - 注：仅在程序/实验口径启用（Brain 与 PathDependency 共用），非用户配置文件键。
 */
const CALIBRATED_DYNAMICS_V30 = Object.freeze({
  beta: 0.08,
  decayRateKappa: 0.10
});

function resolveCalibratedDynamicsConfig(overrides = {}) {
  const o = (overrides && typeof overrides === 'object') ? overrides : {};
  return {
    ...CALIBRATED_DYNAMICS_V30,
    ...o,
    beta: Number.isFinite(Number(o.beta)) ? Number(o.beta) : CALIBRATED_DYNAMICS_V30.beta,
    decayRateKappa: Number.isFinite(Number(o.decayRateKappa))
      ? Math.max(0, Number(o.decayRateKappa))
      : CALIBRATED_DYNAMICS_V30.decayRateKappa
  };
}

// v3.0 A3 星形胶质多日待命痕迹（Dewa et al. 2025）：
// 三个数值均为【有界工程启发初值】（本机截至 2026-12-22 hop2 仅 3 次，尚无多日二次唤醒衰减分布，待后续校准）。
const SLOW_TRACE_DEFAULTS = Object.freeze({
  strength: 0.12,
  halfLifeDays: 7,
  minEffectiveGain: 0.005
});

// v3.0 A1 事件边界判定默认阈值（基于消息时间戳 t，绝不使用 windows[].at）：
// - interWindowGapHours=24：交界处真实跨天停聊（避开 100 轮满窗 30 秒连续聊天误断）
// - intraWindowMaxGapHours=72：取自 2026-12-22 实测 W7-W13 窗内最大停聊 P75=71.55h（7 窗样本暂定初值）
// - conceptJaccardThreshold=0.85：6 个 indexCues 容忍至多 1 个泛词重合（1-1/11=0.909）；
//   诚实说明：indexCues 是检索锚词集合代理指标，非严格主题分布 JS 散度。
const EVENT_BOUNDARY_DEFAULTS = Object.freeze({
  interWindowGapHours: 24,
  intraWindowMaxGapHours: 72,
  conceptJaccardThreshold: 0.85
});

/**
 * v3.0 A1：基于消息时间戳 t 计算本窗时间间隔统计（纯函数，绝不使用 windows[].at）。
 */
function computeWindowTimingStats(activeItems = [], prevWindowLastEventAt = null) {
  const list = Array.isArray(activeItems) ? activeItems : [];
  const realItems = list.filter((m) => m && !m.bridge && !m.synthetic && Number.isFinite(Number(m.t)));
  const allTs = realItems.map((m) => Number(m.t)).sort((a, b) => a - b);
  const userTs = realItems
    .filter((m) => m.role === 'user')
    .map((m) => Number(m.t))
    .sort((a, b) => a - b);

  const interWindowGapHours = (Number.isFinite(Number(prevWindowLastEventAt)) && userTs.length > 0)
    ? Number((Math.max(0, userTs[0] - Number(prevWindowLastEventAt)) / 3600000).toFixed(4))
    : null;

  let maxIntraWindowGapHours = 0;
  for (let i = 1; i < userTs.length; i++) {
    const gapH = Math.max(0, userTs[i] - userTs[i - 1]) / 3600000;
    if (gapH > maxIntraWindowGapHours) maxIntraWindowGapHours = gapH;
  }
  maxIntraWindowGapHours = Number(maxIntraWindowGapHours.toFixed(4));

  const windowSpanHours = allTs.length >= 2
    ? Number((Math.max(0, allTs[allTs.length - 1] - allTs[0]) / 3600000).toFixed(4))
    : 0;

  return { interWindowGapHours, maxIntraWindowGapHours, windowSpanHours };
}

/**
 * v3.0 A1：事件边界判定纯函数（时间断裂为主判据，indexCues 概念集合 Jaccard 距离为辅助门槛）。
 */
function detectEventBoundary(input = {}, thresholds = EVENT_BOUNDARY_DEFAULTS) {
  const th = { ...EVENT_BOUNDARY_DEFAULTS, ...(thresholds && typeof thresholds === 'object' ? thresholds : {}) };
  const interWindowGapHours = (input && input.interWindowGapHours !== null && input.interWindowGapHours !== undefined && Number.isFinite(Number(input.interWindowGapHours)))
    ? Number(input.interWindowGapHours)
    : null;
  const maxIntraWindowGapHours = (input && input.maxIntraWindowGapHours !== null && input.maxIntraWindowGapHours !== undefined && Number.isFinite(Number(input.maxIntraWindowGapHours)))
    ? Number(input.maxIntraWindowGapHours)
    : null;

  const timeBreak = (interWindowGapHours !== null && interWindowGapHours >= th.interWindowGapHours)
    || (maxIntraWindowGapHours !== null && maxIntraWindowGapHours >= th.intraWindowMaxGapHours);

  const normSet = (arr) => {
    const s = new Set();
    if (!Array.isArray(arr)) return s;
    for (const raw of arr) {
      const c = String(raw || '').trim().toLowerCase();
      if (c) s.add(c);
    }
    return s;
  };
  const prevSet = normSet(input && input.prevCues);
  const curSet = normSet(input && input.currentCues);

  let jaccardDistance = null;
  let topicShift = null;
  let isBoundary = false;
  let reason = 'below_time_threshold';

  if (prevSet.size > 0 && curSet.size > 0) {
    let inter = 0;
    for (const c of prevSet) {
      if (curSet.has(c)) inter++;
    }
    const union = prevSet.size + curSet.size - inter;
    jaccardDistance = union > 0 ? Number((1 - inter / union).toFixed(4)) : 0;
    topicShift = jaccardDistance >= th.conceptJaccardThreshold;
    isBoundary = Boolean(timeBreak && topicShift);
    reason = isBoundary
      ? 'time_and_concept_shift'
      : (timeBreak ? 'time_only_topic_continuous' : 'below_time_threshold');
  } else {
    isBoundary = Boolean(timeBreak);
    reason = isBoundary ? 'time_break_no_cues' : 'below_time_threshold';
  }

  return Object.freeze({
    isBoundary,
    reason,
    timeBreak: Boolean(timeBreak),
    topicShift,
    jaccardDistance,
    interWindowGapHours,
    maxIntraWindowGapHours
  });
}

/**
 * 面板 B 徽章：愿望结果三态（V3.1 §2.3 新增维度）
 * 取值域与 memory.js resolveExpectation() 的白名单**逐字对齐**，
 * 严禁在此自造新词——那会让 UI 显示出一个数据库里根本不存在的状态。
 */
const EXPECTATION_OUTCOMES = Object.freeze({
  FULFILLED: 'fulfilled',   // 已实现
  BROKEN: 'broken',         // 已破灭
  MOOT: 'moot'              // 已作废
});

/**
 * 面板 B 徽章：瞬时事件一态（V3.1 §2.3）
 * 与前两个维度正交——它不是"当前处于什么状态"，而是"刚刚发生了什么"。
 */
const REACTIVATION_EVENT = Object.freeze('REACTIVATED');

/**
 * 徽章分类（纯函数，零副作用）
 *
 * V3.1 §2.3：6+1 徽章是**三个正交维度**，不是一列六个互斥标签。
 * 把它们混成一列是 V3.0 的原始错误 —— 强度与结果本就可以同时成立
 * （一条 ACTIVE 且 fulfilled 的记忆完全正常），一列标签表达不了。
 *
 * @param {object} input
 * @param {string} [input.tier]             记忆强度态（ACTIVE / FADING / DORMANT）
 * @param {string} [input.outcome]          愿望结果态（fulfilled / broken / moot）
 * @param {boolean}[input.justReactivated]  是否刚刚被唤醒（本窗口内 reactivate 过）
 * @returns {{strength: ?string, outcome: ?string, event: ?string, badges: string[]}}
 */
function classifyBadges(input = {}) {
  const strength = ENGRAM_TIERS[String(input.tier || '')] || null;
  // 注意：EXPECTATION_OUTCOMES 的「键」是 FULFILLED/BROKEN/MOOT，「值」才是
  // fulfilled/broken/moot —— 而 data.expectations[].status 存的是**值**。
  // 所以这里必须拿值去比，不能拿键去 hasOwnProperty（那是本次实测踩到的真坑）。
  const rawOutcome = String(input.outcome || '');
  const outcome = Object.values(EXPECTATION_OUTCOMES).includes(rawOutcome) ? rawOutcome : null;
  const event = input.justReactivated === true ? REACTIVATION_EVENT : null;

  const badges = [];
  if (strength) badges.push(strength);
  if (outcome) badges.push(outcome);
  if (event) badges.push(event);
  return { strength, outcome, event, badges };
}

/**
 * 确定性代数计算：初始记忆强度 S0 ∈ [0, 1]
 */
function calculateInitialStrength(opts = {}, config = DEFAULT_DYNAMICS_CONFIG) {
  const base = config.baseStrength ?? 0.50;
  // v2.2.2.2.2 M1：放宽显著性上限至 0.35（既有调用默认 0.1 零回归）
  const salience = Math.min(0.35, Math.max(0, Number(opts.salienceBonus || 0)));
  const evidence = Math.min(0.2, Math.max(0, Number(opts.evidenceBonus || 0)));

  const s0 = base + salience + evidence;
  return Math.min(1.0, Math.max(0.1, Number(s0.toFixed(4))));
}

/**
 * v2.2.2.2.2 M1：确定性动态编码显著性计算（STC 蛋白合成触发信号）。
 * 全部输入缺失且无前向敏化时严格回落 0.10（保证既有单测零回归）；
 * 有有效信号时合成 salienceBonus ∈ [0.10, 0.35]（4 位小数，零 NaN/Infinity）。
 */
function computeEncodingSalience({ arousalVariance, windowTension, gapSurprise, forwardSensitized = false } = {}) {
  const hasVar = Number.isFinite(arousalVariance);
  const hasTen = Number.isFinite(windowTension);
  const hasGap = Number.isFinite(gapSurprise);
  const hasFwd = forwardSensitized === true;
  if (!hasVar && !hasTen && !hasGap && !hasFwd) {
    return 0.1;
  }
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const vNorm = hasVar ? clamp(arousalVariance / 30, 0, 1) : 0;
  const tNorm = hasTen ? clamp(windowTension, 0, 1) : 0;
  const gNorm = hasGap ? clamp(Math.abs(gapSurprise) / 3, 0, 1) : 0;
  // R1：下限校准为 0.10（与旧基线 S0=0.60 对齐），幅度 0.25 保持高显著上界 0.35
  const raw = 0.10 + 0.25 * (0.40 * vNorm + 0.40 * tNorm + 0.20 * gNorm);
  const bonus = hasFwd ? 0.04 : 0;
  return Number(clamp(raw + bonus, 0.10, 0.35).toFixed(4));
}

/**
 * v2.2.2.2.2 A2：时间分段 RIF 有效抑制系数纯函数（锚点语义，零写回）。
 * (trace.suppressionFactor, trace.lastSuppressedWindow) 为抑制锚点：
 * - interferenceSuppression === false 或无有效锚点或锚点 >= 1.0 → 1.0
 * - 旧快照无整数 lastSuppressedWindow → 保持锚定值（零回归）
 * - 乱序回退 (currentWindow < lastSuppressedWindow) → suppGap = 0，零 NaN / 零负回弹
 * - suppGap <= 1：短期平台，保持锚定值（关窗当拍与紧邻窗抑制完整生效）
 * - suppGap >= 2：每多经 1 窗向 1.0 线性恢复 rifRecoveryPerWindow（默认 0.05）
 */
function computeEffectiveSuppression(trace, currentWindow, config = DEFAULT_DYNAMICS_CONFIG) {
  if (config && config.interferenceSuppression === false) return 1.0;
  if (!trace || typeof trace !== 'object') return 1.0;
  const rawSupp = Number(trace.suppressionFactor);
  if (!Number.isFinite(rawSupp)) return 1.0;
  const anchor = Math.max(0.50, Math.min(1.0, rawSupp));
  if (anchor >= 1.0) return 1.0;

  const lastW = trace.lastSuppressedWindow;
  if (!Number.isInteger(lastW)) return Number(anchor.toFixed(4));

  const curW = Number.isFinite(currentWindow) ? Math.floor(currentWindow) : lastW;
  const suppGap = Math.max(0, curW - lastW);
  if (suppGap <= 1) return Number(anchor.toFixed(4));

  const rawRec = config && Number.isFinite(Number(config.rifRecoveryPerWindow))
    ? Number(config.rifRecoveryPerWindow)
    : DEFAULT_DYNAMICS_CONFIG.rifRecoveryPerWindow;
  const recovery = Math.max(0, rawRec);
  return Number(Math.min(1.0, anchor + recovery * (suppGap - 1)).toFixed(4));
}

/**
 * 改进型艾宾浩斯幂律衰减公式：S(W)
 * S(W) = clamp(S0 * (1 + β * ln(1 + retrievalCount)) * (1 + γ * dreamSupport) * (1 + captureBoost) / (1 + λ * ΔW)^α, 0, 1)
 */
function computeEngramDecay(trace, currentWindow, config = DEFAULT_DYNAMICS_CONFIG) {
  if (!trace || typeof trace !== 'object') return null;

  const s0 = trace.initialStrength ?? 0.5;
  const created = trace.createdWindow ?? 1;
  const current = Math.max(created, currentWindow ?? created);
  const deltaW = Math.max(0, current - created);
  const retrievals = Math.max(0, trace.retrievalCount || 0);

  const beta = config.beta ?? DEFAULT_DYNAMICS_CONFIG.beta;
  const lambda = config.lambda ?? DEFAULT_DYNAMICS_CONFIG.lambda;
  const alpha = config.alpha ?? DEFAULT_DYNAMICS_CONFIG.alpha;

  // 🔴 D-26：dreamSupport 是**留存支持项**（夜间巩固带来的抗衰减能力）。
  //   ⚠️ 与 retrievalCount 严格分离：retrievalCount = 她真实被召回的次数（事实，伪造即污染）；
  //   dreamSupport = 离线巩固的记账，只减缓遗忘，**绝不冒充召回**。
  //   两项都有界（cap 先截断、外层 clamp 仍在）。
  const gamma = config.dreamSupportGamma ?? DEFAULT_DYNAMICS_CONFIG.dreamSupportGamma;
  const supportCap = config.dreamSupportCap ?? DEFAULT_DYNAMICS_CONFIG.dreamSupportCap;
  const support = Math.min(supportCap, Math.max(0, Number(trace.dreamSupport) || 0));
  // v2.2.2.2.2 M1：回溯捕获抗衰减增益（有界 [0, 0.16]，与 retrievalCount 严格隔离）
  const useStc = config.synapticTaggingCapture !== false;
  const captureBoost = useStc ? Math.min(0.16, Math.max(0, Number(trace.captureBoost) || 0)) : 0;
  // v3.0 A3：星形胶质多日待命痕迹消耗增益（受 STC 开关门控，有界 [0, slowTraceBoostCap]）
  const slowCap = Math.max(0, Number.isFinite(Number(config.slowTraceBoostCap))
    ? Number(config.slowTraceBoostCap)
    : DEFAULT_DYNAMICS_CONFIG.slowTraceBoostCap);
  const slowTraceBoost = useStc
    ? Math.min(slowCap, Math.max(0, Number(trace.slowTraceBoost) || 0))
    : 0;
  // v3.0 B1：对数阻尼有效衰减率 λ_eff = λ / (1 + κ·ln(1+n))；κ=0 时与旧公式位级等价
  const rawKappa = config && Number.isFinite(Number(config.decayRateKappa))
    ? Number(config.decayRateKappa)
    : DEFAULT_DYNAMICS_CONFIG.decayRateKappa;
  const kappa = Math.max(0, rawKappa);
  const lambdaEff = kappa > 0
    ? lambda / (1 + kappa * Math.log(1 + retrievals))
    : lambda;
  const numerator = s0
    * (1 + beta * Math.log(1 + retrievals))
    * (1 + gamma * support)
    * (1 + captureBoost)
    * (1 + slowTraceBoost);
  const denominator = Math.pow(1 + lambdaEff * deltaW, alpha);
  const rawStrength = numerator / denominator;
  const baseDecayed = Math.min(1.0, Math.max(0.0, Number(rawStrength.toFixed(4))));
  // v2.2.2.2.2 M5 + A2：前摄干扰温和抑制门（锚点纯函数按窗口自发消退，有界 [0.50, 1.0]，不删历史）
  const suppressionFactor = computeEffectiveSuppression(trace, current, config);
  const currentStrength = Number((baseDecayed * suppressionFactor).toFixed(4));

  const actThresh = config.activeThreshold ?? DEFAULT_DYNAMICS_CONFIG.activeThreshold;
  const dormThresh = config.dormantThreshold ?? DEFAULT_DYNAMICS_CONFIG.dormantThreshold;
  const dormGap = config.dormantWindowGap ?? DEFAULT_DYNAMICS_CONFIG.dormantWindowGap;

  const lastRetrieved = trace.lastRetrievedWindow ?? created;
  const gap = current - lastRetrieved;

  let tier = ENGRAM_TIERS.FADING;
  if (currentStrength >= actThresh) {
    tier = ENGRAM_TIERS.ACTIVE;
  } else if (currentStrength < dormThresh && gap >= dormGap) {
    tier = ENGRAM_TIERS.DORMANT;
  } else {
    tier = ENGRAM_TIERS.FADING;
  }

  return {
    traceId: trace.traceId,
    sourceWindowNo: trace.sourceWindowNo,
    createdWindow: trace.createdWindow,
    initialStrength: s0,
    currentStrength,
    lastRetrievedWindow: lastRetrieved,
    retrievalCount: retrievals,
    tier
  };
}

/**
 * 记忆痕迹管理器 (Engram Trace Manager)
 */
class EngramTraceManager {
  constructor(config = {}) {
    this.config = { ...DEFAULT_DYNAMICS_CONFIG, ...config };
    this.traces = new Map(); // traceId -> EngramTrace
  }

  /**
   * 注册一条新的记忆印痕
   */
  registerTrace(opts = {}) {
    const traceId = opts.traceId || `tr-w${opts.createdWindow || 1}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const createdWindow = opts.createdWindow || opts.sourceWindowNo || 1;
    const initialStrength = calculateInitialStrength(opts, this.config);

    // v3.0 A3：可选挂载星形胶质多日待命痕迹（内部记账，严禁入 Prompt；旧快照缺省安全视为 null / 0）
    let slowTrace = null;
    if (opts.slowTrace && typeof opts.slowTrace === 'object') {
      const stStr = Number(opts.slowTrace.strength);
      const stHalf = Number(opts.slowTrace.halfLifeDays);
      const stAt = Number(opts.slowTrace.createdAt);
      if (Number.isFinite(stStr) && stStr > 0 && Number.isFinite(stHalf) && stHalf > 0 && Number.isFinite(stAt)) {
        const cap = this.config.slowTraceBoostCap ?? DEFAULT_DYNAMICS_CONFIG.slowTraceBoostCap;
        slowTrace = {
          strength: Number(Math.min(cap, stStr).toFixed(4)),
          halfLifeDays: stHalf,
          createdAt: stAt,
          consumed: false,
          consumedWindow: null
        };
      }
    }

    const trace = {
      traceId,
      sourceWindowNo: opts.sourceWindowNo || createdWindow,
      createdWindow,
      initialStrength,
      currentStrength: initialStrength,
      lastRetrievedWindow: createdWindow,
      retrievalCount: 0,
      // 🔴 D-26：夜间巩固记账（有界）+ 同窗去重水位。旧快照无此字段 ⇒ 视为 0 / 未巩固。
      dreamSupport: 0,
      lastConsolidatedWindow: null,
      // v2.2.2.2.2 M1/M5 内部可塑性记账字段（严格 subjectAccessible = false，旧快照缺省兼容）
      captureCount: 0,
      captureBoost: 0,
      lastCapturedWindow: null,
      awakeTaggedWindow: Number.isFinite(opts.awakeTaggedWindow) ? opts.awakeTaggedWindow : null,
      // v3.0 A3：星形胶质多日痕迹记账字段（严格 subjectAccessible = false）
      slowTrace,
      slowTraceBoost: 0,
      suppressionFactor: 1.0,
      lastSuppressedWindow: null,
      tier: initialStrength >= this.config.activeThreshold ? ENGRAM_TIERS.ACTIVE : ENGRAM_TIERS.FADING,
      contentRef: opts.contentRef || null
    };

    this.traces.set(traceId, trace);
    return trace;
  }

  getTrace(traceId) {
    return this.traces.get(traceId) || null;
  }

  getAllTraces() {
    return Array.from(this.traces.values());
  }

  /**
   * 在 Window Close 边界统一执行衰减（兼容单参调用；支持 M5 温和前摄干扰抑制门）
   */
  decayAll(currentWindow, opts = {}) {
    const changedTraces = [];
    const tierCounts = { ACTIVE: 0, FADING: 0, DORMANT: 0 };
    const win = Number.isFinite(currentWindow) ? Math.floor(currentWindow) : 1;

    const applySuppress = Boolean(opts && opts.interferenceSuppression === true);
    const targetSuppressWindows = new Set();
    if (applySuppress) {
      for (const w of (Array.isArray(opts.supersededWindows) ? opts.supersededWindows : [])) {
        if (Number.isInteger(w) && w > 0) targetSuppressWindows.add(w);
      }
      for (const w of (Array.isArray(opts.mootWindows) ? opts.mootWindows : [])) {
        if (Number.isInteger(w) && w > 0) targetSuppressWindows.add(w);
      }
      // v3.0 A1：跨事件边界对紧邻上一窗施加温和抑制（仍严格受 M5 开关与 R4 防自抑制兜底约束）
      for (const w of (Array.isArray(opts.boundaryWindows) ? opts.boundaryWindows : [])) {
        if (Number.isInteger(w) && w > 0) targetSuppressWindows.add(w);
      }
      // R4 最后一道硬兜底：绝不抑制正在关闭的当前窗口自身
      targetSuppressWindows.delete(win);
    }

    const effectiveConfig = opts && typeof opts.interferenceSuppression === 'boolean'
      ? { ...this.config, interferenceSuppression: opts.interferenceSuppression }
      : this.config;

    for (const [id, trace] of this.traces.entries()) {
      const prevTier = trace.tier;
      let workingTrace = trace;
      const srcWin = trace.sourceWindowNo ?? trace.createdWindow;
      if (applySuppress && targetSuppressWindows.has(srcWin) && trace.lastSuppressedWindow !== win) {
        const prevEff = computeEffectiveSuppression(trace, win, effectiveConfig);
        const nextSupp = Number(Math.max(0.50, prevEff * 0.85).toFixed(4));
        workingTrace = {
          ...trace,
          suppressionFactor: nextSupp,
          lastSuppressedWindow: win
        };
      }
      const updated = computeEngramDecay(workingTrace, currentWindow, effectiveConfig);
      this.traces.set(id, { ...workingTrace, ...updated });

      tierCounts[updated.tier] = (tierCounts[updated.tier] || 0) + 1;
      if (prevTier !== updated.tier) {
        changedTraces.push({
          traceId: id,
          fromTier: prevTier,
          toTier: updated.tier,
          strength: updated.currentStrength
        });
      }
    }

    return {
      windowNo: currentWindow,
      totalTraces: this.traces.size,
      tierCounts,
      changedTraces,
      parameterSnapshot: { ...effectiveConfig }
    };
  }

  /**
   * v2.2.2.2.2 M1：邻窗回溯捕获（Synaptic Tagging & Capture）。
   * 仅当高显著性窗口（triggerSalience >= 0.25）关闭时，对前 1~2 窗或显式邻窗中
   * 处于 FADING 或低强度 ACTIVE（< 0.75）的既有印痕施加以 0.08 为步长、0.16 封顶的
   * 有界抗衰减捕获增益（绝不伪造 retrievalCount）。
   */
  applyRetroactiveCapture(closedWindowNo, triggerSalience, neighborWindowNos = []) {
    if (!Number.isFinite(triggerSalience) || triggerSalience < 0.25) {
      return { captured: [], skipped: 0 };
    }
    const win = Number.isFinite(closedWindowNo) ? Math.floor(closedWindowNo) : 1;
    const targetWindows = new Set([win - 1, win - 2]);
    if (Array.isArray(neighborWindowNos)) {
      for (const n of neighborWindowNos) {
        if (Number.isInteger(n) && n > 0) targetWindows.add(n);
      }
    }
    targetWindows.delete(win);

    const captured = [];
    let skipped = 0;
    for (const [id, trace] of this.traces.entries()) {
      if (!trace) continue;
      const srcWin = trace.sourceWindowNo ?? trace.createdWindow;
      if (!targetWindows.has(srcWin)) continue;
      const isWeakOrFading = trace.tier === ENGRAM_TIERS.FADING
        || (trace.tier === ENGRAM_TIERS.ACTIVE && (Number(trace.currentStrength) || 0) < 0.75);
      if (!isWeakOrFading) {
        skipped++;
        continue;
      }
      const prevCount = Math.max(0, Number(trace.captureCount) || 0);
      const prevBoost = Math.max(0, Number(trace.captureBoost) || 0);
      if (trace.lastCapturedWindow === win || prevCount >= 2 || prevBoost >= 0.16) {
        skipped++;
        continue;
      }
      const nextCount = Math.min(2, prevCount + 1);
      const nextBoost = Number(Math.min(0.16, prevBoost + 0.08).toFixed(4));
      this.traces.set(id, {
        ...trace,
        captureCount: nextCount,
        captureBoost: nextBoost,
        lastCapturedWindow: win
      });
      captured.push(id);
    }
    return { captured, skipped };
  }

  /**
   * v2.2.2.2.2 M1：清醒期尖波涟漪打标（Awake SPW-R Tagging）——
   * 仅记账不改 tier（严守前缀缓存），供后续真实睡眠梦境优先巩固。
   */
  markAwakeTagged(traceId, currentWindow) {
    const trace = this.traces.get(traceId);
    if (!trace) return null;
    const win = Number.isFinite(currentWindow) ? Math.floor(currentWindow) : (trace.createdWindow || 1);
    const updated = { ...trace, awakeTaggedWindow: win };
    this.traces.set(traceId, updated);
    return updated;
  }

  /**
   * 🔴 D-26：深睡突触巩固（Dream Consolidation）—— 梦真实发生时，对本窗真实活跃的
   *   记忆印痕做**有界的抗衰减加固**。
   *
   *   ## 不变式（用户拍板：只强化抗衰减能力，绝不借梦境伪造记忆事实）
   *   1. 只动**既有真实 trace** 的记账字段 dreamSupport —— 不新建、不删除（D-005）、
   *      不动 contentRef 与内容本体；
   *   2. **绝不加 retrievalCount** —— 那是「她真实被召回过」的事实计数，梦里重放不是召回，
   *      加了就是伪造她的经历（对应 dream-system 的 DREAM_GENERATED_ARTIFACT 不冒充亲历）；
   *   3. **只记账不结算**：当场零重算 strength / tier（同 reactivate 的护缓存铁律），
   *      效果统一在关窗 decayAll() 显现；
   *   4. **选择零梦境内容参与**：候选 = 本窗真实活跃（retrievalCount > 0 或本窗新建或清醒打标），
   *      按确定性排序取 Top-N —— 梦不能「挑」记忆，选择判据全部是真实数据；
   *   5. 同窗去重（一条印痕一窗最多 +1，水位 lastConsolidatedWindow）+ 累计封顶（dreamSupportCap）。
   *
   * @param {number} currentWindow 当前窗口号
   * @param {{topN?: number, synapticTaggingCapture?: boolean}} [opts]
   * @returns {{consolidated: string[], skipped: number}} 巩固了哪些 traceId（可审计）
   */
  consolidateByDream(currentWindow, opts = {}) {
    const topN = Math.max(1, Math.min(5, Number(opts && opts.topN) || 3));
    const cap = this.config.dreamSupportCap ?? DEFAULT_DYNAMICS_CONFIG.dreamSupportCap;
    const win = Number.isFinite(currentWindow) ? currentWindow : 1;
    const useAwakeTag = Boolean((opts && opts.synapticTaggingCapture !== undefined)
      ? opts.synapticTaggingCapture
      : this.config.synapticTaggingCapture);
    const candidates = this.getAllTraces()
      .filter((t) => t && ((Number(t.retrievalCount) || 0) > 0 || t.createdWindow === win || (useAwakeTag && t.awakeTaggedWindow === win)))
      .filter((t) => (Number(t.dreamSupport) || 0) < cap)
      .filter((t) => t.lastConsolidatedWindow !== win)   // 同窗去重（D-23 同款）
      .sort((a, b) => {
        if (useAwakeTag) {
          const aTag = a.awakeTaggedWindow === win ? 1 : 0;
          const bTag = b.awakeTaggedWindow === win ? 1 : 0;
          if (bTag !== aTag) return bTag - aTag;
        }
        return (Number(b.retrievalCount) || 0) - (Number(a.retrievalCount) || 0)
          || (Number(b.currentStrength) || 0) - (Number(a.currentStrength) || 0)
          || String(a.traceId).localeCompare(String(b.traceId));
      });
    // v3.0 B2：新旧记忆双 pass 分名额（近窗先拿名额、远窗保底 1 席、互为回补，绝不建图谱边）
    const rawSpan = (opts && opts.recentWindowSpan !== undefined && opts.recentWindowSpan !== null)
      ? Number(opts.recentWindowSpan)
      : (this.config.dreamRecentWindowSpan ?? DEFAULT_DYNAMICS_CONFIG.dreamRecentWindowSpan);
    const recentSpan = (Number.isInteger(rawSpan) && rawSpan >= 0)
      ? rawSpan
      : DEFAULT_DYNAMICS_CONFIG.dreamRecentWindowSpan;
    const recentCutoff = win - recentSpan;
    const recentPool = [];
    const remotePool = [];
    for (const t of candidates) {
      const createdW = t.createdWindow ?? t.sourceWindowNo ?? 1;
      if (createdW >= recentCutoff) {
        recentPool.push(t);
      } else {
        remotePool.push(t);
      }
    }
    const remoteReserve = (topN >= 2 && remotePool.length > 0) ? 1 : 0;
    const recentQuota = Math.max(0, topN - remoteReserve);
    const pickedRecent = recentPool.slice(0, recentQuota);
    const remaining = Math.max(0, topN - pickedRecent.length);
    const pickedRemote = remotePool.slice(0, remaining);
    const picked = [...pickedRecent, ...pickedRemote];
    for (const t of picked) {
      this.traces.set(t.traceId, {
        ...t,
        dreamSupport: Math.min(cap, (Number(t.dreamSupport) || 0) + 1),
        lastConsolidatedWindow: win
      });
    }
    return {
      consolidated: picked.map((t) => t.traceId),
      recentConsolidated: pickedRecent.map((t) => t.traceId),
      remoteConsolidated: pickedRemote.map((t) => t.traceId),
      skipped: Math.max(0, candidates.length - picked.length)
    };
  }

  /**
   * 重新激活一条记忆印痕 (Reactivation)
   */
  reactivate(traceId, currentWindow, opts = {}) {
    const trace = this.traces.get(traceId);
    if (!trace) return null;

    trace.retrievalCount = (trace.retrievalCount || 0) + 1;
    trace.lastRetrievedWindow = currentWindow;
    const curWin = Number.isFinite(currentWindow) ? Math.floor(currentWindow) : (trace.lastRetrievedWindow ?? trace.createdWindow ?? 1);
    const prevEff = computeEffectiveSuppression(trace, curWin, this.config);
    if (prevEff < 1.0) {
      const nextSupp = Number(Math.min(1.0, prevEff + 0.15).toFixed(4));
      trace.suppressionFactor = nextSupp;
      // 🔴 关键防坑：不刷新锚定窗口 → 已算进 suppressionFactor 的自发回弹会被重复计算
      trace.lastSuppressedWindow = nextSupp >= 1.0 ? null : curWin;
    }

    // v3.0 A3：跨窗首次二次提取一次性消耗星形胶质多日痕迹（受 STC 开关门控；严守 D-23 不改 tier、不额外加 retrievalCount）
    if (
      this.config.synapticTaggingCapture !== false &&
      trace.slowTrace &&
      trace.slowTrace.consumed !== true &&
      curWin > (trace.createdWindow || 1) &&
      Number.isFinite(Number(trace.slowTrace.createdAt)) &&
      Number(trace.slowTrace.strength) > 0 &&
      Number(trace.slowTrace.halfLifeDays) > 0
    ) {
      const now = Number.isFinite(Number(opts && opts.now)) ? Number(opts.now) : Date.now();
      const elapsedDays = Math.max(0, (now - Number(trace.slowTrace.createdAt)) / 86400000);
      const effectiveGain = Number(trace.slowTrace.strength) * Math.pow(0.5, elapsedDays / Number(trace.slowTrace.halfLifeDays));
      const slowCap = this.config.slowTraceBoostCap ?? DEFAULT_DYNAMICS_CONFIG.slowTraceBoostCap;
      if (effectiveGain >= SLOW_TRACE_DEFAULTS.minEffectiveGain) {
        const prevBoost = Math.max(0, Number(trace.slowTraceBoost) || 0);
        trace.slowTraceBoost = Number(Math.min(slowCap, prevBoost + effectiveGain).toFixed(4));
      }
      trace.slowTrace = {
        ...trace.slowTrace,
        consumed: true,
        consumedWindow: curWin
      };
    }

    // 🔴 D-23：只记账，**不重算 tier**（护前缀缓存铁律）。
    //
    //   原实现在这里调 computeEngramDecay 并写回 tier —— 那会在**对话中途**
    //   改变 systemText（FADING→ACTIVE 跳变 = prompt 突变 = 破缓存）。
    //   实测（真实数据）：跳变那一轮 systemText 出现变化，前缀缓存全失。
    //
    //   现在：retrievalCount / lastRetrievedWindow 是**账本**，不进 prompt；
    //   tier 的变化统一在关窗 decayAll() 时结算（那时 system 本来就要刷新）。
    //   ⚠️ 这与 tierForDisplay 的注释一致：「tierForPrompt = trace.tier，
    //      只在关窗 decayAll() 时写定，进 Prompt 永不变化（护前缀缓存）」。
    const result = { ...trace };
    this.traces.set(traceId, result);
    return result;
  }

  /**
   * 过滤活跃态记忆（用于构建 Prompt Context）
   */
  getActiveTraces() {
    return Array.from(this.traces.values()).filter(t => t.tier === ENGRAM_TIERS.ACTIVE);
  }

  getFadingTraces() {
    return Array.from(this.traces.values()).filter(t => t.tier === ENGRAM_TIERS.FADING);
  }

  getDormantTraces() {
    return Array.from(this.traces.values()).filter(t => t.tier === ENGRAM_TIERS.DORMANT);
  }

  /**
   * 面板 B 专用：实时重算某条印痕的当前态，**零写盘、零改内存**。
   *
   * 双读路径（本轮新增，V3.1 §3）：
   *   - tierForPrompt  = trace.tier，只在关窗 decayAll() 时写定，进 Prompt 永不变化（护前缀缓存）
   *   - tierForDisplay = 本方法，纯算不落盘，只给人看
   *
   * 之所以敢这么做：computeEngramDecay() 是**纯函数**（只读 trace 不写回），
   * 破缓存的是"改变进 Prompt 的文本"，不是"重算一个数给人看"。
   *
   * @param {string} traceId
   * @param {number} currentWindow 观察时刻的窗口号（不传则用 trace.createdWindow）
   * @returns {object|null} { traceId, tierForDisplay, currentStrength, ... }；traceId 不存在返回 null
   */
  tierForDisplay(traceId, currentWindow) {
    const trace = this.traces.get(traceId);
    if (!trace) return null;
    const w = Number.isFinite(currentWindow) ? currentWindow : trace.createdWindow;
    const computed = computeEngramDecay(trace, w, this.config);
    if (!computed) return null;
    return {
      ...computed,
      // 面板 A 的定值一并带出，便于 UI 同屏对照「她以为的」与「实际的」
      tierForPrompt: trace.tier,
      // 两者不一致 = 记忆已跨过一个关窗边界但 decayAll 尚未执行（正常只在关窗前的那段窗口内出现）
      driftedFromPrompt: computed.tier !== trace.tier
    };
  }

  /**
   * 面板 B 专用：批量实时重算全部印痕的当前态，**零写盘、零改内存**。
   * 与 tierForDisplay 同源，区别只是省掉逐条 Map 查找。
   */
  tiersForDisplay(currentWindow) {
    const out = [];
    for (const [id, trace] of this.traces.entries()) {
      const computed = computeEngramDecay(trace, currentWindow, this.config);
      if (!computed) continue;
      out.push({
        ...computed,
        tierForPrompt: trace.tier,
        driftedFromPrompt: computed.tier !== trace.tier
      });
    }
    return out;
  }

  /**
   * 导出快照（用于落盘至 experiences.jsonl 的 memory_dynamics_snapshot 记录）
   */
  exportSnapshot(currentWindow) {
    return {
      windowNo: currentWindow,
      totalTraces: this.traces.size,
      traces: Array.from(this.traces.values()),
      config: { ...this.config },
      exportedAt: Date.now()
    };
  }

  /**
   * 从快照恢复（用于 Replay 或冷启动）
   */
  restoreFromSnapshot(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.traces)) return false;
    this.traces.clear();
    for (const t of snapshot.traces) {
      if (t && t.traceId) {
        this.traces.set(t.traceId, { ...t });
      }
    }
    if (snapshot.config) {
      this.config = { ...DEFAULT_DYNAMICS_CONFIG, ...snapshot.config };
    }
    return true;
  }
}

module.exports = {
  DEFAULT_DYNAMICS_CONFIG,
  CALIBRATED_DYNAMICS_V30,
  resolveCalibratedDynamicsConfig,
  SLOW_TRACE_DEFAULTS,
  EVENT_BOUNDARY_DEFAULTS,
  computeWindowTimingStats,
  detectEventBoundary,
  EXPECTATION_OUTCOMES,
  REACTIVATION_EVENT,
  calculateInitialStrength,
  computeEncodingSalience,
  classifyBadges,
  computeEffectiveSuppression,
  computeEngramDecay,
  EngramTraceManager
};
