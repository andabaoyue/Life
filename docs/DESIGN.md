# Life（初澜）前端视觉与交互设计基线

> **视觉定位**：「夜色微光 · 伴随式轻面板」—— 深空夜底 + 柔和冰蓝主强调 + 温润低眩光层级。保持零运行时框架依赖，不触碰 `src/` 核心逻辑与自然采样层。

---

## 1. 颜色 Token 与 WCAG 对比度基线

所有语义变量定义于 `style.css` 顶部的 `:root`。对比度按主面板底 `#141622` 与最浅卡片底 `#272934` 实算校验（次级注记在最浅底上均 `>= 5.2:1`）：

| Token | 色值 | 语义用途 | 在 `#141622` 上对比度 | 在 `#272934` 上对比度 |
| --- | --- | --- | --- | --- |
| `--bg-canvas` | `#0f121d` | 对话窗实底 | — | — |
| `--bg-panel` | `rgba(20, 22, 34, 0.94)` | 面板主表面 | — | — |
| `--bg-card` | `rgba(255, 255, 255, 0.055)` | 分组卡 / 列表项 | — | — |
| `--border-hairline` | `rgba(255, 255, 255, 0.10)` | 发丝边框 | — | — |
| `--border-accent` | `rgba(135, 175, 255, 0.42)` | 选中 / 聚焦高亮边 | — | — |
| `--text-primary` | `#e8eef8` | 正文 / 标题 | `15.43:1` | `12.40:1` |
| `--text-secondary` | `#c6d2e8` | 次级正文 / 标签 | `11.81:1` | `9.49:1` |
| `--text-muted` | `#94a3c2` | 说明提示 / 辅助信息 | `7.09:1` | `5.70:1` |
| `--text-subtle` | `#8c9cb8` | 时间戳 / 分隔注记 / 占位符 | `6.48:1` | `5.20:1` |
| `--accent` | `#7ea8ff` | 主强调色 / 焦点色 | `7.65:1` | `6.15:1` |
| `--status-ok` | `#8fd0a8` | 正常 / 活跃态 | `10.07:1` | `8.09:1` |
| `--status-warn` | `#f0c674` | 警告 / 褪色态 | `11.16:1` | `8.97:1` |
| `--status-danger` | `#f2a39e` | 危险提示 / 错误态 | `9.00:1` | `7.23:1` |

`chat.html` 通过 `<link rel="stylesheet" href="style.css">` 继承上述 `:root` 变量；其内部 `<style>` 引用变量时统一写回退值（如 `var(--text-muted, #94a3c2)`），避免单页离线预览时变量悬空。

---

## 2. 字号阶梯

常规界面字号底线为 `12px`，禁止新增 `< 12px` 的功能文本：

| Token | 尺寸 | 用途 |
| --- | --- | --- |
| `--fs-xs` | `12px` | 辅助标签 / 元信息 / 时间戳 / 徽章底线 |
| `--fs-sm` | `12.5px` | 紧凑列表 / 右键菜单 |
| `--fs-base` | `13px` | 常规正文 / 对话气泡 |
| `--fs-md` | `14px` | 卡片主内容 / 面板标题 |
| `--fs-lg` | `18px` | 核心指标数值 |

观测面板顶部标签栏（`#researchTabs` / `.r-seg-tabs`）在 `12px` 下采用单行细横向滚动（`flex-wrap: nowrap; overflow-x: auto;` + `3px` 细滚动条），避免右侧裁切，同时不挤压 `440×680` 面板底部的 `#researchFooter`。

---

## 3. 圆角与动效规范

- **圆角 Token**：`--r-sm: 6px`、`--r-md: 10px`、`--r-lg: 14px`、`--r-pill: 999px`。
- **克制发光**：禁止非功能性零偏移大范围霓虹发光（`box-shadow: 0 0 10px+` / `text-shadow: 0 0 8px`），统一改用 `1px` 边框高亮与清晰 `2px` 焦点环。
- **语义保留例外**：保留危险区武装脉冲（`dangerArm`）、录音采集脉冲（`mic-pulse`）、桌宠情感动画（`bounce` 等）及 `vision-picker.html` 遮罩挖洞投影。

---

## 4. 数字排版纪律

所有指标数值、用量统计、窗口编号、时间戳与分栏计数统一启用等宽数字：

```css
font-variant-numeric: tabular-nums;
```

---

## 5. 纯文本对话与安全边界

- 对话窗（`chat.html` / `chat.js` / `ui-chat-render.js`）坚持纯 `textContent` + `white-space: pre-wrap`，不引入 Markdown/代码块渲染组件，严禁 `innerHTML`。
- 截图预览节点 `#visionThumb` 空态使用合法 1×1 透明 SVG `data:` URI 占位（由 CSP `img-src 'self' data: blob:` 放行），避免空 `src`。

---

## 6. 架构红线与测试守卫附录

任何 UI 调整均须遵守以下既有契约：

1. **核心层零触碰**：不修改 `src/**`、`main.js`、`preload.js` 及持久化数据结构。
2. **零 `innerHTML` 门禁**：`test/v17-observability.test.js`、`test/v3x-memory-overview-ui.test.js` 静态硬断言。
3. **像素立绘与性能防护**：保留 `style.css` 中 256×320 紧凑窗底边归零、拖拽期卸 `backdrop-filter`、`body.pixel-sprite #figure.layered` 锯齿保护、`body.outline` 白发描边、整数倍最近邻缩放与 L2 眼部差分保护。
4. **`style.css` 与 `chat.html` 边界**：`test/v17-stt-wiring.test.js` 硬断言 `style.css` 不得定义 `#inputBar`、`^#input`、`^#send`，且 `chat.html` 中 `#inputBar` 保持 `flex: none` 且非 `position: absolute`。
5. **来访者气泡归属**：`test/v223b-visitor-ui.test.js` 硬断言 `.b-visitor .b-av`、`.b-visitor .b-badge`、`.b-visitor .b-text` 留在 `style.css` 且禁止 `row-reverse`。
6. **右键菜单跨平台高度契约**：`test/ui_test.py` 钉死 8 项 5 行两列网格 `#menu` 总高落在 `[150px, 198px]`，固定锚定 `#pet` 右侧（贴屏右缘自动左翻）。
7. **截图预览节点保留**：`test/v18-vision.test.js` 静态断言 `chat.html` 包含 `id="visionThumb"` 与 `id="visionDrop"`。
