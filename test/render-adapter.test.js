/**
 * 自然动画系统 V1 —— 渲染适配器单元测试
 *
 * 测试覆盖：
 * 1. NullAnimationRenderer 帧计数与销毁
 * 2. DomAnimationRenderer DOM 映射（姿态、微摆、锚点、眼睛状态）
 * 3. 分层槽位缓存与独立锚点（hair 50% 18%, clothes 50% 45%）
 * 4. 异常隔离性（DOM 抛错不中断渲染链路）
 * 5. 销毁与样式重置
 */

const assert = require('assert');
const { NullAnimationRenderer, DomAnimationRenderer } = require('../src/render-adapter');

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

/* ---------- 1. NullAnimationRenderer ---------- */
(() => {
  const r = new NullAnimationRenderer();
  check('NullAnimationRenderer 初始状态', () => {
    assert.strictEqual(r.frameCount, 0);
    assert.strictEqual(r.lastFrame, null);
    assert.strictEqual(r.destroyed, false);
  });

  check('NullAnimationRenderer 记录渲染帧', () => {
    r.render({ state: 'idle', time: 100 });
    assert.strictEqual(r.frameCount, 1);
    assert.strictEqual(r.lastFrame.state, 'idle');
  });

  check('NullAnimationRenderer 销毁后停止接收帧', () => {
    r.destroy();
    assert.strictEqual(r.destroyed, true);
    r.render({ state: 'walk', time: 200 });
    assert.strictEqual(r.frameCount, 1);
  });
})();

/* ---------- 2. DomAnimationRenderer 模拟测试 ---------- */
function createMockElement(tag, id = '') {
  const classes = new Set();
  const dataset = {};
  const styleProps = new Map();
  const style = {
    setProperty: (k, v) => styleProps.set(k, v),
    getPropertyValue: (k) => styleProps.get(k) || '',
    removeProperty: (k) => styleProps.delete(k)
  };
  const children = [];

  const el = {
    id,
    tagName: tag.toUpperCase(),
    className: '',
    dataset,
    style,
    parentNode: null,
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      contains: (c) => classes.has(c)
    },
    appendChild: (child) => {
      if (child) child.parentNode = el;
      children.push(child);
      return child;
    },
    removeChild: (child) => {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    },
    remove: () => {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    querySelectorAll: (sel) => {
      // 简单模拟选择器
      if (sel === 'img.layer') {
        return children.filter(c => c.tagName === 'IMG' && (c.classList.contains('layer') || String(c.className).split(/\s+/).includes('layer')));
      }
      return [];
    }
  };
  return el;
}

(() => {
  const mockPet = createMockElement('div', 'pet');
  const mockFigure = createMockElement('div', 'figure');
  const mockLayers = createMockElement('div', 'layers');
  const mockSprite = createMockElement('img', 'sprite');
  const mockShadow = createMockElement('div', 'shadow');

  mockFigure.classList.add('layered');

  // 创建两个发型图层，两个衣服图层，一个底模图层
  const baseImg = createMockElement('img');
  baseImg.classList.add('layer', 'base');
  baseImg.dataset.slot = 'base';

  const hairImg = createMockElement('img');
  hairImg.classList.add('layer');
  hairImg.dataset.slot = 'hair';

  const dressImg = createMockElement('img');
  dressImg.classList.add('layer');
  dressImg.dataset.slot = 'dress';

  mockLayers.appendChild(baseImg);
  mockLayers.appendChild(hairImg);
  mockLayers.appendChild(dressImg);

  const renderer = new DomAnimationRenderer({
    petElement: mockPet,
    figureElement: mockFigure,
    layersElement: mockLayers,
    spriteElement: mockSprite,
    shadowElement: mockShadow
  });

  check('初始化时正确检索并分类槽位图层', () => {
    assert(renderer.cachedSlots.has('hair'));
    assert(renderer.cachedSlots.has('dress'));
    assert(renderer.cachedSlots.has('base'));
  });

  check('render() 正确设置 figure 的 transform 与状态 dataset', () => {
    renderer.render({
      state: 'poke',
      body: { scaleX: 1, scaleY: 1.01, translateX: -2, translateY: 1.5, rotate: -3.2 },
      hair: { rotate: 0.8, origin: '50% 18%' },
      clothes: { rotate: 0.4, scaleY: 1.005, origin: '50% 45%' },
      eyes: { state: 'eye_wide', openness: 1.15 },
      shadow: { scaleX: 0.95, opacity: 0.45 }
    });

    assert(mockFigure.style.transform.includes('rotate(-3.20deg)'));
    assert(mockFigure.style.transform.includes('translate(-2.00px, 1.50px)'));
    assert.strictEqual(mockFigure.dataset.animState, 'poke');
    assert.strictEqual(mockFigure.dataset.eyeState, 'eye_wide');
  });

  check('render() 为 hair 和 dress 分别注入独立 transformOrigin 与微摆', () => {
    assert.strictEqual(hairImg.style.transformOrigin, '50% 18%');
    assert(hairImg.style.transform.includes('rotate(0.80deg)'));

    assert.strictEqual(dressImg.style.transformOrigin, '50% 45%');
    assert(dressImg.style.transform.includes('rotate(0.40deg)'));
  });

  check('render() 正确更新投影缩放', () => {
    assert(mockShadow.style.transform.includes('scaleX(0.950)'));
    assert.strictEqual(mockShadow.style.opacity, '0.450');
  });

  check('异常隔离保护：DOM 属性异常不影响后续运行', () => {
    // 制造一个会在写入时报错的模拟节点
    const badFigure = {
      get style() { throw new Error('DOM exploded'); }
    };
    const faultRenderer = new DomAnimationRenderer({
      figureElement: badFigure
    });

    let threw = false;
    try {
      faultRenderer.render({ state: 'idle', body: { scaleX: 1 } });
    } catch {
      threw = true;
    }
    assert.strictEqual(threw, false);
    faultRenderer.destroy();
  });

  check('reset() 重置 DOM 内联变换与状态标注', () => {
    renderer.render({
      state: 'walk',
      body: { scaleX: 1, scaleY: 1, translateX: 0, translateY: -2, rotate: 1 },
      hair: { rotate: 0.5, origin: '50% 18%' },
      clothes: { rotate: 0.3, origin: '50% 45%' },
      eyes: { state: 'eye_open', openness: 1.0 },
      shadow: { scaleX: 1, opacity: 0.5 }
    });
    assert.strictEqual(mockFigure.dataset.animState, 'walk');
    renderer.reset();
    assert.strictEqual(mockFigure.style.transform, '');
    assert.strictEqual(mockFigure.dataset.animState, undefined);
  });

  check('destroy() 清理 inline 样式和状态', () => {
    renderer.destroy();
    assert.strictEqual(renderer.destroyed, true);
    assert.strictEqual(mockFigure.style.transform, '');
    assert.strictEqual(mockFigure.dataset.animState, undefined);
  });
})();

