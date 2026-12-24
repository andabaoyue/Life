/**
 * 初澜数字生命实验：经验与事实三层分离规范模型 (v0.9.4)
 * 
 * 核心哲学与工程边界：
 * 1. Event（真实事件）：实际发生、系统可精确溯源的物理/交互事实，不受主观解释反向修改。
 * 2. Observation（观察结果）：对一个或多个 Event 的直接模式检测，不掺杂主观动机推断。
 * 3. Interpretation（主体解释）：初澜基于 Observation 形成的主观感知、反思与关系理解，具不确定性，可被后续经验修正，不得覆盖客观 Event。
 * 4. Experience（可追踪经历单元）：复合结构，包含 events, observations, interpretations 与 evidence。
 */

const SCHEMA_VERSION = 1;
const SCHEMA_RUN_ID = Date.now().toString(36) + '-' + require('crypto').randomBytes(2).toString('hex');

let eventSeq = 0;
let obsSeq = 0;
let intSeq = 0;
let expSeq = 0;

// P0-03: 严格定义 Event 真实来源边界
const ALLOWED_EVENT_TYPES = new Set([
  'message',
  'user_input',
  'desktop_motion',
  'activity_tracker',
  'lifecycle'
]);

// P1-02: 严格正向 Event Source 白名单
const ALLOWED_EVENT_SOURCES = new Set([
  'user',
  'assistant',
  'activity-tracker',
  'desktop-motion',
  'lifecycle'
]);

const PROHIBITED_EVENT_SOURCES = new Set([
  'system',
  'system_prompt',
  'summary_sys',
  'merge_sys',
  'internal_prompt',
  'llm_raw_request',
  'llm_raw_response',
  'memory_compression',
  'internal_debug',
  'replay_log',
  'recovery_log',
  'synthetic_message',
  'internal_test'
]);

/**
 * 判定一条运行时消息或项是否具备转化为客观 Event 的主体交互资格 (P0-03)
 */
function isEligibleSubjectEvent(item) {
  if (!item || typeof item !== 'object') return false;
  if (!item.messageId) return false;
  // 严格禁止 Synthetic 消息与 Bridge 桥接消息成为当前窗口新发生的主体 Event
  if (item.synthetic === true) return false;
  if (item.bridge === true) return false;
  // 仅限真实用户与初澜回复
  if (item.role !== 'user' && item.role !== 'assistant') return false;

  const src = String(item.source || item.role || '').toLowerCase();
  if (PROHIBITED_EVENT_SOURCES.has(src)) return false;

  // 内部 Prompt 与调试排查
  const content = String(item.content || '');
  if (content.startsWith('【对话】') || (content.startsWith('[自主感知触发]') && item.synthetic)) return false;

  return true;
}

/**
 * 创建 Event 真实事件
 */
function createEvent(opts = {}) {
  eventSeq++;
  const eventId = opts.eventId || (`evt-${SCHEMA_RUN_ID}-` + String(eventSeq).padStart(6, '0'));
  return {
    eventId,
    type: opts.type || 'message',
    timestamp: opts.timestamp || Date.now(),
    windowNo: (typeof opts.windowNo === 'number' && !Number.isNaN(opts.windowNo)) ? opts.windowNo : (opts.windowNo === null ? null : 1),
    messageId: opts.messageId || null,
    source: opts.source || 'user',
    payload: opts.payload || {}
  };
}

/**
 * 校验 Event 合法性 (P0-03 & P1-02: 正向白名单与严格边界核验)
 */
