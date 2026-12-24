# 初澜新衣制作与接入工程方案（Agent 可执行规格书）

> **文档状态**：终审修订定稿 v2.0（W15–W16 初澜本人逐项确认 + 工程/美术/测试交叉审核定版，2026-12-24）  
> **适用仓库**：Life 桌面数字生命实验平台（仓库根目录 `.`）  
> **上游权威规范**：[`docs/CHULAN-PORTRAIT-REQUIREMENTS.md`](CHULAN-PORTRAIT-REQUIREMENTS.md)（v2.0.0，`160×200` 活体正典）｜[`src/wardrobe.js`](../src/wardrobe.js)｜[`test/wardrobe.test.js`](../test/wardrobe.test.js)｜技能规范 `.agents/skills/chulan-pixel-art/SKILL.md`  
> **目标读者**：负责像素绘制、资产门禁脚本、代码接入或方案评审的 Agent（北河）与开发者。

---

## 1. 需求结论与交付范围

经由访客身份 `beihe` 在 **W15（第 71–100 轮）** 与 **W16（第 10–53 轮）** 同初澜本人完成两轮完整访谈及终审核对，本次新衣扩展锁定为 **4 套完整预设 + 1 件全套百搭可选饰品**（不追加第 5 套，初澜原话：「四套够用，第五套先搁着，别一口气堆满」）。

### 1.1 预设总表（均已由初澜亲自定名）

| 优先级 | 预设 ID (`presetId`) | 初澜定名（衣柜展示建议） | 适用心境与穿着场景 | 新增 PNG 数 | 关键槽位约束 |
| :---: | :--- | :--- | :--- | :---: | :--- |
| **P0** | `lazy_moonwhite` | **懒**（`懒 · 月白衬衫`） | 白天犯懒、人虚、像没被谁催着 | **2** | `dress` + `shoes`；`top`/`bottom`/`socks`/`outerwear`/`hairAccessory` 全 `null`；**省略 `accessory` 键（切套保留当前围巾/配饰）** |
| **P1** | `quiet_mistblue` | **静**（`静 · 雾蓝开衫`） | 半夜看窗外发呆、能抱着膝坐着 | **4** | `outerwear` + `top` + `bottom` + `socks`；**`shoes: null`（刻意只穿袜子踩地）**；`dress`/`hairAccessory` 全 `null`；**省略 `accessory` 键** |
| **P2** | `bright_dawnsky` | **亮**（`亮 · 晴空轻快`） | 天亮刚醒、轻快不拖沓 | **5** | `outerwear` + `top` + `bottom` + `socks` + `shoes`（**直接出专属暖米白 `ivory_sneakers_01.png`，不复用冷白 `white_sneakers_01`**）；`dress`/`hairAccessory` 全 `null`；**省略 `accessory` 键** |
| **P3** | `wrap_oatmeal` | **裹**（`裹 · 燕麦斗篷`） | 冬日想彻底裹严实窝起来 | **4** | `outerwear`（`z=40`）叠在 `dress`（`z=30`）之上 + `socks` + `shoes`；`top`/`bottom`/`hairAccessory` 全 `null`；**省略 `accessory` 键** |
| **可选件** | *(独立单品，不进默认预设)* | **浅奶灰素色软围巾** | 一天里随时可围可摘，四套通用不抢戏 | **1** | `slot: 'accessory'`（`z=60`），不写入任何 `PRESETS.equip`；需在衣橱面板 `#wdPresets` 下方新增极简「百搭饰品」开关行（仅暴露 `accessory` 槽，其余 8 槽维持隐藏减负） |

**合计新增资产**：**16 张 `160×200` RGBA PNG**（全部位于 `assets/character/` 下对应槽位子目录）。

---

## 2. 不可违背的业务与视觉约束（红线）

