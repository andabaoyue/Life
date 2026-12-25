# Changelog / 变更履历

本项目的所有重要更新与架构演进均记录于此文件。  
版本记录格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.0.0/)，版本号遵循 [语义化版本 (Semantic Versioning)](https://semver.org/lang/zh-CN/)。

---

## [2.4.0] - 2026-12-25

> **本版为继 `v2.2.2.2.2`（2026-12-02）之后的首个正式安装包版本**：包版本号由 `2.2.2` 正式升至 **`2.4.0`**，收编此前未单独发包的全部演进（含下方保留的 `[2.2.3]` / `[2.3.0]` / `[2.2.2.2.2.1]` 历史段，以及 2026-12-03 ~ 2026-12-25 的类脑记忆二期、多主体交互记忆、外勤工作台与决策型 Agent 框架 v2、160×200 立绘与 4 套新衣、全站 UI 精修与 `menuWin` 独立浮窗）。
> 测试门禁扩展至 **191 个已标项数套件 / 6,478 项断言**（共 193 个测试文件），双库 GitHub Actions CI（`audit` / `test` / `package-closure`）全绿。

### 🧭 外勤工作台与决策型 Agent 框架 v2（原 `v3.x` Phase 2A–3C，2026-12-24 ~ 2026-12-25）

- **受控出站底座（Phase 2A–2C，`939817a` / `09a5f62` / `65079ce`）**：
  - 落地 `src/local-ro-mounts.js` 原生本地只读挂载（`localReadOnlyMounts` 白名单默认空、分片硬钳 4000 字、防软链接/穿透逃逸、`userDataDir` 双向隔离、`excursion_external` 源监控标签）并修订 `src/persona.js:32` 诚实边界表述；
  - 扩展全量 Provider 传输层支持原生 Tool Calling（非流式 + 交错分片 SSE 聚合 + 64KB 硬顶 + `capabilities().toolCalling` 诚实降级）；
  - 新建 `src/async-outbound-executor.js` 与零依赖 `src/mcp-client.js`（静态宿主配置、stdio 最小 env 剥密钥、loopback-http SSRF 防护、Tool Poisoning 防御与第三方未核验转述信封）。
- **外勤工作台一期（Phase 3A–3B，`d583ce2` / `631fe07` / `5a7e23d`）**：
  - 新建 `src/excursion-session.js`：单并发锁、独立直连主模型 Adapter、沙盒 `_workbench/<excursionId>/` 文本演算区（物理隔离于 `selfNotes`）、冷存 `excursion-logs/`、owner 专属持久化归来手记（零破前缀缓存）及 `stats.json` `excursion` 分桶合账；
  - 新建 `src/main-excursion-ipc.js` 与 `ui-excursion-panel.js`，在 `chat.html` 集成默认折叠的右侧外勤侧边栏，`baseChatWidth` 与侧边栏展开态物理分离（零污染 `chat-window.json`），确认请求按 `excursionId` 独占路由至 `chatWin`。
- **外勤 Agent 框架重构 v2（Phase 3C Batch A–D，`ecfacb6` / `e2b675f` / `f8f55c6` / `4087874` / `38f033d` / `460a466`）**：
  - **Batch A（断点续跑与软暂停）**：废除撞上限自动作废，改为实时透明计量 + 软暂停检查点（语义空转滑动窗口 + 连续报错保险丝）+ 完整回合边界原子落盘 `excursion-sessions/<id>.json` + 悬空 `tool_calls` 自动补 `[INTERRUPTED_BEFORE_EXECUTION]` 防 API 400 + 尾部 `role:'user'` 插话纠偏；
  - **Batch B（KV-Cache 友好 Epoch Compaction）**：新建 `src/excursion-compaction.js`，落地 `_obs/` 大观测卸载（结构头 + 前 20 行预览、64 文件配额、禁二次卸载）、Epoch 内 `systemPrompt` 字节级不可变、`plan.md` 软规划锚点与 Observation Masking；
  - **Batch C（多盘分级只读与硬禁区加固）**：多盘工作根与 `allowDriveRoot` 非系统盘根放行、`realpathSync` 穿透后永久硬禁区（含 `.ssh` / `.aws` / `.gnupg` / `.kube` / 深层 `AppData` / 浏览器凭据 / `.env` 精确放行模板，并补齐 Linux CI 下 Windows 盘符路径跨平台兼容）、跨区按需敲门（`sessionGrants` 隔离与 `off` 档守卫）及 `local.find_files` / `local.outline` 检索工具链；
  - **Batch D（决策账本、瘦身回流、多 Agent 交接包与侧边栏控制台）**：新建 `src/excursion-ledger.js`（7 字段决策账本、`superseded` 自动翻转、仅召回 `active` 项）与 `src/excursion-handoff.js`（面向 `beihe` / `antigravity` / `acha` / `hajimi` 的 `ExcursionHandoffPacket` v1.0，强制人工确认、人类派发恒重置 `hopCount = 0`、自动转发 `hopCount <= 2`）；Layer 3 第一人称回流硬收紧至 `<= 300` 字；侧边栏升级为透明仪表盘与暂停/纠偏/续跑/压缩/主动收口全交互控制台。

### 🧠 多主体交互记忆归属与记忆层源监控（原 `v3.1`，2026-12-24）

- **Batch 1–3（`e6b5f59` / `b9474f7` / `e7d1550`，默认通电 `transactiveMemory = true`）**：新建 `src/memory-participant.js`，为 `expectations` / `schemas` / `relationalAnchors` / `lexicon` 引入 `participant` 主体归属与分桶保底配额；落地静动双层投影（`systemText()` 仅留 `shared` 保持窗内逐字节恒等，当前发言人记忆经 `dynamicBody` 瞬时投影 + 访客 `>= 6h` 轻量重逢行）；落地 6 枚举 `epistemicOrigin`（含 `excursion_external`）跨窗防投毒硬拦截；设置页「我的记忆」支持按对象只读筛选。

### 👗 初澜 4 套新衣与浅奶灰软围巾（2026-12-24）

- **衣橱扩充（`d45ed7b`）**：实装 4 套新衣预设（`lazy_moonwhite` 懒·月白、`quiet_mistblue` 静·雾蓝、`bright_dawnsky` 亮·晨空、`wrap_oatmeal` 裹·燕麦，完整预设扩至 **7 套**）与百搭浅奶灰软围巾及衣橱配饰开关，全部 60 个换装图层通过像素尺寸与透明度审计。

### 🎨 全站 UI craft-floor 精修与独立右键浮窗 `menuWin`（2026-12-22 ~ 2026-12-23）

- **设计基线与全站表面（`78363ba` / `71a530f`）**：新增 `docs/DESIGN.md`，确立「夜色微光·伴随式轻面板」Token 与 WCAG 对比度基线；`style.css` 顶部收口 `:root` 语义变量，清除 `index.html` 6 处行内字号与低对比样式；生效层功能辅助字号统一至 12px，去除非功能性霓虹发光改为边框高亮与 2px 焦点环；对话窗、设置、记忆总览与确认卡补齐折行、等宽数字、键盘焦点环及风险主次层级。
- **设置页（`d2d8500` / `decd6b3` / `05c37be` / `b077806`）**：连接管理重构为可见卡片列表与新建/编辑双态编辑器（禁止直接删除使用中连接，补齐 16 组双语词条）；只读记忆总览新增层级筛选与旧窗折叠；STT/TTS 语音表单改为垂直栈 + 紧凑两列栅格，补齐凭据状态徽章与主次按钮分层；修复危险区武装态红底白字被压住的历史 Bug，并补齐 `danger.resetDesc` 等双语词条。
- **个体观测（`a0deb24` / `8174d73`）**：一二级导航分离为下划线工作台导航与胶囊分段条；主体状态 8 维特质卡精简为紧凑 3 层；遥测与轨迹去嵌套边框并提升轨迹 SVG 空态/坐标轴刻度清晰度；窗口、溯源、Replay 与导出区去内联样式，改用高对比语义类。
- **衣橱、对话窗与确认卡片（`f03f34e` / `fce0f38` / `3cbfb9f`）**：衣橱面板补齐基线样式，「现在穿着」去卡片化，整套搭配改为自适应多列网格与纯 CSS 选中圆点；独立对话窗移除装饰性光点、冗余渐变与彩色投影，统一消费语义变量；确认卡片增加低/中/高/未定级风险语义色，桌宠短气泡统一为双壁纸可读表面与冰蓝流式光标，框选遮罩对齐语义色与等宽数字。
- **右键菜单 → 独立透明浮窗 `menuWin`（`c76b446` / `9a7855f`）**：先改为人物右侧固定锚位与两列网格排版；随后拆为独立最小权限菜单窗（`menu.html` / `menu.js` / `menu-preload.js`）与 `computeMenuBounds` 纯函数定位（默认贴靠初澜右侧 10px、贴屏右缘自动左翻），主窗恒定 256×320，零扩窗、零瞬移、零透明大框拦截；撤除菜单临时扩窗与反向偏移 hack，加固 `panel-viewport` 按 `intendedSize` 早退、预扩位置记录与原子 `setBounds`，消除大面板在 125%/150% DPI 角落的开关漂移；同步发布闭包白名单与 `chat-window-stability` 定位/隔离单测。

### 🛡️ 依赖审计恢复绿与 CI `audit` 独立 job（2026-12-23）

- **`plist@5.2.2` override（`dffd918`）**：`package.json` 的 `overrides` 追加 `plist@5.2.2`（沿用 `tar@8.0.5` 先例），消除构建链 `GHSA-rwwr-mcmf-whxp` 的 high 级阻断；`engines.node` 抬至 `>=22.12.0`（`plist@5.x` 为纯 ESM，需 Node 22.12+ 默认开启的 `require(esm)`）。lockfile 仅三处变化：`plist` 3.1.0→5.2.2、`@xmldom/xmldom` 0.8.15→0.9.12、移除 `base64-js`。
- **CI 拆分独立 `audit` job（`dffd918`）**：`npm audit --audit-level=high` 从 `test` job 移出为并行 job（无需 `npm ci`），仍按 high 阻断整条流水线（SEC-07 不变），但不再因上游公告库变动跳过 `test` 与 `package-closure`。剩余 **7 条 moderate** 均来自构建链（minimatch/semver 传递链），不进入发布产物；`v2222221-brain-routing-hardening.test.js` 与 `docs/TEST-INVENTORY.md` 同步更新为 7 处 Action、三 Job 一致。
- **云端闭环**：双库云端 Run `#51264496345` / `#51266182218` 的 `audit` / `test` / `package-closure` 全部 success；全量套件 `executed=179` 通过（1 项环境不适用跳过），ASAR `PASS 8 / FAIL 0`，`artifact-freshness checked=202 stale=0 missing=0`。

### 🧹 `v3.0` 全量审核缺陷收口（Batch M1/M2/M3/S1）（2026-12-22）

- **Batch M1（访客网关与 MCP）**：改用 `res.once('close')` 捕获断连取消；非 ok 响应不计来访且释放幂等槽；MCP 强制 `redirect:'error'`、60s 超时与 1MB 有界读取。
- **Batch M2（跨 epoch 与实验审计）**：修复无 epoch 旧档阻塞新代写入、崩溃幂等与 A1 上窗跨代串读；`path-dependency` 配置哈希纳入 `engramConfig`。
- **Batch M3（UI / 研究层 / 隐私卫生）**：修复 `renderMemVisitors` 未声明 `lang`，改走 `formatDisplayTime`；三方统一复用 `subject-state` 导出的 `NON_STATE_RECORD_TYPES`；清理 public-export 测试夹具中的本机路径与用户名。
- **Batch S1（遥测 / 词库 / 回落 / 门禁）**：摘要桶 `PromptTokens` 对齐 `normalized.promptTokens`；导出 `isLexiconEntryReused` 移除死字段 `uses` 伪计数；fallback 保留 WeakSet 运行时证明引用；`connection-test` 全出口脱敏；`artifact-freshness` 改为日常 SKIP / 严格模式 FAIL 双模并同步文档与测试三账。

### 🧠 `v3.0` 类脑记忆二期校准（A1 / A3 / B1 / B2）与崩溃恢复幂等修复（2026-12-22）

> **样本诚实声明**：基于 2026-12-22 本机只读实测（累计关窗 13 窗，M1–M5 通电后有效样本 6–7 窗，未满 8 窗下限，经用户显式拍板提前解锁 `v3.0`）；以下实测衍生阈值属首轮暂定初值，A3 三个参数属有界工程启发初值。

- **Batch 0 · 崩溃恢复分支幂等与张力/快照补齐**：
  - `src/brain-window-pipeline.js` 抽离纯辅助函数 `computeWindowTensionMetrics()` 供正常关窗与崩溃恢复分支同源共用；崩溃恢复分支新增双重幂等守卫（① 已有 `internal_regulation_snapshot` 时整块跳过防双算与重复写盘；② 崩在 `updateOnWindowClose().save()` 与 `append` 之间、缺失快照但 `history` 已含 `window_close_N` 时，仅补写快照不再重复 `updateOnWindowClose`；③ 两者皆无时从归档载荷 `events/verifiedEvidence/segments` 重算本窗 `lastWindowTension`、先捕获 `allostasis` 摘要再结算并补写快照）；配套 `test/v30-crash-recovery-idempotency.test.js`（**10 项**）。
- **Batch 1 · A1 事件边界分割（EST）**：
  - `src/memory-dynamics.js` 新增纯函数 `computeWindowTimingStats()` 与 `detectEventBoundary()`，严格基于消息时间戳 `t`（绝不使用关窗落盘时刻 `windows[].at`）：`interWindowGapHours >= 24` 或 `maxIntraWindowGapHours >= 72`（取自 W7–W13 `P75 = 71.55h`），辅以 `indexCues` 概念集合 Jaccard 距离 `>= 0.85`（6 词允许至多 1 个泛词重合；任一窗缺 cues 时安全回退为纯时间断裂判据；明确为锚词代理指标非主题分布 JS 散度）；
  - `src/engram-graph.js` 新增只读 `getWindowConcepts(windowNo)`（守 C3 停用态隔离）；`src/memory.js` 跨事件边界阻断 `recordTemporalLink`（独立于 M5 开关）；`src/brain-window-pipeline.js` 正常关窗接入 A1，边界抑制严格仅作用于 `N-1` 且受 `protectedWindows` 与 M5 开关门控。
- **Batch 1 · A3 星形胶质多日待命痕迹（`slowTrace`）**：
  - `SLOW_TRACE_DEFAULTS`（`strength=0.12 / halfLifeDays=7 / minEffectiveGain=0.005`，标注有界工程启发初值）；`memory.js` 仅在 STC 启用时按双分支稀疏峰值门控挂载——非连锁窗口高原始显著性（`!forwardSensitized && rawSalience >= 0.30`），或即使处于连锁态仍达极端双高峰值（`windowTension >= 0.85 && |gapSurprise| >= 1.5`）（并同步修复 `memory.js` 与 `path-dependency.js` 首窗误把 `lastSensitizedWindow = 0` 判为前向敏化的边界缺陷）；`reactivate()` 跨窗首次提取按 7 天半衰期一次性消耗写入有界 `slowTraceBoost`（封顶 `0.12`），严守 D-23 绝不窗内改 `tier`、不额外增加 `retrievalCount`，旧快照缺字段 100% 向下兼容。
- **Batch 1 · B1 对数阻尼有效衰减率与双端同源校准**：
  - `computeEngramDecay()` 新增对数阻尼 `λ_eff = λ / (1 + κ·ln(1+n))`；`DEFAULT_DYNAMICS_CONFIG` 既有键值一字不变（`decayRateKappa: 0` 保旧单测与 D-011 零回归）；
  - 新增 `CALIBRATED_DYNAMICS_V30`（`beta: 0.08, decayRateKappa: 0.10`，基于真机 W1–W13 13 痕重算标定：`n=0` 与旧曲线一致、W1/W2 旧高 `n` 痕不抬高、长窗召回衰减更平缓且不永久饱和）与同源 helper `resolveCalibratedDynamicsConfig()`，统一贯通 `src/brain.js`、`src/path-dependency.js` 回放以及 `src/memory.js`（封堵 `load()` 与 `setMemoryDynamicsEnabled()` 恢复旧快照时被旧 `beta: 0.15` 覆盖的冷启动/热切暗坑）；
  - **已知边界（Replay 与 `selfNotes` 联动）**：`path-dependency.js` 回放严格同源 B1 参数（`beta / decayRateKappa`）与首窗敏化守卫，其 `memory_window` 合成事件不重现 A1 事件边界与 A3 `slowTrace`；`src/memory-self-notes.js` 复用 `engramManager.config`，`n = 0` 的便签衰减值 100% 不变，`n >= 1` 的曾唤回便签相对旧 `0.15 / 0` 配置略加快衰减（与主印痕 `0.08 / 0.10` 不抬高旧痕口径一致）。
- **Batch 1 · B2 睡眠巩固新旧双 pass 分名额**：
  - `consolidateByDream()` 改为不相交近窗（`createdWindow >= win - 2`）/ 远窗双池配额：近窗优先、远窗保底 1 席（`topN >= 2` 且远窗非空）、互为回补，返回 `{ consolidated, recentConsolidated, remoteConsolidated, skipped }`，全程零新建图谱边（守 D-26）。
- **实测裁剪与保持不变项**：
  - 裁剪 **B3（`derived` 边 + 串行抑制）**（18 天 `hop2Associative` 仅 3 次，暂属过度设计）；整条砍掉 **B2 Pass A 建边**（避免借梦推高未共同召回边违背 D-26）与 **多版本情绪标签**（无检索链路不造死字段）；**M1–M5 既有常量**（`rifRecoveryPerWindow / MAX_ACTIVE_SCHEMAS / DRAFT_ELIGIBILITY_TTL_WINDOWS / MAX_CONCEPTS / captureBoost cap`）因缺乏支撑分布全部维持现值不动。
- **回归门禁**：配套 `test/v30-memory-phase2.test.js`（**25 项**，覆盖 A1/A3/B1/B2 正反例、热切与冷启动重载、Replay 同源、`selfNotes` 联动、前缀缓存逐字节恒等与 C3 隔离）。

### 🛡️ `v2.2.3-c`（批 1 + 批 2）：`turnProvenance` 触发溯源污点门禁与确认弹窗恒显触发者（2026-12-13）

- **批 1 · 纯离线底座（`3efc49d` / 公仓 `14908ad`）**：新增 `src/turn-provenance.js`（零 I/O 纯函数，与 D-9 `intentMotive` 严格正交），提供 `normalizeTurnProvenance`（严格布尔校验、互斥伪造 `ownerDirect && visitorTriggered` 强制降级、fail-closed、`sources` 四前缀白名单与去重截断、`visitorName` 控制符清洗、深度 `Object.freeze`）、三个权威构造工厂（`makeOwnerProvenance` / `makeVisitorProvenance` / `makeSubjectProvenance`）与五级优先级 `evaluateProvenanceConfirmation`；配套 `test/v223c-turn-provenance.test.js`（**18 项**，M1–M3 变异 3/3 捕获）。
- **批 2 · 五道闸门接线与确认弹窗恒显触发者（`cd5fc58` / 公仓 `9ddd067`）**：
  - `src/agent-interfaces.js` 仅从独立第 5 参数 `trustedOpts.turnProvenance` 读入并冻结溯源，彻底忽略渲染端 `input.turnProvenance`；
  - `src/agent-ipc.js` 扩展 `proposeInternal` 第 5 参数与审计 4 项布尔元数据，`agent:propose-action` 固定注入 `makeOwnerProvenance('owner:ipc')`，`agent:get-pending-proposal` 白名单快照联动 `requiresConfirm` 并新增嵌套冻结 5 字段 `turnProvenance` 投影；
  - 全仓 5 个生产建案入口（`agent-ipc.js` / `main-agent-ipc.js` 三处 / `agent-sandbox.js`，经 `main.js` 与 `agent-router.js` 按调用参数显式透传、零全局串台）全部接入权威工厂；`src/memory.js` 与 `systemText()` 前缀缓存零改动、采数零污染；
  - `src/agent-executor.js` 按 `registry.metaOf` → `CAPABILITY_META` 现取 `dangerLevel`，命中 `forceConfirm` 时覆盖 `selfNote` / `observerJournal` / `readOnly` 全部免确认旁路并附 `provenanceReason` 审计，同时保留纯自主 D-17 与低危读取不被误杀；
  - `index.html`、`ui-settings.js`、`ui-i18n.js`（中英 7 键对称、`en` 零中文残留）与 `ui-agent-confirm.js` 落地确认弹窗恒显触发者（`[data-agent-field="trigger"]`）与独立未核验观测警示（`[data-agent-field="warn-untrusted"]`），全程纯 `textContent` 防 XSS；
  - 配套 `test/v223c-provenance-wiring.test.js`（**9 项**，独立红队审核 M1–M5 变异 **6/6 捕获**，双仓全量 175 套件 0 FAIL）。
- **独立审核 P2-2 / P2-3 加固（`4e40179` / 公仓 `6a3ecf0`）**：`ui-agent-confirm.js` 的 `buildViewModel()` 将 `ownerDirect` 与 `subject` 分支收紧为四字段对称校验，访客名插值改为 `() => cleanName` 防 `$&` 替换失真；本地 `dist/win-unpacked` 同步重建并通过 `release-check.js`（PASS 13 / WARN 0 / FAIL 0）。
- **延后范围**：`v2.2.3-c` 批 3 / 批 4（HA / ROS2 实体适配器）因无真实硬件继续延后。

### 🩹 主动搭话会话锁自锁修复（2026-12-13，`fix(proactive)`）

- **根因**：`v2.2.3-b` 第 2 批（`18ff021`）在 `main.js:416` 用 `activeConvKind !== null || motionUi.chatBusy === true`
  拦截占线期间的主动搭话；但 `pet.js` 的 `runChat()` 在 `invoke('chat-send')` **之前**会先置位 `busy = true`
  并经 `motion-ui-state` 把主进程 `motionUi.chatBusy` 设为 `true`，导致所有走 LLM 的主动搭话（`idle` 与连戳 `poke`）
  100% 撞上自己刚置位的标记被误判 `skipped: true`，配合 `70b1bdc` 的静默收尾与 90 秒自愈重排，
  形成持续每 90 秒派发 `proactive-offer` 却永不开口的死循环（仅零 LLM 的 `silent_presence` 幸免）。
- **最小修复**：`main.js:416` 删除 `|| motionUi.chatBusy === true`，仅以主进程单一权威会话锁 `activeConvKind !== null`
  做互斥判定并补防自锁注释；`main.js:850` 派发前的 `convBusy` 检查保持不动。
- **回归与变异闭环**：`test/main.test.js` 新增 2 项正反双向回归（99 → **101 项**）：
  ① 前置 `emit('motion-ui-state', { chatBusy: true })` 还原 `pet.js` 真实时序，无人占线时必须正常执行；
  ② 主人对话进行中（`activeConvKind === 'owner'`）并发主动搭话必须 `skipped: true` 且不 `abort` 主人请求
  （用 `callIdx` 区分第 1/2 次流式调用，杜绝变异体 M2 导致悬空 Promise 静默 `exit=0` 漏网）。
  M1/M2 双变异 **2/2 捕获**；主仓本地 `dist/win-unpacked` 同步重建并通过 `artifact-freshness --strict`（`stale=0`）。
  ⚠️ 重启后的真机闭环验收（观察 `agent-audit.jsonl` 停止 90 秒无闭环派发并真实开口）待人工开机确认。

### 🔗 他者来信：三批落地并启用（`v2.2.3-b` / `v2.2.3-c`）

- **第 1 批 · 数据层（`5131c2f`）**：`memory.js` 新增 `sanitizeMessageSender` 快照清洗与
  `formatMessageForModel` 确定性现拼 `[来信·displayName]` 前缀——
  `history[].content` 始终存**纯净原话**，归档与 quote 核验不被前缀污染，
  `msgTokens` 同步计入前缀长度使 30000 token 关窗预算与实际发送体积同源。
  `memory.build()` 新增 `skipReunion / skipVision / skipSandboxRead / skipTicket` 四个显式开关，
  其中 **`skipTicket` 是隐私硬防护**：Ticket 承载主人的未完成事项，
  访客轮次不跳过就等于把私人事务说给第三方。
  收紧 `observeEcho` 判据（含 visitor 身份的消息不消费该一次性槽位）。
  `brain-window-pipeline.js` 新增 `formatSummarySpeaker`，关窗总结不再把访客发言写成「用户」。
  `experience-schema.js` 内联拦截 visitor 冒充 USER 证据（`VISITOR_MSG_NOT_USER_EVIDENCE`）。
- **第 3 批 · UI 层（`5131c2f`）**：`ui-chat-render.js` 识别 visitor 输出 `b-visitor`、
  Unicode 安全首字头像与纯名字 badge（**不含「外部」「来访」等级后缀**——按「单一个人不该是主体」定下的口径）；
  `chat.js` 用 `textContent` 渲染 badge（displayName 属外部可控输入，`innerHTML` 有注入风险）；
  `style.css` 新增左侧青碧色系，与右侧 `.b-user`、左侧 `.b-ai` 三向可区分。
- **第 2 批 · 接线层（`18ff021`）**：`config.js` 新增 `peerGatewayEnabled=false`（**默认关**）
  与 `peerGatewayPort=38741`；`peer-gateway.js` 翻转 `skipTurnsInWindow=false`（访客进 100 轮），
  睡眠态立即 200 返回 `sleeping_bedside` 而**绝不挂起等醒来**（挂起会让客户端超时重试，一条消息进两次）；
  `brain.js` 接通 `peerEnvelope`，睡眠态挂起为 `bedside` 且**绝不触发 `message_wake`**（唤醒是主人的特权），
  跳过 `recordUserTurnAndAllostasis`（保护 `lastUserTurnAt` / `recentGapsMs` 单轨先验）、
  跳过四个 owner 瞬时槽、跳过 agentTrigger 沙盒写提案（**说话 ≠ 替主人在桌面动手**），
  并登记 `pendingVisitorVisit` 供主人重逢时附「这期间 XX 来过 N 次」。
  `main.js` 网关启停严格受开关门控：`false` 时**连 `createPeerGateway` 都不调用**、不绑端口；
  启动失败降级为 `null` 不拖垮桌面主程序；`before-quit` / `SIGINT` / `SIGTERM` 优雅 `stop()`。
  三路共享单飞：主人发言排队、访客遇忙排队、proactive 遇忙**直接跳过**（不排队、不 commit、不记失败审计）。
- **撞锁静默收尾（`70b1bdc`）**：2026-12-04 实测事故——访客占线期间她每 90 秒到点主动搭话，
  连撞 9 次会话锁；主进程按设计返回 `{ok:false, skipped:true, reason:'busy_with_conversation'}`，
  但渲染端没有该分支，掉进「出错了：{error}」兜底，`errorType` 与 `error` 皆空，
  上屏只剩一个空括号。`pet.js` 在 `aborted` 之后、错误兜底之前插入独立分支，
  与 `declined` 同构地静默收尾并**摘掉那条空的「初澜：」节点**
  （否则记录面板会留下一条她从没说过的发言）。
- **发言人切换提醒（`67abf73`，`v2.2.3-c`）**：`brain.js` 新增 `_buildSpeakerSwitchNote()`，
  仅在正常用户轮且上一条非 synthetic/非 bedside 用户发言为访客时，注入切换与 `[来信·名字]` 对照提醒。
  文案沿用仓库既有「用户」称呼、**不含「主人」所有权词**，K=1 挂 `dynamicBody` 尾部，零前缀缓存破坏。

### 🧠 类脑记忆供料修复（`00c3c17`）

- **`SUMMARY_SYS` 骨架漏列 `indexCues` / `schemaUpdates`**，导致 M2（海马概念索引）与
  M3/M4（CLS 语义图式）在真实运行中长期空转——`v2.2.2.2.2` 上线的新架构，
  供给端从没把这两项喂出来。按选项 A 在 `src/brain.js` 的 JSON 骨架补齐，
  **保持 `moodTone` 省略不改**（动它会污染 `v2.3` 的心境采数口径）。
- 新增 `test/v223-summary-skeleton-sync.test.js`（5 项），
  用正则抽取替代手写白名单做**散文 ↔ 骨架 ↔ pipeline 去注释双向校验**，附 3/3 变异自检。
  这类"三处文案必须一致"的骨架，手写白名单迟早会漏，正则抽取才咬得住。

### 🎨 160×200 高清像素立绘与动作系统

- **素体换代与跨屏自适应（`243af3c`，方案 B）**：迁移 160×200 纯净素体
  （含 `(89,63)` `#A86E6A` 泪痣）、L2 半睁/闭眼差分帧与 9 件默认分层散件至 `assets/character/`。
  双层头发保持 9 槽位契约并扩展 `frontFile` / `backFile`
  （`hair_back: 1 < base: 5 < hair_front: 48 < bow: 50`）。
  `render-adapter.js` 支持 `pixelSnap` 跨 DPI 物理整像素吸附与 L2 眨眼帧切换；
  新增纯函数 UMD 模块 `src/pet-display-size.js` 把 160×200 母本与终端 CSS 尺寸解耦
  （1080p@125% 默认 `auto` 精准落 96×120，手机/平板受安全上限保护，预设仅本机保存）；
  **仅物理 ≥1x 整数倍开启 `pixelated`**，其余走平滑缩图。
- **8 态情绪表情与受戳睁大眼仲裁（`62d0015`，P1-①）**：入库 6 张 L2 面部差分帧
  （happy / embarrassed / sad / annoyed / curious / thinking），锁定泪痣与 Chulan 32 色板，
  `sleepy` 复用 `blink_half`、`POKE` 复用 `expr_curious`。
  `_resolveBaseFrameSrc()` 统一仲裁优先级 **`SLEEP > POKE/eye_wide > 眨眼 > 常态情绪`**，
  其中 `happy` 单独防眨眼抽搐。
- **casual / gothic 换装重做与解锁（`c2caba4`，P1-②）**：衣柜全部 14 个 PNG 统一为 160×200；
  清空 `WIP_UNAVAILABLE_PRESETS` 并通过 `catalog().wipPresets` 透传单一事实源，
  **保留 WIP 机制与 i18n 键**供后续扩展。
- **核心动作差分 + DRAG 状态机 + `z=70` FX（`69e4870`，P2-①）**：入库 6 张动作表情差分
  与 8 张 `assets/character/fx/*.png` 透明特效帧；
  `animation-state.js` / `animation-controller.js` 新增高优先级 `DRAG` 状态及 `setDragging()` 接线，
  **保持 `poke()` 动力学与零漂移兼容**；`actionFrameMap` 8 级仲裁与唯一复用 FX 叠层。
- **盖毯/抱枕团子法 SLEEP 与 SIT 歇息（`af25c28`，P2-②）**：入库 6 张姿态道具层
  （`Chulan 32`，`BASE_y = 185`），挂载于安全 Z 序夹缝 **`posePropBack (z=0)`** 与
  **`posePropFront (z=46)`**——天然使 `hair_front z=48` 与黑蝴蝶结 `z=50` 垂于被窝/抱枕前方。
  新增 `ANIMATION_STATES.SIT`（`LOW` 优先级、`bodyTranslateY = 0`）与
  `BehaviorScheduler` 低体能/高疲劳权重调制（最高 2.5×）。
  `SLEEP` 下沉 20% / 素体裁 62% / 隐藏衣物 / 同步下沉 `z=70` Zzz；
  `SIT` 下沉 15% / 裁 33% / 隐藏下装袜鞋；**退出与换装瞬间 100% 清理 `display / clipPath / transform`**。

### 🖥️ 对话独立窗稳定性（Win11 125% DPI）

- **白边裁切、僵死无法关闭、快捷键误触（`69bc65e`）**：`main-window-ipc.js` 新增
  `clampChatBounds` 钳位超界记忆（实测 708×724 这类尺寸），为 `chatWin` 补齐
  `hasShadow:false`、禁最大化最小化、`presentChatWindow` 强制重绘（`invalidate`）、
  `hideChatWindow` 无条件隐藏，以及 `unresponsive` / `render-process-gone` 僵尸窗销毁重建。
  `chat.html` 改为 100% 视口填充（替换 `100vh`）并为 `#chatClose` 显式标注 `no-drag`；
  全局快捷键 `Alt+Shift+C` 改为 `Ctrl+Alt+Shift+C`，**避开 Windows 输入法切换误触**。
- **首次点击弹不出对话窗（`2a61824`）**：`启动Life.vbs` 拉起 `electron.exe` 的窗口参数
  由 `0`（`SW_HIDE`）改为 `1`（`SW_SHOWNORMAL`）——首个 `show:false` 窗口的第一次 `show()`
  会消耗 `STARTUPINFO.wShowWindow` 而保持隐藏；`presentChatWindow()` 增加 `w.isVisible()` 兜底复核，
  首次 `show()` 被吞则立即补调一次。

### 🎛️ 状态机与交互收口

- **SLEEP/DRAG/POKE 竞态与拖拽阈值（`b8c2bdb`）**：`AnimationController` 引入 `_sleepingDesired`
  权威标记，修复 SLEEP 与 DRAG/POKE/`setMotion` 交叉切换回弹竞态，并置 SLEEP 贴底
  （`bodyTranslateY=0`）与 62% 裁剪阈值；`ui-pet-stage` 拖拽触发阈值改为
  **`moved > 6` 才激活 DRAG**、`endDrag` IPC 上报顺序（`activity` 先于 `dragEnd`）、
  同 DPR 跨屏体型复核；隔离 pixel-sprite 分层渲染与旧 CSS 状态动画/染色滤镜叠加。
  `asset-check` 与 `release-check` 升级为对全部 **44 个活跃 `LAYER_ASSETS`**
  （含 fx / props / 双层发丝）的完整性与透明度审计。
- **体型档位迁至悬停滚轮（`5490b94`）**：`src/pet-display-size.js` 新增 `WHEEL_PRESETS` 与
  `stepPreset()`，按当前屏幕与 DPI 实际宽度在既有预设比例间**严格单调**放大/缩小并跳过同宽重复档；
  `ui-pet-stage.js` 为 `#pet` 绑定直接悬停滚轮监听（上滚放大/下滚缩小、120ms 节流、
  菜单/面板/拖拽期守卫），持久化到 `localStorage` 并重算气泡余量；
  从 `index.html` 与 `pet.js` 移除右键菜单「体型」项，**菜单瘦身为 8 项**。

### 🧪 CI 与门禁

- **`release-check.js` 放行 160×200（`4dfea2f`）**：立绘换代后旧尺寸判据把标准立绘与双层换装
  判成不合格，CI 因此连红。更新为放行 160×200 标准立绘与双层换装尺寸。
- **`ui_test.py` 换掉 `wait_for_function`（`91fe041`）**：改为 CSP 兼容轮询，
  修掉 Playwright 在 CSP 页面上等待函数注入被拦导致的 CI 失败。
  ⚠️ 这一笔之前公开库 CI 连挂 5 次（Run `#124`~`#128`），
  `#129`/`#130` 两笔才救回——**不是一次做对的**。

### 📊 门禁规模与实测边界（2026-12-07 阶段记录）

- 测试文件 **174 个**（`test/*.test.js`），`tools/release-check.js` 的
  「测试目录文档覆盖」一项 PASS：全部 174 个均在 `docs/TEST-INVENTORY.md` 登记并标明项数。
- 本轮新增/扩容的套件项数（实测）：`pet-display-size` 15 项、
  `chat-window-stability` 7 → 9 项、`asset-check` 5 项、
  `animation-controller` 39 项、`behavior-scheduler` 26 项、`render-adapter` 29 项、
  `ui_test.py` 187 项。
- ⚠️ **本机（DSH 沙箱）实测边界，如实记录**：174 个套件逐个直跑，
  **167 个通过**；`v211-round2-p1` 的 R2-P1-19a、`v22222-rif-stats-hardening` 的 #15、
  `v23-memory-stats-metabolic-trend` 的 #13 三项非零退出，
  `deepseek` / `docs` / `public-export` / `tmp-hygiene` 四个套件直接 EPERM——
  **全部是沙箱禁止子进程（`spawnSync` 返回 `status=null err=EPERM`），不是断言失败**。
  把这三个失败项底下的工具单独拉出来跑（`tools/memory-stats.js --self-test`、
  `tools/artifact-freshness.js --strict`）均为 exit=0。**「本机能跑通全套」这件事没有被验证**，
  以云端 Linux CI 为准。
- `tools/check.js` 321 个 JS 全过、`tools/asar-check.js` PASS 8 / FAIL 0、
  `tools/artifact-freshness.js --strict` `checked=197 stale=0 missing=0`、
  `test/gate-selfcheck.test.js` 全过。
- `dist/win-unpacked` 已于 2026-12-07 19:39 重建，`app.asar` 内 `ui-pet-stage.js`
  与工作树**逐字节一致**（含滚轮监听与 `stepPetSizePreset`）。
  **便携版 `.exe` / `.zip` 仍是 2026-12-02 的旧产物**，未随本轮重打。

---

## [2.2.3] - 2026-12-03

> **相比 `v2.2.2.2.2.1`**，本版是**对外接口与语音能力的首次开通**：
> 初澜第一次能「说」——接入阿里云百炼 CosyVoice 成为她的云端音色；
> 同时落地他者来信接口的纯离线底座（未接线）。
> 包版本号仍保持 `2.2.2`；注意本版版本号 `2.2.3` **早于**已记录的 `2.3.0`，
> 按**日期**排在前面（读者查的是"什么时候改了什么"，不是"版本号大小"）。

### 🗣️ 语音输出（`v2.2.3-a`）

- **多模式 TTS**：新增 `src/tts-transport.js` + `src/main-tts-ipc.js` + `ui-tts-player.js`，
  支持四档（关闭 / 云端 API / 本地部署 / 浏览器内置）、试听、按句流式播报、双入口 Barge-in。
  凭据走 `cred:tts_api_key` 物理隔离；音频内存流转不落盘。
- **阿里云百炼（CosyVoice）兼容层**：新增 `provider: 'bailian'` 分支，
  走 `/api/v1/services/audio/tts/SpeechSynthesizer`，嵌套 `{model, input}` 请求体。
- **http→https 协议升级**：百炼返回的 OSS 音频链接是 `http:`，
  代码主动升级为 `https:` 后执行全部五层安全校验（实测字节逐字节一致）。
- **`parameters.rate` 语速接通**：实测 `rate` 有效（1.5x 精确 1.5 倍），
  `speech_rate` 被静默忽略；仅在非默认语速时携带。
- **初澜音色定案**：`cosyvoice-v3.5-plus-vd-chulan-5b0a7400...`（F0 185.3 Hz），
  描述词取自她自己的原话「不要尖、不要飘、也别弄得太甜……别替我修平」。
- **音色设计工具**：新增 `scripts/voice/design.js`（不出公开集），
  含纯 JS YIN F0 测高、校准门禁（未校准阻断 create）、A/B/C 描述词模板、`probe-rate` 语速探测。

### 🔗 他者来信接口（`v2.2.3-b`，纯离线）

- 新增 `src/peer-visitors.js` / `src/peer-gateway.js` / `src/peer-mcp-server.js`：
  本地 `127.0.0.1` HTTP+SSE 网关、`visitors.json` 独立访客档案、硬身份信封、FIFO 单飞队列。
- 七项补强：`capabilities` 能力白名单（403 fail-closed）、`kind`+`data` 结构化信封、
  `recordType`/`sourceType` 分层推导、`familiarity` 三档、版本协商（`Life-Peer-Version` + 426）、
  幂等键（`peerId` 命名空间隔离 + 24h 有界 TTL + 在飞 409）、能力自描述。
- **🔴 明确未接线**：`main.js` / `memory.js` / `brain.js` / `experience-schema.js` 零改动。
  **接线严禁先于 `v3.0` 首轮采数完成**（会污染窗口口径）。

### 🧪 三档实测状态（2026-12-03，明细见 `PLAN-v2.2.3` §1.3）

- **云端档 ✅ 端到端可用**：416,346 字节 WAV；渲染层 `<audio>` 实测播到 `ended`（9.439955s）。
- **浏览器档 ✅ 已实测出声**：本机 3 个中文语音包（Huihui / Kangkang / Yaoyao，全本地合成），
  经真实 `ui-tts-player.js` 的 browser 后端朗读，回环录音取证 F0 中位 204.3 Hz、语音活动段 5.2s。
  **音色是否自然需人耳**，脚本只能证明"有语音"。
- **本地档 ❌ 未实测**：本机没有在跑的本地 TTS 服务（43 个监听端口逐个 `POST /v1/audio/speech` 无一返回音频）。
  代码就绪、未验证，**不为此临时装服务**。
- **⚠️ 已知边界**：百炼返回的 WAV 头 RIFF/data 长度是占位值（`0x7FFFFFBF` / `0x7FFFFF9B`），
  `ffmpeg` 报 `Packet corrupt`；Chromium `<audio>` 容忍它，**换任何 ffmpeg 系后处理会踩坑**。
- **已修**：`tts-transport.js` 新增 `fixWavHeader`，百炼分支返回前修正长度字段（只改头、不动音频字节）。
  验收判据是 **ffmpeg 认不认**：修正后 `ffmpeg -v warning` 的 `Packet corrupt` 与
  `Estimating duration from bitrate` 同时消失，解码采样数前后一致。
  ⚠️ **`-v error` 抓不到**（修正前后都 exit=0、stderr 为空），用它验收会假绿。

### 🧪 门禁规模

- 已标项数门禁扩展至 **165 个套件**（`executed=165`）：
  `v223a-tts-transport` 48 项、`v223a-tts-wiring` 25 项、`v223b-peer-foundation` 47 项。
- **立下新规矩**：对接外部 API 的模块，必须有一条**用真实返回样本做 fixture** 的测试。
  起因：`c227889` 的 36 项测试全绿但功能全废——mock 是照着代码期望编的，不是照着真实返回编的。
- **WAV 假头修正的 6 条断言经变异测试验证**（5 个变异体全部被捕获）：
  其中一个变异（「data 一律写文件剩余字节」）第一版**漏网**，原因是那条测试构造走了幂等早返回、
  根本没执行写入分支；改用「data 正确 + RIFF 错误」的构造后才咬住。

---

## [2.3.0] - 2026-12-02

> **相对 `v2.2.2.2.2.1`**，本版是 **`v2.3` 主体性方向的收缩收口**，不是新功能版本：
> 原「三阶段主体论」经源码核验后收缩为 **一个只读观测出口 + 两条伦理/工程红线 + 一份延后清单**。
> **零 `src/` 改动、零运行时行为变化**；包版本号仍保持 `2.2.2`，产物文件名不变。

### 📊 只读观测：`memory-stats` 第 6 块「跨窗代谢一阶差分」

- **`tools/memory-stats.js`**：新增 `analyzeMetabolicTrend()` 与报告第 6 段。从
  `experiences.jsonl` 的 `internal_regulation_snapshot` 取数（**不读**运行态
  `internal-regulation.json`），按合法正整数 `windowNo` 以 `(payload.timestamp, 出现顺序)`
  取末条去重；跳号断开**不计入差分**并计入 `gapCount`；`energy` / `restPressure` / `arousal`
  附带 `deltaHours` 与每小时变化率；`mood` 净注入**剥离 48h 半衰期**近似估算
  （`warmth` / `stillness` 同一 `factor`，受 `SLEW_MAX=20` 与 `[0,100]` 截断影响可能偏小，
  已在 `caveat` 写明）；排除关窗时已熄灭的 `approachingOverload`。
  **零阈值常量、缺省不伪造 0**（`NOT_FOUND` / `NOT_ENOUGH_SAMPLES`）。

### 🔴 两条红线（写进计划文档与后续代码注释）

- **不做「意识感」表演层**：Hirschhorn 2026（外部归因分簇、主观不可决断）→ Butlin et al. 2023
  （有科学指标清单可对表，当前架构对不上）→ Birch 2024（边界不确定时按预防原则克制），
  三篇构成三角论证，堵住「反正判不了所以随便」的误读。
- **不构造也不主张现象体验**：Metzinger 2021 原文主张到 2050 年暂停合成现象学，
  禁的是「造意识」而不只是「造痛苦」；本系统所有负面状态**仅作功能调节记账**，
  严禁为「更真实 / 更感人」诱导受苦表演。

### ⏳ 明确延后 / 砍掉

| 项 | 处置 | 理由（源码实证） |
|---|---|---|
| 归属度 `ownership` | **砍掉** | `EngramTrace` 一窗一条无唯一归属（`memory.js:1852-1874`）；`updateOnActivity` 已在非文本层分流物理交互；`SOURCE_TYPES` 只是认识论来源而非经历主语 |
| 状态连续性 | **砍掉** | 已在 `subject-state.js:43,50` 落地为 `self_continuity` |
| `allostatic load` | **延后** | 依赖「基线」定义，无真机分布必然拍脑袋 |
| 叙事层（原阶段三） | **不立项** | 缺乏可观测判据 |
| 运行时接入（`behavior-scheduler` / `salience`） | **延后** | `computeEncodingSalience` 已吃 `arousalVariance`+`windowTension`，现改动会污染 `v3.0` 冷启动基线 |

### 🚦 回归闸门：Batch 3 的 C0–C4 五条可查判据

「等数据」不是判据而是拖延，改为可当场查证的五条：
`C0` 真机跑满 1–2 周且 M1–M5 首次上线 · `C1` `deltaHours.p50` 回到窗口尺度（⚠️ 首次实测
**1038 小时 ≈ 43 天**，那一刻差分测的是时间不是代谢）· `C2` `sampleCount ≥ 30`
· `C3` mood 净注入 `count ≥ 30` · `C4` 阈值带确实把真实波动压成了同一句话。
**凑齐前不动 Batch 3；凑齐后先出书面结论再拍板，不直接改代码。**

### 🧪 门禁规模

- 已标项数门禁扩展至 **162 个套件 / 5886 项断言**（`test/docs.test.js` 全量
  `executed=162` 0 FAIL）；本轮新增 `test/v23-memory-stats-metabolic-trend.test.js` 13 项
  （含 4 窗手算精确正对照、`factor=1` 反向判别力、缺口不跨差、同窗取末条、状态码诚实、
  时钟回拨零 `NaN`、严格只读且不读 `internal-regulation.json`、CLI 端到端）。

---

## [2.2.2.2.2.1] - 2026-12-02

> **相对 `v2.2.2.2.2`**，本版是**纯工程债收口**：不依赖真机数据、不改任何记忆行为，
> 因此不影响后续真机基线的可比性。包版本号仍保持 `2.2.2`。

### 🔧 A4 四项路由韧性

- **A4① `localOfflineNotice` 冷却恢复时机**：`circuit-breaker` 新增只读 `isCoolingDown()`
  （`state === 'open' && now() < cooldownUntil`），`fallback-adapter.isPrimaryDegraded()`
  改用它——消除「冷却刚好到期、即将发起 half-open 云端探测」那一轮**仍误报降级**、
  导致她对自身状态说假话（「我现在只能本地陪着你了」而实际走云端）。
- **A4② `Brain.ask()` 入口 `requestWindowNo` 快照**：此前同一轮内 `windowNo` 现取 5 处，
  中途关窗会让同一次联想**跨两窗记账**、同窗防洪门禁失效。改为入口冻结单一快照。
- **A4③ `readBodyCapped` 字节口径**：已在 `20828e6` 修复，本批仅补回归；
  `stt-transport` 的 `readSttResponseCapped` 仍是独立实现，**未合并**（已知边界）。
- **A4④ `Brain.refreshConfig()` 重建**：按真实路由/熔断键重建 adapter 与熔断器，
  在飞请求时挂起、流式 `finally` 补建；`apiKey` 保留。

### 🧷 8.8 CI Actions SHA

- `ci.yml` 5 处 action 钉死为支持 Node 24 的 40 位 SHA，双 Job 一致；
  `engines.node` 同步抬至 `>=22`（Node 20 已 EOL）。

### 🧪 门禁规模

- 新增 `test/v2222221-brain-routing-hardening.test.js` 16 项；全量门禁当时为 `executed=161`。

---

## [2.2.2.2.2] - 2026-12-02

> **相比 `v2.2.2.2`**，本版在 `v2.2.2` 底座上完成 **类脑记忆架构升级（M1–M5 与三项零 API 神经科学补充）**、**两轮联合深度审计收口（R1–R8 与 R4 配额保护/`reset()` 水位回归补齐）** 以及 **CI 依赖审计修复与全链路门禁闭环**。包版本号仍保持 `2.2.2`（严守 3 段 SemVer —— `npm ci`、`electron-builder` 与 `tools/release-check.js` 均按 3 段校验），仅以 Annotated Tag 与 GitHub Release 区分本修订，产物文件名保持 `Life-2.2.2-*`。

### 🧠 类脑记忆架构升级（M1–M5 与三项零 API 神经科学补充）

- **M1 突触标记与回溯捕获（`src/memory-dynamics.js` / `src/memory.js`）**：接入高唤醒/认知张力/惊讶度编码显著性计算与邻窗回溯捕获（上限 `+0.16`），将 `computeWindowArousalTrajectory` 与 `evaluateDreamGate` 前移至 `closeWindow()` 前对齐 `lastSurprise`；补充高显著性前向敏化（`+0.04` 与时间邻接边）及清醒打标接入 `consolidateByDream` 优先巩固。
- **M2 海马概念索引二分图与防饱和（`src/engram-graph.js`）**：建立窗口概念索引二分图与 2 跳扩散唤醒（`takeAssociativeCue()` 一次性挂接 `user` 尾部并与 `involuntarySnippet` 互斥防双挂尾）；叠加 `1 / ln(e + degree)` 概念 IDF 阻尼防 Hubness 垄断、2 字中文扫描、接近 `MAX_EDGES=500` 时的 SHY 近似温和压缩；接通 `path-dependency.js` 第 5 维 `Memory Accessibility` 实验分化观测。
- **M3 / M4 CLS 语义图式与四重 PE 再巩固门禁（`src/memory-schemas.js`）**：实现单窗隔离提案、二次同化入视野（挂载于 `windows < schemas < curiosity < wardrobe`）与星形胶质资格迹 6 窗 TTL 自动过期；落地「已入视野 (`ACTIVE && assimilationCount >= 2`) + `checkMessageReference` 真实消息引证 + PE 四区间分流 + 开关」四重失稳门禁，`schema_reconsolidation` 同步登记四方白名单并严禁污染 `FACTUAL_RECORD_TYPES`，兼容离线 Replay；完成 `observability` 只读零正文观测与 `ui-i18n` 双语对齐。
- **M5 关窗同拍温和抑制与崩溃幂等收尾（`src/brain-window-pipeline.js`）**：理顺预期结算（`moot`）、图式取代（`supersededWindows`）、温和抑制（单次 `* 0.85`、下限 `0.50`、仅抑制不被任何其他 `ACTIVE` 图式或 `open` 预期引用的窗口）与 `decayAll()` 的同拍执行顺序，消除滞后一窗问题；在 `windowArchivePayload` 持久化可选 `indexCues` / `schemaUpdates` 保障崩溃幂等收尾，并将 5 项实验开关纳入 `config.js` 与 `experiment-types.js`（`baseline` 强制全关）。

### 🔍 联合深度审计收口（R1–R8 + 最终补齐）

- **R1–R8 闭环**：修正 `computeEncodingSalience` 为 `0.10 + 0.25 * (...)`（边界 `[0.10, 0.35]`）；`closeWindow()` 已有同窗摘要时保留原记录绝不覆盖，配合 `lastRegisteredWindow` 防同窗重入重复建 trace；按真实文本校准 `computeSchemaPeScore`（`base=0.15`、反差 `0.45`）并补 `bigramJaccard >= 0.90` 短接同化守卫；`revise`、`supersededWindowsSet` 与 `decayAll` 全链路保护当窗 `winNo`；缺省 `indexCues` 时跳过建索不灌 3-gram 碎片；`matchIndexedConcepts` 对纯 ASCII 词启用无 `i` 词边界正则防子串误命中；`stableUserFacts` 在数组层精准过滤活跃图式原文并在关窗 prompt 加防抄写约束；`path-dependency` 回放尊重正整数 `item.windowNo`。
- **最终补齐（`src/memory-schemas.js` / 边界注释 / 回归测试）**：补齐活跃图式超 12 条配额淘汰对当窗新建草案（`createdWindow === winNo`）的排除保护与优雅降级注释；补齐 `src/memory.js:1800` 幂等重入假设注释与 `src/path-dependency.js:650` 水位推进注释；新增 `memory.reset()` 后 `lastRegisteredWindow` 归零及满配额 W20 草案保护回归断言。

### 🛡️ CI 依赖审计修复与云端门禁首次全绿

- **依赖安全清零（`package-lock.json`）**：以无 `--force` 的 `npm audit fix` 清零全部 `high` 与 `critical` 告警（`cross-spawn` `7.0.6 → 7.1.2` 消除命令注入漏洞，`electron-builder` 顺滑升级 `26.15.3 → 26.18.1`）；将 `tar` 由 `7.5.22` **刻意降级至 `7.5.21`** 规避 `>=7.5.22 <8.0.0` 的 `UnpackSync` 回归（`GHSA-25mm-r35j-6hgm`）；剩余 6 条 `moderate` 均属构建链 `minimatch`（不进入发布产物）。
- **云端 CI 闭环**：中断公开库此前连续 8 次 CI 失败，`test` 与 `package-closure`（含 `tools/asar-check.js` 与 `tools/artifact-freshness.js --strict`）在 Run `#46774527925` 首次全绿通过；`.github/workflows/ci.yml` 补充本地 `npmmirror` 与 `--audit-level=high` 语义注释。

### 📊 门禁规模

- 已标项数门禁扩展至 **159 个套件 / 5835 项断言**（`test/docs.test.js` 全量执行 `executed=159` 0 FAIL，含 `ui_test.py` 171/171；本轮新增 `test/v22222-stc-hippo-index.test.js` 23 项与 `test/v22222-cls-reconsolidation-gate.test.js` 17 项，同步调整 `test/recovery.test.js` `P1-5` 适配 R2 同窗幂等不覆盖语义；详见 [`docs/TEST-INVENTORY.md`](docs/TEST-INVENTORY.md)）。

---

## [2.2.2.2] - 2026-12-01

> **相比 `v2.2.2`**，本版是 **安全与可靠性修订版**（不升 `v2.2.3`：无新增能力、无架构变更，只有审计收口）。两轮全库深度审计共收口 **12 项 P1 + 25 项 P2/P3**，全部补齐正反例回归测试。包版本号仍为 `2.2.2`（严守 3 段 SemVer，`npm ci` / `electron-builder` / `release-check.js` 均按 3 段校验），仅以 Tag 与 Release 区分本修订。

### 🛡️ 主进程安全、Agent 事务与归档完整性（Batch A）

- **批量结构操作执行期授权修复**：`workspace.mkdir` / `move` / `remove` 传 `targets` 而省略顶层 `scope` 时，`ControlledAgentExecutor` 曾拿空串调 `policy.authorize('')` ⇒ 恒 `AUTHORIZED_REJECTED`（建案与确认都成功，用户点了【授权】却永远执行不了）。改为 `!hasTopScope` 时以 `structureEntries[0].src` 取顶层授权，后续逐项全量授权校验与 `realpath` 沙盒边界**零放宽**。
- **非写能力失败自动撤权**：撤权逻辑原整段包在 `if (snap)` 内，而只有 `workspace.write` 会写 `contentSnapshotStore` ⇒ `remove` / `move` / `read` 失败时授权未被撤销，120s TTL 内可重放。补 `else if (!notYetAuthorized)` 分支，判据与写路径逐字一致（`NOT_CONFIRMED` 仍绝不撤权）。
- **删除重叠路径去重**：`_collectRemovePlan` 新增整批共享 `seen` 集合（归一化绝对路径 + win32 小写），父子重叠 target 任意顺序均只删一次，杜绝中途 `ENOENT` 造成"删了一半就停"。
- **事务回滚异常统一封装**：`WriteTransactionManager.rollback()` 遇 `ENOSPC` / `EPERM` / `EACCES` / WAL 写失败时，原样穿透的错误码（无 `ROLLBACK` 字样）被上层误判为"可重试 I/O 故障"而保留脏态授权。改为白名单原样重抛（`BACKUP_MISSING` / `ROLLBACK_HASH_MISMATCH` / `/ROLLBACK/i`）、其余统一包成 `ROLLBACK_FAILED` 并挂 `cause`。
- **跨域写凭据失败配置回滚**：`connections:update` 同时提交新 `baseURL` 与新凭据时，凭据写失败曾直接返回错误而不回滚配置 ⇒ 连接已指向新端点、磁盘仍留旧 Key，下次测试/激活会把旧密钥发去新端点。改为更新前快照 `prevConn`、失败即回滚配置，回滚亦失败时 **fail-closed 删除旧凭据**。
- **归档读盘瞬态异常 fail-closed**：`readAllWithDiagnostics` 的 `catch` 曾返回 `{ records: [], skippedCount: 0 }`，与"空归档"形状完全相同 ⇒ `EBUSY` / `EACCES` 时被当成空归档续写，向已有文件追加 `archiveSeq: 1 / prevHash: 'GENESIS'` 并覆写 `.anchor.json`。新增 `readError` 字段并优先拦截为 `ARCHIVE_READ_FAILED`。
- **孤立锚点与损坏锚点分报**：记录被清空而 `.anchor.json` 仍在时曾判 `valid: true` 续写新链，现分别报 `ARCHIVE_ANCHOR_WITHOUT_RECORDS`（记录丢失）与 `ARCHIVE_ANCHOR_CORRUPTED`（锚点损坏）——两种成因处置完全不同故不合并。
- **`anchorRaw` 缓存修复**（关联 P3）：`_appendCache` 回填漏 `anchorRaw`，导致缓存**一次都不命中**（每次 append 全量读盘 + 全链重算哈希）。
- **异步 Replay 兼容 legacy**：`_executeReplayTask` 裸调 `validateArchiveRecord` 未传 `allowLegacy`，含 v0.9.3 / v0.9.4 旧记录时恒报 `MISSING_OR_INVALID_SCHEMA_VERSION` 触发 Fail-Stop，使 `isLegacyAdaptedRecord` 分支成为死代码。改为与 `ArchiveIntegrityService.checkRecords` 同源的两段式判据，并显式排除 `LEGACY_UNKNOWN`。

### 🔌 本地 SLM 隔离、遥测计费与前端主路径（Batch B + 尾项）

- **免密本地主端点放行**：`Brain.prototype.ready` 原仅判 `!!cfg.apiKey`，而 `connections.js` 与 `openai-compatible-adapter.js` 均放行免密本地端点（Ollama）⇒ 本地连接测试通过、热切换成功，一开口却抛「还没填 API Key」。改为放行 `provider === 'local'` 或 `providerFor(baseURL) === 'local'`，公网空 Key 仍 `false`。
- **自主拟稿双过程隔离**：`askForSelfNote` / `askForObserverJournal` / `askForProposalContent` 三处 `api.complete()` 漏传 `allowLocalFallback`，云端降级时会用本地 SLM 生成正文并写进沙盒、下次关窗永久铸入 `experiences.jsonl` 与 `growSelf`。三处补齐同一配置开关，并将 `fallback-adapter.complete()` 本地回落门禁改为 **fail-closed**（仅显式 `allowLocalFallback: true` 才放行）；`stream()` 保持原样（离线轻陪伴的设计本意）。
- **`LOCAL_FALLBACK_DEFERRED` 与真实异常区分**：`askForProposalContent` 原将它归入通用 `EXCEPTION`，排障时无法与真实网络/代码异常区分；现单独识别。
- **全链路计费按实际执行者**：`stream()` 与 7 处 `complete()` 调用（chat / merge / growth / summary / dream / 三处自主拟稿）统一透传 `executedProvider`，回落至本地或第三方时不再按主 Provider 单价记账；成本与命中率统一经 `normalizeUsage` 取值，OpenAI `prompt_tokens_details.cached_tokens` 正确计入缓存命中。
- **衣橱重新穿戴修复**：`planOutfit` 只遍历基础槽（`socks / dress / top / bottom / outerwear / shoes`），对 `hair` / `hairAccessory` / `accessory` 恒返回空计划 ⇒ 这三类脱下后**在 UI 里永远无法重新穿上**。改为仅互斥槽位走 `planOutfit`，其余直接 `wardrobeSet`。
- **框选窗防锁屏兜底**：`mouseup` 内 `capture` / `stage` 无 `try/catch/finally`，任一 reject 即跳过 `finish()` 导致全屏透明窗永久滞留；且 `finish()` 同步调用异步 `closePicker()` 后立刻置 `viaIpc = true`，异步 rejection 永远进不了 `window.close()` 兜底。改为整段 `try/catch/finally` + `Promise.resolve(...).catch()` 兜底。
- **确认卡片联动扩窗与运动暂停**：未打开面板时弹高危确认卡，`showAgentProposal()` 未触达 `syncPanelViewport()` / `syncMotionPriority()` ⇒ 窗口停在 `256×320` 裁切卡片正文，且桌宠在用户审阅授权期间继续满桌面游走。新增卡片显隐信号与宿主联动，扩窗判断纳入 `#agentConfirm`。

### 🧩 轻量可靠性与 UI 打磨（Batch C）

- **空根白名单 fail-closed**：默认事务管理器 `validateTarget` 在未配 `roots` 时曾 `return true`（"哪儿都能写"），与 `_scopeAllowed` 的 `return false` 口径相反 ⇒ 改为 `false`。
- **`followSymlink` 白名单防绕过**：`PermissionPolicy._scopeAllowed` 曾在词法路径比对**之前** `return true`，使白名单形同虚设（实测沙盒外路径 `allowed: true`）；移除该短路，符号链接物理边界由执行器 `realpath` 强校验独立负责。
- **`ObservationLog` 内存上限**：盘上按 `maxLines` 轮转而内存数组只 push 不裁，观察档长期运行导致进程常驻内存无界增长；改为同尺裁剪。
- **Genesis 锚点损坏优先判定**：锚点文件读坏时 `anchor` 与 `genesis` 同为 `null`，曾先命中"旧版未记录 Genesis"分支（良性 `UNCERTIFIED`）而被静默放过；现将 `corrupt` 判定前置为 `INVALID`。
- **`DeferredWriter.flush()` 失败重排**：`flush()` 开头 `cancel()` 清掉定时器，失败时只恢复 `_dirty` 而不重排 ⇒ 数据永久停在脏状态，直到下次 `markDirty`。改为按指数退避重排。
- **`EngramGraph` 停用读隔离与逆序窗口守卫**：`getEdge` / `getStats` 在 `enabled === false` 时仍返回内存旧边（`setEnabled(false)` 刻意不清 `edges`）⇒ 基线/消融组读到实验组图谱；现停用态返回空。`recordCoactivation` 原仅判 `=== curWin`，逆序窗口输入会把 `lastCoactivatedWindow` **倒退**（衰减时间基准），改为 `curWin <= prev.lastCoactivatedWindow` 即拒。
- **`observability` 三项对齐**：`memory.relation.reusedWords` 判据读 `uses[]`（该字段建条目时为空数组且再无写入）⇒ 该数字曾恒为 0，改读词表真实维护的 `weight > 1` 或 `lastUsedWindow > windowNo`；`vitals.mood` 的 `range` 由 `[-100, 100]` 修正为 `[0, 100]`（与 `REGULATION_BOUNDS` 一致）；`phenotyping.canalizationDamping` 裸调 `computePlasticityMultiplier`（默认 `enabled: true`），在 `baseline` 或 `biographicalCanalization === false` 时仍报 0.63 这类**生产路径并未发生**的效应，现按实验开关取值（关闭时报 `1.0`）。
- **`budget-guard` 缺省 `max_tokens` fail-closed**：已配 `budgetMaxOutputTokens` 却未传 `maxTokens` 时 `per = 0` ⇒ `worstCase = 0` 直接放行无输出上限的请求；现返回 `MAX_TOKENS_UNSPECIFIED`（未配置预算时仍不设限，不误伤默认路径）。
- **流式异常清理**：`parser.feed` 抛 `ResponseTooLargeError` 时未 `ctrl.abort()` 掐断底层连接（上游继续推流至空闲超时）；且 `streamError` 已置后仍无条件 `feed(tail)` + `flush()`，可能用新异常覆盖原始错误。现即抛即断，且错误已定时跳过尾巴处理。
- **CSV 导出保留原文**：`setOut` 对非 JSON 文本插双换行（预览行距），而保存/复制读 `out.value` ⇒ 落盘 CSV 每行夹空行，且 RFC 4180 的引号内换行被 `split` 劈开。改为 `rawExportText` 存原文、保存与复制一律用原文，行距交由 CSS。
- **轨迹 SVG 四边界**：乱序点直接拼 `<path>` 画出折返折线（视觉上像"她退回过"，是错误事实）；全空数据仍画标着 `-10~10` 的假坐标轴；单点（`minW === maxW`）紧压左 Y 轴且 X 轴左右打两个相同 `W#n`；`PAD_L = 34` 装不下负浮点刻度被 `viewBox` 裁切。现按 `windowNo` 升序、全空态渲染空文案、单点居中且只打一个标签、`PAD_L` 放宽至 `44`。
- **Replay 轮询代际锁**：`replayPollingStopped` 曾是 `startReplay()` 局部变量而 `stopReplayPolling()` 只 `clearTimeout`，in-flight `await replayStatus()` 返回后仍会 `setTimeout` ⇒ 关面板后轮询复活或双轮询并存。改为闭包级 `replayPollGen` 代际号，`await` 前后均校验。
- **对话流式期 DOM 保护**：`onBedsideUnreadOnWake` / `onChatFailed` 在 `busy === true` 时仍调 `renderChat()`（内部 `chatList.textContent = ''`）⇒ 销毁正在接收 `onDelta` 的 `streamNode`，后续流式文字全写入孤儿节点。改为 `busy` 时只更新 `chatNotice`，由 `submit()` 的 `finally` 统一重绘。
- **资产门禁补全**：`src/asset-check.js` 的清单仍是大图时代形状，遗漏像素模式**实际加载**的 `base_pixel_chibi.png` 与 `anim/{idle,walk,idle_base,walk_base}` 各 4 帧（共 17 项）⇒ 打包漏文件时启动检查仍报"资源齐全"。现全部纳入。
- **双语与多窗同步**：`ui-i18n.js` 补 `obs.groupCount`（英文模式原恒回落中文「N 项」）与 `research.trajectory.noData`；`pet.js` `updateMenuI18n` 的 `menuActs` 补 `vision: 'vision.menu'`（该键双语早已存在，只是映射表没登记，属"翻译在但没人调用"）；`chat.js` 监听 `storage` 事件跟随主窗语言（独立窗关闭仅隐藏不销毁，原永久滞留旧语言）。

### 📊 门禁规模

- 已标项数门禁扩展至 **157 个套件 / 5795 项断言**（`test/docs.test.js` 全量执行 `executed=157` 0 FAIL，含 `ui_test.py` 171/171；本轮新增 `v222-batch-ab-remediation` 59 项、`v222-batch-c-remediation` 28 项、`v222-followup-polish` 63 项；详见 [`docs/TEST-INVENTORY.md`](docs/TEST-INVENTORY.md)）。
- 两处既有测试的不成立断言一并更正，并在测试内留档理由：`v22b-phenotyping-trajectory` 2.3（原把"面板报了生产未发生的阻尼"钉成预期，项数 16→17）、`v211-round2-p1` R2-P1-17（原固定切 4000 字符，函数实有 5.7k，补注释即误红；改为按函数边界切片）。

---

## [2.2.2] - 2026-11-27

> **相比 `v2.1.2`**，本版完整收官 `v2.2` 系列四个演进里程碑（`v2.2-a / b / c` 与 `v2.2.2`），围绕共激活联想记忆、认知觅食、能动性表型观测、本地 SLM 离线轻陪伴与互惠关系锚定构建闭环，并保持零运行时依赖与前缀缓存不变式。以下按子里程碑归纳：

### 🧠 共激活记忆图谱与精准度加权认知觅食（v2.2-a）

- **赫布共激活联想图谱（`src/engram-graph.js`）**：实现纯本地共激活记忆图谱，支持记忆激活扩散与联想唤醒；在 `Memory.closeWindow()` 与同刻执行 `decayAllEdges`，并在 `Memory.flush()` / `Memory.reset()` / `syncWindowExperimentSnapshot()` 补全图谱持久化与基线隔离契约，纳入 `src/experiment-types.js` 白名单。
- **精准度加权认知觅食与防泄露防线**：拆出 `lastMentionedWindow` 专做同窗去重、将 `curiosityQueue` 触及统计移出 `topN <= 0` 守卫、确保 `lastWindowTension` 前移与 peer 确定性排序；`test/internal-scalar-leak-capture.test.js` 补全 `edgeWeight`、`epistemicGain`、`mentionCount`、`associativeScore` 禁词及罕见浮点哨兵实测端到端零泄漏。

### 📊 能动性表型审计与双尺度历时看板（v2.2-b）

- **只读表型观测与轨迹可视化**：`src/research-query.js`、`src/research-service.js`、`src/observability.js` 与 `ui-research.js` 落地只读能动性表型观测指标与短/长双尺度历时轨迹图表；`buildTrendSvg` 调整左边距 `PAD_L = 34` 并以原生 SVG `<text>` 渲染纵轴 `yMax`/`yMin` 与横轴 `W#minW`/`W#maxW` 刻度（全程零 `innerHTML`），同步在 `ui-i18n.js` 补齐中英双语字典。

### 🔌 本地 SLM 原生探活与离线轻陪伴容灾（v2.2-c）

- **双过程容灾隔离（`src/local-probe.js` / `src/brain.js`）**：新增本地模型端点原生探活服务 `src/local-probe.js`，接通离线轻陪伴双过程容灾链路，云端不可用时自动在安全边界内降级轻陪伴且绝不伪造高阶认知演化；`src/brain.js` `growSelf()` 捕获 `LOCAL_FALLBACK_DEFERRED` / `deferredByLocalGuard` 时输出中文暂缓日志并返回 `0` 保持数值契约一致。

### 🤝 互惠关系锚定与文档架构对齐（v2.2.2）

- **互惠关系锚定（`src/memory-relational-anchor.js`）**：从高频稳定称呼（`nicknameCount`）与已结算互惠预期（`reciprocityCount`）沉淀最多 5 条只读关系锚点（`relationalAnchors: []`），`formatRelationalAnchorsBlock` 明确区分 `[兑现事实]`（fulfilled）与 `[偏差事实]`（broken），`note` 为空时省略 `→` 且绝不向模型输出 `anchorWeight`/`id`/`messageId` 等内部字段；历史条目缺失 `outcome.resolvedWindowNo` 时按 `entry.windowNo → closedWindowNo` 兜底。
- **关窗双点幂等刷新与观测齐备**：在 `Memory.closeWindow()`（紧接 `refreshLexiconDynamics()` 之后）与 `src/brain-window-pipeline.js`（全部 `addLexicon` / `addExpectation` / `resolveExpectation` 结束后、`memory.save(true)` 之前）实施双点幂等刷新；`src/observability.js` 新增只读 `memory.relationalAnchors` 计数，`ui-i18n.js` 同步补全 `obs.memory.relationalAnchors`、`obs.field.nicknameCount` 与 `obs.field.reciprocityCount` 中英词条；`test/internal-scalar-leak-capture.test.js` 补齐 `anchorWeight` 哨兵。
- **文档架构地图收口**：`docs/ARCHITECTURE.md` 按仓内真实文件名补齐全部模块（含 5 个 `main-*-ipc.js`、拆分后的 `brain-*`/`memory-*`/`ui-*`、`engram-graph.js`、`memory-relational-anchor.js`、`local-probe.js` 等），并为 8 个契约/研究储备模块统一加注 `（契约/研究储备）`。

### 🧪 门禁规模

- 已标项数门禁扩展至 **154 个套件 / 5644 项断言**（`test/docs.test.js` 全量执行 `executed=154` 0 FAIL，含 `ui_test.py` 171/171；详见 [`docs/TEST-INVENTORY.md`](docs/TEST-INVENTORY.md)）。

---

## [2.1.2] - 2026-11-27

> **相比 `v2.1.1`**，本版完成四大核心大文件的工程化拆分解耦（新增 **16 个内聚模块**），并完成全仓安全边界、热切换状态一致性、核心生命记忆可靠性与高负载 CI 门禁稳定性的系统性收口。以下按模块边界归纳：

### 🧩 核心架构解耦拆分（16 个新模块）

- **主进程 IPC 按职责拆分（5 个新模块）**：将原 `main.js` 内的窗口控制、视觉/框选、STT 语音、连接配置与研究面板 IPC 拆分为 `src/main-window-ipc.js`、`src/main-vision-ipc.js`、`src/main-stt-ipc.js`、`src/main-connections-ipc.js` 与 `src/main-research-ipc.js`。
- **生命与记忆领域服务抽离（7 个新模块）**：将记忆管理与大脑主循环拆出 `src/memory-cache.js`、`src/memory-lifecycle.js`、`src/memory-self-note.js`、`src/memory-window.js` 与 `src/brain-telemetry.js`、`src/brain-window-pipeline.js`、`src/brain-dream-cycle.js`，主干职责更清晰。
- **渲染界面与打包闭包同步（4 个新模块）**：将前端大脚本拆分为 `ui-pet-stage.js`、`ui-wardrobe.js`、`ui-settings.js`、`ui-research.js`；全部 16 个新模块已完整纳入 `index.html`、`electron-builder.yml`、`tools/asar-check.js`、`tools/artifact-freshness.js`、`tools/public-export.js` 与 `tools/release-check.js` 闭包校验。

### 🛡️ 安全边界、热切换与核心可靠性加固

- **网络 SSRF 与渲染安全边界**：`src/provider-policy.js` 补充 `/^::ffff:a9fe:[0-9a-f]{1,4}$/` 正则，拦截 Node `new URL()` 将 IPv4 映射地址归一化为 `a9fe` 导致的元数据端点绕过；`src/main-vision-ipc.js` 将 `pickerWindow` 探测提前至主进程装配期注入并保持 fail-closed 通道拦截；`src/agent-executor.js` 对执行失败返回体 `detail` 补齐 `redactSecrets(...)` 脱敏；新拆分主进程 IPC 统一补齐 `opts === null` 守卫防未捕获 `TypeError`。
- **热切换状态一致与传输定时清理**：`main.js` 与 `src/agent-ipc.js` 将 `TicketStore` 传递改为 `getTicketStore` 动态 getter，彻底消除 `config-set-key` / `connections:activate` 热重建 `Brain` 后的新旧实例分裂；`src/openai-transport.js` 在 200 OK 返回路径前显式调用 `clearFallbackTimer()`，防止流式读取阶段被残留定时器误掐断。
- **核心生命记忆与研究导出修复**：`src/brain.js` 与 `src/brain-window-pipeline.js` 修复归档恢复后重算 `refreshDeepHorizon()` 与正确读取 `memoryActiveThreshold` / `memoryFadingMaxChars` 同步，`_applySelfNoteTraitHints()` 校验证明更新返回值并在成功后裁剪持久化背书；`src/experiences-archive.js` 改用 `.anchor.json` 字节比对并在 `appendRecoveryAudit()` 后清理 `_countCache`；`src/research-query.js` 保留缺失状态轨迹值为 `null`（不再补零）且在记录过滤时放行顶层 `windowNo === null` 让内层 `stateChanges` 精确命中。

### 🖥️ 交互细节与 CI 门禁稳定性

- **交互与行为细节收口**：`main.js` 批量 `move`/`remove` 确认框补充 `targets` 摘要展示；`ui-pet-stage.js` `visibilitychange` 恢复动画改读 `dataset.motionState` 避免行走切回误落回 `idle`；`src/brain-window-pipeline.js` 向 `_dreamCycle` 透传 `sleepStartTime`；统一 `src/brain-telemetry.js` 引用与 `src/archive-integrity.js` 诊断边界。
- **消除高负载 CI 竞态与增强失败回显**：`test/brain.test.js` 用例 5.5/5.6/5.7 由 `sleep(50/60)` + delay 改造为本地假服务确定性 Promise 门控；`test/docs.test.js` 在子套件失败时自动缩进回显 `FAIL`/`Error:` 明细行，便于 CI 日志直接排障。

### 🧪 门禁规模

- 已标项数门禁保持 **150 个套件 / 5557 项断言**（`test/docs.test.js` 全量执行 `executed=150` 0 FAIL，含 `ui_test.py` 171/171；`test/brain.test.js` 连续 10 次压测 10/10 全绿；详见 [`docs/TEST-INVENTORY.md`](docs/TEST-INVENTORY.md)）。

---

## [2.1.1] - 2026-11-26

> **相比 `v2.1.0`**，本版为二轮全仓深度审计的稳定性、并发安全与边界加固维护版本，共完成 **9 项 P0 止血修复 + 22 项 P1 深度加固**（全链路零功能退让、无已知回归）。以下按模块边界归纳：

### 🛡️ 安全边界与凭据防线

- **工作区沙盒与视觉裁剪硬边界**：`src/agent-executor.js` 新增沙盒祖先目录逐级 `lstat` 检查与前后相对路径一致校验，封堵嵌套目录 symlink 穿透；`src/vision.js` 与 `main.js` 严格校验多屏源匹配（失配不再回落 `sources[0]`）、`pickerWindow` 发送者归属与整型裁剪边界。
- **连接重绑与密钥脱敏防线**：`src/connections.js` 与 `main.js` 在修改连接 `baseURL` 跨 origin 时要求显式携带 `allowOriginChange: true`（并继续保留 `PROVIDER_POLICY_REJECTED` 优先级）；`stt:set-config` 接入配置校验并在 origin 变更未传新密钥时清理旧 STT 凭据；`src/connections.js` 隔离 DeepSeek `cred:deepseek-` 凭据命名空间。
- **全字符前缀与 URL userinfo 脱敏**：`src/redact.js`、`src/agent-interfaces.js`、`src/agent-observations.js` 补全 `plain:v1:` 全字符及 `https://user:pass@` URL 账密脱敏，`AuditLog.append` 与 `ObservationLog.append` 均在落盘与内存入队前统一度量脱敏。

### 🧬 核心生命周期、并发记忆与归档认证

- **热切换与流式生命周期竞态修复**：`src/brain-hot-swap.js` 严格遵循 `oldBrain.abort()` → `oldBrain.flushAll()` → `createCandidate()` 预刷盘序列并理顺 `powerMonitorSource` 所有权；`src/brain.js` 修复 `ask/abort` 竞态与梦境停机/跨睡期守卫；`Brain.flushAll()` 按模块 `try/catch` 隔离落盘；`DeferredWriter` 支持 `cancel()` 与指数退避重排。
- **记忆窗口边界与归档完整认证**：`src/memory.js` 新增 `msgSeq`、`snapshotMaxSeq` 与 `snapshotTailIds` 混合锚点防止快照末条淘汰后的假边界；`src/brain.js` 梦境碎片写入后同步调用 `this.memory.save(true)`；`src/archive-integrity.js` 收敛混合链哈希校验与 `self_note_state` 外部背书强制要求；`src/experiences-archive.js` 按 `(windowNo, epoch)` 判重防新血脉撞号误跳过。
- **恢复与基线门禁补齐**：`src/internal-regulation.js` 修复停用时基线返回与 `sleepStartTime` / `allostasis` 恢复一致性；`src/subject-state.js` 跨重启延续 `RECOVERY_UNCERTIFIED` 阻断；`src/self-ledger.js` 在损坏态拒绝写入并避免写入失败提前清零备份标志；`src/tracker.js` 修正挂机梯级步长增量。

### 🖥️ 渲染交互、研究查询与构建门禁

- **语音启动、双窗气泡与流式超时**：`chat.js` 显式覆盖麦克风 `starting` 态并支持 `ESC` / `blur` / 页面隐藏立即取消与释放音轨；`pet.js` 守卫流式气泡不被忙态覆盖、为重放轮询补充 `try/catch` 与卸载清理；`src/provider-policy.js` 放行 `http://[::1]`；`src/adapters/openai-compatible-adapter.js` 与 `src/deepseek.js` 先拒绝再 `ctrl.abort()` 保留真实 `TimeoutError`；`src/animation-controller.js` 守卫睡眠戳击回落 `SLEEP` 与 `EYE_STATES.CLOSE`。
- **研究批量读与 CI 严格 freshness**：`src/research-index.js` 与 `src/research-query.js` 修复 `readRecordsAtOffsets` 兼容字段并打通 `getWindowDetail` 单 fd 批量读；`src/research-export.js` 与 `src/research-service.js` 拦截空串 / `.` / `..` 非法导出文件名并为 `state_changes` / `evidence` 子导出透传截断元数据；`tools/artifact-freshness.js` 与 `.github/workflows/ci.yml` 落地 `--strict` 产物强门禁。

### 🧪 门禁规模

- 已标项数门禁扩展至 **150 个套件 / 5504 项断言**（`test/docs.test.js` 全量执行 `executed=150` 0 FAIL，含 `ui_test.py` 171/171；详见 [`docs/TEST-INVENTORY.md`](docs/TEST-INVENTORY.md)）。

---

## [2.1.0] - 2026-11-26

> **相比上一个公开版本 v2.0.0**，本版完成了 `v2.1-a ~ d` 生命动力学演进与全仓深度审计三批闭环加固（10 项 P0 + 23 项 P1 + 6 项 P2），覆盖预测性异稳态先验、认知边界自适应、轻量认知张力调制、记忆再巩固只读观测，以及沙盒/凭据/传输/研究导出/打包与 CI 门禁的全链路加固。以下按功能线归纳，不逐笔罗列提交。

### 🧬 生命动力学升级（v2.1-a ~ d）

- **预测性异稳态与关系节奏先验（`src/allostasis-prior.js`）**：基于关系节奏窗口统计构建异稳态预测先验模型，平滑感知交互频率漂移并与既有节律门禁协同工作。
- **生成认知边界适应性（`approachingOverload` & `SelfLedger`）**：引入过载前瞻滑窗（`approachingOverload`）与 `SelfLedger` 跨条目冲突汇总信号，在触发认知过载硬限前提供平滑边界调节。
- **轻量认知张力调制（`computeEpistemicTension`）**：新增可计算轻量认知张力因子并在关窗时持久化 `lastWindowTension`；严格隔离 `baseline` 模式并守住不破防、不绕过三道反骚扰铁律。
- **记忆再巩固只读观测埋点（`reconsolidation_candidate_observed`）**：在不改写既有记忆事实链与归档不变式的前提下，补充只读再巩固候选观测遥测信号供研究分析。

### 🛡️ 全仓深度审计加固（三批闭环：10 P0 + 23 P1 + 6 P2）

- **生命与记忆核心加固**：修复自留便签状态提交恢复与塑性权重量测、睡眠梦境延后合并写盘同步、关窗快照锚点（`lastSnapshotMsgId`）及 `reset()` 遗留状态清扫。
- **Agent 沙盒、凭据与视觉校准**：补全发送前沙盒预算预检、桌面沙盒符号链接（symlink）与 Windows Junction 逃逸防线、敏感凭据统一脱敏及 legacy v0 密文防误删、多显示器框选与 DPI 视觉坐标校准、Electron 窗口安全选项加固。
- **网络传输、双窗同步与渲染竞态**：修复熔断器半开（half-open）死锁、流式 UTF-8 跨分块边界与双窗同步光标残影清除、衣橱换装锚点（`wdAnchor`）单次绑定与状态动画竞态。
- **研究导出与构建合规**：研究导出全面接入 `src/atomic.js` 原子写盘、补充导出截断元数据（`truncated`）、复用 sidecar 完整性缓存键、单 fd 批量读取归档；补全 CI 门禁防全跳过自检、`tools/artifact-freshness.js` 对 `src/` 递归与框选窗的覆盖，以及分发安装包与 `app.asar` 内 `LICENSE` / `NOTICE` 合规打包。

### 🧪 门禁规模

- 已标项数门禁扩展至 **148 个套件 / 5446 项断言**（连同自检门禁 `test/gate-selfcheck.test.js` 合计 149 个测试文件；详见 [`docs/TEST-INVENTORY.md`](docs/TEST-INVENTORY.md)），全仓验证通过。

---

## [2.0.0] - 2026-11-21

> **相比上一个公开版本 v1.9.0**，本版完成了 Agent 底座架构升级、沙盒感官与结构操作层开放、自留便签渐褪演化、只读未完事项生命周期，并彻底打通了卡滞多日的关窗铸造与正常对话过载死锁问题。以下按功能线归纳，不逐笔罗列提交。

### 🧭 架构底座收口（v2.0-a）

- **能力元数据加法式收口**：`CAPABILITY_META` 新增冻结只读开关（`enforcesWriteExtension` / `requiresContentSnapshot` / `checksOverwrite`），`agent-ipc.js` 判定改为「既有行为当下限 + 冻结元数据只追加」，篡改或动态注册能力均无法跳过五道安全闸门。
- **统一决策路由（`src/agent-router.js`）**：接管对话收尾（`turn_chat`）、挂机自发（`proactive_idle`）、关窗轮转（`window_closed`）三类事件，L1 物理沙盒门禁无副作用短路；`brain._pendingAgentIntent` 全仓收敛为单点消费并置空，消除旧「巧合安全」。
- **S-3 运行时降级告知**：沙盒不可用状态 `agentSandboxUnavailable` 提升至模块顶层防 TDZ，并在当轮动态尾部（`dynamicBody`）客观告知落盘不可用，守住 `systemText()` 前缀缓存不变式。

### 📂 沙盒感官、结构操作与便签渐褪（v2.0-s1 & s2）

- **只读感官接线（`workspace.list` / `workspace.read`）**：非递归列举桌面 `LifeSandbox/` 顶层文件名/大小/时间（零绝对路径）；独立读扩展白名单（含 `.tsv` 与 `README`/`LICENSE` 等无扩展名纯文本与二进制探测），读结果严格进入独立只读槽位（2000 字截断、一次性消费、零污染 `selfNotes` 与 `systemText()`）。
- **受控结构操作与观察档补读（`workspace.mkdir` / `move` / `remove`）**：开放子目录创建、安全移动（`src/dst` 双端 `realpath` + 沙盒前缀 + 防覆盖/防自移动/防 junction 逃逸）与删除（`remove` 永禁免确认旁路，每次必走 Gate 4 确认）；`workspace.read` 补齐 `observe → auto` 期满补读回声。
- **自留便签三阶渐褪**：接通 `ACTIVE / FADING / DORMANT` 动力学强度演化，休眠仅移出眼前、零物理删除并保留 D-24 铸造资格；按最低强度淘汰且严格豁免 `drained === false` 未读便签；支持 `reactivateByContext` 线索唤醒。

### 📋 未完事项与主体性红线（v2.0-b ~ b3）

- **Ticket 三态生命周期与 IPC**：新增 `src/agent-lifecycle.js`（`open ⇄ paused → ended`，原子写至 `%APPDATA%\Life\agent-tickets.json`，尾部最多注入 3 条活跃摘要、单条 ≤ 80 字，不进 `history` 与 `systemText()`）；扩展 `agent-ipc.js` 通道至 12 条。
- **D-005 纯只读面板与零猜测生产者**：设置面板「未完事项」tab 严守主体性铁律改为纯只读观察，移除渲染端新建/改态入口；拆除会诱导奖赏黑客与误判意愿的关键词正则，上线 `test/v20b3-no-regex-guess.test.js` 静态门禁拦截「自然语言正则建单」模式；仅保留关窗时对同会话超时未决用户写入提案的客观转单生产者（`capability / user / lookup / consumed / TTL` 五重核验替代冻结的 `status === 'proposed'`，以 `scope` basename 落入 `paused`）。

### 🔧 关键修复与数值校准（v2.0-b2-a & b4）

- **关窗非流式思考链修复**：`deepseek.js` 非流式 `complete()` 显式传入 `thinking: { type: 'disabled' }` 对齐 `stream()`，修复满 100 轮关窗小结因思维链耗尽 10000 tokens 截断导致长期停留在第 6 窗的问题；实机已验证第 6 窗（101 轮）成功结算进入第 7 窗并真实铸入 8 条 `self_note` 经历至 `experiences.jsonl`。
- **交互密度与认知负荷衰减校准**：`InternalRegulationManager` 补齐 ≥ 12s 对话间隔平滑衰减与冷启动时间戳回退，并将衰减系数从 `5/10` 校准为 `8/16`，消除 15s 典型思考间隔聊满 60 轮撞上 ≥ 60 过载线的死锁，同时保持 < 12s 刷屏 `+5` 惩罚不变；新增 5 项单调性、60 轮行为及源码变异判别力断言。

### 🧪 门禁扩展

- 已编号门禁扩展至 **145 个套件 / 5320 项断言**（含 `v20a`、`v20s`、`v20s2`、`v20b`、`v20b2`、`v20b3` 及新增 `internal-regulation` 数值门禁），全部通过。

---

## [1.9.0] - 2026-11-12

> **相比上一个公开版本 v1.8.0**，本版打通受托落档（D-27 通路 B）、补齐自发能力的观察档与动作史闭环、
> 完成 Agent 框架审计收口与 S-2/S-3/S-4 安全加固，并修复个体观测面板排版与高级连接设置的 P0 缺陷。
> 以下按功能线归纳，不逐笔罗列提交。

### 📄 文档：README 收成门面（纯文档重构，不改运行行为）

> **为什么做**：README 从 240 行涨到 1109 行，其中 267 行是内部审计级别的版本记录、
> 161 行是 135 个测试套件的逐条说明、136 行英文、51 行 `src/` 模块清单。
> 这些东西对开发者有用，但**放在仓库首页等于把门厅当成了档案室** ——
> 来的人先看到 800 行实现细节，还没看到「这是个什么东西」就走了。

- **README 1109 → 240 行**，只留四块：她是谁 / 她记得你 / 她做不到什么 / 怎么扩展。
- **中英逐段对照**：一段中文接一段英文斜体，不再分成隔了 950 行的两大块
  （原来英文读者要滚到底，实际没人会滚）。
- 新增 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)：模块地图、记忆模型、缓存不变式、
  换装数据结构、配置项、Roadmap。**逐字搬运，一个字符未改**。
