# Power Timeline 状态机地图与决策

适用：0.3.15 的运行源码、构建/打包流程、测试监督与发版工作流。审计起点为 `9607ac6`。按独立职责整理 **63 组状态系统：62 组隐式/混合状态、1 组已有显式 reducer**。这是代码清单与不变量核查，不是对所有可能事件排列的数学证明。

这里的“隐式”指行为由多个字段、回调顺序、缓存、租约或落盘记录共同决定，而不只是有没有 `status` 字符串。单个派生布尔值、纯格式化函数和翻译目录不另算状态机。旧 `py_modules/` 是对照实现，不作为第二套在线业务状态机计数；185 个旧业务用例仍通过对应门禁。

## 决策

- 修复已复现的事件顺序/所有权问题，保留现有公共 RPC、数据库格式、原生设置优先和独立硬件恢复机制。
- 不引入通用状态机依赖，不把稳定代码整体改写为一张大 reducer。互斥请求、版本屏障和资源回收比统一写法更重要。
- 每个异步结果明确属于哪个操作/代次；终态不能被过期中间态覆盖。UI 忙碌锁的释放属于真正执行的操作，不能由组件或订阅的寿命决定。
- 把“观测新鲜度”与“展示稳定/节流”分开；把“请求已受理”“动作已完成”“进程真实退出”分开。
- UX 保持确认、焦点、恢复入口和数值真实性；DX 保留诊断与小步修正；AX 给出代码入口、状态载体、不变量、可复验案例和未验证边界。

## 已复现并修正

| 问题 | 原行为 | 修正与证据 |
|---|---|---|
| 启动期间卸载 | spawn 尚未返回时清理认为没有进程；随后产生的子进程继续存活 | `_close_after_startup` 先汇合 ready，再回收；新增延迟 spawn、取消一个卸载等待者两例，宿主 13 例通过 |
| 清理回执乱序 | 已完成回执被迟到的 pending/null 覆盖；旧 ID 错误污染新 ID | 对账结果确认仍拥有同一 durable ID；终态拒绝 pending 倒退；5 个先红后绿反例 |
| 航行桥代次切换 | 旧请求结束时因 generation 已变而不清 busy；新桥和控件永久阻塞 | 旧代次仍不能发布状态，但操作结束总会解除其互斥；测试同时确认重启期间不允许第二次硬件写入 |
| 稳定功率误过期 | 数值节流持有旧 timestamp，连续相同的新观测最终被显示为过期 | 新鲜度看最新 flow，显示仍按原节奏；真实 Rust→宿主→页面场景先失败，确认跨 20 秒值不变且时间戳推进 |

## 前端

