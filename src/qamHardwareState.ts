import type { SteamDeckVisualStyle, TfSlotPlacement } from "./deviceVisualProfile";
import type {
  PowerFlowReading,
  HardwareTopology,
  HidLiveState,
  PowerInfo,
  Snapshot,
} from "./types";

export type { SteamDeckVisualStyle };

const STEAM_DECK_STYLE_STORAGE_KEY = "power-timeline.steamDeckStyle";
const deckStyleResetListeners = new Set<() => void>();

export function readSteamDeckStyle(): SteamDeckVisualStyle {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(STEAM_DECK_STYLE_STORAGE_KEY) === "dark_xray"
      ? "dark_xray"
      : "classic";
  } catch {
    return "classic";
  }
}

export function writeSteamDeckStyle(style: SteamDeckVisualStyle): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(STEAM_DECK_STYLE_STORAGE_KEY, style);
  } catch { /* ignore private-mode quota */ }
}

export function clearSteamDeckStyleOverride(strict = false): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(STEAM_DECK_STYLE_STORAGE_KEY);
  } catch (error) {
    if (strict) throw error;
  }
  deckStyleResetListeners.forEach((fn) => fn());
}

export function onSteamDeckStyleReset(listener: () => void): () => void {
  deckStyleResetListeners.add(listener);
  return () => { deckStyleResetListeners.delete(listener); };
}