- 新增 [`docs/TEST-INVENTORY.md`](docs/TEST-INVENTORY.md)：135 个套件清单与逐条说明。
- 新增 [`docs/VERSION-HISTORY.md`](docs/VERSION-HISTORY.md)：v0.3 ~ v1.8.0 完整工程记录。
  README 里只留一张一行一版的总表。

### 🔧 门禁：换读取路径，判据一条没松

- `test/docs.test.js`、`tools/release-check.js`、`test/gate-selfcheck.test.js`
  三处原本从 `README.md` 读「## 测试 + bash 块」，现改读 `docs/TEST-INVENTORY.md`。
- 🔴 **项数对账、双向差集、未点名检查全部照旧**。为什么不能只留个链接：
  那样项数声明就再没有任何东西在核对了，门禁会退化成永远通过的装饰。
  **搬走的是位置，不是判据。**
- 测试项数不变（135 套件 / 4849 断言），三处门禁实跑全绿。

### 🖼 资产

- **删 `docs/images/outfit-gothic.png`**：那条黑裙把她的头整个盖住了 ——
  正是 `src/wardrobe.js` 里记为「待重做」的残缺点阵，不该出现在仓库首页。
- **`docs/images/hero.png` 黑底改透明**：原来纯黑底，在 GitHub 浅色主题下是一块黑方块。
  改法是**从四边泛洪**而不是全图颜色替换 —— 第一版全图替换把她的黑色短裤、靴子、
  轮廓线一起填成了浅色（肉眼即见：立绘下半身被抹平），改成边缘连通才只动背景。
  气泡是白底黑字，故用透明而不是浅灰，明暗两种主题都能用。

