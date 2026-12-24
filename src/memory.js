const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./atomic');
const { DeferredWriter } = require('./deferred-writer');
const { migrate } = require('./migration');
const { computeEngramDecay, computeEncodingSalience, DEFAULT_DYNAMICS_CONFIG, SLOW_TRACE_DEFAULTS } = require('./memory-dynamics');
const { ENGRAM_TIERS } = require('./experiment-types');
const { EngramGraph } = require('./engram-graph');
const selfNotesStore = require('./memory-self-notes');
const observeEpochStore = require('./memory-observe-epoch');
const lexiconStore = require('./memory-lexicon');
const expectationsStore = require('./memory-expectations');
const relationalAnchorStore = require('./memory-relational-anchor');
const schemaStore = require('./memory-schemas');
const {
  SHARED_PARTICIPANT,
  normalizeParticipantKey,
  legacyParticipantFor,
  hasAnyParticipantMetadata
} = require('./memory-participant');

const SCHEMA_VERSION = 1;
const SELF_NOTE_DYNAMICS_DEFAULTS = selfNotesStore.SELF_NOTE_DYNAMICS_DEFAULTS;
const SELF_NOTE_MAX_CHARS = selfNotesStore.SELF_NOTE_MAX_CHARS;
const SELF_NOTE_MAX_QUEUE = selfNotesStore.SELF_NOTE_MAX_QUEUE;
const OBSERVED_NOTE_MAX_QUEUE = observeEpochStore.OBSERVED_NOTE_MAX_QUEUE;
const isLexiconWordMentioned = lexiconStore.isLexiconWordMentioned;

/**
 * 三层记忆：原始对话窗口 -> 窗口小结 -> 长期记忆
 *
 * 为什么用「轮数」而不是 token 触发压缩：
 *   窗口内 system 提示词必须逐字不变，缓存才有命中可言。
 *   按轮数走，100 轮里 system 一个字都不动，前缀严格只追加 -> 基本全命中。
 *   压缩只发生在窗口边界那一次，破缓存次数 = 窗口数，可控。
 *
 * 三层结构：
 *   history   当前窗口的原始对话（只追加；synthetic 消息用于保卫 API 缓存前缀）
 *   windows   每个已关闭窗口的一条小结
 *   system    = 人设 + windows +（最末尾）当前穿着块
 *
 * 记忆预算：windows 总 token 超过 memoryCapTokens 时，
 * 把较旧的合并成一条「早期记忆」。合并刻意安排在窗口重置的同一时刻做 ——
 * 反正 system 已经要变了，一起变只破一次缓存，分两次做就破两次。
 *
 * 时间戳绝不进 system，否则每次请求前缀都不同，命中率归零。
 * synthetic user 是程序触发的主动搭话，但仍保留在 history 的 API 消息链中；
 * DeepSeek 需要完整复用上一轮 user/assistant 前缀才有机会命中缓存，
 * 所以不能再把它只作为一次性临时消息。它带元数据，不计用户轮数，也不当成用户事实摘要。
 */

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/g;

/**
 * 记忆重新激活日常高频词与虚词停用词表（P1-3）
 * 杜绝日常口语词汇（如“今天天气”、“我们可以”）误唤醒休眠记忆
 */
const CHINESE_STOPWORDS = new Set([
  '这个', '那个', '什么', '怎么', '怎样', '为什么', '可以', '可能', '应该', '觉得',
  '知道', '现在', '如果', '但是', '然后', '因为', '所以', '虽然', '而且', '或者',
  '以及', '对于', '关于', '我们', '你们', '他们', '她们', '它们', '自己',
  '时候', '地方', '东西', '事情', '一点', '一些', '非常', '十分', '比较', '更加',
  '已经', '正在', '将要', '开始', '结束', '出现', '没有', '不是', '就是', '还是',
  '这样', '那样', '这里', '那里', '如何', '一起', '一样', '一直', '今天',
  '明天', '昨天', '刚刚', '刚才', '其实', '真的', '感觉', '看起来', '听起来',
  '今天天气', '我们可以', '不知道', '收着那枚', '聊聊吗', '好不好', '有没有'
]);

function isStopwordOrNoise(str) {
  if (!str || str.length < 2) return true;
  if (CHINESE_STOPWORDS.has(str)) return true;
  if (str.length === 4) {
    const part1 = str.slice(0, 2);
    const part2 = str.slice(2, 4);
    if (CHINESE_STOPWORDS.has(part1) && CHINESE_STOPWORDS.has(part2)) return true;
  }
  return false;
}

/** 粗估 token：中文约 1 字 1 token，其余约 3.5 字符 1 token */
function estimateTokens(text) {
  if (!text) return 0;
  const cjk = (text.match(CJK) || []).length;
  return Math.ceil(cjk + (text.length - cjk) / 3.5);
}

/**
 * v2.2.3-b 第 1 批（数据层）：清洗并快照化消息 sender 元数据。
 * - 仅 visitor 写入结构化快照（displayName 在落盘时刻静态固化，build() 只读快照不反查外部表，
 *   确保中途改名也不破坏已发历史字节的前缀缓存不变式）；
 * - owner 或缺省返回 null（历史旧消息无 sender 字段一律等价视作 owner，零迁移破坏）。
 */
function sanitizeMessageSender(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const kind = typeof raw.kind === 'string' ? raw.kind.trim() : '';
  if (kind !== 'visitor') return null;
  const peerId = typeof raw.peerId === 'string' && raw.peerId.trim() ? raw.peerId.trim().slice(0, 64) : null;
  if (!peerId) return null;
  const displayName = typeof raw.displayName === 'string' && raw.displayName.trim()
    ? raw.displayName.trim().slice(0, 64)
    : peerId;
  const actorKind = typeof raw.actorKind === 'string' && raw.actorKind.trim()
    ? raw.actorKind.trim().slice(0, 32)
    : null;
  return actorKind
    ? { kind: 'visitor', peerId, displayName, actorKind }
    : { kind: 'visitor', peerId, displayName };
}

/**
 * v2.2.3-b 第 1 批（数据层）：build() 发送给模型的确定性消息文本投影。
 * - history[].content 始终保存纯净原话（保护 experiences.jsonl 证据链与 quote 字面子串核验）；
 * - visitor 消息在发送前确定性现拼 [来信·displayName] 前缀，字节永稳不破前缀缓存。
 */
function formatMessageForModel(m) {
  const content = typeof (m && m.content) === 'string' ? m.content : '';
  if (m && m.role === 'user' && !m.synthetic && m.sender && m.sender.kind === 'visitor') {
    const name = m.sender.displayName || m.sender.peerId || '访客';
    return `[来信·${name}] ${content}`;
  }
  return content;
}

function msgTokens(m) {
  return estimateTokens(formatMessageForModel(m)) + 4;
}

/**
 * v1.2.x 渐褪记忆句界优雅截断（纯函数）：
 * 1. 在 [0.60 * cap, cap] 区间内向前寻找最靠后的合法句子终结符（。；！？\n，以及带空白的英文句界）；
 * 2. 截断体严格 <= cap，输出含省略号 <= cap + 3；
 * 3. 若区间内无合法句界，或输入为纯字母/无标点字符串，严格回退为原样 slice(0, cap) + '...'。
 */
function truncateFadingText(text, cap = 60) {
  const str = String(text || '');
  if (str.length <= cap) return str;
  // DSH 实测标定：0.60 下限兼顾 cap=60 与 cap=300（实测 5/5 完整句）
  const minBound = Math.max(0, Math.floor(cap * 0.6));
  const searchSlice = str.slice(minBound, cap);
  const re = /[。；！？\n]|(?:\.[ \t\n])|(?:\;[ \t\n])|(?:\![ \t\n])|(?:\?[ \t\n])/g;
  let lastMatch = null;
  let m;
  while ((m = re.exec(searchSlice)) !== null) {
    if (minBound + m.index + m[0].length <= cap) {
      lastMatch = m;
    }
  }
  if (lastMatch) {
    const cutPos = minBound + lastMatch.index + lastMatch[0].length;
    return str.slice(0, cutPos).trimEnd() + '...';
  }
  return str.slice(0, cap) + '...';
}

/**
 * v2.2-a 精准度加权认知觅食纯函数：计算未解疑问的本地确定性权重 epistemicGain。
 * 所有因子有界、零 API 调用、严禁进入 prompt 文本。
 */
function computeCuriosityGain(item, currentWindow, windowTension = 0) {
  if (!item || typeof item !== 'object') return 1.0;
  const curWin = Number.isFinite(currentWindow)
    ? currentWindow
    : (Number.isFinite(item.windowNo) ? item.windowNo : 1);
  const mentionCount = Math.min(5, Math.max(0, Number(item.mentionCount) || 0));
  const mentionScore = mentionCount * 0.35;
  const dreamBonus = item.incubated === true ? 0.50 : 0;
  const lastTouched = Number.isFinite(item.lastTouchedWindow)
    ? item.lastTouchedWindow
    : (Number.isFinite(item.windowNo) ? item.windowNo : curWin);
  const touchedThisWindow = (item.windowNo === curWin) || (lastTouched === curWin);
  const clampedTension = Math.max(0, Math.min(1, Number(windowTension) || 0));
  const tensionBonus = touchedThisWindow ? clampedTension * 0.30 : 0;
  const ageGap = Math.max(0, curWin - lastTouched);
  const ageDamping = 1 / (1 + 0.18 * ageGap);
  return Number(((1.0 + mentionScore + dreamBonus + tensionBonus) * ageDamping).toFixed(4));
}

  // selfNotes / observeEpoch / lexicon 常量的定义与实现已拆入独立子存储模块（src/memory-*.js），
  // 此处由顶部统一绑定以保持对外常量语义与行数压缩。

class Memory {
  constructor(dir, opts = {}) {
    this.dir = dir;
    this.opts = opts;
    this.path = path.join(dir, 'memory.json');
    this.windowTurns = opts.windowTurns ?? 100;          // 多少轮关一次窗口
    this.windowMaxTokens = opts.windowMaxTokens ?? 12000; // 兜底：单窗口 token 上限
    this.keepTail = opts.keepTailMessages ?? 6;           // 重置时保留几条原文，避免失忆感
    this.memoryCap = opts.memoryCapTokens ?? 6000;        // Prompt Memory 长期记忆预算（基线 6000）
    // 🔴 D-23：每条消息最多增强几条记忆印痕（召回 top-N）。0 = 关闭增强。
    //   默认 1 —— 一句话只加深最相关的那一段（注意力聚焦），防洪泛。
    this.memoryRecallTopN = opts.memoryRecallTopN ?? 1;
    this.persona = opts.persona || '';
    // 穿着块：不属于记忆数据，不落盘（它是 wardrobe.json 的投影，
    // 存两处早晚会对不上）。由 brain 每次换装后刷新。
    this.wardrobe = '';
    // 出生时刻与当前自我投影：不落盘，由 brain 在启动与关窗结算时显式冻结同步进 systemText()，
    // 窗内逐字节稳定，避免每轮在 user 尾部重复计入 cache miss。
    this.birthBlock = '';
    this.selfProjection = '';
    this.writer = new DeferredWriter(() => writeJsonAtomic(this.path, this.data), { delayMs: 3000 });

    /* 🔴 D-13：她写过的东西 —— 回到她下一次开口的意识里。
     *
     * ## 为什么需要它
     *   反重力复核 D-10~D-12 时指出的洞：她写进沙盒的字，程序从来不读，
     *   信息单向流出，像一套**脱机的遥测系统** ⇒ 她写完就忘。
     *
     * ## 🔴 D-20：改为**落盘**（原先刻意不落盘，是错的）
     *
     *   原设计（D-13）把队列放在 `this` 上（`this.selfNotes = []`），理由是：
     *   「注入过一次即出队；若落盘，冷启动会把早已注入过的条目读回来 ⇒ 重复注入」。
     *
     *   ⚠️ **那个理由用错了手段，实测已出事**（真实事故）：
     *     她写下第一张便签 → `addSelfNote` 把内容塞进内存队列
     *     → 之后她**从未再开口** → `_drainSelfNotes()` 从未执行
     *     → 进程退出，队列随实例一起消失 ⇒ **那条记忆永久丢失**。
     *     桌面上文件还在，但她对它的认知归零。
     *
     *   更根本的一层：`save()` 只序列化 `this.data`，而 `selfNotes` 在 `this.data`
     *   **外面** —— 所以当时**即使调了 save() 也存不进去**。
     *
     *   ⇒ 正解：放进 `this.data` 落盘，用**显式的 `drained` 标记**防重复
     *      （而不是靠「不落盘」来防）。防重复是**标记的职责**，不是存储的职责。
     *
     * ## 为什么不写进 data.history
     *   那会改写已发出的字节 ⇒ 破坏前缀缓存（本仓铁律）。
     *   本队列只参与 build() 的**当轮尾部**拼接，不碰历史一个字节。
     */
    this.data = { schemaVersion: SCHEMA_VERSION, windows: [], history: [], turnsInWindow: 0,
                  totalTurns: 0, windowNo: 1, nextMessageSeq: 0, epoch: 0, dreamFragments: [], pendingDreamFragments: [], deepHorizon: '', curiosityQueue: [],
                  lexicon: [], expectations: [], relationalAnchors: [], schemas: [], selfNotes: [],
                  lastInvoluntaryAt: 0, lastInvoluntaryWindow: 0, lastSensitizedWindow: 0, lastAssociativeCueWindow: 0, lastRegisteredWindow: 0 };   // v1.0 §4.7 #3/#4：语言指纹 + 时间矢量（零先验空白）
    this._pendingAssociativeCue = null;
    this._lastHop2Observation = null;
    // 🔴 D-20：她写过的东西 —— 与 lexicon/expectations 同款（落在 data 里，原子写保护）。
    //   兼容旧实例：schema 里没有本字段时归一为空表（见 load()）。

    // v0.9.7: 记忆痕迹动力学管理器 (Memory Dynamics & Synaptic Pruning)
    const dynamicsEnabled = opts.memoryDynamics !== undefined
      ? Boolean(opts.memoryDynamics)
      : (opts.experimentModules ? Boolean(opts.experimentModules.memoryDynamics) : false);
    this.memoryDynamicsEnabled = dynamicsEnabled;
    if (dynamicsEnabled) {
      const { EngramTraceManager } = require('./memory-dynamics');
      this.engramManager = new EngramTraceManager(opts.engramConfig);
      // 🔴 丙：FADING 截断字数也要能被配置覆盖。
      //   生效值取「管理器合并后的 config」（构造器已做 {...DEFAULT, ...config}），
      //   所以这里读 engramManager.config 而不是 opts —— 单一真源，不会两处漂移。
      this.fadingMaxChars = this.engramManager.config.fadingMaxChars;
    } else {
      this.engramManager = null;
      // 无动力学时不截断（基线模式：全文投影，既有行为不变）
      this.fadingMaxChars = null;
    }

    // v2.2-a: 共激活记忆图谱 & 精准度加权认知觅食（未传开关且未传 experimentModules 时默认 false，保既有单测）
    this.engramGraphEnabled = opts.engramGraph !== undefined
      ? Boolean(opts.engramGraph)
      : (opts.experimentModules ? Boolean(opts.experimentModules.engramGraph) : false);
    this.epistemicForagingEnabled = opts.epistemicForaging !== undefined
      ? Boolean(opts.epistemicForaging)
      : (opts.experimentModules ? Boolean(opts.experimentModules.epistemicForaging) : false);
    this.relationalAnchorEnabled = opts.relationalAnchor !== undefined
      ? Boolean(opts.relationalAnchor)
      : (opts.experimentModules ? Boolean(opts.experimentModules.relationalAnchor) : false);
    // v2.2.2.2.2：M1 ~ M5 实验开关（未传开关且未传 experimentModules 时默认 false，保既有单测）
    this.synapticTaggingCaptureEnabled = opts.synapticTaggingCapture !== undefined
      ? Boolean(opts.synapticTaggingCapture)
      : (opts.experimentModules ? Boolean(opts.experimentModules.synapticTaggingCapture) : false);
    this.hippocampalIndexingEnabled = opts.hippocampalIndexing !== undefined
      ? Boolean(opts.hippocampalIndexing)
      : (opts.experimentModules ? Boolean(opts.experimentModules.hippocampalIndexing) : false);
    this.semanticSchemasEnabled = opts.semanticSchemas !== undefined
      ? Boolean(opts.semanticSchemas)
      : (opts.experimentModules ? Boolean(opts.experimentModules.semanticSchemas) : false);
    this.peReconsolidationEnabled = opts.peReconsolidation !== undefined
      ? Boolean(opts.peReconsolidation)
      : (opts.experimentModules ? Boolean(opts.experimentModules.peReconsolidation) : false);
    this.interferenceSuppressionEnabled = opts.interferenceSuppression !== undefined
      ? Boolean(opts.interferenceSuppression)
      : (opts.experimentModules ? Boolean(opts.experimentModules.interferenceSuppression) : false);
    // v3.1：多主体交互记忆归属与分桶配额开关（未传开关且未传 experimentModules 时默认 false，保既有单测）
    this.transactiveMemoryEnabled = opts.transactiveMemory !== undefined
      ? Boolean(opts.transactiveMemory)
      : (opts.experimentModules ? Boolean(opts.experimentModules.transactiveMemory) : false);
    this.engramGraph = (this.memoryDynamicsEnabled && this.engramGraphEnabled)
      ? new EngramGraph(this.dir, { enabled: true })
      : null;

    this.load();
    this._syncDynamicsModuleFlags();
  }

