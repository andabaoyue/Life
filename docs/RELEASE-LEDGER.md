# 发布账本（Release Ledger）

> **性质**：每次公开版本发布的**事实档案**。只记录已发生的事实，不写计划。
> **为什么要有这个文件**：2026-10-28 查历史时发现，v1.6.0 的安装包是坏的（代码修了但包没重打）、
> v1.1.1 有 tag 却没建 Release —— 这些全靠翻网页推断，太费劲且容易错。有账本就不用猜。
> **纪律**：发布后**立即**补记，不要事后追忆；SHA-256 必须来自 GitHub 资产 digest（或本地实测），
> 不得复制粘贴未经核对的值。

---

## 发布仓库

| 角色 | 地址 | 说明 |
|---|---|---|
| **公库（对外）** | `https://github.com/andabaoyue/Life.git` | 剥离后的可运行仓库，独立历史 |
| 私库（内部） | `https://github.com/andabaoyue/Life-Chulan.git` | 完整开发历史 |

> ⚠️ 两个仓库**无共同祖先**（公库根提交 `141533b`，私库根提交 `1e93185`）。
> 公库同步方式：`public-export --out` 物化 → 在公库 worktree 提交 → **普通 push（不 force）**。
> 只要提交的父节点是公库当前 HEAD，就是 fast-forward。

---

## v2.4.0 · 2026-12-25

> **性质**：继 `v2.2.2.2.2`（2026-12-02）之后的**首个正式安装包大版本**，包版本号正式由 `2.2.2` 升级为 **`2.4.0`**，产物文件名升级为 `Life-2.4.0-*`。完整收编此前未单独发包的六大演进主线（外勤工作台与决策型 Agent 框架 v2、类脑记忆二期校准与多主体交互记忆/源监控、语音合成/访客网关/触发溯源、160×200 高清像素立绘与 8 态表情/歇息姿态/125% DPI 修复、全站 UI 精修与独立右键浮窗 `menuWin` + 4 套新衣、依赖审计清零与工程门禁）。

| 项 | 值 |
|---|---|
| 版本（Tag / Release） | **v2.4.0** |
| 包版本（package.json） | `2.4.0` |
| 公库 tag | `v2.4.0`（annotated，tag 对象 `9c26e73` → 提交 `5c60eef`） |
| 公库 tagged 提交 | **`5c60eef`**（`chore(release): 同步 v2.4.0 正式版代码、测试与发版文档`） |
| 私库 tag | `v2.4.0`（annotated，tag 对象 `07cfc6d` → 提交 `079b1dd`） |
| 私库 tagged 提交 | **`079b1dd`**（`chore(release): 升级版本至 v2.4.0 并定稿更新日志与路线图`） |
| 云端 CI | 公库 Run **`#51710891510`**（2m29s，`audit` / `test` / `package-closure` 全绿）；私库 Run **`#51710876009`**（2m55s，全绿） |
| Release | `https://github.com/andabaoyue/Life/releases/tag/v2.4.0` |
| 公开集文件数 | **509**（按规则排除 259 个私库/开发文件，0 泄露 / 0 断链） |
| 资产数 | **3**（`Life-2.4.0-Setup.exe` + `Life-2.4.0-win-x64-portable.exe` + `Life-2.4.0-win-x64.zip`） |

> ⚠️ **两个 tag 为各自仓库独立对象**，指向各自发版 `main` HEAD；已用 `git ls-remote` 核对 `refs/tags/v2.4.0^{}` 与各自发版 commit 逐位一致。本账本条目在发版后立即补记并仅推 `main`，**不移动已发布的 `v2.4.0` tag**。

### 交付物

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-2.4.0-Setup.exe` | 121,310,329 | `ae998567e93de5f7a8fa090480fcf2b0193c6d075e15a5f7585b67ad6c230fdd` |
| `Life-2.4.0-win-x64-portable.exe` | 110,249,449 | `d82b1fcee77c9a4605db4fd06b67ac5609fbc0116735a8fb39e143e9d0bbdf23` |
| `Life-2.4.0-win-x64.zip` | 154,238,131 | `d1a647c55beabae8e41d062909ebeec5c9814d58e79ebbb3acf7228d17e9abcd` |

> ✅ 三个 digest 来自 `gh release view v2.4.0 --repo andabaoyue/Life --json assets`（`digest` 字段），与本地 `Get-FileHash -Algorithm SHA256` 及文件字节数逐位比对：**3/3 MATCH**。Release 仅上传以上 3 份安装包，未上传 `latest.yml` / `.blockmap`。

### 主要内容

- **外勤工作台与决策型 Agent 框架 v2（原 `v3.x` Phase 2A–3C）**：落地原生只读挂载 `roMounts`、全 Provider 原生 Tool Calling 与零依赖受控 MCP Client；落地可折叠外勤侧边栏（几何物理分离不污染 `chat-window.json`、`excursionId` 独占确认路由）；实现软暂停检查点与断点续跑、悬空 `tool_calls` 崩溃自愈、KV-Cache 友好型 Epoch Compaction + `_obs/` 卸载与 `plan.md` 软规划、多盘分级只读与跨区按需敲门（含实路径硬禁区与 Linux 跨平台兼容）、7 字段决策账本、Layer 3 `<= 300` 字瘦身回流及面向多 Agent 的 `ExcursionHandoffPacket` v1.0。
- **类脑记忆二期校准与多主体交互记忆（原 `v3.0` / `v3.1`）**：落地崩溃恢复双重幂等守卫、A1 事件边界分割、A3 `slowTrace`、B1 `0.08/0.10` 对数阻尼校准与 B2 睡眠双池配额；新增 `src/memory-participant.js` 四子存储主体归属、静动双层投影（守前缀缓存逐字节恒等）、6 枚举 `epistemicOrigin` 源监控防投毒及设置页只读「我的记忆」全量视图。
- **语音合成、访客网关与触发溯源（原 `v2.2.3-a/b/c`）**：落地四档 TTS 流式播报与 Barge-in、纯本地回环 HTTP+SSE 访客网关与 MCP Server 壳、`turnProvenance` 触发溯源污点门禁与确认卡片恒显触发者，并修复主动搭话会话锁自锁缺陷。
- **160×200 高清像素立绘、全站 UI 精修、`menuWin` 与 4 套新衣**：完成 160×200 高清像素立绘换代、8 态表情/歇息姿态、悬停滚轮切换体型与 125% DPI 对话窗稳定性修复；确立 `docs/DESIGN.md` 设计基线并将右键菜单拆为独立最小权限浮窗 `menuWin`；实装 4 套新衣（总计 7 套完整预设）与浅奶灰软围巾。
- **依赖审计与门禁**：`plist@5.2.2` / `tar@8.0.5` override 清零 high 级审计阻断并拆分 CI 独立 `audit` job；**191 个已标项数套件 / 6,478 项断言**（共 193 个测试文件）全绿、`tools/check.js` 351 JS 全过、`tools/asar-check.js` PASS 8 / FAIL 0（251 条目）、`tools/artifact-freshness.js --strict` `checked=228 stale=0 missing=0`、`tools/release-check.js` **PASS 13 / WARN 0 / FAIL 0**（PE overlay：`Setup.exe` 115.6MB、`portable.exe` 105.1MB）。

### 已知限制

1. `Life-2.4.0-Setup.exe` 本轮构建成功且 PE overlay（115.6MB）与 SHA-256 校验通过，但**未在干净 Windows 环境执行完整安装/卸载真机实跑**；追求零侵入开箱体验的用户仍可优先使用 `portable.exe` 或 `.zip`。
2. 安装包未做商业代码签名，Windows SmartScreen 首次运行提示属正常现象。
3. 本机 `npm audit` 因默认源为 `npmmirror.com` 返回 404，依赖审计结果以云端 GitHub Actions 官方源 `audit` job（Run `#51710876009` / `#51710891510` 均 `success`）为准。

