/**
 * src/memory-relational-anchor.js — 互惠关系锚定子存储（v2.2.2）
 *
 * 定位：
 * - 纯本地、零 API 成本、严格基于已过 messageId 引证核验的 lexicon 与已结算 expectations。
 * - 仅在关窗时刻（Memory.closeWindow / brain-window-pipeline）调用 refreshRelationalAnchors()，
 *   维护窗口内 systemText() 前缀缓存逐字节稳定。
 * - 严守 D-008 / D-005 / v2.0-b3：零好感度/亲密度标量、零正则猜测、物理零删档。
 */

const {
  OWNER_PARTICIPANT,
  SHARED_PARTICIPANT,
  isVisitorParticipant,
  normalizeParticipantKey,
  sanitizeParticipantName,
  legacyParticipantFor
} = require('./memory-participant');

const MAX_NICKNAME_ANCHORS = 2;
const MAX_RECIPROCITY_ANCHORS = 3;
const MAX_TOTAL_ANCHORS = 5;
const MAX_ACTIVE_ANCHOR_PARTICIPANTS = 12;
const NICKNAME_MIN_WEIGHT = 1.4;
const ADOPTED_MIN_WEIGHT = 1.6;
const MAX_GLOSS_CHARS = 60;
const MAX_RECIPROCITY_TEXT_CHARS = 80;
const MAX_RECIPROCITY_NOTE_CHARS = 60;

function trimText(v, maxChars) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return '';
  return s.length > maxChars ? s.slice(0, maxChars) : s;
}

/**
 * 归一化关系锚点数组（兼容旧 archive 缺失与脏数据过滤）。
 * - 单中心默认态（opts.transactiveMemory !== true）：上限 5 条（称呼 <= 2 + 互惠 <= 3），不补写 participant 字段；
 * - 多主体分桶态（opts.transactiveMemory === true）：按 participant（'owner' | 'visitor:<peerId>'）
 *   独立维护每桶 称呼 <= 2 + 互惠 <= 3，最多保留 12 个活跃参与者桶（'owner' 永保底）。
 * @param {unknown} raw
 * @param {{ transactiveMemory?: boolean }} [opts]
 * @returns {Array<object>}
 */
