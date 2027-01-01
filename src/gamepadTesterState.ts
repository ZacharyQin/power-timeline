import { Effect, SubscriptionRef } from "effect";
import { useSyncExternalStore } from "react";
export const GAMEPAD_BTN = {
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
  SHARE: 1 << 23,
  SL_L: 1 << 24,
  SR_L: 1 << 25,
  SL_R: 1 << 26,
  SR_R: 1 << 27,
  CC: 1 << 28,
} as const;
import type { GamepadCapabilities, GamepadDeviceInfo, GamepadKind, GamepadLiveFrame,
  GamepadMotorArch, GamepadPadReading, HandheldGamepadModel } from "./types";

export const CIRCULARITY_BINS = 72;
export const UNLOCK_HOLD_MS = 1200;
export const REST_DWELL_MS = 300;
export const REST_STILL_DELTA = 0.012;
export const REST_MAX_RADIUS = 0.35;
export const DEADZONE_PRESETS = [0.05, 0.1, 0.15, 0.2] as const;

export const UNLOCK_COMBO_PRIMARY = GAMEPAD_BTN.VIEW | GAMEPAD_BTN.MENU;
export const UNLOCK_COMBO_ALT = GAMEPAD_BTN.L1 | GAMEPAD_BTN.R1 | GAMEPAD_BTN.B;
export const UNLOCK_COMBO_JOYCON_L = GAMEPAD_BTN.L1 | GAMEPAD_BTN.SL_L | GAMEPAD_BTN.SR_L;
export const UNLOCK_COMBO_JOYCON_R = GAMEPAD_BTN.R1 | GAMEPAD_BTN.SL_R | GAMEPAD_BTN.SR_R;

export interface StickBinSample {
  r: number;
  x: number;
  y: number;
}

export interface StickStats {
  x: number;
  y: number;
  rawX: number;
  rawY: number;
  radius: number;
  angleDeg: number;
  maxRadius: number;
  restDriftPeak: number;
  stillAnchorX: number;
  stillAnchorY: number;
  stillSinceMs: number | null;
  isResting: boolean;
  bins: (StickBinSample | null)[];
  coveredBins: number;
  coveragePct: number;
  circularityErrorPct: number | null;
  trail: { x: number; y: number }[];
}

export interface PadTrailState {
  touched: boolean;
  pressed: boolean;
  x: number;
  y: number;
  pressure: number;
  peakPressure: number;
  trail: { x: number; y: number }[];
}

export interface TesterSessionMetrics {
  testedButtons: number;
  ls: StickStats;
  rs: StickStats;
  l2Peak: number;
  r2Peak: number;
  leftPad: PadTrailState;
  rightPad: PadTrailState;
  secondFinger: PadTrailState;
  unlockHoldStartMs: number | null;
  unlockProgress: number;
}

export interface ButtonDescriptor {
  id: string;
  bit: number;
  label: string;
  group: "face" | "dpad" | "shoulder" | "stick" | "system" | "rear";
}

export function createStickStats(): StickStats {
  return {
    x: 0,
    y: 0,
    rawX: 0,
    rawY: 0,
    radius: 0,
    angleDeg: 0,
    maxRadius: 0,
    restDriftPeak: 0,
    stillAnchorX: 0,
    stillAnchorY: 0,
    stillSinceMs: null,
    isResting: false,
    bins: Array.from({ length: CIRCULARITY_BINS }, () => null),
    coveredBins: 0,
    coveragePct: 0,
    circularityErrorPct: null,
    trail: [],
  };
}

export function createPadTrailState(): PadTrailState {
  return {
    touched: false,
    pressed: false,
    x: 0.5,
    y: 0.5,
    pressure: 0,
    peakPressure: 0,
    trail: [],
  };
}

export function createSessionMetrics(): TesterSessionMetrics {
  return {
    testedButtons: 0,
    ls: createStickStats(),
    rs: createStickStats(),
    l2Peak: 0,
    r2Peak: 0,
    leftPad: createPadTrailState(),
    rightPad: createPadTrailState(),
    secondFinger: createPadTrailState(),
    unlockHoldStartMs: null,
    unlockProgress: 0,
  };
}