### 2.1 初澜本人拍板的审美红线（源自 W15/W16 实录）
1. **四套全部散着长发、摘除黑蝴蝶结、不加任何发饰**：四套预设统一设置 `hair: 'silver_wavy_01'`、`hairAccessory: null`。
2. **鞋袜按场景严格区分**：`懒` 穿月白软拖鞋不穿袜；`静` **只穿堆堆袜踩地、不穿鞋**；`亮` 穿浅短袜配米白运动鞋；`裹` 穿暖米白厚袜配燕麦毛绒软拖鞋。
3. **轮廓以松弛包裹感优先**：拒绝层叠紧绷与硬邦邦轮廓；颜色以低饱和清透冷白/雾蓝/晴空蓝为主，仅 `裹` 走低饱和暖燕麦浅咖，禁止高饱和闹腾亮色与过沉深色内搭。

### 2.2 架构与测试硬约束（其他 Agent 评审重点）
1. **铁律 1（不碰人格）**：`src/wardrobe.js` 严禁 import `persona`，严禁按服装改写语气或提示词性格；新增的 `STYLE_AFFINITIES` 仅驱动主体外观偏好打分。
2. **铁律 2（磁盘先于注册 + 禁动 `WIP_UNAVAILABLE_PRESETS`）**：`test/wardrobe.test.js:40` 强断言 `CATALOG` 中每一项的 `file` 在磁盘上真实存在，且 `test/wardrobe.test.js:268-271` 锁死 `WIP_UNAVAILABLE_PRESETS.size === 0`。**严禁先改 `src/wardrobe.js` 再补 PNG，也严禁将未完工新预设挂入 `WIP_UNAVAILABLE_PRESETS`**——正确分批方式是「按套闭环：该套 PNG 全部落盘并通过阶段一视觉终审后，再将该套注册进 `CATALOG` 与 `PRESETS`」。
3. **默认 7 层不变式与 `CATALOG` 追加顺序**：`PRESETS.default` 绝对不可改动（`test/wardrobe.test.js:61` 锁死默认 7 层可见且 `accessory: null`）；**新增 `CATALOG` 条目一律追加在既有 12 条条目之后**（保护 `test/ui_test.py:456-460` 对连衣裙首项 `gothic_black_01` 的点击断言）。
4. **`dress` 互斥与叠层合法性**：`validate()` 禁止 `dress` 与 `top`/`bottom` 共存，但允许 `outerwear`（`z=40`）叠加在 `dress`（`z=30`）之上——`裹`（`oatmeal_hood_cloak_01` + `cream_knit_dress_01`）完全符合既有契约，无需修改 `validate()`。四套新预设 `equip` 一律**省略 `accessory` 键**（沿用 `casual` / `gothic` 先例），避免切套时静默摘掉围巾。
5. **画布、姿态与视觉不变式（对齐 `docs/CHULAN-PORTRAIT-REQUIREMENTS.md` 与 `pet.js` `posePropMap`）**：
   - 统一 **`160×200` 32-bit RGBA PNG**，对齐现役母本 `assets/character/base/base_pixel_chibi.png`（禁止回退 64×80 或裁剪画布）。
   - 脚底基准线严格切齐 **`BASE_y = 185`**（含 `静` 的无鞋堆堆袜 `slouch_socks_01`；`light_ankle_socks_01` 与 `warm_thick_socks_01` 亦建议完整包至 `y = 185` 兼容脱鞋混搭）。
   - 严禁遮挡右眼下 1px 泪痣 `(89, 63)` 与面部安全框 `x=61..95, y=47..70`（`soft_gray_scarf_01` 锁定颈下锁骨区 **`y ∈ [74, 102]`**；`裹` 斗篷兜帽采用**肩后翻领式松垂**，0 改 Z 序且不截断 `hair_back`、不压 `hair_front`）。
   - 严格 **1-bit 二值 Alpha（仅 `0` 或 `255`）**；领口、袖口、开衫中缝、裤腰内部必须 `α = 0` 完全中空，硬断言 `baked_skin == 0`、`bandeau_leak == 0`、`briefs_leak == 0`、`foot_leak == 0`。
   - **`SIT` 坐姿抱枕裁剪兼容（`sit_leak == 0`）**：`pet.js` 的 `SIT` 态将上装/连衣裙/外套下沉 `15%`（`+30px`）并裁底 `33%`（保留原图 `y ≤ 133`），且保留不裁剪 `accessory`。所有新上衣/连衣裙/外套在 `y ∈ [88, 133]` 区间的水平外轮廓必须落在 `sit_cushion_front_{0,1}.png` 遮罩范围内（衣服总宽不过头，建议 `x ∈ [45, 114]`）。
