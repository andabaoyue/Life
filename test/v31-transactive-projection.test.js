/**
 * test/v31-transactive-projection.test.js
 *
 * Life v3.1 Batch 2 静动双层投影与访客轻量重逢行门禁（14 项，含 3 项高判别力变异检验）：
 *   1-2:   T1 前缀缓存逐字节恒等（owner -> visitor:acha -> visitor:hajimi -> owner 四轮 systemText() 逐字节全等、wardrobe 恒在末尾、仅留 shared 图式<=4 与词库<=3）
 *   3-4:   T2 跨主体隐私零泄露（owner/visitor 各自只见己方专属条目、proactive 解析为 owner、非法/空 activeParticipant fail-closed 返回 ''）
 *   5-6:   预算硬顶（专属图式<=4、open 预期<=3、锚点<=5、词库<=3，空集零空标题）与 memory.data.history 零污染
 *   7-8:   关态（transactiveMemory=false）与 baseline 零回归（formatParticipantTailContext 恒返回 ''，systemText() 保持旧单中心全量输出）
 *   9-10:  T6 访客轻量重逢行（方案 B：8.5h/2天3小时/9天 三级客观刻度、peer-gateway 先读旧 lastSeenAt 再 recordVisit、冷启动/<6h/回拨零注入、不动 stats/AllostasisPrior、零禁句）
 *   11:    T6 D-008 认识论零泄露（systemText 与 formatParticipantTailContext 全程零内部键/ID/标量）
 *   12-14: 3 项高判别力变异检验捕获（M-1 缓存破口 / M-2 隐私泄漏 / M-6 D-008 内部键泄漏）
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const { DEFAULTS } = require(path.join(ROOT, 'src', 'config'));
const { Memory } = require(path.join(ROOT, 'src', 'memory'));
const { Brain } = require(path.join(ROOT, 'src', 'brain'));
const {
  HOUR_MS,
  formatAwayDuration,
  formatReunionLine
} = require(path.join(ROOT, 'src', 'reunion'));
const {
  createVisitorStore,
  formatVisitorTransientContext
} = require(path.join(ROOT, 'src', 'peer-visitors'));
const {
  buildPeerEnvelope,
  createPeerGateway
} = require(path.join(ROOT, 'src', 'peer-gateway'));

// 临时目录卫生：统一 v31-proj- 前缀并在退出时清空
const _tmpDirs = [];
function makeTmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v31-proj-'));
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

function loadMutatedModule(relPath, mutator) {
  const fullPath = path.join(ROOT, relPath);
  const orig = fs.readFileSync(fullPath, 'utf8');
  const mutated = mutator(orig);
  if (mutated === orig) throw new Error('MUTATION_NOT_APPLIED:' + relPath);
  const mod = { exports: {} };
  const localRequire = require('module').createRequire(fullPath);
  const fn = vm.runInNewContext(
    '(function(exports, require, module, __filename, __dirname) {\n' + mutated + '\n})',
    { console, process, Buffer, URL }
  );
  fn(mod.exports, localRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

/**
 * 为多主体投影测试填充丰富的 shared / owner / visitor:acha / visitor:hajimi 记忆数据。
 */