export function updateStickStats(
  prev: StickStats,
  x: number,
  y: number,
  rawX: number,
  rawY: number,
  nowMs = 0,
): StickStats {
  const radius = Math.hypot(x, y);
  const angleRad = Math.atan2(y, x);
  const angleDeg = ((angleRad * 180) / Math.PI + 360) % 360;
  const maxRadius = Math.max(prev.maxRadius, radius);

  // True rest drift: only record when the stick stays stationary (< REST_STILL_DELTA)
  // within the center zone (< REST_MAX_RADIUS) for at least REST_DWELL_MS.
  let stillAnchorX = prev.stillAnchorX;
  let stillAnchorY = prev.stillAnchorY;
  let stillSinceMs = prev.stillSinceMs;
  let isResting = false;
  let restDriftPeak = prev.restDriftPeak;

  if (radius < REST_MAX_RADIUS) {
    if (stillSinceMs === null || Math.hypot(x - stillAnchorX, y - stillAnchorY) > REST_STILL_DELTA) {
      stillAnchorX = x;
      stillAnchorY = y;
      stillSinceMs = nowMs;
    } else if (nowMs - stillSinceMs >= REST_DWELL_MS) {
      isResting = true;
      restDriftPeak = Math.max(prev.restDriftPeak, radius);
    }
  } else {
    stillSinceMs = null;
  }

  let bins = prev.bins;
  let coveredBins = prev.coveredBins;
  if (radius >= 0.72) {
    const idx = Math.floor((angleDeg / 360) * CIRCULARITY_BINS) % CIRCULARITY_BINS;
    const existing = prev.bins[idx];
    if (!existing || radius > existing.r) {
      bins = prev.bins.slice();
      bins[idx] = { r: radius, x, y };
      if (!existing) coveredBins += 1;
    }
  }

  let circularityErrorPct = prev.circularityErrorPct;
  if (coveredBins >= 4 && bins !== prev.bins) {
    let errSum = 0;
    let count = 0;
    for (let i = 0; i < bins.length; i += 1) {
      const sample = bins[i];
      if (sample) {
        errSum += Math.abs(sample.r - 1.0);
        count += 1;
      }
    }
    circularityErrorPct = count > 0 ? (errSum / count) * 100 : null;
  }

  const last = prev.trail[prev.trail.length - 1];
  let trail = prev.trail;
  if (!last || Math.hypot(x - last.x, y - last.y) >= 0.025) {
    trail = prev.trail.length >= 20 ? [...prev.trail.slice(1), { x, y }] : [...prev.trail, { x, y }];
  }

  return {
    x,
    y,
    rawX,
    rawY,
    radius,
    angleDeg,
    maxRadius,
    restDriftPeak,
    stillAnchorX,
    stillAnchorY,
    stillSinceMs,
    isResting,
    bins,
    coveredBins,
    coveragePct: (coveredBins / CIRCULARITY_BINS) * 100,
    circularityErrorPct,
    trail,
  };
}

export function updatePadTrail(prev: PadTrailState, reading: GamepadPadReading): PadTrailState {
  const active = reading.touched || reading.pressed;
  let trail = prev.trail;
  if (active) {
    const last = prev.trail[prev.trail.length - 1];
    if (!prev.touched || !last || Math.hypot(reading.x - last.x, reading.y - last.y) >= 0.015) {
      const base = !prev.touched ? [] : prev.trail;
      trail = base.length >= 22 ? [...base.slice(1), { x: reading.x, y: reading.y }] : [...base, { x: reading.x, y: reading.y }];
    }
  }
  return {
    touched: reading.touched,
    pressed: reading.pressed,
    x: reading.x,
    y: reading.y,
    pressure: reading.pressure,
    peakPressure: Math.max(prev.peakPressure, reading.pressure),
    trail,
  };
}

export function isUnlockComboHeld(buttons: number): boolean {
  return (
    (buttons & UNLOCK_COMBO_PRIMARY) === UNLOCK_COMBO_PRIMARY ||
    (buttons & UNLOCK_COMBO_ALT) === UNLOCK_COMBO_ALT ||
    (buttons & UNLOCK_COMBO_JOYCON_L) === UNLOCK_COMBO_JOYCON_L ||
    (buttons & UNLOCK_COMBO_JOYCON_R) === UNLOCK_COMBO_JOYCON_R
  );
}

export function applyFrameToMetrics(
  prev: TesterSessionMetrics,
  frame: GamepadLiveFrame,
  locked: boolean,
  nowMs: number,
): { metrics: TesterSessionMetrics; shouldUnlock: boolean } {
  const held = locked && isUnlockComboHeld(frame.buttons);
  let unlockHoldStartMs: number | null = null;
  let unlockProgress = 0;
  let shouldUnlock = false;

  if (held) {
    unlockHoldStartMs = prev.unlockHoldStartMs ?? nowMs;
    const elapsed = Math.max(0, nowMs - unlockHoldStartMs);
    unlockProgress = Math.min(1, elapsed / UNLOCK_HOLD_MS);
    if (elapsed >= UNLOCK_HOLD_MS) {
      shouldUnlock = true;
      unlockHoldStartMs = null;
      unlockProgress = 0;
    }
  }

  return {
    shouldUnlock,
    metrics: {
      testedButtons: prev.testedButtons | frame.buttons | (frame.buttons_latch ?? 0),
      ls: updateStickStats(prev.ls, frame.ls.x, frame.ls.y, frame.ls.raw_x, frame.ls.raw_y, nowMs),
      rs: updateStickStats(prev.rs, frame.rs.x, frame.rs.y, frame.rs.raw_x, frame.rs.raw_y, nowMs),
      l2Peak: Math.max(prev.l2Peak, frame.triggers.l2),
      r2Peak: Math.max(prev.r2Peak, frame.triggers.r2),
      leftPad: updatePadTrail(prev.leftPad, frame.pads.left),
      rightPad: updatePadTrail(prev.rightPad, frame.pads.right),
      secondFinger: frame.pads.second ? updatePadTrail(prev.secondFinger, frame.pads.second) : createPadTrailState(),
      unlockHoldStartMs,
      unlockProgress,
    },
  };
}

