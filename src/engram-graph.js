/**
 * src/engram-graph.js
 *
 * v2.2-a: 使用驱动的共激活联想图谱（Co-Activation Engram Graph）
 *
 * 核心边界：
 * 1. 纯本地确定性代数，零 API 调用，零 setInterval（D-001 / D-006）。
 * 2. 物理零删档与存储隔离（D-005）：独立持久化为 engram-graph.json（经 atomic + DeferredWriter），
 *    弱边修剪仅移除拓扑索引边，绝不删除任何 trace 或 experiences.jsonl / windows 历史。
 * 3. 严格基线隔离（D-009）：enabled=false 时 100% 旁路，不读也不写 engram-graph.json。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./atomic');
const { DeferredWriter } = require('./deferred-writer');

const SCHEMA_VERSION = 1;
const MAX_EDGE_WEIGHT = 5.0;
const COACTIVATION_INCREMENT = 1.0;
const DECAY_FACTOR = 0.92;
const PRUNE_THRESHOLD = 0.25;
const MAX_EDGES = 500;
const DEFAULT_MIN_ASSOC_WEIGHT = 1.2;
const MAX_CONCEPTS = 600;
const MAX_CUES_PER_WINDOW = 6;
const HOP2_DAMPING = 0.55;
const SHY_SATURATION_RATIO = 0.85;
const SHY_COMPRESS_FACTOR = 0.90;
const TEMPORAL_LINK_INCREMENT = 0.6;
const TRIVIAL_CUE_STOPWORDS = new Set([
  '这个', '那个', '什么', '怎么', '可以', '可能', '应该', '觉得', '知道',
  '现在', '如果', '但是', '然后', '因为', '所以', '虽然', '而且', '或者',
  '我们', '你们', '他们', '她们', '自己', '时候', '地方', '东西', '事情',
  '没有', '不是', '就是', '还是', '这样', '那样', '这里', '那里', '今天',
  '明天', '昨天', '刚刚', '刚才', '其实', '真的', '感觉', 'the', 'and', 'for', 'with'
]);

function normalizeCue(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim().toLowerCase();
  if (s.length < 2 || s.length > 16) return '';
  if (/^[\p{P}\p{S}\s]+$/u.test(s)) return '';
  if (TRIVIAL_CUE_STOPWORDS.has(s)) return '';
  return s;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 规范化无向边键：按字典序拼接 `${min}::${max}`；禁止自环或非法节点。
 *
 * @param {string} id1
 * @param {string} id2
 * @returns {string|null}
 */
function edgeKey(id1, id2) {
  if (typeof id1 !== 'string' || typeof id2 !== 'string') return null;
  const a = id1.trim();
  const b = id2.trim();
  if (!a || !b || a === b) return null;
  return a < b ? `${a}::${b}` : `${b}::${a}`;
}

/**
 * 关窗边权衰减纯函数：w * (decayFactor ^ deltaW)，保持 4 位小数精度。
 *
 * @param {number} weight
 * @param {number} deltaW
 * @param {number} [decayFactor=DECAY_FACTOR]
 * @returns {number}
 */
function decayEdgeWeight(weight, deltaW, decayFactor = DECAY_FACTOR) {
  const w = Number.isFinite(weight) ? Math.max(0, Math.min(MAX_EDGE_WEIGHT, weight)) : 0;
  const d = Number.isFinite(deltaW) ? deltaW : 0;
  if (d <= 0) return Number(w.toFixed(4));
  return Number((w * Math.pow(decayFactor, d)).toFixed(4));
}

class EngramGraph {
  /**
   * @param {string} dir 数据目录
   * @param {object} [opts]
   * @param {boolean} [opts.enabled=true] 是否激活图谱读写
   * @param {number} [opts.maxEdges=MAX_EDGES] 全局边数上限
   * @param {number} [opts.delayMs=3000] DeferredWriter 防抖延迟
   */
  constructor(dir, opts = {}) {
    this.dir = dir;
    this.opts = opts;
    this.path = path.join(dir, 'engram-graph.json');
    this.enabled = opts.enabled !== false;
    this.maxEdges = Number.isInteger(opts.maxEdges) && opts.maxEdges > 0 ? opts.maxEdges : MAX_EDGES;
    this.maxConcepts = Number.isInteger(opts.maxConcepts) && opts.maxConcepts > 0 ? opts.maxConcepts : MAX_CONCEPTS;
    this.edges = new Map();
    this.conceptToWindows = new Map();
    this.windowToConcepts = new Map();
    this.writer = new DeferredWriter(() => this._writeDisk(), {
      delayMs: Number.isFinite(opts.delayMs) && opts.delayMs >= 0 ? opts.delayMs : 3000
    });

    if (this.enabled) {
      this.load();
    }
  }