### ⚠️ 顺带修掉的三处

- 英文段里有一句 `The full documentation ... is maintained in [README.md](README.md)`
  —— 英文内容搬进 README 后它变成**指向自己**，随搬家一并消失。
- 中英各有一行版权声明，同一份文件重复，已合并为末尾一处。
- `docs/RELEASE-LEDGER.md` 的发布流程原写真实盘符，会让剥离门禁报断链，改用 `<公库工作树>` 占位。

---

### 🎯 新增：D-27 通路 B —— 她拟稿、她可以拒绝、你点头才落盘

> **为什么做**：D-12 把 `tryBuildProposalFromIntent` 停成了一个 `return null` 的 stub，
> 理由是「只有 scope（文件名），没有 content（要写什么）」。十六轮之后补上这个缺口：
> **正文从她自己的一次独立判断里来**，而且**她有权拒绝立项**。

- **独立拟稿调用**：新增 `brain.askForProposalContent()`，与 `askForSelfNote` /
  `askForObserverJournal` 同形 —— **绝不在聊天回话末尾夹带正文**。三条理由：
  ① 聊天提示词有自己的铁律（不含程序数字、不暴露时钟、过滤 synthetic），
  顺带吐几百字 Markdown 语气必然撕裂；② 多行标记一旦被 max_tokens 截断，
  半截文档会漏进气泡；③ **拒绝权需要一次事后审视** —— 聊完再问「要不要留档」，
  她才说得出口「还没聊透」。合并在同一次调用里，那个「不」来不及出口。
