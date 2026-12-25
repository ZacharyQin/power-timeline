import { DialogButton, Focusable } from "@decky/ui";
import { useId, useState, type RefObject } from "react";
import { FanControl, fanUnsupported } from "./FanControl";
import { deriveFanUiModel, type FanUiInput } from "./fanUiState";
import { ChargeLimit } from "./QamChargeLimit";
import { QamFanCurve } from "./QamFanCurve";
import { batteryStateText } from "./components";
import { resolveDeviceVisualProfile } from "./deviceVisualProfile";
import { controllerBrandLabel, ControllerBrandGlyph, detectControllerBrand, type ControllerBrandHint } from "./controllerBrandIcons";
import { t } from "./i18n";
import {
  APU_WARN_C,
  btLevelSegments,
  buildPowerSplitLayout,
  fmtTemp,
  formatBytes,
  rssiToBars,
  type FocusLayer,
  type PartId,
  type StageModel,
  type TempUnit,
} from "./qamHardwareState";
import type { FanStatus, HardwareTopology, PowerFlowReading, PowerInfo, Snapshot, Timeline } from "./types";

type DeepPage = "timeline" | "temperature" | "games" | "flow" | "power" | "gamepad" | "settings" | "fan";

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
const devIcon = (category: string, hint?: string | ControllerBrandHint) =>
  category === "controller" ? (
    <ControllerBrandGlyph brand={detectControllerBrand(hint)} size={18} />
  ) : (
    DEV_ICONS[category] ?? "🔌"
  );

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

function fmtMemBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes < 0) return "—";
  const gib = bytes / 1073741824;
  return gib >= 0.99 ? `${Number(gib.toFixed(gib >= 10 ? 1 : 2))}G` : `${Math.round(bytes / 1048576)}M`;
}