| ID / 职责 | 状态载体及转换 | 必须保持的不变量 / 决策 | 代码入口 |
|---|---|---|---|
| F01 快照代次与顺序 | snapshot/epoch/revision/eventSequence/retiredEpochs。事件：事件或拉取回包；更换 epoch；拒绝旧 revision | 退休代次不可复活；请求不得覆盖更晚事件。保留并记录契约 | [src/data.ts](../../src/data.ts) |
| F02 查询与共享缓存 | identity=version:key、cached/loading/data/error、running/cancelled/retry。事件：启用、轮询、重试、换 key、失效、卸载 | 每个 hook 实例串行；取消或旧 queryVersion 不写回；缓存上限 24。保留并记录契约 | [src/data.ts](../../src/data.ts) |
| F03 可见性与轮询资格 | documentVisible/quickVisible/staticPage/enabled。事件：页面切换、QAM 隐藏、文档显隐 | 隐藏停止相应轮询；恢复重新加载；静态页不强依赖采样。保留并记录契约 | [src/data.ts](../../src/data.ts)、[src/QamSummary.tsx](../../src/QamSummary.tsx)、[src/index.tsx](../../src/index.tsx) |
| F04 导航、返回来源和焦点 | page/focus/focusByPage/detailOrigin/helpOrigin。事件：打开详情/帮助、返回、切页、清历史 | 返回不丢来源；历史删除清理已失效选择。保留并记录契约 | [src/viewState.ts](../../src/viewState.ts)、[src/index.tsx](../../src/index.tsx) |
| F05 时间线直播与冻结 | live/range/bounds/cursor/event。事件：换范围、拖游标、选择事件、打开会话 | 冻结后使用固定 bounds；事件和游标与查询范围对应。保留并记录契约 | [src/BatteryTimeline.tsx](../../src/BatteryTimeline.tsx)、[src/viewState.ts](../../src/viewState.ts) |
| F06 游戏历史与会话选择 | gameId/sessionId/metric/sort/offset/detailCursors。事件：翻页、换指标、进入/退出详情、清历史 | 筛选变化重置分页；各会话游标独立；缺失会话显示错误。保留并记录契约 | [src/GameHistory.tsx](../../src/GameHistory.tsx)、[src/SessionDetail.tsx](../../src/SessionDetail.tsx)、[src/viewState.ts](../../src/viewState.ts) |
| F07 离线许可阅读层级 | entry/document/focus。事件：组→组件→文档→返回、无效索引 | 文档未找到不猜内容；返回恢复相应焦点。保留并记录契约 | [src/LicensesPage.tsx](../../src/LicensesPage.tsx)、[src/viewState.ts](../../src/viewState.ts) |
| F08 语言覆盖与回退 | stored override/current/detected locale。事件：手动选择、重载、清设置、存储失败 | 仅清插件 key；持久化失败仍可会话切换；六语言键一致。保留并记录契约 | [src/i18n.ts](../../src/i18n.ts) |
| F09 QAM 顺序的持久化状态 | saved/current/listeners。事件：载入、规范化、保存、清设置 | 仅保存完整合法块排列；写入失败不宣称已保存。保留并记录契约 | [src/qamOrder.ts](../../src/qamOrder.ts) |
| F10 QAM 排序编辑 | null/editing/lifted、origin、draft、pendingFocus/saveFailed。事件：begin/activate/move/cancel/reset/finish、QAM 关闭 | 取消恢复提起前位置；成功保存才退出；隐藏丢草稿。保留现有显式 reducer，不换状态机库 | [src/qamSort.ts](../../src/qamSort.ts)、[src/QamLayout.tsx](../../src/QamLayout.tsx) |
| F11 图标候选与失败回退 | account/app/key/revision/source/failed URLs。事件：元数据更新、加载成功/失败、原图消失 | 账户隔离；失败 URL 不因对象重建被反复选择；缓存可回退。保留并记录契约 | [src/GameIcon.tsx](../../src/GameIcon.tsx)、[src/gamePresentation.ts](../../src/gamePresentation.ts) |
| F12 已显示图标归档去重 | generation、digest→Promise、重试/淘汰。事件：图片显示、异步摘要、清缓存、保存失败 | 清理前的摘要不得发起新归档；失败可重试；上限 128。保留并记录契约 | [src/iconCache.ts](../../src/iconCache.ts) |
| F13 清理确认与页面反馈 | confirm/busy/executing/pending/result/error/unknown。事件：确认/取消、提交、完成、重连、结束跟踪 | 确认前零删除；同步 ref 阻止双提交；未知结果需人工确认后才结束跟踪。保留并记录契约 | [src/StorageUsage.tsx](../../src/StorageUsage.tsx) |
| F14 持久操作的提交与对账 | durable ID/pending/reading/applied/result/unknown。事件：事件、提交回包、对账回包、重连、清设置 | 先持久化再提交；重连只查询不重放；终态不退回 pending；旧 ID 不污染新操作。已修正迟到回包和错误的所有权；5 个先红后绿反例 | [src/storageOperations.ts](../../src/storageOperations.ts)、[src/storageBridge.ts](../../src/storageBridge.ts)、[src/storageChanges.ts](../../src/storageChanges.ts) |
| F15 航行桥与互斥请求 | generation/stopped/nativeRequest/busy/status.updated_at。事件：启动/停止桥、同步原生设置、修改模式、事件 | 旧代次不发布结果；操作互斥持续至真正完成；忙碌锁属于操作而非订阅代次。已修正跨代次 busy 锁滞留；保留原生设置优先 | [src/sailing.ts](../../src/sailing.ts)、[src/SailingControl.tsx](../../src/SailingControl.tsx) |
| F16 风扇控制的确认与恢复显示 | query/response/updated_at/inFlight/busy/error/lastNotice。事件：状态轮询、显式确认、失败、恢复通知 | 方向键焦点不写硬件；不可用时不伪装自动模式；通知去重。保留并记录契约 | [src/FanControl.tsx](../../src/FanControl.tsx) |
| F17 原生充电设置的乐观同步 | on/limit/writers/pendingEnabled/pendingLimit(until)。事件：读原生设置、提交、回读、3 秒待确认窗口 | 预览不写原生；回读匹配或超时才清待确认值；写接口不可用不显示可操作控件。保留并记录契约 | [src/QamChargeLimit.tsx](../../src/QamChargeLimit.tsx) |
| F18 充电限制的手柄/指针编辑 | editing/baseline/shownLimit/aLatch/gesture(id,dragging)。事件：进入、预览、确认、选项撤回、失焦、拖动/取消 | 手柄确认才写入；避免双 A 事件；滚动与横拖区分。保持当前确认语义；多指与 capture 丢失另列待验证边界 | [src/QamChargeLimit.tsx](../../src/QamChargeLimit.tsx) |
| F19 风扇曲线的查看/模拟 | manual/override/moved/scrubView/gesture。事件：自动选择、切视图、预览拖动、重新打开 | 模拟参数只改变图，不写风扇；重新打开清预览。保留并记录契约 | [src/QamFanCurve.tsx](../../src/QamFanCurve.tsx) |
| F20 时间线与健康图表交互 | scrub/cursor/gesture/plotWidth/days、ResizeObserver。事件：指针、方向键、范围变化、尺寸变化、卸载 | 空数据不捏造数值；缺测/休眠不连成有效采样；观察器卸载时断开。保留并记录契约 | [src/TimeSeriesChart.tsx](../../src/TimeSeriesChart.tsx)、[src/BatteryHealthChart.tsx](../../src/BatteryHealthChart.tsx) |
| F21 热场、转子与排风动画 | heat/heldRpm/heldAt/maskKey/animations/failed。事件：温度/RPM 更新、隐藏/恢复、资源错误、卸载 | 隐藏暂停动画；卸载 cancel；缓存蒙版只在变化时重建。保留并记录契约 | [src/QamThermal.tsx](../../src/QamThermal.tsx)、[src/thermalField.ts](../../src/thermalField.ts) |
| F22 功率流的显示节流与新鲜度 | latest/signature/held/compact/active/fresh。事件：3 秒显示节流、模式变化、连续相同观测、真正断流 | 稳定数值允许保留；是否过期必须看最新观测，而不是 held 时间戳。已修正稳定功率误过期；新增真实页面回归 | [src/PowerFlowChart.tsx](../../src/PowerFlowChart.tsx)、[src/PowerFlowPage.tsx](../../src/PowerFlowPage.tsx) |
| F23 说明折叠与图例分页 | expanded/technical/page/lastPage。事件：展开、折叠、显示技术原因、换页、列表收缩 | 列表缩小时页码归界；折叠/展开不改变底层观测。保留并记录契约 | [src/GameLegend.tsx](../../src/GameLegend.tsx)、[src/TimeSeriesChart.tsx](../../src/TimeSeriesChart.tsx)、[src/PowerInfoPage.tsx](../../src/PowerInfoPage.tsx)、[src/PowerFlowPage.tsx](../../src/PowerFlowPage.tsx)、[src/components.tsx](../../src/components.tsx) |
| F24 语言旗标的指针与手柄导航 | gesture(x,index,moved)/nodes。事件：横滑、抬手、激活、方向键 | 滑动仅导航；有意选择才改语言；原生/指针入口共享持久化状态。保留并记录契约 | [src/LocaleFlags.tsx](../../src/LocaleFlags.tsx) |
| F25 插件注册与前端卸载 | route/event handles/storage bridge/sailing bridge。事件：definePlugin、注册、onDismount | 路由和事件随插件释放；桥停止不得遗留轮询。保留并记录契约 | [src/index.tsx](../../src/index.tsx) |
| F26 输入反馈的惰性资源 | navAudio/player/ids、deckIndex/sawControllers/controllerWatch。事件：首次音效/触觉、控制器列表变化、反馈接口失败 | 反馈失败不能阻断设置；已观察到无 Deck 控制器时不猜设备。保留反馈行为；订阅释放列为待验证边界 | [src/QamChargeLimit.tsx](../../src/QamChargeLimit.tsx) |

