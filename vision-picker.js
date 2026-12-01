/**
 * vision-picker.js — 全屏框选页的交互（v1.8-b 重做版）
 *
 * ## 与前版的区别
 *   前版寄生在主窗（256×320），只能框到窗口内，且被鼠标穿透废掉。
 *   本页运行在**独立的全屏透明窗**里：
 *     - 坐标就是屏幕坐标，**不需要算窗口偏移**；
 *     - 不受主窗 setIgnoreMouseEvents 影响。
 *
 * ## 隐私口径
 *   本页**不主动截图**。只有用户拖出一个 ≥16×16 的矩形后才调一次 capture。
 *   一次框选 = 一次截图，没有定时器、没有自动重截。
 */
(function () {
  const api = window.deskpet || null;
  const box = document.getElementById('selBox');
  const sizeTip = document.getElementById('sizeTip');
  const hint = document.getElementById('hint');

  const MIN_SIDE = 16;   // 与主进程 MIN_RECT_SIDE 同口径

  let startX = 0, startY = 0, drawing = false;

  function showBox(x, y, w, h) {
    box.style.display = 'block';
    box.style.left = x + 'px';
    box.style.top = y + 'px';
    box.style.width = w + 'px';
    box.style.height = h + 'px';
  }

  /**
   * 收尾：关掉本窗。
   *
   * 🔴 2026-10-21 教训：第一版**只**走主进程 IPC（vision:close-picker），
   *   而框选窗当时不在信任白名单 ⇒ 调用被拒 ⇒ 用户被全屏遮罩困住，
   *   ESC 也关不掉，只能强杀进程。
   *
   *   现在三层兜底（任意一层生效即可脱困）：
   *     ① 主进程的 before-input-event ESC 钩子（最硬，不依赖渲染层）
   *     ② 这里的 closePicker IPC
   *     ③ window.close() —— 即使 IPC 全挂，浏览器原生关闭仍有效
   */
  function finish() {
    /* 🔴 2026-12-01 审计 B5（P1）：closePicker 是**异步**的，原来的写法让保底永远走不到。
     *
     * ## 原来的 bug（已复现）
     *   `api.vision.closePicker(); viaIpc = true;` —— 同步调用后立刻把 viaIpc 置真。
     *   而 closePicker 返回的是 Promise：它 reject 时，`!viaIpc` 已经是 false，
     *   `window.close()` 那条保底**一次都不会执行** ⇒ 全屏透明遮罩永久滞留，
     *   用户只能强杀进程（2026-10-21 那次事故的同型复发）。
     *
     * ## 现在的三层
     *   ① 同步 throw（api 不存在 / 不是函数）→ 直接 window.close()；
     *   ② 异步 reject → `.catch()` 里才 window.close()；
     *   ③ 成功 → 由主进程 destroy，本窗自然消失（补一次 close 是空操作，无害）。
     *   `Promise.resolve(...)` 包一层是为了同时兼容"返回 undefined 的旧实现"。
     */
    let closePromise = null;
    try {
      if (api && api.vision && typeof api.vision.closePicker === 'function') {
        closePromise = Promise.resolve(api.vision.closePicker());
      }
    } catch (e) {
      closePromise = null;
    }

    if (!closePromise) {
      try { window.close(); } catch (e) { /* 最后手段，失败也不再抛 */ }
      return;
    }
    closePromise.catch(() => {
      try { window.close(); } catch (e) { /* 同上 */ }
    });
  }

  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    drawing = true;
    startX = e.clientX;
    startY = e.clientY;
    hint.style.display = 'none';
    showBox(startX, startY, 0, 0);
  });

  document.addEventListener('mousemove', (e) => {
    if (!drawing) return;
    const x = Math.min(startX, e.clientX);
    const y = Math.min(startY, e.clientY);
    const w = Math.abs(e.clientX - startX);
    const h = Math.abs(e.clientY - startY);
    showBox(x, y, w, h);

    sizeTip.style.display = 'block';
    sizeTip.textContent = w + ' × ' + h;
  });

  document.addEventListener('mouseup', async (e) => {
    if (!drawing || e.button !== 0) return;
    drawing = false;

    const x = Math.min(startX, e.clientX);
    const y = Math.min(startY, e.clientY);
    const w = Math.abs(e.clientX - startX);
    const h = Math.abs(e.clientY - startY);

    if (w < MIN_SIDE || h < MIN_SIDE) {
      // 太小 = 误触：直接关掉，不截图（与主进程同口径，省一次调用）
      finish();
      return;
    }

    // 🔴 本窗就是全屏，clientX/Y 即屏幕坐标 —— 不需要加窗口偏移；透传所在显示器 displayId 给主进程对齐多屏
    /* 🔴 2026-12-01 审计 B5（P1）：capture / stage 任一 reject 都会跳过 finish()，遮罩永久滞留。
     *
     * ## 原来的 bug（已复现）
     *   这一段是 `await api.vision.capture(...)` 与 `await api.vision.stage(...)` 裸在外面，
     *   没有 try/catch。只要任一 Promise reject（IPC 通道没注册、主进程截图抛错、
     *   权限被拒……），异常就冲出这个 async 监听器 ⇒ `finish()` 根本不执行 ⇒
     *   全屏透明窗盖住整个桌面，ESC 也在同一个窗口里被一起吞掉。
     *
     * ## 规矩
     *   捕获与暂存是**可能失败的外设操作**，不是不变量；它们的失败必须止步于
     *   「给用户一行客观提示」，绝不能让收尾动作跟着一起跳过。
     *   所以整段包 try / catch / finally，收尾放 finally —— **无论走哪条路都会关窗**。
     */
    try {
      const displayId = new URLSearchParams(window.location.search).get('displayId');
      const res = api && api.vision
        ? await api.vision.capture({
            rect: { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) },
            ...(displayId ? { displayId } : {})
          })
        : null;

      if (res && res.ok) {
        const staged = await api.vision.stage({
          dataUrl: res.dataUrl, width: res.width, height: res.height
        });
        // 🔴 成功也要回执：否则主窗不知道"图已经存好了"，用户看不出有没有生效
        if (api && typeof api.visionNotify === 'function') {
          api.visionNotify({
            ok: !!(staged && staged.ok),
            errorType: staged && staged.ok ? null : 'stage_failed'
          });
        }
      } else {
        // 失败也要让用户知道，但只一行客观事实，不弹窗
        if (api && typeof api.visionNotify === 'function') {
          api.visionNotify({ ok: false, errorType: (res && res.errorType) || 'capture_failed' });
        }
      }
    } catch (err) {
      // 异常本身也是一条"没成功"的事实，照样回执，绝静默
      try {
        if (api && typeof api.visionNotify === 'function') {
          api.visionNotify({ ok: false, errorType: 'ipc_error' });
        }
      } catch { /* 回执也失败就只能静默 —— 但下面 finally 仍会关窗 */ }
    } finally {
      finish();
    }
  });

  // ESC / 右键 = 取消（不截图）
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') finish();
  });
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    finish();
  });
})();
