export const title = '前端接收录制快照';
export function state(v) {
  if (v.epoch === 0) return v.pulled.e === 0 ? '等待首个快照' : '正在拉取首个快照';
  if (v.pulled.e === 0) return v.retired.length ? '显示新代次' : '显示当前代次';
  return v.eventAfterPull ? '拉取期间收到更新' : '已有快照并等待回包';
}
export const step = (action, from, to) => ({
  Event: '接受实时事件', PullStart: '开始拉取快照',
  PullFinish: from.epoch !== to.epoch ? '接受另一代次' : '按代次及修订号处理回包',
}[action] ?? action);