---

## v2.2.2.2.2 · 2026-12-02

> **性质**：`v2.2.2` / `v2.2.2.2` 底座上的 **类脑记忆架构升级（M1–M5 与三项零 API 神经科学补充）、联合深度审计收口（R1–R8 与最终补齐）及 CI 依赖审计清零闭环版**。
> **包版本号仍保持 `2.2.2`** —— 沿用三段 SemVer 铁律（`npm ci`、`electron-builder` 与 `tools/release-check.js` 均按 3 段校验），仅以 Annotated Git Tag 与 GitHub Release 区分本修订，**产物文件名保持 `Life-2.2.2-*`**。

| 项 | 值 |
|---|---|
| 版本（Tag / Release） | **v2.2.2.2.2** |
| 包版本（package.json） | `2.2.2`（不变） |
| 公库 tag | `v2.2.2.2.2`（annotated，tag 对象 `6c9df5e` → 提交 `4fb1aad`） |
| 公库 tagged 提交 | **`4fb1aad`**（`chore(release): 同步 v2.2.2.2.2 发版文档与审计说明`） |
| 私库 tag | `v2.2.2.2.2`（annotated，tag 对象 `9f9be72` → 提交 `91f09aa`） |
| 私库 tagged 提交 | **`91f09aa`**（`docs(release): 收口 v2.2.2.2.2 发版文档与审计说明`） |
| 云端 CI | Run **`#46787557141`**（`test` 2m6s + `package-closure` 13s 均 `success`；https://github.com/andabaoyue/Life/actions/runs/46787557141 ） |
| Release | https://github.com/andabaoyue/Life/releases/tag/v2.2.2.2.2 |
| 公开集文件数 | **399**（按规则排除 42 个私库/开发文件） |
| 资产数 | **2**（`Life-2.2.2-win-x64-portable.exe` + `Life-2.2.2-win-x64.zip`） |

> ⚠️ **两个 tag 为各自仓库独立对象**，指向各自发版 `main` HEAD；已用 `git ls-remote` 核对 `refs/tags/v2.2.2.2.2^{}` 与各自发版 commit 逐位一致。本账本条目在发版后立即补记并仅推 `main`，**不移动已发布的 `v2.2.2.2.2` tag**。

### 交付物

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-2.2.2-win-x64-portable.exe` | 110,026,101 | `e2d03288a88e4253f6f390a826d21c0760a7b2b264dbf423229618497f074176` |
| `Life-2.2.2-win-x64.zip` | 153,955,726 | `b09bd3544f037dddafe8404a9363c35831ded80c235adfbf11b3083e6232bfff` |

> ✅ 两个 digest 来自 `gh release view v2.2.2.2.2 --repo andabaoyue/Life --json assets`（`digest` 字段），与本地 `crypto.createHash('sha256')` 及文件字节数逐位比对：**2/2 MATCH**。

> 🔴 **为什么本版未附 `Setup.exe`**（仅 2 个资产，沿用 v1.9.0 ~ v2.2.2 惯例）：
> 本轮 `npm run build:win`（`electron-builder@26.18.1`）在 NSIS 卸载器导出阶段再次遭遇本机阻断（`Life-2.2.2-Setup.exe process failed 3221225794`），仅产出 `231,918` 字节空壳存根及两份 `.nsis.7z` 残余（已清理，并同步清理 `dist/` 中旧版遗留的 `Life-2.2.2-Setup.exe.blockmap` / `latest.yml`）。留存的 `portable.exe`（PE 头 `77 90` 有效、overlay=`104.9MB`）与 `win-x64.zip`（含完整 `LICENSE` 与 `NOTICE`）均通过全部校验。

### 主要内容

- **类脑记忆架构升级（M1–M5 与三项零 API 神经科学补充）**：M1 突触标记与回溯捕获/前向敏化（`+0.04`）/清醒打标接梦境、`computeWindowArousalTrajectory` 与 `evaluateDreamGate` 前移至 `closeWindow()` 前；M2 海马概念索引二分图/2 跳扩散唤醒/IDF 阻尼/2 字中文+纯 ASCII 词边界正则/SHY 防饱和/`takeAssociativeCue()` 互斥挂尾与 `path-dependency` 第 5 维 `Memory Accessibility`；M3 CLS 语义图式单窗隔离/二次同化入视野/星形胶质 6 窗资格迹 TTL；M4 四重 PE 再巩固失稳门禁与 `schema_reconsolidation` 四方白名单+Replay 兼容；M5 关窗同拍温和抑制（`*0.85` 下限 `0.50`）及崩溃幂等收尾。
- **联合深度审计收口（R1–R8 与最终补齐）**：收口 R1–R8 全部边界（显著性 `[0.10, 0.35]`、禁止同窗摘要覆写+`lastRegisteredWindow` 水位、`computeSchemaPeScore` 校准+`>=0.90` 短接守卫、全链路保护当窗 `winNo`、缺省 `indexCues` 跳过建索、`stableUserFacts` 数组层过滤防抄写、回放尊重正整数 `item.windowNo`）；最终补齐满 12 条配额淘汰排除当窗新建草案（`createdWindow === winNo`）及优雅降级注释、`memory.js:1800` / `path-dependency.js:650` 前提注释，以及 `reset()` 水位归零与满配额 W20 草案保护回归。
- **CI 依赖审计清零与门禁闭环**：无 `--force` 执行 `npm audit fix` 清零 high/critical（`cross-spawn` `7.0.6→7.1.2`、`tar` 刻意降级 `7.5.22→7.5.21` 规避 `GHSA-25mm-r35j-6hgm` `UnpackSync` 回归、`electron-builder` `26.15.3→26.18.1`，剩余 6 条 moderate 均属构建链 `minimatch` 且不进产物）；中断公库此前连续 8 次 CI 失败，云端 `test` + `package-closure`（Run `#46774527925` 首次全绿、`#46787557141` 发版基线全绿）全部跑通。
- **门禁**：**159 个已标项数套件 / 5835 项断言**（`node test/docs.test.js` 全量执行 `executed=159` 0 FAIL，含 `ui_test.py` 171/171；新增 `v22222-stc-hippo-index` 23 项、`v22222-cls-reconsolidation-gate` 17 项）+ `test/gate-selfcheck.test.js` 全绿；`tools/check.js` 291 JS 文件全过、`tools/asar-check.js` PASS 8 / FAIL 0（181 个条目）、`tools/artifact-freshness.js --strict` `checked=160 stale=0 missing=0`、`tools/public-export.js --check` PASS（399 文件零泄露）、`tools/release-check.js`（私库 **PASS 13 / WARN 0 / FAIL 0**）、`npm audit --audit-level=high` 退出码 `0`。

### 已知限制

