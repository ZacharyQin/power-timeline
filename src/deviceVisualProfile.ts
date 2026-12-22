import type { HardwareTopology } from "./types";

export const STAGE_VIEWBOX_WIDTH = 292;
export const STAGE_VIEWBOX_HEIGHT = 118;
export const STAGE_VIEWBOX = "0 0 292 118" as const;

export type DeviceVisualKind = "steam_deck" | "msi_claw_a1m" | "generic_handheld";
export type DeviceVisualVariant =
  | "steam_deck"
  | "steam_deck_dark"
  | "msi_claw_a1m"
  | "msi_claw_8"
  | "rog_ally"
  | "rog_xbox_ally_x"
  | "generic_handheld";
export type DeviceRenderMode = "webp_layers" | "vector_xray";
export type SteamDeckVisualStyle = "classic" | "dark_xray";
export type TfSlotPlacement = "bottom_right" | "top_edge" | "none";
export type FanSpinDirection = "ccw" | "cw";
export type InternalPartId = "battery" | "fan" | "apu" | "ram" | "wifi" | "nvme";

const STEAM_DECK_STYLE_STORAGE_KEY = "power-timeline.steamDeckStyle";
const steamDeckStyleResetListeners = new Set<() => void>();

export function readSteamDeckStyle(): SteamDeckVisualStyle {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(STEAM_DECK_STYLE_STORAGE_KEY) === "dark_xray"
        ? "dark_xray"
        : "classic";
    }
  } catch {
    /* ignore private-mode errors */
  }
  return "classic";
}

export function writeSteamDeckStyle(style: SteamDeckVisualStyle): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STEAM_DECK_STYLE_STORAGE_KEY, style);
    }
  } catch {
    /* ignore private-mode quota */
  }
}

export function clearSteamDeckStyleOverride(strict = false): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(STEAM_DECK_STYLE_STORAGE_KEY);
    }
  } catch (error) {
    if (strict) throw error;
  }
  steamDeckStyleResetListeners.forEach((fn) => fn());
}

export function onSteamDeckStyleReset(listener: () => void): () => void {
  steamDeckStyleResetListeners.add(listener);
  return () => {
    steamDeckStyleResetListeners.delete(listener);
  };
}

export function isSlotlessHandheldModel(model?: string | null): boolean {
  const lower = typeof model === "string" ? model.trim().toLowerCase() : "";
  if (!lower) return false;
  if (lower.includes("next 2") || lower.includes("next ii") || lower.includes("mini pc") || lower.includes("m1 mini")) {
    return false;
  }
  return (
    lower.includes("ayaneo 2021") ||
    lower.includes("aya neo 2021") ||
    lower.includes("ayaneo next") ||
    lower.includes("next lite") ||
    lower.includes("next advance") ||
    lower.includes("next pro") ||
    lower.includes("onexplayer mini") ||
    lower.includes("oxp mini")
  );
}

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

export interface HyperFlowNeckSpec {
  x: number;
  y: number;
  w: number;
  h: number;
  slotX: number;
  slotW: number;
  slotFins: number;
  posts: readonly number[];
}

export interface FinStackSpec extends VisualRect {
  finCount?: number;
  bareFins?: boolean;
}

export interface CopperHeatpipeSpec {
  bodyPath: string;
  creasePath: string;
  highlightPath: string;
}