## 宿主与 Rust

| ID / 职责 | 状态载体及转换 | 必须保持的不变量 / 决策 | 代码入口 |
|---|---|---|---|
| B01 宿主启动与共享卸载 | ready/process/failure/stopping/close_task。事件：spawn、身份握手、启动失败、卸载、取消等待者 | 卸载结束意味着启动已汇合且子进程已回收；一次共享清理。已修正 spawn 期间卸载漏回收，并测试取消等待者不取消清理 | [main.py](../../main.py) |
| B02 请求注册、发送与等待 | sequence/pending/write_lock/senders/future。事件：注册、加锁发送、响应、35 秒超时、调用者断连 | 调用者取消不取消原生删除；ID 保留到实际响应/传输失败；上限 128。保留并记录契约 | [main.py](../../main.py) |
| B03 响应协议与传输失效 | reader/transport_error/pending。事件：EOF、非法帧/事件/ID、原生业务错误 | 32 MiB 帧上限；协议损坏失败所有等待者；业务错误不等于传输损坏。保留并记录契约 | [main.py](../../main.py) |
| B04 事件转发与 stderr 排空 | bounded events/emitter/stderr_tail。事件：原生事件到达、前端断连、队列满、卸载 | 事件失败不阻断 RPC；队列 128、stderr 尾 32 KiB；停机回收任务。保留并记录契约 | [main.py](../../main.py) |
| B05 采样、并发请求与清理查询门 | sampler/stopped/workers/Permit/gate/interrupt registry。事件：采样 tick、请求、快照查询、清理、工作线程完成 | 最多 8 worker；历史快照与 clear 共门；RAII 释放配额和中断登记。保留并记录契约 | [backend-rs/src/server.rs](../../backend-rs/src/server.rs) |
| B06 服务停机与资源汇合 | shutdown_id/stopped/join results/close result。事件：shutdown、EOF、坏帧、输出失败、工作线程异常 | 不把收到 shutdown 当作已经退出；join 后关闭控制器和存储，再回执。保留并记录契约 | [backend-rs/src/server.rs](../../backend-rs/src/server.rs)、[backend-rs/src/engine.rs](../../backend-rs/src/engine.rs) |
| B07 引擎准备、隔离故障与恢复 | prepared/failure/stopping/health_error/control errors/previous。事件：启动、tick、busy/locked、采样失败、历史清理、close | 数据库致命故障不继续写；健康历史错误独立；busy 不伪造采样；恢复需真实重开。保留并记录契约 | [backend-rs/src/engine.rs](../../backend-rs/src/engine.rs) |
| B08 录制生命周期与快照版本 | stopped/recording/error、db、epoch/revision。事件：start、ingest、fail、reset、close | 状态和数据库句柄一致；重启/重置新 epoch；失败中断活动会话。保留并记录契约 | [backend-rs/src/recorder.rs](../../backend-rs/src/recorder.rs) |
| B09 采样连续性与积分段 | previous/sample IDs/segment/three clocks/counter baselines。事件：相同采样、时钟跳变、休眠、采样缺口、计数器变化 | 跨不连续区间不计能量；重复点不重复写；计数器复位不得产生负能量。保留并记录契约 | [backend-rs/src/model.rs](../../backend-rs/src/model.rs)、[backend-rs/src/recorder.rs](../../backend-rs/src/recorder.rs)、[backend-rs/src/attribution.rs](../../backend-rs/src/attribution.rs) |
| B10 游戏会话持久状态 | active/ended/interrupted、PID+start_ticks、partial_start。事件：进程出现/消失、身份更换、采样断点、启动恢复、保留裁切 | 相同 PID 不等于同一进程；无身份交集则新会话；元数据不创建会话。保留并记录契约 | [backend-rs/src/recorder.rs](../../backend-rs/src/recorder.rs)、[backend-rs/src/schema.sql](../../backend-rs/src/schema.sql) |
| B11 进程归属与名称目录缓存 | identities/scan_number/name_revision/shortcut signature/last-good names。事件：每轮扫描、5 轮重查、短暂目录损坏、名称更新/冲突 | PID+启动时间隔离；半写保留上个完整目录；账户名称冲突不猜。保留并记录契约 | [backend-rs/src/games.rs](../../backend-rs/src/games.rs) |
| B12 历史读取、分桶与裁边 | iterator pending/bucket/previous/rows、history snapshot。事件：快照内迭代、桶切换、gap、边界裁切、耗尽 | 读取隔离快照；保留边界及缺测语义；查询参数/点数有界。保留并记录契约 | [backend-rs/src/history.rs](../../backend-rs/src/history.rs) |
| B13 上次充电结束的可信度 | previous/ended/reason。事件：Charging→Full/Not charging/Discharging、gap、休眠、恢复 | 只有连续观测到结束才计时；陈旧/倒时钟不伪造已过时间。保留并记录契约 | [backend-rs/src/charging.rs](../../backend-rs/src/charging.rs) |
| B14 每日电池健康与重试节奏 | next_health/health_error/day→latest valid row/schema。事件：每 60 秒、跨天、无有效容量、失败、清理 | 每本地日留最后有效值；允许 >100%；缺失日不补造；不随功率保留删除。保留并记录契约 | [backend-rs/src/health.rs](../../backend-rs/src/health.rs)、[backend-rs/src/engine.rs](../../backend-rs/src/engine.rs) |
| B15 数据库所有权与迁移 | lock/db/schema 0/1/2/staged files/backup。事件：open、legacy/typed 升级、校验、fsync、rename、失败 | 高版本拒绝；先验证/备份再替换；迁移失败不删除原库；独占锁。保留并记录契约 | [backend-rs/src/storage.rs](../../backend-rs/src/storage.rs) |
| B16 事务写入与滚动保留 | autocommit/BEGIN/COMMIT/ROLLBACK/remove/count。事件：写入、storage-full、递增裁切、重试、错误 | 内存状态只在提交后推进；至少留最新样本；引用完整；普通 busy 不启动破坏性裁切。保留并记录契约 | [backend-rs/src/storage.rs](../../backend-rs/src/storage.rs)、[backend-rs/src/recorder.rs](../../backend-rs/src/recorder.rs) |
| B17 持久清理回执与幂等 | pending/completed/partial/failed/interrupted、affected/completed categories。事件：begin、声明影响、清理、完成、失败、重启、同 ID 重查 | 同 ID 不重复删除；重启 pending→interrupted；最多 64 个回执且不淘汰 pending。保留并记录契约 | [backend-rs/src/storage_operations.rs](../../backend-rs/src/storage_operations.rs)、[backend-rs/src/engine.rs](../../backend-rs/src/engine.rs) |
| B18 文件清理和硬件设置释放顺序 | preflight/owner guard/charge inactive/clear/report。事件：路径解析、预检、释放充电所有权、分类删除、报告 | 不跟符号链接或跨挂载；先恢复充电再清设置；回执/锁保留；只触插件目录。保留并记录契约 | [backend-rs/src/data_storage.rs](../../backend-rs/src/data_storage.rs)、[backend-rs/src/engine.rs](../../backend-rs/src/engine.rs) |
| B19 图标读取与持久归档 | shortcut signatures/file revision/missing/cache digest/schema。事件：读当前图、回读未变、回退缓存、下载/校验、写事务 | AppID/账户隔离；内容摘要和类型验证；下载失败保留旧图；只允许固定 Steam 来源。保留并记录契约 | [backend-rs/src/icons.rs](../../backend-rs/src/icons.rs) |
| B20 传感器发现与降级 | discovery deadline/batteries/supplies/GPU/APU paths。事件：30 秒发现、传感器消失、解码错误、GPU→hwmon 回退 | 缺失为 null+原因；电池不唯一不选；充电净功率不冒充整机耗电。保留并记录契约 | [backend-rs/src/telemetry.rs](../../backend-rs/src/telemetry.rs)、[backend-rs/src/metrics.rs](../../backend-rs/src/metrics.rs) |
| B21 UPower/PD 缓存和停止 | device/state/next_upower/next_pd/closed。事件：电池/供电/状态变化、30 秒刷新、过期、读取失败、关闭 | 身份变化重发现；估算需新鲜且状态匹配；关闭拒绝读；PD 上限不当实际输入。保留并记录契约 | [backend-rs/src/power_info.rs](../../backend-rs/src/power_info.rs) |
| B22 EC 只读映射所有权 | window/error、版本/权限资格。事件：初始化、映射、读两次校验、错误、close/Drop | 限定设备与固件；撕裂读报错；映射仅释放一次；无数据不合成测量值。保留并记录契约 | [backend-rs/src/power_flow.rs](../../backend-rs/src/power_flow.rs) |
| B23 航行模式的滞回与暂停 | enabled/phase waiting / charging/paused/error/native lease/response deadline。事件：原生设置同步、启停、跨上下限、拔插、休眠、过期、60 秒响应超时 | 原生设置优先；下限≥20%；15 秒原生租约；不足资格先释放并暂停。保留并记录契约 | [backend-rs/src/sailing.rs](../../backend-rs/src/sailing.rs) |
| B24 充电所有权与独立恢复监护 | session/owner PID+start/active/original/owned/pending/heartbeat/orphan。事件：准备记录、guard ready、写前 pending、读回、失联、重启、restore | 先落盘恢复能力再写硬件；10 秒心跳租约；不覆盖外部改值；原生变更不回压旧值。保留并记录契约 | [backend-rs/src/sailing.rs](../../backend-rs/src/sailing.rs) |
| B25 风扇控制器/独立程序管理 | session/record/worker/closed/last_probe。事件：探测、恢复前任、显式启停、ready 等待、关闭 | 先确认旧 worker 退出；20 秒 ready 上限；控制程序保留在独立目录用于退出后恢复。保留并记录契约 | [backend-rs/src/fan.rs](../../backend-rs/src/fan.rs) |
| B26 风扇接管、监控与恢复 | prepared/stopping/writing/maximum/restoring/released、phase/conflict/error。事件：停止原服务、验证、写 7300、故障/零转速/休眠/租约到期、恢复 | 不抢下载/外部控制；读回验证；15 秒停转检测；先回 EC 自动，再尝试恢复原 OS 服务。保留并记录契约 | [backend-rs/src/fan.rs](../../backend-rs/src/fan.rs) |
| B27 总线身份、睡眠监控与延迟锁 | captured uid/user bus/unit/sleeping/inhibitor FD。事件：连接、临时切独立 worker UID、恢复、sleep 信号、释放 | 仅单线程独立进程切身份；多用户总线不猜；睡眠标记单向触发恢复；FD RAII。保留并记录契约 | [backend-rs/src/fan_bus.rs](../../backend-rs/src/fan_bus.rs) |
| B28 外部命令与管道回收 | child/status/pipe closed/deadline/output budget。事件：spawn、轮询两路输出、进程退出、EOF、超时、输出超限 | 自有进程组；并发排空两路；成功需退出和双 EOF；失败杀组并 wait。保留并记录契约 | [backend-rs/src/system.rs](../../backend-rs/src/system.rs) |
| B29 有界解析器的增量上下文 | cursor/depth/VDF field context；quote/active/current token。事件：消费字节/字符、进入/退出对象或引用、遇到截断/非法类型 | 完整解析后才替换有效目录；不完整引用/对象报错；解析状态不泄漏到下一次输入。保留并记录契约 | [backend-rs/src/games.rs](../../backend-rs/src/games.rs)、[backend-rs/src/system.rs](../../backend-rs/src/system.rs) |
| B30 进程角色与启动资格 | version/server/sailing-guard/fan-worker/fan-cleanup、production/fixture。事件：参数解析、独立角色分派、边界验证、启动/失败退出 | 生产拒绝 fixture 参数；fixture 必须在自有边界；仅身份/参数正确后进入对应角色。保留并记录契约 | [backend-rs/src/main.rs](../../backend-rs/src/main.rs) |

