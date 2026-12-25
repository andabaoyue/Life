/**
 * src/excursion-compaction.js — v3.x Phase 3C Batch B
 * KV-Cache 友好型外勤上下文治理（三明治混合压缩 + _obs/ 卸载 + plan.md 软规划锚定）
 *
 * 设计红线：
 *   1. 零 Electron 依赖、零 setInterval（严守 D-001）；
 *   2. 第 1 层：大工具观测卸载至 <sandboxDir>/_workbench/<excursionId>/_obs/，仅留结构头 + 前 20 行预览；
 *      读取 _obs/ 时严格禁二次卸载（allowOffload: false），杜绝「卸载→重读→再卸载」回环；
 *   3. 第 2 层：同 Epoch 内 messages[0] 字节级不可变，仅在 Epoch Compaction 边界将最新 plan.md 锚定为静态前缀；
 *   4. 第 3 层：按完整回合边界切分（绝不劈开 assistant(tool_calls) 与其配对 role:'tool'），旧观测折叠 + 里程碑摘要，
 *      摘要 LLM 失败时优雅降级为确定性摘要，绝不丢现场。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { redactSecrets } = require('./redact');
const { validateSandboxRelativePath } = require('./agent-sandbox');
const { resolveRealPath, isPathInsideRoot } = require('./agent-executor');

const EXCURSION_ID_RE = /^exc_[a-z0-9_]{4,32}$/;
const OBS_SUBDIR = '_obs';
const MAX_OBS_FILES = 64;
const PLAN_FILENAME = 'plan.md';
const MAX_PLAN_ANCHOR_CHARS = 4000;
const OBS_PREVIEW_LINES = 20;
const OBS_PREVIEW_MAX_CHARS = 1200;
const OBS_SLICE_MAX_LINES = 200;
const OBS_SLICE_MAX_CHARS = 4000;
const PLAN_ANCHOR_HEADER = '【当前外勤规划锚点（Epoch 静态快照，本 Epoch 内不可变）】';

function isValidExcursionId(id) {
  return typeof id === 'string' && EXCURSION_ID_RE.test(id);
}

function estimateMessagesTokens(messages) {
  if (!Array.isArray(messages)) return 0;
  let chars = 0;
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    if (typeof m.content === 'string') chars += m.content.length;
    if (Array.isArray(m.tool_calls)) {
      try { chars += JSON.stringify(m.tool_calls).length; } catch {}
    }
  }
  return Math.ceil(chars / 4);
}

function hasSymlinkAlongPath(root, segments) {
  let cur = root;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    if (!fs.existsSync(cur)) break;
    try {
      if (fs.lstatSync(cur).isSymbolicLink()) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/* ──────────────────────────────────────────────────────────────
 * 第 1 层：大观测卸载至 _obs/ 与有界切片读取
 * ────────────────────────────────────────────────────────────── */
