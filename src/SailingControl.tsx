import { Focusable, SliderField, Toggle } from "@decky/ui";
import { batteryStateText, SemanticText } from "./components";
import { t, useLocale } from "./i18n";
import { changeSailing, useSailing } from "./sailing";

export function SailingControl() {
  useLocale();
  const { status, error, busy } = useSailing();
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

  return <div className="pt-sailing-v3">
    <style>{`
      .pt-fullpage .pt-sailing-v3 .pt-sailing-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .pt-fullpage .pt-sailing-v3 .pt-sailing-slider > div { padding: 0 !important; margin: 0 !important; min-height: 0 !important; }
      .pt-fullpage .pt-sailing-v3 .pt-sailing-meta { margin: 0; font-size: 9px; color: var(--pt-muted); }
    `}</style>

    <Focusable className="pt-sailing-head" flow-children="row">
      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
        <span className="pt-v3-title">{t("sailing.title")}</span>
        <span className="pt-v3-tag gold">{range}</span>
      </div>
      <Toggle
        aria-label={t("sailing.title")}
        value={status.enabled}
        disabled={busy || (!status.enabled && !canEnable)}
        onChange={(enabled) => { void changeSailing(enabled, delta); }}
      />
    </Focusable>

    <p className="pt-sailing-meta" role="status">{phase} · {batteryStateText(status.battery_state)}</p>

    <div className="pt-sailing-slider">
      <SliderField
        label={t("power.sailingDelta")}
        value={delta}
        min={1}
        max={80}
        step={1}
        showValue
        valueSuffix={t("sailing.deltaUnit")}
        disabled={busy || status.enabled}
        onChange={(value) => { void changeSailing(false, Math.round(value)); }}
      />
    </div>

    {!status.native_enabled && <p className="pt-sailing-meta">{t("sailing.needNative")}</p>}
    {upper !== null && !validRange && <p className="pt-sailing-meta"><SemanticText role="warning">{t("sailing.invalidRange")}</SemanticText></p>}
    {(error || status.error) && <p className="pt-sailing-meta" role="alert"><SemanticText role="error">{error || status.error}</SemanticText></p>}
  </div>;
}
