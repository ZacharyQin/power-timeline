import { useQuickAccessVisible } from "@decky/api";
import { DialogButton, Focusable, GamepadButton, Navigation } from "@decky/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QamDetailSheet } from "./QamDetailSheet";
import { QamHardwareStage } from "./QamHardwareStage";
import { QueryStatus, SemanticStyles, batteryStateText } from "./components";
import { useDocumentVisible } from "./data";
import { applyDevDevicePreview, cycleDevDevicePreview, setDevDevicePreview, useDevDevicePreview } from "./devPreview";
import { getPowerBand } from "./displaySemantics";
import { useQamSession, useQamUi, useTelemetry } from "./effectRuntime";
import { setLocale, t, useLocale } from "./i18n";
import { getLocaleLabel, LanguageTranslateIcon, LOCALE_FLAGS, LOCALE_ROWS } from "./LocaleFlags";
import { powerApp } from "./liveRuntime";
import { findScrollContainer, useRightStickScroll } from "./rightStickScroll";
import { deriveKpiRail, deriveStageModel, fmtTemp, type NavDir } from "./qamHardwareState";
import { navigateToPowerTimeline } from "./nativeCompat";
import { updateView } from "./viewState";

type DeepPage = "timeline" | "temperature" | "games" | "flow" | "power" | "gamepad" | "settings" | "fan";

function openPage(page: DeepPage) {
  if (page === "fan") {
    updateView({ page: "temperature", hardwareProbe: "fan", focus: "nav", fromQam: true });
  } else {
    updateView({
      page,
      ...(page === "temperature" ? { hardwareProbe: "overview" } : {}),
      focus: "nav",
      fromQam: true,
    });
  }
  navigateToPowerTimeline("/power-timeline", (path) => Navigation.Navigate(path));
  Navigation.CloseSideMenus();
}

function focusElement(el: HTMLElement | null) {
  if (!el) return;
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }
}