export function faceLabelsForKind(
  kind: GamepadKind,
  handheldModel?: HandheldGamepadModel | null,
): {
  a: string;
  b: string;
  x: string;
  y: string;
  view: string;
  menu: string;
  home: string;
  lb: string;
  rb: string;
  lt: string;
  rt: string;
  ls: string;
  rs: string;
} {
  if (kind === "dualsense" || kind === "dualshock") {
    return { a: "×", b: "○", x: "□", y: "△", view: "CREATE", menu: "OPTIONS", home: "PS", lb: "L1", rb: "R1", lt: "L2", rt: "R2", ls: "L3", rs: "R3" };
  }
  if (kind === "handheld_pc") {
    const home =
      handheldModel === "msi_claw_a1m" || handheldModel === "msi_claw_8"
        ? "MSI"
        : handheldModel === "rog_xbox_ally_x" || handheldModel === "rog_xbox_ally"
          ? "XBOX"
          : handheldModel === "rog_ally" || handheldModel === "rog_ally_x"
            ? "AC"
            : handheldModel === "legion_go" || handheldModel === "legion_go_s"
              ? "LEGION"
              : handheldModel === "zotac_zone"
                ? "ZONE"
                : handheldModel === "ayaneo_next"
                  ? "AYA"
                  : "HOME";
    return { a: "A", b: "B", x: "X", y: "Y", view: "VIEW", menu: "MENU", home, lb: "LB", rb: "RB", lt: "LT", rt: "RT", ls: "LS", rs: "RS" };
  }
  if (kind === "xbox") {
    return { a: "A", b: "B", x: "X", y: "Y", view: "VIEW", menu: "MENU", home: "XBOX", lb: "LB", rb: "RB", lt: "LT", rt: "RT", ls: "LS", rs: "RS" };
  }
  if (kind === "switch" || kind === "joycon_l" || kind === "joycon_r" || kind === "joycon_pair") {
    return { a: "B", b: "A", x: "X", y: "Y", view: "−", menu: "+", home: "HOME", lb: "L", rb: "R", lt: "ZL", rt: "ZR", ls: "LS", rs: "RS" };
  }
  if (kind === "steam_deck" || kind === "steam_controller") {
    return { a: "A", b: "B", x: "X", y: "Y", view: "VIEW", menu: "MENU", home: "STEAM", lb: "L1", rb: "R1", lt: "L2", rt: "R2", ls: "L3", rs: "R3" };
  }
  return { a: "A", b: "B", x: "X", y: "Y", view: "VIEW", menu: "MENU", home: "HOME", lb: "L1", rb: "R1", lt: "L2", rt: "R2", ls: "L3", rs: "R3" };
}

export function resolveRearButtonCount(device: GamepadDeviceInfo | null): 0 | 2 | 4 {
  if (!device?.capabilities.back_buttons) return 0;
  const raw = device.capabilities.rear_button_count;
  if (typeof raw === "number") {
    if (raw <= 0) return 0;
    if (raw <= 2) return 2;
    return 4;
  }
  if (device.kind === "steam_controller" && device.capabilities.right_stick === false) {
    return 2;
  }
  if (device.kind === "handheld_pc") {
    return 2;
  }
  return 4;
}

export type GamepadCapabilityChipId =
  | "dual_sticks"
  | "single_stick"
  | "cap_touch"
  | "adaptive_triggers"
  | "analog_triggers"
  | "digital_triggers"
  | "dual_trackpads"
  | "single_touchpad"
  | "rear_4"
  | "rear_2"
  | "imu_6axis"
  | "motor_trackpad_lra"
  | "motor_hd_lra"
  | "motor_vcm"
  | "motor_erm"
  | "rumble"
  | "lighting";

const ERM_VENDOR_IDS = new Set([
  "045e",
  "054c",
  "2dc8",
  "046d",
  "20d6",
  "24c6",
  "0e6f",
  "0f0d",
  "1532",
  "3537",
  "0079",
  "2563",
]);