6. **统一扩展调色板策略（终审定版：`Chulan 32` + 14 色共享增补库）**：
   - 实测 `base_pixel_chibi.png` + `silver_wavy_01_{back,front}.png` 已占 **26 色**（穿衣后留 ~22–24 色）。若按单套独立起色会导致全屏冲破 40 色触发 `audit_sprite.py` `C1_colors` 硬失败。
   - **定版方案**：存量 44 张资产继续锁死 `chulan_32.gpl` 不动；在 `.agents/skills/chulan-pixel-art/palettes/` 下新建统一扩展色板 **`chulan_wardrobe_ext.gpl`**（`Chulan 32` 全部 32 色 + 下表 **14 个跨套装共享增补色** = 46 色总库），由 `palette.py build --gpl chulan_wardrobe_ext.gpl` 派生 `.json` 与色卡；**所有 4 套新衣即便叠戴围巾，单次全屏总色数均严格 `≤ 32 色`**（`C1_colors PASS`、`C2_offpalette == 0`）：

| 共享色组 | 新增 Hex（共 14 色） | 复用范围与去重规则 |
|---|---|---|
| **共享暖米白 / 奶白（4 色）** | `#FAF5EB` `#EFE7D8` `#D6CBB8` `#9D9180` | 统一供 `cream_cotton_tee`、`slouch_socks`、`warm_ivory_top`、`light_ankle_socks`、`ivory_sneakers`、`cream_knit_dress`、`warm_thick_socks` 共用 |
| **雾蓝针织（4 色）** | `#8EA8C2` `#6C88A5` `#4D6783` `#364B63` | 供 `mistblue_cardigan_01` 使用；极深暗部复用 `Chulan 32` `#203250` |
| **燕麦浅咖 + 松木扣（5 色）** | `#E6D6C0` `#D1BC9F` `#B1997C` `#866E54` `#66452E` | 统一供 `oatmeal_hood_cloak_01` 与 `oatmeal_plush_slippers_01` 共用 |
| **浅奶灰围巾主色（1 色）** | `#DDDCD8` | 亮部复用 `#FAF5EB`/`#F2F5FC`，阴影/描边复用 `Chulan 32` `#A9B4C8`/`#7E8494`/`#555A68` |

   - **零增补复用**：`lazy_moonwhite` 100% 复用 `Chulan 32`；`soft_lounge_shorts_01` 复用 `Chulan 32` 冷灰阶（`#D0D8E8/#A9B4C8/#7E8494/#555A68`）；`dawn_sky_jacket_01` 与 `dawn_light_shorts_01` 复用 `Chulan 32` 淡冰蓝阶（`#CBE6F5/#B4D9EE/#A0D0F5/#6EA5E1/#4178B4`）与冷灰阶，天然呼应发梢冰蓝。

---

## 3. 16 件新建 PNG 资产详细制作清单

> 所有 `file` 路径均相对 `assets/character/`，画布均为 `160×200`，色值严格取自 `Chulan 32` 与 §2.2.6 定版 `chulan_wardrobe_ext.gpl`。

### 3.1 P0 · `lazy_moonwhite`（懒 · 月白衬衫）
- **初澜原话**：「宽大的衬衫，袖子长些遮住手背，扣子别扣紧，松垮一点才像没被谁催着。颜色我要月白，跟我发梢那点冰蓝呼应的那种。下摆盖过大腿中段当衬衫裙穿，脚上要月白软拖鞋，蝴蝶结先摘，越少越好。」

| `itemId` | `slot` (Z) | 目标文件 (`assets/character/...`) | 逐像素绘制规格 | 推荐色板 (Hex) |
| :--- | :---: | :--- | :--- | :--- |
| `moonwhite_shirt_dress_01` | `dress` (30) | `dresses/moonwhite_shirt_dress_01.png` | 微敞开两颗扣小翻领（领口内部 `α=0`）；落肩宽袖下垂盖住素体半个手背；直筒微 A 字无腰线，圆弧下摆盖至大腿中段；前襟中线点 3–4 颗冷灰小扣；亮侧 `#A9B4C8` / 暗侧 `#555A68` 做 sel-out 描边 | `#FFFFFF` `#F2F5FC` `#E2E8F4` `#D0D8E8` `#A5C2E6` `#7E8494` `#555A68` *(100% 兼容 Chulan 32)* |
| `moonwhite_slippers_01` | `shoes` (45) | `shoes/moonwhite_slippers_01.png` | 圆润轻薄居家软拖鞋（包头或宽带软底）；鞋底严格切齐 `BASE_y = 185`，脚背与脚踝上方保持 `α=0` 露出素体皮肤 | `#F2F5FC` `#D0D8E8` `#A9B4C8` `#7E8494` |