/* ---------- 3. pixelSnap 整像素吸附与 L2 眨眼差异帧切换 ---------- */
(() => {
  const mockPet = createMockElement('div', 'pet');
  const mockFigure = createMockElement('div', 'figure');
  const mockLayers = createMockElement('div', 'layers');
  const mockSprite = createMockElement('img', 'sprite');
  const mockShadow = createMockElement('div', 'shadow');
  mockFigure.classList.add('layered');

  const baseImg = createMockElement('img');
  baseImg.classList.add('layer', 'base');
  baseImg.dataset.slot = 'base';
  baseImg.src = 'assets/character/base/base_pixel_chibi.png';

  const hairBack = createMockElement('img');
  hairBack.classList.add('layer');
  hairBack.dataset.slot = 'hair';

  const hairFront = createMockElement('img');
  hairFront.classList.add('layer');
  hairFront.dataset.slot = 'hair';

  mockLayers.appendChild(hairBack);
  mockLayers.appendChild(baseImg);
  mockLayers.appendChild(hairFront);

  const pxRenderer = new DomAnimationRenderer({
    petElement: mockPet,
    figureElement: mockFigure,
    layersElement: mockLayers,
    spriteElement: mockSprite,
    shadowElement: mockShadow,
    pixelSnap: true,
    eyeFrameMap: {
      eye_open: 'assets/character/base/base_pixel_chibi.png',
      eye_half: 'assets/character/base/base_pixel_chibi_blink_half.png',
      eye_close: 'assets/character/base/base_pixel_chibi_blink_closed.png',
      eye_wide: 'assets/character/base/base_pixel_chibi.png'
    }
  });

  check('pixelSnap: true 对位移做整像素吸附且禁用亚像素旋转与缩放（含双层头发零旋转）', () => {
    pxRenderer.render({
      state: 'walk',
      body: { scaleX: 1.003, scaleY: 1.011, translateX: 0.6, translateY: -3.4, rotate: 1.25 },
      hair: { rotate: 1.8, origin: '50% 18%' },
      clothes: { rotate: 0.9, scaleY: 1.008, origin: '50% 45%' },
      eyes: { state: 'eye_open', openness: 1.0 },
      shadow: { scaleX: 0.92, opacity: 0.42 }
    });
    assert.strictEqual(mockFigure.style.transform, 'translate(1px, -3px)');
    assert.strictEqual(hairBack.style.transform, undefined);
    assert.strictEqual(hairFront.style.transform, undefined);
  });

  check('eyeFrameMap 随 eyes.state 切换 base 图层 L2 眨眼帧（open -> half -> close）', () => {
    pxRenderer.render({
      state: 'idle',
      body: { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0, rotate: 0 },
      eyes: { state: 'eye_half', openness: 0.45 },
      shadow: { scaleX: 1, opacity: 0.48 }
    });
    assert(baseImg.src.endsWith('base_pixel_chibi_blink_half.png'));

    pxRenderer.render({
      state: 'sleep',
      body: { scaleX: 1, scaleY: 1, translateX: 0, translateY: 1, rotate: 0 },
      eyes: { state: 'eye_close', openness: 0.0 },
      shadow: { scaleX: 1, opacity: 0.48 }
    });
    assert(baseImg.src.endsWith('base_pixel_chibi_blink_closed.png'));
  });

  check('refreshLayers() 重置 _lastEyeState，换装重建 base 后闭眼态立即同步', () => {
    baseImg.src = 'assets/character/base/base_pixel_chibi.png';
    pxRenderer.refreshLayers();
    assert.strictEqual(pxRenderer._lastEyeState, null);
    pxRenderer.render({
      state: 'sleep',
      body: { scaleX: 1, scaleY: 1, translateX: 0, translateY: 1, rotate: 0 },
      eyes: { state: 'eye_close', openness: 0.0 },
      shadow: { scaleX: 1, opacity: 0.48 }
    });
    assert(baseImg.src.endsWith('base_pixel_chibi_blink_closed.png'));
  });

  check('pixelSnap: true 按 dpr 吸附物理整像素（dpr=1.25 时 0.6->0.8px, -3.4->-3.2px）', () => {
    const dpiRenderer = new DomAnimationRenderer({
      petElement: mockPet,
      figureElement: mockFigure,
      layersElement: mockLayers,
      spriteElement: mockSprite,
      shadowElement: mockShadow,
      pixelSnap: true,
      getDpr: () => 1.25
    });
    dpiRenderer.render({
      state: 'walk',
      body: { scaleX: 1, scaleY: 1, translateX: 0.6, translateY: -3.4, rotate: 0 },
      eyes: { state: 'eye_open', openness: 1.0 },
      shadow: { scaleX: 1, opacity: 0.48 }
    });
    assert.strictEqual(mockFigure.style.transform, 'translate(0.8px, -3.2px)');
    dpiRenderer.destroy();
  });

  pxRenderer.destroy();
})();

