const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./atomic');

const PANEL_W = 440;
const PANEL_H = 680;
const CHAT_WIN_W = 380;
const CHAT_WIN_H = 520;
const CHAT_MIN_W = 320;
const CHAT_MIN_H = 360;
const CHAT_MAX_W = 640;
const CHAT_MAX_H = 680;
const EXCURSION_SIDEBAR_DEFAULT_W = 360;
const EXCURSION_SIDEBAR_MIN_W = 320;
const EXCURSION_SIDEBAR_MAX_W = 420;
const MENU_WIN_W = 252;
const MENU_WIN_H = 196;
const MENU_GAP = 10;
const MENU_MARGIN = 4;
const MENU_SHADOW_PAD = 8;
const MENU_ACTIONS = new Set(['talk', 'wardrobe', 'panel', 'research', 'vision', 'pin', 'outline', 'quit']);

/**
 * 纯函数：根据主窗屏幕位置、人物在主窗内包围盒与当前显示器工作区，
 * 计算独立右键菜单窗（menuWin）的屏幕包围盒。
 * - 默认优先贴在初澜右侧 +10px（扣除 menu.html 8px 透明阴影边距）；
 * - 右侧空间不足且左侧放得下时，自动镜像翻至初澜左侧 -10px；
 * - 垂直居中对齐初澜躯干并安全钳位进工作区。
 */
function computeMenuBounds(winBounds, petRect, area, menuSize) {
  const safeArea = (area && Number.isFinite(area.width) && Number.isFinite(area.height))
    ? area
    : { x: 0, y: 0, width: 1920, height: 1080 };
  const ax = Number.isFinite(safeArea.x) ? safeArea.x : 0;
  const ay = Number.isFinite(safeArea.y) ? safeArea.y : 0;
  const aw = Math.max(MENU_WIN_W + MENU_MARGIN * 2, Math.round(safeArea.width));
  const ah = Math.max(MENU_WIN_H + MENU_MARGIN * 2, Math.round(safeArea.height));

  const menuW = (menuSize && Number.isFinite(menuSize.width) && menuSize.width > 0) ? Math.round(menuSize.width) : MENU_WIN_W;
  const menuH = (menuSize && Number.isFinite(menuSize.height) && menuSize.height > 0) ? Math.round(menuSize.height) : MENU_WIN_H;

  const wx = (winBounds && Number.isFinite(winBounds.x)) ? winBounds.x : ax;
  const wy = (winBounds && Number.isFinite(winBounds.y)) ? winBounds.y : ay;
  const pr = (petRect && typeof petRect === 'object') ? petRect : {};
  const pLeft = Number.isFinite(pr.left) ? pr.left : 80;
  const pRight = Number.isFinite(pr.right) ? pr.right : 176;
  const pTop = Number.isFinite(pr.top) ? pr.top : 160;
  const pHeight = Number.isFinite(pr.height) ? pr.height : 160;

  const petScreenLeft = wx + pLeft;
  const petScreenRight = wx + pRight;
  const petScreenTop = wy + pTop;

  const rightX = Math.round(petScreenRight + MENU_GAP - MENU_SHADOW_PAD);
  const leftX = Math.round(petScreenLeft - MENU_GAP - (menuW - MENU_SHADOW_PAD));
  let x = rightX;
  if (x + menuW > ax + aw - MENU_MARGIN && leftX >= ax + MENU_MARGIN) {
    x = leftX;
  }
  x = Math.max(ax + MENU_MARGIN, Math.min(x, Math.max(ax + MENU_MARGIN, ax + aw - menuW - MENU_MARGIN)));

  const idealY = Math.round(petScreenTop + (pHeight - menuH) / 2);
  const y = Math.max(ay + MENU_MARGIN, Math.min(idealY, Math.max(ay + MENU_MARGIN, ay + ah - menuH - MENU_MARGIN)));
  return { x, y, width: menuW, height: menuH };
}

