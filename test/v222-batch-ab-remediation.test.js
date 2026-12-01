/**
 * test/v222-batch-ab-remediation.test.js
 *
 * v2.2.2 全库审计修复方案 Batch A / Batch B 回归门禁（12 项 P1 + 1 项关联 P3）。
 *
 * 每一条都按「先复现原缺陷、再断言修复后行为」写：反例断言必须是**修复前会 FAIL 的那条**，
 * 否则只是给已通过的代码加一句恒真断言（本仓反复禁止的假绿）。
 *
 *  Batch A —— 安全边界、Agent 事务与归档完整性
 *   A1  workspace.mkdir 省略顶层 scope 只传 targets → 执行期曾被 AUTHORIZED_REJECTED 拦死
 *   A2  workspace.remove 父子重叠路径 → 曾被二次 unlink 抛 ENOENT 导致部分删除
 *   A2b 非 workspace.write 执行失败 → 授权曾未撤销（120s TTL 内可重放）
 *   A3  WriteTransactionManager.rollback() 遇 OS I/O 异常 → 曾被上层误判 rollbackFailed=false
 *   A5  ExperiencesArchive 读盘瞬态失败 → 曾被当成空归档 fail-open 覆写 .anchor.json
 *   A5b 空归档但锚点仍在 → 曾被当成合法空归档续写新链
 *   A5c 关联 P3：_appendCache 漏填 anchorRaw → 缓存一次都不会命中
 *   A6  research-service Replay 未放行 legacy → 历史归档必 Fail-Stop，isLegacyAdaptedRecord 成死代码
 *
 *  Batch B —— 本地 SLM 隔离、Fallback 计费与前端主路径
 *   B1  无密钥本地主端点被 Brain.ready 拦死
 *   B2  自主拟稿三处 api.complete() 漏传 allowLocalFallback + fallback 门禁 fail-closed
 *   B3  回落仍按主 Provider 计费 + 直读 DeepSeek 字段致命中率归零
 *   B4/B5/B6 属渲染层，见本文件末段的源码级接线断言
 *            （行为级在 test/ui-outfit-complete.test.js 与既有 UI 套件里）
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

// [tmp-hygiene] 包住 fs.mkdtempSync 本身并于 exit 时统一清理
const _tmpHygieneDirs = [];
const _tmpHygieneOrig = fs.mkdtempSync;
fs.mkdtempSync = function (...a) {
  const d = _tmpHygieneOrig.apply(fs, a);
  _tmpHygieneDirs.push(d);
  return d;
};
process.on('exit', () => {
  for (const d of _tmpHygieneDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
  }
  fs.mkdtempSync = _tmpHygieneOrig;
});

const ROOT = path.join(__dirname, '..');
const {
  CapabilityRegistry, PermissionPolicy, ExecutionBudget, AuditLog,
} = require(path.join(ROOT, 'src', 'agent-interfaces'));
const { UserConfirmationGate } = require(path.join(ROOT, 'src', 'agent-confirmation'));
const { WriteTransactionManager } = require(path.join(ROOT, 'src', 'agent-transaction'));
const { registerAgentIpc } = require(path.join(ROOT, 'src', 'agent-ipc'));
const { ExperiencesArchive } = require(path.join(ROOT, 'src', 'experiences-archive'));
const { Brain } = require(path.join(ROOT, 'src', 'brain'));
const { createFallbackAdapter } = require(path.join(ROOT, 'src', 'fallback-adapter'));
const { createCircuitBreaker } = require(path.join(ROOT, 'src', 'circuit-breaker'));

let pass = 0;
let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    pass++;
    console.log('PASS ', name);
  } else {
    failures++;
    console.error('FAIL ', name, detail || '');
  }
}

const STRUCTURE_CAPS = [
  'workspace.read', 'workspace.list', 'workspace.write',
  'workspace.mkdir', 'workspace.move', 'workspace.remove',
];

function makeEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-'));
  const sandbox = path.join(base, 'sandbox');
  const userData = path.join(base, 'userdata');
  const txnDir = path.join(base, 'txn');
  fs.mkdirSync(sandbox, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(txnDir, { recursive: true });

  const ipcGuard = { handle: () => {}, assertTrustedRenderer: () => {} };
  const registry = new CapabilityRegistry();
  const policy = new PermissionPolicy({ killSwitch: false, allowed: STRUCTURE_CAPS });
  for (const cap of STRUCTURE_CAPS) policy.setScopeRoots(cap, [sandbox]);
  const budget = new ExecutionBudget();
  const auditLog = new AuditLog({ dir: userData });
  const confirmation = new UserConfirmationGate();
  const txn = new WriteTransactionManager({ dir: txnDir });
  const ipc = registerAgentIpc(ipcGuard, {
    registry, policy, budget, auditLog, confirmation,
  }, { transactionManager: txn, txnDir, fs });

  return { base, sandbox, userData, txnDir, registry, policy, budget, auditLog, confirmation, txn, ipc };
}

/* 模拟一套 provider adapter（与 test/v15-provider-fallback.test.js 同形） */
function mockAdapter(providerId, baseURL, onComplete) {
  let completeCalls = 0;
  let streamCalls = 0;
  return {
    providerId,
    providerType: 'openai-compatible',
    cfg: { baseURL, apiKey: 'sk-mock' },
    get completeCalls() { return completeCalls; },
    get streamCalls() { return streamCalls; },
    validateConfig() { return { ok: true, problems: [] }; },
    capabilities() { return { streaming: true, usage: true }; },
    normalizeError(err) { return err; },
    usage() { return null; },
    async complete() {
      completeCalls++;
      return onComplete ? onComplete() : { text: 'ok-' + providerId, usage: null };
    },
    async stream(msgs, onDelta) {
      streamCalls++;
      if (typeof onDelta === 'function') onDelta('d');
      return onComplete ? onComplete() : { text: 'stream-' + providerId, usage: null };
    },
  };
}

