// Native Decky/Steam widgets are DOM controls; production pages remain unchanged.
import React, { forwardRef, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { host, navigate } from './decky-api';
export const GamepadButton = { DIR_LEFT: 1, DIR_RIGHT: 2, DIR_UP: 3, DIR_DOWN: 4, BUMPER_LEFT: 5, BUMPER_RIGHT: 6 };
export const NavEntryPositionPreferences = { FIRST: 0, LAST: 1, MAINTAIN_X: 2, MAINTAIN_Y: 3, PREFERRED_CHILD: 4 };
export const staticClasses = { Title: 'Title' };
export const QuickAccessTab = { Decky: 999 };
export const Router = {};
export const Navigation = { Navigate: navigate, NavigateBack: () => navigate('qam'), CloseSideMenus() {}, OpenQuickAccessMenu: (tab) => { host.qamReopened = tab; }, NavigateToExternalWeb: (url) => host.external.push(url) };
function text(node) { return typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join(' ') : node?.props ? text(node.props.children) : ''; }
function domProps(props) {
  return Object.fromEntries(Object.entries(props).filter(([key]) => ['id', 'role', 'title', 'style', 'tabIndex', 'disabled', 'onClick', 'onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel', 'onTouchStart'].includes(key) || key.startsWith('aria-') || key.startsWith('data-')));
}
function useNode(props, forwarded) {
  const ref = useRef(null);
  useEffect(() => {
    if (props.preferredFocus) ref.current?.focus({ preventScroll: true });
    else if (props.autoFocus && !ref.current?.contains(document.activeElement)) {
      (ref.current?.querySelector('[data-preferred="true"]') ?? ref.current)?.focus({ preventScroll: true });
    }
  }, [props.preferredFocus, props.autoFocus]);
  return [ref, node => { ref.current = node; if (typeof forwarded === 'function') forwarded(node); else if (forwarded) forwarded.current = node; }];
}
function keyboard(props, event) {
  const buttons = { ArrowLeft: 1, ArrowRight: 2, ArrowUp: 3, ArrowDown: 4 };
  if (buttons[event.key] && props.onGamepadDirection) props.onGamepadDirection({ detail: { button: buttons[event.key] }, preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation() });
  if (event.key === 'Enter' && (props.onOKButton || props.onActivate)) { event.preventDefault(); (props.onOKButton ?? props.onActivate)(event); }
  if (event.key === 'Escape') props.onCancel?.(event);
}
export const Focusable = forwardRef((props, forwarded) => {
  const [, ref] = useNode(props, forwarded);
  return <div {...domProps(props)} ref={ref} className={props.className} tabIndex={props.tabIndex ?? (props.onActivate || props.onOKButton || props.focusableIfEmpty ? 0 : -1)}
    role={props.role ?? (props.onActivate ? 'button' : undefined)} aria-label={props['aria-label'] ?? props.onOKActionDescription} data-preferred={props.preferredFocus || undefined}
    onClick={props.onClick ?? props.onActivate} onKeyDown={event => keyboard(props, event)}
    onFocus={event => props.onGamepadFocus?.(event)} onBlur={event => props.onGamepadBlur?.(event)}>{props.children}</div>;
});
export const DialogButton = forwardRef((props, ref) => <button {...domProps(props)} ref={ref} className={`DialogButton ${props.className ?? ''}`} onFocus={event => props.onGamepadFocus?.(event)} onKeyDown={event => { if (event.key === 'Escape') props.onCancel?.(event); }} type="button">{props.children}</button>);
export const DialogButtonSecondary = DialogButton;
export const ButtonItem = DialogButton;
export const DialogBody = ({ children, ...props }) => <div {...domProps(props)} className={props.className}>{children}</div>;
export const DialogHeader = ({ children, ...props }) => <h1 {...domProps(props)} className={props.className}>{children}</h1>;
export const PanelSection = ({ children }) => <section>{children}</section>;
export const PanelSectionRow = ({ children }) => <div className="PanelSectionRow">{children}</div>;
export const Field = forwardRef((props, ref) => <Focusable {...props} ref={ref} className={`Field ${props.className ?? ''}`} tabIndex={props.focusable ? 0 : -1}>
  <div className="fixture-field-label">{props.icon}{props.label}{props.description && <small>{props.description}</small>}</div><div>{props.children}</div>
</Focusable>);
export function Dropdown(props) {
  const selected = props.rgOptions.findIndex(option => option.data === props.selectedOption);
  return <select {...domProps(props)} value={String(selected)} onChange={event => props.onChange(props.rgOptions[Number(event.target.value)])}>
    {selected < 0 && <option value="-1">{text(props.strDefaultLabel)}</option>}
    {props.rgOptions.map((option, index) => <option key={index} value={String(index)}>{text(option.label)}</option>)}
  </select>;
}
export function Toggle(props) { return <input type="checkbox" role="switch" aria-label={props['aria-label']} checked={props.checked ?? props.value ?? props.bChecked ?? false} disabled={props.disabled} onChange={event => props.onChange?.(event.target.checked)} />; }
export function ToggleField(props) { return <label>{props.label}<Toggle {...props} aria-label={props.label} /><small>{props.description}</small></label>; }
export function TextField(props) {
  const input = <input {...domProps(props)} type={props.bIsPassword ? 'password' : 'text'} inputMode={props.mustBeNumeric ? 'numeric' : undefined} aria-label={props['aria-label'] ?? props.label} placeholder={props.placeholder} value={props.value ?? ''} disabled={props.disabled} onChange={event => props.onChange?.(event)} />;
  return props.label ? <label>{props.label}{input}</label> : input;
}
export function SliderField(props) { return <label>{props.label}<input type="range" aria-label={props.label} min={props.min} max={props.max} step={props.step} value={props.value} disabled={props.disabled} onInput={event => props.onChange(Number(event.currentTarget.value))} /></label>; }
function NativeModeTabs(props) {
  return <div className={props.className}><div role="tablist">{props.tabs.map(tab => <button key={tab.id} id={props.parentid + tab.id} role="tab" aria-selected={props.activeTab === tab.id} onClick={event => { if (!event.currentTarget.closest('[aria-disabled="true"]')) tab.footer.onActivate(); }}>{tab.title}</button>)}</div></div>;
}
NativeModeTabs.toString = () => '.TabRowTabs activeTab:';
function useNativeComposition() {}
useNativeComposition.toString = () => '.AddMinimumCompositionStateRequest( .RemoveMinimumCompositionStateRequest( .useEffect(';
export function findModuleExport(predicate) { return [NativeModeTabs, useNativeComposition].find(predicate); }
export function ConfirmModal(props) {
  return <div role="dialog" aria-modal="true" aria-label={props.strTitle}><h2>{props.strTitle}</h2><p>{props.strDescription}</p>
    <button onClick={() => { props.onOK?.(); props.closeModal?.(); }}>{props.strOKButtonText}</button>
    <button autoFocus onClick={() => { props.onCancel?.(); props.closeModal?.(); }}>{props.strCancelButtonText}</button></div>;
}
export function showModal(element) {
  const container = document.createElement('div'); container.className = 'fixture-modal'; document.body.append(container);
  const root = createRoot(container);
  const closeModal = () => { root.unmount(); container.remove(); };
  root.render(React.cloneElement(element, { closeModal }));
  return { Close: closeModal };
}
