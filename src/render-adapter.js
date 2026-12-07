/**
 * 自然动画系统 V1 —— 渲染适配器 (Rendering Adapter)
 *
 * 架构目标：
 * 1. 严格作为 FrameData 的单向消费者，负责将结构化姿态参数渲染到底层目标（DOM / CSS / Pixi / Canvas / Live2D 等）；
 * 2. 绝对不反向决定动画状态、行为优先级或触发条件（单一职责）；
 * 3. 具备异常隔离能力：渲染层抛错不得影响 Controller 的状态机运转；
 * 4. 提供统一语义接口：render(frameData)、reset()、refreshLayers()、destroy()。
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    const exports = factory();
    root.AnimationRenderer = exports.AnimationRenderer;
    root.NullAnimationRenderer = exports.NullAnimationRenderer;
    root.DomAnimationRenderer = exports.DomAnimationRenderer;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * 渲染适配器基类接口
   */
  class AnimationRenderer {
    init(options) {}
    render(frameData) {}
    reset() {}
    refreshLayers() {}
    destroy() {}
  }

  /**
   * 无头渲染器（用于 Node.js 单元测试和无界面环境）
   */
  class NullAnimationRenderer extends AnimationRenderer {
    constructor() {
      super();
      this.frameCount = 0;
      this.lastFrame = null;
      this.destroyed = false;
      this.throwOnRender = false;
    }

    render(frameData) {
      if (this.destroyed) return;
      if (this.throwOnRender) throw new Error('Simulated renderer error');
      this.frameCount++;
      this.lastFrame = frameData;
    }

    reset() {
      this.lastFrame = null;
    }

    refreshLayers() {}

    destroy() {
      this.destroyed = true;
      this.reset();
    }
  }

  /**
   * DOM / CSS Transform 渲染器
   *
   * 负责将 AnimationController 输出的纯数据 FrameData 映射至 Electron DOM 结构：
   * - #figure: 负责整体姿态、身体微动、Poke 重心倾角、行走起伏
   * - #layers: 分层立绘容器
   *   - .layer[data-slot="hair"]: 头部发丝以头顶为锚点独立微摆
   *   - .layer[data-slot="hairAccessory"]: 发饰跟随微摆
   *   - .layer[data-slot="dress" / "outerwear" / "bottom"]: 服装下摆微摆
   *   - .layer[data-slot="base"]: 身体素体层
   * - #sprite: 单图降级兜底时的复合微动
   * - #shadow: 随身体起伏微弱变化的投影
   */
  class DomAnimationRenderer extends AnimationRenderer {
    constructor(opts = {}) {
      super();
      this.pet = opts.petElement || (typeof document !== 'undefined' ? document.getElementById('pet') : null);
      this.figure = opts.figureElement || (typeof document !== 'undefined' ? document.getElementById('figure') : null);
      this.layers = opts.layersElement || (typeof document !== 'undefined' ? document.getElementById('layers') : null);
      this.sprite = opts.spriteElement || (typeof document !== 'undefined' ? document.getElementById('sprite') : null);
      this.shadow = opts.shadowElement || (typeof document !== 'undefined' ? document.getElementById('shadow') : null);

      this.cachedSlots = new Map();
      this.pixelSnap = !!opts.pixelSnap;
      this.getDpr = typeof opts.getDpr === 'function'
        ? opts.getDpr
        : () => (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1);
      this.eyeFrameMap = (opts.eyeFrameMap && typeof opts.eyeFrameMap === 'object') ? { ...opts.eyeFrameMap } : null;
      this.expressionFrameMap = (opts.expressionFrameMap && typeof opts.expressionFrameMap === 'object') ? { ...opts.expressionFrameMap } : null;
      this.actionFrameMap = (opts.actionFrameMap && typeof opts.actionFrameMap === 'object') ? { ...opts.actionFrameMap } : null;
      this.fxFrameMap = (opts.fxFrameMap && typeof opts.fxFrameMap === 'object') ? { ...opts.fxFrameMap } : null;
      this.posePropMap = (opts.posePropMap && typeof opts.posePropMap === 'object') ? { ...opts.posePropMap } : null;
      this._createElement = typeof opts.createElement === 'function' ? opts.createElement : null;
      this._lastEyeState = null;
      this._lastBaseSrc = null;
      this._lastFxSrc = null;
      this._fxEl = null;
      this._posePropBackEl = null;
      this._posePropFrontEl = null;
      this._lastPoseBackSrc = null;
      this._lastPoseFrontSrc = null;
      this._activePoseState = null;
      this._modifiedLayerEls = new Set();
      this._preloadedEyeImages = [];
      this.destroyed = false;

      this._preloadEyeFrames();
      this.refreshLayers();
    }

    /**
     * 预加载 L2 眨眼、情绪表情、动作差分、z=70 FX 帧与姿态道具层并保留强引用，避免首次切换加载闪烁
     */
    _preloadEyeFrames() {
      if ((!this.eyeFrameMap && !this.expressionFrameMap && !this.actionFrameMap && !this.fxFrameMap && !this.posePropMap) || typeof Image === 'undefined') return;
      const fxUrls = this.fxFrameMap
        ? Object.values(this.fxFrameMap).reduce((acc, v) => acc.concat(Array.isArray(v) ? v : [v]), [])
        : [];
      const poseUrls = this.posePropMap
        ? Object.values(this.posePropMap).reduce((acc, cfg) => {
          if (!cfg || typeof cfg !== 'object') return acc;
          if (typeof cfg.back === 'string') acc.push(cfg.back);
          if (Array.isArray(cfg.front)) acc.push(...cfg.front);
          else if (typeof cfg.front === 'string') acc.push(cfg.front);
          return acc;
        }, [])
        : [];
      const rawUrls = [
        ...(this.eyeFrameMap ? Object.values(this.eyeFrameMap) : []),
        ...(this.expressionFrameMap ? Object.values(this.expressionFrameMap) : []),
        ...(this.actionFrameMap ? Object.values(this.actionFrameMap) : []),
        ...fxUrls,
        ...poseUrls
      ];
      const urls = [...new Set(rawUrls.filter(u => typeof u === 'string' && u.length > 0))];
      for (const url of urls) {
        const im = new Image();
        im.src = url;
        this._preloadedEyeImages.push(im);
      }
    }

    /**
     * 刷新分层缓存（在衣柜图层切换或重新加载后调用）
     */
    refreshLayers() {
      this._lastEyeState = null;
      this._lastBaseSrc = null;
      this._lastFxSrc = null;
      this._hideFxLayer();
      this._clearPoseProps();
      if (!this.layers || typeof this.layers.querySelectorAll !== 'function') return;
      this.cachedSlots.clear();
      const imgs = this.layers.querySelectorAll('img.layer');
      imgs.forEach((img) => {
        const slot = img.dataset.slot || 'unknown';
        if (slot === 'fx' || slot === 'posePropBack' || slot === 'posePropFront') return;
        if (!this.cachedSlots.has(slot)) {
          this.cachedSlots.set(slot, []);
        }
        this.cachedSlots.get(slot).push(img);
      });
    }

    /**
     * 仲裁当前帧应显示的 base 图层路径（P2-① 8 级仲裁，未传 actionFrameMap 时保持原逻辑）：
     * DRAG > SLEEP > WAKE > POKE/eye_wide > YAWN > LOOK_AROUND > 瞬时眨眼/半睁闭眼 > 常态对话情绪 > 默认睁眼
     */
    _resolveBaseFrameSrc(frameData) {
      const eyeMap = this.eyeFrameMap || {};
      const exprMap = this.expressionFrameMap;
      const actionMap = this.actionFrameMap;
      const state = frameData.state;
      const progress = Number.isFinite(frameData.progress) ? frameData.progress : 0;
      const dialogueState = frameData.dialogueState || 'idle';
      const eyes = frameData.eyes || {};
      const eyeState = eyes.state || 'eye_open';
      const isBlinking = !!eyes.isBlinking;
      const defaultOpen = eyeMap.eye_open || (exprMap && exprMap.idle) || null;

      // 1. DRAG 最高优先（悬空拎起慌张脸）
      if (state === 'drag' && actionMap && actionMap.dragged) {
        return actionMap.dragged;
      }

      // 2. SLEEP（优先专用安睡脸，缺省回退 eye_close）
      if (state === 'sleep') {
        return (actionMap && actionMap.sleep) || eyeMap.eye_close || defaultOpen;
      }

      // 3. WAKE（前半程半睁眼，后半程揉眼打哈欠过渡）
      if (state === 'wake' && actionMap) {
        if (progress < 0.5) {
          return eyeMap.eye_half || defaultOpen;
        }
        return actionMap.yawn || defaultOpen;
      }

      // 4. POKE / 受戳睁大眼（P2-① 启用 2 拍切换：前 35% >_< 紧闭瞬间，后 65% 受惊睁大眼）
      if (state === 'poke') {
        if (progress < 0.35 && actionMap && actionMap.poked_squint) {
          return actionMap.poked_squint;
        }
        return eyeMap.eye_wide || defaultOpen;
      }
      if (eyeState === 'eye_wide') {
        return eyeMap.eye_wide || defaultOpen;
      }

      // 5. YAWN 自主微动作
      if (state === 'yawn' && actionMap) {
        if (progress >= 0.18 && progress <= 0.82 && actionMap.yawn) {
          return actionMap.yawn;
        }
        if (progress > 0 && progress < 1) {
          return eyeMap.eye_half || defaultOpen;
        }
      }

      // 6. LOOK_AROUND 自主左右张望
      if (state === 'look_around' && actionMap) {
        if (progress < 0.25) {
          return actionMap.look_left || defaultOpen;
        }
        if (progress < 0.5) {
          return defaultOpen;
        }
        if (progress < 0.75) {
          return actionMap.look_right || defaultOpen;
        }
        return defaultOpen;
      }

      // 7. 瞬时眨眼或显式半睁/闭眼（兼容无 actionMap 时的 WAKE 与未传 isBlinking 的既有调用）
      if (isBlinking || eyeState === 'eye_close' || eyeState === 'eye_half') {
        if (isBlinking && dialogueState === 'happy' && exprMap && exprMap.happy) {
          // 开心弯眼笑期间跳过普通眨眼帧，防止弯眼↔闭眼抽搐
          return exprMap.happy;
        }
        if (isBlinking && dialogueState === 'sleepy') {
          if (eyeState === 'eye_close') {
            return eyeMap.eye_close || defaultOpen;
          }
          return (exprMap && exprMap.sleepy) || eyeMap.eye_half || defaultOpen;
        }
        if (eyeState === 'eye_close' || eyeState === 'eye_half') {
          return eyeMap[eyeState] || defaultOpen;
        }
      }

      // 8. 常态对话情绪
      if (exprMap && dialogueState && exprMap[dialogueState]) {
        return exprMap[dialogueState];
      }
      return defaultOpen;
    }

    /**
     * 解析当前帧应展示的 z=70 FX 叠加帧路径（无 FX 时返回 null）
     */
    _resolveFxFrameSrc(frameData) {
      const fxMap = this.fxFrameMap;
      if (!fxMap || !frameData) return null;
      const state = frameData.state;
      const time = Number.isFinite(frameData.time) ? frameData.time : 0;
      const progress = Number.isFinite(frameData.progress) ? frameData.progress : 0;

      if (state === 'sleep' && Array.isArray(fxMap.sleep) && fxMap.sleep.length > 0) {
        const idx = Math.floor(Math.max(0, time) / 600) % fxMap.sleep.length;
        return fxMap.sleep[idx] || null;
      }
      if (state === 'poke' && Array.isArray(fxMap.poke) && fxMap.poke.length > 0) {
        if (progress >= 0.6) return null;
        const idx = Math.min(fxMap.poke.length - 1, Math.floor((Math.max(0, progress) / 0.6) * fxMap.poke.length));
        return fxMap.poke[idx] || null;
      }
      if (state === 'drag' && Array.isArray(fxMap.drag) && fxMap.drag.length > 0) {
        const idx = Math.floor(Math.max(0, time) / 280) % fxMap.drag.length;
        return fxMap.drag[idx] || null;
      }
      return null;
    }

    _createOverlayLayerElement(classes, slot, zIndex) {
      const creator = this._createElement
        || (this.layers && this.layers.ownerDocument && typeof this.layers.ownerDocument.createElement === 'function'
          ? (tag) => this.layers.ownerDocument.createElement(tag)
          : (typeof document !== 'undefined' && typeof document.createElement === 'function'
            ? (tag) => document.createElement(tag)
            : null));
      if (!creator) return null;
      const el = creator('img');
      if (!el) return null;
      el.className = classes.join(' ');
      if (el.classList && typeof el.classList.add === 'function') {
        el.classList.add(...classes);
      }
      el.draggable = false;
      el.alt = '';
      if (!el.dataset) el.dataset = {};
      el.dataset.slot = slot;
      if (el.style) {
        el.style.zIndex = String(zIndex);
        el.style.pointerEvents = 'none';
      }
      return el;
    }

    _detachOverlayLayerElement(el) {
      if (!el) return;
      if (el.style) {
        el.style.display = 'none';
        el.style.transform = '';
      }
      if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el);
      } else if (typeof el.remove === 'function') {
        el.remove();
      }
    }

    _ensureFxElement() {
      if (this._fxEl) return this._fxEl;
      const el = this._createOverlayLayerElement(['layer', 'fx'], 'fx', '70');
      if (!el) return null;
      this._fxEl = el;
      return el;
    }

    _hideFxLayer() {
      this._lastFxSrc = null;
      this._detachOverlayLayerElement(this._fxEl);
    }

    _renderFxLayer(frameData) {
      if (!this.fxFrameMap || !this.layers) return;
      const targetSrc = this._resolveFxFrameSrc(frameData);
      if (!targetSrc) {
        this._hideFxLayer();
        return;
      }
      const el = this._ensureFxElement();
      if (!el) return;
      if (el.parentNode !== this.layers && typeof this.layers.appendChild === 'function') {
        this.layers.appendChild(el);
      }
      if (el.style) {
        el.style.zIndex = '70';
        el.style.pointerEvents = 'none';
        el.style.display = '';
      }
      if (targetSrc !== this._lastFxSrc) {
        el.src = targetSrc;
        this._lastFxSrc = targetSrc;
      }
    }

    _restoreModifiedLayerStyles() {
      for (const el of this._modifiedLayerEls) {
        if (el && el.style) {
          el.style.display = '';
          el.style.clipPath = '';
          el.style.transform = '';
        }
      }
      this._modifiedLayerEls.clear();
    }

    _clearPoseProps() {
      this._restoreModifiedLayerStyles();
      if (this._fxEl && this._fxEl.style) {
        this._fxEl.style.transform = '';
      }
      this._detachOverlayLayerElement(this._posePropBackEl);
      this._detachOverlayLayerElement(this._posePropFrontEl);
      this._lastPoseBackSrc = null;
      this._lastPoseFrontSrc = null;
      this._activePoseState = null;
    }

    _mountPosePropElement(kind, targetSrc) {
      const isBack = kind === 'back';
      const elKey = isBack ? '_posePropBackEl' : '_posePropFrontEl';
      const lastKey = isBack ? '_lastPoseBackSrc' : '_lastPoseFrontSrc';
      if (!targetSrc) {
        this._detachOverlayLayerElement(this[elKey]);
        this[lastKey] = null;
        return;
      }
      let el = this[elKey];
      if (!el) {
        el = this._createOverlayLayerElement(
          isBack ? ['layer', 'pose-prop-back'] : ['layer', 'pose-prop-front'],
          isBack ? 'posePropBack' : 'posePropFront',
          isBack ? '0' : '46'
        );
        if (!el) return;
        this[elKey] = el;
      }
      if (el.parentNode !== this.layers && typeof this.layers.appendChild === 'function') {
        this.layers.appendChild(el);
      }
      if (el.style) {
        el.style.zIndex = isBack ? '0' : '46';
        el.style.pointerEvents = 'none';
        el.style.display = '';
      }
      if (targetSrc !== this[lastKey]) {
        el.src = targetSrc;
        this[lastKey] = targetSrc;
      }
    }

    _renderPoseProps(frameData) {
      if (!this.posePropMap || !this.layers) return;
      const state = frameData && frameData.state;
      const cfg = state && Object.prototype.hasOwnProperty.call(this.posePropMap, state)
        ? this.posePropMap[state]
        : null;
      if (!cfg || typeof cfg !== 'object') {
        if (this._activePoseState !== null || this._modifiedLayerEls.size > 0 || this._lastPoseBackSrc !== null || this._lastPoseFrontSrc !== null) {
          this._clearPoseProps();
        }
        return;
      }

      if (this._activePoseState && this._activePoseState !== state) {
        this._restoreModifiedLayerStyles();
      }
      this._activePoseState = state;

      const dropPct = Number.isFinite(cfg.dropPct) ? cfg.dropPct : 0;
      const dropTransform = dropPct !== 0 ? `translateY(${dropPct}%)` : '';
      const hideSet = new Set(Array.isArray(cfg.hideSlots) ? cfg.hideSlots : []);
      const clipBase = Number.isFinite(cfg.clipBaseBottomPct) && cfg.clipBaseBottomPct > 0
        ? `inset(0 0 ${cfg.clipBaseBottomPct}% 0)`
        : '';
      const clipUpper = Number.isFinite(cfg.clipUpperClothesBottomPct) && cfg.clipUpperClothesBottomPct > 0
        ? `inset(0 0 ${cfg.clipUpperClothesBottomPct}% 0)`
        : '';

      for (const [slot, els] of this.cachedSlots.entries()) {
        if (slot === 'fx' || slot === 'posePropBack' || slot === 'posePropFront') continue;
        const hidden = hideSet.has(slot);
        for (let i = 0; i < els.length; i++) {
          const el = els[i];
          if (!el || !el.style) continue;
          this._modifiedLayerEls.add(el);
          if (hidden) {
            el.style.display = 'none';
            el.style.clipPath = '';
            el.style.transform = '';
          } else {
            el.style.display = '';
            if (slot === 'base') {
              el.style.clipPath = clipBase;
            } else if (slot === 'top' || slot === 'dress' || slot === 'outerwear') {
              el.style.clipPath = clipUpper;
            } else {
              el.style.clipPath = '';
            }
            el.style.transform = dropTransform;
          }
        }
      }

      if (this._fxEl && this._fxEl.parentNode === this.layers && this._fxEl.style) {
        this._fxEl.style.transform = dropTransform;
      }

      const backSrc = typeof cfg.back === 'string' && cfg.back.length > 0 ? cfg.back : null;
      let frontSrc = null;
      if (Array.isArray(cfg.front) && cfg.front.length > 0) {
        const cycleMs = Number.isFinite(cfg.cycleMs) && cfg.cycleMs > 0 ? cfg.cycleMs : 1600;
        const stepMs = cycleMs / cfg.front.length;
        const time = Number.isFinite(frameData.time) ? frameData.time : 0;
        const idx = Math.floor(Math.max(0, time) / stepMs) % cfg.front.length;
        frontSrc = cfg.front[idx] || null;
      } else if (typeof cfg.front === 'string' && cfg.front.length > 0) {
        frontSrc = cfg.front;
      }

      this._mountPosePropElement('back', backSrc);
      this._mountPosePropElement('front', frontSrc);
    }

    /**
     * 渲染一帧纯数据 FrameData
     */
    render(frameData) {
      if (this.destroyed || !frameData) return;

      try {
        const { body, hair, clothes, eyes, shadow, state } = frameData;
        const dialogueState = frameData.dialogueState || 'idle';

        // 1. 身体与躯干姿态渲染（#figure）
        if (this.figure && body) {
          const sx = Number.isFinite(body.scaleX) ? body.scaleX : 1;
          const sy = Number.isFinite(body.scaleY) ? body.scaleY : 1;
          const tx = Number.isFinite(body.translateX) ? body.translateX : 0;
          const ty = Number.isFinite(body.translateY) ? body.translateY : 0;
          const rot = Number.isFinite(body.rotate) ? body.rotate : 0;

          if (this.pixelSnap) {
            // 像素模式：按实时 dpr 吸附到物理整像素位移，禁用小数 scale 与亚像素微角 rotate，防止锯齿抖动与镜像错位
            const rawDpr = this.getDpr();
            const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
            const qx = Math.round(tx * dpr) / dpr;
            const qy = Math.round(ty * dpr) / dpr;
            this.figure.style.transform = `translate(${qx === 0 ? 0 : qx}px, ${qy === 0 ? 0 : qy}px)`;
          } else {
            this.figure.style.transform = `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) rotate(${rot.toFixed(2)}deg) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
          }

          if (this.figure.dataset.animState !== state) {
            this.figure.dataset.animState = state;
          }
        }

        // 2. 眼睛与情绪表达层（记录属性并切换 L2 眨眼/情绪差分帧）
        if (this.figure) {
          if (this.figure.dataset.dialogueState !== dialogueState) {
            this.figure.dataset.dialogueState = dialogueState;
          }
          if (eyes) {
            const eyeState = eyes.state || 'eye_open';
            if (this.figure.dataset.eyeState !== eyeState) {
              this.figure.dataset.eyeState = eyeState;
            }
            if (this.pet && this.pet.style && typeof this.pet.style.setProperty === 'function' && Number.isFinite(eyes.openness)) {
              this.pet.style.setProperty('--eye-openness', eyes.openness.toFixed(3));
            }
          }
          if (this.eyeFrameMap || this.expressionFrameMap || this.actionFrameMap) {
            const baseImgs = this.cachedSlots.get('base');
            const targetSrc = this._resolveBaseFrameSrc(frameData);
            if (targetSrc && targetSrc !== this._lastBaseSrc && baseImgs && baseImgs[0]) {
              baseImgs[0].src = targetSrc;
              this._lastBaseSrc = targetSrc;
              this._lastEyeState = (eyes && eyes.state) || 'eye_open';
            }
          }
        }

        // 2b. z=70 独立像素特效层（SLEEP Zzz / POKE 星花 / DRAG 慌张汗珠）
        if (this.fxFrameMap) {
          this._renderFxLayer(frameData);
        }

        // 2c. P2-② 通用姿态道具层（SLEEP 星月被窝 / SIT 云朵抱枕与膝毯：z=0 背衬 + z=46 前景 + 下沉与裁剪）
        if (this.posePropMap) {
          this._renderPoseProps(frameData);
        }

        // 3. 分层服装与头发独立摆动（非 pixelSnap 模式下，且未处于 poseProp 覆盖态）
        const isLayered = this.figure && this.figure.classList && this.figure.classList.contains('layered');
        if (!this.pixelSnap && !this._activePoseState && isLayered && this.layers) {
          // 3.1 头发与发饰层（以头顶为锚点微摆）
          if (hair && Number.isFinite(hair.rotate)) {
            const hairElements = [
              ...(this.cachedSlots.get('hair') || []),
              ...(this.cachedSlots.get('hairAccessory') || [])
            ];
            for (let i = 0; i < hairElements.length; i++) {
              const el = hairElements[i];
              el.style.transformOrigin = hair.origin || '50% 18%';
              el.style.transform = `rotate(${hair.rotate.toFixed(2)}deg)`;
            }
          }

          // 3.2 裙装、外套与衣物下摆微摆（以腰部为锚点）
          if (clothes && Number.isFinite(clothes.rotate)) {
            const clothesElements = [
              ...(this.cachedSlots.get('dress') || []),
              ...(this.cachedSlots.get('outerwear') || []),
              ...(this.cachedSlots.get('top') || []),
              ...(this.cachedSlots.get('bottom') || [])
            ];
            const cSy = Number.isFinite(clothes.scaleY) ? clothes.scaleY : 1;
            for (let i = 0; i < clothesElements.length; i++) {
              const el = clothesElements[i];
              el.style.transformOrigin = clothes.origin || '50% 45%';
              el.style.transform = `rotate(${clothes.rotate.toFixed(2)}deg) scaleY(${cSy.toFixed(4)})`;
            }
          }
        }

        // 4. 单张兜底立绘（Fallback Sprite）
        if (!this.pixelSnap && !isLayered && this.sprite && hair) {
          const hRot = Number.isFinite(hair.rotate) ? hair.rotate * 0.3 : 0;
          this.sprite.style.transform = `rotate(${hRot.toFixed(2)}deg)`;
        }

        // 5. 投影缩放响应
        if (this.shadow && shadow) {
          const sSx = Number.isFinite(shadow.scaleX) ? shadow.scaleX : 1;
          const sOp = Number.isFinite(shadow.opacity) ? shadow.opacity : 0.5;
          this.shadow.style.transform = `translateX(-50%) scaleX(${sSx.toFixed(3)})`;
          this.shadow.style.opacity = sOp.toFixed(3);
        }
      } catch (err) {
        // 渲染异常捕获，确保 Controller 绝不因 DOM 操作故障中断
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[DomAnimationRenderer] Render error caught:', err);
        }
      }
    }

    /**
     * 重置所有内联变换与状态标注
     */
    reset() {
      this._lastEyeState = null;
      this._lastBaseSrc = null;
      this._lastFxSrc = null;
      try {
        this._hideFxLayer();
        this._clearPoseProps();
        if (this.figure && this.figure.style) {
          this.figure.style.transform = '';
          delete this.figure.dataset.animState;
          delete this.figure.dataset.eyeState;
          delete this.figure.dataset.dialogueState;
        }
        if (this.sprite && this.sprite.style) {
          this.sprite.style.transform = '';
        }
        if (this.shadow && this.shadow.style) {
          this.shadow.style.transform = '';
          this.shadow.style.opacity = '';
        }
        if (this.layers && typeof this.layers.querySelectorAll === 'function') {
          const imgs = this.layers.querySelectorAll('img.layer');
          imgs.forEach((img) => {
            img.style.transform = '';
            img.style.clipPath = '';
            img.style.display = '';
          });
        }
      } catch (err) {
        // 忽略重置错误
      }
    }

    /**
     * 销毁并重置相关 DOM 内联样式
     */
    destroy() {
      this.destroyed = true;
      this.reset();
      this._fxEl = null;
      this._posePropBackEl = null;
      this._posePropFrontEl = null;
      this._modifiedLayerEls.clear();
      this.cachedSlots.clear();
      this._preloadedEyeImages = [];
    }
  }

  return {
    AnimationRenderer,
    NullAnimationRenderer,
    DomAnimationRenderer
  };
});