function normalizeRelationalAnchors(raw, opts = {}) {
  if (!Array.isArray(raw)) return [];
  const transactive = Boolean(opts && opts.transactiveMemory);
  const seenIds = new Set();

  if (!transactive) {
    const nicks = [];
    const recs = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      if (!id || seenIds.has(id)) continue;
      if (item.kind === 'nickname') {
        const label = trimText(item.label, 80);
        const sourceMessageId = typeof item.sourceMessageId === 'string' ? item.sourceMessageId.trim() : '';
        const firstWindowNo = Number(item.firstWindowNo);
        const lastConfirmedWindow = Number(item.lastConfirmedWindow);
        const anchorWeight = Number(item.anchorWeight);
        if (
          !label ||
          label.length < 2 ||
          !sourceMessageId ||
          !Number.isFinite(firstWindowNo) ||
          !Number.isFinite(lastConfirmedWindow) ||
          !Number.isFinite(anchorWeight)
        ) {
          continue;
        }
        if (nicks.length >= MAX_NICKNAME_ANCHORS) continue;
        seenIds.add(id);
        nicks.push({
          id,
          kind: 'nickname',
          label,
          gloss: trimText(item.gloss, MAX_GLOSS_CHARS),
          sourceMessageId,
          firstWindowNo: Math.floor(firstWindowNo),
          lastConfirmedWindow: Math.floor(lastConfirmedWindow),
          anchorWeight: Number(anchorWeight.toFixed(4))
        });
      } else if (item.kind === 'reciprocity') {
        const outcomeStatus = item.outcomeStatus;
        const source = item.source;
        const text = trimText(item.text, MAX_RECIPROCITY_TEXT_CHARS);
        const sourceMessageId = typeof item.sourceMessageId === 'string' ? item.sourceMessageId.trim() : '';
        const outcomeMessageId = typeof item.outcomeMessageId === 'string' ? item.outcomeMessageId.trim() : '';
        const resolvedWindowNo = Number(item.resolvedWindowNo);
        if (
          (outcomeStatus !== 'fulfilled' && outcomeStatus !== 'broken') ||
          (source !== 'user' && source !== 'chulan') ||
          !text ||
          !sourceMessageId ||
          !outcomeMessageId ||
          !Number.isFinite(resolvedWindowNo)
        ) {
          continue;
        }
        if (recs.length >= MAX_RECIPROCITY_ANCHORS) continue;
        seenIds.add(id);
        recs.push({
          id,
          kind: 'reciprocity',
          outcomeStatus,
          source,
          text,
          note: trimText(item.note, MAX_RECIPROCITY_NOTE_CHARS),
          sourceMessageId,
          outcomeMessageId,
          resolvedWindowNo: Math.floor(resolvedWindowNo)
        });
      }
    }
    return nicks.concat(recs).slice(0, MAX_TOTAL_ANCHORS);
  }

  // v3.1 多主体分桶归一化（严格 'owner' | 'visitor:<peerId>'，无 shared 槽位）
  const buckets = new Map();
  const ensureBucket = (p) => {
    let b = buckets.get(p);
    if (!b) {
      b = { nicks: [], recs: [], latestWindow: 0 };
      buckets.set(p, b);
    }
    return b;
  };

  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seenIds.has(id)) continue;
    const participant = legacyParticipantFor('relationalAnchors', item);
    const pName = isVisitorParticipant(participant) ? sanitizeParticipantName(item.participantName) : null;
    const bucket = ensureBucket(participant);

    if (item.kind === 'nickname') {
      const label = trimText(item.label, 80);
      const sourceMessageId = typeof item.sourceMessageId === 'string' ? item.sourceMessageId.trim() : '';
      const firstWindowNo = Number(item.firstWindowNo);
      const lastConfirmedWindow = Number(item.lastConfirmedWindow);
      const anchorWeight = Number(item.anchorWeight);
      if (
        !label ||
        label.length < 2 ||
        !sourceMessageId ||
        !Number.isFinite(firstWindowNo) ||
        !Number.isFinite(lastConfirmedWindow) ||
        !Number.isFinite(anchorWeight)
      ) {
        continue;
      }
      if (bucket.nicks.length >= MAX_NICKNAME_ANCHORS) continue;
      seenIds.add(id);
      const lastWinInt = Math.floor(lastConfirmedWindow);
      if (lastWinInt > bucket.latestWindow) bucket.latestWindow = lastWinInt;
      bucket.nicks.push({
        id,
        kind: 'nickname',
        label,
        gloss: trimText(item.gloss, MAX_GLOSS_CHARS),
        sourceMessageId,
        firstWindowNo: Math.floor(firstWindowNo),
        lastConfirmedWindow: lastWinInt,
        anchorWeight: Number(anchorWeight.toFixed(4)),
        participant,
        ...(pName ? { participantName: pName } : {})
      });
    } else if (item.kind === 'reciprocity') {
      const outcomeStatus = item.outcomeStatus;
      const source = item.source;
      const text = trimText(item.text, MAX_RECIPROCITY_TEXT_CHARS);
      const sourceMessageId = typeof item.sourceMessageId === 'string' ? item.sourceMessageId.trim() : '';
      const outcomeMessageId = typeof item.outcomeMessageId === 'string' ? item.outcomeMessageId.trim() : '';
      const resolvedWindowNo = Number(item.resolvedWindowNo);
      if (
        (outcomeStatus !== 'fulfilled' && outcomeStatus !== 'broken') ||
        (source !== 'user' && source !== 'chulan') ||
        !text ||
        !sourceMessageId ||
        !outcomeMessageId ||
        !Number.isFinite(resolvedWindowNo)
      ) {
        continue;
      }
      if (bucket.recs.length >= MAX_RECIPROCITY_ANCHORS) continue;
      seenIds.add(id);
      const resolvedInt = Math.floor(resolvedWindowNo);
      if (resolvedInt > bucket.latestWindow) bucket.latestWindow = resolvedInt;
      bucket.recs.push({
        id,
        kind: 'reciprocity',
        outcomeStatus,
        source,
        text,
        note: trimText(item.note, MAX_RECIPROCITY_NOTE_CHARS),
        sourceMessageId,
        outcomeMessageId,
        resolvedWindowNo: resolvedInt,
        participant,
        ...(pName ? { participantName: pName } : {})
      });
    }
  }

  return flattenParticipantAnchorBuckets(buckets);
}