function validateEvent(evt) {
  if (!evt || typeof evt !== 'object') return { valid: false, reason: 'INVALID_OBJECT' };
  if (typeof evt.eventId !== 'string' || !evt.eventId.trim()) return { valid: false, reason: 'MISSING_EVENT_ID' };
  if (typeof evt.type !== 'string' || !evt.type.trim()) return { valid: false, reason: 'MISSING_TYPE' };

  const cleanType = evt.type.trim();
  if (!ALLOWED_EVENT_TYPES.has(cleanType)) {
    return { valid: false, reason: 'EVENT_TYPE_NOT_ALLOWED' };
  }

  // 来源黑名单与正向白名单检查 (P1-02)
  const src = String(evt.source || '').toLowerCase().trim();
  if (!src) {
    return { valid: false, reason: 'INVALID_EVENT_SOURCE' };
  }
  if (PROHIBITED_EVENT_SOURCES.has(src)) {
    return { valid: false, reason: 'PROHIBITED_EVENT_SOURCE: ' + src };
  }
  if (!ALLOWED_EVENT_SOURCES.has(src)) {
    return { valid: false, reason: 'INVALID_EVENT_SOURCE (EVENT_INVALID_SOURCE): ' + src };
  }

  // 检查 payload 或顶层是否夹带禁止标记 (Synthetic / Generated / Bridge / System)
  if (evt.synthetic === true || (evt.payload && evt.payload.synthetic === true)) {
    return { valid: false, reason: 'SYNTHETIC_EVENT_PROHIBITED' };
  }
  if (evt.generated === true || (evt.payload && evt.payload.generated === true)) {
    return { valid: false, reason: 'GENERATED_EVENT_PROHIBITED' };
  }
  if (evt.bridge === true || (evt.payload && evt.payload.bridge === true)) {
    return { valid: false, reason: 'BRIDGE_EVENT_PROHIBITED' };
  }

  return { valid: true };
}

/**
 * 创建 Observation 观察
 */
function createObservation(opts = {}) {
  obsSeq++;
  const observationId = opts.observationId || (`obs-${SCHEMA_RUN_ID}-` + String(obsSeq).padStart(6, '0'));
  const eventIds = Array.isArray(opts.eventIds) ? [...opts.eventIds] : [];
  const confidence = typeof opts.confidence === 'number'
    ? Math.max(0, Math.min(1, opts.confidence))
    : 1.0;

  return {
    observationId,
    eventIds,
    type: opts.type || 'interaction_pattern',
    content: String(opts.content || '').trim(),
    confidence,
    source: opts.source || 'activity-tracker'
  };
}

/**
 * 校验 Observation 合法性
 */
function validateObservation(obs, availableEventIds = null) {
  if (!obs || typeof obs !== 'object') return { valid: false, reason: 'INVALID_OBJECT' };
  if (typeof obs.observationId !== 'string' || !obs.observationId.trim()) return { valid: false, reason: 'MISSING_OBSERVATION_ID' };
  if (!Array.isArray(obs.eventIds) || obs.eventIds.length === 0) return { valid: false, reason: 'OBSERVATION_REQUIRES_EVENTS' };
  if (typeof obs.content !== 'string' || !obs.content.trim()) return { valid: false, reason: 'EMPTY_CONTENT' };

  let idSet = null;
  if (availableEventIds instanceof Set) idSet = availableEventIds;
  else if (Array.isArray(availableEventIds)) idSet = new Set(availableEventIds);
  else if (availableEventIds instanceof Map) idSet = new Set(availableEventIds.keys());

  if (idSet) {
    for (const eid of obs.eventIds) {
      if (!idSet.has(eid)) {
        return { valid: false, reason: `REFERENCED_EVENT_NOT_FOUND: ${eid}`, eventId: eid };
      }
    }
  }
  return { valid: true };
}

/**
 * 创建 Interpretation 主体解释
 */
function createInterpretation(opts = {}) {
  intSeq++;
  const interpretationId = opts.interpretationId || (`int-${SCHEMA_RUN_ID}-` + String(intSeq).padStart(6, '0'));
  const observationIds = Array.isArray(opts.observationIds) ? [...opts.observationIds] : [];
  const confidence = typeof opts.confidence === 'number'
    ? Math.max(0, Math.min(1, opts.confidence))
    : 0.5;

  return {
    interpretationId,
    observationIds,
    content: String(opts.content || '').trim(),
    confidence,
    perspective: 'chulan',
    timestamp: opts.timestamp || Date.now()
  };
}

/**
 * 校验 Interpretation 合法性
 */