/**
 * 将对话窗几何限制在当前显示器工作区内，防止旧记忆（chat-window.json）
 * 或跨 DPI 缩放切屏导致窗口高出屏幕裁掉底部输入条。
 */
function clampChatBounds(bounds, area) {
  const safeArea = (area && Number.isFinite(area.width) && Number.isFinite(area.height))
    ? area
    : { x: 0, y: 0, width: 1920, height: 1080 };
  const ax = Number.isFinite(safeArea.x) ? safeArea.x : 0;
  const ay = Number.isFinite(safeArea.y) ? safeArea.y : 0;
  const aw = Math.max(CHAT_MIN_W + 16, Math.round(safeArea.width));
  const ah = Math.max(CHAT_MIN_H + 16, Math.round(safeArea.height));

  const maxW = Math.max(CHAT_MIN_W, Math.min(CHAT_MAX_W, aw - 16));
  const maxH = Math.max(CHAT_MIN_H, Math.min(CHAT_MAX_H, ah - 16));
  const rawW = bounds && Number.isFinite(bounds.width) ? bounds.width : CHAT_WIN_W;
  const rawH = bounds && Number.isFinite(bounds.height) ? bounds.height : CHAT_WIN_H;
  const width = Math.max(CHAT_MIN_W, Math.min(maxW, Math.round(rawW)));
  const height = Math.max(CHAT_MIN_H, Math.min(maxH, Math.round(rawH)));

  const rawX = bounds && Number.isFinite(bounds.x) ? bounds.x : (ax + 8);
  const rawY = bounds && Number.isFinite(bounds.y) ? bounds.y : (ay + 8);
  const x = Math.max(ax + 8, Math.min(Math.round(rawX), Math.max(ax + 8, ax + aw - width - 8)));
  const y = Math.max(ay + 8, Math.min(Math.round(rawY), Math.max(ay + 8, ay + ah - height - 8)));
  return { x, y, width, height };
}

/**
 * v3.x Phase 3B：外勤侧边栏展开态几何计算（物理分离 baseChatWidth 与侧边栏宽，不污染 chat-window.json）。
 */
function computeChatExpandedBounds(baseBounds, sidebarWidth, area) {
  const safeArea = (area && Number.isFinite(area.width) && Number.isFinite(area.height))
    ? area
    : { x: 0, y: 0, width: 1920, height: 1080 };
  const ax = Number.isFinite(safeArea.x) ? safeArea.x : 0;
  const aw = Math.max(CHAT_MIN_W + 16, Math.round(safeArea.width));
  const base = clampChatBounds(baseBounds, safeArea);
  const rawSb = Number.isFinite(sidebarWidth) ? Math.round(sidebarWidth) : EXCURSION_SIDEBAR_DEFAULT_W;
  const clampedSidebarW = Math.max(EXCURSION_SIDEBAR_MIN_W, Math.min(EXCURSION_SIDEBAR_MAX_W, rawSb));
  const width = Math.max(base.width, Math.min(aw - 16, base.width + clampedSidebarW));
  const x = Math.max(ax + 8, Math.min(base.x, Math.max(ax + 8, ax + aw - width - 8)));
  return { x, y: base.y, width, height: base.height, sidebarWidth: clampedSidebarW };
}

/**
 * 窗口位置、拖拽、置顶、对话独立窗与主窗尺寸视口 IPC 管理器。
 * 所有 IPC 统一经由调用方注入的 ipcGuard 注册，不直接接触 ipcMain。
 */
