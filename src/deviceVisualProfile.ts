import type { HardwareTopology } from "./types";

export const STAGE_VIEWBOX_WIDTH = 292;
export const STAGE_VIEWBOX_HEIGHT = 118;
export const STAGE_VIEWBOX = "0 0 292 118" as const;

export type DeviceVisualKind = "steam_deck" | "msi_claw_a1m" | "generic_handheld";
export type DeviceVisualVariant =
  | "steam_deck"
  | "msi_claw_a1m"
  | "msi_claw_8"
  | "rog_ally"
  | "generic_handheld";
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
  voluteSide: "left" | "right";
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
  cellSeamXs?: readonly number[];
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

export interface BezelButtonSpec {
  x: number;
  y: number;
  w: number;
  h: number;
  rx: number;
  skewDeg?: number;
}

export interface BackPaddleHidSpec {
  id: string;
  label: string;
  maskExpr: "L4" | "L5" | "R4" | "R5" | "L4_OR_L5" | "R4_OR_R5";
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DeviceHidLayoutSpec {
  ls: { cx: number; cy: number; r: number };
  rs: { cx: number; cy: number; r: number };
  trackpads: { lp: VisualRect; rp: VisualRect } | null;
  dpad: { cx: number; cy: number; armLen: number; armThick: number };
  abxy: { cx: number; cy: number; spread: number; btnR: number };
  shoulders: {
    l2X: number;
    l1X: number;
    r1X: number;
    r2X: number;
    y: number;
  };
  systemButtons: {
    view: BezelButtonSpec;
    menu: BezelButtonSpec;
    steam: BezelButtonSpec;
    qam: BezelButtonSpec;
  };
  backPaddles: readonly BackPaddleHidSpec[];
}

export interface VectorChassisSpec {
  theme: "obsidian_claw" | "sandstorm_claw8" | "mecha_rog" | "slate_generic";
  chassisOutlinePath: string;
  fresnelRimPath: string;
  leftGripPlatePath?: string;
  rightGripPlatePath?: string;
  gripContourPaths: readonly string[];
  bumperPaths: readonly string[];
  triggerCapPaths: readonly string[];
  topPortRects: readonly VisualRect[];
  innerFramePath: string;
  bezelRect: VisualRect;
  sticks: readonly { cx: number; cy: number; r: number }[];
  stickHalo: "mystic_cyan" | "rog_aura" | "none";
  dpad: { cx: number; cy: number; style: "dish_cross" | "faceted_disk" | "cross" };
  abxy: { cx: number; cy: number; spread: number };
  bezelButtons: readonly BezelButtonSpec[];
  speakerGrilles: readonly { cx: number; cy: number; angleDeg: number; slots: number }[];
  heatpipePaths: readonly string[];
  finStacks: readonly VisualRect[];
  socStyle: "meteor_lake_tiles" | "lunar_lake_mop" | "ryzen_phoenix" | "generic_bga";
  vrmChokes: readonly { x: number; y: number }[];
  pcbTag: string;
}

export interface DeviceVisualProfile {
  kind: DeviceVisualKind;
  variant: DeviceVisualVariant;
  displayName: string;
  viewBox: typeof STAGE_VIEWBOX;
  width: typeof STAGE_VIEWBOX_WIDTH;
  height: typeof STAGE_VIEWBOX_HEIGHT;
  renderMode: DeviceRenderMode;
  supportsHidOverlay: boolean;
  hidLayout: DeviceHidLayoutSpec;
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

const STEAM_DECK_HID_LAYOUT: DeviceHidLayoutSpec = {
  ls: { cx: 46.7, cy: 26.2, r: 10.2 },
  rs: { cx: 245.3, cy: 26.2, r: 10.2 },
  trackpads: {
    lp: { x: 28.5, y: 42.5, w: 31, h: 31 },
    rp: { x: 232.5, y: 42.5, w: 31, h: 31 },
  },
  dpad: { cx: 18.6, cy: 21.0, armLen: 7.2, armThick: 4.8 },
  abxy: { cx: 273.5, cy: 21.5, spread: 8.0, btnR: 3.8 },
  shoulders: { l2X: 12, l1X: 37, r1X: 237, r2X: 258, y: -5.5 },
  systemButtons: {
    view: { x: 30.5, y: 8.2, w: 8.5, h: 3.6, rx: 1.8 },
    menu: { x: 253.0, y: 8.2, w: 8.5, h: 3.6, rx: 1.8 },
    steam: { x: 44.0, y: 79.5, w: 12.5, h: 5.0, rx: 2.5 },
    qam: { x: 235.5, y: 79.5, w: 12.5, h: 5.0, rx: 2.5 },
  },
  backPaddles: [
    { id: "L4", label: "L4", maskExpr: "L4", x: 4, y: 50, w: 15, h: 10 },
    { id: "L5", label: "L5", maskExpr: "L5", x: 6, y: 64, w: 15, h: 10 },
    { id: "R4", label: "R4", maskExpr: "R4", x: 273, y: 50, w: 15, h: 10 },
    { id: "R5", label: "R5", maskExpr: "R5", x: 271, y: 64, w: 15, h: 10 },
  ],
};

const STEAM_DECK_PROFILE: DeviceVisualProfile = {
  kind: "steam_deck",
  variant: "steam_deck",
  displayName: "Steam Deck",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "webp_layers",
  supportsHidOverlay: true,
  hidLayout: STEAM_DECK_HID_LAYOUT,
  fans: [
    {
      id: "fan1",
      cx: 144.5,
      cy: 42.1,
      r: 16.2,
      bladeCount: 29,
      direction: "ccw",
      voluteSide: "left",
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

const MSI_CLAW_A1M_BEZEL_BTNS = {
  view: { x: 47.2, y: 19.2, w: 6.4, h: 3.1, rx: 1.5, skewDeg: -14 },
  menu: { x: 238.4, y: 19.2, w: 6.4, h: 3.1, rx: 1.5, skewDeg: 14 },
  steam: { x: 48.0, y: 46.5, w: 6.4, h: 3.4, rx: 1.6, skewDeg: -10 },
  qam: { x: 237.6, y: 46.5, w: 6.4, h: 3.4, rx: 1.6, skewDeg: 10 },
} as const;

const MSI_CLAW_A1M_PROFILE: DeviceVisualProfile = {
  kind: "msi_claw_a1m",
  variant: "msi_claw_a1m",
  displayName: "MSI Claw A1M",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "vector_xray",
  supportsHidOverlay: true,
  hidLayout: {
    ls: { cx: 31.5, cy: 34.5, r: 9.8 },
    rs: { cx: 252.5, cy: 68.5, r: 9.8 },
    trackpads: null,
    dpad: { cx: 38.5, cy: 68.5, armLen: 6.6, armThick: 4.4 },
    abxy: { cx: 260.5, cy: 34.5, spread: 7.2, btnR: 3.3 },
    shoulders: { l2X: 13, l1X: 38, r1X: 236, r2X: 257, y: -5.2 },
    systemButtons: MSI_CLAW_A1M_BEZEL_BTNS,
    backPaddles: [
      { id: "M1", label: "M1", maskExpr: "L4_OR_L5", x: 5.5, y: 56, w: 15.5, h: 10.5 },
      { id: "M2", label: "M2", maskExpr: "R4_OR_R5", x: 271.0, y: 56, w: 15.5, h: 10.5 },
    ],
  },
  fans: [
    {
      id: "fan1",
      cx: 98,
      cy: 36,
      r: 15.6,
      bladeCount: 29,
      direction: "ccw",
      voluteSide: "left",
      exhaust: { x1: 79, x2: 115, spread: 7, y: 4 },
    },
    {
      id: "fan2",
      cx: 194,
      cy: 36,
      r: 15.6,
      bladeCount: 29,
      direction: "cw",
      voluteSide: "right",
      exhaust: { x1: 177, x2: 213, spread: 7, y: 4 },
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
    cellSeamXs: [117, 146, 175],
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
    theme: "obsidian_claw",
    chassisOutlinePath:
      "M 56 8.2 L 73 7.6 L 219 7.6 L 236 8.2 C 251 8.4 265 10.6 274 17.5 C 281.5 23.2 285.2 33.5 286.2 49.0 C 287.4 67.5 285.8 87.5 279.5 101.0 C 274.8 110.8 265.2 114.2 254.0 112.8 C 244.8 111.6 238.5 108.4 231.0 108.2 L 61.0 108.2 C 53.5 108.4 47.2 111.6 38.0 112.8 C 26.8 114.2 17.2 110.8 12.5 101.0 C 6.2 87.5 4.6 67.5 5.8 49.0 C 6.8 33.5 10.5 23.2 18.0 17.5 C 27.0 10.6 41.0 8.4 56.0 8.2 Z",
    fresnelRimPath:
      "M 57 9.6 L 235 9.6 C 250 9.8 263 11.8 271.8 18.5 C 279.0 24.0 282.8 34.0 283.8 49.0 C 284.8 66.8 283.2 86.2 277.4 99.2 C 273.2 108.2 264.6 111.2 254.4 110.0 C 245.5 108.8 239.0 106.4 231.0 106.4 L 61.0 106.4 C 53.0 106.4 46.5 108.8 37.6 110.0 C 27.4 111.2 18.8 108.2 14.6 99.2 C 8.8 86.2 7.2 66.8 8.2 49.0 C 9.2 34.0 13.0 24.0 20.2 18.5 C 29.0 11.8 42.0 9.8 57.0 9.6 Z",
    gripContourPaths: [
      "M 53.5 14.5 C 48.5 42.0 48.5 76.0 54.0 104.5",
      "M 238.5 14.5 C 243.5 42.0 243.5 76.0 238.0 104.5",
      "M 22.0 21.0 C 12.5 42.0 11.2 74.0 19.5 103.0",
      "M 270.0 21.0 C 279.5 42.0 280.8 74.0 272.5 103.0",
    ],
    bumperPaths: [
      "M 17.5 16.5 C 25.0 9.4 39.5 6.8 55.5 7.6 L 54.5 10.2 C 39.8 9.6 26.8 11.8 19.8 18.0 Z",
      "M 274.5 16.5 C 267.0 9.4 252.5 6.8 236.5 7.6 L 237.5 10.2 C 252.2 9.6 265.2 11.8 272.2 18.0 Z",
    ],
    triggerCapPaths: [
      "M 23.5 10.4 C 31.5 5.4 42.5 4.4 52.5 5.8 L 51.8 7.8 C 42.2 6.8 32.0 7.8 24.8 12.0 Z",
      "M 268.5 10.4 C 260.5 5.4 249.5 4.4 239.5 5.8 L 240.2 7.8 C 249.8 6.8 260.0 7.8 267.2 12.0 Z",
    ],
    topPortRects: [
      { x: 63, y: 6.4, w: 8.5, h: 1.8 },
      { x: 141.5, y: 6.2, w: 9.0, h: 2.0 },
      { x: 160.0, y: 6.5, w: 11.0, h: 1.6 },
      { x: 221.0, y: 6.4, w: 11.5, h: 1.7 },
    ],
    innerFramePath:
      "M 59 13.8 L 233 13.8 C 235.2 13.8 236.8 15.4 236.8 17.6 L 236.8 101.4 C 236.8 103.6 235.2 105.2 233 105.2 L 59 105.2 C 56.8 105.2 55.2 103.6 55.2 101.4 L 55.2 17.6 C 55.2 15.4 56.8 13.8 59 13.8 Z",
    bezelRect: { x: 58, y: 15, w: 176, h: 89 },
    sticks: [
      { cx: 31.5, cy: 34.5, r: 9.6 },
      { cx: 252.5, cy: 68.5, r: 9.6 },
    ],
    stickHalo: "mystic_cyan",
    dpad: { cx: 38.5, cy: 68.5, style: "dish_cross" },
    abxy: { cx: 260.5, cy: 34.5, spread: 7.2 },
    bezelButtons: [
      MSI_CLAW_A1M_BEZEL_BTNS.view,
      MSI_CLAW_A1M_BEZEL_BTNS.menu,
      MSI_CLAW_A1M_BEZEL_BTNS.steam,
      MSI_CLAW_A1M_BEZEL_BTNS.qam,
    ],
    speakerGrilles: [
      { cx: 43, cy: 96, angleDeg: -12, slots: 6 },
      { cx: 249, cy: 96, angleDeg: 12, slots: 6 },
    ],
    heatpipePaths: [
      "M 81 16.5 L 122 16.5 C 129 16.5 132 28.5 138 28.5 L 154 28.5 C 160 28.5 163 16.5 170 16.5 L 211 16.5",
      "M 82 21.2 L 118 21.2 C 125 21.2 130 38.2 137 38.2 L 155 38.2 C 162 38.2 167 21.2 174 21.2 L 210 21.2",
    ],
    finStacks: [
      { x: 78.5, y: 10.6, w: 37, h: 5.2 },
      { x: 176.5, y: 10.6, w: 37, h: 5.2 },
    ],
    socStyle: "meteor_lake_tiles",
    vrmChokes: [
      { x: 126, y: 26 },
      { x: 126, y: 32 },
      { x: 126, y: 38 },
      { x: 126, y: 44 },
      { x: 136, y: 50 },
      { x: 143, y: 50 },
      { x: 150, y: 50 },
    ],
    pcbTag: "MS-1T41 · HYPERFLOW · 53Wh",
  },
};

const MSI_CLAW_8_BEZEL_BTNS = {
  view: { x: 45.6, y: 17.8, w: 6.4, h: 3.1, rx: 1.5, skewDeg: -12 },
  menu: { x: 240.0, y: 17.8, w: 6.4, h: 3.1, rx: 1.5, skewDeg: 12 },
  steam: { x: 46.2, y: 46.0, w: 6.4, h: 3.4, rx: 1.6, skewDeg: -8 },
  qam: { x: 239.4, y: 46.0, w: 6.4, h: 3.4, rx: 1.6, skewDeg: 8 },
} as const;

const MSI_CLAW_8_PROFILE: DeviceVisualProfile = {
  ...MSI_CLAW_A1M_PROFILE,
  variant: "msi_claw_8",
  displayName: "MSI Claw 8 AI+",
  hidLayout: {
    ls: { cx: 30.5, cy: 34.0, r: 9.8 },
    rs: { cx: 254.5, cy: 69.0, r: 9.8 },
    trackpads: null,
    dpad: { cx: 37.5, cy: 69.0, armLen: 6.6, armThick: 4.4 },
    abxy: { cx: 261.5, cy: 34.0, spread: 7.2, btnR: 3.3 },
    shoulders: { l2X: 12, l1X: 37, r1X: 237, r2X: 258, y: -5.2 },
    systemButtons: MSI_CLAW_8_BEZEL_BTNS,
    backPaddles: [
      { id: "M1", label: "M1", maskExpr: "L4_OR_L5", x: 5.0, y: 56, w: 15.5, h: 10.5 },
      { id: "M2", label: "M2", maskExpr: "R4_OR_R5", x: 271.5, y: 56, w: 15.5, h: 10.5 },
    ],
  },
  battery: {
    ...MSI_CLAW_A1M_PROFILE.battery,
    path: "M 85 65 L 207 65 L 207 104.5 L 85 104.5 Z",
    fillX: 85,
    fillW: 122,
    y1: 65,
    y2: 104.5,
    meniscusX1: 85.8,
    meniscusUpperX2: 206.2,
    meniscusLowerX2: 206.2,
    limitX1: 85.8,
    limitUpperX2: 206.2,
    limitLowerX2: 206.2,
    labelX: 146,
    labelY: 88.5,
    cellSeamXs: [115.5, 146, 176.5],
    cloud: { cx: 146, cy: 85, rx: 49, ry: 17.5 },
  },
  bounds: {
    ...MSI_CLAW_A1M_PROFILE.bounds,
    battery: { x: 84, y: 64, w: 124, h: 41 },
  },
  vectorChassis: {
    ...MSI_CLAW_A1M_PROFILE.vectorChassis!,
    theme: "sandstorm_claw8",
    chassisOutlinePath:
      "M 53 6.6 L 72 6.0 L 220 6.0 L 239 6.6 C 254 6.8 267 9.4 276 16.6 C 283.2 22.6 286.8 33.4 287.6 50.0 C 288.6 69.5 286.8 90.0 280.4 103.5 C 275.4 113.2 265.2 115.8 253.8 114.0 C 244.8 112.6 239.2 109.8 232.0 109.8 L 60.0 109.8 C 52.8 109.8 47.2 112.6 38.2 114.0 C 26.8 115.8 16.6 113.2 11.6 103.5 C 5.2 90.0 3.4 69.5 4.4 50.0 C 5.2 33.4 8.8 22.6 16.0 16.6 C 25.0 9.4 38.0 6.8 53.0 6.6 Z",
    fresnelRimPath:
      "M 54 8.0 L 238 8.0 C 253 8.2 265.5 10.6 274.2 17.6 C 281.0 23.4 284.6 34.0 285.4 50.0 C 286.2 68.8 284.6 88.8 278.4 101.8 C 273.8 110.8 264.6 113.2 254.0 111.6 C 245.5 110.2 239.5 108.0 232.0 108.0 L 60.0 108.0 C 52.5 108.0 46.5 110.2 38.0 111.6 C 27.4 113.2 18.2 110.8 13.6 101.8 C 7.4 88.8 5.8 68.8 6.6 50.0 C 7.4 34.0 11.0 23.4 17.8 17.6 C 26.5 10.6 39.0 8.2 54.0 8.0 Z",
    leftGripPlatePath:
      "M 52.5 6.8 C 38.0 7.0 25.0 9.6 16.0 16.6 C 8.8 22.6 5.2 33.4 4.4 50.0 C 3.4 69.5 5.2 90.0 11.6 103.5 C 16.6 113.2 26.8 115.8 38.2 114.0 C 44.5 113.0 49.0 110.8 53.5 110.0 C 48.2 84.0 47.8 36.0 52.5 6.8 Z",
    rightGripPlatePath:
      "M 239.5 6.8 C 254.0 7.0 267.0 9.6 276.0 16.6 C 283.2 22.6 286.8 33.4 287.6 50.0 C 288.6 69.5 286.8 90.0 280.4 103.5 C 275.4 113.2 265.2 115.8 253.8 114.0 C 247.5 113.0 243.0 110.8 238.5 110.0 C 243.8 84.0 244.2 36.0 239.5 6.8 Z",
    topPortRects: [
      { x: 132.0, y: 4.8, w: 8.5, h: 1.9 },
      { x: 146.5, y: 4.8, w: 8.5, h: 1.9 },
      { x: 162.0, y: 5.0, w: 10.5, h: 1.6 },
      { x: 222.0, y: 5.0, w: 11.5, h: 1.7 },
    ],
    innerFramePath:
      "M 57.5 11.8 L 234.5 11.8 C 236.6 11.8 238.2 13.4 238.2 15.5 L 238.2 103.8 C 238.2 105.9 236.6 107.5 234.5 107.5 L 57.5 107.5 C 55.4 107.5 53.8 105.9 53.8 103.8 L 53.8 15.5 C 53.8 13.4 55.4 11.8 57.5 11.8 Z",
    bezelRect: { x: 56, y: 13, w: 180, h: 93 },
    sticks: [
      { cx: 30.5, cy: 34.0, r: 9.8 },
      { cx: 254.5, cy: 69.0, r: 9.8 },
    ],
    dpad: { cx: 37.5, cy: 69.0, style: "dish_cross" },
    abxy: { cx: 261.5, cy: 34.0, spread: 7.2 },
    bezelButtons: [
      MSI_CLAW_8_BEZEL_BTNS.view,
      MSI_CLAW_8_BEZEL_BTNS.menu,
      MSI_CLAW_8_BEZEL_BTNS.steam,
      MSI_CLAW_8_BEZEL_BTNS.qam,
    ],
    socStyle: "lunar_lake_mop",
    pcbTag: "MS-1T52 · HYPERFLOW · 80Wh",
  },
};

const ROG_ALLY_BEZEL_BTNS = {
  view: { x: 48.2, y: 21.0, w: 6.2, h: 3.2, rx: 0.9, skewDeg: -22 },
  menu: { x: 237.6, y: 21.0, w: 6.2, h: 3.2, rx: 0.9, skewDeg: 22 },
  steam: { x: 48.2, y: 34.5, w: 6.2, h: 3.4, rx: 0.9, skewDeg: -22 },
  qam: { x: 237.6, y: 34.5, w: 6.2, h: 3.4, rx: 0.9, skewDeg: 22 },
} as const;

const ROG_ALLY_PROFILE: DeviceVisualProfile = {
  kind: "generic_handheld",
  variant: "rog_ally",
  displayName: "ROG Ally RC71L",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "vector_xray",
  supportsHidOverlay: true,
  hidLayout: {
    ls: { cx: 33.0, cy: 34.5, r: 9.5 },
    rs: { cx: 251.5, cy: 67.5, r: 9.5 },
    trackpads: null,
    dpad: { cx: 40.0, cy: 67.5, armLen: 6.5, armThick: 4.3 },
    abxy: { cx: 259.0, cy: 34.5, spread: 7.0, btnR: 3.2 },
    shoulders: { l2X: 15, l1X: 39, r1X: 235, r2X: 255, y: -5.2 },
    systemButtons: ROG_ALLY_BEZEL_BTNS,
    backPaddles: [
      { id: "M1", label: "M1", maskExpr: "L4_OR_L5", x: 7.0, y: 56, w: 15.5, h: 10.5 },
      { id: "M2", label: "M2", maskExpr: "R4_OR_R5", x: 269.5, y: 56, w: 15.5, h: 10.5 },
    ],
  },
  fans: [
    {
      id: "fan1",
      cx: 95,
      cy: 36,
      r: 15.2,
      bladeCount: 33,
      direction: "ccw",
      voluteSide: "left",
      exhaust: { x1: 78, x2: 112, spread: 6, y: 4 },
    },
    {
      id: "fan2",
      cx: 197,
      cy: 36,
      r: 15.2,
      bladeCount: 33,
      direction: "cw",
      voluteSide: "right",
      exhaust: { x1: 180, x2: 214, spread: 6, y: 4 },
    },
  ],
  battery: {
    path: "M 88 68 L 138 68 L 140 72 L 152 72 L 154 68 L 204 68 L 204 102.5 L 88 102.5 Z",
    fillX: 88,
    fillW: 116,
    y1: 68,
    y2: 102.5,
    stepY: null,
    meniscusX1: 88.8,
    meniscusUpperX2: 203.2,
    meniscusLowerX2: 203.2,
    limitX1: 88.8,
    limitUpperX2: 203.2,
    limitLowerX2: 203.2,
    labelX: 146,
    labelY: 89.0,
    cellSeamXs: [116, 146, 176],
    cloud: { cx: 146, cy: 85.5, rx: 45, ry: 15.5 },
  },
  ssd: {
    x: 209,
    y1: 68,
    w: 19.5,
    h: 33.5,
    labelX: 218.8,
    labelY: 88,
    cloud: { cx: 218.8, cy: 85, rx: 14, ry: 14 },
  },
  apu: {
    frame: { x: 134, y: 24, w: 24, h: 24 },
    cloud: { cx: 146, cy: 36, rx: 23, ry: 18 },
  },
  ram: {
    frame: { x: 162.5, y: 26, w: 10.5, h: 22 },
  },
  wifi: {
    frame: { x: 63.5, y: 72, w: 19, h: 22 },
    cloud: { cx: 73, cy: 83, rx: 14, ry: 13 },
  },
  bounds: {
    battery: { x: 87, y: 67, w: 118, h: 36.5 },
    fan: { x: 78, y: 19, w: 35, h: 35 },
    apu: { x: 133, y: 23, w: 26, h: 26 },
    ram: { x: 162, y: 25, w: 12, h: 24 },
    wifi: { x: 62.5, y: 71, w: 21, h: 24 },
    nvme: { x: 208, y: 67, w: 21.5, h: 35.5 },
  },
  powerVeins: {
    usbPort: { cx: 128, cy: 8 },
    externalToApuPath: "M128 8 Q138 16 144 25",
    externalToBatPath: "M128 14 Q120 38 122 68",
    batteryToApuPath: "M146 68 L146 48",
    reversePowerPath: "M144 25 Q138 16 128 8",
    usbcProbeRect: { x: 116, y: 2, w: 24, h: 12 },
    usbcHitRect: { x: 114, y: 0, w: 28, h: 16 },
    overviewHitRect: { x: 88, y: 68, w: 116, h: 35 },
  },
  vectorChassis: {
    theme: "mecha_rog",
    // Iconic ROG Ally 45-degree chamfered top-outer corners & angular mecha grip heels
    chassisOutlinePath:
      "M 46 8.2 L 246 8.2 L 269 12.2 L 283.5 28.5 L 284.5 84.0 L 272.5 108.5 L 249.0 110.8 L 236.0 107.2 L 56.0 107.2 L 43.0 110.8 L 19.5 108.5 L 7.5 84.0 L 8.5 28.5 L 23.0 12.2 Z",
    fresnelRimPath:
      "M 47 9.8 L 245 9.8 L 267.5 13.6 L 281.5 29.2 L 282.5 83.4 L 271.2 106.8 L 249.2 109.0 L 236.2 105.6 L 55.8 105.6 L 42.8 109.0 L 20.8 106.8 L 9.5 83.4 L 10.5 29.2 L 24.5 13.6 Z",
    leftGripPlatePath:
      "M 46 8.4 L 23.0 12.2 L 8.5 28.5 L 7.5 84.0 L 19.5 108.5 L 43.0 110.8 L 54.0 107.4 L 49.0 82.0 L 49.0 34.0 Z",
    rightGripPlatePath:
      "M 246 8.4 L 269.0 12.2 L 283.5 28.5 L 284.5 84.0 L 272.5 108.5 L 249.0 110.8 L 238.0 107.4 L 243.0 82.0 L 243.0 34.0 Z",
    gripContourPaths: [
      "M 52.5 13.0 L 49.5 34.0 L 49.5 83.0 L 53.5 105.5",
      "M 239.5 13.0 L 242.5 34.0 L 242.5 83.0 L 238.5 105.5",
      "M 13.0 32.0 L 26.5 17.5",
      "M 279.0 32.0 L 265.5 17.5",
      "M 14.0 83.0 L 25.0 103.5",
      "M 278.0 83.0 L 267.0 103.5",
    ],
    bumperPaths: [
      "M 21.5 12.6 L 31.0 7.2 L 51.0 6.8 L 48.0 9.4 L 25.0 13.2 Z",
      "M 270.5 12.6 L 261.0 7.2 L 241.0 6.8 L 244.0 9.4 L 267.0 13.2 Z",
    ],
    triggerCapPaths: [
      "M 29.5 7.4 L 37.5 4.8 L 49.5 5.2 L 48.5 7.0 L 31.5 7.6 Z",
      "M 262.5 7.4 L 254.5 4.8 L 242.5 5.2 L 243.5 7.0 L 260.5 7.6 Z",
    ],
    topPortRects: [
      { x: 64.0, y: 6.4, w: 9.5, h: 1.8 },
      { x: 118.0, y: 6.0, w: 20.5, h: 2.2 },
      { x: 221.0, y: 6.4, w: 11.0, h: 1.7 },
    ],
    innerFramePath:
      "M 59 14.0 L 233 14.0 L 236.5 17.5 L 236.5 101.0 L 233 104.5 L 59 104.5 L 55.5 101.0 L 55.5 17.5 Z",
    bezelRect: { x: 58, y: 15, w: 176, h: 88.5 },
    sticks: [
      { cx: 33.0, cy: 34.5, r: 9.3 },
      { cx: 251.5, cy: 67.5, r: 9.3 },
    ],
    stickHalo: "rog_aura",
    dpad: { cx: 40.0, cy: 67.5, style: "faceted_disk" },
    abxy: { cx: 259.0, cy: 34.5, spread: 7.0 },
    bezelButtons: [
      ROG_ALLY_BEZEL_BTNS.view,
      ROG_ALLY_BEZEL_BTNS.menu,
      ROG_ALLY_BEZEL_BTNS.steam,
      ROG_ALLY_BEZEL_BTNS.qam,
    ],
    speakerGrilles: [
      { cx: 44, cy: 94, angleDeg: -26, slots: 5 },
      { cx: 248, cy: 94, angleDeg: 26, slots: 5 },
    ],
    heatpipePaths: [
      "M 80 17.0 L 122 17.0 C 129 17.0 133 32.0 139 32.0 L 153 32.0 C 159 32.0 163 17.0 170 17.0 L 212 17.0",
      "M 82 21.4 L 118 21.4 C 126 21.4 131 37.5 138 37.5 L 154 37.5 C 161 37.5 166 21.4 174 21.4 L 210 21.4",
    ],
    finStacks: [
      { x: 78, y: 10.8, w: 34, h: 5.0 },
      { x: 180, y: 10.8, w: 34, h: 5.0 },
    ],
    socStyle: "ryzen_phoenix",
    vrmChokes: [
      { x: 127, y: 27 },
      { x: 127, y: 33 },
      { x: 127, y: 39 },
      { x: 137, y: 50 },
      { x: 144, y: 50 },
      { x: 151, y: 50 },
    ],
    pcbTag: "RC71L · ZERO GRAVITY · 40Wh",
  },
};

const GENERIC_BEZEL_BTNS = {
  view: { x: 47.5, y: 20.0, w: 6.2, h: 3.0, rx: 1.5 },
  menu: { x: 238.3, y: 20.0, w: 6.2, h: 3.0, rx: 1.5 },
  steam: { x: 47.5, y: 46.5, w: 6.2, h: 3.2, rx: 1.6 },
  qam: { x: 238.3, y: 46.5, w: 6.2, h: 3.2, rx: 1.6 },
} as const;

const GENERIC_HANDHELD_BASE: DeviceVisualProfile = {
  kind: "generic_handheld",
  variant: "generic_handheld",
  displayName: "Handheld PC",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "vector_xray",
  supportsHidOverlay: true,
  hidLayout: {
    ls: { cx: 32.5, cy: 35.5, r: 9.4 },
    rs: { cx: 253.0, cy: 69.0, r: 9.4 },
    trackpads: null,
    dpad: { cx: 38.0, cy: 69.5, armLen: 6.4, armThick: 4.3 },
    abxy: { cx: 259.5, cy: 35.5, spread: 7.0, btnR: 3.2 },
    shoulders: { l2X: 14, l1X: 38, r1X: 236, r2X: 256, y: -5.2 },
    systemButtons: GENERIC_BEZEL_BTNS,
    backPaddles: [
      { id: "M1", label: "M1", maskExpr: "L4_OR_L5", x: 6.0, y: 56, w: 15.5, h: 10.5 },
      { id: "M2", label: "M2", maskExpr: "R4_OR_R5", x: 270.5, y: 56, w: 15.5, h: 10.5 },
    ],
  },
  fans: [
    {
      id: "fan1",
      cx: 98,
      cy: 37,
      r: 15.2,
      bladeCount: 27,
      direction: "ccw",
      voluteSide: "left",
      exhaust: { x1: 81, x2: 115, spread: 6, y: 4 },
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
    cellSeamXs: [127, 165],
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
    theme: "slate_generic",
    chassisOutlinePath:
      "M 48 9.2 L 244 9.2 C 262 9.4 275 13.8 281.5 28.5 C 286.2 42.0 286.5 72.0 280.5 94.5 C 276.2 106.5 265.0 111.0 251.5 109.8 L 235 107.8 L 57 107.8 L 40.5 109.8 C 27.0 111.0 15.8 106.5 11.5 94.5 C 5.5 72.0 5.8 42.0 10.5 28.5 C 17.0 13.8 30.0 9.4 48.0 9.2 Z",
    fresnelRimPath:
      "M 49 10.8 L 243 10.8 C 260.5 11.0 273.0 15.2 279.5 29.2 C 284.0 42.5 284.2 71.5 278.5 93.5 C 274.5 104.8 264.2 109.0 251.5 108.0 L 235 106.2 L 57 106.2 L 40.5 108.0 C 27.8 109.0 17.5 104.8 13.5 93.5 C 7.8 71.5 8.0 42.5 12.5 29.2 C 19.0 15.2 31.5 11.0 49.0 10.8 Z",
    gripContourPaths: [
      "M 53.5 15.0 C 49.5 42.0 49.5 76.0 53.5 104.0",
      "M 238.5 15.0 C 242.5 42.0 242.5 76.0 238.5 104.0",
      "M 19.5 24.0 C 12.5 46.0 12.5 74.0 20.0 99.5",
      "M 272.5 24.0 C 279.5 46.0 279.5 74.0 272.0 99.5",
    ],
    bumperPaths: [
      "M 20.0 14.5 C 28.0 9.2 40.0 7.6 54.0 8.4 L 53.0 10.6 C 40.0 10.0 29.2 11.6 22.0 16.0 Z",
      "M 272.0 14.5 C 264.0 9.2 252.0 7.6 238.0 8.4 L 239.0 10.6 C 252.0 10.0 262.8 11.6 270.0 16.0 Z",
    ],
    triggerCapPaths: [
      "M 27.0 9.2 C 34.5 5.8 43.5 5.2 51.5 6.4 L 50.8 8.0 C 43.2 7.2 34.8 7.8 28.2 10.6 Z",
      "M 265.0 9.2 C 257.5 5.8 248.5 5.2 240.5 6.4 L 241.2 8.0 C 248.8 7.2 257.2 7.8 263.8 10.6 Z",
    ],
    topPortRects: [
      { x: 141.5, y: 7.4, w: 9.0, h: 1.8 },
      { x: 218.0, y: 7.6, w: 11.0, h: 1.6 },
    ],
    innerFramePath:
      "M 59 14.5 L 233 14.5 C 235 14.5 236.5 16 236.5 18 L 236.5 101.5 C 236.5 103.5 235 105 233 105 L 59 105 C 57 105 55.5 103.5 55.5 101.5 L 55.5 18 C 55.5 16 57 14.5 59 14.5 Z",
    bezelRect: { x: 58, y: 15.5, w: 176, h: 88.5 },
    sticks: [
      { cx: 32.5, cy: 35.5, r: 9.2 },
      { cx: 253.0, cy: 69.0, r: 9.2 },
    ],
    stickHalo: "none",
    dpad: { cx: 38.0, cy: 69.5, style: "cross" },
    abxy: { cx: 259.5, cy: 35.5, spread: 7.0 },
    bezelButtons: [
      GENERIC_BEZEL_BTNS.view,
      GENERIC_BEZEL_BTNS.menu,
      GENERIC_BEZEL_BTNS.steam,
      GENERIC_BEZEL_BTNS.qam,
    ],
    speakerGrilles: [
      { cx: 43, cy: 95, angleDeg: -10, slots: 5 },
      { cx: 249, cy: 95, angleDeg: 10, slots: 5 },
    ],
    heatpipePaths: [
      "M 84 18.0 L 122 18.0 C 132 18.0 136 33.5 142 33.5 L 154 33.5",
      "M 85 22.0 L 118 22.0 C 128 22.0 133 38.5 140 38.5 L 154 38.5",
    ],
    finStacks: [
      { x: 81, y: 11.8, w: 34, h: 5.0 },
    ],
    socStyle: "generic_bga",
    vrmChokes: [
      { x: 127, y: 28 },
      { x: 127, y: 34 },
      { x: 127, y: 40 },
      { x: 138, y: 50 },
      { x: 146, y: 50 },
    ],
    pcbTag: "HANDHELD X-RAY",
  },
};

export function resolveDeviceVisualVariant(model?: string | null): DeviceVisualVariant {
  const raw = typeof model === "string" ? model.trim() : "";
  if (!raw) return "steam_deck";
  const lower = raw.toLowerCase();
  if (lower.includes("galileo") || lower.includes("jupiter") || lower.includes("steam deck")) {
    return "steam_deck";
  }
  if (lower.includes("claw 8") || lower.includes("ms-1t52") || lower.includes("a2vm")) {
    return "msi_claw_8";
  }
  if (lower.includes("claw a1m") || lower.includes("ms-1t41")) {
    return "msi_claw_a1m";
  }
  if (lower.includes("rog ally") || lower.includes("rc71l") || lower.includes("rc72l")) {
    return "rog_ally";
  }
  return "generic_handheld";
}

export function resolveDeviceVisualKind(model?: string | null): DeviceVisualKind {
  const variant = resolveDeviceVisualVariant(model);
  if (variant === "steam_deck") return "steam_deck";
  if (variant === "msi_claw_a1m" || variant === "msi_claw_8") return "msi_claw_a1m";
  return "generic_handheld";
}

export function resolveDeviceVisualProfile(topology?: HardwareTopology | null): DeviceVisualProfile {
  const model = topology?.internal?.board?.model ?? null;
  const variant = resolveDeviceVisualVariant(model);
  if (variant === "steam_deck") return STEAM_DECK_PROFILE;
  const cleanName = typeof model === "string" && model.trim() ? model.trim() : "";
  if (variant === "msi_claw_8") {
    return {
      ...MSI_CLAW_8_PROFILE,
      displayName: cleanName || MSI_CLAW_8_PROFILE.displayName,
    };
  }
  if (variant === "msi_claw_a1m") {
    return {
      ...MSI_CLAW_A1M_PROFILE,
      displayName: cleanName || MSI_CLAW_A1M_PROFILE.displayName,
    };
  }
  if (variant === "rog_ally") {
    return {
      ...ROG_ALLY_PROFILE,
      displayName: cleanName || ROG_ALLY_PROFILE.displayName,
    };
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

/**
 * Generates filled 3D curved centrifugal airfoil polygons for X-Ray turbine rotors,
 * matching the dense 27-33 blade impeller geometry of handheld blower fans.
 */
export function buildFanBladePaths(r: number, bladeCount: number, direction: FanSpinDirection): string[] {
  const count = Math.max(5, Math.min(37, Math.round(bladeCount)));
  const rInner = r * 0.34;
  const rMid = r * 0.63;
  const rOuter = r * 0.91;
  const sign = direction === "ccw" ? 1 : -1;
  const halfRoot = (Math.PI / count) * 0.56;
  const halfTip = (Math.PI / count) * 0.36;
  const paths: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const a0 = (i / count) * Math.PI * 2;
    const aLeadRoot = a0 - sign * halfRoot;
    const aTrailRoot = a0 + sign * halfRoot;
    const aLeadMid = a0 + sign * (0.20 - halfTip * 0.8);
    const aTrailMid = a0 + sign * (0.22 + halfTip * 0.9);
    const aLeadTip = a0 + sign * (0.44 - halfTip);
    const aTrailTip = a0 + sign * (0.44 + halfTip);

    const x0L = Math.cos(aLeadRoot) * rInner;
    const y0L = Math.sin(aLeadRoot) * rInner;
    const xML = Math.cos(aLeadMid) * rMid;
    const yML = Math.sin(aLeadMid) * rMid;
    const x1L = Math.cos(aLeadTip) * rOuter;
    const y1L = Math.sin(aLeadTip) * rOuter;

    const x1T = Math.cos(aTrailTip) * rOuter;
    const y1T = Math.sin(aTrailTip) * rOuter;
    const xMT = Math.cos(aTrailMid) * rMid;
    const yMT = Math.sin(aTrailMid) * rMid;
    const x0T = Math.cos(aTrailRoot) * rInner;
    const y0T = Math.sin(aTrailRoot) * rInner;

    paths.push(
      `M ${x0L.toFixed(2)} ${y0L.toFixed(2)} Q ${xML.toFixed(2)} ${yML.toFixed(2)} ${x1L.toFixed(2)} ${y1L.toFixed(2)} L ${x1T.toFixed(2)} ${y1T.toFixed(2)} Q ${xMT.toFixed(2)} ${yMT.toFixed(2)} ${x0T.toFixed(2)} ${y0T.toFixed(2)} Z`,
    );
  }
  return paths;
}
