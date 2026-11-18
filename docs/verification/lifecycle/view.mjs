export const title = '插件启动与停机';
export function state(v) {
  if (v.unload === 'done') return '已卸载';
  if (v.child === 'exited') return '进程已退出';
  if (v.server === 'ack') return '已收到停机回执';
  if (v.server === 'closed') return '工作线程与存储已关闭';
  if (v.unload === 'closing' || (v.startup === 'cancelling' && v.server !== 'work')) return '停机中';
  if (v.startup === 'failed') return '启动失败';
  if (v.startup === 'cancelled') return v.child === 'running' ? '启动已取消但子进程仍在' : '启动已取消';
  if (v.startup === 'cancellingSpawn') return '取消后等待进程创建结果';
  if (v.startup === 'cancelling') return '准备回收启动中的子进程';
  if (v.unload === 'waiting') return ({ spawning: '卸载等待创建进程', handshake: '卸载等待身份握手', ready: '启动已收口 正待停机' })[v.startup];
  if (v.startup === 'ready') return '后端就绪';
  return v.startup === 'spawning' ? '启动中' : '核对后端身份';
}
export const step = (action) => ({
  Spawn: '子进程启动', SpawnFailed: '启动未创建进程', Ready: '身份校验通过',
  RequestUnload: '请求卸载', CancelStartup: '启动任务被取消', StartShutdown: '发送停机请求',
  StartStartupCleanup: '取消后发送停机请求',
  CloseEngine: '关闭控制器与存储', Reply: '确认资源已关闭', ProcessExit: '等待到实际退出',
  ReturnUnload: '卸载完成',
}[action] ?? action);