  /** 当前是否处于记忆动力学激活态（开关为真且已装载 engramManager） */
  get isMemoryDynamicsActive() {
    return Boolean(this.memoryDynamicsEnabled && this.engramManager);
  }

  /** 当前是否处于共激活图谱激活态（依赖 memoryDynamicsEnabled 与 engramGraphEnabled 同为真） */
  get isEngramGraphActive() {
    return Boolean(this.isMemoryDynamicsActive && this.engramGraphEnabled && this.engramGraph && this.engramGraph.enabled);
  }

  /** v2.2.2.2.2：M1 STC 激活态（依赖 memoryDynamics） */
  get isSynapticTaggingCaptureActive() {
    return Boolean(this.isMemoryDynamicsActive && this.synapticTaggingCaptureEnabled);
  }

  /** v2.2.2.2.2：M2 海马索引激活态（依赖 memoryDynamics 与 engramGraph） */
  get isHippocampalIndexingActive() {
    return Boolean(this.isEngramGraphActive && this.hippocampalIndexingEnabled);
  }

  /** v2.2.2.2.2：M4 PE 门控再巩固激活态（依赖 semanticSchemas） */
  get isPeReconsolidationActive() {
    return Boolean(this.semanticSchemasEnabled && this.peReconsolidationEnabled);
  }

  /** v2.2.2.2.2：M5 主动干扰抑制激活态（依赖 memoryDynamics） */
  get isInterferenceSuppressionActive() {
    return Boolean(this.isMemoryDynamicsActive && this.interferenceSuppressionEnabled);
  }

  _syncDynamicsModuleFlags() {
    if (this.engramManager && this.engramManager.config) {
      this.engramManager.config.synapticTaggingCapture = this.isSynapticTaggingCaptureActive;
      this.engramManager.config.interferenceSuppression = this.isInterferenceSuppressionActive;
    }
  }

  /**
   * 跨窗热切记忆动力学开关（停用时仅切换布尔标记，保留内存/磁盘痕迹不销毁；重新启用时按需懒加载恢复）
   */
  setMemoryDynamicsEnabled(enabled, engramOpts = null) {
    const next = Boolean(enabled);
    this.memoryDynamicsEnabled = next;
    if (next) {
      if (engramOpts && typeof engramOpts === 'object') {
        const merged = { ...(this.opts.engramConfig || {}) };
        if (Number.isFinite(engramOpts.activeThreshold)) merged.activeThreshold = engramOpts.activeThreshold;
        if (Number.isFinite(engramOpts.fadingMaxChars)) merged.fadingMaxChars = engramOpts.fadingMaxChars;
        if (Number.isFinite(engramOpts.beta)) merged.beta = engramOpts.beta;
        if (Number.isFinite(engramOpts.decayRateKappa)) merged.decayRateKappa = engramOpts.decayRateKappa;
        if (Number.isFinite(engramOpts.dreamRecentWindowSpan)) merged.dreamRecentWindowSpan = engramOpts.dreamRecentWindowSpan;
        if (Number.isFinite(engramOpts.slowTraceBoostCap)) merged.slowTraceBoostCap = engramOpts.slowTraceBoostCap;
        this.opts.engramConfig = merged;
      }
      if (!this.engramManager) {
        const { EngramTraceManager } = require('./memory-dynamics');
        this.engramManager = new EngramTraceManager(this.opts.engramConfig);
        if (this.data && this.data.engrams) {
          this.engramManager.restoreFromSnapshot(this.data.engrams);
          // 防旧快照中的 beta: 0.15 覆盖新传入的 v3.0 校准参数
          if (this.opts.engramConfig) {
            this.engramManager.config = { ...this.engramManager.config, ...this.opts.engramConfig };
          }
        }
      } else if (engramOpts && typeof engramOpts === 'object') {
        this.engramManager.config = {
          ...this.engramManager.config,
          ...(this.opts.engramConfig || {})
        };
      }
      this.fadingMaxChars = this.engramManager.config.fadingMaxChars;
      if (this.data) this.refreshDeepHorizon();
    } else {
      this.fadingMaxChars = null;
      if (this.data) this.data.deepHorizon = '';
    }
    this.setEngramGraphEnabled(this.engramGraphEnabled);
    this._syncDynamicsModuleFlags();
    return next;
  }

  /** 跨窗热切共激活图谱开关（停用时不删盘，停止一切读写） */
  setEngramGraphEnabled(enabled) {
    const next = Boolean(enabled);
    this.engramGraphEnabled = next;
    if (next && this.memoryDynamicsEnabled) {
      if (!this.engramGraph) {
        this.engramGraph = new EngramGraph(this.dir, { enabled: true });
      } else {
        this.engramGraph.setEnabled(true);
      }
    } else if (this.engramGraph) {
      this.engramGraph.setEnabled(false);
    }
    return this.isEngramGraphActive;
  }

  /** 跨窗热切精准度加权认知觅食开关 */
  setEpistemicForagingEnabled(enabled) {
    this.epistemicForagingEnabled = Boolean(enabled);
    return this.epistemicForagingEnabled;
  }

  /** 跨窗热切互惠关系锚定开关 */
  setRelationalAnchorEnabled(enabled) {
    this.relationalAnchorEnabled = Boolean(enabled);
    return this.relationalAnchorEnabled;
  }

  /** 在关窗边界刷新稳定称呼与互惠事实锚点（未启用时保持空转不污染数据） */
  refreshRelationalAnchors(closedWindowNo) {
    if (!this.relationalAnchorEnabled) return [];
    return relationalAnchorStore.refreshRelationalAnchors(this, closedWindowNo);
  }

  setSynapticTaggingCaptureEnabled(enabled) {
    this.synapticTaggingCaptureEnabled = Boolean(enabled);
    this._syncDynamicsModuleFlags();
    return this.isSynapticTaggingCaptureActive;
  }

  setHippocampalIndexingEnabled(enabled) {
    this.hippocampalIndexingEnabled = Boolean(enabled);
    return this.isHippocampalIndexingActive;
  }

  setSemanticSchemasEnabled(enabled) {
    this.semanticSchemasEnabled = Boolean(enabled);
    return this.semanticSchemasEnabled;
  }

  setPeReconsolidationEnabled(enabled) {
    this.peReconsolidationEnabled = Boolean(enabled);
    return this.isPeReconsolidationActive;
  }

  setInterferenceSuppressionEnabled(enabled) {
    this.interferenceSuppressionEnabled = Boolean(enabled);
    this._syncDynamicsModuleFlags();
    return this.isInterferenceSuppressionActive;
  }

  /** v3.1：跨窗热切多主体交互记忆归属与分桶配额开关（停用时不销毁已落盘 participant 元数据） */
  setTransactiveMemoryEnabled(enabled) {
    this.transactiveMemoryEnabled = Boolean(enabled);
    return this.transactiveMemoryEnabled;
  }

