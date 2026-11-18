export const title = '录制提交与快照发布';
export function state(v) {
  if (v.stage === 'inspected') return v.request === 'duplicate' ? '检测到重复样本' : v.request === 'continuous' ? '检测到连续样本' : '开始新采样段';
  if (v.stage === 'writing') return '事务写入中';
  if (v.stage === 'committed') return '已提交待发布';
  return v.count === 0 ? '等待首个样本' : '已发布并等待采样';
}
export const step = action => ({
  Inspect: '检查连续性', DropDuplicate: '跳过重复样本', BeginTransaction: '开始写入事务',
  Commit: '提交样本和有效区间', Rollback: '回滚并保留上一快照', Publish: '发布新修订号', Reset: '清空并切换录制代次',
}[action] ?? action);
