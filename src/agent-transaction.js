/**
 * src/agent-transaction.js
 *
 * v1.0 D-2：workspace.write 单文件写事务 + 持久化恢复日志（WAL）。
 *
 *## 为什么需要这一层
 * `src/atomic.js` 已经保证了「写不坏一半」（临时文件 → fsync → 同目录 rename），
 * 但它的注释写得很清楚（第 13 行）：**只解决「撕裂」，不解决「误删」**。
 * 一旦写错了内容、或写坏了想把原内容还回来，atomic.js 无能为力。
 * D-2 补的就是这个：**写前快照 + 失败字节级还原**。
 *
 *## 为什么必须有持久化恢复日志（而不是只做内存 catch）
 * 🔴 桌宠与传统守护进程最大的不同：**跑着跑着被用户关窗是日常，不是异常**。
 * 只在 catch 里还原，遇到 OOM / 断电 / 用户强制关进程 / 系统更新时，
 * 备份就悬在磁盘上没人还原 —— 而这恰恰是最常见的真实失败场景，
 * 恰恰是回滚机制存在的意义。故事务开工前先把「pending」落盘，
 * 成功提交后才清理；进程重启时扫一遍孤儿事务自动还原。
 *
 * ## 三条不变式（全部门禁测试围绕它们设计）
 *   1. **新建与覆盖的回滚动作不同**：目标原本不存在（isNew）时，
 *      回滚是**删除目标文件**，而不是恢复一个空文件。
 *   2. **哈希闭环校验**：回滚完成后必须重新比对目标文件哈希与写前哈希，
 *      字节级一致才算回滚成功 —— 否则宁可报failed 也不能假装成功。
 *   3. **孤儿事务自愈**：磁盘上残留的 pending 事务必须在下次启动时被识别并还原。
 *
 * 作用域刻意限定为**单文件**：ActionProposal 的 scope 本身就是单文件路径，
 * 多文件批次需要真正的两阶段提交，当前无复合写用例，属过早复杂化。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeFileAtomic } = require('./atomic');

/** 事务日志文件名（放在数据目录，不与用户文件混在一起）。 */
const WAL_FILE = 'agent-write-txn.jsonl';
/** 备份目录名（在数据目录下，与目标文件所在目录分离）。 */
const BACKUP_DIR = 'agent-txn-backups';

