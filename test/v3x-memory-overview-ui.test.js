/**
 * test/v3x-memory-overview-ui.test.js — Phase 0A 设置页「我的记忆」只读全量视图门禁（15 项）
 *
 * 严格对应 PLAN-v3.x-capability-expansion-and-memory-evolution.md §2.3 & §五 Phase 0A：
 *   1. 复用 brain.memory.observationSnapshot() 映射窗口淡化状态与 traceSummary（零重算双口径）；
 *   2. schemas 严格区分 prompt_visible（ACTIVE && assimilationCount >= 2）、draft、superseded、expired；
 *   3. expectations（含 10/10 水位）、lexicon、relationalAnchors 精确只读投影；
 *   4. visitors.json 纯只读直读（无 peerVisitorStore、零 safeStorage），严格 9 字段白名单投影；
 *   5. 负对照：向 visitors.json 注入 token / tokenHash / credentialRef / secret / capabilities / notes / 情感分，断言零泄露；
 *   6. 文件缺失与损坏 JSON 容错安全返回 []，brain=null 空值兜底；
 *   7. 磁盘零写盘验证：调用前后 memory.json / stats.json / visitors.json 的 mtimeMs 与 SHA-256 逐字节不变，
 *      且不触发 memory.save() 与 touchLastSeen()；
 *   8. main.js 走 ipcGuard.handle('memory-overview')（守 SEC-01）、保留 memory-list / life-mechanisms 原样，preload.js 暴露 memoryOverview；
 *   9. D-005 纯只读 UI（index.html 4 个只读子标签、ui-settings.js 零 innerHTML 与零编辑/删除入口、ui-i18n.js 双语对称）；
 *  10. 3/3 变异检查捕获（删白名单过滤 / 篡改 promptVisible 阈值 >=1 / 删 observationSnapshot tier 映射）。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const {
  VISITOR_WHITELIST_KEYS,
  EXPECTATION_CAP,
  readVisitorsWhitelist,
  buildMemoryOverview
} = require(path.join(ROOT, 'src', 'main-memory-overview'));
const { Memory } = require(path.join(ROOT, 'src', 'memory'));
const { DEFAULTS } = require(path.join(ROOT, 'src', 'config'));

// 临时目录卫生：统一 v3x-mem-overview- 前缀并在退出时清空
const _tmpDirs = [];
function makeTmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v3x-mem-overview-'));
  _tmpDirs.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of _tmpDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log('PASS  ' + name);
  } else {
    failures++;
    console.error('FAIL  ' + name + (detail ? '  ' + detail : ''));
  }
}

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function buildFixture() {
  const dir = makeTmpDir();
  const mem = new Memory(dir, {
    ...DEFAULTS,
    persona: '测试人设',
    memoryDynamics: true,
    engramGraph: false,
    transactiveMemory: false
  });
  mem.data.windowNo = 11;
  mem.data.windows = [
    { no: 8, text: '用户事实：喜欢喝乌龙茶\n初澜经历：记住了这个习惯', t: 1796000000000 },
    { no: 9, text: '用户事实：晚上十点后会安静看书', t: 1796100000000 },
    { no: 10, text: '初澜经历：和阿查聊了半小时', t: 1796200000000 }
  ];
  mem.data.schemas = [
    {
      id: 'sch-01', domain: 'user_preference', statement: '用户偏爱安静的夜晚交流',
      status: 'ACTIVE', assimilationCount: 2, sourceWindows: [8, 10], createdWindow: 8, lastAssimilatedWindow: 10
    },
    {
      id: 'sch-02', domain: 'shared_pattern', statement: '单窗观察中的临时规律',
      status: 'ACTIVE', assimilationCount: 1, sourceWindows: [10], createdWindow: 10, lastAssimilatedWindow: 10
    },
    {
      id: 'sch-03', domain: 'world_context', statement: '已被新理解替代的旧规律',
      status: 'SUPERSEDED', assimilationCount: 2, sourceWindows: [6, 7], createdWindow: 6, lastAssimilatedWindow: 7, supersedes: null
    },
    {
      id: 'sch-04', domain: 'relational_norm', statement: '超时未同化的过期草案',
      status: 'EXPIRED', assimilationCount: 1, sourceWindows: [2], createdWindow: 2, lastAssimilatedWindow: 2
    }
  ];
  mem.data.expectations = [
    { id: 'exp-000001', kind: 'pledge', text: '周末一起整理歌单', source: 'user', messageId: 'm1', windowNo: 9, createdAt: 1796100000000, dueHint: '周末', status: 'open', outcome: null },
    { id: 'exp-000002', kind: 'external', text: '阿查来信交流', source: 'chulan', messageId: 'm2', windowNo: 7, createdAt: 1795900000000, dueHint: null, status: 'fulfilled', outcome: { at: 1796000000000, messageId: 'm3', note: '已如约来信', resolvedWindowNo: 8 } }
  ];
  mem.data.lexicon = [
    { word: '晚风频道', kind: 'coinage', gloss: '深夜安静聊天的状态', windowNo: 8, lastUsedWindow: 10, uses: ['m4', 'm5'], status: 'ACTIVE', weight: 1.4 }
  ];
  mem.data.relationalAnchors = [
    { id: 'anc-n1', kind: 'nickname', label: '小澜', gloss: '日常称呼', sourceMessageId: 'm1', firstWindowNo: 2, lastConfirmedWindow: 10, anchorWeight: 2.1 },
    { id: 'anc-r1', kind: 'reciprocity', outcomeStatus: 'fulfilled', source: 'user', text: '按时回来打招呼', sourceMessageId: 'm1', outcomeMessageId: 'm2', resolvedWindowNo: 9 }
  ];

  // 注册 3 条印痕以覆盖 observationSnapshot() 实时纯算
  mem.engramManager.registerTrace({ traceId: 'win-8', sourceWindowNo: 8, createdWindow: 8 });
  mem.engramManager.registerTrace({ traceId: 'win-9', sourceWindowNo: 9, createdWindow: 9 });
  mem.engramManager.registerTrace({ traceId: 'win-10', sourceWindowNo: 10, createdWindow: 10 });
  mem.save(true);

  // 写入 stats.json 与含敏感字段污染的 visitors.json
  fs.writeFileSync(path.join(dir, 'stats.json'), JSON.stringify({ lastSeenAt: 1796200000000 }), 'utf8');
  fs.writeFileSync(path.join(dir, 'visitors.json'), JSON.stringify({
    schemaVersion: 1,
    peers: {
      acha: {
        peerId: 'acha',
        displayName: '阿查',
        actorKind: 'external_agent',
        roleHint: '外部对话伙伴',
        interactionCount: 232,
        lastSeenAt: 1796250000000,
        lastSeenWindow: 11,
        status: 'active',
        // 以下均为恶意/敏感非白名单字段，绝不能透出主进程
        token: 'sk-leak-plain-token',
        tokenHash: 'sha256:deadbeef',
        credentialRef: 'cred:peer_acha',
        secret: 'top-secret-value',
        apiKey: 'fake-api-key',
        capabilities: ['peer.status.read', 'peer.message.send'],
        notes: '内部备注不应透出',
        affectionScore: 99
      },
      hajimi: {
        peerId: 'hajimi',
        displayName: '哈基米',
        actorKind: 'external_agent',
        roleHint: '虚拟歌姬访客',
        interactionCount: 3,
        lastSeenAt: 1796150000000,
        lastSeenWindow: 9,
        status: 'revoked',
        credentialRef: 'cred:peer_hajimi'
      }
    }
  }, null, 2), 'utf8');

  return { dir, mem };
}

/* ---------- 1-7: 核心只读聚合、复用 observationSnapshot、白名单与零写盘 ---------- */
{
  const { dir, mem } = buildFixture();
  let obsCalls = 0;
  let saveCalls = 0;
  let touchCalls = 0;
  const origObs = mem.observationSnapshot.bind(mem);
  const origSave = mem.save.bind(mem);
  mem.observationSnapshot = (...args) => { obsCalls++; return origObs(...args); };
  mem.save = (...args) => { saveCalls++; return origSave(...args); };

  const fakeBrain = {
    memory: mem,
    touchLastSeen: () => { touchCalls++; }
  };

  const memPath = path.join(dir, 'memory.json');
  const statsPath = path.join(dir, 'stats.json');
  const visPath = path.join(dir, 'visitors.json');

  const beforeMeta = [memPath, statsPath, visPath].map((p) => ({
    p,
    mtimeMs: fs.statSync(p).mtimeMs,
    hash: sha256File(p)
  }));

  const ov = buildMemoryOverview({ brain: fakeBrain, userDataDir: dir });

  const afterMeta = [memPath, statsPath, visPath].map((p) => ({
    p,
    mtimeMs: fs.statSync(p).mtimeMs,
    hash: sha256File(p)
  }));

  // 1. 复用 observationSnapshot()
  const directObs = origObs();
  check('1. 窗口记忆直接复用 observationSnapshot()，tier 与 summary 与内核零漂移',
    ov.ok === true
    && ov.readOnly === true
    && obsCalls === 1
    && ov.windows.length === 3
    && ov.windows.every((w) => w.tier === 'ACTIVE' || w.tier === 'FADING' || w.tier === 'DORMANT')
    && ov.traceSummary.ACTIVE === directObs.summary.ACTIVE
    && ov.traceSummary.FADING === directObs.summary.FADING
    && ov.traceSummary.DORMANT === directObs.summary.DORMANT);

  // 2. schemas 分层与 promptVisible 阈值
  const sById = new Map(ov.schemas.map((s) => [s.id, s]));
  check('2. schemas 严格区分 prompt_visible (assimilationCount>=2) / draft / superseded / expired',
    ov.schemaCounts.total === 4
    && ov.schemaCounts.promptVisible === 1
    && ov.schemaCounts.draft === 1
    && ov.schemaCounts.superseded === 1
    && ov.schemaCounts.expired === 1
    && sById.get('sch-01').promptVisible === true && sById.get('sch-01').stage === 'prompt_visible'
    && sById.get('sch-02').promptVisible === false && sById.get('sch-02').stage === 'draft'
    && sById.get('sch-03').promptVisible === false && sById.get('sch-03').stage === 'superseded'
    && sById.get('sch-04').promptVisible === false && sById.get('sch-04').stage === 'expired');

  // 3. expectations / lexicon / relationalAnchors 投影与水位
  check('3. expectations 水位、lexicon 与 relationalAnchors 准确只读投影且无内部标量',
    ov.expectationQuota.used === 2
    && ov.expectationQuota.cap === EXPECTATION_CAP
    && ov.expectationQuota.open === 1
    && ov.expectationQuota.fulfilled === 1
    && ov.lexicon.length === 1 && ov.lexicon[0].reused === true
    && !('useCount' in ov.lexicon[0]) && !('weight' in ov.lexicon[0])
    && ov.relationalAnchors.length === 2
    && !('anchorWeight' in ov.relationalAnchors[0])
    && !('sourceMessageId' in ov.relationalAnchors[0]));

  // 4. visitors 客观投影、排序与熟悉度计算
  check('4. visitors.json 直读投影（无需 peerVisitorStore），熟悉度与排序准确',
    ov.visitors.length === 2
    && ov.visitors[0].peerId === 'acha' && ov.visitors[0].familiarity === 'familiar' && ov.visitors[0].interactionCount === 232
    && ov.visitors[1].peerId === 'hajimi' && ov.visitors[1].familiarity === 'acquaintance' && ov.visitors[1].status === 'revoked');

  // 5. 负对照：敏感字段绝不透出主进程
  const forbiddenKeys = ['token', 'tokenHash', 'credentialRef', 'secret', 'apiKey', 'capabilities', 'notes', 'affectionScore'];
  const serializedVisitors = JSON.stringify(ov.visitors);
  const allKeysValid = ov.visitors.every((v) => {
    const ks = Object.keys(v);
    return ks.length === VISITOR_WHITELIST_KEYS.length
      && ks.every((k) => VISITOR_WHITELIST_KEYS.includes(k))
      && forbiddenKeys.every((fk) => !(fk in v));
  });
  check('5. 负对照：visitors 响应严格仅含 9 白名单字段，token/tokenHash/credentialRef/secret 零泄露',
    allKeysValid
    && !serializedVisitors.includes('sk-leak-plain-token')
    && !serializedVisitors.includes('deadbeef')
    && !serializedVisitors.includes('cred:peer_')
    && !serializedVisitors.includes('top-secret-value'));

  // 6. 零写盘验证：mtimeMs + SHA-256 零变化，save() 与 touchLastSeen() 零调用
  const diskUntouched = beforeMeta.every((b, idx) =>
    b.mtimeMs === afterMeta[idx].mtimeMs && b.hash === afterMeta[idx].hash);
  check('6. 严格只读零写盘：3 个数据文件 mtime 与 SHA-256 零变化且未触发 save()/touchLastSeen()',
    diskUntouched && saveCalls === 0 && touchCalls === 0);

  // 7. 空值兜底 & 损坏/缺失 visitors.json 容错
  const emptyDir = makeTmpDir();
  const badDir = makeTmpDir();
  fs.writeFileSync(path.join(badDir, 'visitors.json'), '{broken json', 'utf8');
  const nullBrainOv = buildMemoryOverview({ brain: null, userDataDir: dir });
  check('7. brain=null 空值兜底仍返回 ok:true 与只读 visitors；缺失/损坏 visitors.json 返回 []',
    nullBrainOv.ok === true
    && nullBrainOv.windows.length === 0
    && nullBrainOv.visitors.length === 2
    && readVisitorsWhitelist(emptyDir).length === 0
    && readVisitorsWhitelist(badDir).length === 0);
}