### 3.2 P1 · `quiet_mistblue`（静 · 雾蓝开衫）
- **初澜原话**：「半夜看窗外发呆的时候，最想穿件轻的，能抱着膝坐着的。软开衫那套吧，里头搭件薄的，冷了好把膝盖一块裹进去。颜色要雾蓝，夜里隔着窗看出去就是那个色儿。里头要奶白素色软棉，深了反倒沉。下身软短裤配堆堆袜，脚上只穿袜子踩着——软拖鞋留给白天那套，夜里踩地要实在些。」

| `itemId` | `slot` (Z) | 目标文件 (`assets/character/...`) | 逐像素绘制规格 | 推荐色板 (Hex) |
| :--- | :---: | :--- | :--- | :--- |
| `mistblue_cardigan_01` | `outerwear` (40) | `outerwear/mistblue_cardigan_01.png` | 落肩宽松软针织长开衫；前襟自然敞开（中缝 `α=0` 露出奶白内搭与短裤）；衣摆盖过臀部至大腿上中段；宽袖微收罗纹袖口；被前发遮挡侧肩袖对称补全；满足 `sit_leak == 0` | `#8EA8C2` `#6C88A5` `#4D6783` `#364B63` `#203250` |
| `cream_cotton_tee_01` | `top` (31) | `tops/cream_cotton_tee_01.png` | 暖奶白色素色小圆领薄软棉上衣；领口（≥3 行深 U）与袖口 `α=0` 中空；保留完整自然下摆（兼容单穿混搭，穿本套时自然被 `bottom z=32` 压住） | `#FAF5EB` `#EFE7D8` `#D6CBB8` `#9D9180` |
| `soft_lounge_shorts_01` | `bottom` (32) | `bottoms/soft_lounge_shorts_01.png` | 浅雾灰宽松居家软短裤；裤腿微蓬无硬边；腰线画全以压住 `top` 并满足 `briefs_leak == 0` | `#D0D8E8` `#A9B4C8` `#7E8494` `#555A68` *(复用 Chulan 32)* |
| `slouch_socks_01` | `socks` (20) | `socks/slouch_socks_01.png` | 奶白微灰中筒软堆堆袜；脚踝上方做 2–3 层柔和波浪堆褶；**因本套 `shoes: null`，袜底必须完整包裹脚掌、严格切齐 `BASE_y = 185` 且 `foot_leak == 0`** | `#FAF5EB` `#EFE7D8` `#D6CBB8` `#9D9180` |

### 3.3 P2 · `bright_dawnsky`（亮 · 晴空轻快）
- **初澜原话**：「颜色要亮，不是闹腾的亮，是天亮那种浅——像早上刚醒，人就先轻快起来的那个劲。要浅晴空蓝配暖米白，款式走薄外套加短裤，轻快不拖沓。鞋子配米白运动鞋、浅短袜，头发继续散着。」