## 构建与验收

| ID / 职责 | 状态载体及转换 | 必须保持的不变量 / 决策 | 代码入口 |
|---|---|---|---|
| A01 后端构建输入与产物身份 | source fingerprint/pinned SQLite cache/build/ELF metadata。事件：缓存命中、下载验证、编译、指纹复核、ABI/link 校验 | 固定 Rust/Zig 与官方库摘要；fixture 标记不能进入生产；源码变更不混入同次构建。保留并记录契约 | [scripts/backend_build.py](../../scripts/backend_build.py)、[scripts/system_sqlite.py](../../scripts/system_sqlite.py)、[scripts/zig-cc.py](../../scripts/zig-cc.py) |
| A02 源包与许可材料生成 | source selection/license graph/offline notices/source URL。事件：收集、排除、生成、逐成员对照 | 安装包无测试/旧 Python 业务；源码保留复验材料；文档原文和许可证不改写。保留并记录契约 | [scripts/license-sources.py](../../scripts/license-sources.py)、[scripts/license-notices.mjs](../../scripts/license-notices.mjs)、[scripts/package_files.py](../../scripts/package_files.py)、[rollup.config.js](../../rollup.config.js) |
| A03 双包校验与暂存发布 | missing/stale/valid/staged/replaced。事件：校验版本/tagref、源码新鲜度、实际 ELF、CRC、逐个 replace | 仅完整验证后生成双包；失败不视作发布；两次文件替换不是跨文件原子事务。保留并记录契约 | [scripts/package_files.py](../../scripts/package_files.py)、[scripts/package-plugin.py](../../scripts/package-plugin.py) |
| A04 一次性运行 ID 与阶段所有权 | running/passed/failed、mode/owner/fingerprint/phase claims。事件：reserve、unit/browser/sources、续阶段、失败 | ID 单次使用；不能借另一轮 native 证据；源码变更必须新 ID；无结果不判通过。保留并记录契约 | [scripts/run-contract.mjs](../../scripts/run-contract.mjs)、[scripts/test.mjs](../../scripts/test.mjs)、[tests/fixtures/run_contract.py](../../tests/fixtures/run_contract.py) |
| A05 隔离测试进程与外部监督 | spawn/ready/stopping/exited/cleanup receipt、instance/namespace/marker。事件：启动、身份绑定、动作、失联、关闭、正常退出核验 | 隔离权限检查不绕过；需真实 exit 0、无 forced、根目录删除和身份一致；ready 不等于验收完成。保留并记录契约 | [scripts/fixture-process.mjs](../../scripts/fixture-process.mjs)、[scripts/fixture-supervisor.mjs](../../scripts/fixture-supervisor.mjs)、[scripts/fixture-exit.mjs](../../scripts/fixture-exit.mjs)、[tests/fixtures/native_isolation.py](../../tests/fixtures/native_isolation.py)、[tests/fixtures/native_exec.py](../../tests/fixtures/native_exec.py)、[tests/fixtures/runtime.py](../../tests/fixtures/runtime.py)、[tests/fixtures/native_runtime.py](../../tests/fixtures/native_runtime.py) |
| A06 覆盖率与行为门禁汇合 | expected cases/observed profiles/owned exits/threshold results。事件：采集、校验、合并、拒绝缺项、出报告 | 185 旧用例映射仍有效；空/错轮/截断报告不计；Rust 与薄 Python 分开门禁。保留并记录契约 | [scripts/test-matrix.py](../../scripts/test-matrix.py)、[scripts/rust_test_parity.py](../../scripts/rust_test_parity.py)、[scripts/report-coverage.py](../../scripts/report-coverage.py)、[scripts/report-native-coverage.py](../../scripts/report-native-coverage.py)、[scripts/report-frontend-coverage.mjs](../../scripts/report-frontend-coverage.mjs)、[scripts/browser-result.mjs](../../scripts/browser-result.mjs)、[tests/fixtures/coverage_contract.py](../../tests/fixtures/coverage_contract.py) |
| A07 CI、冷源码复验与正式发版 | build→test→package→cold rebuild→artifacts；tag→release。事件：PR/main、受控 tag、手动恢复已有 tag、阶段失败 | 源码冷重建比对全部运行成员；发布只用批准的已存在 tag；不自动代建 tag。保留并记录契约 | [scripts/test-sources.py](../../scripts/test-sources.py)、[.github/workflows/build.yml](../../.github/workflows/build.yml)、[.github/workflows/release.yml](../../.github/workflows/release.yml) |

