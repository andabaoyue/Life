/**
 * src/research-service.js
 * 
 * 初澜数字生命实验：Research Service 实验观测协调与 Replay 任务管理器 (v0.9.5)
 * 
 * 核心设计边界：
 * 1. 严格只读观察层：默认 Snapshot Mode，手动 Refresh，绝不实现 Live Tail。
 * 2. 数据防写守门人：进入与退出对比 SHA-256 哈希，若发现数据发生变化立即抛出 RESEARCH_WRITE_VIOLATION。
 * 3. 异步 Replay 任务管道：带进度百分比 (0..100%)、阶段标识与主动 Cancel 能力，绝不阻塞 UI。
 * 4. Replay Fail-Stop 铁律：归档结构性损坏时立即冻结在最后有效记录，拒绝“跳过坏行继续推演”，标记 partial + uncertified。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ResearchIndex } = require('./research-index');
const { ResearchQuery } = require('./research-query');
const {
  exportStateTrajectory,
  exportStateChanges,
  exportEvidence,
  exportFullResearchBundle,
  writeExportFileToDir
} = require('./research-export');
const { SubjectState, DEFAULT_TRAITS, ALLOWED_TRAITS } = require('./subject-state');
const { normalizeArchiveRecord } = require('./experience-schema');
const { symmetricRound } = require('./state-change');
const { validateArchiveRecord, ArchiveIntegrityService, isLegacyAdaptedRecord } = require('./archive-integrity');

const REPLAY_CHUNK_SIZE = 500;

const NON_STATE_RECORD_TYPES = new Set([
  'recovery_event',
  'diagnostic',
  'replay_report',
  'internal_log',
  'audit_log',
  'self_note',
  // v0.9.9 P1-d: 账本淘汰条目是模型叙事产物，不参与状态轨迹
  'self_ledger_evicted',
  // v0.9.9 P2-1d: 与 subject-state.js 的 NON_STATE 统一收敛 —— 程序/模型生成产物
  // 一律不参与状态轨迹，否则梦境、内部稳态快照等会被当成主体状态证据计入。
  'self_projection',
  'subject_dream',
  'memory_dynamics_snapshot',
  'internal_regulation_snapshot',
  'schema_reconsolidation'
]);

function calcFileSha256(filePath) {
  if (!fs.existsSync(filePath)) return '';
  try {
    const buf = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch {
    return '';
  }
}

class ResearchService {
  constructor(userDataDir, options = {}) {
    this.dir = userDataDir;
    this.archivePath = path.join(userDataDir, 'experiences.jsonl');
    this.statePath = path.join(userDataDir, 'subject-state.json');
    this.memoryPath = path.join(userDataDir, 'memory.json');

    this.index = new ResearchIndex(this.archivePath);
    this.query = new ResearchQuery(userDataDir, { index: this.index });

    this.snapshot = null;
    this.activeTasks = new Map();
    this.completedTaskMetadata = new Map();
    this.taskRetentionMs = Number.isFinite(options.taskRetentionMs)
      ? Math.max(0, options.taskRetentionMs) : 5 * 60 * 1000;
    this.maxConcurrentReplays = Number.isFinite(options.maxConcurrentReplays)
      ? Math.max(1, Math.floor(options.maxConcurrentReplays)) : 2;
    this.maxCompletedMetadata = Number.isFinite(options.maxCompletedMetadata)
      ? Math.max(1, Math.floor(options.maxCompletedMetadata)) : 200;
    this.refreshSnapshot();
  }

  // ---------------------------------------------------------------------------
  // Snapshot 模式与防写完整性检查
  // ---------------------------------------------------------------------------
  computeIntegrityHashes() {
    return {
      archiveSha256: calcFileSha256(this.archivePath),
      stateSha256: calcFileSha256(this.statePath),
      timestamp: Date.now()
    };
  }

  verifyIntegrity(beforeHashes) {
    if (!beforeHashes) return true;
    const current = this.computeIntegrityHashes();
    if (typeof beforeHashes.archiveSha256 === 'string' && current.archiveSha256 !== beforeHashes.archiveSha256) {
      throw new Error('RESEARCH_WRITE_VIOLATION: experiences.jsonl checksum changed during research session');
    }
    if (typeof beforeHashes.stateSha256 === 'string' && current.stateSha256 !== beforeHashes.stateSha256) {
      throw new Error('RESEARCH_WRITE_VIOLATION: subject-state.json checksum changed during research session');
    }
    return true;
  }

  refreshSnapshot() {
    this.index.ensureIndex();
    const stArchive = fs.existsSync(this.archivePath) ? fs.statSync(this.archivePath) : null;
    const stState = fs.existsSync(this.statePath) ? fs.statSync(this.statePath) : null;

    this.snapshot = {
      snapshotTimestamp: Date.now(),
      archiveSize: stArchive ? stArchive.size : 0,
      archiveMtime: stArchive ? stArchive.mtimeMs : 0,
      stateVersion: stState ? stState.mtimeMs : 0,
      state: this.query.getSubjectState(),
      hashes: this.computeIntegrityHashes()
    };
    return this.snapshot;
  }

  getSnapshot() {
    if (!this.snapshot) {
      return this.refreshSnapshot();
    }
    return this.snapshot;
  }

  // ---------------------------------------------------------------------------
  // 异步 Replay 实验室任务 (P1-04)
  // ---------------------------------------------------------------------------
  startReplayTask(options = {}) {
    let runningCount = 0;
    for (const t of this.activeTasks.values()) {
      if (t && t.status === 'running') runningCount++;
    }
    if (runningCount >= this.maxConcurrentReplays) {
      return { ok: false, error: 'REPLAY_CONCURRENCY_LIMIT', limit: this.maxConcurrentReplays };
    }
    const taskId = 'replay-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const task = {
      taskId,
      status: 'running',
      stage: 'loading',
      currentWindow: 0,
      totalWindows: 0,
      percent: 0,
      cancelled: false,
      result: null,
      error: null,
      options
    };
    this.activeTasks.set(taskId, task);

    // 异步排期执行，不阻塞主调用；结束后必然触发 retention cleanup（SEC-04）
    setImmediate(async () => {
      try {
        await this._executeReplayTask(task);
      } finally {
        this._scheduleReplayCleanup();
      }
    });

    return { taskId, status: 'running' };
  }

  getReplayTaskStatus(taskId) {
    const task = this.activeTasks.get(taskId);
    if (!task) {
      const retained = this.completedTaskMetadata.get(taskId);
      return retained ? { ...retained } : null;
    }
    return {
      taskId: task.taskId,
      status: task.status,
      stage: task.stage,
      currentWindow: task.currentWindow,
      totalWindows: task.totalWindows,
      percent: task.percent,
      cancelled: task.cancelled,
      result: task.result,
      error: task.error,
      completedAt: task.completedAt || null
    };
  }

  cleanupReplayTasks(options = {}) {
    const now = typeof options === 'number' ? options : (options.now || Date.now());
    const retentionMs = typeof options === 'object' && Number.isFinite(options.retentionMs)
      ? Math.max(0, options.retentionMs) : this.taskRetentionMs;
    let removed = 0;
    for (const [taskId, task] of this.activeTasks) {
      if (!['completed', 'cancelled', 'failed'].includes(task.status)) continue;
      const terminalAt = task.completedAt || task.finishedAt || now;
      if (now - terminalAt < retentionMs) continue;
      this.completedTaskMetadata.set(taskId, {
        taskId: task.taskId,
        status: task.status,
        stage: task.stage,
        currentWindow: task.currentWindow,
        totalWindows: task.totalWindows,
        percent: task.percent,
        cancelled: task.cancelled,
        error: task.error,
        completedAt: terminalAt,
        // SEC-04: 到期释放大型 result（windowStates/trajectory/stateChanges/result 不在 metadata 滞留）
        resultReleased: true
      });
      while (this.completedTaskMetadata.size > this.maxCompletedMetadata) {
        const oldestKey = this.completedTaskMetadata.keys().next().value;
        if (oldestKey === undefined) break;
        this.completedTaskMetadata.delete(oldestKey);
      }
      this.activeTasks.delete(taskId);
      removed++;
    }
    return removed;
  }

  cancelReplayTask(taskId) {
    const task = this.activeTasks.get(taskId);
    if (!task) return false;
    if (task.status === 'running') {
      task.cancelled = true;
      task.status = 'cancelled';
      task.stage = 'cancelled';
      task.completedAt = Date.now();
      this._scheduleReplayCleanup();
      return true;
    }
    return false;
  }

  /**
   * SEC-04: retention 到期自动 cleanup —— 单一合流 timer；触发后若仍有未到期的
   * terminal task 则继续排期，多 task 并行互不破坏；不触碰 running task。
   */
  _scheduleReplayCleanup() {
    if (this._cleanupTimer) return;
    const delay = Math.max(0, this.taskRetentionMs);
    this._cleanupTimer = setTimeout(() => {
      this._cleanupTimer = null;
      this.cleanupReplayTasks();
      for (const t of this.activeTasks.values()) {
        if (['completed', 'cancelled', 'failed'].includes(t.status)) {
          this._scheduleReplayCleanup();
          break;
        }
      }
    }, delay);
    if (this._cleanupTimer && typeof this._cleanupTimer.unref === 'function') {
      this._cleanupTimer.unref(); // 不拖住进程退出（测试/CLI 场景）
    }
  }

  /**
   * 异步 Replay 执行核心：支持分步轮询、分块协作让出与 Fail-Stop 确定性熔断 (P1-01 & P1-04)
   */
  async _executeReplayTask(task) {
    if (task.cancelled) return;

    task.stage = 'loading';
    task.percent = 5;

    if (!fs.existsSync(this.archivePath)) {
      task.status = 'completed';
      task.stage = 'completed';
      task.percent = 100;
      task.result = {
        replayStatus: 'invalid',
        integrity: 'uncertified',
        reason: 'ARCHIVE_NOT_FOUND',
        windowStates: [],
        trajectory: [],
        stateChanges: [],
        finalState: { ...DEFAULT_TRAITS }
      };
      task.completedAt = Date.now();
      return;
    }

    try {
      const content = fs.readFileSync(this.archivePath, 'utf8');
      const lines = content.split('\n');

      task.stage = 'indexing';
      task.percent = 15;

      // 提取行与结构（单次 JSON.parse，供窗口统计与后续 replay 循环复用）
      const lineEntries = [];
      for (let i = 0; i < lines.length; i++) {
        const raw = lines[i].trim();
        if (!raw) continue;
        let parsed = null;
        let parseError = null;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          parseError = err;
        }
        lineEntries.push({ lineNum: i + 1, text: raw, parsed, parseError });
      }

      // P1-5: 统计唯一逻辑窗口数，严格排除非状态审计/诊断记录，绝非原始 JSONL 行数
      const logicalWindows = new Set();
      for (const entry of lineEntries) {
        if (entry.parseError || !entry.parsed) {
          // 语法损坏在下文 replay 循环中按 Fail-Stop 规则触发熔断
          continue;
        }
        const parsed = entry.parsed;
        const recType = parsed.recordType || parsed.type || (parsed.payload && parsed.payload.type) || '';
        if (NON_STATE_RECORD_TYPES.has(recType)) {
          continue;
        }
        const wNo = (typeof parsed.windowNo === 'number' && !isNaN(parsed.windowNo))
          ? parsed.windowNo
          : ((parsed.payload && typeof parsed.payload.windowNo === 'number' && !isNaN(parsed.payload.windowNo))
            ? parsed.payload.windowNo
            : (typeof parsed.window === 'number' && !isNaN(parsed.window) ? parsed.window : null));
        if (wNo !== null) {
          logicalWindows.add(wNo);
        } else {
          logicalWindows.add('unresolved');
        }
      }

      task.totalWindows = logicalWindows.size;
      task.stage = 'replaying';

      const initialTraits = task.options.initialTraits || { ...DEFAULT_TRAITS };
      const currentValues = { ...initialTraits };
      const defaultStepWeight = task.options.stepWeight ?? 20;
      const defaultMaxDelta = task.options.maxDeltaPerWindow ?? 50;

      const windowStates = [];
      const allStateChanges = [];
      const acceptedEvidenceIds = new Set();
      const acceptedEvidenceFingerprints = new Set();

      let lastValidRecord = 0;
      let corruptDetected = false;
      let hasLegacyAdapter = false;
      let failureInfo = null;

      for (let i = 0; i < lineEntries.length; i++) {
        if (task.cancelled) {
          task.status = 'cancelled';
          task.stage = 'cancelled';
          task.completedAt = Date.now();
          return;
        }

        const entry = lineEntries[i];
        // P1-04 Fail-Stop: 若遇到损坏行，立即停止，冻结在最后有效记录，绝不跳过计算后续行
        if (entry.parseError || !entry.parsed) {
          corruptDetected = true;
          failureInfo = {
            line: entry.lineNum,
            reason: 'MALFORMED_JSON',
            error: entry.parseError ? entry.parseError.message : 'Empty parsed record',
            snippet: entry.text.slice(0, 100)
          };
          console.warn(`[ResearchService] Fail-Stop 触发：第 ${entry.lineNum} 行 JSON 损坏，立即中止推演`);
          break;
        }
        const parsed = entry.parsed;

        const normalized = normalizeArchiveRecord(parsed);
        if (!normalized || typeof normalized !== 'object') {
          corruptDetected = true;
          failureInfo = {
            line: entry.lineNum,
            reason: 'INVALID_RECORD_STRUCTURE',
            snippet: entry.text.slice(0, 100)
          };
          break;
        }

        // P0-03 & P0-04: 执行严格 Archive Schema 强校验，未知或非法结构直接熔断
        /* 🔴 2026-12-01 审计 A6（P1）：Replay 未放行 legacy，历史归档必触发 Fail-Stop。
         *
         * ## 原来的 bug（已复现）
         *   这里调 `validateArchiveRecord(normalized)` 不传 `{ allowLegacy: true }`，
         *   而 v0.9.3 / v0.9.4 时期的旧记录没有 schemaVersion
         *   ⇒ 恒报 `MISSING_OR_INVALID_SCHEMA_VERSION` ⇒ Fail-Stop 熔断，
         *   下面第 393 行那个 `isLegacyAdaptedRecord` 分支**永远走不到**（死代码）。
         *   后果：任何含早期记录的归档都 replay 不出来 —— 而早期记录恰恰是最不该被丢的那批。
         *
         * ## 为什么判据要和 ArchiveIntegrityService.checkRecords 逐字对齐
         *   同一个 `validateArchiveRecord` 在两个入口用了两套判据，就等于同一个归档
         *   "体检合格、回放不合格"。这里直接复用 checkRecords 的两段式：
         *     `isLegacyAdaptedRecord(...) && legacyStatus !== 'LEGACY_UNKNOWN'`
         *   —— LEGACY_UNKNOWN 是"看得出像旧记录但认不出是哪个版本"，
         *     **不能**凭这个就放行（那是拿"不认识"当"合法"）。
         */
        const legacyAdapted = isLegacyAdaptedRecord(normalized);
        const allowLegacy = legacyAdapted && normalized.legacyStatus !== 'LEGACY_UNKNOWN';
        const vResult = validateArchiveRecord(normalized, allowLegacy ? { allowLegacy: true } : undefined);
        if (!vResult.valid) {
          corruptDetected = true;
          failureInfo = {
            line: entry.lineNum,
            reason: vResult.reason,
            snippet: entry.text.slice(0, 100)
          };
          console.warn(`[ResearchService] Fail-Stop 触发：第 ${entry.lineNum} 行记录 Schema 校验失败 (${vResult.reason})，立即中止推演`);
          break;
        }

        // v0.9.9 P1-1: legacy 判据收敛到 isLegacyAdaptedRecord 单一出处，
        // 裸 sourceSchema 不再构成逃逸口（原内联判据会放行它）。
        if (isLegacyAdaptedRecord(normalized)) {
          hasLegacyAdapter = true;
        }

        const payload = normalized.payload || normalized;
        const recType = normalized.recordType || normalized.type || (payload && payload.type) || '';
        if (NON_STATE_RECORD_TYPES.has(recType)) {
          lastValidRecord = entry.lineNum;
          continue;
        }

        const wNo = (typeof normalized.windowNo === 'number' && !isNaN(normalized.windowNo))
          ? normalized.windowNo
          : ((payload && typeof payload.windowNo === 'number' && !isNaN(payload.windowNo)) ? payload.windowNo : null);

        // 窗口与时间过滤
        if (task.options.untilWindow && wNo !== null && wNo > task.options.untilWindow) {
          break;
        }
        if (task.options.windowRange) {
          const [fromW, toW] = task.options.windowRange;
          if (wNo !== null && wNo < fromW) continue;
          if (wNo !== null && wNo > toW) break;
        }

        // 提取证据与 Reducer 参数
        const evidence = Array.isArray(payload.verifiedEvidence)
          ? payload.verifiedEvidence
          : (Array.isArray(normalized.verifiedEvidence) ? normalized.verifiedEvidence : []);

        let stepWeight = defaultStepWeight;
        let maxDelta = defaultMaxDelta;
        const histChanges = Array.isArray(payload.stateChanges) ? payload.stateChanges : [];
        if (histChanges.length && histChanges[0].reducer && typeof histChanges[0].reducer.stepWeight === 'number') {
          stepWeight = histChanges[0].reducer.stepWeight;
          maxDelta = histChanges[0].reducer.maxDelta ?? defaultMaxDelta;
        }

        const rawDeltas = {};
        const traitEvMap = {};

        for (const ev of evidence) {
          if (!ev || !ev.trait || !ALLOWED_TRAITS.has(ev.trait)) continue;
          const msgId = String(ev.messageId || '').trim();
          const normQuote = String(ev.quote || '').trim().toLowerCase().replace(/\s+/g, ' ');
          const dir = Math.max(-1, Math.min(1, Number(ev.direction || 0)));
          const fp = ev.fingerprint || (msgId && normQuote ? `${msgId}:${normQuote}:${ev.trait}:${dir}` : null);

          if (ev.evidenceId && acceptedEvidenceIds.has(ev.evidenceId)) continue;
          if (fp && acceptedEvidenceFingerprints.has(fp)) continue;
          if (ev.evidenceId) acceptedEvidenceIds.add(ev.evidenceId);
          if (fp) acceptedEvidenceFingerprints.add(fp);

          if (!rawDeltas[ev.trait]) {
            rawDeltas[ev.trait] = 0;
            traitEvMap[ev.trait] = [];
          }
          rawDeltas[ev.trait] += dir * (ev.strength || 0) * stepWeight;
          if (ev.evidenceId) traitEvMap[ev.trait].push(ev.evidenceId);
        }

        const deltas = {};
        for (const [trait, sum] of Object.entries(rawDeltas)) {
          const clamped = Math.max(-maxDelta, Math.min(maxDelta, symmetricRound(sum)));
          if (clamped !== 0) {
            deltas[trait] = clamped;
            const curr = currentValues[trait] ?? 0;
            const next = Math.max(-999, Math.min(999, curr + clamped));
            currentValues[trait] = next;

            allStateChanges.push({
              stateChangeId: `sc-replay-${wNo ?? 'unresolved'}-${trait}`,
              windowNo: wNo,
              trait,
              previousValue: curr,
              delta: clamped,
              newValue: next,
              evidenceIds: traitEvMap[trait] || [],
              reducer: { stepWeight, maxDelta }
            });
          }
        }

        windowStates.push({
          windowNo: wNo,
          deltas,
          values: { ...currentValues },
          evidenceCount: evidence.length,
          timestamp: (typeof normalized.timestamp === 'number' && !isNaN(normalized.timestamp)) ? normalized.timestamp : null
        });

        lastValidRecord = entry.lineNum;
        task.currentWindow = wNo;
        task.percent = Math.min(95, Math.round(15 + ((i + 1) / lineEntries.length) * 80));

        // P1-01: 分块异步协作让出事件循环，避免阻塞 Electron 主线程与 UI
        if ((i + 1) % REPLAY_CHUNK_SIZE === 0 && i + 1 < lineEntries.length) {
          await new Promise(resolve => setImmediate(resolve));
          if (task.cancelled) {
            task.status = 'cancelled';
            task.stage = 'cancelled';
            task.completedAt = Date.now();
            return;
          }
        }
      }

      task.stage = 'verifying';
      task.percent = 98;

      const archiveReport = ArchiveIntegrityService.checkArchive(this.archivePath);
      let replayStatus = archiveReport.replayStatus || 'unknown';
      let integrity = archiveReport.integrity || 'unknown';

      if (corruptDetected) {
        replayStatus = 'partial';
        integrity = 'uncertified';
      } else if (hasLegacyAdapter || archiveReport.hasLegacyAdapter) {
        replayStatus = 'complete';
        integrity = 'uncertified';
      } else if (windowStates.length === 0 && archiveReport.integrity === 'certified' && archiveReport.totalLines === 0) {
        replayStatus = 'complete';
        integrity = 'certified';
      }

      task.result = {
        replayStatus,
        integrity,
        lastValidRecord,
        failure: failureInfo,
        initialState: { ...initialTraits },
        finalState: { ...currentValues },
        finalValues: { ...currentValues },
        windowStates,
        trajectory: windowStates,
        stateChanges: allStateChanges,
        acceptedEvidenceCount: acceptedEvidenceIds.size
      };

      task.stage = 'completed';
      task.status = 'completed';
      task.percent = 100;
      task.completedAt = Date.now();
    } catch (e) {
      console.error('[ResearchService] Replay 异常:', e.message);
      task.status = 'failed';
      task.stage = 'failed';
      task.error = e.message;
      task.completedAt = Date.now();
    }
  }

  // ---------------------------------------------------------------------------
  // 导出接口包装
  // ---------------------------------------------------------------------------
  exportData(options = {}) {
    const { type = 'full', format = 'json', targetDir = null } = options;
    const ext = format === 'csv' ? 'csv' : 'json';

    if (type === 'trajectory') {
      const items = this.query.getStateTrajectory(options);
      const content = exportStateTrajectory(items, format);
      if (targetDir !== null && targetDir !== undefined) {
        const filePath = writeExportFileToDir(targetDir, `life-export-trajectory.${ext}`, content);
        return { saved: true, filePath, format: ext, content };
      }
      return content;
    }
    if (type === 'state_changes') {
      const res = this.query.getStateChanges({ limit: 10000 });
      const items = Array.isArray(res && res.items) ? res.items : [];
      const totalCount = (res && typeof res.total === 'number' && !Number.isNaN(res.total)) ? res.total : items.length;
      const exportedCount = items.length;
      const truncated = totalCount > exportedCount;
      const content = exportStateChanges(items, format);
      if (targetDir !== null && targetDir !== undefined) {
        const filePath = writeExportFileToDir(targetDir, `life-export-state_changes.${ext}`, content);
        return { saved: true, filePath, format: ext, content, truncated, totalCount, exportedCount };
      }
      return content;
    }
    if (type === 'evidence') {
      const res = this.query.getEvidence({ limit: 10000 });
      const items = Array.isArray(res && res.items) ? res.items : [];
      const totalCount = (res && typeof res.total === 'number' && !Number.isNaN(res.total)) ? res.total : items.length;
      const exportedCount = items.length;
      const truncated = totalCount > exportedCount;
      const content = exportEvidence(items, format);
      if (targetDir !== null && targetDir !== undefined) {
        const filePath = writeExportFileToDir(targetDir, `life-export-evidence.${ext}`, content);
        return { saved: true, filePath, format: ext, content, truncated, totalCount, exportedCount };
      }
      return content;
    }
    // Full bundle
    return exportFullResearchBundle(this.query, { targetDir });
  }
}

module.exports = { ResearchService };
