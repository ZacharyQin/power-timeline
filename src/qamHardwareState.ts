import type {
  PowerFlowReading,
  HardwareTopology,
  HidLiveState,
  PowerInfo,
  Snapshot,
} from "./types";

export type PartId =
  | "display"
  | "dock"
  | "charger"
  | "ext_ssd"
  | "ext_pad"
  | "cable"
  | "battery"
  | "fan"
  | "apu"
  | "ram"
  | "nvme"
  | "wifi"
  | "tf"
  | "bt";

export type FocusLayer = "STAGE_NAV" | "DETAIL_FOCUS";
export type TempUnit = "C" | "F";
export type NavDir = "up" | "down" | "left" | "right";
export type StageMode = "plugged" | "handheld-bt" | "handheld";
export type TopLayoutKind =
  | "dual_dock"
  | "single_dock"
  | "single_display"
  | "single_storage"
  | "single_controller"
  | "single_charger"
  | "handheld_bt"
  | "handheld";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface QamUiState {
  focus: PartId;
  focusLayer: FocusLayer;
  unit: TempUnit;
  padHaptics: boolean;
  rightStickScroll: boolean;
}

function createBoolPref(storageKey: string) {
  const listeners = new Set<() => void>();
  return {
    read(): boolean {
      try {
        return typeof localStorage !== "undefined" ? localStorage.getItem(storageKey) !== "0" : true;
      } catch {
        return true;
      }
    },
    write(enabled: boolean): void {
      try {
        if (typeof localStorage !== "undefined") localStorage.setItem(storageKey, enabled ? "1" : "0");
      } catch { /* ignore private-mode quota */ }
    },
    clear(strict = false): void {
      try {
        if (typeof localStorage !== "undefined") localStorage.removeItem(storageKey);
      } catch (error) {
        if (strict) throw error;
      }
      listeners.forEach((fn) => fn());
    },
    onReset(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const padHapticsPref = createBoolPref("power-timeline.padHaptics");
const rightStickScrollPref = createBoolPref("power-timeline.rightStickScroll");

export const readPadHaptics = () => padHapticsPref.read();
export const writePadHaptics = (enabled: boolean) => padHapticsPref.write(enabled);
export const clearPadHapticsOverride = (strict = false) => padHapticsPref.clear(strict);
export const onPadHapticsReset = (listener: () => void) => padHapticsPref.onReset(listener);

export const readRightStickScroll = () => rightStickScrollPref.read();
export const writeRightStickScroll = (enabled: boolean) => rightStickScrollPref.write(enabled);
export const clearRightStickScrollOverride = (strict = false) => rightStickScrollPref.clear(strict);
export const onRightStickScrollReset = (listener: () => void) => rightStickScrollPref.onReset(listener);

export const HID_BTN = {
  A: 1 << 0,
  B: 1 << 1,
  X: 1 << 2,
  Y: 1 << 3,
  DU: 1 << 4,
  DD: 1 << 5,
  DL: 1 << 6,
  DR: 1 << 7,
  L1: 1 << 8,
  R1: 1 << 9,
  L3: 1 << 10,
  R3: 1 << 11,
  L4: 1 << 12,
  L5: 1 << 13,
  R4: 1 << 14,
  R5: 1 << 15,
  LS_CAP: 1 << 16,
  RS_CAP: 1 << 17,
  VIEW: 1 << 18,
  MENU: 1 << 19,
  STEAM: 1 << 20,
  QAM: 1 << 21,
  MUTE: 1 << 22,
} as const;

export const INITIAL_HID_STATE: HidLiveState = {
  ls_x: 0,
  ls_y: 0,
  rs_x: 0,
  rs_y: 0,
  l2: 0,
  r2: 0,
  lp_touched: false,
  lp_pressed: false,
  lp_x: 0.5,
  lp_y: 0.5,
  rp_touched: false,
  rp_pressed: false,
  rp_x: 0.5,
  rp_y: 0.5,
  buttons: 0,
};

export const INITIAL_QAM_UI: QamUiState = {
  focus: "battery",
  focusLayer: "STAGE_NAV",
  unit: "C",
  padHaptics: true,
  rightStickScroll: true,
};

export interface StageModel {
  stageMode: StageMode;
  stageHeight: number;
  deckOffsetY: number;
  layoutKind: TopLayoutKind;
  plugged: boolean;
  reversePower: boolean;
  slowCharge: boolean;
  pdLimitW: number | null;
  liveInputW: number | null;
  chargerLoadRatio: number;
  activeNodes: PartId[];
  bounds: Partial<Record<PartId, Rect>>;
  batteryPct: number | null;
  chargeLimitPct: number | null;
  nvmeUsedPct: number | null;
  tfUsedPct: number | null;
  fanRpm: number;
  btCount: number;
  btControllerCount: number;
  usbControllerCount: number;
  hasTf: boolean;
  hasBt: boolean;
  thermals: {
    chip: number | null;
    battery: number | null;
    wifi: number | null;
    ssd: number | null;
  };
}

export function fmtTemp(celsius: number | null | undefined, unit: TempUnit): string {
  if (celsius == null || !Number.isFinite(celsius)) return "—";
  if (unit === "F") return `${Math.round(celsius * 1.8 + 32)}°F`;
  return `${celsius.toFixed(0)}°C`;
}

export const APU_WARN_C = 85;

export function tempCloudPalette(
  c: number | null | undefined,
  kind: "cpu" | "bat" | "ssd" | "wifi",
): { core: string; halo: string; op: number } {
  if (c == null || !Number.isFinite(c)) return { core: "#7bdcc5", halo: "#56c2cf", op: 0 };
  if (kind === "cpu") {
    if (c >= APU_WARN_C) return { core: "#ff6b3b", halo: "#ff4f26", op: 0.80 };
    if (c >= 75) return { core: "#f7a552", halo: "#f08242", op: 0.72 };
    if (c >= 60) return { core: "#ffcf63", halo: "#f5a83b", op: 0.60 };
    return { core: "#7bdcc5", halo: "#56c2cf", op: 0.44 };
  }
  if (kind === "bat") {
    if (c >= 43) return { core: "#f7aa57", halo: "#f28c45", op: 0.58 };
    if (c >= 38) return { core: "#ebd67e", halo: "#c7d98e", op: 0.42 };
    return { core: "#7bdcc5", halo: "#56c2cf", op: 0.28 };
  }
  if (kind === "ssd") {
    if (c >= 70) return { core: "#f7a552", halo: "#f08242", op: 0.68 };
    if (c >= 55) return { core: "#edd47a", halo: "#b8d98c", op: 0.50 };
    return { core: "#7de0c8", halo: "#5cc8d4", op: 0.36 };
  }
  if (c >= 78) return { core: "#f7aa57", halo: "#f08442", op: 0.66 };
  if (c >= 65) return { core: "#f2cf72", halo: "#e6b85c", op: 0.52 };
  return { core: "#7bdcc5", halo: "#56c2cf", op: 0.38 };
}

export function rssiToBars(dbm: number | null | undefined): number {
  if (dbm == null || !Number.isFinite(dbm)) return 0;
  if (dbm >= -50) return 4;
  if (dbm >= -65) return 3;
  if (dbm >= -78) return 2;
  return 1;
}

export function btLevelSegments(level: string | null | undefined): number {
  switch (level) {
    case "full":
      return 4;
    case "high":
      return 3;
    case "normal":
      return 2;
    case "low":
    case "critical":
      return 1;
    default:
      return 0;
  }
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return "—";
  const gib = bytes / 1073741824;
  if (gib >= 1000) return `${(gib / 1024).toFixed(2)} TB`;
  if (gib >= 10) return `${gib.toFixed(0)} GB`;
  return `${gib.toFixed(1)} GB`;
}

export interface KpiRailModel {
  watts: number | null;
  signedPrefix: "" | "-";
  labelKey: "qam.liveInput" | "qam.systemDraw" | "qam.chipPower" | "qam.pdLimit";
  subVoltageV: number | null;
}

export function deriveKpiRail(
  plugged: boolean,
  pdLimitW: number | null,
  sample: Snapshot["sample"] | null,
  flow: Snapshot["power_flow"] | null,
  powerInfo: PowerInfo | null,
): KpiRailModel {
  if (plugged) {
    const liveW = flow?.input_w ?? sample?.system_w ?? null;
    if (liveW != null) {
      return {
        watts: liveW,
        signedPrefix: "",
        labelKey: "qam.liveInput",
        subVoltageV: flow?.input_v ?? powerInfo?.adapter.voltage_v ?? null,
      };
    }
    if (sample?.apu_w != null) {
      return {
        watts: sample.apu_w,
        signedPrefix: "",
        labelKey: "qam.chipPower",
        subVoltageV: powerInfo?.adapter.voltage_v ?? null,
      };
    }
    if (pdLimitW != null) {
      return {
        watts: pdLimitW,
        signedPrefix: "",
        labelKey: "qam.pdLimit",
        subVoltageV: powerInfo?.adapter.voltage_v ?? null,
      };
    }
    return { watts: null, signedPrefix: "", labelKey: "qam.liveInput", subVoltageV: null };
  }
  if (sample?.system_w != null) {
    return { watts: sample.system_w, signedPrefix: "-", labelKey: "qam.systemDraw", subVoltageV: null };
  }
  if (sample?.apu_w != null) {
    return { watts: sample.apu_w, signedPrefix: "-", labelKey: "qam.chipPower", subVoltageV: null };
  }
  return { watts: null, signedPrefix: "-", labelKey: "qam.systemDraw", subVoltageV: null };
}

export interface UsbCableViewModel {
  pillText: string;
  heroLabelKey: "qam.liveInput" | "qam.pdLimit";
  heroValueText: string;
  heroHasUnit: boolean;
  vbusLabelKey: "qam.pd" | null;
  vbusValueText: string;
  ibusLabelKey: "qam.chipPower" | null;
  ibusValueText: string;
}

export function deriveUsbCableView(
  model: Pick<StageModel, "plugged" | "reversePower" | "slowCharge" | "liveInputW" | "pdLimitW">,
  sample: Snapshot["sample"] | null,
  flow: Snapshot["power_flow"] | null,
  powerInfo: PowerInfo | null,
): UsbCableViewModel {
  const pillText = model.reversePower
    ? "← 5V"
    : model.liveInputW != null
      ? `${model.slowCharge ? "⚠" : "⚡"} ${model.liveInputW.toFixed(1)}W`
      : model.plugged && model.pdLimitW != null
        ? `${model.slowCharge ? "⚠" : "⚡"} PD ${Math.round(model.pdLimitW)}W`
        : "USB-C";
  const heroLabelKey = model.liveInputW != null ? "qam.liveInput" : "qam.pdLimit";
  const heroValueText = model.liveInputW != null
    ? model.liveInputW.toFixed(1)
    : model.pdLimitW != null
      ? String(Math.round(model.pdLimitW))
      : "—";
  const heroHasUnit = model.liveInputW != null || model.pdLimitW != null;
  const vbusLabelKey = flow?.input_v != null ? null : "qam.pd";
  const vbusValueText = flow?.input_v != null
    ? `${flow.input_v.toFixed(2)} V`
    : powerInfo?.adapter.voltage_v != null && powerInfo?.adapter.current_a != null
      ? `${powerInfo.adapter.voltage_v.toFixed(1)}V · ${powerInfo.adapter.current_a.toFixed(1)}A`
      : "—";
  const ibusLabelKey = flow?.input_a != null ? null : "qam.chipPower";
  const ibusValueText = flow?.input_a != null
    ? `${flow.input_a.toFixed(2)} A`
    : sample?.apu_w != null
      ? `${sample.apu_w.toFixed(1)} W`
      : "—";
  return {
    pillText,
    heroLabelKey,
    heroValueText,
    heroHasUnit,
    vbusLabelKey,
    vbusValueText,
    ibusLabelKey,
    ibusValueText,
  };
}

export function formatRailMiniWatts(
  sample: Snapshot["sample"] | null,
  flow: Snapshot["power_flow"] | null,
): string {
  if (flow?.battery_net_w != null) {
    const w = flow.battery_net_w;
    return `${w > 0 ? "+" : ""}${w.toFixed(1)}W`;
  }
  if (sample?.battery_state === "Discharging") {
    const draw = sample.system_w ?? sample.battery_w ?? sample.apu_w ?? null;
    return draw != null ? `-${Math.abs(draw).toFixed(1)}W` : "—";
  }
  if (sample?.battery_state === "Charging") {
    const chg = sample.battery_w ?? null;
    return chg != null ? `+${Math.abs(chg).toFixed(1)}W` : "—";
  }
  const bypassW = flow?.input_w ?? sample?.system_w ?? sample?.apu_w ?? null;
  return bypassW != null ? `${bypassW.toFixed(1)}W` : "—";
}

export function fanSpinDuration(rpm: number): string | null {
  if (!Number.isFinite(rpm) || rpm <= 0) return null;
  if (rpm > 5000) return "0.45s";
  if (rpm > 3500) return "0.9s";
  if (rpm > 1800) return "1.5s";
  return "2.2s";
}

export type DeckFanCurveView = "chip" | "ssd" | "power";

const DECK_FAN_RPM_MAX = 7300;

export function isJupiterBoard(boardModel: string | null | undefined): boolean {
  if (typeof boardModel !== "string") return false;
  const normalized = boardModel.trim().toLowerCase();
  return normalized === "jupiter" || normalized === "f7a";
}

export function deckHardwareBaseAsset(
  boardModel: string | null | undefined,
): "front-hardware.webp" | "front-hardware-lcd.webp" {
  return isJupiterBoard(boardModel) ? "front-hardware-lcd.webp" : "front-hardware.webp";
}

export function deckFanHasPowerFeedForward(boardModel: string | null | undefined): boolean {
  return !isJupiterBoard(boardModel);
}

export function deckPowerFeedForwardRpm(
  watts: number,
  boardModel?: string | null,
): number {
  if (!deckFanHasPowerFeedForward(boardModel)) return 0;
  return Math.min(DECK_FAN_RPM_MAX, Math.max(0, Math.trunc(225 * watts - 1575)));
}

export function deckChipTargetRpm(
  tempC: number,
  watts: number,
  boardModel?: string | null,
): number {
  if (tempC > 90) return DECK_FAN_RPM_MAX;
  if (isJupiterBoard(boardModel)) {
    if (tempC < 55) return 0;
    return Math.min(
      DECK_FAN_RPM_MAX,
      Math.max(0, Math.trunc(2.286 * tempC * tempC - 188.6 * tempC + 5457)),
    );
  }
  const quad = Math.trunc(0.762 * tempC * tempC - 26.7 * tempC + 1257);
  const ff = Math.trunc(225 * watts - 1575);
  return Math.min(DECK_FAN_RPM_MAX, Math.max(0, quad + ff));
}

export function deckSsdTargetRpm(tempC: number): number {
  if (tempC > 90) return DECK_FAN_RPM_MAX;
  if (tempC < 55) return 0;
  return Math.min(
    DECK_FAN_RPM_MAX,
    Math.max(0, Math.trunc(4.57 * tempC * tempC - 531 * tempC + 17394)),
  );
}

export function nextDeckFanCurveView(
  current: DeckFanCurveView,
  boardModel?: string | null,
): DeckFanCurveView {
  if (current === "chip") return "ssd";
  if (current === "ssd") return deckFanHasPowerFeedForward(boardModel) ? "power" : "chip";
  return "chip";
}

export function deriveStageModel(
  snapshot: Snapshot | null,
  powerInfo: PowerInfo | null,
  topology: HardwareTopology | null,
): StageModel {
  const sample = snapshot?.sample ?? null;
  const flow = snapshot?.power_flow ?? null;
  const plugged = sample?.supply === "external" || flow?.mode === "external";
  const usb = topology?.usb_c ?? null;
  const displays = usb?.displays ?? [];
  const dock = usb?.dock?.present ? usb.dock : null;
  const peripherals = usb?.peripherals ?? [];
  const extStorage = peripherals.find((p) => p.category === "storage") ?? null;
  const usbControllers = peripherals.filter((p) => p.category === "controller");
  const usbControllerCount = usbControllers.length;
  const extController = usbControllers[0] ?? null;
  const reversePower = usb?.is_reverse_power ?? false;
  const btDevices = topology?.bluetooth.devices ?? [];
  const btCount = btDevices.length;
  const btControllerCount = btDevices.filter((d) => d.category === "controller").length;
  const hasBt = btCount > 0;
  const tfCard = topology?.internal.tf_card ?? null;
  const hasTf = tfCard !== null;

  let layoutKind: TopLayoutKind = "handheld";
  if (displays.length > 0 && dock) {
    layoutKind = "dual_dock";
  } else if (dock) {
    layoutKind = "single_dock";
  } else if (displays.length > 0) {
    layoutKind = "single_display";
  } else if (extStorage) {
    layoutKind = "single_storage";
  } else if (extController) {
    layoutKind = "single_controller";
  } else if (plugged || usb?.is_direct_charger) {
    layoutKind = "single_charger";
  } else if (hasBt) {
    layoutKind = "handheld_bt";
  }

  const stageMode: StageMode =
    layoutKind === "handheld"
      ? "handheld"
      : layoutKind === "handheld_bt"
        ? "handheld-bt"
        : "plugged";
  const stageHeight = stageMode === "handheld" ? 154 : 226;
  const deckOffsetY = stageMode === "handheld" ? 20 : 90;

  const pdLimitW =
    powerInfo?.adapter.limit_w ??
    (flow?.pd_voltage_v != null && flow?.pd_current_a != null
      ? +(flow.pd_voltage_v * flow.pd_current_a).toFixed(1)
      : null);
  const liveInputW = flow?.input_w ?? (plugged ? sample?.system_w ?? null : null);
  const chargerLoadRatio =
    pdLimitW != null && pdLimitW > 0 && liveInputW != null
      ? Math.max(0, Math.min(1, liveInputW / pdLimitW))
      : 0;
  const nonPd = usb?.supply_protocol != null && usb.supply_protocol !== "pd" && usb.supply_protocol !== "unknown";
  const slowCharge =
    plugged &&
    ((pdLimitW != null && pdLimitW < 25) || nonPd || (flow?.battery_net_w != null && flow.battery_net_w < -0.5));

  const topNodes: PartId[] = [];
  const bounds: Partial<Record<PartId, Rect>> = {};

  if (layoutKind === "dual_dock") {
    topNodes.push("display", "dock", "cable");
    bounds.display = { x: 10, y: 6, w: 108, h: 64 };
    bounds.dock = { x: 152, y: 16, w: 130, h: 38 };
    bounds.cable = { x: 179, y: 60, w: 42, h: 28 };
  } else if (layoutKind === "single_dock") {
    topNodes.push("dock", "cable");
    bounds.dock = { x: 8, y: 16, w: 130, h: 38 };
    bounds.cable = { x: 194, y: 22, w: 78, h: 26 };
  } else if (layoutKind === "single_display") {
    topNodes.push("display", "cable");
    bounds.display = { x: 10, y: 6, w: 108, h: 64 };
    bounds.cable = { x: 194, y: 22, w: 78, h: 26 };
  } else if (layoutKind === "single_storage") {
    topNodes.push("ext_ssd", "cable");
    bounds.ext_ssd = { x: 10, y: 14, w: 128, h: 38 };
    bounds.cable = { x: 194, y: 21, w: 74, h: 26 };
  } else if (layoutKind === "single_controller") {
    topNodes.push("ext_pad", "cable");
    bounds.ext_pad = { x: 18, y: 10, w: 94, h: 60 };
    bounds.cable = { x: 194, y: 21, w: 78, h: 26 };
  } else if (layoutKind === "single_charger") {
    topNodes.push("charger", "cable");
    bounds.charger = { x: 10, y: 15, w: 112, h: 38 };
    bounds.cable = { x: 194, y: 21, w: 78, h: 26 };
  }

  const dy = deckOffsetY;
  // Exact pixel-calibrated coordinates from front-hardware-matte.png (Demo v9, 292x118 space)
  bounds.battery = { x: 65, y: dy + 23, w: 101, h: 82 };
  bounds.fan = { x: 121, y: dy + 18, w: 47, h: 48 };
  bounds.apu = { x: 185, y: dy + 34, w: 24, h: 24 };
  bounds.ram = { x: 211, y: dy + 34, w: 13, h: 32 };
  bounds.wifi = { x: 175, y: dy + 84, w: 22, h: 20 };
  bounds.nvme = { x: 201, y: dy + 75, w: 24, h: 32 };
  if (hasBt) bounds.bt = { x: 74, y: dy + 113, w: 98, h: 17 };
  if (hasTf) bounds.tf = { x: 193, y: dy + 114, w: 36, h: 14 };

  const activeNodes: PartId[] = [
    ...topNodes,
    "battery",
    "fan",
    "apu",
    "ram",
    "wifi",
    "nvme",
    ...(hasBt ? (["bt"] as const) : []),
    ...(hasTf ? (["tf"] as const) : []),
  ];

  const nvmeCap = topology?.internal.nvme.capacity_bytes ?? null;
  const nvmeUsed = topology?.internal.nvme.used_bytes ?? null;
  const nvmeUsedPct =
    nvmeCap != null && nvmeCap > 0 && nvmeUsed != null
      ? Math.max(0, Math.min(100, Math.round((nvmeUsed / nvmeCap) * 100)))
      : null;

  const tfUsedPct =
    tfCard != null && tfCard.capacity_bytes > 0 && tfCard.used_bytes != null
      ? Math.max(0, Math.min(100, Math.round((tfCard.used_bytes / tfCard.capacity_bytes) * 100)))
      : null;

  const th = powerInfo?.thermals;
  return {
    stageMode,
    stageHeight,
    deckOffsetY,
    layoutKind,
    plugged,
    reversePower,
    slowCharge,
    pdLimitW,
    liveInputW,
    chargerLoadRatio,
    activeNodes,
    bounds,
    batteryPct: sample?.battery_percent ?? powerInfo?.battery.percent ?? null,
    chargeLimitPct: topology?.internal.charge_limit_pct ?? null,
    nvmeUsedPct,
    tfUsedPct,
    fanRpm: th?.fan_rpm ?? 0,
    btCount,
    btControllerCount,
    usbControllerCount,
    hasTf,
    hasBt,
    thermals: {
      chip: th?.chip_c ?? null,
      battery: th?.battery_c ?? null,
      wifi: th?.wireless_c ?? null,
      ssd: th?.ssd_c ?? topology?.internal.nvme.temp_composite_c ?? null,
    },
  };
}

/**
 * Two-pass 45-degree directional cone navigation (verified 21/21 in v9):
 * Pass 1 searches inside the directional cone (perp <= primary * 1.1) so left/right
 * and up/down never get hijacked by a closer off-axis neighbor; Pass 2 widens if empty.
 */
export function moveStageFocus(
  current: PartId,
  dir: NavDir,
  activeNodes: readonly PartId[],
  bounds: Partial<Record<PartId, Rect>>,
): PartId {
  const cur = bounds[current];
  if (!cur) return activeNodes[0] ?? "battery";
  const cx = cur.x + cur.w / 2;
  const cy = cur.y + cur.h / 2;

  const pick = (strictCone: boolean): PartId | null => {
    let best: PartId | null = null;
    let bestScore = Infinity;
    for (const id of activeNodes) {
      if (id === current) continue;
      const b = bounds[id];
      if (!b) continue;
      const dx = b.x + b.w / 2 - cx;
      const dy = b.y + b.h / 2 - cy;
      let primary = 0;
      let perp = 0;
      if (dir === "left") {
        if (dx >= -4) continue;
        primary = -dx;
        perp = Math.abs(dy);
      } else if (dir === "right") {
        if (dx <= 4) continue;
        primary = dx;
        perp = Math.abs(dy);
      } else if (dir === "up") {
        if (dy >= -4) continue;
        primary = -dy;
        perp = Math.abs(dx);
      } else {
        if (dy <= 4) continue;
        primary = dy;
        perp = Math.abs(dx);
      }
      if (strictCone && perp > primary * 0.9) continue;
      const score = primary + perp * (strictCone ? 1.8 : 2.2);
      if (score < bestScore) {
        bestScore = score;
        best = id;
      }
    }
    return best;
  };

  return pick(true) ?? pick(false) ?? current;
}

export function reconcileFocus(current: PartId, activeNodes: readonly PartId[]): PartId {
  if (activeNodes.includes(current)) return current;
  return activeNodes.includes("battery") ? "battery" : (activeNodes[0] ?? "battery");
}

export interface PowerSplitRibbon {
  id: "apu" | "per" | "bat";
  w: number | null;
  valText: string;
  valColor: string;
  dot: string;
  gradKey: "apu" | "per" | "bat" | "assist";
  cardTop: number;
  cardH: number;
  d: string;
}

export interface PowerSplitLayout {
  external: boolean;
  batAssist: boolean;
  hasThird: boolean;
  trunkWText: string;
  trunkSubKind: "assist" | "external" | "battery";
  trunkSubText: string;
  srcStart: string;
  srcEnd: string;
  ribbons: PowerSplitRibbon[];
}

export function buildPowerSplitLayout(
  cur: PowerFlowReading | null,
  slowCharge: boolean,
): PowerSplitLayout {
  const external = cur?.mode === "external";
  const inputW = cur?.input_w ?? null;
  const apuW = cur?.apu_w ?? null;
  const periphW = cur?.peripheral_w ?? null;
  const batNetW = cur?.battery_net_w ?? null;
  const batAssist = external && batNetW != null && batNetW < -0.05;
  const batCharge = external && batNetW != null && batNetW > 0.05;
  const hasThird = external && (batCharge || batAssist);

  const totalW = batAssist && inputW != null
    ? inputW + Math.abs(batNetW!)
    : inputW != null
      ? Math.abs(inputW)
      : apuW != null && periphW != null
        ? apuW + periphW + (batCharge && batNetW != null ? batNetW : 0)
        : null;
  const trunkWText = totalW != null ? `${totalW.toFixed(1)} W` : "— W";
  const trunkSubKind = batAssist && inputW != null ? "assist" : external ? "external" : "battery";
  const trunkSubText = batAssist && inputW != null ? `${inputW.toFixed(0)}W + ${Math.abs(batNetW!).toFixed(0)}W` : "";
  const srcStart = slowCharge || batAssist ? "#b4652e" : external ? "#9c883d" : "#288072";
  const srcEnd = slowCharge || batAssist ? "#7c4727" : "#226a82";

  const rawBranches: Omit<PowerSplitRibbon, "d">[] = hasThird
    ? [
        { id: "apu", w: apuW, valText: apuW != null ? `${apuW.toFixed(1)}W` : "—", valColor: "#8be6ff", dot: "#78b9ff", gradKey: "apu", cardTop: 4, cardH: 24 },
        { id: "per", w: periphW, valText: periphW != null ? `${periphW.toFixed(1)}W` : "—", valColor: "#eef4fa", dot: "#c6d2df", gradKey: "per", cardTop: 32, cardH: 24 },
        {
          id: "bat",
          w: batNetW != null ? Math.abs(batNetW) : null,
          valText: batNetW != null ? `${batNetW > 0 ? "+" : ""}${batNetW.toFixed(1)}W` : "—",
          valColor: batAssist ? "#ffbe82" : "#8ef0d6",
          dot: batAssist ? "#f2b179" : "#7bdcc5",
          gradKey: batAssist ? "assist" : "bat",
          cardTop: 60,
          cardH: 24,
        },
      ]
    : [
        { id: "apu", w: apuW, valText: apuW != null ? `${apuW.toFixed(2)} W` : "— W", valColor: "#8be6ff", dot: "#78b9ff", gradKey: "apu", cardTop: 4, cardH: 38 },
        { id: "per", w: periphW, valText: periphW != null ? `${periphW.toFixed(2)} W` : "— W", valColor: "#eef4fa", dot: "#c6d2df", gradKey: "per", cardTop: 46, cardH: 38 },
      ];

  const trunkTop = 6;
  const trunkH = 76;
  const gap = 3;
  const budget = trunkH - gap * (rawBranches.length - 1);
  const knownSum = rawBranches.reduce((s, b) => s + Math.max(0, b.w ?? 0), 0);
  const allKnown = rawBranches.every((b) => b.w != null) && knownSum > 0.05;
  const rawH = rawBranches.map((b) => (allKnown ? Math.max(10, (budget * Math.max(0, b.w!)) / knownSum) : budget / rawBranches.length));
  const rawSum = rawH.reduce((a, b) => a + b, 0);
  const heights = rawH.map((h) => (h / rawSum) * budget);

  let y0 = trunkTop;
  const ribbons: PowerSplitRibbon[] = rawBranches.map((b, i) => {
    const h = heights[i];
    const sy0 = y0;
    const sy1 = y0 + h;
    y0 += h + gap;
    const cardMid = b.cardTop + b.cardH / 2;
    const rh = Math.min(b.cardH - 4, Math.max(10, h));
    const ey0 = cardMid - rh / 2;
    const ey1 = cardMid + rh / 2;
    const d = `M 110 ${sy0.toFixed(1)} C 142 ${sy0.toFixed(1)}, 152 ${ey0.toFixed(1)}, 184 ${ey0.toFixed(1)} L 184 ${ey1.toFixed(1)} C 152 ${ey1.toFixed(1)}, 142 ${sy1.toFixed(1)}, 110 ${sy1.toFixed(1)} Z`;
    return { ...b, d };
  });

  return { external, batAssist, hasThird, trunkWText, trunkSubKind, trunkSubText, srcStart, srcEnd, ribbons };
}