## 三个关键转换图

```mermaid
stateDiagram-v2
    [*] --> Starting
    Starting --> Ready: spawn + 身份握手
    Starting --> StartupFailed: 命令/握手失败并清理
    Starting --> UnloadWaiting: 卸载请求
    UnloadWaiting --> Closing: 等待启动和失败清理汇合
    Ready --> Closing: 卸载
    Closing --> Exited: 回执 + wait + 退出校验
    Closing --> CloseFailed: 超时/强制退出/恢复错误
    StartupFailed --> Exited: 无存活子进程
```

```mermaid
stateDiagram-v2
    [*] --> Tracked: 先写本地 operation_id
    Tracked --> Pending: 已提交/对账未完成
    Tracked --> Unknown: 只读查询未见回执
    Pending --> Completed: 收到终态且本地应用成功
    Pending --> PartialOrFailed: 部分/失败/重启中断
    Unknown --> Completed: 同 ID 只读对账
    Unknown --> PartialOrFailed: 同 ID 只读对账
    Completed --> Completed: 忽略迟到 pending/null
    PartialOrFailed --> PartialOrFailed: 不重放删除
    Unknown --> Untracked: 用户明确结束跟踪
```

```mermaid
flowchart LR
    O[最新观测及时间戳] --> F[是否新鲜]
    O --> Q[模式与数值签名 / 显示节流]
    Q --> D[保留的显示值]
    F --> R[渲染状态]
    D --> R
    R --> V[真实数值 / 等待 / 过期]
```

