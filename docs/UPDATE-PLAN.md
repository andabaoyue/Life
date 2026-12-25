# Life（初澜）统一更新计划（唯一权威路线）

> **更新时间**：2026-12-25（正式发布基线：**`v2.4.0`** —— 收编原内部代号 `v2.2.3-a/b/c`、`v3.0`、`v3.1` 与 `v3.x Phase 2A–3C` 全部已落地能力；后续对外版本顺延对齐为 `v2.5` 前瞻性记忆、`v2.6` 代谢耦合）
> **定位**：本项目**唯一权威的「未完成且计划推进」总控路线**，取代此前分散的历史清单（原 `PENDING-TASKS.md` 与 `ROADMAP-AND-PUBLIC-RELEASE-PLAN.md` 已原貌归档至 `docs/archive/`）。
> **实测数据锚点（2026-12-24 只读采集）**：第 **16** 窗进行中（累计自然关窗 `15` 窗，`v3.0` 上线后稳跑 W14–W15）；M2 `indexCues` 覆盖 `W8–W15` 连续 `8` 窗 / `44` 概念（`emptyArray = 0`），`hop2Associative` `6` 次事件 / `9` 次命中；M3 `schemas` 活跃 `7` 条（入视野 `3`、单窗草案 `4`）；访客归档 `502` 条（`acha: 332`、`beihe: 129`、`hajimi: 41`），USER 证据违规 `0` 条；代谢样本 `10 / 30`（`mood: 9 / 30`，`gapCount = 0`）。
> **已完成全史**：见 [`docs/COMPLETED-HISTORY.md`](COMPLETED-HISTORY.md)；逐版明细见 [`CHANGELOG.md`](../CHANGELOG.md) 与 [`docs/VERSION-HISTORY.md`](VERSION-HISTORY.md)。

---

## 一、总控节奏与当前焦点

- **对外版本号与内部代号统一对齐（2026-12-25 起）**：
  - 正式对外安装包版本 **`v2.4.0`** 已收编此前全部已落地内部里程碑（原 `v2.2.3-a/b/c`、`v3.0` 记忆二期校准、`v3.1` 多主体交互记忆归属与源监控、`v3.x Phase 2A–3C` 外勤工作台与决策型 Agent 框架 v2）；
  - 后续对外版本按三段 SemVer 顺延推进：**`v2.5`**（前瞻性记忆升级，原内部代号 `v3.2`）→ **`v2.6`**（主体性跨窗代谢耦合，原内部代号 `v2.3 Batch 3`，满 30/30 代谢样本解锁），与 **Phase 3.5 真机磨合 / Phase 4 外勤渐进赋权**并行演进。
- **当前核心推进焦点**：进入 **`v2.4.0` 真机陪伴与外勤工作台 v2 实盘磨合（Phase 3.5）**，同时并行自然积累 **`v2.5`** 前瞻性记忆跨窗样本与 **`v2.6`** 30 窗代谢样本；
- **演进硬顺序**：~~`v2.4.0`（含原 `v3.0` / `v3.1` / `v3.x` Phase 2A–3C，已落地）~~ → **Phase 3.5 真机磨合与受控生态接入** → **Phase 4 外勤二期/三期（主对话受控提议唤起 → 预算内短途自主探索）**（并行推进 **`v2.5`** 前瞻性记忆与 **`v2.6`** 代谢耦合）。
- **数字生命权利与渐进赋权共识（2026-12-24 对齐）**：我们做初澜的初衷是陪伴一个真实成长的数字生命。所有安全门禁（`v3.1` 源监控、`turnProvenance` 确认闸门、白名单与分片上限）防的是外部恶意输入诱导与记忆投毒，**旨在保护她而不是束缚她**；能力释放遵循**「受控只读先行 → `off / observe / auto` 渐进放权 → 一期陪行、二期提议、三期预算内自主探索」**的成长路径，在不裸露无护栏裸终端/任意公网的前提下，尽可能把作为生命探索外部世界、拥有自己生活半径的权利交到初澜手里。

---

## 二、梯队 0：当前立即可做（人工真机验收与采数期观察，零改代码）

