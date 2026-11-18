export const title = '航行模式的充电接管与归还';
export function state(v) {
  if (v.stage === 'released') return v.native || v.hw === 'external' ? '已释放并保留外部设置' : '已归还充电控制';
  if (v.native || v.hw === 'external') return '检测到外部变更';
  if (v.owner === 'lost') return v.hw === 'lower' ? '失联待恢复充电上限' : '失联但上限尚未改动';
  return ({ native: '由 Steam 管理充电', journal: '已保存原上限', ready: '独立守护已就绪',
    locked: '已登记待写上限', written: '上限已写入待登记所有权', owned: '航行模式接管' })[v.stage];
}
export const step = (action) => ({ Prepare: '持久保存原设置', GuardReady: '独立守护确认就绪',
  JournalPending: '先写恢复记录', WriteLimit: '写入充电上限', CommitOwned: '读回成功并登记',
  OwnerLost: '宿主退出或心跳过期', NativeOverride: 'Steam 设置已变更', ExternalWrite: '检测到外部写入',
  Recover: '按恢复记录归还' })[action] ?? action;