export function resolveMotorArch(device: GamepadDeviceInfo | null): GamepadMotorArch | null {
  if (!device || !device.capabilities?.rumble) return null;
  const raw = device.capabilities.motor_arch;
  if (
    raw === "trackpad_lra" ||
    raw === "hd_lra" ||
    raw === "vcm" ||
    raw === "erm" ||
    raw === "unknown"
  ) {
    return raw;
  }
  const kind = device.kind;
  const vid = (device.vid ?? "").trim().toLowerCase();
  const pid = (device.pid ?? "").trim().toLowerCase();
  const name = (device.name ?? "").trim().toLowerCase();
  if (kind === "steam_deck" || kind === "steam_controller") {
    return "trackpad_lra";
  }
  if (
    kind === "dualsense" ||
    (vid === "054c" && (pid === "0ce6" || pid === "0df2" || pid === "0e5f")) ||
    name.includes("dualsense") ||
    name.includes("voice coil")
  ) {
    return "vcm";
  }
  if (
    kind === "handheld_pc" ||
    kind === "switch" ||
    kind === "joycon_l" ||
    kind === "joycon_r" ||
    kind === "joycon_pair" ||
    vid === "057e" ||
    name.includes("gulikit") ||
    name.includes("kingkong") ||
    name.includes("kk3") ||
    name.includes("flydigi apex") ||
    name.includes("mobapad") ||
    name.includes("hd linear") ||
    name.includes("linear motor")
  ) {
    return "hd_lra";
  }
  if (kind === "xbox" || kind === "dualshock" || ERM_VENDOR_IDS.has(vid)) {
    return "erm";
  }
  return "unknown";
}

export function summarizeDeviceCapabilities(device: GamepadDeviceInfo | null): GamepadCapabilityChipId[] {
  const caps = device?.capabilities;
  if (!caps) return [];
  const chips: GamepadCapabilityChipId[] = [];
  if (caps.sticks) {
    const hasL = caps.left_stick !== false;
    const hasR = caps.right_stick !== false;
    chips.push(hasL && hasR ? "dual_sticks" : "single_stick");
  }
  if (caps.stick_touch) {
    chips.push("cap_touch");
  }
  if (caps.triggers) {
    if (caps.adaptive_triggers) {
      chips.push("adaptive_triggers");
    } else if (caps.analog_triggers === false) {
      chips.push("digital_triggers");
    } else {
      chips.push("analog_triggers");
    }
  }
  if (caps.touchpad) {
    chips.push(caps.dual_trackpads ? "dual_trackpads" : "single_touchpad");
  }
  const rearCount = resolveRearButtonCount(device);
  if (rearCount === 4) {
    chips.push("rear_4");
  } else if (rearCount === 2) {
    chips.push("rear_2");
  }
  if (caps.gyro) {
    chips.push("imu_6axis");
  }
  if (caps.rumble) {
    const arch = resolveMotorArch(device);
    if (arch === "trackpad_lra") chips.push("motor_trackpad_lra");
    else if (arch === "hd_lra") chips.push("motor_hd_lra");
    else if (arch === "vcm") chips.push("motor_vcm");
    else if (arch === "erm") chips.push("motor_erm");
    else chips.push("rumble");
  }
  if (caps.lightbar || caps.player_leds || caps.mute_led || caps.guide_led) {
    chips.push("lighting");
  }
  return chips;
}

export function normalizeFrameForDevice(
  frame: GamepadLiveFrame,
  device: GamepadDeviceInfo | null,
): GamepadLiveFrame {
  if (!device) return frame;
  const caps = device.capabilities;
  const rearCount = resolveRearButtonCount(device);
  const remapMask = (mask: number): number => {
    let next = mask;
    if (!caps.stick_touch) {
      next &= ~(GAMEPAD_BTN.LS_CAP | GAMEPAD_BTN.RS_CAP);
    }
    if (rearCount === 0) {
      next &= ~(GAMEPAD_BTN.L4 | GAMEPAD_BTN.L5 | GAMEPAD_BTN.R4 | GAMEPAD_BTN.R5);
    } else if (rearCount === 2) {
      if ((next & GAMEPAD_BTN.L5) !== 0) next = (next | GAMEPAD_BTN.L4) & ~GAMEPAD_BTN.L5;
      if ((next & GAMEPAD_BTN.R5) !== 0) next = (next | GAMEPAD_BTN.R4) & ~GAMEPAD_BTN.R5;
    }
    return next;
  };
  const nextButtons = remapMask(frame.buttons);
  const nextLatch = frame.buttons_latch != null ? remapMask(frame.buttons_latch) : undefined;
  const idlePad = { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0 };
  const nextPads = !caps.touchpad
    ? { left: idlePad, right: idlePad }
    : !caps.dual_trackpads
      ? { left: frame.pads.left, right: idlePad, ...(frame.pads.second ? { second: frame.pads.second } : {}) }
      : frame.pads;
  if (nextButtons === frame.buttons && nextLatch === frame.buttons_latch && nextPads === frame.pads) {
    return frame;
  }
  return {
    ...frame,
    buttons: nextButtons,
    ...(nextLatch !== undefined ? { buttons_latch: nextLatch } : {}),
    pads: nextPads,
  };
}

