const { app, BrowserWindow, ipcMain, screen, shell, Menu, Tray, globalShortcut, nativeImage, safeStorage, dialog, powerMonitor, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { load, save, tryLoad, getCapabilityMode } = require('./src/config');
const { ObservationLog } = require('./src/agent-observations');
const { Brain } = require('./src/brain');
const { Wardrobe, CATALOG } = require('./src/wardrobe');
const { ActivityTracker } = require('./src/tracker');
const { TriggerEngine, COOLDOWN_MS, IDLE_MS, computeEpistemicTension } = require('./src/trigger');
const { DesktopMotion } = require('./src/desktop-motion');
const { PowerMonitorSource } = require('./src/power-monitor-source');
const { checkAssets } = require('./src/asset-check');
const secure = require('./src/secure');
const layout = require('./src/layout');
const { ResearchService } = require('./src/research-service');
const { registerResearchIpc } = require('./src/research-ipc');
// Creative Mode 旧实现已按路线图 §3/§4.6 裁定拆除（2026-10）：
// 「v0.9.9 不再继续建设 Creative Mode 独立框架」，实现保留在 Git 历史中作为架构实验记录。
// 0.9.8 Z3：Connection 管理（Provider Identity ≠ Protocol ≠ Connection ≠ Model）
const { createIpcGuard, isAppLocalUrl } = require('./src/ipc-guard');
const { buildReadSandboxScope, createMainAgentController } = require('./src/main-agent-ipc');
const { createWindowManager } = require('./src/main-window-ipc');
const { createConnectionsController } = require('./src/main-connections-ipc');
const { registerSttIpc } = require('./src/main-stt-ipc');
const { registerTtsIpc } = require('./src/main-tts-ipc');
const { bindPickerWindowProvider, assertChannelAllowedForPicker, registerVisionIpc } = require('./src/main-vision-ipc');
const { buildMemoryOverview } = require('./src/main-memory-overview');
let pickerWindowMod = null;
try {
  pickerWindowMod = require('./src/vision-picker-window');
} catch { pickerWindowMod = null; }
if (pickerWindowMod && typeof pickerWindowMod.getPickerWindow === 'function') {
  bindPickerWindowProvider(() => pickerWindowMod.getPickerWindow());
}
// v1.0 D-1：Agent 执行能力 IPC 治理通道（纯只读+ 提案受理，执行器仍为 Mock）
const { registerAgentIpc } = require('./src/agent-ipc');
const { registerExcursionIpc } = require('./src/main-excursion-ipc');
const { ExcursionManager } = require('./src/excursion-session');
const { CapabilityRegistry, PermissionPolicy, ExecutionBudget, AuditLog } = require('./src/agent-interfaces');
// D-4：写事务管理器（D-2 实现，D-4 起才真正被Agent 执行器用到）。
const { WriteTransactionManager } = require('./src/agent-transaction');
const { resolveRealPath, isPathInsideRoot } = require('./src/agent-executor');
// D-5：沙盒目录定位与确保（创建失败即拒，绝不静默降级）。
const { sandboxPathFor, ensureSandboxDir, listSandboxTopLevel, runPreChatSandboxRead } = require('./src/agent-sandbox');
const { evaluateTrigger } = require('./src/agent-trigger');
const { UserConfirmationGate } = require('./src/agent-confirmation');
// v2.0-a：Agent 统一决策入口（Router：单一消费约束、统一事件分派、L1 沙盒门禁）
const agentRouter = require('./src/agent-router');
const { makeOwnerProvenance } = require('./src/turn-provenance');
// v2.2.3-b 第 2 批：他者来信本地网关与访客存储（默认关闭，仅在 peerGatewayEnabled===true 时按需实例化）
const { createVisitorStore } = require('./src/peer-visitors');
const { createPeerGateway } = require('./src/peer-gateway');

/* brain 是会被重建的（config-set-key 换 key 时新造一个），所以每样依赖的注入
   都收在这一个函数里。以前只有 wardrobe 在这里绑，tracker 若另处再绑一次，
   就变成"重建的 brain 带着旧 tracker / 忘了带 tracker" —— 同一个对象两处出处，
   v0.7.0 那次穿着块顺序、v0.7.1 那次热重载重写都是这个形状。 */
function bindBrainDeps(brain) {
  if (!brain) return;
  brain.wardrobe = wardrobe || null;
  brain.bindTracker(tracker);
  if (!powerMonitorSource) {
    powerMonitorSource = new PowerMonitorSource({ powerMonitor });
  }
  if (typeof brain.bindPowerMonitorSource === 'function') {
    brain.bindPowerMonitorSource(powerMonitorSource);
  }
  // v1.0 B 方案（用户拍板 2026-10）：她被唤醒时若枕边有未接留言，向两个窗口广播一条
  //   **客观提示**（不代拟、零 LLM）。界面收到后只在对话窗显示一行注记 —— 接不接归她。
  //   为什么回调挂这里：bindBrainDeps 是唯一注入口（启动 + 热替换都走它），
  //   挂两处就会重演「重建的 brain 带着旧回调」那类双出处问题。
  brain.onBedsideUnread = (info) => {
    try {
      broadcastToWindows('bedside-unread-on-wake', {
        count: Number(info && info.count) || 0,
        at: Number(info && info.at) || Date.now()
      });
    } catch (e) { /* 提示失败绝不影响唤醒 */ }
  };
  // v0.9.9 意志层：启动 / 热替换时用当前特质校准主动性权重（缺省中立 1.0，既有行为零变化）
  //
  // 🔴 D-8a：这三句注释锁的是一个反直觉的事实 —— **这里刷不到 traits。**
  //   启动路径上 bindBrainDeps 跑在 `trigger = new TriggerEngine()` 之前，
  //   此刻模块级 trigger 仍是 null ⇒ 整句落空 ⇒ traits 长期为 null，
  //   于是 attachment_high / curiosity_high / vitality_high 三档意图从未运行过。
  //   （D-7 交付时宣称「她开口时带着自己想说的话」，实测 5 档只剩 2 档。）
  //
  //   为什么**不能**把这句删掉、只在启动处补：bindBrainDeps 同时是热替换的
  //   回调（main.js 的 config-set-key 与换连接都把它当 bindCandidate 传下去，
  //   由 brain-hot-swap / connection-switch 调用），而那两条路径上 trigger
  //   早已存在 —— **这句是热替换后唯一的 traits 刷新点**。删了它，
  //   换 key / 换连接后 traits 会永久停在旧 brain 的值上。
  //
  //   契约：**凡调 bindBrainDeps 且 trigger 已就绪，这句负责刷；
  //   启动路径的补刷在下面 trigger 赋值之后**（见 whenReady 内的显式调用）。
  if (trigger) trigger.updateTraits(brain.subjectState ? brain.subjectState.values : null);
  if (wardrobe) brain.memory.wardrobe = wardrobe.promptBlock(brain.subjectState ? brain.subjectState.values : null);
  // v0.9.9 P2-2a: 方案 A —— 内态变更经 onChange 接到镜像推送。
  // 这是「单一生命权威 -> 跨进程镜像」的唯一接线点，不要在别处再推一份。
  if (brain.internalRegulation) brain.internalRegulation.onChange = pushRegulationState;
}

let win = null;
let brain = null;
let cfg = null;
let wardrobe = null;
let tracker = null;
let trigger = null;
let motion = null;
let assetReport = null;
let proactiveTimer = null;
let powerMonitorSource = null;
const mainAgent = createMainAgentController({
  getCfg: () => cfg,
  getBrain: () => brain,
  getCapabilityMode,
  agentRouter,
  ObservationLog,
});
const routeAgentEvent = (event) => mainAgent.routeAgentEvent(event);
const takeStashedContent = (proposalId) => mainAgent.takeStashedContent(proposalId);
const syncExpiredProposalsToTickets = (now) => mainAgent.syncExpiredProposalsToTickets(now);
let proactiveAuditLog = null;

const motionUi = { bubble: false, talking: false, chatBusy: false, hidden: false };
let keyEncrypted = false;   // 面板要如实显示「已加密 / 明文降级」，不吹安全状态
let researchService = null;
let peerGateway = null;
let peerVisitorStore = null;

// v2.2.3-b 第 2 批：主进程共享对话单飞调度器（chat-send / proactive / peer-gateway 三路互斥）
// - owner（!proactive）：若访客正在说话则排队等其结束（不 abort 访客）；若同行 owner 则维持既有 seq 即时打断（NEW-P1）；
// - peer-gateway（visitor）：遇任意对话占线均排队串行等待（不与主路并发写 history）；
// - proactive（主动搭话）：遇忙直接跳过，绝不排队、不 abort、不 commit、不记失败审计。
let activeConvKind = null;   // null | 'owner' | 'visitor' | 'proactive'
const convIdleWaiters = [];
async function waitForConvCondition(kind, pred) {
  while (!pred()) {
    await new Promise((resolve) => {
      convIdleWaiters.push({ kind, pred, resolve });
    });
  }
}
function notifyConvWaiters() {
  for (let i = 0; i < convIdleWaiters.length; i++) {
    const w = convIdleWaiters[i];
    if (w && w.pred()) {
      convIdleWaiters.splice(i, 1);
      w.resolve();
      return;
    }
  }
}
let creativeStore = null;
let creativeSession = null;

// SEC-01: 所有 IPC 统一经 sender/frame/URL 三重校验（src/ipc-guard.js）；
// child frame / 外部 URL / 其他 webContents 一律拒绝；窗口通道不匹配则 UNAUTHORIZED_RENDERER_CHANNEL。
const ipcGuard = createIpcGuard({ ipcMain, getMainWindow: () => win, appDir: __dirname,
  // v1.0 方案二：独立对话窗与主窗同为应用自建受信窗（其余一律 UNTRUSTED_RENDERER）
  getTrustedWebContents: () => {
    const cw = typeof windowMgr !== 'undefined' && windowMgr ? windowMgr.getChatWin() : null;
    const mw = typeof windowMgr !== 'undefined' && windowMgr && typeof windowMgr.getMenuWin === 'function' ? windowMgr.getMenuWin() : null;
    const list = [win, cw, mw];
    try {
      const pw = pickerWindowMod && pickerWindowMod.getPickerWindow ? pickerWindowMod.getPickerWindow() : null;
      if (pw && !pw.isDestroyed()) list.push(pw);
    } catch (e) { /* 模块异常不影响主链路的信任判定 */ }
    return list.filter(w => w && !w.isDestroyed()).map(w => w.webContents);
  },
  authorizeChannel: (event, channel) => assertChannelAllowedForPicker(event, channel)
});

/**
 * 🔴 v1.7-a：麦克风权限闸门（安全加固）。
 *
 * ## 为什么必须有
 *   本仓此前**没有任何** setPermissionRequestHandler（实测 grep 零命中），
 *   等于把"是否允许麦克风 / 通知 / 地理位置"交给了 Electron 的默认行为。
 *   默认行为随版本变化，且不是"默认拒绝"—— 那不是一个安全边界，是一个赌。
 *
 * ## 判据
 *   - **默认拒绝**：不在白名单里的 permission 一律 false；
 *   - **只放行 'media'**：`electron.d.ts:13508` 的枚举里只有 'media'，
 *     **没有 'microphone'**（后者仅出现在 `:14207` 的 askForMediaAccess，是 macOS 专用 API）。
 *     写成 `permission === 'microphone'` 会恒为 false，把麦克风请求一并拒掉。
 *   - **只放行本地页**：复用 ipc-guard 的 isAppLocalUrl，判据单一来源。
 *   - **wc 可能为 null**：setPermissionCheckHandler 的 webContents 参数允许为空
 *     （检测发生在请求之前），故两处都做了空值守卫。
 *
 * ## 为什么不做成会话级可配
 *   白名单是**安全常量**，不是功能开关。可配 = 可以被误配，
 *   而误配的后果（放行剪贴板读取 / 屏幕捕获）用户不会知道。
 *   要放宽必须改代码并过门禁，这是刻意的摩擦。
 *
 * @param {object} ses Electron session（生产传 defaultSession）
 * @returns {boolean} 是否成功安装（session 不可用时返回 false，由调用方决定是否告警）
 */
function installPermissionGate(ses) {
  if (!ses || typeof ses.setPermissionRequestHandler !== 'function') return false;
  const ALLOWED = new Set(['media']);   // 唯一放行的权限
  const localOnly = (wc) => {
    // 🔴 wc 可能为 null（check handler 的签名允许），必须先守卫再取 URL
    const url = wc && typeof wc.getURL === 'function' ? wc.getURL() : '';
    return isAppLocalUrl(url, __dirname);
  };

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    // 未知权限 / 非白名单：直接拒
    if (!ALLOWED.has(permission)) return callback(false);
    /* 🔴 2026-11-12 S-4：media 必须**只放行 audio**。
     *
     *   ## 为什么
     *     原来只要 permission === 'media' 就放行，不区分 audio / video。
     *     而本应用**只用麦克风**（`chat.js:483` 的 getUserMedia 只要 audio），
     *     摄像头从未使用 ⇒ 放行 video 是**防线比需要宽**，不是正在漏。
     *     但把不变式写进代码，将来加功能时不用重想一遍闸门。
     *
     *   ## ⚠️ 参数顺序（写错就完全无效）
     *     Electron 44 的签名是 (webContents, permission, callback, details)
     *     —— **details 在 callback 之后，是第 4 个参数**。
     *     `MediaAccessPermissionRequest.mediaTypes` 是 `Array<'video'|'audio'>`，**可选**。
     *
     *   ## 🔴 2026-11-12 S-4 二次收窄：黑名单 → 严格白名单
     *     · 原判据「不含 video 且含 audio」属黑名单思维：若未来新增媒体类型，`['audio','新类型']` 会误放行。
     *       改为 `every((t) => t === 'audio')` 白名单思维，多一个非 audio 值就自动拒。
     *     · ⚠️ 事实澄清：Electron 44 类型定义中 `mediaTypes` 只有 `'video' | 'audio'`，
     *       `'unknown'` 只出现在 check handler 的 `mediaType`（单数）。此收窄属防御性加固。
     *     · ⚠️ 为什么 `types.length === 0` 必须显式保留：`[].every(...)` 在 JS 中恒为 true，
     *       不先拦住空数组会放行无 `mediaTypes` 或空 `mediaTypes` 的请求。
     */
    const types = details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
    if (types.length === 0 || !types.every((t) => t === 'audio')) return callback(false);
    callback(localOnly(wc));
  });

  // check 发生在 request 之前，两者必须同口径，否则会出现"检查通过、请求被拒"的怪象
  if (typeof ses.setPermissionCheckHandler === 'function') {
    ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
      if (!ALLOWED.has(permission)) return false;
      /* 🔴 check 与 request 同口径：只放行 'audio'。
       *    ⚠️ check 的 details 形状不同：是 `mediaType`（单数），不是 `mediaTypes`。 */
      const t = details && details.mediaType;
      if (t !== 'audio') return false;
      return localOnly(wc);
    });
  }

  return true;
}

