import { useQuickAccessVisible } from "@decky/api";
import { DialogButton, Focusable, GamepadButton, Navigation } from "@decky/ui";
import { useEffect, useMemo } from "react";
import { QamDetailSheet } from "./QamDetailSheet";
import { QamHardwareStage } from "./QamHardwareStage";
import { QueryStatus, SemanticStyles, batteryStateText } from "./components";
import { useDocumentVisible } from "./data";
import { useQamSession, useQamUi, useTelemetry } from "./effectRuntime";
import { t, useLocale } from "./i18n";
import { powerApp } from "./liveRuntime";
import { deriveStageModel, fmtTemp, type NavDir } from "./qamHardwareState";
import { getPowerBand } from "./displaySemantics";
import { updateView } from "./viewState";

type DeepPage = "timeline" | "temperature" | "games" | "flow" | "power" | "settings";

function openPage(page: DeepPage) {
  updateView(
    page === "timeline"
      ? { page }
      : page === "temperature"
        ? { page, focus: "range" }
        : { page, focus: "back" },
  );
  Navigation.Navigate("/power-timeline");
  Navigation.CloseSideMenus();
}

const QAM_STYLES = `
.pt-qam-v9 { display: flex; flex-direction: column; gap: 8px; padding: 6px 8px 10px; color: #eef3f8; }
.pt-qam-nav { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) auto; align-items: stretch; gap: 5px; }
.pt-qam-v9 .pt-qam-nav button.DialogButton.pt-nav-pill,
.pt-qam-v9 .pt-qam-nav button.pt-nav-pill {
  width: 100% !important; min-width: 0 !important; min-height: 24px !important; height: 24px !important;
  padding: 0 5px !important; margin: 0 !important; border-radius: 7px !important;
  font-size: 10.5px !important; font-weight: 700 !important; line-height: 24px !important;
  white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important;
  background: rgba(255,255,255,0.06) !important; color: #cdd8e4 !important; border: 1px solid rgba(255,255,255,0.1) !important;
  box-sizing: border-box !important;
}
.pt-qam-v9 .pt-qam-nav button.DialogButton.pt-nav-unit,
.pt-qam-v9 .pt-qam-nav button.pt-nav-unit {
  width: auto !important; min-width: 32px !important; padding: 0 8px !important; color: #7bdcc5 !important;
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
@keyframes ptFlow { from { stroke-dashoffset: 20; } to { stroke-dashoffset: 0; } }
@keyframes ptFlowRev { from { stroke-dashoffset: 0; } to { stroke-dashoffset: 20; } }
.pt-flow-dash { stroke-dasharray: 4 4; animation: ptFlow 1.1s linear infinite; }
.pt-flow-rev { stroke-dasharray: 4 4; animation: ptFlowRev 1.1s linear infinite; }
.pt-spring-reticle {
  position: absolute; top: 0; left: 0; pointer-events: none; z-index: 10;
  will-change: transform, width, height, opacity;
  filter: drop-shadow(0 0 4px rgba(255,255,255,0.8));
  transition: transform 0.32s cubic-bezier(0.22, 1.32, 0.36, 1), width 0.32s cubic-bezier(0.22, 1.32, 0.36, 1), height 0.32s cubic-bezier(0.22, 1.32, 0.36, 1), opacity 0.18s ease;
}
.pt-spring-reticle.layout-sync { transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), width 0.24s cubic-bezier(0.22, 1, 0.36, 1), height 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease; }
.pt-spring-reticle.instant { transition: none !important; }
.pt-spring-reticle.dimmed { opacity: 0.45; }
.pt-spring-reticle .rc { position: absolute; width: 7px; height: 7px; border-color: #ffffff; border-style: solid; border-width: 0; }
.pt-spring-reticle .tl { top: 0; left: 0; border-top-width: 2px; border-left-width: 2px; border-top-left-radius: 2px; }
.pt-spring-reticle .tr { top: 0; right: 0; border-top-width: 2px; border-right-width: 2px; border-top-right-radius: 2px; }
.pt-spring-reticle .bl { bottom: 0; left: 0; border-bottom-width: 2px; border-left-width: 2px; border-bottom-left-radius: 2px; }
.pt-spring-reticle .br { bottom: 0; right: 0; border-bottom-width: 2px; border-right-width: 2px; border-bottom-right-radius: 2px; }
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
.pt-sheet { border-radius: 11px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); overflow: hidden; }
.pt-sheet.in-detail { border-color: rgba(123,220,197,0.45); }
.pt-sh-top { height: 32px; padding: 0 10px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid rgba(255,255,255,0.06); }
.pt-sh-title { font-size: 11.5px; font-weight: 800; color: #ffffff; }
.pt-qam-v9 .pt-sh-actions button.DialogButton.pt-sh-link,
.pt-qam-v9 .pt-sh-actions button.pt-sh-link {
  width: auto !important; min-width: 0 !important; min-height: 22px !important; height: 22px !important;
  padding: 0 8px !important; margin: 0 !important; font-size: 10.5px !important; font-weight: 600 !important;
  line-height: 22px !important; white-space: nowrap !important; border-radius: 6px !important;
  background: rgba(123,220,197,0.14) !important; color: #8af5d8 !important; box-sizing: border-box !important;
}
.pt-sh-body { padding: 8px 10px 10px; display: flex; flex-direction: column; gap: 8px; }
.pt-kv-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.pt-kv { background: rgba(0,0,0,0.22); border-radius: 7px; padding: 5px 8px; display: flex; flex-direction: column; gap: 1px; }
.pt-kv-wide { grid-column: 1 / -1; }
.pt-kv span { font-size: 9.2px; color: #7e8da1; }
.pt-kv b { font-size: 11px; font-weight: 700; color: #eef3f8; font-variant-numeric: tabular-nums; display: flex; align-items: center; gap: 5px; }
.pt-load-bar { height: 4px; border-radius: 2px; background: rgba(255,255,255,0.1); overflow: hidden; }
.pt-load-fill { height: 100%; background: #7bdcc5; }
.pt-dev-list { display: flex; flex-direction: column; gap: 6px; }
.pt-dev-row { background: rgba(0,0,0,0.22); border-radius: 7px; padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; }
.pt-dev-main { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.pt-dev-name { font-size: 10.5px; font-weight: 700; color: #eef3f8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pt-dev-meta { font-size: 9.8px; color: #9db0c4; display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
.pt-sig-bars { display: inline-flex; align-items: flex-end; gap: 1.5px; height: 11px; }
.pt-sig-bars i { display: block; width: 2.2px; border-radius: 1px; background: rgba(255,255,255,0.16); }
.pt-sig-bars i.on { background: #7bdcc5; }
.pt-micro-bat { display: inline-flex; align-items: center; gap: 4px; }
.pt-micro-bat-shell { width: 16px; height: 8px; border: 1px solid rgba(255,255,255,0.4); border-radius: 2px; padding: 1px; display: block; }
.pt-micro-bat-fill { display: block; height: 100%; background: #7bdcc5; border-radius: 1px; }
.pt-micro-bat-num { font-size: 9.5px; font-variant-numeric: tabular-nums; color: #dce8f5; }
.pt-micro-bat-segs { display: inline-flex; gap: 1.5px; }
.pt-micro-bat-segs i { display: block; width: 4px; height: 7px; border-radius: 1px; background: rgba(255,255,255,0.16); }
.pt-micro-bat-segs i.on { background: #7bdcc5; }
.pt-conn-dot { width: 6px; height: 6px; border-radius: 50%; background: #7bdcc5; display: inline-block; }
.pt-audio-meta { display: inline-flex; align-items: center; gap: 5px; font-weight: 700; color: #8fd4ff; }
.pt-micro-vol { width: 26px; height: 4px; border-radius: 2px; background: rgba(255,255,255,0.14); overflow: hidden; display: inline-block; }
.pt-micro-vol-fill { display: block; height: 100%; background: #78b9ff; }
.pt-micro-disk { height: 4px; border-radius: 2px; background: rgba(255,255,255,0.1); overflow: hidden; }
.pt-micro-disk-fill { height: 100%; background: #62d9f5; }
.pt-micro-disk-fill.unmounted { background: repeating-linear-gradient(-45deg, rgba(242,177,121,0.5), rgba(242,177,121,0.5) 3px, rgba(242,177,121,0.18) 3px, rgba(242,177,121,0.18) 6px); }
`;