function offloadToolObservation(opts = {}) {
  const {
    sandboxDir,
    excursionId,
    step = 0,
    seq = 0,
    toolName = 'tool',
    rawResult = null,
    redactedStr = '',
    thresholdChars = 2400,
    allowOffload = true
  } = opts;

  const str = typeof redactedStr === 'string' ? redactedStr : String(redactedStr || '');
  // 防「卸载→重读→再卸载」死循环：读取 _obs/ 时严格禁二次卸载
  if (allowOffload === false) {
    return { offloaded: false, obsPath: null, content: str.slice(0, OBS_SLICE_MAX_CHARS) };
  }

  const threshold = Number.isFinite(thresholdChars)
    ? Math.max(800, Math.min(8000, Math.floor(thresholdChars)))
    : 2400;

  if (str.length <= threshold || !sandboxDir || typeof sandboxDir !== 'string' || !isValidExcursionId(excursionId)) {
    return { offloaded: false, obsPath: null, content: str.slice(0, OBS_SLICE_MAX_CHARS) };
  }

  try {
    const baseSandbox = path.resolve(sandboxDir);
    if (hasSymlinkAlongPath(baseSandbox, ['_workbench', excursionId, OBS_SUBDIR])) {
      return { offloaded: false, obsPath: null, content: str.slice(0, OBS_SLICE_MAX_CHARS) };
    }
    const obsDir = path.join(baseSandbox, '_workbench', excursionId, OBS_SUBDIR);
    fs.mkdirSync(obsDir, { recursive: true });
    const realBase = resolveRealPath(baseSandbox);
    const realObsDir = resolveRealPath(obsDir);
    if (!realBase || !realObsDir || !isPathInsideRoot(realObsDir, realBase)) {
      return { offloaded: false, obsPath: null, content: str.slice(0, OBS_SLICE_MAX_CHARS) };
    }

    const safeTool = String(toolName || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'tool';
    const stepNum = Math.max(0, Math.floor(Number(step) || 0));
    const seqNum = Math.max(0, Math.floor(Number(seq) || 0));
    const filename = `step_${stepNum}_${seqNum}_${safeTool}.txt`;
    const targetFile = path.join(realObsDir, filename);
    if (fs.existsSync(targetFile) && fs.lstatSync(targetFile).isSymbolicLink()) {
      return { offloaded: false, obsPath: null, content: str.slice(0, OBS_SLICE_MAX_CHARS) };
    }
    if (!fs.existsSync(targetFile)) {
      const existingObsCount = fs.readdirSync(realObsDir).filter((n) => n.endsWith('.txt')).length;
      if (existingObsCount >= MAX_OBS_FILES) {
        return { offloaded: false, obsPath: null, content: str.slice(0, OBS_SLICE_MAX_CHARS) };
      }
    }
    fs.writeFileSync(targetFile, str, 'utf8');

    const lines = str.split(/\r?\n/);
    const totalLines = lines.length;
    const matchCount = (rawResult && Array.isArray(rawResult.matches)) ? rawResult.matches.length : null;
    const previewRaw = lines.slice(0, OBS_PREVIEW_LINES).join('\n');
    const previewLines = previewRaw.length > OBS_PREVIEW_MAX_CHARS
      ? previewRaw.slice(0, OBS_PREVIEW_MAX_CHARS)
      : previewRaw;
    const obsPath = `${OBS_SUBDIR}/${filename}`;

    const pointer = {
      ok: Boolean(rawResult && rawResult.ok),
      offloaded: true,
      obsPath,
      sourceTool: String(toolName || 'tool'),
      totalLines,
      matchCount,
      bytes: Buffer.byteLength(str, 'utf8'),
      previewLines,
      hint: '完整观测已卸载至 _obs，如需精读请调用 workbench_read_obs(obsPath, startLine, lineCount<=200)。'
    };
    return {
      offloaded: true,
      obsPath,
      content: JSON.stringify(pointer)
    };
  } catch {
    return { offloaded: false, obsPath: null, content: str.slice(0, OBS_SLICE_MAX_CHARS) };
  }
}

function readObsSlice(sandboxDir, excursionId, opts = {}) {
  if (!sandboxDir || typeof sandboxDir !== 'string' || !isValidExcursionId(excursionId)) {
    return { ok: false, code: 'INVALID_WORKBENCH' };
  }
  const rawObsPath = opts && typeof opts.obsPath === 'string' ? opts.obsPath.trim() : '';
  const parsed = validateSandboxRelativePath(rawObsPath, { allowSubdir: true });
  if (!parsed || parsed.segments.length !== 2 || parsed.segments[0] !== OBS_SUBDIR || !parsed.segments[1].endsWith('.txt')) {
    return { ok: false, code: 'INVALID_OBS_PATH' };
  }

  const baseSandbox = path.resolve(sandboxDir);
  if (hasSymlinkAlongPath(baseSandbox, ['_workbench', excursionId, ...parsed.segments])) {
    return { ok: false, code: 'SYMLINK_FORBIDDEN' };
  }
  const obsDir = path.join(baseSandbox, '_workbench', excursionId, OBS_SUBDIR);
  const candidate = path.join(obsDir, parsed.segments[1]);
  if (!fs.existsSync(candidate)) {
    return { ok: false, code: 'OBS_NOT_FOUND' };
  }
  const realBase = resolveRealPath(baseSandbox);
  const realObsDir = resolveRealPath(obsDir);
  const realCand = resolveRealPath(candidate);
  if (!realBase || !realObsDir || !realCand ||
      !isPathInsideRoot(realObsDir, realBase) ||
      !isPathInsideRoot(realCand, realObsDir)) {
    return { ok: false, code: 'PATH_ESCAPE' };
  }

  const startLine = Math.max(1, Number.isFinite(opts.startLine) ? Math.floor(opts.startLine) : 1);
  const lineCount = Math.max(1, Math.min(OBS_SLICE_MAX_LINES, Number.isFinite(opts.lineCount) ? Math.floor(opts.lineCount) : 80));
  const maxChars = Math.max(256, Math.min(OBS_SLICE_MAX_CHARS, Number.isFinite(opts.maxChars) ? Math.floor(opts.maxChars) : OBS_SLICE_MAX_CHARS));

  const raw = fs.readFileSync(realCand, 'utf8');
  const lines = raw.split(/\r?\n/);
  const totalLines = lines.length;
  const startIdx = Math.min(startLine - 1, totalLines);
  const sliceLines = lines.slice(startIdx, startIdx + lineCount);
  const endLine = sliceLines.length > 0 ? (startIdx + sliceLines.length) : startIdx;
  const redacted = redactSecrets(sliceLines.join('\n'));
  const charTruncated = redacted.length > maxChars;
  const content = charTruncated ? redacted.slice(0, maxChars) : redacted;
  const truncated = charTruncated || endLine < totalLines;

  return {
    ok: true,
    code: 'OK',
    obsPath: parsed.relativePath,
    startLine,
    endLine,
    totalLines,
    truncated,
    content
  };
}

/* ──────────────────────────────────────────────────────────────
 * 第 2 层：plan.md 只读加载与 Epoch 静态前缀锚定
 * ────────────────────────────────────────────────────────────── */
function readWorkbenchPlan(sandboxDir, excursionId) {
  if (!sandboxDir || typeof sandboxDir !== 'string' || !isValidExcursionId(excursionId)) {
    return '';
  }
  const baseSandbox = path.resolve(sandboxDir);
  if (hasSymlinkAlongPath(baseSandbox, ['_workbench', excursionId, PLAN_FILENAME])) {
    return '';
  }
  const wbRoot = path.join(baseSandbox, '_workbench', excursionId);
  const planFile = path.join(wbRoot, PLAN_FILENAME);
  if (!fs.existsSync(planFile)) return '';
  const realBase = resolveRealPath(baseSandbox);
  const realPlan = resolveRealPath(planFile);
  if (!realBase || !realPlan || !isPathInsideRoot(realPlan, realBase)) return '';
  try {
    const raw = fs.readFileSync(realPlan, 'utf8');
    return redactSecrets(raw).trim().slice(0, MAX_PLAN_ANCHOR_CHARS);
  } catch {
    return '';
  }
}

function stripPlanAnchor(systemContent) {
  const s = typeof systemContent === 'string' ? systemContent : '';
  const idx = s.indexOf(PLAN_ANCHOR_HEADER);
  if (idx < 0) return s;
  return s.slice(0, idx).replace(/\n+$/, '');
}

function buildEpochSystemPrompt(baseSystemContent, planText, epoch) {
  const cleanBase = stripPlanAnchor(baseSystemContent);
  const cleanPlan = redactSecrets(String(planText || '')).trim().slice(0, MAX_PLAN_ANCHOR_CHARS);
  if (!cleanPlan || !(Number(epoch) >= 2)) {
    return cleanBase;
  }
  return `${cleanBase}\n\n${PLAN_ANCHOR_HEADER}\n${cleanPlan}`;
}

/* ──────────────────────────────────────────────────────────────
 * 第 3 层：完整回合切分 + Observation Masking + Epoch Compaction
 * ────────────────────────────────────────────────────────────── */
function splitCompleteTurns(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const startIdx = (messages[0] && messages[0].role === 'system') ? 1 : 0;
  const turns = [];
  let i = startIdx;
  while (i < messages.length) {
    const m = messages[i];
    if (m && m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      const group = [m];
      let j = i + 1;
      while (j < messages.length && messages[j] && messages[j].role === 'tool') {
        group.push(messages[j]);
        j++;
      }
      turns.push(group);
      i = j;
    } else {
      turns.push([m]);
      i++;
    }
  }
  return turns;
}

function maskOldObservations(turnMessages) {
  if (!Array.isArray(turnMessages)) return [];
  return turnMessages.map((m) => {
    if (!m || typeof m !== 'object') return m;
    if (m.role !== 'tool') return { ...m };
    const raw = typeof m.content === 'string' ? m.content : String(m.content || '');
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.offloaded === true) {
        return {
          role: 'tool',
          tool_call_id: m.tool_call_id,
          content: JSON.stringify({
            offloaded: true,
            obsPath: parsed.obsPath || null,
            sourceTool: parsed.sourceTool || null,
            totalLines: Number.isFinite(parsed.totalLines) ? parsed.totalLines : null,
            matchCount: Number.isFinite(parsed.matchCount) ? parsed.matchCount : null
          })
        };
      }
    } catch {}
    return {
      role: 'tool',
      tool_call_id: m.tool_call_id,
      content: JSON.stringify({
        masked: true,
        tool_call_id: m.tool_call_id || '',
        preview: redactSecrets(raw).slice(0, 160)
      })
    };
  });
}