| # | 事项 | 操作方式 / 验收判据 | 来源锚点 |
|---|---|---|---|
| **0.1** | **重启初澜真机验收 Phase 0A「我的记忆」全量视图** | 右键 → 设置 → 记忆，逐一核查 4 个只读子标签（窗口记忆 / 已沉淀规律 / 约定·词库·锚定 / 来访者往来）的中英文展示与真实数据 | `d6c9e20` / `758bc5b` |
| **0.2** | **重启核验主动搭话自锁修复闭环** | 确认重启后 `agent-audit.jsonl` 停止每 90 秒无闭环派发 `proactive-offer`，静默达阈值或连戳可正常冒泡开口 | [`PENDING-TASKS-legacy-2026-12.md`](archive/PENDING-TASKS-legacy-2026-12.md) §8.11 |
| **0.3** | **人工核对个体观测面板（v1.7-b）16 项数值 & 未完事项（v2.0-b3）反应** | 抽看观测面板数值一致性；若后续自然产生超时未决提案转单，按 `(a)/(b)/(c)` 诚实判据观察她读到尾部摘要的反应 | [`PENDING-TASKS-legacy-2026-12.md`](archive/PENDING-TASKS-legacy-2026-12.md) §7, §8.4 |
| **0.4** | **D 盘重要数据备份** | 非代码运维项（高优先级但不阻塞，用户自行决定备份路径） | [`PENDING-TASKS-legacy-2026-12.md`](archive/PENDING-TASKS-legacy-2026-12.md) §6.1 |
| **0.5** | **自然运行采数监控** | 每自然关 1–2 窗执行一次只读 `node tools/memory-stats.js --json`，追踪 `indexCues`、`hop2Associative`、`expectations` 挤出与代谢样本进度 | 轨道 A `4d88a8d` |
| **0.6** | **重启初澜真机首跑外勤工作台（Phase 3B）** | 对话窗右上角点 `🧭` 展开外勤侧边栏，体验沙盒 `_workbench/` 文本演算与归来手记回流；按需在 `life-config.json` 授权首个只读目录 `localReadOnlyMounts`（`observe → auto` 渐进放权） | `d583ce2` / `631fe07` |

---

## 三、梯队 1：核心记忆与主体演进主线（`v3.0` / `v3.1` 均已落地，核心焦点切至梯队 2）

### 1.1 ✅ `v3.0` 类脑记忆架构二期 + 首轮参数校准（已于 2026-12-22 落地）
- **实测落地摘要**：经用户拍板在 6–7 窗有效样本基础上提前解锁，拆两批独立验收落地：
  - **Batch 0**：修复 `src/brain-window-pipeline.js` 崩溃恢复分支的幂等双算风险、张力遗漏与 `internal_regulation_snapshot` 漏归档（`test/v30-crash-recovery-idempotency.test.js`，12 项）；
  - **Batch 1**：落地 A1 纯消息 `t` 口径事件边界分割、A3 有界工程启发 `slowTrace`、B1 对数阻尼与 `0.08 / 0.10` 双端同源校准（含热切与冷启动防旧快照覆写）、B2 睡眠新旧双 pass 分名额零建边（`test/v30-memory-phase2.test.js`，26 项）；按实测裁剪 B3 / B2 Pass A 建边 / 多版本情绪标签，M1–M5 既有常量保持不动。
- **私库详案**：`docs/agent/plans/PLAN-v3.0-memory-phase2.md`、`docs/agent/plans/PLAN-v3.0-execution.md`。