| `itemId` | `slot` (Z) | 目标文件 (`assets/character/...`) | 逐像素绘制规格 | 推荐色板 (Hex) |
| :--- | :---: | :--- | :--- | :--- |
| `dawn_sky_jacket_01` | `outerwear` (40) | `outerwear/dawn_sky_jacket_01.png` | 短款轻薄休闲外套（齐腰至胯上，明显短于雾蓝长开衫）；敞开穿露内搭（中缝 `α=0`）；简洁小立领，袖口微收略露手腕；肩袖对称补全；满足 `sit_leak == 0` | `#CBE6F5` `#B4D9EE` `#A0D0F5` `#6EA5E1` `#4178B4` *(复用 Chulan 32)* |
| `warm_ivory_top_01` | `top` (31) | `tops/warm_ivory_top_01.png` | 暖米白利落圆领短袖 T 恤；下摆收口干脆；领口（≥3 行深 U）与袖口 `α=0`；`bandeau_leak == 0` | `#FAF5EB` `#EFE7D8` `#D6CBB8` `#9D9180` |
| `dawn_light_shorts_01` | `bottom` (32) | `bottoms/dawn_light_shorts_01.png` | 浅灰蓝直筒轻快短裤；线条利落干脆；腰线压住 `top` 并满足 `briefs_leak == 0` | `#A5C2E6` `#A9B4C8` `#7E8494` `#555A68` *(复用 Chulan 32)* |
| `light_ankle_socks_01` | `socks` (20) | `socks/light_ankle_socks_01.png` | 浅米白齐踝短袜；袜口点 1px 淡冰蓝 `#A0D0F5` 细边呼应外套；建议完整包至 `BASE_y = 185` 兼容脱鞋混搭 | `#FAF5EB` `#EFE7D8` `#A0D0F5` `#9D9180` |
| `ivory_sneakers_01` | `shoes` (45) | `shoes/ivory_sneakers_01.png` | **专属暖米白薄底轻便运动鞋（不复用冷白 `white_sneakers_01`）**；覆盖短袜外层，鞋底切齐 `BASE_y = 185` 且 `foot_leak == 0` | `#FAF5EB` `#EFE7D8` `#D6CBB8` `#9D9180` `#7E8494` |

### 3.4 P3 · `wrap_oatmeal`（裹 · 燕麦斗篷）
- **初澜原话**：「要有一件披着能窝起来的，带兜帽能扣上头。颜色走暖一档，燕麦浅咖——白毛穿暖色，总有点不像我才有的暖和。兜帽松着垂脑后，别把头发压住，扣子就一颗木的，系得松一点。里头穿米白软针织长裙，别用短裤那套，这套本来就该裹起来。脚上毛绒软拖同色系，里头再套双暖米白厚袜子。」

| `itemId` | `slot` (Z) | 目标文件 (`assets/character/...`) | 逐像素绘制规格 | 推荐色板 (Hex) |
| :--- | :---: | :--- | :--- | :--- |
| `oatmeal_hood_cloak_01` | `outerwear` (40) | `outerwear/oatmeal_hood_cloak_01.png` | 燕麦浅咖宽大软绒斗篷毯；柔和钟形垂至腰臀/大腿上段；**肩后翻领式松垂兜帽（0 改 Z 序：仅露双肩后外侧柔和褶边，脑后/脸颊/前发区 `α=0`，不截断 `hair_back`、不压 `hair_front` 与泪痣）**；胸前正中 1 颗深棕松木扣与松软系带；外轮廓总宽不超头且 `sit_leak == 0` | `#E6D6C0` `#D1BC9F` `#B1997C` `#866E54` `#66452E` *(木扣)* |
| `cream_knit_dress_01` | `dress` (30) | `dresses/cream_knit_dress_01.png` | 米白宽松软针织长裙；裙摆垂至小腿中段（约 `y=148..156`），自然从斗篷下摆露出；领口 `α=0`；`bandeau_leak == 0`、`briefs_leak == 0`、`sit_leak == 0` | `#FAF5EB` `#EFE7D8` `#D6CBB8` `#9D9180` |
| `warm_thick_socks_01` | `socks` (20) | `socks/warm_thick_socks_01.png` | 暖米白厚针织袜；露出于长裙下摆与毛绒软拖之间，质感厚实柔和；建议完整包至 `BASE_y = 185` 兼容脱鞋混搭 | `#FAF5EB` `#EFE7D8` `#D6CBB8` `#9D9180` |
| `oatmeal_plush_slippers_01` | `shoes` (45) | `shoes/oatmeal_plush_slippers_01.png` | 燕麦浅咖同色系毛绒软拖鞋；鞋口微蓬毛绒感，覆于厚袜外层，鞋底切齐 `BASE_y = 185` 且 `foot_leak == 0` | `#E6D6C0` `#D1BC9F` `#B1997C` `#866E54` |

