/**
 * test/v31-transactive-memory-data.test.js
 *
 * Life v3.1 Batch 1 数据层门禁（16 项，含 3 项高判别力变异检验）：
 *   1-2:  transactiveMemory 开关全链路透传（config/experiment-types/runManifest/Brain/热切）与 baseline/关态零新字段回退（T4）
 *   3-4:  participant 合法性校验（复用 isValidPeerId 防保留身份伪造）、expectations/relationalAnchors 拒 shared、Anti-Spoofing 与 assistant 向前反查
 *   5-6:  expectations 同桶隔离淘汰（上限 6、无 shared、moot->fulfilled->broken->open）、12 活跃桶封顶保 owner、source 向后兼容（T3）
 *   7-8:  schemas 分桶（shared 6 / 每主体 6 / 总软顶 24、R4 保当窗新建）、shared 桶合法同化/修订放行、具体桶跨主体 assimilate/revise 硬拒、revise [0.30,0.85] 与 PE>0.85 模式分离均保留 participant（T3）
 *   9-10: relationalAnchors 与 lexicon 分桶隔离（同名昵称/暗号独立升权防撞 ID、adopted 按 (windowNo, participant) 单窗各 1 条、重启 load() 零截断）（T3）
 *   11-12: 历史无 participant 旧档按 PLAN-v3.x §七 确定性只读归一化、热切保留、experiences.jsonl 哈希链完整性与 D-001 零定时器守卫（T4）
 *   13:   main-memory-overview.js 只读兼容与 expectationQuota.cap 防 12/10 双口径漂移（零写盘、9 字段白名单）
 *   14-16: 3 项高判别力变异检验捕获（M-3a expectations 退回全局 FIFO-10 / M-3b schemas 退回全局 12 / M-4 删掉 sender 权威复核）
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const { DEFAULTS, sanitize, save: saveConfig } = require(path.join(ROOT, 'src', 'config'));
const { DEFAULT_EXPERIMENT_MODULES } = require(path.join(ROOT, 'src', 'experiment-types'));
const { createExperimentRunManifest } = require(path.join(ROOT, 'src', 'experiment-run'));
const { Memory } = require(path.join(ROOT, 'src', 'memory'));
const { Brain } = require(path.join(ROOT, 'src', 'brain'));
const {
  normalizeParticipantKey,
  deriveParticipantFromMessage,
  legacyParticipantFor
} = require(path.join(ROOT, 'src', 'memory-participant'));
const {
  EXPECTATION_PER_PARTICIPANT_CAP,
  EXPECTATION_MAX_PARTICIPANTS
} = require(path.join(ROOT, 'src', 'memory-expectations'));
const {
  normalizeRelationalAnchors,
  refreshRelationalAnchors
} = require(path.join(ROOT, 'src', 'memory-relational-anchor'));
const {
  normalizeSchemas,
  applySchemaUpdates
} = require(path.join(ROOT, 'src', 'memory-schemas'));
const {
  EXPECTATION_CAP,
  VISITOR_WHITELIST_KEYS,
  buildMemoryOverview
} = require(path.join(ROOT, 'src', 'main-memory-overview'));
const { ExperiencesArchive } = require(path.join(ROOT, 'src', 'experiences-archive'));
const { ArchiveIntegrityService, INTEGRITY_STATUS } = require(path.join(ROOT, 'src', 'archive-integrity'));

// 临时目录卫生：统一 v31-tm- 前缀并在退出时清空
const _tmpDirs = [];
function makeTmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v31-tm-'));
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

(async () => {
  console.log('--- Test Suite: v3.1 Batch 1 (Transactive Memory Data Layer & Quota Isolation) ---');

  /* ============ 1-2. 开关全链路透传与 baseline / 关态隔离（T4） ============ */
  {
    const dir = makeTmpDir();
    const cfgDefault = sanitize({});
    const cfgEnabled = sanitize({
      experimentMode: 'experimental',
      experimentModules: { transactiveMemory: true }
    });
    const cfgBaseline = sanitize({
      experimentMode: 'baseline',
      experimentModules: { transactiveMemory: true }
    });
    const manifestExp = createExperimentRunManifest({
      experimentMode: 'experimental',
      modules: cfgEnabled.experimentModules
    });
    const manifestBase = createExperimentRunManifest({
      experimentMode: 'baseline',
      modules: { transactiveMemory: true }
    });

    const brain = new Brain(dir, {
      ...DEFAULTS,
      apiKey: 'sk-test-v31',
      windowTurns: 10,
      keepTailMessages: 2,
      selfGrowthEnabled: false,
      experimentMode: 'experimental',
      experimentModules: { ...DEFAULTS.experimentModules, sleepConsolidation: false, transactiveMemory: true }
    });
    const enabledOnInit = brain.memory.transactiveMemoryEnabled === true
      && brain.isExperimentModuleActive('transactiveMemory') === true;

    // 磁盘写为 false 后跨窗热切同步生效
    saveConfig(dir, {
      ...DEFAULTS,
      experimentMode: 'experimental',
      experimentModules: { ...DEFAULTS.experimentModules, transactiveMemory: false }
    });
    brain._syncWindowExperimentSnapshot();
    const disabledAfterSync = brain.memory.transactiveMemoryEnabled === false
      && brain.isExperimentModuleActive('transactiveMemory') === false;

    check('1. transactiveMemory 开关全链路透传（DEFAULTS/experiment-types/sanitize/runManifest/Brain/热切）且 baseline 强制 false',
      DEFAULTS.experimentModules.transactiveMemory === true
      && DEFAULT_EXPERIMENT_MODULES.transactiveMemory === false
      && cfgDefault.experimentModules.transactiveMemory === true
      && cfgEnabled.experimentModules.transactiveMemory === true
      && cfgBaseline.experimentModules.transactiveMemory === false
      && manifestExp.modules.transactiveMemory === true
      && manifestBase.modules.transactiveMemory === false
      && enabledOnInit
      && disabledAfterSync);

    // 2. 关态（transactiveMemory: false）绝不写入 participant 字段且维持全局单中心上限
    const offDir = makeTmpDir();
    const memOff = new Memory(offDir, { persona: 'P', semanticSchemas: true, relationalAnchor: true, transactiveMemory: false });
    memOff.append('user', '明天一起整理歌单');
    memOff.append('assistant', '好呀，说定了星灯');
    const idU = memOff.data.history[0].messageId;
    const idA = memOff.data.history[1].messageId;
    for (let i = 0; i < 12; i++) {
      memOff.addExpectation({ kind: 'external', source: 'user', text: '旧逻辑约定' + i, messageId: idU, windowNo: 1 });
    }
    const lexOff = memOff.addLexicon({ word: '星灯', kind: 'adopted', gloss: '暗号', messageId: idA, windowNo: 1 });
    memOff.data.lexicon[0].weight = 1.8;
    memOff.data.lexicon[0].lastUsedWindow = 2;
    refreshRelationalAnchors(memOff, 2);
    applySchemaUpdates(memOff, [{ action: 'propose', domain: 'user_preference', statement: '旧单中心图式' }], 1);

    check('2. transactiveMemory=false（及 baseline）回退单中心 FIFO-10 且四存储绝不写入 participant 新字段',
      memOff.data.expectations.length === 10
      && memOff.data.expectations.every((x) => !('participant' in x) && !('participantName' in x))
      && lexOff.ok === true && !('participant' in lexOff.entry)
      && memOff.data.relationalAnchors.length === 1 && !('participant' in memOff.data.relationalAnchors[0])
      && memOff.data.schemas.length === 1 && !('participant' in memOff.data.schemas[0]));
  }

  /* ============ 3-4. participant 合法性校验、Anti-Spoofing 与 assistant 向前反查 ============ */
  {
    const dir = makeTmpDir();
    const mem = new Memory(dir, { persona: 'P', transactiveMemory: true });
    mem.append('user', '阿查来打个招呼', { sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } });
    mem.append('assistant', '阿查你好，明天我也给你留句话');
    mem.append('user', '我今晚晚点回来');
    mem.append('assistant', '好，我等你回来');
    const [mAchaU, mAchaA, mOwnerU, mOwnerA] = mem.data.history;

    // 3. 复用 isValidPeerId 拒保留身份词与非法字符；expectations 拒 shared
    const badReserved = normalizeParticipantKey('visitor:owner');
    const badTakina = normalizeParticipantKey('visitor:takina');
    const badChars = normalizeParticipantKey('visitor:Bad Space!');
    const noSharedExp = normalizeParticipantKey('shared', { allowShared: false });
    const expSharedReject = mem.addExpectation({
      kind: 'pledge', source: 'chulan', text: '试图写 shared 预期', messageId: mOwnerA.messageId, participant: 'shared'
    });
    const expUnseenVisitor = mem.addExpectation({
      kind: 'pledge', source: 'chulan', text: '跨挂未出场访客', messageId: mOwnerA.messageId, participant: 'visitor:ghost'
    });

    check('3. 合法性守卫：拒保留名（visitor:owner/takina）与非法字符；expectations 拒绝 shared 与跨挂未出场访客',
      badReserved === null && badTakina === null && badChars === null && noSharedExp === null
      && expSharedReject.ok === false && expSharedReject.error === 'INVALID_PARTICIPANT'
      && expUnseenVisitor.ok === false && expUnseenVisitor.error === 'UNSEEN_VISITOR_PARTICIPANT');

    // 4. Anti-Spoofing：访客消息伪报 owner 被强纠为 visitor:acha；主人消息伪报 visitor:acha 被强纠为 owner；assistant 向前反查紧邻 user
    const spoofVisitorAsOwner = mem.addExpectation({
      kind: 'external', source: 'user', text: '阿查说周日再来', messageId: mAchaU.messageId, participant: 'owner'
    });
    const spoofOwnerAsVisitor = mem.addExpectation({
      kind: 'external', source: 'user', text: '主人说今晚回来', messageId: mOwnerU.messageId, participant: 'visitor:acha'
    });
    const pledgeToAcha = mem.addExpectation({
      kind: 'pledge', source: 'chulan', text: '给阿查留句话', messageId: mAchaA.messageId
    });
    const pledgeToOwner = mem.addExpectation({
      kind: 'pledge', source: 'chulan', text: '等主人回来', messageId: mOwnerA.messageId
    });
    // assistant 轮反伪造：紧跟 visitor:acha 后的 assistant 承诺即使传 participant='owner' 也必须强纠为 visitor:acha；
    // 紧跟 owner 后的 assistant 承诺即使传同窗出现过的 visitor:acha 也必须强纠为 owner
    const spoofAssistantVisitorAsOwner = mem.addExpectation({
      kind: 'pledge', source: 'chulan', text: '阿查承诺伪报主人', messageId: mAchaA.messageId, participant: 'owner'
    });
    const spoofAssistantOwnerAsVisitor = mem.addExpectation({
      kind: 'pledge', source: 'chulan', text: '主人承诺伪报阿查', messageId: mOwnerA.messageId, participant: 'visitor:acha'
    });

    check('4. Anti-Spoofing 与 assistant 向前反查：强制以 msg.sender 与紧邻真实 user 纠偏伪造归属，初澜承诺准确归入紧邻发言人',
      spoofVisitorAsOwner.ok && spoofVisitorAsOwner.entry.participant === 'visitor:acha' && spoofVisitorAsOwner.entry.participantName === '阿查'
      && spoofOwnerAsVisitor.ok && spoofOwnerAsVisitor.entry.participant === 'owner' && !('participantName' in spoofOwnerAsVisitor.entry)
      && pledgeToAcha.ok && pledgeToAcha.entry.participant === 'visitor:acha' && pledgeToAcha.entry.participantName === '阿查'
      && pledgeToOwner.ok && pledgeToOwner.entry.participant === 'owner'
      && spoofAssistantVisitorAsOwner.ok && spoofAssistantVisitorAsOwner.entry.participant === 'visitor:acha' && spoofAssistantVisitorAsOwner.entry.participantName === '阿查'
      && spoofAssistantOwnerAsVisitor.ok && spoofAssistantOwnerAsVisitor.entry.participant === 'owner' && !('participantName' in spoofAssistantOwnerAsVisitor.entry));
  }

  /* ============ 5-6. expectations 分桶隔离防挤出、淘汰优先级、12 桶封顶与 source 兼容（T3） ============ */
  {
    const dir = makeTmpDir();
    const mem = new Memory(dir, { persona: 'P', transactiveMemory: true });
    mem.append('user', '主人的约定');
    mem.append('user', '阿查的约定', { sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } });
    mem.append('user', '哈基米的约定', { sender: { kind: 'visitor', peerId: 'hajimi', displayName: '哈基米' } });
    const [mOwner, mAcha, mHajimi] = mem.data.history;

    // owner 写 2 条 open，hajimi 写 2 条 open
    mem.addExpectation({ kind: 'external', source: 'user', text: 'owner-1', messageId: mOwner.messageId, windowNo: 1 });
    mem.addExpectation({ kind: 'pledge', source: 'chulan', text: 'owner-2', messageId: mOwner.messageId, windowNo: 1, participant: 'owner' });
    mem.addExpectation({ kind: 'external', source: 'user', text: 'hajimi-1', messageId: mHajimi.messageId, windowNo: 1 });
    mem.addExpectation({ kind: 'external', source: 'user', text: 'hajimi-2', messageId: mHajimi.messageId, windowNo: 1 });

    // acha 写 6 条，其中第 1 条设为 fulfilled、第 2 条设为 moot、第 3 条设为 broken，其余 open，再继续写入 3 条验证淘汰优先级与跨桶保护
    const achaIds = [];
    for (let i = 1; i <= 6; i++) {
      const r = mem.addExpectation({ kind: 'external', source: 'user', text: 'acha-' + i, messageId: mAcha.messageId, windowNo: 2 });
      achaIds.push(r.entry.id);
    }
    mem.resolveExpectation(achaIds[0], { status: 'fulfilled', messageId: mAcha.messageId, note: '兑现', windowNo: 2 });
    mem.resolveExpectation(achaIds[1], { status: 'moot', windowNo: 2 });
    mem.resolveExpectation(achaIds[2], { status: 'broken', messageId: mAcha.messageId, note: '未成', windowNo: 2 });

    // 写入第 7 条 -> 应先淘汰 moot (achaIds[1])；第 8 条 -> 淘汰 fulfilled (achaIds[0])；第 9 条 -> 淘汰 broken (achaIds[2])
    mem.addExpectation({ kind: 'external', source: 'user', text: 'acha-7', messageId: mAcha.messageId, windowNo: 3 });
    const after7HasMoot = mem.data.expectations.some((x) => x.id === achaIds[1]);
    mem.addExpectation({ kind: 'external', source: 'user', text: 'acha-8', messageId: mAcha.messageId, windowNo: 3 });
    const after8HasFulfilled = mem.data.expectations.some((x) => x.id === achaIds[0]);
    mem.addExpectation({ kind: 'external', source: 'user', text: 'acha-9', messageId: mAcha.messageId, windowNo: 3 });
    const after9HasBroken = mem.data.expectations.some((x) => x.id === achaIds[2]);
    // 再写第 10 条 -> 桶内全 open，淘汰最早 open (acha-4)
    mem.addExpectation({ kind: 'external', source: 'user', text: 'acha-10', messageId: mAcha.messageId, windowNo: 3 });

    const ownerExps = mem.data.expectations.filter((x) => x.participant === 'owner');
    const hajimiExps = mem.data.expectations.filter((x) => x.participant === 'visitor:hajimi');
    const achaExps = mem.data.expectations.filter((x) => x.participant === 'visitor:acha');
    check('5. expectations 同桶隔离与淘汰序（moot->fulfilled->broken->最旧 open）：高频访客绝不挤出 owner/其他访客且 source 向后兼容',
      !after7HasMoot && !after8HasFulfilled && !after9HasBroken
      && achaExps.length === EXPECTATION_PER_PARTICIPANT_CAP
      && !achaExps.some((x) => x.text === 'acha-4') && achaExps.some((x) => x.text === 'acha-10')
      && ownerExps.length === 2 && ownerExps[0].source === 'user' && ownerExps[1].source === 'chulan'
      && hajimiExps.length === 2
      && mem.data.expectations.every((x) => x.participant !== 'shared'));

    // 6. 活跃参与者桶数封顶 12，且 owner 桶哪怕 windowNo 最旧也永不被整桶驱逐
    const dir12 = makeTmpDir();
    const mem12 = new Memory(dir12, { persona: 'P', transactiveMemory: true });
    mem12.append('user', '最早的主人约定');
    mem12.addExpectation({ kind: 'external', source: 'user', text: '主人常驻', messageId: mem12.data.history[0].messageId, windowNo: 1 });
    for (let i = 1; i <= 13; i++) {
      const pid = 'peer' + String(i).padStart(2, '0');
      mem12.append('user', '访客消息' + i, { sender: { kind: 'visitor', peerId: pid, displayName: '访客' + i } });
      const mid = mem12.data.history[mem12.data.history.length - 1].messageId;
      mem12.addExpectation({ kind: 'external', source: 'user', text: '约定-' + pid, messageId: mid, windowNo: 1 + i });
    }
    const distinctBuckets = new Set(mem12.data.expectations.map((x) => x.participant));
    check('6. expectations 活跃主体封顶 12 桶：淘汰最久未活跃访客桶（peer01/peer02），owner 桶永保底',
      distinctBuckets.size === EXPECTATION_MAX_PARTICIPANTS
      && distinctBuckets.has('owner')
      && !distinctBuckets.has('visitor:peer01')
      && !distinctBuckets.has('visitor:peer02')
      && distinctBuckets.has('visitor:peer13'));
  }

  /* ============ 7-8. schemas 分桶隔离、shared 放行、跨主体拦截与 PE>0.85 模式分离（T3） ============ */
  {
    const dir = makeTmpDir();
    const mem = new Memory(dir, { persona: 'P', semanticSchemas: true, peReconsolidation: true, transactiveMemory: true });
    for (let w = 1; w <= 12; w++) mem.data.windows.push({ no: w, text: 'w' + w, turns: 1 });

    const ownerMsg = { messageId: 'm-own-1', windowNo: 1, role: 'user', synthetic: false, bridge: false, content: '我偏爱黑咖啡' };
    const achaMsg = { messageId: 'm-ach-1', windowNo: 1, role: 'user', synthetic: false, bridge: false, content: '阿查习惯用简短要点回复', sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } };
    const msgMap1 = new Map([[ownerMsg.messageId, ownerMsg], [achaMsg.messageId, achaMsg]]);
    const ordered1 = [ownerMsg, achaMsg];

    // 预置 owner 2 条 + shared 2 条（均在 W1 创建，并同化到 count=2）
    applySchemaUpdates(mem, [
      { action: 'propose', domain: 'user_preference', statement: '主人习惯深夜喝黑咖啡', messageId: ownerMsg.messageId },
      { action: 'propose', domain: 'world_context', statement: '雨天桌面会显得更安静' }
    ], 1, { msgMap: msgMap1, messages: ordered1, transactiveMemoryEnabled: true });
    const ownerSchId = mem.data.schemas[0].id;
    const sharedSchId = mem.data.schemas[1].id;

    // 细则 #1 验证：target === 'shared' 允许 owner 证据正常二次同化；target === 'owner' 拒收 visitor:acha 同化
    const ownerMsgW2 = { messageId: 'm-own-2', windowNo: 2, role: 'user', synthetic: false, bridge: false, content: '今天下雨确实安静，继续喝黑咖啡' };
    const achaMsgW2 = { messageId: 'm-ach-2', windowNo: 2, role: 'user', synthetic: false, bridge: false, content: '我也喜欢喝茶', sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } };
    const msgMap2 = new Map([[ownerMsgW2.messageId, ownerMsgW2], [achaMsgW2.messageId, achaMsgW2]]);
    const ordered2 = [ownerMsgW2, achaMsgW2];

    const assimRes = applySchemaUpdates(mem, [
      { action: 'assimilate', targetId: sharedSchId, messageId: ownerMsgW2.messageId },
      { action: 'assimilate', targetId: ownerSchId, messageId: achaMsgW2.messageId }
    ], 2, { msgMap: msgMap2, messages: ordered2, transactiveMemoryEnabled: true });

    // P2 对齐验证：visitor 证据同样不可直接 assimilate 'shared' 图式
    const visitorSharedAssim = applySchemaUpdates(mem, [
      { action: 'assimilate', targetId: sharedSchId, messageId: achaMsgW2.messageId }
    ], 3, { msgMap: new Map([[achaMsgW2.messageId, { ...achaMsgW2, windowNo: 3 }]]), messages: [{ ...achaMsgW2, windowNo: 3 }], transactiveMemoryEnabled: true });

    // owner 自己同化 ownerSchId 成功进入 count=2
    applySchemaUpdates(mem, [
      { action: 'assimilate', targetId: ownerSchId, messageId: ownerMsgW2.messageId }
    ], 2, { msgMap: msgMap2, messages: ordered2, transactiveMemoryEnabled: true });

    // acha 连跨 4 窗写 8 条（每窗 2 条）-> acha 桶收敛至 6（超限仅将 acha 桶旧条置 SUPERSEDED，R4 保当窗新建），owner 与 shared 零受损
    for (let w = 3; w <= 6; w++) {
      const am = { messageId: 'm-ach-w' + w, windowNo: w, role: 'user', synthetic: false, bridge: false, content: '阿查窗' + w, sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } };
      const mm = new Map([[am.messageId, am]]);
      applySchemaUpdates(mem, [
        { action: 'propose', domain: 'shared_pattern', statement: '阿查模式-' + w + '-A', messageId: am.messageId },
        { action: 'propose', domain: 'relational_norm', statement: '阿查规范-' + w + '-B', messageId: am.messageId }
      ], w, { msgMap: mm, messages: [am], transactiveMemoryEnabled: true });
    }
    const activeOwner = mem.data.schemas.filter((s) => s.status === 'ACTIVE' && s.participant === 'owner');
    const activeShared = mem.data.schemas.filter((s) => s.status === 'ACTIVE' && s.participant === 'shared');
    const activeAcha = mem.data.schemas.filter((s) => s.status === 'ACTIVE' && s.participant === 'visitor:acha');
    const supersededAcha = mem.data.schemas.filter((s) => s.status === 'SUPERSEDED' && s.participant === 'visitor:acha');

    check('7. schemas 分桶隔离与细则 #1：shared 允许 owner 正常二次同化并拒 visitor 同化、owner 拒 visitor 同化、acha 超 6 仅同桶 SUPERSEDED 不伤 owner/shared',
      assimRes.applied === 1 && assimRes.rejected === 1
      && visitorSharedAssim.applied === 0 && visitorSharedAssim.rejected === 1
      && mem.data.schemas.find((s) => s.id === sharedSchId).assimilationCount === 2
      && activeOwner.length === 1 && activeShared.length === 1
      && activeAcha.length === 6 && supersededAcha.length === 2
      && activeAcha.some((s) => s.createdWindow === 6));

    // 8. revise 跨主体拦截 + shared 修订放行 + [0.30, 0.85] 再巩固与 PE > 0.85 模式分离均不漏写 participant（细则 #1 & #2）
    const achaW7 = { messageId: 'm-ach-w7', windowNo: 7, role: 'user', synthetic: false, bridge: false, content: '主人其实讨厌咖啡', sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } };
    const ownW7 = { messageId: 'm-own-w7', windowNo: 7, role: 'user', synthetic: false, bridge: false, content: '最近胃不太好改喝热可可了' };
    const msgMap7 = new Map([[achaW7.messageId, achaW7], [ownW7.messageId, ownW7]]);
    const ordered7 = [achaW7, ownW7];

    // 8a: visitor 试图 revise owner 桶与 shared 桶 -> 均硬拒
    const badRev = applySchemaUpdates(mem, [
      { action: 'revise', targetId: ownerSchId, domain: 'user_preference', statement: '主人讨厌咖啡', conflictMessageId: achaW7.messageId },
      { action: 'revise', targetId: sharedSchId, domain: 'world_context', statement: '雨天桌面很吵闹', conflictMessageId: achaW7.messageId }
    ], 7, { msgMap: msgMap7, messages: ordered7, peReconsolidationEnabled: true, transactiveMemoryEnabled: true, forcePeScore: 0.60 });

    // 8b: owner 合法 revise owner 桶走 [0.30, 0.85] 再巩固 + owner 合法 revise shared 桶走 PE > 0.85 模式分离
    const okRev = applySchemaUpdates(mem, [
      { action: 'revise', targetId: ownerSchId, domain: 'user_preference', statement: '主人最近改喝热可可不喝黑咖啡', conflictMessageId: ownW7.messageId }
    ], 7, { msgMap: msgMap7, messages: ordered7, peReconsolidationEnabled: true, transactiveMemoryEnabled: true, forcePeScore: 0.60 });
    const revNewOwner = mem.data.schemas.find((s) => s.supersedes === ownerSchId);

    const ownW8 = { messageId: 'm-own-w8', windowNo: 8, role: 'user', synthetic: false, bridge: false, content: '但台风天反而特别热闹' };
    const okSep = applySchemaUpdates(mem, [
      { action: 'revise', targetId: sharedSchId, domain: 'world_context', statement: '台风天窗外风声很喧闹', conflictMessageId: ownW8.messageId }
    ], 8, { msgMap: new Map([[ownW8.messageId, ownW8]]), messages: [ownW8], peReconsolidationEnabled: true, transactiveMemoryEnabled: true, forcePeScore: 0.92 });
    const sepCreated = mem.data.schemas.find((s) => s.statement === '台风天窗外风声很喧闹');

    check('8. schemas revise 细则 #1/#2：visitor 无法改写 owner/shared；owner 再巩固 [0.30,0.85] 与 PE>0.85 模式分离均准确写入 participant',
      badRev.rejected === 2 && badRev.reconsolidated === 0
      && okRev.reconsolidated === 1 && revNewOwner && revNewOwner.participant === 'owner'
      && okSep.applied === 1 && sepCreated && sepCreated.participant === 'shared' && sepCreated.assimilationCount === 1);
  }

  /* ============ 9-10. relationalAnchors 与 lexicon 分桶隔离及重启不截断（T3 + 细则 #4） ============ */
  {
    const dir = makeTmpDir();
    const mem = new Memory(dir, { persona: 'P', relationalAnchor: true, transactiveMemory: true });
    mem.append('user', '以后叫我小星，暗号就叫月光');
    mem.append('assistant', '好呀，小星，那月光就是我们的暗号');
    mem.append('user', '我也叫小星，咱们暗号叫月光', { sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } });
    mem.append('assistant', '收到阿查，小星和月光记下了');
    const [mOwnU, mOwnA, mAchU, mAchA] = mem.data.history;

    // 9. 同名昵称/暗号分桶独立入库，且 adopted 按 (windowNo, participant) 同窗各限 1 条（细则 #4）
    const lOwnNick = mem.addLexicon({ word: '小星', kind: 'nickname', gloss: '主人昵称', messageId: mOwnU.messageId, windowNo: 1 });
    const lAchNick = mem.addLexicon({ word: '小星', kind: 'nickname', gloss: '阿查昵称', messageId: mAchU.messageId, windowNo: 1 });
    const lOwnAdopt = mem.addLexicon({ word: '月光', kind: 'adopted', gloss: '主人暗号', messageId: mOwnA.messageId, windowNo: 1 });
    const lAchAdopt = mem.addLexicon({ word: '月光', kind: 'adopted', gloss: '阿查暗号', messageId: mAchA.messageId, windowNo: 1 });
    // 同窗同主体第 2 条 adopted 必须被拒
    mem.append('user', '再来一个暗号星尘');
    mem.append('assistant', '好，星尘也记下');
    const mOwnA2 = mem.data.history[mem.data.history.length - 1];
    const lOwnAdoptDup = mem.addLexicon({ word: '星尘', kind: 'adopted', gloss: '同窗第二条', messageId: mOwnA2.messageId, windowNo: 1 });
    const lCoin = mem.addLexicon({ word: '慢频', kind: 'coinage', gloss: '慢节奏状态', messageId: mOwnA.messageId, windowNo: 1 });

    check('9. lexicon 分桶与细则 #4：同名昵称/暗号互不串桶、coinage 归 shared、adopted 按 (windowNo, participant) 各限 1 条',
      lOwnNick.ok && lOwnNick.created && lOwnNick.entry.participant === 'owner'
      && lAchNick.ok && lAchNick.created && lAchNick.entry.participant === 'visitor:acha'
      && lOwnAdopt.ok && lOwnAdopt.entry.participant === 'owner'
      && lAchAdopt.ok && lAchAdopt.entry.participant === 'visitor:acha'
      && lOwnAdoptDup.ok === false && lOwnAdoptDup.error === 'WINDOW_ADOPTED_LIMIT'
      && lCoin.ok && lCoin.entry.participant === 'shared');

    // 10. relationalAnchors 分桶提炼（owner 2+3 + acha 2+3 = 最多 10 条互不挤出）且重启 Memory.load() 完整保留不截断
    for (const x of mem.data.lexicon) {
      if (x.kind === 'nickname' || x.kind === 'adopted') {
        x.weight = 2.0;
        x.lastUsedWindow = 2;
      }
    }
    for (let i = 1; i <= 3; i++) {
      const rO = mem.addExpectation({ kind: 'external', source: 'user', text: '主人互惠' + i, messageId: mOwnU.messageId, windowNo: 1 });
      mem.resolveExpectation(rO.entry.id, { status: 'fulfilled', messageId: mOwnA.messageId, note: '兑现' + i, windowNo: 2 });
      const rA = mem.addExpectation({ kind: 'external', source: 'user', text: '阿查互惠' + i, messageId: mAchU.messageId, windowNo: 1 });
      mem.resolveExpectation(rA.entry.id, { status: 'fulfilled', messageId: mAchA.messageId, note: '阿查兑现' + i, windowNo: 2 });
    }
    refreshRelationalAnchors(mem, 2);
    const beforeReloadCount = mem.data.relationalAnchors.length;
    const ownerAncs = mem.data.relationalAnchors.filter((a) => a.participant === 'owner');
    const achaAncs = mem.data.relationalAnchors.filter((a) => a.participant === 'visitor:acha');
    mem.save(true);

    // 模拟进程重启：分别以开启态和暂时关闭态重新 load()，验证绝不静默截断为 5 条
    const reloadedOn = new Memory(dir, { persona: 'P', relationalAnchor: true, transactiveMemory: true });
    const reloadedOff = new Memory(dir, { persona: 'P', relationalAnchor: true, transactiveMemory: false });
    check('10. relationalAnchors 分桶独立配额（owner 5 + acha 5 = 10）防撞 ID，重启 load() 完整保留不截断',
      beforeReloadCount === 10
      && ownerAncs.length === 5 && achaAncs.length === 5
      && ownerAncs.some((a) => a.id === 'anc-nick-小星')
      && achaAncs.some((a) => a.id === 'anc-nick-visitor:acha-小星')
      && reloadedOn.data.relationalAnchors.length === 10
      && reloadedOff.data.relationalAnchors.length === 10);
  }

  /* ============ 11-12. 旧档只读归一化、Archive 哈希链完整性与 D-001 静态守卫（T4） ============ */
  {
    const dir = makeTmpDir();
    // 构造不含任何 participant 字段的历史旧档
    fs.writeFileSync(path.join(dir, 'memory.json'), JSON.stringify({
      schemaVersion: 1,
      windows: [{ no: 1, turns: 2, at: 1796000000000, text: '用户事实：旧窗记录' }],
      history: [],
      turnsInWindow: 0,
      totalTurns: 2,
      windowNo: 2,
      nextMessageSeq: 2,
      epoch: 0,
      expectations: [
        { id: 'exp-000001', kind: 'external', text: '旧档约定', source: 'user', messageId: 'm-000001', windowNo: 1, createdAt: null, dueHint: null, status: 'open', outcome: null }
      ],
      relationalAnchors: [
        { id: 'anc-nick-小澜', kind: 'nickname', label: '小澜', gloss: '旧称呼', sourceMessageId: 'm-000001', firstWindowNo: 1, lastConfirmedWindow: 2, anchorWeight: 1.8 }
      ],
      schemas: [
        { id: 'sch-000001', domain: 'world_context', statement: '旧世界图式', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 2 },
        { id: 'sch-000002', domain: 'user_preference', statement: '旧偏好图式', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 2 },
        { id: 'sch-000003', domain: 'relational_norm', statement: '旧关系规范', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 2 },
        { id: 'sch-000004', domain: 'shared_pattern', statement: '旧共同规律', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 2 }
      ],
      lexicon: [
        { word: '晚风', kind: 'coinage', gloss: '自创', messageId: 'm-000001', windowNo: 1, lastUsedWindow: 1, lastDecayedWindow: 1, firstAt: null, uses: [], weight: 1, status: 'ACTIVE' },
        { word: '微光', kind: 'metaphor', gloss: '隐喻', messageId: 'm-000001', windowNo: 1, lastUsedWindow: 1, lastDecayedWindow: 1, firstAt: null, uses: [], weight: 1, status: 'ACTIVE' },
        { word: '小澜', kind: 'nickname', gloss: '昵称', messageId: 'm-000001', windowNo: 1, lastUsedWindow: 2, lastDecayedWindow: 2, firstAt: null, uses: [], weight: 1.8, status: 'ACTIVE' },
        { word: '信物', kind: 'adopted', gloss: '暗号', messageId: 'm-000002', windowNo: 1, lastUsedWindow: 2, lastDecayedWindow: 2, firstAt: null, uses: [], weight: 1.8, status: 'ACTIVE' }
      ]
    }, null, 2), 'utf8');

    const memLegacyOn = new Memory(dir, { persona: 'P', semanticSchemas: true, relationalAnchor: true, transactiveMemory: true });
    const schById = new Map(memLegacyOn.data.schemas.map((s) => [s.id, s]));
    const lexByWord = new Map(memLegacyOn.data.lexicon.map((l) => [l.word, l]));

    check('11. 旧档无 participant 严格按 PLAN-v3.x §七 确定性归一化（world_context/coinage/metaphor->shared，其余->owner）',
      legacyParticipantFor('expectations', memLegacyOn.data.expectations[0]) === 'owner'
      && memLegacyOn.data.relationalAnchors[0].participant === 'owner'
      && schById.get('sch-000001').participant === 'shared'
      && schById.get('sch-000002').participant === 'owner'
      && schById.get('sch-000003').participant === 'owner'
      && schById.get('sch-000004').participant === 'owner'
      && legacyParticipantFor('lexicon', lexByWord.get('晚风')) === 'shared'
      && legacyParticipantFor('lexicon', lexByWord.get('微光')) === 'shared'
      && legacyParticipantFor('lexicon', lexByWord.get('小澜')) === 'owner'
      && legacyParticipantFor('lexicon', lexByWord.get('信物')) === 'owner');

    // 12. 端到端 Brain.closeWindow（开启 transactiveMemory）验证 experiences.jsonl 哈希链 CERTIFIED（D-005）+ 细则 #3 pipeline 有序 messages 透传 + D-001 零定时器守卫
    const archiveDir = makeTmpDir();
    const e2eBrain = new Brain(archiveDir, {
      ...DEFAULTS,
      apiKey: 'sk-test-e2e-v31',
      windowTurns: 10,
      keepTailMessages: 2,
      selfGrowthEnabled: false,
      experimentMode: 'experimental',
      experimentModules: {
        ...DEFAULTS.experimentModules,
        sleepConsolidation: false,
        semanticSchemas: true,
        relationalAnchor: true,
        transactiveMemory: true
      }
    });
    e2eBrain.memory.append('user', '阿查来约定周五聊天', { sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } });
    e2eBrain.memory.append('assistant', '好呀阿查，周五见，咱们的暗号叫晚灯');
    const [eMsgU, eMsgA] = e2eBrain.memory.data.history;
    e2eBrain.api.complete = async () => ({
      text: JSON.stringify({
        segments: [{ range: '1-1', userGiven: ['周五聊天'], chulanExperience: ['与阿查约定'], stateEvidence: [], uncertainties: [] }],
        windowSynthesis: {
          stableUserFacts: ['阿查约周五聊天'],
          subjectExperiences: ['答应了阿查周五见'],
          stateChangesSuggested: [],
          unresolved: [],
          coinages: [{ word: '晚灯', kind: 'adopted', gloss: '与阿查的暗号', messageId: eMsgA.messageId }],
          expectations: [{ text: '周五和阿查聊天', kind: 'pledge', source: 'chulan', messageId: eMsgA.messageId }],
          expectationOutcomes: [],
          indexCues: ['晚灯', '周五聊天'],
          schemaUpdates: [{ action: 'propose', domain: 'relational_norm', statement: '和阿查常约周五晚间交流', messageId: eMsgA.messageId }]
        }
      }),
      observedModel: 'deepseek-flash',
      usage: { prompt_tokens: 40, completion_tokens: 30 }
    });
    const closedOk = await e2eBrain.closeWindow({ closeReason: 'turn_limit' });
    const integrity = ArchiveIntegrityService.checkArchive(path.join(archiveDir, 'experiences.jsonl'));
    const timerFiles = [
      'src/memory-participant.js',
      'src/memory-expectations.js',
      'src/memory-relational-anchor.js',
      'src/memory-schemas.js',
      'src/memory-lexicon.js'
    ];
    const hasTimer = timerFiles.some((f) => /\b(setTimeout|setInterval)\b/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));

    check('12. 端到端关窗 pipeline 透传有序 messages（细则 #3）+ experiences.jsonl CERTIFIED（D-005）+ 5 模块 D-001 零定时器',
      closedOk === true
      && e2eBrain.memory.data.expectations.some((x) => x.text === '周五和阿查聊天' && x.participant === 'visitor:acha')
      && e2eBrain.memory.data.lexicon.some((x) => x.word === '晚灯' && x.participant === 'visitor:acha')
      && e2eBrain.memory.data.schemas.some((s) => s.statement === '和阿查常约周五晚间交流' && s.participant === 'visitor:acha')
      && integrity && integrity.integrity === INTEGRITY_STATUS.CERTIFIED
      && hasTimer === false,
      `closed=${closedOk}, integrity=${integrity && integrity.integrity}, hasTimer=${hasTimer}`);
  }

  /* ============ 13. main-memory-overview.js 只读兼容与 expectationQuota.cap 防 12/10 漂移 ============ */
  {
    const dir = makeTmpDir();
    const mem = new Memory(dir, { persona: 'P', memoryDynamics: false, transactiveMemory: true });
    mem.append('user', '主人消息');
    mem.append('user', '阿查消息', { sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } });
    const [mO, mA] = mem.data.history;
    for (let i = 0; i < 6; i++) {
      mem.addExpectation({ kind: 'external', source: 'user', text: 'owner-exp-' + i, messageId: mO.messageId, windowNo: 1 });
      mem.addExpectation({ kind: 'external', source: 'user', text: 'acha-exp-' + i, messageId: mA.messageId, windowNo: 1 });
    }
    mem.save(true);
    fs.writeFileSync(path.join(dir, 'visitors.json'), JSON.stringify({
      schemaVersion: 1,
      peers: {
        acha: {
          peerId: 'acha', displayName: '阿查', actorKind: 'external_agent', interactionCount: 10,
          token: 'secret-never-leak', credentialRef: 'cred:peer_acha'
        }
      }
    }), 'utf8');

    const memPath = path.join(dir, 'memory.json');
    const visPath = path.join(dir, 'visitors.json');
    const beforeMemHash = sha256File(memPath);
    const beforeVisHash = sha256File(visPath);

    const ovOn = buildMemoryOverview({ brain: { memory: mem }, userDataDir: dir });
    mem.setTransactiveMemoryEnabled(false);
    const ovOff = buildMemoryOverview({ brain: { memory: mem }, userDataDir: dir });

    const afterMemHash = sha256File(memPath);
    const afterVisHash = sha256File(visPath);
    const visKeysOk = ovOn.visitors.length === 1
      && Object.keys(ovOn.visitors[0]).length === VISITOR_WHITELIST_KEYS.length
      && !('token' in ovOn.visitors[0]) && !('credentialRef' in ovOn.visitors[0]);

    check('13. main-memory-overview.js 只读兼容：开启态 12/12 防 12/10 双口径漂移，关闭态保持 cap=10，零写盘与 9 字段白名单守恒',
      ovOn.expectationQuota.used === 12
      && ovOn.expectationQuota.cap === 12
      && ovOn.expectationQuota.perParticipantCap === EXPECTATION_PER_PARTICIPANT_CAP
      && ovOff.expectationQuota.cap === EXPECTATION_CAP
      && beforeMemHash === afterMemHash && beforeVisHash === afterVisHash
      && visKeysOk);
  }

  /* ============ 14-16. 三项高判别力变异检验（M-3a / M-3b / M-4） ============ */
  {
    // 14. 变异 M-3a：把 expectations 分桶淘汰改回全局 FIFO-10 -> 防跨主体挤出断言必捕获
    const mutExpStore = loadMutatedModule('src/memory-expectations.js', (src) => src.replace(
      'if (transactive) {\n    evictExpectationsByParticipant(list, participant);\n  }',
      'if (false) {\n    evictExpectationsByParticipant(list, participant);\n  } else if (list.length > EXPECTATION_GLOBAL_CAP) {\n    list.splice(0, list.length - EXPECTATION_GLOBAL_CAP);\n  }'
    ));
    const dirM3a = makeTmpDir();
    const memM3a = new Memory(dirM3a, { persona: 'P', transactiveMemory: true });
    memM3a.append('user', '主人常驻');
    memM3a.append('user', '阿查刷屏', { sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } });
    const [mO, mA] = memM3a.data.history;
    mutExpStore.addExpectation(memM3a, { kind: 'external', source: 'user', text: '主人不可被挤出', messageId: mO.messageId, windowNo: 1 });
    for (let i = 0; i < 11; i++) {
      mutExpStore.addExpectation(memM3a, { kind: 'external', source: 'user', text: '阿查-' + i, messageId: mA.messageId, windowNo: 1 });
    }
    const ownerEvictedInM3a = !memM3a.data.expectations.some((x) => x.text === '主人不可被挤出');
    check('14. 变异 M-3a 捕获：expectations 退回全局 FIFO-10 后主人条目立刻被访客挤出并被断言检出', ownerEvictedInM3a === true);

    // 15. 变异 M-3b：把 schemas 分桶上限改回全局 12 淘汰 -> owner 桶保护断言必捕获
    const mutSchStore = loadMutatedModule('src/memory-schemas.js', (src) => src.replace(
      'if (!transactive) {\n    const activeList = list.filter((s) => s.status === \'ACTIVE\');',
      'if (true) {\n    const activeList = list.filter((s) => s.status === \'ACTIVE\');'
    ));
    const ownW5 = { messageId: 'm-o5', windowNo: 2, role: 'user', synthetic: false, bridge: false, content: '主人W2' };
    const memM3b2 = new Memory(makeTmpDir(), { persona: 'P', semanticSchemas: true, transactiveMemory: true });
    for (let w = 1; w <= 6; w++) memM3b2.data.windows.push({ no: w, text: 'w' + w, turns: 1 });
    mutSchStore.applySchemaUpdates(memM3b2, [
      { action: 'propose', domain: 'user_preference', statement: '主人保护图式', messageId: ownW5.messageId }
    ], 2, { msgMap: new Map([[ownW5.messageId, ownW5]]), messages: [ownW5], transactiveMemoryEnabled: true });
    for (let i = 1; i <= 6; i++) {
      const pid = 'v' + i + 'x';
      const vmMsg = { messageId: 'm-' + pid, windowNo: 3, role: 'user', synthetic: false, bridge: false, content: pid, sender: { kind: 'visitor', peerId: pid, displayName: pid } };
      mutSchStore.applySchemaUpdates(memM3b2, [
        { action: 'propose', domain: 'shared_pattern', statement: pid + '-A', messageId: vmMsg.messageId },
        { action: 'propose', domain: 'relational_norm', statement: pid + '-B', messageId: vmMsg.messageId }
      ], 3, { msgMap: new Map([[vmMsg.messageId, vmMsg]]), messages: [vmMsg], transactiveMemoryEnabled: true });
    }
    // 推进到 W4 触发超 12 淘汰：在退回全局 12 变异下，W2 创建的 owner 图式成为最旧条目被置 SUPERSEDED
    const vmW4 = { messageId: 'm-v4', windowNo: 4, role: 'user', synthetic: false, bridge: false, content: 'v4', sender: { kind: 'visitor', peerId: 'v4x', displayName: 'v4x' } };
    mutSchStore.applySchemaUpdates(memM3b2, [
      { action: 'propose', domain: 'shared_pattern', statement: 'v4-C', messageId: vmW4.messageId }
    ], 4, { msgMap: new Map([[vmW4.messageId, vmW4]]), messages: [vmW4], transactiveMemoryEnabled: true });
    const ownerDemotedInM3b = memM3b2.data.schemas.find((s) => s.statement === '主人保护图式').status === 'SUPERSEDED';
    check('15. 变异 M-3b 捕获：schemas 退回全局 12 上限后 owner 图式被访客条目挤成 SUPERSEDED 并被断言检出', ownerDemotedInM3b === true);

    // 16. 变异 M-4：关掉 deriveParticipantFromMessage 对 msg.sender 的权威复核改信 requestedParticipant -> Anti-Spoofing 必捕获
    const mutPart = loadMutatedModule('src/memory-participant.js', (src) => src.replace(
      "if (msg && msg.role === 'user') {",
      "if (false && msg && msg.role === 'user') {"
    ));
    const forgedRes = mutPart.deriveParticipantFromMessage(
      { messageId: 'm-ach', role: 'user', sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } },
      [],
      { allowShared: false, requestedParticipant: 'owner' }
    );
    const realRes = deriveParticipantFromMessage(
      { messageId: 'm-ach', role: 'user', sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } },
      [],
      { allowShared: false, requestedParticipant: 'owner' }
    );
    check('16. 变异 M-4 捕获：删掉 msg.sender 权威复核后伪造归属 owner 被错误放行，原实现强制纠偏为 visitor:acha',
      forgedRes.ok === true && forgedRes.participant === 'owner'
      && realRes.ok === true && realRes.participant === 'visitor:acha');
  }

  console.log('');
  console.log(failures ? (failures + ' 项失败') : '全部通过');
  process.exitCode = failures ? 1 : 0;
})();
