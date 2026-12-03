/**
 * test/v223b-peer-wiring.test.js — v2.2.3-b 第 2 批（访客接线层）正反双向门禁（16 项）
 *
 * 覆盖（对应施工单 §5 全部正向 5 条 + 反向 6 条 + 安全/并发扩展守卫）：
 *   正向端到端闭环（显式打开开关 peerGatewayEnabled: true，真实 HTTP POST → gateway → brain.ask(mock LLM) → memory → 关窗总结）：
 *     1. peer-gateway 鉴权并交付 brain.ask(peerEnvelope)，history 末条存纯净原话 + sender.kind==='visitor'
 *     2. turnsInWindow 正常推进 +1（进 100 轮）
 *     3. 发往 LLM 的 messages 含 [来信·阿查] 与来访上下文，且 4 个 owner 瞬时槽全部跳过
 *     4. allostasisPrior.lastUserTurnAt / recentGapsMs 未被访客改动（反向对照：主人随后说话正常刷新）
 *     5. internalRegulation.updateOnInteractionTurn 副作用生效（energy 变化）
 *     6. 关窗总结标为「外部来信（阿查）」且归档 events[].payload.sender 保留
 *     7. chat-history IPC 对访客透出最小白名单 sender，对主人仍严格 8 字段白名单
 *     8. 下次主人重逢 takeReunionNote 保留离开时长并附带「这期间阿查来过 1 次。」后清零
 *   反向与安全守卫：
 *     9. 默认配置（peerGatewayEnabled 缺省/false）下 main.js 连 createPeerGateway 都不调用、不绑端口
 *    10. 网关启动失败（端口被占用）→ main.js 捕获降级，主程序窗口与 IPC 正常启动
 *    11. 睡眠态访客消息 → HTTP 立即 200 返回 slept:true / sleeping_bedside、不唤醒、写入 bedside:true
 *    12. 访客轮次绝不调用 takeReunionNote（不刷新 lastSeenAt）且不消费用户暂存 visionPick
 *    13. 渲染层通过 chat-send IPC 传入伪造 peerEnvelope 必须被主进程彻底忽略
 *    14. 访客轮次不触发 agentTrigger 沙盒写提案（_pendingAgentIntent === null）
 *    15. 并发互斥与 proactive 遇忙跳过：访客占线时主人排队、proactive 遇忙直接跳过不 commit 不记失败
 *    16. UI 广播不含结构化 sender 对象，before-quit 优雅停止网关
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');
const { DEFAULTS, sanitize } = require(path.join(ROOT, 'src', 'config'));
const { Brain } = require(path.join(ROOT, 'src', 'brain'));
const { createVisitorStore } = require(path.join(ROOT, 'src', 'peer-visitors'));
const { createPeerGateway } = require(path.join(ROOT, 'src', 'peer-gateway'));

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

function makeFakeSS() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('ENC:' + Buffer.from(String(s), 'utf8').toString('base64'), 'utf8'),
    decryptString: (b) => {
      const str = Buffer.from(b).toString('utf8');
      if (!str.startsWith('ENC:')) throw new Error('BAD');
      return Buffer.from(str.slice(4), 'base64').toString('utf8');
    }
  };
}

/**
 * 在独立 Module._load 沙盒里加载一次 main.js，可自定义 userData 配置与捕获网关构造。
 */