/* ---------- 8-12: IPC / Preload / UI / i18n 静态与结构契约 ---------- */
{
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const settingsSrc = fs.readFileSync(path.join(ROOT, 'ui-settings.js'), 'utf8');
  const i18nSrc = fs.readFileSync(path.join(ROOT, 'ui-i18n.js'), 'utf8');
  const overviewSrc = fs.readFileSync(path.join(ROOT, 'src', 'main-memory-overview.js'), 'utf8');

  // 8. IPC 接线与 SEC-01
  check('8. main.js 经 ipcGuard.handle 注册 memory-overview、保留 memory-list 与 life-mechanisms、零裸 ipcMain.handle',
    mainSrc.includes("ipcGuard.handle('memory-overview'")
    && mainSrc.includes("ipcGuard.handle('memory-list'")
    && mainSrc.includes("ipcGuard.handle('life-mechanisms'")
    && !/ipcMain\.handle\(\s*['"]memory-overview['"]/.test(mainSrc));

  // 9. preload.js 暴露 memoryOverview 且不引入密钥词（剥除注释后扫描可执行代码）
  const overviewCodeOnly = overviewSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  check('9. preload.js 暴露 memoryOverview 调用 memory-overview 且不触碰 safeStorage/凭据',
    preloadSrc.includes("memoryOverview: () => ipcRenderer.invoke('memory-overview')")
    && !overviewCodeOnly.includes('secure-credentials')
    && !overviewCodeOnly.includes('safeStorage')
    && !overviewCodeOnly.includes('writeFile'));

  // 10. index.html 4 个只读子标签且无编辑/删除按钮
  const memSecStart = htmlSrc.indexOf('<div class="psec" data-sec="memory">');
  const memSecEnd = htmlSrc.indexOf('<div class="psec" data-sec="tickets">', memSecStart);
  const memSecHtml = htmlSrc.slice(memSecStart, memSecEnd).replace(/<!--[\s\S]*?-->/g, '');
  check('10. index.html 记忆分区含 4 个只读子标签（windows/schemas/commitments/visitors）且无编辑/删除按钮',
    memSecStart > 0 && memSecEnd > memSecStart
    && memSecHtml.includes('data-mem-tab="windows"')
    && memSecHtml.includes('data-mem-tab="schemas"')
    && memSecHtml.includes('data-mem-tab="commitments"')
    && memSecHtml.includes('data-mem-tab="visitors"')
    && !/\b(delete|clear|remove|edit|reset)\b/i.test(memSecHtml));

  // 11. ui-settings.js 零 innerHTML 且不提供记忆写入口
  const memBlockStart = settingsSrc.indexOf('function renderMemWindows(');
  const memBlockEnd = settingsSrc.indexOf('function ticketStateTagText(', memBlockStart);
  const memBlock = settingsSrc.slice(memBlockStart, memBlockEnd);
  check('11. ui-settings.js 记忆全量视图零 innerHTML 且纯只读（无删除/清空/编辑交互）',
    memBlockStart > 0 && memBlockEnd > memBlockStart
    && !/innerHTML|outerHTML|insertAdjacentHTML/.test(memBlock)
    && memBlock.includes('api.memoryOverview'));

  // 12. ui-i18n.js 双语词条成对完整
  const requiredKeys = [
    'mem.tab.windows', 'mem.tab.schemas', 'mem.tab.commitments', 'mem.tab.visitors',
    'mem.summaryBar', 'mem.tier.ACTIVE', 'mem.tier.FADING', 'mem.tier.DORMANT',
    'mem.schema.empty', 'mem.schema.stage.prompt_visible', 'mem.schema.stage.draft',
    'mem.schema.stage.superseded', 'mem.schema.stage.expired',
    'mem.exp.title', 'mem.lex.title', 'mem.anchor.title', 'mem.visitor.empty'
  ];
  const allPaired = requiredKeys.every((k) => {
    const matches = i18nSrc.match(new RegExp("'" + k.replace(/\./g, '\\.') + "'\\s*:", 'g'));
    return matches && matches.length === 2;
  });
  check('12. ui-i18n.js 新增 mem.* 词条在中英双语字典中成对完整', allPaired);
}

/* ---------- 13-15: 3 项变异检查捕获（验证门禁具备真实判别力） ---------- */
function loadMutatedOverview(mutator) {
  const srcPath = path.join(ROOT, 'src', 'main-memory-overview.js');
  const orig = fs.readFileSync(srcPath, 'utf8');
  const mutated = mutator(orig);
  if (mutated === orig) throw new Error('MUTATION_NOT_APPLIED');
  const mod = { exports: {} };
  const localRequire = require('module').createRequire(srcPath);
  const fn = vm.runInNewContext(
    '(function(exports, require, module, __filename, __dirname) {\n' + mutated + '\n})',
    { console, process, Buffer, URL }
  );
  fn(mod.exports, localRequire, mod, srcPath, path.dirname(srcPath));
  return mod.exports;
}

{
  const { dir, mem } = buildFixture();
  const fakeBrain = { memory: mem };

  // 13. 变异 M1：删掉白名单投影，直接透出 raw 对象 -> 白名单守卫必捕获
  const m1 = loadMutatedOverview((src) => src.replace(
    /return \{\s*peerId: rawId,[\s\S]*?status\s*\};/,
    'return { ...raw, peerId: rawId };'
  ));
  const ovM1 = m1.buildMemoryOverview({ brain: fakeBrain, userDataDir: dir });
  const m1Leaked = ovM1.visitors.some((v) => 'token' in v || 'credentialRef' in v || 'tokenHash' in v);
  check('13. 变异 M1 捕获：删掉 visitors 白名单投影后敏感字段立即暴露并被断言检出', m1Leaked === true);

  // 14. 变异 M2：篡改 promptVisible 阈值 assimilationCount >= 2 为 >= 1 -> 单窗草案隔离断言必捕获
  const m2 = loadMutatedOverview((src) => src.replace(
    "const promptVisible = status === 'ACTIVE' && assimilationCount >= 2;",
    "const promptVisible = status === 'ACTIVE' && assimilationCount >= 1;"
  ));
  const ovM2 = m2.buildMemoryOverview({ brain: fakeBrain, userDataDir: dir });
  const m2DraftLeaked = ovM2.schemas.find((s) => s.id === 'sch-02').promptVisible === true;
  check('14. 变异 M2 捕获：篡改 promptVisible 阈值为 >=1 后单窗草案误入视野并被断言检出', m2DraftLeaked === true);

  // 15. 变异 M3：删掉 observationSnapshot tier 映射 -> 印痕状态复用断言必捕获
  const m3 = loadMutatedOverview((src) => src.replace(
    'tier: tr ? tr.tierForDisplay : null,',
    'tier: null,'
  ));
  const ovM3 = m3.buildMemoryOverview({ brain: fakeBrain, userDataDir: dir });
  const m3LostTier = ovM3.windows.every((w) => w.tier === null);
  check('15. 变异 M3 捕获：删掉 observationSnapshot 状态映射后窗口 tier 全空并被断言检出', m3LostTier === true);
}

/* ---------- 16-17: Batch M3 & S1 (P5-01 / P5-02 / P5-03) 专项回归 ---------- */
{
  const uiSettingsSrc = fs.readFileSync(path.join(ROOT, 'ui-settings.js'), 'utf8');
  const visitorFnStart = uiSettingsSrc.indexOf('function renderMemVisitors(');
  const visitorFnEnd = uiSettingsSrc.indexOf('function renderMemActiveTab(', visitorFnStart);
  const visitorFnBody = uiSettingsSrc.slice(visitorFnStart, visitorFnEnd);
  const { isLexiconEntryReused } = require(path.join(ROOT, 'src', 'memory-lexicon'));
  const { formatDisplayTime } = require(path.join(ROOT, 'ui-i18n'));
  const formattedValid = formatDisplayTime(1796250000000);
  const formattedInvalid = formatDisplayTime(Number('not-a-date'));
  check('16. BatchM3/S1 (P5-01 & P5-02)：renderMemVisitors 移除未声明 lang 并走 formatDisplayTime，isLexiconEntryReused 单一真源正反精确',
    visitorFnBody.length > 0
    && !/\blang\s*===/.test(visitorFnBody)
    && visitorFnBody.includes('formatDisplayTime')
    && formattedValid.length > 0 && formattedInvalid === ''
    && isLexiconEntryReused({ word: 'a', weight: 1.2, windowNo: 1, lastUsedWindow: 1, uses: [] }) === true
    && isLexiconEntryReused({ word: 'b', weight: 1, windowNo: 1, lastUsedWindow: 3, uses: [] }) === true
    && isLexiconEntryReused({ word: 'c', weight: 1, windowNo: 2, lastUsedWindow: 2, uses: [] }) === false);

  const { NON_STATE_RECORD_TYPES } = require(path.join(ROOT, 'src', 'subject-state'));
  const { ResearchQuery } = require(path.join(ROOT, 'src', 'research-query'));
  const rqSrc = fs.readFileSync(path.join(ROOT, 'src', 'research-query.js'), 'utf8');
  const rsSrc = fs.readFileSync(path.join(ROOT, 'src', 'research-service.js'), 'utf8');
  const rqDir = makeTmpDir();
  fs.writeFileSync(path.join(rqDir, 'experiences.jsonl'), [
    JSON.stringify({ schemaVersion: 1, recordType: 'schema_reconsolidation', windowNo: 99, timestamp: 1796000000000, payload: { windowNo: 99 } }),
    JSON.stringify({ schemaVersion: 1, recordType: 'window_summary', windowNo: 1, timestamp: 1796000001000, payload: { windowNo: 1, turns: 10, rawSummaryText: 'ok' } })
  ].join('\n') + '\n', 'utf8');
  const rq = new ResearchQuery(rqDir);
  const wins = rq.getWindows();
  check('17. BatchM3 (P5-03)：NON_STATE_RECORD_TYPES 三方同源含 schema_reconsolidation，ResearchQuery.getWindows 过滤非状态记录',
    NON_STATE_RECORD_TYPES.has('schema_reconsolidation')
    && rqSrc.includes('NON_STATE_RECORD_TYPES } = require(\'./subject-state\')')
    && rsSrc.includes('NON_STATE_RECORD_TYPES } = require(\'./subject-state\')')
    && wins.items.length === 1 && wins.items[0].windowNo === 1);
}

console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
process.exit(failures ? 1 : 0);
