import { DialogButton, Focusable } from "@decky/ui";
import { useState, type RefObject } from "react";
import { FanControl } from "./FanControl";
import { PowerFlowChart } from "./PowerFlowChart";
import { ChargeLimit } from "./QamChargeLimit";
import { QamFanCurve } from "./QamFanCurve";
import { batteryStateText } from "./components";
import { t } from "./i18n";
import {
  btLevelSegments,
  fmtTemp,
  formatBytes,
  rssiToBars,
  type FocusLayer,
  type PartId,
  type StageModel,
  type TempUnit,
} from "./qamHardwareState";
import type { FanStatus, HardwareTopology, PowerInfo, Snapshot } from "./types";

type DeepPage = "timeline" | "temperature" | "games" | "flow" | "power" | "settings";

function etaText(powerInfo: PowerInfo | null, state: string, plugged: boolean): string {
  const est = powerInfo?.estimate;
  if (!plugged) return "—";
  if (state === "Full" || est?.status === "full") return t("qam.full");
  if (est?.status === "available" && est.seconds != null && est.seconds > 0) {
    const mins = Math.max(1, Math.round(est.seconds / 60));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0 ? `${t("qam.about")} ${h}${t("qam.hours")} ${m}${t("qam.minutes")}` : `${t("qam.about")} ${m}${t("qam.minutes")}`;
  }
  return "—";
}

function MicroSignal({ dbm }: { dbm: number | null }) {
  const bars = rssiToBars(dbm);
  if (bars === 0) return null;
  const heights = [4, 6.5, 9, 11.5];
  return (
    <span className="pt-micro-sig" aria-label={`RSSI ${bars}/4`}>
      {heights.map((h, i) => (
        <i key={i} className={i < bars ? "on" : ""} style={{ height: `${h}px` }} />
      ))}
    </span>
  );
}

function MicroBattery({
  kind,
  percent,
  level,
}: {
  kind: "percent" | "level" | "none";
  percent: number | null;
  level: string | null;
}) {
  if (kind === "percent" && percent != null) {
    const p = Math.max(4, Math.min(100, Math.round(percent)));
    const color = p <= 20 ? "#f28f8f" : p <= 35 ? "#f2b179" : "#7bdcc5";
    const fillW = ((18.4 * p) / 100).toFixed(1);
    return (
      <svg className="pt-micro-bat-svg" viewBox="0 0 26 12" aria-label={`${p}%`}>
        <rect x="0.8" y="0.9" width="22" height="10.2" rx="2.4" fill="rgba(255,255,255,0.04)" stroke={color} strokeOpacity="0.65" strokeWidth="1" />
        <rect x="23.4" y="3.8" width="1.9" height="4.4" rx="0.8" fill={color} fillOpacity="0.65" />
        <rect x="2.6" y="2.6" width={fillW} height="6.8" rx="1.2" fill={color} fillOpacity="0.88" />
      </svg>
    );
  }
  if (kind === "level") {
    const segs = btLevelSegments(level);
    const color = segs <= 1 ? "#f2a154" : segs === 2 ? "#e6d58a" : "#7bdcc5";
    return (
      <svg className="pt-micro-bat-svg" viewBox="0 0 26 12" aria-label={`${segs}/4`}>
        <rect x="0.8" y="0.9" width="22" height="10.2" rx="2.4" fill="rgba(255,255,255,0.04)" stroke={color} strokeOpacity="0.65" strokeWidth="1" />
        <rect x="23.4" y="3.8" width="1.9" height="4.4" rx="0.8" fill={color} fillOpacity="0.65" />
        {[0, 1, 2, 3].map((i) => (
          <rect key={i} x={(2.6 + i * 4.7).toFixed(1)} y="2.6" width="3.5" height="6.8" rx="0.9" fill={i < segs ? color : "rgba(255,255,255,0.12)"} />
        ))}
      </svg>
    );
  }
  return <span className="pt-conn-dot" aria-hidden="true" />;
}

