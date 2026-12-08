/**
 * 立绘跨屏 / 跨端自适应显示尺寸测试
 *
 * 覆盖：
 * 1. 设备形态分类（phone / tablet / desktop）与安全上限拦截
 * 2. 主流桌面与移动屏幕在 auto 档下的精准输出（含 1080p@125% = 96x120）
 * 3. native 档跨 DPI（1x / 1.25x / 1.5x / 2x）物理 1:1 点对点守恒
 * 4. shouldUsePixelated 物理整数倍清晰度判定（缩小自动关闭 pixelated）
 * 5. snapPhysicalPx 跨 DPI 物理整像素吸附
 * 6. 本机存储键隔离与档位循环契约
 */
const assert = require('assert');
const P = require('../src/pet-display-size');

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

check('常量与仅本机存储键契约（160x200 母本、4:5 比例、6 档循环、device 命名空间）', () => {
  assert.strictEqual(P.ASSET_W, 160);
  assert.strictEqual(P.ASSET_H, 200);
  assert.strictEqual(P.ASSET_ASPECT, 1.25);
  assert.strictEqual(P.STORAGE_KEY, 'life.device.petSizePreset');
  assert.deepStrictEqual(P.PRESET_ORDER, ['auto', 'mini', 'compact', 'medium', 'native', 'large']);
});

check('classifyViewport 正确识别 phone / tablet / desktop', () => {
  assert.strictEqual(P.classifyViewport(375, 812), 'phone');
  assert.strictEqual(P.classifyViewport(412, 915), 'phone');
  assert.strictEqual(P.classifyViewport(600, 960), 'tablet');
  assert.strictEqual(P.classifyViewport(768, 1024), 'tablet');
  assert.strictEqual(P.classifyViewport(1280, 720), 'desktop');
  assert.strictEqual(P.classifyViewport(1536, 824), 'desktop');
  assert.strictEqual(P.classifyViewport(1920, 1040), 'desktop');
  assert.strictEqual(P.classifyViewport(2560, 1400), 'desktop');
});

check('1080p@125%（1536x824, dpr=1.25）auto 档精准命中 96x120 且关闭 pixelated（走平滑缩图）', () => {
  const r = P.computePetDisplaySize({ availWidth: 1536, availHeight: 824, dpr: 1.25, preset: 'auto' });
  assert.strictEqual(r.deviceClass, 'desktop');
  assert.strictEqual(r.width, 96);
  assert.strictEqual(r.height, 120);
  assert.strictEqual(r.usePixelated, false);
});

check('1080p@100%（1920x1040, dpr=1）auto 档命中 112x140 且关闭 pixelated', () => {
  const r = P.computePetDisplaySize({ availWidth: 1920, availHeight: 1040, dpr: 1, preset: 'auto' });
  assert.strictEqual(r.width, 112);
  assert.strictEqual(r.height, 140);
  assert.strictEqual(r.usePixelated, false);
});

check('1440p@100%（2560x1400, dpr=1）auto 档命中 128x160 且关闭 pixelated', () => {
  const r = P.computePetDisplaySize({ availWidth: 2560, availHeight: 1400, dpr: 1, preset: 'auto' });
  assert.strictEqual(r.width, 128);
  assert.strictEqual(r.height, 160);
  assert.strictEqual(r.usePixelated, false);
});

check('平板（768x1024, dpr=2）auto 档命中 96x120', () => {
  const r = P.computePetDisplaySize({ availWidth: 768, availHeight: 1024, dpr: 2, preset: 'auto' });
  assert.strictEqual(r.deviceClass, 'tablet');
  assert.strictEqual(r.width, 96);
  assert.strictEqual(r.height, 120);
});

check('手机（375x812 / 412x915, dpr=3）auto 命中 64/72，且误选 large 也被安全上限拦截 <=80', () => {
  const p1 = P.computePetDisplaySize({ availWidth: 375, availHeight: 812, dpr: 3, preset: 'auto' });
  assert.strictEqual(p1.deviceClass, 'phone');
  assert.strictEqual(p1.width, 64);
  assert.strictEqual(p1.height, 80);

  const p2 = P.computePetDisplaySize({ availWidth: 412, availHeight: 915, dpr: 2.625, preset: 'auto' });
  assert.strictEqual(p2.width, 72);
  assert.strictEqual(p2.height, 90);

  const clamped = P.computePetDisplaySize({ availWidth: 375, availHeight: 812, dpr: 3, preset: 'large' });
  assert(clamped.width <= 80 && clamped.width === clamped.maxSafeWidth);
});

check('native 档在 100% / 125% / 150% / 200% 下物理宽恒为 160px 且开启 pixelated', () => {
  for (const dpr of [1, 1.25, 1.5, 2]) {
    const r = P.computePetDisplaySize({ availWidth: 1920, availHeight: 1040, dpr, preset: 'native' });
    assert(Math.abs(r.width * dpr - 160) < 0.01, `dpr=${dpr} physW=${r.width * dpr}`);
    assert.strictEqual(r.usePixelated, true, `dpr=${dpr} should enable pixelated`);
  }
});

check('固定档位 mini/compact/medium/large 及未知档位安全回退 auto', () => {
  assert.strictEqual(P.computePetDisplaySize({ availWidth: 1536, availHeight: 824, dpr: 1.25, preset: 'mini' }).width, 80);
  assert.strictEqual(P.computePetDisplaySize({ availWidth: 1536, availHeight: 824, dpr: 1.25, preset: 'compact' }).width, 96);
  assert.strictEqual(P.computePetDisplaySize({ availWidth: 1536, availHeight: 824, dpr: 1.25, preset: 'medium' }).width, 112);
  assert.strictEqual(P.computePetDisplaySize({ availWidth: 1536, availHeight: 824, dpr: 1.25, preset: 'large' }).width, 160);
  const fb = P.computePetDisplaySize({ availWidth: 1536, availHeight: 824, dpr: 1.25, preset: 'unknown_tier' });
  assert.strictEqual(fb.preset, 'auto');
  assert.strictEqual(fb.width, 96);
});

