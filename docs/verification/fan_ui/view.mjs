export const title = '风扇归因、提示粒度与多页面 UI 对齐';
export function state(v) {
  if (!v.uiOpen) return '面板关闭';
  if (v.phase === 'conflict') return `已礼让 (${v.reason}) · 按钮置灰`;
  if (v.phase === 'error') return `硬件或服务异常 (${v.reason}) · 按钮置灰`;
  if (v.phase === 'maximum') return '插件独占最大转速 (7300 RPM)';
  return '系统自动控温 (正常可调)';
}
export const step = (action) => ({
  OpenUi: '打开风扇面板',
  CloseUi: '关闭风扇面板',
  EnvChange: '系统或外部控制变更',
  PassivePoll: '后台 2 秒状态轮询',
  UserClickMaximum: '点击最大转速',
  UserClickAutomatic: '点击系统自动',
})[action] ?? action;