function buildDeterministicSummary(maskedOldMessages) {
  const lines = [];
  for (const m of maskedOldMessages) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'user') {
      lines.push(`- 用户/背景：${redactSecrets(String(m.content || '')).replace(/\s+/g, ' ').trim().slice(0, 120)}`);
    } else if (m.role === 'assistant') {
      const names = Array.isArray(m.tool_calls)
        ? m.tool_calls.map((tc) => tc && tc.function && tc.function.name).filter(Boolean)
        : [];
      const text = redactSecrets(String(m.content || '')).replace(/\s+/g, ' ').trim().slice(0, 100);
      if (names.length > 0) {
        lines.push(`- 调用工具：${names.join(', ')}${text ? `（${text}）` : ''}`);
      } else if (text) {
        lines.push(`- 阶段结论：${text}`);
      }
    } else if (m.role === 'tool') {
      lines.push(`- 观测摘要(${m.tool_call_id || 'tool'})：${redactSecrets(String(m.content || '')).slice(0, 120)}`);
    }
    if (lines.length >= 16) break;
  }
  return lines.length > 0 ? lines.join('\n') : '（前期已执行若干只读查询与整理步骤，详见 _obs/ 与 plan.md）';
}

async function runEpochCompaction(opts = {}) {
  const {
    messages = [],
    epoch = 1,
    goal = '',
    sandboxDir = null,
    excursionId = '',
    adapter = null,
    keepRecentTurns = 4,
    recordTelemetry = null,
    force = false
  } = opts;

  const beforeTokens = estimateMessagesTokens(messages);
  const sysContent = (messages[0] && messages[0].role === 'system') ? String(messages[0].content || '') : '';
  const turns = splitCompleteTurns(messages);
  const keepN = Math.max(2, Math.min(10, Number.isFinite(keepRecentTurns) ? Math.floor(keepRecentTurns) : 4));
  const curEpoch = Number.isFinite(epoch) && epoch >= 1 ? Math.floor(epoch) : 1;
  const planText = readWorkbenchPlan(sandboxDir, excursionId);

  if (turns.length <= keepN) {
    if (force && planText) {
      const nextEpoch = curEpoch + 1;
      const newSys = buildEpochSystemPrompt(stripPlanAnchor(sysContent), planText, nextEpoch);
      const nextMessages = [{ role: 'system', content: newSys }, ...messages.slice(1)];
      return {
        ok: true,
        compacted: true,
        epoch: nextEpoch,
        messages: nextMessages,
        beforeTokens,
        afterTokens: estimateMessagesTokens(nextMessages),
        anchoredPlan: true
      };
    }
    return {
      ok: true,
      compacted: false,
      epoch: curEpoch,
      messages: messages.slice(),
      beforeTokens,
      afterTokens: beforeTokens,
      anchoredPlan: false
    };
  }

  const oldTurns = turns.slice(0, turns.length - keepN);
  const recentTurns = turns.slice(turns.length - keepN);
  const maskedOld = maskOldObservations(oldTurns.flat());
  const fallbackSummary = buildDeterministicSummary(maskedOld);

  let summaryText = '';
  if (adapter && typeof adapter.complete === 'function') {
    try {
      const digestPrompt = maskedOld.map((m) => {
        if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
          const names = m.tool_calls.map((tc) => tc && tc.function && tc.function.name).filter(Boolean).join(', ');
          return `[assistant] 调用工具: ${names} ${m.content || ''}`;
        }
        return `[${m.role}] ${String(m.content || '').slice(0, 400)}`;
      }).join('\n').slice(0, 6000);

      const res = await adapter.complete([
        { role: 'system', content: '你是外勤上下文压缩器。请把以下已完成阶段浓缩为简洁、客观的中文里程碑承接备忘（保留已核实事实、关键路径与未完成事项，不超过 300 字，绝不编造）。' },
        { role: 'user', content: `外勤目标：${redactSecrets(String(goal || '')).slice(0, 200)}\n\n前期轨迹：\n${digestPrompt}` }
      ], { maxTokens: 500, temperature: 0.2 });
      if (typeof recordTelemetry === 'function') recordTelemetry(res && res.usage);
      summaryText = (res && typeof res.text === 'string') ? redactSecrets(res.text).trim().slice(0, 1200) : '';
    } catch {
      summaryText = '';
    }
  }
  if (!summaryText) summaryText = fallbackSummary;

  const nextEpoch = curEpoch + 1;
  const newSys = buildEpochSystemPrompt(stripPlanAnchor(sysContent), planText, nextEpoch);
  const carryMessage = {
    role: 'user',
    content: `【Epoch ${nextEpoch} 里程碑压缩承接】\n目标：${redactSecrets(String(goal || '')).slice(0, 200)}\n阶段摘要：\n${summaryText}`
  };
  const newMessages = [
    { role: 'system', content: newSys },
    carryMessage,
    ...recentTurns.flat()
  ];

  return {
    ok: true,
    compacted: true,
    epoch: nextEpoch,
    messages: newMessages,
    beforeTokens,
    afterTokens: estimateMessagesTokens(newMessages),
    anchoredPlan: Boolean(planText)
  };
}

module.exports = {
  OBS_SUBDIR,
  MAX_OBS_FILES,
  PLAN_FILENAME,
  MAX_PLAN_ANCHOR_CHARS,
  OBS_PREVIEW_LINES,
  OBS_PREVIEW_MAX_CHARS,
  OBS_SLICE_MAX_LINES,
  OBS_SLICE_MAX_CHARS,
  PLAN_ANCHOR_HEADER,
  estimateMessagesTokens,
  offloadToolObservation,
  readObsSlice,
  readWorkbenchPlan,
  stripPlanAnchor,
  buildEpochSystemPrompt,
  splitCompleteTurns,
  maskOldObservations,
  runEpochCompaction
};
