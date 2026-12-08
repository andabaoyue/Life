(() => {
  const CHIBI_FRAMES = {
    idle: [
      'assets/character/anim/idle/idle_0.png',
      'assets/character/anim/idle/idle_1.png',
      'assets/character/anim/idle/idle_2.png',
      'assets/character/anim/idle/idle_3.png'
    ],
    walking: [
      'assets/character/anim/walk/walk_0.png',
      'assets/character/anim/walk/walk_1.png',
      'assets/character/anim/walk/walk_2.png',
      'assets/character/anim/walk/walk_3.png'
    ]
  };
  const CHIBI_BASE_FRAMES = {
    idle: [
      'assets/character/anim/idle_base/idle_base_0.png',
      'assets/character/anim/idle_base/idle_base_1.png',
      'assets/character/anim/idle_base/idle_base_2.png',
      'assets/character/anim/idle_base/idle_base_3.png'
    ],
    walking: [
      'assets/character/anim/walk_base/walk_base_0.png',
      'assets/character/anim/walk_base/walk_base_1.png',
      'assets/character/anim/walk_base/walk_base_2.png',
      'assets/character/anim/walk_base/walk_base_3.png'
    ]
  };
  const STATES = ['idle', 'happy', 'curious', 'thinking', 'sleepy', 'embarrassed', 'annoyed', 'sad'];
  const PIXEL_PREVIEW = true;
  const PetDisplaySize = (typeof window !== 'undefined' && window.PetDisplaySize) || null;
  const PET_SIZE_STORAGE_KEY = (PetDisplaySize && PetDisplaySize.STORAGE_KEY) || 'life.device.petSizePreset';
  const BASE_PIXEL_SRC = 'assets/character/base/base_pixel_chibi.png';
  const BLINK_PRELOAD_SRCS = [
    'assets/character/base/base_pixel_chibi_blink_half.png',
    'assets/character/base/base_pixel_chibi_blink_closed.png',
    'assets/character/base/base_pixel_chibi_expr_happy.png',
    'assets/character/base/base_pixel_chibi_expr_embarrassed.png',
    'assets/character/base/base_pixel_chibi_expr_sad.png',
    'assets/character/base/base_pixel_chibi_expr_annoyed.png',
    'assets/character/base/base_pixel_chibi_expr_curious.png',
    'assets/character/base/base_pixel_chibi_expr_thinking.png',
    'assets/character/base/base_pixel_chibi_action_poked_squint.png',
    'assets/character/base/base_pixel_chibi_action_dragged.png',
    'assets/character/base/base_pixel_chibi_action_yawn.png',
    'assets/character/base/base_pixel_chibi_action_look_left.png',
    'assets/character/base/base_pixel_chibi_action_look_right.png',
    'assets/character/base/base_pixel_chibi_action_sleep.png',
    'assets/character/fx/sleep_zzz_0.png',
    'assets/character/fx/sleep_zzz_1.png',
    'assets/character/fx/sleep_zzz_2.png',
    'assets/character/fx/sleep_zzz_3.png',
    'assets/character/fx/poke_spark_0.png',
    'assets/character/fx/poke_spark_1.png',
    'assets/character/fx/drag_fluster_0.png',
    'assets/character/fx/drag_fluster_1.png',
    'assets/character/props/sleep_pillow_back.png',
    'assets/character/props/sleep_quilt_front_0.png',
    'assets/character/props/sleep_quilt_front_1.png',
    'assets/character/props/sit_cushion_back.png',
    'assets/character/props/sit_cushion_front_0.png',
    'assets/character/props/sit_cushion_front_1.png'
  ];
  const blinkImageCache = new Map();
  const DRAG_IDLE_MS = 2500;
  const PANEL_DRAG_SKIP = 'button, input, select, textarea, option, .pnav-item, .memlist, .wd-slots, .wd-presets, .stats, #wdSuggest, #logClose'
    + ', #researchBody, .r-trait-card, .r-table-container, .r-rounds-list, .r-seg-tabs, .r-subtabs, .r-toolbar';

  /**
   * 桌宠舞台控制器：精灵帧动画、表情状态机、图层换装渲染、拖拽物理、穿透判定与眨眼/可见性暂停。
   */
  function initStage(ctx) {
    const {
      pet, bubble, figure, layerBox, spriteImg, api,
      getAnimController, getAnimRenderer,
      syncMotionPriority, anyOverlayOpen, fitBubble,
      getRenderState, renderBubble,
      noteUserAct, notePokeAndMaybeAsk, setTalking
    } = ctx;

    let currentFrameStopper = null;
    let stateSwitchTimer = null;
    let layerSrcs = [];
    let wardrobeApplyGen = 0;

    let dragging = false, dragAnimActive = false, lastX = 0, lastY = 0, moved = 0;
    let dragWatch = null, lastMoveAt = 0;
    let middleTimer = null;
    let lastIgnoreMouse = false;
    let fallbackBlinkTimer = null;
    let currentSizePreset = readSavedSizePreset();
    let lastDisplayMetrics = null;
    let dprMediaCleanup = null;
    let lastWheelStepAt = 0;
    const WHEEL_STEP_COOLDOWN_MS = 120;

    function readSavedSizePreset() {
      let raw = null;
      try {
        if (typeof localStorage !== 'undefined') raw = localStorage.getItem(PET_SIZE_STORAGE_KEY);
      } catch {}
      return PetDisplaySize ? PetDisplaySize.normalizePreset(raw) : (raw || 'auto');
    }

    function writeSavedSizePreset(preset) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(PET_SIZE_STORAGE_KEY, preset);
      } catch {}
    }

    function preloadBlinkFrames() {
      if (!PIXEL_PREVIEW || typeof Image === 'undefined') return;
      for (const url of BLINK_PRELOAD_SRCS) {
        if (blinkImageCache.has(url)) continue;
        const im = new Image();
        im.src = url;
        blinkImageCache.set(url, im);
      }
    }

    function getDisplayEnv() {
      const availWidth = (typeof window !== 'undefined' && window.screen && window.screen.availWidth) || 1536;
      const availHeight = (typeof window !== 'undefined' && window.screen && window.screen.availHeight) || 824;
      const dpr = (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0)
        ? window.devicePixelRatio
        : 1;
      return { availWidth, availHeight, dpr };
    }

    function applyPetSize() {
      const { availWidth, availHeight, dpr } = getDisplayEnv();
      const metrics = PetDisplaySize
        ? PetDisplaySize.computePetDisplaySize({ availWidth, availHeight, dpr, preset: currentSizePreset })
        : { width: 96, height: 120, preset: 'auto', deviceClass: 'desktop', maxSafeWidth: 160, dpr, usePixelated: false };
      lastDisplayMetrics = metrics;
      if (pet) {
        pet.style.width = metrics.width + 'px';
        pet.dataset.sizePreset = metrics.preset;
      }
      if (PIXEL_PREVIEW) {
        document.body.classList.add('pixel-sprite');
        document.body.classList.toggle('pixel-crisp', !!metrics.usePixelated);
      }
      preloadBlinkFrames();
      return metrics;
    }

    function watchDprChanges() {
      if (dprMediaCleanup) {
        dprMediaCleanup();
        dprMediaCleanup = null;
      }
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
      const curDpr = Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
      const mq = window.matchMedia(`(resolution: ${curDpr}dppx)`);
      const onChange = () => {
        applyPetSize();
        relayout();
        watchDprChanges();
      };
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', onChange, { once: true });
        dprMediaCleanup = () => mq.removeEventListener('change', onChange);
      } else if (typeof mq.addListener === 'function') {
        mq.addListener(onChange);
        dprMediaCleanup = () => mq.removeListener(onChange);
      }
    }

    function setPetSizePreset(preset) {
      currentSizePreset = PetDisplaySize ? PetDisplaySize.normalizePreset(preset) : (preset || 'auto');
      writeSavedSizePreset(currentSizePreset);
      const metrics = applyPetSize();
      relayout();
      return metrics;
    }

    function cyclePetSizePreset() {
      const next = PetDisplaySize ? PetDisplaySize.nextPreset(currentSizePreset) : 'auto';
      return setPetSizePreset(next);
    }

    function stepPetSizePreset(direction) {
      if (!PetDisplaySize || typeof PetDisplaySize.stepPreset !== 'function') {
        return { changed: false, preset: currentSizePreset, metrics: lastDisplayMetrics };
      }
      const next = PetDisplaySize.stepPreset(currentSizePreset, direction, getDisplayEnv());
      if (next === currentSizePreset) {
        return { changed: false, preset: currentSizePreset, metrics: lastDisplayMetrics };
      }
      const metrics = setPetSizePreset(next);
      return { changed: true, preset: currentSizePreset, metrics };
    }

    applyPetSize();
    watchDprChanges();

    function playFrames(el, frames, fps, baseFrames) {
      if (!Array.isArray(frames) || frames.length === 0) return () => {};
      let i = 0;
      const updateEl = (im, src) => { if (im && src) im.src = src; };
      const getBaseLayer = () => layerBox ? layerBox.querySelector('img[data-slot="base"]') : null;
      const bFrames = Array.isArray(baseFrames) && baseFrames.length > 0 ? baseFrames : null;
      updateEl(el, frames[0]);
      if (bFrames) updateEl(getBaseLayer(), bFrames[0]);
      const timer = setInterval(() => {
        i = (i + 1) % frames.length;
        updateEl(el, frames[i]);
        if (bFrames) updateEl(getBaseLayer(), bFrames[i % bFrames.length]);
      }, Math.round(1000 / (fps || 6)));
      return () => {
        clearInterval(timer);
        const currBase = getBaseLayer();
        if (currBase) currBase.src = 'assets/character/base/base_pixel_chibi.png';
      };
    }

    function updateSpriteAnim(state) {
      if (currentFrameStopper) { currentFrameStopper(); currentFrameStopper = null; }
      if (PIXEL_PREVIEW) {
        // v2.0 方案 A + L2 眨眼：像素模式停用旧 64×80 四帧定时器，由 AnimationController + DomAnimationRenderer 统一驱动
        return;
      }
      const frames = CHIBI_FRAMES[state] || CHIBI_FRAMES.idle;
      const baseFrames = CHIBI_BASE_FRAMES[state] || CHIBI_BASE_FRAMES.idle;
      const fps = state === 'walking' ? 6 : 2;
      currentFrameStopper = playFrames(spriteImg, frames, fps, baseFrames);
    }

    document.body.dataset.state = 'idle';
    function setState(s) {
      const next = STATES.includes(s) ? s : 'idle';
      if (document.body.dataset.state === next) return;
      document.body.dataset.state = next;
      const animController = getAnimController();
      if (animController) animController.setDialogueState(next);
      pet.classList.add('state-switch');
      clearTimeout(stateSwitchTimer);
      stateSwitchTimer = setTimeout(() => pet.classList.remove('state-switch'), 180);
    }

    function showFallbackSprite() {
      figure.classList.remove('layered');
      layerBox.replaceChildren();
      const animRenderer = getAnimRenderer();
      if (animRenderer) animRenderer.refreshLayers();
    }

    function relayout() {
      fitBubble();
      const { lastText } = getRenderState();
      if (lastText && !bubble.classList.contains('hidden')) renderBubble(lastText);
    }

    function applyLayers(layers) {
      const gen = ++wardrobeApplyGen;
      layerSrcs = layers || [];
      if (!layerSrcs.length && !PIXEL_PREVIEW) return showFallbackSprite();

      preloadBlinkFrames();

      const renderItems = [
        { src: PIXEL_PREVIEW ? BASE_PIXEL_SRC : 'assets/character/base/base.png', z: 5, slot: 'base', isBase: true }
      ];
      for (const l of layerSrcs) {
        if (!l || !l.src) continue;
        if (l.backSrc) {
          renderItems.push({
            src: l.backSrc,
            z: Number.isFinite(l.backZ) ? l.backZ : 1,
            slot: l.slot || 'unknown',
            sublayer: 'back',
            isBase: false
          });
        }
        renderItems.push({
          src: l.src,
          z: l.z,
          slot: l.slot || 'unknown',
          sublayer: l.backSrc ? 'front' : null,
          isBase: false
        });
      }
      renderItems.sort((a, b) => (a.z || 0) - (b.z || 0));

      const imgs = renderItems.map(item => new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res();
        im.onerror = () => rej(new Error(item.src));
        im.src = item.src;
      }));

      Promise.all(imgs).then(() => {
        if (gen !== wardrobeApplyGen) return;
        if (currentFrameStopper) { currentFrameStopper(); currentFrameStopper = null; }
        layerBox.replaceChildren();
        renderItems.forEach((item) => {
          const im = document.createElement('img');
          im.src = item.src;
          im.draggable = false;
          im.alt = '';
          im.className = item.isBase ? 'layer base' : 'layer';
          im.style.zIndex = String(item.z);
          im.dataset.slot = item.slot;
          if (item.sublayer) im.dataset.sublayer = item.sublayer;
          layerBox.appendChild(im);
        });
        const animRenderer = getAnimRenderer();
        if (animRenderer) animRenderer.refreshLayers();
        const animController = getAnimController();
        if (animController && typeof animController.tick === 'function') animController.tick();
        figure.classList.add('layered');
        relayout();
        updateSpriteAnim(document.body.dataset.motionState || 'idle');
      }).catch(() => {
        if (gen !== wardrobeApplyGen) return;
        showFallbackSprite();
        relayout();
      });
    }

    function endDrag() {
      if (!dragging) return;
      dragging = false;
      clearInterval(dragWatch);
      dragWatch = null;
      pet.classList.remove('dragging');
      document.body.classList.remove('pet-dragging');
      if (dragAnimActive) {
        dragAnimActive = false;
        const animController = getAnimController();
        if (animController && typeof animController.setDragging === 'function') {
          animController.setDragging(false, 'user_drag_end');
        }
      }
      pet.style.left = pet.style.right = pet.style.top = pet.style.bottom = '';
      pet.style.transform = '';
      applyPetSize();
      relayout();
      syncMotionPriority();
      if (api && api.activity && moved > 6) api.activity('drag', { distance: moved });
      if (api) api.dragEnd();
    }

    function startWindowDrag(e) {
      if (e.button !== 0) return;
      noteUserAct();
      dragging = true;
      dragAnimActive = false;
      moved = 0;
      lastX = e.screenX;
      lastY = e.screenY;
      lastMoveAt = Date.now();
      pet.classList.add('dragging');
      document.body.classList.add('pet-dragging');
      syncMotionPriority();
      if (api) api.dragStart();
      clearInterval(dragWatch);
      dragWatch = setInterval(() => {
        if (Date.now() - lastMoveAt > DRAG_IDLE_MS) endDrag();
      }, 250);
      e.preventDefault();
    }

    function bindPanelDrag(el) {
      if (!el) return;
      el.addEventListener('mousedown', (e) => {
        if (e.target.closest && e.target.closest(PANEL_DRAG_SKIP)) return;
        startWindowDrag(e);
      });
    }

    function updateMouseIgnore(e) {
      if (!api || !api.setIgnoreMouseEvents) return;
      if (dragging || anyOverlayOpen()) {
        if (lastIgnoreMouse !== false) {
          lastIgnoreMouse = false;
          api.setIgnoreMouseEvents(false);
        }
        return;
      }
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const isInteractive = !!(el && (
        el.closest('#pet') ||
        el.closest('#menu') ||
        (el.closest('#bubble') && !bubble.classList.contains('hidden')) ||
        el.closest('.panel') ||
        el.closest('#chatStream')
      ));
      const shouldIgnore = !isInteractive;
      if (lastIgnoreMouse !== shouldIgnore) {
        lastIgnoreMouse = shouldIgnore;
        api.setIgnoreMouseEvents(shouldIgnore);
      }
    }

    function blink() {
      pet.classList.add('blink');
      setTimeout(() => pet.classList.remove('blink'), 200);
    }

    function grow(f) {
      pet.style.width = Math.min(420, Math.max(120, parseFloat(getComputedStyle(pet).width) * f)) + 'px';
    }

    window.addEventListener('resize', () => {
      relayout();
    });

    if (api && api.onWardrobe) {
      api.onWardrobe((layers) => applyLayers(layers));
    }

    pet.addEventListener('mousedown', startWindowDrag);
    pet.addEventListener('mousedown', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        if (middleTimer) {
          clearTimeout(middleTimer);
          middleTimer = null;
          if (api && api.chatWindowToggle) api.chatWindowToggle();
        } else {
          middleTimer = setTimeout(() => { middleTimer = null; }, 250);
        }
      }
    });

    document.addEventListener('mouseleave', () => {
      if (!api || !api.setIgnoreMouseEvents) return;
      if (!dragging && !anyOverlayOpen()) {
        if (lastIgnoreMouse !== true) {
          lastIgnoreMouse = true;
          api.setIgnoreMouseEvents(true);
        }
      }
    });

    window.addEventListener('mousemove', (e) => {
      updateMouseIgnore(e);
      if (!dragging) return;
      if (e.buttons === 0) { endDrag(); return; }
      const dx = e.screenX - lastX, dy = e.screenY - lastY;
      lastX = e.screenX;
      lastY = e.screenY;
      moved += Math.abs(dx) + Math.abs(dy);
      if (!dragAnimActive && moved > 6) {
        dragAnimActive = true;
        const animController = getAnimController();
        if (animController && typeof animController.setDragging === 'function') {
          animController.setDragging(true, 'user_drag');
        }
      }
      if (dx || dy) lastMoveAt = Date.now();
      if (api) api.dragMove(dx, dy);
      else {
        pet.style.left = (pet.offsetLeft + dx) + 'px';
        pet.style.bottom = (parseFloat(getComputedStyle(pet).bottom) - dy) + 'px';
      }
    });

    window.addEventListener('mouseup', endDrag);
    window.addEventListener('blur', endDrag);
    if (api && api.onDragCancel) api.onDragCancel(endDrag);

    pet.addEventListener('click', () => {
      if (moved > 6) return;
      noteUserAct();
      const animController = getAnimController();
      if (animController) {
        animController.poke();
      } else {
        blink();
      }
      notePokeAndMaybeAsk();
      if (!document.body.classList.contains('talking') && !api) setTalking(true);
    });

    // 悬停在初澜身上直接用滚轮在预设档位间单调放大/缩小（不改 256x320 窗口、只切换预设档）
    pet.addEventListener('wheel', (e) => {
      if (!e || !Number.isFinite(e.deltaY) || e.deltaY === 0) return;
      const menuEl = typeof document !== 'undefined' ? document.getElementById('menu') : null;
      if (dragging || anyOverlayOpen() || (menuEl && !menuEl.classList.contains('hidden'))) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lastWheelStepAt < WHEEL_STEP_COOLDOWN_MS) return;
      lastWheelStepAt = now;
      noteUserAct();
      stepPetSizePreset(e.deltaY < 0 ? 1 : -1);
    }, { passive: false });

    if (!getAnimController()) {
      fallbackBlinkTimer = setInterval(() => { if (!document.hidden && Math.random() < 0.4) blink(); }, 4000);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          if (currentFrameStopper) { currentFrameStopper(); currentFrameStopper = null; }
        } else {
          const curState = (document.body && document.body.dataset && document.body.dataset.motionState)
            ? document.body.dataset.motionState
            : 'idle';
          updateSpriteAnim(curState);
        }
      });
    }

    function disposeStage() {
      if (dprMediaCleanup) {
        dprMediaCleanup();
        dprMediaCleanup = null;
      }
      if (fallbackBlinkTimer) {
        clearInterval(fallbackBlinkTimer);
        fallbackBlinkTimer = null;
      }
      if (currentFrameStopper) {
        currentFrameStopper();
        currentFrameStopper = null;
      }
    }

    return {
      STATES,
      DRAG_IDLE_MS,
      applyPetSize,
      getPetSizePreset: () => currentSizePreset,
      setPetSizePreset,
      cyclePetSizePreset,
      stepPetSizePreset,
      getPetDisplayMetrics: () => lastDisplayMetrics,
      playFrames,
      updateSpriteAnim,
      setState,
      showFallbackSprite,
      applyLayers,
      relayout,
      endDrag,
      startWindowDrag,
      bindPanelDrag,
      updateMouseIgnore,
      blink,
      grow,
      disposeStage,
      isDragging: () => dragging,
      getDragWatch: () => dragWatch,
      getMoved: () => moved
    };
  }

  if (typeof window !== 'undefined') {
    window.LifeUiPetStage = { initStage, STATES, DRAG_IDLE_MS };
  }
})();
