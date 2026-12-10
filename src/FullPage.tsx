import { DialogButtonSecondary, Focusable } from "@decky/ui";
import type { ReactNode } from "react";
import { FaExclamationTriangle, FaSyncAlt } from "react-icons/fa";
import { IconLabel, SemanticText } from "./components";
import { t } from "./i18n";

export function PageReading({ label, children, description, className = "", layout = "inline" }: {
  label: ReactNode;
  children?: ReactNode;
  description?: ReactNode;
  className?: string;
  layout?: "inline" | "below";
}) {
  return <div className={`pt-reading pt-reading-${layout} ${className}`}>
    <span className="pt-reading-label">{label}</span>
    {children !== undefined && <div className="pt-reading-value">{children}</div>}
    {description && <div className="pt-reading-description">{description}</div>}
  </div>;
}

export function PageQueryStatus({ loading, error, retry }: { loading: boolean; error: string | null; retry: () => void }) {
  return <>{loading && <p className="pt-muted" role="status"><IconLabel icon={FaSyncAlt}>{t("common.loading")}</IconLabel></p>}
    {error && <div className="pt-query-error" role="alert">
      <div><SemanticText role="error"><IconLabel icon={FaExclamationTriangle}>{t("common.queryFailed")}</IconLabel></SemanticText><p>{error}</p><small>{t("common.staleShown")}</small></div>
      <Focusable><DialogButtonSecondary className="pt-compact-button" onClick={retry}>{t("common.retry")}</DialogButtonSecondary></Focusable>
    </div>}</>;
}