(async () => {
  console.log('=== v2.2.2 Batch A/B 审计修复回归 ===');

  /* ============ A1：批量结构操作省略顶层 scope 时执行期必须放行 ============ */
  {
    const e = makeEnv();
    const d1 = path.join(e.sandbox, 'a1-one');
    const d2 = path.join(e.sandbox, 'a1-two');

    // 反例核心：**只传 targets，完全不传 scope** —— 修复前这条必死在 AUTHORIZED_REJECTED。
    const prop = e.ipc.proposeInternal({
      capability: 'workspace.mkdir',
      targets: [d1, d2],
      reason: 'A1 批量建目录不传顶层 scope',
    }, 'main', 'readOnly');
    check('A1a targets-only 建案成功且 proposal.scope 为空串（复现原缺陷前提）',
      prop.ok === true && prop.proposal && prop.proposal.scope === '', prop.ok ? '' : prop.error);
    if (!prop.ok) {
      console.error('   前置失败，跳过 A1 后续断言');
    } else {
      e.confirmation.confirm(prop.proposal.id, 'approved', { status: 'proposed' });
      const x = e.ipc.executeInternal({ proposalId: prop.proposal.id });
      check('A1c targets-only 执行成功（修复前恒 AUTHORIZED_REJECTED）',
        x.ok === true && x.executed === true, x.error || '');
      check('A1d 两个目录都真实落盘',
        fs.existsSync(d1) && fs.existsSync(d2));
      check('A1e 审计里没有把这次执行记成 rejected',
        !e.auditLog.events.some(
          (r) => r.proposalId === prop.proposal.id && r.outcome === 'rejected'));
    }

    // 反向对照：带顶层 scope 的旧形态必须与改动前同行为（不被新分支影响）
    const d3 = path.join(e.sandbox, 'a1-three');
    const p2 = e.ipc.proposeInternal({
      capability: 'workspace.mkdir', scope: d3, reason: 'A1 对照：带顶层 scope',
    }, 'main', 'readOnly');
    if (p2.ok) {
      const x2 = e.ipc.executeInternal({ proposalId: p2.proposal.id });
      check('A1f 反向对照：带顶层 scope 的单目标路径行为不变（仍成功）',
        x2.ok === true && fs.existsSync(d3), x2.error || '');
    } else {
      check('A1f 反向对照：带顶层 scope 的单目标路径行为不变（仍成功）', false, p2.error);
    }

    // 边界不被放宽：targets 里混入沙盒外路径，仍必须整单拒
    const outside = path.join(e.base, 'a1-outside');
    const p3 = e.ipc.proposeInternal({
      capability: 'workspace.mkdir',
      targets: [path.join(e.sandbox, 'a1-ok'), outside],
      reason: 'A1 安全边界不得因 scope 回退而放宽',
    }, 'main', 'readOnly');
    check('A1g 安全边界未被放宽：targets 混入沙盒外路径在建案期即被拒',
      p3.ok === false && (p3.error === 'AUTHORIZED_REJECTED' || p3.error === 'DISALLOWED_FILENAME'),
      p3.error || '');
    check('A1h 被拒的沙盒外目录未被创建', !fs.existsSync(outside));
  }

  /* ============ A2：remove 父子重叠路径只删一次 ============ */
  {
    const e = makeEnv();
    const nested = path.join(e.sandbox, 'nested');
    const child = path.join(nested, 'a.txt');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(child, 'x', 'utf8');

    // 反例核心：父目录与子文件同时出现在 targets 里。修复前第二次 unlink 抛 ENOENT。
    const prop = e.ipc.proposeInternal({
      capability: 'workspace.remove',
      targets: [nested, child],
      reason: 'A2 父子重叠路径删除',
    }, 'ipc');
    if (!prop.ok) {
      check('A2a 父子重叠删除执行成功、不报 ENOENT', false, prop.error);
    } else {
      e.confirmation.confirm(prop.proposal.id, 'approved', { status: 'proposed' });
      const x = e.ipc.executeInternal({ proposalId: prop.proposal.id });
      check('A2a 父子重叠 target 删除成功、不报 ENOENT（修复前必失败）',
        x.ok === true, x.error || '');
      check('A2b 父目录与子文件都真的被删干净',
        !fs.existsSync(nested) && !fs.existsSync(child));
    }

    // 反向对照：顺序颠倒（先子后父）也必须只删一次
    const nested2 = path.join(e.sandbox, 'nested2');
    const child2 = path.join(nested2, 'b.txt');
    fs.mkdirSync(nested2, { recursive: true });
    fs.writeFileSync(child2, 'y', 'utf8');
    const p2 = e.ipc.proposeInternal({
      capability: 'workspace.remove',
      targets: [child2, nested2],
      reason: 'A2 顺序颠倒的父子重叠删除',
    }, 'ipc');
    if (p2.ok) {
      e.confirmation.confirm(p2.proposal.id, 'approved', { status: 'proposed' });
      const x2 = e.ipc.executeInternal({ proposalId: p2.proposal.id });
      check('A2c 反向对照：先子后父顺序同样只删一次且成功',
        x2.ok === true && !fs.existsSync(nested2), x2.error || '');
    } else {
      check('A2c 反向对照：先子后父顺序同样只删一次且成功', false, p2.error);
    }
  }

  /* ============ A2b：非 workspace.write 失败后授权必须撤销 ============ */
  {
    const e = makeEnv();
    const missing = path.join(e.sandbox, 'a2b-never-existed.txt');

    // 反例核心：remove 一个不存在的文件 → NOT_FOUND。修复前 snap 不存在 ⇒ 不撤权。
    const prop = e.ipc.proposeInternal({
      capability: 'workspace.remove', scope: missing, reason: 'A2b 删除不存在的文件',
    }, 'ipc');
    if (!prop.ok) {
      check('A2b-2 删除不存在文件返回 NOT_FOUND', false, prop.error);
    } else {
      e.confirmation.confirm(prop.proposal.id, 'approved', { status: 'proposed' });
      const before = e.confirmation.isExecutionAllowed(prop.proposal.id);
      check('A2b-1 确认后授权有效（前置条件）', before.allowed === true);

      const x = e.ipc.executeInternal({ proposalId: prop.proposal.id });
      check('A2b-2 删除不存在文件返回 NOT_FOUND', x.ok === false && x.error === 'NOT_FOUND', x.error || '');

      const after = e.confirmation.isExecutionAllowed(prop.proposal.id);
      check('A2b-3 NOT_FOUND 之后授权被撤销（修复前这里仍 allowed=true）',
        after.allowed === false, JSON.stringify(after));

      const retry = e.ipc.executeInternal({ proposalId: prop.proposal.id });
      check('A2b-4 二次执行被 EXECUTION_NOT_ALLOWED 拦下（授权不可重放）',
        retry.ok === false && retry.error === 'EXECUTION_NOT_ALLOWED', retry.error || '');
    }

    // 反向对照：NOT_CONFIRMED（用户还没点）绝不能被撤 —— 撤了用户就再也点不了
    const f2 = path.join(e.sandbox, 'a2b-keep.txt');
    fs.writeFileSync(f2, 'keep', 'utf8');
    const p2 = e.ipc.proposeInternal({
      capability: 'workspace.remove', scope: f2, reason: 'A2b 未确认不得撤权',
    }, 'ipc');
    if (p2.ok) {
      const x2 = e.ipc.executeInternal({ proposalId: p2.proposal.id });
      check('A2b-5 未确认时执行返回 EXECUTION_NOT_ALLOWED/NOT_CONFIRMED',
        x2.ok === false && x2.error === 'EXECUTION_NOT_ALLOWED' && x2.reason === 'NOT_CONFIRMED',
        JSON.stringify({ e: x2.error, r: x2.reason }));
      const g = e.confirmation.isExecutionAllowed(p2.proposal.id);
      check('A2b-6 反向对照：NOT_CONFIRMED 不撤权（用户随后仍能授权）',
        g.allowed !== false || g.reason === 'NOT_CONFIRMED', JSON.stringify(g));
      const c2 = e.confirmation.confirm(p2.proposal.id, 'approved', { status: 'proposed' });
      check('A2b-7 用户随后点【授权】仍然有效（能确认成功）', c2 && c2.ok !== false, JSON.stringify(c2));
    } else {
      check('A2b-5 未确认时执行返回 EXECUTION_NOT_ALLOWED/NOT_CONFIRMED', false, p2.error);
    }
  }

  /* ============ A3：rollback 遇 OS I/O 异常必须包装成 ROLLBACK_FAILED ============ */
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-txn-'));
    const target = path.join(dir, 'rollback-target.txt');
    fs.writeFileSync(target, 'original', 'utf8');

    const txm = new WriteTransactionManager({ dir: path.join(dir, 'txn') });
    const tx = txm.begin({ target, data: 'committed-new-content' });

    // 反例核心：让回滚末段的 WAL 追加抛 ENOSPC。
    //   修复前该 ENOSPC 原样穿透 ⇒ code === 'ENOSPC' ⇒ 上层 rollbackFailed=false。
    const origAppend = txm._appendWal.bind(txm);
    txm._appendWal = function (record) {
      if (record && record.status === 'rolled_back') {
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      }
      return origAppend(record);
    };

    let caught = null;
    try {
      txm.rollback(tx);
    } catch (err) {
      caught = err;
    }
    check('A3a rollback 抛出错误且 code === ROLLBACK_FAILED（修复前是裸 ENOSPC）',
      caught && caught.code === 'ROLLBACK_FAILED', caught ? caught.code : 'no throw');
    check('A3b 原始错误挂在 cause 上（可追溯，不吞掉根因）',
      caught && caught.cause && caught.cause.code === 'ENOSPC');
    check('A3c 错误消息保留原始描述', caught && /ENOSPC/.test(caught.message));

    // 反向对照①：ROLLBACK_HASH_MISMATCH 必须原样重抛，不得被二次包装
    txm._appendWal = origAppend;
    const tx2 = txm.begin({ target, data: 'another-content' });
    tx2.originalHash = 'deadbeef'.repeat(8);
    let caught2 = null;
    try { txm.rollback(tx2); } catch (err) { caught2 = err; }
    check('A3d 反向对照：ROLLBACK_HASH_MISMATCH 原样上抛（不被包成 ROLLBACK_FAILED）',
      caught2 && caught2.code === 'ROLLBACK_HASH_MISMATCH', caught2 ? caught2.code : 'no throw');

    // 反向对照②：正常回滚路径不变
    fs.writeFileSync(target, 'original', 'utf8');
    const tx3 = txm.begin({ target, data: 'third-content' });
    let ok3 = false;
    try { ok3 = txm.rollback(tx3); } catch { ok3 = false; }
    check('A3e 反向对照：正常回滚仍返回 true 且目标字节还原',
      ok3 === true && fs.readFileSync(target, 'utf8') === 'original');
  }

  /* ============ A5：归档读盘瞬态失败必须 fail-closed ============ */
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-arc-'));
    const arc = new ExperiencesArchive(dir);

    const appended = arc.append({ recordType: 'window_archive', payload: { note: 'A5 baseline' }, windowNo: 1 });
    check('A5a 前置：基线记录顺利落盘', appended && appended.ok !== false, JSON.stringify(appended));

    // 反例核心：mock readAllWithDiagnostics 返回 readError（等同 EBUSY/EACCES 走进 catch）。
    //   ⚠️ 必须先清缓存 —— 否则走的是缓存命中路径，压根到不了读盘分支（那就成了测别的东西）。
    arc._invalidateCaches();
    const origRead = arc.readAllWithDiagnostics.bind(arc);
    arc.readAllWithDiagnostics = function () {
      return {
        records: [],
        diagnostics: {
          totalLines: 0, validCount: 0, skippedCount: 0,
          readError: 'EBUSY: resource busy or locked',
          errors: [{ lineNumber: 0, snippet: '', error: 'EBUSY' }],
        },
      };
    };
    const state = arc._getValidatedAppendState();
    check('A5b 读盘失败时返回 valid:false / ARCHIVE_READ_FAILED（修复前是 valid:true 空归档）',
      state.valid === false && state.reason === 'ARCHIVE_READ_FAILED', JSON.stringify(state));
    arc.readAllWithDiagnostics = origRead;

    // 反向对照：真正空的归档仍必须 valid:true（不误伤首启）
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-arc2-'));
    const arc2 = new ExperiencesArchive(dir2);
    const emptyState = arc2._getValidatedAppendState();
    check('A5c 反向对照：真正不存在的归档仍返回 valid:true（不误伤首启）',
      emptyState.valid === true, JSON.stringify(emptyState));

    // A5 关联：records 被清空但 .anchor.json 仍在 → 必须 fail-closed
    const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-arc3-'));
    const arc3 = new ExperiencesArchive(dir3);
    arc3.append({ recordType: 'window_archive', payload: { note: 'A5 anchor case 1' }, windowNo: 1 });
    arc3.append({ recordType: 'window_archive', payload: { note: 'A5 anchor case 2' }, windowNo: 2 });
    const p3 = path.join(dir3, 'experiences.jsonl');
    const anchorExists = fs.existsSync(p3 + '.anchor.json');
    fs.writeFileSync(p3, '', 'utf8');
    arc3._invalidateCaches();
    const st3 = arc3._getValidatedAppendState();
    check('A5d 记录清空但锚点仍在 → ARCHIVE_ANCHOR_WITHOUT_RECORDS（修复前是 valid:true）',
      anchorExists && st3.valid === false && st3.reason === 'ARCHIVE_ANCHOR_WITHOUT_RECORDS',
      JSON.stringify(st3));

    // 反向对照：锚点本身坏掉 → 报 CORRUPTED 而不是 WITHOUT_RECORDS
    const dir4 = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-arc4-'));
    const arc4 = new ExperiencesArchive(dir4);
    arc4.append({ recordType: 'window_archive', payload: { note: 'A5 corrupt case' }, windowNo: 1 });
    const p4 = path.join(dir4, 'experiences.jsonl');
    fs.writeFileSync(p4, '', 'utf8');
    fs.writeFileSync(p4 + '.anchor.json', '{ not-json', 'utf8');
    arc4._invalidateCaches();
    const st4 = arc4._getValidatedAppendState();
    check('A5e 反向对照：锚点损坏报 ARCHIVE_ANCHOR_CORRUPTED（与「记录丢失」分开）',
      st4.valid === false && st4.reason === 'ARCHIVE_ANCHOR_CORRUPTED', JSON.stringify(st4));
  }

  /* ============ A5c：_appendCache 必须填 anchorRaw，缓存真的能命中 ============ */
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-cache-'));
    const arc = new ExperiencesArchive(dir);
    arc.append({ recordType: 'window_archive', payload: { note: 'cache case 1' }, windowNo: 1 });
    arc.append({ recordType: 'window_archive', payload: { note: 'cache case 2' }, windowNo: 2 });

    check('A5f _appendCache 里必须有 anchorRaw —— 否则缓存永不命中（关联 P3）',
      arc._appendCache && Object.prototype.hasOwnProperty.call(arc._appendCache, 'anchorRaw'),
      JSON.stringify(Object.keys(arc._appendCache || {})));

    // 行为断言（比「字段存在」更强）：命中缓存时不得再全量读盘
    let readCount = 0;
    const origRead = arc.readAllWithDiagnostics.bind(arc);
    arc.readAllWithDiagnostics = function () { readCount++; return origRead(); };
    const st = arc._getValidatedAppendState();
    arc.readAllWithDiagnostics = origRead;
    check('A5g 第二次校验命中缓存、零全量读盘（修复前 readCount 恒为 1）',
      st.valid === true && readCount === 0, 'readCount=' + readCount);
  }

  /* ============ A6：Replay 必须放行 legacy 记录 ============ */
  {
    const { validateArchiveRecord, isLegacyAdaptedRecord } = require(path.join(ROOT, 'src', 'archive-integrity'));
    const { normalizeArchiveRecord } = require(path.join(ROOT, 'src', 'experience-schema'));

    const legacyRecord = {
      recordType: 'window_archive',
      sourceSchema: 'v0.9.3',
      payload: { summary: '早期窗口', windowNo: 1 },
      windowNo: 1,
      timestamp: Date.now(),
    };
    const norm = normalizeArchiveRecord(legacyRecord) || legacyRecord;
    const adapted = isLegacyAdaptedRecord(norm);
    const withoutAllow = validateArchiveRecord(norm);
    const withAllow = validateArchiveRecord(norm, { allowLegacy: true });
    check('A6a 前置：该样例确实命中 isLegacyAdaptedRecord（否则本段无判别力）',
      adapted === true, String(adapted));
    check('A6b 不放行 legacy 时恒报 MISSING_OR_INVALID_SCHEMA_VERSION（复现原 Fail-Stop 根因）',
      withoutAllow.valid === false && withoutAllow.reason === 'MISSING_OR_INVALID_SCHEMA_VERSION',
      JSON.stringify(withoutAllow));
    check('A6c 放行 legacy 后同一条记录通过（修复后 replay 不再熔断）',
      withAllow.valid === true, JSON.stringify(withAllow));

    // 源码级钉住：replay 用两段式判据，且拒绝 LEGACY_UNKNOWN
    const svcSrc = fs.readFileSync(path.join(ROOT, 'src', 'research-service.js'), 'utf8');
    check('A6d research-service 的 replay 校验已传 allowLegacy（不再裸调）',
      /const allowLegacy = legacyAdapted && normalized\.legacyStatus !== 'LEGACY_UNKNOWN'/.test(svcSrc)
      && /validateArchiveRecord\(normalized, allowLegacy \? \{ allowLegacy: true \} : undefined\)/.test(svcSrc));
    check('A6e 且 LEGACY_UNKNOWN 被显式排除（不拿「不认识」当「合法」）',
      /legacyStatus !== 'LEGACY_UNKNOWN'/.test(svcSrc));
  }

  /* ============ B1：无密钥本地端点 ready ============ */
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-b1-'));
    const localBrain = new Brain(dir, {
      provider: 'local',
      baseURL: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      model: 'qwen2.5:3b',
    });
    check('B1a provider=local + 空 Key 时 ready === true（修复前恒 false）',
      localBrain.ready === true, String(localBrain.ready));

    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-b1b-'));
    const localByUrl = new Brain(dir2, {
      baseURL: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      model: 'qwen2.5:3b',
    });
    check('B1b 未标 provider 但 baseURL 是回环本机时同样放行（判据与 connections 同源）',
      localByUrl.ready === true, String(localByUrl.ready));

    // 反向对照：公网端点空 Key 必须仍然 false —— 绝不放宽
    const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-b1c-'));
    const cloudBrain = new Brain(dir3, {
      provider: 'deepseek',
      baseURL: 'https://api.deepseek.com',
      apiKey: '',
      model: 'deepseek-chat',
    });
    check('B1c 反向对照：公网端点空 Key 仍 ready === false（安全边界未被放宽）',
      cloudBrain.ready === false, String(cloudBrain.ready));

    const dir4 = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-b1d-'));
    const cloudWithKey = new Brain(dir4, {
      provider: 'deepseek',
      baseURL: 'https://api.deepseek.com',
      apiKey: 'sk-test-key',
      model: 'deepseek-chat',
    });
    check('B1d 反向对照：公网端点有 Key 仍 true（原路径不变）',
      cloudWithKey.ready === true);
  }

  /* ============ B2：自主拟稿不得本地回落 + 门禁 fail-closed ============ */
  {
    // ① 源码级：三处自主拟稿必须显式传 allowLocalFallback，且读同一个配置开关
    const draftSrc = fs.readFileSync(path.join(ROOT, 'src', 'brain-autonomous-draft.js'), 'utf8');
    const callCount = (draftSrc.match(/b\.api\.complete\(/g) || []).length;
    const passCount = (draftSrc.match(/allowLocalFallback: Boolean\(b\.cfg && b\.cfg\.deferCloseWindowOnLocalFallback === false\)/g) || []).length;
    check('B2a 三处自主拟稿 complete() 全部显式传 allowLocalFallback（修复前 0 处）',
      callCount === 3 && passCount === 3, `calls=${callCount} passed=${passCount}`);

    // ② 行为级：本地备用 + 未显式放行 ⇒ 必须抛 LOCAL_FALLBACK_DEFERRED 且备用零调用
    const cloudPrimary = mockAdapter('deepseek', 'https://api.deepseek.com', () => {
      const e = new Error('503'); e.retryable = true; throw e;
    });
    const localSecondary = mockAdapter('local', 'http://127.0.0.1:11434/v1');
    const fb = createFallbackAdapter({
      primary: cloudPrimary,
      secondary: localSecondary,
      breaker: createCircuitBreaker({ failureThreshold: 5, cooldownMs: 30000 }),
    });

    // 核心反例：**完全不传** allowLocalFallback（正是修复前自主拟稿的写法）
    let noOptErr = null;
    try {
      await fb.complete([{ role: 'user', content: 'x' }], { maxTokens: 10 });
    } catch (err) { noOptErr = err; }
    check('B2b 漏传 allowLocalFallback 时本地回落被拦（fail-closed，修复前会静默用本地）',
      noOptErr && noOptErr.code === 'LOCAL_FALLBACK_DEFERRED',
      noOptErr ? noOptErr.code : 'no throw');
    check('B2c 被拦时本地备用零调用', localSecondary.completeCalls === 0,
      'calls=' + localSecondary.completeCalls);

    // 反向对照：显式 allowLocalFallback: true 时仍正常本地回落
    const okRes = await fb.complete([{ role: 'user', content: 'y' }], { maxTokens: 10, allowLocalFallback: true });
    check('B2d 反向对照：显式 allowLocalFallback=true 时正常回落到本地',
      okRes && okRes.text === 'ok-local' && localSecondary.completeCalls === 1,
      JSON.stringify(okRes && okRes.text));

    // 反向对照：云端备用不受本地门禁影响
    const cloudPrimary2 = mockAdapter('deepseek', 'https://api.deepseek.com', () => {
      const e = new Error('503'); e.retryable = true; throw e;
    });
    const cloudSecondary2 = mockAdapter('custom', 'https://backup.example.com/v1');
    const fbCloud = createFallbackAdapter({
      primary: cloudPrimary2,
      secondary: cloudSecondary2,
      breaker: createCircuitBreaker({ failureThreshold: 5, cooldownMs: 30000 }),
    });
    const cloudRes = await fbCloud.complete([{ role: 'user', content: 'z' }], { maxTokens: 10 });
    check('B2e 反向对照：云端备用（isSecondaryLocal=false）行为 100% 不变',
      cloudRes && cloudRes.text === 'ok-custom' && cloudSecondary2.completeCalls === 1,
      JSON.stringify(cloudRes && cloudRes.text));
  }

  /* ============ B3：回落计费按实际执行 provider + 命中率经 normalizeUsage ============ */
  {
    // 主端点失败 → 回落本地，本地返回 OpenAI 标准格式 usage
    const primary = mockAdapter('deepseek', 'https://api.deepseek.com', () => {
      const e = new Error('503'); e.retryable = true; throw e;
    });
    const secondary = mockAdapter('local', 'http://127.0.0.1:11434/v1', () => ({
      text: 'local-answer',
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 200,
        total_tokens: 1200,
        prompt_tokens_details: { cached_tokens: 800 },
      },
    }));
    const fb = createFallbackAdapter({
      primary, secondary,
      breaker: createCircuitBreaker({ failureThreshold: 5, cooldownMs: 30000 }),
    });

    const res = await fb.complete([{ role: 'user', content: 'q' }], { maxTokens: 10, allowLocalFallback: true });
    check('B3a 回落结果透出 executedProvider=local（修复前无此字段）',
      res && res.executedProvider === 'local', JSON.stringify(res && res.executedProvider));

    // 端到端：Brain 计费必须为 0（本地 Ollama 免费），不得按 deepseek 单价记账
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-b3-'));
    const brain = new Brain(dir, {
      provider: 'deepseek', baseURL: 'https://api.deepseek.com', apiKey: 'sk-test',
      model: 'deepseek-chat',
    });
    /* 🔴 必须显式配价，否则 cost 恒为 0，B3b 就成了恒真断言（假绿）。
     *   配价之后这条才有判别力：修复前它会按这套 deepseek 单价算出真实金额。 */
    const TEST_PRICE = {
      pricingVersion: 'test-price-v1',
      peak: { hit: 0.5, miss: 4, out: 12 },
      valley: { hit: 0.25, miss: 2, out: 6 },
    };
    brain.cfg.price = TEST_PRICE;
    const costBefore = Number(brain.stats.cost) || 0;
    brain.track(res.usage, false, 'chat', res.executedProvider);
    const costAfter = Number(brain.stats.cost) || 0;
    check('B3b 回落到 local 时成本增量为 0（修复前会按 deepseek 单价记出假账单）',
      costAfter - costBefore === 0, `before=${costBefore} after=${costAfter}`);

    // 反证：同一份 usage 若按主配置计费（修复前的行为）确实不为 0 —— 证明上一条有判别力
    const dirProbe = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-b3probe-'));
    const brainProbe = new Brain(dirProbe, {
      provider: 'deepseek', baseURL: 'https://api.deepseek.com', apiKey: 'sk-test',
      model: 'deepseek-chat',
    });
    brainProbe.cfg.price = TEST_PRICE;
    brainProbe.track(res.usage, false, 'chat');   // 修复前语义：恒按主配置
    check('B3b2 反证：同一 usage 按主配置计费确实 > 0（证明 B3b 不是恒真）',
      Number(brainProbe.stats.cost) > 0, 'probeCost=' + brainProbe.stats.cost);

    const lastHistory = brain.stats.history[brain.stats.history.length - 1];
    check('B3c OpenAI prompt_tokens_details.cached_tokens 正确计入缓存命中（修复前 hit 恒 0）',
      lastHistory && lastHistory.hit === 800, JSON.stringify(lastHistory));
    check('B3d 且未命中数不再被误算',
      lastHistory && lastHistory.miss === 0, JSON.stringify(lastHistory));

    // 反向对照：主路正常时 executedProvider 缺省 ⇒ 与改动前同行为
    const primaryOk = mockAdapter('deepseek', 'https://api.deepseek.com', () => ({
      text: 'cloud-answer',
      usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 60, prompt_cache_miss_tokens: 40, completion_tokens: 10 },
    }));
    const fb2 = createFallbackAdapter({
      primary: primaryOk, secondary: null,
      breaker: createCircuitBreaker({ failureThreshold: 5, cooldownMs: 30000 }),
    });
    const res2 = await fb2.complete([{ role: 'user', content: 'q' }], { maxTokens: 10 });
    check('B3e 反向对照：主路正常时返回值不带 executedProvider（行为不变）',
      !res2.executedProvider, JSON.stringify(res2.executedProvider));
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'v222ab-b3b-'));
    const brain2 = new Brain(dir2, {
      provider: 'deepseek', baseURL: 'https://api.deepseek.com', apiKey: 'sk-test',
      model: 'deepseek-chat',
    });
    brain2.cfg.price = TEST_PRICE;
    brain2.track(res2.usage, false, 'chat');
    const h2 = brain2.stats.history[brain2.stats.history.length - 1];
    check('B3f 反向对照：DeepSeek 原生字段仍按原口径统计（hit=60 miss=40）',
      h2 && h2.hit === 60 && h2.miss === 40, JSON.stringify(h2));
    check('B3g 反向对照：主路有成本时照常累加（不因误判 local 而归零）',
      Number(brain2.stats.cost) > 0, 'cost=' + brain2.stats.cost);
  }

  /* ============ B4 / B5 / B6：渲染层源码级接线断言 ============ */
  {
    // B4 衣橱：只有上下装/连衣裙走 planOutfit，其余槽位直接 wardrobeSet
    const wdSrc = fs.readFileSync(path.join(ROOT, 'ui-wardrobe.js'), 'utf8');
    check('B4a 衣橱非互斥槽位不再走 planOutfit（否则 hair/发饰/颈饰恒空计划）',
      /MUTEX_SLOTS = \['dress', 'top', 'bottom'\]/.test(wdSrc)
      && /MUTEX_SLOTS\.includes\(slot\.id\)/.test(wdSrc)
      && /\[\{ slot: slot\.id, itemId: it\.id \}\]/.test(wdSrc));
    check('B4b 且 planOutfit 仍只服务互斥槽位（既有函数签名零改动）',
      /planOutfit\(cat\.equip, target\)/.test(wdSrc));

    // B5 框选窗：capture/stage 必须包在 try 内、finish 在 finally、closePicker 走 Promise.catch 兜底
    const vpSrc = fs.readFileSync(path.join(ROOT, 'vision-picker.js'), 'utf8');
    check('B5a 框选窗 closePicker 的异步 rejection 能进 window.close() 兜底',
      /Promise\.resolve\(api\.vision\.closePicker\(\)\)/.test(vpSrc)
      && /closePromise\.catch\(/.test(vpSrc));
    check('B5b capture/stage 失败不会跳过关窗（finally 里调用 finish）',
      /finally \{\s*finish\(\);/.test(vpSrc));
    check('B5c 异常时仍有 ipc_error 回执（不静默吞掉）',
      /errorType: 'ipc_error'/.test(vpSrc));

    // B6 确认卡片：显隐通知 + pet.js 双向接线 + 扩窗纳入 #agentConfirm
    const acSrc = fs.readFileSync(path.join(ROOT, 'ui-agent-confirm.js'), 'utf8');
    const petSrc = fs.readFileSync(path.join(ROOT, 'pet.js'), 'utf8');
    check('B6a 确认卡片在 show/hide 时都发出显隐通知',
      /notifyVisibility\(true\)/.test(acSrc) && /notifyVisibility\(false\)/.test(acSrc));
    check('B6b pet.js 接到通知后联动 syncPanelViewport 与 syncMotionPriority',
      /onVisibilityChange: \(\) => \{/.test(petSrc)
      && /syncPanelViewport\(\);/.test(petSrc) && /syncMotionPriority\(\);/.test(petSrc));
    check('B6c syncPanelViewport 已把 #agentConfirm 可见态纳入扩窗判断',
      /getElementById\('agentConfirm'\)/.test(petSrc)
      && /acEl && !acEl\.classList\.contains\('hidden'\)/.test(petSrc));
  }

  console.log('');
  if (failures > 0) {
    console.error(`v222-batch-ab-remediation: FAIL=${failures}, PASS=${pass}`);
    process.exit(1);
  }
  console.log(`v222-batch-ab-remediation: PASS=${pass}, FAIL=0`);
  console.log('ASSERT total=' + (pass + failures) + ' passed=' + pass + ' failed=' + failures);
})();