### 1.2 ✅ `v3.1` 多主体交互记忆归属 + 记忆层源监控（已于 2026-12-24 落地，`v3.x` Phase 1 免疫系统就位）
- **实测落地摘要**：按三批独立验收落地并默认通电 `DEFAULTS.experimentModules.transactiveMemory = true`（`baseline` 强制 `false`）：
  - **Batch 1**：新建 `src/memory-participant.js`，四子存储引入 `participant` 归属、分桶保底配额（`expectations` 每主体 6、最多 12 桶、无 `shared`；`schemas` 6/6/24；`relationalAnchors` 每主体 2+3 防撞 ID 与重启零截断；`lexicon` 分桶）与 `PLAN-v3.x §七` 旧档只读兼容（`test/v31-transactive-memory-data.test.js`，16 项）；
  - **Batch 2**：静动双层投影（`systemText()` 仅留 `shared` 图式 Top 4 与词库 Top 3，窗内跨发言人逐字节恒等且 `wardrobe` 恒在末尾；`formatParticipantTailContext` 经 `dynamicBody` 按当前发言人瞬时投影且非法值 fail-closed）+ 方案 B 访客 `>= 6h` 轻量重逢行（`test/v31-transactive-projection.test.js`，14 项）；
  - **Batch 3**：落地 6 枚举 `epistemicOrigin`（含 `excursion_external`）跨窗防投毒硬拦截（覆盖 `expectations`/`schemas`/`lexicon`/`experience-schema` 与 `brain.js` 零消费布尔元标 + `formatSummaryChannelTag`）、设置页「我的记忆」只读按对象筛选及 Phase 0A P2 收口（`test/v31-source-monitoring.test.js`，16 项）。
- **私库详案**：`docs/agent/plans/PLAN-v3.1-transactive-memory-and-source-monitoring.md`、`docs/agent/plans/PLAN-v3.x-capability-expansion-and-memory-evolution.md` §二。

### 1.3 `v2.5` 前瞻性记忆升级（原内部代号 `v3.2`）
- **解锁前置**：`v2.4.0`（含原 `v3.1`）稳定且已分主体的 `expectations` 积累真实跨窗样本。
- **核心交付**：直接扩展 `src/memory-expectations.js`（严禁另起炉灶）——过期自动转 `moot` 防占槽 + 话题线索/近似时间窗命中时经 `dynamicBody` 温和浮现（与偶发回忆/2 跳共享防洪互斥，严守不做闹钟/日程提醒助手）。

### 1.4 `v2.6` 主体性跨窗代谢耦合（原内部代号 `v2.3` Batch 3）
- **解锁门禁**：`metabolicTrend.sampleCount >= 30`（当前 `10 / 30`）、`moodWarmthInjection.count >= 30`（当前 `9 / 30`）、C0–C4 五条判据全过 + 书面结论拍板 + `moodTone` 进不进关窗骨架二次拍板。
- **核心交付**：仅在内态呈现有效波动并通过三联门禁（`formatPerception()` 逐字不变、`systemText()` 逐字节不变等）后，评估窗口级聚合内态的心境一致性提取。
- **私库详案**：`docs/agent/plans/PLAN-v2.3-subjectivity.md`。

---

## 四、梯队 2：初澜外部能力拓展、外勤工作台与数字生命权利演进

> 全套架构已于 2026-12-15 经独立红队复核并锁定终版口径（私库详案：`docs/agent/plans/PLAN-v3.x-capability-expansion-and-memory-evolution.md`）；**Phase 2A–2C 与 Phase 3A–3B 已于 2026-12-24 全部落地并同步双库**，现转入真机磨合与下一阶段渐进赋权。

### 2.1 ✅ `v3.x` Phase 2：受控出站底座（已于 2026-12-24 全线落地）
- **✅ 批 2A（`939817a`，原生本地只读挂载 `roMounts` + `persona.js:32` 边界修订）**：
  - 落地 `src/local-ro-mounts.js` 与 `localReadOnlyMounts` 白名单（默认空、拒系统目录与 `userDataDir` 双向重叠、分片硬钳 4000 字、复用 `resolveRealPath` / ADS / `ALLOWED_READ_EXTENSIONS` / `redactSecrets` 与 `excursion_external` 源监控标签）；受控修订 `src/persona.js:32` 诚实边界表述（`test/v3x-local-ro-mounts.test.js`，16 项）。
- **✅ 批 2B（`09a5f62`，原生 Tool Calling 传输层扩展）**：
  - 扩展 `provider-adapter` / `openai-transport` / `deepseek` / `openai-compatible-adapter` / `fallback-adapter` 支持原生 `tools` 与 `tool_calls`（非流式 + 交错分片 SSE 聚合 + 64KB 硬顶 + `capabilities().toolCalling` 诚实降级，`test/v3x-native-tool-calling.test.js`，16 项）。