export function FullPageStyles() {
  return <style>{`
    .pt-fullpage {
      container: pt-page / size;
      --pt-bg: #0b1018;
      --pt-border: rgba(255, 255, 255, 0.085);
      --pt-border-hi: rgba(255, 255, 255, 0.22);
      --pt-surface: rgba(255, 255, 255, 0.036);
      --pt-dark: rgba(6, 9, 14, 0.52);
      --pt-text: #eef3f8;
      --pt-text-2: #b9c6d6;
      --pt-muted: #8b9bb0;
      --pt-mint: #7bdcc5;
      --pt-cyan: #62d9f5;
      --pt-gold: #e6d58a;
      --pt-amber: #f2b179;
      --pt-coral: #ff6b3b;
      --pt-violet: #c2a5ff;
      --pt-blue: #78b9ff;
      background:
        radial-gradient(620px 360px at 14% 0%, rgba(123, 220, 197, 0.09), transparent 58%),
        radial-gradient(480px 320px at 90% 8%, rgba(98, 217, 245, 0.07), transparent 55%),
        var(--pt-bg);
      color: var(--pt-text);
      font-variant-numeric: tabular-nums;
    }
    .pt-fullpage .pt-page-frame { display: flex; width: 100%; height: 100%; min-width: 0; min-height: 0; }
    .pt-fullpage .pt-page-main { display: flex; flex-direction: column; flex: 1 1 0; min-width: 0; min-height: 0; }
    .pt-fullpage .pt-page-scroll { container: pt-scroll / size; flex: 1 1 0; min-width: 0; min-height: 0; overflow-y: auto; scrollbar-width: none; }
    .pt-fullpage .pt-page-scroll::-webkit-scrollbar { display: none; }
    .pt-fullpage .pt-page-content { box-sizing: border-box; padding: 7px 14px 7px; min-height: 100%; display: flex; flex-direction: column; }

    /* Left Rail */
    .pt-fullpage .pt-page-nav {
      box-sizing: border-box; width: 132px; flex: 0 0 132px; min-width: 0;
      display: flex; flex-direction: column; gap: 4px; padding: 10px 8px;
      background: linear-gradient(180deg, rgba(13, 18, 26, 0.94), rgba(9, 13, 20, 0.98));
      border-right: 1px solid rgba(255, 255, 255, 0.07);
    }
    .pt-fullpage .pt-page-nav > * { min-width: 0; }
    .pt-fullpage .pt-rail-brand { padding: 2px 6px 8px; display: flex; flex-direction: column; gap: 3px; }
    .pt-fullpage .pt-page-nav-title { margin: 0; font-size: 12px; line-height: 16px; font-weight: 800; color: #fff; letter-spacing: -0.2px; }
    .pt-fullpage .pt-rail-rec { display: inline-flex; align-items: center; gap: 5px; font-size: 9px; font-weight: 700; color: var(--pt-mint); }
    .pt-fullpage .pt-rail-rec.warn { color: var(--pt-amber); }
    .pt-fullpage .pt-rail-rec i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; box-shadow: 0 0 6px currentColor; display: inline-block; }
    .pt-fullpage .pt-rail-quota { font-size: 8px; color: #6e8096; font-weight: 600; margin-top: 1px; }

    .pt-fullpage button.DialogButton:is(:active, :enabled:active, :enabled:active:hover) {
      scale: none !important;
    }
    .pt-fullpage .pt-page-frame button.pt-compact-button.DialogButton,
    .pt-fullpage .pt-page-frame button.pt-compact-button.DialogButton:enabled,
    .pt-fullpage .pt-page-frame button.pt-compact-button.DialogButton:active,
    .pt-fullpage .pt-page-frame button.pt-compact-button.DialogButton:enabled:active,
    .pt-fullpage .pt-page-frame button.pt-compact-button.DialogButton:enabled:active:hover {
      box-sizing: border-box; width: auto; min-width: 0; min-height: 28px; padding: 4px 10px;
      font-size: 11px; line-height: 16px; font-weight: 700; border-radius: 8px; margin: 0;
      background: rgba(255, 255, 255, 0.055); color: #dbe5f0; border: 1px solid rgba(255, 255, 255, 0.11);
    }
    .pt-fullpage .pt-page-frame button.pt-compact-button.DialogButton:is(.gpfocus, :focus-visible, :hover, :active),
    .pt-fullpage .pt-page-frame button.pt-compact-button.DialogButton:enabled:active:hover {
      background: rgba(255, 255, 255, 0.11) !important;
      color: #fff !important;
      border-color: rgba(123, 220, 197, 0.85) !important;
      box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important;
    }
    .pt-fullpage .pt-page-frame .pt-page-nav button.pt-compact-button.DialogButton,
    .pt-fullpage .pt-page-frame .pt-page-nav button.pt-compact-button.DialogButton:enabled,
    .pt-fullpage .pt-page-frame .pt-page-nav button.pt-compact-button.DialogButton:active,
    .pt-fullpage .pt-page-frame .pt-page-nav button.pt-compact-button.DialogButton:enabled:active,
    .pt-fullpage .pt-page-frame .pt-page-nav button.pt-compact-button.DialogButton:enabled:active:hover {
      width: 100%; min-height: 32px; padding: 6px 8px; justify-content: flex-start; text-align: left;
      white-space: normal; overflow-wrap: anywhere; border-radius: 8px; font-size: 10.5px; line-height: 16px; margin: 0;
      background: transparent; border: 1px solid transparent; color: #9db0c4;
    }
    .pt-fullpage .pt-page-frame .pt-page-nav button.pt-compact-button.DialogButton:is(:hover, .gpfocus, :focus-visible, :active),
    .pt-fullpage .pt-page-frame .pt-page-nav button.pt-compact-button.DialogButton:enabled:active:hover {
      background: rgba(255, 255, 255, 0.08) !important; color: #fff !important;
      border-color: rgba(123, 220, 197, 0.85) !important;
      box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important;
    }
    .pt-fullpage .pt-page-frame .pt-page-nav button.pt-nav-current.DialogButton,
    .pt-fullpage .pt-page-frame .pt-page-nav button.pt-nav-current.DialogButton:enabled:active:hover {
      background: linear-gradient(90deg, rgba(123, 220, 197, 0.16), rgba(98, 217, 245, 0.06)) !important;
      border-color: rgba(123, 220, 197, 0.36) !important;
      color: #fff !important;
      box-shadow: inset 2.5px 0 0 var(--pt-mint) !important;
    }
    .pt-fullpage .pt-page-frame .pt-page-nav button.pt-nav-current.DialogButton:is(.gpfocus, :focus-visible) {
      border-color: rgba(123, 220, 197, 0.85) !important;
      box-shadow: inset 2.5px 0 0 var(--pt-mint), 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important;
    }
    .pt-fullpage .pt-rail-spacer { flex: 1 1 auto; }
    .pt-fullpage .pt-rail-mini {
      width: 100%; box-sizing: border-box; border-radius: 8px; padding: 7px 8px !important; min-height: 0 !important;
      background: rgba(255, 255, 255, 0.036) !important; border: 1px solid rgba(255, 255, 255, 0.085) !important;
      display: flex; flex-direction: column; gap: 4px; text-align: left;
    }
    .pt-fullpage .pt-rail-mini-top { display: flex; align-items: baseline; justify-content: space-between; width: 100%; }
    .pt-fullpage .pt-rail-mini-pct { font-size: 13px; font-weight: 850; color: var(--pt-mint); line-height: 1; }
    .pt-fullpage .pt-rail-mini-w { font-size: 9.5px; font-weight: 750; color: var(--pt-cyan); }
    .pt-fullpage .pt-rail-mini-bar { width: 100%; height: 3px; border-radius: 99px; background: rgba(255, 255, 255, 0.1); overflow: hidden; }
    .pt-fullpage .pt-rail-mini-fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, #5ccbb2, #7bdcc5); }
    .pt-fullpage .pt-rail-mini-foot { display: flex; justify-content: space-between; width: 100%; font-size: 8.5px; color: var(--pt-muted); font-weight: 600; }

    /* Header */
    .pt-fullpage .pt-page-header {
      box-sizing: border-box; display: flex; flex: 0 0 auto; align-items: center; justify-content: space-between;
      flex-wrap: wrap; gap: 6px 8px; min-height: 32px; padding: 4px 14px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }
    .pt-fullpage .pt-page-header-left { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .pt-fullpage .pt-page-dot { width: 6.5px; height: 6.5px; border-radius: 50%; flex: 0 0 6.5px; background: var(--pt-mint); box-shadow: 0 0 8px var(--pt-mint); }
    .pt-fullpage .pt-page-dot.cyan { background: var(--pt-cyan); box-shadow: 0 0 8px var(--pt-cyan); }
    .pt-fullpage .pt-page-dot.violet { background: var(--pt-violet); box-shadow: 0 0 8px var(--pt-violet); }
    .pt-fullpage .pt-page-dot.gold { background: var(--pt-gold); box-shadow: 0 0 8px var(--pt-gold); }
    .pt-fullpage .pt-page-heading { margin: 0; font-size: 14px !important; line-height: 20px !important; font-weight: 800; color: #fff; letter-spacing: -0.2px; }
    .pt-fullpage .pt-header-actions, .pt-fullpage .pt-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; min-width: 0; }
    .pt-fullpage .pt-page-frame button.pt-header-btn.DialogButton {
      box-sizing: border-box !important; width: auto !important; min-width: 0 !important;
      min-height: 26px !important; height: 26px !important; padding: 0 10px !important;
      font-size: 10.5px !important; line-height: 24px !important; font-weight: 700 !important;
      border-radius: 8px !important; display: inline-flex !important; align-items: center !important;
      justify-content: center !important; white-space: nowrap !important;
    }
    .pt-fullpage .pt-toolbar { margin-bottom: 8px; }

    /* Shared Demo v3 Card & Control Primitives */
    .pt-fullpage .pt-v3-card {
      border-radius: 10px; padding: 10px 11px;
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.044), rgba(255, 255, 255, 0.022));
      border: 1px solid var(--pt-border); min-width: 0; box-sizing: border-box;
    }
    .pt-fullpage .pt-v3-dark {
      border-radius: 8px; padding: 7px 9px;
      background: var(--pt-dark); border: 1px solid rgba(255, 255, 255, 0.07);
      min-width: 0; box-sizing: border-box;
    }
    .pt-fullpage .pt-v3-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 6px; }
    .pt-fullpage .pt-v3-title { font-size: 11px; font-weight: 750; color: #dde6f0; margin: 0; }
    .pt-fullpage .pt-v3-tag {
      display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 99px;
      font-size: 9px; font-weight: 700; white-space: nowrap;
      border: 1px solid rgba(255, 255, 255, 0.11); background: rgba(255, 255, 255, 0.05); color: #d5e0ec;
    }
    .pt-fullpage .pt-v3-tag.mint { background: rgba(123, 220, 197, 0.14); border-color: rgba(123, 220, 197, 0.42); color: var(--pt-mint); }
    .pt-fullpage .pt-v3-tag.cyan { background: rgba(98, 217, 245, 0.14); border-color: rgba(98, 217, 245, 0.42); color: var(--pt-cyan); }
    .pt-fullpage .pt-v3-tag.gold { background: rgba(230, 213, 138, 0.14); border-color: rgba(230, 213, 138, 0.42); color: var(--pt-gold); }
    .pt-fullpage .pt-v3-tag.amber { background: rgba(242, 177, 121, 0.16); border-color: rgba(242, 177, 121, 0.46); color: var(--pt-amber); }
    .pt-fullpage .pt-v3-tag.coral { background: rgba(255, 107, 59, 0.18); border-color: rgba(255, 107, 59, 0.48); color: #ff9c76; }
    .pt-fullpage .pt-v3-tag.violet { background: rgba(194, 165, 255, 0.14); border-color: rgba(194, 165, 255, 0.42); color: var(--pt-violet); }
    .pt-fullpage .pt-v3-divider { height: 1px; background: rgba(255, 255, 255, 0.07); margin: 2px 0; }
    .pt-fullpage .pt-v3-stack { display: flex; height: 7px; border-radius: 99px; overflow: hidden; background: rgba(255, 255, 255, 0.08); gap: 1.5px; }
    .pt-fullpage .pt-v3-stack > span { height: 100%; border-radius: 99px; display: block; }
    .pt-fullpage .pt-v3-legend { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 9px; color: var(--pt-text-2); align-items: center; }
    .pt-fullpage .pt-v3-legend > span { display: inline-flex; align-items: center; gap: 4px; }
    .pt-fullpage .pt-v3-legend i { width: 6px; height: 6px; border-radius: 2px; display: inline-block; flex-shrink: 0; }
    .pt-fullpage .pt-v3-kv-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 10px; }
    .pt-fullpage .pt-v3-kv-grid.cols-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    .pt-fullpage .pt-v3-kv { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
    .pt-fullpage .pt-v3-kv .k { font-size: 8.5px; color: var(--pt-muted); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .pt-fullpage .pt-v3-kv .v { font-size: 11px; font-weight: 780; color: #eef4fa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .pt-fullpage .pt-v3-seg {
      display: inline-flex; align-items: center; padding: 2px; border-radius: 99px;
      background: rgba(0, 0, 0, 0.42); border: 1px solid rgba(255, 255, 255, 0.09); gap: 2px;
    }
    .pt-fullpage .pt-v3-seg > div { flex: 0 0 auto; width: auto; min-width: 0; }
    .pt-fullpage .pt-v3-seg button.DialogButton {
      width: auto !important; min-width: 0 !important; white-space: nowrap !important;
      border: 0 !important; background: transparent !important; color: #8c9db2 !important;
      padding: 2px 8px !important; min-height: 21px !important; border-radius: 99px !important;
      font-size: 9.5px !important; line-height: 16px !important; font-weight: 700 !important; margin: 0 !important;
    }
    /* Shared QamChargeLimit slim glass rail styling inside FullPage */
    .pt-fullpage .pt-d-focus-item {
      width: 100%; box-sizing: border-box;
      border-radius: 10px; padding: 6px 7px; margin: 0;
      border: 1px solid transparent; outline: none; cursor: pointer;
      transition: border-color 0.14s ease, background 0.14s ease;
    }
    .pt-fullpage .pt-viz-block { display: flex; flex-direction: column; gap: 7px; width: 100%; min-width: 0; }
    .pt-fullpage .pt-viz-hdr {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      width: 100%; min-width: 0; font-size: 11px; color: #dde6f0; font-weight: 750;
    }
    .pt-fullpage .pt-d-focus-item:is(.gpfocus, .gpfocuswithin, :focus, :focus-visible) {
      border-color: rgba(255, 255, 255, 0.72); background: rgba(255, 255, 255, 0.055);
    }
    .pt-fullpage .pt-qam-charge-bar.is-editing {
      border-color: rgba(123, 220, 197, 0.85) !important; background: rgba(123, 220, 197, 0.08) !important;
    }
    .pt-fullpage .pt-d-kv {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      margin-bottom: 7px; font-size: 11px; color: #dde6f0; font-weight: 750;
    }
    .pt-fullpage .pt-qam-limit-right { display: inline-flex; align-items: center; gap: 6px; min-width: 0; font-size: 10px; }
    .pt-fullpage .pt-qam-limit-right b.mint { color: #7bdcc5; }
    .pt-fullpage .pt-qam-limit-right b.muted { color: #7c8da2; font-weight: 600; }
    .pt-fullpage .pt-mini-toggle {
      position: relative; display: inline-flex; align-items: center;
      width: 26px; height: 14px; border-radius: 99px; flex-shrink: 0;
      background: rgba(255, 255, 255, 0.16); border: 1px solid rgba(255, 255, 255, 0.14);
      cursor: pointer; transition: background 0.14s ease, border-color 0.14s ease;
    }
    .pt-fullpage .pt-mini-toggle.on { background: rgba(123, 220, 197, 0.34); border-color: rgba(123, 220, 197, 0.58); }
    .pt-fullpage .pt-mini-toggle input { position: absolute; inset: -4px; width: calc(100% + 8px); height: calc(100% + 8px); margin: 0; opacity: 0; cursor: pointer; z-index: 2; }
    .pt-fullpage .pt-mini-toggle i { width: 10px; height: 10px; border-radius: 50%; margin-left: 1.5px; background: #cdd8e4; box-shadow: 0 1px 3px rgba(0,0,0,0.5); transition: transform 0.14s ease, background 0.14s ease; }
    .pt-fullpage .pt-mini-toggle.on i { transform: translateX(11px); background: #7bdcc5; }
    .pt-fullpage .pt-native-rail {
      height: 16px; border-radius: 99px; background: rgba(255, 255, 255, 0.14);
      box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.55);
      position: relative; padding: 2px; display: flex; align-items: center;
      box-sizing: border-box; touch-action: pan-y; cursor: pointer; user-select: none;
    }
    .pt-fullpage .pt-native-fill { height: 100%; border-radius: 99px; background: rgba(123, 220, 197, 0.72); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28); transition: width 0.12s ease; }
    .pt-fullpage .pt-native-fill.low { background: rgba(229, 72, 77, 0.85); }
    .pt-fullpage .pt-native-fill.off { background: rgba(255, 255, 255, 0.22); box-shadow: none; }
    .pt-fullpage .pt-native-thumb { position: absolute; top: -2px; bottom: -2px; width: 6px; border-radius: 3px; background: rgba(255, 255, 255, 0.92); box-shadow: 0 1px 6px rgba(0, 0, 0, 0.65); transform: translateX(-50%); pointer-events: none; }
    .pt-fullpage .pt-native-thumb.editing { background: #fff; box-shadow: 0 0 0 2px rgba(123, 220, 197, 0.72), 0 1px 8px rgba(0, 0, 0, 0.75); }
    .pt-fullpage .pt-native-corridor {
      position: absolute; top: 2px; bottom: 2px; border-radius: 3px; pointer-events: none;
      background: repeating-linear-gradient(135deg, rgba(230, 213, 138, 0.28) 0 4px, rgba(230, 213, 138, 0.10) 4px 8px);
      border-left: 1.5px solid #e6d58a; border-right: 1.5px solid rgba(255, 255, 255, 0.55);
    }
    .pt-fullpage .pt-native-thumb.lower { background: #e6d58a; width: 4.5px; }
    .pt-fullpage .pt-rail-ticks { position: relative; height: 12px; margin-top: 4px; font-size: 8px; color: #78899e; font-variant-numeric: tabular-nums; }
    .pt-fullpage .pt-rail-ticks > span { position: absolute; top: 0; }
    .pt-fullpage .pt-page-frame .pt-v3-seg button.DialogButton.on,
    .pt-fullpage .pt-page-frame .pt-v3-seg button.DialogButton[aria-pressed="true"] {
      background: rgba(255, 255, 255, 0.16) !important; color: #fff !important;
    }
    .pt-fullpage .pt-page-frame .pt-v3-seg button.DialogButton:is(:hover, .gpfocus, :focus-visible, :active),
    .pt-fullpage .pt-page-frame .pt-v3-seg button.DialogButton:enabled:active:hover {
      background: rgba(255, 255, 255, 0.09) !important; border: 0 !important;
      box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.85) !important; color: #fff !important;
    }
    .pt-fullpage .pt-page-frame .pt-v3-seg button.DialogButton:is(.on, [aria-pressed="true"]):is(:hover, .gpfocus, :focus-visible, :active) {
      background: rgba(255, 255, 255, 0.2) !important;
    }
    /* Shared v3 pill switch (BatteryTimeline + SessionDetail) */
    .pt-fullpage .pt-chip-switch {
      position: relative; display: inline-flex; align-items: center; gap: 5px;
      padding: 3px 9px; border-radius: 99px; cursor: pointer; font-size: 9.8px; line-height: 16px; font-weight: 700;
      border: 1px solid rgba(255, 255, 255, 0.11); background: rgba(255, 255, 255, 0.045); color: #b8c6d6;
      white-space: nowrap; transition: all 0.14s ease;
    }
    .pt-fullpage .pt-chip-switch.on {
      background: rgba(123, 220, 197, 0.16); border-color: rgba(123, 220, 197, 0.48); color: var(--pt-mint);
    }
    .pt-fullpage .pt-chip-switch:is(:hover, .gpfocus, .gpfocuswithin, :focus-within) {
      border-color: rgba(123, 220, 197, 0.85); box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45); color: #fff; outline: none;
    }
    .pt-fullpage .pt-chip-switch i {
      width: 5.5px; height: 5.5px; border-radius: 50%; display: inline-block; flex-shrink: 0;
      background: #6f8096; transition: background 0.14s ease;
    }
    .pt-fullpage .pt-chip-switch.on i { background: var(--pt-mint); box-shadow: 0 0 6px var(--pt-mint); }
    .pt-fullpage .pt-chip-switch input {
      position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer;
    }

    /* Existing shared component refinements */
    .pt-fullpage .pt-license-row { min-width: 0; overflow-wrap: anywhere; align-items: center; }
    .pt-fullpage .pt-license-chevron { display: block; }
    .pt-fullpage .pt-control { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; min-width: 0; }
    .pt-fullpage .pt-control > span { font-size: 11px; line-height: 16px; color: var(--pt-text-2); font-weight: 650; }
    .pt-fullpage .pt-control > [role="combobox"] { width: auto; min-width: 0; max-width: 100%; min-height: 28px; box-sizing: border-box; font-size: 11px; }
    .pt-fullpage .pt-control .DialogDropDown_CurrentDisplay { white-space: normal; overflow-wrap: anywhere; }
    .pt-fullpage .pt-chart-cursor:not(.gpfocus):not(.gpfocuswithin):not(:focus-within) { background: transparent; }
    .pt-fullpage .pt-chart-panel {
      min-width: 0; padding: 8px 10px; border: 1px solid var(--pt-border); border-radius: 10px;
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.044), rgba(255, 255, 255, 0.022));
      box-sizing: border-box; display: flex; flex-direction: column;
    }
    .pt-fullpage .pt-muted { font-size: 10px; line-height: 15px; font-weight: 450; color: var(--pt-muted); margin: 3px 0; overflow-wrap: anywhere; }
    .pt-fullpage .pt-section-title { margin: 0 0 6px; font-size: 11px; line-height: 15px; font-weight: 750; color: #eef3f8; }
    .pt-fullpage .pt-inline-facts { display: flex; align-items: baseline; flex-wrap: wrap; gap: 5px 14px; font-size: 10.5px; line-height: 15px; font-variant-numeric: tabular-nums; }
    .pt-fullpage .pt-reading { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 4px 10px; margin: 4px 0; min-width: 0; font-variant-numeric: tabular-nums; }
    .pt-fullpage .pt-reading-below { display: block; }
    .pt-fullpage .pt-reading-label { font-size: 9.5px; line-height: 14px; color: var(--pt-muted); }
    .pt-fullpage .pt-reading-value { font-size: 12px; line-height: 17px; font-weight: 700; min-width: 0; overflow-wrap: anywhere; }
    .pt-fullpage .pt-reading-below .pt-reading-value { margin-top: 2px; }
    .pt-fullpage .pt-reading-description { flex-basis: 100%; font-size: 9.5px; line-height: 14px; color: var(--pt-muted); overflow-wrap: anywhere; }
    .pt-fullpage .pt-query-error {
      display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px;
      padding: 8px 12px; margin-bottom: 8px; border-radius: 8px;
      border: 1px solid rgba(255, 107, 59, 0.35); background: rgba(255, 107, 59, 0.1);
    }
    .pt-fullpage .pt-query-error p { margin: 2px 0; font-size: 11px; }
    .pt-fullpage .pt-query-error small { font-size: 10px; opacity: 0.78; }
    .pt-fullpage .pt-page-footer {
      display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px;
      margin-top: auto; padding-top: 8px;
    }
    .pt-fullpage .pt-page-footer .pt-muted { margin: 0; font-size: 10px; }
    .pt-fullpage .pt-page-frame button.pt-footer-link.DialogButton { min-height: 24px; padding: 2px 8px; font-size: 10px; }
    .pt-fullpage .pt-license-reader { display: flex; flex-direction: column; gap: 8px; }
    .pt-fullpage .pt-license-text { display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; border: 1px solid var(--pt-border); border-radius: 8px; background: var(--pt-dark); }
    .pt-fullpage .pt-license-paragraph { padding: 2px 0; }
    .pt-fullpage .pt-license-paragraph-text { white-space: pre-wrap; font-family: monospace; font-size: 11px; line-height: 16px; overflow-wrap: anywhere; }
    .pt-fullpage .pt-help-page section + section { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--pt-border); }
    .pt-fullpage .pt-help-page p { margin: 4px 0; font-size: 12px; line-height: 18px; color: var(--pt-text-2); }

    @container pt-page (min-width: 1040px) {
      .pt-fullpage .pt-page-nav {
        width: clamp(168px, 13.5cqi, 212px); flex: 0 0 clamp(168px, 13.5cqi, 212px);
        padding: 14px 11px; gap: 6px;
      }
      .pt-fullpage .pt-rail-brand { padding: 4px 8px 12px; gap: 4px; }
      .pt-fullpage .pt-page-nav-title { font-size: 15px; line-height: 20px; }
      .pt-fullpage .pt-rail-rec { font-size: 11px; gap: 6px; }
      .pt-fullpage .pt-rail-rec i { width: 6px; height: 6px; }
      .pt-fullpage .pt-rail-quota { font-size: 10px; }
      .pt-fullpage .pt-page-frame .pt-page-nav button.pt-compact-button.DialogButton,
      .pt-fullpage .pt-page-frame .pt-page-nav button.pt-compact-button.DialogButton:enabled:active:hover {
        min-height: 36px !important; padding: 8px 11px !important;
        font-size: 12.5px !important; line-height: 18px !important; border-radius: 10px !important;
      }
      .pt-fullpage .pt-rail-mini { padding: 10px 11px; border-radius: 10px; }
      .pt-fullpage .pt-rail-mini-row { font-size: 11px; }
      .pt-fullpage .pt-rail-mini-row b { font-size: 14px; }
      .pt-fullpage .pt-rail-mini-bar { height: 4px; margin: 6px 0; }
      .pt-fullpage .pt-page-header { padding: 10px 22px; min-height: 44px; }
      .pt-fullpage .pt-page-title { font-size: 15.5px; line-height: 22px; gap: 8px; }
      .pt-fullpage .pt-page-title i { width: 7px; height: 7px; }
      .pt-fullpage .pt-page-frame button.pt-header-btn.DialogButton {
        min-height: 32px !important; padding: 5px 14px !important; font-size: 12px !important;
      }
      .pt-fullpage .pt-page-content { padding: 12px 22px 14px; }
      .pt-fullpage .pt-v3-card { padding: 12px 14px; border-radius: 12px; }
      .pt-fullpage .pt-v3-title { font-size: 12.5px; }
      .pt-fullpage .pt-v3-tag { font-size: 11px; padding: 2.5px 9px; }
      .pt-fullpage .pt-v3-kv .k { font-size: 10.5px; }
      .pt-fullpage .pt-v3-kv .v { font-size: 13.5px; }
      .pt-fullpage .pt-v3-legend { font-size: 11px; gap: 6px 14px; }
      .pt-fullpage .pt-v3-legend i { width: 7px; height: 7px; }
      .pt-fullpage .pt-v3-seg { padding: 3px; gap: 3px; }
      .pt-fullpage .pt-v3-seg button.DialogButton {
        padding: 4px 12px !important; min-height: 27px !important; font-size: 11.5px !important; line-height: 18px !important;
      }
      .pt-fullpage .pt-chip-switch { padding: 5px 13px; font-size: 11.5px; gap: 7px; }
      .pt-fullpage .pt-muted { font-size: 11.5px; line-height: 17px; }
      .pt-fullpage .pt-section-title { font-size: 13px; line-height: 18px; }
      .pt-fullpage .pt-d-kv, .pt-fullpage .pt-viz-hdr { font-size: 13px; }
      .pt-fullpage .pt-qam-limit-right { font-size: 11.5px; }
      .pt-fullpage .pt-mini-toggle { width: 32px; height: 18px; }
      .pt-fullpage .pt-mini-toggle i { width: 13px; height: 13px; margin-left: 2px; }
      .pt-fullpage .pt-mini-toggle.on i { transform: translateX(13px); }
      .pt-fullpage .pt-d-focus-item { padding: 10px 12px; border-radius: 11px; }
      .pt-fullpage .pt-viz-block { gap: 11px; }
      .pt-fullpage .pt-native-rail { height: 18px; padding: 2.5px; }
      .pt-fullpage .pt-native-thumb { width: 8px; border-radius: 4px; top: -2.5px; bottom: -2.5px; }
      .pt-fullpage .pt-native-thumb.lower { width: 6px; }
      .pt-fullpage .pt-rail-ticks { height: 16px; margin-top: 6px; font-size: 10.5px; }
      .pt-fullpage .pt-page-footer .pt-muted { font-size: 11.5px; }
      .pt-fullpage .pt-page-frame button.pt-footer-link.DialogButton { min-height: 30px; padding: 4px 12px; font-size: 11.5px; }
    }
    @container pt-page (min-width: 1680px) {
      .pt-fullpage .pt-page-content > * { max-width: 1440px; width: 100%; margin-inline: auto; }
    }

    @container pt-page (max-width: 679px) {
      .pt-fullpage .pt-page-content { padding: 8px 10px 10px; }
      .pt-fullpage .pt-page-header { padding: 6px 10px; }
      .pt-fullpage .pt-page-frame { flex-direction: column; }
      .pt-fullpage .pt-page-nav {
        width: auto; flex: 0 0 auto; flex-direction: row; flex-wrap: wrap; align-items: center;
        border-right: 0; border-bottom: 1px solid var(--pt-border); padding: 6px 10px; gap: 4px;
      }
      .pt-fullpage .pt-rail-brand, .pt-fullpage .pt-rail-spacer, .pt-fullpage .pt-rail-mini { display: none; }
      .pt-fullpage .pt-page-frame .pt-page-nav button.pt-compact-button.DialogButton,
      .pt-fullpage .pt-page-frame .pt-page-nav button.pt-compact-button.DialogButton:enabled:active:hover { width: auto; min-height: 28px; padding: 4px 8px; }
      .pt-fullpage .pt-page-frame .pt-page-nav button.pt-nav-current.DialogButton,
      .pt-fullpage .pt-page-frame .pt-page-nav button.pt-nav-current.DialogButton:enabled:active:hover { box-shadow: inset 0 -2px 0 var(--pt-mint) !important; }
    }
  `}</style>;
}
