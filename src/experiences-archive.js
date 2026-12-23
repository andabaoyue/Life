const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./atomic');
const { wrapArchiveRecord, normalizeArchiveRecord } = require('./experience-schema');
const { validateArchiveRecord, computeCanonicalRecordHash, isLegacyAdaptedRecord, findModernChainFieldDefects } = require('./archive-integrity');

/**
 * Append-Only 原始实验底座：experiences.jsonl (v0.9.7.1)
 * 
 * 核心哲学与工程原则：
 * 1. 只追加，永不静默修改，永不覆盖。
 * 2. 永不因 Token 超限或条目上限（maxEntries）被裁剪或删除。
 * 3. 完整保存 5x20 分段经历、Window Synthesis、用户给予、初澜经历与 Provenance 证据。
 * 4. 严谨因果链：每一条记录具备单调递增 archiveSeq 与 SHA-256 防篡改哈希链（prevHash -> recordHash）。
 * 5. 严格持久化：每次 append 同步执行 fsync，保障落盘语义。
 * 6. 并发边界：本类是单写者 API，不提供跨进程 file lock；正式调用方必须在
 *    Electron single-instance/单 writer 生命周期内串行调用 append。
 */
class ExperiencesArchive {
  constructor(userDataDir, opts = {}) {
    this.dir = userDataDir;
    this.path = path.join(userDataDir, 'experiences.jsonl');
    this.opts = opts;
    this._appendCache = null;
    this._countCache = null;
  }

  _statStamp(filePath) {
    try {
      const st = fs.statSync(filePath);
      return { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs || 0, ino: st.ino || 0 };
    } catch {
      return null;
    }
  }

  _stampsMatch(a, b) {
    if (a === null && b === null) return true;
    if (!a || !b) return false;
    return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino;
  }

  _readAnchorRaw() {
    const anchorPath = this.path + '.anchor.json';
    try {
      return fs.readFileSync(anchorPath, 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') return null;
      return undefined;
    }
  }

  _verifyCachedTailBytes(cache) {
    if (!cache || !cache.lastLineBuf || !cache.archiveStat) return false;
    const tailLen = cache.lastLineBuf.length;
    if (tailLen === 0) return cache.archiveStat.size === 0;
    if (cache.archiveStat.size < tailLen) return false;
    let fd = null;
    try {
      fd = fs.openSync(this.path, 'r');
      const buf = Buffer.alloc(tailLen);
      const n = fs.readSync(fd, buf, 0, tailLen, cache.archiveStat.size - tailLen);
      return n === tailLen && Buffer.compare(buf, cache.lastLineBuf) === 0;
    } catch {
      return false;
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
      }
    }
  }

  _invalidateCaches() {
    this._appendCache = null;
    this._countCache = null;
  }

