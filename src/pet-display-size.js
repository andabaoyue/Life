/**
 * 立绘跨屏 / 跨端自适应显示尺寸计算（纯函数 UMD 模块，零 DOM / Electron 依赖）
 *
 * 设计原则：
 * 1. 把「素材母本分辨率（160×200）」与「终端显示尺寸」彻底解耦；
 * 2. 只依赖屏幕可用区域（screen.availWidth / availHeight）、devicePixelRatio 与本机体型档位，
 *    绝不跟随宿主窗口宽度变化（守住防“越拖越大”不变式）；
 * 3. 本机体型档位 STORAGE_KEY 只属当前终端外壳偏好，严禁混入未来跨端同步的人格/记忆/衣柜数据。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PetDisplaySize = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ASSET_W = 160;
  const ASSET_H = 200;
  const ASSET_ASPECT = ASSET_H / ASSET_W; // 1.25

  // 仅本机外壳显示偏好，永不跨端同步
  const STORAGE_KEY = 'life.device.petSizePreset';
  const PRESET_ORDER = ['auto', 'mini', 'compact', 'medium', 'native', 'large'];

  function clamp(min, val, max) {
    if (min > max) return min;
    return Math.min(max, Math.max(min, val));
  }

  function roundTo8(val) {
    return Math.round(val / 8) * 8;
  }

  function normalizePreset(preset) {
    return PRESET_ORDER.includes(preset) ? preset : 'auto';
  }

  function nextPreset(preset) {
    const cur = normalizePreset(preset);
    const idx = PRESET_ORDER.indexOf(cur);
    return PRESET_ORDER[(idx + 1) % PRESET_ORDER.length];
  }

  /**
   * 按屏幕可用区短边与方向分类终端形态（供 PC / macOS / 平板 / 手机壳层复用）
   */
  function classifyViewport(availW, availH) {
    const w = Number.isFinite(availW) && availW > 0 ? availW : 1536;
    const h = Number.isFinite(availH) && availH > 0 ? availH : 824;
    const shortSide = Math.min(w, h);
    if (shortSide <= 500) return 'phone';
    if (shortSide < 720 || (w < h && shortSide <= 900)) return 'tablet';
    return 'desktop';
  }

  /**
   * 仅当物理缩放比严格为 >=1x 整数倍（1x / 2x / 3x ...）时开启 pixelated 最近邻渲染；
   * 小于 1x 缩小显示或非整数缩放一律走平滑缩图，避免丢行锯齿与泪痣断裂。
   */
  function shouldUsePixelated(cssWidth, dpr = 1, assetW = ASSET_W) {
    if (!Number.isFinite(cssWidth) || cssWidth <= 0) return false;
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const safeAssetW = Number.isFinite(assetW) && assetW > 0 ? assetW : ASSET_W;
    const physRatio = (cssWidth * safeDpr) / safeAssetW;
    return physRatio >= 0.99 && Math.abs(physRatio - Math.round(physRatio)) <= 0.02;
  }

  /**
   * 跨 DPI 物理整像素吸附，消除亚像素位移造成的抖动与边缘闪烁
   */
  function snapPhysicalPx(val, dpr = 1) {
    const v = Number.isFinite(val) ? val : 0;
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const snapped = Math.round(v * safeDpr) / safeDpr;
    return snapped === 0 ? 0 : snapped;
  }

  /**
   * 计算跨屏 / 跨端立绘显示尺寸与渲染模式
   */
  function computePetDisplaySize(opts = {}) {
    const availW = Number.isFinite(opts.availWidth) && opts.availWidth > 0 ? opts.availWidth : 1536;
    const availH = Number.isFinite(opts.availHeight) && opts.availHeight > 0 ? opts.availHeight : 824;
    const dpr = Number.isFinite(opts.dpr) && opts.dpr > 0 ? opts.dpr : 1;
    const deviceClass = (opts.deviceClass === 'phone' || opts.deviceClass === 'tablet' || opts.deviceClass === 'desktop')
      ? opts.deviceClass
      : classifyViewport(availW, availH);
    const preset = normalizePreset(opts.preset);
    const shortSide = Math.min(availW, availH);

    // 设备级安全上限（防止小屏设备哪怕切到大号也撑爆窗口）
    let maxSafeWidth;
    if (deviceClass === 'phone') {
      maxSafeWidth = Math.max(56, Math.min(80, Math.floor(shortSide * 0.24)));
    } else if (deviceClass === 'tablet') {
      maxSafeWidth = Math.max(64, Math.min(128, Math.floor(shortSide * 0.20)));
    } else {
      maxSafeWidth = Math.max(
        64,
        Math.min(ASSET_W, Math.floor(availW * 0.30), Math.floor((availH * 0.30) / ASSET_ASPECT))
      );
    }

    let rawWidth;
    if (preset === 'auto') {
      if (deviceClass === 'phone') {
        rawWidth = roundTo8(clamp(56, shortSide * 0.18, 80));
      } else if (deviceClass === 'tablet') {
        rawWidth = roundTo8(clamp(80, shortSide * 0.125, 112));
      } else {
        rawWidth = roundTo8(clamp(96, (availH * 0.135) / ASSET_ASPECT, 128));
      }
    } else if (preset === 'mini') {
      rawWidth = 80;
    } else if (preset === 'compact') {
      rawWidth = 96;
    } else if (preset === 'medium') {
      rawWidth = 112;
    } else if (preset === 'native') {
      rawWidth = ASSET_W / dpr;
    } else {
      // large
      rawWidth = ASSET_W;
    }

    const width = clamp(56, rawWidth, maxSafeWidth);
    const height = width * ASSET_ASPECT;
    const usePixelated = shouldUsePixelated(width, dpr, ASSET_W);

    return {
      width,
      height,
      preset,
      deviceClass,
      maxSafeWidth,
      dpr,
      usePixelated
    };
  }

  return {
    ASSET_W,
    ASSET_H,
    ASSET_ASPECT,
    STORAGE_KEY,
    PRESET_ORDER,
    clamp,
    roundTo8,
    normalizePreset,
    nextPreset,
    classifyViewport,
    shouldUsePixelated,
    snapPhysicalPx,
    computePetDisplaySize
  };
});