function createWindowManager(ctx) {
  const { app, BrowserWindow, screen, layout, ipcGuard, motionUi, getWin, getBrain, getMotion, isAppQuitting, syncMotionBlock, reconfigureMotion } = ctx;

  let dragging = false;
  let intendedSize = { w: layout.BASE_W, h: layout.BASE_H };
  let preExpandPos = null;
  let chatWin = null;
  let chatWinBounds = null;
  let chatWinUnhealthy = false;
  let _chatBoundsSaveTimer = null;
  let excursionSidebarOpen = false;
  let excursionSidebarWidth = EXCURSION_SIDEBAR_DEFAULT_W;
  let chatBaseWidth = CHAT_WIN_W;
  let menuWin = null;
  let menuWinReady = false;
  let pendingMenuRender = null;

  function togglePinState() {
    const win = getWin();
    if (!win || win.isDestroyed()) return false;
    const on = !win.isAlwaysOnTop();
    win.setAlwaysOnTop(on, 'screen-saver');
    return on;
  }

  function setSafeWindowSize(targetWin, w, h) {
    if (!targetWin || targetWin.isDestroyed()) return;
    if (typeof targetWin.setResizable === 'function') targetWin.setResizable(true);
    targetWin.setSize(w, h);
    if (typeof targetWin.setResizable === 'function') targetWin.setResizable(false);
    intendedSize = { w, h };
  }

  function setSafeWindowBounds(targetWin, x, y, w, h) {
    if (!targetWin || targetWin.isDestroyed()) return;
    const rx = Math.round(x);
    const ry = Math.round(y);
    if (typeof targetWin.setResizable === 'function') targetWin.setResizable(true);
    if (typeof targetWin.setBounds === 'function') {
      targetWin.setBounds({ x: rx, y: ry, width: w, height: h });
    } else {
      if (typeof targetWin.setPosition === 'function') targetWin.setPosition(rx, ry);
      if (typeof targetWin.setSize === 'function') targetWin.setSize(w, h);
    }
    if (typeof targetWin.setResizable === 'function') targetWin.setResizable(false);
    intendedSize = { w, h };
  }

  function hideMenuWindow() {
    if (!menuWin || menuWin.isDestroyed()) return;
    const wasVisible = typeof menuWin.isVisible === 'function' ? menuWin.isVisible() : true;
    try { if (typeof menuWin.hide === 'function') menuWin.hide(); } catch {}
    if (wasVisible) syncMotionBlock('menu-close');
  }

  function destroyMenuWindow() {
    if (!menuWin) return;
    const w = menuWin;
    menuWin = null;
    menuWinReady = false;
    pendingMenuRender = null;
    try { if (!w.isDestroyed() && typeof w.destroy === 'function') w.destroy(); } catch {}
  }

  function ensureMenuWindow() {
    if (menuWin && !menuWin.isDestroyed()) return menuWin;
    menuWinReady = false;
    const appDir = ctx.appDir || path.join(__dirname, '..');
    const mw = new BrowserWindow({
      width: MENU_WIN_W,
      height: MENU_WIN_H,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      focusable: true,
      webPreferences: {
        preload: path.join(appDir, 'menu-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true
      }
    });
    if (typeof mw.setAlwaysOnTop === 'function') mw.setAlwaysOnTop(true, 'screen-saver');
    if (ipcGuard && typeof ipcGuard.attachNavigationGuard === 'function' && mw.webContents) {
      ipcGuard.attachNavigationGuard(mw.webContents);
    }
    if (typeof mw.on === 'function') {
      mw.on('blur', () => hideMenuWindow());
      mw.on('closed', () => {
        if (menuWin === mw) {
          menuWin = null;
          menuWinReady = false;
          pendingMenuRender = null;
        }
      });
    }
    if (mw.webContents && typeof mw.webContents.on === 'function') {
      mw.webContents.on('before-input-event', (event, input) => {
        if (input && input.type === 'keyDown' && input.key === 'Escape') {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          hideMenuWindow();
        }
      });
      mw.webContents.on('did-finish-load', () => {
        menuWinReady = true;
        if (pendingMenuRender && mw && !mw.isDestroyed() && mw.webContents && typeof mw.webContents.send === 'function') {
          mw.webContents.send('menu-render', pendingMenuRender);
          pendingMenuRender = null;
        }
      });
    }
    if (typeof mw.loadFile === 'function') mw.loadFile(path.join(appDir, 'menu.html'));
    menuWin = mw;
    return mw;
  }

  function setPinnedBounds(x, y) {
    const win = getWin();
    if (!win || win.isDestroyed()) return;
    win.setBounds({ x: Math.round(x), y: Math.round(y), width: intendedSize.w, height: intendedSize.h });
  }

  function getWorkArea(x, y) {
    try {
      const display = (typeof screen.getDisplayNearestPoint === 'function')
        ? screen.getDisplayNearestPoint({ x, y })
        : screen.getPrimaryDisplay();
      return display.workArea || { x: 0, y: 0, ...display.workAreaSize };
    } catch {
      return { x: 0, y: 0, width: 1920, height: 1080 };
    }
  }

  function loadChatBounds() {
    try {
      const raw = fs.readFileSync(path.join(app.getPath('userData'), 'chat-window.json'), 'utf8');
      const b = JSON.parse(raw);
      if (b && Number.isFinite(b.width) && Number.isFinite(b.height)) return b;
    } catch (e) { /* 无记忆 → 默认 */ }
    return null;
  }

  function computePersistedChatBounds(raw, area) {
    if (!excursionSidebarOpen) {
      const clamped = clampChatBounds(raw, area);
      chatBaseWidth = clamped.width;
      return clamped;
    }
    const deductedW = Number.isFinite(chatBaseWidth)
      ? chatBaseWidth
      : Math.max(CHAT_MIN_W, (raw.width || CHAT_WIN_W) - excursionSidebarWidth);
    return clampChatBounds({ x: raw.x, y: raw.y, width: deductedW, height: raw.height }, area);
  }

  function saveChatBoundsImmediate() {
    if (_chatBoundsSaveTimer) {
      clearTimeout(_chatBoundsSaveTimer);
      _chatBoundsSaveTimer = null;
    }
    try {
      if (chatWin && !chatWin.isDestroyed() && !chatWinUnhealthy) {
        const raw = chatWin.getBounds();
        const area = getWorkArea(raw.x, raw.y);
        chatWinBounds = computePersistedChatBounds(raw, area);
        writeJsonAtomic(path.join(app.getPath('userData'), 'chat-window.json'), chatWinBounds);
      }
    } catch (e) { /* 记忆失败不致命 */ }
  }

  function saveChatBounds() {
    try {
      if (chatWin && !chatWin.isDestroyed() && !chatWinUnhealthy) {
        const raw = chatWin.getBounds();
        chatWinBounds = computePersistedChatBounds(raw, getWorkArea(raw.x, raw.y));
      }
    } catch {}
    if (_chatBoundsSaveTimer) clearTimeout(_chatBoundsSaveTimer);
    _chatBoundsSaveTimer = setTimeout(() => {
      _chatBoundsSaveTimer = null;
      saveChatBoundsImmediate();
    }, 250);
  }

  function setChatExcursionSidebar(open, sidebarWidth) {
    if (!chatWin || chatWin.isDestroyed()) return { ok: false, error: 'NO_CHAT_WINDOW' };
    const wantOpen = Boolean(open);
    const raw = chatWin.getBounds();
    const area = getWorkArea(raw.x, raw.y);
    if (wantOpen) {
      if (!excursionSidebarOpen) {
        chatBaseWidth = clampChatBounds(raw, area).width;
      }
      const expanded = computeChatExpandedBounds(
        { x: raw.x, y: raw.y, width: chatBaseWidth, height: raw.height },
        sidebarWidth,
        area
      );
      excursionSidebarOpen = true;
      excursionSidebarWidth = expanded.sidebarWidth;
      if (typeof chatWin.setBounds === 'function') {
        chatWin.setBounds({ x: expanded.x, y: expanded.y, width: expanded.width, height: expanded.height });
      }
      return { ok: true, open: true, bounds: expanded, baseWidth: chatBaseWidth };
    }
    excursionSidebarOpen = false;
    const restored = clampChatBounds(
      { x: raw.x, y: raw.y, width: chatBaseWidth, height: raw.height },
      area
    );
    if (typeof chatWin.setBounds === 'function') {
      chatWin.setBounds(restored);
    }
    return { ok: true, open: false, bounds: restored, baseWidth: chatBaseWidth };
  }

  function destroyChatWindowQuietly() {
    if (_chatBoundsSaveTimer) {
      clearTimeout(_chatBoundsSaveTimer);
      _chatBoundsSaveTimer = null;
    }
    const target = chatWin;
    chatWin = null;
    chatWinUnhealthy = false;
    excursionSidebarOpen = false;
    if (target && (!target.isDestroyed || !target.isDestroyed())) {
      try {
        if (typeof target.destroy === 'function') target.destroy();
      } catch {}
    }
  }

  function chatBirthPosition() {
    const win = getWin();
    const cw = (chatWinBounds && chatWinBounds.width) || CHAT_WIN_W;
    const ch = (chatWinBounds && chatWinBounds.height) || CHAT_WIN_H;
    if (!win || win.isDestroyed()) {
      const area = getWorkArea(0, 0);
      return clampChatBounds({ x: area.x + 8, y: area.y + 8, width: cw, height: ch }, area);
    }
    const [px, py] = win.getPosition();
    const [pw, ph] = win.getSize();
    const area = getWorkArea(px, py);
    let x = px + pw + 20;
    if (x + cw > area.x + area.width - 8) x = px - cw - 20;
    const y = py + Math.max(0, Math.round((ph - ch) / 2));
    return clampChatBounds({ x, y, width: cw, height: ch }, area);
  }

  function broadcastToWindows(channel, payload, opts = null) {
    const exclude = opts && opts.excludeWebContents ? opts.excludeWebContents : null;
    for (const w of [getWin(), chatWin]) {
      if (w && !w.isDestroyed() && (!exclude || w.webContents !== exclude)) {
        w.webContents.send(channel, payload);
      }
    }
  }

  function createChatWindow() {
    if (chatWin && !chatWin.isDestroyed() && !chatWinUnhealthy) return chatWin;
    if (chatWin && !chatWin.isDestroyed() && chatWinUnhealthy) {
      destroyChatWindowQuietly();
    }
    chatWinBounds = loadChatBounds();
    const b = chatBirthPosition();
    chatWinUnhealthy = false;
    chatWin = new BrowserWindow({
      title: '对话',
      x: b.x, y: b.y, width: b.width, height: b.height,
      minWidth: CHAT_MIN_W, minHeight: CHAT_MIN_H,
      frame: false, transparent: false, backgroundColor: '#10121b',
      hasShadow: false, maximizable: false, minimizable: false,
      alwaysOnTop: true, show: false,
      webPreferences: {
        preload: path.join(ctx.appDir, 'preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true
      }
    });
    chatWin.loadFile('chat.html');
    ipcGuard.attachNavigationGuard(chatWin.webContents);
    if (typeof chatWin.on === 'function') {
      chatWin.on('move', saveChatBounds);
      chatWin.on('resize', saveChatBounds);
      chatWin.on('unresponsive', () => {
        chatWinUnhealthy = true;
      });
      chatWin.on('responsive', () => {
        chatWinUnhealthy = false;
      });
      chatWin.on('close', (e) => {
        if (!chatWinUnhealthy) saveChatBoundsImmediate();
        // 渲染进程无响应/卡死时允许系统真实销毁窗口（如 Win+Tab 关闭），避免变成关不掉的僵尸窗
        if (!isAppQuitting() && !chatWinUnhealthy) {
          e.preventDefault();
          chatWin.hide();
          broadcastToWindows('chat-window-hidden', {});
          syncMotionBlock('chat-hide');
        }
      });
      chatWin.on('show', () => syncMotionBlock('chat-open'));
      chatWin.on('hide', () => syncMotionBlock('chat-hide'));
      chatWin.on('closed', () => {
        if (_chatBoundsSaveTimer) {
          clearTimeout(_chatBoundsSaveTimer);
          _chatBoundsSaveTimer = null;
        }
        chatWin = null;
        chatWinUnhealthy = false;
        excursionSidebarOpen = false;
        syncMotionBlock('chat-closed');
      });
    }
    if (chatWin.webContents && typeof chatWin.webContents.on === 'function') {
      chatWin.webContents.on('render-process-gone', () => {
        chatWinUnhealthy = true;
        destroyChatWindowQuietly();
        broadcastToWindows('chat-window-hidden', {});
        syncMotionBlock('chat-crashed');
      });
    }
    return chatWin;
  }

  function presentChatWindow() {
    const w = createChatWindow();
    if (typeof w.isMinimized === 'function' && w.isMinimized() && typeof w.restore === 'function') {
      w.restore();
    }
    if (typeof w.getBounds === 'function' && typeof w.setBounds === 'function') {
      const cur = w.getBounds();
      const area = getWorkArea(cur.x, cur.y);
      const clamped = excursionSidebarOpen
        ? (() => {
            const exp = computeChatExpandedBounds(
              { x: cur.x, y: cur.y, width: chatBaseWidth, height: cur.height },
              excursionSidebarWidth,
              area
            );
            return { x: exp.x, y: exp.y, width: exp.width, height: exp.height };
          })()
        : clampChatBounds(cur, area);
      if (clamped.x !== cur.x || clamped.y !== cur.y || clamped.width !== cur.width || clamped.height !== cur.height) {
        w.setBounds(clamped);
      }
    }
    if (typeof w.isVisible !== 'function' || !w.isVisible()) {
      if (typeof w.show === 'function') {
        w.show();
        // Windows 下若进程以 SW_HIDE 启动，首个 show:false 窗口的第一次 show() 会消耗 STARTUPINFO.wShowWindow 而保持隐藏；
        // 此时 isVisible() 仍为 false，立即补调一次即可恢复首次显现。
        if (typeof w.isVisible === 'function' && !w.isVisible()) {
          w.show();
        }
      }
    }
    if (typeof w.focus === 'function') w.focus();
    // 125% DPI 无边框窗 hide/show 后主动重绘，防止右侧 DWM 白边与点击热区脱节
    if (w.webContents && typeof w.webContents.invalidate === 'function') {
      w.webContents.invalidate();
    }
    return w;
  }

  function hideChatWindow() {
    if (chatWin && !chatWin.isDestroyed()) {
      if (chatWinUnhealthy) {
        destroyChatWindowQuietly();
      } else {
        if (typeof chatWin.isMinimized === 'function' && chatWin.isMinimized() && typeof chatWin.restore === 'function') {
          chatWin.restore();
        }
        // 不再依赖 isVisible() 守卫：Windows 状态失步时也必须无条件隐藏
        if (typeof chatWin.hide === 'function') chatWin.hide();
      }
    }
    broadcastToWindows('chat-window-hidden', {});
    syncMotionBlock('chat-hide');
  }

  function showChatWindow() {
    presentChatWindow();
  }

  function toggleChatWindow() {
    const w = createChatWindow();
    if (typeof w.isVisible === 'function' && w.isVisible()) {
      hideChatWindow();
      return { ok: true, visible: false };
    }
    presentChatWindow();
    return { ok: true, visible: true };
  }

  function registerMainWindowIpc() {
    const safeObj = (v) => (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    ipcGuard.on('drag-start', () => { dragging = true; syncMotionBlock('drag'); });
    ipcGuard.on('drag-end', () => { dragging = false; syncMotionBlock('drag-end'); });
    ipcGuard.on('drag-move', (e, payload) => {
      const p = safeObj(payload);
      if (!Number.isFinite(p.dx) || !Number.isFinite(p.dy)) return;
      const win = getWin();
      if (!dragging || !win || win.isDestroyed()) return;
      const [x, y] = win.getPosition();
      const tx = Math.round(x + p.dx), ty = Math.round(y + p.dy);
      setPinnedBounds(tx, ty);
      preExpandPos = null;
      reconfigureMotion();
    });

    ipcGuard.on('motion-ui-state', (e, state = {}) => {
      const safeState = safeObj(state);
      for (const k of Object.keys(motionUi)) {
        if (typeof safeState[k] === 'boolean') motionUi[k] = safeState[k];
      }
      syncMotionBlock('ui-state');
    });

    ipcGuard.handle('motion-status', () => {
      const m = getMotion();
      return m ? m.snapshot() : null;
    });

    ipcGuard.on('set-ignore-mouse-events', (e, ignore) => {
      const win = getWin();
      if (win && !win.isDestroyed() && typeof win.setIgnoreMouseEvents === 'function') {
        win.setIgnoreMouseEvents(Boolean(ignore), { forward: true });
      }
    });

    ipcGuard.handle('toggle-pin', () => togglePinState());

    ipcGuard.handle('pin-state', () => {
      const win = getWin();
      return { ok: true, pinned: !!(win && !win.isDestroyed() && win.isAlwaysOnTop()) };
    });

    ipcGuard.on('resize-pet', (e, factor) => {
      const win = getWin();
      if (!win || win.isDestroyed()) return;
      const [w, h] = win.getSize();
      const next = layout.nextSize(w, Number(factor) || 1);
      if (next.w === w && next.h === h) return;
      const [x, y] = win.getPosition();
      let targetY = layout.anchorBottom(y, h, next.h);
      const area = getWorkArea(x, y);
      if (targetY < area.y) targetY = area.y;
      win.setPosition(x, targetY);
      setSafeWindowSize(win, next.w, next.h);
      reconfigureMotion();
      syncMotionBlock('resize');
    });

    ipcGuard.handle('chat-window-open', () => {
      presentChatWindow();
      return { ok: true };
    });

    ipcGuard.handle('chat-window-toggle', () => toggleChatWindow());

    ipcGuard.handle('chat-busy', (e, p = {}) => {
      const safeP = (p && typeof p === 'object' && !Array.isArray(p)) ? p : {};
      broadcastToWindows('chat-busy', { busy: !!safeP.busy, state: safeP.state || null });
      return { ok: true };
    });

    ipcGuard.handle('chat-window-home', () => {
      if (chatWin && !chatWin.isDestroyed()) chatWin.setBounds(chatBirthPosition());
      return { ok: true };
    });

    ipcGuard.handle('chat-window-close', () => {
      hideChatWindow();
      return { ok: true };
    });

    ipcGuard.handle('panel-viewport', (e, open, opt = {}) => {
      const safeOpt = (opt && typeof opt === 'object' && !Array.isArray(opt)) ? opt : {};
      const win = getWin();
      if (typeof open !== 'boolean') return { ok: false, error: 'INVALID_OPEN' };
      if (!win || win.isDestroyed()) return { ok: false, error: 'NO_WINDOW' };
      const tw = Math.min(640, Math.max(layout.BASE_W, Math.round(safeOpt.w) || PANEL_W));
      const th = Math.min(760, Math.max(400, Math.round(safeOpt.h) || PANEL_H));
      const target = open ? { w: tw, h: th } : { w: layout.BASE_W, h: layout.BASE_H };
      const [w, h] = win.getSize();
      if (intendedSize.w === target.w && intendedSize.h === target.h) {
        return { ok: true, w: intendedSize.w, h: intendedSize.h, changed: false };
      }
      const [x, y] = win.getPosition();
      if (open && intendedSize.w === layout.BASE_W && intendedSize.h === layout.BASE_H) {
        preExpandPos = { x, y };
      }
      let targetX, targetY;
      if (!open && preExpandPos) {
        targetX = preExpandPos.x;
        targetY = preExpandPos.y;
        preExpandPos = null;
      } else {
        targetY = layout.anchorBottom(y, h, target.h);
        const area = getWorkArea(x, y);
        if (targetY < area.y) targetY = area.y;
        targetX = x;
        if (targetX + target.w > area.x + area.width - 8) targetX = area.x + area.width - target.w - 8;
        if (targetX < area.x + 8) targetX = area.x + 8;
      }
      setSafeWindowBounds(win, targetX, targetY, target.w, target.h);
      reconfigureMotion();
      syncMotionBlock('resize');
      return { ok: true, w: target.w, h: target.h, changed: true };
    });

    ipcGuard.handle('menu-open', (e, payload = {}) => {
      const win = getWin();
      if (!win || win.isDestroyed()) return { ok: false, error: 'NO_WINDOW' };
      const p = safeObj(payload);
      const pos = typeof win.getPosition === 'function' ? win.getPosition() : [0, 0];
      const sz = typeof win.getSize === 'function' ? win.getSize() : [layout.BASE_W, layout.BASE_H];
      const winBounds = { x: pos[0] || 0, y: pos[1] || 0, width: sz[0] || layout.BASE_W, height: sz[1] || layout.BASE_H };
      const area = getWorkArea(winBounds.x, winBounds.y);
      const bounds = computeMenuBounds(winBounds, p.petRect, area, { width: MENU_WIN_W, height: MENU_WIN_H });
      const mw = ensureMenuWindow();
      const renderPayload = { labels: safeObj(p.labels) };
      if (menuWinReady && mw.webContents && typeof mw.webContents.send === 'function') {
        mw.webContents.send('menu-render', renderPayload);
      } else {
        pendingMenuRender = renderPayload;
      }
      if (typeof mw.setBounds === 'function') mw.setBounds(bounds);
      if (typeof mw.setAlwaysOnTop === 'function') mw.setAlwaysOnTop(true, 'screen-saver');
      if (typeof mw.show === 'function') mw.show();
      if (typeof mw.focus === 'function') mw.focus();
      syncMotionBlock('menu-open');
      return { ok: true, bounds };
    });

    ipcGuard.on('menu-close', () => {
      hideMenuWindow();
    });

    ipcGuard.on('menu-select', (e, rawAct) => {
      const act = typeof rawAct === 'string' ? rawAct.trim() : '';
      hideMenuWindow();
      if (!MENU_ACTIONS.has(act)) return;
      const win = getWin();
      if (win && !win.isDestroyed() && win.webContents && typeof win.webContents.send === 'function') {
        win.webContents.send('menu-action', act);
      }
    });

    ipcGuard.on('quit-app', () => {
      const brain = getBrain();
      if (brain && typeof brain.flushAll === 'function') brain.flushAll();
      app.quit();
    });

    ipcGuard.handle('window-position', () => {
      const win = getWin();
      if (!win || win.isDestroyed()) return { x: 0, y: 0 };
      const pos = win.getPosition ? win.getPosition() : [0, 0];
      return { x: pos[0] || 0, y: pos[1] || 0 };
    });

    ipcGuard.handle('chat-excursion-sidebar', (_e, payload = {}) => {
      const p = safeObj(payload);
      return setChatExcursionSidebar(Boolean(p.open), p.sidebarWidth);
    });
  }

  return {
    registerMainWindowIpc,
    togglePinState,
    setSafeWindowSize,
    setSafeWindowBounds,
    setPinnedBounds,
    getWorkArea,
    loadChatBounds,
    saveChatBoundsImmediate,
    saveChatBounds,
    setChatExcursionSidebar,
    chatBirthPosition,
    clampChatBounds,
    computeChatExpandedBounds,
    computeMenuBounds,
    createChatWindow,
    presentChatWindow,
    hideChatWindow,
    showChatWindow,
    toggleChatWindow,
    broadcastToWindows,
    isDragging: () => dragging,
    getChatWin: () => chatWin,
    isChatVisible: () => !!(chatWin && !chatWin.isDestroyed() && chatWin.isVisible()),
    getMenuWin: () => menuWin,
    isMenuVisible: () => !!(menuWin && !menuWin.isDestroyed() && menuWin.isVisible()),
    hideMenuWindow,
    destroyMenuWindow,
  };
}

module.exports = {
  createWindowManager,
  clampChatBounds,
  computeChatExpandedBounds,
  computeMenuBounds,
  EXCURSION_SIDEBAR_DEFAULT_W,
  EXCURSION_SIDEBAR_MIN_W,
  EXCURSION_SIDEBAR_MAX_W
};
