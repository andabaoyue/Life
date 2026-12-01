/**
 * src/memory-schemas.js — 互补学习系统（CLS）语义图式子存储与 PE 门控再巩固（v2.2.2.2.2 M3 / M4）
 *
 * 核心边界：
 * 1. 纯本地、零 API 成本、零后台定时器（D-001）；仅在关窗结算刷新，护前缀缓存。
 * 2. 防单点固化（M3）：单窗新提案仅落盘观察（assimilationCount === 1），
 *    经 >= 2 个独立窗口同化验证才进入 systemText() 视野；单窗草案 6 窗未同化走资格迹过期（EXPIRED）。
 * 3. 非破坏再巩固（M4）：严禁物理删档（D-005），旧图式置 SUPERSEDED 留档，
 *    新图式通过 supersedes 指向旧 ID，conflictMessageId 强制经 checkMessageReference 核验。
 * 4. 认识论隔离（D-008）：id / assimilationCount / sourceWindows / peScore 严禁进入 Prompt。
 */

'use strict';

const { checkMessageReference } = require('./experience-schema');

const ALLOWED_DOMAINS = Object.freeze([
  'shared_pattern',
  'user_preference',
  'world_context',
  'relational_norm'
]);
const ALLOWED_DOMAIN_SET = new Set(ALLOWED_DOMAINS);
const ALLOWED_STATUS_SET = new Set(['ACTIVE', 'SUPERSEDED', 'EXPIRED']);

const MAX_ACTIVE_SCHEMAS = 12;
const MAX_PROMPT_SCHEMAS = 8;
const MAX_STATEMENT_CHARS = 80;
const MAX_UPDATES_PER_WINDOW = 2;
const DRAFT_ELIGIBILITY_TTL_WINDOWS = 6;
const PE_RECONSOLIDATION_MIN = 0.30;
const PE_RECONSOLIDATION_MAX = 0.85;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function trimStatement(raw) {
  const s = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (!s) return '';
  return s.length > MAX_STATEMENT_CHARS ? s.slice(0, MAX_STATEMENT_CHARS) : s;
}

function uniqueSortedWindows(list) {
  if (!Array.isArray(list)) return [];
  const out = new Set();
  for (const w of list) {
    if (Number.isInteger(w) && w > 0) out.add(w);
  }
  return Array.from(out).sort((a, b) => a - b);
}

function bigramSet(text) {
  const s = String(text || '').trim().toLowerCase().replace(/\s+/g, '');
  const set = new Set();
  if (s.length < 2) {
    if (s) set.add(s);
    return set;
  }
  for (let i = 0; i < s.length - 1; i++) {
    set.add(s.slice(i, i + 2));
  }
  return set;
}

function bigramJaccard(a, b) {
  const sa = bigramSet(a);
  const sb = bigramSet(b);
  if (sa.size === 0 && sb.size === 0) return 1;
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const x of sa) {
    if (sb.has(x)) inter++;
  }
  const union = sa.size + sb.size - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * 归一化语义图式数组（兼容旧 archive 缺失与脏数据过滤，物理保留 SUPERSEDED / EXPIRED）。
 * @param {unknown} raw
 * @returns {Array<object>}
 */
function normalizeSchemas(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seenIds = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const domain = typeof item.domain === 'string' ? item.domain.trim() : '';
    const statement = trimStatement(item.statement);
    const sourceWindows = uniqueSortedWindows(item.sourceWindows);
    const status = ALLOWED_STATUS_SET.has(item.status) ? item.status : 'ACTIVE';
    const createdWindow = Number.isInteger(item.createdWindow) && item.createdWindow > 0
      ? item.createdWindow
      : (sourceWindows[0] || 0);
    const lastAssimilatedWindow = Number.isInteger(item.lastAssimilatedWindow) && item.lastAssimilatedWindow > 0
      ? item.lastAssimilatedWindow
      : (sourceWindows[sourceWindows.length - 1] || createdWindow);
    const assimilationCount = Number.isInteger(item.assimilationCount) && item.assimilationCount >= 1
      ? item.assimilationCount
      : Math.max(1, sourceWindows.length);
    if (!id || seenIds.has(id)) continue;
    if (!ALLOWED_DOMAIN_SET.has(domain) || !statement || sourceWindows.length === 0 || createdWindow <= 0) continue;
    seenIds.add(id);
    out.push({
      id,
      domain,
      statement,
      sourceWindows,
      status,
      supersedes: typeof item.supersedes === 'string' && item.supersedes.trim() ? item.supersedes.trim() : null,
      createdWindow,
      lastAssimilatedWindow,
      assimilationCount
    });
  }
  return out;
}

