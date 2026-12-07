<h1 align="center">Power Timeline</h1>

> “我的 Steam Deck 电池是不是衰减了？现在充满还能存多少电？”
>
> “电量都用到哪儿去了？放着掉了多少，玩游戏又用了多少？”

Power Timeline 是 Steam Deck 上的 Decky 插件。它让你对照电池的满充容量与设计容量，也把电量变化、游戏运行和休眠时段放在同一条时间线上。看看电池现在还能装多少电，再回头看看，这些电是什么时候用掉的。关掉页面以后，记录仍会继续。

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#what">能看到什么</a> · <a href="#install">安装</a> · <a href="#try-it">第一次使用</a> · <a href="#limits">请注意</a> · <a href="#language">语言</a> · <a href="../../CHANGELOG.md">更新记录</a>
</p>
<p align="center">
  <img src="../qam-menu-zh-CN.jpg" alt="快捷访问菜单里的 Power Timeline：电量、功率流小图、Steam 充电限制和最近 24 小时" width="640">
</p>

快捷访问菜单预览（图示为 0.3.x 旧版；0.4.0 已升级为交互式硬件数字孪生舞台、原地充电限制滑轨与紧凑单国旗语言栏）。

<h2 id="what">能看到什么</h2>

**快捷菜单（QAM）交互式硬件数字孪生**

在快捷菜单中打开 **Power Timeline**，顶部即展示实时 Steam Deck 透视舞台，支持热场可视化与风扇动画。选中任意硬件分区——APU、系统内存（应用 / 显存 / zram）、电池、散热风扇、Wi-Fi、NVMe 固态、microSD、USB-C / 充电器 / 扩展坞 / 外接显示、蓝牙外设及机身按键——即可原地展开详情卡片，无需离开 QAM。

舞台下方集成实时电池摘要、可原地开关与调节的 **Steam 充电限制**滑轨、**最近 24 小时电量曲线**，以及底部导航栏（**单国旗语言切换**、**电池时间线**、**游戏历史**、**设置**）。

**适配 Steam Deck（`1280×800`）的全新 5 页完整界面**

- **电池时间线**：回看最近 1、3、7 天的电量与整机功率曲线，叠加游戏活动、供电切换与休眠区间，并提供玻璃风格事件选择器。
- **硬件透视**：整合实时透视图、APU 三轨与四核遥测、USB-C 功率分流、风扇控制（**系统自动** / **最大转速**），以及芯片、电池、Wi-Fi、SSD 四路温度历史曲线（1 小时 / 1 天 / 3 天 / 7 天）。
- **游戏历史**：紧凑可滚动的游戏能效库，支持按满电续航推算、有效均耗、累计能耗与最近游玩排序；统一以整机电池实测放电计算核心指标，并在详情图中同屏展示 **整机**、**APU** 与 **外围设备** 功耗。
- **电源与电池**：对比当前满充容量、设计容量与每日**电池健康度历史**（独立存于 `battery-health.sqlite3`），下方集成统一风格的充电限制与**航行模式**（滞回上下限区间充电，默认关闭，不主动放电）。
- **设置**：按类别查看存储明细并按需清理（功率与游戏历史、电池健康度、图标缓存、迁移备份、设置），切换界面语言与 °C/°F 单位，离线阅读**开源许可**，以及内置的**统计说明**页。

**风扇控制与航行模式安全边界**

**最大风扇转速**（请求 7300 RPM）与**航行模式**均由原生 Rust 后端独立运行，关闭页面后继续生效；关闭模式或卸载插件时自动恢复原有系统/EC 自动策略或硬件充电限额，Steam 原生设置变更或外部控制始终优先。

<h2 id="install">安装</h2>

### 先安装 Decky