/* ---------- 4. L2 8 态情绪表情差分与眨眼优先级仲裁 ---------- */
(() => {
  const mockPet = createMockElement('div', 'pet');
  const mockFigure = createMockElement('div', 'figure');
  const mockLayers = createMockElement('div', 'layers');
  const mockSprite = createMockElement('img', 'sprite');
  const mockShadow = createMockElement('div', 'shadow');
  mockFigure.classList.add('layered');

  const baseImg = createMockElement('img');
  baseImg.classList.add('layer', 'base');
  baseImg.dataset.slot = 'base';
  baseImg.src = 'assets/character/base/base_pixel_chibi.png';
  mockLayers.appendChild(baseImg);

  const eyeFrameMap = {
    eye_open: 'assets/character/base/base_pixel_chibi.png',
    eye_half: 'assets/character/base/base_pixel_chibi_blink_half.png',
    eye_close: 'assets/character/base/base_pixel_chibi_blink_closed.png',
    eye_wide: 'assets/character/base/base_pixel_chibi_expr_curious.png'
  };
  const expressionFrameMap = {
    idle: 'assets/character/base/base_pixel_chibi.png',
    happy: 'assets/character/base/base_pixel_chibi_expr_happy.png',
    embarrassed: 'assets/character/base/base_pixel_chibi_expr_embarrassed.png',
    sad: 'assets/character/base/base_pixel_chibi_expr_sad.png',
    annoyed: 'assets/character/base/base_pixel_chibi_expr_annoyed.png',
    curious: 'assets/character/base/base_pixel_chibi_expr_curious.png',
    thinking: 'assets/character/base/base_pixel_chibi_expr_thinking.png',
    sleepy: 'assets/character/base/base_pixel_chibi_blink_half.png'
  };

  const exprRenderer = new DomAnimationRenderer({
    petElement: mockPet,
    figureElement: mockFigure,
    layersElement: mockLayers,
    spriteElement: mockSprite,
    shadowElement: mockShadow,
    pixelSnap: true,
    eyeFrameMap,
    expressionFrameMap
  });

  const baseFrame = (overrides = {}) => ({
    state: 'idle',
    dialogueState: 'idle',
    body: { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0, rotate: 0 },
    eyes: { state: 'eye_open', openness: 1.0, isBlinking: false },
    shadow: { scaleX: 1, opacity: 0.48 },
    ...overrides
  });

  check('dialogueState 8 态情绪切换准确更新 base.src 与 dataset.dialogueState', () => {
    for (const [mood, expected] of Object.entries(expressionFrameMap)) {
      exprRenderer.render(baseFrame({ dialogueState: mood }));
      assert.strictEqual(baseImg.src, expected, `mood=${mood}`);
      assert.strictEqual(mockFigure.dataset.dialogueState, mood);
    }
  });

  check('happy 弯眼期间瞬时眨眼被抑制，保持 expr_happy 不抽搐', () => {
    exprRenderer.render(baseFrame({ dialogueState: 'happy' }));
    assert.strictEqual(baseImg.src, expressionFrameMap.happy);

    exprRenderer.render(baseFrame({
      dialogueState: 'happy',
      eyes: { state: 'eye_half', openness: 0.45, isBlinking: true }
    }));
    assert.strictEqual(baseImg.src, expressionFrameMap.happy);

    exprRenderer.render(baseFrame({
      dialogueState: 'happy',
      eyes: { state: 'eye_close', openness: 0.0, isBlinking: true }
    }));
    assert.strictEqual(baseImg.src, expressionFrameMap.happy);
  });

  check('睁眼情绪眨眼瞬间切 blink_closed，眨完自动回落原情绪（sleepy 仅全闭切 closed）', () => {
    for (const mood of ['sad', 'embarrassed']) {
      exprRenderer.render(baseFrame({ dialogueState: mood }));
      assert.strictEqual(baseImg.src, expressionFrameMap[mood]);

      exprRenderer.render(baseFrame({
        dialogueState: mood,
        eyes: { state: 'eye_close', openness: 0.0, isBlinking: true }
      }));
      assert.strictEqual(baseImg.src, eyeFrameMap.eye_close);

      exprRenderer.render(baseFrame({
        dialogueState: mood,
        eyes: { state: 'eye_open', openness: 1.0, isBlinking: false }
      }));
      assert.strictEqual(baseImg.src, expressionFrameMap[mood]);
    }

    exprRenderer.render(baseFrame({
      dialogueState: 'sleepy',
      eyes: { state: 'eye_half', openness: 0.45, isBlinking: true }
    }));
    assert.strictEqual(baseImg.src, expressionFrameMap.sleepy);

    exprRenderer.render(baseFrame({
      dialogueState: 'sleepy',
      eyes: { state: 'eye_close', openness: 0.0, isBlinking: true }
    }));
    assert.strictEqual(baseImg.src, eyeFrameMap.eye_close);
  });

  check('POKE / eye_wide 优先显示 expr_curious，SLEEP 最高优先显示 blink_closed', () => {
    exprRenderer.render(baseFrame({
      state: 'poke',
      dialogueState: 'sad',
      eyes: { state: 'eye_wide', openness: 1.15, isBlinking: false }
    }));
    assert.strictEqual(baseImg.src, eyeFrameMap.eye_wide);

    exprRenderer.render(baseFrame({
      state: 'sleep',
      dialogueState: 'happy',
      eyes: { state: 'eye_close', openness: 0.0, isBlinking: false }
    }));
    assert.strictEqual(baseImg.src, eyeFrameMap.eye_close);
  });

  check('refreshLayers() 换装重建 DOM 后重置 _lastBaseSrc 并立刻同步当前情绪帧', () => {
    exprRenderer.render(baseFrame({ dialogueState: 'thinking' }));
    assert.strictEqual(baseImg.src, expressionFrameMap.thinking);

    // 模拟 applyLayers 重建 baseImg，初始 src 被复位为默认 idle
    baseImg.src = 'assets/character/base/base_pixel_chibi.png';
    exprRenderer.refreshLayers();
    assert.strictEqual(exprRenderer._lastBaseSrc, null);

    exprRenderer.render(baseFrame({ dialogueState: 'thinking' }));
    assert.strictEqual(baseImg.src, expressionFrameMap.thinking);
  });

  exprRenderer.destroy();
})();