function flattenParticipantAnchorBuckets(buckets) {
  const nonEmpty = Array.from(buckets.entries())
    .filter(([, b]) => b.nicks.length > 0 || b.recs.length > 0);
  if (nonEmpty.length === 0) return [];

  let kept = nonEmpty;
  if (nonEmpty.length > MAX_ACTIVE_ANCHOR_PARTICIPANTS) {
    const ownerEntry = nonEmpty.find(([p]) => p === OWNER_PARTICIPANT) || null;
    const others = nonEmpty
      .filter(([p]) => p !== OWNER_PARTICIPANT)
      .sort((a, b) => {
        if (b[1].latestWindow !== a[1].latestWindow) return b[1].latestWindow - a[1].latestWindow;
        return a[0].localeCompare(b[0]);
      });
    const maxOthers = ownerEntry ? (MAX_ACTIVE_ANCHOR_PARTICIPANTS - 1) : MAX_ACTIVE_ANCHOR_PARTICIPANTS;
    kept = ownerEntry ? [ownerEntry, ...others.slice(0, maxOthers)] : others.slice(0, maxOthers);
  }

  // 稳定输出顺序：owner 优先，其余按 participant 字典序，桶内先称呼后互惠
  kept.sort((a, b) => {
    if (a[0] === OWNER_PARTICIPANT) return -1;
    if (b[0] === OWNER_PARTICIPANT) return 1;
    return a[0].localeCompare(b[0]);
  });

  const out = [];
  for (const [, b] of kept) {
    out.push(...b.nicks.slice(0, MAX_NICKNAME_ANCHORS));
    out.push(...b.recs.slice(0, MAX_RECIPROCITY_ANCHORS));
  }
  return out;
}

/**
 * 在关窗时刻从已核验 lexicon 与已结算 expectations 纯本地提炼稳定关系锚点（不删原数据）。
 * @param {object} mem Memory 实例
 * @param {number} [closedWindowNo] 当前关闭的窗口号
 * @returns {Array<object>}
 */