function MicroVolume({ pct }: { pct: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  return (
    <span className="pt-micro-vol-wrap" aria-label={`${clamped}%`}>
      <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M1.5 4.4H3.8L6.8 2V10L3.8 7.6H1.5V4.4Z" fill="#84e0f8" />
        <path d="M8.6 3.8C9.6 4.7 9.6 7.3 8.6 8.2" stroke="#84e0f8" strokeWidth="1.2" strokeLinecap="round" />
      </svg>
      <span className="pt-micro-vol-track">
        <span className="pt-micro-vol-fill" style={{ width: `${clamped}%` }} />
      </span>
    </span>
  );
}

const DEV_ICONS: Record<string, string> = {
  storage: "💾", network: "🌐", controller: "🎮", keyboard: "⌨️",
  mouse: "🖱️", audio: "🎧", camera: "📷",
};
const devIcon = (category: string): string => DEV_ICONS[category] ?? "🔌";

function shortModel(name: string | null | undefined): string {
  if (!name) return "";
  const parts = name.trim().split(/\s+/);
  return parts[0] && parts[0].length <= 16 ? parts[0] : name.slice(0, 14);
}

function formatTempParts(c: number | null | undefined, unit: TempUnit): { num: string; suffix: string } {
  if (c == null || !Number.isFinite(c)) return { num: "—", suffix: "" };
  const val = unit === "F" ? Math.round((c * 9) / 5 + 32) : Math.round(c);
  return { num: String(val), suffix: `°${unit}` };
}

function rssiPercent(dbm: number | null | undefined): number | null {
  if (dbm == null || !Number.isFinite(dbm)) return null;
  return Math.max(0, Math.min(100, Math.round(((dbm + 90) / 50) * 100)));
}

function deepPageFor(part: PartId): { page: DeepPage; label: string } | null {
  if (part === "battery") return { page: "power", label: t("page.power") };
  if (part === "cable") return { page: "flow", label: t("page.flow") };
  if (part === "apu") return { page: "temperature", label: t("temperature.title") };
  return null;
}

function headerMeta(
  part: PartId,
  model: StageModel,
  topology: HardwareTopology | null,
  sample: Snapshot["sample"] | null,
): { title: string; dot: string; tag?: { text: string; tone: string } } {
  switch (part) {
    case "battery": {
      const stateLabel = sample ? batteryStateText(sample.battery_state) : t("qam.noBattery");
      return {
        title: t("qam.partBattery"),
        dot: model.slowCharge ? "warn" : "",
        tag: { text: stateLabel, tone: model.slowCharge ? "warn" : "mint" },
      };
    }
    case "fan":
      return { title: t("qam.partFan"), dot: "blue", tag: { text: t("qam.maxRpm"), tone: "blue" } };
    case "apu": {
      const hot = (model.thermals.chip ?? 0) >= 70;
      const board = topology?.internal.board;
      const tagText = board?.model ? `${board.model}${board.ram_gb ? ` · ${board.ram_gb}G` : ""}` : "APU";
      return { title: t("qam.partChip"), dot: hot ? "warn" : "gold", tag: { text: tagText, tone: hot ? "warn" : "gold" } };
    }
    case "nvme": {
      const nvme = topology?.internal.nvme;
      const m = shortModel(nvme?.model);
      const spec = nvme?.pcie_gen ? `PCIe ${nvme.pcie_gen}.0 ×${nvme.pcie_lanes ?? 4}` : "NVMe";
      return { title: m ? `${t("qam.partSsd")} · ${m}` : t("qam.partSsd"), dot: "", tag: { text: spec, tone: "" } };
    }
    case "wifi": {
      const wifi = topology?.internal.wifi;
      const wired = topology?.usb_c.dock?.has_ethernet === true && !wifi?.is_default_route;
      const spec = wired ? t("qam.wiredActive") : wifi?.band_ghz ? `${wifi.band_ghz}GHz` : "Wi-Fi";
      return {
        title: wifi?.ssid ? `Wi-Fi · ${wifi.ssid}` : t("qam.partWifi"),
        dot: "",
        tag: { text: spec, tone: wired ? "gold" : "mint" },
      };
    }
    case "tf": {
      const tf = topology?.internal.tf_card;
      return {
        title: tf?.name ? `${t("qam.partTf")} · ${tf.name}` : t("qam.partTf"),
        dot: "gold",
        tag: tf?.speed_class ? { text: tf.speed_class, tone: "gold" } : undefined,
      };
    }
    case "charger": {
      const proto = (topology?.usb_c.supply_protocol ?? "pd").toUpperCase();
      return {
        title: t("qam.partCharger"),
        dot: model.slowCharge ? "warn" : "",
        tag: { text: model.pdLimitW != null ? `${Math.round(model.pdLimitW)}W ${proto}` : proto, tone: model.slowCharge ? "warn" : "mint" },
      };
    }
    case "cable":
      return {
        title: t("qam.partCable"),
        dot: model.slowCharge ? "warn" : model.reversePower ? "" : "blue",
        tag: {
          text: model.reversePower ? "5V OTG" : model.pdLimitW != null ? `${Math.round(model.pdLimitW)}W` : "USB-C",
          tone: model.slowCharge ? "warn" : "mint",
        },
      };
    case "dock": {
      const dock = topology?.usb_c.dock;
      const spd = dock?.speed_mbps ? (dock.speed_mbps >= 1000 ? `${Math.round(dock.speed_mbps / 1000)}G` : `${dock.speed_mbps}M`) : "USB-C";
      return {
        title: dock?.name ?? t("qam.partDock"),
        dot: model.slowCharge ? "warn" : "blue",
        tag: { text: spd, tone: model.slowCharge ? "warn" : "blue" },
      };
    }
    case "display": {
      const disps = topology?.usb_c.displays ?? [];
      const main = disps[0];
      const spec = disps.length > 1 ? `×${disps.length} MST` : main?.dp_lanes ? `${main.dp_lanes}L DP` : "DP";
      return {
        title: main?.name ?? t("qam.partDisplay"),
        dot: "blue",
        tag: { text: spec, tone: "blue" },
      };
    }
    case "ext_ssd": {
      const ssd = (topology?.usb_c.peripherals ?? []).find((p) => p.category === "storage");
      const spd = ssd?.speed_mbps ? `${Math.round(ssd.speed_mbps / 1000)}G` : "USB";
      return {
        title: ssd?.name ?? t("qam.partExtStorage"),
        dot: "blue",
        tag: { text: `${spd} ${(ssd?.storage?.protocol ?? "USB").toUpperCase()}`, tone: "blue" },
      };
    }
    case "bt": {
      const ver = topology?.bluetooth.adapter_version;
      return {
        title: t("qam.partBt"),
        dot: "blue",
        tag: { text: `${ver ? `BT ${ver} · ` : ""}${model.btCount}`, tone: "blue" },
      };
    }
  }
}

export function QamDetailSheet({
  focus,
  focusLayer,
  unit,
  active,
  model,
  snapshot,
  powerInfo,
  topology,
  sheetRef,
  onOpenPage,
  onEnterDetail,
  onExitDetail,
}: {
  focus: PartId;
  focusLayer: FocusLayer;
  unit: TempUnit;
  active: boolean;
  model: StageModel;
  snapshot: Snapshot | null;
  powerInfo: PowerInfo | null;
  topology: HardwareTopology | null;
  sheetRef?: RefObject<HTMLDivElement | null>;
  onOpenPage: (page: DeepPage) => void;
  onEnterDetail: () => void;
  onExitDetail: () => void;
}) {
  const [fanStatus, setFanStatus] = useState<FanStatus | null>(null);
  const sample = snapshot?.sample ?? null;
  const flow = snapshot?.power_flow ?? null;
  const bat = powerInfo?.battery ?? null;
  const deepLink = deepPageFor(focus);
  const chargingNow = model.plugged && sample?.battery_state === "Charging";
  const hdr = headerMeta(focus, model, topology, sample);

  const batNetW = sample?.battery_w ?? bat?.net_w ?? null;
  const batNetStr = batNetW != null ? `${batNetW > 0 ? "+" : ""}${batNetW.toFixed(1)} W` : "—";
  const fanLoadPct = Math.min(100, Math.round((model.fanRpm / 7300) * 100));

  const apuTemp = formatTempParts(model.thermals.chip, unit);
  const apuW = sample?.apu_w ?? flow?.apu_w ?? null;
  const cpuW = sample?.cpu_w ?? flow?.rails.cpu?.w ?? null;
  const gpuW = sample?.gpu_w ?? flow?.rails.gpu?.w ?? null;
  const socW = sample?.soc_w ?? flow?.rails.soc?.w ?? null;
  const railSum = (cpuW ?? 0) + (gpuW ?? 0) + (socW ?? 0);
  const cpuShare = railSum > 0.05 && cpuW != null ? Math.round((cpuW / railSum) * 100) : 0;
  const gpuShare = railSum > 0.05 && gpuW != null ? Math.round((gpuW / railSum) * 100) : 0;
  const socShare = railSum > 0.05 ? Math.max(0, 100 - cpuShare - gpuShare) : 0;

  const nvme = topology?.internal.nvme ?? null;
  const nvmeCap = nvme?.capacity_bytes ?? null;
  const nvmeUsed = nvme?.used_bytes ?? null;
  const nvmeHome = nvme?.home_used_bytes ?? null;
  const nvmeFree = nvmeCap != null && nvmeUsed != null ? Math.max(0, nvmeCap - nvmeUsed) : null;
  const nvmeOther = nvmeUsed != null && nvmeHome != null ? Math.max(0, nvmeUsed - nvmeHome) : 0;
  const nvmeHomePct = nvmeCap && nvmeHome != null ? Math.min(100, Math.round((nvmeHome / nvmeCap) * 100)) : 0;
  const nvmeOtherPct = nvmeCap && nvmeOther > 0 ? Math.min(100 - nvmeHomePct, Math.round((nvmeOther / nvmeCap) * 100)) : 0;
  const ssdTempPct = model.thermals.ssd != null ? Math.min(100, Math.round((model.thermals.ssd / 90) * 100)) : 0;

  const wifi = topology?.internal.wifi ?? null;
  const wifiBars = rssiToBars(wifi?.signal_dbm ?? null);
  const wifiPct = rssiPercent(wifi?.signal_dbm ?? null);

  const tf = topology?.internal.tf_card ?? null;
  const tfFree = tf && tf.used_bytes != null ? Math.max(0, tf.capacity_bytes - tf.used_bytes) : null;

  const loadScalePct = model.liveInputW != null ? Math.min(100, Math.round((model.liveInputW / 45) * 100)) : 0;
  const capScalePct = model.pdLimitW != null ? Math.min(100, Math.round((model.pdLimitW / 45) * 100)) : 0;

  return (
    <Focusable
      ref={sheetRef}
      className={`pt-sheet${focusLayer === "DETAIL_FOCUS" ? " in-detail" : ""}`}
      data-sheet-part={focus}
      flow-children="column"
      tabIndex={0}
      {...({ focusableIfEmpty: true } as Record<string, unknown>)}
      onCancelActionDescription={focusLayer === "DETAIL_FOCUS" ? t("qam.backToStage") : undefined}
      onGamepadFocus={() => {
        if (focusLayer !== "DETAIL_FOCUS") onEnterDetail();
      }}
      onCancel={(event) => {
        if (focusLayer === "DETAIL_FOCUS") {
          event?.stopPropagation?.();
          event?.preventDefault?.();
          onExitDetail();
        }
      }}
    >
      <div className="pt-sh-top">
        <span className="pt-sh-title">
          <i className={`pt-sh-dot${hdr.dot ? ` ${hdr.dot}` : ""}`} />
          {hdr.title}
        </span>
        <div className="pt-sh-actions">
          {deepLink ? (
            <DialogButton
              className="pt-sh-link"
              data-open-page={deepLink.page}
              onClick={() => onOpenPage(deepLink.page)}
            >
              {deepLink.label} →
            </DialogButton>
          ) : (
            hdr.tag && (
              <span className={`pt-sh-spec-tag${hdr.tag.tone ? ` ${hdr.tag.tone}` : ""}`}>
                {hdr.tag.text}
              </span>
            )
          )}
        </div>
      </div>

      <div className="pt-sh-body">
        {focus === "battery" && (
          <>
            <div className="pt-gal-split">
              <div className="pt-gal-left">
                <span className="pt-gal-lbl">{t("qam.battery")}</span>
                <div className="pt-gal-big">
                  {model.batteryPct != null ? Math.round(model.batteryPct) : "—"}
                  {model.batteryPct != null && <span>%</span>}
                </div>
                <span className={`pt-gal-sub${model.slowCharge ? " warn" : ""}`}>
                  {sample ? batteryStateText(sample.battery_state) : t("qam.noBattery")}
                </span>
              </div>
              <div className="pt-gal-div" />
              <div className="pt-gal-grid">
                <div className="pt-gal-kv">
                  <span>{t("qam.netPower")}</span>
                  <b className={model.slowCharge ? "warn" : ""}>{batNetStr}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.temp")}</span>
                  <b>{fmtTemp(model.thermals.battery, unit)}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.voltageCurrent")}</span>
                  <b>
                    {bat?.voltage_v != null ? `${bat.voltage_v.toFixed(2)}V` : "—"}
                    {bat?.current_a != null ? ` · ${bat.current_a.toFixed(2)}A` : ""}
                  </b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.healthCycles")}</span>
                  <b className="mint">
                    {bat?.capacity_ratio_percent != null ? `${bat.capacity_ratio_percent.toFixed(0)}%` : "—"}
                    {bat?.cycle_count != null ? ` · ${bat.cycle_count}` : ""}
                  </b>
                </div>
              </div>
            </div>
            {!model.plugged && flow && (
              <div className="pt-sheet-flow">
                <PowerFlowChart flow={flow} compact />
              </div>
            )}
            <div className="pt-sheet-control">
              <ChargeLimit active={active} percent={model.batteryPct} charging={chargingNow} />
            </div>
          </>
        )}

        {focus === "fan" && (
          <>
            <div className="pt-gal-split">
              <div className="pt-gal-left">
                <span className="pt-gal-lbl">{t("qam.partAir")}</span>
                <div className="pt-gal-big md">
                  {model.fanRpm}
                  <span>RPM</span>
                </div>
                <span className="pt-gal-sub blue">{`${t("qam.fanLoad")} ${fanLoadPct}%`}</span>
              </div>
              <div className="pt-gal-div" />
              <div className="pt-gal-grid">
                <div className="pt-gal-kv">
                  <span>{t("qam.partChip")}</span>
                  <b className={(model.thermals.chip ?? 0) >= 70 ? "warn" : ""}>{fmtTemp(model.thermals.chip, unit)}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.partSsd")}</span>
                  <b>{fmtTemp(model.thermals.ssd, unit)}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.fanMode")}</span>
                  <b className="mint">
                    {fanStatus?.mode === "maximum" ? t("fan.maximum") : fanStatus?.mode === "automatic" ? t("fan.automatic") : "—"}
                  </b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.fanState")}</span>
                  <b className={fanStatus?.available === false ? "warn" : "mint"}>
                    {fanStatus == null ? "—" : fanStatus.available ? t("qam.fanOk") : t("fan.unavailable")}
                  </b>
                </div>
              </div>
            </div>
            <div className="pt-sheet-control">
              <FanControl active={active} onStatus={setFanStatus}>
                <QamFanCurve
                  chip={model.thermals.chip}
                  ssd={model.thermals.ssd}
                  watts={apuW}
                  rpm={model.fanRpm || null}
                  open={active}
                  unit={unit}
                />
              </FanControl>
            </div>
          </>
        )}

        {focus === "apu" && (
          <>
            <div className="pt-gal-split">
              <div className="pt-gal-left">
                <span className="pt-gal-lbl">{t("qam.coreTemp")}</span>
                <div className="pt-gal-big">
                  {apuTemp.num}
                  {apuTemp.suffix && <span>{apuTemp.suffix}</span>}
                </div>
                <span className={`pt-gal-sub ${(model.thermals.chip ?? 0) >= 70 ? "warn" : "gold"}`}>
                  {apuW != null ? `${t("qam.chipPower")} ${apuW.toFixed(1)} W` : "—"}
                </span>
              </div>
              <div className="pt-gal-div" />
              <div className="pt-gal-grid">
                <div className="pt-gal-kv">
                  <span>GPU</span>
                  <b className="blue">{gpuW != null ? `${gpuW.toFixed(1)} W` : "—"}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>CPU</span>
                  <b>{cpuW != null ? `${cpuW.toFixed(1)} W` : "—"}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>SoC</span>
                  <b>{socW != null ? `${socW.toFixed(1)} W` : "—"}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{topology?.internal.board.model ?? "Deck"}</span>
                  <b className="mint">
                    {topology?.internal.board.ram_gb ? `${topology.internal.board.ram_gb}GB ` : ""}
                    {topology?.internal.board.ram_type ?? "—"}
                  </b>
                </div>
              </div>
            </div>
            {railSum > 0.05 && (
              <div className="pt-viz-block">
                <div className="pt-viz-hdr">
                  <span>{t("qam.chipPower")}</span>
                  <b>{apuW != null ? `${apuW.toFixed(1)} W` : `${railSum.toFixed(1)} W`}</b>
                </div>
                <div className="pt-stack-track">
                  {cpuShare > 0 && <div className="pt-stack-seg" style={{ width: `${cpuShare}%`, background: "#78b9ff" }} />}
                  {gpuShare > 0 && <div className="pt-stack-seg" style={{ width: `${gpuShare}%`, background: "#c2a5ff" }} />}
                  {socShare > 0 && <div className="pt-stack-seg" style={{ width: `${socShare}%`, background: "#a7b8c8" }} />}
                </div>
                <div className="pt-legend-row">
                  <span className="pt-legend-item"><i style={{ background: "#78b9ff" }} />CPU <b>{cpuShare}%</b></span>
                  <span className="pt-legend-item"><i style={{ background: "#c2a5ff" }} />GPU <b>{gpuShare}%</b></span>
                  <span className="pt-legend-item"><i style={{ background: "#a7b8c8" }} />SoC <b>{socShare}%</b></span>
                </div>
              </div>
            )}
          </>
        )}

        {focus === "nvme" && (
          <>
            <div className="pt-gal-split">
              <div className="pt-gal-left">
                <span className="pt-gal-lbl">{t("qam.usedSpace")}</span>
                <div className="pt-gal-big">
                  {model.nvmeUsedPct != null ? model.nvmeUsedPct : "—"}
                  {model.nvmeUsedPct != null && <span>%</span>}
                </div>
                <span className="pt-gal-sub">
                  {nvmeFree != null && nvmeCap != null ? `${t("qam.free")} ${formatBytes(nvmeFree)}` : formatBytes(nvmeCap)}
                </span>
              </div>
              <div className="pt-gal-div" />
              <div className="pt-gal-grid">
                <div className="pt-gal-kv">
                  <span>Ctrl / NAND</span>
                  <b>
                    {nvme?.temp_ctrl_c != null || nvme?.temp_nand_c != null
                      ? `${fmtTemp(nvme.temp_ctrl_c, unit)} / ${fmtTemp(nvme.temp_nand_c, unit)}`
                      : fmtTemp(model.thermals.ssd, unit)}
                  </b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.capacity")}</span>
                  <b>{formatBytes(nvmeCap)}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>/home</span>
                  <b className="blue">{formatBytes(nvmeHome)}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>PCIe</span>
                  <b className="mint">
                    {nvme?.pcie_gen ? `Gen${nvme.pcie_gen} ×${nvme.pcie_lanes ?? 4}` : "—"}
                  </b>
                </div>
              </div>
            </div>
            {nvmeCap != null && nvmeUsed != null && (
              <div className="pt-viz-block">
                <div className="pt-viz-hdr">
                  <span>{t("qam.usedSpace")}</span>
                  <b>{`${formatBytes(nvmeUsed)} / ${formatBytes(nvmeCap)}`}</b>
                </div>
                <div className="pt-stack-track">
                  {nvmeHomePct > 0 && <div className="pt-stack-seg" style={{ width: `${nvmeHomePct}%`, background: "#62d9f5" }} />}
                  {nvmeOtherPct > 0 && <div className="pt-stack-seg" style={{ width: `${nvmeOtherPct}%`, background: "rgba(255,255,255,0.28)" }} />}
                </div>
                <div className="pt-legend-row">
                  <span className="pt-legend-item"><i style={{ background: "#62d9f5" }} />/home <b>{formatBytes(nvmeHome)}</b></span>
                  <span className="pt-legend-item"><i style={{ background: "rgba(255,255,255,0.34)" }} />{t("qam.other")} <b>{formatBytes(nvmeOther)}</b></span>
                  <span className="pt-legend-item"><i style={{ background: "rgba(255,255,255,0.12)" }} />{t("qam.free")} <b>{formatBytes(nvmeFree)}</b></span>
                </div>
              </div>
            )}
            {model.thermals.ssd != null && (
              <div className="pt-viz-block">
                <div className="pt-viz-hdr">
                  <span>{t("qam.tempHeadroom")}</span>
                  <b>{`${fmtTemp(model.thermals.ssd, unit)} / ${fmtTemp(90, unit)}`}</b>
                </div>
                <div className="pt-stack-track thin">
                  <div className="pt-stack-seg" style={{ width: `${ssdTempPct}%`, background: "linear-gradient(90deg,#7bdcc5,#e6d58a)" }} />
                </div>
              </div>
            )}
          </>
        )}

        {focus === "wifi" && (
          <>
            <div className="pt-gal-split">
              <div className="pt-gal-left">
                <span className="pt-gal-lbl">{t("qam.signalQuality")}</span>
                <div className="pt-sig-row">
                  <div className="pt-sig-meter">
                    {[6, 11, 16, 21].map((h, i) => (
                      <i key={i} className={i < wifiBars ? "on" : ""} style={{ height: `${h}px` }} />
                    ))}
                  </div>
                  <div className="pt-gal-big md">
                    {wifiPct != null ? wifiPct : "—"}
                    {wifiPct != null && <span>%</span>}
                  </div>
                </div>
                <span className="pt-gal-sub mono">{wifi?.ipv4 ? wifi.ipv4.split("/")[0] : "—"}</span>
              </div>
              <div className="pt-gal-div" />
              <div className="pt-gal-grid">
                <div className="pt-gal-kv">
                  <span>{t("qam.link")}</span>
                  <b className="blue">
                    {wifi?.link_mbps
                      ? wifi.link_mbps >= 1000
                        ? `${(wifi.link_mbps / 1000).toFixed(1)} Gbps`
                        : `${wifi.link_mbps} Mbps`
                      : "—"}
                  </b>
                </div>
                <div className="pt-gal-kv">
                  <span>RSSI</span>
                  <b className="mint">{wifi?.signal_dbm != null ? `${wifi.signal_dbm} dBm` : "—"}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.device")}</span>
                  <b>{wifi?.iface ?? "—"}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.temp")}</span>
                  <b>{fmtTemp(model.thermals.wifi, unit)}</b>
                </div>
              </div>
            </div>
            <div className="pt-g-pills">
              {wifi?.band_ghz && <span className="pt-g-pill mint">{wifi.band_ghz} GHz</span>}
              {wifi?.ipv4 && <span className="pt-g-pill">{wifi.ipv4}</span>}
              {wifi?.is_default_route && <span className="pt-g-pill blue">★ Default Route</span>}
            </div>
          </>
        )}

        {focus === "tf" && tf && (
          <>
            <div className="pt-gal-split">
              <div className="pt-gal-left">
                <span className="pt-gal-lbl">{t("qam.usedSpace")}</span>
                <div className="pt-gal-big">
                  {model.tfUsedPct != null ? model.tfUsedPct : "—"}
                  {model.tfUsedPct != null && <span>%</span>}
                </div>
                <span className="pt-gal-sub gold">
                  {tfFree != null ? `${t("qam.free")} ${formatBytes(tfFree)}` : formatBytes(tf.capacity_bytes)}
                </span>
              </div>
              <div className="pt-gal-div" />
              <div className="pt-gal-grid">
                <div className="pt-gal-kv">
                  <span>SSR</span>
                  <b className="mint">{tf.speed_class ?? "—"}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>FS</span>
                  <b>{tf.fs ?? (tf.mounted ? "—" : t("qam.unmounted"))}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.capacity")}</span>
                  <b>{formatBytes(tf.capacity_bytes)}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.device")}</span>
                  <b className={tf.mounted ? "mint" : "warn"}>{tf.mounted ? t("qam.mounted") : t("qam.unmounted")}</b>
                </div>
              </div>
            </div>
            {model.tfUsedPct != null && (
              <div className="pt-viz-block">
                <div className="pt-viz-hdr">
                  <span>{t("qam.usedSpace")}</span>
                  <b>{`${formatBytes(tf.used_bytes)} / ${formatBytes(tf.capacity_bytes)}`}</b>
                </div>
                <div className="pt-stack-track">
                  <div className="pt-stack-seg" style={{ width: `${model.tfUsedPct}%`, background: "linear-gradient(90deg,#e6a85c,#e6d58a)" }} />
                </div>
              </div>
            )}
          </>
        )}

        {focus === "charger" && (
          <>
            <div className="pt-gal-split">
              <div className="pt-gal-left">
                <span className="pt-gal-lbl">{t("qam.pdLimit")}</span>
                <div className="pt-gal-big md">
                  {model.pdLimitW != null ? Math.round(model.pdLimitW) : "—"}
                  {model.pdLimitW != null && <span>W</span>}
                </div>
                <span className={`pt-gal-sub${model.slowCharge ? " warn" : ""}`}>
                  {powerInfo?.adapter.voltage_v != null && powerInfo?.adapter.current_a != null
                    ? `${powerInfo.adapter.voltage_v.toFixed(1)}V · ${powerInfo.adapter.current_a.toFixed(2)}A`
                    : "—"}
                </span>
              </div>
              <div className="pt-gal-div" />
              <div className="pt-gal-grid">
                <div className="pt-gal-kv">
                  <span>{t("qam.protocol")}</span>
                  <b className="mint">{(topology?.usb_c.supply_protocol ?? "unknown").toUpperCase()}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.liveInput")}</span>
                  <b className={model.slowCharge ? "warn" : ""}>{model.liveInputW != null ? `${model.liveInputW.toFixed(1)} W` : "—"}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.fanLoad")}</span>
                  <b className="blue">{`${Math.round(model.chargerLoadRatio * 100)}%`}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.eta")}</span>
                  <b className={model.slowCharge ? "warn" : "mint"}>{etaText(powerInfo, sample?.battery_state ?? "", true)}</b>
                </div>
              </div>
            </div>
            <div className="pt-viz-block">
              <div className="pt-viz-hdr">
                <span>{t("qam.loadScale")}</span>
                <b>
                  {model.liveInputW != null ? `${model.liveInputW.toFixed(1)}` : "—"} / {model.pdLimitW != null ? `${model.pdLimitW.toFixed(0)} W` : "45 W"}
                </b>
              </div>
              <div className="pt-stack-track pt-load-bar">
                <div
                  className="pt-stack-seg"
                  style={{
                    width: `${loadScalePct}%`,
                    background: model.slowCharge ? "#f2b179" : "linear-gradient(90deg,#62d9f5,#7bdcc5)",
                  }}
                />
                {capScalePct > 0 && capScalePct < 100 && <div className="pt-bullet-marker" style={{ left: `${capScalePct}%` }} />}
              </div>
            </div>
          </>
        )}

        {focus === "cable" && (
          <>
            <div className="pt-gal-split">
              <div className="pt-gal-left">
                <span className="pt-gal-lbl">{t("qam.liveInput")}</span>
                <div className="pt-gal-big md">
                  {model.liveInputW != null ? model.liveInputW.toFixed(1) : "—"}
                  {model.liveInputW != null && <span>W</span>}
                </div>
                <span className={`pt-gal-sub ${model.slowCharge ? "warn" : "blue"}`}>
                  {(topology?.usb_c.supply_protocol ?? "usb-c").toUpperCase()}
                </span>
              </div>
              <div className="pt-gal-div" />
              <div className="pt-gal-grid">
                <div className="pt-gal-kv">
                  <span>VBUS</span>
                  <b className={model.slowCharge ? "warn" : ""}>{flow?.input_v != null ? `${flow.input_v.toFixed(2)} V` : "—"}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>IBUS</span>
                  <b>{flow?.input_a != null ? `${flow.input_a.toFixed(2)} A` : "—"}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.pdLimit")}</span>
                  <b className={model.slowCharge ? "warn" : "mint"}>{model.pdLimitW != null ? `${model.pdLimitW.toFixed(0)} W` : "—"}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.eta")}</span>
                  <b>{etaText(powerInfo, sample?.battery_state ?? "", model.plugged)}</b>
                </div>
              </div>
            </div>
            <div className="pt-viz-block">
              <div className="pt-viz-hdr">
                <span>{t("qam.loadScale")}</span>
                <b>{model.liveInputW != null ? `${model.liveInputW.toFixed(1)} / 45 W` : "—"}</b>
              </div>
              <div className="pt-stack-track">
                <div
                  className="pt-stack-seg"
                  style={{
                    width: `${loadScalePct}%`,
                    background: model.slowCharge ? "#f2b179" : "linear-gradient(90deg,#62d9f5,#7bdcc5)",
                  }}
                />
                {capScalePct > 0 && capScalePct < 100 && <div className="pt-bullet-marker" style={{ left: `${capScalePct}%` }} />}
              </div>
            </div>
            {flow && (
              <div className="pt-sheet-flow">
                <PowerFlowChart flow={flow} compact />
              </div>
            )}
          </>
        )}

        {focus === "display" && (() => {
          const disps = topology?.usb_c.displays ?? [];
          const main = disps[0] ?? null;
          const lanes = main?.dp_lanes ?? 4;
          return (
            <>
              <div className="pt-gal-split">
                <div className="pt-gal-left">
                  <span className="pt-gal-lbl">{t("qam.externalDisplay")}</span>
                  <div className="pt-gal-big md">
                    {main?.width && main?.height ? (main.width >= 3840 ? "4K" : `${main.height}p`) : "DP"}
                    {main?.refresh_hz && <span>{main.refresh_hz}Hz</span>}
                  </div>
                  <span className="pt-gal-sub blue">
                    {main?.width && main?.height ? `${main.width}×${main.height}` : main?.connector ?? "—"}
                  </span>
                </div>
                <div className="pt-gal-div" />
                <div className="pt-gal-grid">
                  <div className="pt-gal-kv"><span>DP Lanes</span><b className="mint">{main?.dp_lanes ? `${main.dp_lanes} / 4` : "—"}</b></div>
                  <div className="pt-gal-kv"><span>Port</span><b>{main?.connector ?? "—"}</b></div>
                  <div className="pt-gal-kv"><span>MST</span><b className="blue">{disps.length > 1 ? `×${disps.length}` : "1"}</b></div>
                  <div className="pt-gal-kv"><span>Audio</span><b className={main?.audio_active ? "mint" : ""}>{main?.audio_active ? "HDMI/DP" : "—"}</b></div>
                </div>
              </div>
              <div className="pt-viz-block">
                <div className="pt-g-lanes">
                  {[1, 2, 3, 4].map((i) => (
                    <div key={i} className={`pt-g-lane${i <= lanes ? (lanes <= 2 ? " warn" : " on") : ""}`} />
                  ))}
                </div>
              </div>
            </>
          );
        })()}

        {focus === "dock" && (() => {
          const peripherals = topology?.usb_c.peripherals ?? [];
          const eth = peripherals.find((p) => p.network);
          const disk = peripherals.find((p) => p.storage);
          return (
            <>
              <div className="pt-gal-split">
                <div className="pt-gal-left">
                  <span className="pt-gal-lbl">{t("qam.devices")}</span>
                  <div className="pt-gal-big md">{peripherals.length}</div>
                  <span className="pt-gal-sub blue">{topology?.usb_c.dock?.name ?? "USB-C"}</span>
                </div>
                <div className="pt-gal-div" />
                <div className="pt-gal-grid">
                  <div className="pt-gal-kv"><span>{t("qam.liveInput")}</span><b>{model.liveInputW != null ? `${model.liveInputW.toFixed(1)} W` : "—"}</b></div>
                  <div className="pt-gal-kv"><span>{t("qam.pdLimit")}</span><b className="mint">{model.pdLimitW != null ? `${model.pdLimitW.toFixed(0)} W` : "—"}</b></div>
                  <div className="pt-gal-kv"><span>LAN</span><b className="mint">{eth?.network?.link_mbps ? `${eth.network.link_mbps}M` : "—"}</b></div>
                  <div className="pt-gal-kv"><span>USB</span><b className="blue">{disk?.storage ? formatBytes(disk.storage.capacity_bytes) : "—"}</b></div>
                </div>
              </div>
              {peripherals.length > 0 && (
                <div className="pt-dev-list">
                  {peripherals.map((p) => {
                    const pct =
                      p.storage?.mounted && p.storage.used_bytes != null && p.storage.capacity_bytes > 0
                        ? Math.min(100, Math.round((p.storage.used_bytes / p.storage.capacity_bytes) * 100))
                        : null;
                    return (
                      <div key={p.usb_path} className="pt-dev-row">
                        <div className="pt-dev-ico">{devIcon(p.category)}</div>
                        <div className="pt-dev-main">
                          <div className="pt-dev-name">{p.name}</div>
                          {p.storage ? (
                            <div className="pt-micro-disk-bar">
                              <div className={`pt-micro-disk-fill${p.storage.mounted ? "" : " unmounted"}`} style={{ width: `${pct ?? 100}%` }} />
                            </div>
                          ) : (
                            <div className="pt-dev-sub">
                              {p.network ? `${p.network.iface}${p.network.ipv4 ? ` · ${p.network.ipv4.split("/")[0]}` : ""}` : p.category}
                            </div>
                          )}
                        </div>
                        <div className="pt-dev-right">
                          {p.battery && <MicroBattery kind="percent" percent={p.battery.percent} level={null} />}
                          {p.network?.link_mbps && <span className="pt-dev-badge mint">{p.network.link_mbps}M</span>}
                          {!p.battery && !p.network && p.speed_mbps && (
                            <span className="pt-dev-badge blue">
                              {p.speed_mbps >= 1000 ? `${Math.round(p.speed_mbps / 1000)}G` : `${p.speed_mbps}M`}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          );
        })()}

        {focus === "ext_ssd" && (() => {
          const ssd = (topology?.usb_c.peripherals ?? []).find((p) => p.category === "storage");
          const st = ssd?.storage ?? null;
          const pct = st?.mounted && st.used_bytes != null && st.capacity_bytes > 0 ? Math.min(100, Math.round((st.used_bytes / st.capacity_bytes) * 100)) : null;
          return (
            <>
              <div className="pt-gal-split">
                <div className="pt-gal-left">
                  <span className="pt-gal-lbl">{t("qam.usedSpace")}</span>
                  <div className="pt-gal-big">
                    {pct != null ? pct : "—"}
                    {pct != null && <span>%</span>}
                  </div>
                  <span className="pt-gal-sub blue">{formatBytes(st?.capacity_bytes)}</span>
                </div>
                <div className="pt-gal-div" />
                <div className="pt-gal-grid">
                  <div className="pt-gal-kv"><span>{t("qam.link")}</span><b className="mint">{ssd?.speed_mbps ? `${Math.round(ssd.speed_mbps / 1000)}G` : "USB"}</b></div>
                  <div className="pt-gal-kv"><span>{t("qam.protocol")}</span><b className="mint">{(st?.protocol ?? "usb").toUpperCase()}</b></div>
                  <div className="pt-gal-kv"><span>{t("qam.device")}</span><b>{st?.mounted ? t("qam.mounted") : t("qam.unmounted")}</b></div>
                  <div className="pt-gal-kv"><span>{t("qam.capacity")}</span><b>{formatBytes(st?.used_bytes)}</b></div>
                </div>
              </div>
              {pct != null && (
                <div className="pt-stack-track">
                  <div className="pt-stack-seg" style={{ width: `${pct}%`, background: "linear-gradient(90deg,#62d9f5,#7bdcc5)" }} />
                </div>
              )}
            </>
          );
        })()}

        {focus === "bt" && (
          <div className="pt-dev-list">
            {(topology?.bluetooth.devices ?? []).map((dev) => (
              <div key={dev.address} className="pt-dev-row">
                <div className="pt-dev-ico">{devIcon(dev.category)}</div>
                <div className="pt-dev-main">
                  <div className="pt-dev-name">{dev.name}</div>
                  <div className="pt-dev-sub">
                    {dev.audio ? (dev.audio.codec ?? "A2DP").toUpperCase() : dev.category}
                  </div>
                </div>
                <div className="pt-dev-right">
                  <MicroSignal dbm={dev.rssi_dbm} />
                  {dev.audio?.volume_percent != null ? (
                    <MicroVolume pct={dev.audio.volume_percent} />
                  ) : (
                    <MicroBattery kind={dev.battery_kind} percent={dev.battery_percent} level={dev.battery_level} />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Focusable>
  );
}