1. `Setup.exe` 本轮因 NSIS 卸载器导出 `3221225794` 阻断未能构建，故未随本 Release 附上安装向导包（用户需安装器可等待下一轮干净终端构建，或直接使用本次已验证通过的 `portable.exe` / `.zip`）。
2. 公库侧 `tools/release-check.js` 报 `PASS 11 / WARN 2 / FAIL 0`（两条 WARN 为公开工作树不带 `dist/` 的按设计跳过项）。
3. 云端 GitHub Actions 日志含 `actions/checkout` / `setup-node` / `setup-python` 的 Node 20 弃用提示（已被 Runner 强制运行在 Node 24 上，已在 `docs/PENDING-TASKS.md` §8.8 登记为低优先级后续待办）。

> 📌 **历史台账事实勘误（不动历史条目正文，特此附记）**：经远端 `git ls-remote` 实测，私库远端早于 `v2.2.2.2` 已存在 `v0.9.9` 与 `v1.6.1` 两个早期 tag（上述 `v2.2.2.2` 历史条目中「此前私库远端无 tag」的表述不准确，实为「此前私库远端仅存在 `v0.9.9` / `v1.6.1` 两个早期 tag」）；另公库历史 `v1.6.1` tag 对象（`00db85f`）与私库相同并跨库指向私库提交 `6aa9085`，属旧版历史孤例，按不改写已发布历史 tag 原则保持不动。本版 `v2.2.2.2.2` 双库 tag（`9f9be72` / `6c9df5e`）均已核验独立且位于各自 `main` 祖先链内。

---

## v2.2.2.2 · 2026-12-01

> **性质**：`v2.2.2` 的**安全与可靠性修订版**（不升 `v2.2.3`：无新增能力、无架构变更，只有两轮全库深度审计收口）。
> **包版本号仍为 `2.2.2`** —— 刻意不改成 `2.2.2.2`：`npm ci`、`electron-builder` 与 `tools/release-check.js`
> 都按 **3 段 SemVer** 校验（`release-check` 直接比对 `research-export.getAppVersion()` 与
> `package.json.version`，README 首行也按 3 段校验），升成 4 段会让这三条门禁同时失败。
> 本修订仅以 Git Tag 与 GitHub Release 区分，**产物文件名保持 `Life-2.2.2-*`**。

| 项 | 值 |
|---|---|
| 版本（Tag / Release） | **v2.2.2.2** |
| 包版本（package.json） | `2.2.2`（不变，见上方说明） |
| 公库 tag | `v2.2.2.2`（annotated，tag 对象 `9ce221e` → 提交 `7610a9a`） |
| 公库提交 | **`7610a9a`**（`chore(release): 同步 v2.2.2.2 审计修订版发版文档`） |
| 私库 tag | `v2.2.2.2`（annotated，tag 对象 `9a795fa` → 提交 `34d5936`） |
| 私库提交 | **`34d5936`**（`docs(release): 收口 v2.2.2.2 审计修订版版本号与发版文档`） |
| Release | https://github.com/andabaoyue/Life/releases/tag/v2.2.2.2 |
| 公开集文件数 | **396**（按规则排除 42 个私库/开发文件） |
| 资产数 | **3**（含 `Setup.exe` —— 与 v1.9.0 ~ v2.2.2 不同，本轮未被 Defender 阻断） |

> ⚠️ **两个 tag 是各自独立的对象**，指向各自仓库的 HEAD（两库无共同祖先，同一 tag 名不可能指向同一提交）。
> 已用 `git ls-remote --tags <remote> "refs/tags/v2.2.2.2^{}"` 与各自 `refs/heads/main` 逐位核对一致。
> **与 v2.2.2 及更早版本的惯例差异**：此前 Tag 只打在公库（私库远端无 tag（⚠️ 该表述已勘误，见上方 v2.2.2.2.2 条目末尾附记））。本版按「公私库各自打 tag 指向各自 HEAD」
> 执行，因此私库远端也出现了 `v2.2.2.2`。这是刻意的口径变化，不是失误。

### 交付物

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-2.2.2-Setup.exe` | 101,024,074 | `d50b6dfa0003bc5632d1f95baf5ecbe1106a3a9ba5448321974c81c272edd8e8` |
| `Life-2.2.2-win-x64-portable.exe` | 100,784,454 | `ac161eb8decc84907a9a7af110fd72d6afc137ee4b7b725f8e01204b4975754a` |
| `Life-2.2.2-win-x64.zip` | 153,938,544 | `b5acc462180e91d9139e11b3d8135ad2ed7843b900b02d8edb23733bbf39f636` |

> ✅ 三个 digest 来自 `gh release view v2.2.2.2 --json assets`（`digest` 字段），与本地
> `crypto.createHash('sha256')` 逐文件实测**逐位一致**（字节数与 digest 两项同时核对，脚本判定 3/3 MATCH）。

> ✅ **本版首次附上 `Setup.exe`**（与 v1.9.0 / v2.0.0 / v2.1.0 / v2.1.1 / v2.1.2 / v2.2.2 不同）：
> 历次 NSIS 卸载器导出阶段被本机 Defender 实时保护阻断（`exit code: 3221225794`），只剩
> `231,8xx` 字节的空壳存根。**本轮构建成功**，`Setup.exe` 为 101,024,074 字节的真实 PE
> （首两字节 `MZ` = `77 90` 有效），`tools/release-check.js` 的 PE overlay 校验
> 报 `overlay=96.3MB` 通过，且**无 `.nsis.7z` 中间残留**。
> ⚠️ 该安装器**未做真机安装卸载实测**（本轮只做到「构建成功 + PE overlay 有效 + 文件系统校验」，
> 未在干净环境实跑一遍装/卸），这一条如实记明。

### 主要内容

- **Batch A（主进程安全、Agent 事务与归档完整性）**：批量结构操作省略顶层 `scope` 时执行期恒 `AUTHORIZED_REJECTED`；非写能力执行失败不撤权（120s TTL 内可重放）；删除父子重叠路径二次 `unlink` 抛 `ENOENT` 造成部分删除；事务回滚遇 `ENOSPC`/`EPERM`/`EACCES` 被误判为可重试 I/O 故障；`connections:update` 跨域写凭据失败不回滚配置致旧密钥发往新端点；`ExperiencesArchive` 读盘瞬态异常被当空归档 fail-open 覆写 `.anchor.json`；孤立锚点与损坏锚点未分报；`_appendCache` 漏 `anchorRaw` 致缓存永不命中；Replay 未放行 legacy 记录致历史归档必 Fail-Stop。
- **Batch B + 尾项（本地 SLM 隔离、遥测计费与前端主路径）**：`Brain.ready` 拦死免密本地端点；自主拟稿三处漏传 `allowLocalFallback`（`fallback-adapter.complete()` 门禁改 fail-closed，`stream()` 保持原样）；`askForProposalContent` 区分 `LOCAL_FALLBACK_DEFERRED`；`stream()` 与 7 处 `complete()` 统一透传 `executedProvider` 并经 `normalizeUsage` 计费；衣橱 `hair`/发饰/颈饰脱下后无法重穿；框选窗异常锁死全屏遮罩；确认卡片未联动扩窗与运动暂停。
- **Batch C（轻量可靠性与 UI 打磨）**：空根 `validateTarget` fail-open、`followSymlink` 短路绕过白名单、`ObservationLog` 内存无界、Genesis 锚点损坏判定顺序、`DeferredWriter.flush` 失败丢调度、`EngramGraph` 停用读未隔离与逆序窗口回退时间戳、`observability` 复用词恒 0/心境值域/发育阻尼无视实验开关、`budget-guard` 缺省 `max_tokens` 放行无上限请求、流式异常未 abort 且错误被覆盖、CSV 导出插双换行破坏原文、轨迹 SVG 四边界、Replay 轮询代际锁缺失、对话流式期 DOM 被销毁、像素资产门禁遗漏 17 个实际加载资源、双语缺键与独立窗语言不同步。
- **门禁**：**157 个已标项数套件 / 5795 项断言**（`test/docs.test.js` 全量执行 `executed=157` 0 FAIL，含 `ui_test.py` 171/171；新增 `v222-batch-ab-remediation` 59 项、`v222-batch-c-remediation` 28 项、`v222-followup-polish` 63 项）+ `test/gate-selfcheck.test.js` 全绿；`tools/check.js` 284 文件全过、`tools/asar-check.js` PASS 8 / FAIL 0、`tools/artifact-freshness.js`（159 个运行入口逐字节一致）、`tools/public-export.js --check` 与 `tools/release-check.js`（**PASS 13 / WARN 0 / FAIL 0**）全部通过。
- **两处既有测试的不成立断言一并更正**（不是放松测试，是它原本钉错了口径，理由留档在测试文件内）：`v22b-phenotyping-trajectory` 2.3（原把「面板报了生产未发生的阻尼」钉成预期，项数 16→17）；`v211-round2-p1` R2-P1-17（原固定切 4000 字符而函数实有 5.7k，补注释即误红，改为按函数边界切片，项数不变 41）。

### 已知限制

1. `Setup.exe` 未做干净环境的安装/卸载真机实测（见上）。
2. 公库侧 `tools/release-check.js` 报 `PASS 11 / WARN 2 / FAIL 0` —— 两条 WARN 均为「公开工作树不带 `dist/`」的合理降级（产物新鲜度与 PE overlay 跳过校验），非失败；产物在私库侧构建并随本 Release 上传。
3. 上一轮审计单中若干条目经核实与代码不符或需真机验证，未做改动，已在对应提交说明中列明（例如 `normExisting` 实际被引用、不是死变量）。

---

## v2.2.2 · 2026-11-27

| 项 | 值 |
|---|---|
| 版本 | **2.2.2** |
| 公库 tag | `v2.2.2`（annotated，tag 对象 `4a2784b` → 提交 `561f86d`） |
| 公库提交 | **`561f86d`**（`chore(release): 收口 v2.2.2 版本号与发版文档`） |
| 私库提交 | `ab197a7`（`chore(release): 收口 v2.2.2 版本号与发版文档`） |
| Release | https://github.com/andabaoyue/Life/releases/tag/v2.2.2 |
| 公开集文件数 | **393**（按规则排除 42 个私库/开发文件） |

### 交付物

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-2.2.2-win-x64-portable.exe` | 100,771,794 | `1364804ded090f0adf82478c885aff1ff9e694c789b78dafec17188b748ccdb2` |
| `Life-2.2.2-win-x64.zip` | 153,916,090 | `e0ea116964f9769862c699b63a3be6c4b03408febaaf3693ed578a273823eea1` |

