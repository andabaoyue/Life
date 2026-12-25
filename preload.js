const { contextBridge, ipcRenderer } = require('electron');

function sub(channel, wrap) {
  const handler = (...args) => wrap(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('deskpet', {
  // Creative 创作空间已按路线图 §3/§4.6 拆除（2026-10）
  // 窗口
  dragStart: () => ipcRenderer.send('drag-start'),
  dragEnd: () => ipcRenderer.send('drag-end'),
  dragMove: (dx, dy) => ipcRenderer.send('drag-move', { dx, dy }),
  // 主进程发现窗口失焦时通知我们收尾拖拽（渲染进程的 blur 不一定触发）
  onDragCancel: (cb) => sub('drag-cancel', () => cb()),
  togglePin: () => ipcRenderer.invoke('toggle-pin'),
  pinState: () => ipcRenderer.invoke('pin-state'),
  resize: (f) => ipcRenderer.send('resize-pet', f),
  motionUiState: (state) => ipcRenderer.send('motion-ui-state', state),
  motionStatus: () => ipcRenderer.invoke('motion-status'),
  onMotionState: (cb) => sub('motion-state', (e, s) => cb(s)),
  setIgnoreMouseEvents: (ignore) => ipcRenderer.send('set-ignore-mouse-events', !!ignore),
  quit: () => ipcRenderer.send('quit-app'),

  // 对话
  // opts 只有主动搭话那一趟会带（{proactive, offer}）：主进程拿 offer 记账。
  // 老签名传两个参数会被 ipc 无声丢掉第二个，所以这里必须显式往下传。
  send: (text, opts) => ipcRenderer.invoke('chat-send', text, opts),
  onDelta: (cb) => sub('chat-delta', (e, d) => cb(d)),
  // 本地活动上报（'click' / 'drag'）：判据都在主进程的 tracker 里算，
  // 渲染端只报"发生了什么"，不带自己那份时间戳账本。
  activity: (type, details) => ipcRenderer.send('activity', type, details),
  // 问一声"该不该开口"：返回提案或 null，不花钱也不改状态（保留向后兼容）
  proactiveCheck: () => ipcRenderer.invoke('proactive-check'),
  // 主进程事件驱动主动搭话推送
  onProactiveOffer: (cb) => sub('proactive-offer', (e, o) => cb(o)),
  proactiveDeclined: (offer) => ipcRenderer.send('proactive-declined', offer),
  proactiveCommit: (offer) => ipcRenderer.send('proactive-commit', offer),
  report: () => ipcRenderer.invoke('chat-report'),
  listMemory: () => ipcRenderer.invoke('memory-list'),
  memoryOverview: () => ipcRenderer.invoke('memory-overview'),
  chatHistory: () => ipcRenderer.invoke('chat-history'),
  // 🔴 v1.0 她说完了 → 对话窗重新对账（信号，不带内容）。
  //   为什么必须存在：对话窗的数据层只在页面加载时拉一次历史（chat.js 的 ChatStore.load()），
  //   此前只有「用户发消息」会刷新它。而她主动搭话、睡眠后醒来开口这两条路
  //   都发生在桌宠窗口，对话窗不知情 ⇒ 她说了但对话框里查无此话，
  //   退出重开才看得到（重开= 重新 load 一次）。
  //   ⚠️ 刻意不传文本：对话窗必须自己回查 memory.history（单一事实源），
  //   这里塞第二份真相将来必然对不上。
  onChatHistoryChanged: (cb) => sub('chat-history-changed', (e, p) => cb(p)),
  chatWindowOpen: () => ipcRenderer.invoke('chat-window-open'),
  chatWindowClose: () => ipcRenderer.invoke('chat-window-close'),
  chatWindowToggle: () => ipcRenderer.invoke('chat-window-toggle'),
  chatWindowHome: () => ipcRenderer.invoke('chat-window-home'),
  chatBusy: (busy, state) => ipcRenderer.invoke('chat-busy', { busy: !!busy, state: state || null }),
  panelViewport: (open, w, h) => ipcRenderer.invoke('panel-viewport', open === true, { w: w || 0, h: h || 0 }),
  onChatBusy: (cb) => sub('chat-busy', (e, p) => cb(p)),
  onChatHidden: (cb) => sub('chat-window-hidden', () => cb()),
  // 🔴 2026-10-19：她主动开口但**失败**了，也要在对话窗留一行客观事实。
  //   为什么需要单独一条通道：头顶气泡 15 秒就收，而失败往往发生在用户不在电脑前时
  //   （凌晨那次 Key 失效就是这样被瞒了四小时）。对话窗的注记行是常驻的，
  //   用户回来打开就能看到「她试过，但没成功」。
  //   ⚠️ payload 只有错误类别，不带报错原文、不带她要说的话 —— 对话窗只需知道「怎么告诉她」。
  onChatFailed: (cb) => sub('chat-failed', (e, p) => cb(p)),
  onSleepState: (cb) => sub('sleep-state', (e, p) => cb(p)),
  // v1.0 B 方案：她被唤醒且枕边有未接留言时的**客观提示**（只给条数，不带内容）。
  //   刻意不带正文：对话窗自己回查 history（单一事实源），payload 只当"该提示了"的信号。
  onBedsideUnreadOnWake: (cb) => sub('bedside-unread-on-wake', (e, p) => cb(p)),
  listSelfLedger: () => ipcRenderer.invoke('self-ledger-list'),
  selfTimezone: (clientTz) => ipcRenderer.invoke('self-timezone', clientTz || ''),
  lifeMechanisms: () => ipcRenderer.invoke('life-mechanisms'),
  dreamList: () => ipcRenderer.invoke('dream-list'),
  resetSelfLedger: (confirm) => ipcRenderer.invoke('self-ledger-reset', { confirm: confirm === true }),
  // Phase 0.5: 内部调节状态查询与事件监听
  getInternalRegulation: () => ipcRenderer.invoke('internal-regulation-get'),
  onInternalRegulation: (cb) => sub('internal-regulation-updated', (e, s) => cb(s)),

  // 资源检查
  onAssetWarning: (cb) => sub('asset-warning', (e, report) => cb(report)),
  assetCheck: () => ipcRenderer.invoke('asset-check'),

  // 换装
  wardrobeState: () => ipcRenderer.invoke('wardrobe-state'),
  wardrobeSet: (slot, itemId) => ipcRenderer.invoke('wardrobe-set', { slot, itemId }),
  wardrobePreset: (id) => ipcRenderer.invoke('wardrobe-preset', id),
  onWardrobe: (cb) => sub('wardrobe-changed', (e, l) => cb(l)),

  // 配置
  getConfig: () => ipcRenderer.invoke('config-get'),
  setKey: (k) => ipcRenderer.invoke('config-set-key', k),
  openConfig: () => ipcRenderer.invoke('config-open'),
  // 创作 Skill 是临时模式，不进入长期记忆；只改变 system 提示词。

  // 0.9.8 Z3：Connection 管理（credential 只进不出 —— API Key 可传入，绝无回读）
  connections: {
    list: () => ipcRenderer.invoke('connections:list'),
    get: (connectionId) => ipcRenderer.invoke('connections:get', { connectionId }),
    create: (data) => ipcRenderer.invoke('connections:create', data),
    update: (connectionId, patch, credential) => ipcRenderer.invoke('connections:update', { connectionId, patch, credential }),
    delete: (connectionId, deleteCredential) => ipcRenderer.invoke('connections:delete', { connectionId, deleteCredential }),
    test: (connectionId) => ipcRenderer.invoke('connections:test', { connectionId }),
    activate: (connectionId) => ipcRenderer.invoke('connections:activate', { connectionId }),
    probeLocal: (opts) => ipcRenderer.invoke('connections:probe-local', {
      baseURL: opts && typeof opts.baseURL === 'string' ? opts.baseURL : '',
      model: opts && typeof opts.model === 'string' ? opts.model : ''
    })
  },

  // 🔴 v1.7-a：STT 语音识别（凭据只进不出 —— 可写入密钥，绝无回读）。
  //   ⚠️ transcribe 的入参**不含端点、不含密钥**：两者由主进程从存储里读，
  //   渲染层无法指定任意端点（防 SSRF、防密钥外送）。
  //   ⚠️ 本文件**永不出现密钥字段名**（test/secure.test.js 有全文扫描守卫）。
  stt: {
    getConfig: () => ipcRenderer.invoke('stt:get-config'),
    setConfig: (opts) => ipcRenderer.invoke('stt:set-config', opts),
    clearKey: () => ipcRenderer.invoke('stt:clear-key'),
    transcribe: (opts) => ipcRenderer.invoke('stt:transcribe', opts)
  },
  // 🔴 2026-10-20：STT 录音审计（fire-and-forget）。
  //   真机反馈"说了话没识别"却查不到痕迹，故加这条留痕通道。
  //   只上报元数据（阶段/时长/字节数/mime/错误类别），**不含音频与文本**。
  sttAudit: (payload) => ipcRenderer.send('stt-audit', payload),

  // v2.2.3-a：TTS 语音输出（凭据只进不出 —— 端点与密钥均由主进程读取，synthesize 只传文本）。
  tts: {
    getConfig: () => ipcRenderer.invoke('tts:get-config'),
    setConfig: (opts) => ipcRenderer.invoke('tts:set-config', opts),
    clearKey: () => ipcRenderer.invoke('tts:clear-key'),
    synthesize: (opts) => ipcRenderer.invoke('tts:synthesize', {
      text: opts && typeof opts.text === 'string' ? opts.text : ''
    }),
    stop: (reason) => ipcRenderer.send('tts:stop', { reason: typeof reason === 'string' ? reason : 'user' }),
    onStop: (cb) => sub('tts-stop', (e, p) => cb(p)),
    onConfigChanged: (cb) => sub('tts-config-changed', (e, p) => cb(p))
  },

  // 🔴 v1.8-b：屏幕视觉探针（框选）。
  //   ⚠️ capture 的入参**只有矩形**，不接受路径 / URL ——
  //      能传路径就能读任意文件，能传 URL 就能 SSRF。
  vision: {
    capability: () => ipcRenderer.invoke('vision:capability'),
    capture: (opts) => ipcRenderer.invoke('vision:capture', opts),
    stage: (opts) => ipcRenderer.invoke('vision:stage', opts),
    pending: () => ipcRenderer.invoke('vision:pending'),
    // 🔴 2026-10-20 重做：框选改在独立全屏窗里做（主窗只有 256×320，框不到屏幕）
    openPicker: () => ipcRenderer.invoke('vision:open-picker'),
    closePicker: () => ipcRenderer.invoke('vision:close-picker'),
    // 2026-10-21：对话窗显示「待发送截图」预览（否则用户看不到、以为没截到）
    peek: () => ipcRenderer.invoke('vision:peek'),
    drop: () => ipcRenderer.invoke('vision:drop')
  },
  // 框选窗关掉后，主窗用它说一句"看到了"
  visionNotify: (payload) => ipcRenderer.send('vision-notify', payload),
  onVisionNotify: (cb) => sub('vision-notify', (e, p) => cb(p)),
  // 主窗位置（框选坐标换算用：视口坐标 + 窗口位置 = 屏幕坐标）
  windowPosition: () => ipcRenderer.invoke('window-position'),
  // 独立轻量右键菜单窗（主窗恒定 256×320 零扩窗零漂移）
  menuOpen: (payload) => ipcRenderer.invoke('menu-open', payload),
  menuClose: () => ipcRenderer.send('menu-close'),
  onMenuAction: (cb) => sub('menu-action', (e, act) => cb(act)),

  // v3.x Phase 3B：外勤工作台侧边栏几何与只读/受控 IPC（零凭据、零任意路径）
  chatExcursionSidebar: (open, sidebarWidth) => ipcRenderer.invoke('chat-excursion-sidebar', {
    open: Boolean(open),
    sidebarWidth
  }),
  excursion: {
    status: () => ipcRenderer.invoke('excursion:status'),
    start: (goal) => ipcRenderer.invoke('excursion:start', { goal }),
    pause: () => ipcRenderer.invoke('excursion:pause'),
    resume: (excursionId, steeringText, opts) => ipcRenderer.invoke('excursion:resume', {
      excursionId,
      steeringText,
      compactBeforeResume: Boolean(opts && opts.compactBeforeResume)
    }),
    compact: (excursionId) => ipcRenderer.invoke('excursion:compact', { excursionId }),
    finalize: (excursionId) => ipcRenderer.invoke('excursion:finalize', { excursionId }),
    sessions: (limit) => ipcRenderer.invoke('excursion:sessions', { limit }),
    decisions: (opts) => ipcRenderer.invoke('excursion:decisions', opts || {}),
    setDecisionStatus: (payload) => ipcRenderer.invoke('excursion:decision-status', {
      excursionId: payload && payload.excursionId,
      status: payload && payload.status,
      supersededBy: payload && payload.supersededBy
    }),
    handoffs: (limit) => ipcRenderer.invoke('excursion:handoffs', { limit }),
    stop: () => ipcRenderer.invoke('excursion:stop'),
    confirm: (payload) => ipcRenderer.invoke('excursion:confirm', {
      excursionId: payload && payload.excursionId,
      proposalId: payload && payload.proposalId,
      decision: payload && payload.decision
    }),
    logs: (limit) => ipcRenderer.invoke('excursion:logs', { limit }),
    logDetail: (excursionId) => ipcRenderer.invoke('excursion:log-detail', { excursionId }),
    dismissHandback: (handbackId) => ipcRenderer.invoke('excursion:dismiss-handback', { handbackId }),
    openWorkbench: (excursionId) => ipcRenderer.invoke('excursion:open-workbench', { excursionId }),
    onEvent: (cb) => sub('excursion:event', (e, ev) => cb(ev))
  },

  // Agent 治理 + 受控执行通道（D-1 建管道 / D-3 加确认 / D-4 加执行）。
  // 🔒 execute 存在，但它**不是万能钥匙**：主进程侧是三重默认关闭
  //   （killSwitch=true + allowed=[] + 无 scope 根），默认状态下必然被拒。
  //   且参数只有 proposalId 与 content —— 刻意不暴露 scope/target：
  //   路径永远取自主进程侧的提案，若让渲染端能传路径，scope 白名单形同虚设。
  //   渲染端能做的只是「提案」「对提案投票」「请求执行已确认的提案」。
  agent: {
    getStatus: () => ipcRenderer.invoke('agent:get-status'),
    getCapabilities: () => ipcRenderer.invoke('agent:get-capabilities'),
    propose: (payload) => ipcRenderer.invoke('agent:propose-action', payload),
    // 只登记用户决策，不代表执行 —— executed 恒为 false。
    confirm: (payload) => ipcRenderer.invoke('agent:confirm-action', payload),
    // D-4：执行。**参数只有 proposalId 与 content**——
    //   刻意不暴露 scope/target：路径永远取自主进程侧的提案，
    //   若让渲染端能传路径，scope 白名单就形同虚设。
    execute: (payload) => ipcRenderer.invoke('agent:execute', {
      proposalId: payload && payload.proposalId,
      content: payload && payload.content
    }),
    getAuditLog: (opts) => ipcRenderer.invoke('agent:get-audit-log', opts || {}),
    // v2.0-b2-a：Ticket 面板遵循 D-005 主体性只读观察铁律，渲染端仅可只读查询列表，
    // 严禁从设置面板手动新建或篡改她的未完事项（创建与状态流转全由主进程对话与主体决策驱动）。
    ticketList: () => ipcRenderer.invoke('agent:ticket-list'),

    // D-10：主进程建案后通知渲染端「去取提案快照」。
    //   ⚠️ 信号里**只有 proposalId**，不含提案对象本身 ——
    //     渲染端必须自己回查 agent:get-pending-proposal（冻结快照）。
    //     若在这里把提案对象塞过来，D-3 顶替攻击那一族就重新打开了。
    getPendingProposal: (proposalId) => ipcRenderer.invoke('agent:get-pending-proposal', { proposalId }),
    // 🔴 SEC-01：受保护的可信待写入正文查询（按 proposalId 按需拉取，纯文本展示）。
    getProposalContent: (proposalId) => ipcRenderer.invoke('agent:get-proposal-content', { proposalId }),
    // ⚠️ D-19：`agent-proposal-available` 保留监听但**主进程已不再发送** ——
    //   那个事件名在 D-19 被判定为语义歧义（「已执行完」与「待你决定」共用过它）。
    //   留着这行是为了兼容旧版本残留的渲染端调用点，新代码一律用下面的 pending。
    onProposalAvailable: (cb) => sub('agent-proposal-available', (e, p) => cb(p)),
    // 🔴 D-27：**待决提案**的专用信号 —— 只表示「有一份提案等你决定」，
    //   与「已执行完」严格分开（D-19 的语义铁律）。
    //   ⚠️ 同样只带 proposalId：渲染端必须回查 get-pending-proposal 的冻结快照。
    onProposalPending: (cb) => sub('agent-proposal-pending', (e, p) => cb(p))
  },

  // 实验观测与可复盘工具链 (v0.9.5)
  research: {
    getState: () => ipcRenderer.invoke('research:get-state'),
    getWindows: (opts) => ipcRenderer.invoke('research:get-windows', opts),
    getWindow: (opts) => ipcRenderer.invoke('research:get-window', opts),
    getWindowRounds: (opts) => ipcRenderer.invoke('research:get-window-rounds', opts),
    getEvents: (opts) => ipcRenderer.invoke('research:get-events', opts),
    getObservations: (opts) => ipcRenderer.invoke('research:get-observations', opts),
    getInterpretations: (opts) => ipcRenderer.invoke('research:get-interpretations', opts),
    getEvidence: (opts) => ipcRenderer.invoke('research:get-evidence', opts),
    getStateChanges: (opts) => ipcRenderer.invoke('research:get-state-changes', opts),
    getProvenance: (opts) => ipcRenderer.invoke('research:get-provenance', opts),
    getEOI: (opts) => ipcRenderer.invoke('research:get-eoi', opts),
    search: (opts) => ipcRenderer.invoke('research:search', opts),
    replayStart: (opts) => ipcRenderer.invoke('research:replay:start', opts),
    replayStatus: (taskId) => ipcRenderer.invoke('research:replay:status', taskId),
    replayCancel: (taskId) => ipcRenderer.invoke('research:replay:cancel', taskId),
    exportData: (opts) => ipcRenderer.invoke('research:export', opts),
    refresh: () => ipcRenderer.invoke('research:refresh'),
    getHashes: () => ipcRenderer.invoke('research:get-hashes'),
    verifyIntegrity: (beforeHashes) => ipcRenderer.invoke('research:verify-integrity', { beforeHashes }),
    getTrajectory: (opts) => ipcRenderer.invoke('research:get-trajectory', opts)
  }
});