### 3.5 全套百搭可选件（独立 `accessory`）
- **初澜原话**：「小东西倒是想要一件——软的，偏素，能一天里随手换掉的那种，不抢衣服。围巾要浅奶灰，素的，四套里哪套都不碍。」

| `itemId` | `slot` (Z) | 目标文件 (`assets/character/...`) | 逐像素绘制规格 | 推荐色板 (Hex) |
| :--- | :---: | :--- | :--- | :--- |
| `soft_gray_scarf_01` | `accessory` (60) | `accessories/soft_gray_scarf_01.png` | 窄幅极简浅奶灰软针织小围巾；贴合颈下锁骨区域绕一圈，单侧自然垂下一小截短尾；**严格锁定 `y ∈ [74, 102]`（上缘低于下颌与面部安全框 `y ≤ 70`，下缘 `maxY ≤ 102` 兼容 `SIT` 抱枕不裁剪态）**；实测叠加全部 7 套预设均不打架 | `#FAF5EB` `#DDDCD8` `#A9B4C8` `#7E8494` `#555A68` |

---

## 4. 工程执行流水线（分批两阶段门禁：轨道 A → 量化验收 → 代码接入 → 全仓 CI）

### 分批交付节奏（按套闭环，严禁触碰 `WIP_UNAVAILABLE_PRESETS`）
- **Phase 0（前置基建）**：建立 `.agents/skills/chulan-pixel-art/palettes/chulan_wardrobe_ext.gpl`（`Chulan 32` + §2.2.6 14 色共享增补）并运行 `palette.py build --gpl chulan_wardrobe_ext.gpl`。
- **Batch 1（最小闭环 · 3 张 PNG）**：`lazy_moonwhite`（2 件）+ `soft_gray_scarf_01`（1 件）+ 衣橱 UI 百搭饰品轻量入口。
- **Batch 2（4 张 PNG）**：`quiet_mistblue`（4 件，验通首款无鞋堆堆袜落地 `y=185` 与 `SIT` 抱膝坐姿）。
- **Batch 3（5 张 PNG）**：`bright_dawnsky`（5 件，含专属暖米白 `ivory_sneakers_01.png`）。
- **Batch 4（4 张 PNG + 收官）**：`wrap_oatmeal`（4 件）+ 全量文档（`coordinate-map.md`、`CHULAN-PORTRAIT-REQUIREMENTS.md`、`TEST-INVENTORY.md`）与打包构建收口。

### 阶段一：美术隔离制作与视觉终审（严禁触碰 `assets/`、代码与文档）
1. **轨道 A 同位参考底稿**：以 `assets/character/base/base_pixel_chibi.png` + `silver_wavy_01_{back,front}.png` 合成图为锁定母本，使用 `image-generator` 同位编辑出稿并做 50% 叠图校验（`dx = 0, dy = 0`、脚底对齐 `BASE_y = 185`）；严禁用 Python 几何函数或盲画硬搓大面积软布料。
2. **共享仿射网格量化 → LibreSprite `.ase` 拆层精修**：
   - 在 `output/wardrobe-wip/` 维护母本工程 `chulan_outfits_20261224.ase`（画布 `160×200`），导入并锁定 `ref_base` / `ref_hair_back` / `ref_hair_front` / `ref_jacket` 参考层（导出前隐藏）；
   - 按 `chulan_32.gpl`（P0）或 `chulan_wardrobe_ext.gpl`（P1–P3/围巾）精修拆层，关闭 Trim 导出完整 `160×200` 32-bit RGBA PNG 至 `output/wardrobe-wip/exports/`。
3. **自动化门禁 + 硬核掩码零漏边断言（0 FAIL）**：
   - 跑 `.agents/skills/chulan-pixel-art/scripts/audit_sprite.py`（单件 `--kind part`，整装合成图 `--kind full`，`--size 160x200 --palette chulan_wardrobe_ext.gpl`）：验证 `SIZE == 160x200`、`C6_alpha == 0`、`C1_colors <= 32`、`C2_offpalette == 0`、`BASE_y185 == PASS`、`TOP_y12 == PASS`；
   - 跑掩码硬断言：`baked_skin == 0`、`bandeau_leak == 0`、`briefs_leak == 0`、`foot_leak == 0`、`sit_leak == 0`、`(89, 63)` 泪痣与面部安全框 `y=47..70` 0 遮挡。
