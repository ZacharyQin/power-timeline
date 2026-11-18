# Fan

TLC reached 72 states and 178 steps. The chart draws 13 states and 21 arrows.
The chart does not draw 108 steps that stay in one chart state.

## PreserveNewManualTarget breaks
The shortest path has 6 steps:
0. 风扇由系统管理
1. 保存恢复记录: 已保存原控制方
2. 停止原服务: 核对服务停止
3. 确认 EC 自动且无冲突: 已登记接管
4. 写入前复核目标: 写入前已复核目标
5. 出现外部控制: 出现其他控制者
6. 写入最大转速: 最大转速覆盖了外部目标

## Rules that hold
JournalBeforeMaximum, RespectExternalOnRestore, AutomaticBeforeOS, NoDeadlock