  /** 校验整个物理链尾；坏尾不能被跳过后继续追加。 */
  _getValidatedAppendState() {
    const archiveStat = this._statStamp(this.path);
    const anchorStat = this._statStamp(this.path + '.anchor.json');
    const anchorRaw = this._readAnchorRaw();
    if (this._appendCache
        && anchorRaw !== undefined
        && this._stampsMatch(this._appendCache.archiveStat, archiveStat)
        && this._stampsMatch(this._appendCache.anchorStat, anchorStat)
        && this._appendCache.anchorRaw === anchorRaw
        && this._verifyCachedTailBytes(this._appendCache)) {
      return {
        valid: true,
        last: this._appendCache.last,
        legacyPrefix: this._appendCache.legacyPrefix,
        legacyPrefixCount: this._appendCache.legacyPrefixCount,
      };
    }
    this._appendCache = null;

    const { records, diagnostics } = this.readAllWithDiagnostics();
    /* 🔴 2026-12-01 审计 A5（P1）：读盘瞬态失败被当成"空归档"，fail-open 续写会覆写链外锚点。
     *
     * ## 原来的 bug（已复现）
     *   `readAllWithDiagnostics` 的 catch 分支返回 `{ records: [], skippedCount: 0 }`——
     *   与"文件存在但一条记录都没有"**形状完全相同**。而下面只查 `skippedCount > 0`：
     *   EBUSY / EACCES / EMFILE 时 skippedCount 恰好是 0 ⇒ 走到 `return { valid: true, last: null }`
     *   （第 116 行的 legacy 分支在 records.length === 0 时不会进，于是落到"纯现代链"路径、
     *   `previous` 为 null、最终 `{ valid: true, last: null }`）。
     *   若随后 openSync('a') 成功，就会向**已有文件**末尾追加 archiveSeq: 1 / prevHash: 'GENESIS'，
     *   并覆写 `.anchor.json` —— 整条哈希链从此不可验证。
     *
     * ## 判据
     *   "读不出来"和"读出来是空的"是两件事，必须用不同的字段表达。
     *   所以在 diagnostics 里加 readError（只有 catch 分支写），这里**优先**拦截它：
     *   宁可不追加（本轮放弃），也不能在看不见已有什么的情况下往后面写。
     */
    if (diagnostics.readError) {
      return { valid: false, reason: 'ARCHIVE_READ_FAILED' };
    }
    if (diagnostics.skippedCount > 0) {
      return { valid: false, reason: 'ARCHIVE_TAIL_SYNTAX_CORRUPTED' };
    }
    const hasSequenced = records.some(r => r && (r.archiveSeq !== undefined || r.recordHash !== undefined));
    if (!hasSequenced && records.length > 0) {
      // 旧版本可能只有 recordType/payload，没有链字段。保留其可读性，
      // 但新链从 1 开始，后续一旦进入现代链则不允许再混写旧尾部。
      for (const record of records) {
        const normalized = normalizeArchiveRecord(record) || record;
        // P0-01: 只有明确 Legacy 适配记录才允许缺链字段；
        // 现代记录缺链字段 → fail closed，不续写、不静默补全。
        if (!isLegacyAdaptedRecord(normalized) && findModernChainFieldDefects(normalized).length > 0) {
          return { valid: false, reason: 'ARCHIVE_MODERN_RECORD_MISSING_CHAIN_FIELDS' };
        }
        const validation = validateArchiveRecord(normalized, { allowLegacy: true });
        if (!validation.valid) return { valid: false, reason: `ARCHIVE_LEGACY_PREFIX_INVALID:${validation.reason}` };
      }
      return { valid: true, last: null, legacyPrefix: true, legacyPrefixCount: records.length };
    }
    // P0-01: 现代记录缺链字段（无论是否混排）→ fail closed
    for (const record of records) {
      const normalized = normalizeArchiveRecord(record) || record;
      if (!isLegacyAdaptedRecord(normalized) && findModernChainFieldDefects(normalized).length > 0) {
        return { valid: false, reason: 'ARCHIVE_MODERN_RECORD_MISSING_CHAIN_FIELDS' };
      }
    }

    // P1-1 (S6): 首次进入现代链时建立显式迁移边界，封存 legacy 前段，
    // 此后只验证迁移锚点与后续现代链。保留原记录（只追加），严格守住防伪造防线。
    const firstModernIdx = records.findIndex(r => r && (r.archiveSeq !== undefined || r.recordHash !== undefined));
    if (firstModernIdx > 0) {
      // 1. 验证封存的 legacy 前缀段：必须全部为合法 legacy 适配记录
      for (let i = 0; i < firstModernIdx; i++) {
        const norm = normalizeArchiveRecord(records[i]) || records[i];
        if (!isLegacyAdaptedRecord(norm)) {
          return { valid: false, reason: 'ARCHIVE_MODERN_RECORD_MISSING_CHAIN_FIELDS' };
        }
        const validation = validateArchiveRecord(norm, { allowLegacy: true });
        if (!validation.valid) return { valid: false, reason: `ARCHIVE_LEGACY_PREFIX_INVALID:${validation.reason}` };
      }
      // 2. 迁移锚点检验：anchor 已存在说明归档此前已进入现代链，若有 legacy 前缀则必须具备合法 legacyMigration 记录且数量严格对齐；
      //    无迁移记录说明前缀系后天非法注入（R-S6 防线回退修复）。
      const anchorState = this._readTailAnchor();
      if (anchorState.present && !anchorState.corrupt) {
        const mig = anchorState.anchor && anchorState.anchor.legacyMigration;
        if (!mig || mig.legacyPrefixCount !== firstModernIdx) {
          return { valid: false, reason: 'ARCHIVE_ANCHOR_MISMATCH' };
        }
      }
    }

    // 现代链段（若是纯现代链则为全部 records；若有 legacy 前缀则为从 firstModernIdx 开始的切片）
    const chainedRecords = firstModernIdx > 0 ? records.slice(firstModernIdx) : records;
    if (chainedRecords.some(r => r.archiveSeq === undefined || r.recordHash === undefined || isLegacyAdaptedRecord(r))) {
      return { valid: false, reason: 'ARCHIVE_TAIL_MIXED_LEGACY_AND_CHAINED' };
    }

    let previous = null;
    for (const record of chainedRecords) {
      const validation = validateArchiveRecord(record, { allowLegacy: true });
      if (!validation.valid) {
        return { valid: false, reason: `ARCHIVE_TAIL_SCHEMA_INVALID:${validation.reason}` };
      }
      if (!Number.isFinite(record.archiveSeq) || !Number.isInteger(record.archiveSeq) || record.archiveSeq < 1) {
        return { valid: false, reason: 'ARCHIVE_TAIL_SEQUENCE_INVALID' };
      }
      if (typeof record.recordHash !== 'string' || !record.recordHash) {
        return { valid: false, reason: 'ARCHIVE_TAIL_HASH_MISSING' };
      }
      if (record.recordHash !== computeCanonicalRecordHash(record)) {
        return { valid: false, reason: 'ARCHIVE_TAIL_HASH_MISMATCH' };
      }
      const expectedSeq = previous ? previous.archiveSeq + 1 : 1;
      const expectedPrevHash = previous ? previous.recordHash : 'GENESIS';
      if (record.archiveSeq !== expectedSeq) {
        return { valid: false, reason: 'ARCHIVE_TAIL_SEQUENCE_BROKEN' };
      }
      if (record.prevHash !== expectedPrevHash) {
        return { valid: false, reason: 'ARCHIVE_TAIL_PREV_HASH_BROKEN' };
      }
      previous = record;
    }
    // P0-02: Tail Anchor 校验——现代链尾必须与链外锚点一致，否则 fail-closed 不续写
    if (previous) {
      const anchorState = this._readTailAnchor();
      if (!anchorState.present) return { valid: false, reason: 'ARCHIVE_ANCHOR_MISSING' };
      if (anchorState.corrupt) return { valid: false, reason: 'ARCHIVE_ANCHOR_CORRUPTED' };
      const a = anchorState.anchor;
      if (!a || a.archiveSeq !== previous.archiveSeq || a.recordHash !== previous.recordHash || a.recordId !== previous.recordId) {
        return { valid: false, reason: 'ARCHIVE_ANCHOR_MISMATCH' };
      }

      // v0.9.7.1 P0-02: 若存在 Genesis Anchor，头部也必须与原始首记录一致。
      // 缺失旧版 Genesis Anchor 时允许继续追加，但该归档保持 UNCERTIFIED，
      // 绝不把当前首记录重新声明成“原始首记录”。
      const firstSequenced = chainedRecords.find(r => Number.isInteger(r.archiveSeq) && r.archiveSeq >= 1);
      if (a.genesis && firstSequenced &&
          (a.genesis.archiveSeq !== firstSequenced.archiveSeq ||
           a.genesis.recordId !== firstSequenced.recordId ||
           a.genesis.recordHash !== firstSequenced.recordHash)) {
        return { valid: false, reason: 'ARCHIVE_GENESIS_ANCHOR_MISMATCH' };
      }
    } else {
      /* 🔴 2026-12-01 审计 A5（P1）：归档为空（或只剩 legacy 前缀）却留着 `.anchor.json` ⇒ 必须 fail-closed。
       *
       * ## 原来的 bug（已复现）
       *   上面整段锚点校验都在 `if (previous)` 里。当 experiences.jsonl 被清空
       *   （真实场景：用户手工删了、或磁盘写满后写了一半被截断）而 `.anchor.json` 还在时，
       *   `previous` 为 null ⇒ 这里一个分支都不走 ⇒ 返回 `{ valid: true, last: null }`。
       *   随后追加第一条记录会写出 `archiveSeq: 1, prevHash: 'GENESIS'`，
       *   并把**还带着上一代 genesis 的**锚点覆写成新链 —— 旧链的认证信息被静默丢弃。
       *
       * ## 两种损坏要分开报，否则排障会走错方向
       *   · 锚点本身读不出来（JSON 坏了）→ ARCHIVE_ANCHOR_CORRUPTED：文件被外部写坏；
       *   · 锚点完好但记录没了         → ARCHIVE_ANCHOR_WITHOUT_RECORDS：记录被删除/截断，
       *     这是"数据丢失"而不是"锚点损坏"，处置完全不同（前者查锚点，后者查记录）。
       */
      const anchorState = this._readTailAnchor();
      if (anchorState.present) {
        if (anchorState.corrupt) return { valid: false, reason: 'ARCHIVE_ANCHOR_CORRUPTED' };
        return { valid: false, reason: 'ARCHIVE_ANCHOR_WITHOUT_RECORDS' };
      }
    }
    const resState = { valid: true, last: previous, legacyPrefix: firstModernIdx > 0, legacyPrefixCount: firstModernIdx };
    if (previous) {
      let lastLineBuf = null;
      try {
        if (archiveStat && archiveStat.size > 0) {
          const content = fs.readFileSync(this.path, 'utf8');
          const trimmed = content.trimEnd();
          const lastNl = trimmed.lastIndexOf('\n');
          const tailStr = lastNl >= 0 ? content.slice(lastNl + 1) : content;
          lastLineBuf = Buffer.from(tailStr, 'utf8');
        }
      } catch {
        lastLineBuf = null;
      }
      if (lastLineBuf) {
        this._appendCache = {
          archiveStat,
          anchorStat,
          /* 🔴 2026-12-01 审计 A5 关联 P3：漏填 anchorRaw ⇒ 上面第 87 行的
           *   `this._appendCache.anchorRaw === anchorRaw` 永远拿 undefined 比真实 anchorRaw，
           *   缓存**一次都不会命中**（每次 append 都要全量读盘 + 全链重算哈希）。
           *   这是纯性能缺陷、不影响正确性，但它让缓存层形同虚设 —— 若不填这一行，
           *   下面 lastLineBuf 的尾巴字节校验也就白做了。 */
          anchorRaw,
          last: previous,
          legacyPrefix: resState.legacyPrefix,
          legacyPrefixCount: resState.legacyPrefixCount,
          lastLineBuf,
        };
      }
    }
    return resState;
  }