## 保留的安全边界

1. 破坏性操作的调用者断连不等于取消原生工作；不自动重放 clear，必须沿同一 ID 对账。
2. 清设置先释放航行所有权并确认恢复，不把 pending 恢复记录或锁文件当垃圾删除。
3. Native 设置、外部风扇所有者、低功耗下载和睡眠优先；失去所有权先释放，不反复抢写。
4. 缺失/陈旧/不一致测量保持 null 和原因；功率图不把 PD 上限或充电净功率替代为真实整机耗电。
5. 已有标准库体积实验未采用；运行时仍是已选定的系统 SQLite 构建方案。

## 需要独立验证的后续边界

这些条目不是本轮已修复的结论；没有把静态线索当作设备复现。

| 边界 | 代码线索 | 最佳下一步与本轮决定 |
|---|---|---|
| 多指、丢失 capture、窗口失焦的手势终止 | 充电条的 move 检查 pointer ID，但 up/cancel 没有同等检查；其他图表也没有统一指针所有权 | 用第二指针、lostpointercapture、blur 和下一次拖动做真实组件反例后局部修正；本轮不改正常确认/滚动语义 |
| 启动协程本身被取消，且框架未调用 unload | `_main` 捕获 Exception，而 CancelledError 是独立取消路径；新卸载屏障解决的是已有 unload 的场景 | 先核实 Loader 的启动取消契约，并用取消握手和重复取消测试单一清理所有者；本轮不猜框架行为或改框架 |
| 墙钟倒退/跨后端代次的控制状态排序 | sailing 与 fan UI 使用 updated_at 排序，快照另有 epoch/revision | 用可控钟复现；若成立采用可兼容的代次/序列设计，不直接删掉乱序防护 |
| 长生命周期的本机控制器订阅 | QamChargeLimit 的 controllerWatch 注册后没有插件级注销入口 | 用重复装卸的计数反例验证泄漏，之后单独加入可重入释放；不在状态审计中重构输入桥 |
| 正常停机等待长查询 | Rust 正常 shutdown 汇合 worker，异常读才中断已登记查询；宿主有超时升级 | 压测实际最大库下的停机延迟；不让优化查询取消误伤清理/硬件恢复 |