> ✅ 两个 digest 来自 `gh release view v2.2.2 --json assets`，与本地 `Get-FileHash -Algorithm SHA256` 逐位核对一致。

> 🔴 **为什么本版未附 `Setup.exe`**（仅 2 个资产）：
> 与 v1.9.0 / v2.0.0 / v2.1.0 / v2.1.1 / v2.1.2 同因——NSIS 卸载器导出阶段仍被本机 Defender 实时保护阻断（`exit code: 3221225794`）。已清除构建残留的 `231,853` 字节 `Life-2.2.2-Setup.exe` 空壳存根及 `life-2.2.2-x64.nsis.7z` 中间文件；留存的两个产物中，`dist/win-unpacked` 与 `Life-2.2.2-win-x64.zip` 均包含完整 `LICENSE` 与 `NOTICE`，并通过 `tools/asar-check.js`（PASS 8 / FAIL 0，180 个条目）、`tools/artifact-freshness.js --strict`（159 个运行入口逐字节一致）与 `tools/release-check.js`（PASS 13 / WARN 0 / FAIL 0，含 `portable.exe` PE overlay = `96.0MB`）。

### 主要内容

- **v2.2-a ~ c 与 v2.2.2 完整收官**：落地赫布共激活记忆图谱（`src/engram-graph.js`）与精准度加权认知觅食、能动性表型审计与双尺度历时看板（含 `ui-research.js` SVG 坐标刻度，零 `innerHTML`）、本地 SLM 原生探活与离线轻陪伴双过程容灾（`src/local-probe.js` 及 `brain.js` `growSelf()` 暂缓守卫），以及互惠关系锚定（`src/memory-relational-anchor.js`，关窗双点幂等刷新与 `memory.relationalAnchors` 只读观测）；同步完成 `docs/ARCHITECTURE.md` 全仓模块地图与 8 个契约/研究储备标注。
- **门禁**：**154 个已标项数套件 / 5644 项断言**（`test/docs.test.js` 全量执行 `executed=154` 0 FAIL，含 `ui_test.py` 171/171）+ `test/gate-selfcheck.test.js` 全绿；`tools/asar-check.js`、`tools/artifact-freshness.js --strict`、`tools/public-export.js --check` 与 `tools/release-check.js` 全部通过。

---

## v2.1.2 · 2026-11-27

| 项 | 值 |
|---|---|
| 版本 | **2.1.2** |
| 公库 tag | `v2.1.2`（annotated，tag 对象 `ea5ec6a` → 提交 `54adf5b`） |
| 公库提交 | **`54adf5b`**（`v2.1.2` 发布同步） |
| 私库提交 | `7d06e74`（`v2.1.2` 版本号、CHANGELOG 与发布账本收口） |
| Release | https://github.com/andabaoyue/Life/releases/tag/v2.1.2 |
| 公开集文件数 | **386**（按规则排除 42 个私库/开发文件） |