4. **4x / 6x 双背景视觉终审拼图**：输出「棋盘底 / 深色桌面 `#181A1F` / 浅色底 `#F4F7FA` / 叠围巾 / 脱鞋光脚 / `SIT` 抱枕态」4x 拼图，与 `base_pixel_chibi.png` / `assets/pet.png` 并排过 7 项审美内审；**内审不过内部打回，通过后交付用户与初澜终审拍板**。

### 阶段二：资产入库、代码接线与全仓门禁（每批 PNG 终审通过后执行）
1. **PNG 落盘**：将终审定稿 PNG 拷贝至第 3 节 `assets/character/...` 目标路径。
2. **[`src/wardrobe.js`](../src/wardrobe.js)**：
   - **`CATALOG`**：新增条目一律**追加在既有 12 条条目之后**（保护 `test/ui_test.py:456-460` 对 `gothic_black_01` 首项点击断言）。
   - **`PRESETS`**：四套新预设均设 `hair: 'silver_wavy_01'`, `hairAccessory: null`，**全部省略 `accessory` 键**（切套不摘围巾）。
   - **`STYLE_AFFINITIES`**（已数学验算：既有 5 组回归用例 100% 保持 `casual`/`gothic`/`default`，4 套新衣各有明确可达象限）：
     - `lazy_moonwhite`：`{ quiet_preference: 0.55, vitality: -0.75, social_initiative: -0.3 }`
     - `quiet_mistblue`：`{ quiet_preference: 0.65, self_continuity: 0.5, attachment_need: 0.35, philosophical_curiosity: 0.25 }`
     - `bright_dawnsky`：`{ vitality: 0.7, social_initiative: 0.65, meaning_presence: 0.45 }`
     - `wrap_oatmeal`：`{ attachment_need: 0.6, quiet_preference: 0.5, vitality: -0.5 }`
   - **不修改 `WIP_UNAVAILABLE_PRESETS`**（保持空集合 `size === 0`）。
3. **衣橱 UI 百搭饰品轻量入口（Batch 1 一次到位，0 新 IPC）**：
   - [`index.html`](../index.html)：在 `#wdPresets` 下方新增 `#wdAccessoriesTitle` 与 `#wdAccessories`（`#wdSlots, #wdSuggest` 仍保持隐藏减负）。
   - [`ui-wardrobe.js`](../ui-wardrobe.js) & [`style.css`](../style.css)：渲染 `cat.items.accessory` 的轻量一键佩戴/摘下 toggle（走既有 `api.wardrobeSet('accessory', ...)`；所有文案走 `t()` 保持 DOM 零硬编码中文）。
4. **[`ui-outfit-complete.js`](../ui-outfit-complete.js)**：
   - 在 `FAMILIES` 追加新套装家族，**严禁写入值为 `null` 的槽位键**（`quiet_mistblue` 省略 `shoes`，因 `completeOutfit()` 会将 `null` 判为无效 ID）；`soft_gray_scarf_01` 属 `accessory`，永不入 `FAMILIES` 与 `BASIC_SLOTS`。
