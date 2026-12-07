<h1 align="center">Power Timeline</h1>

<p align="center">
  专为 Steam Deck 打造的实时硬件透视、电量时间线、游戏功耗续航与充电控制插件（<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>）。
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">功能一览</a> · <a href="#install">安装与更新</a> · <a href="#good-to-know">使用须知</a> · <a href="#license">开源许可</a> · <a href="../../CHANGELOG.md">更新记录</a>
</p>

<p align="center">
  <img src="../qam-menu-zh-CN.jpg" alt="Power Timeline 快捷菜单预览" width="640"><br>
  <sub>图示为 0.3.x 旧版界面；0.4.0 已升级为交互式硬件透视舞台、原地充电限制滑轨与左下角单国旗语言栏。</sub>
</p>

关掉页面后后台依然持续记录。随时查看电池现在还能充进多少电、电量具体花在了哪儿，以及每款游戏满电到底能玩多久。

<h2 id="features">功能一览</h2>

### 快捷菜单（QAM）
- **实时硬件透视**：把整台 Steam Deck 的温度、风扇转速和外设连接直接画在快捷菜单里。选中任意部件——APU、内存（应用 / 显存 / zram）、电池、风扇、Wi-Fi、NVMe 固态、microSD、USB-C / 充电器 / 扩展坞 / 外接屏、蓝牙外设或机身按键——就能原地展开实时数据。
- **常用操作随手调**：原地开关并拖动 **Steam 充电限制**滑块，一眼看完最近 **24 小时电量曲线**；左下角单国旗按钮向右展开可切换 6 种语言（按 **B** 或**上方向键**收起）。

### 完整界面（5 个页面，适配 Steam Deck `1280×800`）
- **电池时间线**：按 1 天 / 3 天 / 7 天回看电量与整机功耗曲线，标注游戏时段、插拔电源和休眠区间，支持按事件快速定位。
- **硬件透视**：实时透视图、APU 三轨与四核遥测、USB-C 功率分流、风扇控制（**系统自动** / **最大转速**），以及芯片、电池、Wi-Fi、SSD 四路温度历史曲线。
- **游戏历史**：按满电续航推算、平均功耗、累计耗电或最近游玩排序；核心指标统一按整机电池实测放电计算，详情图同屏对比 **整机 / APU / 外围设备** 功耗。
- **电源与电池**：对照电池满充容量、设计容量与每日健康度曲线；下方集成充电限制与**航行模式**（例如上限 80%、差值 10%：掉到 70% 才开始充，充到 80% 自动停，减少反复浅充，不会主动放电）。
- **设置**：查看各类数据占用并按需清理、切换语言与 °C/°F、离线阅读开源许可与内置的**统计说明**。

> **手柄操作**：在完整页面中，左侧菜单按 **A** 进入右侧详情，按 **B** 退回左侧菜单，再按 **B** 直接回到 QAM。

<h2 id="install">安装与更新</h2>

需先安装 [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation)。

1. 前往 [最新 Release](https://github.com/ZacharyQin/power-timeline/releases/latest) 下载 **`power-timeline-<version>.zip`**（不要下载 `-sources.zip` 或 GitHub 自动打包的 `Source code (zip)`）。
2. 在 Steam Deck 打开 **Decky 设置 → 通用**，开启**开发者模式**。
3. 进入左侧**开发者 → 从 ZIP 文件安装插件**，选中刚才的 ZIP 即可。

**更新与数据**
- 升级时直接用新版 ZIP 覆盖安装，历史数据与设置都会自动保留。
- 所有数据存放在本机 `~/homebrew/data/power-timeline/`；功率历史达到 256 MiB 上限后自动滚动清理最旧记录，不会占满硬盘。
- 卸载插件不会删除历史记录；随时可以在插件的**设置**页按类别一键清理。

<h2 id="good-to-know">使用须知</h2>

- **整机功耗口径**：只有在纯电池放电时才计入整机功耗与满电续航；插电时只展示实际供电与硬件遥测，不会拿充电功率充当整机功耗。
- **游戏功耗说明**：多进程并行时的 CPU/GPU 耗电为活动加权估算（不含屏幕等外围功耗）；游戏列表的均耗和满电续航推算统一以整机电池实测为准。
- **权限与安全**：Rust 后端以 root 权限读取硬件传感器及控制系统风扇/充电寄存器。充电限制与 Steam 原生设置同步；关闭航行模式、关闭最大风扇转速或卸载插件时，都会自动恢复系统默认策略。
- **隐私**：全部数据仅留在你的 Steam Deck 本机，不联网、不上传。
- **机型说明**：主要在 Steam Deck OLED（Galileo）上长期实测；已兼容识别 LCD（Jupiter），但未在 LCD 真机上覆盖全部边界场景。
- **多语言**：支持简体中文、英语、葡萄牙语、西班牙语、日语、韩语，默认跟随 Steam 界面语言，可随时在 QAM 左下角国旗或设置页切换。

<details>
<summary>从源码构建（开发者）</summary>

需要 Node.js 22、pnpm 8、Python 3.12+、Rust 1.89.0、Zig 0.14.1，以及 Linux `bubblewrap` / `dbus-daemon`（用于运行测试）。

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

完整 E2E 测试、覆盖率门禁与源码重编验证见 [TESTING.md](../../TESTING.md)。

</details>

<h2 id="license">开源许可</h2>

软件代码采用 [BSD 3-Clause](../../LICENSE) 许可（Copyright © 2026 Zachary）。本项目为独立社区插件，与 Valve、SteamOS 或 Decky 官方无关。

<details>
<summary>第三方署名与匹配源码说明</summary>

在插件内打开 **设置 → 开源许可** 即可离线阅读所有组件署名与许可全文（随包附带 `dist/notices.json`）。第三方依赖保留各自原许可；基于 Valve 公开 CAD 改编的硬件透视素材单独适用 **CC-BY-NC-SA-4.0**（详见 [`licenses/`](../../licenses/)）。每个 Release 同时提供对应的 `power-timeline-<version>-sources.zip` 与[重建说明](../../licenses/REBUILD.txt)。

</details>