/**
 * M4 确定性预测误差评分 peScore ∈ [0, 1]（纯本地计算，subjectAccessible = false）。
 */
function computeSchemaPeScore({
  hasVerifiedConflict = false,
  brokenExpectationCount = 0,
  windowTension = 0,
  selfLedgerOppositionCount = 0,
  oldStatement = '',
  newStatement = ''
} = {}) {
  // R3：降低基线冲突偏置（0.35→0.15）并抬升文本反差权重（0.25→0.45），使 <0.30 / [0.30,0.85] / >0.85 三段自然可达
  const base = hasVerifiedConflict ? 0.15 : 0;
  const broken = (Number(brokenExpectationCount) || 0) > 0 ? 0.25 : 0;
  const tension = ((Number(selfLedgerOppositionCount) || 0) > 0 || (Number.isFinite(windowTension) && windowTension >= 0.5))
    ? 0.15
    : 0;
  const contrast = 0.45 * (1 - bigramJaccard(oldStatement, newStatement));
  return Number(clamp(base + broken + tension + contrast, 0, 1).toFixed(4));
}

function nextSchemaId(list) {
  const maxN = list.reduce((acc, item) => {
    const n = Number(String((item && item.id) || '').replace(/\D/g, '')) || 0;
    return Math.max(acc, n);
  }, 0);
  return 'sch-' + String(maxN + 1).padStart(6, '0');
}

/**
 * 在关窗结算阶段应用图式提案、跨窗同化、PE 门控再巩固、星形胶质资格迹 TTL 与容量上限。
 */