### 交付物

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-2.1.2-win-x64-portable.exe` | 100,756,590 | `9d33fc9b68610f6d70176d5a560f53462c7f2f7272581235942548bc946f38bc` |
| `Life-2.1.2-win-x64.zip` | 153,892,195 | `0252487355cfdeb2bfff53a051d56848ffb1906c8a6346016afe9a7e8dda016b` |

> ✅ 两个 digest 来自 `gh release view v2.1.2 --json assets`，与本地 `Get-FileHash -Algorithm SHA256` 逐位核对一致。

> 🔴 **为什么本版未附 `Setup.exe`**（仅 2 个资产）：
> 与 v1.9.0 / v2.0.0 / v2.1.0 / v2.1.1 同因——NSIS 卸载器导出阶段仍被本机 Defender 实时保护阻断（`exit code: 3221225794`）。已清除构建残留的 `231,859` 字节 `Life-2.1.2-Setup.exe` 空壳存根及 `life-2.1.2-x64.nsis.7z` 中间文件；留存的两个产物中，`dist/win-unpacked` 与 `Life-2.1.2-win-x64.zip` 均包含完整 `LICENSE`（4,435 字节）与 `NOTICE`（1,205 字节），并通过 `tools/asar-check.js`（PASS 8 / FAIL 0）、`tools/artifact-freshness.js --strict`（156 个运行入口逐字节一致）与 `tools/release-check.js`（PASS 13 / WARN 0 / FAIL 0，含 `portable.exe` PE overlay = `96.0MB`）。

### 主要内容

- **四大核心大文件工程化拆分（新增 16 个模块）**：主进程 IPC 拆出 `src/main-window-ipc.js`、`src/main-vision-ipc.js`、`src/main-stt-ipc.js`、`src/main-connections-ipc.js`、`src/main-research-ipc.js`；记忆与大脑主循环拆出 `src/memory-cache.js`、`src/memory-lifecycle.js`、`src/memory-self-note.js`、`src/memory-window.js` 与 `src/brain-telemetry.js`、`src/brain-window-pipeline.js`、`src/brain-dream-cycle.js`；前端拆出 `ui-pet-stage.js`、`ui-wardrobe.js`、`ui-settings.js`、`ui-research.js`；全部 16 个新模块已完整纳入 `electron-builder.yml`、`tools/asar-check.js`、`tools/artifact-freshness.js`、`tools/public-export.js`、`tools/release-check.js` 与 `index.html` 加载链。
- **验收闭环修复与安全/可靠性加固**：修复 `main-vision-ipc` `pickerWindow` 预注入与通道守卫、`openai-transport` 200 OK 前清兜底定时器、`main.js` / `agent-ipc` `getTicketStore` 热切换状态分裂、`provider-policy` `::ffff:a9fe:*` SSRF 规范化绕过、`agent-executor` 失败 `detail` 脱敏、4 处新 IPC `opts === null` 守卫、`brain` / `brain-window-pipeline` 归档恢复与阈值配置键对齐、`.anchor.json` 内容校验与 `appendRecoveryAudit` 缓存失效、`self_note` 背书返回值校验、以及 `research-query` 缺失轨迹保持 `null` 与 `windowNo === null` 透传等；同时修复 `test/brain.test.js` 用例 5.5/5.6/5.7 确定性 Promise 门控消除 CI 并发竞态，并在 `test/docs.test.js` 补齐子套件失败明细回显。
- **门禁**：**150 个已标项数套件 / 5557 项断言**（`test/docs.test.js` 全量执行 `executed=150` 0 FAIL，含 `ui_test.py` 171/171）+ `test/gate-selfcheck.test.js` 全绿；`tools/asar-check.js`、`tools/artifact-freshness.js --strict`、`tools/public-export.js --check` 与 `tools/release-check.js` 全部通过。

---

## v2.1.1 · 2026-11-26

| 项 | 值 |
|---|---|
| 版本 | **2.1.1** |
| 公库 tag | `v2.1.1`（annotated，tag 对象 `dceb45e` → 提交 `458b332`） |
| 公库提交 | **`458b332`**（`v2.1.1` 发布同步） |
| 私库提交 | `fab8b1e`（二轮 9 P0 + 22 P1 修复与 `v2.1.1` 版本/文档/账本收口） |
| Release | https://github.com/andabaoyue/Life/releases/tag/v2.1.1 |
| 公开集文件数 | **370**（按规则排除 42 个私库/开发文件） |

### 交付物

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-2.1.1-win-x64-portable.exe` | 100,777,583 | `ac8feb857a0f40b28061309a98ffb0694ed274cea2e2df35c4b433d64e57cab9` |
| `Life-2.1.1-win-x64.zip` | 153,925,028 | `bfe241cf6c41864bea24bcf0613a6eb18807dcb68b9b447ff5a9735e9c5deddd` |

> ✅ 两个 digest 来自 `gh release view v2.1.1 --json assets`，与本地 `Get-FileHash -Algorithm SHA256` 逐位核对一致。

> 🔴 **为什么本版未附 `Setup.exe`**（仅 2 个资产）：
> 与 v1.9.0 / v2.0.0 / v2.1.0 同因——NSIS 卸载器导出阶段仍被本机 Defender 实时保护阻断（`exit code: 3221225794`）。已清除构建残留的 `231,855` 字节 `Life-2.1.1-Setup.exe` 空壳存根及 `life-2.1.1-x64.nsis.7z` 中间文件；留存的两个产物中，`dist/win-unpacked` 与 `Life-2.1.1-win-x64.zip` 均包含完整 `LICENSE`（4,435 字节）与 `NOTICE`（1,205 字节），并通过 `tools/asar-check.js`（PASS 8 / FAIL 0）、`tools/artifact-freshness.js --strict`（103 个运行入口逐字节一致）与 `tools/release-check.js`（PASS 13 / WARN 0 / FAIL 0，含 `portable.exe` PE overlay = `96.0MB`）。

### 主要内容

- **二轮全仓深度审计 9 项 P0 止血修复**：`main.js` `visionPicker` 判空、`src/connections.js` DeepSeek `cred:deepseek-` 命名空间隔离、`pet.js` `chatTitle` 竞争、`src/brain-hot-swap.js` 预中止预刷盘与 `powerMonitorSource` 所有权、`src/brain.js` `ask/abort` 竞态与梦境停机/跨睡守卫、`src/research-service.js` 导出防洗白、`src/archive-integrity.js` 混合链哈希校验与 `src/experiences-archive.js` 按 `(windowNo, epoch)` 判重。
- **二轮全仓深度审计 22 项 P1 深度加固（R2-P1-1 ~ 22）**：沙盒嵌套目录 symlink 检查、跨 origin 重绑授权及 `stt:set-config` 校验、`plain:v1:` 全字符与 URL userinfo 脱敏及日志写前清洗、多屏捕获/裁剪/DPI 边界、`msgSeq` 混合锚点与梦境同步写盘、内稳态归档恢复与停用基线隔离、`RECOVERY_UNCERTIFIED` 跨重启延续与 `SelfLedger` 损坏态拒写、挂机梯级步长/`flushAll` 隔离/`DeferredWriter` 退避重排、语音 `starting` 取消/双窗流式气泡/`[::1]` 放行/空闲超时保真、`self_note_state` 外部背书强制认证、`getWindowDetail` 单 fd 批量读与 `tools/artifact-freshness.js --strict` 构建强门禁。
- **门禁**：**150 个已标项数套件 / 5504 项断言**（`test/docs.test.js` 全量执行 `executed=150` 0 FAIL，含 `ui_test.py` 171/171）+ `test/gate-selfcheck.test.js` 全绿；`tools/release-check.js` PASS 13 / WARN 0 / FAIL 0。

---

## v2.1.0 · 2026-11-26

| 项 | 值 |
|---|---|
| 版本 | **2.1.0** |
| 公库 tag | `v2.1.0`（annotated，tag 对象 `26ec225` → 提交 `d0cd70a`） |
| 公库提交 | **`d0cd70a`**（`v2.1.0` 发布同步） |
| 私库提交 | `ad3ece6`（版本收口、CHANGELOG、产物 SHA-256 账本与 `asar-check` 合规文件修正） |
| Release | https://github.com/andabaoyue/Life/releases/tag/v2.1.0 |
| 公开集文件数 | **368**（按规则排除 42 个私库/开发文件） |