export function QamSummary() {
  useLocale();
  const visible = useQuickAccessVisible();
  const documentVisible = useDocumentVisible();
  const active = visible && documentVisible;

  useQamSession(powerApp, active);
  const telemetry = useTelemetry(powerApp);
  const ui = useQamUi(powerApp);

  const model = useMemo(
    () => deriveStageModel(telemetry.snapshot, telemetry.powerInfo, telemetry.topology),
    [telemetry.snapshot, telemetry.powerInfo, telemetry.topology],
  );

  useEffect(() => {
    powerApp.reconcileActiveNodes(model.activeNodes);
  }, [model.activeNodes]);

  const sample = telemetry.snapshot?.sample ?? null;
  const flow = telemetry.snapshot?.power_flow ?? null;
  const railW = model.plugged ? (flow?.input_w ?? sample?.system_w ?? null) : (sample?.system_w ?? null);
  const powerColor = model.slowCharge ? "#f2b179" : (railW != null ? getPowerBand(Math.abs(railW))?.color ?? "#7bdcc5" : "#7bdcc5");
  const batNet = sample?.battery_w != null ? `${sample.battery_w > 0 ? "+" : ""}${sample.battery_w.toFixed(1)}W` : "—";

  const onStageDirection = (event: { detail?: { button?: number } }) => {
    const btn = event.detail?.button;
    const dirMap: Record<number, NavDir> = {
      [GamepadButton.DIR_UP]: "up",
      [GamepadButton.DIR_DOWN]: "down",
      [GamepadButton.DIR_LEFT]: "left",
      [GamepadButton.DIR_RIGHT]: "right",
    };
    const dir = btn != null ? dirMap[btn] : undefined;
    if (!dir) return false;
    const next = powerApp.moveFocus(dir, model.activeNodes, model.bounds);
    return next !== ui.focus;
  };

  return (
    <div className="pt-qam pt-qam-v9">
      <SemanticStyles />
      <style>{QAM_STYLES}</style>

      {/* Top compact Entry A strip (all 6 full-screen pages reachable, ZERO content below detail sheet!) */}
      <Focusable className="pt-qam-nav" flow-children="row">
        <DialogButton className="pt-nav-pill" data-qam-nav="timeline" onClick={() => openPage("timeline")}>{t("page.timeline")}</DialogButton>
        <DialogButton className="pt-nav-pill" data-qam-nav="games" onClick={() => openPage("games")}>{t("page.games")}</DialogButton>
        <DialogButton className="pt-nav-pill" data-qam-nav="settings" onClick={() => openPage("settings")}>{t("page.settings")}</DialogButton>
        <DialogButton className="pt-nav-pill pt-nav-unit" data-qam-unit="1" onClick={() => powerApp.toggleUnit()}>°{ui.unit}</DialogButton>
      </Focusable>

      <QueryStatus loading={telemetry.loading && !telemetry.snapshot} error={telemetry.error} retry={() => void powerApp.refreshNow()} />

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
            <span>{sample ? batteryStateText(sample.battery_state) : t("qam.noBattery")}</span>
            <span>{batNet}</span>
          </div>
        </div>
        <div className={`pt-kpi-box${model.slowCharge ? " warn" : ""}`}>
          <div className="pt-kpi-top">
            <span className="pt-kpi-val" style={{ color: powerColor }}>
              {railW != null ? `${model.plugged ? "" : "-"}${Math.abs(railW).toFixed(1)}W` : "—"}
            </span>
            <span className="pt-kpi-sub">{flow?.input_v != null ? `${flow.input_v.toFixed(1)}V` : ""}</span>
          </div>
          <div className="pt-kpi-lbl">
            <span>{model.plugged ? t("qam.liveInput") : t("qam.systemDraw")}</span>
          </div>
        </div>
      </div>

      {/* Hardware Digital-Twin Stage (45-deg cone navigation + spring reticle + imperative HID) */}
      <Focusable
        className="pt-hw-stage-wrap"
        onGamepadDirection={onStageDirection}
        onActivate={() => powerApp.enterDetail()}
        onCancel={() => powerApp.exitDetail()}
      >
        <QamHardwareStage
          app={powerApp}
          model={model}
          topology={telemetry.topology}
          focus={ui.focus}
          focusLayer={ui.focusLayer}
          active={active}
          onSelectPart={(part) => powerApp.selectPart(part)}
        />
      </Focusable>

      {/* Focused Part Detail Sheet — ZERO content below this card */}
      <QamDetailSheet
        focus={ui.focus}
        focusLayer={ui.focusLayer}
        unit={ui.unit}
        active={active}
        model={model}
        snapshot={telemetry.snapshot}
        powerInfo={telemetry.powerInfo}
        topology={telemetry.topology}
        onOpenPage={openPage}
        onExitDetail={() => powerApp.exitDetail()}
      />
    </div>
  );
}