还没有 Decky 的话，先按官方说明安装 [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation)。同一份说明也在 [wiki](https://wiki.deckbrew.xyz/en/user-guide/install)。

### 下载安装包

打开 [最新 Release](https://github.com/ZacharyQin/power-timeline/releases/latest)。下载 `power-timeline-<version>.zip` 安装包；单独的 `power-timeline-<version>-sources.zip` 用于重建。不要下载页面上的 Source code (zip)。那是源码，不能装进 Decky。

如果这个 ZIP 是在另一台电脑上下的，先把它拷到 Steam Deck 上。

### 在 Decky 里安装

下面的菜单名是 Decky 简体中文界面里的原文。这个插件还不在商店里，所以要从 ZIP 安装。

1. 按快捷访问键，打开快捷访问菜单，移到插头图标。标题应是 Decky。如果已经停在某个插件里，先按标题左侧的箭头，回到 Decky 这个标题。
2. 选齿轮。提示是「打开 Decky 设置」。
3. 打开「通用」。在「其他」里打开「开发者模式」。
4. 左侧这时会出现「开发者」。打开它。
5. 在「第三方插件」里找到「从 ZIP 压缩文件安装插件」，选「浏览文件」。
6. 对话框会说明 Decky 没有审核这个插件。第一次要等大约 5 秒才能继续。
7. 选中 `power-timeline-<version>.zip`。

装好以后，回到插头图标下的列表，打开 **Power Timeline**。

后端以 root 运行，用来读硬件。它不会自己改系统电源策略，也不会改其它插件。

### 更新和卸载

更新时，从同一个最新 Release 页面下载新的 `power-timeline-` ZIP，再按上面的步骤装一次。

卸载在 Decky 设置的「插件」里进行。卸载不删除历史。历史一般在 `~/homebrew/data/power-timeline/`。如需同时清除历史记录，可删除该数据目录。

历史使用 SQLite 原生数值列、字符串字典及错误／原因关联表，不再逐条保存 JSON。旧 JSON 库首次升级时先生成并检查旁路新库，保留完整 `timeline.pre-typed-*.sqlite3` 备份后原子切换，不降低采样精度。自 0.3.3 起，活动库上限固定为 256 MiB；满额时按入库先后滚动移除最旧的一批记录及关联数据，复用空闲页并继续录制，不再满额停录。被截断的会话标记为部分记录，耗电只统计仍保留的区间；最新采样端点保留。回滚备份不自动删除，备份与事务日志另占磁盘空间。回退旧插件前应停用插件，并同时恢复对应的旧库备份，不能只降级代码。

<h2 id="try-it">第一次使用</h2>

1. 打开快捷菜单，移到插头图标，选择 **Power Timeline**。
2. 在顶部硬件舞台上选中任意分区即可原地查看实时详情，向下移动可调节充电限制并查看最近 24 小时电量曲线。
3. 通过底部导航栏进入**电池时间线**、**游戏历史**或**设置**（或在电池卡片进入**电源与电池**）。
4. 在完整页面中，左侧菜单按 **A** 进入右侧内容，右侧按 **B** 返回左侧菜单，再次按 **B** 直接退出并回到 QAM。

第一次开启时没有更早的历史，不会补填启用前的使用记录。

图表遵守样本预算：QAM 为 288 点，时间线与会话详情为 600 点；预算允许时保留真实端点、边界与极值，超出预算时省略边界保持断线而非伪造连线。事件、能量与有效覆盖时长始终基于完整历史计算。

Steam 与非 Steam 游戏在 QAM、历史与时间线中均显示当前库内名称与自定义图标，并按账户和游戏缓存于 `game-icons.sqlite3`，来源消失后优先复用已缓存图标。

<h2 id="limits">请注意</h2>

- 整机功率只在确认电池正在放电时才有。插着电源时，整机功率是未知，不会用充电功率、电池净功率或 APU 的功率来代替。
- 游戏用电是估算。两个游戏同时在跑时，不会各算一份整机用电。
- 没测到的数保持未知，不会显示成 0。充满时间来自系统估计，不是精确倒计时。
- 充电限制支持直接在插件内开关并调节百分比（与 Steam 原生设置同步）；航行模式使用该原生上限与设置的滞回区间 Δ。
- 记录留在本机，不上传。
- 只在一台 Steam Deck（Galileo）上试过。其它型号没有验证。

<details>
<summary>用电估算包括什么</summary>

游戏用电估算覆盖可按进程活动分摊的 CPU 和 GPU 能量，不等于运行该游戏时的整机耗电。它不包含屏幕、单独读到的 SoC 功耗，以及没有分到这个游戏的系统用电。

</details>

<h2 id="language">语言</h2>

默认跟随 Steam 的界面语言，直到你自己选一种。

可以选择简体中文、英语、葡萄牙语、西班牙语、日语和韩语。在快捷访问菜单底部最左侧选中当前国旗按钮即可向右展开可滚动的语言栏（按 **B** 或**上方向键**收起），也可随时在**设置**页切换；选过以后会记住。

这份说明也是这六种语言，用顶部的链接切换。

<details>
<summary>Steam 语言怎么对应</summary>

| 国旗 | 界面 | Steam 语言 |
| --- | --- | --- |
| 中国 | 简体中文 | 简体、繁体，以及其它中文 |
| 美国 | 英文 | 英文，以及下面没列出的语言 |
| 葡萄牙 | 葡萄牙语 | 葡萄牙语和巴西葡萄牙语共用 |
| 西班牙 | 西班牙语 | 西班牙语和拉美西班牙语共用 |
| 日本 | 日语 | 日语 |
| 韩国 | 韩语 | 韩语 |

</details>

<details>
<summary>从源码构建</summary>

需要 Node.js 22、pnpm 8、Python 3.12+、Rust 1.89.0、Linux bubblewrap／DBus 和 Zig 0.14.1。

```sh
python3 -m venv .venv-test
. .venv-test/bin/activate
python -m pip install -r requirements-test.txt -r requirements-build.txt
pnpm install --frozen-lockfile --registry=https://registry.npmjs.org
pnpm check:release
pnpm build
pnpm test:unit
pnpm package
```

`pnpm build` 生成精简的 Rust 后端与前端，`pnpm package` 生成安装 ZIP 和独立匹配源码 ZIP。不要把数据库放进插件目录。

确定性夹具、单元／集成测试、完整页面 E2E、覆盖率门禁与匹配源码验收，见[测试维护指南](../../TESTING.md)。

</details>

## 许可证

[BSD 3-Clause](../../LICENSE) 适用于本项目的软件。Copyright (c) 2026, Zachary。这是独立插件，不是 Valve、SteamOS 或 Decky 的官方项目。

在完整内页打开“**设置 → 开源许可**”，可离线阅读组件署名与许可原文。构建按实际随包代码生成清单，并区分宿主／系统组件与图标、素材许可。第三方代码保留原许可；基于 Valve CAD 改编的硬件素材单独适用 **CC-BY-NC-SA-4.0**，不适用软件 BSD。原始声明保存在 [`licenses/`](../../licenses/)，安装包包含供离线阅读的 `dist/notices.json`；同一 Release 单独提供 `power-timeline-<version>-sources.zip`，包含对应的应用／Decky API 源码和[重建说明](../../licenses/REBUILD.txt)。