check('shouldUsePixelated 严格只在物理 >=1x 整数倍时开启', () => {
  assert.strictEqual(P.shouldUsePixelated(160, 1, 160), true);
  assert.strictEqual(P.shouldUsePixelated(160, 2, 160), true);
  assert.strictEqual(P.shouldUsePixelated(128, 1.25, 160), true);
  assert.strictEqual(P.shouldUsePixelated(80, 2, 160), true);
  assert.strictEqual(P.shouldUsePixelated(96, 1.25, 160), false);  // 0.75x 缩小
  assert.strictEqual(P.shouldUsePixelated(160, 1.5, 160), false); // 1.5x 非整数放大
  assert.strictEqual(P.shouldUsePixelated(80, 1, 160), false);    // 0.5x 缩小
});

check('snapPhysicalPx 在各 dpr 下精确吸附物理整像素且无 -0', () => {
  for (const dpr of [1, 1.25, 1.5, 2]) {
    for (const v of [0, -0.1, 0.6, -3.4, 2.51]) {
      const snapped = P.snapPhysicalPx(v, dpr);
      assert(Math.abs(snapped * dpr - Math.round(snapped * dpr)) < 1e-9, `dpr=${dpr} v=${v} snapped=${snapped}`);
      assert(!Object.is(snapped, -0));
    }
  }
  assert.strictEqual(P.snapPhysicalPx(0.6, 1.25), 0.8);
  assert.strictEqual(P.snapPhysicalPx(-3.4, 1.25), -3.2);
});

check('nextPreset 顺次循环 6 档并正确回卷到 auto', () => {
  let cur = 'auto';
  const visited = [cur];
  for (let i = 0; i < P.PRESET_ORDER.length; i++) {
    cur = P.nextPreset(cur);
    visited.push(cur);
  }
  assert.deepStrictEqual(visited, ['auto', 'mini', 'compact', 'medium', 'native', 'large', 'auto']);
});

check('stepPreset 在 1080p@125% 下严格单调放大/缩小且到顶/到底停住不回卷', () => {
  const env = { availWidth: 1536, availHeight: 824, dpr: 1.25 };
  assert.deepStrictEqual(P.WHEEL_PRESETS, ['mini', 'compact', 'medium', 'native', 'large']);
  let cur = 'auto'; // 96px
  const up = [];
  for (let i = 0; i < 6; i++) {
    cur = P.stepPreset(cur, 1, env);
    up.push(cur);
  }
  assert.deepStrictEqual(up, ['medium', 'native', 'large', 'large', 'large', 'large']);
  const down = [];
  for (let i = 0; i < 6; i++) {
    cur = P.stepPreset(cur, -1, env);
    down.push(cur);
  }
  assert.deepStrictEqual(down, ['native', 'medium', 'compact', 'mini', 'mini', 'mini']);
});

check('stepPreset 跨 DPI（1x / 1.5x / 2x）自动跳过同宽重复档并保持宽度严格单调', () => {
  for (const dpr of [1, 1.5, 2]) {
    const env = { availWidth: 1920, availHeight: 1040, dpr };
    let cur = 'mini';
    for (let i = 0; i < 6; i++) {
      const next = P.stepPreset(cur, 1, env);
      if (next === cur) break;
      const wCur = P.computePetDisplaySize({ ...env, preset: cur }).width;
      const wNext = P.computePetDisplaySize({ ...env, preset: next }).width;
      assert(wNext > wCur + 0.5, `dpr=${dpr} up ${cur}(${wCur}) -> ${next}(${wNext})`);
      cur = next;
    }
    for (let i = 0; i < 6; i++) {
      const prev = P.stepPreset(cur, -1, env);
      if (prev === cur) break;
      const wCur = P.computePetDisplaySize({ ...env, preset: cur }).width;
      const wPrev = P.computePetDisplaySize({ ...env, preset: prev }).width;
      assert(wPrev < wCur - 0.5, `dpr=${dpr} down ${cur}(${wCur}) -> ${prev}(${wPrev})`);
      cur = prev;
    }
  }
});

check('stepPreset 零/非法方向保持原档，且小屏受 maxSafeWidth 保护不越界', () => {
  const env = { availWidth: 1536, availHeight: 824, dpr: 1.25 };
  assert.strictEqual(P.stepPreset('compact', 0, env), 'compact');
  assert.strictEqual(P.stepPreset('unknown_tier', NaN, env), 'auto');
  const phoneEnv = { availWidth: 375, availHeight: 812, dpr: 3 };
  const up = P.stepPreset('auto', 1, phoneEnv);
  const down = P.stepPreset('auto', -1, phoneEnv);
  const mUp = P.computePetDisplaySize({ ...phoneEnv, preset: up });
  const mDown = P.computePetDisplaySize({ ...phoneEnv, preset: down });
  assert(mUp.width > 64 && mUp.width <= mUp.maxSafeWidth);
  assert(mDown.width < 64 && mDown.width >= 56);
});

console.log('\n' + (failures ? failures + ' 项失败' : 'PetDisplaySize 测试全部通过'));
process.exit(failures ? 1 : 0);