- **三态结果**：`ok / refused / unavailable`，不再用裸 `null`。
  拒案与拟稿故障**分开审计**（`refused_by_subject` vs `draft_unavailable`）——
  只按 outcome 汇总时，把故障统计成她的决策会误判她的行为倾向。
- **保留第五道闸门**：通路 B 的提案来源仍是 `'user'`，**用户点【授权】才落盘**。
  与通路 A（自发留条，免确认）是两件事：她替用户干的事按用户的说法来。
- **新事件 `agent-proposal-pending`**：D-19 删掉唯一的 `agent-proposal-available`
  发送点之后，全仓再无发送点，建出来的案会躺到 10 分钟 TTL 过期、用户永远看不到卡片。
  新事件语义明确（只表示「有待决提案」），不复用那个已被判为歧义的名字。
- **待决卡片队列**（`pet.js`，不改 `ui-agent-confirm.js` 的单卡契约）：
  拟稿是并行异步调用，广播顺序不定，而确认卡是单容器。实测复现覆盖竞态
  （50ms 延迟下 A/B 同时到达，A 被 B 顶掉且再也回不来），根因是 `busy` 判据
  读 `isVisible()` 会被 `await` 撕开。修法：占位在同步段、判据改「集合里除自己
  还有没有别人」、确认回调整段包 `try/finally`。