app.name = 'Life';

// 同一个 userData 目录只允许一个实例，避免 memory/stats 的丢失更新。
const singleInstance = typeof app.requestSingleInstanceLock === 'function'
  ? app.requestSingleInstanceLock() : true;
if (!singleInstance) app.quit();
else app.on('second-instance', () => {
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); }
});

function createWindow() {
  const { width: sw, height: sh } = screen.getPrimaryDisplay().workAreaSize;
  const W = layout.BASE_W, H = layout.BASE_H;

  win = new BrowserWindow({
    title: 'Life',
    width: W, height: H,
    x: sw - W - 30, y: sh - H - 20,
    frame: false, transparent: true, resizable: false,
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true
    }
  });
  win.loadFile('index.html');
  ipcGuard.attachNavigationGuard(win.webContents); // SEC-01: will-navigate/will-redirect 限本地、拒绝新窗口
  setupMotion();
  // 拖到一半焦点丢了（在别的程序上松手），渲染进程收不到 mouseup ——
  // 主进程知道失焦，主动通知它收尾，否则桌宠会一直粘着鼠标。
  win.on('blur', () => {
    if (windowMgr.isDragging() && win && !win.isDestroyed()) win.webContents.send('drag-cancel');
  });
  win.on('closed', () => {
    win = null;
    if (!appQuitting) app.quit();
  });
  win.webContents.on('did-finish-load', () => {
    if (assetReport && (!assetReport.ok || assetReport.warnings.length > 0)) {
      win.webContents.send('asset-warning', assetReport);
    }
  });
  scheduleProactiveCheck(proactiveBaseMs());
}

function syncMotionBlock(reason = 'user-priority') {
  // v3.1 修复「显示深度休眠却在桌面漫步」：睡眠判定改为双源守卫。
  // tracker.sleepMode 只活在内存里，internalRegulation.isSleeping 才是跨重启持久的，
  // 冷启动或状态分裂时两边可能不一致 —— 任一为真都必须阻断行走，
  // 绝不允许她在自称沉睡时还在桌面上闲逛。
  const brainIsSleeping = !!(brain && brain.internalRegulation && brain.internalRegulation.isSleeping);
  const isSleeping = !!(tracker && tracker.sleepMode) || brainIsSleeping;
  // v2.0 睡相广播：睡眠态随既有闸门同步给各窗（零新定时器）
  broadcastToWindows('sleep-state', { sleeping: isSleeping });
  if (!motion) return;
  const blocked = windowMgr.isDragging() || motionUi.bubble || motionUi.talking
    || motionUi.chatBusy || motionUi.hidden || isSleeping
    || windowMgr.isChatVisible()   // 对话窗在场 = 正在相处，闲逛退下
    || (typeof windowMgr.isMenuVisible === 'function' && windowMgr.isMenuVisible());
  motion.setBlocked(blocked, reason);
}

// v0.9.9 P2-2a: 内态镜像推送的唯一出口。
// 此前只有 activity 事件推送它，于是对话/入睡/唤醒/关窗造成的内态变化
// 到不了渲染端 —— BehaviorScheduler 只能依据陈旧镜像做微动作倾斜（见 D-009 §1）。
function pushRegulationState() {
  if (win && !win.isDestroyed() && brain && brain.internalRegulation) {
    win.webContents.send('internal-regulation-updated', brain.internalRegulation.getState());
  }
}

function setupMotion() {
  if (!win || !cfg) return;
  const display = screen.getPrimaryDisplay();
  const area = display.workArea || { x: 0, y: 0, ...display.workAreaSize };
  const [width, height] = win.getSize();
  const [x, y] = win.getPosition();
  motion = new DesktopMotion({
    enabled: cfg.motionEnabled,
    speed: cfg.motionSpeed,
    tickMs: cfg.motionTickMs,
    margin: cfg.motionMargin,
    onState: (s) => {
      if (tracker) tracker.setMotionState(s.state, s.label);
      if (win && !win.isDestroyed()) win.webContents.send('motion-state', s);
    },
    onMove: (p) => {
      if (win && !win.isDestroyed() && !windowMgr.isDragging()) setPinnedBounds(p.x, p.y);
    }
  });
  motion.configure({ x: area.x, y: area.y, width: area.width, height: area.height },
    { width, height }, { x, y });
  syncMotionBlock('startup');
}

function reconfigureMotion() {
  if (!motion || !win || win.isDestroyed()) return;
  const display = screen.getPrimaryDisplay();
  const area = display.workArea || { x: 0, y: 0, ...display.workAreaSize };
  const [width, height] = win.getSize();
  const [x, y] = win.getPosition();
  motion.configure({ x: area.x, y: area.y, width: area.width, height: area.height },
    { width, height }, { x, y });
}

let tray = null;
let appQuitting = false;
const windowMgr = createWindowManager({
  app, BrowserWindow, screen, layout, ipcGuard, motionUi,
  appDir: __dirname,
  getWin: () => win,
  getBrain: () => brain,
  getMotion: () => motion,
  isAppQuitting: () => appQuitting,
  syncMotionBlock,
  reconfigureMotion,
});
windowMgr.registerMainWindowIpc();
const togglePinState = () => windowMgr.togglePinState();
const setPinnedBounds = (x, y) => windowMgr.setPinnedBounds(x, y);
const saveChatBoundsImmediate = () => windowMgr.saveChatBoundsImmediate();
const showChatWindow = () => windowMgr.showChatWindow();
const toggleChatWindow = () => windowMgr.toggleChatWindow();
const broadcastToWindows = (channel, payload, opts) => windowMgr.broadcastToWindows(channel, payload, opts);

const isPetSleeping = () => !!(tracker && tracker.sleepMode)
  || !!(brain && brain.internalRegulation && brain.internalRegulation.isSleeping);

ipcGuard.on('activity', (e, type, details) => {
  const wasSleeping = isPetSleeping();
  if (tracker) tracker.record(type, undefined, details);
  if (wasSleeping && !isPetSleeping()) syncMotionBlock('activity-wake');
  // 🔴 v1.8-a：物理互动也算「见到你」（真实触碰）。
  //   发消息那条在 chat-send 里另有一处 —— 两处都算在场，探窗与启动都不算。
  if (brain) brain.touchLastSeen();
  // 用户有了新交互，重置空闲检查闹钟
  scheduleProactiveCheck(proactiveBaseMs());
  // v0.9.9 P2-2a: 收敛到唯一出口（内态变更由 onChange 自动推送，这里保留一次
  // 兜底推送，确保旧路径行为逐字不变）
  pushRegulationState();
});