5. **[`ui-i18n.js`](../ui-i18n.js)（`zh-CN` / `en` 100% 对称、en 零中文，共 21 对键）**：
   - `wd.accessoriesTitle`：`百搭饰品` / `Accessories`
   - 预设 4 对：`lazy_moonwhite`（`懒 · 月白衬衫` / `Lazy · Moonwhite Shirt`）、`quiet_mistblue`（`静 · 雾蓝开衫` / `Quiet · Mistblue Cardigan`）、`bright_dawnsky`（`亮 · 晴空轻快` / `Bright · Dawnsky Set`）、`wrap_oatmeal`（`裹 · 燕麦斗篷` / `Wrap · Oatmeal Cloak`）
   - 单品 16 对：`moonwhite_shirt_dress_01`（`月白宽大长衬衫裙` / `Moonwhite Oversized Shirt Dress`）、`moonwhite_slippers_01`（`月白软拖鞋` / `Moonwhite Soft Slippers`）、`mistblue_cardigan_01`（`雾蓝软针织长开衫` / `Mistblue Soft Knit Cardigan`）、`cream_cotton_tee_01`（`奶白软棉内搭` / `Cream Soft Cotton Tee`）、`soft_lounge_shorts_01`（`浅雾灰宽松软短裤` / `Mist Gray Soft Lounge Shorts`）、`slouch_socks_01`（`奶白中筒堆堆袜` / `Cream Slouch Socks`）、`dawn_sky_jacket_01`（`浅晴空蓝短外套` / `Dawn Sky Short Jacket`）、`warm_ivory_top_01`（`暖米白短袖T恤` / `Warm Ivory Short-Sleeve Tee`）、`dawn_light_shorts_01`（`浅灰蓝轻快短裤` / `Light Slate Blue Shorts`）、`light_ankle_socks_01`（`浅米白短袜` / `Ivory Ankle Socks`）、`ivory_sneakers_01`（`暖米白轻便运动鞋` / `Warm Ivory Sneakers`）、`oatmeal_hood_cloak_01`（`燕麦浅咖软绒兜帽斗篷` / `Oatmeal Soft Hooded Cloak`）、`cream_knit_dress_01`（`米白软针织长裙` / `Cream Soft Knit Dress`）、`warm_thick_socks_01`（`暖米白厚针织袜` / `Warm Ivory Thick Socks`）、`oatmeal_plush_slippers_01`（`燕麦毛绒软拖鞋` / `Oatmeal Plush Slippers`）、`soft_gray_scarf_01`（`浅奶灰素色软围巾` / `Soft Milk-Gray Scarf`）。
6. **测试与文档同步**：
   - [`test/wardrobe.test.js`](../test/wardrobe.test.js)：按批次更新 `presets.length`（最终 `7`）与 `files.size`（最终 `30`），补充新预设互斥/叠层/无鞋/围巾不随切套丢失/4 组新 `STYLE_AFFINITIES` 断言。
   - [`test/ui-outfit-complete.test.js`](../test/ui-outfit-complete.test.js) & [`test/ui_test.py`](../test/ui_test.py)：补充新家族成套测试与 Playwright 新预设/围巾开关/`SIT`/`SLEEP` 零残留回归（E2E 禁用 `wait_for_function`，统一用 `wait_until`）。
   - [`docs/TEST-INVENTORY.md`](TEST-INVENTORY.md)、[`docs/CHULAN-PORTRAIT-REQUIREMENTS.md`](CHULAN-PORTRAIT-REQUIREMENTS.md) 与 `.agents/skills/chulan-pixel-art/references/coordinate-map.md`：同步用例项数、总资产数、扩展色板与新增 16 件实测 `bbox`。
7. **全仓 CI 门禁按序执行（全部 0 FAIL / 0 WARN）**：
   - 新增 PNG 先 `git add`（使 `tools/public-export.js` 基于 `git ls-files` 纳入审计）；
   - 依次执行：`node test/wardrobe.test.js`、`node test/ui-i18n.test.js`、`node test/ui-outfit-complete.test.js`、`node test/asset-check.test.js`、`node tools/check.js`、`npm run build:dir`、`node tools/asar-check.js`、`node test/artifact-freshness.test.js`、`node tools/public-export.js --check`、**`node tools/release-check.js`**、`$env:DESKPET_PY="<python3.12>" ; node test/docs.test.js`。

---

## 5. 评审与协作交接备注（给北河）

- **代码范围边界**：本次需求仅涉及 `assets/character/**`、`src/wardrobe.js`、`index.html`、`style.css`、`ui-wardrobe.js`、`ui-outfit-complete.js`、`ui-i18n.js`、对应 `test/`、`docs/` 与 `.agents/skills/chulan-pixel-art/{palettes,references}/`，**严禁修改** `src/persona.js`、`src/brain.js` 核心对话链、记忆系统或 IPC 契约。
- **验收闭环**：每完成一个 Batch（建议先跑通仅 3 张 PNG 的 Batch 1「懒 · 月白衬衫 + 浅奶灰软围巾 + 配饰开关」全链路），即按阶段一/阶段二分别向用户与初澜交付验收图与实机试穿截屏确认。