const QAM_STYLES = `
.pt-qam-v9 { display: flex; flex-direction: column; gap: 8px; padding: 6px 8px 14px; color: #eef3f8; }
.pt-qam-nav {
  position: relative;
  display: grid; grid-template-columns: 34px minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) 30px;
  align-items: stretch; gap: 4px; margin-top: 2px;
}
.pt-qam-v9 .pt-qam-nav button.DialogButton.pt-nav-pill,
.pt-qam-v9 .pt-qam-nav button.pt-nav-pill {
  width: 100% !important; min-width: 0 !important; min-height: 26px !important; height: 26px !important;
  padding: 0 5px !important; margin: 0 !important; border-radius: 7px !important;
  font-size: 10.5px !important; font-weight: 700 !important; line-height: 24px !important;
  white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important;
  background: rgba(255,255,255,0.06) !important; color: #cdd8e4 !important; border: 1px solid rgba(255,255,255,0.12) !important;
  box-sizing: border-box !important; transition: background 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease !important;
}
.pt-qam-v9 .pt-qam-nav button.DialogButton.pt-flag-trigger,
.pt-qam-v9 .pt-qam-nav button.pt-flag-trigger {
  width: 34px !important; min-width: 34px !important; padding: 0 !important;
  display: inline-flex !important; align-items: center !important; justify-content: center !important;
}
.pt-qam-v9 .pt-qam-nav button.DialogButton.pt-flag-trigger {
  color: #cdd8e4 !important;
}
.pt-qam-v9 .pt-qam-nav button.DialogButton.pt-flag-trigger.active {
  color: #7bdcc5 !important;
  background: rgba(123,220,197,0.16) !important; border-color: rgba(123,220,197,0.62) !important;
}
.pt-qam-v9 .pt-qam-nav button.DialogButton.pt-haptics-toggle,
.pt-qam-v9 .pt-qam-nav button.pt-haptics-toggle {
  width: 30px !important; min-width: 30px !important; padding: 0 !important;
  display: inline-flex !important; align-items: center !important; justify-content: center !important;
  color: #7c8da2 !important;
}
.pt-qam-v9 .pt-qam-nav button.DialogButton.pt-haptics-toggle.on,
.pt-qam-v9 .pt-qam-nav button.pt-haptics-toggle.on {
  color: #7bdcc5 !important;
  background: rgba(123,220,197,0.14) !important;
  border-color: rgba(123,220,197,0.46) !important;
}
.pt-qam-v9 .pt-qam-nav button.pt-haptics-toggle svg {
  display: block; width: 15px; height: 15px; flex-shrink: 0;
}
.pt-qam-v9 .pt-qam-nav button.pt-flag-trigger svg {
  display: block; width: 15px; height: 15px; flex-shrink: 0;
}
.pt-qam-v9 .pt-qam-nav button.DialogButton.pt-nav-pill:is(.gpfocus, :focus, :focus-visible, :hover),
.pt-qam-v9 .pt-qam-nav button.pt-nav-pill:is(.gpfocus, :focus, :focus-visible, :hover),
.pt-qam-v9 .pt-qam-nav button.DialogButton.pt-flag-opt:is(.gpfocus, :focus, :focus-visible, :hover),
.pt-qam-v9 .pt-qam-nav button.pt-flag-opt:is(.gpfocus, :focus, :focus-visible, :hover) {
  background: rgba(255,255,255,0.2) !important;
  color: #ffffff !important;
  border-color: rgba(255,255,255,0.92) !important;
  box-shadow: 0 0 0 1.5px rgba(123,220,197,0.6) !important;
}
.pt-qam-v9 .pt-qam-nav.lang-open button[data-qam-nav],
.pt-qam-v9 .pt-qam-nav.lang-open button[data-qam-haptics-toggle] {
  opacity: 0.35 !important; pointer-events: none !important;
}
.pt-qam-lang-overlay {
  position: absolute; left: 0; right: 0; bottom: calc(100% + 6px); z-index: 18;
  display: flex; flex-direction: column; gap: 5px;
  padding: 7px 7px 7px; border-radius: 10px; box-sizing: border-box;
  background: rgba(9, 14, 22, 0.97);
  border: 1px solid rgba(123, 220, 197, 0.48);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.62), 0 0 0 1px rgba(255, 255, 255, 0.04) inset;
}
.pt-qam-lang-head {
  display: flex; align-items: center; justify-content: space-between; gap: 6px;
  padding: 0 2px; font-size: 8.6px; font-weight: 700; color: #8fa5bc; letter-spacing: 0.02em;
}
.pt-qam-lang-head-title {
  display: inline-flex; align-items: center; gap: 4.5px; color: #cbe6df;
}
.pt-qam-lang-head-cur {
  color: #7bdcc5; font-weight: 750;
}
.pt-qam-lang-tray {
  display: flex; flex-direction: column; gap: 4px; width: 100%; box-sizing: border-box;
}
.pt-qam-lang-row {
  display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; width: 100%;
}
.pt-qam-lang-row[data-cols="3"] {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.pt-qam-v9 .pt-qam-nav button.DialogButton.pt-flag-opt,
.pt-qam-v9 .pt-qam-nav button.pt-flag-opt {
  width: 100% !important; min-width: 0 !important;
  min-height: 24px !important; height: 24px !important; padding: 0 4px !important; margin: 0 !important;
  border-radius: 6px !important; box-sizing: border-box !important;
  display: inline-flex !important; align-items: center !important; justify-content: center !important; gap: 3.5px !important;
  font-size: 9.4px !important; font-weight: 700 !important; line-height: 22px !important;
  white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important;
  color: #cdd8e4 !important;
  background: rgba(255, 255, 255, 0.055) !important; border: 1px solid rgba(255, 255, 255, 0.11) !important;
}
.pt-qam-v9 .pt-qam-nav button.DialogButton.pt-flag-opt.is-current,
.pt-qam-v9 .pt-qam-nav button.pt-flag-opt.is-current {
  color: #9df0dc !important;
  background: rgba(42, 167, 140, 0.2) !important;
  border-color: rgba(123, 220, 197, 0.54) !important;
}
.pt-qam-opt-dot {
  width: 4px; height: 4px; border-radius: 50%; flex-shrink: 0;
  background: #7bdcc5; box-shadow: 0 0 5px rgba(123, 220, 197, 0.75);
}
.pt-dev-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 5px;
  padding: 3px 6px; border-radius: 8px;
  background: rgba(242, 177, 121, 0.09); border: 1px dashed rgba(242, 177, 121, 0.44);
}
.pt-dev-bar-left { display: flex; align-items: center; gap: 5px; min-width: 0; font-size: 9.6px; font-weight: 700; color: #f7cfa8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pt-dev-badge { padding: 1px 4px; border-radius: 4px; background: rgba(242, 177, 121, 0.22); border: 1px solid rgba(242, 177, 121, 0.5); color: #ffd9b3; font-size: 8.2px; font-weight: 800; letter-spacing: 0.04em; flex-shrink: 0; }
.pt-dev-bar-btns { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.pt-qam-v9 .pt-dev-bar button.DialogButton.pt-dev-btn,
.pt-qam-v9 .pt-dev-bar button.pt-dev-btn {
  width: auto !important; min-width: 0 !important; min-height: 20px !important; height: 20px !important;
  padding: 0 7px !important; margin: 0 !important; border-radius: 5px !important;
  font-size: 9.2px !important; font-weight: 700 !important; line-height: 18px !important;
  white-space: nowrap !important; background: rgba(242, 177, 121, 0.16) !important;
  color: #ffe2c2 !important; border: 1px solid rgba(242, 177, 121, 0.4) !important; box-sizing: border-box !important;
}
.pt-qam-v9 .pt-dev-bar button.DialogButton.pt-dev-btn:is(.gpfocus, :focus, :focus-visible, :hover),
.pt-qam-v9 .pt-dev-bar button.pt-dev-btn:is(.gpfocus, :focus, :focus-visible, :hover) {
  background: rgba(242, 177, 121, 0.32) !important; color: #ffffff !important;
  border-color: #ffd9b3 !important; box-shadow: 0 0 0 1.5px rgba(242, 177, 121, 0.55) !important;
}
.pt-kpi-row { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
.pt-kpi-box {
  border-radius: 10px; padding: 6px 9px; background: rgba(255,255,255,0.04);
  border: 1px solid rgba(255,255,255,0.1); display: flex; flex-direction: column; gap: 2px;
}
.pt-kpi-box.warn { border-color: rgba(242,177,121,0.45); background: rgba(242,177,121,0.06); }
.pt-kpi-top { display: flex; align-items: baseline; justify-content: space-between; gap: 4px; }
.pt-kpi-val { font-size: 18px; font-weight: 800; line-height: 1.05; font-variant-numeric: tabular-nums; }
.pt-kpi-sub { font-size: 10px; font-weight: 600; color: #8c9aad; font-variant-numeric: tabular-nums; }
.pt-kpi-lbl { font-size: 9.8px; color: #7e8da1; display: flex; justify-content: space-between; gap: 4px; }
.pt-hw-stage-wrap { outline: none; border-radius: 10px; }
.pt-hw-stage { position: relative; width: 100%; transition: height 0.24s cubic-bezier(0.22, 1, 0.36, 1); }
.pt-hw-stage[data-active="0"], .pt-hw-stage[data-active="0"] * { animation-play-state: paused !important; }
.pt-top-ext-host { position: absolute; top: 0; left: 0; width: 100%; pointer-events: none; z-index: 2; transition: opacity 0.2s ease, transform 0.24s cubic-bezier(0.22, 1, 0.36, 1); }
.pt-top-ext-host.hidden { opacity: 0; transform: translateY(-6px); }
.pt-deck-box { position: absolute; top: 0; left: 0; width: 100%; z-index: 1; will-change: transform; transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1); }
.pt-deck-layer { position: absolute; pointer-events: none; user-select: none; }
.pt-deck-hw { inset: 0; width: 100%; height: 100%; object-fit: contain; filter: drop-shadow(0 6px 12px rgba(0,0,0,0.55)); }
.pt-deck-fan { left: 41.38%; top: 15.64%; width: 16.07%; height: 40.42%; object-fit: contain; }
.pt-deck-rotor { left: 43.99%; top: 21.93%; width: 11.13%; height: 27.56%; object-fit: contain; transform-origin: 50% 50%; animation: ptSpinCCW 2.2s linear infinite; }
@keyframes ptSpinCCW { from { transform: rotate(0deg); } to { transform: rotate(-360deg); } }
.pt-stage-svg { display: block; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
.pt-deck-overlay-svg { position: absolute; inset: 0; z-index: 2; }
.pt-hid-svg { position: absolute; inset: 0; z-index: 3; }
.pt-stage-svg .pt-hit { pointer-events: all; cursor: pointer; }
.pt-svg-stroke { paint-order: stroke; stroke: rgba(12,16,22,0.88); stroke-width: 2.2px; }
@keyframes ptFlow { from { stroke-dashoffset: 16; } to { stroke-dashoffset: 0; } }
@keyframes ptFlowRev { from { stroke-dashoffset: 0; } to { stroke-dashoffset: 16; } }
.pt-flow-dash { stroke-dasharray: 4 4; animation: ptFlow 1.1s linear infinite; }
.pt-flow-rev { stroke-dasharray: 4 4; animation: ptFlowRev 1.1s linear infinite; }
.pt-spring-reticle {
  position: absolute; top: 0; left: 0; pointer-events: none; z-index: 10;
  will-change: transform, width, height, opacity;
  filter: drop-shadow(0 0 4px rgba(255,255,255,0.85));
  transition: transform 0.32s cubic-bezier(0.22, 1.32, 0.36, 1), width 0.32s cubic-bezier(0.22, 1.32, 0.36, 1), height 0.32s cubic-bezier(0.22, 1.32, 0.36, 1), opacity 0.18s ease, filter 0.18s ease;
}
.pt-spring-reticle.layout-sync { transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), width 0.24s cubic-bezier(0.22, 1, 0.36, 1), height 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease, filter 0.18s ease; }
.pt-spring-reticle.instant { transition: none !important; }
.pt-spring-reticle.dimmed { opacity: 0.36; filter: none; }
.pt-spring-reticle .rc { position: absolute; width: 7.5px; height: 7.5px; border-color: #ffffff; border-style: solid; border-width: 0; border-radius: 1px; }
.pt-spring-reticle .tl { top: 0; left: 0; border-top-width: 1.8px; border-left-width: 1.8px; }
.pt-spring-reticle .tr { top: 0; right: 0; border-top-width: 1.8px; border-right-width: 1.8px; }
.pt-spring-reticle .bl { bottom: 0; left: 0; border-bottom-width: 1.8px; border-left-width: 1.8px; }
.pt-spring-reticle .br { bottom: 0; right: 0; border-bottom-width: 1.8px; border-right-width: 1.8px; }
.pt-hid-fade { opacity: 0; transition: opacity 0.085s ease-out; }
.pt-hid-fade.active { opacity: 1; }
.pt-hid-stick-ring { stroke: #62d9f5; stroke-width: 1.25; transition: stroke 0.09s ease-out, stroke-width 0.09s ease-out; }
.pt-hid-stick.l3-down .pt-hid-stick-ring { stroke: #ffffff; stroke-width: 1.8; }
.pt-hid-stick-wrap { will-change: transform; transition: transform 0.115s cubic-bezier(0.22, 1, 0.36, 1); }
.pt-hid-stick-dot { fill: #62d9f5; transform-box: fill-box; transform-origin: center; transform: scale(1); transition: transform 0.09s ease-out, fill 0.09s ease-out; }
.pt-hid-stick.l3-down .pt-hid-stick-dot { fill: #ffffff; transform: scale(1.53); }
.pt-hid-trig-fill { will-change: transform; transition: transform 0.095s cubic-bezier(0.22, 1, 0.36, 1); }
.pt-hid-tpad-box { fill: rgba(123,220,197,0.06); stroke: rgba(123,220,197,0.52); stroke-width: 1.15; transition: fill 0.095s ease-out, stroke 0.095s ease-out, stroke-width 0.095s ease-out; }
.pt-hid-tpad.pressed .pt-hid-tpad-box { fill: rgba(123,220,197,0.24); stroke: #ffffff; stroke-width: 1.7; }
.pt-hid-tpad-cursor { will-change: transform; transition: transform 0.09s cubic-bezier(0.22, 1, 0.36, 1); }
.pt-hid-tpad-cursor.no-trans { transition: none !important; }
.pt-hid-tpad-dot { fill: #7bdcc5; transform-box: fill-box; transform-origin: center; transform: scale(1); transition: transform 0.09s ease-out, fill 0.09s ease-out; }
.pt-hid-tpad.pressed .pt-hid-tpad-dot { fill: #ffffff; transform: scale(1.45); }
.pt-hid-tpad-halo { opacity: 1; transition: opacity 0.085s ease-out; }
.pt-hid-tpad.pressed .pt-hid-tpad-halo { opacity: 0; }
.pt-hid-tpad-ripple { opacity: 0; transform-box: fill-box; transform-origin: center; }
@keyframes ptPadRipple { from { transform: scale(0.5); opacity: 0.9; } to { transform: scale(1.55); opacity: 0; } }
.pt-hid-tpad.pressed .pt-hid-tpad-ripple { animation: ptPadRipple 0.55s ease-out infinite; }

.pt-sheet {
  border-radius: 14px;
  padding: 10px 12px 12px;
  background: linear-gradient(180deg, rgba(255,255,255,0.068) 0%, rgba(255,255,255,0.028) 100%);
  border: 1px solid rgba(255,255,255,0.1);
  box-shadow: 0 10px 26px rgba(0,0,0,0.34), inset 0 1px 0 rgba(255,255,255,0.09);
  display: flex; flex-direction: column;
  outline: none;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.pt-sheet.in-detail {
  border-color: rgba(255,255,255,0.58);
  box-shadow: 0 10px 30px rgba(0,0,0,0.45), 0 0 0 1px rgba(255,255,255,0.22), inset 0 1px 0 rgba(255,255,255,0.16);
}
.pt-sh-top {
  height: 32px; min-height: 32px; max-height: 32px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: space-between;
  padding-bottom: 7px; margin-bottom: 10px;
  border-bottom: 1px solid rgba(255,255,255,0.08); gap: 6px;
}
.pt-sh-title {
  display: flex; align-items: center; gap: 6px;
  font-size: 12.5px; font-weight: 700; color: #ffffff;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0;
}
.pt-sh-dot {
  width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0;
  background: #7bdcc5; box-shadow: 0 0 8px rgba(123,220,197,0.75);
}
.pt-sh-dot.blue { background: #62d9f5; box-shadow: 0 0 8px rgba(98,217,245,0.75); }
.pt-sh-dot.gold { background: #e6d58a; box-shadow: 0 0 8px rgba(230,213,138,0.75); }
.pt-sh-dot.warn { background: #f2b179; box-shadow: 0 0 8px rgba(242,177,121,0.75); }
.pt-sh-dot.violet { background: #c2a5ff; box-shadow: 0 0 8px rgba(194,165,255,0.75); }
.pt-sh-actions { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
.pt-sh-spec-tag {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 9.2px; font-weight: 700;
  padding: 2px 6px; border-radius: 5px;
  background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.1);
  color: #a6b7ca; white-space: nowrap; flex-shrink: 0;
}
.pt-sh-spec-tag.mint { background: rgba(123,220,197,0.13); border-color: rgba(123,220,197,0.3); color: #7bdcc5; }
.pt-sh-spec-tag.blue { background: rgba(98,217,245,0.13); border-color: rgba(98,217,245,0.3); color: #84e0f8; }
.pt-sh-spec-tag.gold { background: rgba(230,213,138,0.14); border-color: rgba(230,213,138,0.32); color: #e6d58a; }
.pt-sh-spec-tag.warn { background: rgba(242,177,121,0.18); border-color: rgba(242,177,121,0.45); color: #f2b179; }
.pt-qam-v9 .pt-sh-actions button.DialogButton.pt-sh-link,
.pt-qam-v9 .pt-sh-actions button.pt-sh-link {
  width: auto !important; min-width: 0 !important; min-height: 21px !important; height: 21px !important;
  padding: 0 7px !important; margin: 0 !important; font-size: 10px !important; font-weight: 600 !important;
  line-height: 21px !important; white-space: nowrap !important; border-radius: 6px !important;
  background: rgba(123,220,197,0.14) !important; color: #8af5d8 !important; box-sizing: border-box !important;
}
.pt-sh-body { display: flex; flex-direction: column; gap: 10px; }

/* Demo v9 GALILEO Asymmetric Split */
.pt-gal-split { display: grid; grid-template-columns: 94px 1px 1fr; gap: 8px; align-items: center; }
.pt-gal-left { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.pt-gal-lbl { font-size: 9.2px; color: #7f91a6; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pt-gal-big {
  font-size: 25px; font-weight: 800; line-height: 1.02;
  color: #ffffff; letter-spacing: -0.7px; font-variant-numeric: tabular-nums;
}
.pt-gal-big.md { font-size: 19px; letter-spacing: -0.4px; }
.pt-gal-big span { font-size: 11px; color: #8eb2d4; margin-left: 1px; font-weight: 700; }
.pt-gal-sub {
  font-size: 9.2px; color: #7bdcc5; font-weight: 600; margin-top: 1px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.pt-gal-sub.blue { color: #78cdf8; }
.pt-gal-sub.gold { color: #e6d58a; }
.pt-gal-sub.warn { color: #f2b179; }
.pt-gal-sub.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 9.5px; color: #7bdcc5; }
.pt-gal-div {
  width: 1px; height: 52px;
  background: linear-gradient(180deg, rgba(255,255,255,0.03), rgba(255,255,255,0.16), rgba(255,255,255,0.03));
}
.pt-gal-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px 6px; }
.pt-gal-kv { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.pt-gal-kv span { font-size: 8.8px; color: #7c8da2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pt-gal-kv b {
  font-size: 10.6px; font-weight: 700; color: #eef4fa;
  font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.pt-gal-kv b.mint { color: #7bdcc5; }
.pt-gal-kv b.gold { color: #e6d58a; }
.pt-gal-kv b.warn { color: #f2b179; }
.pt-gal-kv b.blue { color: #7cdcf7; }
.pt-gal-kv b.muted { color: #8c9aad; }

/* Demo v9 Fan Segmented Pills & Full Multi-Curve Box */
.pt-fan-control { display: flex; flex-direction: column; gap: 10px; }
.pt-seg-btns { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.pt-qam-v9 button.DialogButton.pt-seg,
.pt-qam-v9 button.pt-seg {
  width: 100% !important; min-width: 0 !important; min-height: 28px !important; height: 28px !important;
  padding: 0 8px !important; margin: 0 !important; border-radius: 99px !important;
  font-size: 11px !important; font-weight: 700 !important; line-height: 28px !important;
  text-align: center !important; white-space: nowrap !important;
  background: rgba(255,255,255,0.08) !important; color: #8c9aad !important;
  border: 1px solid transparent !important; box-sizing: border-box !important;
}
.pt-qam-v9 button.DialogButton.pt-seg.on,
.pt-qam-v9 button.pt-seg.on {
  background: rgba(255,255,255,0.22) !important; color: #ffffff !important;
  border-color: rgba(255,255,255,0.28) !important;
}
.pt-qam-v9 button.DialogButton.pt-seg:not(:disabled):focus,
.pt-qam-v9 button.pt-seg:not(:disabled):focus {
  border-color: rgba(255,255,255,0.78) !important;
}
.pt-qam-v9 button.DialogButton.pt-seg:disabled,
.pt-qam-v9 button.pt-seg:disabled {
  opacity: 0.42 !important;
  cursor: not-allowed !important;
  background: rgba(255,255,255,0.04) !important;
  color: #6e7d90 !important;
  border-color: rgba(255,255,255,0.06) !important;
  box-shadow: none !important;
}
.pt-fan-notice {
  display: flex; align-items: flex-start; gap: 6px;
  padding: 7px 9px; border-radius: 9px;
  font-size: 9.8px; line-height: 1.38; font-weight: 600;
}
.pt-fan-notice.info {
  background: rgba(98,217,245,0.09); border: 1px solid rgba(98,217,245,0.28); color: #bfeef9;
}
.pt-fan-notice.warn {
  background: rgba(242,177,121,0.11); border: 1px solid rgba(242,177,121,0.34); color: #ffd4ad;
}
.pt-full-curve-box {
  border-radius: 10px; background: rgba(0,0,0,0.28); border: 1px solid rgba(255,255,255,0.06);
  padding: 7px 8px 5px; display: flex; flex-direction: column; gap: 4px; outline: none;
}
.pt-full-curve-box.gpfocus,
.pt-full-curve-box.gpfocuswithin,
.pt-full-curve-box:focus,
.pt-full-curve-box:focus-visible { border-color: rgba(255,255,255,0.72); background: rgba(255,255,255,0.055); }
.pt-curve-legend {
  display: flex; align-items: center; justify-content: space-between;
  font-size: 9.2px; color: #8c9aad;
}
.pt-curve-legend span { display: inline-flex; align-items: center; gap: 4px; opacity: 0.72; }
.pt-curve-legend span.on { color: #eef4fa; font-weight: 700; opacity: 1; }
.pt-curve-legend i { display: inline-block; width: 10px; height: 2px; border-radius: 1px; }
.pt-curve-svg { width: 100%; height: 96px; display: block; }

/* Viz blocks, stacked progress tracks, bullet marker, legends, signal meters, lanes, pills */
.pt-viz-block { display: flex; flex-direction: column; gap: 5px; }
.pt-viz-hdr { display: flex; align-items: center; justify-content: space-between; font-size: 9.8px; color: #8b9bad; font-weight: 600; gap: 6px; }
.pt-viz-hdr b { color: #eef4fa; font-variant-numeric: tabular-nums; white-space: nowrap; }
.pt-stack-track {
  height: 10px; border-radius: 99px; background: rgba(0,0,0,0.42);
  overflow: hidden; display: flex; gap: 1.5px; padding: 1.5px; position: relative;
}
.pt-stack-track.thin { height: 6px; }
.pt-stack-seg { height: 100%; border-radius: 2px; min-width: 2px; }
.pt-bullet-marker {
  position: absolute; top: 0; bottom: 0; width: 2px;
  background: #ffffff; box-shadow: 0 0 6px #ffffff;
}
.pt-legend-row { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 9px; color: #8c9aad; }
.pt-legend-item { display: inline-flex; align-items: center; gap: 3.5px; font-variant-numeric: tabular-nums; }
.pt-legend-item i { width: 6.5px; height: 6.5px; border-radius: 2px; display: inline-block; }
.pt-legend-item b { color: #e2ecf6; font-weight: 600; }
.pt-sig-row { display: flex; align-items: flex-end; gap: 7px; }
.pt-sig-meter { display: flex; align-items: flex-end; gap: 3px; height: 22px; padding-bottom: 2px; }
.pt-sig-meter i { width: 4.5px; border-radius: 2px; background: rgba(255,255,255,0.14); display: block; }
.pt-sig-meter i.on { background: #7bdcc5; box-shadow: 0 0 6px rgba(123,220,197,0.5); }
.pt-g-lanes { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; }
.pt-g-lane { height: 8px; border-radius: 3px; background: rgba(255,255,255,0.1); }
.pt-g-lane.on { background: linear-gradient(90deg, #62d9f5, #7bdcc5); box-shadow: 0 0 8px rgba(98,217,245,0.35); }
.pt-g-lane.warn { background: #f2b179; }
.pt-d-focus-item {
  border-radius: 10px; padding: 6px 7px; margin: -6px -7px;
  border: 1px solid transparent; outline: none; cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.pt-d-focus-item.gpfocus,
.pt-d-focus-item.gpfocuswithin,
.pt-d-focus-item:focus,
.pt-d-focus-item:focus-visible {
  border-color: rgba(255,255,255,0.72);
  background: rgba(255,255,255,0.055);
}
.pt-qam-charge-bar.is-editing {
  border-color: rgba(123,220,197,0.85) !important;
  background: rgba(123,220,197,0.08) !important;
}
.pt-qam-limit-right { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.pt-qam-limit-right b.mint { color: #7bdcc5; }
.pt-qam-limit-right b.muted { color: #7c8da2; font-weight: 600; }
.pt-mini-toggle {
  position: relative; display: inline-flex; align-items: center;
  width: 26px; height: 14px; border-radius: 99px; flex-shrink: 0;
  background: rgba(255,255,255,0.16); border: 1px solid rgba(255,255,255,0.14);
  cursor: pointer; transition: background 0.14s ease, border-color 0.14s ease;
}
.pt-mini-toggle.on {
  background: rgba(123,220,197,0.34); border-color: rgba(123,220,197,0.58);
}
.pt-mini-toggle input {
  position: absolute; inset: -4px; width: calc(100% + 8px); height: calc(100% + 8px);
  margin: 0; opacity: 0; cursor: pointer; z-index: 2;
}
.pt-mini-toggle i {
  width: 10px; height: 10px; border-radius: 50%; margin-left: 1.5px;
  background: #cdd8e4; box-shadow: 0 1px 3px rgba(0,0,0,0.5);
  transition: transform 0.14s ease, background 0.14s ease;
}
.pt-mini-toggle.on i { transform: translateX(11px); background: #7bdcc5; }
.pt-native-rail {
  height: 18px; border-radius: 99px; background: rgba(255,255,255,0.14);
  box-shadow: inset 0 1px 3px rgba(0,0,0,0.55);
  position: relative; padding: 2px; display: flex; align-items: center;
  box-sizing: border-box; touch-action: pan-y; cursor: pointer;
  user-select: none; -webkit-user-select: none;
}
.pt-native-rail::before { content: ""; position: absolute; inset: -5px 0; }
.pt-native-fill {
  height: 100%; border-radius: 99px; background: rgba(123,220,197,0.72);
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.28); transition: width 0.12s ease;
}
.pt-native-fill.low { background: rgba(229,72,77,0.85); }
.pt-native-fill.off { background: rgba(255,255,255,0.22); box-shadow: none; }
.pt-native-thumb {
  position: absolute; top: -2px; bottom: -2px; width: 6px; border-radius: 3px;
  background: rgba(255,255,255,0.92); box-shadow: 0 1px 6px rgba(0,0,0,0.65);
  transform: translateX(-50%); transition: left 0.12s ease, background 0.12s ease, box-shadow 0.12s ease;
  pointer-events: none;
}
.pt-native-thumb.editing {
  background: #ffffff; box-shadow: 0 0 0 2px rgba(123,220,197,0.72), 0 1px 8px rgba(0,0,0,0.75);
}
.pt-full-sankey-box {
  height: 92px; border-radius: 10px; background: rgba(0,0,0,0.28);
  border: 1px solid rgba(255,255,255,0.06); padding: 4px 5px; box-sizing: border-box;
}
.pt-full-sankey-box svg { width: 100%; height: 100%; display: block; font-variant-numeric: tabular-nums; }
.pt-timeline-box {
  height: 64px; border-radius: 9px; background: rgba(0,0,0,0.28);
  border: 1px solid rgba(255,255,255,0.06); padding: 4px 6px; box-sizing: border-box;
}
.pt-timeline-box svg { width: 100%; height: 100%; display: block; font-variant-numeric: tabular-nums; }
.pt-g-pills { display: flex; flex-wrap: wrap; gap: 5px; }
.pt-g-pill {
  font-size: 9.2px; font-weight: 600; padding: 2.5px 7.5px; border-radius: 99px;
  background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.1);
  color: #d9e6f3; font-variant-numeric: tabular-nums;
}
.pt-g-pill.mint { background: rgba(123,220,197,0.14); border-color: rgba(123,220,197,0.35); color: #7bdcc5; }
.pt-g-pill.blue { background: rgba(98,217,245,0.14); border-color: rgba(98,217,245,0.35); color: #7cdcf7; }
.pt-g-pill.warn { background: rgba(242,177,121,0.16); border-color: rgba(242,177,121,0.45); color: #f2b179; }

/* One-Row-Per-Device List & Micro-Graphics (Dock & Bluetooth) */
.pt-dev-list { display: flex; flex-direction: column; gap: 6px; }
.pt-dev-row {
  display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 9px;
  background: rgba(255,255,255,0.035); border: 1px solid rgba(255,255,255,0.075);
}
.pt-dev-ico {
  width: 24px; height: 24px; border-radius: 6px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  background: rgba(255,255,255,0.06); font-size: 12px;
}
.pt-dev-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.pt-dev-name { font-size: 10.5px; font-weight: 700; color: #eef4fa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pt-dev-sub { font-size: 8.8px; color: #7f91a6; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pt-dev-right { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.pt-dev-badge {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 9px; font-weight: 700;
  padding: 2px 6px; border-radius: 5px; background: rgba(255,255,255,0.06); color: #cdd7e3; white-space: nowrap;
}
.pt-dev-badge.mint { background: rgba(123,220,197,0.14); color: #7bdcc5; }
.pt-dev-badge.blue { background: rgba(98,217,245,0.14); color: #84e0f8; }
.pt-dev-badge.warn { background: rgba(242,177,121,0.18); color: #f2b179; }
.pt-micro-sig { display: inline-flex; align-items: flex-end; gap: 1.8px; height: 12px; }
.pt-micro-sig i { display: block; width: 2.5px; border-radius: 1px; background: rgba(255,255,255,0.14); }
.pt-micro-sig i.on { background: #7bdcc5; }
.pt-micro-bat-svg { display: block; width: 26px; height: 12px; }
.pt-micro-vol-wrap { display: inline-flex; align-items: center; gap: 4px; }
.pt-micro-vol-track { display: block; width: 32px; height: 4.5px; border-radius: 99px; background: rgba(255,255,255,0.12); overflow: hidden; }
.pt-micro-vol-fill { display: block; height: 100%; border-radius: 99px; background: linear-gradient(90deg, #62d9f5, #7bdcc5); }
.pt-conn-dot { width: 7px; height: 7px; border-radius: 50%; background: #7bdcc5; box-shadow: 0 0 6px rgba(123,220,197,0.65); display: inline-block; }
.pt-micro-disk-bar { margin-top: 3px; height: 4.5px; width: 100%; border-radius: 99px; background: rgba(255,255,255,0.08); display: flex; gap: 1.5px; overflow: hidden; }
.pt-micro-disk-fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, #62d9f5, #7bdcc5); }
.pt-micro-disk-fill.unmounted { background: repeating-linear-gradient(-45deg, rgba(123,220,197,0.34), rgba(123,220,197,0.34) 2.5px, rgba(123,220,197,0.12) 2.5px, rgba(123,220,197,0.12) 5px); }
.pt-sheet-flow { border-radius: 10px; background: rgba(0,0,0,0.24); border: 1px solid rgba(255,255,255,0.06); padding: 4px 6px; }
`;