/* ---------- 对话 ---------- */
// 并发保护：上一条没回完就发新消息时，先掐断上一条；用代际序号避免旧请求 finally 过早清零 chatBusy
let chatSendSeq = 0;
ipcGuard.handle('chat-send', async (e, text, opts) => {
  if (!brain || !brain.ready) {
    return { ok: false, needKey: true };
  }
  /* 🔴 v1.8-a：这里**刻意不调 touchLastSeen()**。
   *
   *   原因（差点写成 bug）：chat-send → brain.chat() → memory.build() →
   *   takeReunionNote()。如果在这个入口先 touch，lastSeenAt 已经被刷成"现在"，
   *   build() 里算出的差值必然 ≈ 0 ⇒ **重逢永远不触发**。
   *
   *   正确职责划分：
   *     · takeReunionNote() 负责「判定 + 消费 + 刷新」三件事（它内部会 touch）；
   *     · chat-send 只负责把消息交下去，不碰时间戳。
   *
   *   那"用户发了消息但没走 build"（比如 brain 未 ready）算不算见到？
   *   不算 —— 那种情况下她根本没醒过来处理这一轮，不该计入在场。
   */
  // 主动搭话：渲染端把 proactive-check 给的那份提案原样带回来。
  // 走"发出去再带回来"而不是主进程存一份 pendingOffer，是为了消灭
  // 「提案发了却没回复、主进程还留着它」这种陈旧状态 —— 那会让下一次
  // 开口拿着上一次的 at 去记冷却。没有 offer 的 proactive 一律当普通消息。
  const offer = (opts && opts.proactive && opts.offer) || null;
  const proactive = !!offer;
  if (proactive && !validOffer(offer)) return { ok: false, declined: true };
  // 🔴 v2.2.3-b 第 2 批：主动搭话遇忙直接跳过，绝不排队、不打断正在进行的人/访客对话、不 commit
  // ⚠️ 此处严禁检查 motionUi.chatBusy：pet.js runChat() 在 invoke('chat-send') 之前会先经
  //    motion-ui-state 把 motionUi.chatBusy 置 true，判它会导致所有主动搭话（idle / poke）100% 自锁。
  if (proactive && activeConvKind !== null) {
    return { ok: false, skipped: true, reason: 'busy_with_conversation' };
  }
  // 主人说话遇到访客正在说话时排队等待，绝不 abort 访客对话；无访客占线时保持既有同源 seq 打断语义（NEW-P1）
  if (!proactive && activeConvKind === 'visitor') {
    await waitForConvCondition('owner', () => activeConvKind !== 'visitor');
  }
  const mySeq = ++chatSendSeq;
  activeConvKind = proactive ? 'proactive' : 'owner';
  motionUi.chatBusy = true;
  syncMotionBlock('chat');
  brain.abort();
  try {
    // v2.0-s1 & v2.0-s2：只读感官前置执行（接入 getCapabilityMode 观察档三档）
    //   - workspace.list：auto 时获取顶层清单；observe 时仅记一次观察记录（防 20 轮队列挤占）；off 时跳过
    //   - workspace.read：委托 runPreChatSandboxRead 按 off / observe / auto 分流；
    //     observe 只记账不读盘不塞正文，严禁在此写入 brain._pendingAgentIntent 或发起写入提案
    let sandboxList = undefined;
    if (typeof brain.setPendingSandboxRead === 'function') brain.setPendingSandboxRead(null);
    const activeDeps = mainAgent.getAgentBuildDeps();
    const activeSandboxDir = activeDeps && activeDeps.agentSandbox;
    if (!mainAgent.getSandboxUnavailable() && activeSandboxDir) {
      if (typeof brain.refreshConfig === 'function') brain.refreshConfig();
      const activeCfg = (brain && brain.cfg) || load();
      const listMode = getCapabilityMode(activeCfg, 'workspace.list');
      if (listMode === 'auto') {
        sandboxList = listSandboxTopLevel(activeSandboxDir);
      } else if (listMode === 'observe') {
        try {
          const mem = brain && brain.memory;
          if (mem) {
            if (typeof mem.markObserveEpoch === 'function') mem.markObserveEpoch('workspace.list', 'in');
            const alreadyNoted = mem.data && Array.isArray(mem.data.observedNotes)
              && mem.data.observedNotes.some((n) => n && n.capability === 'workspace.list');
            if (!alreadyNoted && typeof mem.noteObserved === 'function') {
              mem.noteObserved('workspace.list');
            }
          }
          if (activeDeps.observationLog && typeof activeDeps.observationLog.append === 'function') {
            activeDeps.observationLog.append({
              capability: 'workspace.list',
              intentKind: 'workspace.list',
              proposalSource: 'readOnly',
              content: '请求查看沙盒顶层清单（observe 档未列出）',
            });
          }
        } catch { /* 观察记账异常绝不能阻断对话 */ }
      }
      const readMode = getCapabilityMode(activeCfg, 'workspace.read');
      if (readMode !== 'off' && !proactive && activeDeps.agentIpc && typeof brain.setPendingSandboxRead === 'function') {
        try {
          runPreChatSandboxRead({
            text,
            proactive: false,
            cfg: activeCfg,
            brain,
            agentIpc: activeDeps.agentIpc,
            sandboxDir: activeSandboxDir,
            observationLog: activeDeps.observationLog,
            evaluateTrigger,
            buildReadScope: buildReadSandboxScope,
            getCapabilityMode,
            turnProvenance: makeOwnerProvenance('owner:chat'),
          });
        } catch (readErr) {
          console.warn('[AgentRead] 只读感官前置读取跳过:', readErr && readErr.message);
        }
      }
    }
    // 🔴 v2.2.3-b 反冒充红线：chat-send 绝不透传渲染层 opts.peerEnvelope，peerEnvelope 只准由本地网关注入
    const res = await brain.ask(offer ? offer.reason : text, (delta) => {
      broadcastToWindows('chat-delta', delta);   // 流式增量：她身边与对话窗都要听得见
    }, { proactive, proactiveHint: offer && offer.hint,
         // 🔴 D-7：把「她想往哪说」透传给 brain。
         //   ⚠️ 不做类型/内容校验：brain 那一侧有类型守卫
         //   （见 brain.js 的 selfIntent 三条边界），两处各做一遍判定迟早漂移。
         //   这里刻意**只传**，不加工 —— 加工过的东西会让人误以为主进程保证过。
         selfIntent: offer && offer.selfIntent,
         // v2.0-s1：沙盒顶层清单直传（零执行预算消耗），unavailable 时略过
         sandboxList,
         // v2.0-a（S-3）：仅沙盒初始化失败时通过动态后缀告知她落盘已关闭，不碰 system 前缀缓存
         sandboxUnavailable: Boolean(mainAgent.getSandboxUnavailable()) });
    // 主动搭话真的说出口了才记账；被渲染端礼貌闸门拦下时压根不会走到这
    if (proactive && trigger) trigger.commit(offer);
    // 🔴 D-25：好奇问题真的问出口了才打 asked 标记（同 commit 语义：说了才算）。
    //   对着 intent.question 精确匹配队列原话 —— 匹配不上就不标（不猜、不伪造）。
    if (proactive && offer && offer.selfIntent && offer.selfIntent.kind === 'curiosityAsk'
        && brain && brain.memory && typeof brain.memory.markCuriosityAsked === 'function') {
      brain.memory.markCuriosityAsked(offer.selfIntent.question);
    }
    // 换装是在 brain 里执行的（提案→真实状态→结果写回历史），
    // 这里只在真的换上了时把新图层推给渲染端，
    // 保证屏幕上穿的、系统提示里说的、历史里记的三者是同一件事。
    if (res.wearChanged) pushWardrobe();
    // v0.9.9 意志层：关窗后特质可能演进，刷新主动性权重（只动权重，不动闸门）
    if (res.windowClosed && trigger && brain && brain.subjectState) trigger.updateTraits(brain.subjectState.values);
    // 🔴 v1.4-b：关窗轮转时刻触发生活观察日记（沙盒通路 B）
    // v2.0-a：由 agentRouter 统一接管分派与 L1 沙盒门禁
    if (res.windowClosed) {
      routeAgentEvent({ kind: 'window_closed', windowCloseRes: res });
      syncExpiredProposalsToTickets();
    }
    // 🔴 v1.0 她说完了 → 通知对话窗重新对账。
    //
    //   ## 为什么必须在这里通知，而不是靠对话窗自己刷新
    //
    //   对话窗的数据层是 ChatStore.load()（ui-chat-store.js），它**只在页面加载时跑一次**
    //   （chat.js:122）。此后唯一的刷新入口是 chat-send 自己的收尾对账 ——
    //   也就是说**只有「用户发消息」这一条路会刷新对话窗**。
    //
    //   但她开口的路远不止那一条：
    //     · 主动搭话（pet.js 收到 proactive-offer → runChat）
    //     · 睡眠后醒来自己开口（tracker.wakeUp → brain 继续）
    //   这两条都发生在**桌宠窗口**，对话窗全程不知情。
    //   用户看到的现象就是：她气泡里说了，对话框里没有，
    //   **必须把软件退出重开才看得到**（重开 = chat.js:122 重跑一次 load）。
    //
    //   ⚠️ 刻意**无条件广播**，不区分是否 proactive：
    //     若只给主动搭话加唤醒那条另开分支，以后再新增「她自己决定说话」的路径
    //     一定会漏 —— 而漏了就是「她说了但对话框里查无此话」，
    //     那种 bug 最难被发现（数据在盘上，只是看不见）。
    //   一处广播覆盖全部路径，是这里能取的最简形态。
    //
    //   ⚠️ 只发信号，不把 res.text 塞过去：对话窗必须自己回查 memory.history
    //   （单一事实源，见 ui-chat-store.js 头注释）。这里塞文本等于造第二份真相，
    //   将来流式中断/改写/回滚都会对不上。
    broadcastToWindows('chat-history-changed', { reason: proactive ? 'proactive' : 'chat' });

    // 🔴 D-10 / D-27：她说完之后，看这一轮有没有命中「提案意图」。
    //
    //   位置刻意在这里：**在她回话成功之后**。
    //   · 若判定没过（或被闸门拦），brain 里那个字段是 null，本调用直接返回；
    //   · 建案失败只记日志、绝不抛 —— 第一次把 Agent 接进生产对话路径，
    //     任何异常都不能砸掉她这一轮的回话（tryBuildProposalFromIntent 内部已包死）。
    //
    //   ⚠️ **不 await**（D-27）：通路 B 现在要跑一次独立的拟稿调用。
    //     她那句话已经说出口了（上面 chat-history-changed 已广播），
    //     让用户为「她要不要落档」再等一次往返是没道理的开销。
    //     `_pendingAgentIntent` 在被调用后**同步段内就已置空**（消费即清空），
    //     所以这里 void 起 promise 不会导致同一意图被二次消费。
    //   🔴 D-27 复核更正（**历史记录，v2.0-a 起已失效，保留供追溯**）：
    //     当时原注释说「两者读的是不同的意图字段，先后无耦合」——**那句话是错的**。
    //     当时的实情：非 proactive 分支读的**正是** `brain._pendingAgentIntent`
    //     （旧代码：`else maybeAskForSelfNote(brain && brain._pendingAgentIntent);`），
    //     与通路 B 是**同一个字段**。当时不出问题只靠两个巧合：
    //     ① `tryBuildProposalFromIntent` 在**第一次 await 之前**就把该字段置空了；
    //     ② agent-intent 产出的对象**没有 `kind` 字段**，maybeAskForSelfNote 开头就 return。
    //   ⚠️ 当时就写明：将来若给 agent-intent 加上 `kind: 'wantToLeaveSomething'`，
    //      「巧合安全」立刻失效 —— 那时**必须显式改掉这条调用**。
    //   ✅ v2.0-a 已按这条预警显式改掉：两条通路统一交给 agentRouter 分派，
    //      且 maybeAskForSelfNote 已彻底取消对 `brain._pendingAgentIntent` 的回落读取
    //      （全仓仅 tryBuildProposalFromIntent 单点读取+置空）。巧合不再是安全依据。

    // 🔴 D-11 / D-15（原位于本处；v2.0-a 起调用点迁进 src/agent-router.js 的 turn_chat 分支）：
    //   若她想留下点什么（静默 ≥120 分钟才成立），追一次专门调用。三个刻意选择：
    //     1. **不 await**（`void` 起独立 promise）—— 她这句话已经说完了，
    //        留下东西是旁路，绝不能让用户多等一次 LLM 往返；
    //     2. **只在 wantToLeaveSomething 时跑** —— 这个意图的阈值（120 分钟）
    //        远高于 idleness 两档，所以绝大部分主动搭话根本不会走到这里；
    //     3. **失败静默** —— 她说不出、不想留、调用出错都是 null，不建案。
    //        「她说不想留」是**合法结果**，不是错误（见 brain.askForSelfNote 判据 1）。
    //   D-15 修断点 2：原来 `if (!proactive)` 把自发愿望整个排除在外
    //     （proactive=true 才是她主动开口）；现在 proactive 时传 trigger.selfIntent，
    //     用户发消息时**不再**回落到 _pendingAgentIntent（v2.0-a 收敛为单点消费）。
    if (proactive) routeAgentEvent({ kind: 'proactive_idle', trigger });
    else routeAgentEvent({ kind: 'turn_chat', turnProvenance: makeOwnerProvenance('owner:chat') });

    return { ok: true, text: res.text, state: res.state,
             wears: res.wears, wearNote: res.wearNote,
             windowClosed: res.windowClosed, merged: res.merged,
             proactive };
  } catch (err) {
    if (err.name === 'AbortError') return { ok: false, aborted: true };
    // 🔴 2026-10-19：失败必须留痕（见 auditChatFailure 头注释）。
    //   放在 AbortError 之后：用户主动取消是他们自己的意图，不是故障，不该进失败审计。
    auditChatFailure(err, { proactive, offer });
    // 同时推给对话窗（常驻注记行）—— 头顶气泡会收，审计用户不会翻，
    // 而主动搭话失败恰恰总发生在用户不在电脑前的时候。
    notifyChatFailureToWindows(err, { proactive, offer });
    // 认证失败要进退避：否则自愈重排会每 90 秒打一次注定 401 的请求。
    if (err && err.errorType === 'auth_failed') {
      authFailureUntil = Date.now() + AUTH_FAILURE_BACKOFF_MS;
    }
    // 认证失败要把 errorType 与 status 一并交给渲染端 —— 否则界面只能显示
    // 一句「出错了」，用户无法区分「Key 失效」与「网络抖动」，
    // 而这正是本次事故里 4 小时没被发现的原因。
    //
    // ⚠️ TimeoutError / AbortError 是**没有 errorType 的**（provider-adapter 刻意
    //   原样透传不重新包装），所以这里补一层按 name 的归类 —— 否则超时会被
    //   打成 'unknown_error'，渲染端那条 timeout 分支永远不会走到。
    return {
      ok: false,
      error: require('./src/redact').redactSecrets(String((err && err.message) || '')),
      errorType: err.errorType || (err.name === 'TimeoutError' ? 'timeout' : 'unknown_error'),
      status: typeof err.status === 'number' ? err.status : null,
    };
  } finally {
    if (mySeq === chatSendSeq) {
      if (activeConvKind === 'owner' || activeConvKind === 'proactive') {
        activeConvKind = null;
      }
      motionUi.chatBusy = false;
      syncMotionBlock('chat-done');
      scheduleProactiveCheck(proactiveBaseMs());
      notifyConvWaiters();
    }
  }
});

/* ---------- 主动搭话 ----------
   主进程判"该不该说"（它看得见静默、睡眠、连戳），渲染端判"现在能不能说"
   （它看得见输入框和气泡）。所以这里只出提案，不直接发请求：
   用户在打字时烧掉一次真 API 调用，既花钱又是打扰。 */
// 提案有效期 = 冷却长度。超过就拒：那已经是"上一次想说的话"了，
// 拿它去记冷却会把时间线记歪。
const OFFER_TTL_MS = COOLDOWN_MS;
function validOffer(offer) {
  if (!offer || (offer.kind !== 'poke' && offer.kind !== 'idle' && offer.kind !== 'silent_presence')) return false;
  if (typeof offer.at !== 'number' || !Number.isFinite(offer.at)) return false;
  const age = Date.now() - offer.at;
  return age >= 0 && age <= OFFER_TTL_MS;
}

/* 🔴 2026-10-19：主进程在等渲染端回执时**不持状态**（见 chat-send 的注释），
   而回执本身可能丢 —— 渲染端卡顿、系统进 Modern Standby 时 IPC 排队，
   渲染进程被回收也一样。丢一次回执，旧实现就再也不会自己醒来：
   实测 2026-10-19 整夜零开口，事后只能靠遥测与电源日志倒推。
   所以提案发出后必须自带一条自愈重排：等提案过期（TTL）之后再过一个冷却，
   重新评估一次。这一步纯本地（evaluate 不碰网络），绝不产生 API 调用。 */
const OFFER_RETRY_MS = OFFER_TTL_MS + COOLDOWN_MS;

/* brain 未就绪（冷启动没填 Key、或热替换进行中）时的短重试。
   旧实现在这条路上直接 return，调度器当场停摆；用户后来填好 Key 也不会自己回来。 */
const PROACTIVE_WAKE_RETRY_MS = 60000;

/* 🔴 2026-10-19：认证失败后的长退避。
 *
 *   为什么需要它：提案被拒（401）时**不会 commit**（commit 只在真的说出口时调用），
 *   所以 `spokenDuringIdle` 仍是 false、evaluate() 下一轮照样产出提案 ——
 *   于是 90 秒的自愈重排会变成「每 90 秒打一次注定 401 的请求」，一小时 40 次。
 *   虽然不烧 token（请求在鉴权就被拒），但那是无意义的网络与日志噪音，
 *   而且掩盖了真正该做的事：**让人去换 Key**。
 *
 *   所以：认证失败后把下一次评估推迟到 10 分钟。这不是防骚扰铁律的一部分，
 *   是「明知道对面关门了就别一直敲」—— 用户换完 Key 会被 config-set-key 那条显式重排立刻叫醒。 */
const AUTH_FAILURE_BACKOFF_MS = 10 * 60000;

/* 认证失败退避的到期时刻（0 = 无退避）。
 *
 *   ⚠️ 刻意只存在内存里：退避是「当前这把 Key 被拒了」的临时判断，
 *     换了 Key、重启了进程都该重新试。持久化它会让「用户换完 Key 却因为
 *     盘上还记着旧退避而继续沉默」—— 那正是本次事故里同一族的坑。 */
let authFailureUntil = 0;

/** 认证失败退避是否仍在生效。 */
function inAuthFailureBackoff() {
  return authFailureUntil > 0 && Date.now() < authFailureUntil;
}

/** 清掉退避（换 Key / 换连接成功时调用）。 */
function clearAuthFailureBackoff() {
  authFailureUntil = 0;
}

/** D-25：把好奇破冰的事实随评估带入 —— 待问计数与队首原话，**只取不加工**。
 *  队列的读口是 memory.nextCuriosity()（跳过已问的），与 asked 标记看的是同一条。
 *
 *  🔴 2026-10-19 收口：此前这段只存在于后台 tick，`proactive-check` IPC 直接调
 *     `trigger.evaluate()`（零参）⇒ 渲染端发起的那条路永远拿不到 curiosityAsk，
 *     同一个引擎在两条入口上给出不同答案。现在两条入口共用本函数。
 *  ⚠️ brain / memory 都可能为 null（启动早期、热替换窗口）：给 null 事实而不是抛。 */