function refreshRelationalAnchors(mem, closedWindowNo) {
  if (!mem || !mem.data || typeof mem.data !== 'object') return [];
  const curWin = Number.isFinite(closedWindowNo)
    ? Math.floor(closedWindowNo)
    : (Number.isFinite(mem.data.windowNo) ? Math.floor(mem.data.windowNo) : 1);
  const transactive = Boolean(mem.transactiveMemoryEnabled);

  if (transactive) {
    return refreshRelationalAnchorsTransactive(mem, curWin);
  }

  // 1. 稳定称呼筛选（仅从 ACTIVE 且跨窗复现过的 nickname/adopted 词汇中升格，绝不做正则猜测）
  const lexicon = Array.isArray(mem.data.lexicon) ? mem.data.lexicon : [];
  const nickByWord = new Map();
  for (const entry of lexicon) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.status !== 'ACTIVE') continue;
    const label = typeof entry.word === 'string' ? entry.word.trim() : '';
    if (label.length < 2) continue;
    const messageId = typeof entry.messageId === 'string' ? entry.messageId.trim() : '';
    if (!messageId) continue;
    const firstWin = Number(entry.windowNo);
    const lastWin = Number(entry.lastUsedWindow);
    if (!Number.isFinite(firstWin) || !Number.isFinite(lastWin) || lastWin <= firstWin) continue;
    const w = Number(entry.weight);
    if (!Number.isFinite(w)) continue;
    const qualified = (entry.kind === 'nickname' && w >= NICKNAME_MIN_WEIGHT)
      || (entry.kind === 'adopted' && w >= ADOPTED_MIN_WEIGHT);
    if (!qualified) continue;

    const anchor = {
      id: 'anc-nick-' + label,
      kind: 'nickname',
      label,
      gloss: trimText(entry.gloss, MAX_GLOSS_CHARS),
      sourceMessageId: messageId,
      firstWindowNo: Math.floor(firstWin),
      lastConfirmedWindow: Math.floor(lastWin),
      anchorWeight: Number(w.toFixed(4))
    };
    const prev = nickByWord.get(label);
    if (!prev || anchor.anchorWeight > prev.anchorWeight ||
        (anchor.anchorWeight === prev.anchorWeight && anchor.lastConfirmedWindow > prev.lastConfirmedWindow)) {
      nickByWord.set(label, anchor);
    }
  }
  const nicknames = [...nickByWord.values()]
    .sort((a, b) => {
      if (b.anchorWeight !== a.anchorWeight) return b.anchorWeight - a.anchorWeight;
      if (b.lastConfirmedWindow !== a.lastConfirmedWindow) return b.lastConfirmedWindow - a.lastConfirmedWindow;
      return a.label < b.label ? -1 : (a.label > b.label ? 1 : 0);
    })
    .slice(0, MAX_NICKNAME_ANCHORS);

  // 2. 互惠事实沉淀（合并既有已沉淀锚点与当前 expectations 中已结算条目，防 FIFO-10 滚出失忆）
  const recById = new Map();
  const existing = normalizeRelationalAnchors(mem.data.relationalAnchors);
  for (const anc of existing) {
    if (anc.kind === 'reciprocity') {
      recById.set(anc.id, anc);
    }
  }

  const expectations = Array.isArray(mem.data.expectations) ? mem.data.expectations : [];
  for (const exp of expectations) {
    if (!exp || typeof exp !== 'object') continue;
    if (exp.status !== 'fulfilled' && exp.status !== 'broken') continue;
    if (exp.source !== 'user' && exp.source !== 'chulan') continue;
    const expId = typeof exp.id === 'string' ? exp.id.trim() : '';
    const text = trimText(exp.text, MAX_RECIPROCITY_TEXT_CHARS);
    const sourceMessageId = typeof exp.messageId === 'string' ? exp.messageId.trim() : '';
    const outcomeMsgId = (exp.outcome && typeof exp.outcome.messageId === 'string')
      ? exp.outcome.messageId.trim() : '';
    if (!expId || !text || !sourceMessageId || !outcomeMsgId) continue;

    // 兼容历史存档：缺失 outcome.resolvedWindowNo 时依次回落 entry.windowNo -> closedWindowNo
    let resolvedWin = curWin;
    if (exp.outcome && Number.isFinite(exp.outcome.resolvedWindowNo)) {
      resolvedWin = Math.floor(exp.outcome.resolvedWindowNo);
    } else if (Number.isFinite(exp.windowNo)) {
      resolvedWin = Math.floor(exp.windowNo);
    }

    const id = 'anc-rec-' + expId;
    recById.set(id, {
      id,
      kind: 'reciprocity',
      outcomeStatus: exp.status,
      source: exp.source,
      text,
      note: trimText(exp.outcome && exp.outcome.note, MAX_RECIPROCITY_NOTE_CHARS),
      sourceMessageId,
      outcomeMessageId: outcomeMsgId,
      resolvedWindowNo: resolvedWin
    });
  }

  const reciprocities = [...recById.values()]
    .sort((a, b) => {
      if (b.resolvedWindowNo !== a.resolvedWindowNo) return b.resolvedWindowNo - a.resolvedWindowNo;
      return b.id < a.id ? -1 : (b.id > a.id ? 1 : 0);
    })
    .slice(0, MAX_RECIPROCITY_ANCHORS);

  mem.data.relationalAnchors = nicknames.concat(reciprocities).slice(0, MAX_TOTAL_ANCHORS);
  return mem.data.relationalAnchors;
}

/**
 * v3.1 多主体分桶提炼关系锚点：每个 participant 独立维护 称呼 <= 2 + 互惠 <= 3（最多 12 活跃桶，owner 永保底）。
 */