### 交付物

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-2.1.0-win-x64-portable.exe` | 100,775,459 | `9edd56bab5eb509212621c0bb724d99693bd4380deebc0b3a7dc90ace55f997c` |
| `Life-2.1.0-win-x64.zip` | 153,921,094 | `cdf93df9cb49d153e9493c1aa92fd04fc8c83fec27e4e7789d81cec9d5079e19` |

> ✅ 两个 digest 来自 `gh release view v2.1.0 --json assets`，与本地 `Get-FileHash -Algorithm SHA256` 逐位核对一致。

> 🔴 **为什么本版未附 `Setup.exe`**（仅 2 个资产）：
> 与 v1.9.0 / v2.0.0 同因——NSIS 卸载器导出阶段仍被本机 Defender 实时保护阻断（`exit code: 3221225794`）。已清除构建残留的 `231,860` 字节 `Life-2.1.0-Setup.exe` 空壳存根及 `life-2.1.0-x64.nsis.7z` 中间文件；留存的两个产物中，`dist/win-unpacked` 与 `Life-2.1.0-win-x64.zip` 均包含完整 `LICENSE`（4,435 字节）与 `NOTICE`（1,205 字节），并通过 `tools/release-check.js`（PASS 13 / WARN 0 / FAIL 0，含 `portable.exe` PE overlay = `96.0MB`）与 `tools/artifact-freshness.js`（103 个运行入口逐字节一致）。

### 主要内容

- **生命动力学升级（v2.1-a ~ d）**：`src/allostasis-prior.js` 预测性异稳态与关系节奏先验、`approachingOverload` 生成认知边界滑窗与 `SelfLedger` 冲突汇总、`computeEpistemicTension` 轻量认知张力调制与关窗 `lastWindowTension` 持久化（守住反骚扰三铁律与 `baseline` 隔离），以及记忆再巩固只读观测埋点（`reconsolidation_candidate_observed`）。
- **全仓深度审计三批闭环（10 项 P0 + 23 项 P1 + 6 项 P2）**：涵盖生命核心恢复/塑性/睡眠延后同步与关窗锚点加固、Agent 预算预检/符号链接与 Junction 防线/凭据脱敏与多屏视觉校准、熔断器半开防死锁/双窗流式同步/衣橱与动画竞态修复、研究导出原子落盘/截断元数据/单 fd 批量读取，以及 CI 防假绿与 `LICENSE`/`NOTICE` 打包合规检查（含修正 `tools/asar-check.js` 兼容 `electron-builder` `extraFiles` 安装根目录放置合规文件）。
- **门禁**：148 个已标项数套件（147 Node + 1 Python）/ 5446 项断言（连同自检门禁共 149 个测试文件）全绿；`tools/release-check.js` PASS 13 / WARN 0 / FAIL 0。

---

## v2.0.0 · 2026-11-21

| 项 | 值 |
|---|---|
| 版本 | **2.0.0** |
| 代号 | 《房间与分寸》 |
| 公库 tag | `v2.0.0`（annotated，tag 对象 `e0b284b` → 提交 `cbd8c95`） |
| 公库提交 | **`cbd8c95`**（`v2.0.0` 发布同步；随后另有 `c791371` 补记 `v2.0-c` 归档暂缓结论） |
| 私库提交 | `9b0f1ea`（版本收口 `140370d` → 修复 `config.load()` 无参 `realKey()` 抛错 `9b0f1ea`；随后 `d1df2cf` 归档 `v2.0-c`） |
| Release | https://github.com/andabaoyue/Life/releases/tag/v2.0.0 |
| 公库提交总数 | 66（发布同步 `cbd8c95` 时为 65，补记暂缓结论 `c791371` 后为 66，未 force） |
| 公开集文件数 | **360**（上次同步 343） |

### 交付物

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-2.0.0-win-x64-portable.exe` | 100,671,239 | `1a32664d21291cf1e7655a10a833fdd5b6bf9ebb0eb9fd1ec87a3cf226c42f9a` |
| `Life-2.0.0-win-x64.zip` | 153,765,924 | `3aa4449981223b8cdcff7f18834819a82bc83cd4d8ea5f1ee9ee6bb8f247375f` |

> ✅ 两个 digest 来自 `gh release view v2.0.0 --json assets`，与本地 `Get-FileHash -Algorithm SHA256` 逐位核对一致。

> 🔴 **为什么本版仍未附 `Setup.exe`**（仅 2 个资产）：
> 与 v1.9.0 同因——NSIS 卸载器导出阶段仍被本机 Defender 实时保护阻断（`Error writing temporary file`，exit code `3221225794`），非管理员无法加排除项。已清除构建残留的 `231,861` 字节空壳存根，留存的两个产物已通过 `tools/release-check.js` PE overlay 校验（`portable.exe` overlay = `95.9MB`）。

> 📌 **打包基线如实注记（`08:41–08:43Z` 构建 vs `09:01+08` 提交 `9b0f1ea`）**：
> 上述两份安装包构建于私库 `140370d` 时刻（经 `@electron/asar` 抽检确认包内 `src/config.js` 尚未包含 `9b0f1ea` 的 `realKey()` 无参 `undefined` 兜底修复）。生产聊天链路经 `main.js` 的 `brain && brain.cfg` 短路保护从不触发无参 `load()`，用户下载运行零影响；该修复仅在公库/测试替身无参调用 `load()` 时被命中并已在源码中修正。

### 主要内容

- **架构底座收口（v2.0-a）**：`CAPABILITY_META` 冻结只读策略开关采用加法式判据；新增 `src/agent-router.js` 统一分派 `turn_chat / proactive_idle / window_closed` 与单点消费 `_pendingAgentIntent`；关闭 `S-3` 沙盒不可用运行时告知缺口（仅挂 `dynamicBody`，不碰前缀缓存）。
- **沙盒感官与结构层（v2.0-s1 / s2）**：新增 `workspace.list` 非递归顶层清单与独立白名单 `workspace.read`（只读槽位物理隔离、绝不入 `selfNotes`）；接通 `workspace.mkdir / move / remove`（`remove` 永禁免确认、强制 Gate 4 与双端 `realpath` 防逃逸）与观察档补读；自留便签全面接入 `ACTIVE / FADING / DORMANT` 三阶渐褪与线索唤醒。
- **Ticket 生命周期与反猜测防线（v2.0-b ~ b3）**：新增 `src/agent-lifecycle.js`（`open ⇄ paused → ended`，原子落盘 `agent-tickets.json`）与「未完事项」D-005 纯只读观察面板；拆除关键词正则猜意愿并新增 `test/v20b3-no-regex-guess.test.js` 静态门禁；改用关窗时五重客观条件（`capability / user / lookup / consumed / TTL` + 同会话去重）做零猜测转单。
- **关键机制修复与数值校准（v2.0-b2-a / b4 / 9b0f1ea）**：`deepseek.complete()` 对齐关闭思维链（实机验证已推动第 6 窗在 101 轮关窗并进入第 7 窗，`experiences.jsonl` 已铸入 8 条 `self_note`）；校准 `InternalRegulationManager` ≥12s 衰减系数为 `8/16` 并补 5 项单调性/60 轮/源码变异门禁；修复 `config.load()` 无参调用下 `realKey()` 二次抛错。
- **门禁**：145 个已编号套件（144 Node + 1 Python）/ 5320 项断言全绿。

### 已知限制（随 Release 公开）

- **本版未附 `Setup.exe`**：与 v1.9.0 同因（NSIS 卸载器导出被 Defender 实时保护阻断）。
- **Ticket 目前几乎没有生产者**：b3 拆除正则猜测后仅余关窗超时未决提案一条客观来源，票据池长期为空属正常状态。
- **`v2.0-c`（单并发 Worker）与受限 Mandate 暂缓**：草案归档暂缓（私库不随公库导出，见 `docs/PENDING-TASKS.md` §8.7），待真机积累真实 Ticket 数据后再议。
- **`agentTriggerEnabled` 出厂默认仍为 `false`**：自主触发默认关闭；新写便签在当前窗关闭前 `engraved === false` 属正常待铸。
- **延续 v1.9.0 同口径限制**：观测面板多组数值未逐项真机核对、重逢心境仍仅验证 1–7 天档、STT 需独立配置 Key、视觉探针能力判定仅放行支持图片输入的特定模型名、高级连接设置遗留 P1（部分预设无默认模型名、`anthropic-native` 无适配层、`local` 暂未豁免非空 Key、`mimo-token-plan` 保持隐藏）。