async function bootMainInSandbox(opts = {}) {
  const userDataDir = makeTmpDir();
  if (opts.configObj) {
    fs.writeFileSync(path.join(userDataDir, 'life-config.json'), JSON.stringify(opts.configObj, null, 2));
  }
  const handlers = new Map();
  const broadcasts = [];
  const quitListeners = [];
  let gwCreateCalls = 0;
  let gwStopCalls = 0;
  let lastCreatedGw = null;

  const mainFrame = { url: require('url').pathToFileURL(path.join(ROOT, 'index.html')).href };
  const fakeWin = {
    isDestroyed: () => false,
    webContents: {
      send: (ch, payload) => broadcasts.push({ ch, payload }),
      on: () => {},
      mainFrame
    },
    on: () => {},
    loadFile: () => {},
    setPosition() {},
    getPosition: () => [100, 100],
    getSize: () => [320, 420],
    setSize() {},
    setBounds() {},
    getBounds: () => ({ x: 100, y: 100, width: 320, height: 420 }),
    isMinimized: () => false,
    show() {},
    focus() {},
    setAlwaysOnTop() {},
    isAlwaysOnTop: () => true,
    setIgnoreMouseEvents() {}
  };

  const mainPath = path.join(ROOT, 'main.js');
  delete require.cache[mainPath];

  const origLoad = Module._load;
  const realPeerGwMod = require(path.join(ROOT, 'src', 'peer-gateway'));
  let capturedBrain = null;
  const brainMod = require(path.join(ROOT, 'src', 'brain'));
  const RealBrain = brainMod.Brain;
  class SpyBrain extends RealBrain {
    constructor(...a) {
      super(...a);
      capturedBrain = this;
    }
  }
  brainMod.Brain = SpyBrain;

  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return {
        app: {
          getPath: () => userDataDir,
          whenReady: () => Promise.resolve(),
          on: (ev, cb) => { if (ev === 'before-quit') quitListeners.push(cb); },
          quit: () => {},
          requestSingleInstanceLock: () => true
        },
        BrowserWindow: Object.assign(function () { return fakeWin; }, { allWindows: [fakeWin] }),
        ipcMain: {
          handle: (ch, fn) => handlers.set(ch, fn),
          on: (ch, fn) => handlers.set('on:' + ch, fn)
        },
        screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
        shell: { openPath: () => {} },
        Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({}) },
        Tray: function () { return { setToolTip() {}, setContextMenu() {}, on() {}, destroy() {} }; },
        globalShortcut: { register: () => true, unregisterAll: () => {} },
        nativeImage: { createFromPath: () => ({}) },
        powerMonitor: { on: () => {} },
        dialog: { showMessageBoxSync: () => 0 },
        session: {
          defaultSession: {
            setPermissionRequestHandler: () => {},
            setPermissionCheckHandler: () => {}
          }
        },
        safeStorage: makeFakeSS()
      };
    }
    if (request === './src/peer-gateway' || request.endsWith('peer-gateway')) {
      return {
        ...realPeerGwMod,
        createPeerGateway: (gwOpts) => {
          gwCreateCalls++;
          const inst = opts.mockGatewayFactory
            ? opts.mockGatewayFactory(gwOpts, () => { gwStopCalls++; })
            : realPeerGwMod.createPeerGateway(gwOpts);
          const origStop = inst.stop.bind(inst);
          inst.stop = async () => { gwStopCalls++; return origStop(); };
          lastCreatedGw = inst;
          return inst;
        }
      };
    }
    return origLoad.apply(this, arguments);
  };

  try {
    require(mainPath);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setTimeout(r, 40));
  } finally {
    Module._load = origLoad;
    brainMod.Brain = RealBrain;
    delete require.cache[mainPath];
  }

  const trustedEvent = () => ({ sender: fakeWin.webContents, senderFrame: fakeWin.webContents.mainFrame });
  return {
    userDataDir,
    brain: capturedBrain,
    handlers,
    broadcasts,
    quitListeners,
    getGwCreateCalls: () => gwCreateCalls,
    getGwStopCalls: () => gwStopCalls,
    getLastGateway: () => lastCreatedGw,
    invoke: (ch, arg, arg2) => handlers.get(ch)(trustedEvent(), arg, arg2)
  };
}