export function QamSummary() {
  const locale = useLocale();
  const [langOpen, setLangOpen] = useState(false);
  const flagTriggerRef = useRef<HTMLDivElement>(null);
  const flagOptionRefs = useRef<(HTMLDivElement | null)[]>([]);
  const visible = useQuickAccessVisible();
  const documentVisible = useDocumentVisible();
  const active = visible && documentVisible;

  useQamSession(powerApp, active);
  const telemetry = useTelemetry(powerApp, active);
  const dev = useDevDevicePreview();
  const preview = useMemo(
    () => applyDevDevicePreview(dev.preset, telemetry.snapshot, telemetry.powerInfo, telemetry.topology),
    [dev.enabled, dev.preset, telemetry.snapshot, telemetry.powerInfo, telemetry.topology],
  );
  const ui = useQamUi(powerApp);
  const [stageFocused, setStageFocused] = useState(true);

  const rootRef = useRef<HTMLDivElement>(null);
  const stageWrapRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  const model = useMemo(
    () => deriveStageModel(preview.snapshot, preview.powerInfo, preview.topology),
    [preview.snapshot, preview.powerInfo, preview.topology],
  );

  useEffect(() => {
    powerApp.reconcileActiveNodes(model.activeNodes);
  }, [model.activeNodes]);

  const scrollToTop = useCallback(() => {
    const scroller = findScrollContainer(rootRef.current);
    if (scroller) scroller.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const enterDetail = useCallback(() => {
    powerApp.enterDetail();
    requestAnimationFrame(() => {
      const sheet = sheetRef.current;
      if (!sheet) return;
      sheet.scrollIntoView({ behavior: "smooth", block: "nearest" });
      const interactive =
        sheet.querySelector<HTMLElement>(
          '.pt-sh-body .pt-d-focus-item, .pt-sh-body button:not([disabled]), .pt-sh-body [role="tab"]:not([disabled]), .pt-sh-body [tabindex="0"]',
        ) ??
        sheet.querySelector<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), [role="tab"]:not([disabled]), [tabindex="0"]',
        );
      focusElement(interactive ?? sheet);
    });
  }, []);

  const exitDetail = useCallback(() => {
    powerApp.exitDetail();
    focusElement(stageWrapRef.current);
    scrollToTop();
  }, [scrollToTop]);

  useEffect(() => {
    if (!active) setLangOpen(false);
  }, [active]);

  const focusAboveNav = useCallback(() => {
    window.requestAnimationFrame(() => {
      const sheet = sheetRef.current;
      const interactive = sheet
        ? [...sheet.querySelectorAll<HTMLElement>(
            '.pt-d-focus-item, button:not([disabled]), [role="tab"]:not([disabled]), [tabindex="0"]',
          )].filter((el) => el.offsetParent !== null)
        : [];
      const target = interactive.length ? interactive[interactive.length - 1] : stageWrapRef.current;
      focusElement(target);
      target?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    });
  }, []);

  const openLangTray = useCallback(() => {
    setLangOpen(true);
    window.requestAnimationFrame(() => {
      const currentIdx = LOCALE_FLAGS.findIndex((item) => item.locale === locale);
      const target = flagOptionRefs.current[currentIdx >= 0 ? currentIdx : 0] ?? flagOptionRefs.current[0];
      focusElement(target);
    });
  }, [locale]);

  const closeLangTrayToTrigger = useCallback(() => {
    setLangOpen(false);
    window.requestAnimationFrame(() => {
      focusElement(flagTriggerRef.current);
    });
  }, []);

  const resolveQamScroller = useCallback(() => findScrollContainer(rootRef.current), []);
  useRightStickScroll(powerApp, active && ui.rightStickScroll, resolveQamScroller);

  const sample = preview.snapshot?.sample ?? null;
  const flow = preview.snapshot?.power_flow ?? null;
  const kpiRail = deriveKpiRail(model.plugged, model.pdLimitW, sample, flow, preview.powerInfo);
  const railW = kpiRail.watts;
  const powerColor = model.slowCharge ? "#f2b179" : (railW != null ? getPowerBand(Math.abs(railW))?.color ?? "#7bdcc5" : "#7bdcc5");
  const batNetVal = flow?.battery_net_w ?? sample?.battery_w ?? preview.powerInfo?.battery.net_w ?? null;
  const batNet = batNetVal != null ? `${batNetVal > 0 ? "+" : ""}${batNetVal.toFixed(1)}W` : "—";
  const batStateRaw = sample?.battery_state ?? preview.powerInfo?.battery.state ?? null;

  const onStageDirection = (event: { detail?: { button?: number }; preventDefault?: () => void; stopPropagation?: () => void }) => {
    const btn = event.detail?.button;
    const dirMap: Record<number, NavDir> = {
      [GamepadButton.DIR_UP]: "up",
      [GamepadButton.DIR_DOWN]: "down",
      [GamepadButton.DIR_LEFT]: "left",
      [GamepadButton.DIR_RIGHT]: "right",
    };
    const dir = btn != null ? dirMap[btn] : undefined;
    if (!dir) return false;
    const before = powerApp.getUi().focus;
    let next = powerApp.moveFocus(dir, model.activeNodes, model.bounds);
    if (next === before && dir === "up" && model.layoutKind === "handheld_bt" && before !== "bt") {
      powerApp.selectPart("bt");
      next = "bt";
    }
    if (next !== before) {
      event.preventDefault?.();
      event.stopPropagation?.();
      return true;
    }
    return false;
  };

  return (
    <div ref={rootRef} className="pt-qam pt-qam-v9">
      <SemanticStyles />
      <style>{QAM_STYLES}</style>

      <QueryStatus loading={telemetry.loading && !telemetry.snapshot} error={telemetry.error} retry={() => void powerApp.refreshNow()} />

      {dev.enabled && (
        <Focusable className="pt-dev-bar" data-dev-preview-bar="qam" flow-children="row">
          <div className="pt-dev-bar-left">
            <span className="pt-dev-badge">DEV</span>
            <span data-dev-preview-active={dev.preset}>{dev.spec.shortLabel}</span>
          </div>
          <div className="pt-dev-bar-btns">
            {dev.preset !== "auto" && (
              <DialogButton
                className="pt-dev-btn"
                data-dev-preview-reset="qam"
                onClick={() => setDevDevicePreview("auto")}
              >
                Auto
              </DialogButton>
            )}
            <DialogButton
              className="pt-dev-btn"
              data-dev-preview-cycle="qam"
              onClick={() => cycleDevDevicePreview()}
            >
              {`${t("dev.cycleHint")} ↻`}
            </DialogButton>
          </div>
        </Focusable>
      )}

      {/* Twin KPI Row */}
      <div className="pt-kpi-row">
        <div className={`pt-kpi-box${model.slowCharge ? " warn" : ""}`}>
          <div className="pt-kpi-top">
            <span className="pt-kpi-val" style={{ color: model.slowCharge ? "#f2b179" : "#7bdcc5" }}>
              {model.batteryPct != null ? `${Math.round(model.batteryPct)}%` : "—"}
            </span>
            <span className="pt-kpi-sub">{fmtTemp(model.thermals.battery, ui.unit)}</span>
          </div>
          <div className="pt-kpi-lbl">
            <span>{batStateRaw ? batteryStateText(batStateRaw) : t("qam.noBattery")}</span>
            <span>{batNet}</span>
          </div>
        </div>
        <div className={`pt-kpi-box${model.slowCharge ? " warn" : ""}`}>
          <div className="pt-kpi-top">
            <span className="pt-kpi-val" style={{ color: powerColor }}>
              {railW != null ? `${kpiRail.signedPrefix}${Math.abs(railW).toFixed(1)}W` : "—"}
            </span>
            <span className="pt-kpi-sub">{kpiRail.subVoltageV != null ? `${kpiRail.subVoltageV.toFixed(1)}V` : ""}</span>
          </div>
          <div className="pt-kpi-lbl">
            <span>{t(kpiRail.labelKey)}</span>
          </div>
        </div>
      </div>

      {/* Hardware Digital-Twin Stage (45-deg cone navigation + spring reticle + imperative HID + A enter detail) */}
      <Focusable
        ref={stageWrapRef}
        className="pt-hw-stage-wrap"
        noFocusRing
        {...({ focusableIfEmpty: true } as Record<string, unknown>)}
        preferredFocus={ui.focusLayer === "STAGE_NAV"}
        onClick={() => {}}
        onOKActionDescription={t("qam.enterDetail")}
        onGamepadDirection={onStageDirection}
        onOKButton={enterDetail}
        onActivate={enterDetail}
        onGamepadFocus={() => {
          setStageFocused(true);
          if (ui.focusLayer === "DETAIL_FOCUS") {
            powerApp.exitDetail();
            scrollToTop();
          }
        }}
        onGamepadBlur={() => setStageFocused(false)}
        onCancel={(event) => {
          if (ui.focusLayer === "DETAIL_FOCUS") {
            event?.stopPropagation?.();
            event?.preventDefault?.();
            exitDetail();
          }
        }}
      >
        <QamHardwareStage
          app={powerApp}
          model={model}
          topology={preview.topology}
          focus={ui.focus}
          focusLayer={ui.focusLayer}
          stageFocused={stageFocused}
          active={active}
          onSelectPart={(part) => powerApp.selectPart(part)}
        />
      </Focusable>

      {/* Focused Part Detail Sheet (A enters focus + smooth scroll, B exits back to stage + scroll top) */}
      <QamDetailSheet
        sheetRef={sheetRef}
        focus={ui.focus}
        focusLayer={ui.focusLayer}
        unit={ui.unit}
        active={active}
        model={model}
        snapshot={preview.snapshot}
        powerInfo={preview.powerInfo}
        topology={preview.topology}
        timeline24h={telemetry.timeline24h}
        onOpenPage={openPage}
        onEnterDetail={() => powerApp.enterDetail()}
        onExitDetail={exitDetail}
      />

      {/* Compact Entry A Nav Strip placed below Detail Sheet */}
      <Focusable className={`pt-qam-nav${langOpen ? " lang-open" : ""}`} flow-children="row">
        <DialogButton
          ref={flagTriggerRef}
          className={`pt-nav-pill pt-flag-trigger${langOpen ? " active" : ""}`}
          data-qam-locale-trigger="1"
          aria-label={`${t("lang.row")}: ${getLocaleLabel(locale)}`}
          aria-expanded={langOpen}
          onGamepadFocus={(ev) => {
            (ev.currentTarget as HTMLElement | null)?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          }}
          onClick={() => {
            if (langOpen) closeLangTrayToTrigger();
            else openLangTray();
          }}
        >
          <LanguageTranslateIcon size={15} />
        </DialogButton>
        <DialogButton
          className="pt-nav-pill"
          data-qam-nav="timeline"
          disabled={langOpen}
          onGamepadFocus={(ev) => {
            (ev.currentTarget as HTMLElement | null)?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          }}
          onClick={() => openPage("timeline")}
        >
          {t("page.timeline")}
        </DialogButton>
        <DialogButton
          className="pt-nav-pill"
          data-qam-nav="games"
          disabled={langOpen}
          onGamepadFocus={(ev) => {
            (ev.currentTarget as HTMLElement | null)?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          }}
          onClick={() => openPage("games")}
        >
          {t("page.games")}
        </DialogButton>
        <DialogButton
          className="pt-nav-pill"
          data-qam-nav="settings"
          disabled={langOpen}
          onGamepadFocus={(ev) => {
            (ev.currentTarget as HTMLElement | null)?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          }}
          onClick={() => openPage("settings")}
        >
          {t("page.settings")}
        </DialogButton>
        <DialogButton
          className={`pt-nav-pill pt-haptics-toggle${ui.padHaptics ? " on" : ""}`}
          data-qam-haptics-toggle="1"
          aria-label={t(ui.padHaptics ? "qam.hapticsOn" : "qam.hapticsOff")}
          aria-pressed={ui.padHaptics}
          disabled={langOpen}
          onGamepadFocus={(ev) => {
            (ev.currentTarget as HTMLElement | null)?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          }}
          onClick={() => powerApp.togglePadHaptics()}
        >
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <rect x="6" y="5" width="8" height="10" rx="2" stroke="currentColor" strokeWidth="1.5" />
            <circle cx="10" cy="10" r="1.4" fill="currentColor" />
            {ui.padHaptics ? (
              <>
                <path d="M3.6 7.4C2.6 8.8 2.6 11.2 3.6 12.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                <path d="M16.4 7.4C17.4 8.8 17.4 11.2 16.4 12.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </>
            ) : (
              <path d="M3.5 16.5L16.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            )}
          </svg>
        </DialogButton>

        {langOpen && (
          <Focusable
            className="pt-qam-lang-overlay"
            flow-children="column"
            onCancel={(event) => {
              event?.preventDefault?.();
              event?.stopPropagation?.();
              closeLangTrayToTrigger();
            }}
            onGamepadDirection={(event) => {
              if (event.detail?.button === GamepadButton.DIR_UP) {
                event.preventDefault?.();
                event.stopPropagation?.();
                setLangOpen(false);
                focusAboveNav();
                return true;
              }
              return false;
            }}
          >
            <div className="pt-qam-lang-head">
              <span className="pt-qam-lang-head-title">
                <LanguageTranslateIcon size={12} />
                <span>{t("lang.row")}</span>
              </span>
              <span className="pt-qam-lang-head-cur">{getLocaleLabel(locale)}</span>
            </div>
            <Focusable className="pt-qam-lang-tray" flow-children="column" role="listbox" aria-label={t("lang.row")}>
              {LOCALE_ROWS.map((row, rowIdx) => (
                <Focusable key={rowIdx} className="pt-qam-lang-row" data-cols={row.items.length} flow-children="row">
                  {row.items.map((flag, colIdx) => {
                    const idx = row.offset + colIdx;
                    const isCurrent = flag.locale === locale;
                    return (
                      <DialogButton
                        key={flag.locale}
                        ref={(el: HTMLDivElement | null) => { flagOptionRefs.current[idx] = el; }}
                        className={`pt-flag-opt${isCurrent ? " is-current" : ""}`}
                        data-qam-locale={flag.locale}
                        aria-label={flag.confirm}
                        aria-selected={isCurrent}
                        onGamepadDirection={(event) => {
                          const b = event.detail?.button;
                          if (b === GamepadButton.DIR_UP) {
                            event.preventDefault?.();
                            event.stopPropagation?.();
                            if (rowIdx === 0) {
                              setLangOpen(false);
                              focusAboveNav();
                            } else {
                              const upCol = Math.min(LOCALE_ROWS[rowIdx - 1].items.length - 1, Math.round((colIdx / Math.max(1, row.items.length - 1)) * (LOCALE_ROWS[rowIdx - 1].items.length - 1)));
                              focusElement(flagOptionRefs.current[LOCALE_ROWS[rowIdx - 1].offset + upCol]);
                            }
                            return true;
                          }
                          if (b === GamepadButton.DIR_DOWN) {
                            event.preventDefault?.();
                            event.stopPropagation?.();
                            if (rowIdx + 1 < LOCALE_ROWS.length) {
                              const downCol = Math.min(LOCALE_ROWS[rowIdx + 1].items.length - 1, Math.round((colIdx / Math.max(1, row.items.length - 1)) * (LOCALE_ROWS[rowIdx + 1].items.length - 1)));
                              focusElement(flagOptionRefs.current[LOCALE_ROWS[rowIdx + 1].offset + downCol]);
                            } else {
                              closeLangTrayToTrigger();
                            }
                            return true;
                          }
                          if (b === GamepadButton.DIR_LEFT || b === GamepadButton.DIR_RIGHT) {
                            event.preventDefault?.();
                            event.stopPropagation?.();
                            const nextCol = colIdx + (b === GamepadButton.DIR_RIGHT ? 1 : -1);
                            if (nextCol >= 0 && nextCol < row.items.length) {
                              focusElement(flagOptionRefs.current[row.offset + nextCol]);
                            }
                            return true;
                          }
                          return false;
                        }}
                        onClick={() => {
                          setLocale(flag.locale);
                          closeLangTrayToTrigger();
                        }}
                      >
                        {isCurrent && <i className="pt-qam-opt-dot" aria-hidden="true" />}
                        <span>{flag.label}</span>
                      </DialogButton>
                    );
                  })}
                </Focusable>
              ))}
            </Focusable>
          </Focusable>
        )}
      </Focusable>
    </div>
  );
}