export type TesterModuleId = "triggers" | "rumble" | "sticks" | "touchpad" | "guide_led" | "lighting";

export interface TesterLayoutRow {
  id: string;
  layout: "even" | "single";
  modules: TesterModuleId[];
}

export function resolvePlayerLedCount(device: GamepadDeviceInfo | null): number {
  const raw = device?.capabilities.player_led_count;
  if (typeof raw === "number" && raw > 0) return Math.min(8, Math.max(1, Math.round(raw)));
  return device?.kind === "switch" || device?.kind === "joycon_l" || device?.kind === "joycon_r" || device?.kind === "joycon_pair" ? 4 : 5;
}

export function composeTesterRows(caps: GamepadCapabilities | null | undefined): TesterLayoutRow[] {
  if (!caps) return [];
  const halfPool: TesterModuleId[] = [];
  if (caps.triggers) halfPool.push("triggers");
  if (caps.rumble) halfPool.push("rumble");
  if (caps.sticks) halfPool.push("sticks");
  if (caps.touchpad) halfPool.push("touchpad");
  if (caps.guide_led) halfPool.push("guide_led");

  const lightingFeatures =
    (caps.lightbar ? 1 : 0) + (caps.player_leds ? 1 : 0) + (caps.mute_led ? 1 : 0);
  const hasLighting = lightingFeatures > 0;

  const rows: TesterLayoutRow[] = [];
  let i = 0;
  while (i + 1 < halfPool.length) {
    const a = halfPool[i];
    const b = halfPool[i + 1];
    rows.push({ id: `${a}-${b}`, layout: "even", modules: [a, b] });
    i += 2;
  }

  let lightingPlaced = false;
  if (i < halfPool.length) {
    const rem = halfPool[i];
    if (hasLighting && lightingFeatures <= 2 && rem !== "sticks") {
      rows.push({ id: `${rem}-lighting`, layout: "even", modules: [rem, "lighting"] });
      lightingPlaced = true;
    } else {
      rows.push({ id: rem, layout: "single", modules: [rem] });
    }
  }

  if (hasLighting && !lightingPlaced) {
    rows.push({ id: "lighting", layout: "single", modules: ["lighting"] });
  }
  return rows;
}