export interface FanVisualSpec {
  id: string;
  cx: number;
  cy: number;
  r: number;
  holeR?: number;
  hubR?: number;
  rotorStyle?: "open_airfoil" | "shrouded_thin";
  shroudRingR?: number;
  accentBladeIndex?: number;
  hideBalanceDot?: boolean;
  backplatePath?: string;
  sweepSign?: 1 | -1;
  cutSide?: "circle" | "right_top" | "left_top";
  balanceDotDeg?: number;
  housingPath?: string;
  foamRingPath?: string;
  foamWidth?: number;
  hyperFlowNeck?: HyperFlowNeckSpec;
  bladeCount: number;
  direction: FanSpinDirection;
  voluteSide: "left" | "right";
  bounds: VisualRect;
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
  underFan?: boolean;
  calloutRect?: VisualRect;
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
  path?: string;
  labelX?: number;
  labelY?: number;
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
  theme: "obsidian_deck" | "obsidian_claw" | "sandstorm_claw8" | "mecha_rog" | "obsidian_rog_xbox" | "slate_generic";
  trackpadRects?: readonly VisualRect[];
  chassisOutlinePath: string;
  fresnelRimPath: string;
  leftGripPlatePath?: string;
  rightGripPlatePath?: string;
  gripContourPaths: readonly string[];
  bumperPaths: readonly string[];
  triggerCapPaths: readonly string[];
  topPortRects: readonly VisualRect[];
  tfSlotRect?: VisualRect;
  innerFramePath: string;
  bezelRect: VisualRect;
  screenRect: VisualRect;
  sticks: readonly { cx: number; cy: number; r: number }[];
  stickHalo: "mystic_cyan" | "rog_aura" | "xbox_rog_aura" | "none";
  xboxGuideOrb?: { cx: number; cy: number; r: number };
  dpad: { cx: number; cy: number; style: "dish_cross" | "faceted_disk" | "cross" };
  abxy: { cx: number; cy: number; spread: number };
  bezelButtons: readonly BezelButtonSpec[];
  speakerGrilles: readonly { cx: number; cy: number; angleDeg: number; slots: number }[];
  verticalSlashSpeakers?: readonly { x: number; y1: number; y2: number; dir: 1 | -1 }[];
  boardPaths?: readonly string[];
  apuTabs?: readonly VisualRect[];
  copperHeatpipe?: CopperHeatpipeSpec;
  heatpipePaths: readonly string[];
  finStacks: readonly FinStackSpec[];
  socStyle: "meteor_lake_tiles" | "lunar_lake_mop" | "ryzen_phoenix" | "ryzen_strix_point" | "generic_bga";
  ramChips: readonly VisualRect[];
  batteryCells: readonly VisualRect[];
  vrmChokes: readonly { x: number; y: number }[];
  pcbTag: string;
  pcbTagY?: number;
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
  supportsTfSlot: boolean;
  tfSlotPlacement: TfSlotPlacement;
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

export function computeTopEdgeTfCardRect(
  tfSlotRect: VisualRect,
  usbPortCx: number,
): VisualRect {
  const cardW = 36.0;
  const cardH = 11.8;
  const slotCenterX = tfSlotRect.x + tfSlotRect.w * 0.5;
  let cardX = slotCenterX - cardW * 0.5;
  if (slotCenterX <= usbPortCx) {
    cardX = Math.min(cardX, usbPortCx - 6.4 - cardW);
  } else {
    cardX = Math.max(cardX, usbPortCx + 6.4);
  }
  cardX = Math.max(8.0, Math.min(STAGE_VIEWBOX_WIDTH - cardW - 8.0, cardX));
  const cardY = +(tfSlotRect.y - 10.6).toFixed(1);
  return {
    x: +cardX.toFixed(1),
    y: cardY,
    w: cardW,
    h: cardH,
  };
}

export function roundedPolyPath(
  pts: readonly (readonly [number, number])[],
  radius: number,
): string {
  const n = pts.length;
  const cmds: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const pPrev = pts[(i - 1 + n) % n];
    const pCurr = pts[i];
    const pNext = pts[(i + 1) % n];
    const dx1 = pCurr[0] - pPrev[0];
    const dy1 = pCurr[1] - pPrev[1];
    const len1 = Math.hypot(dx1, dy1) || 1;
    const dx2 = pNext[0] - pCurr[0];
    const dy2 = pNext[1] - pCurr[1];
    const len2 = Math.hypot(dx2, dy2) || 1;
    const r = Math.min(radius, len1 * 0.44, len2 * 0.44);
    const sx = pCurr[0] - (dx1 / len1) * r;
    const sy = pCurr[1] - (dy1 / len1) * r;
    const ex = pCurr[0] + (dx2 / len2) * r;
    const ey = pCurr[1] + (dy2 / len2) * r;
    cmds.push(`${i === 0 ? "M" : "L"} ${sx.toFixed(2)} ${sy.toFixed(2)}`);
    cmds.push(`Q ${pCurr[0].toFixed(2)} ${pCurr[1].toFixed(2)} ${ex.toFixed(2)} ${ey.toFixed(2)}`);
  }
  cmds.push("Z");
  return cmds.join(" ");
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

const STEAM_DECK_BLOWER_HOUSING_PATH = [
  "M 122.35 18.50",
  "L 167.75 18.50",
  "L 167.75 44.20",
  "C 167.75 56.65 158.35 66.14 145.40 66.14",
  "C 131.55 66.14 121.15 56.35 120.85 43.20",
  "C 120.85 39.40 121.75 37.10 122.35 35.60",
  "L 122.35 23.40",
  "L 122.88 22.95",
  "L 122.88 21.35",
  "L 122.35 20.90",
  "Z",
].join(" ");

const STEAM_DECK_BLOWER_BACKPLATE_PATH =
  "M 114.6 22.0 L 170.8 22.0 L 170.8 66.2 L 174.0 66.2 L 174.0 71.4 L 165.4 71.4 L 165.4 69.0 L 115.2 69.0 L 115.2 23.6 L 114.6 23.6 Z";

const STEAM_DECK_PROFILE: DeviceVisualProfile = {
  kind: "steam_deck",
  variant: "steam_deck",
  displayName: "Steam Deck",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "webp_layers",
  supportsHidOverlay: true,
  supportsTfSlot: true,
  tfSlotPlacement: "bottom_right",
  hidLayout: STEAM_DECK_HID_LAYOUT,
  fans: [
    {
      id: "fan1",
      cx: 144.72,
      cy: 42.15,
      r: 16.2,
      holeR: 16.65,
      hubR: 6.5,
      rotorStyle: "shrouded_thin",
      shroudRingR: 15.72,
      accentBladeIndex: 1,
      hideBalanceDot: true,
      backplatePath: STEAM_DECK_BLOWER_BACKPLATE_PATH,
      cutSide: "circle",
      housingPath: STEAM_DECK_BLOWER_HOUSING_PATH,
      bladeCount: 27,
      direction: "ccw",
      voluteSide: "left",
      bounds: { x: 121, y: 18, w: 47, h: 48 },
      exhaust: { x1: 122, x2: 167, spread: 10, y: 4 },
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
    usbPort: { cx: 188, cy: 5.2 },
    externalToApuPath: "M188 5.2 Q193 20 197 35",
    externalToBatPath: "M188 18 Q164 22 140 52 Q124 72 104 72",
    batteryToApuPath: "M116 66 Q152 66 186 48",
    reversePowerPath: "M197 35 Q193 20 188 5.2",
    usbcProbeRect: { x: 178, y: 1.5, w: 20, h: 13 },
    usbcHitRect: { x: 176, y: 0, w: 24, h: 17 },
    overviewHitRect: { x: 65, y: 23, w: 52, h: 82 },
  },
  vectorChassis: null,
};

const STEAM_DECK_DARK_PROFILE: DeviceVisualProfile = {
  ...STEAM_DECK_PROFILE,
  variant: "steam_deck_dark",
  renderMode: "vector_xray",
  apu: {
    frame: { x: 188.0, y: 37.6, w: 18.4, h: 18.8 },
    cloud: { cx: 197.2, cy: 47.0, rx: 23, ry: 20 },
  },
  vectorChassis: {
    theme: "obsidian_deck",
    chassisOutlinePath:
      "M 25.0 3.1 L 267.0 3.1 C 279.8 3.2 289.2 10.6 289.8 25.5 L 290.0 68.0 C 289.6 93.5 282.4 109.2 268.0 114.4 C 261.2 116.2 252.5 115.8 242.0 115.8 L 50.0 115.8 C 39.5 115.8 30.8 116.2 24.0 114.4 C 9.6 109.2 2.4 93.5 2.0 68.0 L 2.2 25.5 C 2.8 10.6 12.2 3.2 25.0 3.1 Z",
    fresnelRimPath:
      "M 25.6 4.5 L 266.4 4.5 C 278.4 4.6 287.6 11.6 288.2 25.8 L 288.4 68.0 C 288.0 92.6 281.0 107.8 267.2 112.9 L 242.0 114.2 L 50.0 114.2 L 24.8 112.9 C 11.0 107.8 4.0 92.6 3.6 68.0 L 3.8 25.8 C 4.4 11.6 13.6 4.6 25.6 4.5 Z",
    gripContourPaths: [
      "M 62.5 3.6 C 59.5 38.0 59.5 82.0 62.5 115.2",
      "M 229.5 3.6 C 232.5 38.0 232.5 82.0 229.5 115.2",
    ],
    bumperPaths: [
      "M 11.5 9.6 C 18.0 4.8 32.0 2.5 53.0 2.9 L 52.2 4.6 C 32.5 4.4 19.5 6.4 13.2 10.8 Z",
      "M 280.5 9.6 C 274.0 4.8 260.0 2.5 239.0 2.9 L 239.8 4.6 C 259.5 4.4 272.5 6.4 278.8 10.8 Z",
    ],
    triggerCapPaths: [
      "M 18.0 4.8 C 25.0 1.8 35.5 1.5 45.0 2.8 L 44.2 4.1 C 35.2 3.1 25.6 3.4 19.2 6.0 Z",
      "M 274.0 4.8 C 267.0 1.8 256.5 1.5 247.0 2.8 L 247.8 4.1 C 256.8 3.1 266.4 3.4 272.8 6.0 Z",
    ],
    topPortRects: [
      { x: 64.5, y: 2.1, w: 14.5, h: 1.4 },
      { x: 183.8, y: 2.1, w: 8.4, h: 1.9 },
      { x: 203.0, y: 2.2, w: 7.4, h: 1.5 },
    ],
    innerFramePath: "",
    bezelRect: { x: 62.5, y: 5.0, w: 167.0, h: 106.8 },
    screenRect: { x: 72.5, y: 13.4, w: 147.0, h: 91.6 },
    sticks: [
      { cx: 46.7, cy: 26.2, r: 9.8 },
      { cx: 245.3, cy: 26.2, r: 9.8 },
    ],
    trackpadRects: [
      { x: 28.5, y: 42.5, w: 31.0, h: 31.0 },
      { x: 232.5, y: 42.5, w: 31.0, h: 31.0 },
    ],
    stickHalo: "mystic_cyan",
    dpad: { cx: 18.6, cy: 21.0, style: "cross" },
    abxy: { cx: 273.5, cy: 21.5, spread: 8.0 },
    bezelButtons: [
      STEAM_DECK_HID_LAYOUT.systemButtons.view,
      STEAM_DECK_HID_LAYOUT.systemButtons.menu,
      STEAM_DECK_HID_LAYOUT.systemButtons.steam,
      STEAM_DECK_HID_LAYOUT.systemButtons.qam,
    ],
    speakerGrilles: [
      { cx: 48.0, cy: 97.5, angleDeg: 0, slots: 6 },
      { cx: 244.0, cy: 97.5, angleDeg: 0, slots: 6 },
    ],
    boardPaths: [
      "M 171.0 5.2 L 224.6 5.2 L 224.6 105.6 L 174.2 105.6 L 174.2 73.5 L 170.0 70.2 L 170.0 19.8 L 171.0 18.5 Z",
    ],
    apuTabs: [
      { x: 182.6, y: 36.2, w: 4.4, h: 3.8 },
      { x: 207.4, y: 36.2, w: 4.4, h: 3.8 },
      { x: 183.4, y: 56.8, w: 4.0, h: 3.8 },
      { x: 207.4, y: 56.8, w: 4.0, h: 3.8 },
    ],
    copperHeatpipe: {
      bodyPath:
        "M 126.8 16.7 L 167.8 16.7 C 172.0 16.2 176.5 15.1 181.5 15.1 C 191.8 15.1 199.5 22.4 199.5 32.8 L 199.5 48.2 L 194.9 48.2 L 194.9 33.2 C 194.9 25.0 189.2 19.6 181.2 19.6 C 176.2 19.6 171.8 20.3 167.8 20.3 L 167.8 19.1 L 126.8 19.1 Z",
      creasePath:
        "M 127.4 17.8 L 167.8 17.8 C 172.2 17.5 176.5 17.3 181.3 17.3 C 189.8 17.3 197.2 24.0 197.2 33.0 L 197.2 47.7",
      highlightPath:
        "M 127.4 17.1 L 167.8 17.1 C 172.1 16.7 176.5 15.9 181.4 15.9 C 191.0 15.9 198.4 22.9 198.4 32.9 L 198.4 47.7",
    },
    heatpipePaths: [],
    finStacks: [
      { x: 121.6, y: 5.6, w: 45.2, h: 11.1, finCount: 23, bareFins: true },
    ],
    socStyle: "ryzen_phoenix",
    ramChips: [
      { x: 212.5, y: 35.2, w: 9.8, h: 6.2 },
      { x: 212.5, y: 42.8, w: 9.8, h: 6.2 },
      { x: 212.5, y: 50.4, w: 9.8, h: 6.2 },
      { x: 212.5, y: 58.0, w: 9.8, h: 6.2 },
    ],
    batteryCells: [
      { x: 68.4, y: 26.0, w: 44.4, h: 20.0 },
      { x: 68.4, y: 47.6, w: 44.4, h: 19.6 },
      { x: 68.4, y: 71.2, w: 45.6, h: 30.8 },
      { x: 116.2, y: 71.2, w: 46.8, h: 30.8 },
    ],
    vrmChokes: [],
    pcbTag: "VALVE · STEAM DECK · X-RAY",
    pcbTagY: 109.6,
  },
};

// ============================================================================
// 1. MSI CLAW A1M (MS-1T41 · 294x117mm · Ortho 2.315 · 7.0" 16:9 · 53Wh)
// Pixel-calibrated from HKEPC & Notebookcheck orthographic cutouts & naked PCB
// ============================================================================
const A1M_LEFT_VOLUTE_PTS: readonly (readonly [number, number])[] = [
  [77.6, 18.4], [111.0, 18.4], [111.0, 48.2], [106.0, 50.2],
  [103.6, 53.8], [94.2, 55.8], [85.2, 55.8], [76.0, 52.4],
  [70.0, 45.0], [68.6, 35.6], [70.6, 27.2], [77.4, 23.6],
];
const A1M_LEFT_FOAM_PTS: readonly (readonly [number, number])[] = [
  [79.0, 20.0], [109.2, 20.0], [109.2, 47.2], [104.5, 49.2],
  [102.2, 52.4], [93.8, 54.1], [85.2, 54.1], [76.8, 50.9],
  [71.6, 44.2], [70.3, 35.6], [72.1, 28.2], [78.8, 24.6],
];
const A1M_RIGHT_VOLUTE_PTS = A1M_LEFT_VOLUTE_PTS.map(([x, y]) => [292.0 - x, y] as const);
const A1M_RIGHT_FOAM_PTS = A1M_LEFT_FOAM_PTS.map(([x, y]) => [292.0 - x, y] as const);
const A1M_BATTERY_PTS: readonly (readonly [number, number])[] = [
  [38.5, 63.8], [109.0, 63.8], [109.0, 56.2], [183.0, 56.2],
  [183.0, 63.8], [253.5, 63.8], [253.5, 94.6], [181.0, 94.6],
  [181.0, 101.0], [111.0, 101.0], [111.0, 94.6], [38.5, 94.6],
];

const MSI_CLAW_A1M_BEZEL_BTNS = {
  view: { x: 61.6, y: 29.3, w: 4.8, h: 3.2, rx: 0.9, skewDeg: -14 },
  menu: { x: 225.6, y: 29.3, w: 4.8, h: 3.2, rx: 0.9, skewDeg: 14 },
  steam: { x: 62.2, y: 40.5, w: 4.8, h: 3.2, rx: 0.9, skewDeg: -14 },
  qam: { x: 225.0, y: 40.5, w: 4.8, h: 3.2, rx: 0.9, skewDeg: 14 },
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
  supportsTfSlot: true,
  tfSlotPlacement: "top_edge",
  hidLayout: {
    ls: { cx: 34.5, cy: 28.7, r: 9.2 },
    rs: { cx: 241.8, cy: 55.4, r: 9.2 },
    trackpads: null,
    dpad: { cx: 46.0, cy: 55.1, armLen: 6.2, armThick: 4.4 },
    abxy: { cx: 256.8, cy: 28.4, spread: 7.4, btnR: 3.0 },
    shoulders: { l2X: 22, l1X: 46, r1X: 228, r2X: 248, y: -5.2 },
    systemButtons: MSI_CLAW_A1M_BEZEL_BTNS,
    backPaddles: [
      {
        id: "M1",
        label: "M1",
        maskExpr: "L4_OR_L5",
        x: 230.2,
        y: 44.2,
        w: 17.3,
        h: 14.4,
        path: "M 232.8 44.2 L 247.5 44.2 L 245.0 58.6 L 230.2 58.6 Z",
        labelX: 238.8,
        labelY: 53.6,
      },
      {
        id: "M2",
        label: "M2",
        maskExpr: "R4_OR_R5",
        x: 44.5,
        y: 44.2,
        w: 17.3,
        h: 14.4,
        path: "M 44.5 44.2 L 59.2 44.2 L 61.8 58.6 L 47.0 58.6 Z",
        labelX: 53.2,
        labelY: 53.6,
      },
    ],
  },
  fans: [
    {
      id: "fan1",
      cx: 85.2,
      cy: 35.6,
      r: 12.6,
      holeR: 11.8,
      hubR: 7.2,
      cutSide: "circle",
      balanceDotDeg: 175,
      housingPath: roundedPolyPath(A1M_LEFT_VOLUTE_PTS, 1.9),
      foamRingPath: roundedPolyPath(A1M_LEFT_FOAM_PTS, 1.6),
      foamWidth: 1.85,
      hyperFlowNeck: { x: 74.8, y: 13.8, w: 35.8, h: 4.6, slotX: 77.6, slotW: 29.8, slotFins: 0, posts: [75.8, 107.6] },
      bladeCount: 37,
      direction: "ccw",
      voluteSide: "left",
      bounds: { x: 68.5, y: 13.8, w: 42.5, h: 40.6 },
      exhaust: { x1: 73, x2: 111, spread: 7, y: 4.8 },
    },
    {
      id: "fan2",
      cx: 206.8,
      cy: 35.6,
      r: 12.6,
      holeR: 11.8,
      hubR: 7.2,
      cutSide: "circle",
      balanceDotDeg: -92,
      housingPath: roundedPolyPath(A1M_RIGHT_VOLUTE_PTS, 1.9),
      foamRingPath: roundedPolyPath(A1M_RIGHT_FOAM_PTS, 1.6),
      foamWidth: 1.85,
      hyperFlowNeck: { x: 181.4, y: 13.8, w: 35.8, h: 4.6, slotX: 184.6, slotW: 29.8, slotFins: 0, posts: [182.2, 214.0] },
      bladeCount: 37,
      direction: "cw",
      voluteSide: "right",
      bounds: { x: 181.0, y: 13.8, w: 42.5, h: 40.6 },
      exhaust: { x1: 181, x2: 219, spread: 7, y: 4.8 },
    },
  ],
  battery: {
    path: roundedPolyPath(A1M_BATTERY_PTS, 2.5),
    fillX: 38,
    fillW: 216,
    y1: 56.2,
    y2: 101.0,
    stepY: null,
    meniscusX1: 68.5,
    meniscusUpperX2: 223.5,
    meniscusLowerX2: 223.5,
    limitX1: 68.5,
    limitUpperX2: 223.5,
    limitLowerX2: 223.5,
    labelX: 146,
    labelY: 82.0,
    cloud: { cx: 146, cy: 79.5, rx: 48, ry: 17 },
  },
  ssd: {
    x: 75.5,
    y1: 31.0,
    w: 25.0,
    h: 14.2,
    labelX: 90.0,
    labelY: 63.6,
    underFan: true,
    calloutRect: { x: 69.2, y: 55.4, w: 41.6, h: 12.0 },
    cloud: { cx: 88.5, cy: 38.0, rx: 14, ry: 11 },
  },
  apu: {
    frame: { x: 125.5, y: 23.0, w: 41.0, h: 19.5 },
    cloud: { cx: 146, cy: 33.0, rx: 24, ry: 16 },
  },
  ram: {
    frame: { x: 115.2, y: 38.0, w: 50.0, h: 14.8 },
  },
  wifi: {
    frame: { x: 186.0, y: 55.4, w: 34.0, h: 7.8 },
    cloud: { cx: 203.0, cy: 59.3, rx: 14, ry: 9 },
  },
  bounds: {
    battery: { x: 70, y: 64.2, w: 152, h: 36.8 },
    fan: { x: 68.5, y: 13.8, w: 42.5, h: 40.6 },
    apu: { x: 125.5, y: 23, w: 41, h: 19.5 },
    ram: { x: 115, y: 44, w: 50.5, h: 9.5 },
    nvme: { x: 68.8, y: 55.0, w: 42.4, h: 12.8 },
    wifi: { x: 185.5, y: 55.0, w: 35.0, h: 8.6 },
  },
  powerVeins: {
    usbPort: { cx: 118.6, cy: 6.2 },
    externalToApuPath: "M118.6 6.2 Q126 16 136 23",
    externalToBatPath: "M118.6 12 Q116 36 124 56.2",
    batteryToApuPath: "M146 56.2 L146 42.5",
    reversePowerPath: "M136 23 Q126 16 118.6 6.2",
    usbcProbeRect: { x: 109, y: 2, w: 20, h: 11 },
    usbcHitRect: { x: 107, y: 0, w: 24, h: 15 },
    overviewHitRect: { x: 70, y: 56, w: 152, h: 45 },
  },
  vectorChassis: {
    theme: "obsidian_claw",
    chassisOutlinePath:
      "M 54.0 4.9 L 238.0 4.9 C 248.0 4.9 258.5 7.2 265.8 10.2 C 270.2 12.2 272.2 16.5 273.0 25.2 L 275.5 59.0 C 276.2 72.0 276.4 81.5 275.8 89.5 C 275.2 95.2 272.2 98.8 266.2 104.2 L 255.4 113.0 C 252.2 115.2 248.8 115.2 244.5 114.0 C 241.0 113.2 237.5 113.2 232.0 113.2 L 60.0 113.2 C 54.5 113.2 51.0 113.2 47.5 114.0 C 43.2 115.2 39.8 115.2 36.6 113.0 L 25.8 104.2 C 19.8 98.8 16.8 95.2 16.2 89.5 C 15.6 81.5 15.8 72.0 16.5 59.0 L 19.0 25.2 C 19.8 16.5 21.8 12.2 26.2 10.2 C 33.5 7.2 44.0 4.9 54.0 4.9 Z",
    fresnelRimPath:
      "M 54.8 6.2 L 237.2 6.2 C 247.0 6.2 257.2 8.4 264.2 11.4 C 268.4 13.3 270.4 17.4 271.2 25.6 L 273.6 59.0 C 274.3 71.8 274.5 81.0 273.9 88.8 C 273.3 94.2 270.5 97.6 264.8 102.8 L 254.5 111.2 C 251.5 113.2 248.5 113.2 244.5 112.1 L 232.0 111.5 L 60.0 111.5 L 47.5 112.1 C 43.5 113.2 40.5 113.2 37.5 111.2 L 27.2 102.8 C 21.5 97.6 18.7 94.2 18.1 88.8 C 17.5 81.0 17.7 71.8 18.4 59.0 L 20.8 25.6 C 21.6 17.4 23.6 13.3 27.8 11.4 C 34.8 8.4 45.0 6.2 54.8 6.2 Z",
    gripContourPaths: [
      "M 67.5 5.2 C 62.5 34.0 62.5 82.0 67.5 113.0",
      "M 224.5 5.2 C 229.5 34.0 229.5 82.0 224.5 113.0",
    ],
    bumperPaths: [
      "M 23.6 11.2 C 30.5 7.2 40.5 4.2 53.5 4.6 L 52.8 6.4 C 40.8 6.2 31.5 8.8 25.2 12.4 Z",
      "M 268.4 11.2 C 261.5 7.2 251.5 4.2 238.5 4.6 L 239.2 6.4 C 251.2 6.2 260.5 8.8 266.8 12.4 Z",
    ],
    triggerCapPaths: [
      "M 34.5 6.4 C 40.0 3.2 46.2 2.8 51.8 4.4 L 51.2 5.8 C 46.0 4.6 40.2 5.0 35.5 7.6 Z",
      "M 257.5 6.4 C 252.0 3.2 245.8 2.8 240.2 4.4 L 240.8 5.8 C 246.0 4.6 251.8 5.0 256.5 7.6 Z",
    ],
    topPortRects: [
      { x: 114.5, y: 5.2, w: 8.2, h: 1.9 },
    ],
    tfSlotRect: { x: 95.5, y: 5.2, w: 13.8, h: 3.0 },
    innerFramePath: "",
    bezelRect: { x: 67.9, y: 9.0, w: 156.2, h: 99.7 },
    screenRect: { x: 76.7, y: 15.4, w: 138.6, h: 84.3 },
    sticks: [
      { cx: 34.5, cy: 28.7, r: 9.2 },
      { cx: 241.8, cy: 55.4, r: 9.2 },
    ],
    stickHalo: "mystic_cyan",
    dpad: { cx: 46.0, cy: 55.1, style: "dish_cross" },
    abxy: { cx: 256.8, cy: 28.4, spread: 7.4 },
    bezelButtons: [
      MSI_CLAW_A1M_BEZEL_BTNS.view,
      MSI_CLAW_A1M_BEZEL_BTNS.menu,
      MSI_CLAW_A1M_BEZEL_BTNS.steam,
      MSI_CLAW_A1M_BEZEL_BTNS.qam,
    ],
    speakerGrilles: [
      { cx: 52.0, cy: 104.8, angleDeg: -24, slots: 5 },
      { cx: 240.0, cy: 104.8, angleDeg: 24, slots: 5 },
    ],
    heatpipePaths: [
      "M 108 14.2 C 116 15.0 123 27.0 134 28.0 L 158 28.0 C 169 27.0 176 15.0 184 14.2",
      "M 110 17.5 C 118 23.5 124 38.0 135 38.8 L 157 38.8 C 168 38.0 174 23.5 182 17.5",
    ],
    finStacks: [
      { x: 72.5, y: 9.0, w: 38.5, h: 4.6 },
      { x: 181.0, y: 9.0, w: 38.5, h: 4.6 },
    ],
    socStyle: "meteor_lake_tiles",
    ramChips: [
      { x: 127.0, y: 44.6, w: 11.6, h: 8.0 },
      { x: 140.2, y: 44.6, w: 11.6, h: 8.0 },
      { x: 153.4, y: 44.6, w: 11.6, h: 8.0 },
      { x: 115.2, y: 38.0, w: 8.6, h: 11.5 },
    ],
    batteryCells: [
      { x: 41.5, y: 66.4, w: 65.5, h: 25.6 },
      { x: 111.8, y: 59.0, w: 68.4, h: 39.2 },
      { x: 185.0, y: 66.4, w: 65.5, h: 25.6 },
    ],
    vrmChokes: [],
    pcbTag: "MS-1T41 · HYPERFLOW · 53Wh",
    pcbTagY: 106.5,
  },
};

// ============================================================================
// 2. MSI CLAW 8 AI+ (A2VM / MS-1T52 · 299x126mm · Ortho 2.253 · 8.0" 16:10 · 80Wh)
// ============================================================================
const CLAW8_LEFT_VOLUTE_PTS: readonly (readonly [number, number])[] = [
  [71.6, 20.8], [108.2, 20.8], [108.2, 50.6], [103.0, 53.5],
  [93.5, 56.2], [83.8, 56.2], [74.0, 53.2], [68.2, 46.5],
  [66.8, 38.4], [68.6, 29.2], [71.4, 24.8],
];
const CLAW8_LEFT_FOAM_PTS: readonly (readonly [number, number])[] = [
  [73.0, 22.4], [106.5, 22.4], [106.5, 49.6], [101.8, 52.1],
  [93.0, 54.5], [83.8, 54.5], [75.0, 51.7], [69.8, 45.6],
  [68.5, 38.4], [70.2, 29.8], [72.8, 25.6],
];
const CLAW8_RIGHT_VOLUTE_PTS = CLAW8_LEFT_VOLUTE_PTS.map(([x, y]) => [292.0 - x, y] as const);
const CLAW8_RIGHT_FOAM_PTS = CLAW8_LEFT_FOAM_PTS.map(([x, y]) => [292.0 - x, y] as const);
const CLAW8_BATTERY_PTS: readonly (readonly [number, number])[] = [
  [35.0, 58.8], [106.0, 58.8], [106.0, 52.4], [186.0, 52.4],
  [186.0, 58.8], [257.0, 58.8], [257.0, 95.6], [184.0, 95.6],
  [184.0, 102.6], [108.0, 102.6], [108.0, 95.6], [35.0, 95.6],
];

const MSI_CLAW_8_BEZEL_BTNS = {
  view: { x: 59.8, y: 19.2, w: 3.8, h: 6.2, rx: 1.0 },
  menu: { x: 228.4, y: 19.2, w: 3.8, h: 6.2, rx: 1.0 },
  steam: { x: 59.8, y: 31.5, w: 3.8, h: 6.2, rx: 1.0 },
  qam: { x: 228.4, y: 31.5, w: 3.8, h: 6.2, rx: 1.0 },
} as const;

const MSI_CLAW_8_PROFILE: DeviceVisualProfile = {
  kind: "msi_claw_a1m",
  variant: "msi_claw_8",
  displayName: "MSI Claw 8 AI+",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "vector_xray",
  supportsHidOverlay: true,
  supportsTfSlot: true,
  tfSlotPlacement: "top_edge",
  hidLayout: {
    ls: { cx: 36.4, cy: 27.3, r: 9.2 },
    rs: { cx: 244.6, cy: 54.0, r: 9.2 },
    trackpads: null,
    dpad: { cx: 49.1, cy: 52.8, armLen: 6.2, armThick: 4.4 },
    abxy: { cx: 254.0, cy: 28.2, spread: 7.4, btnR: 3.0 },
    shoulders: { l2X: 25, l1X: 48, r1X: 226, r2X: 245, y: -5.2 },
    systemButtons: MSI_CLAW_8_BEZEL_BTNS,
    backPaddles: [
      {
        id: "M1",
        label: "M1",
        maskExpr: "L4_OR_L5",
        x: 235.2,
        y: 42.2,
        w: 15.3,
        h: 17.6,
        path: "M 235.5 42.2 L 250.5 42.2 L 250.5 59.8 L 235.2 59.8 Z",
        labelX: 242.9,
        labelY: 53.2,
      },
      {
        id: "M2",
        label: "M2",
        maskExpr: "R4_OR_R5",
        x: 41.5,
        y: 42.2,
        w: 15.3,
        h: 17.6,
        path: "M 41.5 42.2 L 56.8 42.2 L 56.8 59.8 L 41.5 59.8 Z",
        labelX: 49.1,
        labelY: 53.2,
      },
    ],
  },
  fans: [
    {
      id: "fan1",
      cx: 83.8,
      cy: 38.4,
      r: 13.2,
      holeR: 12.4,
      hubR: 7.4,
      cutSide: "circle",
      balanceDotDeg: 58,
      housingPath: roundedPolyPath(CLAW8_LEFT_VOLUTE_PTS, 2.3),
      foamRingPath: roundedPolyPath(CLAW8_LEFT_FOAM_PTS, 2.0),
      foamWidth: 2.05,
      hyperFlowNeck: { x: 68.4, y: 14.0, w: 39.6, h: 6.8, slotX: 73.6, slotW: 26.2, slotFins: 11, posts: [71.2, 100.0] },
      bladeCount: 37,
      direction: "ccw",
      voluteSide: "left",
      bounds: { x: 66.8, y: 14.0, w: 41.4, h: 42.2 },
      exhaust: { x1: 67, x2: 108, spread: 7, y: 4.8 },
    },
    {
      id: "fan2",
      cx: 208.2,
      cy: 38.4,
      r: 13.2,
      holeR: 12.4,
      hubR: 7.4,
      cutSide: "circle",
      balanceDotDeg: 175,
      housingPath: roundedPolyPath(CLAW8_RIGHT_VOLUTE_PTS, 2.3),
      foamRingPath: roundedPolyPath(CLAW8_RIGHT_FOAM_PTS, 2.0),
      foamWidth: 2.05,
      hyperFlowNeck: { x: 184.0, y: 14.0, w: 39.6, h: 6.8, slotX: 192.2, slotW: 26.2, slotFins: 11, posts: [189.8, 218.6] },
      bladeCount: 37,
      direction: "cw",
      voluteSide: "right",
      bounds: { x: 183.8, y: 14.0, w: 41.4, h: 42.2 },
      exhaust: { x1: 184, x2: 225, spread: 7, y: 4.8 },
    },
  ],
  battery: {
    path: roundedPolyPath(CLAW8_BATTERY_PTS, 2.6),
    fillX: 35,
    fillW: 222,
    y1: 52.4,
    y2: 102.6,
    stepY: null,
    meniscusX1: 66.5,
    meniscusUpperX2: 225.5,
    meniscusLowerX2: 225.5,
    limitX1: 66.5,
    limitUpperX2: 225.5,
    limitLowerX2: 225.5,
    labelX: 146,
    labelY: 81.5,
    cloud: { cx: 146, cy: 78.5, rx: 50, ry: 18.5 },
  },
  ssd: {
    x: 110.4,
    y1: 25.5,
    w: 18.4,
    h: 24.8,
    labelX: 119.6,
    labelY: 40.4,
    cloud: { cx: 119.6, cy: 38.0, rx: 12, ry: 13 },
  },
  apu: {
    frame: { x: 134.8, y: 25.0, w: 23.5, h: 23.8 },
    cloud: { cx: 146, cy: 36.9, rx: 22, ry: 17 },
  },
  ram: {
    frame: { x: 148.5, y: 26.8, w: 8.8, h: 20.2 },
  },
  wifi: {
    frame: { x: 161.5, y: 26.0, w: 19.5, h: 22.8 },
    cloud: { cx: 171.2, cy: 37.4, rx: 12, ry: 12 },
  },
  bounds: {
    battery: { x: 68, y: 52.5, w: 156, h: 50 },
    fan: { x: 66.8, y: 14.0, w: 41.4, h: 42.2 },
    nvme: { x: 109.8, y: 25.0, w: 19.6, h: 25.8 },
    apu: { x: 134.5, y: 25, w: 14, h: 24 },
    ram: { x: 148.5, y: 26, w: 10, h: 22 },
    wifi: { x: 161.0, y: 25.5, w: 20.5, h: 23.8 },
  },
  powerVeins: {
    usbPort: { cx: 126.0, cy: 6.2 },
    externalToApuPath: "M126 6.2 Q134 16 142 25",
    externalToBatPath: "M126 12 Q128 34 134 52.4",
    batteryToApuPath: "M146 52.4 L146 48.8",
    reversePowerPath: "M142 25 Q134 16 126 6.2",
    usbcProbeRect: { x: 115, y: 2, w: 22, h: 11 },
    usbcHitRect: { x: 113, y: 0, w: 26, h: 15 },
    overviewHitRect: { x: 68, y: 52.5, w: 156, h: 50 },
  },
  vectorChassis: {
    theme: "sandstorm_claw8",
    chassisOutlinePath:
      "M 58.0 5.1 L 234.0 5.1 C 246.5 5.1 256.8 6.4 263.5 10.6 C 267.8 13.6 269.4 19.5 270.2 33.0 L 272.4 72.0 C 273.0 84.5 272.8 94.5 270.5 102.2 C 267.4 110.4 259.5 114.9 248.5 114.9 C 243.5 114.9 239.5 114.0 234.0 114.0 L 58.0 114.0 C 52.5 114.0 48.5 114.9 43.5 114.9 C 32.5 114.9 24.6 110.4 21.5 102.2 C 19.2 94.5 19.0 84.5 19.6 72.0 L 21.8 33.0 C 22.6 19.5 24.2 13.6 28.5 10.6 C 35.2 6.4 45.5 5.1 58.0 5.1 Z",
    fresnelRimPath:
      "M 58.5 6.4 L 233.5 6.4 C 245.8 6.4 255.6 7.7 262.0 11.7 C 266.0 14.5 267.6 20.2 268.4 33.2 L 270.6 72.0 C 271.2 84.0 271.0 93.8 268.8 101.2 C 266.0 108.8 258.6 113.2 248.5 113.2 L 234.0 112.4 L 58.0 112.4 L 43.5 113.2 C 33.4 113.2 26.0 108.8 23.2 101.2 C 21.0 93.8 20.8 84.0 21.4 72.0 L 23.6 33.2 C 24.4 20.2 26.0 14.5 30.0 11.7 C 36.4 7.7 46.2 6.4 58.5 6.4 Z",
    leftGripPlatePath:
      "M 65.8 5.4 L 58.0 5.2 C 45.5 5.2 35.2 6.5 28.5 10.6 C 24.2 13.6 22.6 19.5 21.8 33.0 L 19.6 72.0 C 19.1 83.5 19.3 93.0 21.4 100.8 L 65.8 112.5 Z",
    rightGripPlatePath:
      "M 226.2 5.4 L 234.0 5.2 C 246.5 5.2 256.8 6.5 263.5 10.6 C 267.8 13.6 269.4 19.5 270.2 33.0 L 272.4 72.0 C 272.9 83.5 272.7 93.0 270.6 100.8 L 226.2 112.5 Z",
    gripContourPaths: [],
    bumperPaths: [
      "M 27.5 10.2 C 34.0 5.4 44.5 3.2 58.5 3.8 L 57.8 5.6 C 44.8 5.2 35.0 7.2 29.0 11.4 Z",
      "M 264.5 10.2 C 258.0 5.4 247.5 3.2 233.5 3.8 L 234.2 5.6 C 247.2 5.2 257.0 7.2 263.0 11.4 Z",
    ],
    triggerCapPaths: [
      "M 38.0 5.4 C 44.0 2.6 50.8 2.4 56.8 3.8 L 56.2 5.2 C 50.5 4.0 44.2 4.2 39.0 6.6 Z",
      "M 254.0 5.4 C 248.0 2.6 241.2 2.4 235.2 3.8 L 235.8 5.2 C 241.5 4.0 247.8 4.2 253.0 6.6 Z",
    ],
    topPortRects: [
      { x: 116.5, y: 5.3, w: 7.8, h: 1.9 },
      { x: 127.5, y: 5.3, w: 7.8, h: 1.9 },
    ],
    tfSlotRect: { x: 98.5, y: 5.3, w: 13.8, h: 2.9 },
    innerFramePath: "",
    bezelRect: { x: 65.9, y: 7.5, w: 160.2, h: 102.6 },
    screenRect: { x: 71.4, y: 12.7, w: 149.2, h: 89.9 },
    sticks: [
      { cx: 36.4, cy: 27.3, r: 9.2 },
      { cx: 244.6, cy: 54.0, r: 9.2 },
    ],
    stickHalo: "mystic_cyan",
    dpad: { cx: 49.1, cy: 52.8, style: "dish_cross" },
    abxy: { cx: 254.0, cy: 28.2, spread: 7.4 },
    bezelButtons: [
      MSI_CLAW_8_BEZEL_BTNS.view,
      MSI_CLAW_8_BEZEL_BTNS.menu,
      MSI_CLAW_8_BEZEL_BTNS.steam,
      MSI_CLAW_8_BEZEL_BTNS.qam,
    ],
    speakerGrilles: [
      { cx: 48.0, cy: 106.8, angleDeg: -24, slots: 6 },
      { cx: 244.0, cy: 106.8, angleDeg: 24, slots: 6 },
    ],
    heatpipePaths: [
      "M 106 13.4 L 130 13.4 C 139.5 13.4 143.2 18.2 143.2 27.0 L 143.2 48.0",
      "M 186 13.4 L 164 13.4 C 154.5 13.4 150.8 18.2 150.8 27.0 L 150.8 48.0",
    ],
    finStacks: [
      { x: 67.0, y: 8.8, w: 41.2, h: 5.0 },
      { x: 183.8, y: 8.8, w: 41.2, h: 5.0 },
    ],
    socStyle: "lunar_lake_mop",
    ramChips: [],
    batteryCells: [
      { x: 38.0, y: 61.5, w: 65.8, h: 31.4 },
      { x: 108.6, y: 55.2, w: 74.8, h: 44.6 },
      { x: 188.2, y: 61.5, w: 65.8, h: 31.4 },
    ],
    vrmChokes: [],
    pcbTag: "MS-1T52 · HYPERFLOW · 80Wh",
    pcbTagY: 108.2,
  },
};

// ============================================================================
// 3. ASUS ROG ALLY RC71L (280x111mm · Ortho 2.403 · 7.0" 16:9 · 40Wh)
// ============================================================================
const ALLY_BATTERY_PTS: readonly (readonly [number, number])[] = [
  [36.5, 58.2], [113.5, 58.2], [113.5, 68.8], [178.5, 68.8],
  [178.5, 58.2], [255.5, 58.2], [255.5, 96.8], [36.5, 96.8],
];

const ROG_ALLY_BEZEL_BTNS = {
  view: { x: 56.4, y: 20.8, w: 4.8, h: 3.2, rx: 0.7, skewDeg: -20 },
  menu: { x: 230.8, y: 20.8, w: 4.8, h: 3.2, rx: 0.7, skewDeg: 20 },
  steam: { x: 56.4, y: 33.5, w: 4.8, h: 3.2, rx: 0.7, skewDeg: -20 },
  qam: { x: 230.8, y: 33.5, w: 4.8, h: 3.2, rx: 0.7, skewDeg: 20 },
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
  supportsTfSlot: true,
  tfSlotPlacement: "top_edge",
  hidLayout: {
    ls: { cx: 32.8, cy: 31.8, r: 8.8 },
    rs: { cx: 244.5, cy: 59.5, r: 8.8 },
    trackpads: null,
    dpad: { cx: 49.2, cy: 52.8, armLen: 6.2, armThick: 4.3 },
    abxy: { cx: 255.8, cy: 32.0, spread: 7.4, btnR: 3.0 },
    shoulders: { l2X: 20, l1X: 44, r1X: 230, r2X: 250, y: -5.2 },
    systemButtons: ROG_ALLY_BEZEL_BTNS,
    backPaddles: [
      {
        id: "M1",
        label: "M1",
        maskExpr: "L4_OR_L5",
        x: 237.5,
        y: 39.5,
        w: 21.5,
        h: 25.7,
        path: "M 259.0 39.5 L 244.0 43.0 L 237.5 58.0 L 247.0 65.2 L 259.0 53.5 Z",
        labelX: 249.0,
        labelY: 53.0,
      },
      {
        id: "M2",
        label: "M2",
        maskExpr: "R4_OR_R5",
        x: 33.0,
        y: 39.5,
        w: 21.5,
        h: 25.7,
        path: "M 33.0 39.5 L 48.0 43.0 L 54.5 58.0 L 45.0 65.2 L 33.0 53.5 Z",
        labelX: 43.0,
        labelY: 53.0,
      },
    ],
  },
  fans: [
    {
      id: "fan1",
      cx: 84.5,
      cy: 36.2,
      r: 12.2,
      holeR: 11.2,
      hubR: 6.8,
      sweepSign: 1,
      cutSide: "right_top",
      housingPath: "M 73.5 14.5 L 110.2 14.5 L 110.2 51.5 C 103.6 55.0 93.4 55.6 84.5 54.4 C 73.8 52.8 68.5 45.4 68.5 36.2 C 68.5 27.4 70.4 20.0 73.5 14.5 Z",
      bladeCount: 35,
      direction: "ccw",
      voluteSide: "left",
      bounds: { x: 68.5, y: 14.5, w: 41.7, h: 40.5 },
      exhaust: { x1: 73.5, x2: 110.2, spread: 6, y: 5.2 },
    },
    {
      id: "fan2",
      cx: 207.5,
      cy: 36.2,
      r: 12.2,
      holeR: 11.2,
      hubR: 6.8,
      sweepSign: -1,
      cutSide: "left_top",
      housingPath: "M 181.8 14.5 L 218.5 14.5 C 221.6 20.0 223.5 27.4 223.5 36.2 C 223.5 45.4 218.2 52.8 207.5 54.4 C 198.6 55.6 188.4 55.0 181.8 51.5 Z",
      bladeCount: 35,
      direction: "cw",
      voluteSide: "right",
      bounds: { x: 181.8, y: 14.5, w: 41.7, h: 40.5 },
      exhaust: { x1: 181.8, x2: 218.5, spread: 6, y: 5.2 },
    },
  ],
  battery: {
    path: roundedPolyPath(ALLY_BATTERY_PTS, 2.6),
    fillX: 36,
    fillW: 220,
    y1: 58.2,
    y2: 96.8,
    stepY: null,
    meniscusX1: 64.5,
    meniscusUpperX2: 227.5,
    meniscusLowerX2: 227.5,
    limitX1: 64.5,
    limitUpperX2: 227.5,
    limitLowerX2: 227.5,
    labelX: 146,
    labelY: 85.0,
    cloud: { cx: 146, cy: 82.0, rx: 48, ry: 15.5 },
  },
  ssd: {
    x: 161.2,
    y1: 25.2,
    w: 18.2,
    h: 25.5,
    labelX: 170.3,
    labelY: 40.4,
    cloud: { cx: 170.3, cy: 38.0, rx: 12, ry: 13 },
  },
  apu: {
    frame: { x: 133.8, y: 25.2, w: 24.4, h: 19.2 },
    cloud: { cx: 146, cy: 34.8, rx: 22, ry: 16 },
  },
  ram: {
    frame: { x: 118.5, y: 54.6, w: 55.0, h: 9.4 },
  },
  wifi: {
    frame: { x: 113.5, y: 25.2, w: 16.5, h: 25.5 },
    cloud: { cx: 121.8, cy: 38.0, rx: 12, ry: 13 },
  },
  bounds: {
    battery: { x: 66, y: 58.2, w: 160, h: 38.6 },
    fan: { x: 68.5, y: 14.5, w: 41.7, h: 40.5 },
    apu: { x: 133.5, y: 25.0, w: 25.0, h: 19.6 },
    ram: { x: 118.0, y: 54.2, w: 56.0, h: 10.2 },
    nvme: { x: 160.6, y: 24.8, w: 19.4, h: 26.3 },
    wifi: { x: 113.0, y: 25.0, w: 17.5, h: 26.0 },
  },
  powerVeins: {
    usbPort: { cx: 137.8, cy: 6.8 },
    externalToApuPath: "M137.8 6.8 Q142 16 146 25.2",
    externalToBatPath: "M137.8 12 Q122 36 116 68.8",
    batteryToApuPath: "M146 68.8 L146 44.4",
    reversePowerPath: "M146 25.2 Q142 16 137.8 6.8",
    usbcProbeRect: { x: 126, y: 2.5, w: 23, h: 11 },
    usbcHitRect: { x: 124, y: 0, w: 27, h: 15 },
    overviewHitRect: { x: 66, y: 58.2, w: 160, h: 38.6 },
  },
  vectorChassis: {
    theme: "mecha_rog",
    chassisOutlinePath:
      "M 48.0 5.8 L 244.0 5.8 L 265.5 9.2 L 276.8 23.5 L 279.5 76.0 L 276.5 97.5 L 269.5 111.2 L 250.5 113.2 L 235.5 111.2 L 56.5 111.2 L 41.5 113.2 L 22.5 111.2 L 15.5 97.5 L 12.5 76.0 L 15.2 23.5 L 26.5 9.2 Z",
    fresnelRimPath:
      "M 48.6 7.2 L 243.4 7.2 L 264.2 10.5 L 275.2 24.2 L 277.8 75.8 L 274.9 96.8 L 268.3 109.6 L 250.5 111.5 L 235.5 109.6 L 56.5 109.6 L 41.5 111.5 L 23.7 109.6 L 17.1 96.8 L 14.2 75.8 L 16.8 24.2 L 27.8 10.5 Z",
    gripContourPaths: [
      "M 56.5 5.8 L 53.5 30.0 L 53.5 85.0 L 56.5 111.0",
      "M 235.5 5.8 L 238.5 30.0 L 238.5 85.0 L 235.5 111.0",
    ],
    bumperPaths: [
      "M 23.5 9.6 L 33.5 4.2 L 52.0 3.8 L 49.5 6.0 L 26.8 10.2 Z",
      "M 268.5 9.6 L 258.5 4.2 L 240.0 3.8 L 242.5 6.0 L 265.2 10.2 Z",
    ],
    triggerCapPaths: [],
    topPortRects: [
      { x: 127.5, y: 5.8, w: 20.5, h: 2.0 },
    ],
    tfSlotRect: { x: 111.5, y: 5.8, w: 13.5, h: 3.4 },
    innerFramePath: "",
    bezelRect: { x: 63.8, y: 9.0, w: 164.4, h: 99.5 },
    screenRect: { x: 73.5, y: 18.2, w: 145.0, h: 81.6 },
    sticks: [
      { cx: 32.8, cy: 31.8, r: 8.8 },
      { cx: 244.5, cy: 59.5, r: 8.8 },
    ],
    stickHalo: "rog_aura",
    dpad: { cx: 49.2, cy: 52.8, style: "faceted_disk" },
    abxy: { cx: 255.8, cy: 32.0, spread: 7.4 },
    bezelButtons: [
      ROG_ALLY_BEZEL_BTNS.view,
      ROG_ALLY_BEZEL_BTNS.menu,
      ROG_ALLY_BEZEL_BTNS.steam,
      ROG_ALLY_BEZEL_BTNS.qam,
    ],
    speakerGrilles: [],
    verticalSlashSpeakers: [
      { x: 49.5, y1: 77.0, y2: 98.0, dir: 1 },
      { x: 242.5, y1: 77.0, y2: 98.0, dir: -1 },
    ],
    // RC71L authentic SINGLE flattened heatpipe (subdued behind Ryzen Z1E)
    heatpipePaths: [
      "M 104 14.4 C 115 15.2 123 32.0 134 33.4 L 158 33.4 C 169 32.0 177 15.2 188 14.4",
    ],
    finStacks: [
      { x: 73.0, y: 9.5, w: 37.0, h: 4.4 },
      { x: 182.0, y: 9.5, w: 37.0, h: 4.4 },
    ],
    socStyle: "ryzen_phoenix",
    ramChips: [
      { x: 118.5, y: 54.6, w: 11.8, h: 9.4 },
      { x: 132.9, y: 54.6, w: 11.8, h: 9.4 },
      { x: 147.3, y: 54.6, w: 11.8, h: 9.4 },
      { x: 161.7, y: 54.6, w: 11.8, h: 9.4 },
    ],
    batteryCells: [
      { x: 39.5, y: 61.0, w: 71.2, h: 33.0 },
      { x: 113.5, y: 71.4, w: 65.0, h: 22.6 },
      { x: 181.3, y: 61.0, w: 71.2, h: 33.0 },
    ],
    vrmChokes: [],
    pcbTag: "RC71L · ZERO GRAVITY · 40Wh",
    pcbTagY: 105.0,
  },
};

// 3b. ASUS ROG XBOX ALLY X RC73XA / RC73YA (290.8x121.5mm · Ortho 0.955 · 7.0" 16:9 · 80Wh/60Wh)
// Verified against G1~G5 empirical evidence:
// - G1: Stealth carbon-black sculpted Xbox controller grips (protruding lower horns + stepped-up center chin)
// - G2: Asymmetric sticks + dedicated round Xbox Nexus Guide button + 2x2 vertical bezel pills + compact M1/M2 shields
// - G3: Top-left dual USB-C (USB4 + USB 3.2 Gen 2) + top-right UHS-II microSD slot + HD LRA + BMI323 IMU
// - G4: Teardown-verified full-width bottom 80Wh rectangular battery, central Ryzen AI Z2 Extreme, single thick U-heatpipe,
//       dual Zero Gravity radial blowers, and horizontal full-length M.2 2280 SSD between APU and battery
// ============================================================================
const ROG_XBOX_ALLY_BATTERY_PTS: readonly (readonly [number, number])[] = [
  [58.0, 63.6], [234.0, 63.6], [234.0, 91.2], [58.0, 91.2],
];

const ROG_XBOX_ALLY_BEZEL_BTNS = {
  view: { x: 56.4, y: 21.8, w: 4.5, h: 3.0, rx: 0.85 },
  menu: { x: 231.1, y: 21.8, w: 4.5, h: 3.0, rx: 0.85 },
  steam: { x: 44.55, y: 22.55, w: 5.7, h: 5.7, rx: 2.85 },
  qam: { x: 231.1, y: 29.8, w: 4.5, h: 3.0, rx: 0.85 },
} as const;

const ROG_XBOX_ALLY_CC_PILL: BezelButtonSpec = {
  x: 56.4,
  y: 29.8,
  w: 4.5,
  h: 3.0,
  rx: 0.85,
};

const ROG_XBOX_ALLY_X_PROFILE: DeviceVisualProfile = {
  kind: "generic_handheld",
  variant: "rog_xbox_ally_x",
  displayName: "ROG Xbox Ally X RC73XA",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "vector_xray",
  supportsHidOverlay: true,
  supportsTfSlot: true,
  tfSlotPlacement: "top_edge",
  hidLayout: {
    ls: { cx: 31.8, cy: 33.4, r: 8.6 },
    rs: { cx: 243.6, cy: 57.6, r: 8.6 },
    trackpads: null,
    dpad: { cx: 46.4, cy: 55.4, armLen: 6.1, armThick: 4.2 },
    abxy: { cx: 257.0, cy: 32.8, spread: 7.3, btnR: 3.0 },
    shoulders: { l2X: 19, l1X: 43, r1X: 231, r2X: 251, y: -5.2 },
    systemButtons: ROG_XBOX_ALLY_BEZEL_BTNS,
    backPaddles: [
      {
        id: "M1",
        label: "M1",
        maskExpr: "L4_OR_L5",
        x: 236.5,
        y: 41.5,
        w: 14.5,
        h: 13.5,
        path: "M 240.5 41.8 C 245.8 41.5 250.2 44.6 250.5 49.2 C 250.8 53.0 247.4 55.0 243.4 54.6 C 239.2 54.1 236.5 50.8 236.8 46.4 C 237.0 43.4 238.4 42.0 240.5 41.8 Z",
        labelX: 243.8,
        labelY: 50.0,
      },
      {
        id: "M2",
        label: "M2",
        maskExpr: "R4_OR_R5",
        x: 41.0,
        y: 41.5,
        w: 14.5,
        h: 13.5,
        path: "M 51.5 41.8 C 46.2 41.5 41.8 44.6 41.5 49.2 C 41.2 53.0 44.6 55.0 48.6 54.6 C 52.8 54.1 55.5 50.8 55.2 46.4 C 55.0 43.4 53.6 42.0 51.5 41.8 Z",
        labelX: 48.2,
        labelY: 50.0,
      },
    ],
  },
  fans: [
    {
      id: "fan1",
      cx: 85.0,
      cy: 31.2,
      r: 11.6,
      holeR: 10.6,
      hubR: 6.4,
      sweepSign: 1,
      cutSide: "right_top",
      housingPath: "M 72.8 14.2 L 108.2 14.2 L 108.2 44.6 C 102.2 47.6 93.2 48.2 85.0 47.2 C 74.8 45.8 69.4 39.2 69.4 31.2 C 69.4 23.4 70.8 18.2 72.8 14.2 Z",
      bladeCount: 37,
      direction: "ccw",
      voluteSide: "left",
      bounds: { x: 69.0, y: 14.0, w: 39.5, h: 33.8 },
      exhaust: { x1: 72.8, x2: 108.2, spread: 6, y: 5.0 },
    },
    {
      id: "fan2",
      cx: 207.0,
      cy: 31.2,
      r: 11.6,
      holeR: 10.6,
      hubR: 6.4,
      sweepSign: -1,
      cutSide: "left_top",
      housingPath: "M 183.8 14.2 L 219.2 14.2 C 221.2 18.2 222.6 23.4 222.6 31.2 C 222.6 39.2 217.2 45.8 207.0 47.2 C 198.8 48.2 189.8 47.6 183.8 44.6 Z",
      bladeCount: 37,
      direction: "cw",
      voluteSide: "right",
      bounds: { x: 183.5, y: 14.0, w: 39.5, h: 33.8 },
      exhaust: { x1: 183.8, x2: 219.2, spread: 6, y: 5.0 },
    },
  ],
  battery: {
    path: roundedPolyPath(ROG_XBOX_ALLY_BATTERY_PTS, 2.4),
    fillX: 57.5,
    fillW: 177,
    y1: 63.6,
    y2: 91.2,
    stepY: null,
    meniscusX1: 64.5,
    meniscusUpperX2: 227.5,
    meniscusLowerX2: 227.5,
    limitX1: 64.5,
    limitUpperX2: 227.5,
    limitLowerX2: 227.5,
    labelX: 146,
    labelY: 81.2,
    cloud: { cx: 146, cy: 77.5, rx: 52, ry: 13.5 },
  },
  ssd: {
    x: 112.0,
    y1: 48.6,
    w: 52.0,
    h: 12.6,
    labelX: 138.0,
    labelY: 57.3,
    cloud: { cx: 138.0, cy: 54.9, rx: 22, ry: 8.5 },
  },
  apu: {
    frame: { x: 133.5, y: 21.4, w: 25.0, h: 18.8 },
    cloud: { cx: 146, cy: 30.8, rx: 22, ry: 15 },
  },
  ram: {
    frame: { x: 161.5, y: 22.0, w: 18.5, h: 17.6 },
  },
  wifi: {
    frame: { x: 166.8, y: 48.6, w: 15.4, h: 12.6 },
    cloud: { cx: 174.5, cy: 54.9, rx: 10.5, ry: 8.5 },
  },
  bounds: {
    battery: { x: 64.5, y: 63.6, w: 163.0, h: 27.6 },
    fan: { x: 69.0, y: 14.0, w: 39.5, h: 33.8 },
    apu: { x: 133.5, y: 21.4, w: 25.0, h: 18.8 },
    ram: { x: 161.5, y: 22.0, w: 18.5, h: 17.6 },
    nvme: { x: 112.0, y: 48.6, w: 52.0, h: 12.6 },
    wifi: { x: 166.8, y: 48.6, w: 15.4, h: 12.6 },
  },
  powerVeins: {
    usbPort: { cx: 79.6, cy: 6.2 },
    externalToApuPath: "M 79.6 6.2 C 96 14, 118 20, 133.5 26.5",
    externalToBatPath: "M 79.6 10.5 C 94 34, 102 50, 108 63.6",
    batteryToApuPath: "M 146 63.6 L 146 40.2",
    reversePowerPath: "M 133.5 26.5 C 118 20, 96 14, 79.6 6.2",
    usbcProbeRect: { x: 70.5, y: 2.2, w: 26.2, h: 10.6 },
    usbcHitRect: { x: 69.0, y: 0, w: 29.0, h: 14.5 },
    overviewHitRect: { x: 64.5, y: 63.6, w: 163.0, h: 27.6 },
  },
  vectorChassis: {
    theme: "obsidian_rog_xbox",
    chassisOutlinePath:
      "M 52.0 5.4 L 240.0 5.4 C 254.0 5.4 265.2 9.2 272.4 17.8 C 279.2 26.0 283.6 43.0 284.4 64.5 C 285.1 84.2 282.6 102.2 276.8 110.8 C 273.5 115.5 267.2 116.2 261.4 114.2 C 254.8 111.8 249.6 104.2 245.4 98.6 C 242.8 96.2 239.8 95.8 235.5 95.8 L 56.5 95.8 C 52.2 95.8 49.2 96.2 46.6 98.6 C 42.4 104.2 37.2 111.8 30.6 114.2 C 24.8 116.2 18.5 115.5 15.2 110.8 C 9.4 102.2 6.9 84.2 7.6 64.5 C 8.4 43.0 12.8 26.0 19.6 17.8 C 26.8 9.2 38.0 5.4 52.0 5.4 Z",
    fresnelRimPath:
      "M 52.4 6.8 L 239.6 6.8 C 253.0 6.8 263.8 10.4 270.8 18.6 C 277.3 26.5 281.6 43.2 282.4 64.4 C 283.0 83.4 280.7 100.8 275.2 109.2 C 272.3 113.5 266.8 114.2 261.8 112.4 C 255.6 110.1 250.6 102.6 246.2 97.2 C 243.4 94.7 240.0 94.4 235.4 94.4 L 56.6 94.4 C 52.0 94.4 48.6 94.7 45.8 97.2 C 41.4 102.6 36.4 110.1 30.2 112.4 C 25.2 114.2 19.7 113.5 16.8 109.2 C 11.3 100.8 9.0 83.4 9.6 64.4 C 10.4 43.2 14.7 26.5 21.2 18.6 C 28.2 10.4 39.0 6.8 52.4 6.8 Z",
    leftGripPlatePath:
      "M 56.0 6.0 L 52.0 6.0 C 38.4 6.0 27.4 9.6 20.2 18.2 C 13.4 26.4 9.0 43.2 8.2 64.5 C 7.5 84.0 10.0 101.8 15.6 110.2 C 18.8 114.8 24.8 115.5 30.4 113.6 C 36.8 111.3 41.8 103.8 46.2 98.2 C 48.8 95.8 51.8 95.4 56.0 95.4 Z",
    rightGripPlatePath:
      "M 236.0 6.0 L 240.0 6.0 C 253.6 6.0 264.6 9.6 271.8 18.2 C 278.6 26.4 283.0 43.2 283.8 64.5 C 284.5 84.0 282.0 101.8 276.4 110.2 C 273.2 114.8 267.2 115.5 261.6 113.6 C 255.2 111.3 250.2 103.8 245.8 98.2 C 243.2 95.8 240.2 95.4 236.0 95.4 Z",
    gripContourPaths: [
      "M 46.0 12.0 C 38.5 32.0 37.5 72.0 42.5 101.5",
      "M 246.0 12.0 C 253.5 32.0 254.5 72.0 249.5 101.5",
      "M 18.5 72.0 C 17.5 88.5 20.0 103.0 25.8 111.5",
      "M 273.5 72.0 C 274.5 88.5 272.0 103.0 266.2 111.5",
    ],
    bumperPaths: [
      "M 19.8 15.2 C 25.0 7.8 36.2 4.0 52.8 3.6 L 51.2 6.0 C 36.8 6.4 27.0 9.8 22.0 16.4 Z",
      "M 272.2 15.2 C 267.0 7.8 255.8 4.0 239.2 3.6 L 240.8 6.0 C 255.2 6.4 265.0 9.8 270.0 16.4 Z",
    ],
    triggerCapPaths: [
      "M 24.0 11.4 C 29.5 4.5 38.5 2.0 49.5 2.6 L 48.2 4.6 Z",
      "M 268.0 11.4 C 262.5 4.5 253.5 2.0 242.5 2.6 L 243.8 4.6 Z",
    ],
    topPortRects: [
      { x: 73.5, y: 5.4, w: 8.2, h: 2.0 },
      { x: 85.5, y: 5.4, w: 8.2, h: 2.0 },
    ],
    tfSlotRect: { x: 196.0, y: 5.4, w: 13.8, h: 3.0 },
    innerFramePath: "",
    bezelRect: { x: 64.2, y: 8.6, w: 163.6, h: 85.6 },
    screenRect: { x: 73.5, y: 15.6, w: 145.0, h: 72.5 },
    sticks: [
      { cx: 31.8, cy: 33.4, r: 8.6 },
      { cx: 243.6, cy: 57.6, r: 8.6 },
    ],
    stickHalo: "xbox_rog_aura",
    xboxGuideOrb: { cx: 47.4, cy: 25.4, r: 2.85 },
    dpad: { cx: 46.4, cy: 55.4, style: "faceted_disk" },
    abxy: { cx: 257.0, cy: 32.8, spread: 7.3 },
    bezelButtons: [
      ROG_XBOX_ALLY_BEZEL_BTNS.view,
      ROG_XBOX_ALLY_CC_PILL,
      ROG_XBOX_ALLY_BEZEL_BTNS.menu,
      ROG_XBOX_ALLY_BEZEL_BTNS.qam,
    ],
    speakerGrilles: [],
    verticalSlashSpeakers: [
      { x: 54.4, y1: 71.5, y2: 87.1, dir: 1 },
      { x: 237.6, y1: 71.5, y2: 87.1, dir: -1 },
    ],
    apuTabs: [
      { x: 131.6, y: 20.0, w: 3.4, h: 2.6 },
      { x: 157.0, y: 20.0, w: 3.4, h: 2.6 },
      { x: 131.6, y: 39.0, w: 3.4, h: 2.6 },
      { x: 157.0, y: 39.0, w: 3.4, h: 2.6 },
    ],
    heatpipePaths: [
      "M 103.5 14.2 C 115.0 15.2 122.5 29.8 133.5 30.8 L 158.5 30.8 C 169.5 29.8 177.0 15.2 188.5 14.2",
    ],
    finStacks: [
      { x: 72.5, y: 9.4, w: 35.5, h: 4.4, finCount: 17 },
      { x: 184.0, y: 9.4, w: 35.5, h: 4.4, finCount: 17 },
    ],
    socStyle: "ryzen_strix_point",
    ramChips: [
      { x: 162.2, y: 22.8, w: 7.8, h: 7.4 },
      { x: 171.2, y: 22.8, w: 7.8, h: 7.4 },
      { x: 162.2, y: 31.4, w: 7.8, h: 7.4 },
      { x: 171.2, y: 31.4, w: 7.8, h: 7.4 },
    ],
    batteryCells: [
      { x: 66.2, y: 65.6, w: 38.4, h: 23.6 },
      { x: 106.4, y: 65.6, w: 38.4, h: 23.6 },
      { x: 146.6, y: 65.6, w: 38.4, h: 23.6 },
      { x: 186.8, y: 65.6, w: 38.8, h: 23.6 },
    ],
    vrmChokes: [],
    pcbTag: "RC73XA · ZERO GRAVITY · 80Wh",
    pcbTagY: 93.4,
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
  supportsTfSlot: true,
  tfSlotPlacement: "bottom_right",
  hidLayout: {
    ls: { cx: 32.5, cy: 35.5, r: 9.4 },
    rs: { cx: 253.0, cy: 69.0, r: 9.4 },
    trackpads: null,
    dpad: { cx: 38.0, cy: 69.5, armLen: 6.4, armThick: 4.3 },
    abxy: { cx: 259.5, cy: 35.5, spread: 7.0, btnR: 3.2 },
    shoulders: { l2X: 14, l1X: 38, r1X: 236, r2X: 256, y: -5.2 },
    systemButtons: GENERIC_BEZEL_BTNS,
    backPaddles: [
      { id: "M1", label: "M1", maskExpr: "L4_OR_L5", x: 236.0, y: 50, w: 15.5, h: 12.0 },
      { id: "M2", label: "M2", maskExpr: "R4_OR_R5", x: 40.5, y: 50, w: 15.5, h: 12.0 },
    ],
  },
  fans: [
    {
      id: "fan1",
      cx: 96,
      cy: 37,
      r: 13.6,
      holeR: 12.2,
      hubR: 6.4,
      cutSide: "circle",
      bladeCount: 29,
      direction: "ccw",
      voluteSide: "left",
      bounds: { x: 81, y: 20, w: 34, h: 34 },
      exhaust: { x1: 81, x2: 115, spread: 6, y: 4 },
    },
  ],
  battery: {
    path: roundedPolyPath([[90, 68], [202, 68], [202, 103], [90, 103]], 2.5),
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
    x: 206,
    y1: 68,
    w: 18,
    h: 32,
    labelX: 215,
    labelY: 87,
    cloud: { cx: 215, cy: 84, rx: 14, ry: 14 },
  },
  apu: {
    frame: { x: 134, y: 24, w: 24, h: 24 },
    cloud: { cx: 146, cy: 36, rx: 22, ry: 18 },
  },
  ram: {
    frame: { x: 164, y: 26, w: 11, h: 22 },
  },
  wifi: {
    frame: { x: 66, y: 72, w: 18, h: 20 },
    cloud: { cx: 75, cy: 82, rx: 14, ry: 13 },
  },
  bounds: {
    battery: { x: 89, y: 67, w: 114, h: 37 },
    fan: { x: 81, y: 20, w: 34, h: 34 },
    apu: { x: 133, y: 23, w: 26, h: 26 },
    ram: { x: 163, y: 25, w: 13, h: 24 },
    wifi: { x: 65, y: 71, w: 20, h: 22 },
    nvme: { x: 205, y: 67, w: 20, h: 34 },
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
      "M 57.5 11.0 C 54.5 42.0 54.5 76.0 57.5 107.0",
      "M 234.5 11.0 C 237.5 42.0 237.5 76.0 234.5 107.0",
    ],
    bumperPaths: [
      "M 20.0 14.5 C 28.0 9.2 40.0 7.6 54.0 8.4 L 53.0 10.6 C 40.0 10.0 29.2 11.6 22.0 16.0 Z",
      "M 272.0 14.5 C 264.0 9.2 252.0 7.6 238.0 8.4 L 239.0 10.6 C 252.0 10.0 262.8 11.6 270.0 16.0 Z",
    ],
    triggerCapPaths: [
      "M 27.0 9.2 C 34.5 5.8 43.5 5.2 51.5 6.4 L 50.8 8.0 C 43.2 7.2 34.8 7.8 28.2 10.6 Z",
      "M 265.0 9.2 C 257.5 5.8 248.5 5.2 240.5 6.4 L 241.2 8.0 C 48.8 7.2 257.2 7.8 263.8 10.6 Z".replace("48.8", "248.8"),
    ],
    topPortRects: [
      { x: 141.5, y: 7.4, w: 9.0, h: 1.8 },
    ],
    innerFramePath: "",
    bezelRect: { x: 58, y: 11.2, w: 176, h: 95.4 },
    screenRect: { x: 68, y: 18.0, w: 156, h: 82.0 },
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
    ],
    finStacks: [
      { x: 81, y: 11.8, w: 34, h: 5.0 },
    ],
    socStyle: "generic_bga",
    ramChips: [
      { x: 165.0, y: 27.5, w: 8.6, h: 9.0 },
      { x: 165.0, y: 37.8, w: 8.6, h: 9.0 },
    ],
    batteryCells: [
      { x: 93.0, y: 70.8, w: 51.0, h: 29.4 },
      { x: 148.0, y: 70.8, w: 51.0, h: 29.4 },
    ],
    vrmChokes: [],
    pcbTag: "HANDHELD X-RAY",
    pcbTagY: 105.3,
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
  if (lower.includes("rog xbox ally") || lower.includes("rc73xa") || lower.includes("rc73ya")) {
    return "rog_xbox_ally_x";
  }
  if (lower.includes("rog ally") || lower.includes("rc71l") || lower.includes("rc72l")) {
    return "rog_ally";
  }
  return "generic_handheld";
}

export function resolveDeviceVisualKind(model?: string | null): DeviceVisualKind {
  const variant = resolveDeviceVisualVariant(model);
  if (variant === "steam_deck" || variant === "steam_deck_dark") return "steam_deck";
  if (variant === "msi_claw_a1m" || variant === "msi_claw_8") return "msi_claw_a1m";
  return "generic_handheld";
}

export function resolveDeviceVisualProfile(
  topology?: HardwareTopology | null,
  deckStyleOverride?: SteamDeckVisualStyle,
): DeviceVisualProfile {
  const model = topology?.internal?.board?.model ?? null;
  const variant = resolveDeviceVisualVariant(model);
  if (variant === "steam_deck") {
    const deckStyle = deckStyleOverride ?? readSteamDeckStyle();
    return deckStyle === "dark_xray" ? STEAM_DECK_DARK_PROFILE : STEAM_DECK_PROFILE;
  }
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
  if (variant === "rog_xbox_ally_x") {
    const lower = cleanName.toLowerCase();
    const is60WhBase =
      lower.includes("rc73ya") ||
      (lower.includes("rog xbox ally") && !lower.includes("ally x") && !lower.includes("rc73xa"));
    const baseVec = ROG_XBOX_ALLY_X_PROFILE.vectorChassis!;
    return {
      ...ROG_XBOX_ALLY_X_PROFILE,
      displayName: cleanName || (is60WhBase ? "ROG Xbox Ally RC73YA" : ROG_XBOX_ALLY_X_PROFILE.displayName),
      vectorChassis: is60WhBase
        ? { ...baseVec, pcbTag: "RC73YA · ZERO GRAVITY · 60Wh" }
        : baseVec,
    };
  }
  if (variant === "rog_ally") {
    return {
      ...ROG_ALLY_PROFILE,
      displayName: cleanName || ROG_ALLY_PROFILE.displayName,
    };
  }
  const slotless = isSlotlessHandheldModel(model);
  return {
    ...GENERIC_HANDHELD_BASE,
    supportsTfSlot: !slotless,
    tfSlotPlacement: slotless ? "none" : "bottom_right",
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
 * Generates curved centrifugal airfoil polygons for X-Ray turbine rotors,
 * supporting authentic large-hub annuli (MSI HyperFlow ~60% hub) and true physical sweep sign.
 */
export function buildFanBladePaths(
  r: number,
  bladeCount: number,
  direction: FanSpinDirection,
  hubRatio = 0.36,
  sweepSignOverride?: 1 | -1,
): string[] {
  const count = Math.max(5, Math.min(41, Math.round(bladeCount)));
  const rInner = r * hubRatio;
  const rOuter = r * 0.96;
  const rMid = (rInner + rOuter) * 0.50;
  const sign = typeof sweepSignOverride === "number"
    ? sweepSignOverride
    : (direction === "ccw" ? -1 : 1);
  const halfRoot = (Math.PI / count) * 0.33;
  const halfTip = (Math.PI / count) * 0.25;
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

/**
 * Generates razor-thin curved centrifugal blade centerlines for shrouded blower impellers
 * (Valve Steam Deck 27-blade shrouded rotor with -18.5 deg backward curvature).
 */
export function buildShroudedRotorBladePaths(
  rOuter: number,
  bladeCount: number,
  rInner: number,
  sweepRad = -0.323,
): string[] {
  const count = Math.max(8, Math.min(45, Math.round(bladeCount)));
  const rMid = (rInner + rOuter) * 0.5;
  const paths: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const a0 = (i / count) * Math.PI * 2;
    const aMid = a0 + sweepRad * 0.36;
    const aTip = a0 + sweepRad;
    const x0 = Math.cos(a0) * rInner;
    const y0 = Math.sin(a0) * rInner;
    const xm = Math.cos(aMid) * rMid;
    const ym = Math.sin(aMid) * rMid;
    const x1 = Math.cos(aTip) * rOuter;
    const y1 = Math.sin(aTip) * rOuter;
    paths.push(`M ${x0.toFixed(2)} ${y0.toFixed(2)} Q ${xm.toFixed(2)} ${ym.toFixed(2)} ${x1.toFixed(2)} ${y1.toFixed(2)}`);
  }
  return paths;
}