---

## v1.9.0 · 2026-11-12

| 项 | 值 |
|---|---|
| 版本 | **1.9.0** |
| 代号 | 《受托、观察与对齐》 |
| 公库 tag | `v1.9.0`（lightweight） |
| 公库提交 | **`47301b6`** |
| 私库提交 | `2a9ddac`（版本收口 `df5cdd6` → 补强 PE overlay 门禁与交付说明 `2a9ddac`） |
| Release | https://github.com/andabaoyue/Life/releases/tag/v1.9.0 |
| 公库提交总数 | 63（未 force，原有 62 条全部保留） |
| 公开集文件数 | **343**（上次同步 330） |

### 交付物

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-1.9.0-win-x64-portable.exe` | 100,651,468 | `b47d20c9ea402ee166652e81063f3f9a63136ffc024e5359c0c0b3bdd190bba4` |
| `Life-1.9.0-win-x64.zip` | 153,740,432 | `bd1ae5a70e3f01f5ee7a72a74998a094fc9ddcc2c4e66b7845e20bfc4293b285` |

> ✅ 两个 digest 由 GitHub 在接收时计算，与本地 `Get-FileHash -Algorithm SHA256` 逐一核对一致。

> 🔴 **为什么本版未附 `Setup.exe`**（仅 2 个资产）：
> NSIS 卸载器导出阶段在本机被 Defender 实时保护阻断（`Error writing temporary file`），非管理员无法加排除项。
> 发布前已清理构建残留的 `231,860` 字节（`226 KB`）空壳存根，并在 `tools/release-check.js` 新增安装包 PE overlay 大小校验
> （`overlay < 10MB` 直接判 `FAIL`），防止下次构建失败遗留坏文件蒙混过关。

### 主要内容

- **文档门面收口**：`README.md` 收成中英逐段对照门面，测试清单 / 架构细节 / 完整版本历史迁入 `docs/`，门禁判据一条未松。
- **D-27 通路 B（受托落档）**：`brain.askForProposalContent()` 独立拟稿、`ok / refused / unavailable` 三态分流审计、`agent-proposal-pending` 与 `pet.js` 待决卡片队列并发防护，保留第五道闸门用户授权落盘。
- **观察档三档（`off / observe / auto`）与期满补注入**：新增 `agentCapabilityModes` 与 `src/agent-observations.js`（`agent-observations.jsonl` 存完整正文不截断，100 条 / 90 天轮转），补齐 `observeEpoch / observedNotes / pendingEcho` 状态机与启动退出观察期兜底。
- **动作史投影与能力认知对齐**：新增只读 `src/agent-history.js` 挂入独立 `askForSelf*`（不进 `memory.build()` 护前缀缓存），同步 `src/persona.js` 与 `src/constraints.js` 明确桌面沙盒可写不可读。
- **安全与 Agent 框架审计收口**：A/B/C 三批审计收口、**S-2** WAL 与备份 `fsyncSync` 落盘及 0 字节幽灵 WAL 修复、**S-3** 沙盒不可用降级启动、**S-4** 媒体权限白名单严收窄至 `audio`。
- **UI 与连接设置 P0 修复**：个体观测面板排版与机制遥测 KV 网格/度量条/`#rObsTimestamp`/`#rObsToggleAllBtn` 精修；修复连接预设切换残留、`updateConnection` 忽略 `patch.model`、`/chat/completions` URL 重复拼接与脏表单测试拦截。
- **门禁**：138 个已编号套件（137 Node + 1 Python）/ 5162 项断言全绿；`tools/release-check.js` 13 PASS / 0 WARN / 0 FAIL（私库实测）。

### 已知限制（随 Release 公开）

- **本版未附 `Setup.exe`**：NSIS 卸载器导出阶段在本机被 Defender 实时保护阻断（`Error writing temporary file`），非管理员无法加排除项
- `agentTriggerEnabled` 出厂默认仍 `false`，自发长链路实机样本仍有限（启动退出观察期写 `leftAt` 已获实机日志验证）
- D-27 通路 B 拒案识别为启发式（偏保守保留为可拒绝待决卡）
- S-3 沙盒不可用尚缺运行时告知模型通道（见 `docs/PENDING-TASKS.md` §8.3）
- 高级连接设置 P1 遗留：`claude` 等无默认预设模型名、`anthropic-native` 尚无适配层、`local` 未豁免非空 Key、`mimo-token-plan` 保持隐藏
- 延续 v1.8.0 同口径限制：观测面板数值未逐项真机核对、重逢仍仅验证 1–7 天档、STT 需独立 Key、视觉探针仅放行特定支持图片输入的模型名

---

## v1.8.0 · 2026-10-28

| 项 | 值 |
|---|---|
| 版本 | **1.8.0** |
| 代号 | 《看见与重逢》 |
| 公库 tag | `v1.8.0`（lightweight） |
| 公库提交 | **`fb2b3ce`** |
| 私库提交 | `d699f79` |
| Release | https://github.com/andabaoyue/Life/releases/tag/v1.8.0 |
| 公库提交总数 | 58（未 force，原有 56 条全部保留） |
| 公开集文件数 | **326**（上次同步 299） |

### 交付物

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-1.8.0-Setup.exe` | 100,856,192 | `212436bad05266aaf0082a4bc0d1e967646ee7b5095dc0ba16f3cfe60845b8ac` |
| `Life-1.8.0-win-x64-portable.exe` | 100,616,465 | `2e5b24cf128fc187b5ec7a0c2b4107b4698f35909bdc4abf1876a79174f885b0` |
| `Life-1.8.0-win-x64.zip` | 153,692,397 | `ed979f46b6936d6b98ff41349710c4b50e1031644257aae08c5abe176b267cb4` |

> ✅ 三个 digest 由 GitHub 在接收时计算，与本地 `Get-FileHash -Algorithm SHA256` 逐一核对一致
> —— 说明上传未损坏。

> 📌 **为什么只有 3 个资产**（历史版本是 5 个）：
> v1.6.0 / v1.6.1 还上传了 `Life-X.Y.Z-Setup.exe.blockmap` 与 `latest.yml`。
> 这两个是 **electron-builder 为自动更新生成的副产物**，只在启用自动更新时才有用。
> 本仓库实测：`electron-builder.yml` **没有 `publish` 配置**，`package.json` **没有
> `electron-updater` 依赖**，全仓 grep `autoUpdater` / `checkForUpdates` **零引用**
> —— 也就是说，用户拿到 `.blockmap` 和 `latest.yml` 也**没有任何代码会去读它们**。
> 故 v1.8.0 刻意只传 3 个包。历史版本带它们是遗留，不是规范。

### 主要内容

**四项新能力**：语音输入（STT）、个体观测面板、重逢心境、屏幕视觉探针。

**关键修复**：视觉事实行错位一轮（本版审核发现）、框选窗 IPC 权限过宽（本版审核发现）、
CSV 导出公式注入、STT 配置写失败静默、对话窗输入栏遮挡。

**门禁**：135 个套件 / 4849 项断言全绿；新增产物新鲜度门禁与公开发布剥离门禁。

### 已知限制（随 Release 公开）

- v1.7 未单独发布，内容并入本版
- 观测面板 16 项数值正确性未逐项核对
- 重逢心境只验证 1–7 天档；6–24h 与 ≥7d 无真机样本
- STT 需单独配置 Key（DeepSeek 无 STT 端点）
- 视觉探针仅支持 `deepseek-flash` 系
- 框选窗权限收窄只在单元层验证，Electron 实机集成未跑通

---

## 历史版本（补记，供对照）

> 以下为 2026-10-28 从 GitHub API 回溯补录。**当时未记账**，故只记可核实的事实。

### v1.6.1 · 2026-10-19

| 项 | 值 |
|---|---|
| 公库 tag | `v1.6.1`（**annotated**，tag 对象 `00db85f` → 提交 `6aa9085`） |
| Release | ✅ 已建 |
| 备注 | 「为什么单独发一版」：v1.6.0 的包构建于 10-18，而修复是 10-19 才落的，两者 `app.asar` 逐文件比对全部不一致 |

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-1.6.1-Setup.exe` | 100,816,796 | `a0999fcd9bba1df922fee5534e5aacebe68da27de07697e22e016e4586b922d5` |
| `Life-1.6.1-win-x64-portable.exe` | 100,577,170 | `ff411d2c3e06ca6cd3934939caa593f6779351c60e1b4bf299f424e501e92387` |
| `Life-1.6.1-win-x64.zip` | 153,639,457 | `8bf9adf0aa248f0afe4f345fc170a6966d7be5340b4c713987dee994ed54e11c` |