export function buttonDescriptorsForDevice(device: GamepadDeviceInfo | null): ButtonDescriptor[] {
  const kind: GamepadKind = device?.kind ?? "steam_deck";
  const f = faceLabelsForKind(kind, device?.handheld_model);
  if (kind === "joycon_l") {
    const list: ButtonDescriptor[] = [
      { id: "DU", bit: GAMEPAD_BTN.DU, label: "↑", group: "dpad" },
      { id: "DD", bit: GAMEPAD_BTN.DD, label: "↓", group: "dpad" },
      { id: "DL", bit: GAMEPAD_BTN.DL, label: "←", group: "dpad" },
      { id: "DR", bit: GAMEPAD_BTN.DR, label: "→", group: "dpad" },
      { id: "L1", bit: GAMEPAD_BTN.L1, label: "L", group: "shoulder" },
      { id: "SL_L", bit: GAMEPAD_BTN.SL_L, label: "SL", group: "shoulder" },
      { id: "SR_L", bit: GAMEPAD_BTN.SR_L, label: "SR", group: "shoulder" },
      { id: "L3", bit: GAMEPAD_BTN.L3, label: "LS", group: "stick" },
      { id: "VIEW", bit: GAMEPAD_BTN.VIEW, label: "−", group: "system" },
    ];
    if (device?.capabilities.share_button !== false) {
      list.push({ id: "SHARE", bit: GAMEPAD_BTN.SHARE, label: "CAP", group: "system" });
    }
    return list;
  }
  if (kind === "joycon_r") {
    return [
      { id: "A", bit: GAMEPAD_BTN.A, label: "B", group: "face" },
      { id: "B", bit: GAMEPAD_BTN.B, label: "A", group: "face" },
      { id: "X", bit: GAMEPAD_BTN.X, label: "X", group: "face" },
      { id: "Y", bit: GAMEPAD_BTN.Y, label: "Y", group: "face" },
      { id: "R1", bit: GAMEPAD_BTN.R1, label: "R", group: "shoulder" },
      { id: "SL_R", bit: GAMEPAD_BTN.SL_R, label: "SL", group: "shoulder" },
      { id: "SR_R", bit: GAMEPAD_BTN.SR_R, label: "SR", group: "shoulder" },
      { id: "R3", bit: GAMEPAD_BTN.R3, label: "RS", group: "stick" },
      { id: "MENU", bit: GAMEPAD_BTN.MENU, label: "+", group: "system" },
      { id: "STEAM", bit: GAMEPAD_BTN.STEAM, label: "HOME", group: "system" },
    ];
  }
  const hasSticks = device ? device.capabilities.sticks : true;
  const list: ButtonDescriptor[] = [
    { id: "A", bit: GAMEPAD_BTN.A, label: f.a, group: "face" },
    { id: "B", bit: GAMEPAD_BTN.B, label: f.b, group: "face" },
    { id: "X", bit: GAMEPAD_BTN.X, label: f.x, group: "face" },
    { id: "Y", bit: GAMEPAD_BTN.Y, label: f.y, group: "face" },
    { id: "DU", bit: GAMEPAD_BTN.DU, label: "↑", group: "dpad" },
    { id: "DD", bit: GAMEPAD_BTN.DD, label: "↓", group: "dpad" },
    { id: "DL", bit: GAMEPAD_BTN.DL, label: "←", group: "dpad" },
    { id: "DR", bit: GAMEPAD_BTN.DR, label: "→", group: "dpad" },
    { id: "L1", bit: GAMEPAD_BTN.L1, label: f.lb, group: "shoulder" },
    { id: "R1", bit: GAMEPAD_BTN.R1, label: f.rb, group: "shoulder" },
  ];
  if (hasSticks) {
    if (device?.capabilities.left_stick !== false) {
      list.push({ id: "L3", bit: GAMEPAD_BTN.L3, label: f.ls, group: "stick" });
    }
    if (device?.capabilities.right_stick !== false) {
      list.push({ id: "R3", bit: GAMEPAD_BTN.R3, label: f.rs, group: "stick" });
    }
  }
  list.push(
    { id: "VIEW", bit: GAMEPAD_BTN.VIEW, label: f.view, group: "system" },
    { id: "MENU", bit: GAMEPAD_BTN.MENU, label: f.menu, group: "system" },
    { id: "STEAM", bit: GAMEPAD_BTN.STEAM, label: f.home, group: "system" },
  );
  if (device?.capabilities.stick_touch) {
    list.push(
      { id: "LS_CAP", bit: GAMEPAD_BTN.LS_CAP, label: "LS Touch", group: "stick" },
      { id: "RS_CAP", bit: GAMEPAD_BTN.RS_CAP, label: "RS Touch", group: "stick" },
    );
  }
  const rearCount = resolveRearButtonCount(device);
  if (rearCount > 0) {
    if (kind === "handheld_pc") {
      if (rearCount === 2) {
        list.push(
          { id: "L4", bit: GAMEPAD_BTN.L4, label: "M2", group: "rear" },
          { id: "R4", bit: GAMEPAD_BTN.R4, label: "M1", group: "rear" },
        );
      } else {
        list.push(
          { id: "L4", bit: GAMEPAD_BTN.L4, label: "M1", group: "rear" },
          { id: "L5", bit: GAMEPAD_BTN.L5, label: "M2", group: "rear" },
          { id: "R4", bit: GAMEPAD_BTN.R4, label: "M3", group: "rear" },
          { id: "R5", bit: GAMEPAD_BTN.R5, label: "M4", group: "rear" },
        );
      }
    } else {
      list.push({ id: "L4", bit: GAMEPAD_BTN.L4, label: "L4", group: "rear" });
      if (rearCount === 4) list.push({ id: "L5", bit: GAMEPAD_BTN.L5, label: "L5", group: "rear" });
      list.push({ id: "R4", bit: GAMEPAD_BTN.R4, label: "R4", group: "rear" });
      if (rearCount === 4) list.push({ id: "R5", bit: GAMEPAD_BTN.R5, label: "R5", group: "rear" });
    }
  }
  if (device?.capabilities.mute_button) {
    list.push({ id: "MUTE", bit: GAMEPAD_BTN.MUTE, label: "MUTE", group: "system" });
  }
  if (kind === "joycon_pair") {
    list.push(
      { id: "SL_L", bit: GAMEPAD_BTN.SL_L, label: "L·SL", group: "shoulder" },
      { id: "SR_L", bit: GAMEPAD_BTN.SR_L, label: "L·SR", group: "shoulder" },
      { id: "SL_R", bit: GAMEPAD_BTN.SL_R, label: "R·SL", group: "shoulder" },
      { id: "SR_R", bit: GAMEPAD_BTN.SR_R, label: "R·SR", group: "shoulder" },
    );
  }
  if (device?.capabilities.share_button) {
    list.push({ id: "SHARE", bit: GAMEPAD_BTN.SHARE, label: kind === "switch" || kind === "joycon_pair" ? "CAP" : "SHARE", group: "system" });
  }
  const hasQam =
    typeof device?.capabilities.qam_button === "boolean"
      ? device.capabilities.qam_button
      : kind === "steam_deck" || (kind === "steam_controller" && device?.capabilities.right_stick !== false);
  if (hasQam) {
    list.push({ id: "QAM", bit: GAMEPAD_BTN.QAM, label: kind === "handheld_pc" ? "QAM" : "···", group: "system" });
  }
  return list;
}