## 验证入口与证据

- [形式化验证](../verification/README.md)：六个独立模型、与源码对应的反例回放，以及 `/statechart` 生成的流程图。

- 宿主：`tests/test_native_host.py`；清理：`tests/storage_operations.test.mjs`、`tests/storage_clear.test.mjs`；航行桥：`tests/sailing_bridge.test.mjs`。
- 页面：`tests/browser/cases.json` 和 `tests/browser/suite.ts`，新增稳定功率跨 20 秒观测场景；完整目录要求 30 个命名场景，不允许缺项判绿。
- 业务状态：`backend-rs/src/*native_tests.rs`、`*parity_tests.rs`，以及 `tests/rust-parity.json` 的 185 用例映射。
- 最终完整运行使用新 run ID，并沿用现有覆盖率、身份、退出与清理门禁；原始回归结果保存在该轮 `test-results`。完整源包复验与真机、GitHub CI 是不同层次，必须分别报告。
- 本轮新增行为反例直接覆盖 F14、F15、F22、B01；其余条目由静态核查与既有回归支撑，不把测试覆盖率等同于全部事件排列已遍历。
- 审计清单和逐文件 SHA-256 在审计目录 `inventory.json`；所有运行/构建代码文件均列入，纯辅助模块不会虚增状态机数。

## 未执行的外部动作

没有修改真实数据库、硬件设置或 Decky Loader，没有部署、推送、tag 或发布。测试使用项目已有隔离边界；测试进程的退出和临时根目录清理由既有监督门禁核验。