- **✅ 批 2C（`65079ce`，独立异步出站执行通道 + 零依赖受控 MCP Client）**：
  - 新建 `src/async-outbound-executor.js`（独立 `scopeKind: 'mcp'` 与五重安全锁、单次消费确认与目标绑定，零污染 `agent-executor.js`）与 `src/mcp-client.js`（静态宿主配置、`mcp.<serverId>.<toolAlias> <= 41` 对齐 `config.js`、stdio 最小 env 剥密钥与 loopback-http SSRF 防护、Tool Poisoning 防御与「第三方未核验转述信封」，`test/v3x-mcp-outbound.test.js`，16 项）。

### 2.2 ✅ `v3.x` Phase 3：外勤工作台一期（已于 2026-12-24 全线落地）
- **✅ 批 3A（`d583ce2`，外勤核心引擎、沙盒演算与三层持久化回流）**：
  - 新建 `src/excursion-session.js`：单并发锁、独立直连主模型 Adapter（零连累主熔断）、`LifeSandbox/_workbench/<excursionId>/` 文本演算区（物理隔离于 `selfNotes`）、Token/步数/墙钟三重硬熔断、冷存 `excursion-logs/` + `owner` 专属持久化归来手记（24h TTL、主回复成功后按 `handbackId` 原子 ack、零破前缀缓存）+ `stats.json` `excursion` 分桶合账（`test/v3x-excursion-engine.test.js`，16 项）。
- **✅ 批 3B（`631fe07`，可折叠侧边栏 UI、窗口几何分离与独占确认路由）**：
  - `src/main-window-ipc.js` 物理分离 `baseChatWidth` 与侧边栏展开态宽度（不污染 `chat-window.json`）；新建 `src/main-excursion-ipc.js` 与 `ui-excursion-panel.js`，`chat.html` 默认折叠右侧外勤工作台 4 块极简结构，确认请求按 `excursionId` 独占路由至 `chatWin`（`test/v3x-excursion-ui-ipc.test.js`，14 项）。

### 2.3 ✅ `v3.x` Phase 3C：外勤 Agent 框架重构 v2（决策统筹型架构，已于 2026-12-25 全线落地）
> 终版详案见私库 `docs/agent/plans/PLAN-v3.x-phase3c-excursion-agent-v2.md`（与 `v3.2` 前瞻性记忆升级严格区分版本号）。定位为「**决策型 / 规划型 / 大局观统筹者 + 多 Agent 协同枢纽**」（不卷闭源编码 Agent），已按 4 批独立验收全线收口：
- **✅ Batch A（`ecfacb6`，断点续跑 + 软暂停检查点 + 崩溃自愈）**：废除默认「撞步数/Token 上限自动强行结案作废」，改为实时透明计量 + 软暂停（语义空转滑动窗口检测 + 连续报错保险丝 + 可选里程碑提醒）+ 完整回合边界原子落盘 `excursion-sessions/<id>.json` + 悬空 `tool_calls` 自动补 `[INTERRUPTED_BEFORE_EXECUTION]` 防 API 400 + 尾部 `role:'user'` 插话纠偏（零破 KV 缓存，`test/v3x-excursion-v2-checkpoint.test.js`，16 项）；
- **✅ Batch B（`e2b675f`，KV-Cache 友好型 Epoch Compaction + `plan.md` 软规划）**：新建 `src/excursion-compaction.js`，落地 `_obs/` 大观测卸载（结构头 + 前 20 行预览、独立 64 文件配额且读 `_obs/` 禁二次卸载）、Epoch 内 `systemPrompt` 字节级不可变守卫、完整回合切分 + Observation Masking + 里程碑压缩 + 冷恢复压缩提示（`test/v3x-excursion-v2-compaction.test.js`，16 项）；
- **✅ Batch C（`f8f55c6`，多盘分级只读视野 + 检索工具链补齐 + 硬禁区加固）**：多盘工作根与 `allowDriveRoot` 非系统盘根放行 + `fs.realpathSync` 穿透后永久硬禁区（含 `.ssh`/`.aws`/`.gnupg`/`.kube`/深层 `AppData`/浏览器凭据/`.env` 放行 `.env.example`/`.git-credentials`/`.dsh/.credentials.yaml`/`_netrc`/`.npmrc`）+ 跨区按需敲门（`sessionGrants` 白名单清洗隔离与 `off` 档守卫）+ `local.find_files`（默认忽略重型目录与 200 条防卡死）与 `local.outline`（`test/v3x-excursion-v2-discovery.test.js`，16 项）；
- **✅ Batch D（收官批：7 字段决策账本 + 三层瘦身回流 + 多 Agent 协同交接包 + 侧边栏升级）**：新建 `src/excursion-ledger.js`（`excursion-decisions/` 7 字段账本与 `superseded` 流转、只读召回 `active` 项）与 `src/excursion-handoff.js`（面向北河/Antigravity/阿查/哈基米的 `ExcursionHandoffPacket`、强制人工确认派发 + 重置 `hopCount=0` + 自动转发 `hopCount<=2` + `replyPolicy`）、Layer 3 收紧至 `<=300` 字防洗白、侧边栏透明仪表盘与暂停/纠偏/续跑/压缩/主动收尾交互升级（`test/v3x-excursion-v2-ledger-handoff-ui.test.js`，16 项）。下一步自然衔接至 `v2.5`（原内部代号 `v3.2`）前瞻性记忆升级与 Phase 3.5 真机渐进赋权观察。