export function countTestedButtons(testedMask: number, descriptors: readonly ButtonDescriptor[]): number {
  let count = 0;
  for (const desc of descriptors) {
    if ((testedMask & desc.bit) !== 0) count += 1;
  }
  return count;
}

export function imuTiltDeg(accel: { x: number; y: number; z: number }): { pitch: number; roll: number } {
  const roll = (Math.atan2(accel.x, Math.hypot(accel.y, accel.z) || 1e-6) * 180) / Math.PI;
  const pitch = (Math.atan2(accel.y, Math.hypot(accel.x, accel.z) || 1e-6) * 180) / Math.PI;
  return {
    pitch: Math.max(-90, Math.min(90, pitch)),
    roll: Math.max(-90, Math.min(90, roll)),
  };
}

// Live event fanout & page-level lock store (decoupled from React render tree for 60Hz fluidity).
type FrameListener = (frame: GamepadLiveFrame) => void;
const frameListeners = new Set<FrameListener>();
export const gamepadFrameRef = Effect.runSync(
  SubscriptionRef.make<GamepadLiveFrame | null>(null),
);

export function receiveGamepadFrame(frame: GamepadLiveFrame): void {
  Effect.runSync(SubscriptionRef.set(gamepadFrameRef, frame));
  frameListeners.forEach((listener) => listener(frame));
}

export function subscribeGamepadFrames(listener: FrameListener): () => void {
  frameListeners.add(listener);
  return () => {
    frameListeners.delete(listener);
  };
}

export function getLatestGamepadFrame(): GamepadLiveFrame | null {
  return SubscriptionRef.getUnsafe(gamepadFrameRef);
}

export const gamepadLockRef = Effect.runSync(SubscriptionRef.make<boolean>(false));
const lockListeners = new Set<() => void>();

export function getGamepadLock(): boolean {
  return SubscriptionRef.getUnsafe(gamepadLockRef);
}

export function setGamepadLock(next: boolean): void {
  if (getGamepadLock() === next) return;
  Effect.runSync(SubscriptionRef.set(gamepadLockRef, next));
  lockListeners.forEach((listener) => listener());
}

export function useGamepadLock(): boolean {
  return useSyncExternalStore(
    (listener) => {
      lockListeners.add(listener);
      return () => {
        lockListeners.delete(listener);
      };
    },
    getGamepadLock,
    getGamepadLock,
  );
}

export const selectedGamepadIdRef = Effect.runSync(
  SubscriptionRef.make<string | null>(null),
);
const selectedGamepadListeners = new Set<() => void>();

export function getSelectedGamepadId(): string | null {
  return SubscriptionRef.getUnsafe(selectedGamepadIdRef);
}

export function setSelectedGamepadId(next: string | null): void {
  if (getSelectedGamepadId() === next) return;
  Effect.runSync(SubscriptionRef.set(selectedGamepadIdRef, next));
  selectedGamepadListeners.forEach((listener) => listener());
}

export function useSelectedGamepadId(): string | null {
  return useSyncExternalStore(
    (listener) => {
      selectedGamepadListeners.add(listener);
      return () => {
        selectedGamepadListeners.delete(listener);
      };
    },
    getSelectedGamepadId,
    getSelectedGamepadId,
  );
}

// Single-flight serialized Effect gamepad session reconciler (prevents out-of-order enable/disable across RPC workers).
export interface DesiredGamepadSession {
  enabled: boolean;
  deviceId: string | null;
}

type SetGamepadTestFn = (enabled: boolean, deviceId?: string | null) => Promise<{ error?: string | null }>;