  /** P0-02: 读取链外尾部锚点 (experiences.jsonl.anchor.json) */
  _readTailAnchor() {
    const anchorPath = this.path + '.anchor.json';
    if (!fs.existsSync(anchorPath)) return { present: false, anchor: null, corrupt: false };
    try {
      return { present: true, anchor: JSON.parse(fs.readFileSync(anchorPath, 'utf8')), corrupt: false };
    } catch {
      return { present: true, anchor: null, corrupt: true };
    }
  }

  /**
   * P0-02: 更新链外尾部锚点（先写临时文件并 fsync，再原子 rename）。
   * v0.9.7.1：同一锚点首次创建时同时固定 Genesis；后续更新只移动 Tail。
   * anchor 不参与 record hash chain，避免循环依赖。
   */
  _updateTailAnchor(entry, opts = {}) {
    const anchorPath = this.path + '.anchor.json';
    let existing = null;
    if (fs.existsSync(anchorPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(anchorPath, 'utf8'));
        if (parsed && typeof parsed === 'object') existing = parsed;
      } catch {}
    }

    const anchor = {
      ...(existing || {}),
      schemaVersion: 1,
      archiveSeq: entry.archiveSeq,
      recordId: entry.recordId,
      recordHash: entry.recordHash,
      updatedAt: Date.now()
    };

