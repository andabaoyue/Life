/**
 * test/v22222-cls-reconsolidation-gate.test.js
 *
 * Life v2.2.2.2.2 Batch 2 专项回归测试：
 *   - Phase M3: CLS 语义图式单窗隔离、二次同化入视野、systemText 注入顺序、资格迹 6 窗 TTL 过期
 *   - Phase M4: PE 门控四重失稳检验、三段分流（<0.30 同化 / [0.30,0.85] 再巩固 / >0.85 模式分离）、四方白名单与 Replay 认证
 *   - Phase M5: 关窗同拍抑制、防误伤保护守卫、可逆复活、开关隔离
 *   - 全局: 崩溃幂等收尾、observability 只读零正文泄露、ui-i18n 双语对称
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { DEFAULTS } = require('../src/config');
const { Memory } = require('../src/memory');
const { Brain } = require('../src/brain');
const {
  applySchemaUpdates,
  computeSchemaPeScore,
  formatSchemasBlock
} = require('../src/memory-schemas');
const { VALID_RECORD_TYPES, FACTUAL_RECORD_TYPES, ArchiveIntegrityService, INTEGRITY_STATUS } = require('../src/archive-integrity');
const { ResearchService } = require('../src/research-service');
const { SubjectState } = require('../src/subject-state');
const { collectObservability } = require('../src/observability');
const { EngramTraceManager } = require('../src/memory-dynamics');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}

const tempDirs = [];
function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v22222-cls-'));
  tempDirs.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of tempDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

(async () => {
  console.log('--- Test Suite: v2.2.2.2.2 Batch 2 (M3 CLS + M4 PE Reconsolidation + M5 Suppression) ---');

  /* ============ 1. M3 单窗隔离、二次同化准入、注入顺序与硬校验 ============ */
  const m3Dir = tmpDir();
  const mem3 = new Memory(m3Dir, {
    memoryDynamics: true,
    semanticSchemas: true,
    peReconsolidation: true
  });
  mem3.wardrobe = '【现在穿着】白色针织衫';
  mem3.data.windows.push({ no: 1, text: '窗口一对话摘要', turns: 1 });
  mem3.data.curiosityQueue.push({ q: '你平时喜欢什么茶？', windowNo: 1 });

  // 单窗提案（assimilationCount === 1）不进 systemText
  const r1 = applySchemaUpdates(mem3, [
    { action: 'propose', domain: 'user_preference', statement: '用户偏爱在深夜喝热乌龙茶聊设计' },
    { action: 'propose', domain: 'invalid_domain', statement: '非法领域应被硬拒' },
    { action: 'propose', domain: 'shared_pattern', statement: '' },
    { action: 'propose', domain: 'shared_pattern', statement: '非法窗口号应被硬拒', sourceWindows: [999] }
  ], 1);
  // 注意 MAX_UPDATES_PER_WINDOW = 2，再单独校验非法源窗口硬拒
  const rBadWin = applySchemaUpdates(mem3, [
    { action: 'propose', domain: 'shared_pattern', statement: '非法窗口号应被硬拒', sourceWindows: [999] }
  ], 1);
  const sysAfterW1 = mem3.systemText();
  check('1a M3 单窗提案落盘但 assimilationCount=1 不入 systemText，且非法 domain/sourceWindows 硬拒',
    r1.applied === 1 && r1.rejected === 1 && rBadWin.rejected === 1
    && mem3.data.schemas.length === 1
    && mem3.data.schemas[0].assimilationCount === 1
    && !sysAfterW1.includes('热乌龙茶'),
    `schemas=${mem3.data.schemas.length}`);

  // 第 2 窗同化后 assimilationCount === 2，进入 systemText 且严格位于 windows 之后、curiosity 之前、wardrobe 最末
  mem3.data.windows.push({ no: 2, text: '窗口二对话摘要', turns: 1 });
  const schId = mem3.data.schemas[0].id;
  const r2 = applySchemaUpdates(mem3, [
    { action: 'assimilate', targetId: schId, domain: 'user_preference', statement: '用户习惯在深夜边喝热乌龙茶边聊架构' }
  ], 2);
  const sysAfterW2 = mem3.systemText();
  const idxMem = sysAfterW2.indexOf('【你与此前的记忆】');
  const idxSch = sysAfterW2.indexOf('【长期沉淀的规律印象】');
  const idxCur = sysAfterW2.indexOf('【尚未解开的疑问】');
  const idxWardrobe = sysAfterW2.indexOf('【现在穿着】白色针织衫');
  const leakedInternal = sysAfterW2.includes(schId) || sysAfterW2.includes('assimilationCount') || sysAfterW2.includes('sourceWindows');
  check('1b 第 2 窗同化后入视野：windows < schemas < curiosity < wardrobe（最末尾），且零内部字段泄露',
    r2.applied === 1
    && mem3.data.schemas[0].assimilationCount === 2
    && idxMem >= 0 && idxSch > idxMem && idxCur > idxSch
    && sysAfterW2.endsWith('【现在穿着】白色针织衫')
    && idxWardrobe > idxCur
    && !leakedInternal);

  // 反向：关闭 semanticSchemas 时 systemText 不注入图式块
  mem3.setSemanticSchemasEnabled(false);
  check('1c 反向对照：semanticSchemas=false 时 systemText 不注入语义图式块',
    !mem3.systemText().includes('【长期沉淀的规律印象】'));
  mem3.setSemanticSchemasEnabled(true);

  /* ============ 2. M3 Astroengrams 单窗草案 6 窗资格迹 TTL ============ */
  const ttlDir = tmpDir();
  const memTtl = new Memory(ttlDir, { semanticSchemas: true });
  memTtl.data.windows.push({ no: 1, text: 'w1', turns: 1 }, { no: 2, text: 'w2', turns: 1 });
  applySchemaUpdates(memTtl, [
    { action: 'propose', domain: 'world_context', statement: '短暂存在的单窗观察草案' },
    { action: 'propose', domain: 'shared_pattern', statement: '跨窗同化加固的稳定规律' }
  ], 1);
  const stableId = memTtl.data.schemas[1].id;
  applySchemaUpdates(memTtl, [{ action: 'assimilate', targetId: stableId, domain: 'shared_pattern' }], 2);
  // 推到窗口 7（7 - 1 = 6 >= DRAFT_ELIGIBILITY_TTL_WINDOWS）
  memTtl.data.windows.push({ no: 7, text: 'w7', turns: 1 });
  const rTtl = applySchemaUpdates(memTtl, [], 7);
  check('2 M3 星形胶质资格迹 TTL：单窗草案 6 窗未同化过期为 EXPIRED（物理留档），已同化图式保持 ACTIVE',
    rTtl.expiredCount === 1
    && memTtl.data.schemas.length === 2
    && memTtl.data.schemas[0].status === 'EXPIRED'
    && memTtl.data.schemas[1].status === 'ACTIVE');

  /* ============ 3. M4 四重失稳门禁与 PE 三段分流 ============ */
  const m4Dir = tmpDir();
  const mem4 = new Memory(m4Dir, { semanticSchemas: true, peReconsolidation: true });
  mem4.data.windows.push(
    { no: 1, text: 'w1', turns: 1 },
    { no: 2, text: 'w2', turns: 1 },
    { no: 3, text: 'w3', turns: 1 }
  );
  applySchemaUpdates(mem4, [
    { action: 'propose', domain: 'user_preference', statement: '用户偏爱黑咖啡不加糖' },
    { action: 'propose', domain: 'world_context', statement: '尚未入视野的单窗草案' }
  ], 1);
  const activeSchId = mem4.data.schemas[0].id;
  const draftSchId = mem4.data.schemas[1].id;
  applySchemaUpdates(mem4, [{ action: 'assimilate', targetId: activeSchId, domain: 'user_preference' }], 2);

  const msgMap = new Map([
    ['m-real-01', { messageId: 'm-real-01', windowNo: 3, role: 'user', synthetic: false, bridge: false, content: '最近胃不太舒服改喝热牛奶了' }],
    ['m-syn-01', { messageId: 'm-syn-01', windowNo: 3, role: 'user', synthetic: true, bridge: false, content: '合成消息' }],
    ['m-brg-01', { messageId: 'm-brg-01', windowNo: 2, role: 'user', synthetic: false, bridge: true, content: '桥接消息' }]
  ]);

  // 反向 1 & 2：非法 conflictMessageId（缺失/synthetic/bridge）以及未入视野草稿均被拒
  const badRev = applySchemaUpdates(mem4, [
    { action: 'revise', targetId: activeSchId, domain: 'user_preference', statement: '改喝热牛奶', conflictMessageId: 'm-syn-01' },
    { action: 'revise', targetId: draftSchId, domain: 'world_context', statement: '试图修改草稿', conflictMessageId: 'm-real-01' }
  ], 3, { msgMap, peReconsolidationEnabled: true });
  const badRevMissing = applySchemaUpdates(mem4, [
    { action: 'revise', targetId: activeSchId, domain: 'user_preference', statement: '改喝热牛奶', conflictMessageId: 'm-nonexistent' }
  ], 3, { msgMap, peReconsolidationEnabled: true });
  check('3a M4 反向门禁：synthetic/缺失 conflictMessageId 与未入视野草稿 (assimilationCount=1) 全部拒收',
    badRev.rejected === 2 && badRevMissing.rejected === 1 && mem4.data.schemas[0].status === 'ACTIVE');

  // R3：真实文本校验（不传 forcePeScore）：>=0.90 零信息标点微调短接同化；PE<0.30 降级同化；PE>0.85 模式分离；PE∈[0.30,0.85] 再巩固
  const peLow = computeSchemaPeScore({ hasVerifiedConflict: false, oldStatement: 'a', newStatement: 'a' });
  const resSimShortCircuit = applySchemaUpdates(mem4, [
    { action: 'revise', targetId: activeSchId, domain: 'user_preference', statement: '用户偏爱黑咖啡不加糖。', conflictMessageId: 'm-real-01' }
  ], 3, { msgMap, peReconsolidationEnabled: true });
  const resLowPe = applySchemaUpdates(mem4, [
    { action: 'revise', targetId: activeSchId, domain: 'user_preference', statement: '用户仍偏爱黑咖啡不加糖', conflictMessageId: 'm-real-01' }
  ], 3, { msgMap, peReconsolidationEnabled: true });
  check('3b R3 真实文本边界：sim>=0.90 零信息微调短接与 PE<0.30 降级同化（不失稳，旧图式保持 ACTIVE）',
    peLow === 0
    && resSimShortCircuit.reconsolidated === 0
    && resLowPe.reconsolidated === 0
    && mem4.data.schemas[0].status === 'ACTIVE'
    && mem4.data.schemas[0].assimilationCount === 3);

  // R3 真实文本高 PE (>0.85)：完全无关句子 + brokenExpectationCount + windowTension 触发模式分离（不传 forcePeScore）
  mem4.data.windows.push({ no: 4, text: 'w4', turns: 1 });
  const msgMapW4 = new Map([['m-real-04', { messageId: 'm-real-04', windowNo: 4, role: 'user', synthetic: false, bridge: false, content: '完全无关的新话题' }]]);
  const resSep = applySchemaUpdates(mem4, [
    { action: 'revise', targetId: activeSchId, domain: 'world_context', statement: '用户下周要去海边出差写代码', conflictMessageId: 'm-real-04' }
  ], 4, { msgMap: msgMapW4, peReconsolidationEnabled: true, brokenExpectationCount: 1, windowTension: 0.8 });
  check('3c R3 真实文本高 PE (>0.85) 走模式分离（保留旧图式 ACTIVE，新建独立草案 assimilationCount=1）',
    resSep.reconsolidated === 0 && mem4.data.schemas[0].status === 'ACTIVE' && mem4.data.schemas.length === 3 && mem4.data.schemas[2].supersedes === null);

  // R3 真实文本适中 PE ([0.30, 0.85])：明确修订触发非破坏覆盖再巩固，且 peReconsolidation=false 时旁路
  mem4.data.windows.push({ no: 5, text: 'w5', turns: 1 });
  const msgMapW5 = new Map([['m-real-05', { messageId: 'm-real-05', windowNo: 5, role: 'user', synthetic: false, bridge: false, content: '最近胃不好改喝热燕麦奶了' }]]);
  const resOff = applySchemaUpdates(mem4, [
    { action: 'revise', targetId: activeSchId, domain: 'user_preference', statement: '用户改喝热燕麦奶', conflictMessageId: 'm-real-05' }
  ], 5, { msgMap: msgMapW5, peReconsolidationEnabled: false });
  const resValid = applySchemaUpdates(mem4, [
    { action: 'revise', targetId: activeSchId, domain: 'user_preference', statement: '用户因胃部原因改喝热燕麦奶', conflictMessageId: 'm-real-05' }
  ], 5, { msgMap: msgMapW5, peReconsolidationEnabled: true });
  const revisedNew = mem4.data.schemas.find((s) => s.supersedes === activeSchId);
  check('3d R3 正向与开关旁路：peReconsolidation=false 拒收；开启且真实文本 PE 适中时旧置 SUPERSEDED、新 supersedes===old.id',
    resOff.rejected === 1
    && resValid.reconsolidated === 1
    && mem4.data.schemas[0].status === 'SUPERSEDED'
    && revisedNew && revisedNew.status === 'ACTIVE' && revisedNew.assimilationCount >= 3);

  /* ============ 4. M4 四方白名单、ArchiveIntegrity、SubjectState 与 Replay 认证 ============ */
  const replayDir = tmpDir();
  const rBrain = new Brain(replayDir, {
    ...DEFAULTS,
    apiKey: 'sk-test-m4-replay',
    keepTailMessages: 0,
    selfGrowthEnabled: false,
    experimentMode: 'experimental'
  });
  let mockWin = 0;
  rBrain.api.complete = async () => {
    mockWin++;
    const msgId = `m-${String(mockWin * 2 - 1).padStart(6, '0')}`;
    const updates = mockWin === 1
      ? [{ action: 'propose', domain: 'user_preference', statement: '用户喜欢深夜喝冰美式' }]
      : (mockWin === 2
        ? [{ action: 'assimilate', targetId: 'sch-000001', domain: 'user_preference', statement: '用户经常在深夜喝冰美式' }]
        : [{ action: 'revise', targetId: 'sch-000001', domain: 'user_preference', statement: '用户近来改在深夜喝热茶了', conflictMessageId: msgId }]);
    return {
      text: JSON.stringify({
        segments: [{ range: '1-20', userGiven: ['饮品偏好'], chulanExperience: ['记下偏好'], stateEvidence: [], uncertainties: [] }],
        windowSynthesis: {
          stableUserFacts: ['饮品偏好更新'],
          subjectExperiences: ['留意到变化'],
          indexCues: ['深夜', '饮品'],
          schemaUpdates: updates,
          expectationOutcomes: mockWin === 3
            ? [{ id: rBrain.memory.data.expectations[0]?.id, status: 'moot', note: '作废旧约定' }]
            : []
        }
      }),
      observedModel: 'deepseek-chat',
      usage: { prompt_tokens: 40, completion_tokens: 20 }
    };
  };
  // 第 1 窗（提议 + 入库一条会在 W3 作废的预期）
  rBrain.memory.append('user', '晚上喝冰美式');
  rBrain.memory.append('assistant', '记下了');
  await rBrain.closeWindow({ closeReason: 'turn_limit' });
  // 给 W1 加一条独立预期以测试 M5 同拍 moot（或通过 W2/W3）
  rBrain.memory.append('user', '还是冰美式');
  rBrain.memory.append('assistant', '嗯嗯');
  await rBrain.closeWindow({ closeReason: 'turn_limit' });
  // W3：发消息并触发 rev，同时加一个同源 broken expectation 拉高 PE 到 [0.30, 0.85]
  rBrain.memory.data.expectations.push({
    id: 'exp-000001', kind: 'external', source: 'user', text: '旧饮品约定',
    messageId: 'm-000001', windowNo: 1, status: 'open', outcome: null
  });
  rBrain.memory.append('user', '胃不舒服以后深夜改喝热茶啦');
  rBrain.memory.append('assistant', '好的，改喝热茶暖暖胃');
  await rBrain.closeWindow({ closeReason: 'turn_limit' });

  const arcPath = path.join(replayDir, 'experiences.jsonl');
  const integrityReport = ArchiveIntegrityService.checkArchive(arcPath);
  const arcLines = fs.readFileSync(arcPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const hasReconsolidationRec = arcLines.some((r) => r.recordType === 'schema_reconsolidation');

  // 冷启动 SubjectState 不应因 schema_reconsolidation 触发 recoveryPending
  const coldState = new SubjectState(replayDir, { experimentModules: DEFAULTS.experimentModules });
  // 异步 Replay 验证
  const rSvc = new ResearchService(replayDir);
  const taskInfo = rSvc.startReplayTask({});
  let replayStatusObj = null;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 30));
    const st = rSvc.getReplayTaskStatus(taskInfo.taskId);
    if (st && (st.status === 'completed' || st.status === 'failed')) {
      replayStatusObj = st;
      break;
    }
  }
  check('4 M4 四方白名单与 Replay：schema_reconsolidation 落盘且不进 FACTUAL_RECORD_TYPES、Archive CERTIFIED、冷启动不误报、Replay 完成',
    VALID_RECORD_TYPES.has('schema_reconsolidation')
    && !FACTUAL_RECORD_TYPES.has('schema_reconsolidation')
    && hasReconsolidationRec
    && integrityReport.integrity === INTEGRITY_STATUS.CERTIFIED
    && coldState.recoveryPending === false
    && replayStatusObj && replayStatusObj.status === 'completed'
    && replayStatusObj.result && replayStatusObj.result.replayStatus === 'complete',
    `integrity=${integrityReport.integrity}, replay=${replayStatusObj?.result?.replayStatus}`);

  /* ============ 5. M5 同拍抑制、防误伤保护守卫与可逆复活 ============ */
  const m5Snapshots = arcLines.filter((r) => r.recordType === 'memory_dynamics_snapshot');
  const snapW3 = m5Snapshots[m5Snapshots.length - 1];
  const w1TraceInW3 = snapW3 && snapW3.payload && snapW3.payload.snapshot && Array.isArray(snapW3.payload.snapshot.traces)
    ? snapW3.payload.snapshot.traces.find((t) => t.sourceWindowNo === 1)
    : null;
  check('5a M5 关窗同拍即时生效（无滞后一窗）：W3 结算当窗即刻在 memory_dynamics_snapshot 出现 suppressionFactor=0.85',
    w1TraceInW3 && w1TraceInW3.suppressionFactor === 0.85,
    `supp=${w1TraceInW3 && w1TraceInW3.suppressionFactor}`);

  // 独立单测：防误伤守卫（被另一条 ACTIVE 图式或 open 预期引用的窗口保持 1.0）+ 可逆复活 + 下限 0.50 + 开关关闭
  const m5Mgr = new EngramTraceManager({ interferenceSuppression: true });
  const trProtected = m5Mgr.registerTrace({ traceId: 'tr-p', sourceWindowNo: 1, createdWindow: 1 });
  const trVictim = m5Mgr.registerTrace({ traceId: 'tr-v', sourceWindowNo: 2, createdWindow: 2 });
  m5Mgr.decayAll(3, { interferenceSuppression: true, supersededWindows: [2], mootWindows: [] });
  const vAfter1 = m5Mgr.getTrace('tr-v').suppressionFactor;
  const vStr1 = m5Mgr.getTrace('tr-v').currentStrength;
  const pStr1 = m5Mgr.getTrace('tr-p').currentStrength;
  // 连续多次压到下限 0.50
  for (let w = 4; w <= 12; w++) {
    m5Mgr.decayAll(w, { interferenceSuppression: true, supersededWindows: [2] });
  }
  const vFloor = m5Mgr.getTrace('tr-v').suppressionFactor;
  // 强线索点名唤醒温和恢复 +0.15
  const wokeV = m5Mgr.reactivate('tr-v', 13);
  // 开关关闭反向对照
  const m5Off = new EngramTraceManager({ interferenceSuppression: false });
  m5Off.registerTrace({ traceId: 'tr-a', sourceWindowNo: 1, createdWindow: 1 });
  m5Off.registerTrace({ traceId: 'tr-b', sourceWindowNo: 2, createdWindow: 2 });
  m5Off.decayAll(3, { interferenceSuppression: false, supersededWindows: [2], mootWindows: [1] });
  check('5b M5 抑制下限 0.50、可逆复活 +0.15 与开关关闭零干预',
    vAfter1 === 0.85 && vStr1 < pStr1 && vFloor === 0.5 && wokeV.suppressionFactor === 0.65
    && m5Off.getTrace('tr-a').suppressionFactor === 1.0 && m5Off.getTrace('tr-b').suppressionFactor === 1.0,
    `v1=${vAfter1}, floor=${vFloor}, woke=${wokeV.suppressionFactor}`);

  // 端到端防误伤守卫：W1 虽被某旧图式引用且覆盖，但仍被另一条 ACTIVE 图式引用时不得被抑制
  const guardDir = tmpDir();
  const guardBrain = new Brain(guardDir, { ...DEFAULTS, apiKey: 'sk-guard', keepTailMessages: 0, selfGrowthEnabled: false, experimentMode: 'experimental' });
  guardBrain.memory.data.windows.push({ no: 1, text: '窗一混合了咖啡与重要承诺', turns: 1 });
  guardBrain.memory.engramManager.registerTrace({ traceId: 'tr-guard-1', sourceWindowNo: 1, createdWindow: 1 });
  guardBrain.memory.data.schemas = [
    { id: 'sch-000001', domain: 'user_preference', statement: '旧规律会被修订', sourceWindows: [1], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 1, assimilationCount: 2 },
    { id: 'sch-000002', domain: 'relational_norm', statement: '另一条仍引用窗一的活跃规律', sourceWindows: [1], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 1, assimilationCount: 2 }
  ];
  guardBrain.memory.data.windowNo = 2;
  guardBrain.api.complete = async () => ({
    text: JSON.stringify({
      segments: [{ range: '1-20', userGiven: ['更新'], chulanExperience: ['记录'], stateEvidence: [], uncertainties: [] }],
      windowSynthesis: {
        stableUserFacts: ['窗二新事实'],
        subjectExperiences: [],
        schemaUpdates: [{ action: 'revise', targetId: 'sch-000001', domain: 'user_preference', statement: '修订为新规律且与旧句完全不同', conflictMessageId: 'm-000001' }]
      }
    }),
    observedModel: 'deepseek-chat',
    usage: { prompt_tokens: 20, completion_tokens: 10 }
  });
  guardBrain.memory.append('user', '修订一下那个偏好');
  guardBrain.memory.append('assistant', '好的');
  await guardBrain.closeWindow({ closeReason: 'turn_limit' });
  const trGuardAfter = guardBrain.memory.engramManager.getTrace('tr-guard-1');
  check('5c M5 防误伤守卫：仍被其他 ACTIVE 图式引用的窗口不被施加抑制 (suppressionFactor=1.0)',
    trGuardAfter && trGuardAfter.suppressionFactor === 1.0,
    `supp=${trGuardAfter && trGuardAfter.suppressionFactor}`);

  /* ============ 6. 崩溃幂等收尾 + Observability 只读与零正文 + i18n 对称 ============ */
  const idemDir = tmpDir();
  const idemBrain = new Brain(idemDir, { ...DEFAULTS, apiKey: 'sk-idem', keepTailMessages: 0, selfGrowthEnabled: false, experimentMode: 'experimental' });
  idemBrain.memory.append('user', '测试崩溃幂等收尾的真实消息');
  idemBrain.memory.append('assistant', '收到');
  // 模拟 Archive 已写入 Window 1（含 indexCues & schemaUpdates）且 SubjectState 已推进至 Window 2，但 Memory 仍停在 Window 1
  idemBrain.experiencesArchive.appendWindowArchive({
    windowNo: 1,
    epoch: 0,
    actualTurnCount: 1,
    events: [{ eventId: 'evt-1', type: 'message', windowNo: 1, messageId: 'm-000001', source: 'user', payload: { content: '测试崩溃幂等收尾的真实消息', roundNo: 1 } }],
    observations: [],
    interpretations: [],
    segments: [],
    windowSynthesis: {
      stableUserFacts: ['崩溃前归档的事实'],
      subjectExperiences: [],
      indexCues: ['幂等锚词'],
      schemaUpdates: [{ action: 'propose', domain: 'shared_pattern', statement: '崩溃恢复幂等补齐的规律' }]
    },
    rawSummaryText: '崩溃前归档的事实'
  });
  idemBrain.subjectState.data.windowNo = 2;
  const idemDone = await idemBrain.closeWindow({ closeReason: 'turn_limit' });
  check('6a 崩溃幂等收尾：Archive 已写但 Memory 未关窗时重启补跑 indexCues 与 schemaUpdates，且不重复衰减',
    idemDone === true
    && idemBrain.memory.data.windowNo === 2
    && idemBrain.memory.data.schemas.length === 1
    && idemBrain.memory.engramGraph.matchIndexedConcepts('幂等锚词').includes('幂等锚词'));

  const obsOn = collectObservability({ brain: rBrain });
  const obsEmpty = collectObservability({});
  const schemaSpec = obsOn.groups.memory.find((x) => x.id === 'memory.schemas');
  const plastSpec = obsOn.groups.phenotyping.find((x) => x.id === 'phenotyping.memoryPlasticity');
  const schemaEmpty = obsEmpty.groups.memory.find((x) => x.id === 'memory.schemas');
  const plastEmpty = obsEmpty.groups.phenotyping.find((x) => x.id === 'phenotyping.memoryPlasticity');
  const obsStr = JSON.stringify(schemaSpec);
  check('6b Observability 只读与零正文：启用返回准确计数且绝不含图式原文；空/停用上下文严格返 null',
    schemaSpec && schemaSpec.value && schemaSpec.value.activeCount >= 1 && schemaSpec.value.supersededCount >= 1
    && !obsStr.includes('热茶')
    && plastSpec && plastSpec.value && plastSpec.value.suppressedTraces >= 1 && plastSpec.value.conceptCount >= 1
    && schemaEmpty.value === null && plastEmpty.value === null);

  /* ============ 7. R4 当窗防自抑制 & R7 stableUserFacts 数组层防图式抄写回灌 ============ */
  // R4：旧图式 sourceWindows 含当窗 winNo，或配额淘汰当窗草案，以及 decayAll 直传当窗号，均绝不抑制当窗 trace
  const r4Dir = tmpDir();
  const memR4 = new Memory(r4Dir, { memoryDynamics: true, semanticSchemas: true, peReconsolidation: true, interferenceSuppression: true });
  memR4.data.windows.push({ no: 1, text: 'w1', turns: 1 }, { no: 2, text: 'w2', turns: 1 });
  memR4.data.schemas = [
    { id: 'sch-000001', domain: 'user_preference', statement: '旧偏好含当窗', sourceWindows: [1, 2], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 2, assimilationCount: 2 }
  ];
  const r4MsgMap = new Map([['m-r4-01', { messageId: 'm-r4-01', windowNo: 2, role: 'user', synthetic: false, bridge: false, content: '改了' }]]);
  const r4RevRes = applySchemaUpdates(memR4, [
    { action: 'revise', targetId: 'sch-000001', domain: 'user_preference', statement: '全新独立习惯不再喜欢早起跑步', conflictMessageId: 'm-r4-01' }
  ], 2, { msgMap: r4MsgMap, peReconsolidationEnabled: true });
  const r4Mgr = new EngramTraceManager({ interferenceSuppression: true });
  r4Mgr.registerTrace({ traceId: 'tr-cur', sourceWindowNo: 2, createdWindow: 2 });
  r4Mgr.decayAll(2, { interferenceSuppression: true, supersededWindows: [2], mootWindows: [2] });
  check('7a R4 revise/配额淘汰与 decayAll 均严禁将正在关闭的当窗列入自我抑制',
    !r4RevRes.supersededWindowNos.includes(2)
    && r4RevRes.supersededWindowNos.includes(1)
    && r4Mgr.getTrace('tr-cur').suppressionFactor === 1.0);

  // R7：关窗 user prompt 含防抄写提示，且 stableUserFacts 数组层过滤与活跃图式完全相同的条目（保留其余同窗事实）
  const r7Dir = tmpDir();
  const r7Brain = new Brain(r7Dir, { ...DEFAULTS, apiKey: 'sk-r7', keepTailMessages: 0, selfGrowthEnabled: false, experimentMode: 'experimental' });
  r7Brain.memory.data.windows.push({ no: 1, text: 'w1', turns: 1 });
  r7Brain.memory.data.schemas = [
    { id: 'sch-000001', domain: 'user_preference', statement: '用户常在深夜讨论设计方案', sourceWindows: [1], status: 'ACTIVE', supersedes: null, createdWindow: 1, lastAssimilatedWindow: 1, assimilationCount: 2 }
  ];
  r7Brain.memory.data.windowNo = 2;
  let capturedSummaryUserPrompt = '';
  r7Brain.api.complete = async (messages) => {
    capturedSummaryUserPrompt = messages[messages.length - 1].content;
    return {
      text: JSON.stringify({
        segments: [{ range: '1-20', userGiven: ['讨论咖啡'], chulanExperience: ['认真倾听'], stateEvidence: [], uncertainties: [] }],
        windowSynthesis: {
          stableUserFacts: ['用户常在深夜讨论设计方案', '用户今天喝了冰美式'],
          subjectExperiences: ['安静陪伴']
        }
      }),
      observedModel: 'deepseek-chat',
      usage: { prompt_tokens: 20, completion_tokens: 10 }
    };
  };
  r7Brain.memory.append('user', '今天喝了冰美式继续聊设计');
  r7Brain.memory.append('assistant', '我在听呢');
  await r7Brain.closeWindow({ closeReason: 'turn_limit' });
  const w2Text = r7Brain.memory.data.windows.find((w) => w.no === 2)?.text || '';
  check('7b R7 数组层过滤与活跃图式精确重复的 stableUserFacts（保留同窗新事实，且 prompt 含防抄写提示）',
    capturedSummaryUserPrompt.includes('严禁原样抄入 stableUserFacts')
    && !w2Text.includes('用户常在深夜讨论设计方案')
    && w2Text.includes('用户今天喝了冰美式'),
    `w2=${w2Text}`);

  // 7c：R4 配额淘汰保护当窗新建草案（已有 12 条已同化 ACTIVE 图式时，在 W20 提案新草案，新草案保持 ACTIVE 且淘汰最旧既有图式）
  const r4CapDir = tmpDir();
  const memR4Cap = new Memory(r4CapDir, { memoryDynamics: true, semanticSchemas: true, peReconsolidation: true, interferenceSuppression: true });
  memR4Cap.data.schemas = [];
  for (let i = 1; i <= 12; i++) {
    memR4Cap.data.schemas.push({
      id: `sch-${String(i).padStart(6, '0')}`,
      domain: 'user_preference',
      statement: `既有规律习惯编号${i}`,
      sourceWindows: [i],
      status: 'ACTIVE',
      supersedes: null,
      createdWindow: i,
      lastAssimilatedWindow: i,
      assimilationCount: 2
    });
  }
  const capRes = applySchemaUpdates(memR4Cap, [
    { action: 'propose', domain: 'user_preference', statement: '第20窗新增独立规律草案：傍晚散步习惯' }
  ], 20, { peReconsolidationEnabled: true });
  const newestDraft = memR4Cap.data.schemas.find((s) => s.createdWindow === 20);
  const oldestSchema = memR4Cap.data.schemas.find((s) => s.id === 'sch-000001');
  const activeCountAfterCap = memR4Cap.data.schemas.filter((s) => s.status === 'ACTIVE').length;
  check('7c R4 满配额时在 W20 提案新草案不被秒淘汰：新草案保持 ACTIVE、最旧 sch-000001 淘汰且 supersededWindowNos 不含 20',
    newestDraft && newestDraft.status === 'ACTIVE'
    && oldestSchema && oldestSchema.status === 'SUPERSEDED'
    && activeCountAfterCap === 12
    && capRes.supersededWindowNos.includes(1)
    && !capRes.supersededWindowNos.includes(20),
    `newest=${newestDraft?.status}, oldest=${oldestSchema?.status}, active=${activeCountAfterCap}, sup=${JSON.stringify(capRes.supersededWindowNos)}`);

  console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
  process.exit(failures ? 1 : 0);
})();
