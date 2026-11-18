# Lifecycle

TLC reached 39 states and 90 steps. The chart draws 16 states and 24 arrows.
The chart does not draw 56 steps that stay in one chart state.

## StartupCancelReaps breaks
The shortest path has 2 steps:
0. 启动中
1. 子进程启动: 核对后端身份
2. 启动任务被取消: 启动已取消但子进程仍在

## UnloadReaps breaks
The shortest path has 4 steps:
0. 启动中
1. 请求卸载: 卸载等待创建进程
2. 子进程启动: 卸载等待身份握手
3. 启动任务被取消: 启动已取消但子进程仍在
4. 卸载完成: 已卸载

## Rules that hold
AckAfterClose, NoDeadlock