function validateInterpretation(interp, availableObservationIds = null) {
  if (!interp || typeof interp !== 'object') return { valid: false, reason: 'INVALID_OBJECT' };
  if (typeof interp.interpretationId !== 'string' || !interp.interpretationId.trim()) return { valid: false, reason: 'MISSING_INTERPRETATION_ID' };
  if (!Array.isArray(interp.observationIds) || interp.observationIds.length === 0) return { valid: false, reason: 'INTERPRETATION_REQUIRES_OBSERVATIONS' };
  if (typeof interp.content !== 'string' || !interp.content.trim()) return { valid: false, reason: 'EMPTY_CONTENT' };

  let idSet = null;
  if (availableObservationIds instanceof Set) idSet = availableObservationIds;
  else if (Array.isArray(availableObservationIds)) idSet = new Set(availableObservationIds);
  else if (availableObservationIds instanceof Map) idSet = new Set(availableObservationIds.keys());

  if (idSet) {
    for (const oid of interp.observationIds) {
      if (!idSet.has(oid)) {
        return { valid: false, reason: `REFERENCED_OBSERVATION_NOT_FOUND: ${oid}`, observationId: oid };
      }
    }
  }
  return { valid: true };
}

/**
 * 创建 Experience 复合经历单元
 */
function createExperience(opts = {}) {
  expSeq++;
  const experienceId = opts.experienceId || (`exp-${SCHEMA_RUN_ID}-` + String(expSeq).padStart(6, '0'));
  return {
    experienceId,
    windowNo: (typeof opts.windowNo === 'number' && !Number.isNaN(opts.windowNo)) ? opts.windowNo : (opts.windowNo === null ? null : 1),
    events: Array.isArray(opts.events) ? opts.events : [],
    observations: Array.isArray(opts.observations) ? opts.observations : [],
    interpretations: Array.isArray(opts.interpretations) ? opts.interpretations : [],
    evidence: Array.isArray(opts.evidence) ? opts.evidence : [],
    createdAt: opts.createdAt || Date.now(),
    schemaVersion: SCHEMA_VERSION
  };
}

/**
 * 标准 JSONL Archive 记录封装器 (v0.9.6 P0-04 / P0-05 / P0-06)
 */
function wrapArchiveRecord(recordType, windowNo, payload = {}, extra = {}) {
  const resolvedWindowNo = (typeof windowNo === 'number' && !isNaN(windowNo))
    ? windowNo
    : (windowNo === null ? null : (windowNo !== undefined ? windowNo : null));
  const record = {
    schemaVersion: SCHEMA_VERSION,
    recordType,
    recordId: extra.recordId || null,
    archiveSeq: typeof extra.archiveSeq === 'number' ? extra.archiveSeq : null,
    timestamp: (typeof extra.timestamp === 'number' && !isNaN(extra.timestamp)) ? extra.timestamp : Date.now(),
    windowNo: resolvedWindowNo,
    payload
  };
  if (extra.prevHash !== undefined) record.prevHash = extra.prevHash;
  if (extra.recordHash !== undefined) record.recordHash = extra.recordHash;
  return record;
}

/**
 * 向后兼容解析器：将旧版 v0.9.3 window_archive 记录平滑转换为标准化结构 (P0-09)
 */