function seedMultiParticipantMemory(mem) {
  mem.wardrobe = '【当前穿着】浅奶灰软围巾与月白衬衫';
  mem.data.schemas = [
    // 5 条 shared（验证 systemText() 只取 Top 4）
    { id: 'sch-000001', domain: 'world_context', statement: '共享规律-雨天桌面更安静', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 5, participant: 'shared' },
    { id: 'sch-000002', domain: 'world_context', statement: '共享规律-傍晚屏幕色温偏暖', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 4, participant: 'shared' },
    { id: 'sch-000003', domain: 'world_context', statement: '共享规律-深夜键盘声变轻', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 3, participant: 'shared' },
    { id: 'sch-000004', domain: 'world_context', statement: '共享规律-周末午后阳光斜射', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 2, participant: 'shared' },
    { id: 'sch-000005', domain: 'world_context', statement: '共享规律-第五条超配额应截断', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 1, assimilationCount: 2, participant: 'shared' },
    // 5 条 owner 专属（验证 dynamicBody 只取 Top 4，且绝不进 systemText）
    { id: 'sch-000011', domain: 'user_preference', statement: '主人专属规律-深夜偏爱黑咖啡', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 5, participant: 'owner' },
    { id: 'sch-000012', domain: 'relational_norm', statement: '主人专属规律-工作时少打断', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 4, participant: 'owner' },
    { id: 'sch-000013', domain: 'shared_pattern', statement: '主人专属规律-周日整理歌单', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 3, participant: 'owner' },
    { id: 'sch-000014', domain: 'user_preference', statement: '主人专属规律-喜欢雨声白噪音', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 2, participant: 'owner' },
    { id: 'sch-000015', domain: 'user_preference', statement: '主人专属规律-第五条超配额截断', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 1, assimilationCount: 2, participant: 'owner' },
    // visitor:acha 专属
    { id: 'sch-000021', domain: 'user_preference', statement: '阿查专属规律-偏好简洁要点列表', sourceWindows: [2, 3], status: 'ACTIVE', supersedes: null, createdWindow: 2, lastAssimilatedWindow: 3, assimilationCount: 3, participant: 'visitor:acha', participantName: '阿查' },
    // visitor:hajimi 专属
    { id: 'sch-000031', domain: 'user_preference', statement: '哈基米专属规律-爱哼旋律碎片', sourceWindows: [2, 3], status: 'ACTIVE', supersedes: null, createdWindow: 2, lastAssimilatedWindow: 3, assimilationCount: 3, participant: 'visitor:hajimi', participantName: '哈基米' }
  ];

  mem.data.lexicon = [
    // 4 条 shared（验证 systemText() 只取 Top 3）
    { word: '慢频', kind: 'coinage', gloss: '安静慢节奏', messageId: 'm-1', windowNo: 1, weight: 2.5, status: 'ACTIVE', participant: 'shared' },
    { word: '光尘', kind: 'metaphor', gloss: '斜阳里的浮尘', messageId: 'm-2', windowNo: 1, weight: 2.2, status: 'ACTIVE', participant: 'shared' },
    { word: '窗雾', kind: 'coinage', gloss: '雨天玻璃雾气', messageId: 'm-3', windowNo: 1, weight: 2.0, status: 'ACTIVE', participant: 'shared' },
    { word: '云絮', kind: 'metaphor', gloss: '第四条超配额词', messageId: 'm-4', windowNo: 1, weight: 1.1, status: 'ACTIVE', participant: 'shared' },
    // 4 条 owner 专属（验证 dynamicBody 只取 Top 3）
    { word: '主人暗号甲', kind: 'adopted', gloss: '主人的默契暗号1', messageId: 'm-10', windowNo: 1, weight: 2.8, status: 'ACTIVE', participant: 'owner' },
    { word: '主人称呼乙', kind: 'nickname', gloss: '主人的专属称呼2', messageId: 'm-11', windowNo: 1, weight: 2.4, status: 'ACTIVE', participant: 'owner' },
    { word: '主人暗号丙', kind: 'adopted', gloss: '主人的默契暗号3', messageId: 'm-12', windowNo: 1, weight: 2.0, status: 'ACTIVE', participant: 'owner' },
    { word: '主人暗号丁', kind: 'adopted', gloss: '第四条超配额暗号', messageId: 'm-13', windowNo: 1, weight: 1.2, status: 'ACTIVE', participant: 'owner' },
    // acha & hajimi 专属
    { word: '阿查暗号星', kind: 'adopted', gloss: '阿查的专属暗号', messageId: 'm-20', windowNo: 2, weight: 2.3, status: 'ACTIVE', participant: 'visitor:acha', participantName: '阿查' },
    { word: '哈基米暗号曲', kind: 'adopted', gloss: '哈基米的专属暗号', messageId: 'm-30', windowNo: 2, weight: 2.3, status: 'ACTIVE', participant: 'visitor:hajimi', participantName: '哈基米' }
  ];

  mem.data.expectations = [
    // 4 条 owner open（验证 dynamicBody 只取最新 3 条）
    { id: 'exp-000001', kind: 'external', source: 'user', text: '主人最早约定-应被3条窗截断', messageId: 'm-10', windowNo: 1, dueHint: null, status: 'open', outcome: null, participant: 'owner' },
    { id: 'exp-000002', kind: 'external', source: 'user', text: '主人约定二-周五一起听黑胶', messageId: 'm-10', windowNo: 2, dueHint: '周五晚', status: 'open', outcome: null, participant: 'owner' },
    { id: 'exp-000003', kind: 'pledge', source: 'chulan', text: '主人约定三-整理深夜咖啡笔记', messageId: 'm-11', windowNo: 2, dueHint: null, status: 'open', outcome: null, participant: 'owner' },
    { id: 'exp-000004', kind: 'external', source: 'user', text: '主人约定四-周末去看旧书店', messageId: 'm-12', windowNo: 3, dueHint: '周末', status: 'open', outcome: null, participant: 'owner' },
    // acha & hajimi open
    { id: 'exp-000005', kind: 'external', source: 'user', text: '阿查约定-下周带新测试样本来', messageId: 'm-20', windowNo: 3, dueHint: '下周', status: 'open', outcome: null, participant: 'visitor:acha', participantName: '阿查' },
    { id: 'exp-000006', kind: 'external', source: 'user', text: '哈基米约定-写完新副歌来分享', messageId: 'm-30', windowNo: 3, dueHint: null, status: 'open', outcome: null, participant: 'visitor:hajimi', participantName: '哈基米' }
  ];

  mem.data.relationalAnchors = [
    { id: 'anc-nick-主人称呼乙', kind: 'nickname', label: '主人专属称呼锚', gloss: '日常称呼', sourceMessageId: 'm-11', firstWindowNo: 1, lastConfirmedWindow: 2, anchorWeight: 2.4, participant: 'owner' },
    { id: 'anc-rec-exp-000100', kind: 'reciprocity', outcomeStatus: 'fulfilled', source: 'chulan', text: '主人互惠事实-上次准时留了字条', note: '已兑现', sourceMessageId: 'm-10', outcomeMessageId: 'm-11', resolvedWindowNo: 2, participant: 'owner' },
    { id: 'anc-nick-visitor:acha-阿查哥', kind: 'nickname', label: '阿查专属称呼锚', gloss: '访客称呼', sourceMessageId: 'm-20', firstWindowNo: 2, lastConfirmedWindow: 3, anchorWeight: 2.1, participant: 'visitor:acha', participantName: '阿查' },
    { id: 'anc-rec-exp-000200', kind: 'reciprocity', outcomeStatus: 'fulfilled', source: 'user', text: '阿查互惠事实-带了调试日志', note: '已兑现', sourceMessageId: 'm-20', outcomeMessageId: 'm-21', resolvedWindowNo: 3, participant: 'visitor:acha', participantName: '阿查' },
    { id: 'anc-nick-visitor:hajimi-小歌姬', kind: 'nickname', label: '哈基米专属称呼锚', gloss: '访客称呼', sourceMessageId: 'm-30', firstWindowNo: 2, lastConfirmedWindow: 3, anchorWeight: 2.1, participant: 'visitor:hajimi', participantName: '哈基米' }
  ];
}