function applySchemaUpdates(mem, updates, closedWindowNo, opts = {}) {
  if (!mem || !mem.data || typeof mem.data !== 'object') {
    return {
      applied: 0,
      rejected: 0,
      reconsolidated: 0,
      expiredCount: 0,
      supersededWindowNos: [],
      activeReferencedWindowNos: []
    };
  }
  const winNo = Number.isInteger(closedWindowNo) && closedWindowNo > 0
    ? closedWindowNo
    : (Number.isInteger(mem.data.windowNo) && mem.data.windowNo > 0 ? mem.data.windowNo : 1);

  const list = normalizeSchemas(mem.data.schemas);
  const validWindows = new Set([winNo]);
  for (const w of (Array.isArray(mem.data.windows) ? mem.data.windows : [])) {
    if (w && Number.isInteger(w.no) && w.no > 0) validWindows.add(w.no);
  }

  let applied = 0;
  let rejected = 0;
  let reconsolidated = 0;
  const supersededWindowsSet = new Set();
  const revisedNewIdsThisWindow = new Set();

  const items = Array.isArray(updates) ? updates.slice(0, MAX_UPDATES_PER_WINDOW) : [];
  for (const u of items) {
    if (!u || typeof u !== 'object' || Array.isArray(u)) {
      rejected++;
      continue;
    }
    const action = typeof u.action === 'string' ? u.action.trim().toLowerCase() : '';
    const domain = typeof u.domain === 'string' ? u.domain.trim() : '';
    const statement = trimStatement(u.statement);

    // 若调用方显式传了 sourceWindows，必须全部对应真实已归档或当窗窗口号
    if (u.sourceWindows !== undefined) {
      if (!Array.isArray(u.sourceWindows) || u.sourceWindows.length === 0 ||
          u.sourceWindows.some((w) => !Number.isInteger(w) || !validWindows.has(w))) {
        rejected++;
        continue;
      }
    }

    if (action === 'propose') {
      if (!ALLOWED_DOMAIN_SET.has(domain) || !statement) {
        rejected++;
        continue;
      }
      const dupSameWin = list.some((s) => s.status === 'ACTIVE' && s.createdWindow === winNo && s.domain === domain && s.statement === statement);
      if (dupSameWin) continue;
      list.push({
        id: nextSchemaId(list),
        domain,
        statement,
        sourceWindows: [winNo],
        status: 'ACTIVE',
        supersedes: null,
        createdWindow: winNo,
        lastAssimilatedWindow: winNo,
        assimilationCount: 1
      });
      applied++;
      continue;
    }

    if (action === 'assimilate') {
      const targetId = typeof u.targetId === 'string' ? u.targetId.trim() : '';
      const target = list.find((s) => s.id === targetId && s.status === 'ACTIVE');
      if (!target) {
        rejected++;
        continue;
      }
      if (domain && !ALLOWED_DOMAIN_SET.has(domain)) {
        rejected++;
        continue;
      }
      if (target.lastAssimilatedWindow !== winNo) {
        target.assimilationCount += 1;
        target.lastAssimilatedWindow = winNo;
        target.sourceWindows = uniqueSortedWindows([...target.sourceWindows, winNo]);
        if (statement) target.statement = statement;
        applied++;
      }
      continue;
    }

    if (action === 'revise') {
      if (!opts.peReconsolidationEnabled) {
        rejected++;
        continue;
      }
      const targetId = typeof u.targetId === 'string' ? u.targetId.trim() : '';
      const target = list.find((s) => s.id === targetId && s.status === 'ACTIVE' && s.assimilationCount >= 2);
      if (!target) {
        rejected++;
        continue;
      }
      const nextDomain = domain || target.domain;
      if (!ALLOWED_DOMAIN_SET.has(nextDomain) || !statement) {
        rejected++;
        continue;
      }
      const msgCheck = checkMessageReference(u.conflictMessageId, opts.msgMap, winNo);
      if (!msgCheck.ok) {
        rejected++;
        continue;
      }
      // 幂等守卫：同一窗口内避免崩溃收尾重复修订同一条旧图式
      const alreadyRevisedHere = list.some((s) => s.supersedes === target.id && s.createdWindow === winNo);
      if (alreadyRevisedHere) continue;

      const sim = bigramJaccard(target.statement, statement);
      const shortCircuitToAssimilate = !Number.isFinite(opts.forcePeScore) && sim >= 0.90;
      const peScore = Number.isFinite(opts.forcePeScore)
        ? clamp(Number(opts.forcePeScore), 0, 1)
        : computeSchemaPeScore({
            hasVerifiedConflict: true,
            brokenExpectationCount: opts.brokenExpectationCount || 0,
            windowTension: opts.windowTension || 0,
            selfLedgerOppositionCount: opts.selfLedgerOppositionCount || 0,
            oldStatement: target.statement,
            newStatement: statement
          });

      if (shortCircuitToAssimilate || peScore < PE_RECONSOLIDATION_MIN) {
        // R3：零信息微调（sim >= 0.90）或 PE < 0.30 不失稳，降级为普通同化
        if (target.lastAssimilatedWindow !== winNo) {
          target.assimilationCount += 1;
          target.lastAssimilatedWindow = winNo;
          target.sourceWindows = uniqueSortedWindows([...target.sourceWindows, winNo]);
          applied++;
        }
      } else if (peScore <= PE_RECONSOLIDATION_MAX) {
        // 适中失稳区间 [0.30, 0.85]：非破坏性覆盖再巩固
        target.status = 'SUPERSEDED';
        for (const sw of target.sourceWindows) {
          if (sw !== winNo) supersededWindowsSet.add(sw);
        }
        const created = {
          id: nextSchemaId(list),
          domain: nextDomain,
          statement,
          sourceWindows: uniqueSortedWindows([...target.sourceWindows, winNo]),
          status: 'ACTIVE',
          supersedes: target.id,
          createdWindow: winNo,
          lastAssimilatedWindow: winNo,
          assimilationCount: Math.max(2, target.assimilationCount)
        };
        list.push(created);
        revisedNewIdsThisWindow.add(created.id);
        reconsolidated++;
        applied++;
        if (opts.experiencesArchive && typeof opts.experiencesArchive.append === 'function') {
          opts.experiencesArchive.append({
            recordType: 'schema_reconsolidation',
            windowNo: winNo,
            payload: {
              oldSchemaId: target.id,
              newSchemaId: created.id,
              conflictMessageId: msgCheck.messageId,
              closedWindowNo: winNo,
              domain: created.domain
            }
          });
        }
      } else {
        // PE > 0.85：模式分离（Pattern Separation）——保留旧图式 ACTIVE，独立新建草案
        list.push({
          id: nextSchemaId(list),
          domain: nextDomain,
          statement,
          sourceWindows: [winNo],
          status: 'ACTIVE',
          supersedes: null,
          createdWindow: winNo,
          lastAssimilatedWindow: winNo,
          assimilationCount: 1
        });
        applied++;
      }
      continue;
    }

    rejected++;
  }

  // 星形胶质细胞多日资格迹 TTL：单窗草案若连续 6 窗未获二次同化则自动过期（物理留档不删除）
  let expiredCount = 0;
  for (const s of list) {
    if (s.status === 'ACTIVE' && s.assimilationCount === 1 && (winNo - s.lastAssimilatedWindow) >= DRAFT_ELIGIBILITY_TTL_WINDOWS) {
      s.status = 'EXPIRED';
      expiredCount++;
    }
  }

  // 活跃图式容量控制：超 12 条时按 assimilationCount 升序 → lastAssimilatedWindow 升序 → id 升序淘汰为 SUPERSEDED
  // R4：排除当窗新建草案（createdWindow === winNo），防止满配额时新草案刚写就被秒淘汰；
  // 若极端情况下当窗新建导致 demotable 不足，暂超配额保留当窗草案属刻意的优雅降级，待后续关窗再收敛。
  const activeList = list.filter((s) => s.status === 'ACTIVE');
  if (activeList.length > MAX_ACTIVE_SCHEMAS) {
    const demotable = activeList.filter((s) => s.createdWindow !== winNo);
    const sorted = demotable.slice().sort((a, b) => {
      if (a.assimilationCount !== b.assimilationCount) return a.assimilationCount - b.assimilationCount;
      if (a.lastAssimilatedWindow !== b.lastAssimilatedWindow) return a.lastAssimilatedWindow - b.lastAssimilatedWindow;
      return a.id.localeCompare(b.id);
    });
    const toDemote = Math.min(sorted.length, activeList.length - MAX_ACTIVE_SCHEMAS);
    for (let i = 0; i < toDemote; i++) {
      sorted[i].status = 'SUPERSEDED';
      for (const sw of sorted[i].sourceWindows) {
        if (sw !== winNo) supersededWindowsSet.add(sw);
      }
    }
  }

  // R4：所有往 supersededWindowsSet 写入窗口号的路径均保护当窗 winNo
  supersededWindowsSet.delete(winNo);
  mem.data.schemas = list;

  const activeRefSet = new Set();
  for (const s of list) {
    if (s.status === 'ACTIVE') {
      if (revisedNewIdsThisWindow.has(s.id)) {
        // 本窗刚由再巩固生成的新图式只保护当窗 winNo，避免继承旧图式的历史窗口号阻断 M5 抑制
        activeRefSet.add(winNo);
      } else {
        for (const sw of s.sourceWindows) activeRefSet.add(sw);
      }
    }
  }

  return {
    applied,
    rejected,
    reconsolidated,
    expiredCount,
    supersededWindowNos: Array.from(supersededWindowsSet).sort((a, b) => a - b),
    activeReferencedWindowNos: Array.from(activeRefSet).sort((a, b) => a - b)
  };
}