    // 只有真正从 archiveSeq=1 开始建立链时才写 Genesis Anchor。
    // 对已有旧归档，绝不把当前“看见的第一条”重新伪装成原始 Genesis。
    if (!anchor.genesis && entry.archiveSeq === 1) {
      anchor.genesis = {
        schemaVersion: 1,
        archiveSeq: entry.archiveSeq,
        recordId: entry.recordId,
        recordHash: entry.recordHash,
        recordedAt: Date.now()
      };
    }

    // P1-1 (S6): 方案①显式迁移锚点——若存在 legacy 前缀，首条现代记录创建时写入显式迁移边界
    const prefixCount = Number.isInteger(opts.legacyPrefixCount) && opts.legacyPrefixCount > 0
      ? opts.legacyPrefixCount
      : (existing && existing.legacyMigration ? existing.legacyMigration.legacyPrefixCount : 0);
    if (!anchor.legacyMigration && prefixCount > 0) {
      anchor.legacyMigration = {
        schemaVersion: 1,
        legacyPrefixCount: prefixCount,
        migratedAt: Date.now(),
        genesisRecordId: (anchor.genesis && anchor.genesis.recordId) || entry.recordId,
        genesisRecordHash: (anchor.genesis && anchor.genesis.recordHash) || entry.recordHash
      };
    }