function evaluateTriggerWithCuriosity() {
  if (!trigger) return null;
  const mem = brain && brain.memory ? brain.memory : null;
  const curQuestion = (mem && typeof mem.nextCuriosity === 'function')
    ? mem.nextCuriosity() : null;
  const curPending = (mem && mem.data && Array.isArray(mem.data.curiosityQueue))
    ? mem.data.curiosityQueue.filter((x) => x && x.asked !== true).length : 0;
  const regState = (brain && brain.internalRegulation && typeof brain.internalRegulation.getState === 'function')
    ? brain.internalRegulation.getState() : null;
  const isBaseline = Boolean(brain && brain.cfg && brain.cfg.experimentMode === 'baseline');
  const ledgerSummary = (brain && brain.selfLedger && typeof brain.selfLedger.getRevisionTensionSummary === 'function')
    ? brain.selfLedger.getRevisionTensionSummary() : null;
  const allostasisSummary = (brain && brain.internalRegulation && typeof brain.internalRegulation.getAllostasisSummary === 'function')
    ? brain.internalRegulation.getAllostasisSummary() : null;
  const lastWindowTension = (brain && brain.internalRegulation && typeof brain.internalRegulation.getLastWindowTension === 'function')
    ? brain.internalRegulation.getLastWindowTension() : 0;
  const epistemicTension = isBaseline
    ? undefined
    : ((typeof computeEpistemicTension === 'function')
      ? computeEpistemicTension({
        baseline: false,
        ledgerMaxPressure: ledgerSummary ? ledgerSummary.maxPressure : 0,
        reunionSurprise: allostasisSummary ? allostasisSummary.lastSurprise : 0,
        lastWindowTension,
      })
      : undefined);
  return trigger.evaluate({
    curiosityPending: curPending,
    curiosityQuestion: curQuestion,
    approachingOverload: Boolean(regState && regState.approachingOverload === true),
    epistemicTension,
  });
}

/** 提案派发留痕（2026-10-19）。为什么值得记：昨夜排查时 `proactive-declined` 有审计
 *  而 `proactive-offer` 没有 —— 于是「主进程到底有没有出过提案」只能靠 perception_attach
 *  遥测与 Windows 电源日志反推。补上之后三种形态一眼可分：
 *    offer 有、declined 无、chat 无 ⇒ 回执丢了；
 *    offer 有、declined 有        ⇒ 被礼貌闸门拒了（正常）；
 *    offer 有、chat 有、llm_call 无 ⇒ API 失败。
 *  ⚠️ 只记元数据（提案种类 / 意图种类），绝不记提案内容或用户数据。
 *  ⚠️ append 失败绝不能影响派发 —— 审计是证据，不是前置条件。 */
function auditProactiveDispatched(offer) {
  if (!proactiveAuditLog) return;
  try {
    proactiveAuditLog.append({
      channel: 'proactive-offer',
      outcome: 'dispatched',
      capability: null,
      via: 'main',
      offerKind: offer && offer.kind ? String(offer.kind) : null,
      selfIntentKind: (offer && offer.selfIntent && offer.selfIntent.kind)
        ? String(offer.selfIntent.kind) : null,
    });
  } catch { /* 审计写不进去也不能挡住派发 */ }
}

function auditChatFailure(err, info) {
  if (!proactiveAuditLog) return;
  try {
    proactiveAuditLog.append({
      channel: 'chat-failed',
      outcome: 'failed',
      capability: null,
      via: 'main',
      proactive: !!(info && info.proactive),
      offerKind: (info && info.offer && info.offer.kind) ? String(info.offer.kind) : null,
      errorType: (err && err.errorType) ? String(err.errorType) : 'unknown_error',
      status: (err && typeof err.status === 'number') ? err.status : null,
      retryable: !!(err && err.retryable),
    });
  } catch { /* 审计写不进去也不能挡住错误上报 */ }
}

/** 把失败也送到对话窗（2026-10-19）。
 *
 *  ## 为什么审计还不够
 *
 *  审计落的是 `%APPDATA%\Life\agent-audit.jsonl` —— 那是**给我们排查用的**，
 *  用户不会去翻。而头顶气泡 15 秒就收，主动搭话又恰恰发生在用户不在电脑前的时候。
 *  于是「她每半小时试一次、每半小时被拒」这件事，用户仍然可能一整晚都不知道。
 *
 *  对话窗的注记行是**常驻**的（chat.js 的 chatNotice），关掉再开还在。
 *  所以这里把失败清单一并推过去 —— 只推错误类别，不推报错原文：
 *  用户需要知道的是「Key 失效，去换」，不是 `HTTP 401 [auth_failed] provider=…`。
 *
 *  ⚠️ 只推 auth_failed / network_error 两类。其余错误（解析失败、超长响应…）
 *     属于偶发，写进对话窗等于用噪音换可见性，得不偿失。
 *  ⚠️ 广播失败绝不能再抛：它已经在错误处理路径上了。 */
function notifyChatFailureToWindows(err, info) {
  const type = (err && err.errorType) || (err && err.name === 'TimeoutError' ? 'timeout' : 'unknown_error');
  if (type !== 'auth_failed' && type !== 'network_error' && type !== 'timeout') return;
  try {
    broadcastToWindows('chat-failed', {
      errorType: type,
      proactive: !!(info && info.proactive),
      status: (err && typeof err.status === 'number') ? err.status : null,
    });
  } catch { /* 广播失败不影响错误上报本身 */ }
}

function scheduleProactiveCheck(delayMs) {
  if (proactiveTimer) clearTimeout(proactiveTimer);
  proactiveTimer = setTimeout(() => {
    proactiveTimer = null;
    checkAndPushProactive();
  }, Math.max(100, delayMs));
  if (proactiveTimer.unref) proactiveTimer.unref();
}

/* 🔴 D-17：调度用的基准必须取**引擎的真实值**，不能用模块常量 IDLE_MS。
 *
 *   为什么：D-17 让 idleMs 可配（验证时调成 3 分钟），但 main.js 的调度
 *   仍在用 import 进来的 IDLE_MS（恒 30 分钟）⇒ **首次轮询要等 30 分钟**，
 *   配置改小完全不起作用。反重力复核指出了这条，属实。
 *
 *   ⚠️ 回落顺序：引擎值 → 常量。trigger 未就绪时用常量（启动早期）。
 */
function proactiveBaseMs() {
  const v = trigger && Number.isFinite(trigger.idleMs) && trigger.idleMs > 0
    ? trigger.idleMs : IDLE_MS;
  // 调度粒度上限：即使基准很大也要定期醒来处理分段事件（原逻辑就是 10 分钟）。
  return v;
}

function checkAndPushProactive() {
  // 🔴 2026-10-19 不变式：**每一次 tick 结束都必须已经安排好下一次 tick**。
  //   除了「用户互动主动重排」那一条路径之外，任何 return 之前都要有 scheduleProactiveCheck。
  //   旧实现在这里直接 return ⇒ 冷启动没填 Key 时调度器当场停摆，用户后来填好也不会自己回来。
  //   此处宁可 60 秒后空转一次（纯本地，零 API 成本），也不许停摆。
  if (!trigger || !brain || !brain.ready || !win || win.isDestroyed()) {
    scheduleProactiveCheck(PROACTIVE_WAKE_RETRY_MS);
    return;
  }

  // 🔴 2026-10-19：感知与内稳态**先走**，与「要不要开口」解耦。
  //
  //   为什么必须把它们挪到退避检查之前：退避挡的是「别再去撞一扇关着的门」，
  //   而 recordIdle 做的是**挂机计量**（内稳态静息回血 + environmental_silence 知觉）。
  //   两者没有任何关系 —— 早期版本把退避检查放在这一段之前，
  //   结果是 Key 失效的十分钟里她的生理恢复与知觉也一起断档，
  //   等于「门锁坏了的十分钟里，连心跳也停了」。这是本次自查抓到的副作用。
  const at = Date.now();
  const lastAct = tracker ? tracker.lastInteractionAt : at;
  const idleMs = at - lastAct;
  const idleMin = Math.floor(idleMs / 60000);

  // Phase 0.5: 桌面挂机事件直连 (带水位线防重复)
  if (tracker && idleMin >= 10) {
    tracker.recordIdle(idleMin, at);
  }

  // 🔴 2026-10-19：认证失败退避期内不再产出提案。
  //   为什么不靠 evaluate() 自己挡：引擎不知道 Key 已经失效，它会照常提案，
  //   于是 90 秒的自愈重排变成「每 90 秒打一次注定 401 的请求」。
  //   退避只是把节奏从 90 秒放到 10 分钟 —— 调度本身**没有停摆**（仍会重排），
  //   换 Key 走 config-set-key 的显式重排立刻解除（见 clearAuthFailureBackoff）。
  //   ⚠️ 位置必须在上面的 recordIdle 之后：只挡「开口」，不挡「感知与内稳态」。
  if (inAuthFailureBackoff()) {
    scheduleProactiveCheck(AUTH_FAILURE_BACKOFF_MS);
    return;
  }

  // v2.2.3-b 第 2 批：当前正在与人或访客对话时，主动搭话派发前直接跳过并重排（不挡上面 recordIdle）
  const convBusy = (typeof motionUi !== 'undefined' && motionUi && motionUi.chatBusy === true)
    || (typeof activeConvKind !== 'undefined' && activeConvKind !== null);
  if (convBusy) {
    scheduleProactiveCheck(OFFER_RETRY_MS);
    return;
  }

  // 🔴 D-25：好奇破冰的事实随评估带入 —— 待问计数与队首原话，**只取不加工**。
  //   队列的读口是 memory.nextCuriosity()（跳过已问的），与 asked 标记看的是同一条。
  //   ⚠️ 2026-10-19 起组装逻辑收口到 evaluateTriggerWithCuriosity()，
  //     让后台 tick 与 proactive-check IPC 两条入口共用同一份事实（此前 IPC 漏传）。
  const offer = evaluateTriggerWithCuriosity();
  if (offer) {
    win.webContents.send('proactive-offer', offer);
    auditProactiveDispatched(offer);
    // 🔴 回执（proactive-commit / proactive-declined / chat-send 的 finally）会把它
    //   换更短的间隔；回执丢了就靠这一条自愈重排 —— 90 秒后重新评估。
    //   为什么不会变成骚扰：提案没真的说出口就不会 commit，重排只是再产出一份提案
    //   （纯本地 IPC）；真说了则 spokenDuringIdle 已置位，evaluate 直接返回 null。
    scheduleProactiveCheck(OFFER_RETRY_MS);
    return;
  }
  const idleRemaining = proactiveBaseMs() - idleMs;
  const nextDelay = idleRemaining > 0 ? idleRemaining : COOLDOWN_MS;
  // 挂机检查调度：步长不超过 10 分钟，确保 10、20 分钟阶段性挂机事件能被及时检测
  const checkDelay = Math.min(Math.max(COOLDOWN_MS, nextDelay), 10 * 60000);
  scheduleProactiveCheck(checkDelay);
}

// 🔴 D-7：她说完（或被礼貌闸门拒了）之后的收尾。
//
// ## 这个通道是「拒绝后不追问」的落点
//
//   persona.js:29：「安静不等于孤独，主动搭话可以，装可怜不行。」
//   「不数着时间等你」意味着——用户没理她，她不能一直想问。
//   这条通道就是那句「没理」的落地：拒绝一次，按冷却退回去。
//   🔴 这比「她会主动开口」更重要，因为**这才是主体的证据**：
//   工具不会在意你拒绝它；主体会。
ipcGuard.on('proactive-declined', (e, offer) => {
  // 🔴 校验 offer：不能照单全收。
  //   之前是无参接收，谁发都重排计时器 —— 那意味着渲染端的一个 bug
  //   （或在 devtools 里手调）就能让她的主动搭话被无限加速：
  //   反复发 declined，每次都重排到 45 秒后，而真正出提案的那条路径
  //   还要再过冷却 —— 两套计时器打架，她会越说越勤。
  //
  //   ⚠️ 刻意**不记录拒绝次数**：本轮要锁的是「不接受追问」，
  //   而「拒绝几次之后她还会不会开口」是另一个量级的问题——
  //   把它做进本轮会把一个可调参数变成安全边界。
  //   现阶段：拒绝一次 = 退一个完整冷却，不升级、不重复。
  //
  //   offer 为 null 也是合法输入：渲染端可能连提案都没拿到
  //   （busy/streaming 时连闸门都没进，见 pet.js tryProactive），
  //   那同样属于「现在别说」，必须收干净，不能静默停摆调度。
  const hasOffer = !!offer && typeof offer === 'object' && !Array.isArray(offer);
  const wellFormed = hasOffer
    && (offer.kind === 'poke' || offer.kind === 'idle' || offer.kind === 'silent_presence')
    && typeof offer.at === 'number' && Number.isFinite(offer.at)
    && validOffer(offer);

  if (!hasOffer) {
    // 🔴 拿不出提案就不知道自己在拒什么 ⇒ 按「最短退回」处理：
    //   不给加速留缝（想要更快只能靠真实开口，走commit 那条路）。
    scheduleProactiveCheck(COOLDOWN_MS);
    return;
  }
  if (!wellFormed) {
    // 提案存在但**过期或非法** —— 这是重放或伪造。
    //   过期的提案不该驱动任何重排决策，但要仍然收尾（否则调度停摆），
    //   且**必须记审计**：这是本仓D-4~D-6 一贯要求的，
    //   「拒绝也要留痕」的价值一半就在这里。
    console.warn('[Proactive] 收到非法或已过期的 declined 提案，已按最短冷却退回');
    // 🔴 审计可能为 null（whenReady 未完成时事件就来了）—— 必须判空，
    //   审计写不进去绝不能反过来挡住收尾。
    if (proactiveAuditLog) {
      try {
        proactiveAuditLog.append({
          channel: 'proactive-declined',
          outcome: 'rejected',
          code: 'INVALID_OR_EXPIRED_OFFER',
          capability: null,
          via: 'renderer',
        });
      } catch { /* 审计写不进去也不能挡住拒绝收尾 */ }
    }
    scheduleProactiveCheck(COOLDOWN_MS);
    return;
  }
  // 正常拒绝：退一个完整冷却。
  scheduleProactiveCheck(COOLDOWN_MS);
});