function refreshRelationalAnchorsTransactive(mem, curWin) {
  const buckets = new Map();
  const ensureBucket = (p) => {
    let b = buckets.get(p);
    if (!b) {
      b = { nickByWord: new Map(), recById: new Map(), latestWindow: 0 };
      buckets.set(p, b);
    }
    return b;
  };

  // 1. 按 participant 分桶提炼稳定称呼（仅具体参与者，跳过 'shared'）
  const lexicon = Array.isArray(mem.data.lexicon) ? mem.data.lexicon : [];
  for (const entry of lexicon) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.status !== 'ACTIVE') continue;
    const label = typeof entry.word === 'string' ? entry.word.trim() : '';
    if (label.length < 2) continue;
    const messageId = typeof entry.messageId === 'string' ? entry.messageId.trim() : '';
    if (!messageId) continue;
    const firstWin = Number(entry.windowNo);
    const lastWin = Number(entry.lastUsedWindow);
    if (!Number.isFinite(firstWin) || !Number.isFinite(lastWin) || lastWin <= firstWin) continue;
    const w = Number(entry.weight);
    if (!Number.isFinite(w)) continue;
    const qualified = (entry.kind === 'nickname' && w >= NICKNAME_MIN_WEIGHT)
      || (entry.kind === 'adopted' && w >= ADOPTED_MIN_WEIGHT);
    if (!qualified) continue;

    const participant = legacyParticipantFor('lexicon', entry);
    if (participant === SHARED_PARTICIPANT) continue;
    const pName = isVisitorParticipant(participant) ? sanitizeParticipantName(entry.participantName) : null;
    const b = ensureBucket(participant);
    const id = participant === OWNER_PARTICIPANT
      ? ('anc-nick-' + label)
      : ('anc-nick-' + participant + '-' + label);
    const lastWinInt = Math.floor(lastWin);
    const anchor = {
      id,
      kind: 'nickname',
      label,
      gloss: trimText(entry.gloss, MAX_GLOSS_CHARS),
      sourceMessageId: messageId,
      firstWindowNo: Math.floor(firstWin),
      lastConfirmedWindow: lastWinInt,
      anchorWeight: Number(w.toFixed(4)),
      participant,
      ...(pName ? { participantName: pName } : {})
    };
    const prev = b.nickByWord.get(label);
    if (!prev || anchor.anchorWeight > prev.anchorWeight ||
        (anchor.anchorWeight === prev.anchorWeight && anchor.lastConfirmedWindow > prev.lastConfirmedWindow)) {
      b.nickByWord.set(label, anchor);
    }
    if (lastWinInt > b.latestWindow) b.latestWindow = lastWinInt;
  }

  // 2. 按 participant 分桶合并既有已沉淀互惠锚点与当前已结算 expectations
  const existing = normalizeRelationalAnchors(mem.data.relationalAnchors, { transactiveMemory: true });
  for (const anc of existing) {
    if (anc.kind === 'reciprocity') {
      const participant = legacyParticipantFor('relationalAnchors', anc);
      const b = ensureBucket(participant);
      b.recById.set(anc.id, anc);
      if (anc.resolvedWindowNo > b.latestWindow) b.latestWindow = anc.resolvedWindowNo;
    }
  }

  const expectations = Array.isArray(mem.data.expectations) ? mem.data.expectations : [];
  for (const exp of expectations) {
    if (!exp || typeof exp !== 'object') continue;
    if (exp.status !== 'fulfilled' && exp.status !== 'broken') continue;
    if (exp.source !== 'user' && exp.source !== 'chulan') continue;
    const expId = typeof exp.id === 'string' ? exp.id.trim() : '';
    const text = trimText(exp.text, MAX_RECIPROCITY_TEXT_CHARS);
    const sourceMessageId = typeof exp.messageId === 'string' ? exp.messageId.trim() : '';
    const outcomeMsgId = (exp.outcome && typeof exp.outcome.messageId === 'string')
      ? exp.outcome.messageId.trim() : '';
    if (!expId || !text || !sourceMessageId || !outcomeMsgId) continue;

    let resolvedWin = curWin;
    if (exp.outcome && Number.isFinite(exp.outcome.resolvedWindowNo)) {
      resolvedWin = Math.floor(exp.outcome.resolvedWindowNo);
    } else if (Number.isFinite(exp.windowNo)) {
      resolvedWin = Math.floor(exp.windowNo);
    }

    const participant = legacyParticipantFor('expectations', exp);
    const pName = isVisitorParticipant(participant) ? sanitizeParticipantName(exp.participantName) : null;
    const b = ensureBucket(participant);
    const id = 'anc-rec-' + expId;
    b.recById.set(id, {
      id,
      kind: 'reciprocity',
      outcomeStatus: exp.status,
      source: exp.source,
      text,
      note: trimText(exp.outcome && exp.outcome.note, MAX_RECIPROCITY_NOTE_CHARS),
      sourceMessageId,
      outcomeMessageId: outcomeMsgId,
      resolvedWindowNo: resolvedWin,
      participant,
      ...(pName ? { participantName: pName } : {})
    });
    if (resolvedWin > b.latestWindow) b.latestWindow = resolvedWin;
  }

  const finalizedBuckets = new Map();
  for (const [p, b] of buckets.entries()) {
    const nicks = [...b.nickByWord.values()]
      .sort((a, bItem) => {
        if (bItem.anchorWeight !== a.anchorWeight) return bItem.anchorWeight - a.anchorWeight;
        if (bItem.lastConfirmedWindow !== a.lastConfirmedWindow) return bItem.lastConfirmedWindow - a.lastConfirmedWindow;
        return a.label < bItem.label ? -1 : (a.label > bItem.label ? 1 : 0);
      })
      .slice(0, MAX_NICKNAME_ANCHORS);
    const recs = [...b.recById.values()]
      .sort((a, bItem) => {
        if (bItem.resolvedWindowNo !== a.resolvedWindowNo) return bItem.resolvedWindowNo - a.resolvedWindowNo;
        return bItem.id < a.id ? -1 : (bItem.id > a.id ? 1 : 0);
      })
      .slice(0, MAX_RECIPROCITY_ANCHORS);
    finalizedBuckets.set(p, { nicks, recs, latestWindow: b.latestWindow });
  }

  mem.data.relationalAnchors = flattenParticipantAnchorBuckets(finalizedBuckets);
  return mem.data.relationalAnchors;
}