/* ---------- 5. P2-① 动作表情差分 8 级仲裁与 z=70 FX 叠层 ---------- */
(() => {
  const mockPet = createMockElement('div', 'pet');
  const mockFigure = createMockElement('div', 'figure');
  const mockLayers = createMockElement('div', 'layers');
  const mockSprite = createMockElement('img', 'sprite');
  const mockShadow = createMockElement('div', 'shadow');
  mockFigure.classList.add('layered');

  const baseImg = createMockElement('img');
  baseImg.classList.add('layer', 'base');
  baseImg.dataset.slot = 'base';
  baseImg.src = 'assets/character/base/base_pixel_chibi.png';
  mockLayers.appendChild(baseImg);

  const eyeFrameMap = {
    eye_open: 'assets/character/base/base_pixel_chibi.png',
    eye_half: 'assets/character/base/base_pixel_chibi_blink_half.png',
    eye_close: 'assets/character/base/base_pixel_chibi_blink_closed.png',
    eye_wide: 'assets/character/base/base_pixel_chibi_expr_curious.png'
  };
  const expressionFrameMap = {
    idle: 'assets/character/base/base_pixel_chibi.png',
    happy: 'assets/character/base/base_pixel_chibi_expr_happy.png'
  };
  const actionFrameMap = {
    poked_squint: 'assets/character/base/base_pixel_chibi_action_poked_squint.png',
    dragged: 'assets/character/base/base_pixel_chibi_action_dragged.png',
    yawn: 'assets/character/base/base_pixel_chibi_action_yawn.png',
    look_left: 'assets/character/base/base_pixel_chibi_action_look_left.png',
    look_right: 'assets/character/base/base_pixel_chibi_action_look_right.png',
    sleep: 'assets/character/base/base_pixel_chibi_action_sleep.png'
  };
  const fxFrameMap = {
    sleep: [
      'assets/character/fx/sleep_zzz_0.png',
      'assets/character/fx/sleep_zzz_1.png',
      'assets/character/fx/sleep_zzz_2.png',
      'assets/character/fx/sleep_zzz_3.png'
    ],
    poke: [
      'assets/character/fx/poke_spark_0.png',
      'assets/character/fx/poke_spark_1.png'
    ],
    drag: [
      'assets/character/fx/drag_fluster_0.png',
      'assets/character/fx/drag_fluster_1.png'
    ]
  };

  // 向后兼容对照：不传 actionFrameMap / fxFrameMap 时 100% 保持既有行为，不创建 fx 节点
  const compatRenderer = new DomAnimationRenderer({
    petElement: mockPet,
    figureElement: createMockElement('div', 'figure'),
    layersElement: mockLayers,
    spriteElement: mockSprite,
    shadowElement: mockShadow,
    pixelSnap: true,
    eyeFrameMap,
    expressionFrameMap
  });
  check('未传 actionFrameMap / fxFrameMap / posePropMap 时保持既有 SLEEP=blink_closed、POKE=eye_wide 且不插入 fx / poseProp 层', () => {
    compatRenderer.render({ state: 'sleep', progress: 0.2, time: 0, body: { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0, rotate: 0 }, eyes: { state: 'eye_close', openness: 0 } });
    assert.strictEqual(baseImg.src, eyeFrameMap.eye_close);
    compatRenderer.render({ state: 'poke', progress: 0.1, time: 100, body: { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0, rotate: 0 }, eyes: { state: 'eye_wide', openness: 1.15 } });
    assert.strictEqual(baseImg.src, eyeFrameMap.eye_wide);
    assert.strictEqual(mockLayers.querySelectorAll('img.layer').filter(n => n.dataset.slot === 'fx' || n.dataset.slot === 'posePropBack' || n.dataset.slot === 'posePropFront').length, 0);
    assert.strictEqual(baseImg.style.clipPath, undefined);
    assert.strictEqual(baseImg.style.transform, undefined);
  });
  compatRenderer.destroy();

  const createdImgs = [];
  const p2Renderer = new DomAnimationRenderer({
    petElement: mockPet,
    figureElement: mockFigure,
    layersElement: mockLayers,
    spriteElement: mockSprite,
    shadowElement: mockShadow,
    pixelSnap: true,
    eyeFrameMap,
    expressionFrameMap,
    actionFrameMap,
    fxFrameMap,
    createElement: (tag) => {
      const el = createMockElement(tag);
      createdImgs.push(el);
      return el;
    }
  });

  const f = (overrides = {}) => ({
    state: 'idle',
    dialogueState: 'happy',
    progress: 0,
    time: 0,
    body: { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0, rotate: 0 },
    eyes: { state: 'eye_open', openness: 1.0, isBlinking: false },
    shadow: { scaleX: 1, opacity: 0.48 },
    ...overrides
  });

  check('DRAG 最高优先级覆盖 dialogueState 与 blink，并显示 fx/drag_fluster(280ms 切帧, z=70)', () => {
    p2Renderer.render(f({ state: 'drag', time: 0 }));
    assert.strictEqual(baseImg.src, actionFrameMap.dragged);
    const fxNodes = () => mockLayers.querySelectorAll('img.layer').filter(n => n.dataset.slot === 'fx');
    assert.strictEqual(fxNodes().length, 1);
    assert.strictEqual(fxNodes()[0].style.zIndex, '70');
    assert.strictEqual(fxNodes()[0].src, fxFrameMap.drag[0]);

    p2Renderer.render(f({ state: 'drag', time: 300 }));
    assert.strictEqual(fxNodes().length, 1);
    assert.strictEqual(fxNodes()[0].src, fxFrameMap.drag[1]);
    assert.strictEqual(createdImgs.length, 1, '应复用同一枚 fx 元素而非重复创建');
  });

  check('SLEEP 使用 action_sleep 并按 600ms 步进 4 帧 fx/sleep_zzz', () => {
    for (let i = 0; i < 4; i++) {
      p2Renderer.render(f({ state: 'sleep', time: i * 600 + 10, eyes: { state: 'eye_close', openness: 0 } }));
      assert.strictEqual(baseImg.src, actionFrameMap.sleep);
      const fx = mockLayers.querySelectorAll('img.layer').filter(n => n.dataset.slot === 'fx');
      assert.strictEqual(fx.length, 1);
      assert.strictEqual(fx[0].src, fxFrameMap.sleep[i]);
    }
  });

  check('POKE 两拍切脸（<0.35 poked_squint -> >=0.35 expr_curious）与 fx/poke_spark（<0.6 播 2 帧，>=0.6 卸除）', () => {
    const fx = () => mockLayers.querySelectorAll('img.layer').filter(n => n.dataset.slot === 'fx');
    p2Renderer.render(f({ state: 'poke', progress: 0.1, eyes: { state: 'eye_wide', openness: 1.15 } }));
    assert.strictEqual(baseImg.src, actionFrameMap.poked_squint);
    assert.strictEqual(fx()[0].src, fxFrameMap.poke[0]);

    p2Renderer.render(f({ state: 'poke', progress: 0.45, eyes: { state: 'eye_wide', openness: 1.15 } }));
    assert.strictEqual(baseImg.src, eyeFrameMap.eye_wide);
    assert.strictEqual(fx()[0].src, fxFrameMap.poke[1]);

    p2Renderer.render(f({ state: 'poke', progress: 0.75, eyes: { state: 'eye_wide', openness: 1.15 } }));
    assert.strictEqual(baseImg.src, eyeFrameMap.eye_wide);
    assert.strictEqual(fx().length, 0);
  });

  check('YAWN / WAKE / LOOK_AROUND 按进度切换对应动作脸且不挂载 FX', () => {
    const fx = () => mockLayers.querySelectorAll('img.layer').filter(n => n.dataset.slot === 'fx');
    p2Renderer.render(f({ state: 'yawn', progress: 0.1 }));
    assert.strictEqual(baseImg.src, eyeFrameMap.eye_half);
    p2Renderer.render(f({ state: 'yawn', progress: 0.5 }));
    assert.strictEqual(baseImg.src, actionFrameMap.yawn);
    assert.strictEqual(fx().length, 0);

    p2Renderer.render(f({ state: 'wake', progress: 0.25 }));
    assert.strictEqual(baseImg.src, eyeFrameMap.eye_half);
    p2Renderer.render(f({ state: 'wake', progress: 0.75 }));
    assert.strictEqual(baseImg.src, actionFrameMap.yawn);

    p2Renderer.render(f({ state: 'look_around', progress: 0.1 }));
    assert.strictEqual(baseImg.src, actionFrameMap.look_left);
    p2Renderer.render(f({ state: 'look_around', progress: 0.4 }));
    assert.strictEqual(baseImg.src, eyeFrameMap.eye_open);
    p2Renderer.render(f({ state: 'look_around', progress: 0.6 }));
    assert.strictEqual(baseImg.src, actionFrameMap.look_right);
    p2Renderer.render(f({ state: 'look_around', progress: 0.9 }));
    assert.strictEqual(baseImg.src, eyeFrameMap.eye_open);
    assert.strictEqual(fx().length, 0);
  });

  check('refreshLayers() / reset() / destroy() 正确隐藏并清理 z=70 FX 层', () => {
    p2Renderer.render(f({ state: 'drag', time: 0 }));
    assert.strictEqual(mockLayers.querySelectorAll('img.layer').filter(n => n.dataset.slot === 'fx').length, 1);

    p2Renderer.refreshLayers();
    assert.strictEqual(p2Renderer._lastFxSrc, null);
    assert.strictEqual(mockLayers.querySelectorAll('img.layer').filter(n => n.dataset.slot === 'fx').length, 0);

    p2Renderer.render(f({ state: 'sleep', time: 620 }));
    assert.strictEqual(mockLayers.querySelectorAll('img.layer').filter(n => n.dataset.slot === 'fx').length, 1);
    p2Renderer.reset();
    assert.strictEqual(mockLayers.querySelectorAll('img.layer').filter(n => n.dataset.slot === 'fx').length, 0);

    p2Renderer.render(f({ state: 'drag', time: 10 }));
    p2Renderer.destroy();
    assert.strictEqual(p2Renderer._fxEl, null);
    assert.strictEqual(mockLayers.querySelectorAll('img.layer').filter(n => n.dataset.slot === 'fx').length, 0);
  });
})();