export function createGamepadSessionController(setTest: SetGamepadTestFn) {
  let desired: DesiredGamepadSession = { enabled: false, deviceId: null };
  let applied: DesiredGamepadSession | null = null;
  let inFlight = false;
  let needsSync = false;
  let errorHandler: ((msg: string) => void) | null = null;
  let drainPromise: Promise<void> = Promise.resolve();

  const kick = () => {
    needsSync = true;
    if (inFlight) return;
    inFlight = true;
    const syncEffect = Effect.gen(function* () {
      while (needsSync) {
        needsSync = false;
        const target: DesiredGamepadSession = { ...desired };
        if (
          applied &&
          applied.enabled === target.enabled &&
          (!target.enabled || applied.deviceId === target.deviceId)
        ) {
          continue;
        }
        const statusResult = yield* Effect.tryPromise({
          try: () => setTest(target.enabled, target.enabled ? target.deviceId : null),
          catch: (err) => (err instanceof Error ? err : new Error(String(err))),
        }).pipe(
          Effect.map((status) => ({ ok: true as const, status })),
          Effect.catch((err: Error) => Effect.succeed({ ok: false as const, err })),
        );
        if (!statusResult.ok) {
          applied = null;
          if (desired.enabled === target.enabled && desired.deviceId === target.deviceId) {
            errorHandler?.(statusResult.err.message || String(statusResult.err));
          }
        } else if (statusResult.status?.error) {
          applied = null;
          if (desired.enabled === target.enabled && desired.deviceId === target.deviceId) {
            errorHandler?.(statusResult.status.error);
          }
        } else {
          applied = target;
        }
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          inFlight = false;
          if (needsSync) kick();
        }),
      ),
    );
    drainPromise = Effect.runPromise(syncEffect);
  };

  return {
    setDesired(next: DesiredGamepadSession, onError?: (msg: string) => void) {
      desired = next;
      errorHandler = onError ?? null;
      kick();
    },
    forceResync() {
      applied = null;
      kick();
    },
    drain() {
      return drainPromise;
    },
  };
}

export type ControllerBrand =
  | "dualsense"
  | "dualshock"
  | "xbox"
  | "switch"
  | "joycon_l"
  | "joycon_r"
  | "joycon_pair"
  | "steam_controller"
  | "generic";

export interface ControllerBrandHint {
  name?: string | null;
  vid?: string | null;
  pid?: string | null;
  controller_kind?: string | null;
}

const KNOWN_CONTROLLER_BRANDS = new Set<ControllerBrand>([
  "dualsense",
  "dualshock",
  "xbox",
  "switch",
  "joycon_l",
  "joycon_r",
  "joycon_pair",
  "steam_controller",
]);

const STEAM_CONTROLLER_PIDS = new Set([
  "1102", "1142", "1106", "1104", "1302", "1304", "1305", "1306",
]);

export function detectControllerBrand(input: string | ControllerBrandHint | null | undefined): ControllerBrand {
  const hint: ControllerBrandHint = typeof input === "string" || input == null ? { name: input } : input;
  const kind = (hint.controller_kind ?? "").toLowerCase() as ControllerBrand;
  if (KNOWN_CONTROLLER_BRANDS.has(kind)) return kind;

  const v = (hint.vid ?? "").toLowerCase();
  const p = (hint.pid ?? "").toLowerCase();
  const n = (hint.name ?? "").toLowerCase();

  if ((v === "28de" && STEAM_CONTROLLER_PIDS.has(p)) || n.includes("steam controller") || n.includes("ibex")) {
    return "steam_controller";
  }
  if ((v === "054c" && (p === "0ce6" || p === "0df2")) || n.includes("dualsense") || n.includes("ps5")) {
    return "dualsense";
  }
  if (v === "054c" || n.includes("dualshock") || n.includes("playstation") || (n.includes("wireless controller") && n.includes("sony"))) {
    return "dualshock";
  }
  if (n.includes("combined joy-con") || n.includes("joy-con (l/r)") || n.includes("joy-con (l+r)")) {
    return "joycon_pair";
  }
  if ((v === "057e" && p === "2006") || n.includes("joy-con (l)") || n.includes("joycon (l)") || n.includes("joy-con l")) {
    return "joycon_l";
  }
  if ((v === "057e" && p === "2007") || n.includes("joy-con (r)") || n.includes("joycon (r)") || n.includes("joy-con r")) {
    return "joycon_r";
  }
  if (n.includes("joy-con") || n.includes("joycon")) return "joycon_pair";
  if (v === "057e" || n.includes("pro controller") || n.includes("nintendo") || n.includes("switch")) {
    return "switch";
  }
  if (v === "045e" || n.includes("xbox") || n.includes("x-box") || n.includes("microsoft")) {
    return "xbox";
  }
  return "generic";
}

export function resolveControllerShowcaseBrand(devices: readonly ControllerBrandHint[]): ControllerBrand {
  if (devices.length === 0) return "generic";
  const brands = devices.map((d) => detectControllerBrand(d));
  if (brands.includes("joycon_l") && brands.includes("joycon_r")) {
    return "joycon_pair";
  }
  return brands[0] ?? "generic";
}

export function controllerBrandLabel(brand: ControllerBrand): string | null {
  switch (brand) {
    case "dualsense": return "DualSense";
    case "dualshock": return "DualShock";
    case "xbox": return "Xbox";
    case "switch": return "Switch Pro";
    case "joycon_l": return "Joy-Con (L)";
    case "joycon_r": return "Joy-Con (R)";
    case "joycon_pair": return "Joy-Con";
    case "steam_controller": return "Steam Controller";
    default: return null;
  }
}