/**
 * 纯函数格式化关系锚点块，绝不输出 anchorWeight / id / participant / sourceMessageId / outcomeMessageId。
 * @param {Array<object>} anchors
 * @param {{ participant?: string }} [opts]
 * @returns {string}
 */
function formatRelationalAnchorsBlock(anchors, opts = {}) {
  const hasPartOpt = opts && opts.participant !== undefined && opts.participant !== null;
  let list;
  if (hasPartOpt) {
    const targetPart = normalizeParticipantKey(opts.participant, { allowShared: false });
    if (!targetPart) return '';
    list = normalizeRelationalAnchors(anchors, { transactiveMemory: true })
      .filter((a) => a.participant === targetPart);
  } else {
    list = normalizeRelationalAnchors(anchors);
  }
  if (!list.length) return '';
  const lines = [];
  for (const a of list) {
    if (a.kind === 'nickname') {
      lines.push('- [稳定称呼] ' + a.label + (a.gloss ? '（' + a.gloss + '）' : ''));
    } else if (a.kind === 'reciprocity') {
      const tag = a.outcomeStatus === 'broken' ? '[偏差事实]' : '[兑现事实]';
      lines.push('- ' + tag + ' ' + a.text + (a.note ? ' → ' + a.note : ''));
    }
  }
  if (!lines.length) return '';
  return '【长期沉淀的关系锚点】（仅基于过往真实对话证据，自然延续即可，绝不刻意表演）\n' + lines.join('\n');
}

module.exports = {
  MAX_NICKNAME_ANCHORS,
  MAX_RECIPROCITY_ANCHORS,
  MAX_TOTAL_ANCHORS,
  MAX_ACTIVE_ANCHOR_PARTICIPANTS,
  NICKNAME_MIN_WEIGHT,
  ADOPTED_MIN_WEIGHT,
  normalizeRelationalAnchors,
  refreshRelationalAnchors,
  formatRelationalAnchorsBlock
};
