export const title = '存储清理与断连对账';
export function state(v) {
  if (v.violation.includes('oldTerminal')) return '旧终态覆盖了当前结果';
  if (v.view === 'terminal') return '回执已对账';
  if (v.view === 'unknown') return '结果未知并保留操作 ID';
  if (v.tracked === 0) return '等待清理确认';
  if (v.receipts[v.tracked] === 'finished') return '后端已登记终态';
  if (v.didDelete) return '正在登记清理结果';
  if (v.work !== 0) return v.charge === 'released' ? '充电控制已释放' : '清理已登记';
  return '已保存操作 ID';
}
export const step = (action) => ({
  Track: '确认并保存操作 ID', Begin: '写入持久回执', ReleaseCharge: '释放充电接管', Delete: '执行清理',
  Finish: '写入结果', Restart: '重启时标记中断', LateNull: '只读对账未查到回执',
  ReceiveTerminal: '收到事件或查到终态', LateTerminal: '先前操作的提交回包迟到', Abandon: '明确结束跟踪'
}[action] ?? action);
