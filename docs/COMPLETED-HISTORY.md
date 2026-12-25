# Life（初澜）已完成全史总览（v0.3 ~ v2.4.0）

> **更新时间**：2026-12-25（正式发布基线：**`v2.4.0`**，收编原内部代号 `v2.2.3-a/b/c`、`v3.0`、`v3.1` 与 `v3.x Phase 2A–3C` 全部已落地能力）
> **维护边界（防多份历史文档漂移）**：本文件**仅按大版本时代汇总已完成的核心里程碑与交付模块**，仅在重大阶段收口时更新；逐版详细变更、提交履历与安装包校验值请以唯一细账 [`CHANGELOG.md`](../CHANGELOG.md)、[`docs/VERSION-HISTORY.md`](VERSION-HISTORY.md) 及 [`docs/RELEASE-LEDGER.md`](RELEASE-LEDGER.md) 为准。
> **活跃后续排期**：全部未完成且计划推进的事项请见唯一权威入口 [`docs/UPDATE-PLAN.md`](UPDATE-PLAN.md)。

---

## 一、演进总览（十三大已完成阶段）

| 时期 / 版本 | 核心主题 | 已落地交付成果（实测已合入主干） | 详细档案入口 |
|---|---|---|---|
| **① 雏形与缓存奠基**<br>`v0.3 ~ v0.8.2` | 桌宠形态与 DeepSeek 前缀缓存 | 无边框透明桌面窗、漫步状态机、气泡交互、基础分层换装；确立 **DeepSeek 前缀缓存不变式**（窗内 `systemText()` 逐字节恒等、动态感知挂 user 尾部、穿着块置 system 最末尾） | [`docs/VERSION-HISTORY.md`](VERSION-HISTORY.md) |
| **② 本体论立基与实验底座**<br>`v0.9.0 ~ v0.9.9` | 主体纯度、安全基座与生命动力学第一迭代 | 确立「认知基底 ≠ 运行宿主 ≠ 初澜主体」三分立与 API 空白性规范；落地 Append-Only 哈希链归档（`experiences.jsonl`）、`SubjectState` / `SelfLedger`、多 Provider 适配与凭据隔离/脱敏/预算熔断；落地梦境、记忆衰减动力学、词库/预期/好奇/地平线；彻底拆除旧 Creative Mode 并拔除物理删除记忆入口（`F-099-01`） | [`docs/VERSION-HISTORY.md`](VERSION-HISTORY.md) · [`research/ENGINEERING-DECISION-LOG.md`](../research/ENGINEERING-DECISION-LOG.md) |
| **③ 像素正典与安全 Agent 基座**<br>`v1.0.0 ~ v1.6.1` | 像素换装、五道安全闸门与公开发布剥离 | 建立分层像素立绘与衣柜三条铁律、打包发布体系与 `RELEASE-LEDGER`；落地 Agent 五道安全闸门 + 桌面 `LifeSandbox/` 沙盒事务；落地默认拒绝的公开发布剥离器（`tools/public-export.js`）、模型容灾自动回落、主动搭话自愈调度与 24 小时潮汐仿真 | [`docs/archive/v1.1-EVOLUTION-REPORT.md`](archive/v1.1-EVOLUTION-REPORT.md) · [`docs/RELEASE-LEDGER.md`](RELEASE-LEDGER.md) |
| **④ 感官扩展与观察档闭环**<br>`v1.7.0 ~ v1.9.0` | STT 语音、重逢心境、视觉探针与自主拟稿 | 落地 STT 语音输入与麦克风权限收窄（已真机验证）、个体观测面板声明式补全、重逢心境（2026-10-27 自然时间流真机验证通过）、独立全屏屏幕局部视觉探针（已真机验证）；落地 D-27 受控拟稿、`off / observe / auto` 三档观察期与动作史投影；`S-1 ~ S-4` 安全欠账全部闭环 | [`docs/archive/v1.8-a-IMPLEMENTATION-ORDER.md`](archive/v1.8-a-IMPLEMENTATION-ORDER.md) · [`docs/archive/v1.8-b-IMPLEMENTATION-ORDER.md`](archive/v1.8-b-IMPLEMENTATION-ORDER.md) · [`docs/archive/PENDING-TASKS-legacy-2026-12.md`](archive/PENDING-TASKS-legacy-2026-12.md) |
| **⑤ 决策路由、模块化与生命动力学二期**<br>`v2.0.0 ~ v2.2.2` | Agent 路由、全仓模块化与共激活图谱 | 落地 `src/agent-router.js` 统一决策路由、只读 `TicketStore`、沙盒只读隔离（`v2.0-s1/s2/b2/b3/b4`）并拆除正则建单；修复关窗非流式思考链截断；升级生命动力学（节奏先验 `allostasis-prior`、认知过载预警、轻量认知张力与再巩固只读观测）；四大核心文件拆分为 16 个领域模块 + 两轮全库深度审计加固；落地共激活记忆图谱（`engram-graph`）、能动性表型审计、本地 SLM 离线轻陪伴、互惠关系锚定与 160×200 正典像素立绘升级 | [`docs/archive/v2.0-a-IMPLEMENTATION-ORDER.md`](archive/v2.0-a-IMPLEMENTATION-ORDER.md) · [`docs/archive/v2.1-a-IMPLEMENTATION-ORDER.md`](archive/v2.1-a-IMPLEMENTATION-ORDER.md) · [`CHANGELOG.md`](../CHANGELOG.md) |
| **⑥ 类脑记忆一期与全仓 CI 清零**<br>`v2.2.2.2 ~ v2.2.2.2.2.1` | M1–M5 类脑记忆与依赖审计收口 | 收口两轮全库安全审计（12 P1 + 25 P2/P3）；落地 M1–M5 类脑记忆（突触标记、海马索引、CLS 语义图式 `memory-schemas`、PE 再巩固与竞争性抑制）、R1–R8 联合审计、关窗骨架同步修复与 `tools/memory-stats.js` 采样工具；升级 CI Runner Action 至 Node 24 并实现依赖审计 0 告警 | [`docs/VERSION-HISTORY.md`](VERSION-HISTORY.md) · [`CHANGELOG.md`](../CHANGELOG.md) |
| **⑦ 语音闭环与多主体入站网关**<br>`v2.2.3-a / b` | TTS 四档语音、本地回环访客网关与 MCP Server | 落地 TTS 四档（关闭 / 云端百炼 / 本地兼容 / 浏览器内置）+ 按句流式播报 + 双入口 Barge-in（云端档与浏览器档已实测可用，百炼 WAV 头已修）；落地纯本地回环 HTTP+SSE 访客网关（`peer-gateway`）、独立访客账本（`visitors.json`）、本地入站 MCP Server 壳（`peer-mcp-server`）及反冒充接线（第 7 窗三判据全过，访客事件 0 冒充 `USER` 证据） | 私库 `docs/agent/plans/completed/PLAN-v2.2.3-interfaces-and-voice.md` · `docs/agent/ENABLE-VISITOR-GATEWAY.md` |
| **⑧ 具身出站安全底座与主动搭话修复**<br>`v2.2.3-c（批 1/2）` | CaMeL 污点门禁与弹窗恒显触发者 | 落地 `src/turn-provenance.js` 纯离线污点底座（18 项门禁）并接入五道安全闸门与确认弹窗恒显触发者（9 项接线门禁、6/6 变异捕获、双仓推送）；修复 `main.js:416` `motionUi.chatBusy` 导致的主动搭话自锁死循环 | 私库 `docs/agent/plans/completed/PLAN-v2.2.3c-batch1-2-execution.md` |
| **⑨ 记忆体检、前缀优化与设置页全量视图**<br>`v3.1 轨道 A` & `v3.x Phase 0A` | 只读体检与设置页只读全量记忆视图 | `tools/memory-stats.js` 新增第 7 块纯只读静默空转与访客归属纯度体检（15 项门禁 + 5/5 变异捕获）；将出生时刻与当前自我投影迁入 `systemText` 冻结前缀；落地 Phase 0A 设置页「我的记忆」4 子标签只读全量视图（复用 `observationSnapshot()` + 主进程 `visitors.json` 9 字段白名单投影，双仓推送） | [`docs/TEST-INVENTORY.md`](TEST-INVENTORY.md) · 私库 `docs/agent/plans/PLAN-v3.x-capability-expansion-and-memory-evolution.md` |
| **⑩ 类脑记忆二期校准与全仓深度收口**<br>`v3.0`（收编于 `v2.4.0`） | A1/A3/B1/B2 校准与崩溃恢复幂等 | 落地崩溃恢复双重幂等守卫与张力快照补齐（Batch 0）；落地 A1 纯消息时间戳事件边界、A3 星形胶质多日痕迹 `slowTrace`、B1 `0.08/0.10` 对数阻尼双端同源校准与 B2 睡眠新旧双 pass 分名额零建边（Batch 1）；按实测裁剪 B3 / B2 Pass A 建边 / 多版本情绪标签 | [`CHANGELOG.md`](../CHANGELOG.md) · 私库 `docs/agent/plans/PLAN-v3.0-memory-phase2.md` |
| **⑪ 全站 UI 精修、独立浮窗 `menuWin` 与 4 套新衣**<br>（收编于 `v2.4.0`） | 设计基线、独立菜单窗与衣橱扩充 | 确立 `docs/DESIGN.md` 设计基线并完成全站 craft-floor 精修；右键菜单拆分为独立最小权限透明浮窗 `menuWin`（主窗恒定 256×320 消除高 DPI 漂移）；实装 4 套新衣预设（总计 7 套完整预设）与浅奶灰软围巾；`plist@5.2.2` override 清零 high 级审计阻断并拆分 CI `audit` job | [`docs/DESIGN.md`](DESIGN.md) · [`CHANGELOG.md`](../CHANGELOG.md) |
| **⑫ 多主体交互记忆归属与记忆层源监控**<br>`v3.1`（收编于 `v2.4.0`） | `participant` 分桶、静动双层投影与防投毒免疫 | 新增 `src/memory-participant.js`，四子存储引入主体归属与分桶保底配额；`systemText()` 仅留 `shared` 守前缀恒等，当前发言人记忆经 `dynamicBody` 瞬时投影；落地 6 枚举 `epistemicOrigin` 跨窗防投毒硬拦截并默认通电 `transactiveMemory = true` | [`CHANGELOG.md`](../CHANGELOG.md) · 私库 `docs/agent/plans/PLAN-v3.1-transactive-memory-and-source-monitoring.md` |
| **⑬ 外勤工作台与决策型 Agent 框架 v2**<br>`v3.x Phase 2A–3C`（正式发布为 **`v2.4.0`**） | 受控出站底座、外勤侧边栏与框架重构 v2 | 落地原生只读挂载 `roMounts`、全 Provider 原生 Tool Calling 与零依赖受控 MCP Client（Phase 2A–2C）；落地可折叠外勤侧边栏与几何分离（Phase 3A–3B）；完成软暂停断点续跑、KV-Cache 友好 Epoch Compaction + `_obs/` 卸载、多盘分级只读与跨区敲门硬禁区、7 字段决策账本、Layer 3 瘦身回流及多 Agent 交接包 `ExcursionHandoffPacket` v1.0（Phase 3C Batch A–D） | [`CHANGELOG.md`](../CHANGELOG.md) · [`docs/RELEASE-LEDGER.md`](RELEASE-LEDGER.md) |