function resolveStageModelDeviceSpec(model?: string | null): {
  usbPort: { cx: number; cy: number };
  supportsTfSlot: boolean;
  tfSlotPlacement: TfSlotPlacement;
  topTfSlotRect?: Rect;
  bounds: Record<"battery" | "fan" | "apu" | "ram" | "wifi" | "nvme", Rect>;
} {
  const raw = typeof model === "string" ? model.trim().toLowerCase() : "";
  if (!raw || raw.includes("galileo") || raw.includes("jupiter") || raw.includes("steam deck")) {
    return {
      usbPort: { cx: 188, cy: 5.2 },
      supportsTfSlot: true,
      tfSlotPlacement: "bottom_right",
      bounds: {
        battery: { x: 65, y: 23, w: 101, h: 82 },
        fan: { x: 121, y: 18, w: 47, h: 48 },
        apu: { x: 185, y: 34, w: 24, h: 24 },
        ram: { x: 211, y: 34, w: 13, h: 32 },
        wifi: { x: 175, y: 84, w: 22, h: 20 },
        nvme: { x: 201, y: 75, w: 24, h: 32 },
      },
    };
  }
  if (raw.includes("claw 8") || raw.includes("ms-1t52") || raw.includes("a2vm")) {
    return {
      usbPort: { cx: 126.0, cy: 6.2 },
      supportsTfSlot: true,
      tfSlotPlacement: "top_edge",
      topTfSlotRect: { x: 98.5, y: 5.3, w: 13.8, h: 2.9 },
      bounds: {
        battery: { x: 68, y: 52.5, w: 156, h: 50 },
        fan: { x: 66.8, y: 14.0, w: 41.4, h: 42.2 },
        nvme: { x: 110.5, y: 25, w: 18, h: 26 },
        apu: { x: 134.5, y: 25, w: 14, h: 24 },
        ram: { x: 148.5, y: 26, w: 10, h: 22 },
        wifi: { x: 161.0, y: 25.5, w: 20.5, h: 23.8 },
      },
    };
  }
  if (raw.includes("claw a1m") || raw.includes("ms-1t41")) {
    return {
      usbPort: { cx: 118.6, cy: 6.2 },
      supportsTfSlot: true,
      tfSlotPlacement: "top_edge",
      topTfSlotRect: { x: 95.5, y: 5.2, w: 13.8, h: 3.0 },
      bounds: {
        battery: { x: 70, y: 64.2, w: 152, h: 36.8 },
        fan: { x: 68.5, y: 13.8, w: 42.5, h: 40.6 },
        apu: { x: 125.5, y: 23, w: 41, h: 19.5 },
        ram: { x: 115, y: 44, w: 50.5, h: 9.5 },
        nvme: { x: 71.5, y: 55.0, w: 35.0, h: 8.6 },
        wifi: { x: 185.5, y: 55.0, w: 35.0, h: 8.6 },
      },
    };
  }
  if (raw.includes("rog xbox ally") || raw.includes("rc73xa") || raw.includes("rc73ya")) {
    return {
      usbPort: { cx: 79.6, cy: 6.2 },
      supportsTfSlot: true,
      tfSlotPlacement: "top_edge",
      topTfSlotRect: { x: 196.0, y: 5.4, w: 13.8, h: 3.0 },
      bounds: {
        battery: { x: 64.5, y: 63.6, w: 163.0, h: 27.6 },
        fan: { x: 69.0, y: 14.0, w: 39.5, h: 33.8 },
        apu: { x: 133.5, y: 21.4, w: 25.0, h: 18.8 },
        ram: { x: 161.5, y: 22.0, w: 18.5, h: 17.6 },
        nvme: { x: 112.0, y: 48.6, w: 52.0, h: 12.6 },
        wifi: { x: 166.8, y: 48.6, w: 15.4, h: 12.6 },
      },
    };
  }
  if (raw.includes("rog ally") || raw.includes("rc71l") || raw.includes("rc72l")) {
    return {
      usbPort: { cx: 137.8, cy: 6.8 },
      supportsTfSlot: true,
      tfSlotPlacement: "top_edge",
      topTfSlotRect: { x: 111.5, y: 5.8, w: 13.5, h: 3.4 },
      bounds: {
        battery: { x: 66, y: 58.2, w: 160, h: 38.6 },
        fan: { x: 68.5, y: 14.5, w: 41.7, h: 40.5 },
        apu: { x: 133.5, y: 25.0, w: 25.0, h: 19.6 },
        ram: { x: 118.0, y: 54.2, w: 56.0, h: 10.2 },
        nvme: { x: 162.5, y: 25.0, w: 17.5, h: 26.0 },
        wifi: { x: 113.0, y: 25.0, w: 17.5, h: 26.0 },
      },
    };
  }
  const slotless =
    raw.includes("ayaneo 2021") ||
    raw.includes("aya neo 2021") ||
    raw.includes("ayaneo next") ||
    raw.includes("next lite") ||
    raw.includes("next advance") ||
    raw.includes("next pro") ||
    raw.includes("onexplayer mini") ||
    raw.includes("oxp mini");
  return {
    usbPort: { cx: 146, cy: 8 },
    supportsTfSlot: !slotless,
    tfSlotPlacement: slotless ? "none" : "bottom_right",
    bounds: {
      battery: { x: 89, y: 67, w: 114, h: 37 },
      fan: { x: 81, y: 20, w: 34, h: 34 },
      apu: { x: 133, y: 23, w: 26, h: 26 },
      ram: { x: 163, y: 25, w: 13, h: 24 },
      wifi: { x: 65, y: 71, w: 20, h: 22 },
      nvme: { x: 205, y: 67, w: 20, h: 34 },
    },
  };
}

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
  steamDeckStyle: SteamDeckVisualStyle;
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
  steamDeckStyle: "classic",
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

export interface ExternalCableRouting {
  usbX: number;
  plugTipY: number;
  cablePath: string;
  plugRect: Rect;
  pillRect: Rect | null;
  boundsRect: Rect;
}

