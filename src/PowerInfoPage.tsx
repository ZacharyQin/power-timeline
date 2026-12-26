import { Focusable, NavEntryPositionPreferences } from "@decky/ui";
import { getPowerInfo } from "./backend";
import { BatteryHealthChart } from "./BatteryHealthChart";
import { batteryStateText, SemanticValue, timeText, valueText } from "./components";
import { useQuery } from "./data";
import { useQamUi } from "./effectRuntime";
import { PageQueryStatus } from "./FullPage";
import { t } from "./i18n";
import { powerApp } from "./liveRuntime";
import { chargeEstimateText, deriveAdapterDisplayText, deriveBatteryPackView, lastChargeText } from "./powerStatus";
import { ChargeLimit } from "./QamChargeLimit";
import { fmtTemp } from "./qamHardwareState";
import { useSailing } from "./sailing";
import { SailingControl } from "./SailingControl";

export function PowerInfoPage({ visible }: { visible: boolean }) {
  const query = useQuery("power-info", async () => {
    const next = await getPowerInfo();
    powerApp.receivePowerInfo(next);
    return next;
  }, visible);
  const ui = useQamUi(powerApp);
  const { status: sailing } = useSailing();
  const info = query.data;
  const battery = info?.battery;
  const charging = battery?.state === "Charging";
  const packView = deriveBatteryPackView(battery);
  const adapterText = deriveAdapterDisplayText(battery?.supply, info?.adapter);
  const pct = battery?.percent ?? null;
  const fillPct = Math.max(0, Math.min(100, pct ?? 0));
  const limitPct = sailing?.enabled ? sailing.upper_percent : sailing?.native_limit_percent ?? null;
  const lowerPct = sailing?.enabled ? sailing.lower_percent : null;
  const showLimit = limitPct !== null && limitPct >= 20 && limitPct <= 100;
  const showCorridor = packView.sailingSupported && showLimit && lowerPct !== null && lowerPct >= 20 && lowerPct < limitPct!;
  const rawNetW = battery?.net_w ?? (battery?.system_w != null ? -battery.system_w : null);
  const netW = rawNetW == null ? null : (battery?.state === "Discharging" && rawNetW > 0 ? -rawNetW : rawNetW);
  const timingValue = info ? (charging ? chargeEstimateText(info, battery?.state ?? null, battery?.supply ?? null, info.timestamp) : lastChargeText(info)) : "—";
  const basisLabel = battery?.energy_basis === "reported"
    ? t("power.basisReportedShort")
    : battery?.energy_basis === "design_voltage"
      ? t("power.basisDesignShort")
      : battery?.energy_basis === "mixed"
        ? t("power.basisMixedShort")
        : "—";

  return <div className="pt-power-info pt-power-v3">
    <style>{`
      .pt-fullpage .pt-power-v3 { container: pt-pow / inline-size; display: flex; flex-direction: column; gap: 9px; width: 100%; max-width: 1440px; margin-inline: auto; }
      .pt-fullpage .pt-power-hero { display: grid; grid-template-columns: clamp(294px, 31%, 430px) minmax(0, 1fr); gap: 10px; align-items: stretch; }
      .pt-fullpage .pt-dualcell-box {
        display: flex; flex-direction: column; justify-content: space-between; gap: 4px;
        background: radial-gradient(240px 140px at 35% 40%, rgba(123, 220, 197, 0.08), rgba(6, 9, 14, 0.56));
      }
      .pt-fullpage .pt-power-kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; }
      .pt-fullpage .pt-pkpi-num { font-size: 20px; font-weight: 850; line-height: 1.05; margin-top: 3px; }
      .pt-fullpage .pt-pkpi-num.md { font-size: 16px; }
      .pt-fullpage .pt-pkpi-sub { font-size: 8.5px; color: var(--pt-muted); margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pt-fullpage .pt-power-bottom { display: grid; grid-template-columns: 1.12fr 1fr; gap: 10px; align-items: stretch; }
      .pt-fullpage .pt-power-health-col { min-width: 0; display: flex; flex-direction: column; }
      .pt-fullpage .pt-power-health-col > .pt-health-history { flex: 1 1 auto; }
      .pt-fullpage .pt-power-controls { display: flex; flex-direction: column; justify-content: space-between; gap: 8px; }
      .pt-fullpage .pt-power-controls .pt-qam-limit { margin: 0; padding: 0; border: 0; background: transparent; }
      .pt-fullpage .pt-power-controls .pt-sailing-v3 { display: flex; flex-direction: column; gap: 6px; }
      .pt-fullpage .pt-power-ctrl-slot { display: flex; flex-direction: column; min-width: 0; }
      .pt-fullpage .pt-dualcell-foot { display: flex; justify-content: space-between; font-size: 8.5px; color: var(--pt-muted); }
      @container pt-scroll (min-height: 540px) {
        .pt-fullpage .pt-power-v3 { flex: 1 1 auto; min-height: calc(100cqh - 24px); }
      }
      @container pt-pow (min-width: 880px) {
        .pt-fullpage .pt-power-v3 { gap: 13px; }
        .pt-fullpage .pt-power-hero { gap: 14px; }
        .pt-fullpage .pt-power-kpis { gap: 10px; }
        .pt-fullpage .pt-pkpi-num { font-size: 26px; }
        .pt-fullpage .pt-pkpi-num.md { font-size: 21px; }
        .pt-fullpage .pt-pkpi-sub { font-size: 10.5px; }
        .pt-fullpage .pt-power-bottom { gap: 14px; flex: 1 1 auto; min-height: max(260px, calc(100cqh - 320px)); }
        .pt-fullpage .pt-dualcell-foot { font-size: 10.5px; }
        .pt-fullpage .pt-power-controls { justify-content: stretch; gap: 12px; }
        .pt-fullpage .pt-power-ctrl-div { display: none; }
        .pt-fullpage .pt-power-ctrl-slot {
          flex: 1 1 0; justify-content: center; padding: 10px 12px; border-radius: 10px;
          background: rgba(6, 9, 14, 0.54); border: 1px solid rgba(255, 255, 255, 0.075);
          box-sizing: border-box;
        }
      }
      @container pt-pow (max-width: 600px) {
        .pt-fullpage .pt-power-hero, .pt-fullpage .pt-power-bottom { grid-template-columns: minmax(0, 1fr); }
      }
    `}</style>

    <PageQueryStatus loading={query.loading && !info} error={query.error} retry={query.refresh} />

    <div className="pt-power-hero">
      <div className="pt-v3-card pt-dualcell-box">
        <div className="pt-v3-head" style={{ marginBottom: 2 }}>
          <span className="pt-v3-title">{packView.title}</span>
          <div style={{ display: "flex", gap: 4 }}>
            {battery?.capacity_ratio_percent != null && <span className="pt-v3-tag mint">{t("power.healthBadge", { pct: `${battery.capacity_ratio_percent.toFixed(1)}%` })}</span>}
            {battery?.cycle_count != null && <span className="pt-v3-tag gold">{t("power.cycles")} {battery.cycle_count}</span>}
          </div>
        </div>

        {packView.isDeckLPack ? (
          <svg viewBox="0 0 388 164" style={{ width: "100%", display: "block" }} aria-hidden="true">
            <defs>
              <linearGradient id="ptCellLiq" x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor="#369688" stopOpacity="0.72" />
                <stop offset="100%" stopColor="#7bdcc5" stopOpacity="0.34" />
              </linearGradient>
              <clipPath id="ptClipA"><rect x="22" y="18" width="142" height="126" rx="10" /></clipPath>
              <clipPath id="ptClipB"><rect x="176" y="62" width="188" height="82" rx="10" /></clipPath>
            </defs>
            <path d="M14,20 Q14,10 24,10 H164 Q174,10 174,20 V54 H364 Q374,54 374,64 V142 Q374,152 364,152 H24 Q14,152 14,142 Z" fill="rgba(255,255,255,0.03)" stroke="rgba(255,255,255,0.16)" strokeWidth="1.2" />

            <rect x="22" y="18" width="142" height="126" rx="10" fill="rgba(0,0,0,0.38)" stroke="rgba(123,220,197,0.32)" />
            <g clipPath="url(#ptClipA)">
              <rect x="22" y={(144 - (126 * fillPct) / 100).toFixed(1)} width="142" height={((126 * fillPct) / 100).toFixed(1)} fill="url(#ptCellLiq)" />
              {showCorridor && <rect x="22" y={(144 - (126 * limitPct!) / 100).toFixed(1)} width="142" height={((126 * (limitPct! - lowerPct!)) / 100).toFixed(1)} fill="rgba(230,213,138,0.18)" />}
              {showLimit && <line x1="22" y1={(144 - (126 * limitPct!) / 100).toFixed(1)} x2="164" y2={(144 - (126 * limitPct!) / 100).toFixed(1)} stroke="#e6d58a" strokeWidth="1.4" strokeDasharray="4 3" />}
            </g>
            <text x="34" y="36" fill="#a8b9cc" fontSize="10.2" fontWeight="700">{t("power.packRemaining")}</text>
            <text x="34" y="133" fill="#eef4fa" fontSize="12.5" fontWeight="800">{battery?.energy_now_wh != null ? `${battery.energy_now_wh.toFixed(1)} Wh` : "—"}</text>

            <rect x="176" y="62" width="188" height="82" rx="10" fill="rgba(0,0,0,0.38)" stroke="rgba(123,220,197,0.32)" />
            <g clipPath="url(#ptClipB)">
              <rect x="176" y={(144 - (82 * fillPct) / 100).toFixed(1)} width="188" height={((82 * fillPct) / 100).toFixed(1)} fill="url(#ptCellLiq)" />
              {showCorridor && <rect x="176" y={(144 - (82 * limitPct!) / 100).toFixed(1)} width="188" height={((82 * (limitPct! - lowerPct!)) / 100).toFixed(1)} fill="rgba(230,213,138,0.18)" />}
              {showLimit && <line x1="176" y1={(144 - (82 * limitPct!) / 100).toFixed(1)} x2="364" y2={(144 - (82 * limitPct!) / 100).toFixed(1)} stroke="#e6d58a" strokeWidth="1.4" strokeDasharray="4 3" />}
            </g>
            <text x="188" y="110" fill="#a8b9cc" fontSize="10.2" fontWeight="700">{t("power.packCapacity")}</text>
            <text x="188" y="133" fill="#eef4fa" fontSize="11.5" fontWeight="800">
              {battery?.energy_full_wh != null && battery?.energy_design_wh != null
                ? `${battery.energy_full_wh.toFixed(2)} / ${battery.energy_design_wh.toFixed(2)} Wh`
                : "—"}
            </text>

            <rect x="184" y="12" width="174" height="34" rx="8" fill="rgba(98,217,245,0.10)" stroke="rgba(98,217,245,0.36)" />
            <circle cx="197" cy="29" r="3.4" fill="#62d9f5" />
            <text x="207" y="26" fill="#8be6ff" fontSize="10" fontWeight="750">{t("power.bmsPack")}</text>
            <text x="207" y="39" fill="#a6b7ca" fontSize="9.2">
              {battery?.voltage_v != null ? `${battery.voltage_v.toFixed(2)}V` : "—"} · {battery?.current_a != null ? `${battery.current_a.toFixed(2)}A` : "—"} · {fmtTemp(info?.thermals?.battery_c, ui.unit)}
            </text>
            <path d="M174,29 H184 M258,46 V62" stroke="rgba(98,217,245,0.45)" strokeWidth="1.2" strokeDasharray="2 2" />
          </svg>
        ) : (
          <svg viewBox="0 0 388 164" style={{ width: "100%", display: "block" }} aria-hidden="true">
            <defs>
              <linearGradient id="ptRectLiq" x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor="#369688" stopOpacity="0.72" />
                <stop offset="100%" stopColor="#7bdcc5" stopOpacity="0.34" />
              </linearGradient>
              {packView.cells.map((c, idx) => (
                <clipPath key={idx} id={`ptRectCell${idx}`}><rect x={c.x} y="56" width={c.width} height="88" rx="8" /></clipPath>
              ))}
            </defs>
            <rect x="14" y="10" width="360" height="142" rx="12" fill="rgba(255,255,255,0.03)" stroke="rgba(255,255,255,0.16)" strokeWidth="1.2" />
            <rect x="22" y="16" width="344" height="32" rx="8" fill="rgba(98,217,245,0.10)" stroke="rgba(98,217,245,0.36)" />
            <circle cx="35" cy="32" r="3.4" fill="#62d9f5" />
            <text x="45" y="29" fill="#8be6ff" fontSize="9.8" fontWeight="750">{t("power.bmsPack")}</text>
            <text x="45" y="41" fill="#a6b7ca" fontSize="9">
              {battery?.voltage_v != null ? `${battery.voltage_v.toFixed(2)}V` : "—"} · {battery?.current_a != null ? `${battery.current_a.toFixed(2)}A` : "—"} · {fmtTemp(info?.thermals?.battery_c, ui.unit)}
            </text>
            <text x="356" y="29" textAnchor="end" fill="#eef4fa" fontSize="10.5" fontWeight="800">
              {battery?.energy_now_wh != null ? `${battery.energy_now_wh.toFixed(1)} Wh` : "—"}
            </text>
            <text x="356" y="41" textAnchor="end" fill="#a8b9cc" fontSize="8.8" fontWeight="650">
              {battery?.energy_full_wh != null && battery?.energy_design_wh != null
                ? `${battery.energy_full_wh.toFixed(1)} / ${battery.energy_design_wh.toFixed(1)} Wh`
                : "—"}
            </text>
            {packView.cells.map((c, idx) => (
              <g key={idx}>
                <rect x={c.x} y="56" width={c.width} height="88" rx="8" fill="rgba(0,0,0,0.38)" stroke="rgba(123,220,197,0.32)" />
                <g clipPath={`url(#ptRectCell${idx})`}>
                  <rect x={c.x} y={(144 - (88 * fillPct) / 100).toFixed(1)} width={c.width} height={((88 * fillPct) / 100).toFixed(1)} fill="url(#ptRectLiq)" />
                  {showLimit && <line x1={c.x} y1={(144 - (88 * limitPct!) / 100).toFixed(1)} x2={c.x + c.width} y2={(144 - (88 * limitPct!) / 100).toFixed(1)} stroke="#e6d58a" strokeWidth="1.4" strokeDasharray="4 3" />}
                </g>
                <text x={(c.x + c.width / 2).toFixed(1)} y="136" textAnchor="middle" fill="rgba(238,244,250,0.72)" fontSize="8.6" fontWeight="700">S{idx + 1}</text>
              </g>
            ))}
          </svg>
        )}

        <div className="pt-dualcell-foot">
          <span>{[battery?.manufacturer, battery?.technology].filter((v): v is string => !!v && v.toLowerCase() !== "unknown").join(" · ") || "—"}</span>
          <span>{showLimit ? `${limitPct}%${showCorridor ? ` · ${lowerPct}–${limitPct}%` : ""}` : "—"}</span>
        </div>
      </div>

      <div className="pt-v3-card" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 8 }}>
        <div className="pt-power-kpis">
          <div className="pt-v3-dark">
            <div className="pt-v3-kv"><span className="k">{t("power.level")}</span></div>
            <div className="pt-pkpi-num" style={{ color: "var(--pt-mint)" }}><SemanticValue value={pct} unit="%" role="battery" digits={0} fallback="-" /></div>
            <div className="pt-pkpi-sub">{battery ? batteryStateText(battery.state) : "—"}</div>
          </div>
          <div className="pt-v3-dark">
            <div className="pt-v3-kv"><span className="k">{t("power.netPower")}</span></div>
            <div className="pt-pkpi-num md" style={{ color: charging ? "var(--pt-gold)" : "var(--pt-cyan)" }}>{netW != null ? `${netW > 0 ? "+" : ""}${netW.toFixed(1)}W` : "—"}</div>
            <div className="pt-pkpi-sub">{battery?.energy_now_wh != null ? t("power.remWh", { wh: `${battery.energy_now_wh.toFixed(1)} Wh` }) : "—"}</div>
          </div>
          <div className="pt-v3-dark">
            <div className="pt-v3-kv"><span className="k">{charging ? t("power.estimate") : t("power.chargeLog")}</span></div>
            <div className="pt-pkpi-num md" style={{ color: "#eef4fa" }}>{timingValue}</div>
            <div className="pt-pkpi-sub">{info?.last_charge?.ended_at ? timeText(info.last_charge.ended_at) : "—"}</div>
          </div>
        </div>

        <div className="pt-v3-kv-grid cols-4">
          <div className="pt-v3-kv"><span className="k">{t("power.fullNow")}</span><span className="v" style={{ color: "var(--pt-mint)" }}>{battery?.energy_full_wh != null ? valueText(battery.energy_full_wh, "Wh", 2) : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">{t("power.design")}</span><span className="v">{battery?.energy_design_wh != null ? valueText(battery.energy_design_wh, "Wh", 2) : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">{t("power.voltage")}</span><span className="v" style={{ color: "var(--pt-cyan)" }}>{battery?.voltage_v != null ? `${battery.voltage_v.toFixed(2)} V` : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">{t("power.current")}</span><span className="v">{battery?.current_a != null ? `${battery.current_a.toFixed(2)} A` : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">{t("power.systemCapacity")}</span><span className="v" style={{ color: "var(--pt-mint)" }}>{battery?.capacity_ratio_percent != null ? `${battery.capacity_ratio_percent.toFixed(1)}%` : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">{t("flow.battery")}</span><span className="v">{fmtTemp(info?.thermals?.battery_c, ui.unit)}</span></div>
          <div className="pt-v3-kv"><span className="k">{t("power.pd")}</span><span className="v" style={{ color: "var(--pt-gold)" }}>{adapterText}</span></div>
          <div className="pt-v3-kv"><span className="k">{t("power.tech")}</span><span className="v" style={{ color: "var(--pt-text-2)" }}>{battery?.model || basisLabel}</span></div>
        </div>
      </div>
    </div>

    <Focusable className="pt-power-bottom" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_Y}>
      <Focusable className="pt-power-health-col" flow-children="column">
        <BatteryHealthChart visible={visible} />
      </Focusable>

      <Focusable className="pt-v3-card pt-power-controls" flow-children="column">
        <div className="pt-power-ctrl-slot">
          <ChargeLimit active={visible} percent={pct} charging={charging} sailingLower={showCorridor ? lowerPct : null} showTicks />
        </div>
        {packView.sailingSupported && (
          <>
            <div className="pt-v3-divider pt-power-ctrl-div" />
            <div className="pt-power-ctrl-slot">
              <SailingControl />
            </div>
          </>
        )}
      </Focusable>
    </Focusable>
  </div>;
}
