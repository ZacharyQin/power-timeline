import { DialogButton, Focusable, GamepadButton, NavEntryPositionPreferences } from "@decky/ui";
import { useEffect, useMemo, useState } from "react";
import { getTimeline } from "./backend";
import { timeText, useChartBox, valueText } from "./components";
import { useQuery, useSnapshot } from "./data";
import { useQamUi, useTelemetry } from "./effectRuntime";
import { FanControl, fanUnsupported } from "./FanControl";
import { deriveFanUiModel, fanToneCssVar, type FanUiInput } from "./fanUiState";
import { PageQueryStatus } from "./FullPage";
import { numberLocale, t, useLocale } from "./i18n";
import { powerApp } from "./liveRuntime";
import type { MessageKey } from "./locales/en";
import {
  applyDevDevicePreview,
  applyDevTimelinePreview,
  cycleDevDevicePreview,
  getDevDevicePresetSpec,
  isDevPreviewEnabled,
  useDevDevicePreview,
  type DevDevicePresetId,
} from "./devPreview";
import { computeBatteryFillGeometry, computeSsdFillDirection, computeSsdFoilClipRect, resolveDeviceVisualProfile } from "./deviceVisualProfile";
import { QamFanCurve } from "./QamFanCurve";
import { DeviceVectorChassis, SsdHarnessOverlay } from "./QamHardwareStage";
import { APU_WARN_C, deckHardwareBaseAsset, deriveCoreBarsLayout, fanSpinDuration, hasValidTemp, tempCloudPalette, type TempUnit } from "./qamHardwareState";
import type { FanStatus, HardwareTopology, PowerFlowReading, PowerInfo, Sample, Snapshot, TemperaturePoint, TemperatureSensor, Timeline } from "./types";
import { useView } from "./viewState";

export type HardwareProbe = "overview" | "apu" | "usbc" | "fan";

const ART = "http://127.0.0.1:1337/plugins/Power%20Timeline/dist";

const RANGES: readonly [number, MessageKey][] = [
  [3600, "temperature.hour"],
  [86400, "range.1d"],
  [259200, "range.3d"],
  [604800, "range.7d"],
];

const SENSORS: readonly {
  id: TemperatureSensor;
  cloud: "cpu" | "bat" | "wifi" | "ssd";
  label: MessageKey;
  color: string;
  maxC: number;
  width: number;
}[] = [
  { id: "chip_c", cloud: "cpu", label: "series.apu_w", color: "#ff8a5c", maxC: 100, width: 2.0 },
  { id: "ssd_c", cloud: "ssd", label: "temperature.ssd", color: "#62d9f5", maxC: 90, width: 1.6 },
  { id: "wireless_c", cloud: "wifi", label: "temperature.wifi", color: "#e6d58a", maxC: 90, width: 1.5 },
  { id: "battery_c", cloud: "bat", label: "flow.battery", color: "#7bdcc5", maxC: 55, width: 1.6 },
];

type PlotBox = { plotL: number; plotR: number; plotT: number; plotB: number };

function formatUnitTemp(c: number | null | undefined, unit: TempUnit, digits = 1): string {
  if (c == null || !Number.isFinite(c)) return "—";
  const val = unit === "F" ? (c * 9) / 5 + 32 : c;
  return valueText(val, `°${unit}`, digits);
}

function buildTraces(
  points: TemperaturePoint[],
  start: number,
  end: number,
  tMin: number,
  tMax: number,
  box: PlotBox,
) {
  const span = Math.max(1, end - start);
  const byTime = new Map<number, number>();
  const traces: string[][] = [];
  const xOf = (ts: number) => box.plotL + ((ts - start) / span) * (box.plotR - box.plotL);
  const yOf = (c: number) => box.plotB - ((Math.min(tMax, Math.max(tMin, c)) - tMin) / Math.max(1, tMax - tMin)) * (box.plotB - box.plotT);

  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    byTime.set(pt.timestamp, pt.celsius);
    const xy = `${xOf(pt.timestamp).toFixed(1)},${yOf(pt.celsius).toFixed(1)}`;
    if (i === 0 || pt.segment !== points[i - 1].segment) traces.push([xy]);
    else traces[traces.length - 1].push(xy);
  }
  return { byTime, traces };
}

export function selectTemperaturePageTelemetry(
  preset: DevDevicePresetId,
  telemetrySnapshot: Snapshot | null,
  liveSnapshot: Snapshot | null,
  powerInfo: PowerInfo | null,
  topology: HardwareTopology | null,
): {
  preview: ReturnType<typeof applyDevDevicePreview>;
  flow: PowerFlowReading | null;
  sample: Sample | null;
  usbC: HardwareTopology["usb_c"] | null;
  cores: (number | null)[];
} {
  const previewActive = isDevPreviewEnabled() && preset !== "auto";
  const hostSnapshot = previewActive
    ? (liveSnapshot ?? telemetrySnapshot)
    : (telemetrySnapshot ?? liveSnapshot);
  const preview = applyDevDevicePreview(preset, hostSnapshot, powerInfo, topology);
  const flow = previewActive
    ? (preview.snapshot?.power_flow ?? null)
    : (liveSnapshot?.power_flow ?? preview.snapshot?.power_flow ?? null);
  const sample = previewActive
    ? (preview.snapshot?.sample ?? null)
    : (liveSnapshot?.sample ?? preview.snapshot?.sample ?? null);
  const usbC = preview.topology?.usb_c ?? null;
  const presetCoreCount = previewActive ? getDevDevicePresetSpec(preset).physicalCores : null;
  const fallbackCoreCount = presetCoreCount ?? 4;
  const cores = flow?.cores_w?.length
    ? flow.cores_w
    : Array.from({ length: fallbackCoreCount }, () => null);
  return { preview, flow, sample, usbC, cores };
}