function QamPowerSplit({
  flow,
  slowCharge = false,
  onOpenPage,
}: {
  flow: PowerFlowReading | null;
  slowCharge?: boolean;
  onOpenPage: (page: DeepPage) => void;
}) {
  const uid = `pt-sankey-${useId().replace(/:/g, "")}`;
  const layout = buildPowerSplitLayout(flowIsFresh(flow) ? flow : null, slowCharge);
  const trunkSub =
    layout.trunkSubKind === "assist"
      ? layout.trunkSubText
      : layout.trunkSubKind === "external"
        ? t("qam.extInput")
        : t("qam.batOutput");
  const labelFor = (id: "apu" | "per" | "bat") =>
    id === "apu" ? "APU" : id === "per" ? t("flow.peripheralShort") : layout.batAssist ? t("flow.batteryAssist") : t("flow.battery");

  return (
    <Focusable
      {...({ focusable: true } as Record<string, unknown>)}
      noFocusRing
      tabIndex={0}
      data-slot="sankey_flow"
      className="pt-d-focus-item pt-sheet-flow-card"
      onOKActionDescription={t("page.flow")}
      onClick={() => onOpenPage("flow")}
      onOKButton={() => onOpenPage("flow")}
      onActivate={() => onOpenPage("flow")}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      }}
    >
      <div className="pt-viz-block">
        <div className="pt-viz-hdr">
          <span>{t("qam.powerSplit")}</span>
          <b>{layout.trunkWText}</b>
        </div>
        <div className="pt-full-sankey-box">
          <svg viewBox="0 0 260 88" role="img" aria-label={`${t("qam.powerSplit")} ${layout.trunkWText}`}>
            <defs>
              <linearGradient id={`${uid}-in`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor={layout.srcStart} stopOpacity="0.94" />
                <stop offset="100%" stopColor={layout.srcEnd} stopOpacity="0.88" />
              </linearGradient>
              <linearGradient id={`${uid}-apu`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#45b4d6" stopOpacity="0.55" />
                <stop offset="100%" stopColor="#6ba8f2" stopOpacity="0.80" />
              </linearGradient>
              <linearGradient id={`${uid}-per`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#cfd9e4" stopOpacity="0.24" />
                <stop offset="100%" stopColor="#cfd9e4" stopOpacity="0.46" />
              </linearGradient>
              <linearGradient id={`${uid}-bat`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#45b4d6" stopOpacity="0.52" />
                <stop offset="100%" stopColor="#66d4b7" stopOpacity="0.82" />
              </linearGradient>
              <linearGradient id={`${uid}-assist`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#d48342" stopOpacity="0.55" />
                <stop offset="100%" stopColor="#f2b179" stopOpacity="0.84" />
              </linearGradient>
            </defs>

            <rect x="2" y="4" width="16" height="80" rx="4" fill="rgba(229,234,240,0.12)" />
            <g transform="translate(10 44) scale(0.42)" fill="none" stroke="#dce5ef" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              {layout.external ? (
                <path d="M-5-11V-5M5-11V-5M-8-5H8V1C8 7 4 10 0 10C-4 10-8 7-8 1ZM0 10V14" />
              ) : (
                <>
                  <rect x="-12" y="-7" width="23" height="14" rx="3" />
                  <path d="M11-3H14V3H11M-7-2V2M-2-2V2M3-2V2" />
                </>
              )}
            </g>

            <rect x="22" y="6" width="66" height="76" rx="5" fill={`url(#${uid}-in)`} stroke="rgba(255,255,255,0.14)" strokeWidth="0.75" />
            <text x="55" y="42" textAnchor="middle" fill="#ffffff" fontSize="13.2" fontWeight="800" style={{ filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.55))" }}>
              {layout.trunkWText}
            </text>
            <text x="55" y="57" textAnchor="middle" fill="rgba(238,244,250,0.88)" fontSize="7.8" fontWeight="600">
              {trunkSub}
            </text>

            <rect x="92" y="4" width="16" height="80" rx="4" fill="rgba(229,234,240,0.14)" />
            <g transform="translate(100 44) scale(0.32)" fill="none" stroke="#dce5ef" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
              <rect x="-19" y="-10" width="38" height="20" rx="7" />
              <rect x="-9" y="-7" width="18" height="14" rx="1.5" />
              <path d="M-14-3V3M-17 0H-11" />
              <circle cx="14" cy="-2" r="1.2" />
              <circle cx="14" cy="3" r="1.2" />
            </g>

            {layout.ribbons.map((b) => (
              <g key={b.id}>
                <path
                  d={b.d}
                  fill={`url(#${uid}-${b.gradKey})`}
                  stroke={b.w == null ? "rgba(255,255,255,0.28)" : "none"}
                  strokeWidth="0.6"
                  strokeDasharray={b.w == null ? "3 3" : undefined}
                />
                <rect x="188" y={b.cardTop} width="70" height={b.cardH} rx="5" fill="rgba(10,14,21,0.78)" stroke="rgba(255,255,255,0.10)" strokeWidth="0.75" />
                {layout.hasThird ? (
                  <>
                    <circle cx="194" cy={b.cardTop + b.cardH / 2} r="2.2" fill={b.dot} />
                    <text x="199" y={b.cardTop + b.cardH / 2 + 3} fill="#c2d0df" fontSize="7.8" fontWeight="600">{labelFor(b.id)}</text>
                    <text x="254" y={b.cardTop + b.cardH / 2 + 3.2} textAnchor="end" fill={b.valColor} fontSize="9.2" fontWeight="800">{b.valText}</text>
                  </>
                ) : (
                  <>
                    <circle cx="196" cy={b.cardTop + 13} r="2.3" fill={b.dot} />
                    <text x="202" y={b.cardTop + 16} fill="#c2d0df" fontSize="8.6" fontWeight="600">{labelFor(b.id)}</text>
                    <text x="195" y={b.cardTop + 31} fill={b.valColor} fontSize="11.2" fontWeight="800">{b.valText}</text>
                  </>
                )}
              </g>
            ))}
          </svg>
        </div>
      </div>
    </Focusable>
  );
}

function MiniTimeline24h({
  timeline,
  bat,
  onOpenPage,
}: {
  timeline: Timeline | null;
  bat: PowerInfo["battery"] | null;
  onOpenPage: (page: DeepPage) => void;
}) {
  const uid = `pt-tl-${useId().replace(/:/g, "")}`;
  const pts = (timeline?.points ?? []).filter((pt) => pt.battery_percent != null);
  const start = timeline?.start ?? 0;
  const span = Math.max(1, (timeline?.end ?? 1) - start);
  const plotLeft = 26;
  const plotRight = 256;
  const plotTop = 6;
  const plotBottom = 42;
  const plotW = plotRight - plotLeft;
  const plotH = plotBottom - plotTop;
  const toX = (ts: number) => plotLeft + Math.max(0, Math.min(1, (ts - start) / span)) * plotW;
  const toY = (pct: number) => plotBottom - (Math.max(0, Math.min(100, pct)) / 100) * plotH;

  const segs: { id: number; coords: string; firstX: number; lastX: number; lastY: number }[] = [];
  const bridges: string[] = [];
  for (const pt of pts) {
    const x = toX(pt.timestamp);
    const y = toY(pt.battery_percent!);
    const coord = `${x.toFixed(1)},${y.toFixed(1)}`;
    const prev = segs[segs.length - 1];
    if (prev && prev.id === pt.segment) {
      prev.coords += ` ${coord}`;
      prev.lastX = x;
      prev.lastY = y;
    } else {
      if (prev) bridges.push(`${prev.lastX.toFixed(1)},${prev.lastY.toFixed(1)} ${coord}`);
      segs.push({ id: pt.segment, coords: coord, firstX: x, lastX: x, lastY: y });
    }
  }
  const last = segs[segs.length - 1];
  const gaps = (timeline?.events ?? []).filter((e) => e.kind === "gap" && e.end != null);
  const capLabel =
    bat?.energy_full_wh != null && bat?.energy_design_wh != null
      ? `${bat.energy_full_wh.toFixed(1)} / ${bat.energy_design_wh.toFixed(1)} Wh`
      : t("qam.lastDay");

  return (
    <Focusable
      {...({ focusable: true } as Record<string, unknown>)}
      noFocusRing
      tabIndex={0}
      data-slot="timeline_24h"
      className="pt-d-focus-item pt-timeline-card"
      onOKActionDescription={t("page.timeline")}
      onClick={() => onOpenPage("timeline")}
      onOKButton={() => onOpenPage("timeline")}
      onActivate={() => onOpenPage("timeline")}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      }}
    >
      <div className="pt-viz-block">
        <div className="pt-viz-hdr">
          <span>{t("qam.timeline24h")}</span>
          <b>{capLabel}</b>
        </div>
        <div className="pt-timeline-box">
          <svg viewBox="0 0 260 56" role="img" aria-label={t("qam.timeline24h")}>
            <defs>
              <linearGradient id={`${uid}-fill`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#7bdcc5" stopOpacity="0.24" />
                <stop offset="100%" stopColor="#7bdcc5" stopOpacity="0.01" />
              </linearGradient>
            </defs>

            {/* Y-axis percentage gridlines & labels (100% / 50% / 0%) */}
            <line x1={plotLeft} y1={plotTop} x2={plotRight} y2={plotTop} stroke="rgba(255,255,255,0.09)" />
            <line x1={plotLeft} y1={(plotTop + plotBottom) / 2} x2={plotRight} y2={(plotTop + plotBottom) / 2} stroke="rgba(255,255,255,0.08)" strokeDasharray="2 3" />
            <line x1={plotLeft} y1={plotBottom} x2={plotRight} y2={plotBottom} stroke="rgba(255,255,255,0.14)" />

            <text x="23" y="9" textAnchor="end" fill="#8799ae" fontSize="7" className="pt-tl-axis">100%</text>
            <text x="23" y="26.5" textAnchor="end" fill="#8799ae" fontSize="7" className="pt-tl-axis">50%</text>
            <text x="23" y="44" textAnchor="end" fill="#8799ae" fontSize="7" className="pt-tl-axis">0%</text>

            {/* Sleep gaps bounded to plot area */}
            {gaps.map((g, idx) => {
              const gx = toX(g.timestamp);
              const gw = Math.max(2, toX(g.end!) - gx);
              return <rect key={idx} x={gx.toFixed(1)} y={plotTop} width={gw.toFixed(1)} height={plotH} fill="rgba(255,255,255,0.07)" />;
            })}

            {/* Subtle area fill under continuous segments */}
            {segs.map((seg, idx) => (
              <polygon
                key={`a-${idx}`}
                points={`${seg.firstX.toFixed(1)},${plotBottom} ${seg.coords} ${seg.lastX.toFixed(1)},${plotBottom}`}
                fill={`url(#${uid}-fill)`}
              />
            ))}

            {bridges.map((ptsStr, idx) => (
              <polyline key={`b-${idx}`} points={ptsStr} fill="none" stroke="#7bdcc5" strokeWidth="1.3" strokeDasharray="3 3" opacity="0.72" />
            ))}
            {segs.map((seg, idx) => (
              <polyline key={`s-${idx}`} points={seg.coords} fill="none" stroke="#7bdcc5" strokeWidth="1.9" strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {last && <circle cx={last.lastX.toFixed(1)} cy={last.lastY.toFixed(1)} r="2.6" fill="#ffffff" />}

            {/* X-axis labels */}
            <text x={plotLeft} y="53.5" fill="#7a8ba0" fontSize="7.4">{t("qam.hoursAgo")}</text>
            <text x={plotRight} y="53.5" textAnchor="end" fill="#7a8ba0" fontSize="7.4">{t("qam.now")}</text>
          </svg>
        </div>
      </div>
    </Focusable>
  );
}

function deepPageFor(part: PartId, model: StageModel): { page: DeepPage; label: string } | null {
  if (part === "battery") return { page: "power", label: t("page.power") };
  if (part === "cable") return { page: "flow", label: t("page.flow") };
  if (part === "apu") return { page: "temperature", label: t("temperature.title") };
  if (part === "fan" || part === "fan2") return { page: "fan", label: t("fan.title") };
  if (part === "ext_pad" || (part === "bt" && model.btControllerCount > 0)) {
    return { page: "gamepad", label: t("page.gamepad") };
  }
  return null;
}

function headerMeta(
  part: PartId,
  model: StageModel,
  topology: HardwareTopology | null,
  sample: Snapshot["sample"] | null,
  fanStatus: FanStatus | null,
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
    case "fan2": {
      const profile = resolveDeviceVisualProfile(topology);
      const nonDeck = profile.kind !== "steam_deck" || fanUnsupported(fanStatus);
      return {
        title: t("qam.partFan"),
        dot: "blue",
        tag: nonDeck ? undefined : { text: t("qam.maxRpm"), tone: "blue" },
      };
    }
    case "apu": {
      const hot = (model.thermals.chip ?? 0) >= APU_WARN_C;
      const board = topology?.internal.board;
      const tagText = board?.model ? `${board.model}${board.ram_gb ? ` · ${board.ram_gb}G` : ""}` : "APU";
      return { title: t("qam.partChip"), dot: hot ? "warn" : "gold", tag: { text: tagText, tone: hot ? "warn" : "gold" } };
    }
    case "ram": {
      const gb = topology?.internal.board.ram_gb;
      const mem = topology?.internal.memory;
      const availRatio = mem?.total_bytes && mem.available_bytes != null ? mem.available_bytes / mem.total_bytes : 1;
      const tight = availRatio < 0.2;
      return {
        title: gb ? `${t("qam.partRam")} · ${gb} GiB` : t("qam.partRam"),
        dot: "violet",
        tag: { text: tight ? t("qam.ramTight") : t("qam.ramHealthy"), tone: tight ? "warn" : "mint" },
      };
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
    case "ext_pad": {
      const pads = (topology?.usb_c.peripherals ?? []).filter((p) => p.category === "controller");
      const primary = pads[0];
      const brandLbl = primary ? controllerBrandLabel(detectControllerBrand(primary)) : null;
      const spd = primary?.speed_mbps
        ? primary.speed_mbps >= 1000
          ? `${Math.round(primary.speed_mbps / 1000)}G`
          : `${primary.speed_mbps}M`
        : "USB";
      return {
        title: primary?.name ?? t("qam.partExtController"),
        dot: "blue",
        tag: { text: brandLbl ? `${brandLbl} · ${spd}` : `USB · ${spd}`, tone: "blue" },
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

const flowIsFresh = (flow: PowerFlowReading | null) => !!flow && Math.abs(Date.now() / 1000 - flow.timestamp) <= 10;

export function QamDetailSheet({
  focus,
  focusLayer,
  unit,
  active,
  model,
  snapshot,
  powerInfo,
  topology,
  timeline24h,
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
  timeline24h?: Timeline | null;
  sheetRef?: RefObject<HTMLDivElement | null>;
  onOpenPage: (page: DeepPage) => void;
  onEnterDetail: () => void;
  onExitDetail: () => void;
}) {
  const [fanStatus, setFanStatus] = useState<FanStatus | null>(null);
  const [fanInput, setFanInput] = useState<FanUiInput>({ status: null, queryLoading: true });
  const fanUi = deriveFanUiModel(fanInput.status || fanInput.queryError || fanInput.actionError ? fanInput : { status: fanStatus, queryLoading: fanStatus === null });
  const sample = snapshot?.sample ?? null;
  const flow = snapshot?.power_flow ?? null;
  const bat = powerInfo?.battery ?? null;
  const deepLink = deepPageFor(focus, model);
  const chargingNow = model.plugged && sample?.battery_state === "Charging";
  const hdr = headerMeta(focus, model, topology, sample, fanStatus);

  const batNetW = flow?.battery_net_w ?? bat?.net_w ?? sample?.battery_w ?? null;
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
        <div className="pt-sh-actions" style={{ display: "flex", alignItems: "center", gap: 5 }}>
          {(focus === "fan" || focus === "fan2") && hdr.tag && (
            <span className={`pt-sh-spec-tag${hdr.tag.tone ? ` ${hdr.tag.tone}` : ""}`}>
              {hdr.tag.text}
            </span>
          )}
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
                  <span>{t("qam.fullCap")}</span>
                  <b>{bat?.energy_full_wh != null ? `${bat.energy_full_wh.toFixed(1)}Wh` : "—"}</b>
                </div>
                <div className="pt-gal-kv">
                  <span>{t("qam.health")}</span>
                  <b className="mint">
                    {bat?.capacity_ratio_percent != null ? `${bat.capacity_ratio_percent.toFixed(1)}%` : "—"}
                  </b>
                </div>
              </div>
            </div>
            <ChargeLimit active={active} percent={model.batteryPct} charging={chargingNow} />
            {!model.plugged && flow && (
              <QamPowerSplit flow={flow} slowCharge={model.slowCharge} onOpenPage={onOpenPage} />
            )}
            <MiniTimeline24h timeline={timeline24h ?? null} bat={bat} onOpenPage={onOpenPage} />
          </>
        )}

        {(focus === "fan" || focus === "fan2") && (() => {
          const fanCount = resolveDeviceVisualProfile(topology).fans.length;
          const readOnlyFan = fanUnsupported(fanStatus);
          const hasDualRpms = fanCount > 1 && model.fanRpms.length >= 2;
          return (
            <>
              <div className="pt-gal-split">
                <div className="pt-gal-left" data-dual-fan-rpm={hasDualRpms ? "1" : "0"}>
                  <span className="pt-gal-lbl">{t("qam.partAir")}</span>
                  {hasDualRpms ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 2.5, margin: "2px 0 3px", width: "100%" }}>
                      {(
                        [
                          ["fan", t("fan.leftFan"), model.fanRpms[0]],
                          ["fan2", t("fan.rightFan"), model.fanRpms[1]],
                        ] as const
                      ).map(([pid, lbl, rpmVal]) => {
                        const activeFan = focus === pid;
                        return (
                          <div
                            key={pid}
                            data-fan-rpm-row={pid}
                            data-focused={activeFan ? "1" : "0"}
                            style={{
                              display: "flex",
                              alignItems: "baseline",
                              justifyContent: "space-between",
                              gap: 5,
                              padding: "1.5px 5px",
                              borderRadius: 4,
                              background: activeFan ? "rgba(123, 220, 197, 0.14)" : "rgba(255, 255, 255, 0.02)",
                              border: activeFan ? "1px solid rgba(123, 220, 197, 0.38)" : "1px solid transparent",
                            }}
                          >
                            <span style={{ fontSize: 8.0, fontWeight: 700, color: activeFan ? "#7bdcc5" : "#8fa2b7" }}>{lbl}</span>
                            <span style={{ fontSize: 11.8, fontWeight: 800, color: activeFan ? "#ffffff" : "#c8d6e5", fontVariantNumeric: "tabular-nums" }}>
                              {rpmVal}
                              <span style={{ fontSize: 7.0, fontWeight: 700, color: "#8fa2b7", marginLeft: 2 }}>RPM</span>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="pt-gal-big md">
                      {model.fanRpm}
                      <span>RPM</span>
                    </div>
                  )}
                  <span className="pt-gal-sub blue">
                    {fanCount > 1 && !hasDualRpms
                      ? `${focus === "fan2" ? t("fan.rightFan") : t("fan.leftFan")} · ${readOnlyFan ? t("fan.ecAutoTag") : `${t("qam.fanLoad")} ${fanLoadPct}%`}`
                      : readOnlyFan
                        ? t("fan.ecAutoTag")
                        : `${t("qam.fanLoad")} ${fanLoadPct}%`}
                  </span>
                </div>
                <div className="pt-gal-div" />
                <div className="pt-gal-grid">
                  <div className="pt-gal-kv">
                    <span>{t("qam.partChip")}</span>
                    <b className={(model.thermals.chip ?? 0) >= APU_WARN_C ? "warn" : ""}>{fmtTemp(model.thermals.chip, unit)}</b>
                  </div>
                  <div className="pt-gal-kv">
                    <span>{t("qam.partSsd")}</span>
                    <b>{fmtTemp(model.thermals.ssd, unit)}</b>
                  </div>
                  {readOnlyFan ? (
                    <>
                      <div className="pt-gal-kv">
                        <span>{t("qam.fanMode")}</span>
                        <b className="mint">{t("fan.automatic")}</b>
                      </div>
                      <div className="pt-gal-kv">
                        <span>{t("fan.topologyLabel")}</span>
                        <b className="blue">{fanCount > 1 ? t("fan.dualTopology") : t("fan.singleTopology")}</b>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="pt-gal-kv">
                        <span>{t("qam.fanMode")}</span>
                        <b className={fanUi.modeTone} data-fan-mode-badge={fanUi.modeTone}>
                          {fanUi.modeLabelKey ? t(fanUi.modeLabelKey) : "—"}
                        </b>
                      </div>
                      <div className="pt-gal-kv">
                        <span>{t("qam.fanState")}</span>
                        <b className={fanUi.stateTone} data-fan-state-badge={fanUi.stateTone}>
                          {fanUi.stateLabelKey ? t(fanUi.stateLabelKey) : "—"}
                        </b>
                      </div>
                    </>
                  )}
                </div>
              </div>
              <div className="pt-sheet-control" style={readOnlyFan ? { display: "none" } : undefined}>
                <FanControl active={active} onStatus={setFanStatus} onUiInput={setFanInput}>
                  <QamFanCurve
                    chip={model.thermals.chip}
                    ssd={model.thermals.ssd}
                    watts={apuW}
                    rpm={model.fanRpm || null}
                    open={active}
                    unit={unit}
                    boardModel={topology?.internal.board.model ?? null}
                  />
                </FanControl>
              </div>
            </>
          );
        })()}

        {focus === "apu" && (
          <>
            <div className="pt-gal-split">
              <div className="pt-gal-left">
                <span className="pt-gal-lbl">{t("qam.coreTemp")}</span>
                <div className="pt-gal-big">
                  {apuTemp.num}
                  {apuTemp.suffix && <span>{apuTemp.suffix}</span>}
                </div>
                <span className={`pt-gal-sub ${(model.thermals.chip ?? 0) >= APU_WARN_C ? "warn" : "gold"}`}>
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

        {focus === "ram" && (() => {
          const mem = topology?.internal.memory;
          const total = mem?.total_bytes ?? 0;
          const avail = mem?.available_bytes ?? 0;
          const used = total > 0 ? Math.max(0, total - avail) : 0;
          const vramUsed = mem?.vram_used_bytes ?? 0;
          const vramTotal = mem?.vram_total_bytes ?? null;
          const gttUsed = mem?.gtt_used_bytes ?? null;
          const gttTotal = mem?.gtt_total_bytes ?? null;
          const zOrig = mem?.zram_orig_bytes ?? 0;
          const zCompr = mem?.zram_compr_bytes ?? 0;
          const zSaved = Math.max(0, zOrig - zCompr);
          const cached = mem?.cached_bytes ?? 0;
          const apps = Math.max(0, used - zCompr);
          const denom = Math.max(1, total + vramUsed);
          const vramPct = Math.round((vramUsed / denom) * 100);
          const appsPct = Math.round((apps / denom) * 100);
          const zramPct = Math.round((zCompr / denom) * 100);
          const cachePct = Math.min(Math.max(0, 100 - vramPct - appsPct - zramPct), Math.round((cached / denom) * 100));
          const freePct = Math.max(0, 100 - vramPct - appsPct - zramPct - cachePct);
          const usedG = total > 0 ? (used / 1073741824).toFixed(1) : "—";
          const availG = total > 0 ? `${(avail / 1073741824).toFixed(1)} GiB` : "—";
          const totalLabel = topology?.internal.board.ram_gb ? `${topology.internal.board.ram_gb} GiB ${t("qam.ramDist")}` : t("qam.ramDist");
          return (
            <>
              <div className="pt-gal-split">
                <div className="pt-gal-left">
                  <span className="pt-gal-lbl">{t("qam.ramUsed")}</span>
                  <div className="pt-gal-big md">
                    {usedG}
                    {total > 0 && <span>G</span>}
                  </div>
                  <span className="pt-gal-sub">
                    {zSaved > 0 ? `${t("qam.ramSaved")} ${fmtMemBytes(zSaved)}` : `${t("qam.ramAvail")} ${availG}`}
                  </span>
                </div>
                <div className="pt-gal-div" />
                <div className="pt-gal-grid">
                  <div className="pt-gal-kv">
                    <span>{t("qam.ramZram")}</span>
                    <b className="mint">{zOrig > 0 ? `${fmtMemBytes(zOrig)}→${fmtMemBytes(zCompr)}` : "—"}</b>
                  </div>
                  <div className="pt-gal-kv">
                    <span>{t("qam.ramDiskSwap")}</span>
                    <b>{mem?.disk_swap_total_bytes ? `${fmtMemBytes(mem.disk_swap_used_bytes)} / ${fmtMemBytes(mem.disk_swap_total_bytes)}` : "—"}</b>
                  </div>
                  <div className="pt-gal-kv">
                    <span>{t("qam.ramVram")}</span>
                    <b className="blue">{vramTotal ? `${fmtMemBytes(vramUsed)} / ${fmtMemBytes(vramTotal)}` : "—"}</b>
                  </div>
                  <div className="pt-gal-kv">
                    <span>{t("qam.ramGtt")}</span>
                    <b>{gttTotal ? `${fmtMemBytes(gttUsed)} / ${fmtMemBytes(gttTotal)}` : "—"}</b>
                  </div>
                </div>
              </div>
              {total > 0 && (
                <div className="pt-viz-block">
                  <div className="pt-viz-hdr">
                    <span>{totalLabel}</span>
                    <b>{`${t("qam.ramAvail")} ${availG}`}</b>
                  </div>
                  <div className="pt-stack-track">
                    {[
                      [vramPct, "#c2a5ff"],
                      [appsPct, "#62d9f5"],
                      [zramPct, "#7bdcc5"],
                      [cachePct, "rgba(255,255,255,0.24)"],
                      [freePct, "rgba(255,255,255,0.06)"],
                    ].map(([pct, bg], idx) => (
                      <div key={idx} className="pt-stack-seg" style={{ width: `${pct}%`, background: String(bg) }} />
                    ))}
                  </div>
                  <div className="pt-legend-row">
                    <span className="pt-legend-item"><i style={{ background: "#c2a5ff" }} />{t("qam.ramVramShort")} <b>{fmtMemBytes(vramUsed)}</b></span>
                    <span className="pt-legend-item"><i style={{ background: "#62d9f5" }} />{t("qam.ramApps")} <b>{fmtMemBytes(apps)}</b></span>
                    <span className="pt-legend-item"><i style={{ background: "#7bdcc5" }} />{t("qam.ramZramShort")} <b>{fmtMemBytes(zCompr)}</b></span>
                    <span className="pt-legend-item"><i style={{ background: "rgba(255,255,255,0.3)" }} />{t("qam.ramCache")} <b>{fmtMemBytes(cached)}</b></span>
                  </div>
                </div>
              )}
            </>
          );
        })()}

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
                  <span>{t("qam.ctrlNand")}</span>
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
              {wifi?.is_default_route && <span className="pt-g-pill blue">★ {t("qam.defaultRoute")}</span>}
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
            <div className="pt-g-pills">
              <span className={`pt-g-pill ${model.slowCharge ? "warn" : "mint"}`}>
                {model.slowCharge
                  ? t("qam.slowChargeHint")
                  : `${t("qam.directSupply")}${model.pdLimitW != null ? ` ${Math.round(model.pdLimitW)}W` : ""}${model.chargeLimitPct != null ? ` · ${t("qam.chargeLimit")} ${model.chargeLimitPct}%` : ""}`}
              </span>
            </div>
          </>
        )}

        {focus === "cable" && (
          <>
            <div className="pt-gal-split">
              <div className="pt-gal-left">
                <span className="pt-gal-lbl">{t(model.liveInputW != null ? "qam.liveInput" : "qam.pdLimit")}</span>
                <div className="pt-gal-big md">
                  {model.liveInputW != null
                    ? model.liveInputW.toFixed(1)
                    : model.pdLimitW != null
                      ? Math.round(model.pdLimitW)
                      : "—"}
                  {(model.liveInputW != null || model.pdLimitW != null) && <span>W</span>}
                </div>
                <span className={`pt-gal-sub ${model.slowCharge ? "warn" : "blue"}`}>
                  {(topology?.usb_c.supply_protocol ?? "usb-c").toUpperCase()}
                </span>
              </div>
              <div className="pt-gal-div" />
              <div className="pt-gal-grid">
                <div className="pt-gal-kv">
                  <span>{flow?.input_v != null ? "VBUS" : t("qam.pd")}</span>
                  <b className={model.slowCharge ? "warn" : ""}>
                    {flow?.input_v != null
                      ? `${flow.input_v.toFixed(2)} V`
                      : powerInfo?.adapter.voltage_v != null && powerInfo?.adapter.current_a != null
                        ? `${powerInfo.adapter.voltage_v.toFixed(1)}V · ${powerInfo.adapter.current_a.toFixed(1)}A`
                        : "—"}
                  </b>
                </div>
                <div className="pt-gal-kv">
                  <span>{flow?.input_a != null ? "IBUS" : t("qam.chipPower")}</span>
                  <b>
                    {flow?.input_a != null
                      ? `${flow.input_a.toFixed(2)} A`
                      : sample?.apu_w != null
                        ? `${sample.apu_w.toFixed(1)} W`
                        : "—"}
                  </b>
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
              <QamPowerSplit flow={flow} slowCharge={model.slowCharge} onOpenPage={onOpenPage} />
            )}
            <div className="pt-g-pills">
              <span className={`pt-g-pill ${model.slowCharge ? "warn" : "mint"}`}>
                {model.reversePower ? t("qam.reverseSupply") : t("qam.cablePath")}
              </span>
            </div>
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
                  <div className="pt-gal-kv"><span>{t("qam.dpLanes")}</span><b className="mint">{main?.dp_lanes ? `${main.dp_lanes} / 4` : "—"}</b></div>
                  <div className="pt-gal-kv"><span>{t("qam.port")}</span><b>{main?.connector ?? "—"}</b></div>
                  <div className="pt-gal-kv"><span>MST</span><b className="blue">{disps.length > 1 ? `×${disps.length}` : "1"}</b></div>
                  <div className="pt-gal-kv"><span>{t("qam.audio")}</span><b className={main?.audio_active ? "mint" : ""}>{main?.audio_active ? "HDMI/DP" : "—"}</b></div>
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
                        <div className="pt-dev-ico">{devIcon(p.category, p)}</div>
                        <div className="pt-dev-main">
                          <div className="pt-dev-name">{p.name}</div>
                          {p.storage ? (
                            <div className="pt-micro-disk-bar">
                              <div className={`pt-micro-disk-fill${p.storage.mounted ? "" : " unmounted"}`} style={{ width: `${pct ?? 100}%` }} />
                            </div>
                          ) : (
                            <div className="pt-dev-sub">
                              {p.network
                                ? `${p.network.iface}${p.network.ipv4 ? ` · ${p.network.ipv4.split("/")[0]}` : ""}`
                                : p.category === "controller"
                                  ? (() => {
                                      const lbl = controllerBrandLabel(detectControllerBrand(p));
                                      return lbl ? `USB · ${lbl}` : "USB";
                                    })()
                                  : p.category}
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

        {focus === "ext_pad" && (
          <div className="pt-dev-list">
            {(topology?.usb_c.peripherals ?? [])
              .filter((p) => p.category === "controller")
              .map((p) => {
                const brandLbl = controllerBrandLabel(detectControllerBrand(p));
                return (
                  <div key={p.usb_path} className="pt-dev-row">
                    <div className="pt-dev-ico">{devIcon(p.category, p)}</div>
                    <div className="pt-dev-main">
                      <div className="pt-dev-name">{p.name}</div>
                      <div className="pt-dev-sub">{brandLbl ? `USB · ${brandLbl}` : "USB"}</div>
                    </div>
                    <div className="pt-dev-right">
                      {p.battery && <MicroBattery kind="percent" percent={p.battery.percent} level={null} />}
                      {!p.battery && p.speed_mbps && (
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

        {focus === "bt" && (
          <div className="pt-dev-list">
            {(topology?.bluetooth.devices ?? []).map((dev) => (
              <div key={dev.address} className="pt-dev-row">
                <div className="pt-dev-ico">{devIcon(dev.category, dev)}</div>
                <div className="pt-dev-main">
                  <div className="pt-dev-name">{dev.name}</div>
                  <div className="pt-dev-sub">
                    {dev.audio
                      ? (dev.audio.codec ?? "A2DP").toUpperCase()
                      : dev.category === "controller"
                        ? controllerBrandLabel(detectControllerBrand(dev)) ?? dev.category
                        : dev.category}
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