  load() {
    if (!this.enabled) return;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(this.path, 'utf8'));
    } catch (e) {
      if (e && e.code === 'ENOENT') {
        return;
      }
      // 坏文件安全备份并回退空图，绝不抛错拖垮 memory.json
      try {
        const bakPath = this.path + '.bak';
        if (!fs.existsSync(bakPath) && fs.existsSync(this.path)) {
          fs.copyFileSync(this.path, bakPath);
        }
      } catch {}
      this.edges.clear();
      this.conceptToWindows.clear();
      this.windowToConcepts.clear();
      return;
    }

    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.edges || typeof raw.edges !== 'object' || Array.isArray(raw.edges)) {
      try {
        const bakPath = this.path + '.bak';
        if (!fs.existsSync(bakPath) && fs.existsSync(this.path)) {
          fs.copyFileSync(this.path, bakPath);
        }
      } catch {}
      this.edges.clear();
      this.conceptToWindows.clear();
      this.windowToConcepts.clear();
      return;
    }

    this.edges.clear();
    this.conceptToWindows.clear();
    this.windowToConcepts.clear();
    for (const item of Object.values(raw.edges)) {
      if (!item || typeof item !== 'object') continue;
      const key = edgeKey(item.a, item.b);
      if (!key) continue;
      const weight = Number(item.weight);
      if (!Number.isFinite(weight) || weight <= 0) continue;
      const [a, b] = key.split('::');
      const lastCoactivatedWindow = Number.isFinite(item.lastCoactivatedWindow) ? item.lastCoactivatedWindow : 1;
      const lastDecayedWindow = Number.isFinite(item.lastDecayedWindow)
        ? Math.max(lastCoactivatedWindow, item.lastDecayedWindow)
        : lastCoactivatedWindow;
      const coactivations = Number.isFinite(item.coactivations) && item.coactivations >= 1
        ? Math.floor(item.coactivations)
        : 1;
      this.edges.set(key, {
        a,
        b,
        weight: Number(Math.min(MAX_EDGE_WEIGHT, weight).toFixed(4)),
        coactivations,
        lastCoactivatedWindow,
        lastDecayedWindow
      });
    }
    // v2.2.2.2.2 M2：兼容加载可选二分概念索引（旧版无 concepts 字段静默兼容为空）
    if (raw.concepts && typeof raw.concepts === 'object' && !Array.isArray(raw.concepts)) {
      for (const [rawCue, winList] of Object.entries(raw.concepts)) {
        const cue = normalizeCue(rawCue);
        if (!cue || !Array.isArray(winList)) continue;
        for (const w of winList) {
          if (!Number.isInteger(w) || w < 1) continue;
          this._linkConceptWindow(cue, w);
        }
      }
    }
    this._enforceCap();
    this._enforceConceptCap();
  }

  _writeDisk() {
    if (!this.enabled) return;
    const edgesObj = {};
    for (const [k, v] of this.edges.entries()) {
      edgesObj[k] = {
        a: v.a,
        b: v.b,
        weight: v.weight,
        coactivations: v.coactivations,
        lastCoactivatedWindow: v.lastCoactivatedWindow,
        lastDecayedWindow: v.lastDecayedWindow
      };
    }
    const conceptsObj = {};
    for (const [cue, winSet] of this.conceptToWindows.entries()) {
      if (winSet && winSet.size > 0) {
        conceptsObj[cue] = Array.from(winSet).sort((a, b) => a - b);
      }
    }
    writeJsonAtomic(this.path, {
      schemaVersion: SCHEMA_VERSION,
      edges: edgesObj,
      concepts: conceptsObj
    });
  }

  save(immediate = false) {
    if (!this.enabled) return;
    this.writer.markDirty();
    if (immediate) {
      this.writer.flush();
    }
  }

  flush() {
    if (!this.enabled) {
      this.writer.cancel();
      return;
    }
    this.writer.flush();
  }

  setEnabled(nextEnabled) {
    const next = Boolean(nextEnabled);
    if (!next) {
      this.writer.cancel();
      this.enabled = false;
      return false;
    }
    const wasEnabled = this.enabled;
    this.enabled = true;
    if (!wasEnabled && this.edges.size === 0) {
      this.load();
    }
    return true;
  }

  clear() {
    this.edges.clear();
    this.conceptToWindows.clear();
    this.windowToConcepts.clear();
    if (!this.enabled) {
      this.writer.cancel();
      return;
    }
    this.save(true);
  }

  _enforceCap() {
    if (this.edges.size <= this.maxEdges) return 0;
    const sorted = Array.from(this.edges.entries()).sort((e1, e2) => {
      const [k1, v1] = e1;
      const [k2, v2] = e2;
      if (v1.weight !== v2.weight) return v1.weight - v2.weight;
      if (v1.lastCoactivatedWindow !== v2.lastCoactivatedWindow) {
        return v1.lastCoactivatedWindow - v2.lastCoactivatedWindow;
      }
      return k1.localeCompare(k2);
    });
    const toRemove = this.edges.size - this.maxEdges;
    for (let i = 0; i < toRemove; i++) {
      this.edges.delete(sorted[i][0]);
    }
    return toRemove;
  }

  /**
   * 记录两条记忆印痕在当前窗口的共激活（同窗同对去重）。
   *
   * @param {string} id1
   * @param {string} id2
   * @param {number} currentWindow
   * @returns {object|null}
   */
  recordCoactivation(id1, id2, currentWindow) {
    if (!this.enabled) return null;
    const key = edgeKey(id1, id2);
    if (!key) return null;
    const curWin = Number.isFinite(currentWindow) ? currentWindow : 1;
    const prev = this.edges.get(key);
    /* 🔴 2026-12-01 后续收口 P2-6b（P2）：必须防**逆序窗口**。
     *
     * ## 原来的 bug（已复现）
     *   只判 `=== curWin`（同窗幂等），没判 `curWin < prev.lastCoactivatedWindow`。
     *   于是先 `recordCoactivation(a, b, 5)` 再 `recordCoactivation(a, b, 3)` 时，
     *   `lastCoactivatedWindow` 会被**倒退**成 3 —— 而它是衰减计算的时间基准
     *   （`decayAllEdges` 按 `lastDecayedWindow` 算 0.92^N）。
     *   时间基准倒退，后续衰减就会算出负数/巨额的荒谬增量。
     *
     * ## 判据用 `<=` 而不是单独加一条 `<`
     *   两种情形处置完全相同：**这一窗不该再累加**。
     *   · `=== ` 同窗重复调用 → 幂等（原有语义，不能重复加分）
     *   · `<`  逆序回放/乱序输入 → 同样不累加，且绝不回退时间戳
     *   合成一条 `<=` 比两个条件更不容易漏，语义也更清楚：
     *   「只有**更晚**的窗口才能推动这条边」。
     */
    if (prev && curWin <= prev.lastCoactivatedWindow) {
      return null;
    }

    const [a, b] = key.split('::');
    const nextWeight = Number(Math.min(MAX_EDGE_WEIGHT, (prev ? prev.weight : 0) + COACTIVATION_INCREMENT).toFixed(4));
    const nextEdge = {
      a,
      b,
      weight: nextWeight,
      coactivations: (prev ? prev.coactivations : 0) + 1,
      lastCoactivatedWindow: curWin,
      lastDecayedWindow: curWin
    };
    this.edges.set(key, nextEdge);
    this._enforceCap();
    this.save(false);
    return { ...nextEdge };
  }

  /**
   * 关窗边权衰减与弱边修剪（使用 lastDecayedWindow 保证同窗幂等与跨窗等价 0.92^N）。
   *
   * @param {number} currentWindow
   * @returns {{decayed: number, pruned: number, remaining: number}}
   */
  decayAllEdges(currentWindow) {
    if (!this.enabled) {
      return { decayed: 0, pruned: 0, remaining: this.edges.size };
    }
    const curWin = Number.isFinite(currentWindow) ? currentWindow : 1;
    let decayed = 0;
    let pruned = 0;

    for (const [key, edge] of Array.from(this.edges.entries())) {
      const anchorWin = Math.max(
        Number.isFinite(edge.lastCoactivatedWindow) ? edge.lastCoactivatedWindow : curWin,
        Number.isFinite(edge.lastDecayedWindow) ? edge.lastDecayedWindow : -Infinity
      );
      const stepW = curWin - anchorWin;
      if (stepW <= 0) continue;

      const nextW = decayEdgeWeight(edge.weight, stepW, DECAY_FACTOR);
      if (nextW < PRUNE_THRESHOLD) {
        this.edges.delete(key);
        pruned++;
      } else {
        edge.weight = nextW;
        edge.lastDecayedWindow = curWin;
        decayed++;
      }
    }

    if (decayed > 0 || pruned > 0) {
      this.save(false);
    }
    const shyReport = this.compressIfSaturated();
    if (shyReport.compressed) {
      this.save(false);
    }
    return {
      decayed,
      pruned: pruned + shyReport.prunedByShy,
      remaining: this.edges.size,
      compressedByShy: shyReport.compressed
    };
  }

  /**
   * v2.2.2.2.2 M2+SHY：当边数接近容量上限（>= 85%）或高权边占比过高时，
   * 执行温和的全局等比例下调（× 0.90），防止长期共激活导致拓扑权值饱和。
   */
  compressIfSaturated() {
    if (!this.enabled || this.edges.size === 0) return { compressed: false, prunedByShy: 0 };
    const sizeTrigger = this.edges.size >= Math.floor(this.maxEdges * SHY_SATURATION_RATIO);
    let nearMaxCount = 0;
    for (const edge of this.edges.values()) {
      if (edge.weight >= MAX_EDGE_WEIGHT * 0.9) nearMaxCount++;
    }
    const weightTrigger = this.edges.size >= 5 && nearMaxCount > this.edges.size * 0.2;
    if (!sizeTrigger && !weightTrigger) return { compressed: false, prunedByShy: 0 };

    let prunedByShy = 0;
    for (const [key, edge] of Array.from(this.edges.entries())) {
      const nextW = Number((edge.weight * SHY_COMPRESS_FACTOR).toFixed(4));
      if (nextW < PRUNE_THRESHOLD) {
        this.edges.delete(key);
        prunedByShy++;
      } else {
        edge.weight = nextW;
      }
    }
    return { compressed: true, prunedByShy };
  }

  /**
   * v2.2.2.2.2 M1 前向敏化时间邻接边：高显著性窗口与紧邻前一窗建立弱时间边（同窗幂等与逆序保护）。
   */
  recordTemporalLink(id1, id2, currentWindow, increment = TEMPORAL_LINK_INCREMENT) {
    if (!this.enabled) return null;
    const key = edgeKey(id1, id2);
    if (!key) return null;
    const curWin = Number.isFinite(currentWindow) ? currentWindow : 1;
    const prev = this.edges.get(key);
    if (prev && curWin <= prev.lastCoactivatedWindow) {
      return null;
    }
    const inc = Number.isFinite(increment) && increment > 0 ? increment : TEMPORAL_LINK_INCREMENT;
    const [a, b] = key.split('::');
    const nextWeight = Number(Math.min(MAX_EDGE_WEIGHT, (prev ? prev.weight : 0) + inc).toFixed(4));
    const nextEdge = {
      a,
      b,
      weight: nextWeight,
      coactivations: (prev ? prev.coactivations : 0) + 1,
      lastCoactivatedWindow: curWin,
      lastDecayedWindow: curWin
    };
    this.edges.set(key, nextEdge);
    this._enforceCap();
    this.save(false);
    return { ...nextEdge };
  }

  _linkConceptWindow(cue, windowNo) {
    if (!this.conceptToWindows.has(cue)) this.conceptToWindows.set(cue, new Set());
    this.conceptToWindows.get(cue).add(windowNo);
    if (!this.windowToConcepts.has(windowNo)) this.windowToConcepts.set(windowNo, new Set());
    this.windowToConcepts.get(windowNo).add(cue);
  }

  _enforceConceptCap() {
    if (this.conceptToWindows.size <= this.maxConcepts) return 0;
    const ranked = Array.from(this.conceptToWindows.entries()).map(([cue, winSet]) => {
      let maxWin = 0;
      for (const w of winSet) {
        if (w > maxWin) maxWin = w;
      }
      return { cue, maxWin };
    }).sort((a, b) => {
      if (a.maxWin !== b.maxWin) return a.maxWin - b.maxWin;
      return a.cue.localeCompare(b.cue);
    });
    const toRemove = this.conceptToWindows.size - this.maxConcepts;
    for (let i = 0; i < toRemove; i++) {
      const victim = ranked[i].cue;
      const winSet = this.conceptToWindows.get(victim);
      if (winSet) {
        for (const w of winSet) {
          const wSet = this.windowToConcepts.get(w);
          if (wSet) {
            wSet.delete(victim);
            if (wSet.size === 0) this.windowToConcepts.delete(w);
          }
        }
      }
      this.conceptToWindows.delete(victim);
    }
    return toRemove;
  }

  /**
   * v2.2.2.2.2 M2：为已关闭窗口建立概念/实体二分索引（单窗最多 6 个归一化锚词）。
   */
  indexWindowConcepts(windowNo, cues = []) {
    if (!this.enabled) return [];
    if (!Number.isInteger(windowNo) || windowNo < 1 || !Array.isArray(cues)) return [];
    const accepted = [];
    const seen = new Set();
    for (const raw of cues) {
      const cue = normalizeCue(raw);
      if (!cue || seen.has(cue)) continue;
      seen.add(cue);
      this._linkConceptWindow(cue, windowNo);
      accepted.push(cue);
      if (accepted.length >= MAX_CUES_PER_WINDOW) break;
    }
    if (accepted.length > 0) {
      this._enforceConceptCap();
      this.save(false);
    }
    return accepted;
  }

  /**
   * v2.2.2.2.2 M2：扫描已索引概念键在用户输入中的命中：
   * R6：纯 ASCII 词使用无 i flag 的词边界正则（防 "said/good" 误中 "ai/go"），中文保持子串命中。
   */
  matchIndexedConcepts(text) {
    if (!this.enabled || typeof text !== 'string' || !text.trim()) return [];
    const lowerText = text.toLowerCase();
    const hits = [];
    for (const cue of this.conceptToWindows.keys()) {
      if (/^[a-z0-9_-]+$/.test(cue)) {
        const re = new RegExp('(?:^|[^a-z0-9_-])' + escapeRegExp(cue) + '(?:$|[^a-z0-9_-])');
        if (re.test(lowerText)) hits.push(cue);
      } else if (lowerText.includes(cue)) {
        hits.push(cue);
      }
    }
    return hits.sort((a, b) => a.localeCompare(b));
  }

  /**
   * v2.2.2.2.2 M2：海马索引 1~2 跳确定性扩散唤醒（含 IDF 阻尼防 Hubness + 新近度调制）。
   */
  spreadRecallFromCues(cues, activeSeedTraceIds = [], candidateTraces = [], opts = {}) {
    if (!this.enabled) return [];
    if (!Array.isArray(candidateTraces) || candidateTraces.length === 0) return [];

    const winToTrace = new Map();
    const traceById = new Map();
    for (const t of candidateTraces) {
      if (!t || typeof t.traceId !== 'string') continue;
      traceById.set(t.traceId, t);
      const wNo = t.sourceWindowNo ?? t.createdWindow;
      if (Number.isInteger(wNo) && !winToTrace.has(wNo)) {
        winToTrace.set(wNo, t);
      }
    }
    const allTraceById = new Map(traceById);
    if (Array.isArray(opts.allTraces)) {
      for (const t of opts.allTraces) {
        if (t && typeof t.traceId === 'string' && !allTraceById.has(t.traceId)) {
          allTraceById.set(t.traceId, t);
        }
      }
    }

    const curWin = Number.isFinite(opts.currentWindow) ? opts.currentWindow : null;
    const hop1 = new Map();
    const normCues = Array.from(new Set(
      (Array.isArray(cues) ? cues : []).map(normalizeCue).filter(Boolean)
    ));
    for (const cue of normCues) {
      const winSet = this.conceptToWindows.get(cue);
      if (!winSet || winSet.size === 0) continue;
      const degree = Math.max(1, winSet.size);
      const idf = 1 / Math.log(Math.E + degree);
      for (const wNo of winSet) {
        const cand = winToTrace.get(wNo);
        if (!cand) continue;
        const gap = curWin !== null ? Math.max(0, curWin - wNo) : 0;
        const recency = 1 / (1 + 0.02 * gap);
        hop1.set(cand.traceId, (hop1.get(cand.traceId) || 0) + idf * recency);
      }
    }

    const seeds = new Set(hop1.keys());
    if (Array.isArray(activeSeedTraceIds)) {
      for (const sid of activeSeedTraceIds) {
        if (typeof sid === 'string' && sid.trim()) seeds.add(sid.trim());
      }
    }

    const hop2 = new Map();
    const minEdgeWeight = Number.isFinite(opts.minEdgeWeight) ? opts.minEdgeWeight : DEFAULT_MIN_ASSOC_WEIGHT;
    const isFadingOrDormant = (t) => t && (t.tier === 'FADING' || t.tier === 'DORMANT');

    if (seeds.size > 0) {
      // 路径 A：通过共激活边向 FADING / DORMANT 印痕扩散
      for (const edge of this.edges.values()) {
        if (!edge || edge.weight < minEdgeWeight) continue;
        const aSeed = seeds.has(edge.a);
        const bSeed = seeds.has(edge.b);
        if (aSeed === bSeed) continue;
        const targetId = aSeed ? edge.b : edge.a;
        const target = traceById.get(targetId);
        if (!isFadingOrDormant(target)) continue;
        const add = HOP2_DAMPING * Math.min(1.5, edge.weight / 2);
        hop2.set(targetId, (hop2.get(targetId) || 0) + add);
      }

      // 路径 B：通过已激活种子窗口共享的概念节点进行 2 跳扩散
      for (const sid of seeds) {
        const seedTrace = allTraceById.get(sid);
        const sWin = seedTrace ? (seedTrace.sourceWindowNo ?? seedTrace.createdWindow) : null;
        if (!Number.isInteger(sWin)) continue;
        const bridgeCues = this.windowToConcepts.get(sWin);
        if (!bridgeCues || bridgeCues.size === 0) continue;
        for (const bCue of bridgeCues) {
          const linkedWins = this.conceptToWindows.get(bCue);
          if (!linkedWins || linkedWins.size === 0) continue;
          const idf = 1 / Math.log(Math.E + Math.max(1, linkedWins.size));
          for (const wNo of linkedWins) {
            if (wNo === sWin) continue;
            const target = winToTrace.get(wNo);
            if (!target || seeds.has(target.traceId) || !isFadingOrDormant(target)) continue;
            hop2.set(target.traceId, (hop2.get(target.traceId) || 0) + HOP2_DAMPING * idf);
          }
        }
      }
    }

    const results = [];
    for (const trace of candidateTraces) {
      const h1 = hop1.get(trace.traceId) || 0;
      const h2 = hop2.get(trace.traceId) || 0;
      const assocScore = Number((h1 + h2).toFixed(4));
      if (assocScore <= 0) continue;
      results.push({
        trace,
        assocScore,
        hop: h1 > 0 ? 1 : 2
      });
    }

    results.sort((x, y) => {
      if (y.assocScore !== x.assocScore) return y.assocScore - x.assocScore;
      const aRet = x.trace.lastRetrievedWindow ?? x.trace.createdWindow ?? 0;
      const bRet = y.trace.lastRetrievedWindow ?? y.trace.createdWindow ?? 0;
      if (aRet !== bRet) return aRet - bRet;
      return String(x.trace.traceId).localeCompare(String(y.trace.traceId));
    });

    const topN = Number.isInteger(opts.topN) && opts.topN > 0 ? opts.topN : 2;
    return results.slice(0, topN);
  }

  /**
   * 给定本窗种子印痕集合，对候选池按联想边权总和降序排列，过滤不达标候选。
   *
   * @param {string[]} seedIds
   * @param {Array<object|string>} pool
   * @param {object} [opts]
   * @param {number} [opts.minWeight=DEFAULT_MIN_ASSOC_WEIGHT]
   * @returns {Array}
   */
  rankAssociatedCandidates(seedIds, pool, opts = {}) {
    if (!this.enabled) return [];
    if (!Array.isArray(seedIds) || seedIds.length === 0) return [];
    if (!Array.isArray(pool) || pool.length === 0) return [];

    const minWeight = Number.isFinite(opts.minWeight) ? opts.minWeight : DEFAULT_MIN_ASSOC_WEIGHT;
    const seeds = Array.from(new Set(seedIds.filter((id) => typeof id === 'string' && id.trim())));
    if (seeds.length === 0) return [];

    const scored = [];
    for (const cand of pool) {
      const cid = typeof cand === 'string' ? cand : (cand && cand.traceId);
      if (typeof cid !== 'string' || !cid.trim()) continue;

      let totalScore = 0;
      for (const sid of seeds) {
        if (sid === cid) continue;
        const key = edgeKey(sid, cid);
        if (!key) continue;
        const edge = this.edges.get(key);
        if (edge && Number.isFinite(edge.weight) && edge.weight > 0) {
          totalScore += edge.weight;
        }
      }
      totalScore = Number(totalScore.toFixed(4));
      if (totalScore >= minWeight) {
        scored.push({ cand, cid, score: totalScore });
      }
    }

    scored.sort((x, y) => {
      if (y.score !== x.score) return y.score - x.score;
      const aRet = typeof x.cand === 'object' ? (x.cand.lastRetrievedWindow ?? x.cand.createdWindow ?? 0) : 0;
      const bRet = typeof y.cand === 'object' ? (y.cand.lastRetrievedWindow ?? y.cand.createdWindow ?? 0) : 0;
      if (aRet !== bRet) return aRet - bRet;
      const aStr = typeof x.cand === 'object' ? (Number(x.cand.currentStrength) || 0) : 0;
      const bStr = typeof y.cand === 'object' ? (Number(y.cand.currentStrength) || 0) : 0;
      if (aStr !== bStr) return aStr - bStr;
      return x.cid.localeCompare(y.cid);
    });

    return scored.map((entry) => entry.cand);
  }

  getEdge(id1, id2) {
    /* 🔴 2026-12-01 审计 C3（P2）：停用态读接口未隔离（D-009 基线隔离）。
     *   `enabled=false` 时写路径全都 `return` 了，但两个读接口照旧返回内存里的旧边。
     *   而 `setEnabled(false)` **不清 edges**（这是刻意的：重新启用时不必重载）。
     *   于是基线/消融组的观测面板会读到实验组的图谱统计 —— 对照组被污染。
     *   停用态语义就是「这个能力不存在」，读也必须是空。 */
    if (!this.enabled) return null;
    const key = edgeKey(id1, id2);
    if (!key) return null;
    const edge = this.edges.get(key);
    return edge ? { ...edge } : null;
  }

  /** 只读统计 */
  getStats() {
    // 🔴 审计 C3：同 getEdge —— 停用态返回空统计，绝不让对照组读到实验组数据。
    if (!this.enabled) return { edgeCount: 0, maxWeight: 0, conceptCount: 0 };
    let maxWeight = 0;
    for (const edge of this.edges.values()) {
      if (edge.weight > maxWeight) maxWeight = edge.weight;
    }
    return {
      edgeCount: this.edges.size,
      maxWeight: this.edges.size > 0 ? Number(maxWeight.toFixed(4)) : 0,
      conceptCount: this.conceptToWindows.size
    };
  }

  /** 只读概念索引统计（遵守 C3 停用态隔离） */
  getConceptStats() {
    if (!this.enabled) return { conceptCount: 0, indexedWindowCount: 0 };
    return {
      conceptCount: this.conceptToWindows.size,
      indexedWindowCount: this.windowToConcepts.size
    };
  }

  /** 只读获取指定窗口的已索引概念锚词列表（遵守 C3 停用态隔离） */
  getWindowConcepts(windowNo) {
    if (!this.enabled || !Number.isInteger(windowNo) || windowNo < 1) return [];
    const set = this.windowToConcepts.get(windowNo);
    return set ? Array.from(set).sort((a, b) => a.localeCompare(b)) : [];
  }
}

module.exports = {
  SCHEMA_VERSION,
  MAX_EDGE_WEIGHT,
  COACTIVATION_INCREMENT,
  DECAY_FACTOR,
  PRUNE_THRESHOLD,
  MAX_EDGES,
  DEFAULT_MIN_ASSOC_WEIGHT,
  MAX_CONCEPTS,
  MAX_CUES_PER_WINDOW,
  HOP2_DAMPING,
  SHY_SATURATION_RATIO,
  SHY_COMPRESS_FACTOR,
  TEMPORAL_LINK_INCREMENT,
  edgeKey,
  decayEdgeWeight,
  normalizeCue,
  EngramGraph
};
