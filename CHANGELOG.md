# Changelog / 更新记录

> Follow SemVer (`0.x.0` for new feature modules or major UI/telemetry changes; `0.x.y` for fixes, performance improvements, and polish). Keep only a single `## Unreleased` section while developing, and assign a version number only when cutting an actual release. Changelog entries and release notes use English first, followed by Chinese, grouped under `#### ✨ Added` / `#### 🔄 Changed` / `#### 🔨 Fixed` (`#### ✨ 新增` / `#### 🔄 调整` / `#### 🔨 修复`, omitting empty groups). Push owner-approved `v*` tags individually: each tag builds its tagged commit and publishes the corresponding GitHub Release.
>
> 遵循语义化版本规范（新功能模块或大改版升 `0.x.0`，修复、性能优化与体验打磨升 `0.x.y`）。开发期仅维护单一 `## Unreleased` 章节，准备发版时再统一确定版本号与日期。更新记录和 Release 说明均为英文在前、中文在后，并按 `#### ✨ Added` / `#### 🔄 Changed` / `#### 🔨 Fixed`（对应 `#### ✨ 新增` / `#### 🔄 调整` / `#### 🔨 修复`，无内容分组省略）归类。经项目所有者授权后，逐个推送 `v*` 版本 tag：每个 tag 自动构建其对应提交并发布相应 GitHub Release。

## 0.7.0 — 2026-12-30

### English