export function computeExternalCableRouting(
  layoutKind: TopLayoutKind,
  usbPort: { cx: number; cy: number },
): ExternalCableRouting | null {
  const usbX = Number(usbPort.cx.toFixed(1));
  const plugTipY = Math.max(92, Math.min(96, Math.round((90 + usbPort.cy) * 10) / 10));
  const plugH = 9;
  const plugW = 10;
  const plugRect: Rect = {
    x: Number((usbX - plugW / 2).toFixed(1)),
    y: Number((plugTipY - plugH).toFixed(1)),
    w: plugW,
    h: plugH,
  };
  const endY = Number((plugTipY - 1).toFixed(1));

  if (layoutKind === "dual_dock") {
    const dockExitX = usbX >= 165 ? 217 : 174;
    const cablePath = `M ${dockExitX} 52 C ${dockExitX} 72, ${usbX} 65, ${usbX} ${endY}`;
    const minX = Math.min(dockExitX, usbX);
    const maxX = Math.max(dockExitX, usbX);
    return {
      usbX,
      plugTipY,
      cablePath,
      plugRect,
      pillRect: null,
      boundsRect: {
        x: Math.max(4, Math.round(minX - 9)),
        y: 54,
        w: Math.max(36, Math.round(maxX - minX + 18)),
        h: Math.max(30, Math.round(plugTipY - 54)),
      },
    };
  }

  if (
    layoutKind !== "single_dock" &&
    layoutKind !== "single_display" &&
    layoutKind !== "single_storage" &&
    layoutKind !== "single_controller" &&
    layoutKind !== "single_charger"
  ) {
    return null;
  }

  const srcSpec: Record<
    "single_dock" | "single_display" | "single_storage" | "single_controller" | "single_charger",
    { right: number; bottomX: number; bottomY: number }
  > = {
    single_dock: { right: 136, bottomX: 102, bottomY: 52 },
    single_display: { right: 116, bottomX: 100, bottomY: 59 },
    single_storage: { right: 136, bottomX: 102, bottomY: 50 },
    single_controller: { right: 106, bottomX: 88, bottomY: 56 },
    single_charger: { right: 120, bottomX: 94, bottomY: 51 },
  };
  const src = srcSpec[layoutKind];

  if (usbX >= src.right + 22) {
    const cablePath = `M ${src.right} 34 L ${(usbX - 13).toFixed(1)} 34 Q ${usbX} 34 ${usbX} 46 L ${usbX} ${endY}`;
    const pillX = Math.min(212, Math.round(usbX + 8));
    const pillRect: Rect = { x: pillX, y: 23, w: 74, h: 22 };
    return {
      usbX,
      plugTipY,
      cablePath,
      plugRect,
      pillRect,
      boundsRect: { x: pillX - 2, y: 21, w: 78, h: 26 },
    };
  }

  const midY = (src.bottomY + endY) * 0.5;
  const cablePath = `M ${src.bottomX} ${src.bottomY} C ${src.bottomX} ${(midY + 4).toFixed(1)}, ${usbX} ${(midY - 5).toFixed(1)}, ${usbX} ${endY}`;
  const pillX = Math.min(212, Math.round(Math.max(usbX + 11, src.bottomX + 20)));
  const pillY = 56;
  const pillRect: Rect = { x: pillX, y: pillY, w: 74, h: 22 };
  return {
    usbX,
    plugTipY,
    cablePath,
    plugRect,
    pillRect,
    boundsRect: { x: pillX - 2, y: pillY - 2, w: 78, h: 26 },
  };
}

export function hasValidTemp(celsius: number | null | undefined): celsius is number {
  return celsius != null && Number.isFinite(celsius);
}

export function fmtTemp(celsius: number | null | undefined, unit: TempUnit): string {
  if (!hasValidTemp(celsius)) return "—";
  if (unit === "F") return `${Math.round(celsius * 1.8 + 32)}°F`;
  return `${celsius.toFixed(0)}°C`;
}

export const APU_WARN_C = 85;