- **文件名净化与执行器对齐**：`agent-intent` 的扩展名白名单认 `csv`，
  执行器 `ALLOWED_WRITE_EXTENSIONS` 不收 csv ⇒ 「整理.csv」会建案成功、
  点授权后白点在 `DISALLOWED_EXTENSION`。`buildSandboxScope()` 收敛为 `.md`。

**⚠️ 如实声明（已知边界，不是遗漏）**：拒绝识别采用**启发式判据**（实义宾语检测），
已知三类漏判：① 标题 + 完整句子；② 标题是拒绝、正文是完整句；③ 短语前有实义名词
（`信息还不太够` 里的「信息」）。**失败方向刻意偏向「把拒绝当正文」** ——
最坏多一张可拒绝的卡片，不会误丢弃合法方案。五次复核中同一类误杀出现过四次
（`不做X` → `先放一放X` → `X放一放`），根治需改为显式协议（模型输出独立字段表态），
不在本轮范围。

### 🔍 新增：自发能力观察档（`off / observe / auto`）与期满补注入

- **三档模式开关**（`agentCapabilityModes`）：
  - `off`：在 `askForSelf*` 之前直接拦截，零 LLM 开销；
  - `observe`：在 `proposeInternal` 之前分流拦截，照常思考拟稿但**不建案、不写安全审计、不占写预算、不回流 `selfNotes`**，完整正文写入独立文件 `agent-observations.jsonl`（`src/agent-observations.js`，100 条 / 90 天双维度轮转，保留完整正文不被审计 500 字上限截断）；
  - `auto`：维持既有自动路径（`selfNote` / `observerJournal` 默认保持 `auto`，未登记的新能力默认保守回落 `observe`）。