export function TemperaturePage({ visible, initialProbe = "overview" }: { visible: boolean; initialProbe?: HardwareProbe }) {
  useLocale();
  const view = useView();
  const ui = useQamUi(powerApp);
  const telemetry = useTelemetry(powerApp, visible);
  const dev = useDevDevicePreview();
  const liveSnap = useSnapshot(visible);
  const { preview, flow, sample, usbC, cores } = useMemo(
    () =>
      selectTemperaturePageTelemetry(
        dev.preset,
        telemetry.snapshot,
        liveSnap.snapshot,
        telemetry.powerInfo,
        telemetry.topology,
      ),
    [dev.enabled, dev.preset, telemetry.snapshot, liveSnap.snapshot, telemetry.powerInfo, telemetry.topology],
  );
  const [range, setRange] = useState(3600);
  const [cursor, setCursor] = useState<number | null>(null);
  const [probe, setProbe] = useState<HardwareProbe>(initialProbe);
  const [sensorFilter, setSensorFilter] = useState<TemperatureSensor | "all">("all");
  const [fanStatus, setFanStatus] = useState<FanStatus | null>(null);
  const [fanInput, setFanInput] = useState<FanUiInput>({ status: null, queryLoading: true });
  const fanUi = deriveFanUiModel(fanInput.status || fanInput.queryError || fanInput.actionError ? fanInput : { status: fanStatus, queryLoading: fanStatus === null });

  useEffect(() => {
    setProbe(initialProbe);
  }, [initialProbe]);

  useEffect(() => {
    setFanStatus(null);
  }, [dev.preset]);

  const refreshMs = range <= 3600 ? 5000 : range <= 86400 ? 10000 : 30000;
  const query = useQuery<Timeline>(
    `temperature:${range}`,
    () => {
      const end = Math.floor(Date.now() / 1000);
      return getTimeline(end - range, end, 600, Math.max(60, Math.round(range / 288)), true);
    },
    visible,
    refreshMs,
    true,
  );

  const timeline = useMemo(() => applyDevTimelinePreview(dev.preset, query.data), [dev.enabled, dev.preset, query.data]);
  const temps = timeline?.temperatures;

  const times = useMemo(() => {
    if (!temps) return [];
    const set = new Set<number>();
    for (const s of SENSORS) {
      for (const pt of temps[s.id] ?? []) set.add(pt.timestamp);
    }
    return [...set].sort((a, b) => a - b);
  }, [temps]);

  const latest = times.length ? times[times.length - 1] : null;
  const pinned = cursor !== null && times.includes(cursor);
  const selected = pinned ? cursor : latest;

  const tMin = 20;
  const tMax = 95;
  const chartBox = useChartBox<HTMLDivElement>(684, 148);
  const chartW = chartBox.width;
  const chartH = chartBox.height;
  const wideChart = chartW >= 820;
  const plotL = wideChart ? 48 : 40;
  const plotR = Math.max(plotL + 40, chartW - 12);
  const plotT = wideChart ? 14 : 10;
  const plotB = Math.max(plotT + 40, chartH - (wideChart ? 24 : 20));
  const labelFontSize = wideChart ? 10.5 : 8.5;
  const warnFontSize = wideChart ? 10 : 8;
  const markerR = wideChart ? 4 : 3.2;

  const sensorPlots = useMemo(() => {
    if (!timeline || !temps) return null;
    const box: PlotBox = { plotL, plotR, plotT, plotB };
    return SENSORS.map((s) => ({
      ...s,
      ...buildTraces(temps[s.id] ?? [], timeline.start, timeline.end, tMin, tMax, box),
    }));
  }, [timeline, temps, plotL, plotR, plotT, plotB]);

  const moveCursor = (delta: -1 | 1) => {
    if (!times.length) return false;
    const idx = selected === null ? times.length - 1 : times.indexOf(selected);
    const nextIdx = Math.max(0, Math.min(times.length - 1, (idx < 0 ? times.length - 1 : idx) + delta));
    if (nextIdx === idx) return false;
    setCursor(times[nextIdx] === latest ? null : times[nextIdx]);
    return true;
  };

  const readingOf = (id: TemperatureSensor): number | null => {
    if (sensorPlots && selected !== null) {
      const plot = sensorPlots.find((p) => p.id === id);
      const val = plot?.byTime.get(selected);
      if (val !== undefined) return val;
      if (pinned) return null;
    }
    if (pinned) return null;
    const th = preview.powerInfo?.thermals;
    if (!th) return null;
    return th[id] ?? null;
  };

  const chipC = readingOf("chip_c");
  const ssdC = readingOf("ssd_c");
  const wifiC = readingOf("wireless_c");
  const batC = readingOf("battery_c");

  const cCpu = tempCloudPalette(chipC, "cpu");
  const cSsd = tempCloudPalette(ssdC, "ssd");
  const cWifi = tempCloudPalette(wifiC, "wifi");
  const cBat = tempCloudPalette(batC, "bat");

  const boardModel = preview.topology?.internal?.board?.model ?? null;
  const actualRpm = fanStatus?.actual_rpm ?? preview.powerInfo?.thermals?.fan_rpm ?? null;
  const rotorDur = fanSpinDuration(actualRpm ?? 0);

  const isExternal = flow?.mode === "external" || sample?.supply === "external";
  const batNetW = flow?.battery_net_w ?? (sample?.system_w != null ? -sample.system_w : null);
  const isDeficit = isExternal && batNetW !== null && batNetW < -0.25;
  const isChargingBat = isExternal && batNetW !== null && batNetW > 0.25;
  const isReversePower = !isExternal && (usbC?.is_reverse_power ?? false);
  const apuW = flow?.apu_w ?? sample?.apu_w ?? null;
  const periphW = flow?.peripheral_w ?? null;
  const inputW = flow?.input_w ?? null;
  const totalSplitW = isDeficit && inputW !== null && batNetW !== null
    ? inputW + Math.abs(batNetW)
    : isExternal
      ? (inputW ?? (apuW !== null && periphW !== null ? apuW + periphW + Math.max(0, batNetW ?? 0) : null))
      : (sample?.system_w ?? (batNetW !== null ? Math.abs(batNetW) : null));

  const batPct = sample?.battery_percent ?? preview.powerInfo?.battery?.percent ?? 75;
  const nvmeUsedPct = (() => {
    const nvme = preview.topology?.internal?.nvme;
    if (!nvme?.capacity_bytes || nvme.used_bytes == null) return 65;
    return Math.max(4, Math.min(100, (nvme.used_bytes / nvme.capacity_bytes) * 100));
  })();

  // Unified 292x118 coordinates from DeviceVisualProfile (0.0px drift with QamHardwareStage!)
  const profile = useMemo(() => resolveDeviceVisualProfile(preview.topology, ui.steamDeckStyle), [preview.topology, ui.steamDeckStyle]);
  const hasTf = Boolean(preview.topology?.internal?.tf_card && profile.supportsTfSlot);
  const apuLabelKey: MessageKey = profile.kind === "steam_deck" ? "hardware.apu" : "hardware.soc";
  const coresLabelKey: MessageKey = profile.kind === "steam_deck" ? "hardware.zenCores" : "hardware.cpuCores";
  const batSpec = profile.battery;
  const batGeom = computeBatteryFillGeometry(batSpec, batPct);
  const batPath = batSpec.path;
  const batFillY = batGeom.fillY;
  const batMeniscusX2 = batGeom.meniscusX2;
  const batTone = isDeficit ? "#f2b179" : "#6bd6c3";
  const ssdX = profile.ssd.x, ssdY1 = profile.ssd.y1, ssdW = profile.ssd.w, ssdH = profile.ssd.h;
  const ssdFoilClip = computeSsdFoilClipRect(profile.ssd);
  const isHorizSsd = computeSsdFillDirection(profile.ssd) === "horizontal";
  const ssdFillW = Math.max(0, Math.min(ssdFoilClip.w, (ssdFoilClip.w * nvmeUsedPct) / 100));
  const ssdFillH = (ssdFoilClip.h * nvmeUsedPct) / 100;
  const ssdFillY = ssdFoilClip.y + (ssdFoilClip.h - ssdFillH);
  const chipWarn = hasValidTemp(chipC) && chipC >= APU_WARN_C;
  const exhaustColor = chipWarn ? "#f2a154" : "#7bdcc5";
  const exhaustH = (actualRpm ?? 0) > 5000 ? 32 : (actualRpm ?? 0) > 3500 ? 24 : (actualRpm ?? 0) > 1600 ? 18 : 12;
  const veinColor = isDeficit ? "#f2b179" : isExternal ? "#e6d58a" : "#7bdcc5";

  const cpuRail = flow?.rails?.cpu?.w ?? sample?.cpu_w ?? null;
  const gpuRail = flow?.rails?.gpu?.w ?? sample?.gpu_w ?? null;
  const socRail = flow?.rails?.soc?.w ?? sample?.soc_w ?? null;
  const railSum = (cpuRail ?? 0) + (gpuRail ?? 0) + (socRail ?? 0);
  const coreLayout = useMemo(() => deriveCoreBarsLayout(cores.length), [cores.length]);
  const validCoreMax = Math.max(1.0, ...cores.filter((v): v is number => v !== null && Number.isFinite(v)));
  const maxCore = Math.ceil(validCoreMax * 2) / 2;

  const span = timeline ? Math.max(1, timeline.end - timeline.start) : 1;
  const xOf = (ts: number) => timeline ? plotL + ((ts - timeline.start) / span) * (plotR - plotL) : plotL;
  const yOf = (c: number) => plotB - ((Math.min(tMax, Math.max(tMin, c)) - tMin) / (tMax - tMin)) * (plotB - plotT);
  const markerX = selected !== null && timeline ? xOf(selected) : null;
  const timeFmt = useMemo(
    () => new Intl.DateTimeFormat(numberLocale(), { hour: "2-digit", minute: "2-digit", hour12: false }),
    [numberLocale()],
  );
  const xTicks = useMemo(() => {
    if (!timeline) return [];
    return [0, 0.25, 0.5, 0.75, 1].map((frac) => timeline.start + (timeline.end - timeline.start) * frac);
  }, [timeline]);

  const splitDenom = Math.max(0.1, (apuW ?? 0) + (periphW ?? 0) + Math.max(0, batNetW ?? 0));
  const apuShare = apuW != null ? Math.round((apuW / splitDenom) * 100) : 0;
  const periphShare = periphW != null ? Math.round((periphW / splitDenom) * 100) : 0;
  const batShare = batNetW != null && batNetW > 0.1 ? Math.max(0, 100 - apuShare - periphShare) : 0;

  return <Focusable className="pt-temperature-page pt-hw-xray" flow-children="column">
    <style>{`
      .pt-fullpage .pt-hw-xray { container: pt-hw / inline-size; display: flex; flex-direction: column; gap: 7px; width: 100%; max-width: 1440px; margin-inline: auto; }
      .pt-fullpage .pt-hw-top { display: grid; grid-template-columns: 318px minmax(0, 1fr); gap: 9px; align-items: stretch; height: 196px; flex: 0 0 auto; }
      .pt-fullpage .pt-hw-top > .pt-v3-card { height: 100%; overflow: hidden; box-sizing: border-box; }
      .pt-fullpage .pt-hw-stage-card {
        display: flex; flex-direction: column; justify-content: space-between; align-items: center; gap: 6px;
        padding: 8px 10px;
        background: radial-gradient(280px 140px at 50% 42%, rgba(98, 217, 245, 0.08), rgba(6, 9, 14, 0.62));
      }
      .pt-fullpage .pt-hw-twin { position: relative; width: 294px; max-width: 100%; aspect-ratio: 292 / 118; }
      .pt-fullpage .pt-hw-layer { position: absolute; pointer-events: none; user-select: none; object-fit: contain; }
      .pt-fullpage .pt-hw-base { inset: 0; width: 100%; height: 100%; filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.72)); }
      .pt-fullpage .pt-hw-fan-frame { left: 41.38%; top: 15.64%; width: 16.07%; height: 40.42%; }
      .pt-fullpage .pt-hw-rotor { left: 43.99%; top: 21.93%; width: 11.13%; height: 27.56%; transform-origin: 50% 50%; }
      .pt-fullpage .pt-hw-rotor.spin { animation: ptHwSpin var(--pt-rotor-dur, 1.4s) linear infinite; }
      @keyframes ptHwSpin { from { transform: rotate(0deg); } to { transform: rotate(-360deg); } }
      .pt-fullpage .pt-hw-svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
      .pt-fullpage .pt-hw-vein { stroke-dasharray: 5 8; animation: ptHwVein 1.1s linear infinite; }
      .pt-fullpage .pt-hw-vein-rev { stroke-dasharray: 5 8; animation: ptHwVeinRev 1.1s linear infinite; }
      @keyframes ptHwVein { from { stroke-dashoffset: 13; } to { stroke-dashoffset: 0; } }
      @keyframes ptHwVeinRev { from { stroke-dashoffset: 0; } to { stroke-dashoffset: 13; } }

      .pt-fullpage .pt-hw-probes { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; width: 100%; }
      .pt-fullpage .pt-hw-probes > div { min-width: 0; width: 100%; }
      .pt-fullpage button.pt-hw-probe-btn.DialogButton {
        width: 100% !important; min-width: 0 !important; max-width: 100% !important; box-sizing: border-box !important;
        min-height: 24px !important; padding: 3px 2px !important; border-radius: 7px !important;
        font-size: 9px !important; font-weight: 700 !important; white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important;
        background: rgba(255, 255, 255, 0.036); border: 1px solid rgba(255, 255, 255, 0.09); color: #9db0c4;
      }
      .pt-fullpage button.pt-hw-probe-btn.DialogButton.active {
        background: rgba(123, 220, 197, 0.16) !important; border-color: rgba(123, 220, 197, 0.52) !important; color: var(--pt-mint) !important;
      }
      .pt-fullpage button.pt-hw-probe-btn.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(255, 255, 255, 0.09) !important; border-color: rgba(123, 220, 197, 0.85) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important; color: #fff !important;
      }
      .pt-fullpage button.pt-hw-probe-btn.DialogButton.active:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(123, 220, 197, 0.22) !important;
      }

      .pt-fullpage .pt-hw-gauges { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; width: 100%; }
      .pt-fullpage .pt-hw-gauges > div { min-width: 0; width: 100%; }
      .pt-fullpage button.pt-hw-gauge.DialogButton {
        width: 100% !important; min-width: 0 !important; max-width: 100% !important; box-sizing: border-box !important;
        min-height: 0 !important; padding: 6px 7px !important; border-radius: 8px !important; text-align: left !important;
        background: rgba(6, 9, 14, 0.56); border: 1px solid rgba(255, 255, 255, 0.075);
        display: flex !important; flex-direction: column !important; align-items: stretch !important; gap: 2px;
      }
      .pt-fullpage button.pt-hw-gauge.DialogButton.on,
      .pt-fullpage button.pt-hw-gauge.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        border-color: rgba(255, 255, 255, 0.36); background: rgba(255, 255, 255, 0.06);
      }
      .pt-fullpage .pt-hw-gauge-head { display: flex; justify-content: space-between; font-size: 8.5px; color: var(--pt-muted); font-weight: 700; }
      .pt-fullpage .pt-hw-gauge .pt-temperature-value { font-size: 13px; font-weight: 850; line-height: 1.1; }
      .pt-fullpage .pt-hw-gauge-bar { height: 3px; border-radius: 99px; background: rgba(255, 255, 255, 0.09); overflow: hidden; margin-top: 2px; }
      .pt-fullpage .pt-hw-gauge-bar > i { display: block; height: 100%; border-radius: 99px; }

      .pt-fullpage .pt-hw-chart-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 5px; }
      .pt-fullpage .pt-hw-chart-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .pt-fullpage .pt-temperature-latest button.pt-compact-button.DialogButton {
        width: auto !important; min-width: 0 !important; min-height: 0 !important;
        padding: 3px 9px !important; border-radius: 99px !important; margin: 0 !important;
        font-size: 9.8px !important; line-height: 16px !important; font-weight: 700 !important;
        white-space: nowrap !important;
        border: 1px solid rgba(255, 255, 255, 0.11) !important;
        background: rgba(255, 255, 255, 0.045) !important; color: #b8c6d6 !important;
      }
      .pt-fullpage .pt-temperature-latest button.pt-compact-button.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(255, 255, 255, 0.09) !important;
        border-color: rgba(123, 220, 197, 0.85) !important;
        box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important;
        color: #fff !important;
      }
      .pt-fullpage .pt-hw-temp-card { flex: 1 1 auto; display: flex; flex-direction: column; min-height: 180px; }
      .pt-fullpage .pt-temperature-plot { outline: none; flex: 1 1 0; min-height: 132px; display: flex; flex-direction: column; padding: 4px 6px; box-sizing: border-box; border-radius: 8px; background: rgba(6, 9, 14, 0.48); border: 1px solid rgba(255, 255, 255, 0.06); }
      .pt-fullpage .pt-temperature-plot:is(.gpfocus, .gpfocuswithin, :focus-visible) { border-color: rgba(123, 220, 197, 0.85); box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45); outline: none; }
      .pt-fullpage .pt-temperature-svg-wrap { flex: 1 1 0; min-height: 122px; width: 100%; position: relative; }
      .pt-fullpage .pt-temperature-svg { width: 100%; height: 100%; display: block; cursor: crosshair; }
      .pt-fullpage .pt-hw-mini-svg { width: 100%; height: 92px; display: block; }

      .pt-fullpage .pt-hw-fan-box { padding: 8px 10px !important; }
      .pt-fullpage .pt-hw-fan-box .pt-fan-control { display: flex; flex-direction: column; gap: 5px; }
      .pt-fullpage .pt-hw-fan-box .pt-seg-btns { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; margin-bottom: 0; }
      .pt-fullpage .pt-hw-fan-box button.pt-seg.DialogButton {
        width: 100% !important; min-width: 0 !important; min-height: 22px !important; padding: 2px 8px !important;
        font-size: 9.5px !important; border-radius: 7px !important;
        background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.1); color: #9db0c4;
      }
      .pt-fullpage .pt-hw-fan-box button.pt-seg.DialogButton.on {
        background: rgba(98, 217, 245, 0.16); border-color: rgba(98, 217, 245, 0.48); color: #fff;
      }
      .pt-fullpage .pt-hw-fan-box button.pt-seg.DialogButton:not(:disabled):is(:hover, .gpfocus, :focus-visible) {
        background: rgba(255, 255, 255, 0.09) !important; border-color: rgba(123, 220, 197, 0.85) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important; color: #fff !important;
      }
      .pt-fullpage .pt-hw-fan-box button.pt-seg.DialogButton.on:not(:disabled):is(:hover, .gpfocus, :focus-visible) {
        background: rgba(98, 217, 245, 0.22) !important;
      }
      .pt-fullpage .pt-hw-fan-box button.pt-seg.DialogButton:disabled {
        opacity: 0.42 !important; cursor: not-allowed !important;
        background: rgba(255, 255, 255, 0.03) !important; border-color: rgba(255, 255, 255, 0.06) !important;
        color: #6e7d90 !important; box-shadow: none !important;
      }
      .pt-fullpage .pt-hw-fan-box .pt-fan-notice {
        padding: 6px 9px; border-radius: 8px; font-size: 9.6px; line-height: 1.35; font-weight: 600;
        max-height: 64px; overflow: hidden;
      }
      .pt-fullpage .pt-hw-fan-box .pt-fan-notice.info {
        background: rgba(98, 217, 245, 0.09); border: 1px solid rgba(98, 217, 245, 0.26); color: #bfeef9;
      }
      .pt-fullpage .pt-hw-fan-box .pt-fan-notice.warn {
        background: rgba(242, 177, 121, 0.11); border: 1px solid rgba(242, 177, 121, 0.32); color: #ffd4ad;
      }
      .pt-fullpage .pt-hw-fan-box .pt-full-curve-box { border-radius: 8px; padding: 4px 8px; background: rgba(6, 9, 14, 0.54); border: 1px solid rgba(255, 255, 255, 0.07); }
      .pt-fullpage .pt-hw-fan-box .pt-curve-legend { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 8.2px; color: #8c9aad; margin-bottom: 2px; }
      .pt-fullpage .pt-hw-fan-box .pt-curve-legend span { display: inline-flex; align-items: center; gap: 4px; opacity: 0.72; }
      .pt-fullpage .pt-hw-fan-box .pt-curve-legend span.on { color: #eef4fa; font-weight: 700; opacity: 1; }
      .pt-fullpage .pt-hw-fan-box .pt-curve-legend i { display: inline-block; width: 9px; height: 2px; border-radius: 1px; }
      .pt-fullpage .pt-hw-fan-box .pt-curve-svg { width: 100%; height: 60px; display: block; }
      .pt-fullpage .pt-hw-fan-box .pt-g-pills { display: flex; align-items: center; padding: 8px; border-radius: 8px; background: rgba(98, 217, 245, 0.09); border: 1px solid rgba(98, 217, 245, 0.25); font-size: 10px; color: var(--pt-cyan); font-weight: 700; }

      @container pt-scroll (min-height: 540px) {
        .pt-fullpage .pt-hw-xray { flex: 1 1 auto; min-height: calc(100cqh - 24px); }
      }
      @container pt-hw (min-width: 880px) {
        .pt-fullpage .pt-hw-xray { gap: 11px; }
        .pt-fullpage .pt-hw-top { grid-template-columns: clamp(360px, 34%, 490px) minmax(0, 1fr); gap: 12px; height: clamp(232px, 34cqh, 304px); }
        .pt-fullpage .pt-hw-stage-card { padding: 12px 14px; gap: 10px; }
        .pt-fullpage .pt-hw-twin { width: min(100%, 420px); }
        .pt-fullpage .pt-hw-probes { gap: 6px; }
        .pt-fullpage button.pt-hw-probe-btn.DialogButton { min-height: 30px !important; padding: 4px 6px !important; font-size: 11px !important; border-radius: 8px !important; }
        .pt-fullpage .pt-hw-gauges { gap: 10px; }
        .pt-fullpage button.pt-hw-gauge.DialogButton { padding: 9px 11px !important; gap: 4px; border-radius: 10px !important; }
        .pt-fullpage .pt-hw-gauge-head { font-size: 10.5px; }
        .pt-fullpage .pt-hw-gauge .pt-temperature-value { font-size: 18px; }
        .pt-fullpage .pt-hw-gauge-bar { height: 4px; margin-top: 4px; }
        .pt-fullpage .pt-hw-mini-svg { height: clamp(104px, 16cqh, 152px); }
        .pt-fullpage .pt-hw-fan-box { padding: 12px 14px !important; }
        .pt-fullpage .pt-hw-fan-box button.pt-seg.DialogButton { min-height: 28px !important; font-size: 11.5px !important; padding: 4px 10px !important; }
        .pt-fullpage .pt-hw-fan-box .pt-curve-legend { font-size: 10px; }
        .pt-fullpage .pt-hw-fan-box .pt-curve-svg { height: clamp(82px, 14cqh, 128px); }
        .pt-fullpage .pt-hw-chart-head { margin-bottom: 8px; gap: 10px; }
        .pt-fullpage .pt-temperature-latest button.pt-compact-button.DialogButton { padding: 5px 13px !important; font-size: 11.5px !important; line-height: 16px !important; }
        .pt-fullpage .pt-temperature-plot { min-height: 190px; padding: 6px 8px; }
        .pt-fullpage .pt-temperature-svg-wrap { min-height: 176px; }
      }
      @container pt-hw (max-width: 610px) {
        .pt-fullpage .pt-hw-top { grid-template-columns: minmax(0, 1fr); height: auto; }
        .pt-fullpage .pt-hw-top > .pt-v3-card { height: auto; }
      }
    `}</style>

    <PageQueryStatus loading={query.loading && !timeline} error={query.error} retry={query.refresh} />

    <Focusable className="pt-hw-top" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_Y}>
      <Focusable className="pt-v3-card pt-hw-stage-card" flow-children="column">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 4 }}>
          <span className={`pt-v3-tag ${isDeficit ? "amber" : isExternal ? "gold" : "mint"}`}>{isDeficit ? t("hardware.modeDeficit") : isExternal ? t("hardware.modeExternal") : t("hardware.modeBattery")}{totalSplitW != null ? ` · ${totalSplitW.toFixed(1)}W` : ""}</span>
          {dev.enabled && (
            <button
              type="button"
              className="pt-v3-tag amber"
              data-dev-preview-cycle="hw"
              style={{ cursor: "pointer", border: "1px dashed rgba(242,177,121,0.55)", background: "rgba(242,177,121,0.16)" }}
              onClick={() => cycleDevDevicePreview()}
            >
              {`DEV · ${dev.spec.shortLabel} ↻`}
            </button>
          )}
          <span className={`pt-v3-tag ${chipWarn ? "coral" : "cyan"}`}>{actualRpm != null ? `${Math.round(actualRpm)} RPM` : "—"}</span>
        </div>
        <div className="pt-hw-twin" data-device-kind={profile.kind} data-device-variant={profile.variant} style={rotorDur ? { "--pt-rotor-dur": rotorDur } as React.CSSProperties : undefined}>
          {profile.renderMode === "webp_layers" ? (
            <>
              <img className="pt-hw-layer pt-hw-base" src={`${ART}/${deckHardwareBaseAsset(boardModel)}`} alt="" />
              <img className="pt-hw-layer pt-hw-fan-frame" src={`${ART}/front-fan-front.webp`} alt="" />
              <img className={`pt-hw-layer pt-hw-rotor${rotorDur ? " spin" : ""}`} src={`${ART}/front-rotor.webp`} alt="" />
            </>
          ) : (
            <DeviceVectorChassis profile={profile} spinDur={rotorDur} active={visible} hasTf={hasTf} idPrefix="ptHwVec" className="pt-hw-layer pt-hw-base" />
          )}

          <svg className="pt-hw-svg" viewBox={profile.viewBox} aria-hidden="true">
            <defs>
              <linearGradient id="ptHwExG" x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor={exhaustColor} stopOpacity={(actualRpm ?? 0) > 4500 ? 0.48 : 0.28} />
                <stop offset="100%" stopColor={exhaustColor} stopOpacity="0" />
              </linearGradient>
              <linearGradient id="ptHwBFill" x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor={batTone} stopOpacity="0.30" />
                <stop offset="100%" stopColor={batTone} stopOpacity="0.14" />
              </linearGradient>
              <linearGradient id="ptHwSFill" x1="0" y1={isHorizSsd ? "0" : "1"} x2={isHorizSsd ? "1" : "0"} y2="0">
                <stop offset="0%" stopColor="#6bd6c3" stopOpacity={isHorizSsd ? "0.22" : "0.28"} />
                <stop offset="100%" stopColor="#62d9f5" stopOpacity={isHorizSsd ? "0.36" : "0.14"} />
              </linearGradient>
              <radialGradient id="ptHwClCpu" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor={cCpu.core} stopOpacity={cCpu.op} />
                <stop offset="48%" stopColor={cCpu.halo} stopOpacity={(cCpu.op * 0.52).toFixed(2)} />
                <stop offset="100%" stopColor={cCpu.halo} stopOpacity="0" />
              </radialGradient>
              <radialGradient id="ptHwClWifi" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor={cWifi.core} stopOpacity={cWifi.op} />
                <stop offset="52%" stopColor={cWifi.halo} stopOpacity={(cWifi.op * 0.48).toFixed(2)} />
                <stop offset="100%" stopColor={cWifi.halo} stopOpacity="0" />
              </radialGradient>
              <radialGradient id="ptHwClSsd" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor={cSsd.core} stopOpacity={cSsd.op} />
                <stop offset="55%" stopColor={cSsd.halo} stopOpacity={(cSsd.op * 0.46).toFixed(2)} />
                <stop offset="100%" stopColor={cSsd.halo} stopOpacity="0" />
              </radialGradient>
              <radialGradient id="ptHwClBat" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor={cBat.core} stopOpacity={cBat.op} />
                <stop offset="55%" stopColor={cBat.halo} stopOpacity={(cBat.op * 0.44).toFixed(2)} />
                <stop offset="100%" stopColor={cBat.halo} stopOpacity="0" />
              </radialGradient>
              <clipPath id="ptHwCpBat"><path d={batPath} /></clipPath>
              <clipPath id="ptHwCpSsd"><rect x={ssdFoilClip.x} y={ssdFoilClip.y} width={ssdFoilClip.w} height={ssdFoilClip.h} rx={ssdFoilClip.rx} /></clipPath>
              {profile.vectorChassis && (
                <>
                  <linearGradient id="ptHwBatGripGrad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="292" y2="0">
                    <stop offset="0%" stopColor="#1f1f1f" />
                    <stop offset={`${(((profile.vectorChassis.bezelRect.x - 3.6) / 292) * 100).toFixed(2)}%`} stopColor="#222222" />
                    <stop offset={`${((profile.vectorChassis.bezelRect.x / 292) * 100).toFixed(2)}%`} stopColor="#ffffff" />
                    <stop offset={`${(((profile.vectorChassis.bezelRect.x + profile.vectorChassis.bezelRect.w) / 292) * 100).toFixed(2)}%`} stopColor="#ffffff" />
                    <stop offset={`${(((profile.vectorChassis.bezelRect.x + profile.vectorChassis.bezelRect.w + 3.6) / 292) * 100).toFixed(2)}%`} stopColor="#222222" />
                    <stop offset="100%" stopColor="#1f1f1f" />
                  </linearGradient>
                  <mask id="ptHwBatGripMask">
                    <rect x="0" y="0" width="292" height="118" fill="url(#ptHwBatGripGrad)" />
                    <circle cx={profile.vectorChassis.dpad.cx} cy={profile.vectorChassis.dpad.cy} r="11.5" fill="#000000" />
                    {profile.vectorChassis.sticks[1] && (
                      <circle cx={profile.vectorChassis.sticks[1].cx} cy={profile.vectorChassis.sticks[1].cy} r={profile.vectorChassis.sticks[1].r + 2.6} fill="#000000" />
                    )}
                    {(profile.vectorChassis.trackpadRects ?? []).map((tp, idx) => (
                      <rect key={`hw-msk-tp-${idx}`} x={tp.x - 1.4} y={tp.y - 1.4} width={tp.w + 2.8} height={tp.h + 2.8} rx="4" fill="#000000" />
                    ))}
                  </mask>
                </>
              )}
              <filter id="ptHwBlur" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="4.8" /></filter>
            </defs>

            {(actualRpm ?? 0) > 100 && profile.fans.map((fan) => (
              <polygon
                key={fan.id}
                points={`${fan.exhaust.x1},${fan.exhaust.y} ${fan.exhaust.x2},${fan.exhaust.y} ${fan.exhaust.x2 + Math.max(4, fan.exhaust.spread - 2)},${fan.exhaust.y - exhaustH} ${fan.exhaust.x1 - Math.max(4, fan.exhaust.spread - 2)},${fan.exhaust.y - exhaustH}`}
                fill="url(#ptHwExG)"
              />
            ))}

            <g mask={profile.vectorChassis ? "url(#ptHwBatGripMask)" : undefined}>
              <g clipPath="url(#ptHwCpBat)">
                <rect x={batSpec.fillX} y={batFillY.toFixed(1)} width={batSpec.fillW} height={batGeom.fillH.toFixed(1)} fill="url(#ptHwBFill)" />
                <line x1={batSpec.meniscusX1} y1={batFillY.toFixed(1)} x2={batMeniscusX2} y2={batFillY.toFixed(1)} stroke={batTone} strokeOpacity="0.72" strokeWidth="0.9" />
                {hasValidTemp(batC) && cBat.op > 0 && (
                  <ellipse
                    cx={batSpec.cloud.cx}
                    cy={batSpec.cloud.cy}
                    rx={batSpec.cloud.rx}
                    ry={batSpec.cloud.ry}
                    fill="url(#ptHwClBat)"
                    filter="url(#ptHwBlur)"
                    style={{ mixBlendMode: "screen" }}
                    opacity={sensorFilter === "all" || sensorFilter === "battery_c" ? 1 : 0.2}
                  />
                )}
              </g>
              <path d={batPath} fill="none" stroke={batTone} strokeOpacity={profile.vectorChassis ? "0.40" : "0.52"} strokeWidth={profile.vectorChassis ? "0.85" : "1"} strokeLinejoin="round" />
            </g>

            <g clipPath="url(#ptHwCpSsd)">
              {isHorizSsd ? (
                ssdFillW > 0 ? (
                  <>
                    <rect
                      data-ssd-fill-dir="horizontal"
                      x={ssdFoilClip.x}
                      y={ssdFoilClip.y}
                      width={ssdFillW.toFixed(1)}
                      height={ssdFoilClip.h}
                      fill="url(#ptHwSFill)"
                      opacity={profile.ssd.underFan ? 0.56 : 1}
                    />
                    {nvmeUsedPct > 0 && nvmeUsedPct < 100 && (
                      <line
                        x1={(ssdFoilClip.x + ssdFillW).toFixed(1)}
                        y1={ssdFoilClip.y}
                        x2={(ssdFoilClip.x + ssdFillW).toFixed(1)}
                        y2={(ssdFoilClip.y + ssdFoilClip.h).toFixed(1)}
                        stroke="#7bdcc5"
                        strokeOpacity="0.84"
                        strokeWidth="0.85"
                      />
                    )}
                  </>
                ) : null
              ) : (
                <>
                  <rect
                    data-ssd-fill-dir="vertical"
                    x={ssdFoilClip.x}
                    y={ssdFillY.toFixed(1)}
                    width={ssdFoilClip.w}
                    height={(ssdFillH + 1).toFixed(1)}
                    fill="url(#ptHwSFill)"
                    opacity={profile.ssd.underFan ? 0.56 : 1}
                  />
                  <line
                    x1={ssdFoilClip.x}
                    y1={ssdFillY.toFixed(1)}
                    x2={ssdFoilClip.x + ssdFoilClip.w}
                    y2={ssdFillY.toFixed(1)}
                    stroke="#7bdcc5"
                    strokeOpacity={profile.ssd.underFan ? "0.48" : "0.68"}
                    strokeWidth="0.8"
                  />
                </>
              )}
              {hasValidTemp(ssdC) && cSsd.op > 0 && (
                <ellipse
                  cx={profile.ssd.cloud.cx}
                  cy={profile.ssd.cloud.cy}
                  rx={profile.ssd.cloud.rx}
                  ry={profile.ssd.cloud.ry}
                  fill="url(#ptHwClSsd)"
                  filter="url(#ptHwBlur)"
                  style={{ mixBlendMode: "screen" }}
                  opacity={sensorFilter === "all" || sensorFilter === "ssd_c" ? 1 : 0.2}
                />
              )}
            </g>
            {profile.ssd.underFan ? (
              <g data-under-fan-ssd="hw">
                <rect
                  x={ssdX}
                  y={ssdY1}
                  width={ssdW}
                  height={ssdH}
                  rx="1.2"
                  fill="rgba(16, 54, 78, 0.20)"
                  stroke="rgba(123, 220, 197, 0.72)"
                  strokeWidth="0.8"
                  strokeDasharray="2.2 1.5"
                />
                {profile.ssd.calloutRect && (() => {
                  const cr = profile.ssd.calloutRect;
                  const pinX = +(ssdX + ssdW * 0.54).toFixed(1);
                  const innerX = +(cr.x + 3.0).toFixed(1);
                  const innerW = +(cr.w - 4.0).toFixed(1);
                  const barW = Math.max(0, +((innerW * Math.round(nvmeUsedPct)) / 100).toFixed(1));
                  return (
                    <g data-ssd-callout-badge="hw">
                      <line
                        x1={pinX}
                        y1={ssdY1 + ssdH}
                        x2={pinX}
                        y2={cr.y}
                        stroke="rgba(123, 220, 197, 0.84)"
                        strokeWidth="0.9"
                        strokeDasharray="1.8 1.2"
                      />
                      <circle cx={pinX} cy={ssdY1 + ssdH} r="1.1" fill="#7bdcc5" stroke="#08111a" strokeWidth="0.5" />
                      <rect
                        x={cr.x}
                        y={cr.y}
                        width={cr.w}
                        height={cr.h}
                        rx="2.6"
                        fill="rgba(9, 16, 25, 0.95)"
                        stroke="rgba(123, 220, 197, 0.82)"
                        strokeWidth="0.9"
                      />
                      {barW > 0 && (
                        <>
                          <rect
                            x={innerX}
                            y={+(cr.y + 1.0).toFixed(1)}
                            width={barW}
                            height={+(cr.h - 2.0).toFixed(1)}
                            rx="1.6"
                            fill="rgba(107, 214, 195, 0.34)"
                          />
                          <line
                            x1={+(innerX + barW).toFixed(1)}
                            y1={+(cr.y + 1.1).toFixed(1)}
                            x2={+(innerX + barW).toFixed(1)}
                            y2={+(cr.y + cr.h - 1.1).toFixed(1)}
                            stroke="#7bdcc5"
                            strokeOpacity="0.82"
                            strokeWidth="0.85"
                          />
                        </>
                      )}
                      {[0, 1, 2].map((k) => (
                        <rect
                          key={k}
                          x={(cr.x + 1.0).toFixed(1)}
                          y={(cr.y + 2.0 + k * 2.9).toFixed(1)}
                          width="1.35"
                          height="2.1"
                          rx="0.3"
                          fill="rgba(238, 206, 122, 0.88)"
                        />
                      ))}
                      <text
                        x={+(cr.x + cr.w * 0.53).toFixed(1)}
                        y={+(cr.y + 8.4).toFixed(1)}
                        textAnchor="middle"
                        fill="#ffffff"
                        fontSize="7.0"
                        fontWeight="800"
                        paintOrder="stroke"
                        stroke="rgba(6, 10, 16, 0.96)"
                        strokeWidth="1.45"
                      >
                        {`M.2 ${Math.round(nvmeUsedPct)}%`}
                      </text>
                    </g>
                  );
                })()}
              </g>
            ) : profile.ssd.style === "m2_2280_horizontal" ? (
              <>
                <rect x={ssdFoilClip.x} y={ssdFoilClip.y} width={ssdFoilClip.w} height={ssdFoilClip.h} rx={ssdFoilClip.rx} fill="none" stroke="rgba(123,220,197,0.48)" strokeWidth="0.62" />
                <SsdHarnessOverlay profile={profile} />
              </>
            ) : (
              <rect x={ssdX} y={ssdY1} width={ssdW} height={ssdH} rx="1.2" fill="none" stroke="rgba(123,220,197,0.48)" strokeWidth="0.9" />
            )}

            <g filter="url(#ptHwBlur)" style={{ mixBlendMode: "screen" }}>
              {hasValidTemp(chipC) && cCpu.op > 0 && (
                <ellipse
                  cx={profile.apu.cloud.cx}
                  cy={profile.apu.cloud.cy}
                  rx={profile.apu.cloud.rx}
                  ry={profile.apu.cloud.ry}
                  fill="url(#ptHwClCpu)"
                  opacity={sensorFilter === "all" || sensorFilter === "chip_c" ? 1 : 0.2}
                />
              )}
              {hasValidTemp(wifiC) && cWifi.op > 0 && (
                <ellipse
                  cx={profile.wifi.cloud.cx}
                  cy={profile.wifi.cloud.cy}
                  rx={profile.wifi.cloud.rx}
                  ry={profile.wifi.cloud.ry}
                  fill="url(#ptHwClWifi)"
                  opacity={sensorFilter === "all" || sensorFilter === "wireless_c" ? 1 : 0.2}
                />
              )}
            </g>

            {isExternal ? <>
              <path d={profile.powerVeins.externalToApuPath} fill="none" stroke={veinColor} strokeWidth="1.6" strokeOpacity="0.82" className="pt-hw-vein" />
              {isDeficit ? (
                <path d={profile.powerVeins.externalToBatPath} fill="none" stroke="#f2b179" strokeWidth="1.3" strokeOpacity="0.78" className="pt-hw-vein-rev" />
              ) : isChargingBat ? (
                <path d={profile.powerVeins.externalToBatPath} fill="none" stroke="#7bdcc5" strokeWidth="1.3" strokeOpacity="0.72" className="pt-hw-vein" />
              ) : (
                <path d={profile.powerVeins.externalToBatPath} fill="none" stroke="#7bdcc5" strokeWidth="1.1" strokeOpacity="0.22" strokeDasharray="3 4" />
              )}
              <circle cx={profile.powerVeins.usbPort.cx} cy={profile.powerVeins.usbPort.cy} r="2.8" fill={veinColor} stroke="#0c1017" strokeWidth="0.9" />
            </> : <>
              <path d={profile.powerVeins.batteryToApuPath} fill="none" stroke="#7bdcc5" strokeWidth="1.5" strokeOpacity="0.8" className="pt-hw-vein" />
              {isReversePower && <>
                <path d={profile.powerVeins.reversePowerPath} fill="none" stroke="#62d9f5" strokeWidth="1.5" strokeOpacity="0.82" className="pt-hw-vein" />
                <circle cx={profile.powerVeins.usbPort.cx} cy={profile.powerVeins.usbPort.cy} r="2.8" fill="#62d9f5" stroke="#0c1017" strokeWidth="0.9" />
              </>}
            </>}

            {probe === "apu" && <rect x={profile.bounds.apu.x} y={profile.bounds.apu.y} width={profile.bounds.apu.w} height={profile.bounds.apu.h} rx="3" fill="none" stroke="#fff" strokeWidth="1.4" />}
            {probe === "fan" && profile.fans.map((fan) => (
              <rect
                key={`probe-hl-${fan.id}`}
                data-hw-fan-highlight={fan.id}
                x={fan.bounds.x}
                y={fan.bounds.y}
                width={fan.bounds.w}
                height={fan.bounds.h}
                rx="5"
                fill="none"
                stroke="#fff"
                strokeWidth="1.4"
              />
            ))}
            {probe === "usbc" && <rect x={profile.powerVeins.usbcProbeRect.x} y={profile.powerVeins.usbcProbeRect.y} width={profile.powerVeins.usbcProbeRect.w} height={profile.powerVeins.usbcProbeRect.h} rx="3" fill="none" stroke="#fff" strokeWidth="1.4" />}

            <rect x={profile.powerVeins.overviewHitRect.x} y={profile.powerVeins.overviewHitRect.y} width={profile.powerVeins.overviewHitRect.w} height={profile.powerVeins.overviewHitRect.h} fill="transparent" style={{ cursor: "pointer" }} onClick={() => setProbe("overview")} />
            <rect x={profile.bounds.apu.x} y={profile.bounds.apu.y} width={profile.bounds.apu.w} height={profile.bounds.apu.h} fill="transparent" style={{ cursor: "pointer" }} onClick={() => setProbe("apu")} />
            <rect x={profile.powerVeins.usbcHitRect.x} y={profile.powerVeins.usbcHitRect.y} width={profile.powerVeins.usbcHitRect.w} height={profile.powerVeins.usbcHitRect.h} fill="transparent" style={{ cursor: "pointer" }} onClick={() => setProbe("usbc")} />
            {profile.fans.map((fan, idx) => (
              <rect
                key={`hw-hit-${fan.id}`}
                data-hw-fan-hit={idx}
                x={fan.bounds.x}
                y={fan.bounds.y}
                width={fan.bounds.w}
                height={fan.bounds.h}
                fill="transparent"
                style={{ cursor: "pointer" }}
                onClick={() => setProbe("fan")}
              />
            ))}
          </svg>
        </div>

        <Focusable className="pt-hw-probes" flow-children="row">
          {([
            ["overview", "hardware.overview"],
            ["apu", apuLabelKey],
            ["usbc", "hardware.usbc"],
            ["fan", "hardware.fan"],
          ] as const).map(([id, lbl]) => <Focusable key={id}>
            <DialogButton className={`pt-hw-probe-btn${probe === id ? " active" : ""}`} data-probe={id} aria-pressed={probe === id} onClick={() => setProbe(id)}>{t(lbl)}</DialogButton>
          </Focusable>)}
        </Focusable>
      </Focusable>

      {probe === "overview" && <Focusable className="pt-v3-card" flow-children="column" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 4, padding: "8px 10px" }}>
        <Focusable className="pt-hw-gauges" flow-children="row">
          {SENSORS.map((s) => {
            const val = readingOf(s.id);
            const hasVal = hasValidTemp(val);
            const pal = tempCloudPalette(val, s.cloud);
            const fillPct = !hasVal ? 0 : Math.min(100, Math.max(4, Math.round((val / s.maxC) * 100)));
            return <Focusable key={s.id}>
              <DialogButton
                className={`pt-hw-gauge${sensorFilter === s.id ? " on" : ""}`}
                data-sensor={s.id}
                onClick={() => setSensorFilter((prev) => (prev === s.id ? "all" : s.id))}
              >
                <div className="pt-hw-gauge-head">
                  <span>{t(s.label)}</span>
                </div>
                <strong className="pt-temperature-value" style={{ color: hasVal ? pal.core : "var(--pt-muted)" }}>{formatUnitTemp(val, ui.unit, 1)}</strong>
                <div className="pt-hw-gauge-bar">{hasVal && <i style={{ width: `${fillPct}%`, background: pal.core }} />}</div>
              </DialogButton>
            </Focusable>;
          })}
        </Focusable>

        <div className="pt-v3-dark" style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 9.5 }}>
            <span style={{ color: "var(--pt-text-2)", fontWeight: 700 }}>{t("hardware.powerSplit")}</span>
            <b style={{ color: "#fff" }}>{totalSplitW != null ? `${totalSplitW.toFixed(1)} W` : "—"}</b>
          </div>
          <div className="pt-v3-stack">
            <span style={{ width: `${apuShare}%`, background: "var(--pt-blue)" }} />
            <span style={{ width: `${periphShare}%`, background: "#9fb0c4" }} />
            {batShare > 0 && <span style={{ width: `${batShare}%`, background: "var(--pt-mint)" }} />}
          </div>
          <div className="pt-v3-legend" style={{ justifyContent: "space-between" }}>
            <span><i style={{ background: "var(--pt-blue)" }} />APU <b style={{ color: "#8be6ff" }}>{apuW != null ? `${apuW.toFixed(1)}W` : "—"}</b></span>
            <span><i style={{ background: "#9fb0c4" }} />{t("games.peripheral")} <b style={{ color: "#fff" }}>{periphW != null ? `${periphW.toFixed(1)}W` : "—"}</b></span>
            <span><i style={{ background: isDeficit ? "var(--pt-amber)" : "var(--pt-mint)" }} />{t("flow.battery")} <b style={{ color: isDeficit ? "#ffbe82" : "var(--pt-mint)" }}>{batNetW != null ? `${batNetW > 0 ? "+" : ""}${batNetW.toFixed(1)}W` : "—"}</b></span>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr", gap: 8, alignItems: "center" }}>
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 9, color: "var(--pt-muted)", marginBottom: 4 }}>
              <span>{t("hardware.apuRails")}</span>
              <b style={{ color: "var(--pt-gold)" }}>{apuW != null ? `${apuW.toFixed(1)}W` : "—"}</b>
            </div>
            <div className="pt-v3-stack" style={{ height: 6 }}>
              <span style={{ width: `${railSum > 0 ? Math.round(((gpuRail ?? 0) / railSum) * 100) : 0}%`, background: "var(--pt-violet)" }} />
              <span style={{ width: `${railSum > 0 ? Math.round(((cpuRail ?? 0) / railSum) * 100) : 0}%`, background: "var(--pt-blue)" }} />
              <span style={{ width: `${railSum > 0 ? Math.max(0, 100 - Math.round(((gpuRail ?? 0) / railSum) * 100) - Math.round(((cpuRail ?? 0) / railSum) * 100)) : 0}%`, background: "#9fb0c4" }} />
            </div>
            <div className="pt-v3-legend" style={{ marginTop: 4, fontSize: 8.5, gap: 6 }}>
              <span><i style={{ background: "var(--pt-violet)" }} />GPU {gpuRail != null ? gpuRail.toFixed(1) : "—"}</span>
              <span><i style={{ background: "var(--pt-blue)" }} />CPU {cpuRail != null ? cpuRail.toFixed(1) : "—"}</span>
              <span><i style={{ background: "#9fb0c4" }} />SoC {socRail != null ? socRail.toFixed(1) : "—"}</span>
            </div>
          </div>

          <Focusable>
            <DialogButton className="pt-compact-button" style={{ width: "100%", padding: "4px 8px", minHeight: 0, display: "flex", flexDirection: "column", alignItems: "stretch", gap: 3 }} onClick={() => setProbe("apu")}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 8.5, color: "var(--pt-muted)" }}>
                <span>{t(coresLabelKey)}</span>
                <span style={{ color: "var(--pt-cyan)" }}>→</span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: `repeat(${cores.length}, 1fr)`, gap: 4, alignItems: "end", height: 18 }}>
                {cores.map((v, i) => (
                  <div key={i} style={{ height: `${v == null ? 16 : Math.max(18, Math.round((v / maxCore) * 100))}%`, borderRadius: 2, background: v == null ? "rgba(255,255,255,0.12)" : "linear-gradient(180deg,#62d9f5,#2e6e85)" }} />
                ))}
              </div>
            </DialogButton>
          </Focusable>
        </div>
      </Focusable>}

      {probe === "apu" && <div className="pt-v3-card" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 7 }}>
        <div className="pt-v3-head" style={{ marginBottom: 0 }}>
          <span className="pt-v3-title">{t(apuLabelKey)}</span>
          <span className={`pt-v3-tag ${chipWarn ? "coral" : "cyan"}`}>{formatUnitTemp(chipC, ui.unit, 1)}</span>
        </div>
        <div className="pt-v3-dark" style={{ padding: "6px 8px 3px" }}>
          <svg className="pt-hw-mini-svg" viewBox="0 0 330 96" preserveAspectRatio="xMidYMid meet">
            {[maxCore, maxCore / 2, 0].map((v, i) => {
              const y = 16 + i * 30;
              return <g key={i}>
                <line x1="30" y1={y} x2="320" y2={y} stroke={`rgba(255,255,255,${v === 0 ? 0.16 : 0.08})`} strokeDasharray={v > 0 ? "3 4" : undefined} />
                <text x="26" y={y + 3} textAnchor="end" fill="#7c8da2" fontSize="8">{v.toFixed(1)}</text>
              </g>;
            })}
            {cores.map((val, idx) => {
              const slot = coreLayout[idx] ?? coreLayout[coreLayout.length - 1]!;
              const h = val == null ? 0 : Math.min(60, (val / maxCore) * 60);
              const y = 76 - h;
              const col = val == null ? "#64748b" : val >= 1.2 ? "#f2b179" : val >= 0.8 ? "#62d9f5" : "#7bdcc5";
              return <g key={idx}>
                {val != null && <>
                  <rect x={slot.barX} y={y.toFixed(1)} width={slot.barWidth} height={h.toFixed(1)} rx={slot.barWidth >= 14 ? 4 : 2.5} fill={col} fillOpacity="0.72" />
                  <rect x={slot.barX} y={y.toFixed(1)} width={slot.barWidth} height="2.6" rx="1.3" fill={col} />
                </>}
                {slot.showValueText && (
                  <text x={slot.centerX} y={(val == null ? 70 : y - 4.2).toFixed(1)} textAnchor="middle" fill="#eef4fa" fontSize={slot.valueFontSize} fontWeight="750">{val != null ? (cores.length <= 4 ? `${val.toFixed(2)}W` : val.toFixed(1)) : "—"}</text>
                )}
                <text x={slot.centerX} y="90" textAnchor="middle" fill="#899bb0" fontSize={slot.labelFontSize}>C{idx}</text>
              </g>;
            })}
          </svg>
        </div>
        <div className="pt-v3-kv-grid cols-4">
          <div className="pt-v3-kv"><span className="k">APU</span><span className="v" style={{ color: "var(--pt-gold)" }}>{apuW != null ? `${apuW.toFixed(1)}W` : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">GPU</span><span className="v" style={{ color: "var(--pt-violet)" }}>{gpuRail != null ? `${gpuRail.toFixed(1)}W` : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">CPU</span><span className="v" style={{ color: "var(--pt-blue)" }}>{cpuRail != null ? `${cpuRail.toFixed(1)}W` : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">SoC</span><span className="v">{socRail != null ? `${socRail.toFixed(1)}W` : "—"}</span></div>
        </div>
      </div>}

      {probe === "usbc" && <div className="pt-v3-card" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 7 }}>
        <div className="pt-v3-head" style={{ marginBottom: 0 }}>
          <span className="pt-v3-title">{t("hardware.usbcBus")}</span>
          <span className={`pt-v3-tag ${isDeficit ? "amber" : isExternal ? "gold" : "mint"}`}>
            {isDeficit ? t("hardware.modeDeficit") : isExternal ? t("hardware.modeExternal") : t("hardware.modeBattery")}
          </span>
        </div>
        <div className="pt-v3-dark" style={{ padding: "6px 8px" }}>
          <svg className="pt-hw-mini-svg" viewBox="0 0 330 84" preserveAspectRatio="xMidYMid meet">
            <defs>
              <linearGradient id="ptBusTrk" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stopColor={isDeficit ? "#b4652e" : isExternal ? "#9c883d" : "#288072"} /><stop offset="100%" stopColor="#226a82" /></linearGradient>
              <linearGradient id="ptBusApu" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stopColor="#45b4d6" stopOpacity="0.55" /><stop offset="100%" stopColor="#6ba8f2" stopOpacity="0.82" /></linearGradient>
              <linearGradient id="ptBusPer" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stopColor="#cfd9e4" stopOpacity="0.25" /><stop offset="100%" stopColor="#cfd9e4" stopOpacity="0.48" /></linearGradient>
              <linearGradient id="ptBusBat" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stopColor="#45b4d6" stopOpacity="0.5" /><stop offset="100%" stopColor={isDeficit ? "#f2b179" : "#66d4b7"} stopOpacity="0.84" /></linearGradient>
            </defs>
            <rect x="2" y="4" width="90" height="76" rx="7" fill="url(#ptBusTrk)" stroke="rgba(255,255,255,0.16)" />
            <text x="47" y="40" textAnchor="middle" fill="#fff" fontSize="15" fontWeight="850">{totalSplitW != null ? `${totalSplitW.toFixed(1)}W` : "—"}</text>
            <text x="47" y="55" textAnchor="middle" fill="rgba(238,244,250,0.88)" fontSize="8" fontWeight="650">{isDeficit ? t("hardware.modeDeficit") : isExternal ? t("hardware.modeExternal") : t("hardware.modeBattery")}</text>
            {isExternal ? <>
              <path d="M95 8 C138 8, 156 6, 204 6 L204 28 C156 28, 138 31, 95 31 Z" fill="url(#ptBusApu)" />
              <path d="M95 34 C138 34, 156 33, 204 33 L204 51 C156 51, 138 52, 95 52 Z" fill="url(#ptBusPer)" />
              <path d="M95 55 C138 55, 156 55, 204 55 L204 77 C156 77, 138 74, 95 74 Z" fill="url(#ptBusBat)" />
              <rect x="208" y="2" width="118" height="24" rx="5" fill="rgba(10,14,21,0.82)" stroke="rgba(255,255,255,0.1)" />
              <text x="216" y="17" fill="#c2d0df" fontSize="8.5" fontWeight="650">APU</text>
              <text x="319" y="17.5" textAnchor="end" fill="#8be6ff" fontSize="10" fontWeight="800">{apuW != null ? `${apuW.toFixed(1)}W` : "—"}</text>
              <rect x="208" y="30" width="118" height="24" rx="5" fill="rgba(10,14,21,0.82)" stroke="rgba(255,255,255,0.1)" />
              <text x="216" y="45" fill="#c2d0df" fontSize="8.5" fontWeight="650">{t("games.peripheral")}</text>
              <text x="319" y="45.5" textAnchor="end" fill="#eef4fa" fontSize="10" fontWeight="800">{periphW != null ? `${periphW.toFixed(1)}W` : "—"}</text>
              <rect x="208" y="58" width="118" height="24" rx="5" fill="rgba(10,14,21,0.82)" stroke="rgba(255,255,255,0.1)" />
              <text x="216" y="73" fill={isDeficit ? "#ffbe82" : "#c2d0df"} fontSize="8.5" fontWeight="650">{isDeficit ? `${t("flow.batteryAssist")} ←` : t("flow.battery")}</text>
              <text x="319" y="73.5" textAnchor="end" fill={isDeficit ? "#ffbe82" : "#8ef0d6"} fontSize="10" fontWeight="800">{batNetW != null ? `${batNetW > 0 ? "+" : ""}${batNetW.toFixed(1)}W` : "—"}</text>
            </> : <>
              <path d="M95 10 C138 10, 156 8, 204 8 L204 38 C156 38, 138 40, 95 40 Z" fill="url(#ptBusApu)" />
              <path d="M95 44 C138 44, 156 46, 204 46 L204 76 C156 76, 138 74, 95 74 Z" fill="url(#ptBusPer)" />
              <rect x="208" y="6" width="118" height="34" rx="5" fill="rgba(10,14,21,0.82)" stroke="rgba(255,255,255,0.1)" />
              <text x="216" y="26" fill="#c2d0df" fontSize="9" fontWeight="650">APU</text>
              <text x="319" y="27" textAnchor="end" fill="#8be6ff" fontSize="11" fontWeight="800">{apuW != null ? `${apuW.toFixed(1)}W` : "—"}</text>
              <rect x="208" y="44" width="118" height="34" rx="5" fill="rgba(10,14,21,0.82)" stroke="rgba(255,255,255,0.1)" />
              <text x="216" y="64" fill="#c2d0df" fontSize="9" fontWeight="650">{t("games.peripheral")}</text>
              <text x="319" y="65" textAnchor="end" fill="#eef4fa" fontSize="11" fontWeight="800">{periphW != null ? `${periphW.toFixed(1)}W` : "—"}</text>
            </>}
          </svg>
        </div>
        <div className="pt-v3-kv-grid cols-4">
          <div className="pt-v3-kv"><span className="k">VBUS</span><span className="v" style={{ color: "var(--pt-cyan)" }}>{flow?.input_v != null ? `${flow.input_v.toFixed(2)}V` : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">IBUS</span><span className="v">{flow?.input_a != null ? `${flow.input_a.toFixed(2)}A` : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">PD</span><span className="v" style={{ color: isDeficit ? "var(--pt-amber)" : "var(--pt-mint)" }}>{flow?.pd_voltage_v != null && flow?.pd_current_a != null ? `${Math.round(flow.pd_voltage_v * flow.pd_current_a)}W` : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">{t("hardware.status")}</span><span className="v" style={{ color: isDeficit ? "var(--pt-amber)" : "var(--pt-mint)" }}>{isDeficit ? t("hardware.stateSupplement") : isExternal ? t("hardware.statePassthrough") : t("hardware.stateBattery")}</span></div>
        </div>
      </div>}

      {probe === "fan" && (() => {
        const readOnlyFan = fanUnsupported(fanStatus);
        const rpmVal = actualRpm != null && Number.isFinite(actualRpm) ? Math.max(0, Math.round(actualRpm)) : null;
        const rpmScalePct = rpmVal != null ? Math.min(100, Math.round((rpmVal / 6000) * 100)) : 0;
        const airflowTierKey: MessageKey =
          rpmVal == null || rpmVal <= 0
            ? "fan.airflowZero"
            : rpmVal < 2600
              ? "fan.airflowQuiet"
              : rpmVal < 4200
                ? "fan.airflowBalanced"
                : "fan.airflowHigh";
        return (
          <Focusable className="pt-v3-card pt-hw-fan-box" flow-children="column" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 6 }}>
            <div className="pt-v3-head" style={{ marginBottom: 0 }}>
              <span className="pt-v3-title">{t("fan.title")}</span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                {readOnlyFan && <span className="pt-v3-tag mint">{t("fan.ecAutoTag")}</span>}
                <span className="pt-v3-tag cyan">{rpmVal != null ? `${rpmVal} RPM` : "—"}</span>
              </div>
            </div>
            <FanControl active={visible} onStatus={setFanStatus} onUiInput={setFanInput}>
              <QamFanCurve
                chip={chipC}
                ssd={ssdC}
                watts={totalSplitW}
                rpm={actualRpm}
                open={visible && probe === "fan"}
                unit={ui.unit}
                boardModel={boardModel}
              />
            </FanControl>
            {readOnlyFan && (
              <div
                data-fan-readonly="1"
                style={{
                  flex: "1 1 auto",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "center",
                  gap: 7,
                  padding: "7px 10px",
                  borderRadius: 8,
                  background: "rgba(6, 10, 16, 0.56)",
                  border: "1px solid rgba(98, 217, 245, 0.16)",
                  minHeight: 0,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  {(() => {
                    const rpms = preview.powerInfo?.thermals?.fan_rpms;
                    if (profile.fans.length > 1 && Array.isArray(rpms) && rpms.length >= 2) {
                      return (
                        <div style={{ display: "flex", alignItems: "baseline", gap: 10, minWidth: 0, flexWrap: "wrap" }} data-hw-dual-fan-rpm="1">
                          <span style={{ display: "inline-flex", alignItems: "baseline", gap: 4 }}>
                            <span style={{ fontSize: 9.2, fontWeight: 750, color: "#9eb6ce" }}>{t("fan.leftFan")}</span>
                            <span style={{ fontSize: 15, fontWeight: 850, color: "#eef6ff", lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>{Math.round(rpms[0])}</span>
                            <span style={{ fontSize: 8.6, fontWeight: 700, color: "var(--pt-cyan)" }}>RPM</span>
                          </span>
                          <span style={{ color: "rgba(255,255,255,0.22)", fontSize: 10 }}>·</span>
                          <span style={{ display: "inline-flex", alignItems: "baseline", gap: 4 }}>
                            <span style={{ fontSize: 9.2, fontWeight: 750, color: "#9eb6ce" }}>{t("fan.rightFan")}</span>
                            <span style={{ fontSize: 15, fontWeight: 850, color: "#eef6ff", lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>{Math.round(rpms[1])}</span>
                            <span style={{ fontSize: 8.6, fontWeight: 700, color: "var(--pt-cyan)" }}>RPM</span>
                          </span>
                        </div>
                      );
                    }
                    return (
                      <div style={{ display: "flex", alignItems: "baseline", gap: 6, minWidth: 0 }}>
                        <span style={{ fontSize: 16, fontWeight: 850, color: "#eef6ff", lineHeight: 1 }}>
                          {rpmVal != null ? `${rpmVal}` : "—"}
                        </span>
                        <span style={{ fontSize: 9.2, fontWeight: 700, color: "var(--pt-cyan)" }}>RPM</span>
                        <span style={{ fontSize: 9.2, fontWeight: 700, color: chipWarn ? "var(--pt-amber)" : "var(--pt-mint)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {`· ${t(airflowTierKey)}`}
                        </span>
                      </div>
                    );
                  })()}
                  <span style={{ fontSize: 8.8, fontWeight: 750, color: "#9eb6ce", flexShrink: 0 }}>
                    {profile.fans.length > 1 ? `2× ${t("fan.dualTopology")}` : t("fan.singleTopology")}
                  </span>
                </div>
                <div style={{ height: 6, borderRadius: 99, background: "rgba(255, 255, 255, 0.08)", overflow: "hidden" }}>
                  <div
                    style={{
                      width: `${Math.max(rpmVal && rpmVal > 0 ? 5 : 0, rpmScalePct)}%`,
                      height: "100%",
                      borderRadius: 99,
                      background: chipWarn
                        ? "linear-gradient(90deg, #62d9f5, #f2a154)"
                        : "linear-gradient(90deg, #62d9f5, #7bdcc5)",
                      transition: "width 0.25s ease",
                    }}
                  />
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 8.4, color: "var(--pt-muted)", lineHeight: 1.25 }}>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t("fan.ecManagedNote")}</span>
                  <span style={{ color: "#b9cde0", fontWeight: 700, flexShrink: 0 }}>{t("fan.readOnlyTag")}</span>
                </div>
              </div>
            )}
            <div className="pt-v3-kv-grid cols-4">
              <div className="pt-v3-kv"><span className="k">{t("hardware.fan")}</span><span className="v" style={{ color: "var(--pt-cyan)" }}>{rpmVal != null ? rpmVal : "—"}</span></div>
              <div className="pt-v3-kv"><span className="k">APU</span><span className="v" style={{ color: cCpu.core }}>{formatUnitTemp(chipC, ui.unit, 1)}</span></div>
              <div className="pt-v3-kv"><span className="k">SSD</span><span className="v" style={{ color: cSsd.core }}>{formatUnitTemp(ssdC, ui.unit, 1)}</span></div>
              <div className="pt-v3-kv">
                <span className="k">{t("hardware.status")}</span>
                <span
                  className="v"
                  data-hw-fan-status={readOnlyFan ? undefined : fanUi.hardwareStatusTone}
                  style={{ color: readOnlyFan ? "var(--pt-mint)" : fanToneCssVar(fanUi.hardwareStatusTone) }}
                >
                  {readOnlyFan ? t("fan.automatic") : fanUi.hardwareStatusKey ? t(fanUi.hardwareStatusKey) : "—"}
                </span>
              </div>
            </div>
          </Focusable>
        );
      })()}
    </Focusable>

    <Focusable className="pt-v3-card pt-hw-temp-card" flow-children="column">
      <div className="pt-hw-chart-head">
        <Focusable className="pt-hw-chart-controls" flow-children="row">
          <span className="pt-v3-title">{t("hardware.fourSensors")}</span>
          {selected !== null && <time className="pt-temperature-time pt-v3-tag cyan" dateTime={new Date(selected * 1000).toISOString()}>{timeText(selected, true)}</time>}
          <Focusable className="pt-temperature-ranges pt-v3-seg" flow-children="row" role="group" aria-label={t("range.aria")}>
            {RANGES.map(([seconds, label]) => <Focusable key={seconds} preferredFocus={view.focus === "range" && seconds === range}>
              <DialogButton className={`pt-compact-button${seconds === range ? " on" : ""}`} aria-pressed={seconds === range} onClick={() => { if (seconds !== range) { setRange(seconds); setCursor(null); } }}>{t(label)}</DialogButton>
            </Focusable>)}
          </Focusable>
          {selected !== null && <Focusable className="pt-temperature-latest">
            <DialogButton className="pt-compact-button" aria-pressed={!pinned} onClick={() => setCursor(null)}>{t("temperature.latest")}</DialogButton>
          </Focusable>}
        </Focusable>

        <div className="pt-v3-legend">
          {SENSORS.map((s) => {
            const v = readingOf(s.id);
            const active = sensorFilter === "all" || sensorFilter === s.id;
            return <span key={s.id} style={{ cursor: "pointer", opacity: active ? 1 : 0.35 }} onClick={() => setSensorFilter((prev) => (prev === s.id ? "all" : s.id))}>
              <i style={{ background: s.color }} />{t(s.label)} <b style={{ color: "#fff" }}>{formatUnitTemp(v, ui.unit, 1)}</b>
            </span>;
          })}
        </div>
      </div>

      {timeline && sensorPlots ? <Focusable
        noFocusRing
        {...({ focusableIfEmpty: true } as Record<string, unknown>)}
        className="pt-temperature-plot"
        role="group"
        aria-label={t("temperature.title")}
        onOKActionDescription={t("chart.selectSamples")}
        tabIndex={times.length ? 0 : -1}
        onGamepadDirection={(event) => {
          const btn = event.detail.button;
          if (btn !== GamepadButton.DIR_LEFT && btn !== GamepadButton.DIR_RIGHT) return false;
          if (!moveCursor(btn === GamepadButton.DIR_LEFT ? -1 : 1)) return false;
          event.preventDefault();
          return true;
        }}
      >
        <div ref={chartBox.ref} className="pt-temperature-svg-wrap">
        <svg
          className="pt-temperature-svg"
          viewBox={`0 0 ${chartW} ${chartH}`}
          onClick={(event) => {
            if (!times.length) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const frac = Math.max(0, Math.min(1, ((event.clientX - rect.left) / rect.width * chartW - plotL) / (plotR - plotL)));
            const targetTs = timeline.start + frac * span;
            const nearest = times.reduce((best, ts) => (Math.abs(ts - targetTs) < Math.abs(best - targetTs) ? ts : best));
            setCursor(nearest === latest ? null : nearest);
          }}
        >
          {[90, 75, 60, 45, 30].map((v) => (
            <g key={v}>
              <line x1={plotL} y1={yOf(v).toFixed(1)} x2={plotR} y2={yOf(v).toFixed(1)} stroke="rgba(255,255,255,0.08)" strokeDasharray="3 4" />
              <text x={plotL - 6} y={(yOf(v) + (wideChart ? 3.5 : 3)).toFixed(1)} textAnchor="end" fill="#7c8da2" fontSize={labelFontSize}>{formatUnitTemp(v, ui.unit, 0)}</text>
            </g>
          ))}
          <line x1={plotL} y1={yOf(APU_WARN_C).toFixed(1)} x2={plotR} y2={yOf(APU_WARN_C).toFixed(1)} stroke="#ff6b3b" strokeOpacity="0.45" strokeDasharray="4 3" />
          <text x={plotR - 2} y={(yOf(APU_WARN_C) - 4).toFixed(1)} textAnchor="end" fill="#ff8a5c" fontSize={warnFontSize}>{formatUnitTemp(APU_WARN_C, ui.unit, 0)}</text>

          {sensorPlots.map((plot) => {
            const dim = sensorFilter !== "all" && sensorFilter !== plot.id;
            return <g key={plot.id} data-sensor={plot.id}>
              <g className="pt-temperature-traces" fill="none" stroke={plot.color} strokeOpacity={dim ? 0.2 : 0.95} strokeWidth={dim ? 1 : (wideChart ? plot.width * 1.15 : plot.width)} strokeLinecap="round" strokeLinejoin="round">
                {plot.traces.map((seg, i) => (
                  <path key={i} d={`M${seg.join("L")}${seg.length === 1 ? "h0.01" : ""}`} />
                ))}
              </g>
            </g>;
          })}

          {xTicks.map((ts, idx) => (
            <text key={idx} x={xOf(ts).toFixed(1)} y={chartH - (wideChart ? 6 : 4)} textAnchor={idx === 0 ? "start" : idx === xTicks.length - 1 ? "end" : "middle"} fill="#7c8da2" fontSize={labelFontSize}>
              {timeFmt.format(ts * 1000)}
            </text>
          ))}

          {markerX !== null && <>
            <line className="pt-temperature-marker" x1={markerX.toFixed(1)} x2={markerX.toFixed(1)} y1={plotT} y2={plotB} stroke="#fff" strokeOpacity="0.6" strokeDasharray="3 3" />
            {sensorPlots.map((plot) => {
              const v = selected !== null ? plot.byTime.get(selected) : undefined;
              return v === undefined ? null : <circle key={plot.id} cx={markerX.toFixed(1)} cy={yOf(v).toFixed(1)} r={markerR} fill={plot.color} stroke="#0c1017" strokeWidth="1.4" />;
            })}
          </>}
        </svg>
        </div>
      </Focusable> : <p className="pt-muted">{t("temperature.empty")}</p>}
    </Focusable>

    <div className="pt-temperature-announcement" role="status" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)" }}>
      {pinned && selected !== null && `${timeText(selected, true)} · ${SENSORS.map((s) => `${t(s.label)}: ${formatUnitTemp(readingOf(s.id), ui.unit, 1)}`).join(" · ")}`}
    </div>
  </Focusable>;
}