(async () => {
  console.log('--- v2.2.3-b 第 2 批（访客接线层）正反双向门禁 ---');

  /* ============ 一、反向基础门禁（9 & 10）：默认关闭不调 createPeerGateway / 启动失败不拖垮主程序 ============ */
  const defaultBoot = await bootMainInSandbox({
    configObj: { apiKey: 'sk-test-default', motionEnabled: false }
  });
  check('9 反向1：默认配置下 peerGatewayEnabled 为 false，createPeerGateway 严格不被调用（0 端口绑定）',
    DEFAULTS.peerGatewayEnabled === false
    && sanitize({}).peerGatewayEnabled === false
    && defaultBoot.getGwCreateCalls() === 0
    && defaultBoot.handlers.has('chat-send'));

  // 占用一个回环端口，验证开启开关但端口碰撞时 main.js 降级不崩溃
  const blocker = http.createServer((_req, res) => res.end('busy'));
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const occupiedPort = blocker.address().port;
  let failBoot;
  try {
    failBoot = await bootMainInSandbox({
      configObj: { apiKey: 'sk-test-occupied', motionEnabled: false, peerGatewayEnabled: true, peerGatewayPort: occupiedPort }
    });
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
  check('10 反向2：网关启动失败（端口占用）时主程序降级存活，IPC 与 Brain 正常就绪',
    Boolean(failBoot && failBoot.brain && failBoot.handlers.has('chat-send') && failBoot.handlers.has('chat-history')));

  /* ============ 二、正向端到端闭环（显式打开开关跑通全链：1-8） ============ */
  const openDir = makeTmpDir();
  const visitorStore = createVisitorStore({ dataDir: openDir, getSS: makeFakeSS });
  const achaPeer = visitorStore.registerPeer({ peerId: 'acha', displayName: '阿查', actorKind: 'external_agent' });

  // 获取可用端口供 main.js 拉起真实 peer-gateway
  const probeSrv = http.createServer();
  await new Promise((resolve) => probeSrv.listen(0, '127.0.0.1', resolve));
  const livePort = probeSrv.address().port;
  await new Promise((resolve) => probeSrv.close(resolve));

  const mainBoot = await bootMainInSandbox({
    configObj: {
      apiKey: 'sk-test-open',
      motionEnabled: false,
      peerGatewayEnabled: true,
      peerGatewayPort: livePort,
      experimentMode: 'experimental',
      agentTriggerEnabled: true
    }
  });

  // 把访客档案写入 mainBoot 的 userDataDir 并准备 mock LLM + 4 个 owner 瞬时槽观察桩
  const mainStore = createVisitorStore({ dataDir: mainBoot.userDataDir, getSS: makeFakeSS });
  const achaLive = mainStore.registerPeer({ peerId: 'acha', displayName: '阿查', actorKind: 'external_agent' });
  const brain = mainBoot.brain;

  // 注入 4 个 owner 瞬时槽 + 暂存截图，并预先建立主人的重逢先验基准
  const ownerBaseTime = Date.now() - 10 * 60 * 60 * 1000;
  brain.stats.lastSeenAt = ownerBaseTime;
  brain.internalRegulation.allostasisPrior.recordUserTurn(ownerBaseTime - 4 * 60 * 60 * 1000);
  brain.internalRegulation.allostasisPrior.recordUserTurn(ownerBaseTime);
  const lastUserBeforeVisitor = brain.internalRegulation.allostasisPrior.lastUserTurnAt;
  const gapsLenBeforeVisitor = brain.internalRegulation.allostasisPrior.recentGapsMs.length;
  const energyBeforeVisitor = brain.internalRegulation.energy;

  let reunionCalls = 0;
  let ticketCalls = 0;
  brain.takeReunionNote = () => { reunionCalls++; return Brain.prototype.takeReunionNote.call(brain); };
  brain.takeTicketNote = () => { ticketCalls++; return '【未办事项：takina 明天去医院】'; };
  brain.setPendingSandboxRead('【主人沙盒文件机密内容】');
  brain.stageVisionPick({ dataUrl: 'data:image/png;base64,iVBORw0KGgo=', width: 100, height: 100 });

  const capturedApiCalls = [];
  brain.api.stream = async (messages, onDelta) => {
    capturedApiCalls.push(JSON.parse(JSON.stringify(messages)));
    const reply = '你好阿查，我已经记下了。';
    if (onDelta) onDelta(reply);
    return { text: reply, usage: { prompt_tokens: 40, completion_tokens: 15 } };
  };

  // 真发 HTTP POST 到 main.js 拉起的真实 127.0.0.1:<livePort> 网关
  const postResp = await fetch(`http://127.0.0.1:${livePort}/v1/peers/message`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + achaLive.token,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ text: 'takina 昨天跟我说的那个 bug 你记得吗' })
  });
  const postJson = await postResp.json();

  const lastUserInHistory = [...brain.memory.history].reverse().find((m) => m.role === 'user');
  check('1 正向1：开启网关后真实 HTTP 入站打通 brain.ask，history 存纯净原话 + visitor sender',
    postResp.status === 200 && postJson.ok === true && postJson.reply === '你好阿查，我已经记下了。'
    && lastUserInHistory && lastUserInHistory.content === 'takina 昨天跟我说的那个 bug 你记得吗'
    && lastUserInHistory.sender && lastUserInHistory.sender.kind === 'visitor'
    && lastUserInHistory.sender.peerId === 'acha');

  check('2 正向2：turnsInWindow 正常增加 1（进入 100 轮消化流）',
    brain.memory.data.turnsInWindow === 1 && brain.memory.data.totalTurns === 1);

  const firstCallMsgs = capturedApiCalls[0] || [];
  const sentUserMsg = firstCallMsgs.find((m) => m.role === 'user');
  const sentText = sentUserMsg ? sentUserMsg.content : '';
  check('3 正向3：LLM 收到 [来信·阿查] 前缀与来访上下文，且 4 个 owner 瞬时槽零泄露',
    sentText.includes('[来信·阿查] takina 昨天跟我说的那个 bug 你记得吗')
    && sentText.includes('外部来信上下文')
    && !sentText.includes('你离开了')
    && !sentText.includes('takina 明天去医院')
    && !sentText.includes('主人沙盒文件机密内容')
    && !sentText.includes('查看了一块屏幕区域')
    && reunionCalls === 0 && ticketCalls === 0);

  check('4 正向4：allostasisPrior.lastUserTurnAt 与 recentGapsMs 未被访客改动',
    brain.internalRegulation.allostasisPrior.lastUserTurnAt === lastUserBeforeVisitor
    && brain.internalRegulation.allostasisPrior.recentGapsMs.length === gapsLenBeforeVisitor);

  check('5 正向5：internalRegulation.updateOnInteractionTurn 副作用生效（energy 发生变化）',
    brain.internalRegulation.energy !== energyBeforeVisitor);

  // 12 & 14 检查：访客轮次未消费 visionPick，也未触发 agentTrigger
  check('12 反向5：访客轮次不调用 takeReunionNote（不刷新 lastSeenAt）且保留用户暂存 visionPick',
    reunionCalls === 0 && brain.stats.lastSeenAt === ownerBaseTime && brain._visionPick !== null);
  check('14 防越权：访客轮次不触发 agentTrigger 沙盒写提案（_pendingAgentIntent === null）',
    brain._pendingAgentIntent === null);

  // 触发关窗总结（mock api.complete）验证闭环 6
  let summaryDialogue = '';
  let archivedEvts = [];
  brain.api.complete = async (msgs) => {
    summaryDialogue = (msgs && msgs[1] && msgs[1].content) || '';
    return {
      text: JSON.stringify({
        segments: [{ range: '1-1', userGiven: ['阿查问 bug'], chulanExperience: ['回复阿查'], stateEvidence: [], uncertainties: [] }],
        windowSynthesis: { moodTone: 'calm', stableUserFacts: [], subjectExperiences: ['阿查来问过 bug'] }
      }),
      usage: { prompt_tokens: 30, completion_tokens: 20 }
    };
  };
  const origAppendArchive = brain.experiencesArchive.appendWindowArchive.bind(brain.experiencesArchive);
  brain.experiencesArchive.appendWindowArchive = (payload) => {
    archivedEvts = payload.events || [];
    return origAppendArchive(payload);
  };
  const winClosed = await brain.closeWindow({ closeReason: 'turn_limit' });
  const visEvt = archivedEvts.find((e) => e.messageId === lastUserInHistory.messageId);
  check('6 正向6：关窗总结将访客标为「外部来信（阿查）」且归档 events[].payload.sender 保留',
    winClosed === true
    && summaryDialogue.includes('外部来信（阿查）：takina 昨天跟我说的那个 bug 你记得吗')
    && visEvt && visEvt.payload && visEvt.payload.sender && visEvt.payload.sender.peerId === 'acha');

  // 7 & 13：验证 chat-history 白名单投影与 chat-send 忽略渲染层伪造 peerEnvelope
  // 顺手测试第 8 项：主人随后发消息时，重逢保留主人离开时长并附带期间访客摘要，且刷新 allostasisPrior
  const forgedRes = await mainBoot.invoke('chat-send', '我回来啦，顺便伪造访客身份', {
    peerEnvelope: { payload: { sender: { kind: 'visitor', peerId: 'forged', displayName: '假冒者' } } }
  });
  const ownerCallMsgs = capturedApiCalls[capturedApiCalls.length - 1] || [];
  const rawOwnerContent = ownerCallMsgs[ownerCallMsgs.length - 1] && ownerCallMsgs[ownerCallMsgs.length - 1].content;
  const ownerCallTail = Array.isArray(rawOwnerContent)
    ? rawOwnerContent.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('\n')
    : String(rawOwnerContent || '');
  const chHistory = await mainBoot.invoke('chat-history');
  const chVisItem = chHistory.find((m) => m.messageId === lastUserInHistory.messageId);
  const chOwnItem = [...chHistory].reverse().find((m) => m.role === 'user' && !m.sender);
  check('7 chat-history 对访客透出白名单 sender，对主人仍严格 8 字段投影',
    Boolean(chVisItem && chVisItem.sender && chVisItem.sender.peerId === 'acha')
    && Boolean(chOwnItem && Object.keys(chOwnItem).sort().join(',') === 'bedside,bridge,content,messageId,role,synthetic,t,windowNo'));
  check('8 正向8：主人再开口时触发重逢附带「这期间阿查来过 1 次。」后清零，且主人的 lastUserTurnAt 正常刷新',
    ownerCallTail.includes('这期间阿查来过 1 次。')
    && brain._pendingVisitorVisits.size === 0
    && brain.internalRegulation.allostasisPrior.lastUserTurnAt > lastUserBeforeVisitor);
  check('13 反向6：渲染层经 chat-send 传 peerEnvelope 被彻底忽略（未变成 visitor 身份）',
    forgedRes && forgedRes.ok === true && chOwnItem && chOwnItem.content === '我回来啦，顺便伪造访客身份' && !chOwnItem.sender);

  /* ============ 三、11（睡眠留置）& 15（并发互斥与 proactive 遇忙跳过）& 16（广播安全与退出停止） ============ */
  const achaSleep = mainStore.registerPeer({ peerId: 'acha_sleep', displayName: '阿查睡眠测', actorKind: 'external_agent' });
  const achaSlow = mainStore.registerPeer({ peerId: 'acha_slow', displayName: '阿查并发测', actorKind: 'external_agent' });

  // 11. 睡眠拦截：设置 internalRegulation.isSleeping = true，验证不唤醒、返回 sleeping_bedside、写 bedside
  brain.internalRegulation.updateOnSleep(true, { timestamp: Date.now() });
  const sleepPost = await fetch(`http://127.0.0.1:${livePort}/v1/peers/message`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + achaSleep.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '睡着了先留一句话' })
  });
  const sleepJson = await sleepPost.json();
  const bedsideItem = [...brain.memory.history].reverse().find((m) => m.content === '睡着了先留一句话');
  check('11 反向3：睡眠态访客发信立即返回 sleeping_bedside、绝不唤醒、写入 bedside+sender',
    sleepPost.status === 200
    && sleepJson.ok === true && sleepJson.slept === true && sleepJson.deferred === true
    && sleepJson.status === 'sleeping_bedside' && sleepJson.reply === ''
    && brain.internalRegulation.isSleeping === true
    && Boolean(bedsideItem && bedsideItem.bedside === true && bedsideItem.sender && bedsideItem.sender.peerId === 'acha_sleep'));
  brain.internalRegulation.updateOnSleep(false, { timestamp: Date.now() });

  // 15. 并发互斥与 proactive 遇忙跳过
  let releaseSlow = null;
  let slowStreamEntered = null;
  let slowCallCount = 0;
  const slowEnteredPromise = new Promise((resolve, reject) => {
    slowStreamEntered = resolve;
    setTimeout(() => reject(new Error('SLOW_STREAM_TIMEOUT')), 5000);
  });
  brain.api.stream = async (_msgs, _onDelta) => {
    slowCallCount++;
    if (slowCallCount === 1) {
      slowStreamEntered();
      await new Promise((r) => { releaseSlow = r; });
      return { text: '慢回复完成', usage: { prompt_tokens: 10, completion_tokens: 10 } };
    }
    return { text: '主人回复完成', usage: { prompt_tokens: 10, completion_tokens: 10 } };
  };
  const slowVisitorFetch = fetch(`http://127.0.0.1:${livePort}/v1/peers/message`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + achaSlow.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '长消息占用中' })
  });
  await slowEnteredPromise;
  // 此时 visitor 正在执行，发一条 proactive 必须直接跳过（不等待、不 commit）
  const proSkipped = await mainBoot.invoke('chat-send', '（自言自语）', {
    proactive: true,
    offer: { kind: 'idle', at: Date.now(), reason: '想搭话' }
  });
  // 再发一条主人消息必须排队等到 visitor 结束再运行，不提前跑完
  let ownerFinishedEarly = false;
  const ownerQueuedPromise = mainBoot.invoke('chat-send', '排在访客后面的主人话').then((res) => {
    ownerFinishedEarly = true;
    return res;
  });
  await new Promise((r) => setTimeout(r, 30));
  const blockedWhileVisitor = ownerFinishedEarly === false;
  releaseSlow();
  const slowVisRes = await (await slowVisitorFetch).json();
  const ownerQueuedRes = await ownerQueuedPromise;
  check('15 并发互斥：访客占线时 proactive 直接跳过（skipped:true），主人发言排队等待不 abort 访客',
    proSkipped && proSkipped.ok === false && proSkipped.skipped === true
    && blockedWhileVisitor === true
    && slowVisRes.ok === true && slowVisRes.reply === '慢回复完成'
    && ownerQueuedRes && ownerQueuedRes.ok === true && ownerQueuedRes.text === '主人回复完成');

  // 16. UI 广播安全红线与 before-quit 优雅停机
  const inboundEvts = mainBoot.broadcasts.filter((b) => b.ch === 'peer-visitor-inbound');
  const replyDoneEvts = mainBoot.broadcasts.filter((b) => b.ch === 'peer-visitor-reply-done');
  const noSenderInBroadcast = inboundEvts.length > 0 && replyDoneEvts.length > 0
    && inboundEvts.every((b) => b.payload && typeof b.payload.displayName === 'string' && b.payload.sender === undefined)
    && replyDoneEvts.every((b) => b.payload && typeof b.payload.peerId === 'string' && b.payload.sender === undefined);
  for (const cb of [...defaultBoot.quitListeners, ...failBoot.quitListeners, ...mainBoot.quitListeners]) cb();
  await new Promise((r) => setTimeout(r, 40));
  check('16 UI 广播不含结构化 sender 对象且 before-quit 优雅停止网关',
    noSenderInBroadcast && mainBoot.getGwStopCalls() >= 1);

  console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
  process.exit(failures ? 1 : 0);
})();