/* ---------- 6. P2-② posePropMap 通用姿态道具层（SLEEP / SIT 遮罩下沉与零残留复原） ---------- */
(() => {
  const mockPet = createMockElement('div', 'pet');
  const mockFigure = createMockElement('div', 'figure');
  const mockLayers = createMockElement('div', 'layers');
  const mockSprite = createMockElement('img', 'sprite');
  const mockShadow = createMockElement('div', 'shadow');
  mockFigure.classList.add('layered');

  const slotNodes = {};
  const makeSlotImg = (slot, cls = 'layer') => {
    const el = createMockElement('img');
    cls.split(' ').forEach(c => el.classList.add(c));
    el.dataset.slot = slot;
    el.src = `mock/${slot}.png`;
    mockLayers.appendChild(el);
    slotNodes[slot] = slotNodes[slot] || [];
    slotNodes[slot].push(el);
    return el;
  };

  const baseEl = makeSlotImg('base', 'layer base');
  const hairBackEl = makeSlotImg('hair');
  const hairFrontEl = makeSlotImg('hair');
  const bowEl = makeSlotImg('hairAccessory');
  const topEl = makeSlotImg('top');
  const bottomEl = makeSlotImg('bottom');
  const dressEl = makeSlotImg('dress');
  const outerwearEl = makeSlotImg('outerwear');
  const socksEl = makeSlotImg('socks');
  const shoesEl = makeSlotImg('shoes');
  const accessoryEl = makeSlotImg('accessory');

  const posePropMap = {
    sleep: {
      dropPct: 20,
      clipBaseBottomPct: 62,
      hideSlots: ['socks', 'dress', 'top', 'bottom', 'outerwear', 'shoes', 'accessory'],
      back: 'assets/character/props/sleep_pillow_back.png',
      front: ['assets/character/props/sleep_quilt_front_0.png', 'assets/character/props/sleep_quilt_front_1.png'],
      cycleMs: 1600
    },
    sit: {
      dropPct: 15,
      clipBaseBottomPct: 33,
      clipUpperClothesBottomPct: 33,
      hideSlots: ['bottom', 'socks', 'shoes'],
      back: 'assets/character/props/sit_cushion_back.png',
      front: ['assets/character/props/sit_cushion_front_0.png', 'assets/character/props/sit_cushion_front_1.png'],
      cycleMs: 1400
    }
  };

  const created = [];
  const renderer = new DomAnimationRenderer({
    petElement: mockPet,
    figureElement: mockFigure,
    layersElement: mockLayers,
    spriteElement: mockSprite,
    shadowElement: mockShadow,
    pixelSnap: true,
    actionFrameMap: { sleep: 'mock/action_sleep.png' },
    fxFrameMap: { sleep: ['mock/zzz_0.png', 'mock/zzz_1.png'] },
    posePropMap,
    createElement: (tag) => {
      const el = createMockElement(tag);
      created.push(el);
      return el;
    }
  });

  const frame = (state, time = 0) => ({
    state,
    dialogueState: 'idle',
    progress: 0.5,
    time,
    body: { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0, rotate: 0 },
    eyes: { state: state === 'sleep' ? 'eye_close' : 'eye_open', openness: state === 'sleep' ? 0 : 1, isBlinking: false },
    shadow: { scaleX: 1, opacity: 0.48 }
  });

  const findSlot = (slot) => mockLayers.querySelectorAll('img.layer').filter(n => n.dataset.slot === slot);

  check('SLEEP 挂载 z=0/z=46 道具并双帧呼吸，base 裁 62%、衣物隐藏、发与 Zzz 同步下沉 20%', () => {
    renderer.render(frame('sleep', 100));
    const back = findSlot('posePropBack');
    const front = findSlot('posePropFront');
    const fx = findSlot('fx');
    assert.strictEqual(back.length, 1);
    assert.strictEqual(front.length, 1);
    assert.strictEqual(back[0].style.zIndex, '0');
    assert.strictEqual(front[0].style.zIndex, '46');
    assert.strictEqual(back[0].src, posePropMap.sleep.back);
    assert.strictEqual(front[0].src, posePropMap.sleep.front[0]);

    assert.strictEqual(baseEl.style.clipPath, 'inset(0 0 62% 0)');
    assert.strictEqual(baseEl.style.transform, 'translateY(20%)');
    assert.strictEqual(hairBackEl.style.transform, 'translateY(20%)');
    assert.strictEqual(hairFrontEl.style.transform, 'translateY(20%)');
    assert.strictEqual(bowEl.style.transform, 'translateY(20%)');
    assert.strictEqual(fx[0].style.transform, 'translateY(20%)');
    for (const el of [topEl, bottomEl, dressEl, outerwearEl, socksEl, shoesEl, accessoryEl]) {
      assert.strictEqual(el.style.display, 'none');
    }

    renderer.render(frame('sleep', 900));
    assert.strictEqual(front[0].src, posePropMap.sleep.front[1]);
  });

  check('SIT 挂载坐垫与抱枕双帧，隐藏下装/袜/鞋，裁剪素体与上装/裙/外套 33% 且下沉 15%', () => {
    renderer.render(frame('sit', 100));
    const back = findSlot('posePropBack');
    const front = findSlot('posePropFront');
    assert.strictEqual(back.length, 1);
    assert.strictEqual(front.length, 1);
    assert.strictEqual(back[0].src, posePropMap.sit.back);
    assert.strictEqual(front[0].src, posePropMap.sit.front[0]);
    assert.strictEqual(findSlot('fx').length, 0);

    for (const el of [bottomEl, socksEl, shoesEl]) {
      assert.strictEqual(el.style.display, 'none');
    }
    for (const el of [baseEl, topEl, dressEl, outerwearEl]) {
      assert.strictEqual(el.style.display, '');
      assert.strictEqual(el.style.clipPath, 'inset(0 0 33% 0)');
      assert.strictEqual(el.style.transform, 'translateY(15%)');
    }
    for (const el of [hairBackEl, hairFrontEl, bowEl, accessoryEl]) {
      assert.strictEqual(el.style.display, '');
      assert.strictEqual(el.style.clipPath, '');
      assert.strictEqual(el.style.transform, 'translateY(15%)');
    }

    renderer.render(frame('sit', 800));
    assert.strictEqual(front[0].src, posePropMap.sit.front[1]);
    assert.strictEqual(created.length, 3, '应仅创建并复用 1 个 fx + 2 个 poseProp 元素');
  });

  check('退出回 IDLE / POKE、refreshLayers()、reset()、destroy() 100% 清理所有样式并卸载道具层', () => {
    renderer.render(frame('idle', 1000));
    assert.strictEqual(findSlot('posePropBack').length, 0);
    assert.strictEqual(findSlot('posePropFront').length, 0);
    for (const el of Object.values(slotNodes).flat()) {
      assert.strictEqual(el.style.display, '');
      assert.strictEqual(el.style.clipPath, '');
      assert.strictEqual(el.style.transform, '');
    }

    renderer.render(frame('sleep', 200));
    renderer.refreshLayers();
    assert.strictEqual(findSlot('posePropBack').length, 0);
    assert.strictEqual(findSlot('posePropFront').length, 0);
    assert.strictEqual(baseEl.style.clipPath, '');
    assert.strictEqual(topEl.style.display, '');

    renderer.render(frame('sit', 200));
    renderer.reset();
    assert.strictEqual(findSlot('posePropBack').length, 0);
    assert.strictEqual(findSlot('posePropFront').length, 0);
    assert.strictEqual(dressEl.style.clipPath, '');
    assert.strictEqual(bottomEl.style.display, '');

    renderer.render(frame('sleep', 300));
    renderer.destroy();
    assert.strictEqual(renderer._posePropBackEl, null);
    assert.strictEqual(renderer._posePropFrontEl, null);
    assert.strictEqual(findSlot('posePropBack').length, 0);
    assert.strictEqual(findSlot('posePropFront').length, 0);
  });

  check('pixelSnap: false 下进出 SLEEP / SIT（posePropMap）时暂停发衣旋转让位并退出后恢复摆动', () => {
    const smoothLayers = createMockElement('div', 'layers');
    const smoothFig = createMockElement('div', 'figure');
    smoothFig.classList.add('layered');
    const sMake = (slot, cls = 'layer') => {
      const el = createMockElement('img');
      cls.split(' ').forEach(c => el.classList.add(c));
      el.dataset.slot = slot;
      el.src = `mock/${slot}.png`;
      smoothLayers.appendChild(el);
      return el;
    };
    const sBase = sMake('base', 'layer base');
    const sHair = sMake('hair');
    const sTop = sMake('top');
    const sBottom = sMake('bottom');
    const smoothRenderer = new DomAnimationRenderer({
      petElement: createMockElement('div', 'pet'),
      figureElement: smoothFig,
      layersElement: smoothLayers,
      spriteElement: createMockElement('img', 'sprite'),
      shadowElement: createMockElement('div', 'shadow'),
      pixelSnap: false,
      posePropMap,
      createElement: (tag) => createMockElement(tag)
    });
    const smoothFrame = (state, rotH = 0.85, rotC = 0.45) => ({
      state,
      dialogueState: 'idle',
      progress: 0.5,
      time: 100,
      body: { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0, rotate: 0 },
      hair: { rotate: rotH, origin: '50% 18%' },
      clothes: { rotate: rotC, scaleY: 1.004, origin: '50% 45%' },
      eyes: { state: state === 'sleep' ? 'eye_close' : 'eye_open', openness: state === 'sleep' ? 0 : 1, isBlinking: false },
      shadow: { scaleX: 1, opacity: 0.48 }
    });

    smoothRenderer.render(smoothFrame('idle', 0.85, 0.45));
    assert(sHair.style.transform.includes('rotate(0.85deg)'));
    assert(sTop.style.transform.includes('rotate(0.45deg)'));

    smoothRenderer.render(smoothFrame('sit', 0.85, 0.45));
    assert.strictEqual(sHair.style.transform, 'translateY(15%)');
    assert.strictEqual(sTop.style.transform, 'translateY(15%)');
    assert.strictEqual(sTop.style.clipPath, 'inset(0 0 33% 0)');
    assert.strictEqual(sBottom.style.display, 'none');

    smoothRenderer.render(smoothFrame('sleep', 0.85, 0.45));
    assert.strictEqual(sBase.style.clipPath, 'inset(0 0 62% 0)');
    assert.strictEqual(sHair.style.transform, 'translateY(20%)');
    assert.strictEqual(sTop.style.display, 'none');

    smoothRenderer.render(smoothFrame('idle', -0.7, -0.35));
    assert.strictEqual(sHair.style.transform, 'rotate(-0.70deg)');
    assert(sTop.style.transform.includes('rotate(-0.35deg)'));
    assert.strictEqual(sTop.style.display, '');
    assert.strictEqual(sTop.style.clipPath, '');
    assert.strictEqual(sBottom.style.display, '');
    smoothRenderer.destroy();
  });
})();

console.log('\n' + (failures ? failures + ' 项失败' : 'RenderAdapter 测试全部通过'));
process.exit(failures ? 1 : 0);