function createBrainWithMockApi(dir, overrides = {}) {
  const capturedCalls = [];
  const brain = new Brain(dir, {
    ...DEFAULTS,
    apiKey: 'sk-test-v31-proj',
    windowTurns: 50,
    keepTailMessages: 4,
    selfGrowthEnabled: false,
    experimentMode: 'experimental',
    experimentModules: {
      ...DEFAULTS.experimentModules,
      sleepConsolidation: false,
      semanticSchemas: true,
      relationalAnchor: true,
      transactiveMemory: true,
      ...(overrides.experimentModules || {})
    },
    ...(overrides.cfg || {})
  });
  const mockReply = async (messages, onDelta) => {
    capturedCalls.push(JSON.parse(JSON.stringify(messages)));
    if (typeof onDelta === 'function') onDelta('嗯，我记着呢。');
    return {
      text: '嗯，我记着呢。',
      usage: { prompt_tokens: 100, completion_tokens: 10, prompt_cache_hit_tokens: 80, prompt_cache_miss_tokens: 20 }
    };
  };
  brain.api = {
    chat: mockReply,
    stream: mockReply
  };
  return { brain, capturedCalls };
}

(async () => {
  console.log('--- Test Suite: v3.1 Batch 2 (Transactive Projection & Visitor Reunion) ---');

  /* ============ 1-2. T1 前缀缓存逐字节恒等 & systemText() 仅留 shared ============ */
  {
    const dir = makeTmpDir();
    const { brain, capturedCalls } = createBrainWithMockApi(dir);
    seedMultiParticipantMemory(brain.memory);

    const achaEnv = buildPeerEnvelope(
      { peerId: 'acha', displayName: '阿查', actorKind: 'external_agent', interactionCount: 3, lastSeenWindow: 2, lastSeenAt: Date.now() - 2 * HOUR_MS },
      '阿查来打个招呼',
      { receivedAt: Date.now() }
    );
    const hajimiEnv = buildPeerEnvelope(
      { peerId: 'hajimi', displayName: '哈基米', actorKind: 'external_agent', interactionCount: 2, lastSeenWindow: 2, lastSeenAt: Date.now() - 2 * HOUR_MS },
      '哈基米来分享旋律',
      { receivedAt: Date.now() }
    );

    await brain.ask('主人第一轮问候', null);
    await brain.ask('阿查来打个招呼', null, { peerEnvelope: achaEnv });
    await brain.ask('哈基米来分享旋律', null, { peerEnvelope: hajimiEnv });
    await brain.ask('主人回到桌边', null);

    const sys0 = capturedCalls[0][0].content;
    const sys1 = capturedCalls[1][0].content;
    const sys2 = capturedCalls[2][0].content;
    const sys3 = capturedCalls[3][0].content;

    const allByteIdentical = (sys0 === sys1) && (sys1 === sys2) && (sys2 === sys3);
    const wardrobeAtEnd = sys0.endsWith('【当前穿着】浅奶灰软围巾与月白衬衫');

    check('1. T1 前缀缓存逐字节恒等：同窗 owner -> visitor:acha -> visitor:hajimi -> owner 四轮 systemText() 逐字节全等且 wardrobe 恒在末尾',
      capturedCalls.length === 4 && allByteIdentical && wardrobeAtEnd);

    const hasShared4 = sys0.includes('共享规律-雨天桌面更安静')
      && sys0.includes('共享规律-周末午后阳光斜射')
      && !sys0.includes('共享规律-第五条超配额应截断');
    const hasSharedLex3 = sys0.includes('慢频') && sys0.includes('光尘') && sys0.includes('窗雾') && !sys0.includes('云絮');
    const zeroPrivateInSystem = !sys0.includes('主人专属规律')
      && !sys0.includes('阿查专属规律')
      && !sys0.includes('哈基米专属规律')
      && !sys0.includes('主人约定二')
      && !sys0.includes('阿查约定')
      && !sys0.includes('主人专属称呼锚')
      && !sys0.includes('阿查专属称呼锚')
      && !sys0.includes('主人暗号甲')
      && !sys0.includes('阿查暗号星')
      && !sys0.includes('【当前指向未来的约定与预期】')
      && !sys0.includes('【长期沉淀的关系锚点】');

    check('2. T1 systemText() 严格分流：仅留 shared 图式(Top 4) 与 shared 词库(Top 3)，绝不含任何专属图式/预期/锚点/暗号',
      hasShared4 && hasSharedLex3 && zeroPrivateInSystem);

    /* ============ 3-4. T2 跨主体隐私零泄露 & proactive / fail-closed ============ */
    const ownerLastUser = capturedCalls[0][capturedCalls[0].length - 1].content;
    const achaFullWire = capturedCalls[1].map((m) => m.content).join('\n');
    const achaLastUser = capturedCalls[1][capturedCalls[1].length - 1].content;

    const ownerGetsOwnOnly = ownerLastUser.includes('主人专属规律-深夜偏爱黑咖啡')
      && ownerLastUser.includes('主人约定四-周末去看旧书店')
      && ownerLastUser.includes('主人专属称呼锚')
      && ownerLastUser.includes('主人暗号甲')
      && !ownerLastUser.includes('阿查专属')
      && !ownerLastUser.includes('阿查约定')
      && !ownerLastUser.includes('哈基米专属');

    const achaGetsOwnOnly = achaLastUser.includes('阿查专属规律-偏好简洁要点列表')
      && achaLastUser.includes('阿查约定-下周带新测试样本来')
      && achaLastUser.includes('阿查专属称呼锚')
      && achaLastUser.includes('阿查暗号星')
      && !achaFullWire.includes('主人专属规律')
      && !achaFullWire.includes('主人约定二')
      && !achaFullWire.includes('主人专属称呼锚')
      && !achaFullWire.includes('主人暗号甲')
      && !achaFullWire.includes('哈基米专属规律')
      && !achaFullWire.includes('哈基米约定')
      && !achaFullWire.includes('哈基米暗号曲');

    check('3. T2 跨主体隐私隔离：owner 轮仅投 owner 专属条目，visitor:acha 轮完整报文绝不出现 owner 或 hajimi 专属正文',
      ownerGetsOwnOnly && achaGetsOwnOnly);

    // 4. proactive 轮解析为 owner（绝不泄露访客）+ 非法/空/shared activeParticipant fail-closed 返回 ''
    await brain.ask('桌面静默了一会儿', null, { proactive: true });
    const proactiveLastUser = capturedCalls[4][capturedCalls[4].length - 1].content;
    const proactiveSafe = proactiveLastUser.includes('主人专属规律-深夜偏爱黑咖啡')
      && !proactiveLastUser.includes('阿查专属')
      && !proactiveLastUser.includes('哈基米专属');
    const failClosedEmpty = brain.memory.formatParticipantTailContext(null) === ''
      && brain.memory.formatParticipantTailContext('') === ''
      && brain.memory.formatParticipantTailContext('shared') === ''
      && brain.memory.formatParticipantTailContext('visitor:owner') === ''
      && brain.memory.formatParticipantTailContext('visitor:Bad Space!') === '';

    check('4. T2 主动搭话与 fail-closed：proactive 恒解析为 owner 绝不带访客私密条目，非法/空/shared 均 fail-closed 返回空串',
      proactiveSafe && failClosedEmpty);

    /* ============ 5-6. 预算硬顶（空集零空标题）& memory.data.history 零污染 ============ */
    const ownerTail = brain.memory.formatParticipantTailContext('owner');
    const schemaCapOk = ownerTail.includes('主人专属规律-喜欢雨声白噪音') && !ownerTail.includes('主人专属规律-第五条超配额截断');
    const expCapOk = ownerTail.includes('主人约定二-周五一起听黑胶') && ownerTail.includes('主人约定四-周末去看旧书店') && !ownerTail.includes('主人最早约定-应被3条窗截断');
    const lexCapOk = ownerTail.includes('主人暗号甲') && ownerTail.includes('主人暗号丙') && !ownerTail.includes('主人暗号丁');
    const unknownVisitorTail = brain.memory.formatParticipantTailContext('visitor:freshpeer');

    check('5. 预算硬顶与空集守卫：单轮专属图式<=4、open 预期<=3、锚点<=5、词库<=3，无匹配条目时返回空串零空标题',
      schemaCapOk && expCapOk && lexCapOk && unknownVisitorTail === '');

    const allHistoryText = brain.memory.data.history.map((m) => String(m && m.content || '')).join('\n');
    const historyZeroPollute = !allHistoryText.includes('【与当前对话方的长期规律印象】')
      && !allHistoryText.includes('【与当前对话方的约定与预期】')
      && !allHistoryText.includes('【与当前对话方的专属称呼与默契词】')
      && !allHistoryText.includes('主人专属规律-深夜偏爱黑咖啡')
      && !allHistoryText.includes('阿查专属规律-偏好简洁要点列表');

    check('6. 瞬时投影不落盘：memory.data.history 中绝不写入任何 dynamicBody 专属记忆投影文本',
      historyZeroPollute);
  }

  /* ============ 7-8. 关态 / baseline 零回归 ============ */
  {
    const dirOff = makeTmpDir();
    const memOff = new Memory(dirOff, { persona: 'P', semanticSchemas: true, relationalAnchor: true, transactiveMemory: false });
    seedMultiParticipantMemory(memOff);
    const sysOff = memOff.systemText();
    const tailOff = memOff.formatParticipantTailContext('owner');

    check('7. transactiveMemory=false 零回归：formatParticipantTailContext 恒返回空串，systemText() 保持旧单中心全量输出（含预期与锚点）',
      tailOff === ''
      && sysOff.includes('【当前指向未来的约定与预期】')
      && sysOff.includes('【长期沉淀的关系锚点】')
      && sysOff.includes('主人专属规律-深夜偏爱黑咖啡')
      && sysOff.includes('主人暗号甲'));

    const dirBase = makeTmpDir();
    const { brain: brainBase, capturedCalls: baseCalls } = createBrainWithMockApi(dirBase, {
      cfg: { experimentMode: 'baseline' },
      experimentModules: { transactiveMemory: true }
    });
    seedMultiParticipantMemory(brainBase.memory);
    await brainBase.ask('基线对照组测试');
    const baseLastUser = baseCalls[0][baseCalls[0].length - 1].content;
    check('8. baseline 模式强制隔离：transactiveMemory 自动置 false，dynamicBody 零专属投影注入',
      brainBase.memory.transactiveMemoryEnabled === false
      && brainBase.memory.formatParticipantTailContext('owner') === ''
      && !baseLastUser.includes('【与当前对话方的约定与预期】'));
  }

  /* ============ 9-10. T6 访客轻量重逢行（方案 B）与端到端时序 ============ */
  {
    const baseNow = 1800000000000;
    const t85h = formatVisitorTransientContext(
      { peerId: 'acha', displayName: '阿查', actorKind: 'external_agent', interactionCount: 3, lastSeenWindow: 5, lastSeenAt: baseNow - 8.5 * HOUR_MS },
      { now: baseNow }
    );
    const t2d3h = formatVisitorTransientContext(
      { peerId: 'acha', displayName: '阿查', actorKind: 'external_agent', interactionCount: 6, lastSeenWindow: 5, lastSeenAt: baseNow - (2 * 24 + 3) * HOUR_MS },
      { now: baseNow }
    );
    const t9d = formatVisitorTransientContext(
      { peerId: 'acha', displayName: '阿查', actorKind: 'external_agent', interactionCount: 6, lastSeenWindow: 5, lastSeenAt: baseNow - 9 * 24 * HOUR_MS },
      { now: baseNow }
    );
    const forbiddenRe = /睡|通宵|等了|终于|寂寞|想你/;
    const formatEquiv = formatReunionLine(8.5 * HOUR_MS) === '【你离开了 ' + formatAwayDuration(8.5 * HOUR_MS) + '】';

    // 端到端 peer-gateway 验证：先读旧 lastSeenAt 构造 transientContext，对话成功后再 recordVisit 刷新
    const gwDir = makeTmpDir();
    const fakeSS = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from('ENC:' + Buffer.from(String(s), 'utf8').toString('base64'), 'utf8'),
      decryptString: (b) => {
        const str = Buffer.from(b).toString('utf8');
        if (!str.startsWith('ENC:')) throw new Error('BAD');
        return Buffer.from(str.slice(4), 'base64').toString('utf8');
      }
    };
    const store = createVisitorStore({ dataDir: gwDir, getSS: () => fakeSS });
    const reg = store.registerPeer({ peerId: 'acha', displayName: '阿查', actorKind: 'external_agent' });
    // 预先写入 1 次历史来访，时间设为 10 小时前
    const tenHoursAgo = Date.now() - 10 * HOUR_MS;
    store.recordVisit('acha', { windowNo: 4, now: tenHoursAgo });

    const { brain: gwBrain, capturedCalls: gwCalls } = createBrainWithMockApi(gwDir);
    const prevStatsLastSeen = gwBrain.stats && gwBrain.stats.lastSeenAt;
    const prevPriorSnap = gwBrain.allostasisPrior ? JSON.stringify(gwBrain.allostasisPrior.snapshot()) : null;

    const gw = createPeerGateway({
      host: '127.0.0.1',
      port: 0,
      visitorStore: store,
      getWindowNo: () => 5,
      onMessage: async (envelope) => {
        const r = await gwBrain.ask(envelope.text, null, { peerEnvelope: envelope });
        return { ok: true, reply: r && r.text ? r.text : '' };
      }
    });
    let gwHttpStatus = 0;
    const { url } = await gw.start();
    try {
      const resp = await fetch(url + '/v1/peers/message', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + reg.token
        },
        body: JSON.stringify({ text: '隔了十小时再来打个招呼' })
      });
      gwHttpStatus = resp.status;
      await resp.text();
    } finally {
      await gw.stop();
    }
    const afterPeer = store.getPeer('acha');
    const gwLastUser = gwCalls.length ? gwCalls[0][gwCalls[0].length - 1].content : '';
    const afterStatsLastSeen = gwBrain.stats && gwBrain.stats.lastSeenAt;
    const afterPriorSnap = gwBrain.allostasisPrior ? JSON.stringify(gwBrain.allostasisPrior.snapshot()) : null;

    check('9. T6 访客轻量重逢行（三级刻度 + 端到端先读后刷）：8.5h/2天3小时/9天 客观刻度准确、零禁句、gateway 不误清零且不动 stats/AllostasisPrior',
      formatEquiv
      && t85h.includes('距离上次来信已隔 8.5 小时。')
      && t2d3h.includes('距离上次来信已隔 2 天 3 小时。')
      && t9d.includes('距离上次来信已隔 9 天。')
      && !forbiddenRe.test(t85h + t2d3h + t9d)
      && gwHttpStatus === 200
      && gwLastUser.includes('距离上次来信已隔 10 小时。')
      && afterPeer.lastSeenAt > tenHoursAgo
      && afterStatsLastSeen === prevStatsLastSeen
      && afterPriorSnap === prevPriorSnap);

    // 10. 冷启动 / 缺 lastSeenAt / < 6h / 时钟回拨均零注入（与无 lastSeenAt 逐字节一致）
    const baseAcq = formatVisitorTransientContext({
      peerId: 'acha', displayName: '阿查', actorKind: 'external_agent', interactionCount: 2, lastSeenWindow: 5
    }, { now: baseNow });
    const coldStart = formatVisitorTransientContext({
      peerId: 'newbie', displayName: '新来者', actorKind: 'external_agent', interactionCount: 0, lastSeenAt: baseNow - 20 * HOUR_MS
    }, { now: baseNow });
    const under6h = formatVisitorTransientContext({
      peerId: 'acha', displayName: '阿查', actorKind: 'external_agent', interactionCount: 2, lastSeenWindow: 5, lastSeenAt: baseNow - 5.9 * HOUR_MS
    }, { now: baseNow });
    const clockSkew = formatVisitorTransientContext({
      peerId: 'acha', displayName: '阿查', actorKind: 'external_agent', interactionCount: 2, lastSeenWindow: 5, lastSeenAt: baseNow + 2 * HOUR_MS
    }, { now: baseNow });

    check('10. T6 访客重逢冷启动与边界守卫：首次来访、<6h、缺 lastSeenAt、时钟回拨均零注入且与原输出逐字节一致',
      !coldStart.includes('距离上次来信已隔')
      && under6h === baseAcq
      && clockSkew === baseAcq);
  }

  /* ============ 11. T6 D-008 认识论零泄露 ============ */
  {
    const dir = makeTmpDir();
    const mem = new Memory(dir, { persona: 'P', semanticSchemas: true, relationalAnchor: true, transactiveMemory: true });
    seedMultiParticipantMemory(mem);
    const allOut = [
      mem.systemText(),
      mem.formatParticipantTailContext('owner'),
      mem.formatParticipantTailContext('visitor:acha'),
      mem.formatParticipantTailContext('visitor:hajimi')
    ].join('\n');

    const leakTokens = [
      'epistemicOrigin',
      'participant:',
      'visitor:acha',
      'visitor:hajimi',
      'assimilationCount',
      'anchorWeight',
      'anc-nick-',
      'anc-rec-',
      'exp-000',
      'sch-000'
    ];
    const leaked = leakTokens.filter((tok) => allOut.includes(tok));
    check('11. T6 D-008 认识论零泄露：systemText 与专属投影全程不含任何内部键、ID 或标量',
      leaked.length === 0,
      leaked.length ? 'leaked=' + leaked.join(',') : '');
  }

  /* ============ 12-14. 3 项高判别力变异检验（M-1 / M-2 / M-6） ============ */
  {
    // 12. M-1（缓存破口变异）：将 owner 专属图式重新拼回 systemText() -> T1 必 FAIL
    const mutMemM1 = loadMutatedModule('src/memory.js', (src) => {
      const target = 'schemaStore.formatSchemasBlock(this.data.schemas, { participantFilter: SHARED_PARTICIPANT, maxItems: 4 })';
      if (!src.includes(target)) return src;
      return src.replace(target, 'schemaStore.formatSchemasBlock(this.data.schemas)');
    });
    const d1 = makeTmpDir();
    const m1 = new mutMemM1.Memory(d1, { persona: 'P', semanticSchemas: true, relationalAnchor: true, transactiveMemory: true });
    seedMultiParticipantMemory(m1);
    const sysM1 = m1.systemText();
    check('12. 变异 M-1 捕获：将非 shared 图式拼回 systemText() 后立刻检出专属内容混入前缀缓存',
      sysM1.includes('主人专属规律-深夜偏爱黑咖啡') || sysM1.includes('阿查专属规律-偏好简洁要点列表'));

    // 13. M-2（隐私泄漏变异）：去掉 formatParticipantTailContext 中 expectations 的 participant 过滤 -> T2 必 FAIL
    const mutMemM2 = loadMutatedModule('src/memory.js', (src) => {
      const target = ".filter((x) => x && x.status === 'open' && legacyParticipantFor('expectations', x) === target)";
      if (!src.includes(target)) return src;
      return src.replace(target, ".filter((x) => x && x.status === 'open')");
    });
    const d2 = makeTmpDir();
    const m2 = new mutMemM2.Memory(d2, { persona: 'P', semanticSchemas: true, relationalAnchor: true, transactiveMemory: true });
    seedMultiParticipantMemory(m2);
    const achaTailM2 = m2.formatParticipantTailContext('visitor:acha');
    check('13. 变异 M-2 捕获：删掉专属投影的 participant 过滤后 visitor:acha 立刻泄露其他主体约定并被检出',
      achaTailM2.includes('主人约定四-周末去看旧书店') || achaTailM2.includes('哈基米约定-写完新副歌来分享'));

    // 14. M-6（D-008 泄漏变异）：将内部 participant ID 拼进专属投影标题 -> T6 必 FAIL
    const mutMemM6 = loadMutatedModule('src/memory.js', (src) => {
      const target = "'【与当前对话方的约定与预期】心智知晓即可，说不说由你自主决定，绝不做定时提醒：\\n'";
      if (!src.includes(target)) return src;
      return src.replace(target, "'【与当前对话方(' + target + ')的约定与预期】\\n'");
    });
    const d6 = makeTmpDir();
    const m6 = new mutMemM6.Memory(d6, { persona: 'P', semanticSchemas: true, relationalAnchor: true, transactiveMemory: true });
    seedMultiParticipantMemory(m6);
    const achaTailM6 = m6.formatParticipantTailContext('visitor:acha');
    check('14. 变异 M-6 捕获：将内部 participant ID 拼进格式化文本后立刻被 D-008 守卫检出',
      achaTailM6.includes('visitor:acha'));
  }

  console.log('');
  if (failures > 0) {
    console.error(`共 ${failures} 项失败`);
    process.exit(1);
  }
  console.log('全部通过');
})();
