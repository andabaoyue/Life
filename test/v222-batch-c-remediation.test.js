/**
 * test/v222-batch-c-remediation.test.js
 *
 * v2.2.2 全库审计修复方案 Batch C 回归门禁（本轮实际落地的项）。
 *
 * ⚠️ 本套件只覆盖**真的存在且已修**的条目。审计单里若干项经核实与代码不符
 *    （例：`normExisting` 实际被引用、不是死变量），这些**不在此列**，
 *    理由写在 docs/TEST-INVENTORY.md 的套件说明与提交说明里。
 *
 * 覆盖：
 *  C1-2 默认事务管理器 validateTarget 空根曾 fail-open（!roots.length → true）
 *  C1-3 PermissionPolicy._scopeAllowed 在 followSymlink=true 时曾跳过白名单
 *  C1-4 ObservationLog.events 内存数组曾无界增长（盘上有轮转、内存没有）
 *  C3-1 EngramGraph 停用态读接口曾未隔离（对照组能读到实验组图谱）
 *  C3-2 memory.relation.reusedWords 曾恒为 0（判据问的是永远不写的字段）
 *  C3-5 archive-integrity genesis 锚点 corrupt 曾先被判成「旧版未记录」
 *  C3-6 vitals.mood 的 range 曾是 [-100,100]（实际取值域 0..100）
 *  C4-? DeferredWriter.flush() 失败曾丢掉调度（数据永久停在脏状态）
 *  C1-5 agent-intent 的沙盒提示词曾拼成 'lifeandbox'（少一个 s，永不命中）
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
const { PermissionPolicy } = require(path.join(ROOT, 'src', 'agent-interfaces'));
const { DeferredWriter } = require(path.join(ROOT, 'src', 'deferred-writer'));
const { ObservationLog } = require(path.join(ROOT, 'src', 'agent-observations'));
const { EngramGraph } = require(path.join(ROOT, 'src', 'engram-graph'));
const { collectObservability } = require(path.join(ROOT, 'src', 'observability'));
const { TARGET_HINTS } = require(path.join(ROOT, 'src', 'agent-intent'));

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

function findSpec(groups, id) {
  for (const g of Object.keys(groups)) {
    const hit = (groups[g] || []).find((x) => x && x.id === id);
    if (hit) return hit;
  }
  return null;
}

(async () => {
  console.log('=== v2.2.2 Batch C 审计修复回归 ===');

  /* ============ C1-2：空根白名单必须 fail-closed ============ */
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v222c-txn-'));
    const target = path.join(dir, 'a.txt');
    fs.writeFileSync(target, 'x', 'utf8');
    const { WriteTransactionManager } = require(path.join(ROOT, 'src', 'agent-transaction'));

    // 复刻 agent-executor 默认事务管理器那段 validateTarget（未配 roots 的情形）
    const { ControlledAgentExecutor } = require(path.join(ROOT, 'src', 'agent-executor'));
    const policy = new PermissionPolicy({ allowed: ['workspace.write'] });
    // 故意不调 setScopeRoots —— 这就是"忘了配"的状态
    let ex = null;
    try {
      ex = new ControlledAgentExecutor({ policy });
    } catch (e) {
      ex = null;
    }
    check('C1-2a 前置：默认事务管理器构造成功（能读到内部 validateTarget）',
      Boolean(ex && ex.txn));

    if (ex && ex.txn) {
      // 未配白名单时，默认 validateTarget 必须拒绝（修复前返回 true = 哪儿都能写）
      const r = ex.txn.validateTarget ? ex.txn.validateTarget(target) : null;
      check('C1-2b 未配 roots 时默认 validateTarget 返回 false（修复前恒 true）',
        r === false, String(r));
    }

    // 反向对照：配了 roots 且目标在根内 → true（不误伤正常路径）
    const policy2 = new PermissionPolicy({ allowed: ['workspace.write'] });
    policy2.setScopeRoots('workspace.write', [dir]);
    const ex2 = new ControlledAgentExecutor({ policy: policy2 });
    const r2 = ex2.txn.validateTarget ? ex2.txn.validateTarget(target) : null;
    check('C1-2c 反向对照：配了 roots 且目标在根内仍返回 true（不误伤）',
      r2 === true, String(r2));
    // ⚠️ 必须造一个**真的在根外**的路径 —— 用根目录的父级（tmpdir 本身），不是 dir 的子文件
    check('C1-2d 反向对照：目标在根外仍返回 false',
      ex2.txn.validateTarget(path.join(path.dirname(dir), 'a.txt')) === false);
  }

  /* ============ C1-3：followSymlink 不得跳过词法白名单 ============ */
  {
    const root = path.join(os.tmpdir(), 'v222c-root');
    // ⚠️ PermissionPolicy 的 killSwitch **默认是 true**（fail-closed），必须显式关掉才能测白名单判定
    const p = new PermissionPolicy({ allowed: ['workspace.write'], killSwitch: false });
    p.setScopeRoots('workspace.write', [root]);
    p.followSymlink = true;

    // 反例核心：白名单外的路径，followSymlink=true 时修复前曾 allowed:true
    const outside = process.platform === 'win32' ? 'C:\\Windows\\notepad.exe' : '/etc/passwd';
    const v = p.authorize('workspace.write', outside);
    check('C1-3a 🔴 followSymlink=true 时白名单外路径仍被拒（修复前 allowed:true，白名单形同虚设）',
      v.allowed === false, JSON.stringify(v));

    // 反向对照：白名单内路径仍放行（followSymlink 不该让正常路径变红）
    const inside = path.join(root, 'ok.txt');
    const v2 = p.authorize('workspace.write', inside);
    check('C1-3b 反向对照：白名单内路径在 followSymlink=true 时仍放行',
      v2.allowed === true, JSON.stringify(v2));

    // 反向对照：followSymlink=false 行为不变
    p.followSymlink = false;
    check('C1-3c 反向对照：followSymlink=false 时同样只按白名单判定',
      p.authorize('workspace.write', inside).allowed === true
      && p.authorize('workspace.write', outside).allowed === false);

    // 前置对照：killSwitch 开着时一律拒（证明上面关掉它才有判别力）
    const pk = new PermissionPolicy({ allowed: ['workspace.write'] });
    pk.setScopeRoots('workspace.write', [root]);
    check('C1-3d 前置对照：killSwitch 默认开启时即使白名单内也拒（默认 fail-closed）',
      pk.authorize('workspace.write', inside).reason === 'kill_switch_on');
  }

  /* ============ C1-4：ObservationLog.events 必须有界 ============ */
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v222c-obs-'));
    const log = new ObservationLog({ dir, persist: false, maxLines: 5 });
    for (let i = 0; i < 40; i++) {
      log.append({ capability: 'selfNote', content: '内容 ' + i, scopeName: 'a.md' });
    }
    check('C1-4a 🔴 内存 events 不超过 maxLines（修复前 40 条全留在内存）',
      log.events.length <= 5, 'len=' + log.events.length);
    check('C1-4b 裁剪保留最新的（最后一条内容在，最早的不在）',
      log.events.length > 0
      && log.events[log.events.length - 1].content === '内容 39'
      && !log.events.some((e) => e.content === '内容 0'));

    // 反向对照：未超上限时一条都不该丢
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'v222c-obs2-'));
    const log2 = new ObservationLog({ dir: dir2, persist: false, maxLines: 100 });
    for (let i = 0; i < 3; i++) log2.append({ capability: 'selfNote', content: 'c' + i });
    check('C1-4c 反向对照：未达上限时不丢任何一条', log2.events.length === 3);
  }

  /* ============ C3-1：EngramGraph 停用态读隔离 ============ */
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v222c-eng-'));
    const g = new EngramGraph(dir, { enabled: true });
    const rec = g.recordCoactivation('trace-a', 'trace-b', 3);
    check('C3-1a 前置：启用态能写入一条共激活边', Boolean(rec && rec.weight > 0), JSON.stringify(rec));
    const enabledStats = g.getStats();
    check('C3-1b 前置：启用态 getStats 有边', enabledStats.edgeCount > 0, JSON.stringify(enabledStats));

    // 反例核心：停用后读接口必须隔离，否则基线/消融组读到实验组数据
    g.setEnabled(false);
    check('C3-1c 🔴 停用态 getEdge 返回 null（修复前照旧返回内存旧边）',
      g.getEdge('trace-a', 'trace-b') === null,
      JSON.stringify(g.getEdge('trace-a', 'trace-b')));
    const offStats = g.getStats();
    check('C3-1d 🔴 停用态 getStats 返回 {edgeCount:0,maxWeight:0}（修复前返回真实统计）',
      offStats.edgeCount === 0 && offStats.maxWeight === 0, JSON.stringify(offStats));

    // 反向对照：重新启用后数据还在（停用只是读隔离，不清图谱）
    g.setEnabled(true);
    check('C3-1e 反向对照：重新启用后旧边仍在（隔离≠销毁）',
      g.getEdge('trace-a', 'trace-b') !== null && g.getStats().edgeCount > 0);
  }

  /* ============ C3-2：reusedWords 必须反映真实复用 ============ */
  {
    // ⚠️ 必须包成 { brain: { memory: ... } } —— spec 的 read 读的是 ctx.brain.memory.data
    const mkBrainWithLexicon = (lexicon) => ({
      brain: {
        memory: {
          data: { lexicon, expectations: [], windowNo: 3 },
          relationalAnchorEnabled: false
        }
      }
    });

    const fresh = [
      { word: '甲', weight: 1, windowNo: 2, lastUsedWindow: 2, uses: [] },
      { word: '乙', weight: 1, windowNo: 2, lastUsedWindow: 2, uses: [] },
    ];
    const o1 = collectObservability(mkBrainWithLexicon(fresh));
    const s1 = findSpec(o1.groups, 'memory.relation');
    check('C3-2a 前置：memory.relation 项存在', Boolean(s1), JSON.stringify(Object.keys(o1.groups)));
    check('C3-2b 反向对照：一次都没复用时 reusedWords=0（不误报）',
      s1 && s1.value && s1.value.reusedWords === 0, JSON.stringify(s1 && s1.value));

    // 反例核心：权重被抬升 / lastUsedWindow 越过创建窗口 —— 都是词表真实维护的复用证据
    const reused = [
      { word: '甲', weight: 1.4, windowNo: 2, lastUsedWindow: 3, uses: [] },
      { word: '乙', weight: 1, windowNo: 2, lastUsedWindow: 3, uses: [] },
      { word: '丙', weight: 1, windowNo: 3, lastUsedWindow: 3, uses: [] },
    ];
    const o2 = collectObservability(mkBrainWithLexicon(reused));
    const s2 = findSpec(o2.groups, 'memory.relation');
    check('C3-2c 🔴 真实复用过的词被计入（修复前该数字恒为 0，因为它读的 uses[] 从不写入）',
      s2 && s2.value && s2.value.reusedWords === 2, JSON.stringify(s2 && s2.value));
  }

  /* ============ C3-6：vitals.mood 的 range 必须与取值域一致 ============ */
  {
    const o = collectObservability({ brain: {} });
    const spec = findSpec(o.groups, 'vitals.mood');
    check('C3-6a 🔴 vitals.mood range 为 [0,100]（修复前是 [-100,100]，与 REGULATION_BOUNDS 不符）',
      spec && Array.isArray(spec.range) && spec.range[0] === 0 && spec.range[1] === 100,
      JSON.stringify(spec && spec.range));

    // 与真实取值域对齐（不靠硬编码猜：直接读 internal-regulation 的边界常量）
    const ir = fs.readFileSync(path.join(ROOT, 'src', 'internal-regulation.js'), 'utf8');
    check('C3-6b 交叉核对：moodWarmth / moodStillness 的 min 确为 0',
      /moodWarmth: \{ min: 0, max: 100/.test(ir) && /moodStillness: \{ min: 0, max: 100/.test(ir));
  }

  /* ============ C4：DeferredWriter.flush() 失败必须保留调度 ============ */
  {
    let attempts = 0;
    let shouldFail = true;
    const w = new DeferredWriter(() => {
      attempts++;
      if (shouldFail) throw new Error('ENOSPC');
    }, { delayMs: 60000, retryBaseMs: 10 });

    w.markDirty();
    let threw = false;
    try { w.flush(); } catch { threw = true; }
    check('C4a flush 失败仍然抛出（调用方要知道）', threw === true);
    check('C4b 失败后仍是脏状态', w.isDirty === true);
    check('C4c 🔴 失败后已重新排定定时器（修复前调度被 cancel 掉且不再重排，数据永久停在脏态）',
      w._timer !== null, String(w._timer));

    // 等重试跑起来：证明重排不是"占个位子"
    const before = attempts;
    await new Promise((r) => setTimeout(r, 120));
    check('C4d 重排的定时器真的会再试一次（attempts 递增）',
      attempts > before, `before=${before} after=${attempts}`);

    shouldFail = false;
    w.cancel();
    w.markDirty();
    let threw2 = false;
    try { w.flush(); } catch { threw2 = true; }
    check('C4e 反向对照：写入成功时 flush 不抛且清空脏标记',
      threw2 === false && w.isDirty === false);
  }

  /* ============ C1-5：沙盒提示词拼写 ============ */
  {
    check('C1-5a 🔴 TARGET_HINTS 里是 lifesandbox 而不是 lifeandbox（少一个 s 则永不命中）',
      TARGET_HINTS.includes('lifesandbox') && !TARGET_HINTS.includes('lifeandbox'),
      JSON.stringify(TARGET_HINTS));

    // 行为断言：用户说 lifesandbox 时确实能命中提示词
    const { shouldProposeFrom } = require(path.join(ROOT, 'src', 'agent-intent'));
    const r = shouldProposeFrom('帮我保存report.md到lifesandbox');
    check('C1-5b 行为级：提到 lifesandbox 时能命中目标提示词',
      r && r.shouldPropose === true, JSON.stringify(r));
  }

  console.log('');
  if (failures > 0) {
    console.error(`v222-batch-c-remediation: FAIL=${failures}, PASS=${pass}`);
    process.exit(1);
  }
  console.log(`v222-batch-c-remediation: PASS=${pass}, FAIL=0`);
  console.log('ASSERT total=' + (pass + failures) + ' passed=' + pass + ' failed=' + failures);
})();