#### ✨ Added
- **Multi-Handheld 1:1 X-Ray Cutaways, Battery Blueprints & Dark X-Ray Theme** (#9): Added interactive hardware cutaways, per-cell battery blueprints, port-matched USB-C cable routing, and dual-fan RPM views for **ASUS ROG Ally / Ally X / ROG Xbox Ally / ROG Xbox Ally X**, **MSI Claw A1M / 7 AI+ / 8 AI+**, **Lenovo Legion Go / Go S**, **ZOTAC ZONE**, and **AYANEO NEXT**, plus an optional **Dark X-Ray** theme for **Steam Deck** and AMD Strix Point + Intel RAPL / `i915` / `xe` power attribution. Thanks to @Qiming-Liu.
- **Multi-Handheld Gamepad Tester & Haptic Motor Cutaways**: Expanded **Gamepad Tester** to auto-detect built-in handheld controllers, `InputPlumber` virtual mappings, rear paddles, single/dual trackpads, and 6-axis gyro sensors, rendering matching cutaways across 4 haptic motor types.
- **LAN MQTT & Home Assistant Auto-Discovery**: Added an optional local MQTT bridge in **Settings** publishing live battery, charging, power, thermal, fan, and charge-limit sensors, with opt-in game activity sharing that clears retained topics when turned off.
- **One-Click Sanitized Diagnostics, Anonymous Compatibility Stats & R2 Mirror**: Added one-click diagnostic upload (`PT-XXXX-XXXX`) alongside **Phone QR Download**, an independent 24-hour anonymous device/sensor compatibility toggle with full field disclosure, and a signed Cloudflare R2 fallback update mirror.
- **Traditional Chinese (`繁體中文`) & Native-Script Language Switcher** (#15): Added full **Traditional Chinese** localization and replaced flag icons across Quick Access and **Settings** with a 7-language native-script selector and priority-ordered Simplified/Traditional Chinese auto-detection. Thanks to @yangyws.

#### 🔄 Changed
- **Tiered Dense History Storage & Safe Staged WAL Upgrade**: History now keeps **1-second** detail for **7 days**, **1-minute** intervals for **7–30 days**, and **5-minute** intervals beyond **30 days** within `256 MiB` while preserving exact session Wh totals; legacy databases upgrade on a verified staged copy with zero-copy subsequent reopens.
- **Lower Background CPU, Standby Power & SSD Writes** (#8, #14): Paused UI snapshot pushes while closed, batched sample writes every 30 seconds, moved **Sailing Mode** lease heartbeats to `/run` tmpfs, deduplicated daily `battery_health.sqlite3` writes, and added a `32 MiB` rolling quota to `game-icons.sqlite3`. Thanks to @Qiming-Liu.
- **Streamlined Settings, Adaptive Controls & Global Stick Scroll / Haptics**: Reorganized **Settings** with compact dual-state tiles and collapsed **Home Assistant** and **Storage Breakdown** panels, hid unsupported **Sailing Mode** or **Charge Limit** controls per device capability, and extended right-stick scrolling and trackpad haptics across all full-page views.

#### 🔨 Fixed
- **Stable 3d/7d Peak Power, Edit-Hold Protection & 200-Session Game History** (#14): Switched timeline downsampling to epoch-aligned peak-preserving buckets, prevented background polling from overwriting active edits across **Charge Limit**, **Sailing Mode**, **Fan Curve**, and **Home Assistant**, restored live timeline refresh after closing session details, and raised per-game history from 5 to 200 sessions. Thanks to @Qiming-Liu.
- **Cold-Boot Sailing Sync, Hot-Reload Lock Handoff, Fan Yield & USB-C PD Status**: Fixed cold-boot **Sailing Mode** native limit sync and Decky Loader v4 hot-reload database lock handoff, silenced passive fan-yield error popups during SteamOS download mode or external fan control, and gated UCSI PD contract badges on live cable connection.

### 中文

#### ✨ 新增
- **多掌机 1:1 硬件透视舞台、电池蓝图与暗黑透视主题**（#9）：新增 **华硕 ROG Ally / Ally X / ROG Xbox Ally / ROG Xbox Ally X**、**微星 Claw A1M / 7 AI+ / 8 AI+**、**联想拯救者 Legion Go / Go S**、**索泰 ZONE** 与 **AYANEO NEXT** 拆解级硬件透视、多电芯放电蓝图、物理充电口动态走线与双风扇转速视图，为 **Steam Deck** 新增可选 **暗黑透视** 主题，并补齐 AMD Strix Point 与 Intel RAPL / `i915` / `xe` 功耗归因。感谢 @Qiming-Liu。
- **多掌机内置手柄测试与四类震动马达透视**：扩展 **手柄测试** 自动识别上述掌机内置控制器、`InputPlumber` 虚拟映射、背键、单/双触控板与板载六轴陀螺仪，并按硬件能力动态呈现四类震动马达透视与主动震动测试。
- **局域网 MQTT 与 Home Assistant 自动发现**：在 **设置** 中新增可选局域网 MQTT 桥接，实时发布电量、充放电、功率、温度、风扇与限充传感器，并提供关闭后自动清除保留消息的可选游戏活动上报开关。
- **一键上传脱敏诊断包、匿名兼容统计与 R2 兜底镜像**：新增一键上传脱敏诊断包生成简短排障码（`PT-XXXX-XXXX`），配合局域网扫码下载使用；新增独立的 24 小时轻量匿名机型兼容统计开关（附完整字段披露），并为内置更新器增加签名校验的 Cloudflare R2 兜底镜像。
- **繁体中文（`繁體中文`）与双面板母语语言选择器**（#15）：新增完整繁体中文本地化，将快捷菜单与 **设置** 页的国旗图标统一升级为带标准翻译图标的 7 语言母语双行选择器，并按客户端语言优先级自动匹配简繁中文。感谢 @yangyws。

#### 🔄 调整
- **三层稠密历史存储与无损副本 WAL 升级**：历史记录保留近 **7 天 1 秒级**、**7–30 天 1 分钟级**、**30 天以上 5 分钟级** 归并明细（上限 `256 MiB`，完整保留各场游戏时长与累计瓦时）；老版本数据库在隔离副本校验通过后原子切换至 WAL 模式，已归并数据库后续启动原位秒开。
- **后台常驻开销、待机功耗与 SSD 写盘收敛**（#8, #14）：关闭界面后完全暂停前端遥测推送，后台采样改为 30 秒批量落盘，**航行模式** 租约心跳迁入 `/run` 内存盘，电池健康度按日去重写盘，并为 `game-icons.sqlite3` 增加 `32 MiB` 上限自动淘汰。感谢 @Qiming-Liu。
- **设置页分区精简、硬件自适应显隐与全局摇杆滚屏 / 触觉反馈**：重排 **设置** 高频开关卡片并将 **Home Assistant** 与 **存储占用明细** 默认折叠，非对应硬件自动隐藏不支持的 **航行模式** 或 **充电限制**，同时将右摇杆平滑滚屏与触摸板微震扩展至全部全屏页面。

#### 🔨 修复
- **多日功耗峰值稳定、全表单编辑防回跳与 200 场游戏历史**（#14）：3 天与 7 天时间线改为固定纪元切桶并保留真实功耗峰值；编辑 **充电限制**、**航行模式**、**风扇曲线** 与 **Home Assistant** 期间拦截后台轮询回跳；修复从会话详情返回后时间线停止刷新的问题，并将单游戏可查看历史从 5 场放开至 200 场。感谢 @Qiming-Liu。
- **冷启动航行模式同步、热重载锁交接、风扇礼让与 PD 状态校准**：修复冷启动后 **航行模式** 与原生限充读数的同步时机及 Decky Loader v4 热重载期间的数据库锁交接，消除省电下载或外部控风时的被动报错弹窗，并严格按物理插线状态展示 UCSI PD 协议契约。

## 0.7.0-rc.4 — 2026-12-29

### English

#### 🔄 Changed
- **Zero-SSD Sailing Heartbeats, Bounded Icon Cache & Leaner Bundle** (#14): Moved **Sailing Mode** 1-second lease heartbeats to `/run` tmpfs so idle active leases perform zero SSD writes, added a `32 MiB` rolling quota to `game-icons.sqlite3`, hardened diagnostic LAN staging permissions and IPv6/token redaction, and pruned 228 unused translation keys across all 6 locales plus the unused `observe_games` RPC.

#### 🔨 Fixed
- **ASUS ROG Xbox Ally X (`RC73XA`) USB-C Topology, CC Chord, 8-Core CPU Bars & Evdev Parity** (#14): Ignored internal `removable=fixed` USB nodes so unplugged discharge shows no phantom controller or `5V` reverse-power badge and plugged-in charging restores the direct charger icon; corrected top-to-bottom `CC` / `VIEW` and `QAM` / `MENU` placement; folded `InputPlumber`'s `Guide + X` chord to light up `CC`; filtered fused-off SMU core slots against CPU topology to keep 8 active physical core bars across C6 parking; and unified Xbox Bluetooth trigger axes and 6-button fightpad detection across Quick Access and **Gamepad Tester**.
- **Stable 3d/7d Peak Power, Edit-Hold Barrier & 200-Session Game History** (#14): Switched timeline downsampling to epoch-aligned peak-preserving buckets across all ranges, blocked background polling from overwriting active edits on **Charge Limit**, **Sailing Mode**, **Fan Curve**, and **Home Assistant** controls (with automatic rollback on save failure), restored live **Battery Timeline** updates after returning from session details, and raised **Game History** from 5 to 200 sessions per game with auto-scrolling D-Pad focus.
- **Zero-Copy WAL Database Reopen, Crash-Safe Compaction Recovery & Daily Health Deduplication** (#14): Fixed `Storage::open` dry-run aged-sample accounting so already-compacted WAL databases reopen in place without copying `timeline.sqlite3`, skipped near-quota staging copies when no space can be reclaimed, hardened crash recovery verification for interrupted compactions, and skipped redundant 60-second `battery_health.sqlite3` writes when daily capacity readings are unchanged. Thanks to @Qiming-Liu.

### 中文

#### 🔄 调整
- **航行模式内存盘零写盘心跳、图标缓存配额与包体精简**（#14）：将 **航行模式** 每秒刷新的租约心跳迁移至 `/run` 内存盘以消除稳态 SSD 落盘，为 `game-icons.sqlite3` 增加 `32 MiB` 上限自动淘汰，收紧局域网诊断临时目录权限与中英文相邻 IPv6 / 敏感令牌脱敏规则，并清理 6 套语言包共 228 个未引用词条及废弃的 `observe_games` 接口。

#### 🔨 修复
- **华硕 ROG Xbox Ally X（`RC73XA`）供电拓扑、CC 组合键、8 核功耗柱与手柄输入对齐**（#14）：过滤 sysfs `removable=fixed` 板载固连 USB 节点，消除拔线放电误报外接手柄与 `5V` 反向供电角标并在插电时恢复直连充电头图标；修正 `CC` / `VIEW` 与 `QAM` / `MENU` 上下物理排布；兼容 `InputPlumber` 的 `Guide + X` 组合键点亮 `CC` 按钮；结合物理核心拓扑过滤 Strix Point 屏蔽槽位以稳定展示 8 根物理核心功耗柱；统一快捷面板与 **手柄测试** 对 Xbox 蓝牙扳机轴与无摇杆六键格斗盘的识别。
- **多日功耗峰值稳定、全表单编辑防回跳与 200 场游戏历史展示**（#14）：时间线降采样改为按固定纪元对齐并保留桶内峰值，消除 3 天与 7 天刷新时的峰值跳变；在编辑 **充电限制**、**航行模式**、**风扇曲线** 与 **Home Assistant** 配置期间拦截后台旧轮询回跳（保存失败时自动回滚）；修复从会话详情返回后 **电池时间线** 停止实时刷新的问题，并将每个游戏可查看的历史会话从 5 场放开至 200 场（支持十字键横向自动滚入视口）。
- **已归并 WAL 数据库零拷贝秒开、中断归并安全恢复与健康度按日去重**（#14）：修正 `Storage::open` 过期样本试算使无需归并的 WAL 数据库启动时原位打开而不再整库拷贝 `timeline.sqlite3`，跳过临近配额且无空间可回收时的无效暂存拷贝，加固异常中断归并副本的一致性校验，并在当日容量读数未变化时跳过每 60 秒一次的 `battery_health.sqlite3` 重复写盘。感谢 @Qiming-Liu。

## 0.7.0-rc.3 — 2026-12-26

### English

#### ✨ Added
- **Model-Matched Battery Pack Blueprints & Adaptive Power Controls**: **Power & Battery** now draws teardown-accurate battery silhouettes and synchronous per-cell discharge levels for each supported handheld, including the Steam Deck dual-cell L-pack, MSI Claw stepped wing packs, ROG Ally U-bridge pack, ROG Ally X and ROG Xbox Ally wide multi-cell bricks, Lenovo Legion Go dual pouches, Legion Go S and AYANEO NEXT vertical dual bays, and ZOTAC ZONE vertical 3-stack pack. Devices without Steam Deck hysteresis hardware hide **Sailing Mode** automatically, handhelds whose kernel driver exposes no battery charge-threshold interface omit **Charge Limit** cleanly and expand **Battery Health** across the full width, and **Battery Health** now splits curve segments cleanly across physical battery upgrades or cross-handheld SSD migrations.

#### 🔄 Changed
- **Idle CPU Sleep & Faster Page Transitions**: Consolidated live telemetry polling, full-page wake leases, and storage refresh coordination so closing Quick Access or full-screen views drops background UI activity immediately without interrupting 1-second power recording.

#### 🔨 Fixed
- **ASUS ROG Xbox Ally X (`RC73XA`) & Multi-Handheld Hardware Compatibility** (#8): Added built-in gamepad, live Quick Access button highlighting, global right-stick scrolling, and `M1`/`M2` rear-paddle recognition across `InputPlumber` virtual Steam Deck controllers while hiding duplicate grabbed physical controller entries.
- **Accurate USB-C PD Contract Display While Charging & After Unplugging**: Displayed negotiated UCSI PD protocol and current (`PD · 3.0A`) instead of a false `Unplugged` state when external power is active without a kernel voltage reading, and gated UCSI status on live cable connection so unplugging leaves no stale `PD` badge on battery discharge.
- **Total Physical Memory, 16-Core Power Bars & System Charge Thresholds**: Folded dedicated iGPU carve-out memory into total physical RAM (`24 GB` on `RC73XA`), decoded up to 16 per-core CPU power rails on `Ryzen AI Z2 Extreme` with non-overlapping bar widths, read standard Linux battery charge-end thresholds (`1%` to `99%`), guarded rapid touch/mouse releases on fan curve and charge sliders, and silenced Decky Loader log errors on cold full-page gamepad preloads and skipped non-archivable game icons. Thanks to @Qiming-Liu.

### 中文

#### ✨ 新增
- **多掌机拆解级电池模组蓝图与电源控制自适应排版**：**电源与电池** 现按机型绘制与硬件透视一致的真实电池包轮廓及各电芯同步放电液位，涵盖 Steam Deck 双电芯 L 型模组、微星 Claw 阶梯翼型模组、初代 ROG Ally U 型跨桥模组、ROG Ally X 与 ROG Xbox Ally 横向多串长条电池包、联想拯救者 Legion Go 双并袋式电芯、Legion Go S 与 AYANEO NEXT 纵向双仓模组，以及索泰 ZONE 纵向三叠电芯。非 Steam Deck 机型自动隐藏专属的 **航行模式**，内核驱动未提供硬件充电阈值接口的掌机同步隐藏无效的 **充电限制** 滑杆并将 **电池健康度历史** 自动铺满整行；**电池健康度历史** 在更换大容量电池或跨掌机迁移固态硬盘时自动分段绘制并标出基准变更边界。

#### 🔄 调整
- **面板收起零空转与页面切换响应收敛**：统一全屏页面与快捷菜单的实时遥测订阅租约与缓存同步，关闭面板后立即释放前端轮询开销，不影响后台每秒采样落盘。

#### 🔨 修复
- **华硕 ROG Xbox Ally X（`RC73XA`）及多掌机内置手柄兼容**（#8）：支持识别 `InputPlumber` 虚拟控制器映射以恢复内置手柄测试、快捷面板实时按键高亮、全局右摇杆滚屏与 `M1`/`M2` 背键，并自动过滤被系统独占的重复物理手柄条目。
- **插电与拔线状态下的 USB-C PD 协议契约显示**：外接充电且内核未上报握手电压时准确展示已协商的 UCSI 协议与电流（如 `PD · 3.0A`）而不再误显“未接”，同时严格校验端口在线状态，拔线切回电池放电后不再残留 `PD` 字样。
- **物理内存总量、16 核单核功耗柱与系统充电阈值识别**：物理内存总容量计入核显专用划分显存（`RC73XA` 准确显示 `24 GB`），补齐 `Ryzen AI Z2 Extreme` 最多 16 核单核功耗解码与自适应柱宽排版，兼容标准 Linux 电池充电截止阈值（`1%` 至 `99%`）读取，加固风扇曲线与充电滑杆快速松手时的指针释放保护，并消除全屏页冷启动预取手柄列表及跳过不可归档游戏图标时的 Decky Loader 报错日志。感谢 @Qiming-Liu。

## 0.7.0-rc.2 — 2026-12-24

### English

#### ✨ Added
- **ASUS ROG Xbox Ally X (`RC73XA`) & ROG Ally X (`RC72LA`) 1:1 Teardown X-Ray, Strix Point Power Telemetry & Multi-Handheld Controller Matrix** (#9): Added a dedicated carbon-black sculpted-grip 1:1 hardware X-Ray cutaway for **ROG Xbox Ally X (`RC73XA`)** alongside a teardown-verified **ROG Ally X (`RC72LA`)** internal architecture—featuring full-size contoured Xbox grip horns and dedicated round Xbox Guide button (`RC73XA`), dual top-left USB-C port routing, thermally isolated top-right UHS-II microSD slot and third center exhaust vent, single matte-black flattened U-heatpipe across dual 77-blade Zero Gravity blowers, full-size horizontal `80×22 mm` M.2 2280 SSD bay, and full-width 80 Wh 4S1P battery—plus bespoke Dark X-Ray interactive hardware cutaways and 1:1 **Gamepad Tester** stages for **ROG Xbox Ally (`RC73YA`)**, **Lenovo Legion Go (`83E1`)**, **Legion Go S (`83N6`)**, **ZOTAC ZONE (`G1A1W`)**, and **AYANEO NEXT**, with independent left/right dual-fan selection and per-fan RPM readings. Added `gpu_metrics v3.0` (`Ryzen AI Z2 Extreme`) direct hardware APU, CPU, and GPU power decoding (omitting unavailable hardware SoC sensors without false sensor fault warnings), onboard controller + Bosch `bmi323-imu` 6-axis gyro recognition, and expanded **Gamepad Tester** capabilities across **ROG Ally X**, **Lenovo Legion Go / Go S (`83L3` / `83N6`) / Go 2 (`83N0` / `83N1`)**, **ZOTAC ZONE**, **AYANEO KUN / NEXT 2 / 3**, and zero-paddle handhelds. Thanks to @Qiming-Liu.
- **One-Click Diagnostic Upload & Privacy-First Anonymous Compatibility Statistics**: Added one-click sanitized diagnostic report upload in **Settings → Device Diagnostics & Feedback** that generates a short diagnostic code (`PT-XXXX-XXXX`) to share for troubleshooting alongside **Phone QR Download** (which includes a pre-filled GitHub Issue shortcut on the LAN download page and a subtle compatibility note on non-Steam Deck handhelds), plus an independent **Anonymous Version & Compatibility Statistics** toggle (enabled by default, sends a lightweight 24-hour summary of plugin version, device model, OS version, and sensor availability with collapsible field disclosure and zero personal identifiers, file paths, or game history).
- **Accurate Fan Ownership Attribution & Cloudflare R2 Fallback Update Mirror**: Fan status now distinguishes SteamOS low-power download mode (`2000 RPM`), boot or wake service transitions, service faults, and single-purpose external fan managers (`Fantastic`, `fancontrol`), while the built-in updater adds a signed Cloudflare R2 fallback update mirror after public CDNs (jsDelivr and GitHub Pages) so updates fail over cleanly when upstream CDNs are unreachable.

#### 🔄 Changed
- **Streamlined Settings Layout & Dual-State Quick Preference Tiles**: Reorganized **Settings** around high-frequency controls—consolidating **Temperature Unit**, **Trackpad Haptics**, and **Right-Stick Page Scroll** into compact icon tiles with distinct on/off graphics, separating **Plugin Check & Update** from **Anonymous Version & Compatibility Statistics**, simplifying **Device Diagnostics & Feedback** to two direct actions (**Phone QR Download** and **One-Click Upload**), and collapsing low-frequency **Home Assistant (MQTT)** and high-risk **Storage Breakdown** panels by default toward the bottom of the page.
- **Plugin-Wide Right-Stick Smooth Scrolling & Trackpad Step Haptics**: Extended **Right-Stick Page Scroll** and **Trackpad Haptics** from Quick Access into global plugin rules across all full-page views (**Settings**, **Open-Source Licenses**, **Help**, **Gamepad Tester**, **Game History**, **Battery Timeline**, **Hardware**, and **Power & Battery**) without waking background telemetry polling on static pages—automatically sleeping the HID listener when both toggles are off, pausing right-stick page scrolling while **Gamepad Tester** is in locked test mode, and muting passive trackpad micro-ticks during active motor vibration tests.
- **Calibrated Fan Yield Notifications & Unified Cross-Surface Lock State**: Opening Quick Access or the Hardware page during download mode or external manual fan control no longer triggers system error popups; calm yield notices appear only when an active `Maximum speed` session is preempted or on explicit user action, while both fan mode buttons disable uniformly with an inline reason banner and unlock automatically once external control releases.

#### 🔨 Fixed
- **Front-Facing X-Ray Mirror Alignment, Aspect-Driven Left-to-Right SSD Fill & Hitbox Calibration**: Corrected rear-teardown mirror orientation on **MSI Claw A1M (`MS-1T41`)** (placing the horizontal M.2 2230 SSD under the right fan and Wi-Fi under the left fan in front view) and **ASUS ROG Ally (`RC71L`)** (47-blade fans, top-right RF shield, U-notched battery charge-limit clipping, and zero-collision power veins); prevented `A2VM` substring routing from misidentifying 7-inch **MSI Claw 7 AI+ (`MS-1T42`)** as 8-inch **Claw 8 AI+ (`MS-1T52`)**; aligned **Claw 8 AI+** USB-C charging cable routing onto physical Thunderbolt 4 port centers; unified horizontal M.2 SSDs (`M.2 2280`, **MSI Claw A1M**, and **Steam Deck LCD `Jupiter`** `Dark X-Ray`) to fill left-to-right matching microSD cards while keeping vertical M.2 2230 bays bottom-to-top; fixed `M1`/`M2` left/right rear-paddle live HID highlighting and generic handheld bottom-right microSD docking.

### 中文

#### ✨ 新增
- **华硕 ROG Xbox Ally X（`RC73XA`）与 ROG Ally X（`RC72LA`）1:1 拆解级透视舞台、Strix Point 功耗遥测与多掌机手柄能力矩阵**（#9）：按实机正反面与拆解结构新增 **ROG Xbox Ally X（`RC73XA`）** 哑光碳黑下探握把 1:1 硬件透视舞台并重构 **ROG Ally X（`RC72LA`）** 内部架构（还原 `RC73XA` 下探人体工学握把与独立圆形 Xbox 西瓜键、左上双 USB-C 动态供电走线、中置第三出风口与右上隔热 UHS-II TF 卡槽、单根粗黑扁平 U 型热管与双 77 叶超薄离心风扇、横置全尺寸 `80×22 mm` M.2 2280 固态舱位及底部全宽 80 Wh 四芯电池舱），并为 **ROG Xbox Ally（`RC73YA`）**、**联想拯救者 Legion Go（`83E1`）**、**Legion Go S（`83N6`）**、**索泰 ZONE（`G1A1W`）** 与 **AYANEO NEXT** 补齐 1:1 暗黑透视交互舞台、双风扇独立点选与分路转速展示；同时新增 `gpu_metrics v3.0`（`AMD Ryzen AI Z2 Extreme`）APU / CPU / GPU 硬件直读功耗解码（无独立硬件 SoC 传感器时不伪造剩余功耗，且不误报传感器异常）、内置手柄与博世 `bmi323-imu` 六轴陀螺仪识别，并补齐 **ROG Ally X**、**联想拯救者 Legion Go / Go S（`83L3` / `83N6`）/ Go 2（`83N0` / `83N1`）**、**索泰 ZONE**、**AYANEO KUN / NEXT 2 / 3** 及无背键掌机的背键与单/双触控板精确映射。感谢 @Qiming-Liu。
- **一键上传脱敏诊断包与隐私优先匿名兼容统计**：在 **设置 → 设备诊断与反馈** 中新增 **一键上传诊断包**，可自动脱敏并生成简短诊断码（`PT-XXXX-XXXX`）协助定位机型与传感器问题，保留 **手机扫码下载**（局域网下载页提供预填 GitHub Issue 快捷入口，非 Steam Deck 机型附带轻量适配说明）；同时新增独立的 **匿名版本与兼容统计** 开关（默认开启，每 24 小时仅发送一次插件版本、机型、系统版本与传感器能力摘要，提供可折叠采集字段披露，不含任何个人身份、文件路径或游戏记录）。
- **风扇控制权精确归因与 Cloudflare R2 兜底更新镜像**：风扇状态现准确区分 SteamOS 省电下载模式（`2000 RPM`）、开机/唤醒期间的系统风扇服务切换、服务故障与单一职责外部控风程序（`Fantastic`、`fancontrol`）；插件内更新器在公共 CDN（jsDelivr 与 GitHub Pages）之后新增签名的 Cloudflare R2 兜底更新镜像，在部分网络访问上游受阻时平稳回退完成更新。

#### 🔄 调整
- **设置界面分区精简与双态图标快捷开关**：围绕高频操作重排 **设置** 页面——将 **温度单位**、**触摸板触觉反馈** 与 **右摇杆滚动页面** 收敛为带独立开/关双态 SVG 图标的快捷卡片，将 **插件检查与更新** 与 **匿名版本与兼容统计** 拆分为独立功能区，把 **设备诊断与反馈** 精简为 **手机扫码下载** 与 **一键上传诊断包** 两项直达操作，并将低频的 **Home Assistant (MQTT)** 与高风险的 **存储占用明细** 默认折叠置于页面尾部。
- **右摇杆阻尼滚屏与触摸板步进触觉反馈全局化**：将 **右摇杆滚动页面** 与 **触摸板触觉反馈** 从快捷菜单扩展为覆盖全部全屏页面（**设置**、**开源许可**、**统计说明**、**手柄测试**、**游戏历史**、**电池时间线**、**硬件透视** 与 **电源与电池**）的全局规则，静态页面仅挂载轻量输入监听而不唤醒后台遥测轮询；两项开关均关闭时自动休眠底层监听，进入 **手柄测试** 的“锁定测试”模式时自动暂停全局右摇杆滚屏，主动测试马达震动脉冲期间自动静默被动触摸板微震。
- **风扇礼让提示收敛与双面板统一置灰锁定**：被动打开快捷菜单或硬件透视页遇到省电下载或外部手动控速时不再弹出系统报错通知，仅在已开启的“最大转速”被中途接管或主动点击受阻时弹出温和礼让提示；受阻期间双面板模式按钮统一禁用置灰并展示内联原因说明，外部释放控制后自动恢复可调。

#### 🔨 修复
- **正视透视镜像纠偏、横置固态从左向右容量填充与热区校准**：修正 **微星 Claw A1M（`MS-1T41`）** 背拆图未镜像导致的左右反置（正视下横置 M.2 2230 归位至右风扇下方、无线网卡归位至左风扇下方）与 **初代 ROG Ally（`RC71L`）** 47 叶风扇、板载射频屏蔽罩、U 型凹槽电池限充线裁剪及电源流零碰撞走线；修复 `A2VM` 子串将 7 寸 **Claw 7 AI+（`MS-1T42`）** 误判为 8 寸 **Claw 8 AI+（`MS-1T52`）** 的问题并将 **Claw 8 AI+** 供电插头精确对齐雷电 4 物理端口中心；将所有横置固态硬盘（`M.2 2280`、**Claw A1M** 及 **Steam Deck LCD `Jupiter`** 暗黑透视）统一改为与 TF 卡一致的**从左向右**容量填充（竖置 2230 维持自下而上）；修正非 Steam Deck 机型 `M1` / `M2` 左右背键实时高亮反置及通用掌机右下 TF 卡槽贴合度。

## 0.7.0-rc.1 — 2026-12-22

### English

#### ✨ Added
- **Multi-Handheld 1:1 X-Ray Cutaways, Dark X-Ray Steam Deck & Model-Accurate Port Routing**: Added tailored hardware X-Ray models for **MSI Claw A1M** (including an under-fan M.2 SSD X-Ray callout), **MSI Claw 8 AI+**, and **ASUS ROG Ally / Ally X**—plus an optional **Dark X-Ray** blueprint model for **Steam Deck** selectable in **Settings**, high-contrast TF and M.2 SSD capacity callout badges, dynamic external USB-C cable routing aligned to each model's physical charging port, dual-fan touch/click navigation with read-only EC airflow telemetry, microSD/TF suppression on slotless or internal-eMMC handhelds, and live onboard input highlighting via `evdev`.
- **Multi-Handheld Gamepad Tester & Automatic Haptic Motor Cutaways**: Expanded **Gamepad Tester** in **Settings** to recognize built-in controllers and onboard gyro/accelerometer sensors across **MSI Claw**, **ASUS ROG Ally / Ally X**, **Lenovo Legion Go**, and generic PC handhelds—automatically composing test panels from detected hardware capabilities and rendering matching haptic motor cutaways for **trackpad linear actuators**, **HD linear actuators**, **eccentric rotor motors**, and **voice-coil motors**.
- **Intel Handheld Power, GPU & Dual-Fan Telemetry**: Added Intel RAPL package/core/uncore power readings, Intel `i915` / `xe` per-game GPU attribution, prioritized chip and Wi-Fi thermal discovery (`amdgpu`, `k10temp`, `coretemp`, and Intel `iwlwifi` over generic ACPI thermal zones), and MSI Claw dual-fan speed reporting (`msi_wmi_platform` and `msi-ec`).
- **LAN MQTT & Home Assistant Auto-Discovery**: Added an optional local-network MQTT & Home Assistant Discovery bridge in **Settings** to publish live battery, charging, power, thermal, fan, and charge-limit sensors—plus opt-in current and daily game activity that automatically clears retained game topics when privacy sharing is turned off.

#### 🔄 Changed
- **Tiered Dense History Storage & Zero-Touch Staged WAL Upgrade**: Power and game history now keeps full **1-second** detail for the most recent **7 days**, rolls **7–30 days** into **1-minute** intervals, and compacts history older than **30 days** into **5-minute** intervals while preserving exact game session durations, Wh energy totals, battery start/end readings, and power/sleep events. Existing full `256 MiB` legacy databases compact on an isolated staged copy at startup—verifying SQLite integrity and per-session Wh ledgers before atomic cutover to low-wear `WAL` mode, or falling back gracefully without touching the original file or interrupting recording if disk space is unavailable.
- **Lower Background CPU, Standby Power & SSD Writes** (#8): Paused live UI snapshot pushes while the Power Timeline UI is closed, batched background history writes every 30 seconds (flushing immediately when opening the UI or unloading), cached active game GPU descriptors, skipped kernel threads and redundant `/proc/<pid>/environ` re-reads across steady-state background processes unless execution metadata changes, and lowered idle thermal and process scan frequency to minimize background overhead during gameplay. Thanks to @Qiming-Liu.

#### 🔨 Fixed
- **Cold-Boot Sailing Mode Sync, Hot-Reload Lock Handoff & Stage Focus Navigation**: Fixed Sailing Mode synchronization with native charge-limit readings after a cold boot, added automatic lock-handoff recovery when Decky Loader v4 hot-reloads the plugin while background database maintenance is finishing, tightened D-pad focus bounds across multi-handheld cutaway zones, and bounded in-memory game icon caching during extended sessions.
- **Pre-Release Channel Isolation & Clean Update Status on Preview Builds**: Isolated pre-release builds from the stable in-plugin update channel so stable users only receive formal releases, while preview testers checking for updates see a clean up-to-date status until the next formal release is published.

### 中文

#### ✨ 新增
- **多掌机 1:1 硬件透视模型、Steam Deck 暗黑透视风格与端口动态走线**：新增 **微星 Claw A1M**（含左风扇下方 M.2 固态虚线透视与下缘引出标牌）、**微星 Claw 8 AI+** 与 **华硕 ROG Ally / Ally X** 专属硬件透视模型，并为 **Steam Deck** 新增可在 **设置** 中切换的 **暗黑透视（Dark X-Ray）** 蓝图模型；补齐高对比度 TF / M.2 容量标牌，支持按各机型真实 USB-C 充电口位置动态路由外接供电线缆、双风扇任意点击直达散热视图、只读 EC 温控转速面板、无 TF 卡槽/板载 eMMC 机型自动隐藏 TF 卡绘制，以及基于 `evdev` 的机身按键、摇杆与扳机实时高亮。
- **多掌机手柄测试专题与四类震动马达透视自动识别**：扩展 **设置 → 手柄测试** 对 **微星 Claw**、**华硕 ROG Ally / Ally X**、**联想拯救者掌机（Legion Go）** 及通用 PC 掌机内置控制器与板载陀螺仪/加速度计的自动识别，按真实硬件能力动态编排测试模块，并根据检测到的震动架构自动呈现 **触控板线性马达**、**通用 HD 线性马达**、**偏心转子马达** 或 **音圈线圈马达** 专属透视结构。
- **Intel 掌机功耗、核显归因与双风扇遥测**：新增 Intel RAPL 封装/核心/非核心功耗读取、Intel `i915` / `xe` 游戏 GPU 占用归因、芯片与无线网卡温度源优先级匹配（优先采用 `amdgpu`、`k10temp`、`coretemp` 与 `iwlwifi`，避免误读通用 ACPI 热区），以及微星 Claw 双风扇转速识别（`msi_wmi_platform` 与 `msi-ec`）。
- **局域网 MQTT 与 Home Assistant 自动发现**：在 **设置** 中新增可选的局域网 MQTT / Home Assistant 自动发现集成，可向自建 MQTT 服务器实时上报电量、充放电状态、整机/APU 功耗、温度、风扇转速与充电上限；支持按需开启当前/今日游戏时长上报，关闭隐私共享时自动清除已保留的游戏实体。

#### 🔄 调整
- **三层稠密历史存储与暂存隔离无损升级 WAL**：历史数据库在不改变 `256 MiB` 配额上限的前提下启用三层无损统计归并——最近 **7 天**保留完整 **1 秒**级明细，**7–30 天**自动归并为 **1 分钟**粒度，**30 天以上**归并为 **5 分钟**粒度，同时精确保持每场游戏时长、整机/APU/外设耗电量（Wh）、起止电量及插拔电/休眠事件不变。已写满 `256 MiB` 的旧版 `DELETE` 模式数据库在启动时先于隔离暂存副本上完成归并、页回收、`quick_check` 与全会话 Wh 账本对账后再原子替换并晋升 `WAL` 模式（若磁盘空间不足或校验未通过则原库字节零改动优雅回退、继续正常录制），使历史留存周期延长至数月乃至数年。
- **降低后台 CPU 占用、待机功耗与固态写入频次**（#8）：关闭插件界面期间暂停实时快照推送，后台历史落盘改为 30 秒批量刷写（打开界面或卸载插件时立即刷盘），缓存活跃游戏显卡句柄，跳过内核线程并消除稳态后台进程的重复 `/proc/<pid>/environ` 读取（仅在进程 `exec` 指纹变化时重读），同时降低空闲态温度与进程扫描频率，显著减少游戏过程中的后台开销与 SSD 写入磨损。感谢 @Qiming-Liu。

#### 🔨 修复
- **冷启动航行模式同步、热重载锁交接与透视舞台焦点导航修复**：修复冷启动后航行模式与系统原生充电上限状态的初始同步问题，补齐 Decky Loader v4 热重载插件时与旧进程收尾阶段的文件锁平滑交接恢复（消除偶发锁占用停录报错），收敛多掌机透视分区的十字键焦点边界，并限制长时间运行下的图标内存缓存占用。
- **预发布更新通道隔离与内测版检查状态优化**：将预发布版本与插件内稳定更新通道物理隔离（确保正式版用户仅接收正式更新），同时使手动安装预发布包的内测用户在正式版发布前检查更新时正常显示「已是最新版本」，并在正式版发布后可直接一键升级转正。

## 0.6.7 — 2026-12-26

### English

#### ✨ Added
- **Dedicated Steam Deck LCD (`Jupiter`) Chassis X-Ray Artwork & Official Quadratic Fan Curve**: Added a flat orthographic CAD Steam Deck LCD (`Jupiter` / `F7A`) chassis X-ray base asset (`front-hardware-lcd.webp`) unified with the OLED visual style—depicting the stamped steel motherboard EMI shield, symmetric four-point APU coldplate tabs, four-package 32-bit quad-channel LPDDR5 stack, RF-shielded Wi-Fi module, and ESD-wrapped M.2 2230 SSD—and switched the fan curve chart on `Jupiter` boards to Valve's official `jupiter-config.yaml` pure quadratic processor curve (`T_threshold = 55°C`, without `Galileo`'s APU power feed-forward curve).

#### 🔄 Changed
- **Zero-Black-Screen Cross-Tab Switching & Instant Cold-Open Seeding**: Kept the left navigation rail (`.pt-page-nav`) persistently mounted across full-page switches, pre-warmed controller discovery via `primeQuery` with `0 ms` cached **Gamepad Tester** stage restoration and a two-column skeleton fallback, seeded **Battery Timeline** (`24h` view) immediately from Quick Access telemetry while dense history loads, and added layout-stable storage placeholders in **Settings**.

#### 🔨 Fixed
- **SteamOS 3.5+ System SQLite Binary Compatibility (`sqlite-3.42.0` Baseline)**: Eliminated the indirect `sqlite3_set_clientdata` (SQLite 3.44+) dynamic symbol import from `rusqlite` busy-timeout configuration and lowered the pinned SteamOS system SQLite link baseline from `core-3.7` (`3.45.3`) to `core-3.5` (`3.42.0-1`), fixing backend startup failures on Steam Deck LCD units running SteamOS 3.5.x that left the UI showing no battery and blank telemetry.
- **Resilient Primary Battery Selection Alongside Docks & Wireless Peripherals**: Filtered un-scoped USB, Bluetooth, HID (`0003:*` / `0005:*`), and Type-C UCSI/TCPM power-supply nodes and added a single-host-battery (`BAT*` / `CMB*`) tie-breaker so docks or controller receivers whose kernel drivers omit `scope=Device` no longer trigger `battery_missing_or_ambiguous` and drop `BAT1`.
- **Steam Deck LCD (`Jupiter`) Legacy Kernel `gpu_metrics` (`v2.0`–`v2.3`) & `jupiter` `hwmon` Compatibility**: Added decoding for `amdgpu` `gpu_metrics` `v2.0`, `v2.1`, `v2.2`, and `v2.3` tables (recovering APU, CPU, SoC, GPU, and per-core wattages on Linux 5.13 / 6.1 / 6.5 kernels) and recognized the legacy `jupiter` EC `hwmon` driver name alongside `steamdeck_hwmon` across battery temperature, fan RPM, fan curve control, charge-limit control, and diagnostics.
- **Legacy SteamOS 3.5/3.6 Fan Control Without `SteamOSManager1.LowPowerMode1`**: Treated missing `com.steampowered.SteamOSManager1` or `LowPowerMode1.ListDownloadModeHandles` D-Bus interfaces on an active user session bus as download-mode inactive instead of failing closed with `monitor_failed`, restoring fan status and `Maximum speed` takeover on older SteamOS releases while still failing closed when no user bus exists or D-Bus calls time out.
- **Internal eMMC vs. Removable microSD Disambiguation & Plugged-In QAM Fallback**: Distinguished internal `mmcblk` eMMC storage (`device/type=MMC` or root/home backing disk) from removable microSD cards in hardware topology (plus `board_name` DMI fallback), and added honest QAM chip-power / PD-contract fallbacks when plugged into external power on devices without a verified live EC VBUS/IBUS shared window.
- **Live Full-Page Left-Rail Telemetry, `Effect`-Managed Power Session & Top-Bezel Callout Clearance**: Synced full-page left-rail recording status, storage quota, battery percentage, chip temperature, and plugged-in bypass wattage fallback through a scoped `Effect` power session that yields cleanly on **Power & Battery** without duplicate `get_power_info` polling, normalized `"F7A"` / `"F7G"` DMI `board_name` fallbacks to `"Jupiter"` / `"Galileo"`, and raised **Gamepad Tester** `VIEW` / `MENU` callouts (`y = -61.2`) to match `L1` / `R1` above the top bezel.

### 中文

#### ✨ 新增
- **Steam Deck LCD（`Jupiter`）专属机身透视底图与官方纯二次风扇曲线适配**：新增与 OLED 扁平正交 CAD 视觉语言统一的 Steam Deck LCD（`Jupiter` / `F7A`）专属透视底图（`front-hardware-lcd.webp`，逐像素对齐冲压钢制主板屏蔽罩、四角对称 APU 散热扣耳、四颗 32-bit 四通道 LPDDR5 颗粒、带金属屏蔽盖的无线网卡及防静电护套 M.2 2230 SSD），并在识别到 `Jupiter` 主板时自动切换为 Valve 官方 `jupiter-config.yaml` 纯温度二次风扇曲线（`55°C` 起转，隐藏 `Galileo` 专属的 APU 功耗前馈曲线）。

#### 🔄 调整
- **全屏切页零黑屏闪断与首开秒级预热渲染**：保持全屏左侧导航栏（`.pt-page-nav`）跨页常驻不重挂，通过 `primeQuery` 后台预热手柄列表并支持 **手柄测试** 切页 `0 ms` 缓存直出与双栏骨架兜底，首次打开 **电池时间线**（`24h` 视图）即刻复用快捷菜单曲线先行渲染，并为 **设置** 页补齐等高存储骨架占位与更新状态缓存复用。

#### 🔨 修复
- **兼容 SteamOS 3.5+ 系统 SQLite 动态链接基线（降至 `sqlite-3.42.0`）**：移除通过 `rusqlite` 忙等待超时接口间接引入的 `sqlite3_set_clientdata`（SQLite 3.44+ 新增符号），并将构建期系统 SQLite 链接与校验基线从 `core-3.7`（`3.45.3`）下调至 `core-3.5`（`3.42.0-1`），修复停留在 SteamOS 3.5.x 的 Steam Deck LCD 因后端启动缺符号导致界面显示未检测到电池及全盘参数空白的问题。
- **接入扩展坞与无线外设时的主电池稳健识别**：过滤未声明 `scope=Device` 的 USB、蓝牙、HID（`0003:*` / `0005:*`）及 Type-C UCSI/TCPM 供电节点，并在存在附属电池节点时优先锁定唯一系统主电池（`BAT*` / `CMB*`），避免扩展坞或手柄接收器连坐主电池 `BAT1` 触发 `battery_missing_or_ambiguous`。
- **兼容 Steam Deck LCD（`Jupiter`）旧版内核 `gpu_metrics`（`v2.0`–`v2.3`）与 `jupiter` 硬件监控驱动**：补齐 `amdgpu` `gpu_metrics` `v2.0`、`v2.1`、`v2.2`、`v2.3` 功耗表解码（恢复 Linux 5.13 / 6.1 / 6.5 内核下的 APU、CPU、SoC、GPU 与单核功耗），并在电池温度、风扇转速、风扇控速、充电上限与诊断模块中同步识别早期内核的 `jupiter` `hwmon` 驱动名。
- **兼容旧版 SteamOS 3.5/3.6 缺失 `SteamOSManager1.LowPowerMode1` 时的风扇监控与控速**：当检测到有效用户会话总线但系统尚未提供 `com.steampowered.SteamOSManager1` 或 `LowPowerMode1` 接口时按非省电下载模式放行，修复旧版 SteamOS 下风扇状态探测与最大转速接管误报 `monitor_failed` 锁死的问题，同时保留无用户总线与调用超时的安全闭合保护。
- **内置 eMMC 与 TF 存储卡拓扑区分及插电态 QAM 读数兜底**：在硬件拓扑中按 `device/type=MMC` 与系统挂载源区分内置 eMMC 与外置 TF 卡（并补充 DMI `board_name` 机型兜底），同时在无 EC 实时输入电流共享窗口的机型（如 Steam Deck LCD）插电时回退展示实时芯片功耗与 PD 协商电压/功率上限，消除大面积空白横线。
- **全屏左边栏实时遥测同步、`Effect` 受管供电会话与顶部标注避让**：通过 `Effect` 作用域协程驱动全屏左边栏的录制状态、存储配额、电量、芯片温度与插电旁路功耗兜底实时刷新（进入 **电源与电池** 页时自动让出轮询、零重复 `get_power_info` 请求），统一前后端 `"F7A"` / `"F7G"` 至 `"Jupiter"` / `"Galileo"` 的 DMI 主板名兜底归一，并将 **手柄测试** 顶部 `VIEW` / `MENU` 标注上移对齐 `L1` / `R1`（`y = -61.2`）以避开外壳上沿。

## 0.6.6 — 2026-12-24

### English

#### ✨ Added
- **Accurate Fan Ownership Attribution (`download_mode`, `service_transition`, `service_failed`, and Conservative `owner_hint`)**: Passive fan probing and takeover validation now query SteamOS `LowPowerMode1.ListDownloadModeHandles` and `jupiter-fan-control.service` job/state transitions so SteamOS low-power download mode (`2000 RPM`) and transient service transitions during boot or wake are identified distinctly instead of lumped into `external_control`, with high-precision process-cmdline `owner_hint` detection strictly limited to single-purpose fan managers (`Fantastic`, `fancontrol`).
- **Cloudflare R2 Fallback Update Mirror**: Added a signed Cloudflare R2 fallback update mirror after public CDNs (jsDelivr and GitHub Pages), paired with a 4-second per-mirror connect timeout so blocked upstream CDNs fail over cleanly within the install budget.
- **Formal Verification Gate for Fan Toast Granularity & Cross-Surface UI Alignment (`FanUi.tla`)**: Added TLA+ model `docs/verification/fan_ui/FanUi.tla` (7 invariants + 7 negative mutation witnesses in `docs/verification/check.py`), exhaustive TypeScript state-space replay (`docs/verification/fan_ui/replay.mjs` and `tests/fan_ui_state.test.mjs`), and static cross-surface/CSS guards in `scripts/check-release.mjs`.

#### 🔄 Changed
- **Calibrated Fan Notification Granularity & Gamepad-Unambiguous Copy**: Passive browsing (opening QAM or the full-page Hardware view during download mode, service transitions, or external manual fan control) no longer triggers system error toasts; calm yield notices (`Fan control yielded`) fire only when an active `Maximum speed` session is preempted or on explicit user action, with updated 6-locale copy that removes gamepad-ambiguous "external controller" phrasing and displays the active manual target RPM.
- **Unified Fan Control Lock, Inline Status Banner & Cross-Surface Badges**: Both `System automatic` and `Maximum speed` buttons now disable and visually gray out whenever fan control is yielded, transitioning, faulted, or unavailable, paired with a compact inline reason banner and single-source status badges across QAM and the Hardware page (eliminating unresponsive enabled buttons and contradictory green `Healthy` badges).

#### 🔨 Fixed
- **Automatic Recovery After Fan Ownership Conflicts**: Cleared finished non-active conflict sessions in `FanController` so 2-second status polling automatically resumes hardware/service probing and unlocks fan controls as soon as download mode or external manual control releases.

### 中文

#### ✨ 新增
- **风扇控制权精确归因（区分省电下载、服务切换、服务故障与高置信度外部控速识别）**：后台探测与接管校验现同步读取 SteamOS `LowPowerMode1.ListDownloadModeHandles` 与 `jupiter-fan-control.service` 状态变迁，准确区分 SteamOS 低功耗下载模式（`2000 RPM`）、开机/唤醒期间的官方风扇服务切换与真实外部手动转速，且仅在检测到单一职责控风程序（`Fantastic`、`fancontrol`）时给出具体程序提示，绝不误判多功能插件。
- **接入 Cloudflare R2 兜底更新镜像**：在公共 CDN（jsDelivr 与 GitHub Pages）之后新增 Cloudflare R2 签名更新与安装包兜底镜像，并将单源连接握手超时收敛至 4 秒，优先复用公共 CDN 流量并在部分网络受阻时平稳回退完成升级。
- **风扇提示粒度与多面板 UI 状态对齐形式化验证门禁（`FanUi.tla`）**：新增 TLA+ 形式化模型 `docs/verification/fan_ui/FanUi.tla`（接入 `docs/verification/check.py` 的 7 条不变式与 7 组变异反例证明）、TypeScript 全状态空间回放（`docs/verification/fan_ui/replay.mjs` 与 `tests/fan_ui_state.test.mjs`）以及 `scripts/check-release.mjs` 静态跨页面与禁用样式门禁。

#### 🔄 调整
- **提示触发粒度收敛与零歧义六语言文案**：被动打开 QAM 或全屏硬件页遇到省电下载、服务切换或外部手动控速时不再弹出系统报错通知；仅在插件已开启的“最大转速”被中途抢占或用户主动触发切换受阻时弹出温和礼让提示（“风扇控制已礼让”），并将易被误解为游戏手柄的“未覆盖外部控制器的新设置”全面替换为带实测目标转速的清晰说明。
- **双面板按钮置灰、内联状态条与状态徽标统一**：在已礼让、服务切换、故障或不可用状态下，QAM 与全屏硬件页的“系统自动 / 最大转速”双按钮统一禁用置灰并展示紧凑内联原因横幅，同时由单一状态源驱动两处模式与状态徽标，彻底消除“按钮看似可点却无反应”及冲突时仍显示绿色“运转正常”的割裂体验。

#### 🔨 修复
- **修复冲突礼让后会话残留导致无法自动恢复可调的问题**：在接管遇到冲突或运行中被外部接管退出后及时清理已结束的会话句柄，使 2 秒轮询自动恢复后台探测，在省电下载结束或外部控速释放后无需重载即可自动解锁按钮。

## 0.6.5 — 2026-12-21

### English

#### 🔨 Fixed
- **Keep Recording When Game Name Updates Hit a Busy Database** (#6): Aligned `observe_games` with `ingest` in both the Rust recorder and Python reference implementation so transient SQLite `busy` / `locked` errors while a history reader holds the WAL snapshot are retried on subsequent observations instead of halting recording permanently. Thanks to @Qiming-Liu.
- **Root-Safe Diagnostic Report File Saving** (#7): Hardened diagnostic report writes to anchor every operation (`openat` with `O_CREAT | O_EXCL | O_NOFOLLOW` and `0600` permissions, root-only `fchown` to the folder owner, atomic `renameat`, and `unlinkat` cleanup on failure) to a no-follow directory handle, avoiding creating `~/Downloads` as `root` or following planted symlinks. Thanks to @Qiming-Liu.

### 中文

#### 🔨 修复
- **修复游戏名更新遇到数据库忙时意外停录**（#6）：将 Rust 录制器与 Python 参考实现的 `observe_games` 统一对齐 `ingest` 的瞬态锁处理策略，在历史查询占住 WAL 快照导致 `busy` / `locked` 时自动跳过并在后续重试写入，不再误判为存储故障而永久停止录制。感谢 @Qiming-Liu。
- **加固 root 身份保存诊断报告时的符号链接与权限安全**（#7）：改用不跟随符号链接的目录句柄锚定写入全流程（`openat` 独占新建 `0600` 随机临时文件、仅在 root 身份下 `fchown` 为目录属主、原子 `renameat` 替换及失败 `unlinkat` 清理），且不再以 `root` 身份抢建缺失的 `~/Downloads`，防止本地符号链接诱导覆盖任意文件。感谢 @Qiming-Liu。

## 0.6.4 — 2026-12-20

### English

#### 🔨 Fixed
- **Full-Quota Legacy Database Recording Halt (`storage-full`)**: Fixed a `v0.6.3` regression where databases already at the full `256 MiB` limit (kept in `DELETE` journal mode) failed every write with `storage-full: write cannot fit within the storage limit` because the in-transaction quota guard counted SQLite's transient rollback `-journal` file before `COMMIT`. The in-transaction footprint check now applies strictly to `WAL` mode (`db + -wal + -shm`), restoring seamless rolling eviction with zero data loss.

### 中文

#### 🔨 修复
- **修复满配额（256 MiB）老库升级 `v0.6.3` 后停录报错（`storage-full`）**：修复 `v0.6.3` 中对已写满 256 MiB 且保持 `DELETE` 日志模式的老库，在事务提交前误将 SQLite 临时回滚文件 `-journal` 计入总配额、导致每次写入均触发 `storage-full` 并停录的回归问题。现改为仅在 `WAL` 模式下校验事务内 `db + -wal + -shm` 占用，恢复满配额无缝循环写入且零数据丢失。

## 0.6.3 — 2026-12-20

### English

#### ✨ Added
- **ROG Ally Dual-Fan RPM & Non-Steam Deck Fan UI Adaptation** (#5): Reads `asus` hwmon `cpu_fan` / `gpu_fan` speeds across all `asus` hwmon nodes (reporting the faster fan) and hides Steam Deck-only fan control tabs, fan curves, and error toasts on unsupported hardware while preserving Steam Deck read-failure alerts. Thanks to @Qiming-Liu.
- **Multi-Device Diagnostics Expansion**: Added `steamos-manager` system/user D-Bus interface probing (`BatteryChargeLimit1`, `FanControl1`, `TdpLimit1`) and UPower summaries, extended service probes (`steamos-manager`, `asusd`, `inputplumber`, `supergfxd`, `legiond`, `ryzenadj`), sanitized canonical `BAT*` ACPI device paths (`PNP0C0A:XX`), read/write permission matrix probing for charge limits/PWM/platform profiles, Intel RAPL dual-sample `delta_w` probes, DRM driver & `gpu_metrics` ABI compatibility flags, and privacy-safe IIO/HID/evdev/`fdinfo` summaries with active privacy-key stripping.

#### 🔄 Changed
- **SQLite WAL Mode for Lower Disk Wear & Standby Power** (#4): Switched the live 1-second history database from `DELETE + FULL` to `WAL + NORMAL` with WAL/SHM quota reservation, reader-safe checkpointing, legacy full-quota fallback, and symmetric sidecar parking during both history reset and schema migration. Thanks to @Qiming-Liu.
- **Seamless Single-Plugin Hot Reload & Parallel Update Checks**: Verified updates now hand off to Decky Loader's native installer (`utilities/install_plugin`) via loopback so only Power Timeline reloads without restarting Decky Loader, paired with 5-source concurrent manifest checks and in-place full-page route hot-swap without blackout.

#### 🔨 Fixed
- **Updater Stuck on "Task Already Running"**: Fixed status snapshots returning `busy: true` before `OpGuard` release in `check()` / `install()`, added frontend busy polling and synchronous double-click protection, and expanded multi-fan and ambiguous `steamdeck_hwmon` diagnostics.

### 中文

#### ✨ 新增
- **ROG Ally 双风扇转速支持与非 Steam Deck 控风界面自适应**（#5）：支持遍历所有 `asus` hwmon 节点读取 `cpu_fan` / `gpu_fan` 转速（展示较高转速），在非 Steam Deck 硬件上自动隐藏仅限 Steam Deck 的风扇控制项、曲线与报错弹窗，同时完整保留 Steam Deck 真实读取故障提示。感谢 @Qiming-Liu。
- **多掌机诊断包增强**：新增 `steamos-manager` 系统/用户双总线 D-Bus 接口探测（含 `BatteryChargeLimit1`、`FanControl1`、`TdpLimit1`）与 UPower 摘要，扩展系统服务探测（`steamos-manager`、`asusd`、`inputplumber`、`supergfxd`、`legiond`、`ryzenadj`），新增脱敏 `BAT*` 真实设备路径（提取 `PNP0C0A:XX`）、充电阈值补充字段与只读/可写权限矩阵、Intel RAPL 双采样差分 `delta_w`、DRM 驱动与 `gpu_metrics` ABI 兼容标记，以及脱敏 IIO/HID/evdev/`fdinfo` 聚合摘要与隐私键强制剔除。

#### 🔄 调整
- **历史数据库切换至 SQLite WAL 模式以降低磁盘写入与待机功耗**（#4）：将每秒写入的实时历史库从 `DELETE + FULL` 切换为 `WAL + NORMAL`，并加入 WAL/SHM 配额预留、读事务阻塞保护、满配额老库兼容回退，以及清空与迁移时的 sidecar 安全暂存回滚机制。感谢 @Qiming-Liu。
- **单插件无感热更新与 5 源并发检查**：校验通过的更新包改为通过本机回环交由 Decky 原生安装器热重载（不再重启整个 Decky Loader），同时支持 5 源并发检查与全屏页无黑屏原地热切换。

#### 🔨 修复
- **修复更新面板误卡“已有检查或更新任务在后台运行中”**：修正 `check()` / `install()` 在释放操作锁前生成状态快照导致恒返回 `busy: true` 的问题，补齐前端忙态自动轮询与防连点，并完善多风扇与多 `steamdeck_hwmon` 节点歧义诊断。

## 0.6.2 — 2026-12-20

### English

#### 🔨 Fixed
- **In-Plugin Update Ghost Directory & Data Mount Issue**: Moved update staging and rollback backup directories out of `homebrew/plugins/` into the plugin data directory (`runtime_dir`) and removed backups immediately after swap completion, preventing Decky Loader from loading a dot-prefixed `.power-timeline.prev` backup folder as a duplicate plugin and mounting an empty data directory.
- **Automatic Stale Backup Cleanup**: Added startup self-cleanup to remove any leftover `.power-timeline.prev*` or `.power-timeline.staging*` sibling folders left by `v0.6.0` / `v0.6.1` without touching user data or other plugins.

#### 🔄 Changed
- **Structured Release Notes (`Added / Changed / Fixed`)**: Adopted standardized `Added` / `Changed` / `Fixed` sections for release notes and clean plain-text formatting for the in-plugin update dialog.

### 中文

#### 🔨 修复
- **修复插件内自动更新后版本未切换且看似“数据丢失”的问题**：将更新解压暂存与原子替换备份目录移出 `homebrew/plugins/`（改放至插件数据目录并在替换完成后立即清理），避免 Decky Loader 将 `.power-timeline.prev` 隐藏备份目录误识别为同名插件覆盖新版并挂载到空数据目录。
- **启动自动清理残留备份目录**：插件正常启动时自动清理 `v0.6.0` / `v0.6.1` 可能遗留在 `homebrew/plugins/` 下的 `.power-timeline.prev*` / `.power-timeline.staging*` 幽灵目录，不影响用户历史数据与其他插件。

#### 🔄 调整
- **规范化更新日志分组（`Added / Changed / Fixed`）**：Release Note 统一采用 `Added / Changed / Fixed`（对应 `新增 / 调整 / 修复`）分组，并优化插件内更新弹窗的纯文本展示格式。

## 0.6.1 — 2026-12-20

### English

#### 🔄 Changed
- **Single-Asset GitHub Releases**: GitHub Release assets now ship only the installable plugin archive (`power-timeline-<version>.zip`) with a direct download link at the top of the release notes, eliminating confusion from auxiliary metadata and source archives.
- **Dedicated Mirror & LGPL Source Hosting**: Switched the GitHub fallback update manifest and custom proxy target to `raw.githubusercontent.com/.../dist/latest.json` (with mandatory Ed25519 + SHA-256 verification) and archived matching LGPL-2.1 rebuild source zips (`power-timeline-<version>-sources.zip`) on the repository `sources` branch.

### 中文

#### 🔄 调整
- **单资产 GitHub Release 页面**：GitHub Release 附件仅保留唯一可直接安装的插件压缩包（`power-timeline-<version>.zip`），并在正文顶部提供直链下载入口，避免多个文件造成下载混淆。
- **元数据与开源合规源码独立托管**：将 GitHub 兜底更新清单与自定义反代目标切换至 `raw.githubusercontent.com/.../dist/latest.json`（全线路强制校验 Ed25519 签名与 SHA-256），并将 LGPL-2.1 配套源码归档至仓库独立的 `sources` 分支。

## 0.6.0 — 2026-12-20

### English

#### ✨ Added
- **Signed Multi-Source In-Plugin Auto-Updater**: Check for updates, read bilingual release notes, and install upgrades directly from **Settings → Plugin Updates** with multi-mirror failover (jsDelivr Fastly/Gcore, GitHub Pages, and GitHub), optional custom HTTPS GitHub proxy prefix with live URL preview and on-screen keyboard avoidance, RFC 8032 Ed25519 + SHA-256 verification, and anti-rollback SemVer protection.
- **Hardware & Bug Diagnostics with Mobile LAN QR Page**: Export a compact, privacy-sanitized JSON diagnostic report (`~/Downloads/`) or scan a temporary local-network QR code from a phone to download the report and send feedback via email or GitHub Issues. Strictly excludes Steam accounts, serial numbers, UUIDs, MAC addresses, Wi-Fi details, game history, and raw samples.
- **ACPI `power_now` Battery Wattage Fallback**: Added direct `power_now` reading when `current_now` is absent so non-Steam Deck ACPI handhelds (such as MSI Claw A1M and other SteamOS/Bazzite devices) report battery and system wattage accurately.

### 中文

#### ✨ 新增
- **签名多源插件内自动更新**：在 **设置 → 插件更新** 中可直接检查更新、查看双语更新说明并一键安装；内置国内可达多源自动切换（jsDelivr Fastly/Gcore、GitHub Pages、GitHub），支持可选自定义 GitHub 反代前缀（带实时拼接预览与屏幕键盘自动顶起避让），强制校验 Ed25519 签名、SHA-256 与防降级保护。
- **多机型与故障排障诊断导出 + 手机局域网扫码页**：支持导出紧凑脱敏 JSON 诊断包（保存至 `~/Downloads/`），或开启局域网临时二维码供手机扫码下载、一键发邮件/复制邮箱与跳转 GitHub 反馈；严格脱敏，绝不采集 Steam 账号、序列号、UUID、MAC 地址、Wi-Fi 信息、游戏记录或原始采样明细。
- **ACPI `power_now` 电池功率回退支持**：针对未暴露 `current_now` 的 ACPI 掌机（如微星 Claw 一代等第三方 SteamOS/Bazzite 设备）补齐 `power_now` 功率读取，确保电池与整机功耗正常显示。

## 0.5.2 — 2026-12-19

### English

- **Lossless Legacy Database Migration (`inconsistent legacy sample`)**: Enabled exact IEEE-754 float round-tripping (`serde_json/float_roundtrip`) so users upgrading directly from legacy JSON databases (e.g., `v0.2.0`) with fractional Unix timestamps migrate losslessly without false `inconsistent legacy sample` errors, while keeping full pre-migration backups (`timeline.pre-typed-*.sqlite3`) and strict integrity validation.
- **Fast Low-Memory Large-Database Migration**: Streamed legacy sample rows with a single prepared statement and in-memory string/error-set caching so full 256 MiB legacy databases migrate within seconds and low peak RAM without risking backend startup timeouts.

### 中文

- **修复旧版数据库升级报错（`inconsistent legacy sample`）**：为 `serde_json` 启用 `float_roundtrip` 精确 IEEE-754 浮点往返解析，修复从 `v0.2.0` 等旧版 JSON 历史库直接升级时因真实小数时间戳 1-ULP 解析漂移误报 `inconsistent legacy sample` 导致停录的问题；迁移仍保留完整旧库备份（`timeline.pre-typed-*.sqlite3`）与严格完整性校验，确保历史零丢失。
- **大体积旧库流式低内存迁移**：迁移改为逐行流式读取、复用预编译写入语句并缓存字典与错误集，满额 256 MiB 旧库可在数秒内低内存无损完成转换并释放空间，避免启动超时。

## 0.5.1 — 2026-12-19

### English

- **SteamOS 3.9+ & Decky Loader v4.0 Compatibility**: Fixed a crash when opening any full-screen Power Timeline page (Battery Timeline, Hardware X-Ray, Game History, Power & Battery, Controller Test, or Settings) on newer SteamOS releases running Decky Loader v4.0+, while preserving full opaque-background rendering and backward compatibility with earlier SteamOS and Decky Loader v3 releases.
- **Charge-Limit Slider Sound on Decky Loader v4.0**: Restored native UI step and confirm sounds when adjusting the battery charge-limit slider on Decky Loader v4.0+ without affecting earlier versions.

### 中文

- **适配新版 SteamOS 与 Decky Loader v4.0**：修复在升级至新版 SteamOS（如 3.9.8）及 Decky Loader v4.0+ 后打开插件任意全屏页面（电池时间线、硬件透视、游戏历史、电源与电池、手柄测试、设置）时触发报错崩溃的问题，同时完整保留全屏不透明背景渲染与对旧版 SteamOS / Decky v3 的向下兼容。
- **恢复 Decky Loader v4.0 充电上限滑块音效**：修复升级 Decky Loader v4.0+ 后调节充电上限滑块时原生系统导航音效缺失的问题，且不影响旧版本正常使用。

## 0.5.0 — 2026-12-13

### English

- **Dedicated Controller Test Page**: Added a built-in Controller Test view in the full-screen interface to inspect buttons, thumbsticks (deadzone, circularity, and resting drift), analog triggers, trackpads, 3D gyroscope/accelerometer orientation, haptics/rumble, and live polling rate across the built-in Steam Deck controller and connected USB or Bluetooth controllers. Includes a **Scroll Lock** mode with `L1 + R1 + Right Stick` page scrolling and hold-to-unlock combos so test inputs never navigate away accidentally.
- **Bespoke Controller Visuals & Interactive Hardware Tests**: Added tailored silhouettes, animated side triggers, and motor visuals for **Steam Deck**, **PlayStation DualSense & DualShock** (adaptive trigger presets, RGB lightbar, player LEDs, mute button/LED, two-finger touchpad over USB and Bluetooth, battery & firmware readout), **Xbox Series X|S** (Guide LED brightness, Share button, asymmetric motors), **Nintendo Switch Pro & Joy-Con** (single L/R and paired L+R, player LEDs, HOME ring LED, live sticks & motion), **Steam Controller** (Modern 2026 & Classic 2015 layouts with dual trackpads and back paddles), and **generic third-party controllers** whose test modules adapt automatically to each controller's detected hardware capabilities.
- **Brand-Aware External Controllers in QAM**: Updated the Quick Access Menu hardware stage to detect and render wired USB-C controllers directly above the Steam Deck with live OTG power flow, show brand-specific controller illustrations across direct USB-C, Dock, and Bluetooth connections (identifying models by hardware ID even when reported under generic names such as `"Wireless Controller"` or `"Microsoft Controller"`), and jump directly to Controller Test from the controller detail card.
- **Clean State Restoration & Reliable Sessions**: Temporary LED, lightbar, trigger resistance, and vibration tests automatically restore when resetting or leaving the tester without modifying persistent controller settings, and background controller listeners stop cleanly whenever the menu closes.

### 中文

- **独立手柄测试页**：全屏内页新增「手柄测试」模块，支持对 Steam Deck 内置手柄及外接 USB / 蓝牙手柄进行全按键、摇杆（死区、圆度与静置漂移）、线性扳机、触摸板、3D 陀螺仪/加速度姿态、马达震动与实时回报率测试；内置**滚动锁定**模式，支持锁定时使用 `L1 + R1 + 右摇杆` 滚动页面及长按组合键解锁，避免测试按键误触发界面跳转。
- **多品牌专属交互界面与硬件特性测试**：按实物比例绘制按键布局、侧面线性扳机动画与马达震动模型，涵盖 **Steam Deck**、**PlayStation DualSense / DualShock**（自适应扳机预设、RGB 灯带、玩家指示灯、静音键/灯、USB 与蓝牙双指触摸板及电量/固件读数）、**Xbox Series X|S**（西瓜灯亮度调节、Share 键与非对称马达）、**Nintendo Switch Pro 与分体 Joy-Con**（单支 L/R 与自动配对 L+R、玩家灯、HOME 光环灯及摇杆/体感读数）、**Steam Controller**（2026 新款与 2015 经典款双触摸板及背键），以及按实际硬件能力动态组合测试项的**第三方通用手柄**。
- **QAM 外接手柄识别与品牌展示**：快捷菜单硬件舞台现已支持识别直连顶口的 USB-C 有线手柄并联动展示 OTG 供电线缆，在直连 USB-C、扩展坞与蓝牙连接下均按品牌展示对应手柄矢量图（即便设备名仅上报为 `"Wireless Controller"` 或 `"Microsoft Controller"` 也能依据硬件标识准确识别），并支持从手柄详情卡片一键直达「手柄测试」。
- **硬件状态自动还原与会话稳定性**：所有临时灯效、扳机阻力与震动测试在重置或退出页面时自动还原，不会改写手柄的持久化配置；关闭菜单后后台监听干净退出，避免残留占用。

## 0.4.3 — 2026-12-11

### English

- **Multi-Resolution Responsive Layout & Crisp 1:1 Charts**: Adapted all full-page views and charts for both the Steam Deck's built-in display and external high-resolution (including 4K) screens—preventing stretched chart labels, balancing the Power & Battery control cards and slider proportions on large displays, and keeping Battery Timeline split charts sized cleanly on handheld screens without vertical overflow.
- **Full Gamepad Chart Navigation & Unified Focus Styling**: Made all interactive full-page charts (Hardware X-Ray four-sensor temperatures, Game History power trace, and Power & Battery health curve) directly focusable and scrubbable with the D-pad, added padded outer mint focus rings around chart containers so focus borders never crowd text, and unified button focus/hover styling across full pages (including Game History's **Full Detail** button and Hardware X-Ray's **Back to latest** button).
- **Redesigned Session Detail View**: Updated Session Detail to match the rest of the full-page interface with a game-accented header banner, shared hardware power domain toggle, split Battery/Power chart with readable short-session time ticks, right-hand cursor readout card, and structured process-energy and events cards.
- **Faster Hardware X-Ray Switching**: Isolated background game icon archiving from live telemetry queries and tuned long-range temperature refresh intervals, eliminating multi-second stalls when opening Hardware X-Ray right after browsing Game History.
- **Clearer Battery Pack, Power Readout & Session Tabs**: Replaced misleading per-cell labels on the Power & Battery L-shaped pack illustration with whole-pack **Pack remaining** and **Full / Design** figures, color-coded the Game History trace header readout (whole-system, APU, peripheral) to match its legend, displayed `-` instead of `"Unknown"` when a numeric power reading is unavailable, and made Game History's session tab bar scroll smoothly with left/right overflow fade indicators and intact focus rings.
- **DeckyHub Update & Verification Metadata**: Declared the official repository URL (`https://github.com/ZacharyQin/power-timeline`) in the packaged `package.json` so DeckyHub can verify installed copies and offer updates automatically.

### 中文

- **多分辨率自适应与 1:1 清晰图表**：全页布局与所有图表统一适配 Steam Deck 掌机自带屏幕与外接高分辨率（含 4K）显示器，消除大屏下图表文字压扁与列表挤压，均衡 4K 下电源与电池控制卡片及滑轨比例，并保持掌机端电池时间线分栏图高度稳定不溢出。
- **全页图表手柄导航与聚焦样式统一**：打通硬件透视四路温度、游戏历史轨迹与电源与电池健康度曲线的手柄方向键进入与游标浏览；为所有可聚焦图表容器增加带留白的外圈薄荷绿聚焦环，不再贴字；统一全页按钮（含游戏历史「完整详情」与硬件透视「回到最新」）的聚焦态与悬停态风格。
- **会话详情页焕新**：将「会话详情」重构为与其他内页一致的玻璃卡片布局，包含游戏配色横幅、统一的硬件功耗域开关、支持短时段横轴刻度的上下分栏图、右侧游标实时读数卡，以及进程能耗拆解与事件记录双卡。
- **硬件透视切页流畅提速**：将游戏图标后台归档与实时遥测彻底解耦，并优化多日温度曲线轮询频率，消除刚浏览完游戏历史再切入硬件透视时的数秒卡顿。
- **电池整包标注、读数配色与会话栏横滚优化**：将电源与电池 L 型电池包图示中易引起误解的「主/副电芯」标注修正为真实的「整包剩余」与「整包满充 / 设计」；游戏历史轨迹图右上角读数改为与图例对应的整机 / APU / 外围配色；数值栏位无数据时统一显示 `-` 而非「未知」；游戏历史右侧会话切换栏支持丝滑横滚、自动入镜与左右渐隐箭头提示，且不再裁切上下聚焦框。
- **支持 DeckyHub 校验与更新检测**：在发行包内的 `package.json` 中补充官方仓库地址（`https://github.com/ZacharyQin/power-timeline`），以便 DeckyHub 识别已安装版本并自动推送后续更新。

## 0.4.2 — 2026-12-10

### English

- **Gentler Trackpad Haptics & Reliable Toggle Recovery**: Lowered QAM trackpad step haptic intensity for subtler feedback, and fixed an issue where turning trackpad haptics off and back on could leave the QAM hardware stage unresponsive to controller input.
- **Accurate Power Flow Directions**: Fixed animated flow directions across the QAM USB-C cable, dual-port dock, Power Flow chart, and Hardware X-Ray energy veins so charger inflow, battery assist, pass-through bypass, and OTG reverse discharge match physical energy flow.
- **Optional Right-Stick Page Scroll**: Added a **Right-Stick Page Scroll** switch in Settings (enabled by default) so you can disable right-stick page scrolling when preferred.
- **Split Battery & Power Timeline Charts**: Rebuilt the full-page Battery Timeline into two separated dark-well charts (Battery % and Whole-System Power W) matching the unified full-page style, shaded external-power spans cleanly, matched the APU curve color to its legend, and hid the redundant "Selected sample status" button when inspecting external-power samples.
- **Controller Focus Navigation & Layout Polish**: Fixed 2D D-pad navigation in Settings (including the 6-language grid) and multi-column full-page grids, unified rounded mint focus rings and dark focus backgrounds across all tab and range bars, removed the stray bottom gray fade band in Game History, and prevented touchscreen taps on navigation and compact buttons from shifting button height.

### 中文

- **更柔和的触摸板震动与开关恢复修复**：调低 QAM 触摸板步进触感强度，并修复关闭再开启触摸板触觉反馈后，QAM 硬件透视模型可能停止响应手柄输入的问题。
- **能量流向全面校准**：修正 QAM 单口 USB-C 线缆、双口扩展坞、功率分流图与硬件透视能量流线的动画方向，使充电输入、电池辅助供电、旁路直通及 OTG 反向供电均与真实物理流向一致。
- **设置页新增右手柄滚动开关**：在设置页新增「右手柄滚动页面」开关（默认开启），可按需关闭右手柄翻页滚动。
- **电池时间线上下分图改版**：将内页「电池时间线」升级为上下分离的两张暗槽图卡（上方电量 %、下方整机功率 W），与其余内页图表视觉统一；清晰标示外接供电区间、统一 APU 曲线与图例配色，并在外接供电样本下隐藏多余的「所选样本状态」提示。
- **手柄焦点导航与细节打磨**：修复设置页 6 语言网格及多列页面的二维十字键焦点逻辑；统一所有页签与范围切换栏的圆角外框焦点及深色聚焦底色；消除游戏历史列表底部异常灰边，并修复触摸点击左侧导航及紧凑按钮时按钮高度跳变的问题。

## 0.4.1 — 2026-12-08

### English

- **Much Faster Battery Page Opening**: Opening the full-page Battery Timeline (`1d` / `3d` / `7d`) and Power & Battery views now responds within a fraction of a second even with large stored history, eliminating multi-second stalls and avoiding pauses on Power & Battery while history loads.
- **Smoother Range Switching**: Switching between `1d`, `3d`, and `7d` in Battery Timeline keeps the current chart visible while updated data loads instead of flashing blank, and reduces background refresh frequency on multi-day views.
- **Cleaner Battery Metadata**: Displays `—` instead of raw `"Unknown"` on Power & Battery when battery manufacturer or cell technology is not reported by the system.
- **Trackpad Anti-Jitter & Optional Haptic Feedback**: Stabilized the QAM trackpad indicator so resting a finger no longer oscillates across step boundaries, and added optional per-pad haptic feedback (light tick on touch, crisp click per step) with a quick icon toggle in QAM and a synchronized switch in Settings.

### 中文

- **电池页面打开速度大幅提升**：即使已累积较长时间的历史数据，打开内页「电池时间线」（`1天` / `3天` / `7天`）与「电源与电池」也只需百毫秒级别，不再出现数秒卡顿或因历史读取连带拖慢电源页的情况。
- **时间范围切换更平滑**：在「电池时间线」切换 `1天`、`3天`、`7天` 时会保留当前图表直至新数据就绪，不再白屏闪烁，并降低多日视图的后台刷新频率。
- **电池信息显示清理**：系统未上报电池厂商或电芯类型时，「电源与电池」页改为显示 `—`，不再展示原始的 `Unknown` 字样。
- **触摸板防抖与可选触觉反馈**：为 QAM 触摸板加入迟滞防抖，手指静止停放不再在步进边界来回跳动；同时新增左右触摸板独立的触觉反馈（轻触微震、步进清晰反馈），支持在 QAM 底部图标与设置页开关间实时同步切换。

## 0.4.0 — 2026-12-07

### English

- **Interactive Hardware Digital Twin in Quick Access Menu**: Replaced the legacy stacked QAM cards with a live Steam Deck cutaway stage featuring real-time thermal visualization, animated fan speed, and interactive zones for APU, system memory (active/VRAM/zram), battery, cooling fan, Wi-Fi, NVMe SSD, microSD, USB-C/charger/dock/external display, Bluetooth peripherals, and onboard controls. Selecting any zone opens an in-place detail sheet without leaving QAM.
- **Inline Charge Limit, 24h Sparkline & Compact Language Tray in QAM**: Adjust Steam's charge limit directly on an inline slider rail, view the 24-hour battery curve with Y-axis ticks, and switch among 6 languages from a compact single-flag button on the bottom-left that expands rightward over the navigation strip.
- **Redesigned 5-Page Full-Screen Interface**: Rebuilt the full-page UI in a compact OLED glass layout sized for Steam Deck's `1280×800` screen with consistent gamepad focus (`Left Menu ↔ Right Content`, `B` returns to QAM):
  - **Battery Timeline**: Slim glass timeline with range selectors, custom glass event picker, and game activity legend.
  - **Hardware X-Ray**: Unified real-time hardware cutaway, APU power rails and four-core telemetry, USB-C power split, fan control (System automatic / Maximum speed), and four-sensor temperature history (chip, battery, Wi-Fi, SSD) over 1h / 1d / 3d / 7d.
  - **Game History**: Scalable compact game library with instant switching even on full 256 MiB databases, unified whole-device battery power and full-charge runtime estimates, a combined Whole-System / APU / Peripheral power chart, and a restyled Session Detail view.
  - **Power & Battery**: Battery capacity and daily health history alongside aligned Steam Charge Limit and Sailing Mode controls.
  - **Settings**: Visual storage breakdown with per-category cleanup (power & game history, battery health, icon cache, migration backups, settings), language and °C/°F unit controls, offline Open-Source Licenses viewer, and an integrated **How the numbers work** guide.
- **Native Rust Backend & Smaller Install Package**: Replaced the Python runtime core with a compact native Rust backend (`power-timeline-core`) linked against SteamOS's system SQLite library, significantly reducing package size (~1.24 MiB) and accelerating history queries while adding passive hardware topology, Bluetooth battery/codec, and controller input telemetry.
- **Reliability & Upgrade Preservation**: Improved unload/shutdown lifecycle safety, fan manual-target protection, live reading freshness, and storage clear receipt handling. Existing `v0.3.x` SQLite power history, daily battery health records, cached icons, and settings are preserved automatically on upgrade (with automatic schema migration and backup).

### 中文

- **快捷菜单（QAM）交互式硬件数字孪生**：以实时 Steam Deck 透视舞台取代旧版堆叠卡片，内置实时热场、风扇转速动画与分区交互探针，可原地查看 APU、系统内存（应用/显存/zram）、电池、散热风扇、Wi-Fi、NVMe 固态、microSD、USB-C/充电器/扩展坞/外接显示、蓝牙外设与机身按键遥测，选中即可展开详情卡片。
- **QAM 原地充电限制、24 小时曲线与单国旗语言栏**：支持直接在滑轨上调节 Steam 充电限制，查看带纵轴刻度的最近 24 小时电量曲线，并在底部最左侧通过单国旗按钮向右展开可滚动的多语言选择栏。
- **全新 5 页 OLED 玻璃风格完整界面**：按 Steam Deck `1280×800` 屏幕尺寸重做全页布局并打通手柄焦点闭环（左侧菜单与右侧详情 `A/B` 往返，退出自动回到 QAM）：
  - **电池时间线**：全新玻璃时间线、事件选择器与游戏活动图例。
  - **硬件透视**：整合实时透视图、APU 三轨与四核遥测、USB-C 功率分流、风扇控制（系统自动 / 最大转速），以及芯片、电池、Wi-Fi、SSD 四路温度历史曲线（1 小时 / 1 天 / 3 天 / 7 天）。
  - **游戏历史**：紧凑可滚动的游戏列表与 O(1) 缓存加速（256 MiB 满库也能毫秒级切换），统一以整机电池放电口径计算满电续航与有效均耗，单图同屏展示整机、APU 与外围设备功耗，并统一会话详情页排版。
  - **电源与电池**：电池容量与每日健康度历史曲线，充电限制与航行模式统一为一致的滑轨交互。
  - **设置**：可视化存储明细与按类清理（功率与游戏历史、电池健康度、图标缓存、迁移备份、设置）、语言与 °C/°F 切换、离线开源许可浏览器，以及内置的**统计说明**页。
- **原生 Rust 后端与更小安装包**：使用原生 Rust 核心（`power-timeline-core`）并链接 SteamOS 系统 SQLite，安装包体积大幅缩小（约 1.24 MiB），历史查询速度显著提升，同时新增无锁硬件拓扑、蓝牙外设电量/编码与被动 hidraw 监控。
- **稳定性与无缝升级**：修复卸载等待、风扇手动目标保护、实时读数保鲜与存储清理回执竞态等问题；从 `v0.3.x` 升级自动保留既有功率历史、电池健康度、游戏图标缓存与设置，并平滑完成数据库结构迁移与备份。

## 0.3.13 — 2026-10-28

### English

- Include daily battery-health history and account-scoped persistent game icons from the preceding development build. Health observations remain independent of rolling timeline retention; saved icons can be reused after their original artwork disappears.
- Archive native icons served from Steam's current `community_assets/images/apps` path as well as its older public-image path. Keep the fixed Steam download origin, exact AppID/image-hash checks and account-scoped stored bytes. Fixes visible game icons not being saved for later reuse.
- Keep the battery-health plot at a fixed 132-pixel height, with coordinates sized to its actual width and fewer date labels in narrow layouts. Prevent large displays from enlarging the chart and its text while preserving real history, range selection and scrubbing.
- Share explicit runtime/source manifests and archive exclusions between local and CI packaging. Exclude authoring GLB/projection files, caches and debug output; preserve runtime images, notices and matching Decky API rebuild sources. Validate source freshness and publish only the exact generated runtime/source ZIP pair.
- Replace the three hardware PNG layers with lossless WebP, preserving visible pixels and transparency. Keep only executable code, WebP assets, Loader metadata and essential offline notices in the install ZIP; provide matching sources separately with a version-specific download link. Disable release source maps and exclude documentation, old PNGs and duplicate license files from the runtime package.

### 中文

- 本版本一并交付此前开发版的每日电池健康度历史与按账户隔离的游戏图标持久缓存。健康度独立于功率历史滚动保留，原图来源失效后可回退已存图标。
- 补齐 Steam 当前 `community_assets/images/apps` 原生图标路径，同时保留旧公共图片路径支持。下载仍限定固定 Steam 来源、精确 AppID／图片哈希与账户隔离，修复图标已显示却未保存、无法在来源消失后复用的问题。
- 健康度图表固定为 132 像素高，按实际宽度绘制坐标，窄布局减少日期刻度，避免大屏把图表与文字一起放大；保留真实历史、范围选择和游标操作。
- 本地与 CI 共用明确的运行包／源码包清单和排除规则，去除设计 GLB／投影文件、缓存和调试产物；保留运行图片、许可声明与匹配的 Decky API 重建源码。打包前校验源码归档是否最新，构建产物只上传本次生成的安装／源码 ZIP 对。
- 三张硬件 PNG 图层改为无损 WebP，保留可见像素与透明度。安装 ZIP 仅保留运行代码、WebP、Loader 元数据与必要离线许可内容；匹配源码单独交付并提供对应版本下载入口。关闭发布 source map，排除运行包中的文档、旧 PNG 和重复许可文件。

## 0.3.12 — 2026-10-28

### English

- Add a daily battery-health curve to Power and battery, with 30-day, 90-day, one-year and all-history views. Keep the last valid full-charge/design capacity ratio per device-local calendar day in `battery-health.sqlite3`, independently of open pages and rolling power-history retention. Preserve above-100% readings and leave unobserved days disconnected. Health-history failures do not stop power recording.
- Persist successfully displayed custom and native game icons by Steam account and AppID in `game-icons.sqlite3`. Continue trying current custom and native artwork first, then use the saved image before the gamepad placeholder when the originals disappear. Cached bytes survive frontend reloads and backend restarts without relying on the old file path or URL.
- Bound icon reads and archived images, restrict native downloads to fixed public Steam icon identities, verify saved image integrity, and keep the previous image if archiving fails. Preserve recorded game/session identities and energy statistics.

### 中文

- 电源与电池内页增加电池健康度曲线，支持 30 天、90 天、1 年和全部历史。在 `battery-health.sqlite3` 按设备本地日历日保留当天最后一次有效满充／设计容量比；页面关闭后仍记录，功率历史滚动淘汰不删除健康度历史。保留超过 100% 的读数，缺失日期断线；健康度记录失败不停止功率录制。
- 将成功显示的自定义及原生游戏图标按 Steam 账户和 AppID 持久保存至 `game-icons.sqlite3`。优先尝试当前自定义图与原生图，原来源失效时使用已保存图片，最后才显示手柄占位。缓存保存图片本身，跨前端重载和后端重启保留，不依赖旧文件路径或 URL。
- 限制图标读取与存储体积，原生图下载仅接受固定的 Steam 公共图标身份，校验缓存完整性，保存失败时保留原有图片。不改历史游戏／会话身份和能量统计。

## 0.3.11 — 2026-10-27

### English

- Use Steam's current library display names for Steam and non-Steam games across QAM, history, session details, timeline labels, legends and tooltips. Keep recorded names when library metadata is unavailable; never reinterpret a user-chosen title as a generated placeholder.
- Share one icon renderer across those views. Respect the icon currently selected in Steam shortcut properties before stale grid files; for Steam games prefer the current account's latest custom artwork before the store icon. Use a gamepad only when no image is available. Decode shortcut SteamGameIds exactly for presentation without changing stored game IDs or merging histories.
- Read saved ICO and shortcut image files when Steam cannot serve them. Scope lookups to the active account, reject non-images and special files, bound image reads, and keep filesystem work off the recorder's event loop. Refresh visible metadata and omit unchanged image payloads.
- Preserve recording, session identity, energy totals, coverage, database schema and hardware settings. This development build does not authorize a commit, push, tag or public release.

### 中文

- QAM、游戏历史、会话详情、时间线标签、图例和提示统一使用 Steam 当前资料库显示名，Steam 与非 Steam 游戏同样处理。资料不可用时保留已记录名称，不把用户自选的标题误当作生成占位名。
- 上述入口共用图标组件：非 Steam 游戏优先使用 Steam 快捷方式属性中当前选定的图标，避免旧 grid 图片反压新选择；Steam 游戏优先使用当前账户最新的自定义图片，再回退商店图标。无可用图片时才显示手柄占位。完整快捷方式 SteamGameId 精确转换仅供展示查询，不修改历史游戏 ID，也不合并历史。
- 补齐 Steam 无法直接提供的 ICO 和快捷方式图片读取；限定当前账户，拒绝非图片和特殊文件，限制单图读取体积，文件工作移至录制事件循环之外。可见资料持续刷新，图片未变时不重复传输内容。
- 保留录制、会话身份、能量、覆盖时长、数据库 schema 和硬件设置；本开发版本不代表获准 commit、push、打 tag 或公开发布。

## 0.3.10 — 2026-10-27

### English

- Read saved names for user-added non-Steam games from Steam's binary `shortcuts.vdf`. Resolve both the unsigned shortcut AppID and its full SteamGameId as exact strings, preserving the recorded identity rather than merging histories or guessing a title from an executable.
- Locate the player's Steam directory through `DECKY_USER_HOME`, not the root backend's `HOME`. Refresh changed shortcut catalogs while the frontend is closed and backfill names for already-recorded games, including games first observed after backend startup.
- Keep the last complete catalog during a partial rewrite; do not choose arbitrarily between conflicting account names. Removing a shortcut does not erase a name already stored in history. Metadata alone never creates a running game or session.
- Preserve sample/session identities, observations, Wh and coverage. No database schema, chart layout or frontend naming workaround is added.

### 中文

- 从 Steam 二进制 `shortcuts.vdf` 读取用户添加的非 Steam 游戏名称；用精确字符串同时匹配无符号快捷方式 AppID 与完整 SteamGameId，保留原记录身份，不合并历史，也不凭可执行文件猜游戏名。
- 通过 `DECKY_USER_HOME` 查找玩家的 Steam 目录，不再误用 root 后台的 `HOME`。前端关闭时仍检查快捷方式目录变化，为已有记录回填名称，也覆盖后台启动后才首次记录的游戏。
- Steam 部分重写配置时保留上一份完整名称目录；不同账户的名称冲突不任意选取。删除快捷方式不会清除历史中已保存的有效名称；只有名称元数据不会产生运行游戏或会话。
- 保留样本／会话身份、观测记录、Wh 与覆盖时长，不改数据库 schema、图表布局，也不增加前端猜名分支。

## 0.3.9 — 2026-10-27

### English

- Enforce `max_points` for both bucketed timelines and unbucketed/session-detail queries. Keep real first/last samples and retain boundaries and per-segment extrema when they fit; if the required set exceeds the budget, select across the whole range and conservatively separate samples across omitted segment, NULL or explicit-break boundaries. Never truncate the range or create synthetic samples.
- Decode only the selected plot samples after scanning typed columns. Filter integration rows with `system_start_w IS NOT NULL` and select only the columns used by clipping; retain zero power, the original interpolation and accumulation order. Events, energy and covered time are independent of the plot cap.
- Keep sampling, schema, read-only snapshot isolation, history-worker locking, frontend caching and event SQL unchanged. Include the regression tests in the matching-source archive.
- Local package only: this build does not install or replace the Steam Deck package, or authorize a commit, push, tag or public release.

### 中文

- 分桶时间线与未分桶／会话详情查询均严格执行 `max_points`。保留真实首尾，预算足够时保留边界与分段极值；必要点集超过上限时，覆盖整个范围选点，并在被省略的分段、NULL 或明确断点处保守断线。不截断时间范围，不生成虚构样本。
- 扫描类型化列后，仅解码最终选中的曲线样本。积分查询先筛选 `system_start_w IS NOT NULL`，只取裁剪所需列；保留零功率、原有插值与累加顺序。事件、能量与覆盖时长独立于曲线点数上限。
- 采样、schema、只读快照隔离、历史 worker 锁、前端缓存和事件 SQL 不变。对应源码包一并包含回归测试。
- 仅生成本地安装包：本次不安装或覆盖 Steam Deck 上的包，也不代表获准 commit、push、打 tag 或公开发布。

## 0.3.8 — 2026-10-26

### English

- Add **Settings → Open-source licenses**, with native component lists, details and an offline full-text reader. Preserve the current reading level and focus across page visits; Back returns one level at a time. Localize the interface in all six languages without translating the license originals.
- Center license-row chevrons against the complete title-and-description row, including settings and document entries, without changing text layout or navigation.
- Render QAM and full-page timeline coordinates immediately from the selected time window, then update the same chart with recorded data. Keep query errors and retries, but do not invent samples, energy or coverage while history is pending. History caching and backend algorithms are unchanged.
- Generate notices from code actually included in the bundle. Distinguish bundled Decky API and React Icons, Font Awesome SVG and Feather artwork, host/system-provided interfaces, and the Valve-CAD-derived hardware illustration. Do not present build-only dependencies as runtime code or assert host runtime versions.
- Distribute original notices, LGPL-2.1 and CC-BY-4.0 texts, separate Valve artwork terms, and matching application/Decky API source with rebuild instructions in `dist/license-sources.zip`. The software BSD license does not relicense third-party code or the non-commercial/share-alike artwork. License reading is independent of recording and network availability.
- This development build is not approval to tag, push or publish a release.

### 中文

- 增加“设置 → 开源许可”，提供原生组件列表、详情和离线全文阅读；保留阅读层级与焦点，返回逐级退回。界面覆盖六种语言，许可原文不翻译替代。
- 许可条目右侧箭头相对“标题＋说明”的整行垂直居中，设置入口与文档条目同步生效，不改变文字布局和导航。
- QAM 与内页时间线先按当前时间范围立即绘制空坐标，历史数据返回后原位更新曲线；保留查询错误与重试，不虚构样本、能量或覆盖时长。本次不改历史缓存和后台算法。
- 根据实际进入 bundle 的代码生成声明；区分随包 Decky API、React Icons、Font Awesome SVG 与 Feather 图形、宿主／系统接口及基于 Valve CAD 改编的硬件示意素材，不把纯构建依赖列为运行代码，也不冒认宿主实际版本。
- 随包保留原始声明、LGPL-2.1 与 CC-BY-4.0 全文、独立的 Valve 素材条款，以及 `dist/license-sources.zip` 内对应的应用／Decky API 源码和重建说明。软件 BSD 许可不改变第三方代码及非商业／相同方式共享素材的许可。许可阅读不依赖录制状态与网络。
- 此开发版本不代表已获准打 tag、push 或公开发布。

## 0.3.7 — 2026-10-25

### English

- Replace the shared README hero image with language-matched, on-device QAM screenshots for all six languages, using consistent framing and localized captions.
- Add a fan-icon heading with only two native tabs, **System automatic** and **Maximum speed**. Omit L1/R1 hints, the dropdown, the extra RPM row and explanation text. Left/right only moves native focus; **A** confirms a mode change. Show the complete matching chart only when the backend has confirmed automatic mode, and hide it in maximum mode; moving focus does not change chart visibility. Report errors through native notifications, preserve the component ID and saved position, and update all six UI languages and READMEs.
- Maximum mode requests 7300 RPM and continues with QAM closed. An independent transient systemd worker, backend lease and ExecStopPost handle abnormal exits: first write 0 to return control to the EC, then restore the original OS service state. A logind delay inhibitor requests restoration before sleep, and maximum mode is not replayed after restart. Do not change the official curve or permanently enable or disable the service.
- Wait for the official service's stop job and ExecStopPost before taking control. Refuse takeover when a manual target, download mode, service transition or hardware fault is present. Relinquish control when an external target or service takeover is detected, without overwriting the new controller. Report restoration failures explicitly and distinguish degraded recovery that has already returned control to the EC.
- All 102 backend tests, including 16 fan-boundary tests, five frontend regression tests, type checking and the build pass. On-device keyboard checks cover focus-only navigation, confirmation, chart visibility following the backend mode, and complete tab labels in the narrow QAM panel for all six languages. With QAM closed, the target remained 7300 RPM and the measured speed was 7352 RPM with no fault; confirming automatic restored automatic control. The earlier real 9/KILL check that restored the official automatic service remains valid. Controlled sleep/reboot and physical controller/touchscreen acceptance are still pending.

### 中文

- 六种语言的 README 头图由共用图片改为各自语言的实机 QAM 截图，统一取景并同步图片说明。
- QAM 风扇组件增加带风扇图标的标题，下方仅保留“系统自动／最大转速”两个原生 Tab，不显示 L1/R1 提示、下拉框、转速读数与解释文字；左右只移动原生焦点，A 确认后才切档。完整匹配图仅在后台已确认的系统自动档显示，最大档隐藏，焦点移动不影响显隐；异常通过原生通知提示，保留原组件 ID、排序位置，六语界面与 README 同步说明。
- 最大档请求 7300 RPM，关闭 QAM 后继续。独立 systemd 临时工作进程、后台租约和 ExecStopPost 处理异常退出，先写 0 归还 EC，再按原状态恢复官方 OS 服务；logind 延迟锁用于休眠前恢复，重启不重放最大档。不修改官方曲线或永久启用／禁用服务。
- 接管前等待官方服务停止作业与 ExecStopPost 完成；已有手动目标、下载模式、服务切换或硬件故障时拒绝接管。检测到外部目标／服务接管时退出自身控制，不覆盖新控制器；恢复失败明确报告并区分已归还 EC 的降级状态。
- 102 项后端（含 16 项风扇边界测试）、5 项前端回归、类型检查与构建通过。实机键盘已验证左右只聚焦、确认切档、图表随后台档位显隐，六语 Tab 在 QAM 窄栏内完整显示；关闭 QAM 后保持 7300 目标，实读 7352 RPM、故障为零，再确认恢复自动。此前独立服务真实 9/KILL 后恢复官方自动服务的验证仍有效；受控休眠、整机重启及实体手柄／触屏验收仍未完成。

## 0.3.6 — 2026-10-25

- QAM 各组件的上下间距统一为 8px，由布局容器集中控制；移除电池信息、游戏、外壳温度、风扇曲线和语言栏等组件叠加的外部 margin 与原生字段上下 padding，阻止子元素 margin 穿透组件边界。
- 普通和排序状态使用相同组件间距；普通状态的空组件不占位，排序状态仍保留隐藏项。限额条保持 24px 高度、原有透明热区及开关到滑条的内部间距，不改图表内容、组件排序、采样或充电逻辑。
- 根目录仅保留英文 README.md，其余五种语言的 README 移入 docs/readme/；同步更新语言切换、更新记录、截图路径及发行包文件清单。

## 0.3.5 — 2026-10-25

- QAM 电池限额条高度由 36px 降为 24px，下方与最近 24 小时区块的间距由 22px 缩至 6px；保留向上下各扩展 4px 的透明触控范围及原有充电限额交互。
- QAM 分流图使用现有浅色语义前景，图标和标签不再叠加灰色淡化；标签由 8.5px 增至 10px 并加粗。提高输入、APU、外设及电池色带的不透明度，内页分流图与数据口径保持不变。

## 0.3.4 — 2026-10-25

- 电源与电池内页先显示电量信息，再显示航行模式；QAM 的限额条移到充电限制开关下方，原有交互和组件排序保留。
- 航行模式改为设置差异值 Delta（百分点），充电下限由 Steam 上限减去 Delta 自动计算，不再独立设置下限。旧设置按原区间换算，保留等待／充电状态、Steam 设置优先及恢复机制；原有下限至少 20% 的边界不变。
- 86 项后端回归与类型检查通过，覆盖 Delta 随 Steam 上限变化、重启保留、旧设置迁移、无效输入不释放现有控制及完整滞回。完整真实充电循环、休眠和重启验收仍未完成。

## 0.3.3 — 2026-10-24

- 活动库继续限制为 256 MiB，改为满额后滚动淘汰最旧记录并继续录制，不再因正常容量耗尽而停录。复用空闲页，不在采样循环中执行 VACUUM。
- 淘汰与新写入共用事务；失败一起回滚。同步移除过期积分、游戏分摊、会话及无引用字典项，保留最新采样端点。会话保存采样 ID 边界，时钟回拨也按入库先后淘汰；旧版会话边界自动升级。
- 跨保留边界的会话标记为部分记录，起点、电量及能量统计只覆盖保留区间；充电结束缓存随历史淘汰同步重建。六语界面与文档同步说明。
- 83 项后端回归通过；实机隔离副本填满 268,435,456 字节后完成滚动并追加 20 条真实传感器采样，文件大小仍为 256 MiB，完整性及外键检查通过。正式库未用于填满测试。原迁移备份不自动删除，备份与事务日志另占磁盘空间。

## 0.3.2 — 2026-10-24

- 历史采样改用 SQLite 原生数值列和字符串字典；错误集合、会话原因使用关联表，不再逐行保存 JSON 载荷。保留秒级采样、双精度、未知值、三种时钟、分段及原有积分区间和索引。
- 首次启动自动迁移旧库：在旁路新库完成转换和完整性检查，保留完整 `timeline.pre-typed-*.sqlite3` 备份后原子切换；失败保留旧库，成功后可继续录制。原有 256 MiB 活动库上限和满额停录策略不变，回滚备份额外占用磁盘。
- 历史曲线、休眠端点、游戏分摊与充电记录恢复直接读取结构化 SQLite 数据，对外 API 不变；回退旧插件需要同时恢复旧数据库。
- 实机迁移验收：569,537 条旧采样、566,960 个积分区间、3,805 条游戏分摊及 15 场会话逐项一致，完整性与外键检查通过；活动库由 256 MiB 降至约 110 MiB。真实历史／会话 RPC 与原版在相同数据输入下完全一致，录制恢复后首批 192 条采样最大间隔 1.003 秒，未跨停录空档生成积分。

## 0.3.1 — 2026-10-24

- 按用户要求移除 QAM 的航行模式开关，仅保留电源与电池内页的原生控制；后台控制与 QAM 原有 Steam 充电限额不变。

## 0.3.0 — 2026-10-24

- QAM 与电源与电池内页增加共享的航行模式开关，默认关闭；内页提供下限调节，上限使用 Steam 原生限额。
- 独立后台保存等待／充电阶段，处理区间内启用、重接电和上下限切换，不主动放电；页面关闭不停止控制。
- 增加原生设置租约、单控制器锁、独立进程恢复守护和硬件响应超时。关闭或卸载恢复接管前限额，原生设置变化和外部抢写优先；唤醒后等待新原生设置再接管。
- 实机已验证内页开启、QAM 共享状态、关闭页面与 QAM 后继续运行，以及单插件重载：100 ms 采样读到硬件限额 70%→80%→70%；再从 QAM 关闭模式，限额恢复 80%，Steam 原生设置始终保持开启、80%。初次等待态为 SOC 80%、外接供电且未充电，后续离电时为 78%。真实下限触发、回升充电、上限停充及等待／充电两状态的睡眠与整机重启验收仍未完成，不将本地测试或插件重载当作这些项目通过。

## 0.2.1 — 2026-10-22

- QAM 增加 Steam Deck 正面外壳。零件温度用引线标出，风扇转速标在出风口。
- QAM 增加风扇曲线。功耗轴、温度轴和拖动读数按已确认的曲线保留。
- 充电限额从开关改成可调刻度。A 进入和确认，未确认时 Y 还原，确认后 Y 回到 80%。
- QAM 里的功率流大约 3 秒才换一次读数，避免数字跟着采样跳。
- 温度只读有名字的 hwmon。没有标签的传感器不计入。
- 完整页使用固定导航、固定页头和独立正文滚动区；修正 Steam 原生按钮最小宽度覆盖导致的导航越界，恢复主栏留白。
- 时间线与会话详情按分区工作台重排：双曲线保留完整刻度与游标，摘要独立放置；会话进程估算移到图表下方，CPU/GPU 分项继续保留。
- 时间范围工具栏使用原生横向焦点容器，修正正文改为独立滚动区后左右方向无法切换范围按钮的问题。
- QAM 的 10 个展示块支持原地排序，取消独立排序弹窗：A 抬起/放下，上下选择或移动，B 撤销本次移动或取消草稿，X 保存退出，Y 恢复默认。抬起块突出显示、其余淡化，焦点及滚动跟随；排序时隔离组件原有操作，保留触摸/鼠标块内移动按钮与隐藏组件的位置。顺序继续保存在本机，兼容既有配置。
- 修复 QAM 上下导航卡顿：历史图不再随每秒快照重绘，复用日期格式器与缺口说明；合并断开的曲线子路径、移除缺口的冗余 SVG 分组，保留断线、睡眠区间、逐项提示与手柄交互。
- 历史查询在串行工作线程中读取独立的只读内存快照，避免长查询堵住采样循环或锁住写入；请求取消后，后台查询仍持有串行锁直至资源释放，卸载先排空查询。保留原有 DELETE 日志、磁盘上限和原始历史。
- 时间线事件先筛选缺口与供电切换，再解析详情，减少重复 JSON 解码；覆盖范围、能量积分、时钟跳变与睡眠边界保持不变。

## 0.2.0 — 2026-10-18

- 电池信息增加容量、循环次数，以及会保留下来的充电计时。排版改紧凑。
- 增加实时功率流页面。QAM 里放一张缩小的功率流图。
- 时间线可以看最近 1、3、7 天。选中某个采样后，标签留在页面上，不整页重载。
- 界面可以在简体中文、英语、葡萄牙语、西班牙语、日语、韩语之间切换。
- 安装包改从 GitHub Releases 下载。

## 0.1.0 — 2026-10-17

- 后台记录电量、整机功率，以及每个游戏的用电。关掉页面，记录不停。
- QAM 里看当前状态和最近 24 小时。
- 可以看时间线、游戏记录和单次会话。
- 卸载不删除 `~/homebrew/data/power-timeline/` 里的历史。