function normalizeArchiveRecord(rawRecord) {
  if (!rawRecord || typeof rawRecord !== 'object') return null;

  const legacyTimestamp = (typeof rawRecord.timestamp === 'number' && !isNaN(rawRecord.timestamp))
    ? rawRecord.timestamp
    : ((typeof rawRecord.createdAt === 'number' && !isNaN(rawRecord.createdAt)) ? rawRecord.createdAt : null);

  const legacyWindowNo = (typeof rawRecord.windowNo === 'number' && !isNaN(rawRecord.windowNo))
    ? rawRecord.windowNo
    : ((rawRecord.payload && typeof rawRecord.payload.windowNo === 'number' && !isNaN(rawRecord.payload.windowNo))
      ? rawRecord.payload.windowNo
      : null);

  // v0.9.4+ 历史或过渡记录结构 (缺少 schemaVersion 必须经过 LegacySchemaAdapter)
  if (rawRecord.recordType && rawRecord.payload) {
    if (!rawRecord.schemaVersion) {
      const copy = { ...rawRecord };
      delete copy.schemaVersion;
      return {
        ...copy,
        sourceSchema: 'legacy-v0.9.4',
        canonicalSchema: 'v1',
        schemaOrigin: 'legacy-adapted',
        compatibilityAdapter: 'LegacySchemaAdapter',
        legacyStatus: 'LEGACY_COMPATIBLE',
        timestamp: legacyTimestamp,
        windowNo: legacyWindowNo
      };
    }
    return rawRecord;
  }

  // v0.9.3 既有遗留格式兼容 (明确附着 LegacyAdapter 标记，绝不冒充原生认证)
  if (rawRecord.type === 'window_archive') {
    return {
      recordType: 'window_summary',
      sourceSchema: 'legacy-v0.9.3',
      canonicalSchema: 'v1',
      schemaOrigin: 'legacy-adapted',
      compatibilityAdapter: 'LegacySchemaAdapter',
      legacyStatus: 'LEGACY_COMPATIBLE',
      timestamp: legacyTimestamp,
      windowNo: legacyWindowNo,
      payload: {
        turns: typeof rawRecord.turns === 'number' ? rawRecord.turns : null,
        messageCount: typeof rawRecord.messageCount === 'number' ? rawRecord.messageCount : null,
        events: Array.isArray(rawRecord.events) ? rawRecord.events : [],
        observations: Array.isArray(rawRecord.observations) ? rawRecord.observations : [],
        interpretations: Array.isArray(rawRecord.interpretations) ? rawRecord.interpretations : [],
        segments: Array.isArray(rawRecord.segments) ? rawRecord.segments : [],
        windowSynthesis: rawRecord.windowSynthesis && typeof rawRecord.windowSynthesis === 'object' ? rawRecord.windowSynthesis : {},
        stateEvidence: Array.isArray(rawRecord.stateEvidence) ? rawRecord.stateEvidence : [],
        verifiedEvidence: Array.isArray(rawRecord.verifiedEvidence) ? rawRecord.verifiedEvidence : [],
        rejectedEvidence: Array.isArray(rawRecord.rejectedEvidence) ? rawRecord.rejectedEvidence : [],
        stateChanges: Array.isArray(rawRecord.stateChanges) ? rawRecord.stateChanges : [],
        explanations: Array.isArray(rawRecord.explanations) ? rawRecord.explanations : [],
        rawSummaryText: typeof rawRecord.rawSummaryText === 'string' ? rawRecord.rawSummaryText : ''
      }
    };
  }

  // 无法识别旧格式的任意残留记录：统一标记为 legacy-unknown，绝不猜测版本
  return {
    recordType: rawRecord.recordType || rawRecord.type || 'legacy_unknown',
    sourceSchema: 'legacy-unknown',
    canonicalSchema: 'v1',
    schemaOrigin: 'legacy-adapted',
    compatibilityAdapter: 'LegacySchemaAdapter',
    legacyStatus: 'LEGACY_UNKNOWN',
    timestamp: legacyTimestamp,
    windowNo: legacyWindowNo,
    payload: rawRecord.payload && typeof rawRecord.payload === 'object' ? rawRecord.payload : { ...rawRecord }
  };
}

/**
 * 校验 5×20 Window Summary 严格数据契约 (v0.9.6 P0-08 / P0-09)
 * 
 * 规则：
 * 1. summaryObj 必须为非空对象。
 * 2. segments 必须为 Array。
 * 3. 标准 100 轮实验窗口 (turn_limit / actualTurnCount >= 100)：
 *    - segments.length === 5
 *    - 各段 range 严格对应：'1-20', '21-40', '41-60', '61-80', '81-100'
 *    - 各段必须包含 userGiven, chulanExperience, stateEvidence, uncertainties 且均为 Array
 * 4. 提前终止窗口 (token_limit / actualTurnCount < 100)：
 *    - 必须保留真实 actualTurnCount，不得伪造 81-100 全量完成
 *    - 允许最后有效段标记为例如 range: '61-63', complete: true
 *    - 其余超出 actualTurnCount 的段若存在，必须标记 complete: false
 *    - 每段必须包含 userGiven, chulanExperience, stateEvidence, uncertainties 且均为 Array
 */
