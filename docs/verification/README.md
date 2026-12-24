# Power Timeline 形式化验证

0.3.15。六个 TLA+ 模型把最值得穷举的顺序问题分开：录制提交 → 前端快照，以及宿主停机、存储清理、充电守护、风扇进程四条独立控制路径。完整职责见[状态机地图](../readme/state-machines.md)。

| 模型 | 地图条目和边界 | 回归配置的状态数 |
| --- | --- | ---: |
| [插件生命周期](lifecycle/Lifecycle.tla) | B01/B05/B06：1 次启动、1 个进程、1 次卸载；取消收回在途创建的进程，停机回执晚于线程汇合和存储关闭 | 36 |
| [清理与对账](storage/Storage.tla) | F14/B17/B18：2 个操作 ID、1 个查询和 1 个写入者；持久回执前不删，清设置前归还充电，重连不重放 | 372 |
| [航行充电守护](sailing/Sailing.tla) | B24：1 次接管、1 次恢复；守护就绪和待写目标落盘后才能写，失联恢复，保留外部变更 | 28 |
| [独立风扇进程](fan/Fan.tla) | B25/B26：1 次接管、1 个外部写入者、EC 或 OS 原控制方；写入前复核目标，先恢复 EC 自动，再恢复原服务 | 56 |
| [录制与提交](recording/Recording.tla) | B08/B09/B16：2 个录制代次，每个最多 3 个已提交样本；不跨断点积分，不发布未提交状态 | 56 |
| [接收快照](snapshot/Snapshot.tla) | F01：2 个代次、修订号 0–2、1 个在途拉取；旧代次不复活，修订号不倒退 | 319 |
| [更新与热重载](updater/Updater.tla) | 暂存隔离、操作锁释放顺序与 Decky 双次热重载交接；不污染 `homebrew/plugins/`，快照不遗留 `busy`，双次重载不黑屏 | 8 |
| [风扇归因与 UI 对齐](fan_ui/FanUi.tla) | 下载省电/服务切换/外部控速精确归因、被动浏览零弹窗、抢占礼让通知、双按钮置灰与内联横幅、多面板状态一致及冲突解除自动恢复 | 292 |

回归配置穷举 **1,167** 个状态，32 次反例检查命中指定规则：31 次主动破坏模型守护，1 次开启风扇最后一次读与写之间的外部竞争。模型检查事件顺序和所有权；其边界不包含停机用时。

## 源码回放与修复

| 规则 | 修复前复现 | 当前回归断言 |
| --- | --- | --- |
| `StartupCancelReaps` | 身份握手时取消 `_main`，未调用卸载，子进程仍在 | 取消后主动回收；创建进程过程中取消也等待创建结果；随后调用卸载不会再发停机请求。 |
| `TerminalFence` | 清理 A 由事件完成 → 启动 B → A 的提交回包覆盖当前结果 | 旧回执不能替换 B 跟踪中或已完成的结果；第一次收到的旧回执仍可更新共享数据。 |
| `PreserveNewManualTarget` | EC 检查通过后另一控制者写入 3500 RPM，插件覆盖为 7300 RPM | 插件写入前复查；发现手动目标就撤销接管记录，后续恢复也保留该目标。回放覆盖 3500 和 7300 RPM。 |

风扇最后一次读取和写入仍是两个操作。`AllowTakeoverRace` 在两者之间插入外部写入，模型仍重现覆盖；需在 SteamOS 核实竞争入口和仲裁能力。

## 运行

使用 Java 11+、Python 3.9+ 和 [TLA+ Tools v1.7.4](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4)。`check.py` 核对 `tla2tools.jar` 的 SHA-256：`936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`。

```sh
export TLA2TOOLS=/absolute/path/to/tla2tools.jar
# 如果 java 不在 PATH，另设 JAVA 为 Java 可执行文件的绝对路径。
out=$(mktemp -d)
python3 docs/verification/check.py all --suite --out "$out/suite"
python3 docs/verification/check.py all --out "$out/audit"
```

`--suite` 检查回归配置，以及每个破坏变体和环境反例是否命中指定规则。默认 `audit` 启用剩余环境反例，发现违规时退出 1；`--reference` 只跑回归配置。可用表格目录名替换 `all`。输出包括配置、TLC 文本反例和 `summary.json`，输出目录须是新路径。

```sh
python3 -B docs/verification/lifecycle/replay.py
node --experimental-strip-types docs/verification/storage/replay.mjs
bash docs/verification/fan/replay.sh
node --experimental-strip-types docs/verification/fan_ui/replay.mjs
```

四个源码回放均应通过。风扇回放需 Linux、Rust、系统 SQLite 开发库和 bubblewrap，运行的用例也包含在全量 Rust 回归中，所有传感器写入都在隔离夹具内。应用迭代从 [verify-power-timeline](../../.agents/skills/verify-power-timeline/SKILL.md) 选择用户旅程；构建与测试命令见 [TESTING.md](../../TESTING.md)。

## 状态图

从 `/statechart` 生成的 Mermaid 图与反例报告保存在 [`charts/`](charts/)。图折叠不改变标签的动作，例如停机中间的线程汇合、同代次快照的修订推进、清理状态请求发出。清理主图为了可读性只展开一个操作 ID；两 ID 的迟到回包另有反例图。TLC 的反例使用广度优先搜索，报告为所设边界内的最短路径。

用仓库外临时目录复生成，例如录制流程：

```sh
repo=$PWD
work=$(mktemp -d)
cp "$repo/docs/verification/recording/"{Recording.tla,view.mjs} "$work/"
python3 "$repo/docs/verification/check.py" recording --config chart > "$work/Recording.cfg"
cd "$work"
"$STATECHART_SKILL/scripts/statechart" Recording.tla --config Recording.cfg --view "$work/view.mjs" --out "$work/chart"
```

`STATECHART_SKILL` 指向本机 `/statechart` 技能目录。可用 `AllowStartupCancel`、`AllowOldTerminal`、`AllowTakeoverRace` 代替 `chart` 生成对应反例视图。

## 覆盖判断

- **航行充电守护和风扇 worker 的模型分别描述各自的恢复条件。** 充电依据持久待写值和原生设置优先权，风扇依据 EC/OS 所有者与恢复顺序。
- **下一批形式化目标：** 航行模式下限/上限、离电重接、睡眠与租约的策略状态（B23/F15）；正常停机与长查询的有界退出（B05/B06）；稳定功率的新鲜度与显示保持（F22）。优先验证真机可复现的故障和真实查询时限，再确定模型的时间界限。
- **留在实现测试更划算：** 图表和手柄交互、SQLite 迁移/裁切、系统服务异常、故障传感器、不同设备支持。手势 capture 丢失、重复卸载订阅和硬件休眠/恢复适合用组件、进程或 Steam Deck 测试补齐。