/**
 * 格式化进 systemText() 的语义图式块：
 * 仅允许 status === 'ACTIVE' && assimilationCount >= 2（Top-8），严禁输出任何内部标量或 ID。
 */
function formatSchemasBlock(schemas) {
  const list = normalizeSchemas(schemas)
    .filter((s) => s.status === 'ACTIVE' && s.assimilationCount >= 2)
    .sort((a, b) => {
      if (b.assimilationCount !== a.assimilationCount) return b.assimilationCount - a.assimilationCount;
      if (b.lastAssimilatedWindow !== a.lastAssimilatedWindow) return b.lastAssimilatedWindow - a.lastAssimilatedWindow;
      return a.id.localeCompare(b.id);
    })
    .slice(0, MAX_PROMPT_SCHEMAS);
  if (!list.length) return '';
  return '【长期沉淀的规律印象】（跨多段经历验证的稳定规律，仅作背景参考，绝不覆盖当轮事实）\n'
    + list.map((s) => '- ' + s.statement).join('\n');
}

/**
 * 供关窗 SUMMARY_SYS user prompt 附带的精简活跃图式清单（零内部标量，供 assimilate/revise 引用 targetId）。
 */
function formatSchemasForSummaryPrompt(schemas) {
  const list = normalizeSchemas(schemas)
    .filter((s) => s.status === 'ACTIVE')
    .sort((a, b) => {
      if (b.assimilationCount !== a.assimilationCount) return b.assimilationCount - a.assimilationCount;
      return b.lastAssimilatedWindow - a.lastAssimilatedWindow;
    });
  if (!list.length) return '';
  return list.map((s) => `- [${s.id}] (${s.domain}) ${s.statement}`).join('\n');
}

module.exports = {
  ALLOWED_DOMAINS,
  MAX_ACTIVE_SCHEMAS,
  MAX_PROMPT_SCHEMAS,
  MAX_STATEMENT_CHARS,
  MAX_UPDATES_PER_WINDOW,
  DRAFT_ELIGIBILITY_TTL_WINDOWS,
  PE_RECONSOLIDATION_MIN,
  PE_RECONSOLIDATION_MAX,
  normalizeSchemas,
  computeSchemaPeScore,
  applySchemaUpdates,
  formatSchemasBlock,
  formatSchemasForSummaryPrompt
};