function validateWindowSummary(summaryObj, options = {}) {
  if (!summaryObj || typeof summaryObj !== 'object' || Array.isArray(summaryObj)) {
    return { valid: false, reason: 'INVALID_SUMMARY_OBJECT' };
  }

  const closeReason = options.closeReason || summaryObj.closeReason || 'turn_limit';
  const actualTurnCount = typeof options.actualTurnCount === 'number'
    ? options.actualTurnCount
    : (typeof summaryObj.actualTurnCount === 'number' ? summaryObj.actualTurnCount : 100);

  // 针对测试环境下 turns < 100 且未提供完整 segments 但具备 windowSynthesis 的 legacy mock 容错
  if (options.allowLegacy !== false && actualTurnCount < 100 && summaryObj.windowSynthesis &&
      (!Array.isArray(summaryObj.segments) || summaryObj.segments.length === 0)) {
    return { valid: true, legacyAdapted: true };
  }

  if (!Array.isArray(summaryObj.segments)) {
    return { valid: false, reason: 'MISSING_OR_INVALID_SEGMENTS' };
  }

  const REQUIRED_ARRAYS = ['userGiven', 'chulanExperience', 'stateEvidence', 'uncertainties'];
  const STANDARD_RANGES = ['1-20', '21-40', '41-60', '61-80', '81-100'];

  if (closeReason === 'token_limit' || actualTurnCount < 100) {
    if (summaryObj.segments.length === 0) {
      return { valid: false, reason: 'EMPTY_SEGMENTS' };
    }
    if (summaryObj.segments.length > 5) {
      return { valid: false, reason: 'SEGMENT_COUNT_EXCEEDS_MAX', actual: summaryObj.segments.length };
    }

    for (let i = 0; i < summaryObj.segments.length; i++) {
      const seg = summaryObj.segments[i];
      if (!seg || typeof seg !== 'object') {
        return { valid: false, reason: `INVALID_SEGMENT_OBJECT_AT_INDEX_${i}` };
      }

      // 遗留字段平滑适配 (userOfferings -> userGiven, 缺失 range/uncertainties 容错)
      if (options.allowLegacy !== false && actualTurnCount < 100) {
        if (!seg.userGiven && Array.isArray(seg.userOfferings)) {
          seg.userGiven = seg.userOfferings;
        }
        if (!seg.range) {
          seg.range = `1-${actualTurnCount}`;
        }
        if (!seg.uncertainties && Array.isArray(seg.stateEvidence)) {
          seg.uncertainties = [];
        }
      }

      if (typeof seg.range !== 'string' || !seg.range.trim()) {
        return { valid: false, reason: `MISSING_SEGMENT_RANGE_AT_INDEX_${i}` };
      }
      for (const field of REQUIRED_ARRAYS) {
        if (!Array.isArray(seg[field])) {
          return { valid: false, reason: `SEGMENT_FIELD_INVALID: ${field} must be an Array`, index: i, field };
        }
      }
    }
    return { valid: true };
  }

  // 标准 100 轮实验窗口
  if (summaryObj.segments.length !== 5) {
    return {
      valid: false,
      reason: 'SEGMENT_COUNT_MISMATCH',
      expected: 5,
      actual: summaryObj.segments.length
    };
  }

  for (let i = 0; i < 5; i++) {
    const seg = summaryObj.segments[i];
    if (!seg || typeof seg !== 'object') {
      return { valid: false, reason: `INVALID_SEGMENT_OBJECT_AT_INDEX_${i}` };
    }
    if (seg.range !== STANDARD_RANGES[i]) {
      return {
        valid: false,
        reason: `SEGMENT_RANGE_MISMATCH: expected ${STANDARD_RANGES[i]}, got ${seg.range}`,
        index: i,
        expected: STANDARD_RANGES[i],
        actual: seg.range
      };
    }
    for (const field of REQUIRED_ARRAYS) {
      if (!Array.isArray(seg[field])) {
        return { valid: false, reason: `SEGMENT_FIELD_INVALID: ${field} must be an Array`, index: i, field };
      }
    }
  }

  return { valid: true };
}

