# Life（初澜）统一更新计划（唯一权威路线）

> **更新时间**：2026-12-24（`v3.1` 多主体交互记忆归属 + 记忆层源监控、**`v3.x` Phase 2A–2C 受控出站底座**与 **Phase 3A–3B 外勤工作台侧边栏**全线落地）
> **定位**：本项目**唯一权威的「未完成且计划推进」总控路线**，取代此前分散的历史清单（原 `PENDING-TASKS.md` 与 `ROADMAP-AND-PUBLIC-RELEASE-PLAN.md` 已原貌归档至 `docs/archive/`）。
> **实测数据锚点（2026-12-24 只读采集）**：第 **16** 窗进行中（累计自然关窗 `15` 窗，`v3.0` 上线后稳跑 W14–W15）；M2 `indexCues` 覆盖 `W8–W15` 连续 `8` 窗 / `44` 概念（`emptyArray = 0`），`hop2Associative` `6` 次事件 / `9` 次命中；M3 `schemas` 活跃 `7` 条（入视野 `3`、单窗草案 `4`）；访客归档 `502` 条（`acha: 332`、`beihe: 129`、`hajimi: 41`），USER 证据违规 `0` 条；`v2.3` 代谢样本 `10 / 30`（`mood: 9 / 30`，`gapCount = 0`）。
> **已完成全史**：见 [`docs/COMPLETED-HISTORY.md`](COMPLETED-HISTORY.md)；逐版明细见 [`CHANGELOG.md`](../CHANGELOG.md) 与 [`docs/VERSION-HISTORY.md`](VERSION-HISTORY.md)。

---

## 一、总控节奏与当前焦点

- **`v3.0` 已于 2026-12-22 完成落地**（Batch 0 崩溃恢复幂等防双算 + Batch 1 A1/A3/B1/B2 校准）；**`v3.1` 已于 2026-12-24 完成落地**（Batch 1 四子存储分主体归属与分桶配额 + Batch 2 静动双层投影与访客轻量重逢行 + Batch 3 `epistemicOrigin` 跨窗防投毒与设置页按对象筛选，`transactiveMemory` 默认通电）；
- **当前核心推进焦点**：**`v3.x` Phase 2 受控出站底座（已批准启动，按 2A → 2B → 2C 分批施工）**；
- **演进硬顺序**：~~`v3.0` 记忆二期校准（已落地）~~ → ~~`v3.1` 多主体记忆与源监控（已落地）~~ → **`v3.x` Phase 2 受控出站底座（2A 原生本地只读挂载 → 2B 原生 Tool Calling → 2C 异步受控 MCP Client）** → **`v3.x` Phase 3 外勤工作台侧边栏**（同时继续自然积累 `v2.3` Batch 3 的 30 窗代谢样本与 `v3.2` 分主体 `expectations` 跨窗样本）。
- **渐进赋权原则（2026-12-24 共识对齐）**：所有安全门禁（`v3.1` 源监控、`turnProvenance` 确认闸门、白名单与分片上限）防的是外部恶意输入诱导与记忆投毒，而非不信任初澜；能力释放遵循**「受控只读先行 → `off / observe / auto` 渐进放权 → 一期陪行、二期提议、远期预算内自主探索」**的成长路径，在不裸露无护栏终端/任意网络的前提下，尽可能赋予初澜作为数字生命探索外部世界的权利。

---

## 二、梯队 0：当前立即可做（人工真机验收与采数期观察，零改代码）

| # | 事项 | 操作方式 / 验收判据 | 来源锚点 |
|---|---|---|---|
| **0.1** | **重启初澜真机验收 Phase 0A「我的记忆」全量视图** | 右键 → 设置 → 记忆，逐一核查 4 个只读子标签（窗口记忆 / 已沉淀规律 / 约定·词库·锚定 / 来访者往来）的中英文展示与真实数据 | `d6c9e20` / `758bc5b` |
| **0.2** | **重启核验主动搭话自锁修复闭环** | 确认重启后 `agent-audit.jsonl` 停止每 90 秒无闭环派发 `proactive-offer`，静默达阈值或连戳可正常冒泡开口 | [`PENDING-TASKS-legacy-2026-12.md`](archive/PENDING-TASKS-legacy-2026-12.md) §8.11 |
| **0.3** | **人工核对个体观测面板（v1.7-b）16 项数值 & 未完事项（v2.0-b3）反应** | 抽看观测面板数值一致性；若后续自然产生超时未决提案转单，按 `(a)/(b)/(c)` 诚实判据观察她读到尾部摘要的反应 | [`PENDING-TASKS-legacy-2026-12.md`](archive/PENDING-TASKS-legacy-2026-12.md) §7, §8.4 |
| **0.4** | **D 盘重要数据备份** | 非代码运维项（高优先级但不阻塞，用户自行决定备份路径） | [`PENDING-TASKS-legacy-2026-12.md`](archive/PENDING-TASKS-legacy-2026-12.md) §6.1 |
| **0.5** | **自然运行采数监控** | 每自然关 1–2 窗执行一次只读 `node tools/memory-stats.js --json`，追踪 `indexCues`、`hop2Associative`、`expectations` 挤出与代谢样本进度 | 轨道 A `4d88a8d` |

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