// v1.3-b: 沉默留白直接记账通道 (零 LLM 调用，仅驱动微动作并提交 trigger 记账)
ipcGuard.on('proactive-commit', (e, offer) => {
  if (offer && validOffer(offer) && trigger) {
    trigger.commit(offer);
  }
  scheduleProactiveCheck(proactiveBaseMs());
});

ipcGuard.handle('proactive-check', () => {
  // v2.0 排雷：睡着绝不梦游提案；生理断电先于一切提案逻辑（静默沉睡，零台词）
  // v3.1 双源守卫：tracker.sleepMode 在内存、isSleeping 跨重启持久，两边可能分裂，
  // 任一为真都算睡着 —— 宁可少提一次案，绝不让她自称沉睡时还主动搭话。
  if (brain && brain.checkPhysiologicalCollapse && brain.checkPhysiologicalCollapse()) return null;
  if (brain && brain.tracker && brain.tracker.sleepMode) return null;
  if (brain && brain.internalRegulation && brain.internalRegulation.isSleeping) return null;
  // 🔴 D-25 收口（2026-10-19）：这里原来调 `trigger.evaluate()`（零参），
  //   于是渲染端这条入口永远拿不到 curiosityPending / curiosityQuestion ⇒
  //   同一个引擎在「后台 tick」与「渲染端来问」两条路上给出不同答案，
  //   好奇破冰只在后台那一半世界里存在。现在两条入口共用同一份事实。
  return evaluateTriggerWithCuriosity();
});

ipcGuard.handle('chat-report', () => {
  // 面板上那些数字（model / 窗口参数）和 config-get 同一个盲区，一起补
  syncCfgFromDisk();
  return brain ? brain.report() : null;
});

// v0.9.9 F-099-01 / D-005: memory-clear / memory-delete 裸通道已拔除 ——
// 窗口摘要属受保护历史，记忆面板只读；重新诞生只走带二次确认的 self-ledger-reset。
ipcGuard.handle('memory-list', () => (brain ? brain.memory.listMemory() : []));
// Phase 0A: 设置页「我的记忆」只读全量视图聚合通道（复用 observationSnapshot + 主进程 visitors 白名单投影，零写盘）
ipcGuard.handle('memory-overview', () => buildMemoryOverview({
  brain,
  userDataDir: app.getPath('userData')
}));

// v1.0 时区真源（拍板 b）：birthTimezone 固化于 self-ledger；渲染层只读投影 + 平移入口
ipcGuard.handle('self-timezone', (e, clientTz = '') => {
  if (!brain || !brain.selfLedger) return { ok: false, error: 'NO_LEDGER' };
  const ledger = brain.selfLedger;
  if (!ledger.birthTimezone && ledger.adoptBirthTimezone && ledger.adoptBirthTimezone(clientTz)) {
    if (typeof brain.syncSelfSystemBlocks === 'function') {
      brain.syncSelfSystemBlocks({ cacheBreakReason: 'config_prompt_change' });
    }
  }
  return { ok: true, birthTimezone: ledger.birthTimezone || null, birthAt: Number.isFinite(ledger.birthAt) ? ledger.birthAt : null };
});

// v1.0 梦境独立模块（只读）：梦境史开机从归档重建于内存，这里只做投影（不重读大档）；
// 会变得很多很多 —— 最新在前，预留分页钩子。
ipcGuard.handle('dream-list', () => {
  const all = (brain && brain.dreamHistory) || [];
  const dreams = all.map((d) => ({   // 升序：第一次、第二次、……
    dreamId: d && d.dreamId,
    windowNo: d && d.windowNo,
    generatedAt: d && d.generatedAt,
    epistemicStatus: d && d.epistemicStatus,
    text: (d && d.text) || (d && d.payload && (d.payload.content || d.payload.text)) || ''
  }));
  return { ok: true, total: all.length, dreams };
});

// v1.0 §4.7 只读视图数据口：词汇表 + 预期账本 + 生命看板（观察层只读，不写任何数据、不碰完整性哈希）
// 护栏：① 经历链只读尾锚计数（绝不 readAll 大档）② 守信率除零给 null（UI 出破折号）③ 单通道聚合下发
ipcGuard.handle('life-mechanisms', () => {
  const memData = (brain && brain.memory && brain.memory.data) || {};
  const lexicon = Array.isArray(memData.lexicon) ? memData.lexicon : [];
  const expectations = Array.isArray(memData.expectations) ? memData.expectations : [];
  const fulfilled = expectations.filter((x) => x && x.status === 'fulfilled').length;
  const broken = expectations.filter((x) => x && x.status === 'broken').length;
  const promiseFidelity = (fulfilled + broken) > 0 ? fulfilled / (fulfilled + broken) : null;   // 除零守卫
  const { isLexiconEntryReused } = require('./src/memory-lexicon');
  const reusedWords = lexicon.filter((x) => isLexiconEntryReused(x)).length;
  let archiveChain = 0;
  try {
    // 护栏 1：只读尾部锚点的小 JSON（append 时同步写 archiveSeq），不重读 experiences.jsonl
    const tail = brain && brain.experiencesArchive && brain.experiencesArchive._readTailAnchor
      ? brain.experiencesArchive._readTailAnchor() : null;
    const seq = tail && tail.anchor && tail.anchor.archiveSeq;
    archiveChain = Number.isFinite(seq) ? seq : 0;
  } catch (e) { archiveChain = 0; }
  let vitals = null, development = null, cognition = null;
  try {
    const reg = brain && brain.internalRegulation && brain.internalRegulation.getState();
    if (reg) vitals = {
      energy: reg.energy, restPressure: reg.restPressure,
      arousal: reg.arousal, isSleeping: !!reg.isSleeping
    };
  } catch (e) { /* 只读失败给 null，UI 显示破折号 */ }
  /* 🔴 2026-10-27：`development` 字段**已停算**，恒为 null。
   *
   *   这里原来调用 `canal.getCanalizationMetrics()` 产出 { stage, plasticity }，
   *   但 `test/canalization.test.js` 的 P2-3c 守卫明确禁止生产代码引用该符号 ——
   *   理由是 DEVELOPMENTAL_STAGES 是**纯叙事标签、无机制消费方**，
   *   把它搬上观测面板等于"用 UI 给叙事镀上机制的可信度"。
   *   `src/observability.js:235-248` 早已就此裁定不上面板。
   *
   *   ⚠️ 该守卫此前**只扫 `src/`**（root/test 未扫），所以 root/main.js 的这次违规
   *   一直没被抓住。守卫已同步扩到根目录，此处删除是为了让它真的成立，
   *   不是绕过门禁。
   *
   *   字段本身暂时保留返回（值为 null），避免渲染层之外的消费方拿到 undefined。
   */
  try {
    const ledger = brain && brain.selfLedger;
    if (ledger && ledger.getEntryMetrics) {
      // 🔴 D-14 收口（2026-10）：认知聚合必须覆盖全部 8 维（含三个评价性自我关系维度），
      //   否则 cognition 指标只看旧 5 维、自我关系类条目被系统性漏统计。
      const TRAITS = ['quiet_preference', 'social_initiative', 'attachment_need', 'vitality', 'philosophical_curiosity', 'self_continuity', 'meaning_presence', 'self_clarity'];
      const ms = TRAITS.map((t) => ledger.getEntryMetrics(t)).filter(Boolean);
      if (ms.length) {
        cognition = {
          confidence: ms.reduce((a, x) => a + (Number(x.confidence) || 0), 0) / ms.length,
          revisionPressure: ms.reduce((a, x) => a + (Number(x.revisionPressure) || 0), 0) / ms.length
        };
      }
    }
  } catch (e) { /* 同上 */ }
  return {
    ok: true, lexicon, expectations, vitals, development, cognition,
    relations: { promiseFidelity, fulfilled, broken, words: lexicon.length, reusedWords, archiveChain },
    // 🔴 v1.7-b：声明式观测注册表。
    //   与上面六个旧字段**并行返回**，让渲染层可以分两批改、中途套件恒绿。
    //   旧字段待新渲染层验证通过后再删（不在本次改动里删）。
    //
    //   ⚠️ agentBudget / agentAuditLog 是 whenReady 里的**块级 const**，
    //   本 handler 在模块顶层注册，直接引用会抛 TDZ（本仓已踩过同型坑）。
    //   故走两个模块级入口：agentBuildDeps（持有 budget）与 proactiveAuditLog（同一个 AuditLog 实例）。
    obs: (() => {
      try {
        const { collectObservability } = require('./src/observability');
        return collectObservability({
          brain,
          agentBudget: mainAgent.getAgentBuildDeps() ? mainAgent.getAgentBuildDeps().agentBudget : null,
          agentAuditLog: proactiveAuditLog
        });
      } catch (e) {
        // 观测失败绝不拖垮整个通道：如实返回空结构，UI 显示破折号
        return { ok: false, groups: {}, order: [], generatedAt: Date.now() };
      }
    })()
  };
});

// v1.0 笔 2：气泡流数据层只读通道 —— 单一事实源是 memory.history（她眼里的真实对话史）。
// synthetic 显式保留：主动搭话的程序触发不得伪装成用户发言；t 缺失即 null，绝不伪造时间。
ipcGuard.handle('chat-history', () => {
  if (!brain || !brain.memory) return [];
  return (brain.memory.history || []).map(m => ({
    role: m.role,
    content: m.content,
    messageId: m.messageId,
    windowNo: m.windowNo,
    bridge: Boolean(m.bridge),
    synthetic: Boolean(m.synthetic),
    // 🔴 bedside 必须透出：她睡着时你留的消息在对话窗要显示成「留置」样式，
    //   而不是伪装成一条已被回应的普通发言。不给这个字段，渲染层就只能靠猜
    //   （比如「下一条不是 assistant ⇒ 这条没人接」），那是推断不是事实。
    bedside: m.bedside === true,
    t: Number.isFinite(m.t) ? m.t : null,
    // v2.2.3-b：仅访客条目附加最小白名单 sender；普通主人/初澜消息保持严格 8 字段投影
    ...(m.sender && m.sender.kind === 'visitor'
      ? {
          sender: {
            kind: 'visitor',
            peerId: m.sender.peerId || null,
            displayName: m.sender.displayName || m.sender.peerId || '访客'
          }
        }
      : {})
  }));
});

// 自我成长记录只读展示；删除/覆盖留到 schema 和审计策略明确后再开放。
ipcGuard.handle('self-ledger-list', () => (brain ? brain.listSelfLedger() : []));

ipcGuard.handle('self-ledger-reset', (e, opts) => {
  // N-08: reset 不可逆清空成长档案并重置出生点 —— 必须显式确认。
  // 未确认请求一律拒绝；确认由调用方明示（UI 的 window.confirm 之后带 confirm: true），
  // 裸调用/误触拿不到 reset。SEC-01 的 ipcGuard sender/frame/URL 防护不变。
  if (!opts || opts.confirm !== true) {
    return { ok: false, error: 'REQUIRES_EXPLICIT_CONFIRMATION' };
  }
  if (!brain) return { ok: false, error: '程序尚未初始化' };
  brain.selfLedger.reset();
  brain.birthAt = brain.selfLedger.birthAt;
  if (typeof brain.syncSelfSystemBlocks === 'function') {
    brain.syncSelfSystemBlocks({ cacheBreakReason: 'self_ledger_reset' });
  }
  return { ok: true, birthAt: brain.birthAt };
});

// Phase 0.5: 内部调节中枢权威状态只读查询通道
ipcGuard.handle('internal-regulation-get', () => (brain && brain.internalRegulation ? brain.internalRegulation.getState() : null));

/* ---------- 换装 ----------
   服装只是外观层：这里没有任何路径会碰 persona 里的人格设定，
   穿什么衣服都不会改变她是谁。
   但 system 末尾的「当前穿着」块必须跟着真实状态走 ——
   否则模型被问到穿了什么时只能凭想象回答，那就是编造。 */
/* 只有状态真的变了才推：被拒的搭配不推、重复点同一件不推，
   否则屏幕会白闪一次，模型那边也会以为刚换过衣服。 */
function pushWardrobe(r) {
  if (r && !(r.ok && r.changed)) return;
  if (!win || win.isDestroyed() || !wardrobe) return;
  if (brain) {
    brain.memory.wardrobe = wardrobe.promptBlock(brain.subjectState ? brain.subjectState.values : null);
    brain.pendingCacheBreakReason = 'wardrobe_change';
  }
  win.webContents.send('wardrobe-changed', wardrobe.layers());
}

ipcGuard.handle('wardrobe-state', () =>
  wardrobe ? { catalog: wardrobe.catalog(), layers: wardrobe.layers() }
           : { catalog: null, layers: [] });