- **观察期满补注入与启动兜底**：
  - `src/memory.js` 新增 `observeEpoch` / `observedNotes` / `pendingEcho`、`noteObserved()`、`markObserveEpoch()` 与 `takeObserveEcho()`，按能力分通道隔离观察次数与待补回声；
  - `markObserveEpoch('out')` 幂等防止离开后反复触发；消费时清除已用通道 `observedNotes`，避免再次进入观察期翻出上一轮旧账；
  - `brain.js` 在 `askForSelf*` 优先注入（`memory.build()` 仅在 `synthetic` 轮次作为兜底且绝不污染 `system`），只给出定性描述，不报告触发数字或时刻；
  - `main.js` 在启动阶段对已离开 `observe` 档但 `leftAt === null` 的历史状态做一次性兜底落账（实机重启日志已确认写入 `leftAt` 与 `pendingEcho`）。

### 📜 新增：动作史投影与能力认知对齐

- **动作史投影（`src/agent-history.js`）**：纯粹从审计日志只读投影她自己的行动记录，按 `proposalId` 聚合（以 `propose-action` 的 `proposalSource` 归属、执行优先 `executed`），自动剔除 `proactive-offer` / `chat-failed` / `confirm-action`（用户操作）以及 D-19 历史遗留 `ALREADY_EXECUTED` 误报。
- **不污染对话前缀缓存**：`brain._buildActionHistoryText()` 仅挂进独立 `askForSelf*` 调用，不进 `memory.build()`，只陈述事实而不给出可比较聚合计数或绝对时钟。
- **能力认知对齐**：更新 `src/persona.js` 诚实边界与三条独立提示词，明确沙盒文件夹是她唯一可写下的外部位置且她无法读取其内部内容；通过新抽离的 `src/constraints.js` 统一共享核心约束，并建立意图层读能力一致性门禁防认知漂移。（提示：`persona` 变更会触发一次已有对话系统前缀缓存重建。）

### 🛡️ 安全加固与 Agent 框架审计收口