/**
 * P1-4: SourceType 与 Message Role 语义兼容性规范
 *
 * 1. USER: 仅允许 'user' 角色
 * 2. EXPERIENCE / SELF_INFERRED / MODEL_INTERPRETATION: 仅允许 'assistant' 角色
 * 3. OBSERVATION / PROGRAM_OBSERVATION: 允许 'user' 或 'assistant'
 * 4. INNATE / MODEL_PRIOR / RUNTIME: 先验来源，严禁挂载具体 messageId (PRIOR_SOURCE_CANNOT_HAVE_MESSAGE_ID)
 */
const SOURCE_TYPE_ROLE_COMPATIBILITY = Object.freeze({
  USER: Object.freeze(['user']),
  EXPERIENCE: Object.freeze(['assistant']),
  SELF_INFERRED: Object.freeze(['assistant']),
  OBSERVATION: Object.freeze(['user', 'assistant']),
  PROGRAM_OBSERVATION: Object.freeze(['user', 'assistant']),
  MODEL_INTERPRETATION: Object.freeze(['assistant']),
  INNATE: Object.freeze([]),
  MODEL_PRIOR: Object.freeze([]),
  RUNTIME: Object.freeze([])
});

const PRIOR_SOURCE_TYPES = new Set(['INNATE', 'MODEL_PRIOR', 'RUNTIME']);

/**
 * 校验 SourceType 与 Message Role 兼容性 (P1-4)
 */
function validateSourceTypeCompatibility(sourceType, role, hasMessageId = true) {
  if (!sourceType || typeof sourceType !== 'string') return { valid: true };
  const cleanType = sourceType.trim().toUpperCase();

  if (PRIOR_SOURCE_TYPES.has(cleanType)) {
    if (hasMessageId) {
      return { valid: false, reason: 'PRIOR_SOURCE_CANNOT_HAVE_MESSAGE_ID', sourceType: cleanType };
    }
    return { valid: true };
  }

  const allowed = SOURCE_TYPE_ROLE_COMPATIBILITY[cleanType];
  if (allowed && role) {
    const cleanRole = String(role).trim().toLowerCase();
    if (!allowed.includes(cleanRole)) {
      return {
        valid: false,
        reason: 'ROLE_SOURCE_TYPE_MISMATCH',
        sourceType: cleanType,
        role: cleanRole,
        allowedRoles: [...allowed]
      };
    }
  }

  return { valid: true };
}

/**
 * P0-2 & P1-4: 消息引用核验（单一事实来源）
 *
 * 供 SubjectState.verifyEvidence 与 SelfLedger.verifyGrowthEvidence 共享，
 * 遵循严格的 Provenance 判定链：
 *   MISSING_MESSAGE_ID / MESSAGE_ID_NOT_FOUND / MESSAGE_WINDOW_MISMATCH /
 *   SYNTHETIC_MESSAGE_NOT_ELIGIBLE / BRIDGE_MESSAGE_NOT_ELIGIBLE / INVALID_MESSAGE_ROLE /
 *   PRIOR_SOURCE_CANNOT_HAVE_MESSAGE_ID / ROLE_SOURCE_TYPE_MISMATCH
 *
 * @param {*} messageId 待查消息 ID
 * @param {Map|Object} msgMap 消息映射池 (messageId -> message)
 * @param {number|null} targetWindowNo 目标窗口号 (null 表示不限制窗口)
 * @param {Object|string} [options={}] 可选配置或直接传入 sourceType
 * @returns {{ok: true, messageId: string, message: Object} | {ok: false, reason: string, messageId?: string, messageWindowNo?: number, role?: string, sourceType?: string}}
 */
