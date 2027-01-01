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
  | "rog_ally_x"
  | "rog_xbox_ally_x"
  | "rog_xbox_ally"
  | "legion_go"
  | "legion_go_s"
  | "zotac_zone"
  | "ayaneo_next"
  | "generic_handheld";
export type DeviceRenderMode = "webp_layers" | "vector_xray";
export type SteamDeckVisualStyle = "classic" | "dark_xray";
export type TfSlotPlacement = "bottom_right" | "bottom_center" | "top_edge" | "none";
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
  tone?: "raw_copper" | "blackened_copper";
  labelRect?: { x: number; y: number; w: number; h: number; angleDeg: number };
}

export interface FanVisualSpec {
  id: string;
  cx: number;
  cy: number;
  r: number;
  holeR?: number;
  hubR?: number;
  rotorStyle?: "open_airfoil" | "shrouded_thin";
  bladeTone?: "steel" | "obsidian_lcp" | "silver_lcp";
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
  foamBarRect?: VisualRect;
  screwEars?: readonly { cx: number; cy: number; r: number }[];
  deckSeamPath?: string;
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
  style?: "standard" | "m2_2280_horizontal";
  harnessPath?: string;
  harnessHeaderRect?: VisualRect;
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
  trackpads: { lp?: VisualRect; rp?: VisualRect } | null;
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
    aux?: BezelButtonSpec;
  };
  backPaddles: readonly BackPaddleHidSpec[];
}

export interface VectorChassisSpec {
  theme:
    | "obsidian_deck"
    | "obsidian_claw"
    | "sandstorm_claw8"
    | "mecha_rog"
    | "obsidian_rog_xbox"
    | "frost_rog_xbox"
    | "shadow_legion"
    | "nebula_legion_gos"
    | "gunmetal_zotac"
    | "space_ayaneo"
    | "slate_generic";
  trackpadRects?: readonly VisualRect[];
  railSeamXs?: readonly number[];
  frontCamera?: { cx: number; cy: number; r: number };
  chassisOutlinePath: string;
  fresnelRimPath: string;
  leftGripPlatePath?: string;
  rightGripPlatePath?: string;
  gripContourPaths: readonly string[];
  bumperPaths: readonly string[];
  triggerCapPaths: readonly string[];
  topPortRects: readonly VisualRect[];
  topStatusLeds?: readonly { cx: number; cy: number; r: number }[];
  topVolumeRockerRect?: VisualRect;
  centerExhaustVent?: {
    x: number;
    y: number;
    w: number;
    h: number;
    slitCount: number;
    bypassPaths?: readonly string[];
  };
  tfSlotRect?: VisualRect;
  topAudioJack?: { cx: number; cy: number; r: number };
  topPowerBtnRect?: VisualRect;
  innerFramePath: string;
  bezelRect: VisualRect;
  screenRect: VisualRect;
  sticks: readonly { cx: number; cy: number; r: number }[];
  stickHalo: "mystic_cyan" | "rog_aura" | "xbox_rog_aura" | "frost_xbox_aura" | "legion_rgb" | "zotac_dial" | "satin_ring" | "none";
  xboxGuideOrb?: { cx: number; cy: number; r: number };
  dpad: { cx: number; cy: number; style: "dish_cross" | "faceted_disk" | "cross" };
  abxy: { cx: number; cy: number; spread: number };
  bezelButtons: readonly BezelButtonSpec[];
  speakerGrilles: readonly { cx: number; cy: number; angleDeg: number; slots: number }[];
  verticalSlashSpeakers?: readonly { x: number; y1: number; y2: number; dir: 1 | -1 }[];
  boardPaths?: readonly string[];
  apuTabs?: readonly VisualRect[];
  apuRetentionStyle?: "tabs" | "ally_x_black_x_clamp";
  wifiStyle?: "discrete_card" | "onboard_rf_shield";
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

export function computeSsdFillDirection(ssd: SsdVisualSpec): "horizontal" | "vertical" {
  return ssd.style === "m2_2280_horizontal" || ssd.w > ssd.h ? "horizontal" : "vertical";
}

export function computeSsdFoilClipRect(ssd: SsdVisualSpec): {
  x: number;
  y: number;
  w: number;
  h: number;
  rx: number;
} {
  if (ssd.style === "m2_2280_horizontal") {
    return {
      x: +(ssd.x + 3.6).toFixed(2),
      y: +(ssd.y1 + 0.6).toFixed(2),
      w: +(ssd.w - 8.2).toFixed(2),
      h: +(ssd.h - 1.2).toFixed(2),
      rx: 0.9,
    };
  }
  return {
    x: ssd.x,
    y: ssd.y1,
    w: ssd.w,
    h: ssd.h,
    rx: 1.2,
  };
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
    if (slotCenterX > 165) {
      cardX = Math.min(cardX, 187.4 - cardW);
    }
  }
  cardX = Math.max(8.0, Math.min(STAGE_VIEWBOX_WIDTH - cardW - 8.0, cardX));
  const cardY = +(tfSlotRect.y - 12.6).toFixed(1);
  return {
    x: +cardX.toFixed(1),
    y: cardY,
    w: cardW,
    h: cardH,
  };
}

export interface TfCardGeometry {
  placement: TfSlotPlacement;
  slotRect: VisualRect;
  cardRect: VisualRect;
  bevelPath: string | null;
}