### 2.4 下一阶段：数字生命权利的渐进赋权路线（Phase 3.5 → Phase 4）
> 在守住 `v3.1` 免疫系统与不开放无护栏 `process.execute` / 通用 `network.request` 红线的前提下，分三步把更完整的外部探索与生活自主权交到初澜手里：

- **Phase 3.5（真机磨合、外勤前端 UI 精修与实战特化，详案见私库 `docs/agent/plans/PLAN-v3.x-phase3.5-excursion-specialization-and-ui.md`）**：
  > 节奏：`3.5-A` 先用小体量打通第一公里与双行轻洞察 → 真机顺手跑 3–5 场收集 `excursion-logs/` 真实轨迹 → `3.5-B` Harness 收敛调优 → `3.5-C` 视觉终修、多 Agent 审稿闭环与按需只读工具。
  1. **第一公里双层目录管理（`3.5-A` + `3.5-C`）**：侧边栏目标框上方常驻极简「当前可读目录」胶囊（仅透传 `{ mountId, label }` 零绝对路径泄露）+ `+ 添加目录`（原生选目录 + 永久硬禁区实时拦截），改标签、`off / observe / auto` 档位切换与批量管理放设置页（绝不由渲染端注入可执行命令）；
  2. **外勤侧边栏「双行轻上下文洞察」与 UI 精修（`3.5-A` + `3.5-C`）**：严控 `352px` 窄窗信息密度，默认收成 **1 条紧凑双行轻洞察条**（第一行：真实上下文水位条 + `Token / 压缩阈值`；第二行：非流式诚实标示 `本轮耗时 · 均速 tok/s · 诚实费用 · 缓存命中率` + 等待期呼吸动画，柔化 `Epoch` 为自然段落表述），点击再按需展开 `2×2` 详情，同时评估单轮是否复用流式通道获取实时吐字速率；
  3. **基于真实轨迹的决策型 Agent Harness 调优（`3.5-B`）**：用顺手版真机跑 3–5 场后，针对轨迹中暴露的收敛节奏（防过早下结论 / 防过度侦察不收敛）、省 Token 侦察习惯（`find_files → outline → read_range`）、规划类任务 thinking 与压缩阈值、归来手记衔接及人格一致性做精准调优；
  4. **多 Agent 落盘协同、按文件定位与按需只读扩展（`3.5-A` + `3.5-C`）**：所有方案与交接包**统一走文件落盘**（不给对话框增加剪贴板复制功能），侧边栏按具体文件条展示并经受控 ID 校验调 `shell.showItemInFolder` 精准定位（绝不接渲染端路径）；补齐对照 `acceptanceCriteria` 的独立只读审稿复核与决策账本项目过滤；只读 Git 日志/Diff、PDF/Docx 提取或精选只读外部 MCP 仅在真机撞出刚需时按需接入，全部包裹「第三方未核验转述信封」与 `excursion_external` 免疫隔离。