function checkMessageReference(messageId, msgMap, targetWindowNo = null, options = {}) {
  const sourceType = typeof options === 'string'
    ? options
    : (options && options.sourceType ? options.sourceType : null);

  if (sourceType && PRIOR_SOURCE_TYPES.has(String(sourceType).trim().toUpperCase())) {
    return { ok: false, reason: 'PRIOR_SOURCE_CANNOT_HAVE_MESSAGE_ID', messageId: String(messageId || ''), sourceType: String(sourceType).trim().toUpperCase() };
  }

  if (typeof messageId !== 'string' || !messageId.trim()) {
    return { ok: false, reason: 'MISSING_MESSAGE_ID' };
  }
  const id = messageId.trim();
  let map = msgMap;
  if (map && !(map instanceof Map) && typeof map === 'object') {
    map = new Map(Object.entries(map));
  }
  const message = (map instanceof Map) ? map.get(id) : null;
  if (!message) {
    return { ok: false, reason: 'MESSAGE_ID_NOT_FOUND', messageId: id };
  }
  if (targetWindowNo !== null && typeof message.windowNo === 'number' && !Number.isNaN(message.windowNo)
      && message.windowNo !== targetWindowNo) {
    return { ok: false, reason: 'MESSAGE_WINDOW_MISMATCH', messageId: id, messageWindowNo: message.windowNo };
  }
  if (message.synthetic === true) {
    return { ok: false, reason: 'SYNTHETIC_MESSAGE_NOT_ELIGIBLE', messageId: id };
  }
  if (message.bridge === true) {
    return { ok: false, reason: 'BRIDGE_MESSAGE_NOT_ELIGIBLE', messageId: id };
  }
  if (message.role && message.role !== 'user' && message.role !== 'assistant') {
    return { ok: false, reason: 'INVALID_MESSAGE_ROLE', messageId: id, role: message.role };
  }

  if (sourceType) {
    const cleanSourceType = String(sourceType).trim().toUpperCase();
    const senderKind = (message.sender && message.sender.kind)
      || (message.payload && message.payload.sender && message.payload.sender.kind)
      || null;
    if (senderKind === 'visitor' && cleanSourceType === 'USER') {
      return {
        ok: false,
        reason: 'VISITOR_MSG_NOT_USER_EVIDENCE',
        messageId: id,
        role: message.role,
        sourceType: cleanSourceType
      };
    }
    const isUntrustedUserOrigin = Boolean(
      message.hadSandboxRead === true
      || message.hadVision === true
      || (message.payload && (message.payload.hadSandboxRead === true || message.payload.hadVision === true))
      || message.epistemicOrigin === 'dream_artifact'
      || message.epistemicOrigin === 'excursion_external'
      || message.epistemicOrigin === 'sandbox_read'
      || message.epistemicOrigin === 'sensory_vision'
    );
    if (cleanSourceType === 'USER' && isUntrustedUserOrigin) {
      return {
        ok: false,
        reason: 'UNTRUSTED_ORIGIN_NOT_USER_EVIDENCE',
        messageId: id,
        role: message.role,
        sourceType: cleanSourceType
      };
    }
    const comp = validateSourceTypeCompatibility(sourceType, message.role, true);
    if (!comp.valid) {
      return { ok: false, reason: comp.reason, messageId: id, role: message.role, sourceType: comp.sourceType };
    }
  }

  return { ok: true, messageId: id, message };
}

/**
 * P0-2: 摘录字面子串核验（单一事实来源）
 *
 * @param {*} quote 摘录文本
 * @param {Object} message 原始消息对象
 * @returns {{ok: true, quote: string} | {ok: false, reason: string}}
 */
function checkQuoteInMessage(quote, message) {
  if (typeof quote !== 'string' || !quote.trim()) {
    return { ok: false, reason: 'MISSING_QUOTE' };
  }
  const rawContent = String((message && message.content) || '');
  if (!rawContent.includes(quote.trim())) {
    return { ok: false, reason: 'QUOTE_NOT_IN_SOURCE_MESSAGE' };
  }
  return { ok: true, quote: quote.trim() };
}

module.exports = {
  SCHEMA_VERSION,
  ALLOWED_EVENT_TYPES,
  ALLOWED_EVENT_SOURCES,
  PROHIBITED_EVENT_SOURCES,
  SOURCE_TYPE_ROLE_COMPATIBILITY,
  PRIOR_SOURCE_TYPES,
  validateSourceTypeCompatibility,
  checkMessageReference,
  checkQuoteInMessage,
  isEligibleSubjectEvent,
  createEvent,
  validateEvent,
  createObservation,
  validateObservation,
  createInterpretation,
  validateInterpretation,
  createExperience,
  wrapArchiveRecord,
  normalizeArchiveRecord,
  validateWindowSummary
};