### v1.6.0 · 2026-10-18

| 项 | 值 |
|---|---|
| 公库 tag | `v1.6.0`（lightweight）→ `8dfe463` |
| Release | ✅ 已建 |
| 🔴 **已知问题** | **该版本的安装包不含 10-19 的修复**（打包早于修复），实际内容等同缺陷态。用户若下载 v1.6.0 会遇到已知 bug —— **这是历史事实，不修改、不隐藏** |

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-1.6.0-Setup.exe` | 100,812,530 | `efa849e0b4874f0bf47a10dbda574c4ba844a4d32586f340d6cd46ada0cc1895` |
| `Life-1.6.0-win-x64-portable.exe` | 100,572,901 | `b347c2e839f7eecef2def2ca11396c432e9b3332fc231d6b9024a68359b59c69` |
| `Life-1.6.0-win-x64.zip` | 153,632,230 | `b4b45b28f7edc1524ccc7f2e817f9ed6277afed5eabdcfb978e9e93abc70ea91` |

### v1.1.1 · 2026-10-13

| 项 | 值 |
|---|---|
| 公库 tag | `v1.1.1`（lightweight）→ `f527bbc` |
| Release | 🔴 **未建**（有 tag 无 Release） |
| 处置 | 用户 2026-10-28 明确：**不补建**。记录在此以免日后又被当成遗漏 |

### v1.0.0 · 2026-10-07

| 项 | 值 |
|---|---|
| 公库 tag | `v1.0.0`（lightweight）→ `fad7907` |
| Release | ✅ 已建（首个公开版本） |

| 文件 | 字节数 | SHA-256 |
|---|---|---|
| `Life-1.0.0-Setup.exe` | 100,796,929 | `24a03562b9b2f277a106f04961cb653c67d27e15b263ebacd65b805caa4a34f1` |
| `Life-1.0.0-win-x64-portable.exe` | 100,557,298 | `e63d04a68750b7e091bffb7f5f5e9c6e462ea4416ad4fb43458cf4e857e42cd1` |
| `Life-1.0.0-win-x64.zip` | 153,610,209 | `77ce41bc39006e5ee1589c2eb1b7e270644dbf509c40daf65d7e07e2bb03d118` |

---

## 发布流程（下次照做）

> ⚠️ 这份文档会随公开库发布（`docs/**` 在 `public-export` 白名单内），而剥离门禁禁止开发机
> 绝对路径。所以下面的公库路径一律写成 `<公库工作树>` 占位，不写盘符——本机实际是与私库
> 同级的 `LIFE-public`，换台机器只是填不同的目录，流程不变。
>
> 🔴 教训（2026-10-29）：这段原本写的是真实盘符路径，`release-check` 与 `public-export.test`
> 因此**双双变红**——账本写好一周后才发现，账本自己成了发布门禁的拦路虎。

```bash
# ── 阶段 1：版本收口（私库）
# 1. package.json / package-lock.json（🔴 lock 只改根包两处，别动依赖自身的版本）
# 2. README.md 首行（v1.8.0 起中英合成一份，README.en.md 已删除）
# 3. CHANGELOG.md 补 [X.Y.Z]，按功能线归纳，不逐笔列提交
# 4. 校验：node tools/release-check.js 应 0 FAIL

# ── 阶段 2：构建与验证
npm run build:win
node test/docs.test.js          # 全绿
node tools/release-check.js     # 0 FAIL
node test/artifact-freshness.test.js  # stale=[] missing=[]

# ── 阶段 3：物化公库并验证（不碰远端）
node tools/public-export.js --sync <公库工作树>          # 先预演
node tools/public-export.js --sync <公库工作树> --yes    # 再执行
cd <公库工作树> && node test/docs.test.js                # 公库形态必须全绿

# ── 阶段 4：提交与推送
git -C <公库工作树> add -A
git -C <公库工作树> commit -m "feat(release): 同步私库 vX.Y.Z —— ..."
git -C <公库工作树> log --oneline -2   # 🔴 确认父节点是上一次的 HEAD
git push public public-main:main              # 普通 push，不 force
git tag vX.Y.Z <提交号> && git push public vX.Y.Z

# ── 阶段 5：Release
gh release create vX.Y.Z --repo andabaoyue/Life --title "..." --notes-file <正文>
gh release upload vX.Y.Z <三个包> --repo andabaoyue/Life
# 核对：gh release view vX.Y.Z --json assets  ← digest 必须与本地实测一致

# ── 阶段 6：记账
# 回填本文件：提交号、SHA-256、已知限制
```

### 踩过的坑（会重犯，先记住）

| 坑 | 后果 | 正确做法 |
|---|---|---|
| `package-lock.json` 全局替换版本号 | 会改坏 sax 等依赖自身的 version 与 resolved URL，`npm ci` 失败 | **只改根包两处**（文件开头 `version` 与 `packages[""].version`） |
| 物化树 `git init` 后直接跑测试 | `public-export.test.js` 依赖 `git ls-files`，报「not a git repository」假失败 | 必须先 `git add` 让仓库有内容，或用 worktree |
| tag 打好后忘了移 | 补记 CHANGELOG 之后再建 Release，tag 落后一个提交，Release 页面显示旧 CHANGELOG | 建 Release 前核对 `git ls-remote --tags` 与 HEAD 是否同一提交 |
| 改版本号但 README 安装包名没改 | Release 说明与 README 对不上，用户找不到文件 | 搜 `Life-\d+\.\d+\.\d+-` 全量核对 |
| 写测试数字靠记忆 | CHANGELOG 一处写 4622+（实际 4837），对外文档失真 | 从 README 声明加总（`docs.test.js` 已逐个核对过），不要凭印象 |
| 账本只记 3 个包，历史有 5 个 | 后人误以为 v1.8.0 漏传了 blockmap / latest.yml | 先确认 `electron-builder.yml` 有无 `publish` 配置；没有就是不需要（本仓库确实没有） |

---

**Status: 账本建立于 2026-10-28（v1.8.0 发布当日）。历史版本为回溯补录，只记可核实事实。**