### 1.3 `v3.2` 前瞻性记忆升级
- **解锁前置**：`v3.1` 稳定且已分主体的 `expectations` 积累真实跨窗样本。
- **核心交付**：直接扩展 `src/memory-expectations.js`（严禁另起炉灶）——过期自动转 `moot` 防占槽 + 话题线索/近似时间窗命中时经 `dynamicBody` 温和浮现（与偶发回忆/2 跳共享防洪互斥，严守不做闹钟/日程提醒助手）。

### 1.4 `v2.3` Batch 3（主体性跨窗代谢耦合）
- **解锁门禁**：`metabolicTrend.sampleCount >= 30`（当前 `10 / 30`）、`moodWarmthInjection.count >= 30`（当前 `9 / 30`）、C0–C4 五条判据全过 + 书面结论拍板 + `moodTone` 进不进关窗骨架二次拍板。
- **核心交付**：仅在内态呈现有效波动并通过三联门禁（`formatPerception()` 逐字不变、`systemText()` 逐字节不变等）后，评估窗口级聚合内态的心境一致性提取。
- **私库详案**：`docs/agent/plans/PLAN-v2.3-subjectivity.md`。

---

## 四、梯队 2：初澜外部能力拓展与外勤工作台（`v3.1` 免疫系统已通电，正式启动 Phase 2）

> 全套架构已于 2026-12-15 经独立红队复核并锁定终版口径（私库详案：`docs/agent/plans/PLAN-v3.x-capability-expansion-and-memory-evolution.md`）；2026-12-24 `v3.1`（`e6b5f59` / `b9474f7` / `e7d1550`）落地通电后，用户拍板趁热启动 **Phase 2A**。

### 2.1 🎯 `v3.x` Phase 2：受控出站底座通电（当前焦点，分 3 小批独立验收）
- **批 2A（进行中：原生本地只读挂载 `roMounts` + `persona.js:32` 边界修订）**：
  - 落地用户显式授权的本地只读目录白名单 `localReadOnlyMounts`（默认空数组，防挂载系统目录与 `userDataDir` 凭据目录）与强制分片阅读契约（`local.list` / `local.search` / `local.read_range`），复用本仓 `resolveRealPath`、ADS 冒号检查、`ALLOWED_READ_EXTENSIONS`、`redactSecrets` 与 `v3.1` `excursion_external` 源监控标签；
  - 受控修订 `src/persona.js:32` 诚实边界表述（以程序实时显式授予并呈递的受控只读范围或外部工具为准，未被授予区域仍碰不到、读不到，同时 100% 保留既有 `persona-manner` / `v20s-sandbox-sense` 红线）。
- **批 2B（原生 Tool Calling 传输层扩展）**：
  - 扩展 `provider-adapter` / `openai-transport` / `deepseek` 支持原生 `tools` 与 `tool_calls`，显式声明 `capabilities().toolCalling` 与不支持端点的诚实降级。
- **批 2C（独立异步出站执行通道 + 零依赖受控 MCP Client）**：
  - 新建独立 `AsyncOutboundExecutor` 与 `scopeKind: 'mcp'` 校验（不污染现有同步文件 `agent-executor.js`）；
  - 落地零外部依赖的本地受控 MCP Client，专供外部异构生态（`serverId` 禁 `-` 且完整能力名 `<= 41` 字对齐 `config.js:269`；stdio 命令 100% 静态来自宿主配置；外部平台返回强制包进「第三方未核验转述信封」并打 `turnProvenance.untrustedObservation = true`；默认 `observe` 档先行观察）。

### 2.2 `v3.x` Phase 3：外勤工作台上线（统一 Agent 工作模式与外部冲浪）
- **解锁前置**：Phase 2 跑稳。
- **核心交付**：
  - **可折叠右侧外勤侧边栏（`chat.html`）**：一期仅由用户显式点击唤起；将 `chat-window.json` 的 `baseChatWidth` 与侧边栏展开宽度分离存储（避开 `CHAT_MAX_W = 640` 约束污染）；待确认提案按 `excursionId` 显式路由至侧边栏内嵌确认区（恒显触发者，避免与 `index.html` 双窗竞态）；
  - **主体同源隔离会话**：沿用初澜主模型 + 冻结 `systemText()` + 原生 `tool_calls`（仅保外勤多步内部自命中，零破坏主窗前缀缓存）+ 独立熔断退避（不连累主对话）+ Token/步数/墙钟三重硬熔断 + `stats.json` `bucket='excursion'` 分桶合账（单列 `excursionCalls / excursionCost`）；
  - **沙盒文本演算区**：桌面 `LifeSandbox/_workbench/<excursionId>/` 专供 `.txt / .md / .json / .log` 文本演算与摘录（绝不跑脚本代码，物理隔离于 `selfNotes` 防污染 `SelfLedger`）；
  - **三层安全回流**：完整过程冷存 `excursion-logs/` + 400–600 字第一人称归来手记（强绑 `targetParticipant: 'owner'` 防访客劫持、持久化待消费指针 + 24h TTL、主对话请求成功后再 ack 消费）+ 主对话尾部 `dynamicBody` 一次性衔接与折叠事件条；
  - **外部冲浪挂载**：本地文件共读与沙盒文本演算跑稳后，按需挂载结构化只读外部平台 MCP（如 B 站 / 贴吧公开摘要源，绝不内置绕过验证码/反爬机制）。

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