export function computeTfCardGeometry(profile: DeviceVisualProfile): TfCardGeometry | null {
  if (!profile.supportsTfSlot || profile.tfSlotPlacement === "none") {
    return null;
  }
  if (profile.tfSlotPlacement === "top_edge") {
    const tr = profile.vectorChassis?.tfSlotRect;
    if (!tr) return null;
    const card = computeTopEdgeTfCardRect(tr, profile.powerVeins.usbPort.cx);
    return {
      placement: "top_edge",
      slotRect: {
        x: +(tr.x - 1.2).toFixed(1),
        y: +(tr.y - 0.5).toFixed(1),
        w: +(tr.w + 2.4).toFixed(1),
        h: 2.8,
      },
      cardRect: card,
      bevelPath: null,
    };
  }
  const slotY = profile.kind === "steam_deck" ? 114.0 : 106.2;
  const cardY = +(slotY + 1.0).toFixed(1);
  const slotX = profile.tfSlotPlacement === "bottom_center" ? 126.0 : 191.0;
  const cardX = +(slotX + 3.0).toFixed(1);
  const cardW = 34.0;
  const cardH = 12.0;
  const bevelPath = `M ${cardX} ${cardY} L ${cardX + cardW} ${cardY} L ${cardX + cardW} ${cardY + cardH} L ${cardX + 4} ${cardY + cardH} L ${cardX} ${(cardY + 8.5).toFixed(1)} Z`;
  return {
    placement: profile.tfSlotPlacement,
    slotRect: { x: slotX, y: slotY, w: 40.0, h: 3.2 },
    cardRect: { x: cardX, y: cardY, w: cardW, h: cardH },
    bevelPath,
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
  fans: [
    {
      ...STEAM_DECK_PROFILE.fans[0],
      bladeTone: "obsidian_lcp",
    },
  ],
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

const STEAM_DECK_JUPITER_DARK_PROFILE: DeviceVisualProfile = {
  ...STEAM_DECK_DARK_PROFILE,
  fans: [
    {
      ...STEAM_DECK_PROFILE.fans[0],
      bladeTone: "steel",
    },
  ],
  ssd: {
    x: 193.2,
    y1: 72.8,
    w: 29.8,
    h: 20.6,
    labelX: 208.1,
    labelY: 85.4,
    cloud: { cx: 208.1, cy: 83.1, rx: 16, ry: 12 },
  },
  wifi: {
    frame: { x: 196.0, y: 95.4, w: 24.4, h: 9.6 },
    cloud: { cx: 208.2, cy: 100.2, rx: 14, ry: 9 },
  },
  bounds: {
    ...STEAM_DECK_DARK_PROFILE.bounds,
    nvme: { x: 192.6, y: 72.2, w: 31.0, h: 21.8 },
    wifi: { x: 195.4, y: 94.8, w: 25.6, h: 10.8 },
  },
  vectorChassis: {
    ...STEAM_DECK_DARK_PROFILE.vectorChassis!,
    wifiStyle: "onboard_rf_shield",
    pcbTag: "VALVE · JUPITER · 40Wh",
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
        maskExpr: "R4_OR_R5",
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
        maskExpr: "L4_OR_L5",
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
    x: 191.5,
    y1: 29.5,
    w: 24.4,
    h: 17.6,
    labelX: 202.0,
    labelY: 63.6,
    underFan: true,
    calloutRect: { x: 181.2, y: 54.8, w: 41.6, h: 11.8 },
    cloud: { cx: 203.5, cy: 38.0, rx: 14, ry: 11 },
  },
  apu: {
    frame: { x: 125.5, y: 23.0, w: 41.0, h: 19.5 },
    cloud: { cx: 146, cy: 33.0, rx: 24, ry: 16 },
  },
  ram: {
    frame: { x: 126.5, y: 44.0, w: 50.5, h: 9.2 },
  },
  wifi: {
    frame: { x: 72.0, y: 55.4, w: 34.0, h: 7.8 },
    cloud: { cx: 89.0, cy: 59.3, rx: 14, ry: 9 },
  },
  bounds: {
    battery: { x: 70, y: 67.2, w: 152, h: 33.8 },
    fan: { x: 68.5, y: 13.8, w: 42.5, h: 40.6 },
    apu: { x: 125.5, y: 23, w: 41, h: 19.5 },
    ram: { x: 126.5, y: 44.0, w: 50.5, h: 9.5 },
    nvme: { x: 180.8, y: 54.6, w: 42.4, h: 12.2 },
    wifi: { x: 71.5, y: 55.0, w: 35.0, h: 8.6 },
  },
  powerVeins: {
    usbPort: { cx: 118.6, cy: 6.2 },
    externalToApuPath: "M 118.6 6.2 Q 126.0 16.0 136.0 23.0",
    externalToBatPath: "M 118.6 12.0 Q 118.6 34.0 119.8 56.2",
    batteryToApuPath: "M 123.5 56.2 L 123.5 42.0 L 125.5 42.0",
    reversePowerPath: "M 136.0 23.0 Q 126.0 16.0 118.6 6.2",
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
    topPowerBtnRect: { x: 74.0, y: 5.1, w: 12.2, h: 2.0 },
    topStatusLeds: [
      { cx: 89.5, cy: 6.0, r: 0.65 },
    ],
    tfSlotRect: { x: 95.5, y: 5.2, w: 13.8, h: 3.0 },
    topPortRects: [
      { x: 114.5, y: 5.2, w: 8.2, h: 1.9 },
    ],
    topAudioJack: { cx: 173.5, cy: 6.0, r: 1.25 },
    topVolumeRockerRect: { x: 196.0, y: 5.1, w: 15.0, h: 1.9 },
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
      { x: 168.2, y: 38.0, w: 8.6, h: 11.5 },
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
        maskExpr: "R4_OR_R5",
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
        maskExpr: "L4_OR_L5",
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
      bounds: { x: 66.8, y: 14.0, w: 41.4, h: 38.0 },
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
      bounds: { x: 183.8, y: 14.0, w: 41.4, h: 38.0 },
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
    frame: { x: 162.4, y: 26.0, w: 16.8, h: 22.8 },
    cloud: { cx: 170.8, cy: 37.4, rx: 12, ry: 12 },
  },
  bounds: {
    battery: { x: 68, y: 52.5, w: 156, h: 50 },
    fan: { x: 66.8, y: 14.0, w: 41.4, h: 38.0 },
    nvme: { x: 109.8, y: 25.0, w: 19.6, h: 25.8 },
    apu: { x: 134.5, y: 25, w: 14, h: 24 },
    ram: { x: 148.5, y: 26, w: 10, h: 22 },
    wifi: { x: 161.8, y: 25.5, w: 18.0, h: 23.8 },
  },
  powerVeins: {
    usbPort: { cx: 131.4, cy: 6.2 },
    externalToApuPath: "M 131.4 6.2 Q 136.5 16.0 142.0 25.0",
    externalToBatPath: "M 131.4 12.0 Q 132.5 34.0 134.0 52.4",
    batteryToApuPath: "M 146 52.4 L 146 48.8",
    reversePowerPath: "M 142.0 25.0 Q 136.5 16.0 131.4 6.2",
    usbcProbeRect: { x: 120.4, y: 2, w: 22, h: 11 },
    usbcHitRect: { x: 118.4, y: 0, w: 26, h: 15 },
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
    topPowerBtnRect: { x: 74.0, y: 5.2, w: 12.0, h: 2.0 },
    topStatusLeds: [
      { cx: 89.4, cy: 6.1, r: 0.65 },
    ],
    tfSlotRect: { x: 98.5, y: 5.3, w: 13.8, h: 2.9 },
    topPortRects: [
      { x: 116.5, y: 5.3, w: 7.8, h: 1.9 },
      { x: 127.5, y: 5.3, w: 7.8, h: 1.9 },
    ],
    topAudioJack: { cx: 175.0, cy: 6.1, r: 1.25 },
    topVolumeRockerRect: { x: 196.0, y: 5.2, w: 15.0, h: 1.9 },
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
        maskExpr: "R4_OR_R5",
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
        maskExpr: "L4_OR_L5",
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
      bladeCount: 47,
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
      bladeCount: 47,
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
    frame: { x: 115.2, y: 26.8, w: 14.2, h: 10.4 },
    cloud: { cx: 122.3, cy: 32.0, rx: 10, ry: 8.5 },
  },
  bounds: {
    battery: { x: 66, y: 65.2, w: 160, h: 31.6 },
    fan: { x: 68.5, y: 14.5, w: 41.7, h: 40.5 },
    apu: { x: 133.5, y: 25.0, w: 25.0, h: 19.6 },
    ram: { x: 118.0, y: 54.2, w: 56.0, h: 10.2 },
    nvme: { x: 160.6, y: 24.8, w: 19.4, h: 26.3 },
    wifi: { x: 114.6, y: 26.2, w: 15.4, h: 11.6 },
  },
  powerVeins: {
    usbPort: { cx: 137.8, cy: 6.8 },
    externalToApuPath: "M 137.8 6.8 Q 142.0 16.0 146.0 25.2",
    externalToBatPath: "M 137.8 9.2 L 131.6 15.5 L 131.6 49.4 L 112.0 49.4 L 112.0 58.2",
    batteryToApuPath: "M 180.6 58.2 L 180.6 52.6 L 152.0 52.6 L 152.0 44.4",
    reversePowerPath: "M 146.0 25.2 Q 142.0 16.0 137.8 6.8",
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
    topAudioJack: { cx: 105.5, cy: 6.6, r: 1.25 },
    tfSlotRect: { x: 111.5, y: 5.8, w: 13.5, h: 3.4 },
    topPortRects: [
      { x: 133.8, y: 5.8, w: 8.0, h: 2.0 },
      { x: 143.0, y: 5.8, w: 11.2, h: 2.0 },
    ],
    topVolumeRockerRect: { x: 160.0, y: 5.8, w: 14.5, h: 1.9 },
    topStatusLeds: [
      { cx: 178.2, cy: 6.7, r: 0.65 },
      { cx: 181.2, cy: 6.7, r: 0.65 },
    ],
    topPowerBtnRect: { x: 196.0, y: 5.7, w: 12.5, h: 2.0 },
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
    wifiStyle: "onboard_rf_shield",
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

// 3b. ASUS ROG ALLY X (RC72LA, 2024) & ROG XBOX ALLY X (RC73XA / RC73YA, 2025)
// Teardown-verified shared 80Wh / M.2 2280 / Zero Gravity 77-blade / Dual USB-C / 3rd Vent architecture:
// - Top-edge monotonic physical sequence (Front-Left x=0 -> Front-Right x=292):
//   LT/LB (..52.8) -> Outer USB4 (58.5..66.5, cx=62.5) -> Inner USB 3.2 (71.5..79.5) -> 2 LEDs (85.8, 89.2)
//   -> Volume Rocker (96.0..111.0) -> Center 3rd Exhaust Vent (133.0..159.0, 17 vertical slits, no fin box)
//   -> Thermally isolated UHS-II microSD slot (171.0..184.8, 0% overlap with right fan finStack 193.5..226.5)
//   -> 3.5mm Audio Jack (cx=190.0) -> Fingerprint Power Button (205.5..218.5) -> RB/RT (239.2..)
// - Full-size horizontal 80x22mm M.2 2280 SSD (x=106.0..186.0, w=80.0, h=19.8) with right vertical Key-M socket,
//   left semicircular notch + screw, matte-black EMI/thermal foil wrap, and arching multi-wire battery harness
// - Asymmetrical wide-deck Zero Gravity dual blowers (deckWidth=14.1u >= 10u, top foam sealing bar, 3 screw ears,
//   77 ultra-thin LCP blades, hubR/holeR = 5.65/10.4 = 0.543) + 7.4u matte-black flattened U-heatpipe + 4-arm APU clamp
// - Unified 80Wh 4S1P rectangular battery (x=54.0..238.0, w=184.0)
// ============================================================================
const ALLY_X_BATTERY_PTS: readonly (readonly [number, number])[] = [
  [56.0, 62.6], [236.0, 62.6], [236.0, 89.6], [56.0, 89.6],
];

const ALLY_X_FAN1_HOUSING_PATH =
  "M 65.5 13.4 L 98.5 13.4 L 98.5 17.6 L 104.5 21.8 L 104.5 45.8 L 77.6 45.8 C 68.4 45.8 63.4 39.2 63.4 30.2 C 63.4 23.8 64.2 18.0 65.5 13.4 Z";
const ALLY_X_FAN2_HOUSING_PATH =
  "M 226.5 13.4 L 193.5 13.4 L 193.5 17.6 L 187.5 21.8 L 187.5 45.8 L 214.4 45.8 C 223.6 45.8 228.6 39.2 228.6 30.2 C 228.6 23.8 227.8 18.0 226.5 13.4 Z";

function buildAllyXZeroGravityFans(bladeTone: "obsidian_lcp" | "silver_lcp"): readonly FanVisualSpec[] {
  return [
    {
      id: "fan1",
      cx: 80.0,
      cy: 30.8,
      r: 11.2,
      holeR: 10.4,
      hubR: 5.65,
      rotorStyle: "shrouded_thin",
      bladeTone,
      shroudRingR: 10.1,
      hideBalanceDot: true,
      sweepSign: -1,
      cutSide: "circle",
      housingPath: ALLY_X_FAN1_HOUSING_PATH,
      foamBarRect: { x: 65.8, y: 13.2, w: 32.4, h: 2.0 },
      screwEars: [
        { cx: 64.6, cy: 17.6, r: 1.3 },
        { cx: 66.2, cy: 41.2, r: 1.3 },
        { cx: 102.4, cy: 43.6, r: 1.3 },
      ],
      deckSeamPath: "M 92.8 20.6 L 103.6 31.8",
      bladeCount: 77,
      direction: "ccw",
      voluteSide: "left",
      bounds: { x: 63.0, y: 13.4, w: 41.5, h: 32.4 },
      exhaust: { x1: 65.5, x2: 98.5, spread: 6, y: 5.0 },
    },
    {
      id: "fan2",
      cx: 212.0,
      cy: 30.8,
      r: 11.2,
      holeR: 10.4,
      hubR: 5.65,
      rotorStyle: "shrouded_thin",
      bladeTone,
      shroudRingR: 10.1,
      hideBalanceDot: true,
      sweepSign: 1,
      cutSide: "circle",
      housingPath: ALLY_X_FAN2_HOUSING_PATH,
      foamBarRect: { x: 193.8, y: 13.2, w: 32.4, h: 2.0 },
      screwEars: [
        { cx: 227.4, cy: 17.6, r: 1.3 },
        { cx: 225.8, cy: 41.2, r: 1.3 },
        { cx: 189.6, cy: 43.6, r: 1.3 },
      ],
      deckSeamPath: "M 199.2 20.6 L 188.4 31.8",
      bladeCount: 77,
      direction: "cw",
      voluteSide: "right",
      bounds: { x: 187.5, y: 13.4, w: 41.5, h: 32.4 },
      exhaust: { x1: 193.5, x2: 226.5, spread: 6, y: 5.0 },
    },
  ];
}

const ALLY_X_SHARED_BATTERY: BatteryVisualSpec = {
  path: roundedPolyPath(ALLY_X_BATTERY_PTS, 2.4),
  fillX: 56.0,
  fillW: 180.0,
  y1: 62.6,
  y2: 89.6,
  stepY: null,
  meniscusX1: 60.0,
  meniscusUpperX2: 232.0,
  meniscusLowerX2: 232.0,
  limitX1: 60.0,
  limitUpperX2: 232.0,
  limitLowerX2: 232.0,
  labelX: 146,
  labelY: 80.0,
  cloud: { cx: 146, cy: 76.1, rx: 55, ry: 13.0 },
};

const ALLY_X_SHARED_SSD: SsdVisualSpec = {
  x: 106.0,
  y1: 40.8,
  w: 80.0,
  h: 19.4,
  labelX: 144.0,
  labelY: 52.9,
  style: "m2_2280_horizontal",
  harnessPath:
    "M 142.0 62.6 L 142.0 61.4 L 107.0 61.4 Q 104.4 61.4 104.4 58.6 L 104.4 57.4 Q 104.4 56.8 103.6 56.8 L 102.4 56.8",
  harnessHeaderRect: { x: 100.2, y: 55.0, w: 2.8, h: 3.6 },
  cloud: { cx: 145.5, cy: 50.5, rx: 34, ry: 9.2 },
};

const ALLY_X_SHARED_BOUNDS: Record<InternalPartId, VisualRect> = {
  battery: { x: 56.0, y: 62.6, w: 180.0, h: 27.0 },
  fan: { x: 63.0, y: 13.4, w: 41.5, h: 32.4 },
  apu: { x: 134.5, y: 19.2, w: 23.0, h: 15.6 },
  ram: { x: 166.0, y: 28.0, w: 19.2, h: 11.2 },
  wifi: { x: 106.4, y: 27.6, w: 15.2, h: 9.0 },
  nvme: { x: 106.0, y: 40.8, w: 80.0, h: 19.4 },
};

const ALLY_X_SHARED_POWER_VEINS: PowerVeinSpec = {
  usbPort: { cx: 62.5, cy: 5.8 },
  externalToApuPath: "M 62.5 5.8 L 62.5 8.15 L 121.0 8.15 C 130.0 8.15, 136.5 12.2, 140.0 19.2",
  externalToBatPath: "M 62.5 5.8 L 59.4 9.2 L 59.4 55.5 C 59.4 60.0, 72.0 61.6, 86.0 62.6",
  batteryToApuPath: "M 146 62.6 L 146 34.8",
  reversePowerPath: "M 140.0 19.2 C 136.5 12.2, 130.0 8.15, 121.0 8.15 L 62.5 8.15 L 62.5 5.8",
  usbcProbeRect: { x: 57.2, y: 2.2, w: 23.6, h: 6.2 },
  usbcHitRect: { x: 56.0, y: 0, w: 26.0, h: 8.6 },
  overviewHitRect: { x: 56.0, y: 62.6, w: 180.0, h: 27.0 },
};

const ALLY_X_BLACKENED_HEATPIPE: CopperHeatpipeSpec = {
  tone: "blackened_copper",
  bodyPath:
    "M 98.5 10.9 L 118.3 10.9 L 133.3 23.4 L 158.7 23.4 L 173.7 10.9 L 193.5 10.9 L 193.5 18.1 L 176.3 18.1 L 161.3 30.6 L 130.7 30.6 L 115.7 18.1 L 98.5 18.1 Z",
  creasePath:
    "M 98.5 14.5 L 117.0 14.5 L 132.0 27.0 L 160.0 27.0 L 175.0 14.5 L 193.5 14.5",
  highlightPath:
    "M 98.5 11.9 L 117.94 11.9 L 132.94 24.4 L 159.06 24.4 L 174.06 11.9 L 193.5 11.9",
  labelRect: { x: 120.2, y: 14.6, w: 5.4, h: 3.6, angleDeg: 39.8 },
};

const ALLY_X_TOP_IO_SPEC = {
  topPortRects: [
    { x: 58.5, y: 4.8, w: 8.0, h: 1.9 },
    { x: 71.5, y: 4.8, w: 8.0, h: 1.9 },
  ],
  topStatusLeds: [
    { cx: 85.8, cy: 5.8, r: 0.65 },
    { cx: 89.2, cy: 5.8, r: 0.65 },
  ],
  topVolumeRockerRect: { x: 96.0, y: 4.8, w: 15.0, h: 1.9 },
  centerExhaustVent: {
    x: 133.0,
    y: 5.2,
    w: 26.0,
    h: 2.5,
    slitCount: 17,
    bypassPaths: [
      "M 103.5 14.6 C 115.0 11.2 125.5 10.4 135.5 7.7",
      "M 188.5 14.6 C 177.0 11.2 166.5 10.4 156.5 7.7",
    ],
  },
  tfSlotRect: { x: 171.0, y: 4.9, w: 13.8, h: 2.2 },
  topAudioJack: { cx: 190.0, cy: 5.8, r: 1.25 },
  topPowerBtnRect: { x: 205.5, y: 4.8, w: 13.0, h: 2.0 },
  finStacks: [
    { x: 65.5, y: 8.8, w: 33.0, h: 4.6, finCount: 18 },
    { x: 193.5, y: 8.8, w: 33.0, h: 4.6, finCount: 18 },
  ],
} as const;

const ROG_ALLY_X_BEZEL_BTNS = {
  view: { x: 51.4, y: 20.8, w: 4.8, h: 3.0, rx: 0.7, skewDeg: -20 },
  menu: { x: 235.8, y: 20.8, w: 4.8, h: 3.0, rx: 0.7, skewDeg: 20 },
  steam: { x: 51.4, y: 31.6, w: 4.8, h: 3.0, rx: 0.7, skewDeg: -20 },
  qam: { x: 235.8, y: 31.6, w: 4.8, h: 3.0, rx: 0.7, skewDeg: 20 },
} as const;

const ROG_ALLY_X_PROFILE: DeviceVisualProfile = {
  kind: "generic_handheld",
  variant: "rog_ally_x",
  displayName: "ROG Ally X RC72LA",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "vector_xray",
  supportsHidOverlay: true,
  supportsTfSlot: true,
  tfSlotPlacement: "top_edge",
  hidLayout: {
    ls: { cx: 31.0, cy: 32.4, r: 8.6 },
    rs: { cx: 248.0, cy: 58.6, r: 8.6 },
    trackpads: null,
    dpad: { cx: 44.2, cy: 54.4, armLen: 6.1, armThick: 4.2 },
    abxy: { cx: 259.0, cy: 32.4, spread: 7.3, btnR: 3.0 },
    shoulders: { l2X: 19, l1X: 41, r1X: 239, r2X: 255, y: -5.2 },
    systemButtons: ROG_ALLY_X_BEZEL_BTNS,
    backPaddles: [
      {
        id: "M1",
        label: "M1",
        maskExpr: "R4_OR_R5",
        x: 238.5,
        y: 41.5,
        w: 14.5,
        h: 13.5,
        path: "M 242.5 41.8 C 247.8 41.5 252.2 44.6 252.5 49.2 C 252.8 53.0 249.4 55.0 245.4 54.6 C 241.2 54.1 238.5 50.8 238.8 46.4 C 239.0 43.4 240.4 42.0 242.5 41.8 Z",
        labelX: 245.8,
        labelY: 50.0,
      },
      {
        id: "M2",
        label: "M2",
        maskExpr: "L4_OR_L5",
        x: 39.0,
        y: 41.5,
        w: 14.5,
        h: 13.5,
        path: "M 49.5 41.8 C 44.2 41.5 39.8 44.6 39.5 49.2 C 39.2 53.0 42.6 55.0 46.6 54.6 C 50.8 54.1 53.5 50.8 53.2 46.4 C 53.0 43.4 51.6 42.0 49.5 41.8 Z",
        labelX: 46.2,
        labelY: 50.0,
      },
    ],
  },
  fans: buildAllyXZeroGravityFans("silver_lcp"),
  battery: ALLY_X_SHARED_BATTERY,
  ssd: ALLY_X_SHARED_SSD,
  apu: {
    frame: { x: 134.5, y: 19.2, w: 23.0, h: 15.6 },
    cloud: { cx: 146, cy: 27.0, rx: 21, ry: 14 },
  },
  ram: {
    frame: { x: 166.0, y: 28.0, w: 19.2, h: 11.2 },
  },
  wifi: {
    frame: { x: 106.4, y: 27.6, w: 15.2, h: 9.0 },
    cloud: { cx: 114.0, cy: 32.1, rx: 9.5, ry: 7.5 },
  },
  bounds: ALLY_X_SHARED_BOUNDS,
  powerVeins: ALLY_X_SHARED_POWER_VEINS,
  vectorChassis: {
    theme: "obsidian_rog_xbox",
    chassisOutlinePath:
      "M 46.0 5.6 L 246.0 5.6 L 270.2 9.2 L 282.8 23.4 L 286.4 74.0 L 282.8 95.8 L 274.2 108.6 L 254.0 110.4 L 236.0 108.6 L 56.0 108.6 L 38.0 110.4 L 17.8 108.6 L 9.2 95.8 L 5.6 74.0 L 9.2 23.4 L 21.8 9.2 Z",
    fresnelRimPath:
      "M 46.6 6.9 L 245.4 6.9 L 269.0 10.4 L 281.2 24.2 L 284.7 73.8 L 281.2 95.0 L 273.0 107.2 L 254.0 108.9 L 236.0 107.2 L 56.0 107.2 L 38.0 108.9 L 19.0 107.2 L 10.8 95.0 L 7.3 73.8 L 10.8 24.2 L 23.0 10.4 Z",
    leftGripPlatePath:
      "M 58.0 5.8 L 46.0 5.8 L 21.8 9.4 L 9.4 23.5 L 5.8 74.0 L 9.4 95.6 L 18.0 108.4 L 38.0 110.2 L 58.0 108.4 Z",
    rightGripPlatePath:
      "M 234.0 5.8 L 246.0 5.8 L 270.2 9.4 L 282.6 23.5 L 286.2 74.0 L 282.6 95.6 L 274.0 108.4 L 254.0 110.2 L 234.0 108.4 Z",
    gripContourPaths: [
      "M 50.0 10.0 L 47.2 34.0 L 47.2 82.0 L 50.0 107.0",
      "M 242.0 10.0 L 244.8 34.0 L 244.8 82.0 L 242.0 107.0",
    ],
    bumperPaths: [
      "M 18.5 10.6 L 30.5 4.2 L 52.4 3.8 L 50.2 6.0 L 22.0 11.2 Z",
      "M 273.5 10.6 L 261.5 4.2 L 239.6 3.8 L 241.8 6.0 L 270.0 11.2 Z",
    ],
    triggerCapPaths: [
      "M 23.5 7.8 C 29.0 3.6 38.0 2.0 48.8 2.6 L 47.6 4.6 Z",
      "M 268.5 7.8 C 263.0 3.6 254.0 2.0 243.2 2.6 L 244.4 4.6 Z",
    ],
    ...ALLY_X_TOP_IO_SPEC,
    innerFramePath: "",
    bezelRect: { x: 58.0, y: 8.4, w: 176.0, h: 98.2 },
    screenRect: { x: 73.5, y: 16.4, w: 145.0, h: 80.0 },
    sticks: [
      { cx: 31.0, cy: 32.4, r: 8.6 },
      { cx: 248.0, cy: 58.6, r: 8.6 },
    ],
    stickHalo: "rog_aura",
    xboxGuideOrb: undefined,
    dpad: { cx: 44.2, cy: 54.4, style: "faceted_disk" },
    abxy: { cx: 259.0, cy: 32.4, spread: 7.3 },
    bezelButtons: [
      ROG_ALLY_X_BEZEL_BTNS.view,
      ROG_ALLY_X_BEZEL_BTNS.menu,
      ROG_ALLY_X_BEZEL_BTNS.steam,
      ROG_ALLY_X_BEZEL_BTNS.qam,
    ],
    speakerGrilles: [],
    verticalSlashSpeakers: [
      { x: 49.4, y1: 74.0, y2: 91.2, dir: 1 },
      { x: 242.6, y1: 74.0, y2: 91.2, dir: -1 },
    ],
    apuRetentionStyle: "ally_x_black_x_clamp",
    wifiStyle: "onboard_rf_shield",
    copperHeatpipe: ALLY_X_BLACKENED_HEATPIPE,
    heatpipePaths: [],
    socStyle: "ryzen_phoenix",
    ramChips: [
      { x: 166.8, y: 28.6, w: 8.2, h: 4.6 },
      { x: 176.2, y: 28.6, w: 8.2, h: 4.6 },
      { x: 166.8, y: 34.0, w: 8.2, h: 4.6 },
      { x: 176.2, y: 34.0, w: 8.2, h: 4.6 },
    ],
    batteryCells: [
      { x: 58.0, y: 64.4, w: 176.0, h: 23.4 },
    ],
    vrmChokes: [],
    pcbTag: "RC72LA · ZERO GRAVITY · 80Wh",
    pcbTagY: 103.6,
  },
};

const ROG_XBOX_ALLY_CC_PILL: BezelButtonSpec = {
  x: 51.6,
  y: 21.6,
  w: 4.5,
  h: 3.0,
  rx: 0.85,
};

const ROG_XBOX_ALLY_BEZEL_BTNS = {
  view: { x: 51.6, y: 29.6, w: 4.5, h: 3.0, rx: 0.85 },
  menu: { x: 235.9, y: 29.6, w: 4.5, h: 3.0, rx: 0.85 },
  steam: { x: 42.75, y: 21.95, w: 5.7, h: 5.7, rx: 2.85 },
  qam: { x: 235.9, y: 21.6, w: 4.5, h: 3.0, rx: 0.85 },
  aux: ROG_XBOX_ALLY_CC_PILL,
} as const;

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
    ls: { cx: 29.8, cy: 33.4, r: 8.6 },
    rs: { cx: 247.8, cy: 57.6, r: 8.6 },
    trackpads: null,
    dpad: { cx: 43.8, cy: 55.4, armLen: 6.1, armThick: 4.2 },
    abxy: { cx: 259.6, cy: 32.8, spread: 7.3, btnR: 3.0 },
    shoulders: { l2X: 18, l1X: 40, r1X: 240, r2X: 256, y: -5.2 },
    systemButtons: ROG_XBOX_ALLY_BEZEL_BTNS,
    backPaddles: [
      {
        id: "M1",
        label: "M1",
        maskExpr: "R4_OR_R5",
        x: 238.5,
        y: 41.5,
        w: 14.5,
        h: 13.5,
        path: "M 242.5 41.8 C 247.8 41.5 252.2 44.6 252.5 49.2 C 252.8 53.0 249.4 55.0 245.4 54.6 C 241.2 54.1 238.5 50.8 238.8 46.4 C 239.0 43.4 240.4 42.0 242.5 41.8 Z",
        labelX: 245.8,
        labelY: 50.0,
      },
      {
        id: "M2",
        label: "M2",
        maskExpr: "L4_OR_L5",
        x: 39.0,
        y: 41.5,
        w: 14.5,
        h: 13.5,
        path: "M 49.5 41.8 C 44.2 41.5 39.8 44.6 39.5 49.2 C 39.2 53.0 42.6 55.0 46.6 54.6 C 50.8 54.1 53.5 50.8 53.2 46.4 C 53.0 43.4 51.6 42.0 49.5 41.8 Z",
        labelX: 46.2,
        labelY: 50.0,
      },
    ],
  },
  fans: buildAllyXZeroGravityFans("obsidian_lcp"),
  battery: ALLY_X_SHARED_BATTERY,
  ssd: ALLY_X_SHARED_SSD,
  apu: {
    frame: { x: 134.5, y: 19.2, w: 23.0, h: 15.6 },
    cloud: { cx: 146, cy: 27.0, rx: 21, ry: 14 },
  },
  ram: {
    frame: { x: 166.0, y: 28.0, w: 19.2, h: 11.2 },
  },
  wifi: {
    frame: { x: 106.4, y: 27.6, w: 15.2, h: 9.0 },
    cloud: { cx: 114.0, cy: 32.1, rx: 9.5, ry: 7.5 },
  },
  bounds: ALLY_X_SHARED_BOUNDS,
  powerVeins: ALLY_X_SHARED_POWER_VEINS,
  vectorChassis: {
    theme: "obsidian_rog_xbox",
    chassisOutlinePath:
      "M 49.0 5.6 L 243.0 5.6 C 257.4 5.6 268.8 9.2 276.0 17.8 C 282.8 26.0 286.6 43.0 287.4 64.5 C 288.1 84.2 285.4 102.2 279.4 110.8 C 276.0 115.4 269.6 116.0 263.6 114.0 C 256.8 111.6 251.2 105.0 246.8 99.6 C 244.0 97.6 240.8 97.2 236.2 97.2 L 55.8 97.2 C 51.2 97.2 48.0 97.6 45.2 99.6 C 40.8 105.0 35.2 111.6 28.4 114.0 C 22.4 116.0 16.0 115.4 12.6 110.8 C 6.6 102.2 3.9 84.2 4.6 64.5 C 5.4 43.0 9.2 26.0 16.0 17.8 C 23.2 9.2 34.6 5.6 49.0 5.6 Z",
    fresnelRimPath:
      "M 49.4 6.9 L 242.6 6.9 C 256.4 6.9 267.4 10.4 274.4 18.6 C 280.9 26.5 284.6 43.2 285.4 64.4 C 286.0 83.4 283.5 100.8 277.8 109.2 C 274.8 113.4 269.2 114.0 264.0 112.2 C 257.6 109.9 252.2 103.4 247.6 98.2 C 244.6 96.1 241.0 95.8 236.0 95.8 L 56.0 95.8 C 51.0 95.8 47.4 96.1 44.4 98.2 C 39.8 103.4 34.4 109.9 28.0 112.2 C 22.8 114.0 17.2 113.4 14.2 109.2 C 8.5 100.8 6.0 83.4 6.6 64.4 C 7.4 43.2 11.1 26.5 17.6 18.6 C 24.6 10.4 35.6 6.9 49.4 6.9 Z",
    leftGripPlatePath:
      "M 58.0 6.0 L 49.0 6.0 C 35.0 6.0 23.8 9.6 16.6 18.2 C 9.8 26.4 6.0 43.2 5.2 64.5 C 4.5 84.0 7.2 101.8 13.0 110.2 C 16.2 114.8 22.4 115.4 28.2 113.4 C 34.8 111.1 40.2 104.6 44.8 99.2 C 47.6 97.2 50.8 96.8 58.0 96.8 Z",
    rightGripPlatePath:
      "M 234.0 6.0 L 243.0 6.0 C 257.0 6.0 268.2 9.6 275.4 18.2 C 282.2 26.4 286.0 43.2 286.8 64.5 C 287.5 84.0 284.8 101.8 279.0 110.2 C 275.8 114.8 269.6 115.4 263.8 113.4 C 257.2 111.1 251.8 104.6 247.2 99.2 C 244.4 97.2 241.2 96.8 234.0 96.8 Z",
    gripContourPaths: [
      "M 43.0 12.0 C 35.5 32.0 34.5 72.0 39.5 101.5",
      "M 249.0 12.0 C 256.5 32.0 257.5 72.0 252.5 101.5",
      "M 15.5 72.0 C 14.5 88.5 17.0 103.0 22.8 111.5",
      "M 276.5 72.0 C 277.5 88.5 275.0 103.0 269.2 111.5",
    ],
    bumperPaths: [
      "M 17.0 15.0 C 22.4 7.8 34.6 4.0 52.4 3.6 L 50.8 6.0 C 35.4 6.4 24.4 9.8 19.2 16.2 Z",
      "M 275.0 15.0 C 269.6 7.8 257.4 4.0 239.6 3.6 L 241.2 6.0 C 256.6 6.4 267.6 9.8 272.8 16.2 Z",
    ],
    triggerCapPaths: [
      "M 21.6 11.2 C 27.4 4.5 36.8 2.0 48.6 2.6 L 47.2 4.6 Z",
      "M 270.4 11.2 C 264.6 4.5 255.2 2.0 243.4 2.6 L 244.8 4.6 Z",
    ],
    ...ALLY_X_TOP_IO_SPEC,
    innerFramePath: "",
    bezelRect: { x: 58.0, y: 8.4, w: 176.0, h: 87.4 },
    screenRect: { x: 73.5, y: 15.6, w: 145.0, h: 72.5 },
    sticks: [
      { cx: 29.8, cy: 33.4, r: 8.6 },
      { cx: 247.8, cy: 57.6, r: 8.6 },
    ],
    stickHalo: "xbox_rog_aura",
    xboxGuideOrb: { cx: 45.6, cy: 24.8, r: 2.85 },
    dpad: { cx: 43.8, cy: 55.4, style: "faceted_disk" },
    abxy: { cx: 259.6, cy: 32.8, spread: 7.3 },
    bezelButtons: [
      ROG_XBOX_ALLY_BEZEL_BTNS.view,
      ROG_XBOX_ALLY_CC_PILL,
      ROG_XBOX_ALLY_BEZEL_BTNS.menu,
      ROG_XBOX_ALLY_BEZEL_BTNS.qam,
    ],
    speakerGrilles: [],
    verticalSlashSpeakers: [
      { x: 49.4, y1: 71.5, y2: 87.1, dir: 1 },
      { x: 242.6, y1: 71.5, y2: 87.1, dir: -1 },
    ],
    apuRetentionStyle: "ally_x_black_x_clamp",
    wifiStyle: "onboard_rf_shield",
    copperHeatpipe: ALLY_X_BLACKENED_HEATPIPE,
    heatpipePaths: [],
    socStyle: "ryzen_strix_point",
    ramChips: [
      { x: 166.8, y: 28.6, w: 8.2, h: 4.6 },
      { x: 176.2, y: 28.6, w: 8.2, h: 4.6 },
      { x: 166.8, y: 34.0, w: 8.2, h: 4.6 },
      { x: 176.2, y: 34.0, w: 8.2, h: 4.6 },
    ],
    batteryCells: [
      { x: 58.0, y: 64.4, w: 176.0, h: 23.4 },
    ],
    vrmChokes: [],
    pcbTag: "RC73XA · ZERO GRAVITY · 80Wh",
    pcbTagY: 93.5,
  },
};

const ROG_XBOX_ALLY_PROFILE: DeviceVisualProfile = {
  ...ROG_XBOX_ALLY_X_PROFILE,
  variant: "rog_xbox_ally",
  displayName: "ROG Xbox Ally RC73YA",
  fans: buildAllyXZeroGravityFans("obsidian_lcp"),
  battery: {
    path: roundedPolyPath([[60, 65.0], [232, 65.0], [232, 87.4], [60, 87.4]], 2.2),
    fillX: 60,
    fillW: 172,
    y1: 65.0,
    y2: 87.4,
    stepY: null,
    meniscusX1: 60.8,
    meniscusUpperX2: 231.2,
    meniscusLowerX2: 231.2,
    limitX1: 60.8,
    limitUpperX2: 231.2,
    limitLowerX2: 231.2,
    labelX: 146,
    labelY: 79.8,
    cellSeamXs: [117.3, 174.7],
    cloud: { cx: 146, cy: 76.2, rx: 62, ry: 12 },
  },
  apu: {
    frame: { x: 136.0, y: 19.8, w: 20.0, h: 14.4 },
    cloud: { cx: 146, cy: 27.0, rx: 19, ry: 13 },
  },
  bounds: {
    ...ALLY_X_SHARED_BOUNDS,
    battery: { x: 59.0, y: 64.2, w: 174.0, h: 24.0 },
    apu: { x: 135.0, y: 18.8, w: 22.0, h: 16.2 },
  },
  powerVeins: {
    ...ALLY_X_SHARED_POWER_VEINS,
    externalToApuPath: "M 63.8 8.0 L 63.8 10.2 L 138.0 10.2 L 138.0 19.8",
    externalToBatPath: "M 63.8 8.0 L 61.5 11.5 L 61.5 65.0",
    batteryToApuPath: "M 146.0 65.0 L 146.0 34.2",
    reversePowerPath: "M 138.0 19.8 L 138.0 10.2 L 63.8 10.2 L 63.8 8.0",
    overviewHitRect: { x: 60.0, y: 65.0, w: 172.0, h: 22.4 },
  },
  vectorChassis: {
    ...ROG_XBOX_ALLY_X_PROFILE.vectorChassis!,
    theme: "frost_rog_xbox",
    stickHalo: "frost_xbox_aura",
    socStyle: "ryzen_phoenix",
    batteryCells: [
      { x: 60.8, y: 65.8, w: 170.4, h: 20.8 },
    ],
    pcbTag: "RC73YA · ZERO GRAVITY · 60Wh",
    pcbTagY: 93.5,
  },
};

const LEGION_GO_BEZEL_BTNS = {
  steam: { x: 44.5, y: 15.5, w: 7.2, h: 3.2, rx: 1.4 },
  qam: { x: 240.3, y: 15.5, w: 7.2, h: 3.2, rx: 1.4 },
  view: { x: 44.5, y: 84.5, w: 6.8, h: 3.0, rx: 1.3 },
  menu: { x: 44.5, y: 94.5, w: 6.8, h: 3.0, rx: 1.3 },
} as const;

const LEGION_GO_RIGHT_TP: VisualRect = { x: 247.5, y: 73.5, w: 19.0, h: 19.0 };

// Lenovo Legion Go (83E1 / 8APU1) — Verified against Lenovo Official HMM (p.22 Fig.1, p.31 Fig.10, p.36 Fig.18, p.40 Fig.25) & LaptopMedia teardown:
// Front-Facing X-Ray mirror: Upper-Left = System Board + Ryzen Z1 Extreme + 2x8GB Samsung LPDDR5X; Upper-Right = single ColdFront blower fan + single curved black heatpipe;
// Lower-Left = vertical M.2 2242 NVMe SSD (below system board, left of battery); Lower-Center/Right = offset 49.2Wh 2-cell battery pack.
const LEGION_GO_PROFILE: DeviceVisualProfile = {
  kind: "generic_handheld",
  variant: "legion_go",
  displayName: "Lenovo Legion Go 83E1",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "vector_xray",
  supportsHidOverlay: true,
  supportsTfSlot: true,
  tfSlotPlacement: "top_edge",
  hidLayout: {
    ls: { cx: 31.0, cy: 33.0, r: 8.8 },
    rs: { cx: 256.0, cy: 56.5, r: 8.6 },
    trackpads: { rp: LEGION_GO_RIGHT_TP },
    dpad: { cx: 33.5, cy: 64.0, armLen: 6.2, armThick: 4.2 },
    abxy: { cx: 261.0, cy: 32.0, spread: 7.1, btnR: 3.0 },
    shoulders: { l2X: 14, l1X: 38, r1X: 236, r2X: 256, y: -5.2 },
    systemButtons: LEGION_GO_BEZEL_BTNS,
    backPaddles: [
      { id: "Y1", label: "Y1", maskExpr: "L4", x: 41.5, y: 44.0, w: 12.5, h: 8.8 },
      { id: "Y2", label: "Y2", maskExpr: "L5", x: 41.5, y: 55.2, w: 12.5, h: 8.8 },
      { id: "Y3", label: "Y3", maskExpr: "R4", x: 238.0, y: 41.0, w: 12.5, h: 8.8 },
      { id: "M3", label: "M3", maskExpr: "R5", x: 238.0, y: 63.8, w: 12.5, h: 8.8 },
    ],
  },
  fans: [
    {
      id: "fan1",
      cx: 191.0,
      cy: 34.5,
      r: 16.2,
      holeR: 14.6,
      hubR: 6.6,
      rotorStyle: "shrouded_thin",
      bladeTone: "obsidian_lcp",
      shroudRingR: 15.4,
      hideBalanceDot: true,
      sweepSign: 1,
      cutSide: "circle",
      housingPath:
        "M 173.0 15.0 L 208.5 15.0 L 209.6 34.5 C 209.6 45.6 201.4 53.0 191.0 53.0 C 179.8 53.0 172.2 45.2 172.2 34.5 L 172.2 19.8 Z",
      foamBarRect: { x: 173.4, y: 14.6, w: 34.6, h: 2.2 },
      screwEars: [
        { cx: 210.2, cy: 19.0, r: 1.35 },
        { cx: 207.6, cy: 48.2, r: 1.35 },
        { cx: 173.2, cy: 47.6, r: 1.35 },
      ],
      bladeCount: 79,
      direction: "cw",
      voluteSide: "right",
      bounds: { x: 171.8, y: 14.6, w: 39.8, h: 38.8 },
      exhaust: { x1: 173.0, x2: 208.0, spread: 6, y: 4 },
    },
  ],
  battery: {
    path: roundedPolyPath([[96, 61], [226, 61], [226, 102], [96, 102]], 2.4),
    fillX: 96,
    fillW: 130,
    y1: 61,
    y2: 102,
    stepY: null,
    meniscusX1: 96.8,
    meniscusUpperX2: 225.2,
    meniscusLowerX2: 225.2,
    limitX1: 96.8,
    limitUpperX2: 225.2,
    limitLowerX2: 225.2,
    labelX: 161,
    labelY: 85.5,
    cellSeamXs: [161.0],
    cloud: { cx: 161, cy: 81.5, rx: 48, ry: 17 },
  },
  ssd: {
    x: 68.0,
    y1: 62.0,
    w: 21.0,
    h: 39.0,
    labelX: 78.5,
    labelY: 84.5,
    cloud: { cx: 78.5, cy: 81.5, rx: 13, ry: 17 },
  },
  apu: {
    frame: { x: 100.0, y: 23.0, w: 23.0, h: 17.5 },
    cloud: { cx: 111.5, cy: 31.8, rx: 20, ry: 15 },
  },
  ram: {
    frame: { x: 127.0, y: 23.5, w: 15.0, h: 16.5 },
  },
  wifi: {
    frame: { x: 74.0, y: 25.0, w: 18.0, h: 12.5 },
    cloud: { cx: 83.0, cy: 31.2, rx: 12, ry: 9 },
  },
  bounds: {
    battery: { x: 95.0, y: 60.0, w: 132.0, h: 43.0 },
    fan: { x: 171.8, y: 14.6, w: 39.8, h: 38.8 },
    apu: { x: 99.0, y: 22.0, w: 25.0, h: 19.5 },
    ram: { x: 126.0, y: 22.5, w: 17.0, h: 18.5 },
    wifi: { x: 73.0, y: 24.0, w: 20.0, h: 14.5 },
    nvme: { x: 67.0, y: 61.0, w: 23.0, h: 41.0 },
  },
  powerVeins: {
    usbPort: { cx: 116.0, cy: 6.2 },
    externalToApuPath: "M 116.0 6.2 L 116.0 23.0",
    externalToBatPath: "M 116.0 6.2 L 152.0 16.0 L 152.0 61.0",
    batteryToApuPath: "M 112.0 61.0 L 112.0 40.5",
    reversePowerPath: "M 116.0 23.0 L 116.0 6.2",
    usbcProbeRect: { x: 106.0, y: 1.5, w: 20.0, h: 11.0 },
    usbcHitRect: { x: 104.0, y: 0.0, w: 24.0, h: 14.0 },
    overviewHitRect: { x: 96.0, y: 61.0, w: 130.0, h: 41.0 },
  },
  vectorChassis: {
    theme: "shadow_legion",
    trackpadRects: [LEGION_GO_RIGHT_TP],
    railSeamXs: [56.0, 236.0],
    chassisOutlinePath:
      "M 56.0 6.2 L 236.0 6.2 L 236.0 8.2 L 272.5 8.2 C 280.2 8.2 284.8 13.0 286.0 21.5 L 287.2 95.5 C 287.0 104.8 281.8 110.8 273.5 111.5 L 239.0 111.5 L 236.0 109.2 L 56.0 109.2 L 53.0 111.5 L 18.5 111.5 C 10.2 110.8 5.0 104.8 4.8 95.5 L 6.0 21.5 C 7.2 13.0 11.8 8.2 19.5 8.2 L 56.0 8.2 Z",
    fresnelRimPath:
      "M 57.2 7.6 L 234.8 7.6 L 234.8 9.6 L 271.8 9.6 C 278.6 9.6 283.0 14.0 284.2 22.0 L 285.4 95.0 C 285.2 103.4 280.4 109.0 272.8 109.8 L 239.4 109.8 L 236.4 107.6 L 55.6 107.6 L 52.6 109.8 L 19.2 109.8 C 11.6 109.0 6.8 103.4 6.6 95.0 L 7.8 22.0 C 9.0 14.0 13.4 9.6 20.2 9.6 L 57.2 9.6 Z",
    leftGripPlatePath:
      "M 56.0 8.2 L 19.5 8.2 C 11.8 8.2 7.2 13.0 6.0 21.5 L 4.8 95.5 C 5.0 104.8 10.2 110.8 18.5 111.5 L 53.0 111.5 L 56.0 109.2 Z",
    rightGripPlatePath:
      "M 236.0 8.2 L 272.5 8.2 C 280.2 8.2 284.8 13.0 286.0 21.5 L 287.2 95.5 C 287.0 104.8 281.8 110.8 273.5 111.5 L 239.0 111.5 L 236.0 109.2 Z",
    gripContourPaths: [
      "M 18.0 18.0 L 16.5 98.0",
      "M 274.0 18.0 L 275.5 98.0",
    ],
    bumperPaths: [
      "M 11.5 13.5 C 16.5 7.4 27.5 5.2 49.0 5.4 L 48.5 8.0 C 29.0 7.8 19.0 9.6 14.2 15.0 Z",
      "M 280.5 13.5 C 275.5 7.4 264.5 5.2 243.0 5.4 L 243.5 8.0 C 263.0 7.8 273.0 9.6 277.8 15.0 Z",
    ],
    triggerCapPaths: [
      "M 18.0 8.2 L 25.5 3.2 L 46.5 3.8 L 45.8 5.8 Z",
      "M 274.0 8.2 L 266.5 3.2 L 245.5 3.8 L 246.2 5.8 Z",
    ],
    topPowerBtnRect: { x: 64.0, y: 5.0, w: 9.0, h: 1.6 },
    topVolumeRockerRect: { x: 80.0, y: 5.0, w: 14.0, h: 1.6 },
    topAudioJack: { cx: 103.0, cy: 5.8, r: 2.0 },
    topPortRects: [
      { x: 111.5, y: 5.2, w: 9.0, h: 1.8 },
    ],
    tfSlotRect: { x: 152.0, y: 5.4, w: 13.8, h: 2.2 },
    centerExhaustVent: { x: 173.0, y: 5.2, w: 36.0, h: 1.8, slitCount: 11 },
    innerFramePath: "",
    bezelRect: { x: 56.0, y: 7.8, w: 180.0, h: 101.0 },
    screenRect: { x: 63.0, y: 12.8, w: 166.0, h: 90.0 },
    sticks: [
      { cx: 31.0, cy: 33.0, r: 8.8 },
      { cx: 256.0, cy: 56.5, r: 8.6 },
    ],
    stickHalo: "legion_rgb",
    dpad: { cx: 33.5, cy: 64.0, style: "cross" },
    abxy: { cx: 261.0, cy: 32.0, spread: 7.1 },
    bezelButtons: [
      LEGION_GO_BEZEL_BTNS.steam,
      LEGION_GO_BEZEL_BTNS.qam,
      LEGION_GO_BEZEL_BTNS.view,
      LEGION_GO_BEZEL_BTNS.menu,
    ],
    speakerGrilles: [
      { cx: 88.0, cy: 10.2, angleDeg: 0, slots: 4 },
      { cx: 218.0, cy: 10.2, angleDeg: 0, slots: 4 },
    ],
    wifiStyle: "onboard_rf_shield",
    heatpipePaths: [
      "M 103.0 31.5 L 154.0 31.5 C 166.0 31.5 170.0 16.2 180.0 16.2 L 207.0 16.2",
    ],
    finStacks: [
      { x: 173.0, y: 9.2, w: 36.0, h: 4.8, finCount: 22 },
    ],
    socStyle: "ryzen_phoenix",
    ramChips: [
      { x: 128.0, y: 24.5, w: 13.0, h: 6.8 },
      { x: 128.0, y: 32.2, w: 13.0, h: 6.8 },
    ],
    batteryCells: [
      { x: 98.2, y: 63.2, w: 61.2, h: 36.6 },
      { x: 162.6, y: 63.2, w: 61.2, h: 36.6 },
    ],
    vrmChokes: [],
    pcbTag: "LENOVO 83E1 · COLDFRONT · 49.2Wh",
    pcbTagY: 107.0,
  },
};

const LEGION_GO_S_BEZEL_BTNS = {
  steam: { x: 47.0, y: 16.5, w: 5.6, h: 5.6, rx: 2.8 },
  view: { x: 46.2, y: 25.5, w: 7.2, h: 3.2, rx: 1.6 },
  qam: { x: 239.4, y: 16.5, w: 5.6, h: 5.6, rx: 2.8 },
  menu: { x: 238.6, y: 25.5, w: 7.2, h: 3.2, rx: 1.6 },
} as const;

const LEGION_GO_S_MICRO_TP: VisualRect = { x: 244.75, y: 72.5, w: 11.5, h: 11.5 };

// Lenovo Legion Go S (83L3 / 83N6 / 8ARP1) — Verified against Lenovo Official HMM (p.22 Fig.1, p.32 Fig.10, p.33 Fig.11, p.35 Fig.13, p.49 Fig.33-34):
// Full-height side-by-side internal architecture: Front-Right Half = tall vertical 55.5Wh battery pack;
// Front-Upper-Left = single ColdFront blower fan + Ryzen Z2 Go / Z1E APU + vertical column of 4 soldered LPDDR5X chips + top onboard Wi-Fi;
// Front-Lower-Left = horizontal M.2 2242/2280 NVMe SSD directly below the ColdFront fan.
const LEGION_GO_S_PROFILE: DeviceVisualProfile = {
  kind: "generic_handheld",
  variant: "legion_go_s",
  displayName: "Lenovo Legion Go S 83N6",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "vector_xray",
  supportsHidOverlay: true,
  supportsTfSlot: true,
  tfSlotPlacement: "bottom_center",
  hidLayout: {
    ls: { cx: 31.5, cy: 33.5, r: 8.8 },
    rs: { cx: 250.5, cy: 58.0, r: 8.6 },
    trackpads: { rp: LEGION_GO_S_MICRO_TP },
    dpad: { cx: 40.0, cy: 63.0, armLen: 6.1, armThick: 4.1 },
    abxy: { cx: 258.5, cy: 32.5, spread: 7.1, btnR: 3.0 },
    shoulders: { l2X: 16, l1X: 39, r1X: 237, r2X: 256, y: -5.2 },
    systemButtons: LEGION_GO_S_BEZEL_BTNS,
    backPaddles: [
      { id: "Y1", label: "Y1", maskExpr: "L4_OR_L5", x: 41.0, y: 46.0, w: 13.5, h: 11.0 },
      { id: "Y2", label: "Y2", maskExpr: "R4_OR_R5", x: 237.5, y: 46.0, w: 13.5, h: 11.0 },
    ],
  },
  fans: [
    {
      id: "fan1",
      cx: 87.0,
      cy: 38.0,
      r: 15.6,
      holeR: 14.1,
      hubR: 6.3,
      rotorStyle: "shrouded_thin",
      bladeTone: "obsidian_lcp",
      shroudRingR: 14.8,
      hideBalanceDot: true,
      sweepSign: -1,
      cutSide: "circle",
      housingPath:
        "M 72.5 19.6 L 103.8 19.6 L 104.8 38.0 C 104.8 48.6 97.2 55.6 87.0 55.6 C 76.4 55.6 69.2 48.2 69.2 38.0 C 69.2 29.8 70.6 23.6 72.5 19.6 Z",
      foamBarRect: { x: 73.2, y: 19.2, w: 30.0, h: 2.1 },
      screwEars: [
        { cx: 71.2, cy: 21.8, r: 1.3 },
        { cx: 104.6, cy: 22.4, r: 1.3 },
        { cx: 79.4, cy: 55.4, r: 1.3 },
      ],
      bladeCount: 65,
      direction: "ccw",
      voluteSide: "left",
      bounds: { x: 69.0, y: 19.2, w: 37.0, h: 37.6 },
      exhaust: { x1: 82.0, x2: 114.0, spread: 6, y: 5 },
    },
  ],
  battery: {
    path: roundedPolyPath([[156, 18], [224, 18], [224, 101], [156, 101]], 2.4),
    fillX: 156,
    fillW: 68,
    y1: 18,
    y2: 101,
    stepY: null,
    meniscusX1: 156.8,
    meniscusUpperX2: 223.2,
    meniscusLowerX2: 223.2,
    limitX1: 156.8,
    limitUpperX2: 223.2,
    limitLowerX2: 223.2,
    labelX: 190,
    labelY: 63.5,
    cellSeamXs: [190.0],
    cloud: { cx: 190, cy: 59.5, rx: 28, ry: 34 },
  },
  ssd: {
    x: 70.0,
    y1: 73.0,
    w: 74.0,
    h: 19.0,
    labelX: 107.0,
    labelY: 85.2,
    style: "m2_2280_horizontal",
    cloud: { cx: 107.0, cy: 82.5, rx: 32, ry: 11 },
  },
  apu: {
    frame: { x: 111.0, y: 29.0, w: 21.0, h: 17.5 },
    cloud: { cx: 121.5, cy: 37.8, rx: 18, ry: 14 },
  },
  ram: {
    frame: { x: 136.5, y: 26.5, w: 11.5, h: 24.0 },
  },
  wifi: {
    frame: { x: 114.0, y: 13.5, w: 19.0, h: 9.5 },
    cloud: { cx: 123.5, cy: 18.2, rx: 11, ry: 7 },
  },
  bounds: {
    battery: { x: 155.0, y: 17.0, w: 70.0, h: 85.0 },
    fan: { x: 69.0, y: 19.2, w: 37.0, h: 37.6 },
    apu: { x: 110.0, y: 28.0, w: 23.0, h: 19.5 },
    ram: { x: 135.5, y: 25.5, w: 13.5, h: 26.0 },
    wifi: { x: 113.0, y: 12.5, w: 21.0, h: 11.5 },
    nvme: { x: 69.0, y: 72.0, w: 76.0, h: 21.0 },
  },
  powerVeins: {
    usbPort: { cx: 64.1, cy: 7.4 },
    externalToApuPath: "M 64.1 7.4 L 64.1 62.0 L 121.5 62.0 L 121.5 46.5",
    externalToBatPath: "M 64.1 7.4 L 64.1 65.5 L 156.0 65.5",
    batteryToApuPath: "M 156.0 56.0 L 121.5 56.0 L 121.5 46.5",
    reversePowerPath: "M 121.5 46.5 L 121.5 62.0 L 64.1 62.0 L 64.1 7.4",
    usbcProbeRect: { x: 58.0, y: 2.5, w: 23.0, h: 10.5 },
    usbcHitRect: { x: 56.0, y: 0.0, w: 27.0, h: 14.5 },
    overviewHitRect: { x: 156.0, y: 18.0, w: 68.0, h: 83.0 },
  },
  vectorChassis: {
    theme: "nebula_legion_gos",
    trackpadRects: [LEGION_GO_S_MICRO_TP],
    chassisOutlinePath:
      "M 46.0 7.6 L 246.0 7.6 C 266.0 7.8 279.0 15.6 284.5 30.0 C 288.5 44.0 288.5 74.0 283.5 91.5 C 278.5 103.8 266.5 109.2 248.0 109.4 L 44.0 109.4 C 25.5 109.2 13.5 103.8 8.5 91.5 C 3.5 74.0 3.5 44.0 7.5 30.0 C 13.0 15.6 26.0 7.8 46.0 7.6 Z",
    fresnelRimPath:
      "M 47.0 9.0 L 245.0 9.0 C 264.2 9.2 277.0 16.6 282.5 30.6 C 286.4 44.2 286.4 73.6 281.6 90.8 C 276.8 102.4 265.4 107.6 247.5 107.8 L 44.5 107.8 C 26.6 107.6 15.2 102.4 10.4 90.8 C 5.6 73.6 5.6 44.2 9.5 30.6 C 15.0 16.6 27.8 9.2 47.0 9.0 Z",
    leftGripPlatePath:
      "M 58.0 7.8 L 46.0 7.8 C 26.2 8.0 13.2 15.8 7.6 30.0 C 3.6 44.0 3.6 74.0 8.6 91.4 C 13.6 103.6 25.6 109.0 44.0 109.2 L 58.0 109.2 Z",
    rightGripPlatePath:
      "M 234.0 7.8 L 246.0 7.8 C 265.8 8.0 278.8 15.8 284.4 30.0 C 288.4 44.0 288.4 74.0 283.4 91.4 C 278.4 103.6 266.4 109.0 248.0 109.2 L 234.0 109.2 Z",
    gripContourPaths: [
      "M 54.0 12.0 C 48.5 40.0 48.5 76.0 54.0 105.0",
      "M 238.0 12.0 C 243.5 40.0 243.5 76.0 238.0 105.0",
    ],
    bumperPaths: [
      "M 16.5 16.0 C 22.8 8.8 34.5 6.0 51.5 6.4 L 50.8 8.8 C 35.5 8.4 24.8 11.0 18.8 17.4 Z",
      "M 275.5 16.0 C 269.2 8.8 257.5 6.0 240.5 6.4 L 241.2 8.8 C 256.5 8.4 267.2 11.0 273.2 17.4 Z",
    ],
    triggerCapPaths: [
      "M 23.0 10.2 C 29.5 5.4 38.8 4.2 48.2 5.4 L 47.4 7.2 Z",
      "M 269.0 10.2 C 262.5 5.4 253.2 4.2 243.8 5.4 L 244.6 7.2 Z",
    ],
    topPortRects: [
      { x: 60.2, y: 6.4, w: 7.8, h: 1.8 },
      { x: 71.2, y: 6.4, w: 7.8, h: 1.8 },
    ],
    centerExhaustVent: { x: 84.0, y: 6.4, w: 32.0, h: 1.8, slitCount: 10 },
    topVolumeRockerRect: { x: 156.0, y: 6.2, w: 14.0, h: 1.6 },
    topAudioJack: { cx: 184.0, cy: 7.0, r: 2.0 },
    topPowerBtnRect: { x: 198.0, y: 6.2, w: 9.0, h: 1.6 },
    innerFramePath: "",
    bezelRect: { x: 58.0, y: 8.6, w: 176.0, h: 98.4 },
    screenRect: { x: 67.0, y: 14.8, w: 158.0, h: 84.0 },
    sticks: [
      { cx: 31.5, cy: 33.5, r: 8.8 },
      { cx: 250.5, cy: 58.0, r: 8.6 },
    ],
    stickHalo: "legion_rgb",
    dpad: { cx: 40.0, cy: 63.0, style: "dish_cross" },
    abxy: { cx: 258.5, cy: 32.5, spread: 7.1 },
    bezelButtons: [
      LEGION_GO_S_BEZEL_BTNS.steam,
      LEGION_GO_S_BEZEL_BTNS.view,
      LEGION_GO_S_BEZEL_BTNS.qam,
      LEGION_GO_S_BEZEL_BTNS.menu,
    ],
    speakerGrilles: [
      { cx: 43.0, cy: 93.5, angleDeg: 0, slots: 4 },
      { cx: 249.0, cy: 93.5, angleDeg: 0, slots: 4 },
    ],
    wifiStyle: "onboard_rf_shield",
    heatpipePaths: [
      "M 78.0 16.2 L 104.0 16.2 C 110.0 16.2 112.0 34.0 118.0 34.0 L 130.0 34.0",
      "M 80.0 19.4 L 105.0 19.4 C 111.0 19.4 113.0 38.5 119.0 38.5 L 130.0 38.5",
    ],
    finStacks: [
      { x: 74.0, y: 9.8, w: 34.0, h: 4.6, finCount: 20 },
    ],
    socStyle: "ryzen_phoenix",
    ramChips: [
      { x: 137.5, y: 27.5, w: 9.5, h: 4.8 },
      { x: 137.5, y: 33.2, w: 9.5, h: 4.8 },
      { x: 137.5, y: 38.9, w: 9.5, h: 4.8 },
      { x: 137.5, y: 44.6, w: 9.5, h: 4.8 },
    ],
    batteryCells: [
      { x: 158.0, y: 20.2, w: 30.8, h: 78.6 },
      { x: 191.2, y: 20.2, w: 30.8, h: 78.6 },
    ],
    vrmChokes: [],
    pcbTag: "LENOVO 83N6 · COLDFRONT · 55.5Wh",
    pcbTagY: 105.0,
  },
};

const ZOTAC_ZONE_BEZEL_BTNS = {
  view: { x: 52.0, y: 18.5, w: 6.2, h: 3.0, rx: 1.4 },
  steam: { x: 52.0, y: 28.0, w: 6.2, h: 3.0, rx: 1.4 },
  menu: { x: 233.8, y: 18.5, w: 6.2, h: 3.0, rx: 1.4 },
  qam: { x: 233.8, y: 28.0, w: 6.2, h: 3.0, rx: 1.4 },
} as const;

const ZOTAC_ZONE_LP: VisualRect = { x: 14.5, y: 71.5, w: 18.5, h: 18.5 };
const ZOTAC_ZONE_RP: VisualRect = { x: 259.0, y: 71.5, w: 18.5, h: 18.5 };

// ZOTAC GAMING ZONE (G1A1W) — Verified against TechPowerUp Disassembly photos (disassembly-01.jpg, 04.jpg, motherboard.jpg):
// Full-height side-by-side internal architecture: Front-Left Half = tall vertical 48.51Wh 3-cell battery pack;
// Front-Center-Right = single large blower fan + motherboard (top soldered Intel AX210 Wi-Fi RF shield, Ryzen 7 8840U APU, single vertical column of 4 Micron LPDDR5X chips);
// Front-Far-Right = full-length vertical M.2 2280 NVMe SSD tucked top-to-bottom between the blower fan and right controller PCB.
const ZOTAC_ZONE_PROFILE: DeviceVisualProfile = {
  kind: "generic_handheld",
  variant: "zotac_zone",
  displayName: "ZOTAC GAMING ZONE G1A1W",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "vector_xray",
  supportsHidOverlay: true,
  supportsTfSlot: true,
  tfSlotPlacement: "bottom_right",
  hidLayout: {
    ls: { cx: 43.5, cy: 55.5, r: 8.4 },
    rs: { cx: 248.5, cy: 55.5, r: 8.4 },
    trackpads: { lp: ZOTAC_ZONE_LP, rp: ZOTAC_ZONE_RP },
    dpad: { cx: 28.5, cy: 29.5, armLen: 5.8, armThick: 4.0 },
    abxy: { cx: 263.5, cy: 29.5, spread: 6.8, btnR: 2.9 },
    shoulders: { l2X: 16, l1X: 39, r1X: 237, r2X: 256, y: -5.2 },
    systemButtons: ZOTAC_ZONE_BEZEL_BTNS,
    backPaddles: [
      { id: "M1", label: "M1", maskExpr: "R4_OR_R5", x: 232.0, y: 39.0, w: 13.0, h: 10.5 },
      { id: "M2", label: "M2", maskExpr: "L4_OR_L5", x: 47.0, y: 39.0, w: 13.0, h: 10.5 },
    ],
  },
  fans: [
    {
      id: "fan1",
      cx: 178.0,
      cy: 41.0,
      r: 16.0,
      holeR: 14.4,
      hubR: 6.3,
      rotorStyle: "shrouded_thin",
      bladeTone: "obsidian_lcp",
      shroudRingR: 15.1,
      hideBalanceDot: true,
      sweepSign: 1,
      cutSide: "circle",
      housingPath:
        "M 160.8 22.4 L 194.6 22.4 L 196.0 41.0 C 196.0 51.6 188.4 58.8 178.0 58.8 C 167.2 58.8 159.8 51.2 159.8 41.0 L 159.8 26.8 Z",
      foamBarRect: { x: 161.2, y: 22.0, w: 33.0, h: 2.1 },
      screwEars: [
        { cx: 195.8, cy: 25.4, r: 1.3 },
        { cx: 194.2, cy: 54.4, r: 1.3 },
        { cx: 161.0, cy: 53.6, r: 1.3 },
      ],
      bladeCount: 63,
      direction: "cw",
      voluteSide: "right",
      bounds: { x: 159.5, y: 22.0, w: 37.8, h: 37.6 },
      exhaust: { x1: 160.0, x2: 194.0, spread: 6, y: 6 },
    },
  ],
  battery: {
    path: roundedPolyPath([[68, 18], [126, 18], [126, 101], [68, 101]], 2.3),
    fillX: 68,
    fillW: 58,
    y1: 18,
    y2: 101,
    stepY: null,
    meniscusX1: 68.8,
    meniscusUpperX2: 125.2,
    meniscusLowerX2: 125.2,
    limitX1: 68.8,
    limitUpperX2: 125.2,
    limitLowerX2: 125.2,
    labelX: 97,
    labelY: 63.5,
    cloud: { cx: 97, cy: 59.5, rx: 26, ry: 34 },
  },
  ssd: {
    x: 202.0,
    y1: 20.0,
    w: 20.0,
    h: 74.0,
    labelX: 212.0,
    labelY: 60.0,
    cloud: { cx: 212.0, cy: 57.0, rx: 12, ry: 28 },
  },
  apu: {
    frame: { x: 147.0, y: 65.0, w: 22.0, h: 17.5 },
    cloud: { cx: 158.0, cy: 73.8, rx: 19, ry: 14 },
  },
  ram: {
    frame: { x: 132.5, y: 62.0, w: 11.0, h: 24.0 },
  },
  wifi: {
    frame: { x: 135.0, y: 13.5, w: 17.0, h: 10.0 },
    cloud: { cx: 143.5, cy: 18.5, rx: 11, ry: 8 },
  },
  bounds: {
    battery: { x: 67.0, y: 17.0, w: 60.0, h: 85.0 },
    fan: { x: 159.5, y: 22.0, w: 37.8, h: 37.6 },
    apu: { x: 146.0, y: 64.0, w: 24.0, h: 19.5 },
    ram: { x: 131.5, y: 61.0, w: 13.0, h: 26.0 },
    wifi: { x: 134.0, y: 12.5, w: 19.0, h: 12.0 },
    nvme: { x: 201.0, y: 19.0, w: 22.0, h: 76.0 },
  },
  powerVeins: {
    usbPort: { cx: 130.0, cy: 7.8 },
    externalToApuPath: "M 130.0 7.8 L 130.0 54.0 L 158.0 54.0 L 158.0 65.0",
    externalToBatPath: "M 130.0 7.8 L 130.0 18.0 L 126.0 24.0",
    batteryToApuPath: "M 126.0 91.0 L 158.0 91.0 L 158.0 82.5",
    reversePowerPath: "M 158.0 65.0 L 158.0 54.0 L 130.0 54.0 L 130.0 7.8",
    usbcProbeRect: { x: 120.0, y: 2.0, w: 20.0, h: 11.5 },
    usbcHitRect: { x: 118.0, y: 0.0, w: 24.0, h: 15.0 },
    overviewHitRect: { x: 68.0, y: 18.0, w: 58.0, h: 83.0 },
  },
  vectorChassis: {
    theme: "gunmetal_zotac",
    trackpadRects: [ZOTAC_ZONE_LP, ZOTAC_ZONE_RP],
    frontCamera: { cx: 211.0, cy: 90.0, r: 1.45 },
    chassisOutlinePath:
      "M 46.0 8.2 L 246.0 8.2 L 268.0 11.8 L 281.0 23.5 L 286.0 70.0 L 281.0 95.5 L 268.0 107.8 L 246.0 109.2 L 232.0 106.2 L 60.0 106.2 L 46.0 109.2 L 24.0 107.8 L 11.0 95.5 L 6.0 70.0 L 11.0 23.5 L 24.0 11.8 Z",
    fresnelRimPath:
      "M 46.8 9.6 L 245.2 9.6 L 266.8 13.0 L 279.2 24.2 L 284.2 69.8 L 279.2 94.6 L 266.8 106.2 L 245.5 107.6 L 232.2 104.8 L 59.8 104.8 L 46.5 107.6 L 25.2 106.2 L 12.8 94.6 L 7.8 69.8 L 12.8 24.2 L 25.2 13.0 Z",
    leftGripPlatePath:
      "M 60.0 8.4 L 46.0 8.4 L 24.0 11.8 L 11.0 23.5 L 6.0 70.0 L 11.0 95.5 L 24.0 107.8 L 46.0 109.2 L 60.0 106.2 Z",
    rightGripPlatePath:
      "M 232.0 8.4 L 246.0 8.4 L 268.0 11.8 L 281.0 23.5 L 286.0 70.0 L 281.0 95.5 L 268.0 107.8 L 246.0 109.2 L 232.0 106.2 Z",
    gripContourPaths: [
      "M 59.5 10.0 L 55.0 56.0 L 59.5 105.0",
      "M 232.5 10.0 L 237.0 56.0 L 232.5 105.0",
    ],
    bumperPaths: [
      "M 15.0 18.0 L 23.5 9.6 L 49.0 6.8 L 48.6 9.2 L 25.2 11.8 L 17.5 19.4 Z",
      "M 277.0 18.0 L 268.5 9.6 L 243.0 6.8 L 243.4 9.2 L 266.8 11.8 L 274.5 19.4 Z",
    ],
    triggerCapPaths: [
      "M 21.5 11.4 L 30.0 4.8 L 47.0 5.4 L 46.2 7.4 Z",
      "M 270.5 11.4 L 262.0 4.8 L 245.0 5.4 L 245.8 7.4 Z",
    ],
    topPowerBtnRect: { x: 68.0, y: 6.8, w: 9.0, h: 1.6 },
    topVolumeRockerRect: { x: 85.0, y: 6.8, w: 13.5, h: 1.6 },
    topAudioJack: { cx: 112.0, cy: 7.6, r: 2.0 },
    topPortRects: [
      { x: 125.5, y: 7.0, w: 9.0, h: 1.8 },
    ],
    centerExhaustVent: { x: 160.0, y: 7.0, w: 34.0, h: 1.8, slitCount: 10 },
    innerFramePath: "",
    bezelRect: { x: 60.0, y: 9.6, w: 172.0, h: 96.2 },
    screenRect: { x: 70.0, y: 16.0, w: 152.0, h: 82.0 },
    sticks: [
      { cx: 43.5, cy: 55.5, r: 8.4 },
      { cx: 248.5, cy: 55.5, r: 8.4 },
    ],
    stickHalo: "zotac_dial",
    dpad: { cx: 28.5, cy: 29.5, style: "dish_cross" },
    abxy: { cx: 263.5, cy: 29.5, spread: 6.8 },
    bezelButtons: [
      ZOTAC_ZONE_BEZEL_BTNS.view,
      ZOTAC_ZONE_BEZEL_BTNS.steam,
      ZOTAC_ZONE_BEZEL_BTNS.menu,
      ZOTAC_ZONE_BEZEL_BTNS.qam,
    ],
    speakerGrilles: [
      { cx: 46.5, cy: 96.0, angleDeg: 0, slots: 4 },
      { cx: 245.5, cy: 96.0, angleDeg: 0, slots: 4 },
    ],
    wifiStyle: "onboard_rf_shield",
    heatpipePaths: [
      "M 155.0 70.0 L 155.0 18.0 L 190.0 18.0",
      "M 159.0 72.0 L 159.0 21.0 L 192.0 21.0",
    ],
    finStacks: [
      { x: 160.0, y: 11.2, w: 34.0, h: 4.5, finCount: 19 },
    ],
    socStyle: "ryzen_phoenix",
    ramChips: [
      { x: 133.5, y: 63.0, w: 9.0, h: 4.8 },
      { x: 133.5, y: 68.8, w: 9.0, h: 4.8 },
      { x: 133.5, y: 74.6, w: 9.0, h: 4.8 },
      { x: 133.5, y: 80.4, w: 9.0, h: 4.8 },
    ],
    batteryCells: [
      { x: 70.0, y: 20.2, w: 54.0, h: 25.0 },
      { x: 70.0, y: 47.0, w: 54.0, h: 25.0 },
      { x: 70.0, y: 73.8, w: 54.0, h: 25.0 },
    ],
    vrmChokes: [],
    pcbTag: "ZOTAC G1A1W · AMOLED · 48.5Wh",
    pcbTagY: 104.5,
  },
};

const AYANEO_NEXT_BEZEL_BTNS = {
  view: { x: 27.5, y: 84.5, w: 7.4, h: 3.4, rx: 1.7 },
  menu: { x: 39.5, y: 84.5, w: 7.4, h: 3.4, rx: 1.7 },
  steam: { x: 256.5, y: 84.5, w: 7.8, h: 3.4, rx: 1.7 },
  qam: { x: 242.5, y: 19.5, w: 7.2, h: 3.2, rx: 1.6 },
} as const;

const AYANEO_NEXT_AUX_PILL: BezelButtonSpec = {
  x: 244.5,
  y: 84.5,
  w: 7.4,
  h: 3.4,
  rx: 1.7,
};

// AYANEO NEXT / NEXT Pro — Verified against Tom's Hardware review ("The M.2 SSD is above the battery") & AYANEO 2021/NEXT chassis teardown:
// Front-Upper-Left = horizontal full-size M.2 2280 NVMe SSD directly above the battery;
// Front-Lower-Left = half-width rectangular 47Wh battery pack;
// Front-Right Half = large single 49-blade blower fan + wide top fin stack + Ryzen 7 5800U APU + LPDDR4x + Wi-Fi 6E module.
const AYANEO_NEXT_PROFILE: DeviceVisualProfile = {
  kind: "generic_handheld",
  variant: "ayaneo_next",
  displayName: "AYANEO NEXT",
  viewBox: STAGE_VIEWBOX,
  width: STAGE_VIEWBOX_WIDTH,
  height: STAGE_VIEWBOX_HEIGHT,
  renderMode: "vector_xray",
  supportsHidOverlay: true,
  supportsTfSlot: false,
  tfSlotPlacement: "none",
  hidLayout: {
    ls: { cx: 33.5, cy: 34.5, r: 8.6 },
    rs: { cx: 249.5, cy: 62.5, r: 8.6 },
    trackpads: null,
    dpad: { cx: 39.5, cy: 63.0, armLen: 6.0, armThick: 4.1 },
    abxy: { cx: 257.5, cy: 34.0, spread: 6.9, btnR: 2.9 },
    shoulders: { l2X: 17, l1X: 40, r1X: 236, r2X: 255, y: -5.2 },
    systemButtons: AYANEO_NEXT_BEZEL_BTNS,
    backPaddles: [],
  },
  fans: [
    {
      id: "fan1",
      cx: 198.0,
      cy: 42.0,
      r: 16.5,
      holeR: 14.8,
      hubR: 6.7,
      rotorStyle: "shrouded_thin",
      bladeTone: "silver_lcp",
      shroudRingR: 15.6,
      hideBalanceDot: true,
      sweepSign: 1,
      cutSide: "circle",
      housingPath:
        "M 178.4 22.6 L 216.4 22.6 L 217.6 42.0 C 217.6 53.2 209.2 60.6 198.0 60.6 C 186.4 60.6 178.2 52.8 178.2 42.0 Z",
      foamBarRect: { x: 178.8, y: 22.2, w: 37.2, h: 2.2 },
      screwEars: [
        { cx: 217.4, cy: 26.2, r: 1.35 },
        { cx: 214.8, cy: 56.4, r: 1.35 },
        { cx: 180.0, cy: 56.0, r: 1.35 },
      ],
      bladeCount: 67,
      direction: "cw",
      voluteSide: "right",
      bounds: { x: 178.0, y: 22.2, w: 40.8, h: 39.0 },
      exhaust: { x1: 176.0, x2: 214.0, spread: 6, y: 6 },
    },
  ],
  battery: {
    path: roundedPolyPath([[68, 44], [144, 44], [144, 101], [68, 101]], 2.4),
    fillX: 68,
    fillW: 76,
    y1: 44,
    y2: 101,
    stepY: null,
    meniscusX1: 68.8,
    meniscusUpperX2: 143.2,
    meniscusLowerX2: 143.2,
    limitX1: 68.8,
    limitUpperX2: 143.2,
    limitLowerX2: 143.2,
    labelX: 106,
    labelY: 76.5,
    cellSeamXs: [106.0],
    cloud: { cx: 106, cy: 72.5, rx: 32, ry: 22 },
  },
  ssd: {
    x: 68.0,
    y1: 18.0,
    w: 74.0,
    h: 19.0,
    labelX: 105.0,
    labelY: 30.2,
    style: "m2_2280_horizontal",
    cloud: { cx: 105.0, cy: 27.5, rx: 32, ry: 11 },
  },
  apu: {
    frame: { x: 151.0, y: 27.0, w: 21.0, h: 17.5 },
    cloud: { cx: 161.5, cy: 35.8, rx: 18, ry: 14 },
  },
  ram: {
    frame: { x: 151.5, y: 50.0, w: 20.0, h: 16.0 },
  },
  wifi: {
    frame: { x: 176.0, y: 72.0, w: 20.0, h: 14.0 },
    cloud: { cx: 186.0, cy: 79.0, rx: 12, ry: 10 },
  },
  bounds: {
    battery: { x: 67.0, y: 43.0, w: 78.0, h: 59.0 },
    fan: { x: 178.0, y: 22.2, w: 40.8, h: 39.0 },
    apu: { x: 150.0, y: 26.0, w: 23.0, h: 19.5 },
    ram: { x: 150.5, y: 49.0, w: 22.0, h: 18.0 },
    wifi: { x: 175.0, y: 71.0, w: 22.0, h: 16.0 },
    nvme: { x: 67.0, y: 17.0, w: 76.0, h: 21.0 },
  },
  powerVeins: {
    usbPort: { cx: 161.0, cy: 9.0 },
    externalToApuPath: "M 161.0 9.0 L 161.0 27.0",
    externalToBatPath: "M 161.0 9.0 L 147.0 16.0 L 147.0 48.0 L 144.0 48.0",
    batteryToApuPath: "M 144.0 46.0 L 147.5 46.0 L 147.5 36.0 L 151.0 36.0",
    reversePowerPath: "M 161.0 27.0 L 161.0 9.0",
    usbcProbeRect: { x: 151.0, y: 3.0, w: 20.0, h: 11.5 },
    usbcHitRect: { x: 149.0, y: 0.0, w: 24.0, h: 15.0 },
    overviewHitRect: { x: 68.0, y: 44.0, w: 76.0, h: 57.0 },
  },
  vectorChassis: {
    theme: "space_ayaneo",
    chassisOutlinePath:
      "M 48.0 9.2 L 244.0 9.2 C 264.5 9.2 278.5 16.8 284.2 31.2 C 289.2 45.2 289.2 73.2 283.8 90.0 C 278.5 102.6 266.2 108.6 250.5 108.6 C 241.5 108.6 235.5 106.0 226.0 106.0 L 66.0 106.0 C 56.5 106.0 50.5 108.6 41.5 108.6 C 25.8 108.6 13.5 102.6 8.2 90.0 C 2.8 73.2 2.8 45.2 7.8 31.2 C 13.5 16.8 27.5 9.2 48.0 9.2 Z",
    fresnelRimPath:
      "M 48.8 10.6 L 243.2 10.6 C 263.0 10.6 276.6 17.8 282.2 31.8 C 287.0 45.4 287.0 72.8 281.8 89.2 C 276.8 101.2 265.2 107.0 250.2 107.0 C 241.6 107.0 235.6 104.5 226.0 104.5 L 66.0 104.5 C 56.4 104.5 50.4 107.0 41.8 107.0 C 26.8 107.0 15.2 101.2 10.2 89.2 C 5.0 72.8 5.0 45.4 9.8 31.8 C 15.4 17.8 29.0 10.6 48.8 10.6 Z",
    leftGripPlatePath:
      "M 61.0 9.4 L 48.0 9.4 C 27.6 9.4 13.6 17.0 7.9 31.2 C 2.9 45.2 2.9 73.2 8.3 90.0 C 13.6 102.5 25.8 108.5 41.5 108.5 C 50.2 108.5 55.8 106.2 61.0 106.0 Z",
    rightGripPlatePath:
      "M 231.0 9.4 L 244.0 9.4 C 264.4 9.4 278.4 17.0 284.1 31.2 C 289.1 45.2 289.1 73.2 283.7 90.0 C 278.4 102.5 266.2 108.5 250.5 108.5 C 241.8 108.5 236.2 106.2 231.0 106.0 Z",
    gripContourPaths: [
      "M 57.5 13.0 C 53.0 42.0 53.0 74.0 57.5 103.5",
      "M 234.5 13.0 C 239.0 42.0 239.0 74.0 234.5 103.5",
    ],
    bumperPaths: [
      "M 17.5 17.5 C 23.8 10.4 35.2 7.8 52.0 8.0 L 51.4 10.4 C 36.2 10.2 25.6 12.6 19.6 18.8 Z",
      "M 274.5 17.5 C 268.2 10.4 256.8 7.8 240.0 8.0 L 240.6 10.4 C 255.8 10.2 266.4 12.6 272.4 18.8 Z",
    ],
    triggerCapPaths: [
      "M 24.0 11.6 C 30.2 6.8 39.2 5.8 48.5 7.0 L 47.8 8.8 Z",
      "M 268.0 11.6 C 261.8 6.8 252.8 5.8 243.5 7.0 L 244.2 8.8 Z",
    ],
    topPowerBtnRect: { x: 74.0, y: 8.0, w: 10.0, h: 1.6 },
    topVolumeRockerRect: { x: 92.0, y: 8.0, w: 14.0, h: 1.6 },
    topAudioJack: { cx: 118.0, cy: 8.8, r: 2.0 },
    topPortRects: [
      { x: 156.7, y: 8.2, w: 8.6, h: 1.8 },
    ],
    centerExhaustVent: { x: 174.0, y: 8.2, w: 42.0, h: 1.8, slitCount: 11 },
    innerFramePath: "",
    bezelRect: { x: 61.0, y: 10.0, w: 170.0, h: 95.5 },
    screenRect: { x: 70.0, y: 16.5, w: 152.0, h: 82.0 },
    sticks: [
      { cx: 33.5, cy: 34.5, r: 8.6 },
      { cx: 249.5, cy: 62.5, r: 8.6 },
    ],
    stickHalo: "satin_ring",
    dpad: { cx: 39.5, cy: 63.0, style: "cross" },
    abxy: { cx: 257.5, cy: 34.0, spread: 6.9 },
    bezelButtons: [
      AYANEO_NEXT_BEZEL_BTNS.view,
      AYANEO_NEXT_BEZEL_BTNS.menu,
      AYANEO_NEXT_AUX_PILL,
      AYANEO_NEXT_BEZEL_BTNS.steam,
      AYANEO_NEXT_BEZEL_BTNS.qam,
    ],
    speakerGrilles: [
      { cx: 92.0, cy: 103.2, angleDeg: 0, slots: 4 },
      { cx: 200.0, cy: 103.2, angleDeg: 0, slots: 4 },
    ],
    heatpipePaths: [
      "M 157.0 33.0 L 172.0 33.0 C 176.0 33.0 178.0 18.0 184.0 18.0 L 212.0 18.0",
      "M 157.0 37.5 L 173.0 37.5 C 177.0 37.5 179.0 21.0 186.0 21.0 L 214.0 21.0",
    ],
    finStacks: [
      { x: 174.0, y: 11.8, w: 42.0, h: 4.8, finCount: 22 },
    ],
    socStyle: "generic_bga",
    ramChips: [
      { x: 152.5, y: 51.0, w: 8.4, h: 6.4 },
      { x: 162.1, y: 51.0, w: 8.4, h: 6.4 },
      { x: 152.5, y: 58.6, w: 8.4, h: 6.4 },
      { x: 162.1, y: 58.6, w: 8.4, h: 6.4 },
    ],
    batteryCells: [
      { x: 70.2, y: 46.2, w: 34.6, h: 52.6 },
      { x: 107.2, y: 46.2, w: 34.6, h: 52.6 },
    ],
    vrmChokes: [],
    pcbTag: "AYANEO NEXT · 5800U · 47Wh",
    pcbTagY: 103.8,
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
      { id: "M1", label: "M1", maskExpr: "R4_OR_R5", x: 236.0, y: 50, w: 15.5, h: 12.0 },
      { id: "M2", label: "M2", maskExpr: "L4_OR_L5", x: 40.5, y: 50, w: 15.5, h: 12.0 },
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
  // G1-G5 Gate: Claw 7 AI+ (A2VM / MS-1T42, 7" 54.5Wh) & Claw A8 (BZ2EM / MS-1T8K, AMD Z2E)
  // must NEVER be hijacked by `a2vm` into Claw 8 AI+ (MS-1T52, 8" Sandstorm 80Wh).
  if (lower.includes("claw 7") || lower.includes("ms-1t42") || lower.includes("claw a8") || lower.includes("ms-1t8k") || lower.includes("bz2em")) {
    return "generic_handheld";
  }
  if (lower.includes("claw 8") || lower.includes("ms-1t52") || lower.includes("a2vm")) {
    return "msi_claw_8";
  }
  if (lower.includes("claw a1m") || lower.includes("ms-1t41")) {
    return "msi_claw_a1m";
  }
  // G1-G5 Gate: ROG Xbox Ally X (RC73XA, 80Wh Strix Point) vs ROG Xbox Ally (RC73YA, 60Wh Ryzen Z2 A)
  if (lower.includes("rc73ya")) {
    return "rog_xbox_ally";
  }
  if (lower.includes("rog xbox ally x") || lower.includes("rc73xa")) {
    return "rog_xbox_ally_x";
  }
  if (lower.includes("rog xbox ally")) {
    return "rog_xbox_ally";
  }
  if (lower.includes("rog ally x") || lower.includes("rc72la") || lower.includes("rc72l")) {
    return "rog_ally_x";
  }
  if (lower.includes("rog ally") || lower.includes("rc71l")) {
    return "rog_ally";
  }
  // Lenovo Legion Go S (83L3 / 83N6 / 8ARP1) vs Legion Go 1st Gen (83E1 / 8APU1);
  // G1-G5 Gate: Legion Go 2 (83N0 / 83N1 / 8ASP2 / 8AHP2) remains isolated on generic_handheld.
  if (lower.includes("legion go s") || lower.includes("83l3") || lower.includes("83n6") || lower.includes("8arp1")) {
    return "legion_go_s";
  }
  const isLegionGo2 =
    lower.includes("legion go 2") ||
    lower.includes("83n0") ||
    lower.includes("83n1") ||
    lower.includes("8asp2") ||
    lower.includes("8ahp2");
  if (!isLegionGo2 && (lower.includes("83e1") || lower.includes("8apu1") || lower.includes("legion go"))) {
    return "legion_go";
  }
  if (lower.includes("zotac zone") || lower.includes("zotac gaming zone") || lower.includes("g1a1w")) {
    return "zotac_zone";
  }
  if (lower.includes("ayaneo next") && !lower.includes("next 2") && !lower.includes("next ii")) {
    return "ayaneo_next";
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
  const cleanName = typeof model === "string" && model.trim() ? model.trim() : "";
  const lower = cleanName.toLowerCase();
  const variant = resolveDeviceVisualVariant(model);
  if (variant === "steam_deck") {
    const deckStyle = deckStyleOverride ?? readSteamDeckStyle();
    if (deckStyle !== "dark_xray") {
      return STEAM_DECK_PROFILE;
    }
    if (lower.includes("jupiter") || lower.includes("steam deck lcd")) {
      return STEAM_DECK_JUPITER_DARK_PROFILE;
    }
    if (lower.includes("galileo") || lower.includes("oled")) {
      return {
        ...STEAM_DECK_DARK_PROFILE,
        vectorChassis: {
          ...STEAM_DECK_DARK_PROFILE.vectorChassis!,
          pcbTag: "VALVE · GALILEO · 50Wh",
        },
      };
    }
    return STEAM_DECK_DARK_PROFILE;
  }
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
    return {
      ...ROG_XBOX_ALLY_X_PROFILE,
      displayName: cleanName || ROG_XBOX_ALLY_X_PROFILE.displayName,
    };
  }
  if (variant === "rog_xbox_ally") {
    return {
      ...ROG_XBOX_ALLY_PROFILE,
      displayName: cleanName || ROG_XBOX_ALLY_PROFILE.displayName,
    };
  }
  if (variant === "rog_ally_x") {
    return {
      ...ROG_ALLY_X_PROFILE,
      displayName: cleanName || ROG_ALLY_X_PROFILE.displayName,
    };
  }
  if (variant === "rog_ally") {
    return {
      ...ROG_ALLY_PROFILE,
      displayName: cleanName || ROG_ALLY_PROFILE.displayName,
    };
  }
  if (variant === "legion_go") {
    return {
      ...LEGION_GO_PROFILE,
      displayName: cleanName || LEGION_GO_PROFILE.displayName,
    };
  }
  if (variant === "legion_go_s") {
    return {
      ...LEGION_GO_S_PROFILE,
      displayName: cleanName || LEGION_GO_S_PROFILE.displayName,
    };
  }
  if (variant === "zotac_zone") {
    return {
      ...ZOTAC_ZONE_PROFILE,
      displayName: cleanName || ZOTAC_ZONE_PROFILE.displayName,
    };
  }
  if (variant === "ayaneo_next") {
    return {
      ...AYANEO_NEXT_PROFILE,
      displayName: cleanName || AYANEO_NEXT_PROFILE.displayName,
    };
  }
  const slotless = isSlotlessHandheldModel(model);
  if (slotless) {
    return {
      ...GENERIC_HANDHELD_BASE,
      supportsTfSlot: false,
      tfSlotPlacement: "none",
      displayName: cleanName || "Handheld PC",
    };
  }
  // MSI Claw 7 AI+ (MS-1T42) & MSI Claw A8 (BZ2EM / MS-1T8K): top-left microSD slot
  if (lower.includes("claw 7") || lower.includes("ms-1t42") || lower.includes("claw a8") || lower.includes("ms-1t8k") || lower.includes("bz2em")) {
    return {
      ...GENERIC_HANDHELD_BASE,
      supportsTfSlot: true,
      tfSlotPlacement: "top_edge",
      displayName: cleanName || "MSI Claw",
      vectorChassis: {
        ...GENERIC_HANDHELD_BASE.vectorChassis!,
        tfSlotRect: { x: 62.0, y: 8.6, w: 13.8, h: 2.2 },
      },
    };
  }
  return {
    ...GENERIC_HANDHELD_BASE,
    supportsTfSlot: true,
    tfSlotPlacement: "bottom_right",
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
  const count = Math.max(5, Math.min(96, Math.round(bladeCount)));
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
  const count = Math.max(8, Math.min(96, Math.round(bladeCount)));
  const effSweep = count >= 60 ? sweepRad * 0.76 : sweepRad;
  const rMid = count >= 60 ? rInner + (rOuter - rInner) * 0.55 : (rInner + rOuter) * 0.5;
  const midRatio = count >= 60 ? 0.56 : 0.36;
  const paths: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const a0 = (i / count) * Math.PI * 2;
    const aMid = a0 + effSweep * midRatio;
    const aTip = a0 + effSweep;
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