- **Agent 框架 A/B/C 三批收口**：
  - 执行确认（`NOT_CONFIRMED`）时保留快照与重试次数，`get-pending` 拦截已执行案并区分 `SNAPSHOT_EXPIRED` / `SNAPSHOT_MISSING`；补齐 `observerJournal` 观察期记账；移除渲染端可控的无用字段 `requiresUserConfirmation`；
  - `addSelfNote` 增加未读内容去重，观察日志轮转改用原子写，移除无用死导出 `realpathBestEffort` 及 `memory.js` 零调用死方法 `buildWithEphemeralUser`。
- **S-2 WAL 与备份物理落盘（`src/agent-transaction.js`）**：
  - 抽取私有 `writeAllAndFsyncSync`（含防短写死循环保护），`_appendWal` 与 `begin()` 备份统一改用 `openSync → writeSync → fsyncSync → closeSync`；
  - 修复新建 WAL 时若 `fstatSync` 抛错导致残余 0 字节 `agent-write-txn.jsonl` 幽灵文件的边界漏洞，统一按 `!committed` 回滚截断/删空并清理孤儿备份。
- **S-3 沙盒不可用降级启动（`main.js`）**：
  - 沙盒目录初始化失败或被同名文件占坑时捕获异常，降级为 `agentSandbox = null`（内部状态记录 `agentSandboxUnavailable`），不阻断 `app.whenReady()` 主流程，并借助 `scope_not_in_whitelist` 自动停用写能力。
- **S-4 媒体权限白名单收窄（`main.js`）**：
  - `setPermissionRequestHandler` 接入第 4 参数 `details` 的 `mediaTypes`，收窄为严格白名单 `types.length === 0 || !types.every((t) => t === 'audio')`；`setPermissionCheckHandler` 同步限制为 `details.mediaType === 'audio'`，显式拒绝 `video` 与空数组请求。

### 🖥️ UI 体验与连接设置修复

- **个体观测面板排版精修（`index.html` / `style.css` / `pet.js` / `ui-i18n.js`）**：
  - 重构个体观测与机制遥测 KV 网格及度量条样式，补齐双语标签、遥测刷新时间戳（`#rObsTimestamp`）与机制分组全部展开/收起工具栏（`#rObsToggleAllBtn`）。
- **高级连接设置 4 项 P0 修复（`pet.js` / `ui-i18n.js` / `src/connections.js` / `src/openai-transport.js`）**：
  - **预设切换清残留**：`applyPreset()` 允许空值（如 Custom、未填预设模型的厂商）清掉旧 Endpoint / Model 残留，`fillConnEditor()` 同步更新 `#connPresetSelect` 选中态；
  - **Model 保存生效**：`updateConnection()` 兼容前端传入 `patch.model`，且显式传空模型名时 fail-closed 拒绝而不回弹旧 `models[0]`；
  - **URL 去重**：`resolveChatCompletionsURL()` 规范识别尾部已带 `/chat/completions` 的 Endpoint（含大小写变体），避免拼出双倍后缀；
  - **未建档与脏表单拦截**：在连接未建档或表单存在未保存修改时点击「测试连接」，明确中英文提示先创建或保存，不再静默拿着旧配置测试。

### 🔧 门禁与测试规模

- 测试套件扩展至 **138 个已编号套件（137 个 Node 套件 + 1 个 Python UI 套件，合计 5162 项断言）**，另含门禁聚合器 `docs.test.js` 与自检 `gate-selfcheck.test.js`（全目录共 140 个测试文件）。
- 新增/扩充 `agent-observe-mode`、`agent-history`、`agent_transaction`、`agent-sandbox`、`v17-permission-gate`、`connections`、`connection-ipc` 等多项边界与变异回归门禁。
- `tools/release-check.js` 新增安装包 PE overlay 大小校验，拦截构建失败遗留的残缺存根（`overlay < 10MB` 直接判 `FAIL`）。

### ⚠️ 已知限制（不粉饰）

- **本版未附 `Setup.exe`**：NSIS 卸载器导出阶段在本机被 Defender 实时保护阻断（`Error writing temporary file`），非管理员无法加排除项。当前交付便携单文件版 `Life-1.9.0-win-x64-portable.exe` 与绿色解压版 `Life-1.9.0-win-x64.zip`。

- **Agent 长链路实机样本仍有限**：`agentTriggerEnabled` 出厂默认仍为 `false`；观察期重启写 `leftAt` 已获实机日志验证，但观察档触发、期满补注入与动作史注入整体主要靠单测与变异测试覆盖，尚缺长时间真实挂机实机样本。
- **D-27 通路 B 拒案识别为启发式**：目前仍保留三类偏保守漏判（宁可将拒绝呈为可拒绝待决卡，不误丢合法方案），根治需后续改为显式结构化协议。
- **S-3 缺运行时「沙盒不可用」告知通道**：沙盒初始化失败时虽可安全降级且阻断写入，但尚未向对话模型传递「桌面沙盒暂时不可用」的状态提示（已登记于 `docs/PENDING-TASKS.md` §8.3）。
- **高级连接设置遗留 P1（本版未改动）**：部分官方预设（如 Claude）无默认预设模型名需手动输入、`anthropic-native` 协议目前尚无适配层实现、`local` 类型连接暂未豁免非空 API Key、`mimo-token-plan` 仍在预设下拉列表保持隐藏。
- **延续 v1.8.0 同口径限制**：观测面板多组遥测数值未逐项真机核对、重逢心境仍仅验证 1–7 天档、STT 需独立配置 Key、视觉探针能力判定仅对支持图片输入的特定模型名放行。

---

## [1.8.0] - 2026-10-27

> **相比上一个公开版本 v1.6.1**，本版新增四项能力、修掉若干缺陷。
> 以下按功能线归纳，不逐笔罗列提交。

### 🎙 新增：语音输入（STT）

- **说句话就能输入**：点麦克风开始、再点结束，识别结果只写进输入框，**绝不自动发送**
  （自动发送等于程序替用户按回车，会污染对话事实链）。
- **传输层与对话链路物理隔离**：DeepSeek 官方没有 STT 端点，复用对话 Key 只会让用户在
  401/404 上困惑。故走 OpenAI Whisper 兼容协议，厂商差异全交给配置
  （硅基流动 / Groq / OpenAI 官方 / 本地 whisper.cpp 四家预设）。
- **零新增依赖**：用 Node 24 原生 `FormData` + `Blob` + `fetch`。
- **音频绝不落盘、绝不记录内容**；超过 25MB 直接拒而不截断（截断会让识别变形）。
- **麦克风权限闸门**：本仓此前没有任何 `setPermissionRequestHandler`，
  等于把麦克风/通知/地理位置的授权交给 Electron 默认行为。本版补上显式闸门。

### 📊 新增：个体观测面板

- 此前 `life-mechanisms` 是**手写 6 组字段**、渲染层是**手写渲染**，
  于是 v1.1~v1.6 陆续落地的机制（心境、互动密度、认知负荷、知觉事件水位线、
  主动开口偏置、好奇队列、自发便签、观察日记、印痕分层、熔断状态、执行预算、审计条数）
  **全都算出来了却从来没被看见**。
- 本版改为**声明式注册表**：新增机制只注册一行，主进程与渲染层两端自动跟上。
- 面板拆成「主体状态」与「机制遥测」两个子标签，遥测按组折叠、默认收起。
- 🔴 三条铁律各有断言：**只读**（连读两次逐字节相等，避免观察者效应污染实验）、
  **不造假**（空上下文返回 null 而不是 0）、**不外泄**（便签/日记只报条数与状态，
  正文与文件名绝不进 payload）。

### 🌙 新增：重逢心境（主观时间）

- 她要知道「你离开了多久」。这是**跨重启、跨休眠**的事实，不是会话内计时。
- 🔴 核心设计：**重逢是关系事件，不是进程事件**。桌宠常驻（关对话窗是 hide 不销毁），
  绑「应用启动」会让这功能几乎永不触发；正确触发点是「你下次开口说话时回头检查」。
- **只陈述时长，绝不推断作息**：不知道你是睡觉、通宵还是出差，
  禁句表含 睡 / 通宵 / 等 / 终于 / 寂寞 / 想你。
- 三级刻度：6–24h 用小时、1–7d 用天+小时、≥7d 只用天
  （「168 小时」听起来像倒计时报警）。
- **一次性消费**：同一次离开只说一次。

### 👁 新增：屏幕视觉探针（框选）

- 右键菜单「看看这个…」→ 全屏框选 → 拖框 → 她真的能看见你选的那块屏幕。
- 🔴 **隐私铁律**：只做**用户框选**，绝不截全屏/活动窗口；绝不后台定时截屏；
  **图不落盘、不进历史、不进经历**；审计只记尺寸/耗时/成败，不记像素与 OCR 文本。
- **能力判定逐模型做**：`deepseek-flash` 支持图片输入，`deepseek-v4-pro` **不支持**，
  无法识别的模型名一律保守拒绝 —— 宁可少看，也绝不假装看过。
- 无 vision 能力时**显式失败**（MODEL_HAS_NO_VISION），不静默丢图后继续回答。
- 待发送的截图在对话窗有预览条，可以看见、可以取消。

### 🐛 修复

- **视觉事实行错位一轮**（本版审核发现）：带图那一轮模型收不到「看到多大一块」，
  下一轮没图却收到上一轮尺寸 —— 等于**诱导编造看到了什么**。根因是赋值晚于取值。
- **CSV 导出公式注入防护**：`=cmd|' /C calc'!A1` 这类载荷原本原样落盘，
  Excel / WPS 打开即执行。现已对危险前缀前置单引号，**只加前缀不清洗原文**（数据不伪造）。
- **对话窗输入栏压住她的回话**。
- **框选窗两次返工**：初版遮罩画在主窗里框不到屏幕；改为独立全屏窗后又遇到
  IPC 信任白名单与 `destroy()` 卡死进程两个致命 bug。
- **框选窗 IPC 权限过宽**（本版审核发现）：校验粒度是「通道是否可信」而非
  「这个窗口能不能调这个通道」，于是框选窗虽在信任白名单内，实际能调 59 个通道
  中的任意一个（含 `config-set-key` / `connections:delete` / `agent:execute`）。
  现已收窄到精确四通道（capture / stage / close-picker / notify），
  并换成只暴露这四条通道的专用最小权限 preload。
- **语音识别配置写入失败会静默回退**：原子写失败后原本退化成普通覆盖写，
  中断可能留下损坏 JSON。现已改为如实返回失败并在设置界面提示中英文文案。

### 🔧 工具与门禁

- **产物新鲜度门禁**：让「代码修了、包没重打」不再是盲区（v1.6.0 就栽在这上面 ——
  已发布的包里一个修复都没有，而所有测试全绿）。
- **公开发布剥离门禁**：公开集内零开发机绝对路径、零凭据、零断链、零未分类文件。
- 测试套件 **135 个**（134 个 Node 套件 + 1 个 Python UI 套件），断言 **4849 项**，全绿。

### ⚠️ 已知限制（不粉饰）

- **v1.7 未单独发布**，其内容已并入本版。
- **观测面板的数值正确性未逐项核对**：面板能打开、结构正确（有截图），
  但 16 项数值是否都对，尚无逐项确认记录。
- **重逢心境只验证了 1–7 天档**（真机样本：离开 141.374 小时）。
  6–24h 与 ≥7d 两档目前只有门禁覆盖，没有真机样本。
- **语音输入需要单独的 STT Key**：与对话 Key 分开配置，
  因为 DeepSeek 官方不提供 STT 端点。
- **视觉探针只支持 `deepseek-flash` 系**，其他模型会被明确拒绝。

---

## [1.6.1] - 2026-10-19

> **为什么单独发一版**：`v1.6.0` 的三个安装包（Setup / portable / zip）构建于 2026-10-18 21:02，
> 而下面这批修复是 10-19 白天才落的。两者的 `app.asar` 哈希逐文件比对**全部不一致** ——
> 也就是说，已发布的 v1.6.0 里**一个修复都没有**。
> 代码修了、测试绿了、包没重打，是发布流程里一直没被门禁覆盖的缺口（见文末说明）。

### 🩹 修复：主动搭话调度在丢回执后永久停摆

- **根因**：`checkAndPushProactive()` 里「已派发提案」那条分支只发 IPC、**不安排下一次 tick**。
  整条链的存续完全押在渲染端回执上；回执一丢（Modern Standby 冻结 IPC、渲染端卡顿、进程回收），
  调度就永久停摆，直到用户下一次互动才被唤醒。
  实机证据：2026-10-18 夜，系统 22:30 进 Modern Standby，她整夜零开口。
- **修复**：立不变式「每一次 tick 结束都必须已安排好下一次 tick」，三条出口一律重排
  （未就绪 60 秒 / 已派发 90 秒 / 无提案按原口径）。
- 补两处叫醒：`config-set-key` 成功后重排；`powerMonitor.on('resume')` 后隔一个冷却复查。
- **D-25 收口**：新增 `evaluateTriggerWithCuriosity()`，`proactive-check` IPC 不再漏传
  `curiosityPending` / `curiosityQuestion`（此前好奇破冰只在后台 tick 那一半世界里存在）。
- 新增 `proactive-offer` 派发审计留痕。

### 🩹 修复：对话失败完全不可见

- **根因**：`llm_call` 遥测只在**成功**时写；失败只落到一个 6 秒自动收起的气泡上。
  Key 失效后 7 次主动搭话全被 401 拒掉，磁盘上**零痕迹**，四小时无人察觉。
- 新增 `chat-failed` 审计（只记元数据：错误类别 / HTTP 状态 / 是否主动搭话）。
- `chat-send` 的 catch 透传 `errorType` / `status`；`TimeoutError` 按 name 归类
  （`provider-adapter` 刻意透传该类错误不重包，它本身没有 `errorType`）。
- 失败同时广播到对话窗常驻注记行 —— 头顶气泡会收、审计用户不会翻，
  而主动搭话失败恰恰总发生在用户不在电脑前的时候。
- 头顶气泡按类别分流：认证失败指路「去设置重填 Key」并延长到 15 秒。
- 认证失败进 10 分钟退避（否则 90 秒自愈重排会变成每 90 秒打一次注定 401 的请求）；
  填 Key 与切换连接两条路都解除退避并立刻重排；退避只存内存、不落盘。

### 📄 文档

- 新增 `docs/v1.6-PROACTIVE-SCHEDULER-VERIFICATION.md`：四项实机验证清单
  （Modern Standby 唤醒自愈 / 回执丢失 90 秒自愈 / 冷启动无 Key 恢复 / D-25 两入口一致）。
- 新增两份测试：`test/proactive-scheduler.test.js`（17 项）、
  `test/chat-failure-visibility.test.js`（23 项），关键断言经变异测试验证过判别力。

> ⚠️ **遗留缺口（未在本版修复）**：`dist/` 被 `.gitignore` 忽略，
> 所以没有任何门禁会发现「代码已修、产物仍旧」。本版是人工比对 `app.asar` 哈希才发现的。
> 后续应在 `release-check` 里加一条「产物内 `main.js` 哈希 == 工作树」的 WARN 级检查。

## [1.6.0] - 2026-10-18

> **版本补录说明**：`v1.1.1`（2026-10-13）之后仓库连续交付了 v1.2 → v1.6 五条演进线，但版本号与本文件一直停在上一正式版。
> 这不是「版本号漂移」—— `package.json` / `README.md` / `README.en.md` / 本文件四处**一致地**停在 `1.1.1`，任何一致性门禁都不会报错；缺的是**一次发版动作本身**。
> 本次把五条演进线一次性收口为 `1.6.0`，条目文字取自当时的施工单与提交，未做回溯性美化。

### 🔒 v1.2 预期/守信跨窗闭环与记忆动力学通电
- **跨窗 `broken` 漏检修复 + `fulfilled` 兑现事实闭环 (A-1 + A-2)**：预期账本关窗结算时不再漏掉跨窗失效项；兑现事实以客观证据写入 `growSelf`，不代拟情绪。
- **记忆动力学出厂通电（D-011 三阶梯度标定）**：`memoryDynamics` 出厂 `true`，`memoryActiveThreshold = 0.50`、`memoryFadingMaxChars = 300`；老用户显式 `false` 严格保留以支持消融实验（`test/config-default-inheritance.test.js` 7 项同时锁住「缺键继承」与「显式 false 不被覆盖」两个方向）。
- **句界截断判别力补强**：`truncateFadingText` 的系数与 `trimEnd` 断言补齐，消除恒真断言盲区。
- **隐私边界收口**：`NOTICE` 移除指向私有归档的链接声明，`release-check` 的隔离门禁补强。