    try {
      writeJsonAtomic(anchorPath, anchor);
      return true;
    } catch (e) {
      console.error('[ExperiencesArchive] tail anchor 更新失败:', e.message);
      return false;
    }
  }

  getLastSequencedRecord() {
    const state = this._getValidatedAppendState();
    return state.valid ? (state.last || null) : null;
  }

  /**
   * 追加一条归档记录（JSON 行）。具备 fsync 持久化保障与因果哈希链。
   * 严格 Schema 与防篡改哈希写门禁（F-10 / User Constraint #3）：
   * 1. 显式传入 archiveSeq 若不等于预期序号直接拒绝；
   * 2. 显式传入 prevHash 若不等于上一条 recordHash 直接拒绝；
   * 3. 显式传入 recordHash 若与 Canonical 计算哈希不一致直接拒绝；
   * 4. 必须先通过 validateArchiveRecord() 校验，绝不向磁盘写入坏记录。
   */
  append(record, opts = {}) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return false;

    const appendState = (opts && opts._validatedState && opts._validatedState.valid)
      ? opts._validatedState
      : this._getValidatedAppendState();
    if (!appendState.valid) {
      this._invalidateCaches();
      console.error(`[ExperiencesArchive] append rejected: existing archive tail is not trustworthy (${appendState.reason})`);
      return false;
    }
    const last = appendState.last || null;
    const defaultSeq = last ? last.archiveSeq + 1 : 1;
    const defaultRecordId = `rec-${String(defaultSeq).padStart(6, '0')}`;
    const defaultPrevHash = last ? last.recordHash : 'GENESIS';

    // 1. 序列号守门：若调用方显式传入 archiveSeq，必须与根据已有链计算出的下一个合法序号完全一致
    if (record.archiveSeq !== undefined && record.archiveSeq !== null) {
      if (record.archiveSeq !== defaultSeq) {
        console.error(`[ExperiencesArchive] append rejected: invalid or forged archiveSeq (expected ${defaultSeq}, got ${record.archiveSeq})`);
        return false;
      }
    }

    // 2. 前驱哈希守门：若调用方显式传入 prevHash，必须与上一条记录的 recordHash 完全一致
    if (record.prevHash !== undefined && record.prevHash !== null) {
      if (record.prevHash !== defaultPrevHash) {
        console.error(`[ExperiencesArchive] append rejected: invalid or forged prevHash (expected ${defaultPrevHash}, got ${record.prevHash})`);
        return false;
      }
    }

    const entry = {
      ...record,
      schemaVersion: record.schemaVersion || 1,
      recordType: record.recordType || record.type || 'window_summary',
      recordId: record.recordId || defaultRecordId,
      archiveSeq: defaultSeq,
      timestamp: Number.isFinite(record.timestamp)
        ? record.timestamp
        : (Number.isFinite(record.createdAt) ? record.createdAt : Date.now()),
      windowNo: Number.isFinite(record.windowNo)
        ? record.windowNo
        : (record.windowNo === null ? null : (record.payload && Number.isFinite(record.payload.windowNo) ? record.payload.windowNo : null)),
      payload: (record.payload !== undefined && record.payload !== null && typeof record.payload === 'object' && !Array.isArray(record.payload))
        ? record.payload
        : (record.payload !== undefined ? record.payload : {}),
      prevHash: defaultPrevHash
    };

    if (!entry.createdAt) entry.createdAt = entry.timestamp;

    // 3. 当前记录哈希守门：若调用方显式传入 recordHash，必须与重新计算的 Canonical 哈希完全一致
    const computedHash = computeCanonicalRecordHash(entry);
    if (record.recordHash !== undefined && record.recordHash !== null) {
      if (record.recordHash !== computedHash) {
        console.error(`[ExperiencesArchive] append rejected: recordHash mismatch (expected ${computedHash}, got ${record.recordHash})`);
        return false;
      }
    }
    entry.recordHash = computedHash;

    // 4. Schema 强校验：必须在写盘前通过 validateArchiveRecord()，严禁“先写盘后报错”污染实验底座
    const validation = validateArchiveRecord(entry, { allowLegacy: true });
    if (!validation.valid) {
      console.error(`[ExperiencesArchive] append rejected: schema validation failed (${validation.reason})`);
      return false;
    }

    const line = JSON.stringify(entry) + '\n';
    try {
      if (!fs.existsSync(this.dir)) {
        fs.mkdirSync(this.dir, { recursive: true });
      }
      const fd = fs.openSync(this.path, 'a');
      try {
        fs.writeSync(fd, line, null, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      // P0-02: 归档写入成功后更新链外 Tail Anchor 并 fsync。
      // anchor 更新失败绝不伪装成完整成功：不反向覆盖 archive，
      // 由 checkArchive 判定 ANCHOR_STALE/UNCOMMITTED_TAIL 进入 UNCERTIFIED/recovery 状态。
      if (!this._updateTailAnchor(entry, { legacyPrefixCount: appendState.legacyPrefixCount || 0 })) {
        this._invalidateCaches();
        console.error('[ExperiencesArchive] append: archive 已落盘但 tail anchor 更新失败，进入 UNCERTIFIED/recovery 状态（绝不伪装成功）');
        return false;
      }
      const nextArchiveStat = this._statStamp(this.path);
      const nextAnchorStat = this._statStamp(this.path + '.anchor.json');
      const nextAnchorRaw = this._readAnchorRaw();
      if (nextArchiveStat && nextAnchorStat && nextAnchorRaw !== undefined) {
        this._appendCache = {
          archiveStat: nextArchiveStat,
          anchorStat: nextAnchorStat,
          anchorRaw: nextAnchorRaw,
          last: entry,
          legacyPrefix: appendState.legacyPrefix || false,
          legacyPrefixCount: appendState.legacyPrefixCount || 0,
          lastLineBuf: Buffer.from(line, 'utf8'),
        };
      } else {
        this._appendCache = null;
      }
      this._countCache = null;
      return true;
    } catch (e) {
      this._invalidateCaches();
      console.error('[ExperiencesArchive] append failed:', e.message);
      return false;
    }
  }

  /**
   * 追加标准封装记录 (v0.9.6 Canonical 规范)
   */
  appendRecord(recordType, windowNo, payload = {}, extra = {}) {
    const state = this._getValidatedAppendState();
    const last = state.valid ? (state.last || null) : null;
    const archiveSeq = typeof extra.archiveSeq === 'number' ? extra.archiveSeq : (last ? last.archiveSeq + 1 : 1);
    const recordId = extra.recordId || `rec-${String(archiveSeq).padStart(6, '0')}`;
    const prevHash = extra.prevHash || (last ? last.recordHash : 'GENESIS');

    const wrapped = wrapArchiveRecord(recordType, windowNo, payload, {
      archiveSeq,
      recordId,
      prevHash,
      timestamp: extra.timestamp
    });
    wrapped.recordHash = computeCanonicalRecordHash(wrapped);
    // 兼容根据 type 或 recordType 检索旧记录的用例
    if (recordType === 'window_summary' || recordType === 'window_archive') {
      wrapped.type = 'window_archive';
    }
    const written = this.append(wrapped, state.valid ? { _validatedState: state } : {});
    if (!written && recordType === 'recovery_event') {
      // 主链损坏时禁止续写；恢复事实仍需可审计，因此写入隔离侧车。
      return this.appendRecoveryAudit(wrapped);
    }
    return written;
  }

  appendRecoveryAudit(record) {
    const auditPath = this.path + '.recovery-audit.jsonl';
    try {
      if (!fs.existsSync(this.dir)) fs.mkdirSync(this.dir, { recursive: true });
      const fd = fs.openSync(auditPath, 'a');
      try { fs.writeSync(fd, JSON.stringify({ ...record, recoveryAudit: true }) + '\n', null, 'utf8'); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      this._countCache = null;
      return true;
    } catch (e) {
      console.error('[ExperiencesArchive] recovery audit sidecar write failed:', e.message);
      return false;
    }
  }

  /**
   * v0.9.9 P0-2（A 半）：主链锁死时的紧急溢写保全。
   *
   * 场景：experiences.jsonl 追加失败（坏尾 / 锚点失配 / 链断裂等）后主链进入
   * fail-closed、再也写不进去。而关窗会裁掉 memory.json 的 history 头部
   * （memory.js closeWindow 里的 splice），原始对话**只在归档这一份** ——
   * 此时若直接放行关窗，就是「无保全直接丢弃对话」，既违反 D-005，
   * 也违反「宁可少写一次，不可写坏一次」。
   *
   * 所以先把本窗口小结完整溢写到 recovery-audit sidecar（A），由调用方确认
   * 写入成功后才放行关窗（C）；溢写也失败就必须维持 fail-closed。
   *
   * 认识论位置：溢写记录刻意**不伪造**链字段（archiveSeq / prevHash / recordHash
   * 一概不编）。主链此刻不可信，编一个序号出来等于把「没进链」伪装成「进了链」。
   * 记录显式带 sidecar_spillover 与 errorReason，完整性服务据此判 uncertified ——
   * 这正是它该有的位置：数据保全住了，但绝不冒充已认证的经历。
   */
  spillWindowArchiveToSidecar(payload, errorReason) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    const record = {
      schemaVersion: 1,
      recordType: 'window_summary',
      recordId: `spill-w${Number(payload.windowNo) || 0}-${Date.now().toString(36)}`,
      timestamp: Date.now(),
      windowNo: Number.isFinite(payload.windowNo) ? payload.windowNo : null,
      payload,
      sidecar_spillover: true,
      errorReason: String(errorReason || 'ARCHIVE_APPEND_FAILED')
    };
    return this.appendRecoveryAudit(record);
  }

  /**
   * v0.9.7.1: 持久化 Archive 外的 provenance attestations。
   * 这不是第二套事实数据库，只保存写时 verifier 产生的 ID/hash 证明材料，
   * 用于在 State commit 失败/重启后仍能验证 Archive 中的引用来源。
   */
  updateProvenanceAttestations(messageAttestations = [], evidenceAttestations = []) {
    const provenancePath = this.path + '.provenance.json';
    const normalizeList = value => Array.isArray(value) ? value.filter(v => v && typeof v === 'object') : [];
    let existing = { schemaVersion: 1, messageAttestations: [], evidenceAttestations: [] };

    if (fs.existsSync(provenancePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(provenancePath, 'utf8'));
        if (parsed && typeof parsed === 'object') existing = parsed;
      } catch {
        return false;
      }
    }

    const mergeByKey = (oldList, newList, keyFn) => {
      const map = new Map();
      for (const item of normalizeList(oldList)) map.set(keyFn(item), item);
      for (const item of normalizeList(newList)) map.set(keyFn(item), item);
      return Array.from(map.values());
    };

    const next = {
      schemaVersion: 1,
      messageAttestations: mergeByKey(
        existing.messageAttestations,
        messageAttestations,
        a => [a.messageId, a.sourceContentHash, a.windowNo].join('|')
      ),
      evidenceAttestations: mergeByKey(
        existing.evidenceAttestations,
        evidenceAttestations,
        a => [a.evidenceId, a.fingerprint].join('|')
      ),
      updatedAt: Date.now()
    };

    try {
      if (!fs.existsSync(this.dir)) fs.mkdirSync(this.dir, { recursive: true });
      writeJsonAtomic(provenancePath, next);
      return true;
    } catch (e) {
      console.error('[ExperiencesArchive] provenance sidecar update failed:', e.message);
      return false;
    }
  }

  /**
   * 检查指定窗口是否已存在可靠完成的 window_summary / window_archive 记录
   */
  hasWindowArchive(windowNo, epoch = null) {
    if (typeof windowNo !== 'number' || Number.isNaN(windowNo)) return false;
    const hasEpochFilter = (typeof epoch === 'number' && Number.isFinite(epoch));
    const records = this.readAll();
    return records.some(r => {
      const type = r.recordType || r.type;
      if (type !== 'window_archive' && type !== 'window_summary') return false;
      const wNo = (typeof r.windowNo === 'number' && !Number.isNaN(r.windowNo))
        ? r.windowNo
        : (r.payload && typeof r.payload.windowNo === 'number' && !Number.isNaN(r.payload.windowNo) ? r.payload.windowNo : null);
      if (wNo !== windowNo) return false;
      if (hasEpochFilter) {
        const recEpoch = (r.payload && typeof r.payload.epoch === 'number' && Number.isFinite(r.payload.epoch))
          ? r.payload.epoch
          : (typeof r.epoch === 'number' && Number.isFinite(r.epoch) ? r.epoch : null);
        // P2-02: 历史无 epoch 归档（recEpoch === null）仅归属初始代 epoch === 0，重置后 epoch >= 1 不可误命中
        if (recEpoch === null ? epoch !== 0 : recEpoch !== epoch) return false;
      }

      // 若声明了 recordType 但 payload 为 null 或非对象，属于半截/损坏记录，不能作为有效完成态
      if (r.recordType && (!r.payload || typeof r.payload !== 'object' || Array.isArray(r.payload))) {
        return false;
      }

      // 验证是否为可靠完成的有效归档
      const norm = normalizeArchiveRecord(r);
      if (!norm) return false;
      const vResult = validateArchiveRecord(norm, { allowLegacy: true });
      if (!vResult.valid) return false;

      // 完成态检查：必须具备实际归档内容（events, windowSynthesis 或 rawSummaryText）
      const p = norm.payload || norm;
      const hasContent = (Array.isArray(p.events) && p.events.length > 0) ||
                         (p.windowSynthesis && typeof p.windowSynthesis === 'object' && Object.keys(p.windowSynthesis).length > 0) ||
                         (typeof p.rawSummaryText === 'string' && p.rawSummaryText.trim().length > 0);
      return Boolean(hasContent);
    });
  }

  /**
   * 归档一个完整窗口的结构化经历与小结 (v0.9.6 Canonical Schema v1)
   */
  appendWindowArchive(data, opts = {}) {
    if (!data || typeof data !== 'object') return false;
    const windowNo = (typeof data.windowNo === 'number' && !Number.isNaN(data.windowNo))
      ? data.windowNo
      : (data.windowNo === null ? null : (data.windowNo !== undefined ? data.windowNo : null));

    const dataEpoch = (typeof data.epoch === 'number' && Number.isFinite(data.epoch)) ? data.epoch : null;
    if (windowNo !== null && !opts.allowDuplicate && this.hasWindowArchive(windowNo, dataEpoch)) {
      console.warn(`[ExperiencesArchive] 窗口 #${windowNo} 已存在 window_summary 记录，跳过重复写入以保证 Exactly-Once 语义`);
      return true;
    }

    const payload = {
      archiveId: typeof data.archiveId === 'string' && data.archiveId ? data.archiveId : (`arch-w${windowNo}-${Date.now()}`),
      windowId: typeof data.windowId === 'string' && data.windowId ? data.windowId : (`win-${windowNo}`),
      windowNo,
      targetTurnCount: typeof data.targetTurnCount === 'number' ? data.targetTurnCount : 100,
      actualTurnCount: (typeof data.actualTurnCount === 'number' && !isNaN(data.actualTurnCount)) ? data.actualTurnCount : ((typeof data.turns === 'number' && !isNaN(data.turns)) ? data.turns : 0),
      // M9: 缺失保持 null（未记录），绝不补默认值冒充事实（与 epoch 保持同一诚实口径）
      closeReason: typeof data.closeReason === 'string' && data.closeReason ? data.closeReason : null,
      turns: (typeof data.turns === 'number' && !isNaN(data.turns)) ? data.turns : 0,
      messageCount: (typeof data.messageCount === 'number' && !isNaN(data.messageCount)) ? data.messageCount : 0,
      events: Array.isArray(data.events) ? data.events : [],
      observations: Array.isArray(data.observations) ? data.observations : [],
      interpretations: Array.isArray(data.interpretations) ? data.interpretations : [],
      segments: Array.isArray(data.segments) ? data.segments : [],
      windowSynthesis: (data.windowSynthesis && typeof data.windowSynthesis === 'object') ? data.windowSynthesis : {},
      stateEvidence: Array.isArray(data.stateEvidence) ? data.stateEvidence : [],
      verifiedEvidence: Array.isArray(data.verifiedEvidence) ? data.verifiedEvidence : [],
      rejectedEvidence: Array.isArray(data.rejectedEvidence) ? data.rejectedEvidence : [],
      stateChanges: Array.isArray(data.stateChanges) ? data.stateChanges : [],
      explanations: Array.isArray(data.explanations) ? data.explanations : [],
      rawSummaryText: typeof data.rawSummaryText === 'string' ? data.rawSummaryText : '',
      // v0.9.7.1: missing epistemic status is unknown, never an automatic certification.
      epistemicStatus: data.epistemicStatus || 'UNKNOWN',
      structuredSummaryAvailable: data.structuredSummaryAvailable !== false,
      summaryFailureReason: data.summaryFailureReason || null,
      // v0.9.9 P1-5: 记忆血脉标识。memory.reset() 会 epoch++ 并把 windowNo 归 1，
      // 与归档里的旧窗口撞号；关窗的幂等回填必须据此判定「这条小结属不属于当前血脉」。
      // 刻意放在 payload 内而不是记录顶层 —— computeCanonicalRecordHash 只哈希 payload，
      // 放顶层就逃出哈希、守卫参数可被改写绕过（正是 P1-1 那个洞的形状）。
      // 缺失保持 null（未记录），绝不补默认值冒充事实。
      epoch: Number.isInteger(data.epoch) ? data.epoch : null
    };
    if (data.generationContext && typeof data.generationContext === 'object') {
      payload.generationContext = data.generationContext;
    }
    if (data.sourceMessageRange && typeof data.sourceMessageRange === 'object') {
      payload.sourceMessageRange = data.sourceMessageRange;
    }

    return this.appendRecord('window_summary', windowNo, payload);
  }

  /**
   * 追加 Current Self 投影变更记录 (v0.9.6 P0-12)
   */
  appendSelfProjection(data = {}) {
    const windowNo = typeof data.windowNo === 'number' ? data.windowNo : null;
    const payload = {
      projectionVersion: data.projectionVersion || '1.0',
      sourceExperienceRecords: Array.isArray(data.sourceExperienceRecords) ? data.sourceExperienceRecords : [],
      sourceStateChanges: Array.isArray(data.sourceStateChanges) ? data.sourceStateChanges : [],
      entriesAdded: typeof data.entriesAdded === 'number' ? data.entriesAdded : 0,
      result: data.result || {},
      timestamp: Date.now()
    };
    if (data.generationContext && typeof data.generationContext === 'object') {
      payload.generationContext = data.generationContext;
    }
    if (Array.isArray(data.rejectedEvidence)) {
      payload.rejectedEvidence = data.rejectedEvidence;
    }
    return this.appendRecord('self_projection', windowNo, payload);
  }

  /**
   * 读取全部归档记录（容错跳过损坏行）
   */
  readAll() {
    const res = this.readAllWithDiagnostics();
    const auditPath = this.path + '.recovery-audit.jsonl';
    if (fs.existsSync(auditPath)) {
      try {
        const lines = fs.readFileSync(auditPath, 'utf8').split('\n');
        for (let i = 0; i < lines.length; i++) {
          const trimmed = lines[i].trim();
          if (!trimmed) continue;
          try {
            res.records.push(JSON.parse(trimmed));
          } catch (err) {
            console.warn(`[ExperiencesArchive] recovery-audit 第 ${i + 1} 行解析失败，已跳过:`, err.message);
          }
        }
      } catch {}
    }
    return res.records;
  }

  /**
   * 带诊断信息的全量读取（用于健康检查、故障排查与审计）
   */
  readAllWithDiagnostics() {
    if (!fs.existsSync(this.path)) {
      return {
        records: [],
        diagnostics: {
          totalLines: 0,
          validCount: 0,
          skippedCount: 0,
          errors: []
        }
      };
    }
    try {
      const content = fs.readFileSync(this.path, 'utf8');
      const lines = content.split('\n');
      const records = [];
      const errors = [];
      let totalNonEmpty = 0;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        totalNonEmpty++;
        try {
          const parsed = JSON.parse(line);
          records.push(parsed);
        } catch (err) {
          errors.push({
            lineNumber: i + 1,
            snippet: line.slice(0, 120),
            error: err.message
          });
        }
      }

      return {
        records,
        diagnostics: {
          totalLines: totalNonEmpty,
          validCount: records.length,
          skippedCount: errors.length,
          errors
        }
      };
    } catch (e) {
      return {
        records: [],
        diagnostics: {
          totalLines: 0,
          validCount: 0,
          skippedCount: 0,
          /* 🔴 2026-12-01 审计 A5：这里是"读不出来"，不是"读出来是空的"。
           *   必须单独留字段表达 —— 否则 skippedCount: 0 与空归档形状完全相同，
           *   调用方（_getValidatedAppendState）就会当成空归档继续追加。 */
          readError: e.message || String(e),
          errors: [{ lineNumber: 0, snippet: '', error: e.message }]
        }
      };
    }
  }

  /**
   * 获取指定窗口的所有归档记录
   */
  getByWindow(windowNo) {
    return this.readAll().filter(r => r.windowNo === windowNo);
  }

  /**
   * 归档记录总行数
   */
  count() {
    const archiveStat = this._statStamp(this.path);
    const auditStat = this._statStamp(this.path + '.recovery-audit.jsonl');
    if (this._countCache
        && this._stampsMatch(this._countCache.archiveStat, archiveStat)
        && this._stampsMatch(this._countCache.auditStat, auditStat)) {
      return this._countCache.total;
    }
    const total = this.readAll().length;
    this._countCache = { archiveStat, auditStat, total };
    return total;
  }

  /**
   * 清空（仅用于隔离测试或极端调试）
   */
  clear() {
    this._invalidateCaches();
    try {
      if (fs.existsSync(this.path)) {
        fs.unlinkSync(this.path);
      }
      return true;
    } catch {
      return false;
    }
  }

  flush() {
    // 同步 appendFileSync 写入已保障持久性
  }
}

module.exports = { ExperiencesArchive };
