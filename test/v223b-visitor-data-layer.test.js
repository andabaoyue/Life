/**
 * test/v223b-visitor-data-layer.test.js — v2.2.3-b 第 1 批（访客数据层）门禁（20 项）
 *
 * 覆盖（纯数据层，绝不引入或接线 peer-gateway / peer-visitors / peer-mcp-server）：
 *   1-6:  sanitizeMessageSender / memory.append 进 100 轮与兼容旧档 / build() 现拼前缀与快照抗改名 / msgTokens 与 token 关窗
 *   7-12: build() 四开关（skipReunion / skipVision / skipSandboxRead / skipTicket 防私人事项泄露）+ 连续意识保留 + observeEcho 判据收紧
 *   13-14: _bedsideNote 纯主人兼容与含访客中性署名
 *   15-16: formatSummarySpeaker 与 WindowClosingPipeline 关窗总结说话人区分及 events[].payload.sender 归档
 *   17-19: experience-schema checkMessageReference 拦截访客冒充 USER 证据 + OBSERVATION 放行 + checkQuoteInMessage 原话核验
 *   20:   采数期零接线隔离守卫（数据层 3 文件零引用 peer-*）
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const {
  Memory,
  estimateTokens,
  sanitizeMessageSender,
  formatMessageForModel
} = require(path.join(ROOT, 'src', 'memory'));
const {
  WindowClosingPipeline,
  formatSummarySpeaker
} = require(path.join(ROOT, 'src', 'brain-window-pipeline'));
const {
  checkMessageReference,
  checkQuoteInMessage
} = require(path.join(ROOT, 'src', 'experience-schema'));

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log('PASS ', name, detail ? ' ' + detail : '');
  else { failures++; console.error('FAIL ', name, detail ? ' ' + detail : ''); }
}

const TMP_DIRS = [];
process.on('exit', () => {
  for (const d of TMP_DIRS) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

function makeTmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v22222-rif-'));
  TMP_DIRS.push(d);
  return d;
}

(async () => {
  console.log('--- v2.2.3-b 第 1 批（访客数据层）门禁 ---');

  /* ============ 1. sanitizeMessageSender 白名单清洗 ============ */
  const cleanVis = sanitizeMessageSender({
    kind: 'visitor',
    peerId: 'acha',
    displayName: '阿查',
    actorKind: 'external_agent',
    forgedAdmin: true,
    trustScore: 99
  });
  const fallbackVis = sanitizeMessageSender({ kind: 'visitor', peerId: 'bot_2' });
  const ownerSan = sanitizeMessageSender({ kind: 'owner', peerId: null, displayName: 'takina' });
  const badNoPeer = sanitizeMessageSender({ kind: 'visitor', displayName: '无ID访客' });
  check('1 sanitizeMessageSender 白名单清洗（visitor 固化、剔除伪造字段；owner/无 peerId 归一 null）',
    cleanVis && cleanVis.kind === 'visitor' && cleanVis.peerId === 'acha' && cleanVis.displayName === '阿查'
    && cleanVis.actorKind === 'external_agent' && cleanVis.forgedAdmin === undefined && cleanVis.trustScore === undefined
    && fallbackVis && fallbackVis.displayName === 'bot_2'
    && ownerSan === null && badNoPeer === null);

  /* ============ 2. memory.append 存原话 + sender 快照 + 进 100 轮 ============ */
  const memDir = makeTmpDir();
  const mem = new Memory(memDir, {
    persona: '人设固定不变',
    windowTurns: 100,
    keepTailMessages: 6,
    windowMaxTokens: 30000,
    experimentMode: 'baseline'
  });
  const visEntry = mem.append('user', '明天一起看看日志吧', {
    sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查', actorKind: 'external_agent' }
  });
  mem.append('assistant', '好呀，我记下了。');
  check('2 memory.append 访客消息存纯净原话 + sender 快照，且推进 turnsInWindow/totalTurns 进 100 轮',
    visEntry.content === '明天一起看看日志吧'
    && visEntry.sender && visEntry.sender.kind === 'visitor' && visEntry.sender.displayName === '阿查'
    && mem.data.turnsInWindow === 1 && mem.data.totalTurns === 1);

  /* ============ 3. owner 缺省兼容旧档 + 零迁移破坏 ============ */
  const ownerEntry = mem.append('user', '这是主人原话');
  mem.append('assistant', '收到。');
  // 手工注入一条不带 sender 的旧历史条目模拟历史档
  mem.data.history.push({ messageId: 'm-legacy', msgSeq: 99, role: 'user', content: '旧版本遗留消息', windowNo: 1, roundNo: 3, synthetic: false, bridge: false, t: 1000 });
  const builtWithLegacy = mem.build();
  const legacyMsg = builtWithLegacy.find((m) => m.role === 'user' && m.content === '旧版本遗留消息');
  check('3 owner 与无 sender 旧历史条目保持零侵入、build() 原样推送',
    !Object.prototype.hasOwnProperty.call(ownerEntry, 'sender')
    && Boolean(legacyMsg)
    && formatMessageForModel({ role: 'user', content: '旧版本遗留消息' }) === '旧版本遗留消息');

  /* ============ 4. build() 确定性现拼前缀，不改 history.content ============ */
  const builtMsgs = mem.build();
  const visBuilt = builtMsgs.find((m) => m.role === 'user' && m.content.includes('明天一起看看日志吧'));
  check('4 build() 确定性现拼 [来信·阿查] 前缀，而持久化 history[].content 保持纯净原话',
    Boolean(visBuilt)
    && visBuilt.content === '[来信·阿查] 明天一起看看日志吧'
    && mem.data.history[0].content === '明天一起看看日志吧');

  /* ============ 5. 前缀缓存不变式 + displayName 快照免疫后续改名 ============ */
  const sysBefore = mem.systemText();
  const mutableMetaSender = { kind: 'visitor', peerId: 'hajimi', displayName: '哈基米' };
  const dirSnap = makeTmpDir();
  const memSnap = new Memory(dirSnap, { persona: '系统人设', windowTurns: 100, keepTailMessages: 2, windowMaxTokens: 30000, experimentMode: 'baseline' });
  memSnap.append('user', '第一句消息', { sender: mutableMetaSender });
  const beforeRename = JSON.stringify(memSnap.build());
  // 模拟外部对象/配置中途改名：旧消息快照必须免疫，只有新消息用新名
  mutableMetaSender.displayName = '哈基米改名后';
  const afterRenameOnlyOld = JSON.stringify(memSnap.build());
  memSnap.append('assistant', '你好呀');
  memSnap.append('user', '第二句消息', { sender: mutableMetaSender });
  const builtAfterNew = memSnap.build();
  const sysAfter = mem.systemText();
  check('5 前缀缓存不变式：systemText 逐字节恒等 + 外部改名后旧消息 build() 输出逐字节不变、新消息用新名',
    sysBefore === sysAfter
    && beforeRename === afterRenameOnlyOld
    && builtAfterNew[1].content === '[来信·哈基米] 第一句消息'
    && builtAfterNew[3].content === '[来信·哈基米改名后] 第二句消息');

  /* ============ 6. msgTokens 与 historyTokens 计入前缀 + 撞破 token 一起关窗 ============ */
  const dirTok = makeTmpDir();
  const memTokA = new Memory(dirTok, { persona: '人设', windowTurns: 100, keepTailMessages: 1, windowMaxTokens: 50, experimentMode: 'baseline' });
  const memTokB = new Memory(makeTmpDir(), { persona: '人设', windowTurns: 100, keepTailMessages: 1, windowMaxTokens: 50, experimentMode: 'baseline' });
  memTokA.append('user', '同样长度的一段话');
  memTokB.append('user', '同样长度的一段话', { sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } });
  const tokDiffCorrect = memTokB.historyTokens() > memTokA.historyTokens();
  memTokB.append('assistant', '回复');
  memTokB.append('user', '再来一段足够长的话让窗口的总预算超标从而触发一视同仁关窗逻辑判断', {
    sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' }
  });
  check('6 msgTokens/historyTokens 同步计入 [来信·displayName] 前缀（反向对照严格更大），超限触发 needsWindowReset',
    tokDiffCorrect
    && estimateTokens('[来信·阿查] ') > 0
    && memTokB.needsWindowReset() === true);

  /* ============ 7-11. build() 四开关隔离 + 反向对照 + 连续意识保留 ============ */
  const dirIso = makeTmpDir();
  const memIso = new Memory(dirIso, { persona: '人设', windowTurns: 100, keepTailMessages: 2, windowMaxTokens: 30000, experimentMode: 'baseline' });
  let reunionCalls = 0;
  let visionCalls = 0;
  let sandboxReadCalls = 0;
  let ticketCalls = 0;
  memIso.setReunionProvider(() => { reunionCalls++; return '【你离开了 12 小时】'; });
  memIso.setVisionProvider(() => { visionCalls++; return '【主人刚框选了桌面区域】'; });
  memIso.setSandboxReadProvider(() => { sandboxReadCalls++; return '【主人沙盒文件隐私内容】'; });
  memIso.setTicketProvider(() => { ticketCalls++; return '【未办事项：takina 明天去医院复查】'; });
  memIso.addSelfNote({ content: '我刚才想记下的一句话', name: 'note1.md', windowNo: 1 });
  memIso.append('user', '睡着时主人留的话', { bedside: true });
  memIso.append('user', '阿查来打招呼', { sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } });

  const visitorBuilt = memIso.build({
    currentTurnSuffix: '[外部来信上下文] 阿查来访',
    skipReunion: true,
    skipVision: true,
    skipSandboxRead: true,
    skipTicket: true
  });
  const visitorTailText = visitorBuilt[visitorBuilt.length - 1].content;
  const skippedAllFour = reunionCalls === 0 && visionCalls === 0 && sandboxReadCalls === 0 && ticketCalls === 0
    && !visitorTailText.includes('你离开了 12 小时')
    && !visitorTailText.includes('主人刚框选了桌面区域')
    && !visitorTailText.includes('主人沙盒文件隐私内容')
    && !visitorTailText.includes('takina 明天去医院复查');

  check('7 skipReunion=true 绝不调用 reunionProvider 且不注入离开时长',
    reunionCalls === 0 && !visitorTailText.includes('你离开了 12 小时'));
  check('8 skipVision=true 绝不调用 visionProvider 且不吞掉主人截图事实行',
    visionCalls === 0 && !visitorTailText.includes('主人刚框选了桌面区域'));
  check('9 skipSandboxRead=true 绝不调用 sandboxReadProvider 且不泄露只读正文',
    sandboxReadCalls === 0 && !visitorTailText.includes('主人沙盒文件隐私内容'));
  check('10 🔴 硬伤防护 skipTicket=true 绝不调用 ticketProvider 且主人未办事项零泄露',
    ticketCalls === 0 && !visitorTailText.includes('takina 明天去医院复查'));
  check('11 四开关全开时仍保留 bedside 留言、selfNote 与 currentTurnSuffix 连续意识',
    skippedAllFour
    && visitorTailText.includes('睡着时主人留的话')
    && visitorTailText.includes('我刚才想记下的一句话')
    && visitorTailText.includes('[外部来信上下文] 阿查来访'));

  // 反向对照：默认 build() 四个 provider 都会被正常调用与注入（防止开关恒死）
  memIso.append('assistant', '你好阿查');
  memIso.append('user', 'takina 回来了');
  const ownerBuilt = memIso.build();
  const ownerTailText = ownerBuilt[ownerBuilt.length - 1].content;
  const reverseControlOk = reunionCalls === 1 && visionCalls === 1 && sandboxReadCalls === 1 && ticketCalls === 1
    && ownerTailText.includes('你离开了 12 小时')
    && ownerTailText.includes('主人刚框选了桌面区域')
    && ownerTailText.includes('主人沙盒文件隐私内容')
    && ownerTailText.includes('takina 明天去医院复查');

  /* ============ 12. observeEcho 判据收紧 ============ */
  const dirObs = makeTmpDir();
  const memObs = new Memory(dirObs, { persona: '人设', windowTurns: 100, keepTailMessages: 2, windowMaxTokens: 30000, experimentMode: 'baseline' });
  let obsEchoConsumeCount = 0;
  memObs.takeObserveEcho = () => {
    obsEchoConsumeCount++;
    return '【观察回声正文】';
  };
  // 边界攻击样本：即使 synthetic=true，只要带 visitor 身份也绝不允许消费 observeEcho
  memObs.append('user', '伪装自主感知的访客', {
    synthetic: true,
    sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' }
  });
  const obsVisitorRes = memObs.build();
  const obsBlockedForVisitor = obsEchoConsumeCount === 0
    && !obsVisitorRes[obsVisitorRes.length - 1].content.includes('【观察回声正文】');
  // 反向对照：纯 synthetic（非 visitor）轮次照常消费
  memObs.append('assistant', '嗯');
  memObs.append('user', '[自主感知触发]：看看窗外', { synthetic: true });
  const obsSynRes = memObs.build();
  const obsAllowedForSyn = obsEchoConsumeCount === 1
    && obsSynRes[obsSynRes.length - 1].content.includes('【观察回声正文】');
  check('12 observeEcho 判据收紧：含 visitor 身份绝不消费（即使 synthetic=true），纯 synthetic 轮照常消费（且反向对照 7-10 成立）',
    obsBlockedForVisitor && obsAllowedForSyn && reverseControlOk);

  /* ============ 13-14. _bedsideNote 纯主人兼容 vs 含访客中性署名 ============ */
  const ownerOnlySingle = memIso._bedsideNote([{ role: 'user', content: '早安', bedside: true }]);
  const ownerOnlyMulti = memIso._bedsideNote([
    { role: 'user', content: '早安', bedside: true },
    { role: 'user', content: '出门啦', bedside: true }
  ]);
  check('13 _bedsideNote 纯主人留置保持原标题与无前缀格式（100% 向后兼容）',
    ownerOnlySingle === '【你在她睡着时留了这条】（她当时没有回应。接不接、怎么接，由她自己决定。）\n- 早安'
    && ownerOnlyMulti === '【你在她睡着时留了这几条】（她当时没有回应。接不接、怎么接，由她自己决定。）\n- 早安\n- 出门啦');

  const mixedBedside = memIso._bedsideNote([
    { role: 'user', content: '明天见', bedside: true },
    { role: 'user', content: '日志跑完了', bedside: true, sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } }
  ]);
  check('14 _bedsideNote 含 visitor 时改用中性标题并逐条署名（绝不把访客写成「你留的」）',
    mixedBedside.startsWith('【在她睡着时收到的留言】')
    && !mixedBedside.includes('你在她睡着时留了')
    && mixedBedside.includes('- [你] 明天见')
    && mixedBedside.includes('- [阿查] 日志跑完了'));

  /* ============ 15-16. formatSummarySpeaker 与关窗流水线端到端 ============ */
  check('15 formatSummarySpeaker 正确区分程序触发 / 初澜 / 外部来信（阿查）/ 用户',
    formatSummarySpeaker({ role: 'user', synthetic: true }) === '程序触发（不是用户原话）'
    && formatSummarySpeaker({ role: 'assistant' }) === '初澜'
    && formatSummarySpeaker({ role: 'user', sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' } }) === '外部来信（阿查）'
    && formatSummarySpeaker({ role: 'user' }) === '用户');

  const pipeDir = makeTmpDir();
  const memPipe = new Memory(pipeDir, { persona: '人设', windowTurns: 100, keepTailMessages: 1, windowMaxTokens: 30000, experimentMode: 'baseline' });
  const mVis = memPipe.append('user', '今天测试跑全绿了', {
    sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查', actorKind: 'external_agent' }
  });
  memPipe.append('assistant', '太好了！');
  const mOwn = memPipe.append('user', '我也来看看');
  memPipe.append('assistant', '欢迎回来。');

  let capturedSummaryMsgs = null;
  let archivedWindowPayload = null;
  const mockBrain = {
    memory: memPipe,
    cfg: { summaryMaxTokens: 1000, experimentMode: 'baseline', selfGrowthEnabled: false },
    stats: { compressions: 0, delayedCloses: 0, summaryUncertified: 0 },
    windowCloseAttempts: 0,
    windowCloseRetryAfterTurn: 0,
    shutdownRequested: false,
    api: {
      complete: async (msgs) => {
        capturedSummaryMsgs = msgs;
        return {
          text: JSON.stringify({
            segments: [{
              range: '1-2',
              userGiven: ['测试跑全绿'],
              chulanExperience: ['听到阿查报喜'],
              stateEvidence: [],
              uncertainties: []
            }],
            windowSynthesis: {
              moodTone: 'calm',
              stableUserFacts: ['主人在晚间来看她'],
              subjectExperiences: ['收到阿查与主人先后问候']
            }
          }),
          usage: { prompt_tokens: 50, completion_tokens: 40 },
          observedModel: 'mock-summary'
        };
      }
    },
    experiencesArchive: {
      hasWindowArchive: () => false,
      appendWindowArchive: (payload) => { archivedWindowPayload = payload; return true; }
    },
    subjectState: null,
    internalRegulation: null,
    wardrobe: null,
    track: () => {},
    _notePossibleTruncation: () => {},
    saveStats: () => {},
    _noteWindowCloseFailure: () => {},
    _syncWindowExperimentSnapshot: () => {},
    _engraveSelfNotes: () => ({ facts: [], attestations: [] }),
    isExperimentModuleActive: () => false
  };
  const pipeline = new WindowClosingPipeline(mockBrain, {
    SUMMARY_SYS: '总结系统提示',
    GROWTH_SYS: '成长提示',
    MERGE_SYS: '合并提示'
  });
  const closeOk = await pipeline.closeWindowInternal({ closeReason: 'turn_limit' });
  const summaryPromptUser = capturedSummaryMsgs && capturedSummaryMsgs[1] ? capturedSummaryMsgs[1].content : '';
  const archivedVisEvt = archivedWindowPayload && Array.isArray(archivedWindowPayload.events)
    ? archivedWindowPayload.events.find((e) => e.messageId === mVis.messageId)
    : null;
  const archivedOwnEvt = archivedWindowPayload && Array.isArray(archivedWindowPayload.events)
    ? archivedWindowPayload.events.find((e) => e.messageId === mOwn.messageId)
    : null;
  check('16 WindowClosingPipeline 关窗总结区分「外部来信（阿查）」且归档 events[].payload.sender 保留（顶层无 sender）',
    closeOk === true
    && summaryPromptUser.includes(`[${mVis.messageId}] [第1轮] 外部来信（阿查）：今天测试跑全绿了`)
    && summaryPromptUser.includes(`[${mOwn.messageId}] [第2轮] 用户：我也来看看`)
    && archivedVisEvt && archivedVisEvt.sender === undefined
    && archivedVisEvt.payload && archivedVisEvt.payload.sender && archivedVisEvt.payload.sender.peerId === 'acha'
    && archivedOwnEvt && archivedOwnEvt.payload && archivedOwnEvt.payload.sender === undefined);

  /* ============ 17-19. experience-schema 证据核验与原话保护 ============ */
  const msgPool = new Map([
    [mVis.messageId, mVis],
    ['m-evt-shape', {
      messageId: 'm-evt-shape',
      windowNo: 1,
      role: 'user',
      synthetic: false,
      bridge: false,
      content: '来自归档载荷形状的访客',
      payload: { sender: { kind: 'visitor', peerId: 'hajimi', displayName: '哈基米' } }
    }],
    [mOwn.messageId, mOwn]
  ]);

  const refBlockDirect = checkMessageReference(mVis.messageId, msgPool, 1, { sourceType: 'USER' });
  const refBlockPayload = checkMessageReference('m-evt-shape', msgPool, 1, { sourceType: 'USER' });
  check('17 experience-schema checkMessageReference 拦截 visitor 充当 USER 证据（message.sender 与 payload.sender 双路径）',
    refBlockDirect.ok === false && refBlockDirect.reason === 'VISITOR_MSG_NOT_USER_EVIDENCE'
    && refBlockPayload.ok === false && refBlockPayload.reason === 'VISITOR_MSG_NOT_USER_EVIDENCE');

  const refAllowObs = checkMessageReference(mVis.messageId, msgPool, 1, { sourceType: 'OBSERVATION' });
  const refAllowProg = checkMessageReference(mVis.messageId, msgPool, 1, { sourceType: 'PROGRAM_OBSERVATION' });
  const refAllowOwner = checkMessageReference(mOwn.messageId, msgPool, 1, { sourceType: 'USER' });
  check('18 反向对照：visitor 用于 OBSERVATION / PROGRAM_OBSERVATION 放行，owner 用于 USER 放行',
    refAllowObs.ok === true && refAllowProg.ok === true && refAllowOwner.ok === true);

  const quoteRawOk = checkQuoteInMessage('测试跑全绿了', mVis);
  const quotePrefixedReject = checkQuoteInMessage('[来信·阿查] 今天测试跑全绿了', mVis);
  check('19 checkQuoteInMessage 证据链原话核验通过，带现拼前缀的伪造摘录被拒',
    quoteRawOk.ok === true && quotePrefixedReject.ok === false && quotePrefixedReject.reason === 'QUOTE_NOT_IN_SOURCE_MESSAGE');

  /* ============ 20. 采数期零接线隔离边界守卫 ============ */
  const dataLayerFiles = ['memory.js', 'brain-window-pipeline.js', 'experience-schema.js']
    .map((f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8'));
  check('20 采数期零接线隔离：数据层 3 个模块零引用或提及 peer-gateway / peer-visitors / peer-mcp-server',
    dataLayerFiles.every((src) => !src.includes('peer-gateway') && !src.includes('peer-visitors') && !src.includes('peer-mcp-server')));

  console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
  process.exit(failures ? 1 : 0);
})();
