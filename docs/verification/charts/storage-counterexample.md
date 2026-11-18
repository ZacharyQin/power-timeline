# Storage

TLC reached 472 states and 1804 steps. The chart draws 9 states and 32 arrows.
The chart does not draw 1202 steps that stay in one chart state.

## TerminalFence breaks
The shortest path has 6 steps:
0. 等待清理确认
1. 确认并保存操作 ID: 已保存操作 ID
2. 写入持久回执: 清理已登记
3. 重启时标记中断: 后端已登记终态
4. 收到事件或查到终态: 回执已对账
5. 确认并保存操作 ID: 已保存操作 ID
6. 先前操作的提交回包迟到: 旧终态覆盖了当前结果

## Rules that hold
JournalBeforeDelete, AtMostOnce, StatusFence, RestoreBeforeDelete, NoDeadlock