export function tempCloudPalette(
  c: number | null | undefined,
  kind: "cpu" | "bat" | "ssd" | "wifi",
): { core: string; halo: string; op: number } {
  if (!hasValidTemp(c)) return { core: "#7bdcc5", halo: "#56c2cf", op: 0 };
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

export function fanSpinDuration(rpm: number): string | null {
  if (!Number.isFinite(rpm) || rpm <= 0) return null;
  if (rpm > 5000) return "0.45s";
  if (rpm > 3500) return "0.9s";
  if (rpm > 1800) return "1.5s";
  return "2.2s";
}

function computeTopEdgeTfCardRect(
  tfSlotRect: Rect,
  usbPortCx: number,
): Rect {
  const cardW = 36.0;
  const cardH = 11.8;
  const slotCenterX = tfSlotRect.x + tfSlotRect.w * 0.5;
  let cardX = slotCenterX - cardW * 0.5;
  if (slotCenterX <= usbPortCx) {
    cardX = Math.min(cardX, usbPortCx - 6.4 - cardW);
  } else {
    cardX = Math.max(cardX, usbPortCx + 6.4);
  }
  cardX = Math.max(8.0, Math.min(292 - cardW - 8.0, cardX));
  const cardY = +(tfSlotRect.y - 10.6).toFixed(1);
  return {
    x: +cardX.toFixed(1),
    y: cardY,
    w: cardW,
    h: cardH,
  };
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
  const profile = resolveStageModelDeviceSpec(topology?.internal?.board?.model);
  const tfCard = profile.supportsTfSlot ? (topology?.internal.tf_card ?? null) : null;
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

  const cableRoute = computeExternalCableRouting(layoutKind, profile.usbPort);
  if (layoutKind === "dual_dock") {
    topNodes.push("display", "dock", "cable");
    bounds.display = { x: 10, y: 6, w: 108, h: 64 };
    bounds.dock = { x: 152, y: 16, w: 130, h: 38 };
    bounds.cable = cableRoute?.boundsRect ?? { x: 179, y: 60, w: 42, h: 28 };
  } else if (layoutKind === "single_dock") {
    topNodes.push("dock", "cable");
    bounds.dock = { x: 8, y: 16, w: 130, h: 38 };
    bounds.cable = cableRoute?.boundsRect ?? { x: 194, y: 22, w: 78, h: 26 };
  } else if (layoutKind === "single_display") {
    topNodes.push("display", "cable");
    bounds.display = { x: 10, y: 6, w: 108, h: 64 };
    bounds.cable = cableRoute?.boundsRect ?? { x: 194, y: 22, w: 78, h: 26 };
  } else if (layoutKind === "single_storage") {
    topNodes.push("ext_ssd", "cable");
    bounds.ext_ssd = { x: 10, y: 14, w: 128, h: 38 };
    bounds.cable = cableRoute?.boundsRect ?? { x: 194, y: 21, w: 74, h: 26 };
  } else if (layoutKind === "single_controller") {
    topNodes.push("ext_pad", "cable");
    bounds.ext_pad = { x: 18, y: 10, w: 94, h: 60 };
    bounds.cable = cableRoute?.boundsRect ?? { x: 194, y: 21, w: 78, h: 26 };
  } else if (layoutKind === "single_charger") {
    topNodes.push("charger", "cable");
    bounds.charger = { x: 10, y: 15, w: 112, h: 38 };
    bounds.cable = cableRoute?.boundsRect ?? { x: 194, y: 21, w: 78, h: 26 };
  }

  const dy = deckOffsetY;
  const ib = profile.bounds;
  bounds.battery = { x: ib.battery.x, y: dy + ib.battery.y, w: ib.battery.w, h: ib.battery.h };
  bounds.fan = { x: ib.fan.x, y: dy + ib.fan.y, w: ib.fan.w, h: ib.fan.h };
  bounds.apu = { x: ib.apu.x, y: dy + ib.apu.y, w: ib.apu.w, h: ib.apu.h };
  bounds.ram = { x: ib.ram.x, y: dy + ib.ram.y, w: ib.ram.w, h: ib.ram.h };
  bounds.wifi = { x: ib.wifi.x, y: dy + ib.wifi.y, w: ib.wifi.w, h: ib.wifi.h };
  bounds.nvme = { x: ib.nvme.x, y: dy + ib.nvme.y, w: ib.nvme.w, h: ib.nvme.h };
  if (hasBt) bounds.bt = { x: 74, y: dy + 113, w: 98, h: 17 };
  if (hasTf) {
    const topTf = profile.tfSlotPlacement === "top_edge" ? profile.topTfSlotRect : undefined;
    if (topTf) {
      const card = computeTopEdgeTfCardRect(topTf, profile.usbPort.cx);
      bounds.tf = {
        x: Math.max(2, +(card.x - 1).toFixed(1)),
        y: Math.max(0, +(dy + card.y - 0.6).toFixed(1)),
        w: +(card.w + 2).toFixed(1),
        h: +(card.h + 1.2).toFixed(1),
      };
    } else {
      bounds.tf = { x: 193, y: dy + 114, w: 36, h: 14 };
    }
  }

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