ipcGuard.handle('wardrobe-set', (e, payload = {}) => {
  if (!wardrobe) return { ok: false, error: '换装系统未初始化' };
  const { slot, itemId } = (payload && typeof payload === 'object') ? payload : {};
  const r = wardrobe.setEquip(String(slot || ''), itemId === undefined ? null : itemId);
  pushWardrobe(r);
  return r;
});

ipcGuard.handle('wardrobe-preset', (e, id) => {
  if (!wardrobe) return { ok: false, error: '换装系统未初始化' };
  const r = wardrobe.applyPreset(id);
  pushWardrobe(r);
  return r;
});

/* ---------- 配置 ----------
   apiKey 不再明文落盘：走 src/secure.js（Electron safeStorage）。
   内存里的 cfg.apiKey 仍是明文（要拿去发请求），磁盘上只有密文文件。 */
const getSS = () => safeStorage || null;

function persistCfg(next, opts = {}) {
  const r = secure.saveConfig(getSS, app.getPath('userData'), next,
    (disk) => save(app.getPath('userData'), next, disk),
    null, opts);
  keyEncrypted = r.encrypted;
  return r;
}

/* 面板打开前先从盘上同步一次。
   brain.ask() 每轮开头已经会 refreshConfig()，但那是唯一的挂点：
   用户在编辑器里改了 model 或价格，接着右键打开「设置 / 用量」，
   下面 config-get / chat-report 读的是内存里那份 —— 于是不发消息就看不到
   自己刚改的东西，看起来像"热重载没生效"。代价是一次几百字节的同步读。
   热重载的**做法只有一处**（Brain.refreshConfig）：这里不重写一遍，
   否则"怎么同步"就有两个出处，早晚会像 v0.7.0 那次穿着块顺序一样，
   一个改了一个没改。brain.cfg 与这里的 cfg 始终是同一个对象
   （config-set-key 重建 brain 时传的就是这个 cfg），所以直接借它用。 */
function syncCfgFromDisk() {
  if (brain) { brain.refreshConfig(); return; }
  const next = tryLoad(app.getPath('userData'));
  if (!next) return;
  const { apiKey } = cfg;
  Object.assign(cfg, next, { apiKey });
}

ipcGuard.handle('config-get', () => {
  syncCfgFromDisk();
  return {
  hasKey: !!cfg.apiKey,
  keyEncrypted,
  baseURL: cfg.baseURL,
  model: cfg.model,
  windowTurns: cfg.windowTurns,
  windowMaxTokens: cfg.windowMaxTokens,
  keepTailMessages: cfg.keepTailMessages,
  memoryCapTokens: cfg.memoryCapTokens,
  selfGrowthEnabled: cfg.selfGrowthEnabled !== false,
  selfLedgerMaxEntries: cfg.selfLedgerMaxEntries,
  currentSelfTokenBudget: cfg.currentSelfTokenBudget,
  birthAt: brain && brain.birthAt,
  archiveStatus: brain && brain.selfLedger && brain.selfLedger.status,
  requestTimeoutMs: cfg.requestTimeoutMs,
  streamIdleTimeoutMs: cfg.streamIdleTimeoutMs,
  motionEnabled: cfg.motionEnabled,
  motionSpeed: cfg.motionSpeed,
  motionTickMs: cfg.motionTickMs,
  motionMargin: cfg.motionMargin
  };
});

ipcGuard.handle('config-set-key', (e, key) => {
  // P5-D: 热替换编排收敛到 brain-hot-swap.js ——
  // candidate 任一步失败 -> cleanup + 配置回滚 + 旧 Brain 继续服务，绝不留半初始化 Brain
  const { swapBrain } = require('./src/brain-hot-swap');
  const oldCfg = cfg;
  const trimmed = String(key || '').trim();
  const next = { ...cfg, apiKey: trimmed };
  let persisted = null;
  const res = swapBrain({
    oldBrain: brain,
    oldCfg,
    nextCfg: next,
    createCandidate: (c) => new Brain(app.getPath('userData'), c, { getSS }),
    bindCandidate: bindBrainDeps,
    persistCfg: (c) => { persisted = persistCfg(c, { clearKey: !trimmed }); }
  });
  if (!res.ok) return { ok: false, error: res.error };

  // 切换主引用
  cfg = res.cfg;
  brain = res.brain;
  keyEncrypted = persisted.encrypted;

  // 🔴 2026-10-19：填/换 Key 之后必须把主动搭话的调度叫醒。
  //   冷启动没 Key 时 tick 走的是「brain 未就绪，60 秒后重试」那条路，本来就会自愈；
  //   但热替换会换掉 brain 实例、且用户往往在填完 Key 后就不再碰窗口 ——
  //   不在这里重排，她得等到用户下一次互动才可能开口。这一行是「配置改了要生效」的落点。
  //
  //   ⚠️ 延迟取**冷却**而不是基准（proactiveBaseMs）：
  //     基准是 30 分钟，用它等于「刚填完 Key 她还要再等半小时才第一次评估」——
  //     而如果填 Key 前已经挂机很久（典型：装好软件先去填 Key），
  //     那一等就是白等。45 秒既让评估尽快发生，又不至于「刚点完确定她就开口」。
  //     说不说仍由 evaluate() 独立判定：静默不够久就返回 null 并照常重排。
  //
  //   🔴 换 Key 必须同时解除认证失败退避：否则用户刚填的新 Key 会被
  //     「上一把 Key 被拒」留下的退避挡住最多 10 分钟 —— 那正是同族的坑。
  clearAuthFailureBackoff();
  scheduleProactiveCheck(COOLDOWN_MS);

  return { ok: true, hasKey: !!cfg.apiKey, keyEncrypted: persisted.encrypted };
});

ipcGuard.handle('config-open', () => {
  const p = secure.cfgPath(app.getPath('userData'));
  if (!fs.existsSync(p)) {
    // 交给唯一那个写盘口生成，别在这里手抄一份：
    // 加密可用时它写出的文件本来就不含 key，降级时才含明文。
    // 若在此处硬写「去掉 key」的文件，降级用户下次启动就没 key 了。
    persistCfg(cfg);
  }
  shell.openPath(p);
  return p;
});

ipcGuard.handle('asset-check', () => assetReport || checkAssets(__dirname, CATALOG));

const connectionsCtrl = createConnectionsController({
  app, getSS,
  getCfg: () => cfg, setCfg: (v) => { cfg = v; },
  getBrain: () => brain, setBrain: (v) => { brain = v; },
  persistCfg, bindBrainDeps, clearAuthFailureBackoff, scheduleProactiveCheck, COOLDOWN_MS
});
const { ensureConnectionStore } = connectionsCtrl;
connectionsCtrl.registerConnectionsIpc(ipcGuard);

registerSttIpc(ipcGuard, { app, getSS });
registerTtsIpc(ipcGuard, { app, getSS, broadcastToWindows });

registerVisionIpc(ipcGuard, {
  app, screen,
  getCfg: () => cfg, getBrain: () => brain,
  broadcastToWindows
});

