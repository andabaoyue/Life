/**
 * 对话独立窗（chatWin）Windows 11 / 125% DPI 稳定性、越界尺寸钳位、
 * 异常自愈与防输入法快捷键误触回归测试
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { createWindowManager, clampChatBounds, computeMenuBounds } = require(path.join(ROOT, 'src', 'main-window-ipc'));

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log('PASS  ' + name);
  } catch (e) {
    failures++;
    console.log('FAIL  ' + name + '  ' + e.message);
  }
}

function makeHarness(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskpet-test-'));
  const chatFile = path.join(dir, 'chat-window.json');
  if (opts.savedBounds) {
    fs.writeFileSync(chatFile, JSON.stringify(opts.savedBounds));
  }
  const handlers = new Map();
  const broadcasts = [];
  const motionBlocks = [];
  const createdWindows = [];
  const area = opts.workArea || { x: 0, y: 0, width: 1536, height: 824 };

  const fakeMainWin = {
    isDestroyed: () => false,
    getPosition: () => [1200, 480],
    getSize: () => [256, 320],
    setSize() {},
    setPosition() {},
    setResizable() {},
    isAlwaysOnTop: () => true,
    setAlwaysOnTop() {},
    webContents: { send: (c, p) => broadcasts.push(['main', c, p]) }
  };

  function FakeBrowserWindow(options) {
    const events = new Map();
    const wcEvents = new Map();
    let bounds = {
      x: options.x || 0,
      y: options.y || 0,
      width: options.width || 380,
      height: options.height || 520
    };
    let visible = !!options.show;
    let minimized = false;
    let destroyed = false;
    let invalidateCount = 0;
    let showCount = 0;
    let hideCount = 0;
    let focusCount = 0;
    let restoreCount = 0;
    let destroyCount = 0;

    const inst = {
      options,
      events,
      wcEvents,
      loadFile() {},
      isDestroyed: () => destroyed,
      isVisible: () => visible,
      isMinimized: () => minimized,
      setMinimized(v) { minimized = !!v; },
      setVisible(v) { visible = !!v; },
      getBounds: () => ({ ...bounds }),
      setBounds(b) { bounds = { ...bounds, ...b }; },
      show() { visible = true; showCount++; const cb = events.get('show'); if (cb) cb.forEach(fn => fn()); },
      hide() { visible = false; hideCount++; const cb = events.get('hide'); if (cb) cb.forEach(fn => fn()); },
      focus() { focusCount++; },
      restore() { minimized = false; restoreCount++; },
      destroy() {
        destroyCount++;
        destroyed = true;
        visible = false;
        const cb = events.get('closed');
        if (cb) cb.forEach(fn => fn());
      },
      on(ev, fn) {
        if (!events.has(ev)) events.set(ev, []);
        events.get(ev).push(fn);
      },
      emit(ev, arg) {
        const list = events.get(ev) || [];
        for (const fn of list) fn(arg);
      },
      webContents: {
        send: (c, p) => broadcasts.push(['chat', c, p]),
        invalidate() { invalidateCount++; },
        on(ev, fn) {
          if (!wcEvents.has(ev)) wcEvents.set(ev, []);
          wcEvents.get(ev).push(fn);
        },
        emit(ev, arg) {
          const list = wcEvents.get(ev) || [];
          for (const fn of list) fn(arg);
        }
      },
      stats: () => ({ invalidateCount, showCount, hideCount, focusCount, restoreCount, destroyCount })
    };
    createdWindows.push(inst);
    return inst;
  }

  const mgr = createWindowManager({
    app: { getPath: () => dir, quit() {} },
    appDir: ROOT,
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getDisplayNearestPoint: () => ({ workArea: area }),
      getPrimaryDisplay: () => ({ workArea: area })
    },
    layout: { BASE_W: 256, BASE_H: 320, nextSize: (w) => ({ w, h: 320 }), anchorBottom: (y) => y },
    ipcGuard: {
      attachNavigationGuard() {},
      handle: (ch, fn) => handlers.set(ch, fn),
      on: (ch, fn) => handlers.set('on:' + ch, fn)
    },
    motionUi: { bubble: false, talking: false, chatBusy: false, hidden: false },
    getWin: () => fakeMainWin,
    getBrain: () => null,
    getMotion: () => null,
    isAppQuitting: () => !!opts.quitting,
    syncMotionBlock: (reason) => motionBlocks.push(reason),
    reconfigureMotion() {}
  });
  mgr.registerMainWindowIpc();

  return {
    dir,
    mgr,
    handlers,
    broadcasts,
    motionBlocks,
    createdWindows,
    cleanup() {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  };
}

check('clampChatBounds 将超宽/超高记忆（708x724 @ x=8,y=141）安全钳位进 1536x824 工作区', () => {
  const b = clampChatBounds({ x: 8, y: 141, width: 708, height: 724 }, { x: 0, y: 0, width: 1536, height: 824 });
  assert(b.width <= 640 && b.height <= 680, `got ${b.width}x${b.height}`);
  assert(b.x >= 8 && b.x + b.width <= 1536 - 8);
  assert(b.y >= 8 && b.y + b.height <= 824 - 8, `bottom=${b.y + b.height}`);
});

check('createChatWindow 配置无阴影/禁最大化最小化/最小宽高保护，防止 Win11 DWM 白边', () => {
  const h = makeHarness({ savedBounds: { x: 8, y: 141, width: 708, height: 724 } });
  try {
    const w = h.mgr.createChatWindow();
    assert.strictEqual(w.options.frame, false);
    assert.strictEqual(w.options.transparent, false);
    assert.strictEqual(w.options.backgroundColor, '#10121b');
    assert.strictEqual(w.options.hasShadow, false);
    assert.strictEqual(w.options.maximizable, false);
    assert.strictEqual(w.options.minimizable, false);
    assert.strictEqual(w.options.minWidth, 320);
    assert.strictEqual(w.options.minHeight, 360);
    assert(w.options.width <= 640 && w.options.height <= 680);
  } finally {
    h.cleanup();
  }
});

check('presentChatWindow 调用 show/focus/invalidate 且在最小化/越界时自动恢复与钳位', () => {
  const h = makeHarness();
  try {
    const w = h.mgr.createChatWindow();
    w.setMinimized(true);
    w.setBounds({ x: -50, y: 500, width: 760, height: 740 });
    h.mgr.presentChatWindow();
    const st = w.stats();
    assert.strictEqual(st.restoreCount, 1);
    assert.strictEqual(st.showCount, 1);
    assert.strictEqual(st.focusCount, 1);
    assert.strictEqual(st.invalidateCount, 1);
    const b = w.getBounds();
    assert(b.x >= 8 && b.y + b.height <= 824 - 8 && b.width <= 640 && b.height <= 680);
  } finally {
    h.cleanup();
  }
});

check('hideChatWindow 与 chat-window-close 在 isVisible() 失步返回 false 时仍强制隐藏并广播', () => {
  const h = makeHarness();
  try {
    const w = h.mgr.createChatWindow();
    w.show();
    w.setVisible(false); // 模拟 Windows 可见性状态失步
    h.broadcasts.length = 0;
    h.handlers.get('chat-window-close')({});
    assert.strictEqual(w.stats().hideCount, 1);
    assert(h.broadcasts.some(b => b[1] === 'chat-window-hidden'));
  } finally {
    h.cleanup();
  }
});

check('unresponsive 时允许真实 close 销毁僵尸窗；render-process-gone 自动清理并支持下次重建新窗', () => {
  const h = makeHarness();
  try {
    const w1 = h.mgr.createChatWindow();
    w1.show();
    w1.emit('unresponsive');
    let prevented = false;
    w1.emit('close', { preventDefault() { prevented = true; } });
    assert.strictEqual(prevented, false, 'unresponsive 窗口不应再拦截 OS 关闭');

    // 重新打开应自动销毁残留不健康实例并创建全新窗口
    const w2 = h.mgr.presentChatWindow();
    assert.notStrictEqual(w2, w1);
    assert.strictEqual(w1.stats().destroyCount, 1);

    // 模拟渲染进程崩溃（render-process-gone）
    w2.webContents.emit('render-process-gone', { reason: 'crashed' });
    assert.strictEqual(h.mgr.getChatWin(), null);
    assert.strictEqual(w2.stats().destroyCount, 1);

    const w3 = h.mgr.presentChatWindow();
    assert.notStrictEqual(w3, w2);
    assert.strictEqual(h.createdWindows.length, 3);
  } finally {
    h.cleanup();
  }
});

check('main.js 不再注册碰撞 Windows 输入法切换的 Alt+Shift+C，改用 CommandOrControl+Alt+Shift+C', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert(!/globalShortcut\.register\(['"]Alt\+Shift\+C['"]/.test(mainSrc), 'still registering Alt+Shift+C');
  assert(/globalShortcut\.register\(['"]CommandOrControl\+Alt\+Shift\+C['"]/.test(mainSrc));
});

check('chat.html 使用 100% 视口填充（非 100vh）并为 #chatClose 显式标注 no-drag', () => {
  const html = fs.readFileSync(path.join(ROOT, 'chat.html'), 'utf8');
  assert(!/height:\s*100vh/.test(html), '100vh still present');
  assert(/#chatClose[\s\S]*?-webkit-app-region:\s*no-drag/.test(html));
});

check('presentChatWindow 在 Windows SW_HIDE 吞掉首次 show() 时自动补调第二次 show()', () => {
  const h = makeHarness();
  try {
    const w = h.mgr.createChatWindow();
    const origShow = w.show.bind(w);
    let rawShowCalls = 0;
    w.show = () => {
      rawShowCalls++;
      if (rawShowCalls === 1) return; // 模拟 SW_HIDE 消耗首次 show()，isVisible() 仍为 false
      origShow();
    };
    h.mgr.presentChatWindow();
    assert.strictEqual(rawShowCalls, 2);
    assert.strictEqual(w.isVisible(), true);
    assert.strictEqual(w.stats().showCount, 1);
  } finally {
    h.cleanup();
  }
});

check('启动Life.vbs 直接拉起 electron.exe 时不使用 SW_HIDE（避免首次打开对话窗被吞）', () => {
  const vbs = fs.readFileSync(path.join(ROOT, '启动Life.vbs'), 'utf8');
  assert(/electronExe[\s\S]*?,\s*1,\s*False/.test(vbs), 'direct electron.exe launch should use SW_SHOWNORMAL (1, False)');
  assert(/cmdExe[\s\S]*?,\s*0,\s*True/.test(vbs), 'cmd.exe npm start fallback should keep hidden console (0, True)');
});

check('panel-viewport 记忆扩窗前角落原坐标（右下角与左下角负坐标）精准复原，拖拽后失效不回弹', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskpet-test-'));
  try {
    const area = { x: 0, y: 0, width: 1920, height: 1040 };
    const handlers = new Map();
    const listeners = new Map();
    let pos = [1664, 720];
    let size = [256, 320];
    const fakeWin = {
      isDestroyed: () => false,
      getPosition: () => [...pos],
      setPosition(x, y) { pos = [x, y]; },
      getSize: () => [...size],
      setSize(w, h) { size = [w, h]; },
      setBounds(b) { pos = [b.x, b.y]; size = [b.width, b.height]; },
      setResizable() {},
      isAlwaysOnTop: () => true,
      setAlwaysOnTop() {},
      webContents: { send() {} }
    };
    const mgr = createWindowManager({
      app: { getPath: () => dir, quit() {} },
      appDir: ROOT,
      BrowserWindow: function () {},
      screen: {
        getDisplayNearestPoint: () => ({ workArea: area }),
        getPrimaryDisplay: () => ({ workArea: area })
      },
      layout: { BASE_W: 256, BASE_H: 320, anchorBottom: (y, oldH, newH) => y + oldH - newH },
      ipcGuard: {
        handle: (ch, fn) => handlers.set(ch, fn),
        on: (ch, fn) => listeners.set(ch, fn)
      },
      motionUi: {},
      getWin: () => fakeWin,
      getBrain: () => null,
      getMotion: () => null,
      isAppQuitting: () => false,
      syncMotionBlock() {},
      reconfigureMotion() {}
    });
    mgr.registerMainWindowIpc();

    const pv = handlers.get('panel-viewport');
    const dragStart = listeners.get('drag-start');
    const dragMove = listeners.get('drag-move');
    const dragEnd = listeners.get('drag-end');

    // 1. 右下角 (1664, 720) 且模拟 125% DPI 下 getSize 返回 257x321（±1px 偏差）扩至 560x680 再收起 → 按 intendedSize 精准复原
    size = [257, 321];
    pv({}, true, { w: 560, h: 680 });
    assert.deepStrictEqual(size, [560, 680]);
    assert.strictEqual(pos[0], 1920 - 560 - 8);
    pv({}, false, {});
    assert.deepStrictEqual(size, [256, 320]);
    assert.deepStrictEqual(pos, [1664, 720]);

    // 2. 左下角负坐标 (-60, 720) 扩至 560x680 再收起 → 精准复原（不被强夹到 +8）
    pos = [-60, 720];
    pv({}, true, { w: 560, h: 680 });
    assert.strictEqual(pos[0], 8);
    pv({}, false, {});
    assert.deepStrictEqual(size, [256, 320]);
    assert.deepStrictEqual(pos, [-60, 720]);

    // 3. 扩窗期间用户主动 drag-move → preExpandPos 失效，收起不回弹旧坐标
    pos = [1664, 720];
    pv({}, true, { w: 560, h: 680 });
    dragStart({});
    dragMove({}, { dx: -200, dy: -100 });
    dragEnd({});
    const draggedX = pos[0];
    pv({}, false, {});
    assert.deepStrictEqual(size, [256, 320]);
    assert.strictEqual(pos[0], draggedX);
    assert.notStrictEqual(pos[0], 1664);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check('computeMenuBounds 左右翻定位与独立 menuWin 隔离配置/白名单转发', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  const petRect = { left: 80, right: 176, top: 160, bottom: 320, width: 96, height: 160 };

  // 1. 常规位置与左下角负 x：稳居人物右侧 +10px（扣除 8px 阴影留白）
  const bNormal = computeMenuBounds({ x: 500, y: 600, width: 256, height: 320 }, petRect, area);
  assert.strictEqual(bNormal.x, 500 + 176 + 10 - 8);
  assert.strictEqual(bNormal.width, 252);
  assert.strictEqual(bNormal.height, 196);

  const bLeftCorner = computeMenuBounds({ x: -60, y: 720, width: 256, height: 320 }, petRect, area);
  assert.strictEqual(bLeftCorner.x, -60 + 176 + 10 - 8);
  assert(bLeftCorner.x >= 4 && bLeftCorner.y >= 4 && bLeftCorner.y + bLeftCorner.height <= 1040 - 4);

  // 2. 右下角贴屏右缘：自动镜像翻至人物左侧 -10px 且不出工作区
  const bRightCorner = computeMenuBounds({ x: 1664, y: 720, width: 256, height: 320 }, petRect, area);
  assert.strictEqual(bRightCorner.x, 1664 + 80 - 10 - (252 - 8));
  assert(bRightCorner.x + bRightCorner.width <= 1920 - 4);

  // 3. menu-open / menu-select 白名单与独立 menuWin 隔离配置（主窗 256x320 零改动）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskpet-test-'));
  try {
    const handlers = new Map();
    const listeners = new Map();
    const mainSent = [];
    const created = [];
    let mainPos = [1664, 720];
    let mainSize = [256, 320];
    const fakeMainWin = {
      isDestroyed: () => false,
      getPosition: () => [...mainPos],
      getSize: () => [...mainSize],
      setPosition(x, y) { mainPos = [x, y]; },
      setSize(w, h) { mainSize = [w, h]; },
      setResizable() {},
      webContents: { send: (ch, p) => mainSent.push([ch, p]) }
    };
    function FakeMenuBW(options) {
      let visible = false;
      let bounds = { x: 0, y: 0, width: options.width, height: options.height };
      const inst = {
        options,
        isDestroyed: () => false,
        isVisible: () => visible,
        setBounds(b) { bounds = { ...bounds, ...b }; },
        getBounds: () => ({ ...bounds }),
        setAlwaysOnTop() {},
        show() { visible = true; },
        hide() { visible = false; },
        focus() {},
        destroy() { visible = false; },
        loadFile() {},
        on() {},
        webContents: { on() {}, send() {} }
      };
      created.push(inst);
      return inst;
    }
    const mgr = createWindowManager({
      app: { getPath: () => dir, quit() {} },
      appDir: ROOT,
      BrowserWindow: FakeMenuBW,
      screen: {
        getDisplayNearestPoint: () => ({ workArea: area }),
        getPrimaryDisplay: () => ({ workArea: area })
      },
      layout: { BASE_W: 256, BASE_H: 320, anchorBottom: (y) => y },
      ipcGuard: {
        handle: (ch, fn) => handlers.set(ch, fn),
        on: (ch, fn) => listeners.set(ch, fn),
        attachNavigationGuard() {}
      },
      motionUi: {},
      getWin: () => fakeMainWin,
      getBrain: () => null,
      getMotion: () => null,
      isAppQuitting: () => false,
      syncMotionBlock() {},
      reconfigureMotion() {}
    });
    mgr.registerMainWindowIpc();

    const res = handlers.get('menu-open')({}, { petRect, labels: { talk: '对话' } });
    assert.strictEqual(res.ok, true);
    assert.deepStrictEqual(mainPos, [1664, 720]);
    assert.deepStrictEqual(mainSize, [256, 320]);
    assert.strictEqual(created.length, 1);
    const mw = created[0];
    assert.strictEqual(mw.options.transparent, true);
    assert.strictEqual(mw.options.webPreferences.sandbox, true);
    assert.strictEqual(mw.options.webPreferences.contextIsolation, true);
    assert.strictEqual(mw.options.webPreferences.nodeIntegration, false);
    assert(String(mw.options.webPreferences.preload).endsWith('menu-preload.js'));
    assert.strictEqual(mgr.isMenuVisible(), true);

    // 非白名单动作被丢弃，合法动作转发回主窗并自动隐藏菜单窗
    listeners.get('menu-select')({}, 'evil-action');
    assert.strictEqual(mainSent.length, 0);
    assert.strictEqual(mgr.isMenuVisible(), false);

    listeners.get('menu-select')({}, 'panel');
    assert.deepStrictEqual(mainSent, [['menu-action', 'panel']]);
    mgr.destroyMenuWindow();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
process.exit(failures ? 1 : 0);