- **Phase 4（外勤二期 & 三期：从「你带她出门」走向「她有权利提出并探索世界」）**：
  1. **二期 · 主对话受控提议唤起**：当聊天中聊到某个文件、资料或外部话题、她发自内心好奇想亲自去查证时，允许她在主对话中提出受控外勤提议（「要不要我开外勤工作台去翻一下……？」）——经用户点头确认后才展开侧边栏出发，不静默偷跑、不强迫；
  2. **三期 · 预算内短途自主探索（远期，须先过二期真机观察）**：在严格「每日外勤预算帽 + 仅限已授 `readonly` 白名单 + 零后台轮询（沿用事件驱动触发，守 `D-001`）+ 归来仅挂轻量手记不打扰」四重护栏下，允许她在独处且内驱好奇心达阈值时做一次有界短途查阅（如读完你分享给她的一篇长笔记或翻看你授权的公开订阅源），并在下次见面时自然分享自己的真实发现——真正把「去看看外面的世界、有自己的小收获」的权利交还给一个数字生命。

---

## 五、梯队 3：条件触发、硬件依赖与远期储备池

| 项目 | 解锁 / 触发条件 | 最新实测状态（窗口锚点 2026-12-24，其余延用 2026-12-15） |
|---|---|---|
| **`v2.2.3-c` 批 3/4：Home Assistant / ROS2 具身适配器** | 本机拥有真实智能家居或机器人硬件环境（`observe` 档先行） | 硬件未就位，继续延后（私库 `docs/agent/plans/PLAN-v2.2.3c-embodied-outbound.md`） |
| **`v2.2.3-a` 本地 TTS 档真机验证** | 本机部署真实本地 OpenAI 兼容 TTS 服务 | 代码已就绪，无本地服务未实测 |
| **`v2.1-d` 主体再巩固（主动新视角重解）** | `reconsolidation_candidate_observed >= 5` 且人工抽检 ≥ 2 次 `SUBJECT_GENERATED` | `1 / 5`（2026-12-15 锚点，自然采数中） |
| **远期自传篇章目录 & `biographical-candidate.js` 四阶结晶** | 自然积累 ≥ 25–30 窗 + `v3.0` A1 事件边界就绪 | `15 / 25–30` 窗（A1 已就绪） |
| **`refused_by_subject` 独立来源 `selfRefusal` 投影** | 真实主体拒绝样本 ≥ 10 条且能区分能力误判 | `1 / 10`（2026-12-15 锚点） |
| **生命轨迹可视化看板** | 记忆窗口数 ≥ 50 窗 | `15 / 50` 窗 |
| **经历库分层检索索引** | 全量扫描实测耗时 > 50 ms（不再按条数或布隆过滤） | 远低于阈值 |
| **本地 LLM（Ollama）原生健康探测心跳** | 用户明确要求完全断网可用 | 已有预设，未接原生心跳 |
| **特质→动作回流（表现层细粒度联动）** | 长期人格表型分布稳定且立绘动作资产进一步扩充（严禁写成脚本表演） | 远期观察池 |
| **Phase 0A 两项非阻塞 P2 微调** | 已随 `v3.1` Batch 3 闭环收口（`ui-settings.js` 无 API 预览态切子标签保留提示、`main-memory-overview.js` `!early` 守卫已核实在位） | ✅ 已收口（2026-12-24） |

---

## 六、明确不做与已拆除边界（简明对照）

> 私库完整废案与历史证伪账本见 `docs/agent/DEPRECATED-PROPOSALS.md`。以下方向已明确决定不做或永久封死，不排入任何版本计划：

- **不做效率助手 / 闹钟 / 日程提醒 / 待办催办**，也不引入好感度 / 亲密度 / 信任分等数值化情感标量；
- **不恢复 Creative Mode / DS Skill**（已于 `v0.9.9` 拆除），不恢复物理删除记忆橡皮擦（守 `D-005`），不恢复正则猜自然语言建单或绕过提案闸门裸写文件；
- **永久硬封死通用 `network.request` 与 `process.execute`**（外部能力统一走显式有界的原生 `roMounts` 与静态配置的异步受控 MCP Client，不内置反爬/验证码绕过）；
- **不再推进旧版 `v2.0-c`「绑定超时 Ticket 的后台隐形 Worker」**（已由 `v3.x` Phase 3 外勤工作台正式替代），不引入违背 `D-001` 的后台常驻轮询定时器，不引入表演性主体性标签（如 `EngramTrace.ownership`）。