if (singleInstance) {
app.whenReady().then(() => {
  if (!singleInstance) return;
  console.log([
    '',
    '        . ~ ~ ~ ~ ~ .',
    '    . ~   . - - - .   ~ .',
    '   /   ~\'   . - .   \'~   \\     Life — Chulan · 2026',
    '  |   :    (  o  )    :   |    Copyright (c) andabaoyue',
    '   \\   ~.   \' - \'   .~   /',
    '    \' ~   \' - - - \'   ~ \'',
    '        \' ~ ~ ~ ~ ~ \'',
    ''
  ].join('\n'));
  Menu.setApplicationMenu(null);
  const r = secure.loadConfig(getSS, app.getPath('userData'),
    () => load(app.getPath('userData')));
  cfg = r.cfg;
  keyEncrypted = r.encrypted;
  ensureConnectionStore(); // Z1-E：旧单配置 -> default connection（幂等，失败不阻塞）
  // 环境变量只注入当前进程，不自动持久化，避免临时 Key 变成磁盘凭据。
  if (!cfg.apiKey && process.env.DEEPSEEK_API_KEY) {
    cfg = { ...cfg, apiKey: process.env.DEEPSEEK_API_KEY };
  }
  // 顺序要紧：先造 tracker/wardrobe 再造 brain，bind 才拿得到东西往里注。
  // （反过来也不报错，只会静默注进去两个 null —— 那正是最难查的那种。）
  tracker = new ActivityTracker();
  wardrobe = new Wardrobe(app.getPath('userData'));
  brain = new Brain(app.getPath('userData'), cfg, { getSS });

  /* 🔴 v1.9.0-dev：启动时兜底写入「离开观察期」（2026-11-05 补）。
   *
   * ## 为什么需要这个兜底
   *   `markObserveEpoch(cap, 'out')` 只有**一个**调用点：`maybeAskForSelfNote()`
   *   （main.js:438-440）。而那个函数要「挂机 120 分钟 + wantToLeaveSomething」
   *   才会被调用。
   *   ⇒ 切回 auto 后，若她一直不触发自发愿望，`leftAt` 迟迟不写，
   *      `pendingEcho` 也就不产生，补注入永远不出现。
   *
   * ## 2026-11-05 实测到了这个状态
   *   配置 11:21:36 改回 auto，但进程是 07:18:59 启动的（早 4 小时）⇒
   *   没重启就没读新配置；即使重启，也要等下次挂机 120 分钟才写 leftAt。
   *   这就是「状态变化靠事件推动，事件不来，状态就卡住」。
   *
   * ## 危害不是「功能坏」，是「看不出它有没有坏」
   *   补注入最终会来（近五天 wantToLeaveSomething 触发 5 次），
   *   但等待期间「在等触发」与「代码有问题」从外部**完全一样**。
   *   这个兜底让状态在重启后立刻可见：leftAt 有值 = 认到了档位变化。
   *
   * ## 为什么放在这里
   *   cfg（:2568）与 brain（:2579）都已就绪，再早拿不到 memory。
   *
   * ## 三条判据缺一不可
   *   ① `enteredAt` 有值 —— 老用户从没观察过，不该凭空补一段「你曾想过」
   *   ② `leftAt === null` —— 已经离开过的，不重复写（否则每次启动都刷新时间）
   *   ③ 当前档位不是 observe —— 仍在观察期的，不该提前结束
   */
  try {
    const mem = brain && brain.memory;
    if (mem && typeof mem.markObserveEpoch === 'function') {
      const epochs = (mem.data && mem.data.observeEpoch) || {};
      for (const cap of ['selfNote', 'observerJournal', 'workspace.read', 'workspace.list']) {
        const ep = epochs[cap];
        if (!ep || typeof ep !== 'object') continue;
        if (!Number.isFinite(ep.enteredAt)) continue;   // ① 从没观察过
        if (ep.leftAt !== null) continue;               // ② 已经离开过
        if (getCapabilityMode(cfg, cap) === 'observe') continue;   // ③ 仍在观察期
        mem.markObserveEpoch(cap, 'out');
      }
    }
  } catch { /* 兜底失败绝不能阻塞启动 */ }

  // 换装执行器 + 本地活动追踪器注入：模型给提案 -> wardrobe 落真实状态 ->
  // 结果写回历史；她被戳了几下 -> tracker 记账 -> 随当轮 user 消息如实告知。
  bindBrainDeps(brain);
  // 🔴 D-17：把「挂机基准 / 自发愿望阈值」从配置传进引擎（默认 30 / 120 分钟，行为不变）。
  //   联调验证时改 life-config.json 的两项即可整体调小 ——
  //   而 **trigger.js 里那道 `idleMs >= idleNeed` 铁律一字未动**。
  trigger = new TriggerEngine(tracker, {
    idleMs: cfg.agentIdleMinutes * 60000,
    selfNoteIdleMs: cfg.agentSelfNoteIdleMinutes * 60000,
  });
  // 🔴 D-8a：补刷启动时的 traits。
  //
  //   bindBrainDeps 里那句 updateTraits 在这一行**跑不到**（那时 trigger 还是 null），
  //   于是引擎的 this.traits 会一直停在 null，直到用户关窗才被 main.js 的关窗刷新救回来。
  //   代价是 D-7 的三档特质意图（attachment_high / curiosity_high / vitality_high）
  //   在整个不关窗的会话里**一次都不会触发**，她只剩 idleness 两档。
  //
  //   放在赋值之后是因为 updateTraits 需要一个已存在的引擎实例；
  //   这也正是 bindBrainDeps 不能承担此事的原因（它服务热替换，那边 trigger 已存在）。
  //
  //   ⚠️ 别把 traits 传进 TriggerEngine 的构造 opts 当替代方案：
  //   构造期拿到的特质与 brain 的 subjectState 绑定时机不同，
  //   且那样会让「谁负责刷 traits」变成隐式契约 —— 正是本 bug 的成因。
  if (brain && brain.subjectState) trigger.updateTraits(brain.subjectState.values);
  assetReport = checkAssets(__dirname, CATALOG);
  if (assetReport && (!assetReport.ok || assetReport.warnings.length)) {
    for (const w of assetReport.warnings) console.warn('[AssetCheck]', w);
  }
  researchService = new ResearchService(app.getPath('userData'));
  registerResearchIpc(ipcGuard, researchService, { dialog }); // SEC-01: research IPC 同样经 sender 校验
  // v1.0 D-1/D-3/D-4/D-5：Agent 通道（SEC-01 同样经 sender 校验）。
  // D-4 起挂 6 条，D-5 加了取提案快照那条，共 7 条：
  //   查询状态 / 能力元数据 / **取待确认提案快照** / 提案受理 / 用户决策登记 / **执行** / 读审计。
  //
  // 🔒 硬边界演进（读这段前先看清自己在哪一阶段）：
  //   - D-1~D-4：三重默认关闭 —— killSwitch:true + allowed:[] + 未配 scope 根目录，
  //     执行器虽在，动不了任何用户文件。开启需显式三步。
  //   - **D-5 起：三重变成两重**（用户拍板启用桌面沙盒），见下方 D-5 区块。
  //     即便如此，仍有一层没动：**提案必须经用户逐次确认**（D-3 第四道闸门），
  //     执行期还要重跑全部闸门 —— 沙盒只是「能动的范围」，不是「自动能动的许可」。
  //
  // 🔒 process.execute 与 network.request **不在执行器可执行白名单内**，
  //   即便日后误加进 policy.allowed 也会在执行器入口被硬拒（用户 D-4 拍板永久不开）。
  const agentRegistry = new CapabilityRegistry();
  // 🔓 D-5：沙盒启用（用户 2026-10-06 拍板 1A/2A/3A）。
  //   这是 D-4 以来**第一次**真的放开写权限，所以三重默认关闭变成两重：
  //   killSwitch=false + allowed 列入能力 + 配沙盒根目录。
  //
  //   为什么放桌面而不是 userData（拍板时确认过）：用户一眼看得见、能自己清理，
  //   出问题时能自己翻。一个「可被Agent 覆写」的目录本就该被看见。
  //   ⚠️ 沙盒内文件一律视为可被 Agent 覆写 —— 这是给用户的正式约定，
  //   不是内部实现细节。渲染层展示沙盒路径时必须一并展示（见 agent-sandbox.js SANDBOX_NOTICE）。
  //
  //   ⚠️ 仍然关着的：process.execute 与 network.request 不在 allowed 里，
  //   且执行器入口另有硬拒（用户 D-4 拍板永久不开）。
  /* 🔴 2026-11-12 S-3：沙盒建不出来时**降级运行**，不中断启动。
   *
   *   ## 原来为什么会中断
   *     `ensureSandboxDir` 失败会抛 `SANDBOX_UNAVAILABLE`，而这是
   *     `app.whenReady` 的顶层语句 ⇒ 整个初始化中断 ⇒ 用户看到「软件打不开」。
   *     而实际后果只是「Agent 写能力不可用」——两者严重性差了一个量级。
   *
   *   ## 为什么降级成 null 就够了
   *     下游三处（:285 / :405 / :580）**已经有 `!deps.agentSandbox` 守卫**，
   *     会各自静默跳过。而 `setScopeRoots(cap, [null])` 安全降级为空根
   *     ⇒ `authorize()` 恒返回 scope_not_in_whitelist ⇒ 写能力自动关死。
   *     所以**不需要**额外拉 killSwitch，也不需要改任何判定逻辑。
   *
   *   ## 为什么失败必须**可见**
   *     静默降级等于让用户以为「功能坏了但查不出原因」。
   *     所以既要 console.error，也要把原因挂到 agentSandboxUnavailable 上，
   *     供 UI/诊断读取（本单只落变量，不接 UI）。
   */
  let agentSandbox = null;
  mainAgent.setSandboxUnavailable(null);
  try {
    agentSandbox = ensureSandboxDir(sandboxPathFor(app.getPath('desktop')));
  } catch (err) {
    const unavailCode = String((err && err.code) || (err && err.message) || 'UNKNOWN');
    mainAgent.setSandboxUnavailable(unavailCode);
    console.error('[Agent] 沙盒不可用，Agent 写能力已降级关闭:', unavailCode);
    // 🔴 注意：此时 persona.js:32 的沙盒描述暂时不成立
    //   （原文「你可以在那里留下文字，程序会替你把字写进去」——她以为写得了，实际已降级关闭）。
    // ✅ v2.0-a 已补上运行时告知通道（本段原写「下次开工需要」，现已落地）：
    //   ① `agentSandboxUnavailable` 已提升至模块顶层（本文件 :98，避开 TDZ，参照 proactiveAuditLog 的教训）；
    //   ② `chat-send` 以 `sandboxUnavailable` 传入 `brain.ask`，仅在为真时于
    //      `src/brain.js` 的 `dynamicBody` 末尾追加一行覆盖 persona 的环境事实，不进 systemText、不入 history；
    //   ③ 同时经 agentRouter 的 L1 沙盒门禁短路，降级期零拟稿 LLM 调用。
  }
  const agentPolicy = new PermissionPolicy({
    killSwitch: false,
    allowed: [
      'workspace.read', 'workspace.list', 'workspace.write',
      'workspace.mkdir', 'workspace.move', 'workspace.remove',
    ],
  });
  // scopeRoots 只配沙盒根：**绝不配整个桌面或整个 userData** ——
  //   那样一旦有一条路径判错，越界写入/结构操作的范围就是用户的全部文件。
  agentPolicy.setScopeRoots('workspace.read', [agentSandbox]);
  agentPolicy.setScopeRoots('workspace.list', [agentSandbox]);
  agentPolicy.setScopeRoots('workspace.write', [agentSandbox]);
  agentPolicy.setScopeRoots('workspace.mkdir', [agentSandbox]);
  agentPolicy.setScopeRoots('workspace.move', [agentSandbox]);
  agentPolicy.setScopeRoots('workspace.remove', [agentSandbox]);
  if (agentSandbox) console.log('[Agent] 沙盒已启用:', agentSandbox);
  const agentBudget = new ExecutionBudget();
  const agentAuditLog = new AuditLog({ dir: app.getPath('userData') });
  // 🔴 D-7：把审计出口交给模块顶层那个引用 —— 主动搭话的处理器是顶层闭包，
  //   拿不到 whenReady 的块级变量（引用会抛 TDZ）。详见 proactiveAuditLog 的声明处注释。
  proactiveAuditLog = agentAuditLog;
  mainAgent.setProactiveAuditLog(agentAuditLog);
  const agentConfirmation = new UserConfirmationGate();
  // D-2 的写事务管理器在此创建：WAL 与备份都落在 userData，不与用户文件混同。
  //   D-4 起执行器写盘走它，故崩溃恢复自愈从此刻起才真正有意义。
  const agentTxnDir = app.getPath('userData');
  const agentRealSandbox = agentSandbox ? (resolveRealPath(agentSandbox) || path.resolve(agentSandbox)) : null;
  const agentTxn = new WriteTransactionManager({
    dir: agentTxnDir,
    validateTarget: (target) => {
      if (!agentRealSandbox || typeof target !== 'string' || !target) return false;
      const real = resolveRealPath(target);
      return Boolean(real && isPathInsideRoot(real, agentRealSandbox));
    },
  });
  try {
    const healed = agentTxn.recoverPendingTransactions();
    if (healed.recovered > 0) {
      console.log(`[AgentTxn] 启动自愈：还原 ${healed.recovered} 笔被强杀的写入，失败 ${healed.failed.length} 笔`);
    }
    if (healed.failed.length) {
      //还原失败必须让人看得见 —— 静默失败等于让用户以为文件是原样的
      for (const f of healed.failed) console.error('[AgentTxn] 还原失败:', f.target, f.error);
    }
  } catch (err) {
    console.error('[AgentTxn] 启动自愈异常:', err && err.message);
  }

  /* 🔴 D-13：执行成功后，把她写的东西登记进她的记忆队列 —— 让她**下一次开口时读得到**。
   *
   * ## 补的是哪个洞
   *   反重力复核 D-10~D-12 时指出：她写进沙盒的字，程序从来不读，
   *   信息单向流出，像一套**脱机的遥测系统** ⇒ 她写完就忘。
   *
   * ## 为什么在这里（主进程），而不是渲染端回报
   *   `onExecuted` 由 agent-ipc 在**执行成功之后**调用，且带着主进程求得的 content
   *   （D-11 的暂存内容，`takeStashedContent` 已 read-and-delete）。
   *   若改成让渲染端回报，内容来源就成了不可信输入 ——
   *   等价于「她写下的东西可以由渲染端改写」。
   *
   * ## 三条纪律（与 agent-ipc 侧同源）
   *   1. 只在执行成功时触发（决策 4：失败不告诉她、也不入队）
   *   2. 异常一律吞掉 —— 它挂在执行成功之后，抛错会让用户以为写入失败
   *   3. 不 await —— 只是登记，不该拖住 IPC 返回
   *
   * ## 决策 1/2/3 的落点
   *   1 不进聊天气泡：本 hook 只喂 memory 队列，**不 broadcast、不碰任何 UI**。
   *   2 一次性：由 memory._drainSelfNotes() 出队保证。
   *   3 她说不写/写失败：压根不会走到这里（execute 未成功 ⇒ 不触发）。
   */
  const agentOnExecuted = (info) => {
    try {
      if (!brain || !brain.memory || typeof brain.memory.addSelfNote !== 'function') return;
      if (!info || typeof info.content !== 'string' || !info.content.trim()) return;
      // 🔴 v2.0-s1：读文件与列目录属于只读感官结果，绝不进入 selfNotes（否则外部拖入文件会被当成「她自己写下过」）。
      if (info.proposalSource === 'readOnly' || (info.capability && info.capability !== 'workspace.write')) return;
      // 🔴 D-24：来源戳一并登记（'selfNote' = 她自发写下的字，将来才可能铸进她的自传）
      const ok = brain.memory.addSelfNote({ content: info.content, name: info.name, source: info.proposalSource });
      if (ok) console.log('[Agent] 她写过的东西已登记，下次开口时她读得到:', String(info.name || '').slice(0, 60));
    } catch (err) {
      // 纪律②：登记失败绝不能影响执行结果本身。
      console.error('[Agent] 自述登记失败（不影响写入）:', err && err.message);
    }
  };

  // 🔴 D-10：主进程建案路径（「插电源」）。
  //
  //   这是十五轮以来**第一次**让「她的想法」有可能真的变成动作。
  //   前面建的全是安全（五道闸门、白名单、默认关），而到今天为止
  //   `_pendingAgentIntent` 4 处写 0 处读、`agent-audit.jsonl` 从未存在过。
  //
  //   刻意放在 registerAgentIpc 之前定义、之后引用 —— 它要用到注册返回的
  //   那个**实例化绑定了 policy/budget 的 evaluateProposal**（见 agent-ipc.js 尾部注释）。
  //   **绝不允许在这里复刻「形态校验 → 授权 → 预算」这三步**：两套判定等于没有判定。
  const agentIpc = registerAgentIpc(ipcGuard, {
    registry: agentRegistry, policy: agentPolicy, budget: agentBudget,
    auditLog: agentAuditLog, confirmation: agentConfirmation,
  }, {
    transactionManager: agentTxn, txnDir: agentTxnDir,
    onExecuted: agentOnExecuted,   // 🔴 D-13：她写过的东西回流进她的意识（见上方注释）
    // 🔴 D-18：把暂存内容的取用口注入给 agent-ipc。
    //
    //   漏了它的后果（实测抓到）：主进程自动执行时 `executeInternal` 取不到
    //   `takeStashedContent` ⇒ effectiveContent 为空 ⇒ 执行器抛 CONTENT_REQUIRED
    //   ⇒ **建案成功但永远落不了盘**。审计里只留一句 detail:"CONTENT_REQUIRED"。
    //
    //   ⚠️ 这条接线在 D-13 就该有：暂存表在 main.js、取用口在 agent-ipc，
    //      「谁把口子递过去」当时漏了。之前没暴露是因为**没有主进程自动执行路径**
    //      （用户点卡片时走通道，通道里另有 raw.content 兜底）。
    takeStashedContent,
    // 🔴 D-9：动机来源求值器 —— 「她为什么想做这件事」。
    //
    //   **只读 trigger.selfIntent，不接线 _pendingAgentIntent。** 本轮只让动机可查，
    //   绝不在这里触发任何提案：`agentTriggerEnabled` 仍是默认关的三重关闭之一，
    //   这个函数只在**渲染端已经主动调了 propose 通道之后**才被调用一次，
    //   即它只能给已经发生的建案「补一个动机说明」，不能凭空造出建案。
    //
    //   ⚠️ 别把它写成 `() => brain._pendingAgentIntent` 之类：
    //   那是「该不该动手」的判定，属于下一轮，且必须先经用户确认路径拼接方案。
    //   本轮它只回答「已发生的这次，动机是什么」——答不出就 null。
    intentMotiveProvider: () => {
      const it = trigger && trigger.selfIntent;
      if (!it || typeof it !== 'object' || !Array.isArray(it.sources) || !it.sources.length) return null;
      return { sources: it.sources, kind: typeof it.kind === 'string' ? it.kind : null };
    },
    // v2.0-b2：注入唯一 TicketStore 实例 getter 与主进程当前 windowNo（不在 agent-ipc 内 new 第二份实例，且支持热切换）
    getTicketStore: () => (brain && brain.ticketStore ? brain.ticketStore : null),
    getWindowNo: () => (brain && brain.memory && brain.memory.data
      && Number.isFinite(brain.memory.data.windowNo)) ? brain.memory.data.windowNo : 1,
    allowTicketWriteIpc: false,
    confirmHighRiskAction: (proposal) => {
      if (!dialog || typeof dialog.showMessageBoxSync !== 'function') return false;
      const cap = proposal && proposal.capability ? proposal.capability : 'unknown';
      const rawScope = proposal && proposal.scope ? String(proposal.scope) : '';
      let targetText = rawScope;
      if (!targetText && proposal && Array.isArray(proposal.targets) && proposal.targets.length > 0) {
        const preview = proposal.targets.slice(0, 3).map((t) => {
          if (t && typeof t === 'object') {
            return t.scope || t.target || t.src || t.dst || t.path || JSON.stringify(t);
          }
          return String(t);
        }).join(', ');
        targetText = proposal.targets.length > 3
          ? `${preview} …（共 ${proposal.targets.length} 项）`
          : `${preview}（共 ${proposal.targets.length} 项）`;
      }
      const targetWin = (win && !win.isDestroyed()) ? win : undefined;
      const idx = dialog.showMessageBoxSync(targetWin, {
        type: 'warning',
        buttons: ['取消', '确认执行'],
        defaultId: 0,
        cancelId: 0,
        title: '高风险沙盒操作二次确认',
        message: `即将执行高风险操作：${cap}`,
        detail: `目标范围：${String(targetText).slice(0, 200)}\n该操作不可自动撤销，请确认是否继续。`,
      });
      return idx === 1;
    },
  });

  // v3.x Phase 3B：外勤工作台独立确认闸门与独占 IPC 路由（绝不与 index.html 桌宠提案竞态）
  const excursionConfirmation = new UserConfirmationGate();
  let excursionManager = null;
  const resolveExcursionSandboxDir = () => (
    typeof agentSandbox === 'string' && agentSandbox.trim() ? agentSandbox : null
  );
  const getExcursionManager = () => {
    if (!excursionManager) {
      excursionManager = new ExcursionManager({
        userDataDir: app.getPath('userData'),
        sandboxDir: resolveExcursionSandboxDir(),
        getConfig: () => (brain && brain.cfg ? brain.cfg : config.load(app.getPath('userData'))),
        memory: brain ? brain.memory : null,
        telemetry: brain ? brain._telemetry : null,
        confirmation: excursionConfirmation
      });
    } else if (brain) {
      excursionManager.memory = brain.memory;
      excursionManager.telemetry = brain._telemetry;
    }
    return excursionManager;
  };
  registerExcursionIpc(ipcGuard, {
    getUserDataDir: () => app.getPath('userData'),
    getSandboxDir: resolveExcursionSandboxDir,
    getConfig: () => (brain && brain.cfg ? brain.cfg : config.load(app.getPath('userData'))),
    getManager: getExcursionManager,
    getConfirmation: () => excursionConfirmation,
    getChatWin: () => (windowMgr && typeof windowMgr.getChatWin === 'function' ? windowMgr.getChatWin() : null),
    openPath: (targetDir) => shell && typeof shell.openPath === 'function' ? shell.openPath(targetDir) : Promise.resolve('')
  });

  /* ────────────────────────────────────────────────────────────────
   * 🔴 D-10：把「她的想法」变成提案 —— 第一次真的动手
   * ────────────────────────────────────────────────────────────────
   *
   * ## 三条硬约束（越界即打回）
   *
   *   1. **复用 evaluateProposal，不许复刻。**
   *      那个函数是 registerAgentIpc 返回的、**已绑定本进程 policy/budget** 的实例。
   *      在这里重写「形态校验 → 授权 → 预算」= 两套判定迟早漂移，攻击者挑漂移的那条走。
   *
   *   2. **scope 只能在这里拼，渲染端不许参与。**
   *      意图只给出 `hint`（文件名），绝对路径由本函数拼。
   *      若让渲染端传路径，scope 白名单当场形同虚设（D-3 顶替攻击就是这一族）。
   *
   *   3. **失败静默降级，绝不砸掉她这一轮的回话。**
   *      这是第一次把 Agent 接进生产对话路径；任何异常都只能记日志，不能外抛。
   *
   * ## 用户拍板：沙盒内自由（方案 A'）
   *
   *   用户原话：「我想让她自由一点，毕竟，我们要赋予她生命。」
   *   经讨论，接受的是这个版本的「自由」——
   *     写什么内容 ✅ 完全自由 ｜ 什么时候提 ✅ 完全自由
   *     **文件名 ✅ 完全自由** ｜ 写到哪：沙盒内自由，外面不行
   *
   *   ⇒ **不对 hint 做任何白名单/重命名/净化**（除下面的安全边界）。
   *     她想叫「我的日记.md」还是「1234.txt」都随她。
   *   🔵 D-27：本条只适用于**通路 A**（她自发的 selfNote）。通路 B 走
   *     `buildSandboxScope()` 有净化与扩展名收敛 —— 理由见模块顶部那段注释。
   */
  // 🔴 D-10：把建案所需的三样交给模块顶层的 tryBuildProposalFromIntent。
  //   必须是**赋值**而不是局部 const —— 调用点（chat-send handler）在模块顶层，
  //   它读的是这个模块级变量。
  //
  // 🔴 v1.9.0-dev：观察档（observe）的观察记录器一并注入。
  //   为什么放在 deps 里而不是模块顶层 new：它需要 app.getPath('userData')，
  //   那个在 whenReady 之前不可靠（实测无头环境会抛）。
  mainAgent.setAgentBuildDeps({
    agentIpc, agentSandbox, sandboxUnavailable: mainAgent.getSandboxUnavailable(),
    broadcastToWindows, agentBudget, takeStashedContent,
    observationLog: new ObservationLog({ dir: app.getPath('userData') }),
  });

  // 🔴 v1.7-a：权限闸门必须在**任何 BrowserWindow 创建之前**装好。
  //   装晚了的话，窗口已经发出的权限请求走的是默认行为 —— 那正是本闸门要消除的赌。
  //   失败不阻塞启动：她仍能正常对话，只是麦克风类请求会退回默认行为（并留一条日志）。
  if (!installPermissionGate(session.defaultSession)) {
    console.warn('[Security] 权限闸门安装失败：当前 Electron 版本的 session 不支持 handler');
  }

// v2.2.3-b 第 2 批：他者来信本地网关启停（默认关闭，未开启时连 createPeerGateway 都不调用、绝不绑端口）
async function startPeerGatewayIfEnabled() {
  if (!cfg || cfg.peerGatewayEnabled !== true) return null;
  if (peerGateway) return peerGateway;
  try {
    peerVisitorStore = createVisitorStore({
      dataDir: app.getPath('userData'),
      getSS
    });
    const gwPort = Number.isInteger(cfg.peerGatewayPort) ? cfg.peerGatewayPort : 38741;
    const gw = createPeerGateway({
      host: '127.0.0.1',
      port: gwPort,
      visitorStore: peerVisitorStore,
      getWindowNo: () => (brain && brain.memory && brain.memory.data ? brain.memory.data.windowNo : null),
      onMessage: async (envelope, ctx) => {
        if (!brain || !brain.ready) {
          return { ok: false, reply: '', errorType: 'BRAIN_NOT_READY' };
        }
        const sender = (envelope && envelope.payload && envelope.payload.sender) || {};
        const peerId = sender.peerId || 'unknown';
        const displayName = sender.displayName || peerId;
        await waitForConvCondition('visitor', () => activeConvKind === null);
        activeConvKind = 'visitor';
        motionUi.chatBusy = true;
        syncMotionBlock('peer-chat');
        // 🔴 广播只传展示需要的字段，严禁夹带结构化 sender 对象防渲染层伪造身份
        broadcastToWindows('peer-visitor-inbound', {
          peerId,
          displayName,
          text: String((envelope && envelope.text) || '')
        });
        try {
          const res = await brain.ask(
            envelope.text,
            (delta) => {
              if (ctx && typeof ctx.emitDelta === 'function') ctx.emitDelta(delta);
              broadcastToWindows('chat-delta', delta);
            },
            { peerEnvelope: envelope, signal: ctx && ctx.signal }
          );
          if (res && res.wearChanged) pushWardrobe();
          if (res && res.windowClosed && trigger && brain && brain.subjectState) {
            trigger.updateTraits(brain.subjectState.values);
          }
          broadcastToWindows('chat-history-changed', { reason: 'peer-visitor' });
          if (!(res && res.slept === true)) {
            broadcastToWindows('peer-visitor-reply-done', {
              peerId,
              text: String((res && res.text) || '')
            });
          }
          return {
            ok: res ? res.ok !== false : true,
            reply: String((res && res.text) || ''),
            slept: Boolean(res && res.slept === true),
            deferred: Boolean(res && res.deferred === true),
            status: (res && res.status) || null,
            messageId: (res && res.messageId) || null
          };
        } finally {
          if (activeConvKind === 'visitor') activeConvKind = null;
          motionUi.chatBusy = false;
          syncMotionBlock('chat-done');
          scheduleProactiveCheck(proactiveBaseMs());
          notifyConvWaiters();
        }
      }
    });
    await gw.start();
    peerGateway = gw;
    return peerGateway;
  } catch (e) {
    console.error('[PeerGateway] 启动失败，主程序继续运行:', e && e.message);
    peerGateway = null;
    return null;
  }
}

  createWindow();
  void startPeerGatewayIfEnabled();

  /* 🔴 2026-10-19：系统从 Modern Standby / 休眠回来后对齐主动搭话的调度。
   *
   *   为什么必须有这一条：挂起的整段时间里 setTimeout 不走表（进程被冻结），
   *   醒来后那个「旧的下一次」可能已经是一个多小时前就该响的约定 —— 而 Electron
   *   在 Windows Modern Standby 下不保证补发到点回调。实测 2026-10-19 一整夜：
   *   系统 22:30 进 Modern Standby，只在 02:35 / 03:29 / 05:09 / 05:39 / 06:10
   *   五次维护性唤醒的缝隙里动了一下，其余时间整条主动搭话链是静止的。
   *
   *   ⚠️ 醒来先隔一个冷却（45 秒）再复查，不立刻弹：刚睁眼就说话是最像「软件」的形态。
   *   ⚠️ powerMonitor 在部分环境（无头、测试桩）不存在或没有 .on —— 必须判空。 */
  if (powerMonitor && typeof powerMonitor.on === 'function') {
    try {
      powerMonitor.on('resume', () => scheduleProactiveCheck(COOLDOWN_MS));
    } catch (e) { /* 电源事件不可用不影响任何既有功能 */ }
  }

  // v1.0 系统托盘：水波微澜专用图标（assets/tray.png / tray.ico）+ 双击呼出对话 + 右键菜单；退出严守安全退出链
  try {
    const trayIcoPath = path.join(__dirname, 'assets', 'tray.ico');
    const trayPngPath = path.join(__dirname, 'assets', 'tray.png');
    const iconFile = (process.platform === 'win32' && fs.existsSync(trayIcoPath))
      ? trayIcoPath
      : (fs.existsSync(trayPngPath) ? trayPngPath : path.join(__dirname, 'assets', 'pet.png'));
    const trayIcon = nativeImage.createFromPath(iconFile);
    tray = new Tray(trayIcon);
    tray.setToolTip('Life');
    const rebuildTrayMenu = () => {
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: '打开对话 (Ctrl+Alt+Shift+C)', click: () => showChatWindow() },
        { label: '窗口置顶 (Alt+Shift+P)', type: 'checkbox',
          checked: !!(win && !win.isDestroyed() && win.isAlwaysOnTop()),
          click: () => { togglePinState(); rebuildTrayMenu(); } },
        { type: 'separator' },
        // 安全退出守卫：只准 app.quit()（before-quit → flushAll 全量落盘），严禁 win.destroy()
        { label: '退出', click: () => app.quit() }
      ]));
    };
    tray.on('double-click', () => showChatWindow());
    rebuildTrayMenu();
  } catch (e) {
    console.warn('[Tray] 托盘初始化失败（不影响主功能）:', e.message);
  }

  // v1.0 全局快捷键（合流批）：Ctrl+Alt+Shift+C 对话窗切换（避开 Windows Alt+Shift 切换输入法后连按 C 误触弹出）/ Alt+Shift+P 置顶切换
  try {
    const okC = globalShortcut.register('CommandOrControl+Alt+Shift+C', () => toggleChatWindow());
    if (!okC) console.warn('[Shortcut] CommandOrControl+Alt+Shift+C 注册被系统或其它应用占用');
    const okP = globalShortcut.register('Alt+Shift+P', () => { togglePinState(); });
    if (!okP) console.warn('[Shortcut] Alt+Shift+P 注册被系统或其它应用占用');
  } catch (e) {
    console.warn('[Shortcut] 全局快捷键注册失败（不影响主功能）:', e.message);
  }
});