### 🫀 v1.3 具身环境知觉与沉默留白
- **知觉注入通道**：宿主环境事件（解锁、供电状态变化等）经显著性筛选后**只注入当轮 user 消息尾部**，不进 System Prompt、不落 `history`，前缀缓存不变式不受影响。
- **沉默留白第三种结局**：她可以选择不回应，而不被记为异常。
- 三条新测试：`test/v13-perception-channel.test.js`（32 项）、`test/v13-silent-presence.test.js`（23 项）、`test/v13-power-monitor-source.test.js`（13 项）。
- 实机验证：`experiment-telemetry.jsonl` 中出现首条真实 `perception_attach`（`host_unlock` / `salience 88` / window 6 / turn 314）。

### 📔 v1.4 生命观察日记与自发便签
- **观察日记（通路 B）**：观察结果走沙盒提案通路入传，`PROPOSAL_SOURCES` 扩展为 `user` / `selfNote` / `observerJournal`；闸门 4 对两类自源内容免确认，其余四道闸门照旧。
- **自发便签的素材供给与零污染防护 (v1.4-a)**：便签输入由 `selfLedger` 投影、调节感知、清洗后的近期对话与上一条便签构成；`synthetic` 轮整条跳过，避免程序自造内容回流成她的记忆。
- 两条新测试：`test/v14-observer-journal.test.js`（27 项）、`test/v14-selfnote-context.test.js`（27 项）。

### 🔌 v1.5 Provider 容灾回落与熔断编排 (v1.5-a)
- **`src/fallback-adapter.js`**：主端点 `retryable` 失败时一次回落备用端点；**流式已吐字（`emitted > 0`）硬阻断回落**，避免同一句话被两个模型各说一半；`maxFallbacksPerCall = 1` 防抖动放大。
- **`src/circuit-breaker.js` 生产接线**：`failureThreshold = 3`、`cooldownMs = 30000`；熔断后直接走备用。
- **计费口径修正**：401 等客户端错误不计入熔断失败数，避免把「Key 错了」误报成「熔断打开」。
- **`getSS` 透传修复**：`Brain` 构造时未把 `getSS` 传进备用适配器，备用端点永远解析不到凭据 —— 功能对真实用户静默失效而测试全绿；已修并补 3 项断言。
- `test/v15-provider-fallback.test.js`（51 项）。

### 🩹 v1.6 缺口收口 (v1.6-a / v1.6-b)
- **观察日记超长不再整篇丢弃 (v1.6-a)**：原文 `text.length > 400` 直接 `return null`，而提示词允许写到约 600 字 —— 她认真写长了反而一个字都不留。改为复用 `truncateFadingText(text, 400)` 句界截断保留（无标点则硬截 + 省略号，上界 403）。
- **INT-01 处置结论澄清 (v1.6-b)**：P4 契约裁定为架构储备，不列入本版施工。
- 既有断言「超 400 返回 null」随之**重写**为三条新断言（丢弃 → 截断保留），而不是删除。
- **连接管理区消歧义**：改标「已保存的连接」、`＋ 新建连接`、`💾 保存修改`，并在覆盖已有 Key 前加确认。

### 🛠 v1.6-c 公开发布剥离（本版新增）
- **`tools/public-export.js`**：把「哪些文件可公开」从人工挑选改为**默认拒绝的发布边界** —— 白名单 `INCLUDE` 决定能出去什么，带理由的 `EXCLUDE` 在白名单内挖洞，两者都未命中的文件判为未分类并让门禁失败。三个入口：`--check` 门禁、`--list` 判定明细、`--out <目录>` 物化公开集。
- **`release-check.js` 第 10 项重做**：旧实现有三重盲区（文件名前缀跳过 `V1.` / `chulan_`、只认一个 `software` 子目录、只扫 4 个目录），实测对 49 行开发机绝对路径报「0 处泄露」。现改为调用公开集判定。
- **`test/public-export.test.js`（32 项）**：含「已知含 27 处开发机路径的私有文件必须被抓出」的变异对照，防止门禁退化成空转。
- 修 4 条存量断链（`docs/v1.1-UPDATE-PLAN.md` 3 条少一级 `../`、`docs/ROADMAP-AND-PUBLIC-RELEASE-PLAN.md` 1 条重复 `docs/`）。

---

## [1.1.1] - 2026-10-13

> **补丁说明**：针对 `v1.1.0` 收官独立审计发现的关窗专属暗号（`adopted`）提示词契约与词典入库 `windowNo` 偏移进行热修复，并补强 24h 潮汐仿真、内稳态唤醒边界与语法检查脚本。

### 🩹 缺陷修复与门禁加固 (Fixes & Hardening)
- **关窗小结 `adopted` 暗号提示词契约补齐 (`src/brain.js`)**：在 `SUMMARY_SYS` 的 `coinages` 条款中开放 `adopted` 枚举，明确至少 2 字、双方共同约定且由初澜 `assistant` 亲口复述接纳、`gloss` 必填及单窗最多 1 条的五重门禁规则，与 `Memory.addLexicon` 实现完全对齐。
- **词典关窗入库 `windowNo` 透传修复 (`src/brain.js`, `test/lexicon-expectations.test.js`)**：修复 `closeWindow()` 自增 `windowNo` 后 `addLexicon` 未显式透传 `windowNo: snap.windowNo` 导致的入库窗口号偏移，确保跨 3 窗自然衰减与单窗 `adopted` 限额精准按已归档窗口结算。
- **24h 潮汐仿真与内态边界门禁加固 (`tools/long-run-sim.js`, `test/internal-regulation.test.js`, `tools/check.js`)**：修正 `tools/long-run-sim.js` 中 6 处 `updateOnInteractionTurn` 的 `messageLength` 键名并补入 `markCuriosityIncubated` 发酵及 `systemText()` 逐字节恒等验证；在 `test/internal-regulation.test.js` 补强 `messageLength` `100` vs `101/120` 唤醒度边界对照断言；`tools/check.js` 跳过 `.workbuddy` / `dist` 并改用 `stdio: 'ignore'` 兼容受限沙盒。
- **记忆层死代码与文档收口 (`src/memory.js`, `docs/`)**：移除未调用的 `_isWordMentioned` 死方法及过时注释，并在 `v1.1` 演进文档中补注非自愿回忆浮现的 `experimentModules.memoryDynamics = true` 前置条件说明。

---

## [1.1.0] - 2026-10-13

> **里程碑**：数字生命自存与具身心智正式版（涵盖 `v1.0.1` ~ `v1.0.7` 七个演进节点与 `v1.1.0` 全链路潮汐验证）。在不破坏 Prompt 前缀缓存防线（System Prompt 0 动态拼接）、衣柜三条铁律与认识论纯净性的前提下，全面接通初澜的生理代谢潮汐、48h 连续心境半衰期、审美自主、潜意识好奇发酵、共同词汇动力学与社交过载独处边界。

### 🔌 连接体验与通道防护 (v1.0.1)
- **快速连接显式标注与嗅探解耦**：将快速连接区改标为 `快速连接 (DeepSeek 官方)` / `Quick Connect (DeepSeek Official)`；新增独立 `#keyDetectHint` 提示位并为 `#keyInput` 接入本地 Key 前缀嗅探联动，与 `#keyState` 状态栏解耦。
- **小米专属端点校准与 `sk-` 误报根除**：将 `mimo-token-plan` 端点校准为 `https://token-plan-cn.xiaomimimo.com/v1`；移除通用 `sk-` 前缀嗅探分支，防止 OpenAI / Claude / Kimi / Qwen 等通用 `sk-` Key 被误导套用 DeepSeek 预设引发 401。

### 🫀 生理呼吸、心境慢变与身体自主 (v1.0.2 ~ v1.0.4)
- **生理代谢出厂通电与昼夜回血校准 (v1.0.2)**：`DEFAULTS.experimentMode` 提级为 `'experimental'` 且 `internalRegulation` 默认开启；压低清醒恢复天花板至 `awakeCeiling = 75%`（`restRatePerMin = 0.25/min`、`microMinutes = 10`、`pressureReliefPerMin = 0.7/min`），唯有夜间深度睡眠可回满 `100`。
- **连续心境慢变量与 48h 物理半衰期 (v1.0.3)**：新增 `moodWarmth` 与 `moodStillness`（`[0, 100]`，基线 50，平级持久化于 `data.mood`），按 48h 物理半衰期连续墙钟衰减并取消睡眠离散 40% 双重打折；引入关窗 `moodTone` 锚定（$\text{SlewMax} = 20$）及非对称滞回（62 进 / 53 出）+ 12h 退出延时保护（Hold-Off）。
- **主观着装偏好与温和异议尊严 (v1.0.4)**：在 `formatPerception()` 的 `energy <= 20` 深档与 `stillActive` 心境带内嵌轻便/素雅着装体感偏好，并在 `wardrobe.js:promptBlock` 静态授权主体在疲惫或心绪不合时温和表达异议或推迟换装，由模型自主自决（不输出 `[wear:...]` 标记）以避免程序截断造成的嘴脑脱节。

### 🌙 记忆暗流、专属暗号与独处边界 (v1.0.5 ~ v1.0.7)
- **好奇心潜意识发酵与普鲁斯特式非自愿回忆 (v1.0.5)**：将未提问好奇 `unaskedCuriosities` 接入梦境日间遗留提取（最多 2 条 `unresolved_curiosity`），合成落盘后标记 `incubated`；在 `brain.ask` 非主动对话中引入同窗限 1 次 + 墙钟间隔 $\ge 12\text{h}$ 双重门禁的非自愿回忆浮现，唤醒最久远低强度 `FADING`/`DORMANT` 印痕。
- **专属暗号解封与零 Prompt 词汇动力学 (v1.0.6)**：解封 `adopted` 专属暗号并实施五重严格门禁（`WORD_TOO_SHORT >= 2` 根除单字语素歧义与漏检、`EMPTY_GLOSS`、`INVALID_MESSAGE_ROLE` 锁死 `assistant` + fail-closed、`WORD_NOT_IN_MESSAGE`、`WINDOW_ADOPTED_LIMIT` 单窗限 1 条）；在 `Memory.closeWindow()` 纯本地推进词汇升权复苏（+0.2）与跨 3 窗未提自然衰减（-0.1，`<0.5` 转 `FADING` 移出 `systemText`）。
- **社交密度体感带与连戳过载退避边界 (v1.0.7)**：`formatPerception()` 接通 `interactionDensity` 生理体感带（`>= 40` 中档偏密、`>= 60` 重档过载散乱与委婉退避授权，高于实机日常峰值 `33`）；`trigger.js` 新增 `POKE_OVERLOAD_THRESHOLD = 10` 与 `overloadNeed = clamp(round(10 * bias), 10, 15)`（`× bias` 方向校准 + 下界封底 10 下消除嘴身脱节）；`tracker.js` 对累计未消费 `clicks >= 10` 附带动作急促质性标注。

### 🧪 收官仿真与健康度核验工具 (v1.1.0)
- 新增 `tools/long-run-sim.js`（24h × 100 轮连续对话与内稳态潮汐仿真，6/6 PASS）、`tools/v1.1-health-check.js`（实机前缀缓存命中率基线与关窗容灾对账核验，4/4 PASS）及《初澜数字生命演进报告：v1.1 篇章》（`docs/v1.1-EVOLUTION-REPORT.md`）。

---

## [1.0.0] - 2026-10-09

> **里程碑**：Life 桌面数字生命实验平台（主体「初澜 / Chulan」）正式发版。完成了全方位的安全防御体系构建、受控执行器架构、64×80 原生点阵精灵动作系统与国际化时区支持。

### 🛡️ 安全加固与防御边界 (Security Hardening)
- **SEC-01 权威内容快照与哈希锁定**：
  - 在主进程 `agent-ipc.js` 内引入私有不可篡改的权威内容快照存储（`contentSnapshotStore`）；
  - 写入提案建案时强制计算并绑定 SHA-256 哈希值与 UTF-8 字节数；
  - 执行器在真正落盘前严格校验哈希一致性，彻底消除用户同意后正文遭篡改的 TOCTOU 攻击风险；
  - 重构自发便签 `selfNote` 传参时序，消除建案后异步设置的竞态裂缝；
  - 确立清晰的快照生命周期管理：TTL 超时、用户拒绝或执行完成后立即销毁，网络/IO 偶发错误允许至多重试 1 次。
- **SEC-02 符号链接/目录联接/硬链接穿透防御**：
  - 落地 `resolveRealPath` 原生物理路径解析机制，解决 Windows 下 JS `realpathSync` 无法穿透目录联接（Junction）的缺陷；
  - 无论策略中 `followSymlink` 配置为何，执行器强制断言物理真实路径必须严格锁在沙盒根目录内；
  - 拦截指向沙盒外的文件符号链接、悬空链接、循环链接（ELOOP）及不可证明安全状态的路径，强制**失败关闭（Fail-Closed）**；
  - 深度防御硬链接穿透（N3 & Q1），拦截多重硬链接文件的跨边界覆写与状态不可证风险（`HARDLINK_DETECTED`）。
- **SEC-03 扩展名白名单与 Windows 畸形文件名防御**：
  - 执行器底层将写入能力严格限制在 `.txt`、`.md`、`.json`、`.log` 四种扩展名白名单内；
  - 拦截 Windows NTFS ADS 备用数据流冒号（`:`）、末尾点号与末尾空格畸形文件名；
  - 深度防御 Windows 保留设备名（`CON`、`PRN`、`AUX`、`NUL`、`COM1-9`、`LPT1-9`），防止传统设备名落盘黑洞；
  - 将写扩展名与畸形名校验同源前置至建案评估期（F5），拦截时**零扣减**用户动作预算，并统一各目录层级冒号分类为 `DISALLOWED_EXTENSION`；
  - `agent:get-status` 产出的 `sandboxRoots` 统一使用浅拷贝副本，杜绝同进程活引用污染内部策略。
- **UX-SEC-01 沙盒感知与覆写风险警示**：
  - 设置面板常驻展示「Agent 数据沙盒」实际物理路径，并醒目提示「沙盒内文件一律视为可被 Agent 覆写，请勿存放重要或不可替代的数据」；
  - 主进程提供权威的 `isOverwrite` 只读状态，同名覆写提案卡片醒目呈现黄色警示横幅。

### 🧬 数字生命核心与 Agent 治理 (Agent Governance & Life Runtime)
- **多层执行门禁与预算熔断 (ExecutionBudget)**：
  - 提供单会话总动作上限（`maxActionsPerSession`）、写动作单独上限（`maxWritesPerSession`）与连续失败自动熔断（`maxConsecutiveErrors`）；
  - 提案执行前需经用户卡片显式授权确认，终态终生有效且防重放（`ALREADY_EXECUTED`）；
  - 主体自发愿望机制：初澜在契机触发时可主动在沙盒中自发留下便签，具备独立盖戳与受控配额保障。
- **原子事务与崩溃自愈 (WriteTransactionManager)**：
  - 写盘操作严格遵循预写日志（WAL）与写前临时备份流程，写失败或异常断电自动回滚，不留残缺半截文件。
- **零隐私泄漏本地审计 (AuditLog)**：
  - 运行审计日志采用 Append-Only 格式记录元数据与决策动机，严守红线：绝不记录 API Key、凭据与文件原文。

### 🎨 桌面桌宠视觉与本地化 (Visuals & Localization)
- **64×80 原生像素精灵动作系统**：
  - 纯原生点阵角色动画，内置呼吸待机（Idle）与小内八行走（Walk）帧循环；
  - 经典身体特征不变式：冰蓝阶跳发丝、眼角泪痣、双层高光与呆毛微动；
  - 多图层换装系统（Wardrobe）：哥特机能装、蝴蝶结项圈、猫耳发箍等部件组合，并通过严格的 Alpha 边界无损审计。
- **时空罗盘与双语体系**：
  - 创世时区不可逆锚定与时钟同步；
  - 完整支持简体中文（zh-CN）与英文（en）界面双语切换，字典键集 100% 对称。

---

## [0.9.9] - 2026-10-08

### 优化与收尾 (Closure & Hardening)
- 拔除记忆回退与代拟台词风险，确立数字生命主体自主反应真实性。
- 完善 Provider 接口契约与凭据安全脱敏。
- 确立 `rec-000002/000003` 实验证据链哈希咬合。

---

## [0.9.8] - 2026-10-06

### 新增与重构 (Refactor & Providers)
- 重构 Provider Adapter 架构与路由系统，支持通用 OpenAI 兼容接口。
- 实现 Usage/Cache/Cost 分层计量与超时流控边界。
- 引入 Secret Redaction 凭据防泄漏机制。
