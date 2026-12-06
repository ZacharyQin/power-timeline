import { Focusable, GamepadButton } from "@decky/ui";
import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { batteryStateText, SemanticText } from "./components";
import { t, useLocale } from "./i18n";
import { changeSailing, useSailing } from "./sailing";

const MIN_DELTA = 1;
const MAX_DELTA = 40;

export function SailingControl() {
  useLocale();
  const { status, error, busy } = useSailing();
  const railRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  if (!status) return <p className="pt-muted" role="status">{error || t("sailing.loading")}</p>;
  const upper = status.enabled ? status.upper_percent : status.native_limit_percent;
  const lower = status.lower_percent;
  const delta = status.delta_percent;
  const range = upper === null || lower === null ? t("sailing.rangeUnknown") : t("sailing.range", { lower, upper });
  let phase = t(`sailing.${status.phase}`);
  if (status.enabled && status.phase !== "paused" && status.phase !== "error") {
    if (status.supply === "battery") phase = t("sailing.unplugged");
    else if (status.phase === "charging" && status.battery_state !== "Charging") phase = t("sailing.requested");
  }
  const validRange = upper !== null && lower !== null && lower >= 20 && lower < upper;
  const canEnable = status.native_enabled === true && validRange && !error;
  const sliderDisabled = busy || status.enabled;
  const visualMax = Math.max(MAX_DELTA, delta);
  const fillPct = Math.max(2, Math.min(100, (delta / visualMax) * 100));

  const pickFromPointer = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const el = railRef.current;
    if (!el || sliderDisabled) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const next = Math.max(MIN_DELTA, Math.min(visualMax, Math.round(ratio * visualMax)));
    if (next !== delta) void changeSailing(false, next);
  };

  return <div className="pt-sailing-v3">
    <style>{`
      .pt-fullpage .pt-sailing-v3 { display: flex; flex-direction: column; gap: 5px; }
      .pt-fullpage .pt-sailing-v3 .pt-sailing-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .pt-fullpage .pt-sailing-v3 .pt-sailing-sub { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 9px; color: var(--pt-muted); }
      .pt-fullpage .pt-sailing-v3 .pt-sailing-rail-wrap { border-radius: 9px; padding: 3px 4px; margin: -3px -4px; border: 1px solid transparent; outline: none; }
      .pt-fullpage .pt-sailing-v3 .pt-sailing-rail-wrap:is(.gpfocus, .gpfocuswithin, :focus-visible) { border-color: rgba(255, 255, 255, 0.72); background: rgba(255, 255, 255, 0.055); }
      .pt-fullpage .pt-sailing-v3 .pt-sailing-rail { height: 13px; opacity: 1; }
      .pt-fullpage .pt-sailing-v3 .pt-sailing-rail.disabled { opacity: 0.48; cursor: default; }
      .pt-fullpage .pt-sailing-v3 .pt-sailing-fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, rgba(230, 213, 138, 0.42), rgba(230, 213, 138, 0.88)); transition: width 0.12s ease; }
      .pt-fullpage .pt-sailing-v3 .pt-sailing-note { margin: 0; font-size: 8.6px; color: var(--pt-muted); }
    `}</style>

    <Focusable
      className="pt-sailing-head pt-d-focus-item"
      flow-children="row"
      onActivate={() => { if (!busy && (status.enabled || canEnable)) void changeSailing(!status.enabled, delta); }}
      onOKButton={() => { if (!busy && (status.enabled || canEnable)) void changeSailing(!status.enabled, delta); }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
        <span className="pt-v3-title">{t("sailing.title")}</span>
        <span className="pt-v3-tag gold">{range}</span>
      </div>
      <label className={`pt-mini-toggle${status.enabled ? " on" : ""}`} onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          aria-label={t("sailing.title")}
          checked={status.enabled}
          disabled={busy || (!status.enabled && !canEnable)}
          onChange={(e) => { void changeSailing(e.target.checked, delta); }}
        />
        <i aria-hidden="true" />
      </label>
    </Focusable>

    <div className="pt-sailing-sub">
      <span>{t("power.sailingDelta")} <span style={{ opacity: 0.72 }} role="status">· {phase} · {batteryStateText(status.battery_state)}</span></span>
      <b style={{ color: "var(--pt-gold)" }}>{delta}%</b>
    </div>

    <Focusable
      className="pt-sailing-rail-wrap"
      tabIndex={sliderDisabled ? -1 : 0}
      onGamepadDirection={(event) => {
        if (sliderDisabled) return false;
        const b = event.detail.button;
        if (b !== GamepadButton.DIR_LEFT && b !== GamepadButton.DIR_RIGHT) return false;
        const next = Math.max(MIN_DELTA, Math.min(visualMax, delta + (b === GamepadButton.DIR_RIGHT ? 1 : -1)));
        if (next !== delta) void changeSailing(false, next);
        event.preventDefault();
        return true;
      }}
    >
      <div
        ref={railRef}
        className={`pt-native-rail pt-sailing-rail${sliderDisabled ? " disabled" : ""}`}
        role="slider"
        aria-label={t("power.sailingDelta")}
        aria-valuemin={MIN_DELTA}
        aria-valuemax={visualMax}
        aria-valuenow={delta}
        aria-disabled={sliderDisabled}
        onPointerDown={(ev) => {
          if (sliderDisabled) return;
          dragging.current = true;
          ev.currentTarget.setPointerCapture(ev.pointerId);
          pickFromPointer(ev);
        }}
        onPointerMove={(ev) => { if (dragging.current) pickFromPointer(ev); }}
        onPointerUp={() => { dragging.current = false; }}
        onPointerCancel={() => { dragging.current = false; }}
      >
        <div className="pt-sailing-fill" style={{ width: `${fillPct}%` }} />
        <i className="pt-native-thumb lower" style={{ left: `${fillPct}%` }} />
      </div>
      <div className="pt-rail-ticks" aria-hidden="true">
        <span style={{ left: "0%" }}>1%</span>
        <span style={{ left: "50%", transform: "translateX(-50%)" }}>{Math.round(visualMax / 2)}%</span>
        <span style={{ right: "0%" }}>{visualMax}%</span>
      </div>
    </Focusable>

    {!status.native_enabled && <p className="pt-sailing-note">{t("sailing.needNative")}</p>}
    {upper !== null && !validRange && <p className="pt-sailing-note"><SemanticText role="warning">{t("sailing.invalidRange")}</SemanticText></p>}
    {(error || status.error) && <p className="pt-sailing-note" role="alert"><SemanticText role="error">{error || status.error}</SemanticText></p>}
  </div>;
}