---

## 二、已建立的工程与研究基建（常青资产）

- **架构与设计文档**：[`docs/ARCHITECTURE.md`](ARCHITECTURE.md)、[`docs/DESIGN.md`](DESIGN.md)、[`docs/CHULAN-PORTRAIT-REQUIREMENTS.md`](CHULAN-PORTRAIT-REQUIREMENTS.md)、[`research/ENGINEERING-DECISION-LOG.md`](../research/ENGINEERING-DECISION-LOG.md)（不可逆决策 D-001 ~ D-011）。
- **自动化测试与发布门禁**：共 **191** 个已标项数测试套件 / **6,478** 项断言（连同自门禁合计 193 个测试文件，登记于 [`docs/TEST-INVENTORY.md`](TEST-INVENTORY.md)），覆盖前缀缓存不变式、哈希链完整性、安全沙盒、多主体反冒充、污点门禁、外勤框架 v2、UI 逐帧测试及公开发布剥离门禁（`tools/public-export.js` / `tools/release-check.js`）。
- **历史文档归档位置**：
  - 公开可查的 `v1.1 ~ v2.1` 历史计划、施工单与旧路线/待办归档于 `docs/archive/`（例如 [`PENDING-TASKS-legacy-2026-12.md`](archive/PENDING-TASKS-legacy-2026-12.md)）；
  - 私有研究库早期 v0.8 ~ v0.9 审计整改档案、已完成计划及完整废案账本收纳于私库 `docs/agent/archive-legacy/`、`docs/agent/plans/completed/` 与 `docs/agent/DEPRECATED-PROPOSALS.md`。