function sha256OfFile(file) {
  const buf = fs.readFileSync(file);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * 将 Buffer 完整写入已打开句柄并强制刷盘。
 *
 * ## 为什么需要循环
 *   `fs.writeSync` 在极端情况下可能只写入一部分（返回写入字节数 < 请求长度），
 *   尤其在跨文件系统/网络盘/句柄被信号打断时。单次 write 后直接 fsync，
 *   会把写了一半的内容当成完整内容刷下去。
 *
 * ## 为什么 n <= 0 要抛
 *   零进展写会让 while 变成死循环。抛错比挂死安全 —— 上层会走 WAL_APPEND_FAILED。
 *
 * @param {number} fd
 * @param {Buffer} buf
 */
function writeAllAndFsyncSync(fd, buf) {
  let offset = 0;
  while (offset < buf.length) {
    const written = fs.writeSync(fd, buf, offset, buf.length - offset);
    if (!Number.isFinite(written) || written <= 0) {
      throw Object.assign(new Error('SHORT_WRITE'), { code: 'SHORT_WRITE' });
    }
    offset += written;
  }
  fs.fsyncSync(fd);
}

/**
 * 事务管理器。
 * @param {object} opts { dir }  数据目录（用户 userData），WAL 与备份都放这里。
 */
class WriteTransactionManager {
  constructor(opts = {}) {
    this.dir = opts.dir || null;
    this.walPath = this.dir ? path.join(this.dir, WAL_FILE) : null;
    this.backupDir = this.dir ? path.join(this.dir, BACKUP_DIR) : null;
    this.persist = Boolean(this.dir) && opts.persist !== false;
    /** 单笔事务最大字节数，默认 5MB —— 防止 agent 往磁盘里灌超大文件。 */
    this.maxBytes = Number.isFinite(opts.maxBytes) ? Math.max(1, opts.maxBytes) : 5 * 1024 * 1024;
    this.validateTarget = typeof opts.validateTarget === 'function' ? opts.validateTarget : null;
  }

  _assertValidTarget(targetPath, phase) {
    if (!this.validateTarget) return;
    const verdict = this.validateTarget(targetPath, phase);
    if (verdict === false || (verdict && typeof verdict === 'object' && verdict.allowed === false)) {
      throw Object.assign(new Error(`TXN_TARGET_OUT_OF_SCOPE: ${targetPath}`), {
        code: 'TXN_TARGET_OUT_OF_SCOPE',
      });
    }
  }

  /** 记录一条 WAL（append-only）。写不进去就抛——审计/日志写不进去等于没日志。 */
  _appendWal(record) {
    if (!this.persist) return false;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      /* 🔴 2026-11-12 S-2：append 之后必须 fsync。
       *
       *   ## 为什么
       *     WAL 的全部意义是「崩溃后能靠它恢复」。而 `appendFileSync` 只保证
       *     **写进了内核页缓存**，不保证落盘。断电时日志可能只写了一半，
       *     恢复时读到半截行（`_readWal` 会跳过坏行）⇒ **这条事务凭空消失**，
       *     而备份文件还在 ⇒ 回滚逻辑会对着一个"没有日志的孤儿备份"发呆。
       *
       *   ## 为什么用 open/write/fsync/close 而不用 appendFileSync + fsync 文件
       *     Node 没有「对已存在文件做 fsync」的便捷 API，最稳的写法是：
       *     openSync('a') → writeSync → fsyncSync(fd) → closeSync。
       *     同时记下写前大小，一旦 write/fsync 失败则在关闭句柄后回滚残留，
       *     确保不留下半条或未落盘的幽灵记录。
       *
       *   ⚠️ closeSync 必须放 finally：任何一步抛错都不能泄漏 fd。
       */
      /* 🔴 2026-11-12 S-2 二次加固：
       *
       *   ① 抽出 writeAllAndFsyncSync，与 begin() 的备份写入共用一份实现
       *      （原来两处各写一遍，容易只改一边）。
       *   ② 修 0 字节幽灵文件：`openSync('a')` 会先建出空文件，
       *      若紧接着 `fstatSync` 抛错，`prevSize` 仍是 null，
       *      旧判据 `!committed && prevSize !== null` 就会跳过清理，
       *      磁盘上留下一个 0 字节的 agent-write-txn.jsonl。
       *      ⇒ 改成只判 `!committed`，内部再分情况。
       */
      const existed = fs.existsSync(this.walPath);
      const fd = fs.openSync(this.walPath, 'a');
      let prevSize = null;
      let committed = false;
      try {
        prevSize = fs.fstatSync(fd).size;
        writeAllAndFsyncSync(fd, Buffer.from(JSON.stringify(record) + '\n', 'utf8'));
        committed = true;
      } finally {
        fs.closeSync(fd);
        if (!committed) {
          try {
            /* 原本不存在 ⇒ 这个文件是本次 openSync 刚建出来的，删掉；
             * 原本存在但读不出大小 ⇒ 绝不截断（宁可留残行让 _readWal 跳过，
             *   也不能把用户的历史记录截没）。 */
            if (!existed) fs.unlinkSync(this.walPath);
            else if (prevSize !== null) fs.truncateSync(this.walPath, prevSize);
          } catch { /* 清理失败不掩盖原错误 */ }
        }
      }
      return true;
    } catch (err) {
      throw Object.assign(new Error('WAL_APPEND_FAILED: ' + (err && err.message)), { code: 'WAL_APPEND_FAILED' });
    }
  }

  _readWal() {
    if (!this.persist || !fs.existsSync(this.walPath)) return [];
    let raw;
    try {
      raw = fs.readFileSync(this.walPath, 'utf8');
    } catch {
      return [];
    }
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line || !line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch { /* 半截行 = 崩溃残留，跳过 */ }
    }
    return out;
  }

  _backupPathFor(txId, target) {
    // 备份名带txId 与原文件名，避免不同事务互相覆盖
    return path.join(this.backupDir, txId + '-' + path.basename(target));
  }

  /**
   * 开始一个写事务。
   *
   * 流程（顺序刻意如此，fail-safe）：
   *   1. 校验目标与数据；
   *   2. 快照原文件（存在则备份 + 记哈希；不存在则记 isNew）；
   *   3. **先落 pending WAL**，再动目标文件 —— 反过来会让崩溃时无据可查；
   *   4. 原子写目标文件。
   *
   * @param {object} input { target, data, mode }
   * @returns {object} tx 事务句柄，调用方须commit() 或 rollback()
   */
  begin(input = {}) {
    const target = String(input.target || '');
    if (!target || typeof input.data !== 'string') {
      throw Object.assign(new Error('INVALID_TXN_INPUT'), { code: 'INVALID_TXN_INPUT' });
    }
    this._assertValidTarget(target, 'begin');
    if (Buffer.byteLength(input.data, 'utf8') > this.maxBytes) {
      throw Object.assign(new Error('PAYLOAD_TOO_LARGE'), { code: 'PAYLOAD_TOO_LARGE' });
    }

    const txId = 'txn-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
    const existedBefore = fs.existsSync(target);
    let backupPath = null;
    let originalHash = null;
    let originalBytesInMemory = null;

    if (existedBefore) {
      // 不变式 2 的前提：覆盖写必须留原字节，否则"还原"无从谈起。
      const originalBytes = fs.readFileSync(target);
      originalHash = crypto.createHash('sha256').update(originalBytes).digest('hex');
      if (this.persist) {
        // 🔴 备份只落盘时才需要路径；无 dir（内存模式）不能调 path.join(null,...) ——
        //   那会直接抛 ERR_INVALID_ARG_TYPE，让退化模式整体不可用。
        fs.mkdirSync(this.backupDir, { recursive: true });
        backupPath = this._backupPathFor(txId, target);
        /* 🔴 2026-11-12 S-2：备份落盘后 fsync。
         *   备份是回滚的唯一凭据，没落盘就等于没备份。 */
        const bfd = fs.openSync(backupPath, 'w');
        let backupCommitted = false;
        try {
          writeAllAndFsyncSync(bfd, originalBytes);
          backupCommitted = true;
        } finally {
          fs.closeSync(bfd);
          if (!backupCommitted) {
            try { fs.unlinkSync(backupPath); } catch { /* 清理失败不掩盖原错误 */ }
          }
        }
      } else {
        // 内存模式：原字节留在内存里，回滚时直接用（无跨进程恢复能力，这是有意的取舍）。
        originalBytesInMemory = originalBytes;
      }
    }

    const tx = {
      txId,
      target,
      backupPath,
      originalHash,
      originalBytes: originalBytesInMemory,
      // 🔴 不变式 1：新建文件回滚动作是"删除"，不是"恢复空文件"。
      isNew: !existedBefore,
      status: 'pending',
      mode: input.mode,
      committed: false,
      rolledBack: false,
      persist: this.persist,
    };

    // 先落 pending 再动目标文件 —— 顺序反了，崩溃窗口就无据可查。
    this._appendWal({
      txId, target, backupPath, originalHash,
      isNew: !existedBefore, status: 'pending', at: Date.now(),
    });

    try {
      writeFileAtomic(target, input.data, input.mode !== undefined ? { mode: input.mode } : {});
    } catch (err) {
      // 写入失败：立刻原地还原，然后把异常抛给调用方。
      this.rollback(tx);
      throw err;
    }
    return tx;
  }

  /**
   * 提交事务：清理备份 + WAL 记committed。
   * 提交后不可回滚（数据已落盘且用户可能已看到）—— 故设committed 标志。
   */
  commit(tx) {
    if (!tx || !tx.txId) throw Object.assign(new Error('INVALID_TXN_HANDLE'), { code: 'INVALID_TXN_HANDLE' });
    if (tx.rolledBack) {
      throw Object.assign(new Error('TXN_ALREADY_ROLLED_BACK'), { code: 'TXN_ALREADY_ROLLED_BACK' });
    }
    tx.status = 'committed';
    tx.committed = true;
    let walErr = null;
    try {
      this._appendWal({
        txId: tx.txId, target: tx.target, status: 'committed', at: Date.now(),
      });
    } catch (err) {
      walErr = err;
    }
    if (tx.backupPath && tx.persist) {
      try { fs.unlinkSync(tx.backupPath); } catch { /* 备份清理失败不掩盖提交成功 */ }
    }
    if (walErr) {
      // M2: commit WAL 写失败时仍删除备份文件，防下次启动 recover 误将已写入的新数据回滚掉；
      // 重启恢复时会报 BACKUP_MISSING，属 fail-safe 预期残留，不代表数据损坏。
      throw walErr;
    }
    return true;
  }

  /**
   * 回滚事务：字节级还原。
   *
   * 两条硬规则：
   *   - 新建文件（isNew）→ 删除目标文件，不留残余空壳；
   *   - 覆盖文件 → 从备份还原，**并重算哈希与写前哈希比对**，
   *     字节级一致才算成功（不变式 2）；不一致则抛，**绝不假装成功**。
   */
  rollback(tx) {
    if (!tx || !tx.txId) throw Object.assign(new Error('INVALID_TXN_HANDLE'), { code: 'INVALID_TXN_HANDLE' });
    if (tx.committed) {
      throw Object.assign(new Error('TXN_ALREADY_COMMITTED'), { code: 'TXN_ALREADY_COMMITTED' });
    }
    if (tx.rolledBack) return true;
    this._assertValidTarget(tx.target, 'rollback');

    /* 🔴 2026-12-01 审计 A3（P1）：OS I/O 异常未被识别为 ROLLBACK_FAILED，上层会误判"回滚成功"。
     *
     * ## 原来的 bug（已复现）
     *   下面这段主体若抛 `ENOSPC` / `EPERM` / `EACCES` / WAL 写失败，
     *   错误原样穿透 —— 它的 `code` 是 OS 的 code（或根本没有 code）。
     *   而上层 `agent-executor.js` 判「回滚失败」只认三种：
     *     ROLLBACK_HASH_MISMATCH / BACKUP_MISSING / /ROLLBACK/i.test(code)
     *   ⇒ ENOSPC 落不进任何一支 ⇒ `rollbackFailed: false` ⇒ `agent-ipc.js` 把它当
     *     **可重试 I/O 故障**，保留快照与授权 —— 而此时目标文件正处于"删了一半"的脏态。
     *
     * ## 判据为什么是"白名单原样重抛 + 其余一律包装"
     *   反过来（黑名单：只把已知 OS 错误包起来）永远漏 —— 没列进去的新 errno 又会穿透。
     *   这里只放行两类**本来就该原样上抛**的：
     *     · BACKUP_MISSING / ROLLBACK_HASH_MISMATCH —— 已带明确语义，上层据此判定；
     *     · 任何 `/ROLLBACK/i` 的 code —— 已经是本层自己包装过的（如上面重命名路径的回滚）。
     *   其余（含无 code 的原始 Error）统一包成 ROLLBACK_FAILED，**宁严勿宽**：
     *   把一次真实的可重试故障判成不可重试，代价是用户再点一次；
     *   把一次脏态判成可重试，代价是在半个文件上继续写。
     */
    try {
      if (tx.isNew) {
        // 不变式 1：新建的回滚是删除。
        if (fs.existsSync(tx.target)) fs.unlinkSync(tx.target);
      } else {
        //还原源二选一：落盘备份（正常模式）或内存原字节（无 dir 退化模式）。
        let originalBytes = null;
        if (tx.backupPath && fs.existsSync(tx.backupPath)) {
          originalBytes = fs.readFileSync(tx.backupPath);
        } else if (tx.originalBytes) {
          originalBytes = tx.originalBytes;
        } else {
          throw Object.assign(new Error('BACKUP_MISSING'), { code: 'BACKUP_MISSING' });
        }
        writeFileAtomic(tx.target, originalBytes);
        // 不变式 2：哈希闭环校验，字节级一致才算还原成功。
        const after = sha256OfFile(tx.target);
        if (after !== tx.originalHash) {
          throw Object.assign(new Error('ROLLBACK_HASH_MISMATCH'), { code: 'ROLLBACK_HASH_MISMATCH' });
        }
      }

      tx.status = 'rolled_back';
      tx.rolledBack = true;
      this._appendWal({
        txId: tx.txId, target: tx.target, status: 'rolled_back', at: Date.now(),
      });
    } catch (err) {
      const code = err && err.code ? String(err.code) : '';
      if (code === 'BACKUP_MISSING' || code === 'ROLLBACK_HASH_MISMATCH' || /ROLLBACK/i.test(code)) {
        throw err;
      }
      throw Object.assign(
        new Error('ROLLBACK_FAILED: ' + String((err && err.message) || err)),
        { code: 'ROLLBACK_FAILED', cause: err }
      );
    }
    if (tx.backupPath && tx.persist) {
      try { fs.unlinkSync(tx.backupPath); } catch { /* 同上 */ }
    }
    return true;
  }

  /**
   * 启动自愈：扫描 WAL 中**没有对应 committed / rolled_back 记录**的pending 事务
   * （= 上次进程被强杀的孤儿），逐个还原。
   *
   * 这是 WAL 存在的全部意义：没有它，桌宠被用户关窗后备份就永远悬在磁盘上。
   *
   * @returns {{recovered:number, failed:Array, details:Array}}
   */
  recoverPendingTransactions() {
    const records = this._readWal();
    if (!records.length) return { recovered: 0, failed: [], details: [] };

    // 折叠成 txId → 终态集合（committed / rolled_back）与 pending 记录
    const byTx = new Map();
    for (const r of records) {
      if (!r || !r.txId) continue;
      const entry = byTx.get(r.txId) || { pending: null, terminal: null };
      if (r.status === 'pending') entry.pending = r;
      else if (r.status === 'committed' || r.status === 'rolled_back') entry.terminal = r;
      byTx.set(r.txId, entry);
    }

    const details = [];
    const failed = [];
    for (const [txId, entry] of byTx) {
      // 已有终态记录 → 正常路径处理过了，不碰。
      if (entry.terminal) continue;
      const p = entry.pending;
      if (!p) continue;
      try {
        this._assertValidTarget(p.target, 'recover');
        if (p.isNew) {
          // 新建文件被强杀：目标可能是半截内容，也可能是干净的。
          // 既然原意图是"新建"，回滚就是让目标不存在。
          if (fs.existsSync(p.target)) fs.unlinkSync(p.target);
        } else {
          if (!p.backupPath || !fs.existsSync(p.backupPath)) {
            throw Object.assign(new Error('BACKUP_MISSING'), { code: 'BACKUP_MISSING' });
          }
          writeFileAtomic(p.target, fs.readFileSync(p.backupPath));
          const after = sha256OfFile(p.target);
          if (p.originalHash && after !== p.originalHash) {
            throw Object.assign(new Error('ROLLBACK_HASH_MISMATCH'), { code: 'ROLLBACK_HASH_MISMATCH' });
          }
        }
        if (p.backupPath) { try { fs.unlinkSync(p.backupPath); } catch { /* 忽略 */ } }
        this._appendWal({ txId, target: p.target, status: 'rolled_back', at: Date.now(), via: 'recover' });
        details.push({ txId, target: p.target, isNew: p.isNew, ok: true });
      } catch (err) {
        failed.push({ txId, target: p.target, error: String((err && err.message) || err) });
      }
    }
    return { recovered: details.length, failed, details };
  }

  /** 当前是否还有未决（pending）事务 —— 供 UI 显示"上次有未完成的写入"。 */
  listPending() {
    const records = this._readWal();
    const byTx = new Map();
    for (const r of records) {
      if (!r || !r.txId) continue;
      const e = byTx.get(r.txId) || { pending: null, terminal: null };
      if (r.status === 'pending') e.pending = r;
      else if (r.status === 'committed' || r.status === 'rolled_back') e.terminal = r;
      byTx.set(r.txId, e);
    }
    const out = [];
    for (const [txId, e] of byTx) {
      if (e.pending && !e.terminal) out.push(e.pending);
    }
    return out;
  }

  /** 清空 WAL（仅供测试/维护用；生产不应调用）。 */
  _resetWal() {
    if (this.persist && fs.existsSync(this.walPath)) {
      try { fs.unlinkSync(this.walPath); } catch { /* 忽略 */ }
    }
  }
}

module.exports = { WriteTransactionManager, WAL_FILE, BACKUP_DIR };