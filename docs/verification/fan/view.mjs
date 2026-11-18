export const title = '风扇接管与冲突恢复';
export function state(v) {
  if (v.violations.includes('takeover')) return '最大转速覆盖了外部目标';
  if (v.stage === 'conflict') return '已释放并保留外部控制';
  if (v.stage === 'released') return '已归还风扇控制';
  if (v.external) return '出现其他控制者';
  return ({ prepared: '风扇由系统管理', stopping: '已保存原控制方', inspect: '核对服务停止',
    writing: '已登记接管', checked: '写入前已复核目标', written: '等待写入结果', maximum: '最大转速已确认',
    restoring: '正在归还控制', automatic: 'EC 已恢复自动' })[v.stage];
}
export const step = (action) => ({ Prepare: '保存恢复记录', StopService: '停止原服务',
  VerifyStopped: '确认 EC 自动且无冲突', RecheckTarget: '写入前复核目标',
  WriteMax: '写入最大转速', Ready: '读回并确认',
  ExternalOwner: '出现外部控制', ObserveConflict: '停止接管', BeginRestore: '停机或休眠或失联',
  ResetEC: '设回 EC 自动', RestoreService: '恢复原 OS 服务', ReleaseEC: '保留 EC 自动' })[action] ?? action;
