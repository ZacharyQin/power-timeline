import type {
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
}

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

export function fanSpinDuration(rpm: number): string | null {
  if (!Number.isFinite(rpm) || rpm <= 0) return null;
  if (rpm > 5000) return "0.45s";
  if (rpm > 3500) return "0.9s";
  if (rpm > 1800) return "1.5s";
  return "2.2s";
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
