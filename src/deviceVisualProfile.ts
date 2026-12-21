import type { HardwareTopology } from "./types";

export const STAGE_VIEWBOX_WIDTH = 292;
export const STAGE_VIEWBOX_HEIGHT = 118;
export const STAGE_VIEWBOX = "0 0 292 118" as const;

export type DeviceVisualKind = "steam_deck" | "msi_claw_a1m" | "generic_handheld";
export type DeviceRenderMode = "webp_layers" | "vector_xray";
export type FanSpinDirection = "ccw" | "cw";
export type InternalPartId = "battery" | "fan" | "apu" | "ram" | "wifi" | "nvme";

export interface VisualRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ThermalCloudSpec {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface FanVisualSpec {
  id: string;
  cx: number;
  cy: number;
  r: number;
  bladeCount: number;
  direction: FanSpinDirection;
  exhaust: {
    x1: number;
    x2: number;
    spread: number;
    y: number;
  };
}

export interface BatteryVisualSpec {
  path: string;
  fillX: number;
  fillW: number;
  y1: number;
  y2: number;
  stepY: number | null;
  meniscusX1: number;
  meniscusUpperX2: number;
  meniscusLowerX2: number;
  limitX1: number;
  limitUpperX2: number;
  limitLowerX2: number;
  labelX: number;
  labelY: number;
  cloud: ThermalCloudSpec;
}

export interface SsdVisualSpec {
  x: number;
  y1: number;
  w: number;
  h: number;
  labelX: number;
  labelY: number;
  cloud: ThermalCloudSpec;
}

export interface PowerVeinSpec {
  usbPort: { cx: number; cy: number };
  externalToApuPath: string;
  externalToBatPath: string;
  batteryToApuPath: string;
  reversePowerPath: string;
  usbcProbeRect: VisualRect;
  usbcHitRect: VisualRect;
  overviewHitRect: VisualRect;
}

export interface VectorChassisSpec {
  chassisOutlinePath: string;
  innerFramePath: string;
  bezelRect: VisualRect;
  leftGripDetailPath: string;
  rightGripDetailPath: string;
  shoulderPaths: readonly string[];
  sticks: readonly { cx: number; cy: number; r: number }[];
  dpad: { cx: number; cy: number };
  abxy: { cx: number; cy: number };
  heatpipePaths: readonly string[];
  finStacks: readonly VisualRect[];
  pcbTag: string;
}

export interface DeviceVisualProfile {
  kind: DeviceVisualKind;
  displayName: string;
  viewBox: typeof STAGE_VIEWBOX;
  width: typeof STAGE_VIEWBOX_WIDTH;
  height: typeof STAGE_VIEWBOX_HEIGHT;
  renderMode: DeviceRenderMode;
  supportsHidOverlay: boolean;
  fans: readonly FanVisualSpec[];
  battery: BatteryVisualSpec;
  ssd: SsdVisualSpec;
  apu: {
    frame: VisualRect;
    cloud: ThermalCloudSpec;
  };
  ram: {
    frame: VisualRect;
  };
  wifi: {
    frame: VisualRect;
    cloud: ThermalCloudSpec;
  };
  bounds: Record<InternalPartId, VisualRect>;
  powerVeins: PowerVeinSpec;
  vectorChassis: VectorChassisSpec | null;
}

export interface BatteryFillGeometry {
  fillY: number;
  fillH: number;
  meniscusX2: number;
  limitY: number | null;
  limitX2: number;
}

const STEAM_DECK_PROFILE: DeviceVisualProfile = {
  kind: "steam_deck",
  displayName: "Steam Deck",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "webp_layers",
  supportsHidOverlay: true,
  fans: [
    {
      id: "fan1",
      cx: 144.5,
      cy: 42.1,
      r: 16.2,
      bladeCount: 9,
      direction: "ccw",
      exhaust: { x1: 124, x2: 168, spread: 10, y: 3 },
    },
  ],
  battery: {
    path: "M 66.1 23.6 L 115.2 23.6 L 115.2 69.1 L 165.4 69.1 L 165.4 104.4 L 66.1 104.4 Z",
    fillX: 65,
    fillW: 102,
    y1: 23.6,
    y2: 104.4,
    stepY: 69.1,
    meniscusX1: 66.5,
    meniscusUpperX2: 114.8,
    meniscusLowerX2: 164.8,
    limitX1: 66.8,
    limitUpperX2: 114.6,
    limitLowerX2: 164.5,
    labelX: 90.5,
    labelY: 60.5,
    cloud: { cx: 96, cy: 72, rx: 38, ry: 28 },
  },
  ssd: {
    x: 202.9,
    y1: 76.2,
    w: 21.1,
    h: 29.8,
    labelX: 213.5,
    labelY: 94.5,
    cloud: { cx: 213.5, cy: 82, rx: 16, ry: 14 },
  },
  apu: {
    frame: { x: 187.3, y: 34.2, w: 19.6, h: 23.6 },
    cloud: { cx: 197.1, cy: 46, rx: 23, ry: 20 },
  },
  ram: {
    frame: { x: 212, y: 35, w: 11, h: 30 },
  },
  wifi: {
    frame: { x: 176.3, y: 85.4, w: 19.1, h: 17.2 },
    cloud: { cx: 185.9, cy: 94, rx: 17, ry: 15 },
  },
  bounds: {
    battery: { x: 65, y: 23, w: 101, h: 82 },
    fan: { x: 121, y: 18, w: 47, h: 48 },
    apu: { x: 185, y: 34, w: 24, h: 24 },
    ram: { x: 211, y: 34, w: 13, h: 32 },
    wifi: { x: 175, y: 84, w: 22, h: 20 },
    nvme: { x: 201, y: 75, w: 24, h: 32 },
  },
  powerVeins: {
    usbPort: { cx: 197, cy: 8 },
    externalToApuPath: "M197 8 L197 38",
    externalToBatPath: "M197 22 Q168 22 142 52 Q125 72 104 72",
    batteryToApuPath: "M116 66 Q152 66 186 48",
    reversePowerPath: "M197 38 L197 8",
    usbcProbeRect: { x: 187, y: 2, w: 20, h: 14 },
    usbcHitRect: { x: 185, y: 0, w: 24, h: 18 },
    overviewHitRect: { x: 65, y: 23, w: 52, h: 82 },
  },
  vectorChassis: null,
};

const MSI_CLAW_A1M_PROFILE: DeviceVisualProfile = {
  kind: "msi_claw_a1m",
  displayName: "MSI Claw A1M",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "vector_xray",
  supportsHidOverlay: false,
  fans: [
    {
      id: "fan1",
      cx: 98,
      cy: 36,
      r: 15.5,
      bladeCount: 9,
      direction: "ccw",
      exhaust: { x1: 80, x2: 116, spread: 6, y: 4 },
    },
    {
      id: "fan2",
      cx: 194,
      cy: 36,
      r: 15.5,
      bladeCount: 9,
      direction: "cw",
      exhaust: { x1: 176, x2: 212, spread: 6, y: 4 },
    },
  ],
  battery: {
    path: "M 88 68 L 204 68 L 204 103 L 88 103 Z",
    fillX: 88,
    fillW: 116,
    y1: 68,
    y2: 103,
    stepY: null,
    meniscusX1: 88.8,
    meniscusUpperX2: 203.2,
    meniscusLowerX2: 203.2,
    limitX1: 88.8,
    limitUpperX2: 203.2,
    limitLowerX2: 203.2,
    labelX: 146,
    labelY: 89.5,
    cloud: { cx: 146, cy: 85.5, rx: 46, ry: 16 },
  },
  ssd: {
    x: 209,
    y1: 68,
    w: 20,
    h: 34,
    labelX: 219,
    labelY: 88,
    cloud: { cx: 219, cy: 85, rx: 14, ry: 14 },
  },
  apu: {
    frame: { x: 133, y: 24, w: 26, h: 24 },
    cloud: { cx: 146, cy: 36, rx: 24, ry: 18 },
  },
  ram: {
    frame: { x: 163, y: 26, w: 10, h: 22 },
  },
  wifi: {
    frame: { x: 63, y: 72, w: 19, h: 22 },
    cloud: { cx: 72.5, cy: 83, rx: 14, ry: 13 },
  },
  bounds: {
    battery: { x: 87, y: 67, w: 118, h: 37 },
    fan: { x: 80, y: 18, w: 36, h: 36 },
    apu: { x: 132, y: 23, w: 28, h: 26 },
    ram: { x: 162, y: 25, w: 12, h: 24 },
    wifi: { x: 62, y: 71, w: 21, h: 24 },
    nvme: { x: 208, y: 67, w: 22, h: 36 },
  },
  powerVeins: {
    usbPort: { cx: 146, cy: 8 },
    externalToApuPath: "M146 8 L146 25",
    externalToBatPath: "M146 18 Q128 36 128 68",
    batteryToApuPath: "M146 68 L146 48",
    reversePowerPath: "M146 25 L146 8",
    usbcProbeRect: { x: 136, y: 2, w: 20, h: 12 },
    usbcHitRect: { x: 134, y: 0, w: 24, h: 16 },
    overviewHitRect: { x: 88, y: 68, w: 116, h: 35 },
  },
  vectorChassis: {
    chassisOutlinePath:
      "M 34 10 L 66 8 L 226 8 L 258 10 Q 278 13 283 34 L 285 68 Q 285 103 260 111 L 238 112 Q 228 112 222 108 L 70 108 Q 64 112 54 112 L 32 111 Q 7 103 7 68 L 9 34 Q 14 13 34 10 Z",
    innerFramePath:
      "M 57 14 L 235 14 L 237 18 L 237 102 L 233 106 L 59 106 L 55 102 L 55 18 Z",
    bezelRect: { x: 58, y: 15, w: 176, h: 90 },
    leftGripDetailPath: "M 53 16 Q 48 58 53 104 M 15 44 Q 12 68 18 92",
    rightGripDetailPath: "M 239 16 Q 244 58 239 104 M 277 44 Q 280 68 274 92",
    shoulderPaths: [
      "M 24 9 Q 36 5 52 7",
      "M 268 9 Q 256 5 240 7",
    ],
    sticks: [
      { cx: 31, cy: 35, r: 9.5 },
      { cx: 255, cy: 68, r: 9.5 },
    ],
    dpad: { cx: 36, cy: 69 },
    abxy: { cx: 261, cy: 35 },
    heatpipePaths: [
      "M 82 17 L 122 17 Q 131 17 136 29 L 156 29 Q 161 17 170 17 L 210 17",
      "M 82 22 L 118 22 Q 127 22 134 38 L 158 38 Q 165 22 174 22 L 210 22",
    ],
    finStacks: [
      { x: 80, y: 13, w: 36, h: 4.5 },
      { x: 176, y: 13, w: 36, h: 4.5 },
    ],
    pcbTag: "HYPERFLOW · 53Wh",
  },
};

const GENERIC_HANDHELD_BASE: DeviceVisualProfile = {
  kind: "generic_handheld",
  displayName: "Handheld PC",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "vector_xray",
  supportsHidOverlay: false,
  fans: [
    {
      id: "fan1",
      cx: 98,
      cy: 37,
      r: 15,
      bladeCount: 7,
      direction: "ccw",
      exhaust: { x1: 82, x2: 114, spread: 6, y: 4 },
    },
  ],
  battery: {
    path: "M 90 68 L 202 68 L 202 103 L 90 103 Z",
    fillX: 90,
    fillW: 112,
    y1: 68,
    y2: 103,
    stepY: null,
    meniscusX1: 90.8,
    meniscusUpperX2: 201.2,
    meniscusLowerX2: 201.2,
    limitX1: 90.8,
    limitUpperX2: 201.2,
    limitLowerX2: 201.2,
    labelX: 146,
    labelY: 89.5,
    cloud: { cx: 146, cy: 85.5, rx: 44, ry: 16 },
  },
  ssd: {
    x: 208,
    y1: 68,
    w: 20,
    h: 34,
    labelX: 218,
    labelY: 88,
    cloud: { cx: 218, cy: 85, rx: 14, ry: 14 },
  },
  apu: {
    frame: { x: 134, y: 24, w: 24, h: 24 },
    cloud: { cx: 146, cy: 36, rx: 22, ry: 18 },
  },
  ram: {
    frame: { x: 164, y: 26, w: 11, h: 22 },
  },
  wifi: {
    frame: { x: 64, y: 72, w: 19, h: 22 },
    cloud: { cx: 73.5, cy: 83, rx: 14, ry: 13 },
  },
  bounds: {
    battery: { x: 89, y: 67, w: 114, h: 37 },
    fan: { x: 81, y: 20, w: 34, h: 34 },
    apu: { x: 133, y: 23, w: 26, h: 26 },
    ram: { x: 163, y: 25, w: 13, h: 24 },
    wifi: { x: 63, y: 71, w: 21, h: 24 },
    nvme: { x: 207, y: 67, w: 22, h: 36 },
  },
  powerVeins: {
    usbPort: { cx: 146, cy: 8 },
    externalToApuPath: "M146 8 L146 25",
    externalToBatPath: "M146 18 Q128 36 128 68",
    batteryToApuPath: "M146 68 L146 48",
    reversePowerPath: "M146 25 L146 8",
    usbcProbeRect: { x: 136, y: 2, w: 20, h: 12 },
    usbcHitRect: { x: 134, y: 0, w: 24, h: 16 },
    overviewHitRect: { x: 90, y: 68, w: 112, h: 35 },
  },
  vectorChassis: {
    chassisOutlinePath:
      "M 34 11 L 258 11 Q 277 12 282 32 L 282 86 Q 277 107 256 109 L 234 109 L 228 107 L 64 107 L 58 109 L 36 109 Q 15 107 10 86 L 10 32 Q 15 12 34 11 Z",
    innerFramePath: "M 58 15 L 234 15 L 234 105 L 58 105 Z",
    bezelRect: { x: 58, y: 15, w: 176, h: 90 },
    leftGripDetailPath: "M 54 17 L 54 103",
    rightGripDetailPath: "M 238 17 L 238 103",
    shoulderPaths: [
      "M 26 9 L 52 9",
      "M 240 9 L 266 9",
    ],
    sticks: [
      { cx: 33, cy: 36, r: 9 },
      { cx: 254, cy: 70, r: 9 },
    ],
    dpad: { cx: 37, cy: 70 },
    abxy: { cx: 259, cy: 36 },
    heatpipePaths: [
      "M 86 18 L 122 18 Q 134 18 139 34 L 154 34",
    ],
    finStacks: [
      { x: 82, y: 13.5, w: 32, h: 4 },
    ],
    pcbTag: "HANDHELD X-RAY",
  },
};

export function resolveDeviceVisualKind(model?: string | null): DeviceVisualKind {
  const raw = typeof model === "string" ? model.trim() : "";
  if (!raw) return "steam_deck";
  const lower = raw.toLowerCase();
  if (lower.includes("galileo") || lower.includes("jupiter") || lower.includes("steam deck")) {
    return "steam_deck";
  }
  if (lower.includes("claw a1m") || lower.includes("claw 8") || lower.includes("ms-1t41")) {
    return "msi_claw_a1m";
  }
  return "generic_handheld";
}

export function resolveDeviceVisualProfile(topology?: HardwareTopology | null): DeviceVisualProfile {
  const model = topology?.internal?.board?.model ?? null;
  const kind = resolveDeviceVisualKind(model);
  if (kind === "steam_deck") return STEAM_DECK_PROFILE;
  const cleanName = typeof model === "string" && model.trim() ? model.trim() : "";
  if (kind === "msi_claw_a1m") {
    if (cleanName.toLowerCase().includes("claw 8")) {
      return {
        ...MSI_CLAW_A1M_PROFILE,
        displayName: cleanName,
        vectorChassis: MSI_CLAW_A1M_PROFILE.vectorChassis
          ? { ...MSI_CLAW_A1M_PROFILE.vectorChassis, pcbTag: "HYPERFLOW · 80Wh" }
          : null,
      };
    }
    return MSI_CLAW_A1M_PROFILE;
  }
  return {
    ...GENERIC_HANDHELD_BASE,
    displayName: cleanName || "Handheld PC",
  };
}

export function computeBatteryFillGeometry(
  battery: BatteryVisualSpec,
  batteryPct: number | null,
  chargeLimitPct?: number | null,
): BatteryFillGeometry {
  const batH = battery.y2 - battery.y1;
  const clampedPct = batteryPct != null && Number.isFinite(batteryPct)
    ? Math.max(0, Math.min(100, batteryPct))
    : null;
  const fillY = clampedPct != null ? battery.y2 - (batH * clampedPct) / 100 : battery.y2;
  const fillH = clampedPct != null ? battery.y2 - fillY + 2 : 0;
  const meniscusX2 =
    battery.stepY != null && fillY < battery.stepY
      ? battery.meniscusUpperX2
      : battery.meniscusLowerX2;
  const hasLimit =
    chargeLimitPct != null && Number.isFinite(chargeLimitPct) && chargeLimitPct > 0 && chargeLimitPct < 100;
  const limitY = hasLimit ? battery.y2 - (batH * chargeLimitPct!) / 100 : null;
  const limitX2 =
    limitY != null && battery.stepY != null && limitY < battery.stepY
      ? battery.limitUpperX2
      : battery.limitLowerX2;
  return { fillY, fillH, meniscusX2, limitY, limitX2 };
}

export function buildFanBladePaths(r: number, bladeCount: number, direction: FanSpinDirection): string[] {
  const count = Math.max(5, Math.min(13, Math.round(bladeCount)));
  const rInner = r * 0.34;
  const rOuter = r * 0.88;
  const sign = direction === "ccw" ? 1 : -1;
  const paths: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const a0 = (i / count) * Math.PI * 2;
    const aMid = a0 + sign * 0.24;
    const aTip = a0 + sign * 0.42;
    const x0 = Math.cos(a0) * rInner;
    const y0 = Math.sin(a0) * rInner;
    const cx = Math.cos(aMid) * ((rInner + rOuter) * 0.56);
    const cy = Math.sin(aMid) * ((rInner + rOuter) * 0.56);
    const x1 = Math.cos(aTip) * rOuter;
    const y1 = Math.sin(aTip) * rOuter;
    paths.push(`M ${x0.toFixed(2)} ${y0.toFixed(2)} Q ${cx.toFixed(2)} ${cy.toFixed(2)} ${x1.toFixed(2)} ${y1.toFixed(2)}`);
  }
  return paths;
}
