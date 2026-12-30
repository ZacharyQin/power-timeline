<h1 align="center">Power Timeline</h1>

<p align="center">
  面向 Steam Deck 与多款 SteamOS 掌机的实时硬件透视、电量时间线、游戏功耗续航、手柄测试、充电控制与 Home Assistant MQTT 遥测插件（<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>）。
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">功能</a> · <a href="#install">安装</a> · <a href="#notes">说明</a> · <a href="#license">许可</a> · <a href="../../CHANGELOG.md">更新记录</a>
</p>

<p align="center">
  <img src="../qam-zh-CN.jpg" alt="Power Timeline 快捷菜单" width="680">
</p>
<p align="center">
  <img src="../hardware-zh-CN.jpg" alt="硬件透视" width="49%">
  <img src="../games-zh-CN.jpg" alt="游戏历史" width="49%">
</p>

<h2 id="features">功能</h2>

- **快捷菜单**：适配 Steam Deck、华硕 ROG Ally 与微星 Claw A1M / 8 AI+ 的 1:1 实时硬件透视（原地查看温度、功耗、内存、存储、USB-C、蓝牙与实时按键高亮）、充电限制滑块、24 小时电量曲线与 7 语言切换。
- **电池时间线**：1 / 3 / 7 天电量与整机功耗曲线，标注游戏时段、插拔电源与休眠区间。
- **硬件透视**：APU / Intel RAPL 功耗轨与核心遥测、USB-C 功率分流、双风扇转速识别与 Steam Deck 控风，以及芯片、电池、Wi-Fi、SSD 四路温度历史。
- **游戏历史**：兼容 AMD 与 Intel 核显归因，支持按满电续航、均耗、累计耗电或最近游玩排序；详情图同屏对比整机、APU 与外围设备功耗。
- **电源与电池**：每日电池健康度曲线、充电限制与航行模式（设好上下限自动启停充电，减少反复浅充，不主动放电）。
- **手柄测试**：支持内置与 USB / 蓝牙外接手柄全按键、摇杆死区/圆度、扳机、触摸板、3D 陀螺仪、震动及多品牌灯效/自适应扳机测试，退出自动还原状态。
- **设置与智能家居**：可选局域网 MQTT 与 Home Assistant 自动发现、签名多源插件内自动更新、脱敏诊断包手机扫码导出、按类清理存储、°C/°F 与离线开源许可。

<h2 id="install">安装</h2>

需先安装 [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation)。

1. 前往 [最新 Release](https://github.com/ZacharyQin/power-timeline/releases/latest) 下载 **`power-timeline-<version>.zip`**（不要选 `-sources.zip` 或 `Source code`）。
2. 在 **Decky 设置 → 通用** 中开启**开发者模式**。
3. 进入 **开发者 → 从 ZIP 文件安装插件**，选中 ZIP 完成安装。

覆盖安装即可升级并保留历史。数据全部存于本机 `~/homebrew/data/power-timeline/`（三层稠密存储：7 天内 1 秒级、7–30 天 1 分钟级、30 天以上 5 分钟级无损统计归并，上限 256 MiB，卸载不删，可在设置里按类清理）。

<h2 id="notes">说明</h2>

- 整机功耗与满电续航仅在纯电池放电时统计；多进程 CPU/GPU 耗电为活动加权估算。
- Rust 后端仅以 root 读取硬件传感器及控制风扇/充电寄存器，关闭模式或卸载后自动恢复系统默认。
- 所有记录默认仅留在本机，除用户主动开启自建局域网 MQTT 外绝不联网发送数据。
- 已在 Steam Deck OLED（Galileo）与 LCD（Jupiter）验证，并提供华硕 ROG Ally / Ally X、微星 Claw A1M / Claw 8 AI+ 等 SteamOS/Bazzite 掌机的专属透视模型与传感器适配。

<details>
<summary>从源码构建</summary>

需要 Node.js 22、pnpm 8、Python 3.12+、Rust 1.89.0、Zig 0.14.1 及 Linux `bubblewrap` / `dbus-daemon`。

```sh
python3 -m venv .venv-test && . .venv-test/bin/activate
python -m pip install -r requirements-test.txt -r requirements-build.txt
pnpm install --frozen-lockfile --registry=https://registry.npmjs.org
pnpm check:release && pnpm build && pnpm test:unit && pnpm package
```

完整测试与源码重编验证见 [TESTING.md](../../TESTING.md)。

</details>

<h2 id="license">许可</h2>

[BSD 3-Clause](../../LICENSE)（Copyright © 2026 Zachary）。独立社区插件，与 Valve、SteamOS 或 Decky 官方无关。

<details>
<summary>第三方署名与源码包</summary>

在插件内 **设置 → 开源许可** 可离线阅读全部许可全文（`dist/notices.json`）。基于 Valve 公开 CAD 改编的硬件素材单独适用 **CC-BY-NC-SA-4.0**（[`licenses/`](../../licenses/)）。每个 Release 均附带对应源码包 `power-timeline-<version>-sources.zip` 与[重建说明](../../licenses/REBUILD.txt)。

</details>