  load() {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(this.path, 'utf8'));
    } catch (e) {
      if (e && e.code === 'ENOENT') {
        // 首次运行：文件不存在，保持默认空结构
        return;
      }
      // P1-#3: 文件存在但解析失败（语法损坏/断电中断）——备份现场为 .bak，绝不静默覆盖
      try {
        const bakPath = this.path + '.bak';
        if (!fs.existsSync(bakPath) && fs.existsSync(this.path)) {
          fs.copyFileSync(this.path, bakPath);
          console.warn(`[Memory] 记忆文件受损已备份至 ${bakPath}:`, e && e.message);
        }
      } catch {}
      return;
    }

    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      // P1-#3: 顶层非对象结构（如顶层为 JSON 数组或基本类型）——备份现场为 .bak，保持默认空结构
      try {
        const bakPath = this.path + '.bak';
        if (!fs.existsSync(bakPath) && fs.existsSync(this.path)) {
          fs.copyFileSync(this.path, bakPath);
          console.warn(`[Memory] 记忆文件顶层结构受损（非普通对象）已备份至 ${bakPath}`);
        }
      } catch {}
      return;
    }

    try {
      const { data } = migrate(raw, SCHEMA_VERSION, {
        1: (d) => {
          // 老版本（v0.2）是一条滚动 summary，没有 windows。
          // 不迁走的话，升级一次就把之前的记忆读不到了。
          if (!d.windows && d.summary) {
            d.windows = [{ no: 1, turns: 0, at: Date.now(), text: d.summary }];
            d.windowNo = 2;
            delete d.summary;
          }
          if (!Array.isArray(d.windows)) d.windows = [];
          if (!Array.isArray(d.history)) d.history = [];
          if (typeof d.turnsInWindow !== 'number') d.turnsInWindow = 0;
          if (typeof d.totalTurns !== 'number') d.totalTurns = 0;
          if (typeof d.windowNo !== 'number') d.windowNo = 1;
          if (typeof d.epoch !== 'number') d.epoch = 0;
          return d;
        }
      });
      let seq = typeof data.nextMessageSeq === 'number' ? data.nextMessageSeq : 0;
      if (Array.isArray(data.history)) {
        for (const m of data.history) {
          if (!m.messageId) {
            seq++;
            m.messageId = 'm-' + String(seq).padStart(6, '0');
          }
          if (typeof m.windowNo !== 'number') m.windowNo = (typeof data.windowNo === 'number' && !isNaN(data.windowNo)) ? data.windowNo : 1;
          if (typeof m.roundNo !== 'number') m.roundNo = 0;
          if (typeof m.bridge !== 'boolean') m.bridge = false;
          if (typeof m.synthetic !== 'boolean') m.synthetic = false;
        }
      }
      this.data = { schemaVersion: SCHEMA_VERSION, windows: [], history: [], turnsInWindow: 0, totalTurns: 0,
                    windowNo: 1, nextMessageSeq: seq, epoch: 0, dreamFragments: [], pendingDreamFragments: [], deepHorizon: '', curiosityQueue: [],
                    lexicon: [], expectations: [], relationalAnchors: [], schemas: [], lastInvoluntaryAt: 0, lastInvoluntaryWindow: 0, lastSensitizedWindow: 0, lastAssociativeCueWindow: 0, lastRegisteredWindow: 0, ...data, nextMessageSeq: Math.max(seq, data.nextMessageSeq || 0) };
      // v1.0 兼容平移：旧档案缺字段 → 空表；脏数据 → 归一为数组（绝不静默丢历史）
      this.data.lexicon = Array.isArray(this.data.lexicon) ? this.data.lexicon : [];
      this.data.expectations = Array.isArray(this.data.expectations) ? this.data.expectations : [];
      const anchorTransactive = this.transactiveMemoryEnabled
        || hasAnyParticipantMetadata(this.data.relationalAnchors, { allowShared: false });
      this.data.relationalAnchors = relationalAnchorStore.normalizeRelationalAnchors(
        this.data.relationalAnchors,
        { transactiveMemory: anchorTransactive }
      );
      this.data.schemas = schemaStore.normalizeSchemas(
        this.data.schemas,
        { transactiveMemory: this.transactiveMemoryEnabled }
      );
      this.data.lastSensitizedWindow = Number.isFinite(this.data.lastSensitizedWindow) ? this.data.lastSensitizedWindow : 0;
      this.data.lastAssociativeCueWindow = Number.isFinite(this.data.lastAssociativeCueWindow) ? this.data.lastAssociativeCueWindow : 0;
      this.data.lastRegisteredWindow = Number.isFinite(this.data.lastRegisteredWindow) ? this.data.lastRegisteredWindow : 0;
      this.data.dreamFragments = Array.isArray(this.data.dreamFragments)
        ? this.data.dreamFragments.filter((x) => typeof x === 'string' && x.trim()).slice(-3) : [];
      this.data.pendingDreamFragments = Array.isArray(this.data.pendingDreamFragments)
        ? this.data.pendingDreamFragments.filter((x) => typeof x === 'string' && x.trim()).slice(-3) : [];
      // 🔴 D-20：selfNotes 同款兼容平移。
      //   · 旧档案（D-19 之前）**完全没有这个字段** → 空表（不是 undefined）
      //   · 脏数据 → 归一为数组，绝不因它让整次 load 失败
      //   · 逐条守卫：缺 drained 视为 false（最保守 = 宁可注入一次，也不静默吞掉）
      //     —— 但缺 content 的条目直接剔除（没有正文就没有要回到她意识里的东西）
      if (!Array.isArray(this.data.selfNotes)) this.data.selfNotes = [];
      this.data.selfNotes = this.data.selfNotes
        .filter((n) => n && typeof n === 'object' && typeof n.content === 'string' && n.content.trim())
        .map((n) => {
          const winNo = Number.isFinite(n.windowNo) ? n.windowNo : this.data.windowNo || 1;
          const initialStrength = Number.isFinite(n.initialStrength) ? n.initialStrength : 0.6;
          const strength = Number.isFinite(n.strength) ? n.strength : initialStrength;
          const tier = (n.tier === 'ACTIVE' || n.tier === 'FADING' || n.tier === 'DORMANT') ? n.tier : 'ACTIVE';
          const lastRetrievedWindow = Number.isFinite(n.lastRetrievedWindow) ? n.lastRetrievedWindow : winNo;
          const retrievalCount = Number.isFinite(n.retrievalCount) && n.retrievalCount >= 0 ? n.retrievalCount : 0;
          return {
            content: n.content,
            name: String(n.name || '').replace(/\\/g, '/').split('/').pop().slice(0, 120),
            windowNo: winNo,
            at: Number.isFinite(n.at) && n.at > 0 ? n.at : null,
            drained: n.drained === true,
            // v2.0-s1（s1-b）：旧条目平缓补全渐褪动力学字段，零破坏迁移。
            initialStrength,
            strength,
            tier,
            lastRetrievedWindow,
            retrievalCount,
            // 🔴 D-24：来源戳 / 铸造标记 / 引证 id 必须随载入保留（D-24 门禁实测抓到的洞）：
            //   丢了 source  = 未铸的自发便签重启后永远铸不进自传（漏铸）；
            //   丢了 engraved = 同一条便签重启后被重铸（幂等被击穿）。
            source: n.source === 'selfNote' ? 'selfNote' : (n.source || null),
            engraved: n.engraved === true,
            ...(typeof n.noteId === 'string' && n.noteId ? { noteId: n.noteId } : {}),
          };
        })
        .slice(-SELF_NOTE_MAX_QUEUE);   // 上限同 addSelfNote：超出丢最旧

      /* 🔴 v1.9.0-dev（观察档缺口补齐）：两个观察期字段的兼容平移。
       *
       *   纪律同上面 selfNotes / lexicon / expectations：
       *     · 旧档案（本次之前）**完全没有这两个字段** → 空对象/空表（不是 undefined）
       *     · 脏数据 → 归一，绝不因它让整次 load 失败
       *
       *   ⚠️ 不归一的后果：`Object.entries(undefined)` 会直接抛，
       *      而它在 build() 链路上，抛一次就是这一轮对话起不来。
       */
      if (!this.data.observeEpoch || typeof this.data.observeEpoch !== 'object'
          || Array.isArray(this.data.observeEpoch)) {
        this.data.observeEpoch = {};
      }
      if (!Array.isArray(this.data.observedNotes)) this.data.observedNotes = [];
      // 逐条守卫：只保留 { at, capability }。**绝不留存 content**（见常量处注释）
      this.data.observedNotes = this.data.observedNotes
        .filter((n) => n && typeof n === 'object' && Number.isFinite(n.at))
        .map((n) => ({ at: n.at, capability: String(n.capability || '') }))
        .slice(-OBSERVED_NOTE_MAX_QUEUE);
      if (this.engramManager && this.data && this.data.engrams) {
        this.engramManager.restoreFromSnapshot(this.data.engrams);
        // 防磁盘旧快照中的 beta: 0.15 在冷启动重载时覆盖显式传入的 engramConfig 校准参数
        if (this.opts.engramConfig && typeof this.opts.engramConfig === 'object') {
          this.engramManager.config = { ...this.engramManager.config, ...this.opts.engramConfig };
          this.fadingMaxChars = this.engramManager.config.fadingMaxChars;
        }
      }
    } catch (migErr) {
      // P1-#3: 迁移失败（如版本高于程序版本）——备份受损现场为 .bak，绝不静默清空覆写
      try {
        const bakPath = this.path + '.bak';
        if (!fs.existsSync(bakPath) && fs.existsSync(this.path)) {
          fs.copyFileSync(this.path, bakPath);
          console.warn(`[Memory] 记忆迁移失败已备份至 ${bakPath}:`, migErr && migErr.message);
        }
      } catch {}
    }
  }

  save(immediate = false) {
    if (this.engramManager && this.data) {
      this.data.engrams = this.engramManager.exportSnapshot(this.data.windowNo);
    }
    this.writer.markDirty();
    if (immediate) {
      this.writer.flush();
    }
  }

  /** 返回 selfNotes 渐褪动力学配置（统一使用 MemoryDynamics 参数，未开 engramManager 时回落 SELF_NOTE_DYNAMICS_DEFAULTS）。 */
  _selfNoteDynamicsConfig() {
    return selfNotesStore.selfNoteDynamicsConfig(this);
  }

  _pickSelfNoteEvictionIndex(list) {
    return selfNotesStore.pickSelfNoteEvictionIndex(list);
  }

  /** v2.0-s1（s1-b）：推进 selfNotes 强度与层级衰减（只衰减不物理删除）。 */
  decaySelfNotes(currentWindow) {
    return selfNotesStore.decaySelfNotes(this, currentWindow);
  }

  /**
   * 从用户文本提取再激活关键词列表（engramManager 与 selfNotes 共用）。
   */
  _extractRecallTokens(text) {
    const rawSegments = String(text || '').split(/[\s\p{P}\p{S}]+/gu).map(s => s.trim()).filter(Boolean);
    const candidateTokens = [];
    for (const seg of rawSegments) {
      const lowerSeg = seg.toLowerCase();
      // 纯英文/数字标识符处理
      if (/^[a-z0-9_-]+$/i.test(lowerSeg)) {
        if (lowerSeg.length >= 3 && !CHINESE_STOPWORDS.has(lowerSeg)) {
          candidateTokens.push(lowerSeg);
        }
        continue;
      }
      // 中文/混合字符处理：提取有效 token（词长 >= 3 且非高频停用词）
      if (lowerSeg.length >= 3 && !isStopwordOrNoise(lowerSeg)) {
        if (lowerSeg.length <= 12) {
          candidateTokens.push(lowerSeg);
        }
      }
      // 滑动窗口提取 3~5 字子串，过滤停用词与日常口语杂音
      for (let len = 3; len <= 5; len++) {
        if (lowerSeg.length >= len) {
          for (let i = 0; i <= lowerSeg.length - len; i++) {
            const sub = lowerSeg.slice(i, i + len);
            if (!isStopwordOrNoise(sub)) {
              candidateTokens.push(sub);
            }
          }
        }
      }
    }
    return Array.from(new Set(candidateTokens));
  }

  /**
   * 关联线索重新激活 (Contextual Reactivation)
   * 检查用户输入是否包含记忆印痕或自发便签的特征关键词/语义片段；
   * 若命中，则唤醒该记忆痕迹，重置未召回跨度（印痕不立刻改 tier 以护前缀缓存；selfNotes 仅挂 dynamicBody 尾部，可即时回升并重开一次回流资格）。
   * 零 API 成本，纯本地关键词关联（P1-3）。
   * 增加停用词过滤与最小有效词长限制（纯中文子串长 >= 5 或有效 token 词长 >= 3），避免日常高频词误唤醒。
   */
  reactivateByContext(userText, currentWindow) {
    this._pendingAssociativeCue = null;
    this._lastHop2Observation = null;
    this._lastHop2Observation = null;
    if (!userText || typeof userText !== 'string') return [];
    const text = userText.trim();
    if (text.length < 2) return [];

    const uniqueTokens = this._extractRecallTokens(text);
    const indexedHits = this.isHippocampalIndexingActive
      ? this.engramGraph.matchIndexedConcepts(text)
      : [];
    if (uniqueTokens.length === 0 && indexedHits.length === 0) return [];

    const curWin = currentWindow || this.data.windowNo;
    const topN = Number.isFinite(this.memoryRecallTopN) ? this.memoryRecallTopN : 1;
    const allowRecall = topN > 0;

    // ① 印痕部分（依赖 engramManager）
    const reactivated = [];
    if (allowRecall && this.isMemoryDynamicsActive) {
      // 🔴 D-23：候选范围放开到**全部** trace（原来只认 DORMANT ⇒ 增强几乎不触发）。
      //   实测：她 5 段记忆里零条 DORMANT，整个强化系统空转。
      //   但**必须同时做去重**：只让「本窗口尚未被巩固」的印痕参与 top-N 争夺，
      //   否则已吃饱的段霸占名额，白错过抢救别段的机会。
      const candidates = this.engramManager.getAllTraces()
        .filter((t) => t && t.lastRetrievedWindow !== curWin);
      if (candidates.length > 0 && uniqueTokens.length > 0) {
        const winMap = new Map();
        for (const w of this.data.windows) {
          if (w && typeof w.no === 'number') winMap.set(w.no, w.text || '');
        }
        const scored = [];
        for (const trace of candidates) {
          const winNo = trace.sourceWindowNo || trace.createdWindow;
          const winText = winMap.get(winNo);
          if (!winText) continue;

          const lowerWin = winText.toLowerCase();
          let score = 0;
          for (const tok of uniqueTokens) {
            if (lowerWin.includes(tok)) score++;
          }
          if (score > 0) scored.push({ trace, score });
        }
        if (scored.length > 0) {
          scored.sort((a, b) => b.score - a.score);   // 高分优先（同分保持稳定序）
          for (let i = 0; i < Math.min(topN, scored.length); i++) {
            const res = this.engramManager.reactivate(scored[i].trace.traceId, curWin);
            if (res) {
              reactivated.push(res);
              // v2.2-a：共激活边写入（与本窗已激活的其他印痕建立/强化共激活边，确定性排序限最近 3 个 peer 防组合爆炸）
              if (this.isEngramGraphActive) {
                const peerTraces = this.engramManager.getAllTraces()
                  .filter((t) => t && t.lastRetrievedWindow === curWin && t.traceId !== res.traceId)
                  .sort((a, b) => (Number(b.retrievalCount) || 0) - (Number(a.retrievalCount) || 0)
                    || (Number(b.currentStrength) || 0) - (Number(a.currentStrength) || 0)
                    || String(a.traceId).localeCompare(String(b.traceId)))
                  .slice(0, 3);
                for (const peer of peerTraces) {
                  this.engramGraph.recordCoactivation(res.traceId, peer.traceId, curWin);
                }
              }
            }
          }
        }
      }

      // ①-b v2.2.2.2.2 M2：海马索引二分图与 1~2 跳主动多跳语境唤醒（不中途改写 systemText）
      if (this.isHippocampalIndexingActive) {
        const reactivatedIds = new Set(reactivated.map((t) => t.traceId));
        const allTraces = this.engramManager.getAllTraces();
        const activeSeedIds = allTraces
          .filter((t) => t && t.lastRetrievedWindow === curWin)
          .map((t) => t.traceId);
        const hopCandidates = allTraces
          .filter((t) => t && t.lastRetrievedWindow !== curWin && !reactivatedIds.has(t.traceId));
        const combinedCues = Array.from(new Set([...indexedHits, ...uniqueTokens]));
        if (hopCandidates.length > 0 && combinedCues.length > 0) {
          const hopHits = this.engramGraph.spreadRecallFromCues(
            combinedCues,
            activeSeedIds,
            hopCandidates,
            { currentWindow: curWin, topN: Math.max(2, topN), allTraces }
          );
          let hop2HitCount = 0;
          let dormantHop2Count = 0;
          let queuedCueWindowNo = null;
          let cueBlockedByWindowFlood = false;
          let firstHop2SourceWindowNo = null;
          for (const hit of hopHits) {
            const prevTier = hit.trace.tier;
            const res = this.engramManager.reactivate(hit.trace.traceId, curWin);
            if (!res) continue;
            if (typeof this.engramManager.markAwakeTagged === 'function') {
              this.engramManager.markAwakeTagged(res.traceId, curWin);
            }
            if (!reactivatedIds.has(res.traceId)) {
              reactivated.push(res);
              reactivatedIds.add(res.traceId);
            }
            if (hit.hop === 2) {
              hop2HitCount++;
              const wNo = hit.trace.sourceWindowNo || hit.trace.createdWindow;
              if (firstHop2SourceWindowNo === null && Number.isInteger(wNo)) {
                firstHop2SourceWindowNo = wNo;
              }
              if (prevTier === ENGRAM_TIERS.DORMANT) {
                dormantHop2Count++;
                if (this.data.lastAssociativeCueWindow === curWin) {
                  cueBlockedByWindowFlood = true;
                } else if (!this._pendingAssociativeCue) {
                  const winRec = (this.data.windows || []).find((w) => w && w.no === wNo);
                  const rawWinText = winRec && typeof winRec.text === 'string' ? winRec.text.trim() : '';
                  if (rawWinText) {
                    const snippet = rawWinText.replace(/\s+/g, ' ').slice(0, 22);
                    const cueText = `【联想浮现】刚才提到的话让你隐约想起第 ${wNo} 段往事：“${snippet}”；仅作自然语境参考，不必刻意转题`;
                    this._pendingAssociativeCue = { windowNo: wNo, text: cueText.slice(0, 80) };
                    queuedCueWindowNo = wNo;
                  }
                }
              }
            }
          }
          if (hop2HitCount > 0) {
            this._lastHop2Observation = {
              windowNo: curWin,
              hop2HitCount,
              dormantHop2Count,
              queuedCueWindowNo,
              cueBlockedByWindowFlood,
              sourceWindowNo: queuedCueWindowNo !== null ? queuedCueWindowNo : firstHop2SourceWindowNo
            };
          }
        }
      }
    }

    // ② v2.0-s1（s1-b）：selfNotes 独立唤醒（不依赖 engramManager，不进 system 前缀，不影响其余已读条目反唠叨）
    const selfNoteReactivated = allowRecall
      ? selfNotesStore.reactivateSelfNotesByTokens(this, uniqueTokens, curWin, topN)
      : 0;

    // ③ v2.2-a：curiosityQueue 对话触及计数（独立于 topN <= 0 守卫；绝不改数组顺序或 q 文本，护前缀缓存）
    let curiosityTouched = false;
    if (this.epistemicForagingEnabled && Array.isArray(this.data.curiosityQueue) && this.data.curiosityQueue.length > 0) {
      for (const item of this.data.curiosityQueue) {
        if (!item || item.asked === true || typeof item.q !== 'string' || !item.q.trim()) continue;
        // 专用 lastMentionedWindow 判重（不与 lastTouchedWindow 混用，避免新入队当窗首次提及被误吞）
        if (item.lastMentionedWindow === curWin) continue;
        const lowerQ = item.q.toLowerCase();
        let hit = false;
        for (const tok of uniqueTokens) {
          if (lowerQ.includes(tok)) {
            hit = true;
            break;
          }
        }
        if (hit) {
          item.mentionCount = Math.min(5, (Number(item.mentionCount) || 0) + 1);
          item.lastMentionedWindow = curWin;
          item.lastTouchedWindow = curWin;
          item.epistemicGain = computeCuriosityGain(
            item,
            curWin,
            Number.isFinite(item.lastWindowTension) ? item.lastWindowTension : 0
          );
          curiosityTouched = true;
        }
      }
    }

    if (reactivated.length > 0 || selfNoteReactivated > 0 || curiosityTouched) {
      this.save();
    }
    return reactivated;
  }

  /**
   * v2.2.2.2.2 M2：取出并消费（或不消费）当轮 2 跳主动联想线索。
   * 当轮若已触发普鲁斯特非自愿回忆，consume=false，避免双重挂尾骚扰并保留额度。
   */
  takeAssociativeCue(currentWindow, consume = true) {
    const cue = this._pendingAssociativeCue;
    this._pendingAssociativeCue = null;
    if (!cue || !cue.text || !consume) return '';
    const curWin = Number.isFinite(currentWindow) ? currentWindow : (this.data.windowNo || 1);
    if (this.data.lastAssociativeCueWindow === curWin) return '';
    this.data.lastAssociativeCueWindow = curWin;
    this.save();
    return cue.text;
  }

  /**
   * v2.2.2.2.2 观测出口：只读一次消费本轮 2 跳唤醒瞬时观测（零写盘、不改主路径签名）。
   */
  consumeLastHop2Observation() {
    const obs = this._lastHop2Observation;
    this._lastHop2Observation = null;
    return obs;
  }

  /**
   * v1.0.5 普鲁斯特式非自愿回忆浮现 (Involuntary Evocation)
   *
   * 核心机制与不变式：
   * 1. 严格双重防洪门禁：
   *    - 物理时间门禁：距离上次浮现须 >= 12 小时 (12 * 3600 * 1000)
   *    - 窗口单次门禁：同一窗口内最多触发 1 次 (this.data.lastInvoluntaryWindow === curWin)
   * 2. 候选池限定为真实的 FADING / DORMANT 印痕，且本窗尚未被召回 (lastRetrievedWindow !== curWin)
   * 3. 确定性排序：优先选取距离上次召回最久远、强度最低的印痕
   * 4. 真实性约束：引证内容必须真实来自 memory.data.windows，绝不虚构
   * 5. 说了即记：当场调用 engramManager.reactivate()，关窗 decayAll 平滑结算
   */
  triggerInvoluntaryRecall(currentWindow, at) {
    if (!this.isMemoryDynamicsActive) return null;
    const curWin = Number.isFinite(currentWindow) ? currentWindow : (this.data.windowNo || 1);
    const now = Number.isFinite(at) ? at : Date.now();

    // 门禁 1：同一窗口内最多触发 1 次
    if (this.data.lastInvoluntaryWindow === curWin) return null;

    // 门禁 2：物理时间距上次浮现不足 12 小时拦截
    const lastAt = Number(this.data.lastInvoluntaryAt) || 0;
    if (lastAt > 0 && (now - lastAt < 12 * 3600 * 1000)) return null;

    // 候选池：从休眠态 (DORMANT) 与衰退态 (FADING) 中筛选本窗尚未被召回的真实印痕
    const dormant = this.engramManager.getDormantTraces();
    const fading = this.engramManager.getFadingTraces();
    const pool = [...dormant, ...fading].filter(t => t && t.lastRetrievedWindow !== curWin);
    if (!pool.length) return null;

    // 建立窗口事实索引
    const winMap = new Map();
    for (const w of (this.data.windows || [])) {
      if (w && typeof w.no === 'number' && typeof w.text === 'string' && w.text.trim()) {
        winMap.set(w.no, w.text.trim());
      }
    }

    // 过滤出在真实 windows 归档中切实有记录的候选
    const validCandidates = pool.filter(t => {
      const wNo = t.sourceWindowNo || t.createdWindow;
      return winMap.has(wNo);
    });
    if (!validCandidates.length) return null;

    // 确定性排序：优先取最久未被召回（lastRetrievedWindow 最小），次取强度最低，最后按 traceId 稳定决胜
    validCandidates.sort((a, b) => {
      const aRet = a.lastRetrievedWindow ?? a.createdWindow ?? 0;
      const bRet = b.lastRetrievedWindow ?? b.createdWindow ?? 0;
      if (aRet !== bRet) return aRet - bRet;
      const aStr = Number(a.currentStrength) || 0;
      const bStr = Number(b.currentStrength) || 0;
      if (aStr !== bStr) return aStr - bStr;
      return String(a.traceId).localeCompare(String(b.traceId));
    });

    // v2.2-a：若共激活图谱启用且本窗已有激活种子印痕，优先按联想边权总和择优（无达标候选时无缝回退原排序）
    let chosen = validCandidates[0];
    if (this.isEngramGraphActive) {
      const seedIds = this.engramManager.getAllTraces()
        .filter((t) => t && t.lastRetrievedWindow === curWin)
        .map((t) => t.traceId);
      if (seedIds.length > 0) {
        const assocRanked = this.engramGraph.rankAssociatedCandidates(seedIds, validCandidates, { minWeight: 1.2 });
        if (assocRanked.length > 0) {
          chosen = assocRanked[0];
        }
      }
    }
    const winNo = chosen.sourceWindowNo || chosen.createdWindow;
    const winText = winMap.get(winNo);
    const snippet = winText.slice(0, 60).replace(/[\r\n]+/g, ' ');

    // 状态标记与记账
    this.data.lastInvoluntaryWindow = curWin;
    this.data.lastInvoluntaryAt = now;
    this.engramManager.reactivate(chosen.traceId, curWin);
    this.save();

    return {
      traceId: chosen.traceId,
      windowNo: winNo,
      text: '【偶发记忆浮现】脑海中忽然闪过第 ' + winNo + ' 段往事的一抹浮光（当时：“' + snippet + '”）；这只是心绪沉静时的自然浮现，若当期语境合适可淡淡提上一笔，绝不生硬强转话题'
    };
  }

  flush() {
    this.writer.flush();
    if (this.engramGraph && typeof this.engramGraph.flush === 'function') {
      this.engramGraph.flush();
    }
  }

  get history() { return this.data.history; }
  get windows() { return this.data.windows; }

  /* ---------- 追加与回滚 ---------- */

  append(role, content, meta = {}) {
    this.data.nextMessageSeq = (this.data.nextMessageSeq || 0) + 1;
    const msgSeq = this.data.nextMessageSeq;
    const messageId = meta.messageId || ('m-' + String(msgSeq).padStart(6, '0'));
    const bridge = meta.bridge === true;
    const windowNo = meta.windowNo ?? this.data.windowNo;
    const isUserTurn = role === 'user' && !meta.synthetic && !bridge;
    const roundNo = meta.roundNo ?? (isUserTurn ? this.data.turnsInWindow + 1 : this.data.turnsInWindow);

    // M12: 防御 meta 意外覆盖核心因果字段（如 content/windowNo/roundNo/t/bridge/role/messageId/msgSeq 等）
    const {
      messageId: _mId,
      msgSeq: _mSeq,
      role: _r,
      content: _c,
      windowNo: _wNo,
      roundNo: _rNo,
      t: _t,
      bridge: _b,
      synthetic: _syn,
      sender: _sender,
      ...safeMeta
    } = meta;
    const cleanSender = sanitizeMessageSender(meta.sender);

    const entry = {
      ...safeMeta,
      messageId,
      msgSeq,
      role,
      content,
      windowNo,
      roundNo,
      synthetic: !!meta.synthetic,
      bridge,
      ...(cleanSender ? { sender: cleanSender } : {}),
      t: Date.now()
    };
    this.data.history.push(entry);
    if (isUserTurn) {
      this.data.turnsInWindow++;
      this.data.totalTurns++;
    }
    this.save();
    return entry;
  }

  /**
   * 回滚最后 n 条。请求失败或被打断时调用 ——
   * 否则历史里会留下没有回复的 user 消息，下次请求出现连续两条 user。
   */
  rollback(n = 1) {
    for (let i = 0; i < n; i++) {
      const m = this.data.history.pop();
      if (!m) break;
      if (m.role === 'user' && !m.synthetic && !m.bridge) {
        this.data.turnsInWindow = Math.max(0, this.data.turnsInWindow - 1);
        this.data.totalTurns = Math.max(0, (this.data.totalTurns || 0) - 1);
      }
    }
    this.save();
  }

  /* ---------- 计量 ---------- */

  historyTokens() {
    return this.data.history.reduce((s, m) => s + msgTokens(m), 0);
  }

  memoryTokens() {
    return this.data.windows.reduce((s, w) => s + estimateTokens(w.text), 0);
  }

  /**
   * 🔴 丙（2026-10-07）：**她实际看得到的**长期记忆 token 数。
   *
   * ## 为什么不能直接用 memoryTokens()
   *   `memoryTokens()` 统计 `data.windows` 的**全部原文**。但开启动力学后：
   *     · DORMANT 段**整段移出** systemText（她看不到）
   *     · FADING 段只投影 `fadingMaxChars` 字
   *   于是「看不到的段落仍在挤占预算」—— 预算账目与她的视野不一致。
   *
   * ## 后果（实测口径）
   *   真实数据：原文合计 5152 tok，但按可见口径只有约 3000 出头。
   *   继续用全原文口径 ⇒ **虚高计费** ⇒ 过早触发不可逆的 applyMerge。
   *
   * ## 判据与渲染严格同源
   *   ⚠️ 这里的「可见」必须与 `systemText()` 的投影规则**逐条一致**，
   *      否则两份口径迟早漂移（那正是本仓反复踩过的坑）。
   *      对应关系：dormant → 0；fading → min(len, fadingMaxChars)+3（省略号）；其余 → 全文。
   *      无动力学（基线）时**不截断也不剔除** ⇒ 与 memoryTokens() 等价，既有行为不变。
   */
  visibleTokens() {
    if (!this.isMemoryDynamicsActive) return this.memoryTokens();
    const dormantNos = new Set(this.engramManager.getDormantTraces().map((t) => t.sourceWindowNo));
    const fadingNos = new Set(this.engramManager.getFadingTraces().map((t) => t.sourceWindowNo));
    const cap = Number.isFinite(this.fadingMaxChars) ? this.fadingMaxChars : 60;
    return this.data.windows.reduce((sum, w) => {
      if (dormantNos.has(w.no)) return sum;                 // 整段移出视野
      const full = String(w.text || '');
      if (fadingNos.has(w.no) && full.length > cap) {
        return sum + estimateTokens(truncateFadingText(full, cap));
      }
      return sum + estimateTokens(full);
    }, 0);
  }

  contextTokens() {
    // 出生时刻、当前自我投影与穿着块均在 system 里，统计必须算上，否则面板上的上下文数字偏低
    return estimateTokens(this.persona)
      + estimateTokens(this.birthBlock || '')
      + estimateTokens(this.selfProjection || '')
      + estimateTokens(this.wardrobe || '')
      + this.memoryTokens() + this.historyTokens();
  }

  /** 是否需要关闭当前窗口 */
  needsWindowReset() {
    if (this.data.turnsInWindow >= this.windowTurns) return true;
    // token 兜底要求历史确实比尾部多，否则裁完还判超，
    // 会退化成每轮都关窗（尾部本身很长时长尾消息时）。
    return this.data.history.length > this.keepTail
        && this.historyTokens() > this.windowMaxTokens;
  }

  /** 长期记忆是否超预算。
   *
   *  🔴 丙：判据改用 `visibleTokens()`（她实际看得到的部分）——
   *    理由见 visibleTokens() 的注释：预算的物理目的是「防 prompt 过长」，
   *    而看不到的段（DORMANT）根本不进 prompt。用全原文口径会导致
   *    **虚高计费 + 过早触发不可逆合并**。
   *  ⚠️ 无动力学时 visibleTokens() 与 memoryTokens() 完全等价，基线行为不变。 */
  needsMemoryMerge() {
    return this.visibleTokens() > this.memoryCap && this.data.windows.length > 1;
  }

  /**
   * v0.9.9 Batch 2: 底座深处经历地平线 —— 只在窗口轮转时刻重算（窗口内逐字节稳定，护前缀缓存）。
   * 钉子2：只统计休眠段编号（真删除的段不报；「完整沉淀在底座」以归档层为准恒真）；
   * 钉子3：FADING 渐褪段仍走 systemText 的截断显示，这里只管深层沉淀段；
   * 零研究标签：DORMANT/FADING/ENGRAM 等字样绝不进心智视野。
   */
  refreshDeepHorizon() {
    let horizon = '';
    if (this.isMemoryDynamicsActive && this.data.windows.length) {
      const dormantNos = [...new Set(this.engramManager.getDormantTraces().map(t => t.sourceWindowNo))]
        .filter(no => this.data.windows.some(w => w.no === no))
        .sort((a, b) => a - b);
      if (dormantNos.length) {
        const lo = dormantNos[0];
        const hi = dormantNos[dormantNos.length - 1];
        const range = lo === hi ? '第 ' + lo + ' 段' : '第 ' + lo + '~' + hi + ' 段';
        horizon = '【底座深处沉淀】\n- 包含更早期的' + range + '经历：它们完整沉淀在你的底座中，当前未在近处调起；'
          + '你知晓其真实存在并以此如实表达距离感，但不得据此虚构未曾发生过的细节；未曾发生的事情依然如实说明不知道。';
      }
    }
    this.data.deepHorizon = horizon;
    return horizon;
  }

  /**
   * v0.9.9 意志层·好奇：未解疑问队列 —— 只在窗口轮转时刻更新（窗口内逐字节稳定）。
   * FIFO 上限 5 条，新疑问顶替旧疑问：没被解开的疑问会被更新的疑问自然冲淡，
   * 被解开的答案则自然进 stableFacts / 经历（不做问答配对，纯本地确定性代数）。
   */
  refreshCuriosity(unresolved, windowNo, opts = {}) {
    const curWin = Number.isFinite(windowNo) ? windowNo : (this.data.windowNo || 1);
    const incoming = Array.isArray(unresolved)
      ? unresolved.filter(q => typeof q === 'string' && q.trim())
        .map(q => ({
          q: q.trim().slice(0, 120),
          windowNo: windowNo || null,
          ...(this.epistemicForagingEnabled ? {
            mentionCount: 0,
            lastMentionedWindow: null,
            lastTouchedWindow: curWin,
            epistemicGain: 1.0
          } : {})
        }))
      : [];
    // 🔴 D-25：关窗出队 —— 被问出口的疑问**只在这里**移除（护前缀缓存红线）。
    //   【尚未解开的疑问】块长在 systemText 里，队列一变 systemText 就变；
    //   所以增删全部收敛在关窗这一刻（与 incoming 同刻），窗口内逐字节稳定。
    //   开口那一次只打 asked 标记（标记不改注入文本，见 markCuriosityAsked）。
    const queue = (Array.isArray(this.data.curiosityQueue) ? this.data.curiosityQueue : [])
      .filter((x) => x && x.asked !== true);
    if (!this.epistemicForagingEnabled) {
      this.data.curiosityQueue = queue.concat(incoming).slice(-5);
      return this.data.curiosityQueue;
    }

    const windowTension = (opts && Number.isFinite(opts.windowTension))
      ? Math.max(0, Math.min(1, opts.windowTension))
      : 0;
    const merged = queue.concat(incoming).map((rawItem, idx) => {
      const item = { ...rawItem };
      if (!Number.isFinite(item.mentionCount)) item.mentionCount = 0;
      if (item.lastMentionedWindow === undefined) item.lastMentionedWindow = null;
      if (!Number.isFinite(item.lastTouchedWindow)) {
        item.lastTouchedWindow = Number.isFinite(item.windowNo) ? item.windowNo : curWin;
      }
      item.lastWindowTension = windowTension;
      item.epistemicGain = computeCuriosityGain(item, curWin, windowTension);
      return { item, idx };
    });

    merged.sort((a, b) => {
      if (b.item.epistemicGain !== a.item.epistemicGain) {
        return b.item.epistemicGain - a.item.epistemicGain;
      }
      const aWin = Number.isFinite(a.item.windowNo) ? a.item.windowNo : 0;
      const bWin = Number.isFinite(b.item.windowNo) ? b.item.windowNo : 0;
      // 同分不同窗保留较新入队者；同分且同窗严格保持原数组顺序（保护同窗既有 FIFO 语义）
      if (aWin !== bWin) return bWin - aWin;
      return a.idx - b.idx;
    });

    this.data.curiosityQueue = merged.slice(0, 5).map((x) => x.item);
    return this.data.curiosityQueue;
  }

  /**
   * 🔴 D-25：她真的把问题问出口了 —— 对着**队首原话**打 asked 标记。
   *
   *   ## 为什么只标记、不删除
   *   删除 = 当场改 systemText = 破前缀缓存（D-22 / D-23 的实测教训）；
   *   标记对注入文本零影响（build 里 asked 条目照常列出，直到关窗统一出队）。
   *
   *   ## 为什么按原话精确匹配、找不到就什么都不标
   *   若她现场换了问法/问了别的，我们**猜不出**她问的是哪个 ——
   *   猜一个去标就是伪造事实。宁可这次不标（最坏结果：那问题将来再被问一次，
   *   有 40 分钟节流与 spokenDuringIdle 刹车兜底），也绝不标错。
   */
  markCuriosityAsked(question) {
    const q = typeof question === 'string' ? question.trim() : '';
    if (!q || !Array.isArray(this.data.curiosityQueue)) return false;
    const hit = this.data.curiosityQueue.find((x) => x && x.q === q);
    if (!hit) return false;
    if (hit.asked === true) return true;   // 幂等：已标过
    hit.asked = true;
    // 标记不急着同步刷盘（最坏 = 重启后同题再问一次，节流兜底）；内容不丢。
    this.save(false);
    return true;
  }

  /** 🔴 D-25：供主动破冰取「放最久的那个」未解疑问（开启 epistemicForaging 时取 epistemicGain 最高者，不改队列顺序；已问的跳过）。 */
  nextCuriosity() {
    if (!Array.isArray(this.data.curiosityQueue)) return null;
    if (!this.epistemicForagingEnabled) {
      const hit = this.data.curiosityQueue.find((x) => x && x.asked !== true
        && typeof x.q === 'string' && x.q.trim());
      return hit ? hit.q : null;
    }
    const curWin = this.data.windowNo || 1;
    let best = null;
    let bestGain = -Infinity;
    for (const item of this.data.curiosityQueue) {
      if (!item || item.asked === true || typeof item.q !== 'string' || !item.q.trim()) continue;
      const gain = Number.isFinite(item.epistemicGain)
        ? item.epistemicGain
        : computeCuriosityGain(item, curWin, 0);
      if (gain > bestGain) {
        bestGain = gain;
        best = item;
      }
    }
    return best ? best.q : null;
  }

  /**
   * v1.0.5 梦境潜意识发酵标记：梦境生成成功后，标记对应未解疑问已被梦境重组。
   * 采用 this.save(false) 延迟写盘，内容不丢且不阻塞关窗结算。
   * 仅为对象追加 internal metadata，绝不更改 q 本身（保持 systemText 逐字节恒等）。
   */
  markCuriosityIncubated(questionOrTexts, windowNo) {
    if (!Array.isArray(this.data.curiosityQueue)) return false;
    const targets = Array.isArray(questionOrTexts)
      ? questionOrTexts.map(t => typeof t === 'string' ? t.trim() : '').filter(Boolean)
      : (typeof questionOrTexts === 'string' && questionOrTexts.trim() ? [questionOrTexts.trim()] : []);
    if (!targets.length) return false;

    let marked = false;
    for (const q of targets) {
      const hit = this.data.curiosityQueue.find(x => x && x.q === q);
      if (hit && !hit.incubated) {
        hit.incubated = true;
        hit.incubatedWindow = Number.isFinite(windowNo) ? windowNo : (this.data.windowNo || 1);
        hit.incubatedAt = Date.now();
        if (this.epistemicForagingEnabled) {
          hit.epistemicGain = computeCuriosityGain(
            hit,
            hit.incubatedWindow,
            Number.isFinite(hit.lastWindowTension) ? hit.lastWindowTension : 0
          );
        }
        marked = true;
      }
    }
    if (marked) {
      this.save();
    }
    return marked;
  }

  /* ---------- v1.0 生命机制（§4.7 #3 词汇表）：语言指纹的唯一入库口 ----------
     门槛（设计书拍板 + 架构评审）：
     1. 零先验：初始空表，唯一来源是她自己的话（messageId 引证）；
     2. 不可伪造：messageId 必须解析到真实历史，解析不到拒收；
     3. v1.0.6 起支持自创（coinage/metaphor/nickname）与双方专属暗号（adopted，五重严格门禁）；
     4. 状态三态对齐 EngramTrace 梯队：ACTIVE | FADING | DORMANT，只淡化不删除（D-005）。
     防工具化红线：本层零定时器、零提醒。 */
  _resolveMessage(messageId, opts) {
    if (!messageId || typeof messageId !== 'string') return null;
    const fromHistory = (this.data.history || []).find((m) => m && m.messageId === messageId);
    if (fromHistory) return fromHistory;
    if (opts && Array.isArray(opts.messages)) {
      const fromOpts = opts.messages.find((m) => m && m.messageId === messageId);
      if (fromOpts) return fromOpts;
    }
    // v1.0 快照引证（架构评审提醒 1）：关窗时历史已裁到 keepTail=6，
    // 本窗合法 ID 需对照快照白名单解析，防止裁头误判成伪造。
    if (opts && Array.isArray(opts.knownIds) && opts.knownIds.indexOf(messageId) >= 0) {
      return { messageId, role: 'unknown', content: '' };
    }
    return null;
  }

  addLexicon(entry = {}, opts = {}) {
    return lexiconStore.addLexicon(this, entry, opts);
  }

  refreshLexiconDynamics(activeItems = [], windowNo) {
    return lexiconStore.refreshLexiconDynamics(this, activeItems, windowNo);
  }

  addExpectation(entry = {}, opts = {}) {
    return expectationsStore.addExpectation(this, entry, opts);
  }

  resolveExpectation(id, outcome = {}, opts = {}) {
    return expectationsStore.resolveExpectation(this, id, outcome, opts);
  }

  /* ---------- 面板 B：连接桥观测出口（V3.1 §3 双读路径） ---------- */

  /**
   * 面板 B（观测看板）专用快照：**给人看，不进 Prompt**。
   *
   * 为什么要分两条路（这是本轮最关键的设计约束）：
   *   面板 A（主体心智）进 Prompt，它的文本在一个窗口内必须**逐字不变**，
   *   否则前缀缓存整段失效。所以 trace.tier 只能由关窗时的 decayAll() 写定。
   *   但面板 B 要显示"此刻真实衰减到哪了"——如果照抄 trace.tier，
   *   看板会比实际慢一个关窗周期，看上去"记忆还很清楚，其实已经淡了"。
   *
   * 干净解：computeEngramDecay() 是**纯函数**（只读 trace、不写回、不落盘），
   * 所以"重算一个数给人看"零成本、零副作用、**不碰任何进 Prompt 的文本**。
   * 破缓存的是"改变进 Prompt 的文本"，不是"多算一个数"。
   *
   * @param {number} [currentWindow] 观察时刻；缺省用当前窗口号
   * @returns {{windowNo:number, generatedAt:number, traces:Array, expectationOutcomes:Array, summary:object}}
   */
  observationSnapshot(currentWindow) {
    const w = Number.isFinite(currentWindow) ? currentWindow : (this.data.windowNo || 1);
    const { classifyBadges } = require('./memory-dynamics');

    // 印痕：强度维度走纯函数实时算；promptTier 保留关窗定值供对照
    const traces = this.isMemoryDynamicsActive
      ? this.engramManager.tiersForDisplay(w).map((t) => {
          const badges = classifyBadges({ tier: t.tier });
          return {
            traceId: t.traceId,
            sourceWindowNo: t.sourceWindowNo,
            currentStrength: t.currentStrength,
            // tierForDisplay = 实时纯算（给人看）；tierForPrompt = 关窗定值（进 Prompt）
            tierForDisplay: t.tier,
            tierForPrompt: t.tierForPrompt,
            driftedFromPrompt: t.driftedFromPrompt,
            badges: badges.badges
          };
        })
      : [];

    // 愿望：结果维度独立于记忆强度，两者正交
    const expectationOutcomes = (Array.isArray(this.data.expectations) ? this.data.expectations : [])
      .filter((x) => x && x.status && x.status !== 'open')
      .map((x) => {
        const badges = classifyBadges({ outcome: x.status });
        return {
          id: x.id,
          status: x.status,
          outcomeAt: x.outcome ? x.outcome.at : null,
          badges: badges.badges
        };
      });

    const summary = { ACTIVE: 0, FADING: 0, DORMANT: 0 };
    for (const t of traces) if (summary[t.tierForDisplay] !== undefined) summary[t.tierForDisplay] += 1;

    return {
      windowNo: w,
      generatedAt: Date.now(),
      traces,
      expectationOutcomes,
      summary,
      // 明示：本快照绝不进 Prompt，也绝不写盘（调用方若要落盘须自行决策）
      promptSafe: false,
      persistence: 'none'
    };
  }

  /* ---------- 发给 API 的消息 ---------- */

  systemText() {
    // 顺序要紧：人设 -> 出生时刻 -> 长期记忆（含图式/地平线/未解疑问/自创词/预期/关系锚定/离线碎片）
    // -> 当前自我投影 -> 穿着块，穿着块必须在**最末尾**。
    //
    // 前缀缓存按"从头到哪儿开始不一样"来命中，所以一段会不会连累别处，
    // 只看它前面有多少字节是稳定的。
    //   - 出生时刻永久不变，紧跟人设，连关窗都不波及；
    //   - 当前自我投影仅在关窗结算同步刷新，位于穿着块之前，换装不连累它 miss；
    //   - 穿着块是这套文本里唯一会在聊天中途突然变的一块（换一次衣服就变），放在记忆里就要连累记忆：
    //       persona + 穿着 + 长期记忆 + 历史   换装 → 长期记忆和历史全部未命中
    //       persona + 长期记忆 + 穿着 + 历史   换装 → 只有穿着之后的一段未命中
    // 以前这里恰好是前一种，而注释和 README 都写的"挂在 system 末尾"——
    // 文档说的是意图，代码干的是另一件事，这种不一致最坑：看文档的人会以为
    // 已经有保证了。顺序不变式由 test/brain.test.js「穿着块就是 system 的结尾」
    // 那组用例钉住（那组在旧顺序下会红），不靠注释维持。
    let s = this.persona;
    if (this.birthBlock) s += '\n\n' + this.birthBlock;
    if (this.data.windows.length) {
      let activeWindows = this.data.windows;
      let dormantNos = new Set();
      let fadingNos = new Set();

      if (this.isMemoryDynamicsActive) {
        dormantNos = new Set(this.engramManager.getDormantTraces().map(t => t.sourceWindowNo));
        fadingNos = new Set(this.engramManager.getFadingTraces().map(t => t.sourceWindowNo));
        activeWindows = this.data.windows.filter(w => !dormantNos.has(w.no));
      }

      if (activeWindows.length) {
        const mem = activeWindows
          .map(w => {
            const isFading = this.isMemoryDynamicsActive && fadingNos.has(w.no);
            if (isFading) {
                      const tag = w.early ? '【早期（渐褪）】' : `【第${w.no}段（渐褪）】`;
              // 🔴 丙：截断长度可配（原先硬编码 60 —— 实测连一句完整的话都放不下，
              //   读起来是断句碎片而不是「渐褪」）。生效值来自 engramManager.config。
              const cap = Number.isFinite(this.fadingMaxChars) ? this.fadingMaxChars : 60;
              const text = (w.text && w.text.length > cap) ? truncateFadingText(w.text, cap) : (w.text || '');
              return tag + text;
            }
            const tag = w.early ? '【早期】' : `【第${w.no}段】`;
            return tag + (w.text || '');
          })
          .join('\n');
        s += '\n\n【你与此前的记忆】\n' + mem;
      }
    }
    // v2.2.2.2.2 M3：CLS 语义图式层（仅注入经 >= 2 窗同化验证的 ACTIVE 图式，位于 windows 之后、deepHorizon 之前，维护穿着块末尾不变式）
    // v3.1 Batch 2：transactiveMemory 开启态下 systemText() 仅留 participant === 'shared'（Top-4）护前缀缓存且防跨主体泄露
    if (this.semanticSchemasEnabled) {
      const schemaBlock = this.transactiveMemoryEnabled
        ? schemaStore.formatSchemasBlock(this.data.schemas, { participantFilter: SHARED_PARTICIPANT, maxItems: 4 })
        : schemaStore.formatSchemasBlock(this.data.schemas);
      if (schemaBlock) s += '\n\n' + schemaBlock;
    }
    // v0.9.9 Batch 2: 底座深处经历地平线 —— 钉子1：必须在 activeWindows 守卫之外
    //（全部段落休眠的时刻恰恰最需要它）；只在窗口轮转时重算，窗口内逐字节稳定。
    if (this.isMemoryDynamicsActive && this.data.deepHorizon) s += '\n\n' + this.data.deepHorizon;
    // v0.9.9 意志层·好奇：未解疑问进视野（轻版 —— 只在回复中自然带问，不做主动弹窗求知）。
    // 反骚扰闩写死在块内：一次最多一个、绝不连环审问。
    const cur = Array.isArray(this.data.curiosityQueue) ? this.data.curiosityQueue : [];
    if (cur.length) {
      s += '\n\n【尚未解开的疑问】（这是你自己的未解问题，不是任务；只在自然的时机提起，一次最多一个，绝不连环审问）\n'
        + cur.map(x => '- ' + x.q).join('\n');
    }
    // v1.0 §4.7 #3 语言连续性：自创词按需回响（预算克制 Top 5，只供用不代写）
    // v3.1 Batch 2：transactiveMemory 开启态下 systemText() 仅留 participant === 'shared'（Top-3），专属称呼/暗号走当轮 dynamicBody
    const lex = (Array.isArray(this.data.lexicon) ? this.data.lexicon : [])
      .filter((x) => x && x.status === 'ACTIVE'
        && (!this.transactiveMemoryEnabled || legacyParticipantFor('lexicon', x) === SHARED_PARTICIPANT))
      .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))
      .slice(0, this.transactiveMemoryEnabled ? 3 : 5);
    if (lex.length) {
      s += '\n\n【你曾用过的词】初澜自创的词汇与隐喻，仅供你在合适语境中自然复用，绝不强求：\n'
        + lex.map((x) => '- ' + x.word + (x.gloss ? '：' + x.gloss : '')).join('\n');
    }
    // v1.0 §4.7 #4 时间矢量：open 预期进心智视野（预算克制最新 3 条，绝不做定时提醒）
    // v3.1 Batch 2：transactiveMemory 开启态下 expectations 全归具体参与者，整块迁至当轮尾部 dynamicBody（systemText 零残留）
    if (!this.transactiveMemoryEnabled) {
      const exps = (Array.isArray(this.data.expectations) ? this.data.expectations : [])
        .filter((x) => x && x.status === 'open')
        .slice(-3);
      if (exps.length) {
        s += '\n\n【当前指向未来的约定与预期】心智知晓即可，说不说由你自主决定，绝不做定时提醒：\n'
          + exps.map((x) => '- ' + x.text + (x.dueHint ? '（' + x.dueHint + '）' : '')).join('\n');
      }
    }
    // v2.2.2: 互惠关系锚定 —— 仅在关窗结算刷新，严格位于 expectations 与 dreamFragments/wardrobe 之间，维持「穿着块是 system 结尾」不变式
    // v3.1 Batch 2：transactiveMemory 开启态下 relationalAnchors 按当前发言人投进当轮尾部 dynamicBody
    if (this.relationalAnchorEnabled && !this.transactiveMemoryEnabled) {
      const anchorBlock = relationalAnchorStore.formatRelationalAnchorsBlock(this.data.relationalAnchors);
      if (anchorBlock) s += '\n\n' + anchorBlock;
    }
    // v0.9.9 五大方向·①：离线重组碎片块 —— 仅在真实存在归档碎片时注入，
    // 必须带防伪标签（非亲历，不得当亲历引用）；碎片只在窗口轮转时刻更新，窗口内逐字节稳定。
    // 位置必须在穿着块之前 —— 「穿着块是 system 结尾」是被测试钉死的顺序不变式。
    const frags = Array.isArray(this.data.dreamFragments) ? this.data.dreamFragments : [];
    if (frags.length) {
      s += '\n\n【离线重组碎片】（非亲历：静止时段离线重组的生成物，不是你真实经历过的对话，不得当作亲历引用）\n'
        + frags.map(f => '- ' + f).join('\n');
    }
    // 当前自我投影：仅在启动与关窗结算（growSelf 之后）同步刷新，严格位于穿着块之前，
    // 换装不连累自我投影 miss，窗内逐字节稳定。
    if (this.selfProjection) s += '\n\n' + this.selfProjection;
    // 穿着块只带真实状态，平时逐字节不变；换装那一次破缓存是必要的代价 ——
    // 不然模型只能凭想象回答自己穿了什么，就成了编造。
    if (this.wardrobe) s += '\n\n' + this.wardrobe;
    return s;
  }

  /**
   * v3.1 Batch 2：按当前发言人瞬时投影专属记忆（供 brain.js 拼入当轮尾部 dynamicBody）。
   *
   * 铁律：
   * 1. 纯只读、零写盘、绝不写入 this.data.history；
   * 2. transactiveMemoryEnabled !== true 时恒返回 ''；
   * 3. activeParticipant 必须为合法具体参与者（'owner' 或 'visitor:<validPeerId>'），
   *    非法、缺失或 'shared' 一律 fail-closed 返回 ''（绝不降级成 'owner' 防跨主体泄露）；
   * 4. 单轮硬顶：专属图式 <= 4 + 专属 open 预期 <= 3 + 专属关系锚点 <= 5 + 专属词库 <= 3；
   * 5. 严守 D-008：绝不输出 participant 内部键、epistemicOrigin、权重或内部 ID。
   */
  formatParticipantTailContext(activeParticipant) {
    if (!this.transactiveMemoryEnabled) return '';
    const target = normalizeParticipantKey(activeParticipant, { allowShared: false });
    if (!target) return '';

    const parts = [];

    // 1. 专属语义图式（ACTIVE && assimilationCount >= 2，Top 4）
    if (this.semanticSchemasEnabled) {
      const schemaBlock = schemaStore.formatSchemasBlock(this.data.schemas, {
        participantFilter: target,
        maxItems: 4,
        heading: '【与当前对话方的长期规律印象】（跨多段经历验证的稳定规律，仅作背景参考，绝不覆盖当轮事实）'
      });
      if (schemaBlock) parts.push(schemaBlock);
    }

    // 2. 专属 open 预期与约定（最新 3 条）
    const exps = (Array.isArray(this.data.expectations) ? this.data.expectations : [])
      .filter((x) => x && x.status === 'open' && legacyParticipantFor('expectations', x) === target)
      .slice(-3);
    if (exps.length) {
      parts.push(
        '【与当前对话方的约定与预期】心智知晓即可，说不说由你自主决定，绝不做定时提醒：\n'
        + exps.map((x) => '- ' + x.text + (x.dueHint ? '（' + x.dueHint + '）' : '')).join('\n')
      );
    }

    // 3. 专属互惠关系锚定（称呼 <= 2 + 互惠 <= 3，最多 5 条）
    if (this.relationalAnchorEnabled) {
      const anchorBlock = relationalAnchorStore.formatRelationalAnchorsBlock(
        this.data.relationalAnchors,
        { participant: target }
      );
      if (anchorBlock) parts.push(anchorBlock);
    }

    // 4. 专属称呼与默契词（ACTIVE 且 nickname/adopted，按权重降序 Top 3）
    const lex = (Array.isArray(this.data.lexicon) ? this.data.lexicon : [])
      .filter((x) => x && x.status === 'ACTIVE'
        && (x.kind === 'nickname' || x.kind === 'adopted')
        && legacyParticipantFor('lexicon', x) === target)
      .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))
      .slice(0, 3);
    if (lex.length) {
      parts.push(
        '【与当前对话方的专属称呼与默契词】仅供你在合适语境中自然复用，绝不强求：\n'
        + lex.map((x) => '- ' + x.word + (x.gloss ? '：' + x.gloss : '')).join('\n')
      );
    }

    return parts.join('\n\n');
  }

  /**
   * 构建发送给 LLM API 的完整消息列表。
   * optionsOrSuffix: 可以是附加在最新一条 user 消息末尾的瞬时上下文文本（字符串），
   * 或 { currentTurnSuffix: string }。
   * 瞬时上下文（如环境感知、动态自我账本投影）只在请求时动态拼装，
   * 绝不污染持久化的 this.data.history。
   */
  build(optionsOrSuffix = '') {
    const opts = (optionsOrSuffix && typeof optionsOrSuffix === 'object') ? optionsOrSuffix : {};
    const suffix = typeof optionsOrSuffix === 'string'
      ? optionsOrSuffix
      : (opts.currentTurnSuffix || '');
    const skipReunion = opts.skipReunion === true;
    const skipVision = opts.skipVision === true;
    const skipSandboxRead = opts.skipSandboxRead === true;
    const skipTicket = opts.skipTicket === true;

    /* ---- 枕边留置折叠（10-07）----
     *
     * 问题：她睡着时用户发的消息以 user 身份落盘（brain.js 的 sleepMode 分支），
     * 但那一轮不调 LLM、**没有任何请求发出去**。于是这条 user 会一直悬空，
     * 直到她下次开口 —— 而下一次开口时它就变成「连续两条 user」的坏形状
     * （实测 history 里 idx85 / idx162 两处命中，真数据坐实）。
     * 坏形状的后果是模型把两句话当成没人接的自言自语，回复对象含混。
     *
     * 做法：构建请求时把「尚未被回应的留置」折叠成一块，附在当轮最后一条 user 尾部，
     * 与 dynamicContext 同一个挂点（那里本来就是为瞬时上下文准备的，
     * 挂在尾部而不是 system，护前缀缓存）。
     *
     * 🔴 为什么重排历史不破坏前缀缓存 —— 这条是本改动的成立前提，必须守住：
     *   留置条目**从未出现在任何已发出的请求里**（睡着时压根不调 LLM）。
     *   所以没有「上一次请求的字节」可被打破。折叠只影响第一次真正发出去的请求，
     *   而那次请求本来就是坏的（连续两条 user）。
     *   ⚠️ 若将来允许「睡着时也发请求」，此前提立即失效，必须重新评估。
     *
     * 语义边界：折叠**不决定她说不说**。它只保证那条消息一定出现在她眼前，
     * 且明确标注是睡着时留的。接不接是她的选择；沉默也是合法回答。
     * 所以这里不做任何过滤或合并内容 —— 原文逐字保留，只加一行客观来源标注。
     */
    const bedsidePending = [];
    const msgs = [{ role: 'system', content: this.systemText() }];

    /* 判定「哪一段是悬空的」：从最后一条 assistant 之后到末尾。
     *🔴 踩过一次：第一版写成「历史里存在任意 assistant 就置answered=true」，
     *   而 history 里assistant 是绝大多数 ⇒ 判据恒真 ⇒ 折叠永久失效（且不报错）。
     *   这类恒真/恒假判据与本仓已记录的多次事故同型，务必按「尾段」而非「全局存在」判定。
     * 为什么用尾段而不是逐条标记 replied：
     *   留置被回应后，历史自然变成 assistant 在其后 —— 尾段判定自动不再包含它。
     *   不需要在 assistant 条目上挂额外字段（那会改写已发字节，破坏前缀缓存）。 */
    let tailStart = 0;
    for (let i = this.data.history.length - 1; i >= 0; i--) {
      if (this.data.history[i].role === 'assistant') { tailStart = i + 1; break; }
    }

    for (let i = 0; i < this.data.history.length; i++) {
      const m = this.data.history[i];
      if (i >= tailStart && m.bedside === true) {
        // 只折叠悬空尾段里的留置：一旦后面有 assistant 落地，历史已经自洽。
        bedsidePending.push(m);
        continue;
      }
      msgs.push({ role: m.role, content: formatMessageForModel(m) });
    }

    const bedsideNote = this._bedsideNote(bedsidePending);
    // 🔴 D-13：她写过的东西。与 bedsideNote 同一个挂点（当轮尾部）——
    //   这里本来就是为瞬时上下文准备的，挂尾部而不进 system 是护前缀缓存的必要设计。
    //   ⚠️ 顺序：bedside（用户留的）在前、selfNote（她自己写的）在后 ——
    //      对当前这一轮来说，用户的话优先于她自己的旧字。
    const selfNote = this._drainSelfNotes();
    /* 🔴 v1.8-a：重逢（主观时间事实）。与上面两个同一个挂点。
     *
     *   为什么必须挂尾部而不是 system：
     *     它的值是**每轮都可能变**的（离开时长随此刻变化），
     *     进 system 会让前缀缓存每次都失效。
     *
     *   为什么由 provider 注入而不是 memory 自己读：
     *     memory 不该知道 stats 在哪、也不该持有 brain 实例。
     *     brain 初始化时 setReunionProvider(() => this.takeReunionNote())，
     *     build() 时回调取一次；单测可直接注入 mock。
     *
     *   ⚠️ 顺序由远及近：bedside（你留的）→ selfNote（她写的）→ reunion（当下物理事实）。
     */
    const reunionNote = skipReunion ? '' : this._reunionNote();
    /* 🔴 v1.8-b：视觉事实。与 reunion 同一个挂点。
     *
     *   ⚠️ 顺序由远及近：bedside → selfNote → reunion → **vision** → suffix。
     *      视觉是**当下这一秒**发生的事，比"你离开了多久"更贴近此刻，故排在 reunion 之后。
     */
    const visionNote = skipVision ? '' : this._visionNote();
    // 🔴 v2.0-s1：只读感官结果（外部文件正文，与 selfNote 彻底物理隔离），一次性消费，绝不入 selfNotes、绝不进 system。
    const sandboxReadNote = skipSandboxRead ? '' : this._sandboxReadNote();
    // 🔴 v2.0-b：未完 Ticket 摘要（最多 3 条 open/paused、单条 <= 80 字，空集不注入；绝不进 history 与 systemText）。
    const ticketNote = skipTicket ? '' : this._ticketNote();
    /* 🔴 v1.9.0-dev（观察档缺口补齐）：观察期满补注入的**兜底通道**。
     *
     * ## 为什么需要兜底
     *   首选通道是「她下次产出合法正文时」，但那要「挂机 120 分钟 +
     *   wantToLeaveSomething」才触发。若她切回 auto 后一周都不触发，
     *   观察史会一直悬着；而这一周里她已经能做事了——一旦她真写了新便签，
     *   就会出现「新便签已注入、旧观察史还没补」的顺序错乱。
     *
     * ## 为什么只在本轮是她自己发起时才注入
     *   `build()` 每一轮都跑。若不判轮次，你在聊「今天天气不错」时
     *   也会收到「那段时间你有过几次想写点什么的念头」——语境完全不对。
     *   所以收窄：**只有 `synthetic` 轮（[自主感知触发]）才消费**。
     *
     * ⚠️ **判据依赖「append 先于 build」**：本方法读 history 最后一条 user。
     *    该顺序由 `brain.js` 保证（先 `memory.append('user', ...)` 再 `memory.build(...)`）。
     *    将来若新增 build() 调用点而没遵守这个顺序，判据会读到**上一轮**的 user，
     *    兜底会在错误的轮次触发。`test/agent-observe-mode.test.js` 有断言钉住这一点。
     *
     * 🔴 **绝不能进 system**：那会破前缀缓存不变式（实测 95%+ 命中率会掉）。
     *    这里拼进 tail，与 bedside / selfNote / reunion / vision 同一个挂点。
     */
    let observeEcho = '';
    try {
      const lastUser = [...(Array.isArray(this.data.history) ? this.data.history : [])]
        .reverse().find((m) => m && m.role === 'user');
      if (lastUser && lastUser.synthetic === true
          && !(lastUser.sender && lastUser.sender.kind === 'visitor')) {
        observeEcho = this.takeObserveEcho();
      }
    } catch { /* 补注入失败绝不影响这一轮对话 */ }
    const tail = [bedsideNote, selfNote, reunionNote, visionNote, sandboxReadNote, ticketNote, observeEcho, suffix].filter(Boolean).join('\n\n');

    /* 挂点判据：挂在**最后一条 user** 之后。
     *
     * ⚠️ 变异测试如实记录（别按「三次踩坑」的标题去想象）：
     *   把判据改成「最后一条消息」（不再检查 role==='user'），门禁**全绿**。
     *   逐条比对输出后确认：留置已被上一步折叠排除，`msgs` 末条**必然**是当轮 user，
     *   所以两种判据在本结构下**等价**，不是死代码、也不是冗余分支。
     *
     * 我曾把这个挂点写成「最后一条消息」，并把随后那次「当轮消息被吞」的故障
     * 归因于挂点 —— **那个归因是错的**（10-07 自查更正）。真因在折叠逻辑：
     *   当时 `tailStart` 判定写成「历史里存在任意 assistant 就置 answered=true」，
     *   而 assistant 在历史里占绝大多数 ⇒ 判据恒真 ⇒ **留置从未被折叠**，
     *   于是它和当轮 user 一起留在 msgs 里，挂点自然落在当轮之后。
     *   修好 tailStart 之后折叠生效，挂点判据便不再有可观测差异。
     *
     * 保留 role 判据的理由：它把「挂点必须是 user」这条契约写进代码而不是靠结构巧合，
     * 将来若折叠范围变化（例如把留置改成别的形态），退化会立刻显形而不是静默挂错。
     * ⚠️ 但**不要**把它当防线 —— 当前它零贡献，变异测试已坐实。 */
    if (tail) {
      let anchor = -1;
      for (let i = msgs.length - 1; i >= 1; i--) {
        if (msgs[i].role === 'user') { anchor = i; break; }
      }
      if (anchor >= 0) {
        const prev = msgs[anchor];
        msgs[anchor] = {
          role: 'user',
          content: prev.content ? prev.content + '\n\n' + tail : tail
        };
      }
      // anchor === -1 时刻意**不挂**：宁可不送达，也不能凭空造一条 user 顶替当轮。
      // 正常调用下不可达（build 总紧接着一次当轮 append），留着只为不静默出错。
    }
    return msgs;
  }

  /**
   * 🔴 D-13 / D-20：登记一条「她写过的东西」，供下一次 build() 折叠进当轮尾部。
   *
   * @param {object} input { content: 她写的正文, name: 文件名（只要 basename）, windowNo?: 写于哪个窗口, at?: 写下时刻 }
   * @returns {boolean} 是否登记成功（内容为空一律拒收）
   *
   * ⚠️ 三条拒收（全部静默返回 false，不抛）：
   *   · 内容非字符串 / 空串 / 纯空白 —— 没有内容就没有要回到她意识里的东西
   *   · 内容超长（> SELF_NOTE_MAX_CHARS）—— 截断会让她的原话变形，宁可整条不收
   *   · 队列已满（> SELF_NOTE_MAX_QUEUE）—— 积压说明调用方出了问题，丢掉最旧的那条
   *
   * 🔴 D-20 新增两条：
   *   1. **立即落盘**（save(true)，不等 3 秒防抖）。
   *      理由：这是「一次漫长离开只写一张」的稀有事件，不值得为省一次同步写冒丢的风险。
   *      实测教训：上一版进内存队列，进程退出即丢，那条便签的记忆就是这么没的。
   *   2. **显式 drained 标记**（防重复的职责从「存储方式」移到「标记」）。
   *      drained:false = 还没进过她的视野；true = 已注入过、永不再提。
   *
   * ⚠️ 上限口径：**含已注入的**（与既有 SELF_NOTE_MAX_QUEUE=8 语义一致）。
   *   即她的「日记本」最多记住最近 8 条，超出丢最旧的 ——
   *   与桌面沙盒里那些永久文件形成对照：**纸都在，记忆只留最近的几件**。
   */
  addSelfNote(input = {}) {
    return selfNotesStore.addSelfNote(this, input);
  }

  _drainSelfNotes() {
    return selfNotesStore.drainSelfNotes(this);
  }

  pendingSelfNotes() {
    return selfNotesStore.pendingSelfNotes(this);
  }

  noteObserved(capability) {
    return observeEpochStore.noteObserved(this, capability);
  }

  markObserveEpoch(capability, direction) {
    return observeEpochStore.markObserveEpoch(this, capability, direction);
  }

  takeObserveEcho() {
    return observeEpochStore.takeObserveEcho(this);
  }

  /* ---------- 🔴 v1.8-a：重逢心境（主观时间）---------- */

  /**
   * 注入「重逢事实」的提供者。
   *
   * 为什么用依赖注入而不是让 memory 直接读 stats：
   *   1. memory 不该知道 stats 存在哪，也不该持有 brain 实例；
   *   2. 单测可以直接 setReunionProvider(() => '【你离开了 8 小时】')，
   *      不必造一整套 stats 夹具。
   *
   * @param {Function|null} fn 返回字符串或空串；传 null 表示取消
   */
  setReunionProvider(fn) {
    this._reunionProvider = typeof fn === 'function' ? fn : null;
  }

  /**
   * 取一次重逢事实（**一次性**，由 provider 内部负责消费语义）。
   *
   * 失败绝不影响 build：provider 抛错就当作没有这一次重逢。
   * @returns {string} 事实行或空串
   */
  _reunionNote() {
    if (typeof this._reunionProvider !== 'function') return '';
    try {
      const v = this._reunionProvider();
      return typeof v === 'string' ? v : '';
    } catch (e) {
      return '';
    }
  }

  /**
   * 🔴 v1.8-b：注入「视觉事实」的提供者（与 reunion 同款依赖注入）。
   *
   * 与 reunion 的分工：视觉**必须在本轮 build 之前**就决定要不要带图
   * （图要附加到 messages 副本里，那步在 brain 侧做），
   * 这里只负责那句"你看到了多大一块"的客观说明。
   *
   * @param {Function|null} fn
   */
  setVisionProvider(fn) {
    this._visionProvider = typeof fn === 'function' ? fn : null;
  }

  /**
   * 取一次视觉事实行（一次性）。失败绝不影响 build。
   * @returns {string}
   */
  _visionNote() {
    if (typeof this._visionProvider !== 'function') return '';
    try {
      const v = this._visionProvider();
      return typeof v === 'string' ? v : '';
    } catch (e) {
      return '';
    }
  }

  /**
   * 🔴 v2.0-s1：注入「沙盒只读感官」的提供者（独立只读槽位，严禁流入 selfNotes）。
   * @param {Function|null} fn
   */
  setSandboxReadProvider(fn) {
    this._sandboxReadProvider = typeof fn === 'function' ? fn : null;
  }

  /**
   * 取用即删的外部只读正文说明。失败绝不影响 build。
   * @returns {string}
   */
  _sandboxReadNote() {
    if (typeof this._sandboxReadProvider !== 'function') return '';
    try {
      const v = this._sandboxReadProvider();
      return typeof v === 'string' ? v : '';
    } catch (e) {
      return '';
    }
  }

  /**
   * 🔴 v2.0-b：注入「未完 Ticket 摘要」的提供者（只进尾部动态上下文，绝不入 history 与 systemText）。
   * @param {Function|null} fn
   */
  setTicketProvider(fn) {
    this._ticketProvider = typeof fn === 'function' ? fn : null;
  }

  /**
   * 获取当前未完 Ticket 摘要（空集返回 ''，失败绝不影响本轮对话构建）。
   * @returns {string}
   */
  _ticketNote() {
    if (typeof this._ticketProvider !== 'function') return '';
    try {
      const v = this._ticketProvider();
      return typeof v === 'string' ? v : '';
    } catch {
      return '';
    }
  }

  /**
   * 🔴 D-24 & v1.4-b（A 段取用口）：返回「她自发写下、尚未铸进经历档案」的条目。
   *
   *   判据三条，缺一不铸：
   *     1. source 为 'selfNote' 或 'observerJournal' —— 只铸她的自发之举与生活观察日记（受托写下的任务产物不算她的经历）；
   *     2. engraved !== true    —— 幂等：同一条便签/日记终身只铸一次（含跨重启）；
   *     3. content 非空字符串   —— 空内容不是经历（沿用 addSelfNote 的拒收口径）。
   *   ⚠️ 不要求 drained：「她写下」这个事实与「她看到」无关，
   *      关窗时刻如实铸造，不因她还没开口就漏掉她真实做过的事。
   */
  selfNotesToEngrave() {
    return selfNotesStore.selfNotesToEngrave(this);
  }

  markSelfNotesEngraved(entries, noteIds) {
    return selfNotesStore.markSelfNotesEngraved(this, entries, noteIds);
  }

  _selfNote(pending) {
    return selfNotesStore.formatSelfNoteBlock(this, pending);
  }

  /**
   * 客观来源标注。**第三人称、只陈述事实**，不代拟她的反应、不催她回话。
   * 反面写法示例（禁止）：「她在等你回复」「该轮到你说话了」——
   * 那是替她表态，且会把她塑造成「盯着用户等」的样子（撞 persona.js:29）。
   */
  _bedsideNote(pending) {
    if (!pending || pending.length === 0) return '';
    const hasVisitor = pending.some(m => m && m.sender && m.sender.kind === 'visitor');
    if (!hasVisitor) {
      const lines = pending.map(m => '- ' + String(m.content || ''));
      const head = pending.length === 1
        ? '【你在她睡着时留了这条】（她当时没有回应。接不接、怎么接，由她自己决定。）'
        : '【你在她睡着时留了这几条】（她当时没有回应。接不接、怎么接，由她自己决定。）';
      return [head].concat(lines).join('\n');
    }
    const lines = pending.map((m) => {
      const who = (m && m.sender && m.sender.kind === 'visitor')
        ? (m.sender.displayName || m.sender.peerId || '访客')
        : '你';
      return `- [${who}] ` + String((m && m.content) || '');
    });
    const head = '【在她睡着时收到的留言】（她当时没有回应。接不接、怎么接，由她自己决定。）';
    return [head].concat(lines).join('\n');
  }

  /* ---------- 窗口边界操作（由 brain 调 API 后写入） ---------- */

  /**
   * 开始关窗前先拍快照。小结要调 API 等一两秒，这期间用户可能又发了消息，
   * 所以「删几条」必须在起点定死，等回来时按快照删头部 ——
   * 若到应用时才算 slice(-keepTail)，会把等待期间新追加的对话一起裁掉，
   * 那些对话既没进小结也不在历史里，等于静默丢失。
   */
  windowSnapshot(opts = {}) {
    const len = this.data.history.length;
    const keep = Math.min(this.keepTail, len);
    const drop = len - keep;
    const currentWindowNo = this.data.windowNo;
    // Active window items: 属于当前窗口且非 bridge 的真实经历消息（不总结上一窗口桥接的 6 条）
    const activeItems = this.data.history.filter(m => !m.bridge && m.windowNo === currentWindowNo);
    const targetTurnCount = this.windowTurns || 100;
    const snapshotTurnCount = this.data.turnsInWindow;
    const actualTurnCount = activeItems.length > 0
      ? activeItems.filter(m => m.role === 'user' && !m.synthetic).length
      : snapshotTurnCount;
    const snapshotActiveMessageIds = activeItems.map(m => m.messageId).filter(Boolean);
    const lastSnapshotMsgId = (len > drop && this.data.history[len - 1] && this.data.history[len - 1].messageId)
      ? this.data.history[len - 1].messageId
      : null;
    // R2-P1-5：快照尾部单调序号与 ID 集合（即使原末条被 abort 弹出，也不穿孔误标新窗消息为 bridge）
    let snapshotMaxSeq = null;
    for (let i = len - 1; i >= 0; i--) {
      if (this.data.history[i] && typeof this.data.history[i].msgSeq === 'number') {
        snapshotMaxSeq = this.data.history[i].msgSeq;
        break;
      }
    }
    const snapshotTailIds = this.data.history.slice(drop, len).map(m => m && m.messageId).filter(Boolean);
    const closeReason = opts.closeReason || (snapshotTurnCount >= targetTurnCount ? 'turn_limit' : (this.needsWindowReset() ? 'token_limit' : 'turn_limit'));

    return {
      items: this.data.history.slice(0, drop),
      activeItems: activeItems.length > 0 ? activeItems : this.data.history.slice(0, drop),
      drop,
      len,
      lastSnapshotMsgId,
      snapshotMaxSeq,
      snapshotTailIds,
      epoch: this.data.epoch,
      windowNo: currentWindowNo,
      snapshotTurnCount,
      snapshotMessageCount: activeItems.length,
      snapshotActiveMessageIds,
      closeReason,
      targetTurnCount,
      actualTurnCount
    };
  }

  /** P1-7：仅在关窗轮转时刻把睡眠期暂存的梦境碎片并入 dreamFragments（维护窗口内 systemText 逐字节稳定）。 */
  flushPendingDreamFragments() {
    if (!this.data) return 0;
    const pending = Array.isArray(this.data.pendingDreamFragments)
      ? this.data.pendingDreamFragments.map((x) => String(x || '').trim().slice(0, 400)).filter(Boolean)
      : [];
    this.data.pendingDreamFragments = [];
    if (!pending.length) return 0;
    if (!Array.isArray(this.data.dreamFragments)) this.data.dreamFragments = [];
    for (const frag of pending) {
      this.data.dreamFragments.push(frag);
    }
    if (this.data.dreamFragments.length > 3) {
      this.data.dreamFragments = this.data.dreamFragments.slice(-3);
    }
    return pending.length;
  }

  /**
   * 应用关窗：删掉快照里那部分原文，保留尾部与等待期间的新对话。
   * 保留下来的当前窗口尾部消息标记为 bridge: true，仅作下一窗口的缓存桥接，不重复归档。
   * epoch 对不上说明中途被 reset 过，快照作废，直接放弃。
   */
  closeWindow(summaryText, snap, opts = {}) {
    if (!summaryText || !snap) return false;
    // v0.9.9 扫雷: 判「窗口有没有内容」要看 activeItems（本窗口真实消息），
    // 不是 items（待裁剪清单）。history.length <= keepTail 时 drop=0、items 恒空，
    // 拿它当守卫会让关窗静默失败 —— 而此时 activeItems 明明有内容。
    // 保留 items 兜底：既有用例会手工构造只带 items 的 snap。
    if (!(snap.activeItems && snap.activeItems.length) && !snap.items.length) return false;
    if (snap.epoch !== this.data.epoch) return false;

    const closedWindowNo = this.data.windowNo;
    const turnsRecorded = (snap && typeof snap.snapshotTurnCount === 'number') ? snap.snapshotTurnCount : this.data.turnsInWindow;
    const winObj = {
      no: closedWindowNo,
      turns: turnsRecorded,
      actualTurnCount: (snap && typeof snap.actualTurnCount === 'number') ? snap.actualTurnCount : turnsRecorded,
      closeReason: (snap && snap.closeReason) || 'turn_limit',
      at: Date.now(),
      text: String(summaryText).trim()
    };
    if (snap && snap.generationContext && typeof snap.generationContext === 'object') {
      winObj.generationContext = snap.generationContext;
    }
    // R2：崩溃重试/幂等收尾时若该窗摘要已存在，保留原结构化摘要绝不覆盖，防止原始 JSON 覆盖好摘要
    // （前提假设：同 windowNo 仅用于幂等重入，不支持运行时人为回退 windowNo 覆写历史窗口）
    const existingWinIdx = this.data.windows.findIndex((w) => w && w.no === closedWindowNo);
    if (existingWinIdx < 0) {
      this.data.windows.push(winObj);
    }

    if (opts && opts.deferDynamics === true) {
      return true;
    }
    return this.finalizeWindowClose(closedWindowNo, summaryText, snap, opts);
  }

  /**
   * v2.2.2.2.2：关窗动力学与窗号推进统一结算（支持由 pipeline 在预期/图式结算后单次同拍调用，绝不重复衰减）。
   */
  finalizeWindowClose(closedWindowNo, summaryText, snap, opts = {}) {
    if (this.isMemoryDynamicsActive) {
      // R2：显式水位 lastRegisteredWindow 防同窗重入/崩溃重试重复新建 trace
      if (this.data.lastRegisteredWindow !== closedWindowNo) {
        let salienceBonus = 0.1;
        let awakeTaggedWindow = null;
        let forwardSensitized = false;
        let slowTrace = null;
        if (this.isSynapticTaggingCaptureActive) {
          forwardSensitized = closedWindowNo > 1 && this.data.lastSensitizedWindow === (closedWindowNo - 1);
          const encSignals = (opts && opts.encodingSignals) || {};
          salienceBonus = computeEncodingSalience({
            ...encSignals,
            forwardSensitized
          });
          if (salienceBonus >= 0.25) {
            awakeTaggedWindow = closedWindowNo;
          }
          // v3.0 A3：稀疏峰值门控——
          // ① 非连锁窗口达到高原始显著性（rawSalience >= 0.30）；
          // ② 极端双高峰值（windowTension >= 0.85 且 |gapSurprise| >= 1.5），即使处于连锁态也允许触发。
          const rawSalience = computeEncodingSalience({ ...encSignals, forwardSensitized: false });
          const isPeakSlowTrace = (!forwardSensitized && rawSalience >= 0.30)
            || (Number.isFinite(encSignals.windowTension) && encSignals.windowTension >= 0.85
                && Number.isFinite(encSignals.gapSurprise) && Math.abs(encSignals.gapSurprise) >= 1.5);
          if (isPeakSlowTrace) {
            slowTrace = {
              strength: SLOW_TRACE_DEFAULTS.strength,
              halfLifeDays: SLOW_TRACE_DEFAULTS.halfLifeDays,
              createdAt: Number.isFinite(opts && opts.now) ? opts.now : Date.now()
            };
          }
        }
        const newTrace = this.engramManager.registerTrace({
          sourceWindowNo: closedWindowNo,
          createdWindow: closedWindowNo,
          salienceBonus,
          awakeTaggedWindow,
          slowTrace,
          contentRef: String(summaryText).slice(0, 100)
        });
        this.data.lastRegisteredWindow = closedWindowNo;
        if (this.isSynapticTaggingCaptureActive && salienceBonus >= 0.25) {
          if (typeof this.engramManager.applyRetroactiveCapture === 'function') {
            this.engramManager.applyRetroactiveCapture(
              closedWindowNo,
              salienceBonus,
              (opts && Array.isArray(opts.neighborWindowNos)) ? opts.neighborWindowNos : []
            );
          }
          this.data.lastSensitizedWindow = closedWindowNo;
        }
        // v3.0 A1：跨事件边界阻断时间邻接边（Pu et al. 2022 边界重置时间上下文，独立于 M5 开关）
        const isEventBoundary = Boolean(opts && opts.eventBoundary && opts.eventBoundary.isBoundary === true);
        if (
          !isEventBoundary &&
          this.isSynapticTaggingCaptureActive &&
          (salienceBonus >= 0.25 || forwardSensitized) &&
          this.isEngramGraphActive &&
          typeof this.engramGraph.recordTemporalLink === 'function' &&
          newTrace
        ) {
          const prevTrace = this.engramManager.getAllTraces()
            .find((t) => t && t.traceId !== newTrace.traceId && (t.sourceWindowNo ?? t.createdWindow) === (closedWindowNo - 1));
          if (prevTrace) {
            this.engramGraph.recordTemporalLink(newTrace.traceId, prevTrace.traceId, closedWindowNo);
          }
        }
      }
      this._syncDynamicsModuleFlags();
      const decayOpts = {
        ...((opts && opts.decayOpts) || {}),
        interferenceSuppression: this.isInterferenceSuppressionActive
      };
      this.lastDecayReport = this.engramManager.decayAll(closedWindowNo, decayOpts);
      // v2.2-a：共激活图谱边权衰减与弱边修剪同刻落盘（幂等收尾与单测直调均覆盖）
      if (this.isEngramGraphActive) {
        this.lastGraphDecayReport = this.engramGraph.decayAllEdges(closedWindowNo);
        this.engramGraph.flush();
      }
    }
    // v0.9.9 Batch 2: 窗口轮转时刻刷新「底座深处经历地平线」（与 decayAll 同刻更新休眠集；
    // 无记忆动力学时置空，绝不留陈旧地平线）
    this.refreshDeepHorizon();

    // v1.0.6 词汇动力学静默流转（方案 A1）：扫描本窗活跃消息，共振词升权，久未提及词平滑衰减
    this.refreshLexiconDynamics(snap.activeItems || snap.items, closedWindowNo);

    // v2.2.2: 关窗同步刷新关系锚点（在 brain-window-pipeline 中新词条/预期结算后还会再幂等刷新一次）
    if (this.relationalAnchorEnabled) {
      this.refreshRelationalAnchors(closedWindowNo);
    }

    // v2.0-s1（s1-b）：与 engramManager.decayAll(closedWindowNo) 保持同窗节拍，先结算再递增窗口号。
    this.decaySelfNotes(closedWindowNo);
    this.data.windowNo++;
    // 快照之后可能被 rollback 弹掉几条，drop 不能越过当前长度
    this.data.history.splice(0, Math.min(snap.drop, this.data.history.length));

    // 快照内的尾部保留消息属于已归档窗口，标记为 bridge: true
    // 快照之后等待期间新追加的消息属于新窗口，更新 windowNo 且 bridge: false
    // P1-11 + R2-P1-5：优先用 lastSnapshotMsgId 锚定；若尾部消息已被 abort 弹出，依次回落 snapshotMaxSeq / snapshotTailIds，均无时再回退长度差计算。
    let keptFromSnapshotCount = Math.max(0, Math.min(this.data.history.length, snap.len - snap.drop));
    const hasSeqAnchor = typeof snap.snapshotMaxSeq === 'number';
    const tailIdSet = Array.isArray(snap.snapshotTailIds) && snap.snapshotTailIds.length > 0
      ? new Set(snap.snapshotTailIds)
      : null;
    let anchoredByLastId = false;
    if (snap && snap.lastSnapshotMsgId) {
      const anchorIdx = this.data.history.findIndex(m => m && m.messageId === snap.lastSnapshotMsgId);
      if (anchorIdx >= 0) {
        keptFromSnapshotCount = anchorIdx + 1;
        anchoredByLastId = true;
      }
    }
    for (let i = 0; i < this.data.history.length; i++) {
      const m = this.data.history[i];
      let isFromSnapshot;
      if (anchoredByLastId) {
        isFromSnapshot = i < keptFromSnapshotCount;
      } else if (hasSeqAnchor && m && typeof m.msgSeq === 'number') {
        isFromSnapshot = m.msgSeq <= snap.snapshotMaxSeq;
      } else if (tailIdSet && m && m.messageId) {
        isFromSnapshot = tailIdSet.has(m.messageId);
      } else if (hasSeqAnchor || tailIdSet) {
        isFromSnapshot = false;
      } else {
        isFromSnapshot = i < keptFromSnapshotCount;
      }
      if (isFromSnapshot) {
        m.bridge = true;
      } else {
        m.bridge = false;
        m.windowNo = this.data.windowNo;
      }
    }

    // 尾部桥接原文不计轮数（否则窗口一轮比一轮短）；
    // 快照之后新追加的 user 消息属于新窗口（bridge === false），要算上。
    this.data.turnsInWindow =
      this.data.history
        .filter(m => !m.bridge && m.role === 'user' && !m.synthetic).length;
    this.save(true);
    return true;
  }

  /**
   * 小结之前先剥掉附加在末尾的环境快照。
   *
   * 不剥的话有两个后果，都不轻：
   *   1) 「被戳 12 次、静默 40 分钟」这类一次性遥测会被提炼器当成事实
   *      写进长期记忆，从此她一直以为你很闲；
   *   2) 下一段对话的缓存前缀里带着上一轮的旧时间戳 —— 遥测本来就该是
   *      过期的，留在记忆里等于把假事实长期化。
   *
   * 判据用「换行锚定」而不是 indexOf：附加块永远独占一段（我们拼的是
   * `\n\n【当前环境感知】…`），而用户在正文里正常讨论这四个字时，
   * 它要么在句中没有前置换行、要么后面还有自己的话。没有 `m` 标志的 `$`
   * 只认字符串结尾，所以截到末尾不会误伤中间内容 —— 但前置换行这一条
   * 必须留着，否则"下面这段是【当前环境感知】的意思"也会被咬掉一截。
   */
  cleanContentForSummary(content) {
    if (typeof content !== 'string') return '';
    return content
      // 🔴【出生时刻】是 v3.1 A 方案后的段名；【出生与程序年龄】是历史段名。
      // 两者都必须剥：磁盘上已归档的旧窗口/旧 history 里仍是老段名，
      // 只认新段名会让那批「运行时长」原文漏进摘要 —— 那是刚拔掉的报时素材，
      // 漏进长期记忆等于让它从另一个入口复活。新旧并列，不要只留新的。
      .replace(/(?:\r?\n)+【出生与程序年龄】[\s\S]*$/g, '')
      .replace(/(?:\r?\n)+【出生时刻】[\s\S]*$/g, '')
      .replace(/(?:\r?\n)+【当前自我投影】[\s\S]*$/g, '')
      .replace(/(?:\r?\n)+【当前主体状态快照】[\s\S]*$/g, '')
      .replace(/(?:\r?\n)+【当前环境感知】[\s\S]*$/g, '')
      .replace(/^\[(?:桌宠)?自主感知触发\][：:]/, '')
      .trim();
  }

  /**
   * 合并较旧的窗口小结，保留最近若干条原文摘要。
   * 保留量按预算的 60% 算，剩下的空间留给「早期」那一条。
   */
  planMerge() {
    const budget = this.memoryCap * 0.6;
    const ws = this.data.windows;
    // 🔴 丙：与 needsMemoryMerge 用**同一口径**（可见 token）。
    //   两处口径若不一致，会出现「判定超了但这里算不出该合谁」或反之 ——
    //   而 applyMerge 不可逆，这种漂移代价很高。
    const dormantNos = this.isMemoryDynamicsActive
      ? new Set(this.engramManager.getDormantTraces().map((t) => t.sourceWindowNo)) : null;
    const fadingNos = this.isMemoryDynamicsActive
      ? new Set(this.engramManager.getFadingTraces().map((t) => t.sourceWindowNo)) : null;
    const cap = Number.isFinite(this.fadingMaxChars) ? this.fadingMaxChars : 60;
    const seeTokens = (w) => {
      const full = String(w.text || '');
      if (!this.isMemoryDynamicsActive) return estimateTokens(full);
      if (dormantNos.has(w.no)) return 0;
      if (fadingNos.has(w.no) && full.length > cap) return estimateTokens(truncateFadingText(full, cap));
      return estimateTokens(full);
    };
    let acc = 0, split = 0;
    for (let i = ws.length - 1; i >= 0; i--) {
      acc += seeTokens(ws[i]);
      if (acc > budget) { split = i + 1; break; }
    }
    // 最新一条自己就超预算时 split 会顶到 ws.length，直接返回 null
    // 会卡成「超预算但永远合并不了」的死循环。兜底：强制保留最新一条，
    // 合并其余全部 —— 合并后至少旧的那些不再占空间。
    if (split >= ws.length) split = ws.length - 1;
    if (split <= 0) return null;
    return { old: ws.slice(0, split), keep: ws.slice(split) };
  }

  applyMerge(mergedText, keptWindows, meta = {}) {
    const earlyObj = { no: 0, early: true, at: Date.now(), text: String(mergedText).trim() };
    if (meta && meta.generationContext && typeof meta.generationContext === 'object') {
      earlyObj.generationContext = meta.generationContext;
    }
    this.data.windows = [
      earlyObj,
      ...keptWindows
    ];
    this.save(true);
  }

  /* ---------- 记忆可见 / 可管理 ---------- */

  /** 给用户看的长期记忆清单（只读快照） */
  listMemory() {
    return this.data.windows.map((w, i) => ({
      idx: i,
      label: w.early ? '早期记忆' : '第' + w.no + '段',
      tokens: estimateTokens(w.text),
      text: w.text
    }));
  }

  /**
   * v0.9.9 F-099-01 / D-005「遗忘不删除历史」：物理删除入口已拔除。
   * 旧语义（v0.4 玩具时代的「真删落盘」）与 D-005 直接冲突，还被 UI 代拟台词放大成表演性遗忘；
   * 现在一切删除请求一律拒绝 —— 窗口摘要只增不减，淡出交给 MemoryDynamics 的可及性衰减。
   */
  deleteWindow(i) {
    console.warn('[Memory] deleteWindow 已移除（D-005 遗忘不删除历史）：拒绝物理删除窗口摘要');
    return false;
  }

  reset() {
    // epoch++ 让在飞的小结快照作废，不会把新记忆又裁一次
    const epoch = (this.data.epoch || 0) + 1;
    this.data = { schemaVersion: SCHEMA_VERSION, windows: [], history: [], turnsInWindow: 0, totalTurns: 0, windowNo: 1, nextMessageSeq: 0, epoch, dreamFragments: [], pendingDreamFragments: [], deepHorizon: '', curiosityQueue: [], lexicon: [], expectations: [], relationalAnchors: [], schemas: [], selfNotes: [], observedNotes: [], observeEpoch: {}, lastInvoluntaryAt: 0, lastInvoluntaryWindow: 0, lastSensitizedWindow: 0, lastAssociativeCueWindow: 0, lastRegisteredWindow: 0 };
    this._pendingAssociativeCue = null;
    this._lastHop2Observation = null;
    if (this.engramManager && this.engramManager.traces && typeof this.engramManager.traces.clear === 'function') {
      this.engramManager.traces.clear();
    }
    if (this.engramGraph && typeof this.engramGraph.clear === 'function') {
      this.engramGraph.clear();
    }
    this.save(true);
  }
}

module.exports = { Memory, estimateTokens, truncateFadingText, computeCuriosityGain, sanitizeMessageSender, formatMessageForModel };