app.on('before-quit', () => {
  if (!singleInstance) return;
  appQuitting = true;   // 对话窗 close 拦截放行，允许真销毁
  if (motion && typeof motion.stop === 'function') motion.stop('before-quit');
  if (proactiveTimer) { clearTimeout(proactiveTimer); proactiveTimer = null; }
  try { require('./src/vision-picker-window').destroyVisionPicker(); } catch {}
  try { if (windowMgr && typeof windowMgr.destroyMenuWindow === 'function') windowMgr.destroyMenuWindow(); } catch {}
  if (tray) {
    try { if (typeof tray.destroy === 'function') tray.destroy(); } catch {}
    tray = null;
  }
  if (powerMonitorSource && typeof powerMonitorSource.stop === 'function') powerMonitorSource.stop();
  if (peerGateway) {
    try { void peerGateway.stop(); } catch {}
    peerGateway = null;
  }
  saveChatBoundsImmediate();
  if (brain && typeof brain.flushAll === 'function') brain.flushAll();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();   // v1.0 全局快捷键彻底注销
});

app.on('window-all-closed', () => {
  if (brain && typeof brain.flushAll === 'function') brain.flushAll();
  app.quit();
});

let signalShuttingDown = false;
const handleShutdownSignal = () => {
  if (signalShuttingDown) return;
  signalShuttingDown = true;
  appQuitting = true;
  if (peerGateway) {
    try { void peerGateway.stop(); } catch {}
    peerGateway = null;
  }
  try { if (brain && typeof brain.flushAll === 'function') brain.flushAll(); } catch {}
  try { app.quit(); } catch {}
};
process.on('SIGINT', handleShutdownSignal);
process.on('SIGTERM', handleShutdownSignal);
}
