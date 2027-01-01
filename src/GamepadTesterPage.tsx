import { DialogButton, DialogButtonSecondary, Focusable, NavEntryPositionPreferences } from "@decky/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FaBluetoothB,
  FaBolt,
  FaCrosshairs,
  FaCube,
  FaGamepad,
  FaBatteryThreeQuarters,
  FaHandPointer,
  FaLightbulb,
  FaLock,
  FaLockOpen,
  FaMicrochip,
  FaRedo,
  FaSignal,
  FaSlidersH,
  FaSyncAlt,
  FaUsb,
} from "react-icons/fa";
import { listGamepads, setGamepadFeature, setGamepadTest, triggerGamepadRumble } from "./backend";
import { useQuery } from "./data";
import { applyDevGamepadListPreview, cycleDevDevicePreview, useDevDevicePreview } from "./devPreview";
import { IconLabel } from "./components";
import {
  applyFrameToMetrics,
  buttonDescriptorsForDevice,
  composeTesterRows,
  countTestedButtons,
  createGamepadSessionController,
  createSessionMetrics,
  DEADZONE_PRESETS,
  faceLabelsForKind,
  GAMEPAD_BTN,
  imuTiltDeg,
  isUnlockComboHeld,
  normalizeFrameForDevice,
  resolveMotorArch,
  resolvePlayerLedCount,
  resolveRearButtonCount,
  setGamepadLock,
  setSelectedGamepadId,
  subscribeGamepadFrames,
  summarizeDeviceCapabilities,
  UNLOCK_HOLD_MS,
  useGamepadLock,
  useSelectedGamepadId,
  type ButtonDescriptor,
  type GamepadCapabilityChipId,
  type PadTrailState,
  type StickStats,
  type TesterModuleId,
  type TesterSessionMetrics,
} from "./gamepadTesterState";
import { t, useLocale } from "./i18n";
import { HID_BTN as QAM_HID_BTN } from "./qamHardwareState";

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
  SHARE: 1 << 23,
  SL_L: 1 << 24,
  SR_L: 1 << 25,
  SL_R: 1 << 26,
  SR_R: 1 << 27,
  CC: 1 << 28,
} as const;

const _assertQamHidParity: typeof QAM_HID_BTN = HID_BTN;
const _assertGamepadBtnParity: typeof GAMEPAD_BTN = HID_BTN;
const _assertGamepadBtnReverseParity: typeof HID_BTN = GAMEPAD_BTN;
void _assertQamHidParity;
void _assertGamepadBtnParity;
void _assertGamepadBtnReverseParity;

type ExtendedGamepadCapabilities = GamepadDeviceInfo["capabilities"] & {
  guide_button?: boolean;
  cc_button?: boolean;
};

function hasGuideButtonCapability(device: GamepadDeviceInfo | null | undefined): boolean {
  const ext = device?.capabilities as ExtendedGamepadCapabilities | undefined;
  return ext?.guide_button !== false;
}

function hasXboxAllyCcCapability(device: GamepadDeviceInfo | null | undefined): boolean {
  if (
    device?.kind !== "handheld_pc" ||
    (device.handheld_model !== "rog_xbox_ally_x" && device.handheld_model !== "rog_xbox_ally")
  ) {
    return false;
  }
  const ext = device.capabilities as ExtendedGamepadCapabilities;
  if (typeof ext.cc_button === "boolean") {
    return ext.cc_button;
  }
  return ext.guide_button !== false;
}

export const STEAM_DECK_SYS_BUTTON_LAYOUT = {
  VIEW: HID_BTN.VIEW,
  MENU: HID_BTN.MENU,
  STEAM: HID_BTN.STEAM,
  QAM: HID_BTN.QAM,
} as const;
import { SteamControllerStage } from "./SteamControllerStage";
import {
  DECK_FRONT_CAD,
  DECK_SIDE_TRIGGER_CAD,
  DUALSENSE_FRONT_ART,
  DUALSENSE_SIDE_TRIGGER_ART,
  GAMEPAD_FRONT_ART,
  GAMEPAD_SIDE_TRIGGER_ART,
  SWITCH_PRO_FRONT_ART,
  SWITCH_PRO_SIDE_TRIGGER_ART,
  XBOX_FRONT_ART,
  XBOX_SIDE_TRIGGER_ART,
} from "./steamDeckVectorArt";
import type { AdaptiveTriggerMode, GamepadDeviceInfo, GamepadKind, GamepadLiveFrame, GamepadMotorArch, HandheldGamepadModel, MuteLedMode } from "./types";

function capabilityChipLabel(chip: GamepadCapabilityChipId): string {
  switch (chip) {
    case "dual_sticks":
      return t("gamepad.cap.dualSticks");
    case "single_stick":
      return t("gamepad.cap.singleStick");
    case "cap_touch":
      return t("gamepad.capTouch");
    case "adaptive_triggers":
      return t("gamepad.cap.adaptiveTriggers");
    case "analog_triggers":
      return t("gamepad.triggersTitle");
    case "digital_triggers":
      return t("gamepad.digitalTriggersTitle");
    case "dual_trackpads":
      return t("gamepad.dualPads");
    case "single_touchpad":
      return t("gamepad.singlePad");
    case "rear_4":
      return t("gamepad.cap.rear4");
    case "rear_2":
      return t("gamepad.cap.rear2");
    case "imu_6axis":
      return t("gamepad.cap.imu6Axis");
    case "motor_trackpad_lra":
      return t("gamepad.cap.motorTrackpadLra");
    case "motor_hd_lra":
      return t("gamepad.cap.motorHdLra");
    case "motor_vcm":
      return t("gamepad.cap.motorVcm");
    case "motor_erm":
      return t("gamepad.cap.motorErm");
    case "rumble":
      return t("gamepad.rumbleTitle");
    case "lighting":
      return t("gamepad.lightingTitle");
  }
}

function fmtSigned(v: number): string {
  return `${v >= 0 ? "+" : ""}${v.toFixed(3)}`;
}

function shortDeviceName(name: string): string {
  return name.replace(/^Sony Interactive Entertainment\s+/i, "");
}

function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const ov = getComputedStyle(node).overflowY;
    if ((ov === "auto" || ov === "scroll" || ov === "overlay") && node.scrollHeight > node.clientHeight + 2) {
      return node;
    }
    node = node.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

function revealCardBottom(cardEl: HTMLElement | null): void {
  if (!cardEl) return;
  const scroller = findScrollContainer(cardEl);
  if (!scroller) return;
  const sRect = scroller.getBoundingClientRect();
  const cRect = cardEl.getBoundingClientRect();
  const overflowBottom = cRect.bottom - sRect.bottom + 14;
  if (overflowBottom > 1) {
    scroller.scrollTo({ top: scroller.scrollTop + overflowBottom, behavior: "smooth" });
  }
}

const GUIDE_LED_ROWS = [
  [0, 15, 20],
  [50, 80, 100],
] as const;

const gamepadSession = createGamepadSessionController(setGamepadTest);

export function stopGamepadTesterSession(): void {
  gamepadSession.setDesired({ enabled: false, deviceId: null });
}

const LIGHTBAR_SWATCHES = [
  { id: "cyan", hex: "#38bdf8", r: 56, g: 189, b: 248 },
  { id: "mint", hex: "#7bdcc5", r: 123, g: 220, b: 197 },
  { id: "red", hex: "#ff4d5a", r: 255, g: 77, b: 90 },
  { id: "amber", hex: "#f2b179", r: 242, g: 177, b: 121 },
  { id: "purple", hex: "#a855f7", r: 168, g: 85, b: 247 },
  { id: "off", hex: "#000000", r: 0, g: 0, b: 0 },
] as const;

type AdaptivePreset = {
  id: AdaptiveTriggerMode;
  key:
    | "gamepad.adaptiveOff"
    | "gamepad.adaptiveResistance"
    | "gamepad.adaptiveSlope"
    | "gamepad.adaptiveRigid"
    | "gamepad.adaptiveBow"
    | "gamepad.adaptiveWeapon"
    | "gamepad.adaptiveVibration"
    | "gamepad.adaptiveMachine"
    | "gamepad.adaptiveGalloping";
};

const ADAPTIVE_MODE_ROWS: readonly (readonly AdaptivePreset[])[] = [
  [
    { id: "off", key: "gamepad.adaptiveOff" },
    { id: "continuous", key: "gamepad.adaptiveResistance" },
    { id: "slope", key: "gamepad.adaptiveSlope" },
  ],
  [
    { id: "rigid", key: "gamepad.adaptiveRigid" },
    { id: "bow", key: "gamepad.adaptiveBow" },
    { id: "weapon", key: "gamepad.adaptiveWeapon" },
  ],
  [
    { id: "vibration", key: "gamepad.adaptiveVibration" },
    { id: "machine", key: "gamepad.adaptiveMachine" },
    { id: "galloping", key: "gamepad.adaptiveGalloping" },
  ],
];

function StickDial({
  label,
  clickLabel,
  stats,
  deadzone,
  clicked,
  touched,
  showTouch,
}: {
  label: string;
  clickLabel?: string;
  stats: StickStats;
  deadzone: number;
  clicked: boolean;
  touched: boolean;
  showTouch: boolean;
}) {
  const cx = 64;
  const cy = 64;
  const rUnit = 46;
  const px = cx + Math.max(-1.18, Math.min(1.18, stats.x)) * rUnit;
  const py = cy + Math.max(-1.18, Math.min(1.18, stats.y)) * rUnit;
  const dzR = deadzone * rUnit;
  const outsideDz = stats.radius > deadzone;

  const trailPoints = stats.trail
    .map((p) => `${(cx + Math.max(-1.18, Math.min(1.18, p.x)) * rUnit).toFixed(1)},${(cy + Math.max(-1.18, Math.min(1.18, p.y)) * rUnit).toFixed(1)}`)
    .join(" ");

  const circPoints = stats.bins
    .map((b, i) => {
      if (!b) return null;
      const clampedR = Math.min(1.22, b.r);
      const ang = ((i + 0.5) / stats.bins.length) * Math.PI * 2;
      const bx = cx + Math.cos(ang) * clampedR * rUnit;
      const by = cy + Math.sin(ang) * clampedR * rUnit;
      const diff = Math.abs(b.r - 1.0);
      const tone = diff <= 0.08 ? "#7bdcc5" : diff <= 0.18 ? "#e6d58a" : "#ff6b3b";
      return { x: bx, y: by, tone, key: i };
    })
    .filter((v): v is { x: number; y: number; tone: string; key: number } => v !== null);

  return (
    <div className="pt-gt-stick-box">
      <div className="pt-gt-stick-head">
        <span className="pt-gt-stick-title">{label}</span>
        <div className="pt-gt-stick-badges">
          {showTouch && <span className={`pt-gt-mini-tag${touched ? " on" : ""}`}>{t("gamepad.capTouch")}</span>}
          <span className={`pt-gt-mini-tag${clicked ? " on" : ""}`}>{clickLabel ?? (label === "LS" ? "L3" : "R3")}</span>
        </div>
      </div>
      <div className="pt-gt-stick-body">
        <svg viewBox="0 0 128 128" className="pt-gt-dial-svg" role="img" aria-label={label}>
          <rect x="18" y="18" width="92" height="92" rx="4" fill="rgba(6, 9, 14, 0.52)" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
          <line x1="64" y1="12" x2="64" y2="116" stroke="rgba(255,255,255,0.09)" strokeWidth="1" />
          <line x1="12" y1="64" x2="116" y2="64" stroke="rgba(255,255,255,0.09)" strokeWidth="1" />
          <circle cx={cx} cy={cy} r={rUnit} fill="none" stroke="rgba(98, 217, 245, 0.34)" strokeWidth="1.2" />
          <circle
            cx={cx}
            cy={cy}
            r={dzR}
            fill={outsideDz ? "rgba(123, 220, 197, 0.05)" : "rgba(123, 220, 197, 0.14)"}
            stroke="rgba(123, 220, 197, 0.58)"
            strokeDasharray="3 2"
            strokeWidth="1.1"
          />
          {circPoints.map((pt) => (
            <circle key={pt.key} cx={pt.x.toFixed(1)} cy={pt.y.toFixed(1)} r="2.2" fill={pt.tone} opacity="0.92" />
          ))}
          {stats.trail.length > 1 && (
            <polyline points={trailPoints} fill="none" stroke="rgba(98, 217, 245, 0.55)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          )}
          <line x1={cx} y1={cy} x2={px.toFixed(1)} y2={py.toFixed(1)} stroke={outsideDz ? "#7bdcc5" : "#62d9f5"} strokeWidth="1.4" opacity="0.85" />
          <circle cx={px.toFixed(1)} cy={py.toFixed(1)} r={clicked ? "5.2" : "4.2"} fill={clicked ? "#e6d58a" : outsideDz ? "#7bdcc5" : "#62d9f5"} stroke="#0b1018" strokeWidth="1.3" />
        </svg>
        <div className="pt-gt-stick-metrics">
          <div className="pt-gt-kv"><span>X</span><strong>{fmtSigned(stats.x)}</strong></div>
          <div className="pt-gt-kv"><span>Y</span><strong>{fmtSigned(stats.y)}</strong></div>
          <div className="pt-gt-kv"><span>{t("gamepad.radius")}</span><strong className={outsideDz ? "mint" : ""}>{(stats.radius * 100).toFixed(1)}%</strong></div>
          <div className="pt-gt-kv">
            <span>{t("gamepad.drift")}</span>
            <strong>{stats.restDriftPeak > 0 ? `${(stats.restDriftPeak * 100).toFixed(1)}%` : "-"}</strong>
          </div>
          <div className="pt-gt-kv">
            <span>{t("gamepad.circularity")}</span>
            <strong className={stats.circularityErrorPct != null ? (stats.circularityErrorPct <= 10 ? "mint" : "amber") : "muted"}>
              {stats.circularityErrorPct != null ? `${stats.circularityErrorPct.toFixed(1)}%` : "-"}
            </strong>
          </div>
          <div className="pt-gt-kv"><span>{t("gamepad.coverage")}</span><strong>{Math.round(stats.coveragePct)}%</strong></div>
        </div>
      </div>
    </div>
  );
}

function TrackpadBox({
  title,
  pad,
  secondFinger,
  showPressure,
  wide,
}: {
  title: string;
  pad: PadTrailState;
  secondFinger?: PadTrailState;
  showPressure: boolean;
  wide?: boolean;
}) {
  const w = wide ? 176 : 104;
  const h = 84;
  const cx = 8 + Math.max(0, Math.min(1, pad.x)) * (w - 16);
  const cy = 8 + Math.max(0, Math.min(1, pad.y)) * (h - 16);
  const trailPts = pad.trail
    .map((p) => `${(8 + Math.max(0, Math.min(1, p.x)) * (w - 16)).toFixed(1)},${(8 + Math.max(0, Math.min(1, p.y)) * (h - 16)).toFixed(1)}`)
    .join(" ");
  const hasSecond = Boolean(secondFinger?.touched);
  const cx2 = secondFinger ? 8 + Math.max(0, Math.min(1, secondFinger.x)) * (w - 16) : 0;
  const cy2 = secondFinger ? 8 + Math.max(0, Math.min(1, secondFinger.y)) * (h - 16) : 0;
  const trailPts2 = secondFinger
    ? secondFinger.trail
        .map((p) => `${(8 + Math.max(0, Math.min(1, p.x)) * (w - 16)).toFixed(1)},${(8 + Math.max(0, Math.min(1, p.y)) * (h - 16)).toFixed(1)}`)
        .join(" ")
    : "";
  const twoFingers = (pad.touched || pad.pressed) && hasSecond;

  return (
    <div className={`pt-gt-pad-box${pad.pressed ? " pressed" : pad.touched || hasSecond ? " active" : ""}`}>
      <div className="pt-gt-pad-head">
        <span>{title}</span>
        <span className={`pt-gt-mini-tag${pad.pressed ? " gold" : pad.touched || hasSecond ? " on" : ""}`}>
          {pad.pressed
            ? t("gamepad.pressed")
            : twoFingers
              ? t("gamepad.twoFingers")
              : pad.touched || hasSecond
                ? t("gamepad.touched")
                : t("gamepad.idle")}
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className={`pt-gt-pad-svg${wide ? " wide" : ""}`} role="img" aria-label={title}>
        <rect
          x="4"
          y="4"
          width={w - 8}
          height={h - 8}
          rx="8"
          fill="rgba(6, 9, 14, 0.56)"
          stroke={pad.pressed ? "#e6d58a" : pad.touched || hasSecond ? "#7bdcc5" : "rgba(255,255,255,0.12)"}
          strokeWidth="1.2"
        />
        <line x1={w / 2} y1="6" x2={w / 2} y2={h - 6} stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
        <line x1="6" y1={h / 2} x2={w - 6} y2={h / 2} stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
        {pad.trail.length > 1 && (
          <polyline points={trailPts} fill="none" stroke="rgba(123, 220, 197, 0.55)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {secondFinger && secondFinger.trail.length > 1 && (
          <polyline points={trailPts2} fill="none" stroke="rgba(98, 217, 245, 0.62)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {(pad.touched || pad.pressed) && (
          <>
            <circle cx={cx.toFixed(1)} cy={cy.toFixed(1)} r={pad.pressed ? "7.5" : "5.5"} fill={pad.pressed ? "rgba(230, 213, 138, 0.28)" : "rgba(123, 220, 197, 0.25)"} />
            <circle cx={cx.toFixed(1)} cy={cy.toFixed(1)} r="3.4" fill={pad.pressed ? "#e6d58a" : "#7bdcc5"} />
          </>
        )}
        {hasSecond && (
          <>
            <circle cx={cx2.toFixed(1)} cy={cy2.toFixed(1)} r="6" fill="rgba(98, 217, 245, 0.28)" />
            <circle cx={cx2.toFixed(1)} cy={cy2.toFixed(1)} r="3.4" fill="#62d9f5" />
          </>
        )}
      </svg>
      <div className="pt-gt-pad-foot">
        <span>
          {twoFingers && secondFinger
            ? `F1 ${pad.x.toFixed(2)},${pad.y.toFixed(2)} · F2 ${secondFinger.x.toFixed(2)},${secondFinger.y.toFixed(2)}`
            : pad.touched || pad.pressed
              ? `${pad.x.toFixed(2)}, ${pad.y.toFixed(2)}`
              : hasSecond && secondFinger
                ? `F2 ${secondFinger.x.toFixed(2)}, ${secondFinger.y.toFixed(2)}`
                : "-"}
        </span>
        {showPressure && (
          <div className="pt-gt-pressure-wrap">
            <div className="pt-gt-pressure-bar"><div className="pt-gt-pressure-fill" style={{ width: `${Math.round(pad.pressure * 100)}%` }} /></div>
            <span>{Math.round(pad.pressure * 100)}%</span>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Tactile Miniature-Hardware CAD Steam Deck / External Controller Stage:
 * - Uses official Valve 2022 CAD exterior silhouette with sculpted matte gradients,
 *   recessed button wells, speaker grilles, matte-textured trackpads, and crisp vector glyphs.
 * - Rear grips (L4/L5/R4/R5) sit cleanly along the outer grip flanks, keeping the glass screen
 *   pure for the single authoritative tested-button HUD.
 * - Behind-trackpad LRA vibration ripples reflect real hardware actuator locations.
 */
export function ControllerVectorStage({
  device,
  buttons,
  tested,
  ls,
  rs,
  l2,
  r2,
  leftPad,
  rightPad,
  secondFinger,
  leftMotorOn,
  rightMotorOn,
  lightbarColor,
  playerLedMask,
  muteLedMode,
  guideLedPct,
  activeNames,
  testedCount,
  totalCount,
}: {
  device: GamepadDeviceInfo;
  buttons: number;
  tested: number;
  ls: StickStats;
  rs: StickStats;
  l2: number;
  r2: number;
  leftPad: PadTrailState;
  rightPad: PadTrailState;
  secondFinger: PadTrailState;
  leftMotorOn: boolean;
  rightMotorOn: boolean;
  lightbarColor: string;
  playerLedMask: number;
  muteLedMode: MuteLedMode;
  guideLedPct: number;
  activeNames: string[];
  testedCount: number;
  totalCount: number;
}) {
  const isDeck = device.kind === "steam_deck";
  const labels = faceLabelsForKind(device.kind, device.handheld_model);
  const btnCls = (bit: number) =>
    (buttons & bit) !== 0 ? "pt-v-btn active" : (tested & bit) !== 0 ? "pt-v-btn tested" : "pt-v-btn";
  const pct = totalCount > 0 ? Math.round((testedCount / totalCount) * 100) : 0;

  if (isDeck) {
    return (
      <svg viewBox="-180 -69 360 134" className="pt-gt-cad-svg" data-stage-kind="steam_deck" role="img" aria-label={device.name}>
        <defs>
          <linearGradient id="pt-deck-body" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#283341" />
            <stop offset="48%" stopColor="#19212c" />
            <stop offset="100%" stopColor="#0e141d" />
          </linearGradient>
          <linearGradient id="pt-deck-screen" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#131e2c" />
            <stop offset="60%" stopColor="#0a1018" />
            <stop offset="100%" stopColor="#070b11" />
          </linearGradient>
          <radialGradient id="pt-stick-cap" cx="38%" cy="32%" r="65%">
            <stop offset="0%" stopColor="#354456" />
            <stop offset="100%" stopColor="#141c26" />
          </radialGradient>
          <pattern id="pt-pad-grain" width="4" height="4" patternUnits="userSpaceOnUse">
            <circle cx="1.5" cy="1.5" r="0.45" fill="rgba(255,255,255,0.06)" />
          </pattern>
        </defs>

        {/* Rear Grip Paddles cleanly flanking outer grip silhouettes (not inside screen) */}
        {[
          ["L4", HID_BTN.L4, -177, -14],
          ["L5", HID_BTN.L5, -175, 11],
          ["R4", HID_BTN.R4, 152, -14],
          ["R5", HID_BTN.R5, 150, 11],
        ].map(([id, bit, x, y]) => (
          <g key={String(id)} data-btn={String(id)} className={`${btnCls(Number(bit))} rear`}>
            <rect x={Number(x)} y={Number(y)} width="25" height="19" rx="5.5" strokeDasharray="3 1.8" />
            <text x={Number(x) + 12.5} y={Number(y) + 12.3} textAnchor="middle" className="pt-v-txt">{id}</text>
          </g>
        ))}

        {/* Official Valve CAD Shoulder Bumpers (L1 / R1) with clear non-overlapping callouts */}
        <g data-btn="L1" className={btnCls(HID_BTN.L1)}>
          <path d={DECK_FRONT_CAD.l1} />
          <text x="-134" y="-61.2" textAnchor="middle" className="pt-v-ext-lbl">L1</text>
        </g>
        <g data-btn="R1" className={btnCls(HID_BTN.R1)}>
          <path d={DECK_FRONT_CAD.r1} />
          <text x="134" y="-61.2" textAnchor="middle" className="pt-v-ext-lbl">R1</text>
        </g>

        {/* Official Valve CAD Exterior Shell with tactile matte bevels */}
        <path d={DECK_FRONT_CAD.shell} fill="url(#pt-deck-body)" stroke="rgba(255,255,255,0.24)" strokeWidth="1.4" />
        {/* Subtle inner grip contour lines */}
        <path d="M-126,54 C-136,42 -141,22 -141,-2 C-141,-22 -139,-38 -134,-49" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1.2" />
        <path d="M126,54 C136,42 141,22 141,-2 C141,-22 139,-38 134,-49" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1.2" />
        {/* Speaker grilles below trackpads */}
        <g fill="rgba(255,255,255,0.14)">
          {[0, 4, 8, 12].map((dx) => (
            <g key={dx}>
              <rect x={-114 + dx} y="34" width="2.2" height="5" rx="1" />
              <rect x={-114 + dx} y="41" width="2.2" height="5" rx="1" />
              <rect x={100 + dx} y="34" width="2.2" height="5" rx="1" />
              <rect x={100 + dx} y="41" width="2.2" height="5" rx="1" />
            </g>
          ))}
        </g>

        {/* Pure Dark Glass Screen + Clean Single-Authority Tested HUD */}
        <path d={DECK_FRONT_CAD.screenBezel} fill="url(#pt-deck-screen)" stroke="rgba(98,217,245,0.24)" strokeWidth="1.05" />
        <rect x="-78" y="-45" width="156" height="90" rx="4" fill="none" stroke="rgba(255,255,255,0.045)" strokeWidth="0.8" />
        <g>
          <text x="0" y="-12" textAnchor="middle" className={activeNames.length > 0 ? "pt-v-hud-val active" : "pt-v-hud-val"}>
            {activeNames.length > 0 ? activeNames.slice(0, 4).join(" · ") : `${testedCount} / ${totalCount}`}
          </text>
          <rect x="-46" y="3" width="92" height="5" rx="2.5" fill="rgba(255,255,255,0.09)" />
          <rect x="-46" y="3" width={(92 * pct / 100).toFixed(1)} height="5" rx="2.5" fill="#7bdcc5" />
          <text x="0" y="21" textAnchor="middle" className="pt-v-hud-sub">
            {t("gamepad.testedLabel")} {pct}% · {device.vid}:{device.pid}
          </text>
        </g>

        {/* Sculpted D-Pad recess & cross keys */}
        <circle cx="-131.7" cy="-39.0" r="12.2" fill="rgba(6,10,16,0.58)" stroke="rgba(255,255,255,0.08)" strokeWidth="0.9" />
        <g>
          <g data-btn="DU" className={btnCls(HID_BTN.DU)}>
            <rect x="-135.4" y="-50.4" width="7.4" height="8.6" rx="1.8" />
            <text x="-131.7" y="-44.2" textAnchor="middle" className="pt-v-txt sm">↑</text>
          </g>
          <g data-btn="DD" className={btnCls(HID_BTN.DD)}>
            <rect x="-135.4" y="-36.2" width="7.4" height="8.6" rx="1.8" />
            <text x="-131.7" y="-30.0" textAnchor="middle" className="pt-v-txt sm">↓</text>
          </g>
          <g data-btn="DL" className={btnCls(HID_BTN.DL)}>
            <rect x="-143.1" y="-42.7" width="8.6" height="7.4" rx="1.8" />
            <text x="-138.8" y="-37.0" textAnchor="middle" className="pt-v-txt sm">←</text>
          </g>
          <g data-btn="DR" className={btnCls(HID_BTN.DR)}>
            <rect x="-128.9" y="-42.7" width="8.6" height="7.4" rx="1.8" />
            <text x="-124.6" y="-37.0" textAnchor="middle" className="pt-v-txt sm">→</text>
          </g>
          <circle cx="-131.7" cy="-39.0" r="2.8" fill="rgba(20,28,38,0.9)" />
        </g>

        {/* Sculpted ABXY wells & glossy keycaps */}
        {[
          ["Y", HID_BTN.Y, 131.7, -47.8, labels.y],
          ["A", HID_BTN.A, 131.7, -30.3, labels.a],
          ["X", HID_BTN.X, 123.0, -39.0, labels.x],
          ["B", HID_BTN.B, 139.6, -39.0, labels.b],
        ].map(([id, bit, cx, cy, lbl]) => (
          <g key={String(id)} data-btn={String(id)} className={btnCls(Number(bit))}>
            <circle cx={Number(cx)} cy={Number(cy)} r="5.5" fill="rgba(5,9,14,0.68)" stroke="none" />
            <circle cx={Number(cx)} cy={Number(cy)} r="4.6" />
            <text x={Number(cx)} y={Number(cy) + 2.2} textAnchor="middle" className="pt-v-txt sm">{lbl}</text>
          </g>
        ))}

        {/* View / Menu cleanly separated from L1/R1 & top bezel */}
        <g data-btn="VIEW" className={btnCls(STEAM_DECK_SYS_BUTTON_LAYOUT.VIEW)}>
          <path d={DECK_FRONT_CAD.view} />
          <text x="-103.5" y="-61.2" textAnchor="middle" className="pt-v-ext-lbl sm">VIEW</text>
        </g>
        <g data-btn="MENU" className={btnCls(STEAM_DECK_SYS_BUTTON_LAYOUT.MENU)}>
          <path d={DECK_FRONT_CAD.menu} />
          <text x="103.5" y="-61.2" textAnchor="middle" className="pt-v-ext-lbl sm">MENU</text>
        </g>

        {/* Steam / QAM with enlarged legible labels */}
        <g data-btn="STEAM" className={btnCls(STEAM_DECK_SYS_BUTTON_LAYOUT.STEAM)}>
          <path d={DECK_FRONT_CAD.steam} />
          <text x="-97.7" y="26.9" textAnchor="middle" className="pt-v-sys">STEAM</text>
        </g>
        <g data-btn="QAM" className={btnCls(STEAM_DECK_SYS_BUTTON_LAYOUT.QAM)}>
          <path d={DECK_FRONT_CAD.qam} />
          <text x="97.7" y="26.7" textAnchor="middle" className="pt-v-sys">···</text>
        </g>

        {/* Left & Right Sticks with capacitive collar & concave cap */}
        <g data-btn="LS_CAP" className={btnCls(HID_BTN.LS_CAP)}>
          <path d={DECK_FRONT_CAD.lsRing} fill="rgba(7,11,17,0.85)" />
        </g>
        <g data-btn="L3" className={btnCls(HID_BTN.L3)}>
          <circle cx={(-102.9 + ls.x * 5.0).toFixed(1)} cy={(-34.0 + ls.y * 5.0).toFixed(1)} r="6.1" fill="url(#pt-stick-cap)" />
          <circle cx={(-102.9 + ls.x * 5.0).toFixed(1)} cy={(-34.0 + ls.y * 5.0).toFixed(1)} r="4.3" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="0.7" />
          <text x={(-102.9 + ls.x * 5.0).toFixed(1)} y={(-31.9 + ls.y * 5.0).toFixed(1)} textAnchor="middle" className="pt-v-sys">L3</text>
        </g>
        <g data-btn="RS_CAP" className={btnCls(HID_BTN.RS_CAP)}>
          <path d={DECK_FRONT_CAD.rsRing} fill="rgba(7,11,17,0.85)" />
        </g>
        <g data-btn="R3" className={btnCls(HID_BTN.R3)}>
          <circle cx={(102.9 + rs.x * 5.0).toFixed(1)} cy={(-34.0 + rs.y * 5.0).toFixed(1)} r="6.1" fill="url(#pt-stick-cap)" />
          <circle cx={(102.9 + rs.x * 5.0).toFixed(1)} cy={(-34.0 + rs.y * 5.0).toFixed(1)} r="4.3" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="0.7" />
          <text x={(102.9 + rs.x * 5.0).toFixed(1)} y={(-31.9 + rs.y * 5.0).toFixed(1)} textAnchor="middle" className="pt-v-sys">R3</text>
        </g>

        {/* Matte Textured Dual Trackpads + Behind-Trackpad LRA Vibration Ripples */}
        <g>
          <path
            d={DECK_FRONT_CAD.lp}
            fill={leftPad.pressed ? "rgba(230,213,138,0.24)" : leftPad.touched ? "rgba(123,220,197,0.16)" : "rgba(10,15,23,0.85)"}
            stroke={leftMotorOn ? "#e6d58a" : leftPad.pressed ? "#e6d58a" : leftPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.24)"}
            strokeWidth={leftMotorOn ? "1.6" : "1.1"}
          />
          <path d={DECK_FRONT_CAD.lp} fill="url(#pt-pad-grain)" pointerEvents="none" />
          {leftMotorOn && (
            <>
              <circle cx="-105.8" cy="-0.8" r="10" className="pt-v-lra-wave w1" />
              <circle cx="-105.8" cy="-0.8" r="15" className="pt-v-lra-wave w2" />
            </>
          )}
          {(leftPad.touched || leftPad.pressed) && (
            <circle cx={(-121.8 + leftPad.x * 32).toFixed(1)} cy={(-16.8 + leftPad.y * 32).toFixed(1)} r="3.4" fill={leftPad.pressed ? "#e6d58a" : "#7bdcc5"} />
          )}
        </g>
        <g>
          <path
            d={DECK_FRONT_CAD.rp}
            fill={rightPad.pressed ? "rgba(230,213,138,0.24)" : rightPad.touched ? "rgba(123,220,197,0.16)" : "rgba(10,15,23,0.85)"}
            stroke={rightMotorOn ? "#e6d58a" : rightPad.pressed ? "#e6d58a" : rightPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.24)"}
            strokeWidth={rightMotorOn ? "1.6" : "1.1"}
          />
          <path d={DECK_FRONT_CAD.rp} fill="url(#pt-pad-grain)" pointerEvents="none" />
          {rightMotorOn && (
            <>
              <circle cx="105.8" cy="-0.8" r="10" className="pt-v-lra-wave w1" />
              <circle cx="105.8" cy="-0.8" r="15" className="pt-v-lra-wave w2" />
            </>
          )}
          {(rightPad.touched || rightPad.pressed) && (
            <circle cx={(89.8 + rightPad.x * 32).toFixed(1)} cy={(-16.8 + rightPad.y * 32).toFixed(1)} r="3.4" fill={rightPad.pressed ? "#e6d58a" : "#7bdcc5"} />
          )}
        </g>
      </svg>
    );
  }

  if (device.kind === "handheld_pc") {
    const hm: HandheldGamepadModel = device.handheld_model ?? "generic_handheld";
    const bp = resolveHandheldCadBlueprint(hm, device.name);
    const isAllyX = hm === "rog_ally_x";
    const rearCount = resolveRearButtonCount(device);
    const hasQam = Boolean(device.capabilities.qam_button);
    const hasShare = Boolean(device.capabilities.share_button);
    const hasGuide = hasGuideButtonCapability(device);
    const hasCc = hasXboxAllyCcCapability(device);
    const shareBit = HID_BTN.SHARE;
    const hasDualPads = Boolean(device.capabilities.touchpad && device.capabilities.dual_trackpads);
    const hasSinglePad = Boolean(device.capabilities.touchpad && !device.capabilities.dual_trackpads);
    const gradId = `pt-hh-body-${bp.id}`;
    const gripGradId = `pt-hh-grip-${bp.id}`;
    const screenGradId = `pt-hh-scr-${bp.id}`;
    const stickGradId = `pt-hh-stk-${bp.id}`;

    const renderSysShape = (spec: HandheldSysBtnSpec) => {
      if (spec.shape === "orb") {
        return <circle cx={spec.cx} cy={spec.cy} r={spec.r ?? 4.6} />;
      }
      if (spec.shape === "rhomboid") {
        const hw = spec.w / 2;
        const hh = spec.h / 2;
        const sk = spec.skew ?? 2.2;
        return (
          <polygon
            points={`${(spec.cx - hw + sk).toFixed(1)},${(spec.cy - hh).toFixed(1)} ${(spec.cx + hw + sk).toFixed(1)},${(spec.cy - hh).toFixed(1)} ${(spec.cx + hw - sk).toFixed(1)},${(spec.cy + hh).toFixed(1)} ${(spec.cx - hw - sk).toFixed(1)},${(spec.cy + hh).toFixed(1)}`}
          />
        );
      }
      return (
        <rect
          x={(spec.cx - spec.w / 2).toFixed(1)}
          y={(spec.cy - spec.h / 2).toFixed(1)}
          width={spec.w}
          height={spec.h}
          rx={spec.rx ?? 2.0}
        />
      );
    };

    const rearSpecs = rearCount === 4 ? bp.rear4 : rearCount === 2 ? bp.rear2 : [];

    return (
      <svg
        viewBox={bp.viewBox}
        className={`pt-gt-cad-svg${bp.lightShell ? " light-shell" : ""}`}
        data-stage-kind="handheld_pc"
        data-handheld-model={hm}
        data-blueprint-id={bp.id}
        data-ally-x={isAllyX ? "1" : undefined}
        role="img"
        aria-label={device.name}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={bp.bodyStops[0]} />
            <stop offset="52%" stopColor={bp.bodyStops[1]} />
            <stop offset="100%" stopColor={bp.bodyStops[2]} />
          </linearGradient>
          {bp.gripOverlay && (
            <linearGradient id={gripGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={bp.gripOverlay.stops[0]} />
              <stop offset="55%" stopColor={bp.gripOverlay.stops[1]} />
              <stop offset="100%" stopColor={bp.gripOverlay.stops[2]} />
            </linearGradient>
          )}
          <linearGradient id={screenGradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#121d2b" />
            <stop offset="60%" stopColor="#090f17" />
            <stop offset="100%" stopColor="#060a10" />
          </linearGradient>
          <radialGradient id={stickGradId} cx="38%" cy="32%" r="65%">
            <stop offset="0%" stopColor="#38485c" />
            <stop offset="100%" stopColor="#121923" />
          </radialGradient>
        </defs>

        {/* Capability-driven Model-Sculpted Rear Macro Paddles */}
        {rearSpecs.map((rp) => (
          <g key={rp.id} data-btn={rp.id} className={`${btnCls(rp.bit)} rear`}>
            {rp.path ? (
              <path d={rp.path} strokeDasharray="3 1.8" strokeLinejoin="round" />
            ) : (
              <rect x={rp.x} y={rp.y} width={rp.w} height={rp.h} rx="5.2" strokeDasharray="3 1.8" />
            )}
            <text x={rp.lx} y={rp.ly} textAnchor="middle" className="pt-v-txt">{rp.label}</text>
          </g>
        ))}

        {/* Peeking LT / RT Analog Hall Trigger Caps */}
        <path
          d={bp.ltPath}
          fill={l2 > 0.04 ? "rgba(98,217,245,0.46)" : bp.lightShell ? "#334155" : "#111822"}
          stroke={l2 > 0.04 ? "#7bdcc5" : bp.lightShell ? "rgba(30,41,59,0.55)" : "rgba(255,255,255,0.22)"}
          strokeWidth="1.05"
        />
        <path
          d={bp.rtPath}
          fill={r2 > 0.04 ? "rgba(98,217,245,0.46)" : bp.lightShell ? "#334155" : "#111822"}
          stroke={r2 > 0.04 ? "#7bdcc5" : bp.lightShell ? "rgba(30,41,59,0.55)" : "rgba(255,255,255,0.22)"}
          strokeWidth="1.05"
        />

        {/* Top LB / RB Shoulder Bumpers */}
        <g data-btn="L1" className={btnCls(HID_BTN.L1)}>
          <path d={bp.lbPath} />
          <text x={bp.lbLabelPos[0]} y={bp.lbLabelPos[1]} textAnchor="middle" className="pt-v-ext-lbl">{labels.lb}</text>
        </g>
        <g data-btn="R1" className={btnCls(HID_BTN.R1)}>
          <path d={bp.rbPath} />
          <text x={bp.rbLabelPos[0]} y={bp.rbLabelPos[1]} textAnchor="middle" className="pt-v-ext-lbl">{labels.rb}</text>
        </g>

        {/* Top-Edge Port / Exhaust Architectural Ticks */}
        {bp.topEdgeTicks.map((tk, idx) => (
          <rect
            key={`tk-${idx}`}
            x={tk.x}
            y={tk.y}
            width={tk.w}
            height={tk.h}
            rx={tk.h * 0.45}
            fill={tk.accent ? "rgba(98,217,245,0.34)" : "#0d131c"}
            stroke={bp.lightShell ? "rgba(30,41,59,0.45)" : "rgba(255,255,255,0.2)"}
            strokeWidth="0.65"
          />
        ))}

        {/* Bespoke Handheld Exterior Shell + Two-Tone / Glass Island / Grip Architecture */}
        <path d={bp.shellPath} fill={`url(#${gradId})`} stroke={bp.shellStroke} strokeWidth="1.45" />
        {bp.gripOverlay && (
          <>
            <path d={bp.gripOverlay.leftPath} fill={`url(#${gripGradId})`} opacity={bp.gripOverlay.opacity} />
            <path d={bp.gripOverlay.rightPath} fill={`url(#${gripGradId})`} opacity={bp.gripOverlay.opacity} />
          </>
        )}
        {bp.centerGlassIsland && (
          <rect
            x={bp.centerGlassIsland.x}
            y={bp.centerGlassIsland.y}
            width={bp.centerGlassIsland.w}
            height={bp.centerGlassIsland.h}
            rx={bp.centerGlassIsland.rx}
            fill="#0d131c"
            stroke="rgba(15,23,42,0.55)"
            strokeWidth="1.0"
          />
        )}
        {bp.accentLines.map((ln, idx) => (
          <path
            key={`acc-${idx}`}
            d={ln.d}
            fill="none"
            stroke={ln.stroke}
            strokeWidth={ln.width}
            strokeDasharray={ln.dash}
            strokeLinecap="round"
          />
        ))}
        {bp.gripStippleCenters && bp.gripStippleCenters.map(([gx, gy], idx) => (
          <circle
            key={`stp-${idx}`}
            cx={gx}
            cy={gy}
            r="0.85"
            fill={bp.lightShell ? "rgba(51,65,85,0.32)" : "rgba(255,255,255,0.12)"}
          />
        ))}

        {/* Dual Palm-Grip Rumble Waves */}
        {leftMotorOn && (
          <>
            <circle cx={bp.rumbleLeft[0]} cy={bp.rumbleLeft[1]} r="10" className="pt-v-lra-wave w1" />
            <circle cx={bp.rumbleLeft[0]} cy={bp.rumbleLeft[1]} r="15" className="pt-v-lra-wave w2" />
          </>
        )}
        {rightMotorOn && (
          <>
            <circle cx={bp.rumbleRight[0]} cy={bp.rumbleRight[1]} r="10" className="pt-v-lra-wave w1" />
            <circle cx={bp.rumbleRight[0]} cy={bp.rumbleRight[1]} r="15" className="pt-v-lra-wave w2" />
          </>
        )}

        {/* Center Widescreen Display Bezel + Authoritative Tested Progress HUD */}
        <rect
          x={bp.screen.x}
          y={bp.screen.y}
          width={bp.screen.w}
          height={bp.screen.h}
          rx={bp.screen.rx}
          fill={`url(#${screenGradId})`}
          stroke={bp.screen.stroke}
          strokeWidth="1.08"
        />
        {bp.frontCamera && (
          <g aria-hidden="true">
            <circle cx={bp.frontCamera[0]} cy={bp.frontCamera[1]} r="2.1" fill="#070b10" stroke="rgba(98,217,245,0.5)" strokeWidth="0.65" />
            <circle cx={bp.frontCamera[0]} cy={bp.frontCamera[1]} r="0.8" fill="#38bdf8" />
          </g>
        )}
        <g>
          <text x="0" y={bp.screen.y + bp.screen.h * 0.38} textAnchor="middle" className={activeNames.length > 0 ? "pt-v-hud-val active" : "pt-v-hud-val"}>
            {activeNames.length > 0 ? activeNames.slice(0, 4).join(" · ") : `${testedCount} / ${totalCount}`}
          </text>
          <rect x="-48" y={bp.screen.y + bp.screen.h * 0.53} width="96" height="5" rx="2.5" fill="rgba(255,255,255,0.09)" />
          <rect x="-48" y={bp.screen.y + bp.screen.h * 0.53} width={(96 * pct / 100).toFixed(1)} height="5" rx="2.5" fill="#7bdcc5" />
          <text x="0" y={bp.screen.y + bp.screen.h * 0.72} textAnchor="middle" className="pt-v-hud-sub">
            {t("gamepad.testedLabel")} {pct}% · {device.vid}:{device.pid}
          </text>
        </g>

        {/* Model-Specific System Buttons: VIEW / MENU / OEM HOME (MSI / AC / XBOX / LEGION / ZONE / AYA) / QAM */}
        <g data-btn="VIEW" className={btnCls(bp.sysButtonLayout.VIEW)}>
          {renderSysShape(bp.viewBtn)}
          <text x={bp.viewBtn.lx} y={bp.viewBtn.ly} textAnchor="middle" className={`pt-v-sys${bp.viewBtn.onGrip ? " on-grip" : ""}`}>{labels.view}</text>
        </g>
        <g data-btn="MENU" className={btnCls(bp.sysButtonLayout.MENU)}>
          {renderSysShape(bp.menuBtn)}
          <text x={bp.menuBtn.lx} y={bp.menuBtn.ly} textAnchor="middle" className={`pt-v-sys${bp.menuBtn.onGrip ? " on-grip" : ""}`}>{labels.menu}</text>
        </g>
        {hasGuide && (
          <g data-btn="STEAM" className={btnCls(bp.sysButtonLayout.STEAM)}>
            {renderSysShape(bp.homeBtn)}
            {bp.homeBtn.xboxCrest && (
              <path
                d={`M ${(bp.homeBtn.cx - 1.9).toFixed(1)},${(bp.homeBtn.cy - 1.7).toFixed(1)} Q ${bp.homeBtn.cx.toFixed(1)},${bp.homeBtn.cy.toFixed(1)} ${(bp.homeBtn.cx + 1.9).toFixed(1)},${(bp.homeBtn.cy + 1.7).toFixed(1)} M ${(bp.homeBtn.cx + 1.9).toFixed(1)},${(bp.homeBtn.cy - 1.7).toFixed(1)} Q ${bp.homeBtn.cx.toFixed(1)},${bp.homeBtn.cy.toFixed(1)} ${(bp.homeBtn.cx - 1.9).toFixed(1)},${(bp.homeBtn.cy + 1.7).toFixed(1)}`}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.05"
                strokeLinecap="round"
              />
            )}
            <text x={bp.homeBtn.lx} y={bp.homeBtn.ly} textAnchor="middle" className={`pt-v-sys${bp.homeBtn.onGrip ? " on-grip" : ""}`}>{labels.home}</text>
          </g>
        )}
        {bp.auxBtn && (bp.auxBtn.bit !== HID_BTN.CC || hasCc) && (
          <g data-btn={bp.auxBtn.label} className={btnCls(bp.auxBtn.bit)}>
            {renderSysShape({ shape: "pill", ...bp.auxBtn })}
            <text x={bp.auxBtn.lx} y={bp.auxBtn.ly} textAnchor="middle" className={`pt-v-sys${bp.auxBtn.onGrip ? " on-grip" : ""}`}>{bp.auxBtn.label}</text>
          </g>
        )}
        {bp.staticSilkscreens?.map((sk) => (
          <g key={sk.id} data-static-silkscreen={sk.id} className="pt-v-static-silkscreen" aria-hidden="true">
            <rect
              x={(sk.cx - sk.w / 2).toFixed(1)}
              y={(sk.cy - sk.h / 2).toFixed(1)}
              width={sk.w}
              height={sk.h}
              rx={sk.rx ?? 2.0}
              fill="rgba(15,21,30,0.38)"
              stroke="rgba(203,213,225,0.22)"
              strokeWidth="0.75"
              strokeDasharray="1.6 1.2"
            />
            <text
              x={sk.lx}
              y={sk.ly}
              textAnchor="middle"
              fill="rgba(203,213,225,0.44)"
              className={`pt-v-sys${sk.onGrip ? " on-grip" : ""}`}
            >
              {sk.label}
            </text>
          </g>
        ))}
        {hasQam && (
          <g data-btn="QAM" className={btnCls(bp.sysButtonLayout.QAM)}>
            {renderSysShape(bp.qamBtn)}
            <text x={bp.qamBtn.lx} y={bp.qamBtn.ly} textAnchor="middle" className={`pt-v-sys${bp.qamBtn.onGrip ? " on-grip" : ""}`}>{bp.qamBtn.customLabel ?? "QAM"}</text>
          </g>
        )}
        {hasShare && (
          <g data-btn="SHARE" className={btnCls(shareBit)}>
            <rect x="-5.4" y={(bp.screen.y + bp.screen.h - 9.2).toFixed(1)} width="10.8" height="4.8" rx="2.4" />
            <text x="0" y={(bp.screen.y + bp.screen.h - 5.6).toFixed(1)} textAnchor="middle" className="pt-v-sys">SHARE</text>
          </g>
        )}

        {/* Left Hall/Analog Thumbstick (LS) + Optional ZOTAC Radial Dial Collar */}
        {bp.radialDials && (
          <g stroke="rgba(234,179,84,0.72)" strokeWidth="0.9" aria-hidden="true">
            <circle cx={bp.lsPos[0]} cy={bp.lsPos[1]} r="13.8" fill="none" stroke="rgba(234,179,84,0.34)" strokeWidth="0.8" />
            {[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((deg) => {
              const rad = (deg * Math.PI) / 180;
              return (
                <line
                  key={`ld-${deg}`}
                  x1={(bp.lsPos[0] + Math.cos(rad) * 12.2).toFixed(1)}
                  y1={(bp.lsPos[1] + Math.sin(rad) * 12.2).toFixed(1)}
                  x2={(bp.lsPos[0] + Math.cos(rad) * 14.1).toFixed(1)}
                  y2={(bp.lsPos[1] + Math.sin(rad) * 14.1).toFixed(1)}
                />
              );
            })}
          </g>
        )}
        <circle cx={bp.lsPos[0]} cy={bp.lsPos[1]} r="11.2" fill="rgba(6,10,16,0.88)" stroke={bp.leftStickRing} strokeWidth="1.4" />
        {bp.stickInnerHalo && (
          <circle cx={bp.lsPos[0]} cy={bp.lsPos[1]} r="9.4" fill="none" stroke={bp.leftStickRing} strokeOpacity="0.38" strokeWidth="0.75" />
        )}
        <g data-btn="L3" className={btnCls(HID_BTN.L3)}>
          <circle cx={(bp.lsPos[0] + ls.x * 5.0).toFixed(1)} cy={(bp.lsPos[1] + ls.y * 5.0).toFixed(1)} r="7.0" fill={`url(#${stickGradId})`} />
          <circle cx={(bp.lsPos[0] + ls.x * 5.0).toFixed(1)} cy={(bp.lsPos[1] + ls.y * 5.0).toFixed(1)} r="4.8" fill="none" stroke="rgba(255,255,255,0.24)" strokeWidth="0.7" />
          <text x={(bp.lsPos[0] + ls.x * 5.0).toFixed(1)} y={(bp.lsPos[1] + 2.1 + ls.y * 5.0).toFixed(1)} textAnchor="middle" className="pt-v-sys">{labels.ls}</text>
        </g>

        {/* Sculpted Cross or 8-Way Circular Faceted Dish D-Pad */}
        <circle
          cx={bp.dpadPos[0]}
          cy={bp.dpadPos[1]}
          r={bp.dpadStyle === "dish8" ? "12.8" : "12.2"}
          fill={bp.dpadStyle === "dish8" ? "rgba(15,21,30,0.94)" : "rgba(6,10,16,0.72)"}
          stroke={bp.dpadStyle === "dish8" ? "rgba(148,184,220,0.36)" : bp.lightShell ? "rgba(15,23,42,0.38)" : "rgba(255,255,255,0.15)"}
          strokeWidth={bp.dpadStyle === "dish8" ? "1.15" : "0.95"}
        />
        {bp.dpadStyle === "dish8" && (
          <g stroke="rgba(255,255,255,0.14)" strokeWidth="0.75" pointerEvents="none">
            <line x1={bp.dpadPos[0] - 8.8} y1={bp.dpadPos[1] - 8.8} x2={bp.dpadPos[0] + 8.8} y2={bp.dpadPos[1] + 8.8} />
            <line x1={bp.dpadPos[0] + 8.8} y1={bp.dpadPos[1] - 8.8} x2={bp.dpadPos[0] - 8.8} y2={bp.dpadPos[1] + 8.8} />
            <circle cx={bp.dpadPos[0]} cy={bp.dpadPos[1]} r="9.6" fill="none" stroke="rgba(98,217,245,0.14)" strokeDasharray="2.2 2.2" />
          </g>
        )}
        <g>
          <g data-btn="DU" className={btnCls(HID_BTN.DU)}>
            <rect x={bp.dpadPos[0] - 3.7} y={bp.dpadPos[1] - 11.4} width="7.4" height="8.4" rx="1.8" />
            <text x={bp.dpadPos[0]} y={bp.dpadPos[1] - 5.3} textAnchor="middle" className="pt-v-txt sm">↑</text>
          </g>
          <g data-btn="DD" className={btnCls(HID_BTN.DD)}>
            <rect x={bp.dpadPos[0] - 3.7} y={bp.dpadPos[1] + 3.0} width="7.4" height="8.4" rx="1.8" />
            <text x={bp.dpadPos[0]} y={bp.dpadPos[1] + 9.1} textAnchor="middle" className="pt-v-txt sm">↓</text>
          </g>
          <g data-btn="DL" className={btnCls(HID_BTN.DL)}>
            <rect x={bp.dpadPos[0] - 11.4} y={bp.dpadPos[1] - 3.7} width="8.4" height="7.4" rx="1.8" />
            <text x={bp.dpadPos[0] - 7.2} y={bp.dpadPos[1] + 2.0} textAnchor="middle" className="pt-v-txt sm">←</text>
          </g>
          <g data-btn="DR" className={btnCls(HID_BTN.DR)}>
            <rect x={bp.dpadPos[0] + 3.0} y={bp.dpadPos[1] - 3.7} width="8.4" height="7.4" rx="1.8" />
            <text x={bp.dpadPos[0] + 7.2} y={bp.dpadPos[1] + 2.0} textAnchor="middle" className="pt-v-txt sm">→</text>
          </g>
          <circle cx={bp.dpadPos[0]} cy={bp.dpadPos[1]} r="2.5" fill="rgba(18,26,36,0.94)" />
        </g>

        {/* ABXY Face Buttons */}
        {[
          ["Y", HID_BTN.Y, bp.abxyCenter[0], bp.abxyCenter[1] - 8.8, labels.y, bp.rgbAbxy ? "#facc15" : undefined],
          ["A", HID_BTN.A, bp.abxyCenter[0], bp.abxyCenter[1] + 8.8, labels.a, bp.rgbAbxy ? "#4ade80" : undefined],
          ["X", HID_BTN.X, bp.abxyCenter[0] - 8.8, bp.abxyCenter[1], labels.x, bp.rgbAbxy ? "#38bdf8" : undefined],
          ["B", HID_BTN.B, bp.abxyCenter[0] + 8.8, bp.abxyCenter[1], labels.b, bp.rgbAbxy ? "#f87171" : undefined],
        ].map(([id, bit, cx, cy, lbl, ringTint]) => (
          <g key={String(id)} data-btn={String(id)} className={btnCls(Number(bit))}>
            <circle cx={Number(cx)} cy={Number(cy)} r="5.5" fill="rgba(5,9,14,0.78)" stroke={ringTint ? String(ringTint) : "none"} strokeOpacity={ringTint ? "0.45" : undefined} strokeWidth={ringTint ? "0.7" : undefined} />
            <circle cx={Number(cx)} cy={Number(cy)} r="4.6" />
            <text x={Number(cx)} y={Number(cy) + 2.1} textAnchor="middle" className="pt-v-txt sm">{lbl}</text>
          </g>
        ))}

        {/* Right Hall/Analog Thumbstick (RS) + Optional ZOTAC Radial Dial Collar */}
        {bp.radialDials && (
          <g stroke="rgba(234,179,84,0.72)" strokeWidth="0.9" aria-hidden="true">
            <circle cx={bp.rsPos[0]} cy={bp.rsPos[1]} r="13.8" fill="none" stroke="rgba(234,179,84,0.34)" strokeWidth="0.8" />
            {[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((deg) => {
              const rad = (deg * Math.PI) / 180;
              return (
                <line
                  key={`rd-${deg}`}
                  x1={(bp.rsPos[0] + Math.cos(rad) * 12.2).toFixed(1)}
                  y1={(bp.rsPos[1] + Math.sin(rad) * 12.2).toFixed(1)}
                  x2={(bp.rsPos[0] + Math.cos(rad) * 14.1).toFixed(1)}
                  y2={(bp.rsPos[1] + Math.sin(rad) * 14.1).toFixed(1)}
                />
              );
            })}
          </g>
        )}
        <circle cx={bp.rsPos[0]} cy={bp.rsPos[1]} r="11.2" fill="rgba(6,10,16,0.88)" stroke={bp.rightStickRing} strokeWidth="1.4" />
        {bp.stickInnerHalo && (
          <circle cx={bp.rsPos[0]} cy={bp.rsPos[1]} r="9.4" fill="none" stroke={bp.rightStickRing} strokeOpacity="0.38" strokeWidth="0.75" />
        )}
        <g data-btn="R3" className={btnCls(HID_BTN.R3)}>
          <circle cx={(bp.rsPos[0] + rs.x * 5.0).toFixed(1)} cy={(bp.rsPos[1] + rs.y * 5.0).toFixed(1)} r="7.0" fill={`url(#${stickGradId})`} />
          <circle cx={(bp.rsPos[0] + rs.x * 5.0).toFixed(1)} cy={(bp.rsPos[1] + rs.y * 5.0).toFixed(1)} r="4.8" fill="none" stroke="rgba(255,255,255,0.24)" strokeWidth="0.7" />
          <text x={(bp.rsPos[0] + rs.x * 5.0).toFixed(1)} y={(bp.rsPos[1] + 2.1 + rs.y * 5.0).toFixed(1)} textAnchor="middle" className="pt-v-sys">{labels.rs}</text>
        </g>

        {/* Capability-driven Dual Trackpads (ZOTAC ZONE, AYANEO Kun, NEXT 2) or Single Right Trackpad (Legion Go 20x20 vs Legion Go S 12x12 micro-pad) */}
        {hasDualPads && (() => {
          const lpBox = bp.leftPadRect ?? { x: -151, y: 21, w: 21, h: 21, rx: 3.4 };
          return (
            <g data-trackpad="left">
              <rect
                x={lpBox.x}
                y={lpBox.y}
                width={lpBox.w}
                height={lpBox.h}
                rx={lpBox.rx}
                fill={leftPad.pressed ? "rgba(230,213,138,0.26)" : leftPad.touched ? "rgba(123,220,197,0.18)" : "rgba(10,15,23,0.88)"}
                stroke={leftPad.pressed ? "#e6d58a" : leftPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.28)"}
                strokeWidth="1.05"
              />
              {(leftPad.touched || leftPad.pressed) && (
                <circle
                  cx={(lpBox.x + 2 + leftPad.x * (lpBox.w - 4)).toFixed(1)}
                  cy={(lpBox.y + 2 + leftPad.y * (lpBox.h - 4)).toFixed(1)}
                  r="2.5"
                  fill={leftPad.pressed ? "#e6d58a" : "#7bdcc5"}
                />
              )}
            </g>
          );
        })()}
        {(hasSinglePad || hasDualPads) && (() => {
          const rPad = hasDualPads ? rightPad : leftPad;
          const rpBox = hasDualPads
            ? (bp.rightPadRect ?? { x: 130, y: 21, w: 21, h: 21, rx: 3.4 })
            : (bp.rightPadRect ?? { x: 117, y: 26, w: 20, h: 20, rx: 3.2 });
          return (
            <g data-trackpad="right">
              <rect
                x={rpBox.x}
                y={rpBox.y}
                width={rpBox.w}
                height={rpBox.h}
                rx={rpBox.rx}
                fill={rPad.pressed ? "rgba(230,213,138,0.26)" : rPad.touched ? "rgba(123,220,197,0.18)" : "rgba(10,15,23,0.88)"}
                stroke={rPad.pressed ? "#e6d58a" : rPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.28)"}
                strokeWidth="1.05"
              />
              {(rPad.touched || rPad.pressed) && (
                <circle
                  cx={(rpBox.x + 2 + rPad.x * (rpBox.w - 4)).toFixed(1)}
                  cy={(rpBox.y + 2 + rPad.y * (rpBox.h - 4)).toFixed(1)}
                  r={rpBox.w <= 14 ? "2.0" : "2.5"}
                  fill={rPad.pressed ? "#e6d58a" : "#7bdcc5"}
                />
              )}
            </g>
          );
        })()}

        {/* Model-Specific Front Acoustic Speaker Grilles */}
        <g stroke={bp.speakerStroke} strokeWidth="1.05" strokeLinecap="round" aria-hidden="true">
          {bp.speakerSegments.map(([x1, y1, x2, y2], idx) => (
            <line key={`spk-${idx}`} x1={x1} y1={y1} x2={x2} y2={y2} />
          ))}
        </g>
      </svg>
    );
  }

  if (device.kind === "dualsense" || device.kind === "dualshock") {
    const isDualSense = device.kind === "dualsense";
    const padStroke = leftPad.pressed
      ? "#e6d58a"
      : leftPad.touched
        ? "#7bdcc5"
        : isDualSense
          ? "rgba(255,255,255,0.52)"
          : "rgba(255,255,255,0.26)";
    return (
      <svg viewBox={DUALSENSE_FRONT_ART.viewBox} className="pt-gt-cad-svg ps5" data-stage-kind={device.kind} role="img" aria-label={device.name}>
        <defs>
          <linearGradient id="pt-ds-shell" x1="0" y1="0" x2="0" y2="1">
            {isDualSense ? (
              <>
                <stop offset="0%" stopColor="#e5edf6" />
                <stop offset="48%" stopColor="#bcc9d8" />
                <stop offset="100%" stopColor="#7f91a6" />
              </>
            ) : (
              <>
                <stop offset="0%" stopColor="#2f3d4f" />
                <stop offset="55%" stopColor="#1b2431" />
                <stop offset="100%" stopColor="#0f151e" />
              </>
            )}
          </linearGradient>
          <linearGradient id="pt-ds-chin" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#222e3d" />
            <stop offset="35%" stopColor="#101722" />
            <stop offset="100%" stopColor="#070b11" />
          </linearGradient>
          <linearGradient id="pt-ds-pad" x1="0" y1="0" x2="0" y2="1">
            {isDualSense ? (
              <>
                <stop offset="0%" stopColor="#dde7f2" />
                <stop offset="100%" stopColor="#a7b7c9" />
              </>
            ) : (
              <>
                <stop offset="0%" stopColor="#212d3b" />
                <stop offset="100%" stopColor="#111822" />
              </>
            )}
          </linearGradient>
          <radialGradient id="pt-ds-stick-cap" cx="36%" cy="32%" r="68%">
            <stop offset="0%" stopColor="#435469" />
            <stop offset="65%" stopColor="#1a2432" />
            <stop offset="100%" stopColor="#0b1018" />
          </radialGradient>
          <clipPath id="pt-ds-shell-clip">
            <path d={DUALSENSE_FRONT_ART.shell} />
          </clipPath>
        </defs>

        {/* Peeking Adaptive L2 / R2 Trigger Caps */}
        <path
          d={DUALSENSE_FRONT_ART.l2Cap}
          fill={l2 > 0.04 ? "rgba(98,217,245,0.45)" : "#121a24"}
          stroke={l2 > 0.04 ? "#7bdcc5" : "rgba(255,255,255,0.22)"}
          strokeWidth="1.1"
        />
        <path
          d={DUALSENSE_FRONT_ART.r2Cap}
          fill={r2 > 0.04 ? "rgba(98,217,245,0.45)" : "#121a24"}
          stroke={r2 > 0.04 ? "#7bdcc5" : "rgba(255,255,255,0.22)"}
          strokeWidth="1.1"
        />

        {/* Sculpted L1 / R1 Shoulder Bumpers */}
        <g data-btn="L1" className={btnCls(HID_BTN.L1)}>
          <path d={DUALSENSE_FRONT_ART.l1} />
          <text x="91" y="20.2" textAnchor="middle" className="pt-v-sys">L1</text>
        </g>
        <g data-btn="R1" className={btnCls(HID_BTN.R1)}>
          <path d={DUALSENSE_FRONT_ART.r1} />
          <text x="269" y="20.2" textAnchor="middle" className="pt-v-sys">R1</text>
        </g>

        {/* Sculpted Two-Tone Outer Shell Wings + Clipped Glossy Obsidian Lower Chin */}
        <path
          d={DUALSENSE_FRONT_ART.shell}
          fill="url(#pt-ds-shell)"
          stroke={isDualSense ? "rgba(240,247,255,0.6)" : "rgba(255,255,255,0.26)"}
          strokeWidth="1.4"
        />
        <g clipPath="url(#pt-ds-shell-clip)">
          <path d={DUALSENSE_FRONT_ART.blackChin} fill="url(#pt-ds-chin)" />
          <path
            d={DUALSENSE_FRONT_ART.chinSeam}
            fill="none"
            stroke={isDualSense ? "rgba(240,248,255,0.52)" : "rgba(255,255,255,0.22)"}
            strokeWidth="1.25"
          />
          <path
            d={DUALSENSE_FRONT_ART.leftWingContour}
            fill="none"
            stroke={isDualSense ? "rgba(255,255,255,0.34)" : "rgba(255,255,255,0.12)"}
            strokeWidth="1.1"
          />
          <path
            d={DUALSENSE_FRONT_ART.rightWingContour}
            fill="none"
            stroke={isDualSense ? "rgba(255,255,255,0.34)" : "rgba(255,255,255,0.12)"}
            strokeWidth="1.1"
          />
          <circle cx="78" cy="72" r="26" fill={isDualSense ? "rgba(18,28,42,0.1)" : "rgba(0,0,0,0.22)"} />
          <circle cx="282" cy="72" r="26" fill={isDualSense ? "rgba(18,28,42,0.1)" : "rgba(0,0,0,0.22)"} />
        </g>

        {/* Voice-Coil Grip Actuator Ripples */}
        {leftMotorOn && (
          <>
            <circle cx="56" cy="166" r="13" className="pt-v-lra-wave w1" />
            <circle cx="56" cy="166" r="21" className="pt-v-lra-wave w2" />
          </>
        )}
        {rightMotorOn && (
          <>
            <circle cx="304" cy="166" r="13" className="pt-v-lra-wave w1" />
            <circle cx="304" cy="166" r="21" className="pt-v-lra-wave w2" />
          </>
        )}

        {/* Iconic Trapezoidal Touchpad + Live Synced RGB Lightbar + 5 Player LEDs + 2-Finger Touch */}
        <g>
          {lightbarColor !== "#000000" && (
            <>
              <path d={DUALSENSE_FRONT_ART.lightbarLeft} fill="none" stroke={lightbarColor} strokeWidth="4.8" strokeLinecap="round" opacity="0.38" />
              <path d={DUALSENSE_FRONT_ART.lightbarRight} fill="none" stroke={lightbarColor} strokeWidth="4.8" strokeLinecap="round" opacity="0.38" />
              <path d={DUALSENSE_FRONT_ART.lightbarLeft} fill="none" stroke={lightbarColor} strokeWidth="1.9" strokeLinecap="round" />
              <path d={DUALSENSE_FRONT_ART.lightbarRight} fill="none" stroke={lightbarColor} strokeWidth="1.9" strokeLinecap="round" />
            </>
          )}
          <path
            d={DUALSENSE_FRONT_ART.touchpad}
            fill={leftPad.pressed ? "rgba(230,213,138,0.34)" : leftPad.touched || secondFinger.touched ? "rgba(123,220,197,0.26)" : "url(#pt-ds-pad)"}
            stroke={padStroke}
            strokeWidth="1.25"
          />
          {/* 5 Hardware Player LED Pin-Lights Along Bottom Touchpad Rim */}
          {[0, 1, 2, 3, 4].map((idx) => {
            const lit = ((playerLedMask >> idx) & 1) !== 0;
            const px = 164 + idx * 8;
            return (
              <circle
                key={idx}
                cx={px}
                cy="73.2"
                r={lit ? "1.65" : "1.1"}
                fill={lit ? "#eef8ff" : "rgba(12,18,26,0.45)"}
                stroke={lit ? "#62d9f5" : "none"}
                strokeWidth={lit ? "0.7" : "0"}
              />
            );
          })}
          {(leftPad.touched || leftPad.pressed) && (
            <circle
              cx={(137 + leftPad.x * 86).toFixed(1)}
              cy={(29 + leftPad.y * 42).toFixed(1)}
              r="4.2"
              fill={leftPad.pressed ? "#e6d58a" : "#7bdcc5"}
              stroke="#081118"
              strokeWidth="1"
            />
          )}
          {secondFinger.touched && (
            <circle
              cx={(137 + secondFinger.x * 86).toFixed(1)}
              cy={(29 + secondFinger.y * 42).toFixed(1)}
              r="4.2"
              fill="#62d9f5"
              stroke="#081118"
              strokeWidth="1"
            />
          )}
        </g>

        {/* Vertical Slanted CREATE & OPTIONS Pill Buttons */}
        <g data-btn="VIEW" className={btnCls(HID_BTN.VIEW)} transform="translate(115, 40) rotate(-10)">
          <rect x="-3.5" y="-8.5" width="7" height="17" rx="3.5" />
        </g>
        <g data-btn="MENU" className={btnCls(HID_BTN.MENU)} transform="translate(245, 40) rotate(10)">
          <rect x="-3.5" y="-8.5" width="7" height="17" rx="3.5" />
        </g>

        {/* Split 4-Chevron DualSense D-Pad */}
        <g transform="translate(78, 72)">
          <g data-btn="DU" className={btnCls(HID_BTN.DU)}><path d={DUALSENSE_FRONT_ART.dpadUp} /></g>
          <g data-btn="DD" className={btnCls(HID_BTN.DD)}><path d={DUALSENSE_FRONT_ART.dpadDown} /></g>
          <g data-btn="DL" className={btnCls(HID_BTN.DL)}><path d={DUALSENSE_FRONT_ART.dpadLeft} /></g>
          <g data-btn="DR" className={btnCls(HID_BTN.DR)}><path d={DUALSENSE_FRONT_ART.dpadRight} /></g>
        </g>

        {/* Translucent Dark-Glass Face Buttons with Crisp Geometric PlayStation Symbols */}
        <g transform="translate(282, 72)">
          <g data-btn="Y" className={btnCls(HID_BTN.Y)} transform="translate(0, -17.5)">
            <circle cx="0" cy="0" r="9.4" />
            <polygon points="0,-4.4 4.3,3.2 -4.3,3.2" className="pt-ds-sym" />
          </g>
          <g data-btn="B" className={btnCls(HID_BTN.B)} transform="translate(17.5, 0)">
            <circle cx="0" cy="0" r="9.4" />
            <circle cx="0" cy="0" r="4.1" className="pt-ds-sym" />
          </g>
          <g data-btn="A" className={btnCls(HID_BTN.A)} transform="translate(0, 17.5)">
            <circle cx="0" cy="0" r="9.4" />
            <path d="M -3.6 -3.6 L 3.6 3.6 M 3.6 -3.6 L -3.6 3.6" className="pt-ds-sym" />
          </g>
          <g data-btn="X" className={btnCls(HID_BTN.X)} transform="translate(-17.5, 0)">
            <circle cx="0" cy="0" r="9.4" />
            <rect x="-3.6" y="-3.6" width="7.2" height="7.2" rx="0.7" className="pt-ds-sym" />
          </g>
        </g>

        {/* Center Speaker Micro-Perforations, PS Button & Mic Mute Bar */}
        <g fill="rgba(255,255,255,0.24)">
          {[-8, -4, 0, 4, 8].map((dx) => (
            <g key={dx}>
              <circle cx={180 + dx} cy="91" r="0.95" />
              <circle cx={180 + dx} cy="95" r="0.95" />
              <circle cx={180 + dx} cy="99" r="0.95" />
            </g>
          ))}
        </g>
        {hasGuideButtonCapability(device) && (
          <g data-btn="STEAM" className={btnCls(HID_BTN.STEAM)}>
            <circle cx="180" cy="115" r="9.2" />
            <text x="180" y="117.6" textAnchor="middle" className="pt-v-sys">{labels.home}</text>
          </g>
        )}
        {Boolean(device.capabilities.mute_button) && (
          <g data-btn="MUTE" className={`${btnCls(HID_BTN.MUTE)}${muteLedMode === "on" ? " mute-on" : muteLedMode === "pulse" ? " mute-pulse" : ""}`}>
            <rect x="170.5" y="131" width="19" height="4.4" rx="2.2" />
          </g>
        )}
        {Boolean(device.capabilities.share_button) && (
          <g data-btn="SHARE" className={btnCls(HID_BTN.SHARE)}>
            <rect x="171.5" y="140" width="17" height="8" rx="4" />
            <text x="180" y="145.6" textAnchor="middle" className="pt-v-sys">SHARE</text>
          </g>
        )}
        {Boolean(device.capabilities.qam_button) && (
          <g data-btn="QAM" className={btnCls(HID_BTN.QAM)}>
            <rect x="171.5" y="150" width="17" height="8" rx="4" />
            <text x="180" y="155.6" textAnchor="middle" className="pt-v-sys">···</text>
          </g>
        )}
        {resolveRearButtonCount(device) >= 2 && (
          <>
            <g data-btn="L4" className={btnCls(HID_BTN.L4)}><rect x="6" y="128" width="18" height="11" rx="4" /><text x="15" y="136" textAnchor="middle" className="pt-v-sys">L4</text></g>
            {resolveRearButtonCount(device) === 4 && (
              <g data-btn="L5" className={btnCls(HID_BTN.L5)}><rect x="6" y="144" width="18" height="11" rx="4" /><text x="15" y="152" textAnchor="middle" className="pt-v-sys">L5</text></g>
            )}
            <g data-btn="R4" className={btnCls(HID_BTN.R4)}><rect x="336" y="128" width="18" height="11" rx="4" /><text x="345" y="136" textAnchor="middle" className="pt-v-sys">R4</text></g>
            {resolveRearButtonCount(device) === 4 && (
              <g data-btn="R5" className={btnCls(HID_BTN.R5)}><rect x="336" y="144" width="18" height="11" rx="4" /><text x="345" y="152" textAnchor="middle" className="pt-v-sys">R5</text></g>
            )}
          </>
        )}

        {/* Symmetrical Lower Thumbsticks Seated in Glossy Black Bezel */}
        <g transform="translate(134, 115)">
          <circle cx="0" cy="0" r="18.5" fill="rgba(4,7,12,0.88)" stroke="rgba(255,255,255,0.22)" strokeWidth="1.25" />
          <g data-btn="L3" className={btnCls(HID_BTN.L3)}>
            <circle cx={(ls.x * 6.5).toFixed(1)} cy={(ls.y * 6.5).toFixed(1)} r="12.2" fill="url(#pt-ds-stick-cap)" />
            <circle cx={(ls.x * 6.5).toFixed(1)} cy={(ls.y * 6.5).toFixed(1)} r="8.2" fill="none" stroke="rgba(255,255,255,0.24)" strokeWidth="0.9" />
            <text x={(ls.x * 6.5).toFixed(1)} y={(ls.y * 6.5 + 2.5).toFixed(1)} textAnchor="middle" className="pt-v-sys">L3</text>
          </g>
        </g>
        <g transform="translate(226, 115)">
          <circle cx="0" cy="0" r="18.5" fill="rgba(4,7,12,0.88)" stroke="rgba(255,255,255,0.22)" strokeWidth="1.25" />
          <g data-btn="R3" className={btnCls(HID_BTN.R3)}>
            <circle cx={(rs.x * 6.5).toFixed(1)} cy={(rs.y * 6.5).toFixed(1)} r="12.2" fill="url(#pt-ds-stick-cap)" />
            <circle cx={(rs.x * 6.5).toFixed(1)} cy={(rs.y * 6.5).toFixed(1)} r="8.2" fill="none" stroke="rgba(255,255,255,0.24)" strokeWidth="0.9" />
            <text x={(rs.x * 6.5).toFixed(1)} y={(rs.y * 6.5 + 2.5).toFixed(1)} textAnchor="middle" className="pt-v-sys">R3</text>
          </g>
        </g>

        {/* Clean Lower-Bay Tested / Active HUD Pill */}
        <g transform="translate(180, 178)">
          <rect x="-54" y="-15" width="108" height="30" rx="8" fill="rgba(8,13,20,0.78)" stroke="rgba(123,220,197,0.26)" strokeWidth="1" />
          <text x="0" y="-1.5" textAnchor="middle" className={`pt-v-hud-val sm${activeNames.length ? " active" : ""}`}>
            {activeNames.length > 0 ? activeNames.slice(0, 3).join(" · ") : `${testedCount}/${totalCount}`}
          </text>
          <text x="0" y="9.5" textAnchor="middle" className="pt-v-hud-sub">
            {activeNames.length > 0 ? `${testedCount}/${totalCount} · ${pct}%` : `${t("gamepad.testedLabel")} · ${pct}%`}
          </text>
        </g>
      </svg>
    );
  }

  if (device.kind === "xbox") {
    const ledRatio = Math.max(0, Math.min(1, guideLedPct / 100));
    const orbLum = Math.round(44 + Math.pow(ledRatio, 0.72) * 211);
    const orbFill = `rgb(${orbLum}, ${Math.min(255, orbLum + 3)}, ${Math.min(255, orbLum + 7)})`;
    const haloOpacity = (ledRatio * 0.78).toFixed(2);
    const hasShare = Boolean(device.capabilities.share_button);
    const hasXboxQam = Boolean(device.capabilities.qam_button);
    const hasXboxGuide = hasGuideButtonCapability(device);
    const xboxRearCount = resolveRearButtonCount(device);
    return (
      <svg viewBox={XBOX_FRONT_ART.viewBox} className="pt-gt-cad-svg xbox" data-stage-kind="xbox" role="img" aria-label={device.name}>
        <defs>
          <linearGradient id="pt-xb-shell" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2a3340" />
            <stop offset="48%" stopColor="#1b222c" />
            <stop offset="100%" stopColor="#0f141c" />
          </linearGradient>
          <linearGradient id="pt-xb-crown" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#141a22" />
            <stop offset="100%" stopColor="#202834" />
          </linearGradient>
          <radialGradient id="pt-xb-stick" cx="38%" cy="32%" r="68%">
            <stop offset="0%" stopColor="#3e4b5c" />
            <stop offset="65%" stopColor="#1a212b" />
            <stop offset="100%" stopColor="#0b0f16" />
          </radialGradient>
          <radialGradient id="pt-xb-dish" cx="42%" cy="36%" r="65%">
            <stop offset="0%" stopColor="#2b3646" />
            <stop offset="70%" stopColor="#121822" />
            <stop offset="100%" stopColor="#090d14" />
          </radialGradient>
          <radialGradient id="pt-xb-nexus-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity={haloOpacity} />
            <stop offset="58%" stopColor="#e6f2fa" stopOpacity={(ledRatio * 0.34).toFixed(2)} />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="pt-xb-jewel" cx="35%" cy="28%" r="72%">
            <stop offset="0%" stopColor="#323d4d" />
            <stop offset="60%" stopColor="#141a23" />
            <stop offset="100%" stopColor="#090d13" />
          </radialGradient>
        </defs>

        {/* LT / RT Analog Trigger Caps */}
        <path
          d={XBOX_FRONT_ART.ltCap}
          fill={l2 > 0.04 ? "rgba(98,217,245,0.48)" : "#101620"}
          stroke={l2 > 0.04 ? "#7bdcc5" : "rgba(255,255,255,0.22)"}
          strokeWidth="1.1"
        />
        <path
          d={XBOX_FRONT_ART.rtCap}
          fill={r2 > 0.04 ? "rgba(98,217,245,0.48)" : "#101620"}
          stroke={r2 > 0.04 ? "#7bdcc5" : "rgba(255,255,255,0.22)"}
          strokeWidth="1.1"
        />

        {/* Contoured LB / RB Bumpers */}
        <g data-btn="L1" className={btnCls(HID_BTN.L1)}>
          <path d={XBOX_FRONT_ART.lb} />
          <text x="95" y="22.8" textAnchor="middle" className="pt-v-sys">{labels.lb}</text>
        </g>
        <g data-btn="R1" className={btnCls(HID_BTN.R1)}>
          <path d={XBOX_FRONT_ART.rb} />
          <text x="265" y="22.8" textAnchor="middle" className="pt-v-sys">{labels.rb}</text>
        </g>

        {/* Sculpted Carbon-Black Xbox Shell */}
        <path
          d={XBOX_FRONT_ART.shell}
          fill="url(#pt-xb-shell)"
          stroke="rgba(255,255,255,0.28)"
          strokeWidth="1.45"
        />
        {/* Signature Recessed Top Crown Bezel */}
        <path
          d={XBOX_FRONT_ART.topCrown}
          fill="url(#pt-xb-crown)"
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="0.95"
        />
        {/* Textured Side Grip Seams */}
        <path d={XBOX_FRONT_ART.leftGripPanel} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="1.2" strokeLinecap="round" />
        <path d={XBOX_FRONT_ART.rightGripPanel} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="1.2" strokeLinecap="round" />
        <path d={XBOX_FRONT_ART.leftGripInner} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="0.9" strokeLinecap="round" />
        <path d={XBOX_FRONT_ART.rightGripInner} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="0.9" strokeLinecap="round" />

        {/* Dual Asymmetric ERM Grip Vibration Waves */}
        {leftMotorOn && (
          <>
            <circle cx="58" cy="166" r="14" className="pt-v-lra-wave w1" />
            <circle cx="58" cy="166" r="22" className="pt-v-lra-wave w2" />
          </>
        )}
        {rightMotorOn && (
          <>
            <circle cx="302" cy="166" r="12" className="pt-v-lra-wave w1" />
            <circle cx="302" cy="166" r="19" className="pt-v-lra-wave w2" />
          </>
        )}

        {/* Xbox Nexus (Guide) Button: White Glowing Orb + Black X Slashes */}
        {hasXboxGuide && (
          <g data-btn="STEAM" className={`${btnCls(HID_BTN.STEAM)} xb-nexus`}>
            {ledRatio > 0.02 && <circle cx="180" cy="48" r="19" fill="url(#pt-xb-nexus-glow)" className="pt-xb-no-tint" />}
            <circle
              cx="180"
              cy="48"
              r="12.2"
              className="pt-xb-orb"
              style={{
                fill: orbFill,
                stroke: ledRatio > 0.05 ? "rgba(255,255,255,0.88)" : "rgba(255,255,255,0.28)",
              }}
            />
            <path
              d="M 173.8 41.6 C 177.2 44.4 182.8 49.4 186.4 54.4 M 186.2 41.6 C 182.8 44.4 177.2 49.4 173.6 54.4"
              fill="none"
              strokeWidth="2.45"
              strokeLinecap="round"
              className="pt-xb-x-slash"
            />
          </g>
        )}

        {/* View (Overlapping Windows), Menu (3 Bars), and Series X|S Share Capsule */}
        <g data-btn="VIEW" className={btnCls(HID_BTN.VIEW)}>
          <circle cx="151" cy="77" r="7.2" />
          <rect x="147.6" y="74.4" width="4.4" height="3.6" rx="0.7" fill="none" stroke="currentColor" strokeWidth="1" className="pt-xb-icon" />
          <path d="M 150.2 78.2 L 150.2 79.8 L 154.6 79.8 L 154.6 76.2 L 152.2 76.2" fill="none" stroke="currentColor" strokeWidth="1" className="pt-xb-icon" />
        </g>
        <g data-btn="MENU" className={btnCls(HID_BTN.MENU)}>
          <circle cx="209" cy="77" r="7.2" />
          <line x1="205.5" y1="74.5" x2="212.5" y2="74.5" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" className="pt-xb-icon" />
          <line x1="205.5" y1="77.0" x2="212.5" y2="77.0" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" className="pt-xb-icon" />
          <line x1="205.5" y1="79.5" x2="212.5" y2="79.5" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" className="pt-xb-icon" />
        </g>
        {hasShare && (
          <g data-btn="SHARE" className={btnCls(HID_BTN.SHARE)}>
            <rect x="171.5" y="88.5" width="17" height="10" rx="5" />
            <path d="M 176.8 94.8 L 176.8 96.3 L 183.2 96.3 L 183.2 94.8 M 180 94.8 L 180 90.8 M 178.1 92.5 L 180 90.6 L 181.9 92.5" fill="none" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" className="pt-xb-icon" />
          </g>
        )}
        {hasXboxQam && (
          <g data-btn="QAM" className={btnCls(HID_BTN.QAM)}>
            <rect x="171.5" y="102" width="17" height="10" rx="5" />
            <text x="180" y="109" textAnchor="middle" className="pt-v-sys">···</text>
          </g>
        )}

        {/* Asymmetrical Upper-Left Textured Thumbstick (LS) */}
        <g transform="translate(86, 76)">
          <circle cx="0" cy="0" r="19.5" fill="rgba(5,9,14,0.88)" stroke="rgba(255,255,255,0.2)" strokeWidth="1.25" />
          <g data-btn="L3" className={btnCls(HID_BTN.L3)}>
            <circle cx={(ls.x * 6.8).toFixed(1)} cy={(ls.y * 6.8).toFixed(1)} r="13.2" fill="url(#pt-xb-stick)" />
            <circle cx={(ls.x * 6.8).toFixed(1)} cy={(ls.y * 6.8).toFixed(1)} r="9.4" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="0.9" strokeDasharray="1.8 1.5" />
            <text x={(ls.x * 6.8).toFixed(1)} y={(ls.y * 6.8 + 2.6).toFixed(1)} textAnchor="middle" className="pt-v-sys">{labels.ls}</text>
          </g>
        </g>

        {/* Signature Xbox Series X|S Hybrid Faceted Circular Dish D-Pad */}
        <g transform="translate(132, 121)">
          <circle cx="0" cy="0" r="22" fill="url(#pt-xb-dish)" stroke="rgba(255,255,255,0.2)" strokeWidth="1.15" />
          <path d={XBOX_FRONT_ART.dpadOctagon} fill="none" stroke="rgba(255,255,255,0.11)" strokeWidth="0.85" />
          <line x1="-14.5" y1="-14.5" x2="14.5" y2="14.5" stroke="rgba(255,255,255,0.06)" strokeWidth="0.8" />
          <line x1="14.5" y1="-14.5" x2="-14.5" y2="14.5" stroke="rgba(255,255,255,0.06)" strokeWidth="0.8" />
          <g data-btn="DU" className={btnCls(HID_BTN.DU)}><path d={XBOX_FRONT_ART.dpadUp} /></g>
          <g data-btn="DD" className={btnCls(HID_BTN.DD)}><path d={XBOX_FRONT_ART.dpadDown} /></g>
          <g data-btn="DL" className={btnCls(HID_BTN.DL)}><path d={XBOX_FRONT_ART.dpadLeft} /></g>
          <g data-btn="DR" className={btnCls(HID_BTN.DR)}><path d={XBOX_FRONT_ART.dpadRight} /></g>
          <circle cx="0" cy="0" r="4.8" fill="#10161f" stroke="rgba(255,255,255,0.16)" strokeWidth="0.8" />
        </g>

        {/* Glossy Colored Xbox ABXY Jewels */}
        <g transform="translate(274, 76)">
          <g data-btn="Y" className={`${btnCls(HID_BTN.Y)} xb-y`}>
            <circle cx="0" cy="-17.5" r="8.8" fill="url(#pt-xb-jewel)" />
            <text x="0" y="-14.5" textAnchor="middle" className="pt-v-txt xb-glyph">Y</text>
          </g>
          <g data-btn="B" className={`${btnCls(HID_BTN.B)} xb-b`}>
            <circle cx="17.5" cy="0" r="8.8" fill="url(#pt-xb-jewel)" />
            <text x="17.5" y="3.0" textAnchor="middle" className="pt-v-txt xb-glyph">B</text>
          </g>
          <g data-btn="A" className={`${btnCls(HID_BTN.A)} xb-a`}>
            <circle cx="0" cy="17.5" r="8.8" fill="url(#pt-xb-jewel)" />
            <text x="0" y="20.5" textAnchor="middle" className="pt-v-txt xb-glyph">A</text>
          </g>
          <g data-btn="X" className={`${btnCls(HID_BTN.X)} xb-x`}>
            <circle cx="-17.5" cy="0" r="8.8" fill="url(#pt-xb-jewel)" />
            <text x="-17.5" y="3.0" textAnchor="middle" className="pt-v-txt xb-glyph">X</text>
          </g>
        </g>

        {/* Lower-Right Textured Thumbstick (RS) */}
        <g transform="translate(228, 121)">
          <circle cx="0" cy="0" r="19.5" fill="rgba(5,9,14,0.88)" stroke="rgba(255,255,255,0.2)" strokeWidth="1.25" />
          <g data-btn="R3" className={btnCls(HID_BTN.R3)}>
            <circle cx={(rs.x * 6.8).toFixed(1)} cy={(rs.y * 6.8).toFixed(1)} r="13.2" fill="url(#pt-xb-stick)" />
            <circle cx={(rs.x * 6.8).toFixed(1)} cy={(rs.y * 6.8).toFixed(1)} r="9.4" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="0.9" strokeDasharray="1.8 1.5" />
            <text x={(rs.x * 6.8).toFixed(1)} y={(rs.y * 6.8 + 2.6).toFixed(1)} textAnchor="middle" className="pt-v-sys">{labels.rs}</text>
          </g>
        </g>

        {/* Optional Xbox Elite Rear Paddles (P1-P4) */}
        {xboxRearCount >= 2 && (
          <>
            <g data-btn="L4" className={btnCls(HID_BTN.L4)}>
              <rect x="6" y="128" width="18" height="11" rx="4" />
              <text x="15" y="136" textAnchor="middle" className="pt-v-sys">P1</text>
            </g>
            {xboxRearCount === 4 && (
              <g data-btn="L5" className={btnCls(HID_BTN.L5)}>
                <rect x="6" y="144" width="18" height="11" rx="4" />
                <text x="15" y="152" textAnchor="middle" className="pt-v-sys">P2</text>
              </g>
            )}
            <g data-btn="R4" className={btnCls(HID_BTN.R4)}>
              <rect x="336" y="128" width="18" height="11" rx="4" />
              <text x="345" y="136" textAnchor="middle" className="pt-v-sys">P3</text>
            </g>
            {xboxRearCount === 4 && (
              <g data-btn="R5" className={btnCls(HID_BTN.R5)}>
                <rect x="336" y="144" width="18" height="11" rx="4" />
                <text x="345" y="152" textAnchor="middle" className="pt-v-sys">P4</text>
              </g>
            )}
          </>
        )}

        {/* Clean Lower-Bay Tested / Active HUD Pill */}
        <g transform="translate(180, 178)">
          <rect x="-54" y="-15" width="108" height="30" rx="8" fill="rgba(8,13,20,0.78)" stroke="rgba(123,220,197,0.26)" strokeWidth="1" />
          <text x="0" y="-1.5" textAnchor="middle" className={`pt-v-hud-val sm${activeNames.length ? " active" : ""}`}>
            {activeNames.length > 0 ? activeNames.slice(0, 3).join(" · ") : `${testedCount}/${totalCount}`}
          </text>
          <text x="0" y="9.5" textAnchor="middle" className="pt-v-hud-sub">
            {activeNames.length > 0 ? `${testedCount}/${totalCount} · ${pct}%` : `${t("gamepad.testedLabel")} · ${pct}%`}
          </text>
        </g>
      </svg>
    );
  }

  if (device.kind === "joycon_l" || device.kind === "joycon_r") {
    const isLeft = device.kind === "joycon_l";
    const stick = isLeft ? ls : rs;
    const trig = isLeft ? l2 : r2;
    const motorOn = isLeft ? leftMotorOn : rightMotorOn;
    const homeRatio = Math.max(0, Math.min(1, guideLedPct / 100));
    const sx = (isLeft ? 176 : 184) + stick.x * 8.5;
    const sy = (isLeft ? 76 : 134) + stick.y * 8.5;
    const bodyPath = isLeft
      ? "M 176 24 L 216 24 L 216 206 L 176 206 C 149 206 136 188 136 164 L 136 66 C 136 42 149 24 176 24 Z"
      : "M 184 24 L 144 24 L 144 206 L 184 206 C 211 206 224 188 224 164 L 224 66 C 224 42 211 24 184 24 Z";
    const shoulderPath = isLeft
      ? "M 140 50 C 142 30 156 17 182 16 L 211 16 L 211 24 L 176 24 C 154 24 143 35 140 50 Z"
      : "M 220 50 C 218 30 204 17 178 16 L 149 16 L 149 24 L 184 24 C 206 24 217 35 220 50 Z";
    const triggerPath = isLeft
      ? "M 152 17 C 162 10 176 7 204 8 L 204 15 L 154 19 Z"
      : "M 208 17 C 198 10 184 7 156 8 L 156 15 L 206 19 Z";
    const railX = isLeft ? 216 : 134;
    const railBtnX = isLeft ? 224 : 127;
    const railLabelX = isLeft ? 245 : 115;
    const railAnchor = isLeft ? "start" : "end";
    const ledX = isLeft ? 219.2 : 137.2;

    return (
      <svg viewBox="0 0 360 220" className={`pt-gt-cad-svg joycon ${isLeft ? "jc-l" : "jc-r"}`} data-stage-kind={device.kind} role="img" aria-label={device.name}>
        <defs>
          <linearGradient id="pt-jc-blue" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#1cc7f2" />
            <stop offset="55%" stopColor="#00a5d9" />
            <stop offset="100%" stopColor="#007ca8" />
          </linearGradient>
          <linearGradient id="pt-jc-red" x1="1" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ff655c" />
            <stop offset="55%" stopColor="#eb433b" />
            <stop offset="100%" stopColor="#bd2922" />
          </linearGradient>
          <radialGradient id="pt-jc-stick" cx="38%" cy="32%" r="68%">
            <stop offset="0%" stopColor="#434d5d" />
            <stop offset="65%" stopColor="#1b212b" />
            <stop offset="100%" stopColor="#0d1118" />
          </radialGradient>
        </defs>

        {/* Rear ZL / ZR digital trigger cap */}
        <path
          d={triggerPath}
          fill={trig > 0.04 ? "#7bdcc5" : "#121923"}
          stroke={trig > 0.04 ? "#ffffff" : "rgba(255,255,255,0.28)"}
          strokeWidth="1.15"
        />
        <text x={isLeft ? 132 : 228} y="15" textAnchor={isLeft ? "end" : "start"} className="pt-v-ext-lbl">{isLeft ? "ZL" : "ZR"}</text>

        {/* Top L / R shoulder bumper */}
        <g data-btn={isLeft ? "L1" : "R1"} className={btnCls(isLeft ? HID_BTN.L1 : HID_BTN.R1)}>
          <path d={shoulderPath} />
          <text x={isLeft ? 127 : 233} y="34" textAnchor={isLeft ? "end" : "start"} className="pt-v-ext-lbl">{isLeft ? "L" : "R"}</text>
        </g>

        {/* Anodized metal side rail */}
        <rect x={railX} y="32" width="10" height="166" rx="3" fill="#181f29" stroke="rgba(255,255,255,0.2)" strokeWidth="1" />
        {/* 4 Player LED slits on rail */}
        {[0, 1, 2, 3].map((idx) => {
          const on = ((playerLedMask >> idx) & 1) !== 0;
          return (
            <rect
              key={idx}
              x={ledX}
              y={101 + idx * 7.5}
              width="3.6"
              height="3.2"
              rx="1.2"
              fill={on ? "#4ade80" : "rgba(18,26,38,0.92)"}
              stroke={on ? "#bbf7d0" : "rgba(255,255,255,0.16)"}
              strokeWidth="0.6"
            />
          );
        })}

        {/* Side-rail SL / SR physical micro-switches (L: upper=SL, lower=SR; R: upper=SR, lower=SL) */}
        <g
          data-btn={isLeft ? "SL_L" : "SR_R"}
          className={btnCls(isLeft ? HID_BTN.SL_L : HID_BTN.SR_R)}
        >
          <rect x={railBtnX} y="54" width="9" height="32" rx="3" />
          <text x={railLabelX} y="73" textAnchor={railAnchor} className="pt-v-ext-lbl">{isLeft ? "SL" : "SR"}</text>
        </g>
        <g
          data-btn={isLeft ? "SR_L" : "SL_R"}
          className={btnCls(isLeft ? HID_BTN.SR_L : HID_BTN.SL_R)}
        >
          <rect x={railBtnX} y="144" width="9" height="32" rx="3" />
          <text x={railLabelX} y="163" textAnchor={railAnchor} className="pt-v-ext-lbl">{isLeft ? "SR" : "SL"}</text>
        </g>

        {/* Joy-Con colored shell */}
        <path
          d={bodyPath}
          fill={isLeft ? "url(#pt-jc-blue)" : "url(#pt-jc-red)"}
          stroke="rgba(255,255,255,0.34)"
          strokeWidth="1.4"
        />

        {motorOn && (
          <>
            <circle cx={isLeft ? 168 : 192} cy="172" r="14" className="pt-v-lra-wave w1" />
            <circle cx={isLeft ? 168 : 192} cy="172" r="22" className="pt-v-lra-wave w2" />
          </>
        )}

        {isLeft ? (
          <>
            {/* Minus (-) */}
            <g data-btn="VIEW" className={btnCls(HID_BTN.VIEW)}>
              <rect x="193" y="39" width="13.5" height="5.2" rx="2.4" />
            </g>

            {/* Left Stick */}
            <g data-btn="L3" className={btnCls(HID_BTN.L3)}>
              <circle cx="176" cy="76" r="18" fill="rgba(10,16,24,0.68)" stroke="rgba(255,255,255,0.22)" strokeWidth="1.15" />
              <circle cx={sx} cy={sy} r="12.2" fill="url(#pt-jc-stick)" stroke={(buttons & HID_BTN.L3) ? "#ffffff" : "rgba(255,255,255,0.36)"} strokeWidth="1.25" />
              <text x={sx} y={sy + 2.8} textAnchor="middle" className="pt-v-txt sm">LS</text>
            </g>

            {/* 4 separate circular Joy-Con directional buttons */}
            <g data-btn="DU" className={btnCls(HID_BTN.DU)}>
              <circle cx="176" cy="119" r="8.2" />
              <path d="M 176 115.6 L 179.4 121.2 L 172.6 121.2 Z" className="pt-jc-arrow" />
            </g>
            <g data-btn="DD" className={btnCls(HID_BTN.DD)}>
              <circle cx="176" cy="153" r="8.2" />
              <path d="M 176 156.4 L 179.4 150.8 L 172.6 150.8 Z" className="pt-jc-arrow" />
            </g>
            <g data-btn="DL" className={btnCls(HID_BTN.DL)}>
              <circle cx="159" cy="136" r="8.2" />
              <path d="M 155.6 136 L 161.2 132.6 L 161.2 139.4 Z" className="pt-jc-arrow" />
            </g>
            <g data-btn="DR" className={btnCls(HID_BTN.DR)}>
              <circle cx="193" cy="136" r="8.2" />
              <path d="M 196.4 136 L 190.8 132.6 L 190.8 139.4 Z" className="pt-jc-arrow" />
            </g>

            {/* Square Capture Button */}
            <g data-btn="SHARE" className={btnCls(HID_BTN.SHARE)}>
              <rect x="190" y="170" width="13.5" height="13.5" rx="2.6" />
              <circle cx="196.75" cy="176.75" r="3.4" className="pt-sw-icon" strokeWidth="1.15" />
            </g>
          </>
        ) : (
          <>
            {/* Plus (+) */}
            <g data-btn="MENU" className={btnCls(HID_BTN.MENU)}>
              <path d="M 158 36 L 163 36 L 163 40 L 167 40 L 167 45 L 163 45 L 163 49 L 158 49 L 158 45 L 154 45 L 154 40 L 158 40 Z" />
            </g>

            {/* Nintendo X / A / B / Y diamond */}
            <g data-btn="X" className={btnCls(HID_BTN.X)}>
              <circle cx="184" cy="59" r="8.2" />
              <text x="184" y="61.9" textAnchor="middle" className="pt-v-txt">X</text>
            </g>
            <g data-btn="B" className={btnCls(HID_BTN.B)}>
              <circle cx="201" cy="76" r="8.2" />
              <text x="201" y="78.9" textAnchor="middle" className="pt-v-txt">A</text>
            </g>
            <g data-btn="A" className={btnCls(HID_BTN.A)}>
              <circle cx="184" cy="93" r="8.2" />
              <text x="184" y="95.9" textAnchor="middle" className="pt-v-txt">B</text>
            </g>
            <g data-btn="Y" className={btnCls(HID_BTN.Y)}>
              <circle cx="167" cy="76" r="8.2" />
              <text x="167" y="78.9" textAnchor="middle" className="pt-v-txt">Y</text>
            </g>

            {/* Right Stick */}
            <g data-btn="R3" className={btnCls(HID_BTN.R3)}>
              <circle cx="184" cy="134" r="18" fill="rgba(10,16,24,0.68)" stroke="rgba(255,255,255,0.22)" strokeWidth="1.15" />
              <circle cx={sx} cy={sy} r="12.2" fill="url(#pt-jc-stick)" stroke={(buttons & HID_BTN.R3) ? "#ffffff" : "rgba(255,255,255,0.36)"} strokeWidth="1.25" />
              <text x={sx} y={sy + 2.8} textAnchor="middle" className="pt-v-txt sm">RS</text>
            </g>

            {/* HOME button with translucent cyan ring */}
            <g data-btn="STEAM" className={`${btnCls(HID_BTN.STEAM)} sw-home`}>
              <circle
                cx="164"
                cy="176"
                r="9.4"
                fill="none"
                stroke={device.capabilities.guide_led ? `rgba(56,189,248,${(0.35 + homeRatio * 0.65).toFixed(2)})` : "rgba(180,225,250,0.45)"}
                strokeWidth="1.8"
                className="pt-sw-no-tint"
              />
              <circle cx="164" cy="176" r="7.2" />
              <path d="M 160.6 176.4 L 164 173.1 L 167.4 176.4 M 161.7 176.1 L 161.7 179.2 L 166.3 179.2 L 166.3 176.1" className="pt-sw-icon" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" />
            </g>
          </>
        )}
      </svg>
    );
  }

  if (device.kind === "joycon_pair") {
    const lsx = 90 + ls.x * 7.8;
    const lsy = 78 + ls.y * 7.8;
    const rsx = 270 + rs.x * 7.8;
    const rsy = 132 + rs.y * 7.8;
    const homeRatio = Math.max(0, Math.min(1, guideLedPct / 100));
    return (
      <svg viewBox="0 0 360 220" className="pt-gt-cad-svg joycon jc-pair" data-stage-kind="joycon_pair" role="img" aria-label={device.name}>
        <defs>
          <linearGradient id="pt-jcp-blue" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#1cc7f2" />
            <stop offset="55%" stopColor="#00a5d9" />
            <stop offset="100%" stopColor="#007ca8" />
          </linearGradient>
          <linearGradient id="pt-jcp-red" x1="1" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ff655c" />
            <stop offset="55%" stopColor="#eb433b" />
            <stop offset="100%" stopColor="#bd2922" />
          </linearGradient>
          <linearGradient id="pt-jcp-grip" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#262f3d" />
            <stop offset="100%" stopColor="#141a24" />
          </linearGradient>
          <radialGradient id="pt-jcp-stick" cx="38%" cy="32%" r="68%">
            <stop offset="0%" stopColor="#434d5d" />
            <stop offset="65%" stopColor="#1b212b" />
            <stop offset="100%" stopColor="#0d1118" />
          </radialGradient>
        </defs>

        {/* Center Joy-Con Comfort Grip bridge */}
        <path
          d="M 134 42 L 226 42 L 226 168 C 226 180 218 188 206 188 L 154 188 C 142 188 134 180 134 168 Z"
          fill="url(#pt-jcp-grip)"
          stroke="rgba(255,255,255,0.16)"
          strokeWidth="1.1"
        />
        <rect x="150" y="56" width="60" height="106" rx="10" fill="rgba(9,13,20,0.45)" stroke="rgba(255,255,255,0.08)" strokeWidth="0.9" />
        {/* Dual synced Player LED columns on center grip */}
        {[0, 1, 2, 3].map((idx) => {
          const on = ((playerLedMask >> idx) & 1) !== 0;
          return (
            <g key={idx}>
              <rect x="158" y={92 + idx * 10} width="6" height="3.2" rx="1.2" fill={on ? "#4ade80" : "rgba(18,26,38,0.92)"} stroke={on ? "#bbf7d0" : "rgba(255,255,255,0.15)"} strokeWidth="0.55" />
              <rect x="196" y={92 + idx * 10} width="6" height="3.2" rx="1.2" fill={on ? "#4ade80" : "rgba(18,26,38,0.92)"} stroke={on ? "#bbf7d0" : "rgba(255,255,255,0.15)"} strokeWidth="0.55" />
            </g>
          );
        })}

        {/* Rear ZL / ZR caps */}
        <path
          d="M 68 20 C 78 13 92 10 118 11 L 118 18 L 70 22 Z"
          fill={l2 > 0.04 ? "#7bdcc5" : "#121923"}
          stroke={l2 > 0.04 ? "#ffffff" : "rgba(255,255,255,0.28)"}
          strokeWidth="1.1"
        />
        <path
          d="M 292 20 C 282 13 268 10 242 11 L 242 18 L 290 22 Z"
          fill={r2 > 0.04 ? "#7bdcc5" : "#121923"}
          stroke={r2 > 0.04 ? "#ffffff" : "rgba(255,255,255,0.28)"}
          strokeWidth="1.1"
        />
        <text x="58" y="18" textAnchor="end" className="pt-v-ext-lbl">ZL</text>
        <text x="302" y="18" textAnchor="start" className="pt-v-ext-lbl">ZR</text>

        {/* Top L / R shoulders */}
        <g data-btn="L1" className={btnCls(HID_BTN.L1)}>
          <path d="M 55 52 C 57 32 71 20 96 19 L 124 19 L 124 27 L 90 27 C 69 27 58 37 55 52 Z" />
          <text x="45" y="38" textAnchor="end" className="pt-v-ext-lbl">L</text>
        </g>
        <g data-btn="R1" className={btnCls(HID_BTN.R1)}>
          <path d="M 305 52 C 303 32 289 20 264 19 L 236 19 L 236 27 L 270 27 C 291 27 302 37 305 52 Z" />
          <text x="315" y="38" textAnchor="start" className="pt-v-ext-lbl">R</text>
        </g>

        {/* Side rails + SL/SR micro-switches for both Joy-Cons */}
        <rect x="126" y="34" width="9" height="162" rx="2.5" fill="#181f29" stroke="rgba(255,255,255,0.18)" strokeWidth="0.9" />
        <rect x="225" y="34" width="9" height="162" rx="2.5" fill="#181f29" stroke="rgba(255,255,255,0.18)" strokeWidth="0.9" />
        <g data-btn="SL_L" className={btnCls(HID_BTN.SL_L)}>
          <rect x="131" y="56" width="8" height="26" rx="2.4" />
        </g>
        <g data-btn="SR_L" className={btnCls(HID_BTN.SR_L)}>
          <rect x="131" y="142" width="8" height="26" rx="2.4" />
        </g>
        <g data-btn="SR_R" className={btnCls(HID_BTN.SR_R)}>
          <rect x="221" y="56" width="8" height="26" rx="2.4" />
        </g>
        <g data-btn="SL_R" className={btnCls(HID_BTN.SL_R)}>
          <rect x="221" y="142" width="8" height="26" rx="2.4" />
        </g>

        {/* Left Neon Blue Joy-Con Shell */}
        <path
          d="M 90 27 L 126 27 L 126 203 L 90 203 C 64 203 52 186 52 162 L 52 68 C 52 44 64 27 90 27 Z"
          fill="url(#pt-jcp-blue)"
          stroke="rgba(255,255,255,0.34)"
          strokeWidth="1.35"
        />
        {/* Right Neon Red Joy-Con Shell */}
        <path
          d="M 270 27 L 234 27 L 234 203 L 270 203 C 296 203 308 186 308 162 L 308 68 C 308 44 296 27 270 27 Z"
          fill="url(#pt-jcp-red)"
          stroke="rgba(255,255,255,0.34)"
          strokeWidth="1.35"
        />

        {leftMotorOn && (
          <>
            <circle cx="82" cy="172" r="13" className="pt-v-lra-wave w1" />
            <circle cx="82" cy="172" r="20" className="pt-v-lra-wave w2" />
          </>
        )}
        {rightMotorOn && (
          <>
            <circle cx="278" cy="172" r="13" className="pt-v-lra-wave w1" />
            <circle cx="278" cy="172" r="20" className="pt-v-lra-wave w2" />
          </>
        )}

        {/* Left Controls */}
        <g data-btn="VIEW" className={btnCls(HID_BTN.VIEW)}>
          <rect x="106" y="42" width="12.5" height="4.8" rx="2.2" />
        </g>
        <g data-btn="L3" className={btnCls(HID_BTN.L3)}>
          <circle cx="90" cy="78" r="16.5" fill="rgba(10,16,24,0.68)" stroke="rgba(255,255,255,0.22)" strokeWidth="1.1" />
          <circle cx={lsx} cy={lsy} r="11.2" fill="url(#pt-jcp-stick)" stroke={(buttons & HID_BTN.L3) ? "#ffffff" : "rgba(255,255,255,0.36)"} strokeWidth="1.2" />
          <text x={lsx} y={lsy + 2.6} textAnchor="middle" className="pt-v-txt sm">LS</text>
        </g>
        <g data-btn="DU" className={btnCls(HID_BTN.DU)}>
          <circle cx="90" cy="119" r="7.5" />
          <path d="M 90 116 L 93 121 L 87 121 Z" className="pt-jc-arrow" />
        </g>
        <g data-btn="DD" className={btnCls(HID_BTN.DD)}>
          <circle cx="90" cy="151" r="7.5" />
          <path d="M 90 154 L 93 149 L 87 149 Z" className="pt-jc-arrow" />
        </g>
        <g data-btn="DL" className={btnCls(HID_BTN.DL)}>
          <circle cx="74" cy="135" r="7.5" />
          <path d="M 71 135 L 76 132 L 76 138 Z" className="pt-jc-arrow" />
        </g>
        <g data-btn="DR" className={btnCls(HID_BTN.DR)}>
          <circle cx="106" cy="135" r="7.5" />
          <path d="M 109 135 L 104 132 L 104 138 Z" className="pt-jc-arrow" />
        </g>
        <g data-btn="SHARE" className={btnCls(HID_BTN.SHARE)}>
          <rect x="103" y="168" width="12.5" height="12.5" rx="2.4" />
          <circle cx="109.25" cy="174.25" r="3.1" className="pt-sw-icon" strokeWidth="1.1" />
        </g>

        {/* Right Controls */}
        <g data-btn="MENU" className={btnCls(HID_BTN.MENU)}>
          <path d="M 245 38 L 249.5 38 L 249.5 41.8 L 253.3 41.8 L 253.3 46.3 L 249.5 46.3 L 249.5 50.1 L 245 50.1 L 245 46.3 L 241.2 46.3 L 241.2 41.8 L 245 41.8 Z" />
        </g>
        <g data-btn="X" className={btnCls(HID_BTN.X)}>
          <circle cx="270" cy="61" r="7.5" />
          <text x="270" y="63.8" textAnchor="middle" className="pt-v-txt">X</text>
        </g>
        <g data-btn="B" className={btnCls(HID_BTN.B)}>
          <circle cx="286" cy="77" r="7.5" />
          <text x="286" y="79.8" textAnchor="middle" className="pt-v-txt">A</text>
        </g>
        <g data-btn="A" className={btnCls(HID_BTN.A)}>
          <circle cx="270" cy="93" r="7.5" />
          <text x="270" y="95.8" textAnchor="middle" className="pt-v-txt">B</text>
        </g>
        <g data-btn="Y" className={btnCls(HID_BTN.Y)}>
          <circle cx="254" cy="77" r="7.5" />
          <text x="254" y="79.8" textAnchor="middle" className="pt-v-txt">Y</text>
        </g>
        <g data-btn="R3" className={btnCls(HID_BTN.R3)}>
          <circle cx="270" cy="132" r="16.5" fill="rgba(10,16,24,0.68)" stroke="rgba(255,255,255,0.22)" strokeWidth="1.1" />
          <circle cx={rsx} cy={rsy} r="11.2" fill="url(#pt-jcp-stick)" stroke={(buttons & HID_BTN.R3) ? "#ffffff" : "rgba(255,255,255,0.36)"} strokeWidth="1.2" />
          <text x={rsx} y={rsy + 2.6} textAnchor="middle" className="pt-v-txt sm">RS</text>
        </g>
        <g data-btn="STEAM" className={`${btnCls(HID_BTN.STEAM)} sw-home`}>
          <circle
            cx="250"
            cy="174"
            r="8.8"
            fill="none"
            stroke={device.capabilities.guide_led ? `rgba(56,189,248,${(0.35 + homeRatio * 0.65).toFixed(2)})` : "rgba(180,225,250,0.45)"}
            strokeWidth="1.7"
            className="pt-sw-no-tint"
          />
          <circle cx="250" cy="174" r="6.7" />
          <path d="M 246.8 174.4 L 250 171.3 L 253.2 174.4 M 247.9 174.1 L 247.9 177 L 252.1 177 L 252.1 174.1" className="pt-sw-icon" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      </svg>
    );
  }

  if (device.kind === "steam_controller") {
    return (
      <SteamControllerStage
        device={device}
        buttons={buttons}
        tested={tested}
        lsX={ls.x}
        lsY={ls.y}
        rsX={rs.x}
        rsY={rs.y}
        l2={l2}
        r2={r2}
        leftPad={leftPad}
        rightPad={rightPad}
        testedCount={testedCount}
        totalCount={totalCount}
      />
    );
  }

  if (device.kind === "switch") {
    const homeRatio = Math.max(0, Math.min(1, guideLedPct / 100));
    const hasCapture = Boolean(device.capabilities.share_button);
    const hasSwQam = Boolean(device.capabilities.qam_button);
    const hasSwGuide = hasGuideButtonCapability(device);
    const swRearCount = resolveRearButtonCount(device);
    return (
      <svg viewBox={SWITCH_PRO_FRONT_ART.viewBox} className="pt-gt-cad-svg switch" data-stage-kind="switch" role="img" aria-label={device.name}>
        <defs>
          <linearGradient id="pt-sw-shell" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#343d4b" />
            <stop offset="52%" stopColor="#222a36" />
            <stop offset="100%" stopColor="#141a23" />
          </linearGradient>
          <linearGradient id="pt-sw-wing" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#202630" />
            <stop offset="100%" stopColor="#10151d" />
          </linearGradient>
          <radialGradient id="pt-sw-stick" cx="38%" cy="32%" r="68%">
            <stop offset="0%" stopColor="#465264" />
            <stop offset="65%" stopColor="#1c232e" />
            <stop offset="100%" stopColor="#0d121a" />
          </radialGradient>
          <radialGradient id="pt-sw-home-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity={(0.22 + homeRatio * 0.72).toFixed(2)} />
            <stop offset="65%" stopColor="#38bdf8" stopOpacity={(homeRatio * 0.34).toFixed(2)} />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
          </radialGradient>
        </defs>

        <path
          d={SWITCH_PRO_FRONT_ART.zlCap}
          fill={l2 > 0.04 ? "rgba(98,217,245,0.48)" : "#111722"}
          stroke={l2 > 0.04 ? "#7bdcc5" : "rgba(255,255,255,0.22)"}
          strokeWidth="1.1"
        />
        <path
          d={SWITCH_PRO_FRONT_ART.zrCap}
          fill={r2 > 0.04 ? "rgba(98,217,245,0.48)" : "#111722"}
          stroke={r2 > 0.04 ? "#7bdcc5" : "rgba(255,255,255,0.22)"}
          strokeWidth="1.1"
        />

        <g data-btn="L1" className={btnCls(HID_BTN.L1)}>
          <path d={SWITCH_PRO_FRONT_ART.l} />
          <text x="96" y="22.8" textAnchor="middle" className="pt-v-sys">{labels.lb}</text>
        </g>
        <g data-btn="R1" className={btnCls(HID_BTN.R1)}>
          <path d={SWITCH_PRO_FRONT_ART.r} />
          <text x="264" y="22.8" textAnchor="middle" className="pt-v-sys">{labels.rb}</text>
        </g>

        <path d={SWITCH_PRO_FRONT_ART.shell} fill="url(#pt-sw-shell)" stroke="rgba(255,255,255,0.28)" strokeWidth="1.4" />
        <path d={SWITCH_PRO_FRONT_ART.innerChassis} fill="rgba(10,15,23,0.34)" stroke="rgba(255,255,255,0.08)" strokeWidth="0.9" />
        <path d={SWITCH_PRO_FRONT_ART.leftGripWing} fill="url(#pt-sw-wing)" stroke="none" />
        <path d={SWITCH_PRO_FRONT_ART.rightGripWing} fill="url(#pt-sw-wing)" stroke="none" />
        <path d={SWITCH_PRO_FRONT_ART.leftWingSeam} fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="1.15" />
        <path d={SWITCH_PRO_FRONT_ART.rightWingSeam} fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="1.15" />
        <path d={SWITCH_PRO_FRONT_ART.shell} fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="1.4" />

        {leftMotorOn && (
          <>
            <circle cx="58" cy="164" r="13" className="pt-v-lra-wave w1" />
            <circle cx="58" cy="164" r="20" className="pt-v-lra-wave w2" />
          </>
        )}
        {rightMotorOn && (
          <>
            <circle cx="302" cy="164" r="13" className="pt-v-lra-wave w1" />
            <circle cx="302" cy="164" r="20" className="pt-v-lra-wave w2" />
          </>
        )}

        <g data-btn="VIEW" className={btnCls(HID_BTN.VIEW)}>
          <circle cx="146" cy="56" r="6.8" />
          <line x1="142.4" y1="56" x2="149.6" y2="56" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" className="pt-sw-icon" />
        </g>
        <g data-btn="MENU" className={btnCls(HID_BTN.MENU)}>
          <circle cx="214" cy="56" r="6.8" />
          <line x1="210.4" y1="56" x2="217.6" y2="56" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" className="pt-sw-icon" />
          <line x1="214" y1="52.4" x2="214" y2="59.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" className="pt-sw-icon" />
        </g>
        {hasCapture && (
          <g data-btn="SHARE" className={btnCls(HID_BTN.SHARE)}>
            <rect x="149.5" y="71.5" width="13" height="13" rx="2.5" />
            <circle cx="156" cy="78" r="3.4" fill="none" stroke="currentColor" strokeWidth="1.1" className="pt-sw-icon" />
          </g>
        )}
        {hasSwGuide && (
          <g data-btn="STEAM" className={`${btnCls(HID_BTN.STEAM)} sw-home`}>
            {homeRatio > 0.04 && <circle cx="204" cy="78" r="12.5" fill="url(#pt-sw-home-glow)" className="pt-sw-no-tint" />}
            <circle
              cx="204"
              cy="78"
              r="7.6"
              className="pt-sw-home-ring"
              style={{
                stroke: homeRatio > 0.05 ? "#56cdfc" : "rgba(255,255,255,0.28)",
                strokeOpacity: (0.28 + homeRatio * 0.72).toFixed(2),
              }}
            />
            <path d="M 200.6 78.2 L 204 75.2 L 207.4 78.2 M 201.8 77.8 L 201.8 80.8 L 206.2 80.8 L 206.2 77.8" fill="none" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" className="pt-sw-icon" />
          </g>
        )}
        {hasSwQam && (
          <g data-btn="QAM" className={btnCls(HID_BTN.QAM)}>
            <rect x="171.5" y="96" width="17" height="10" rx="5" />
            <text x="180" y="103" textAnchor="middle" className="pt-v-sys">···</text>
          </g>
        )}

        {[0, 1, 2, 3].map((idx) => {
          const lit = ((playerLedMask >> idx) & 1) !== 0;
          return (
            <rect
              key={idx}
              x={163 + idx * 10}
              y="129.5"
              width="4.2"
              height="3.2"
              rx="1.2"
              fill={lit ? "#4ade80" : "rgba(255,255,255,0.14)"}
            />
          );
        })}

        <g transform="translate(88, 74)">
          <circle cx="0" cy="0" r="19" fill="rgba(5,9,14,0.88)" stroke="rgba(205,218,232,0.28)" strokeWidth="1.35" />
          <g data-btn="L3" className={btnCls(HID_BTN.L3)}>
            <circle cx={(ls.x * 6.6).toFixed(1)} cy={(ls.y * 6.6).toFixed(1)} r="12.8" fill="url(#pt-sw-stick)" />
            <circle cx={(ls.x * 6.6).toFixed(1)} cy={(ls.y * 6.6).toFixed(1)} r="8.6" fill="none" stroke="rgba(255,255,255,0.24)" strokeWidth="0.9" />
            <text x={(ls.x * 6.6).toFixed(1)} y={(ls.y * 6.6 + 2.5).toFixed(1)} textAnchor="middle" className="pt-v-sys">{labels.ls}</text>
          </g>
        </g>

        <g transform="translate(132, 118)">
          <circle cx="0" cy="0" r="21" fill="rgba(8,12,18,0.52)" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
          <g data-btn="DU" className={btnCls(HID_BTN.DU)}><path d={SWITCH_PRO_FRONT_ART.dpadUp} /></g>
          <g data-btn="DD" className={btnCls(HID_BTN.DD)}><path d={SWITCH_PRO_FRONT_ART.dpadDown} /></g>
          <g data-btn="DL" className={btnCls(HID_BTN.DL)}><path d={SWITCH_PRO_FRONT_ART.dpadLeft} /></g>
          <g data-btn="DR" className={btnCls(HID_BTN.DR)}><path d={SWITCH_PRO_FRONT_ART.dpadRight} /></g>
          <circle cx="0" cy="0" r="5.2" fill="#131922" stroke="rgba(255,255,255,0.14)" strokeWidth="0.8" />
        </g>

        <g transform="translate(272, 74)">
          <g data-btn="X" className={btnCls(HID_BTN.X)}><circle cx="0" cy="-17" r="9.2" /><text x="0" y="-14" textAnchor="middle" className="pt-v-txt">X</text></g>
          <g data-btn="B" className={btnCls(HID_BTN.B)}><circle cx="17" cy="0" r="9.2" /><text x="17" y="3" textAnchor="middle" className="pt-v-txt">A</text></g>
          <g data-btn="A" className={btnCls(HID_BTN.A)}><circle cx="0" cy="17" r="9.2" /><text x="0" y="20" textAnchor="middle" className="pt-v-txt">B</text></g>
          <g data-btn="Y" className={btnCls(HID_BTN.Y)}><circle cx="-17" cy="0" r="9.2" /><text x="-17" y="3" textAnchor="middle" className="pt-v-txt">Y</text></g>
        </g>

        <g transform="translate(228, 118)">
          <circle cx="0" cy="0" r="19" fill="rgba(5,9,14,0.88)" stroke="rgba(205,218,232,0.28)" strokeWidth="1.35" />
          <g data-btn="R3" className={btnCls(HID_BTN.R3)}>
            <circle cx={(rs.x * 6.6).toFixed(1)} cy={(rs.y * 6.6).toFixed(1)} r="12.8" fill="url(#pt-sw-stick)" />
            <circle cx={(rs.x * 6.6).toFixed(1)} cy={(rs.y * 6.6).toFixed(1)} r="8.6" fill="none" stroke="rgba(255,255,255,0.24)" strokeWidth="0.9" />
            <text x={(rs.x * 6.6).toFixed(1)} y={(rs.y * 6.6 + 2.5).toFixed(1)} textAnchor="middle" className="pt-v-sys">{labels.rs}</text>
          </g>
        </g>

        {swRearCount >= 2 && (
          <>
            <g data-btn="L4" className={btnCls(HID_BTN.L4)}><rect x="6" y="128" width="18" height="11" rx="4" /><text x="15" y="136" textAnchor="middle" className="pt-v-sys">GL</text></g>
            {swRearCount === 4 && (
              <g data-btn="L5" className={btnCls(HID_BTN.L5)}><rect x="6" y="144" width="18" height="11" rx="4" /><text x="15" y="152" textAnchor="middle" className="pt-v-sys">L5</text></g>
            )}
            <g data-btn="R4" className={btnCls(HID_BTN.R4)}><rect x="336" y="128" width="18" height="11" rx="4" /><text x="345" y="136" textAnchor="middle" className="pt-v-sys">GR</text></g>
            {swRearCount === 4 && (
              <g data-btn="R5" className={btnCls(HID_BTN.R5)}><rect x="336" y="144" width="18" height="11" rx="4" /><text x="345" y="152" textAnchor="middle" className="pt-v-sys">R5</text></g>
            )}
          </>
        )}

        <g transform="translate(180, 178)">
          <rect x="-54" y="-15" width="108" height="30" rx="8" fill="rgba(8,13,20,0.78)" stroke="rgba(123,220,197,0.26)" strokeWidth="1" />
          <text x="0" y="-1.5" textAnchor="middle" className={`pt-v-hud-val sm${activeNames.length ? " active" : ""}`}>
            {activeNames.length > 0 ? activeNames.slice(0, 3).join(" · ") : `${testedCount}/${totalCount}`}
          </text>
          <text x="0" y="9.5" textAnchor="middle" className="pt-v-hud-sub">
            {activeNames.length > 0 ? `${testedCount}/${totalCount} · ${pct}%` : `${t("gamepad.testedLabel")} · ${pct}%`}
          </text>
        </g>
      </svg>
    );
  }

  const hasGenShare = Boolean(device.capabilities.share_button);
  const hasGenQam = Boolean(device.capabilities.qam_button);
  const hasGenGuide = hasGuideButtonCapability(device);
  const genRearCount = resolveRearButtonCount(device);
  const hasGenSticks = Boolean(device.capabilities.sticks);
  const hasGenTriggers = Boolean(device.capabilities.triggers);
  const hasGenTouchpad = Boolean(device.capabilities.touchpad);
  const hasGenLightbar = Boolean(device.capabilities.lightbar);
  const hasGenPlayerLeds = Boolean(device.capabilities.player_leds);
  const hasGenGuideLed = Boolean(device.capabilities.guide_led);
  const genPlayerCount = resolvePlayerLedCount(device);
  const genHomeY = hasGenTouchpad ? 86 : 54;
  const genGuideRatio = hasGenGuideLed ? Math.max(0, Math.min(1, guideLedPct / 100)) : 0.45;
  const genLightColor = lightbarColor && lightbarColor !== "#000000" ? lightbarColor : "#62d9f5";
  return (
    <svg viewBox={GAMEPAD_FRONT_ART.viewBox} className="pt-gt-cad-svg ext" data-stage-kind={device.kind} role="img" aria-label={device.name}>
      <defs>
        <linearGradient id="pt-ext-shell2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2e3b4c" />
          <stop offset="55%" stopColor="#1b2431" />
          <stop offset="100%" stopColor="#0f151e" />
        </linearGradient>
        <linearGradient id="pt-ext-bevel" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#151d28" />
          <stop offset="100%" stopColor="#222d3d" />
        </linearGradient>
        <radialGradient id="pt-ext-stick" cx="36%" cy="32%" r="68%">
          <stop offset="0%" stopColor="#435469" />
          <stop offset="65%" stopColor="#1b2432" />
          <stop offset="100%" stopColor="#0b1018" />
        </radialGradient>
        <radialGradient id="pt-gen-home-halo" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#7bdcc5" stopOpacity={(genGuideRatio * 0.85).toFixed(2)} />
          <stop offset="100%" stopColor="#7bdcc5" stopOpacity="0" />
        </radialGradient>
      </defs>
      {hasGenTriggers && (
        <>
          <path
            d={GAMEPAD_FRONT_ART.l2Cap}
            fill={l2 > 0.04 ? "rgba(98,217,245,0.45)" : "#111822"}
            stroke={l2 > 0.04 ? "#7bdcc5" : "rgba(255,255,255,0.2)"}
            strokeWidth="1.1"
          />
          <path
            d={GAMEPAD_FRONT_ART.r2Cap}
            fill={r2 > 0.04 ? "rgba(98,217,245,0.45)" : "#111822"}
            stroke={r2 > 0.04 ? "#7bdcc5" : "rgba(255,255,255,0.2)"}
            strokeWidth="1.1"
          />
        </>
      )}
      <g data-btn="L1" className={btnCls(HID_BTN.L1)}>
        <path d={GAMEPAD_FRONT_ART.l1} />
        <text x="95" y="22.8" textAnchor="middle" className="pt-v-sys">{labels.lb}</text>
      </g>
      <g data-btn="R1" className={btnCls(HID_BTN.R1)}>
        <path d={GAMEPAD_FRONT_ART.r1} />
        <text x="265" y="22.8" textAnchor="middle" className="pt-v-sys">{labels.rb}</text>
      </g>
      <path
        d={GAMEPAD_FRONT_ART.shell}
        fill="url(#pt-ext-shell2)"
        stroke="rgba(255,255,255,0.28)"
        strokeWidth="1.4"
      />
      <path d={GAMEPAD_FRONT_ART.topBevel} fill="url(#pt-ext-bevel)" stroke="rgba(255,255,255,0.1)" strokeWidth="0.9" />
      <path d={GAMEPAD_FRONT_ART.leftSeam} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="1.15" strokeLinecap="round" />
      <path d={GAMEPAD_FRONT_ART.rightSeam} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="1.15" strokeLinecap="round" />
      {hasGenLightbar && (
        <path
          d="M 146 31.5 Q 180 28.5 214 31.5"
          fill="none"
          stroke={genLightColor}
          strokeOpacity={lightbarColor === "#000000" ? "0.2" : "0.92"}
          strokeWidth="2.8"
          strokeLinecap="round"
        />
      )}
      {hasGenTouchpad && (
        <g data-gen-touchpad="true">
          <rect
            x="144"
            y="38"
            width="72"
            height="30"
            rx="6"
            fill={leftPad.pressed ? "rgba(123,220,197,0.34)" : leftPad.touched ? "rgba(98,217,245,0.2)" : "rgba(10,15,22,0.82)"}
            stroke={leftPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.22)"}
            strokeWidth="1.1"
          />
          {leftPad.touched && (
            <circle cx={(148 + leftPad.x * 64).toFixed(1)} cy={(42 + leftPad.y * 22).toFixed(1)} r="3.4" fill="#7bdcc5" />
          )}
          {secondFinger?.touched && (
            <circle cx={(148 + secondFinger.x * 64).toFixed(1)} cy={(42 + secondFinger.y * 22).toFixed(1)} r="3.0" fill="#f7c96b" />
          )}
        </g>
      )}
      {leftMotorOn && (
        <>
          <circle cx="58" cy="166" r="13" className="pt-v-lra-wave w1" />
          <circle cx="58" cy="166" r="20" className="pt-v-lra-wave w2" />
        </>
      )}
      {rightMotorOn && (
        <>
          <circle cx="302" cy="166" r="13" className="pt-v-lra-wave w1" />
          <circle cx="302" cy="166" r="20" className="pt-v-lra-wave w2" />
        </>
      )}
      {hasGenGuide && hasGenGuideLed && genGuideRatio > 0.02 && (
        <circle cx="180" cy={genHomeY} r="16" fill="url(#pt-gen-home-halo)" />
      )}
      {hasGenGuide && (
        <g data-btn="STEAM" className={btnCls(HID_BTN.STEAM)}>
          <circle cx="180" cy={genHomeY} r="10.5" />
          <circle
            cx="180"
            cy={genHomeY}
            r="7.6"
            fill="none"
            stroke={hasGenGuideLed ? `rgba(123,220,197,${(0.24 + genGuideRatio * 0.76).toFixed(2)})` : "rgba(123,220,197,0.55)"}
            strokeWidth={hasGenGuideLed ? "1.6" : "1.1"}
            className="pt-sw-icon"
          />
          <path
            d={`M 176.2 ${genHomeY + 0.4} L 180 ${genHomeY - 3.0} L 183.8 ${genHomeY + 0.4} M 177.4 ${genHomeY - 0.2} L 177.4 ${genHomeY + 3.2} L 182.6 ${genHomeY + 3.2} L 182.6 ${genHomeY - 0.2}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="pt-sw-icon"
          />
        </g>
      )}
      <g data-btn="VIEW" className={btnCls(HID_BTN.VIEW)}>
        <circle cx={hasGenTouchpad ? "132" : "151"} cy={hasGenTouchpad ? "54" : "78"} r="7" />
        <rect x={hasGenTouchpad ? "128.6" : "147.6"} y={hasGenTouchpad ? "51.4" : "75.4"} width="4.4" height="3.6" rx="0.7" fill="none" stroke="currentColor" strokeWidth="1" className="pt-sw-icon" />
        <path
          d={hasGenTouchpad ? "M 131.2 55.2 L 131.2 56.8 L 135.6 56.8 L 135.6 53.2 L 133.2 53.2" : "M 150.2 79.2 L 150.2 80.8 L 154.6 80.8 L 154.6 77.2 L 152.2 77.2"}
          fill="none"
          stroke="currentColor"
          strokeWidth="1"
          className="pt-sw-icon"
        />
      </g>
      <g data-btn="MENU" className={btnCls(HID_BTN.MENU)}>
        <circle cx={hasGenTouchpad ? "228" : "209"} cy={hasGenTouchpad ? "54" : "78"} r="7" />
        <line x1={hasGenTouchpad ? "224.5" : "205.5"} y1={hasGenTouchpad ? "51.5" : "75.5"} x2={hasGenTouchpad ? "231.5" : "212.5"} y2={hasGenTouchpad ? "51.5" : "75.5"} stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" className="pt-sw-icon" />
        <line x1={hasGenTouchpad ? "224.5" : "205.5"} y1={hasGenTouchpad ? "54.0" : "78.0"} x2={hasGenTouchpad ? "231.5" : "212.5"} y2={hasGenTouchpad ? "54.0" : "78.0"} stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" className="pt-sw-icon" />
        <line x1={hasGenTouchpad ? "224.5" : "205.5"} y1={hasGenTouchpad ? "56.5" : "80.5"} x2={hasGenTouchpad ? "231.5" : "212.5"} y2={hasGenTouchpad ? "56.5" : "80.5"} stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" className="pt-sw-icon" />
      </g>
      {hasGenShare && (
        <g data-btn="SHARE" className={btnCls(HID_BTN.SHARE)}>
          <rect x="171.5" y={hasGenTouchpad ? "104" : "90"} width="17" height="10" rx="5" />
          <path
            d={hasGenTouchpad
              ? "M 176.8 110.2 L 176.8 111.6 L 183.2 111.6 L 183.2 110.2 M 180 110.2 L 180 106.2 M 178.1 107.9 L 180 106.0 L 181.9 107.9"
              : "M 176.8 96.2 L 176.8 97.6 L 183.2 97.6 L 183.2 96.2 M 180 96.2 L 180 92.2 M 178.1 93.9 L 180 92.0 L 181.9 93.9"}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.05"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="pt-sw-icon"
          />
        </g>
      )}
      {hasGenQam && (
        <g data-btn="QAM" className={btnCls(HID_BTN.QAM)}>
          <rect x="171.5" y={hasGenTouchpad ? (hasGenShare ? "118" : "104") : (hasGenShare ? "104" : "90")} width="17" height="10" rx="5" />
          <text x="180" y={hasGenTouchpad ? (hasGenShare ? "125" : "111") : (hasGenShare ? "111" : "97")} textAnchor="middle" className="pt-v-sys">···</text>
        </g>
      )}
      {hasGenPlayerLeds && (
        <g>
          {Array.from({ length: genPlayerCount }, (_, idx) => {
            const lit = ((playerLedMask >> idx) & 1) !== 0;
            const spacing = 8.5;
            const startX = 180 - ((genPlayerCount - 1) * spacing) / 2;
            return (
              <rect
                key={idx}
                x={(startX + idx * spacing - 2.3).toFixed(1)}
                y="138"
                width="4.6"
                height="2.6"
                rx="1.2"
                fill={lit ? "#5eead4" : "rgba(255,255,255,0.2)"}
              />
            );
          })}
        </g>
      )}

      {hasGenSticks && (
        <g transform="translate(88, 76)">
          <circle cx="0" cy="0" r="19" fill="rgba(5,9,14,0.88)" stroke="rgba(255,255,255,0.22)" strokeWidth="1.25" />
          <g data-btn="L3" className={btnCls(HID_BTN.L3)}>
            <circle cx={(ls.x * 6.5).toFixed(1)} cy={(ls.y * 6.5).toFixed(1)} r="12.6" fill="url(#pt-ext-stick)" />
            <circle cx={(ls.x * 6.5).toFixed(1)} cy={(ls.y * 6.5).toFixed(1)} r="8.6" fill="none" stroke="rgba(255,255,255,0.24)" strokeWidth="0.9" />
            <text x={(ls.x * 6.5).toFixed(1)} y={(ls.y * 6.5 + 2.5).toFixed(1)} textAnchor="middle" className="pt-v-sys">{labels.ls}</text>
          </g>
        </g>
      )}
      <g transform={hasGenSticks ? "translate(132, 118)" : "translate(94, 82)"}>
        <circle cx="0" cy="0" r="20.5" fill="rgba(6,10,16,0.62)" stroke="rgba(255,255,255,0.16)" strokeWidth="1" />
        <g data-btn="DU" className={btnCls(HID_BTN.DU)}><path d={SWITCH_PRO_FRONT_ART.dpadUp} /></g>
        <g data-btn="DD" className={btnCls(HID_BTN.DD)}><path d={SWITCH_PRO_FRONT_ART.dpadDown} /></g>
        <g data-btn="DL" className={btnCls(HID_BTN.DL)}><path d={SWITCH_PRO_FRONT_ART.dpadLeft} /></g>
        <g data-btn="DR" className={btnCls(HID_BTN.DR)}><path d={SWITCH_PRO_FRONT_ART.dpadRight} /></g>
        <circle cx="0" cy="0" r="4.8" fill="#101620" stroke="rgba(255,255,255,0.14)" strokeWidth="0.8" />
      </g>

      <g transform="translate(272, 76)">
        <g data-btn="Y" className={btnCls(HID_BTN.Y)}><circle cx="0" cy="-17" r="8.8" /><text x="0" y="-14" textAnchor="middle" className="pt-v-txt">{labels.y}</text></g>
        <g data-btn="A" className={btnCls(HID_BTN.A)}><circle cx="0" cy="17" r="8.8" /><text x="0" y="20" textAnchor="middle" className="pt-v-txt">{labels.a}</text></g>
        <g data-btn="X" className={btnCls(HID_BTN.X)}><circle cx="-17" cy="0" r="8.8" /><text x="-17" y="3" textAnchor="middle" className="pt-v-txt">{labels.x}</text></g>
        <g data-btn="B" className={btnCls(HID_BTN.B)}><circle cx="17" cy="0" r="8.8" /><text x="17" y="3" textAnchor="middle" className="pt-v-txt">{labels.b}</text></g>
      </g>
      {hasGenSticks && (
        <g transform="translate(228, 118)">
          <circle cx="0" cy="0" r="19" fill="rgba(5,9,14,0.88)" stroke="rgba(255,255,255,0.22)" strokeWidth="1.25" />
          <g data-btn="R3" className={btnCls(HID_BTN.R3)}>
            <circle cx={(rs.x * 6.5).toFixed(1)} cy={(rs.y * 6.5).toFixed(1)} r="12.6" fill="url(#pt-ext-stick)" />
            <circle cx={(rs.x * 6.5).toFixed(1)} cy={(rs.y * 6.5).toFixed(1)} r="8.6" fill="none" stroke="rgba(255,255,255,0.24)" strokeWidth="0.9" />
            <text x={(rs.x * 6.5).toFixed(1)} y={(rs.y * 6.5 + 2.5).toFixed(1)} textAnchor="middle" className="pt-v-sys">{labels.rs}</text>
          </g>
        </g>
      )}

      {genRearCount >= 2 && (
        <>
          <g data-btn="L4" className={btnCls(HID_BTN.L4)}><rect x="6" y="128" width="18" height="11" rx="4" /><text x="15" y="136" textAnchor="middle" className="pt-v-sys">M1</text></g>
          {genRearCount === 4 && (
            <g data-btn="L5" className={btnCls(HID_BTN.L5)}><rect x="6" y="144" width="18" height="11" rx="4" /><text x="15" y="152" textAnchor="middle" className="pt-v-sys">M2</text></g>
          )}
          <g data-btn="R4" className={btnCls(HID_BTN.R4)}><rect x="336" y="128" width="18" height="11" rx="4" /><text x="345" y="136" textAnchor="middle" className="pt-v-sys">M3</text></g>
          {genRearCount === 4 && (
            <g data-btn="R5" className={btnCls(HID_BTN.R5)}><rect x="336" y="144" width="18" height="11" rx="4" /><text x="345" y="152" textAnchor="middle" className="pt-v-sys">M4</text></g>
          )}
        </>
      )}

      <g transform="translate(180, 178)">
        <rect x="-54" y="-15" width="108" height="30" rx="8" fill="rgba(8,13,20,0.78)" stroke="rgba(123,220,197,0.26)" strokeWidth="1" />
        <text x="0" y="-1.5" textAnchor="middle" className={`pt-v-hud-val sm${activeNames.length ? " active" : ""}`}>
          {activeNames.length > 0 ? activeNames.slice(0, 3).join(" · ") : `${testedCount}/${totalCount}`}
        </text>
        <text x="0" y="9.5" textAnchor="middle" className="pt-v-hud-sub">
          {activeNames.length > 0 ? `${testedCount}/${totalCount} · ${pct}%` : `${t("gamepad.testedLabel")} · ${pct}%`}
        </text>
      </g>
    </svg>
  );
}

/**
 * Pure Graphical Official STL Side-Profile Trigger Animation (zero redundant progress bars):
 * Large high-contrast side silhouette extracted from steamdeck_stl_20220202.stl X=-128mm,
 * with inward hinge rotation, bold curved radial travel track, peak marker, and bold readout.
 */
function SideTriggerUnit({
  kind,
  label,
  value,
  peak,
  mirrored,
  adaptiveMode,
}: {
  kind: GamepadKind;
  label: string;
  value: number;
  peak: number;
  mirrored?: boolean;
  adaptiveMode?: AdaptiveTriggerMode;
}) {
  const pull = Math.max(0, Math.min(1, value));
  const pk = Math.max(0, Math.min(1, peak));
  const isPs = kind === "dualsense" || kind === "dualshock";
  const isDeck = kind === "steam_deck";
  const isXbox = kind === "xbox" || kind === "handheld_pc";
  const isSwitch = kind === "switch" || kind === "joycon_l" || kind === "joycon_r" || kind === "joycon_pair";
  const trigGeo = isDeck
    ? DECK_SIDE_TRIGGER_CAD
    : isPs
      ? DUALSENSE_SIDE_TRIGGER_ART
      : isXbox
        ? XBOX_SIDE_TRIGGER_ART
        : isSwitch
          ? SWITCH_PRO_SIDE_TRIGGER_ART
          : GAMEPAD_SIDE_TRIGGER_ART;
  const deg = -pull * trigGeo.maxPullDeg;
  const active = pull > 0.01;
  const arcLen = 30;

  const angledPad = !isDeck;
  const gaugePath = angledPad ? "M 8.2 18.2 Q 2.6 28.4 5.4 38.4" : "M 1.5 14.2 Q -2.4 23.0 1.8 32.8";
  const gaugeArcLen = angledPad ? 32 : arcLen;
  const peakX = angledPad ? (7.0 - Math.sin(pk * Math.PI) * 2.8).toFixed(1) : (1.5 - Math.sin(pk * Math.PI) * 2.0).toFixed(1);
  const peakY = angledPad ? (18.4 + pk * 19.6).toFixed(1) : (14.2 + pk * 18.6).toFixed(1);

  return (
    <div className={`pt-gt-trig-unit${active ? " active" : ""}`}>
      <svg viewBox={angledPad ? "-2 2 60 62" : "-6 0 60 64"} className="pt-gt-trig-svg" role="img" aria-label={label}>
        <g transform={mirrored ? (angledPad ? "translate(56 0) scale(-1 1)" : "translate(48 0) scale(-1 1)") : undefined}>
          {isDeck ? (
            <path
              d={DECK_SIDE_TRIGGER_CAD.bodyPath}
              fill="rgba(28, 39, 53, 0.94)"
              stroke="rgba(255,255,255,0.24)"
              strokeWidth="1.15"
            />
          ) : isPs ? (
            <>
              <path
                d={DUALSENSE_SIDE_TRIGGER_ART.stickPath}
                fill="rgba(20, 28, 38, 0.92)"
                stroke="rgba(255,255,255,0.26)"
                strokeWidth="1"
              />
              <path
                d={DUALSENSE_SIDE_TRIGGER_ART.shoulderPath}
                fill="rgba(16, 22, 32, 0.96)"
                stroke="rgba(255,255,255,0.22)"
                strokeWidth="1.1"
              />
              <path
                d={DUALSENSE_SIDE_TRIGGER_ART.whiteWingPath}
                fill={kind === "dualsense" ? "rgba(202, 214, 228, 0.9)" : "rgba(38, 49, 64, 0.95)"}
                stroke={kind === "dualsense" ? "rgba(240,247,255,0.62)" : "rgba(255,255,255,0.26)"}
                strokeWidth="1.15"
              />
              <path
                d={DUALSENSE_SIDE_TRIGGER_ART.bumperPath}
                fill="rgba(22, 30, 42, 0.96)"
                stroke="rgba(255,255,255,0.34)"
                strokeWidth="1"
              />
            </>
          ) : isXbox ? (
            <>
              <path
                d={XBOX_SIDE_TRIGGER_ART.stickPath}
                fill="rgba(20, 26, 35, 0.94)"
                stroke="rgba(255,255,255,0.26)"
                strokeWidth="1"
              />
              <path
                d={XBOX_SIDE_TRIGGER_ART.bodyPath}
                fill="rgba(23, 30, 40, 0.96)"
                stroke="rgba(255,255,255,0.28)"
                strokeWidth="1.15"
              />
              <path
                d={XBOX_SIDE_TRIGGER_ART.gripSeamPath}
                fill="none"
                stroke="rgba(255,255,255,0.13)"
                strokeWidth="0.95"
                strokeLinecap="round"
              />
              <path
                d={XBOX_SIDE_TRIGGER_ART.bumperPath}
                fill="rgba(14, 19, 27, 0.98)"
                stroke="rgba(255,255,255,0.4)"
                strokeWidth="1"
              />
            </>
          ) : isSwitch ? (
            <>
              <path
                d={SWITCH_PRO_SIDE_TRIGGER_ART.stickPath}
                fill="rgba(22, 29, 39, 0.94)"
                stroke="rgba(255,255,255,0.28)"
                strokeWidth="1"
              />
              <path
                d={SWITCH_PRO_SIDE_TRIGGER_ART.bodyPath}
                fill="rgba(42, 52, 66, 0.72)"
                stroke="rgba(255,255,255,0.26)"
                strokeWidth="1.1"
              />
              <path
                d={SWITCH_PRO_SIDE_TRIGGER_ART.gripWingPath}
                fill="rgba(20, 25, 33, 0.96)"
                stroke="rgba(255,255,255,0.3)"
                strokeWidth="1.15"
              />
              <path
                d={SWITCH_PRO_SIDE_TRIGGER_ART.bumperPath}
                fill="rgba(16, 22, 30, 0.98)"
                stroke="rgba(255,255,255,0.38)"
                strokeWidth="1"
              />
            </>
          ) : (
            <>
              <path
                d={GAMEPAD_SIDE_TRIGGER_ART.stickPath}
                fill="rgba(20, 28, 38, 0.92)"
                stroke="rgba(255,255,255,0.26)"
                strokeWidth="1"
              />
              <path
                d={GAMEPAD_SIDE_TRIGGER_ART.bodyPath}
                fill="rgba(26, 36, 49, 0.96)"
                stroke="rgba(255,255,255,0.26)"
                strokeWidth="1.15"
              />
              <path
                d={GAMEPAD_SIDE_TRIGGER_ART.bumperPath}
                fill="rgba(18, 25, 36, 0.98)"
                stroke="rgba(255,255,255,0.36)"
                strokeWidth="1"
              />
            </>
          )}
          <path
            d={trigGeo.triggerPath}
            fill="none"
            stroke="rgba(255,255,255,0.22)"
            strokeDasharray="2 1.8"
            strokeWidth="0.85"
          />
          <g transform={`rotate(${deg.toFixed(2)} ${trigGeo.pivotX} ${trigGeo.pivotY})`}>
            <path
              d={trigGeo.triggerPath}
              fill={active ? "rgba(98, 217, 245, 0.44)" : "rgba(123, 220, 197, 0.2)"}
              stroke={active ? "#7bdcc5" : "#62d9f5"}
              strokeWidth={active ? "1.65" : "1.25"}
            />
            {isXbox && (
              <path
                d={XBOX_SIDE_TRIGGER_ART.triggerLipPath}
                fill="none"
                stroke="rgba(255,255,255,0.36)"
                strokeWidth="0.85"
                strokeLinecap="round"
              />
            )}
          </g>
          <circle cx={trigGeo.pivotX} cy={trigGeo.pivotY} r="2" fill="#0b1018" stroke="#7bdcc5" strokeWidth="1" />
          {/* Adaptive trigger tactile resistance zone visual cue (Sony 0x2x modes) */}
          {adaptiveMode && adaptiveMode !== "off" && (
            <>
              <path
                d={
                  adaptiveMode === "weapon"
                    ? (angledPad ? "M 2.8 25.0 L 7.2 26.2" : "M -1.8 20.4 L 2.4 21.8")
                    : adaptiveMode === "rigid"
                      ? (angledPad ? "M 6.0 19.0 Q 1.0 28.4 3.8 38.0" : "M -0.2 14.8 Q -3.6 23.2 0.2 32.2")
                      : (angledPad ? "M 5.4 21.8 Q 1.4 28.4 3.4 35.8" : "M -0.4 17.2 Q -3.4 23.2 -0.2 30.4")
                }
                fill="none"
                stroke="#f2b179"
                strokeWidth={adaptiveMode === "weapon" || adaptiveMode === "rigid" ? "2.5" : "1.85"}
                strokeDasharray={
                  adaptiveMode === "vibration"
                    ? "1.8 1.6"
                    : adaptiveMode === "machine"
                      ? "3.2 1.8"
                      : adaptiveMode === "galloping"
                        ? "3.5 1.5 1.4 2.4"
                        : adaptiveMode === "slope"
                          ? "1.2 1.4 2.4 1.2 4.5 0"
                          : undefined
                }
                strokeLinecap="round"
              />
              {adaptiveMode === "bow" && (
                <path d={angledPad ? "M 2.4 33.4 L 6.6 32.2" : "M -1.6 28.4 L 2.4 27.2"} fill="none" stroke="#ffe1a8" strokeWidth="2.2" strokeLinecap="round" />
              )}
            </>
          )}
          {/* Primary curved travel gauge hugging trigger pull arc */}
          <path d={gaugePath} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="2.8" strokeLinecap="round" />
          <path
            d={gaugePath}
            fill="none"
            stroke={active ? "#7bdcc5" : "#62d9f5"}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeDasharray={`${(gaugeArcLen * pull).toFixed(1)} ${gaugeArcLen}`}
          />
          {pk > 0.02 && (
            <circle
              cx={peakX}
              cy={peakY}
              r="2.1"
              fill="#e6d58a"
            />
          )}
        </g>
      </svg>
      <div className="pt-gt-trig-readout">
        <span className="pt-gt-trig-name">{label}</span>
        <strong className={active ? "mint" : ""}>{(pull * 100).toFixed(1)}%</strong>
        <small>{t("gamepad.peak")} {(pk * 100).toFixed(0)}%</small>
      </div>
    </div>
  );
}

/**
 * Focusable Steam Deck Teardown-Accurate LRA Linear Resonant Actuator:
 * Directly gamepad-focusable with unified mint focus ring (eliminates duplicate Left/Right text buttons).
 */
function motorArchSummaryLabel(device: GamepadDeviceInfo): string {
  const arch = resolveMotorArch(device);
  if (!arch) return t("gamepad.unsupported");
  if (arch === "trackpad_lra") return t("gamepad.trackpadLraDual");
  if (arch === "vcm") return t("gamepad.vcmDual");
  if (arch === "erm") return t("gamepad.ermDual");
  if (arch === "hd_lra") {
    return device.capabilities.single_motor ? t("gamepad.hdRumbleSingle") : t("gamepad.hdRumbleDual");
  }
  return t("gamepad.supported");
}

function TeardownLraMotor({
  motorArch,
  side,
  locationLabel,
  firing,
  onActivate,
}: {
  motorArch: GamepadMotorArch | null;
  side: "left" | "right";
  locationLabel: string;
  firing: boolean;
  onActivate: () => void;
}) {
  const arch = motorArch ?? "unknown";
  return (
    <Focusable>
      <DialogButtonSecondary
        data-lra-side={side}
        className={`pt-gt-lra-card${firing ? " firing" : ""}`}
        onClick={onActivate}
      >
        <div className="pt-gt-lra-head">
          <span>{side === "left" ? t("gamepad.rumbleLeft") : t("gamepad.rumbleRight")}</span>
          <small>{locationLabel}</small>
        </div>
        <svg viewBox="0 0 132 58" className="pt-gt-lra-svg" role="img" aria-label={locationLabel}>
          <g className="pt-lra-waves">
            <path d="M 13 18 Q 7 29 13 40" fill="none" stroke="#7bdcc5" strokeWidth="1.6" strokeLinecap="round" />
            <path d="M 7 13 Q 0 29 7 45" fill="none" stroke="#62d9f5" strokeWidth="1.35" strokeLinecap="round" />
            <path d="M 119 18 Q 125 29 119 40" fill="none" stroke="#7bdcc5" strokeWidth="1.6" strokeLinecap="round" />
            <path d="M 125 13 Q 132 29 125 45" fill="none" stroke="#62d9f5" strokeWidth="1.35" strokeLinecap="round" />
          </g>
          {arch === "trackpad_lra" ? (
            <g className="pt-lra-housing" data-motor-arch="trackpad_lra">
              <rect x="22" y="9" width="88" height="38" rx="6" fill="#131922" stroke="rgba(255,255,255,0.24)" strokeWidth="1.15" />
              <circle cx="27" cy="14" r="2" fill="#090d13" stroke="rgba(255,255,255,0.32)" strokeWidth="0.8" />
              <circle cx="105" cy="14" r="2" fill="#090d13" stroke="rgba(255,255,255,0.32)" strokeWidth="0.8" />
              <circle cx="27" cy="42" r="2" fill="#090d13" stroke="rgba(255,255,255,0.32)" strokeWidth="0.8" />
              <circle cx="105" cy="42" r="2" fill="#090d13" stroke="rgba(255,255,255,0.32)" strokeWidth="0.8" />
              <rect x="31" y="13" width="70" height="30" rx="4" fill="rgba(165, 184, 204, 0.17)" stroke={firing ? "#7bdcc5" : "rgba(185,205,224,0.48)"} strokeWidth="1.2" />
              <path d="M 34 21 L 42 24 L 46 21" fill="none" stroke="rgba(255,255,255,0.44)" strokeWidth="1" />
              <path d="M 34 35 L 42 32 L 46 35" fill="none" stroke="rgba(255,255,255,0.44)" strokeWidth="1" />
              <path d="M 98 21 L 90 24 L 86 21" fill="none" stroke="rgba(255,255,255,0.44)" strokeWidth="1" />
              <path d="M 98 35 L 90 32 L 86 35" fill="none" stroke="rgba(255,255,255,0.44)" strokeWidth="1" />
              <g className="pt-lra-mass">
                <rect x="46" y="17.5" width="40" height="21" rx="3" fill="rgba(242, 177, 121, 0.3)" stroke="#f2b179" strokeWidth="1.2" />
                <line x1="53" y1="19" x2="53" y2="37" stroke="rgba(230,213,138,0.68)" strokeWidth="1.1" />
                <line x1="58" y1="19" x2="58" y2="37" stroke="rgba(230,213,138,0.68)" strokeWidth="1.1" />
                <line x1="63" y1="19" x2="63" y2="37" stroke="rgba(230,213,138,0.68)" strokeWidth="1.1" />
                <line x1="69" y1="19" x2="69" y2="37" stroke="rgba(230,213,138,0.68)" strokeWidth="1.1" />
                <line x1="74" y1="19" x2="74" y2="37" stroke="rgba(230,213,138,0.68)" strokeWidth="1.1" />
                <line x1="79" y1="19" x2="79" y2="37" stroke="rgba(230,213,138,0.68)" strokeWidth="1.1" />
              </g>
              <path d="M 59 47 L 59 55 L 73 55 L 73 47" fill="rgba(230, 160, 72, 0.45)" stroke="#f2b179" strokeWidth="0.9" />
              <line x1="63" y1="49" x2="63" y2="54" stroke="#ffe1a8" strokeWidth="1" />
              <line x1="66" y1="49" x2="66" y2="54" stroke="#ffe1a8" strokeWidth="1" />
              <line x1="69" y1="49" x2="69" y2="54" stroke="#ffe1a8" strokeWidth="1" />
            </g>
          ) : arch === "vcm" ? (
            <g transform={side === "right" ? "translate(132 0) scale(-1 1)" : undefined} data-motor-arch="vcm">
              <g className="pt-lra-housing">
                <path
                  d="M 19 14 C 24 8 34 7 48 8 L 96 10 C 107 11 114 18 114 29 C 114 40 107 47 96 48 L 48 50 C 34 51 24 50 19 44 Z"
                  fill="rgba(202, 214, 228, 0.14)"
                  stroke="rgba(232, 242, 252, 0.36)"
                  strokeWidth="1.1"
                />
                <rect x="27" y="14" width="8" height="30" rx="2.5" fill="#182230" stroke="rgba(255,255,255,0.28)" strokeWidth="1" />
                <rect x="97" y="14" width="8" height="30" rx="2.5" fill="#182230" stroke="rgba(255,255,255,0.28)" strokeWidth="1" />
                <rect
                  x="35"
                  y="12"
                  width="62"
                  height="34"
                  rx="9"
                  fill="rgba(176, 196, 218, 0.22)"
                  stroke={firing ? "#7bdcc5" : "rgba(210,226,242,0.52)"}
                  strokeWidth="1.25"
                />
                <line x1="39" y1="29" x2="93" y2="29" stroke="rgba(98,217,245,0.34)" strokeWidth="2.4" strokeLinecap="round" />
                <g className="pt-lra-mass">
                  <rect x="44" y="17.5" width="44" height="23" rx="6" fill="rgba(242, 177, 121, 0.3)" stroke="#f2b179" strokeWidth="1.2" />
                  <line x1="49.5" y1="18.5" x2="51.5" y2="39.5" stroke="rgba(230,213,138,0.82)" strokeWidth="1.35" strokeLinecap="round" />
                  <line x1="54.5" y1="18.5" x2="56.5" y2="39.5" stroke="rgba(230,213,138,0.82)" strokeWidth="1.35" strokeLinecap="round" />
                  <line x1="59.5" y1="18.5" x2="61.5" y2="39.5" stroke="rgba(230,213,138,0.82)" strokeWidth="1.35" strokeLinecap="round" />
                  <line x1="70.5" y1="18.5" x2="72.5" y2="39.5" stroke="rgba(230,213,138,0.82)" strokeWidth="1.35" strokeLinecap="round" />
                  <line x1="75.5" y1="18.5" x2="77.5" y2="39.5" stroke="rgba(230,213,138,0.82)" strokeWidth="1.35" strokeLinecap="round" />
                  <line x1="80.5" y1="18.5" x2="82.5" y2="39.5" stroke="rgba(230,213,138,0.82)" strokeWidth="1.35" strokeLinecap="round" />
                  <rect x="63.5" y="17.5" width="5" height="23" rx="1.5" fill="rgba(98,217,245,0.48)" stroke="#62d9f5" strokeWidth="0.95" />
                </g>
                <path d="M 105 24 C 112 24 114 21 118 21" fill="none" stroke="#ff7a7a" strokeWidth="1.15" strokeLinecap="round" />
                <path d="M 105 34 C 112 34 114 37 118 37" fill="none" stroke="#62d9f5" strokeWidth="1.15" strokeLinecap="round" />
              </g>
            </g>
          ) : arch === "hd_lra" ? (
            <g transform={side === "right" ? "translate(132 0) scale(-1 1)" : undefined} data-motor-arch="hd_lra">
              <g className="pt-lra-housing">
                {/* Generic enclosed X-axis HD Linear Resonant Actuator (brushed metal shield + bilateral wave springs + reciprocating magnet/racetrack coil + FPC ribbon) */}
                <rect
                  x="18"
                  y="11"
                  width="82"
                  height="36"
                  rx="5.5"
                  fill="rgba(24, 34, 47, 0.9)"
                  stroke="rgba(205, 222, 240, 0.42)"
                  strokeWidth="1.15"
                />
                <circle cx="22.5" cy="15.5" r="1.15" fill="#0c121a" stroke="rgba(210, 226, 242, 0.36)" strokeWidth="0.65" />
                <circle cx="95.5" cy="15.5" r="1.15" fill="#0c121a" stroke="rgba(210, 226, 242, 0.36)" strokeWidth="0.65" />
                <circle cx="22.5" cy="42.5" r="1.15" fill="#0c121a" stroke="rgba(210, 226, 242, 0.36)" strokeWidth="0.65" />
                <circle cx="95.5" cy="42.5" r="1.15" fill="#0c121a" stroke="rgba(210, 226, 242, 0.36)" strokeWidth="0.65" />
                <rect
                  x="23.5"
                  y="15"
                  width="71"
                  height="28"
                  rx="3.8"
                  fill="rgba(148, 175, 202, 0.16)"
                  stroke={firing ? "#7bdcc5" : "rgba(192, 214, 234, 0.52)"}
                  strokeWidth="1.2"
                />
                {/* Left & right X-axis linear accordion suspension wave-springs */}
                <path
                  d="M 25.5 29 L 28.2 20.8 L 31.2 37.2 L 34.2 20.8 L 37.2 37.2 L 39.8 29"
                  fill="none"
                  stroke="#7bdcc5"
                  strokeOpacity="0.84"
                  strokeWidth="1.15"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                <path
                  d="M 92.5 29 L 89.8 20.8 L 86.8 37.2 L 83.8 20.8 L 80.8 37.2 L 78.2 29"
                  fill="none"
                  stroke="#7bdcc5"
                  strokeOpacity="0.84"
                  strokeWidth="1.15"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                {/* Central reciprocating magnetic mass block + flat racetrack copper drive coil */}
                <g className="pt-lra-mass">
                  <rect
                    x="40"
                    y="18.2"
                    width="38"
                    height="21.6"
                    rx="3.2"
                    fill="rgba(34, 49, 66, 0.92)"
                    stroke={firing ? "#7bdcc5" : "rgba(216, 230, 244, 0.66)"}
                    strokeWidth="1.15"
                  />
                  <rect x="42.2" y="20.6" width="6.2" height="16.8" rx="1.4" fill="rgba(98, 217, 245, 0.28)" stroke="rgba(98, 217, 245, 0.58)" strokeWidth="0.75" />
                  <rect x="69.6" y="20.6" width="6.2" height="16.8" rx="1.4" fill="rgba(98, 217, 245, 0.28)" stroke="rgba(98, 217, 245, 0.58)" strokeWidth="0.75" />
                  <rect
                    x="50.4"
                    y="20.4"
                    width="17.2"
                    height="17.2"
                    rx="6.6"
                    fill="rgba(242, 177, 121, 0.3)"
                    stroke="#f2b179"
                    strokeWidth="1.3"
                  />
                  <rect
                    x="53.6"
                    y="23.6"
                    width="10.8"
                    height="10.8"
                    rx="4"
                    fill="rgba(12, 18, 27, 0.82)"
                    stroke="#ffe1a8"
                    strokeWidth="0.95"
                  />
                  <path
                    d="M 43.2 29 L 46.6 26.8 L 46.6 31.2 Z M 74.8 29 L 71.4 26.8 L 71.4 31.2 Z"
                    fill="#7bdcc5"
                    opacity="0.92"
                  />
                </g>
                {/* Kapton amber FPC flex ribbon exiting housing */}
                <path
                  d="M 100 23.5 L 112.8 23.5 C 114.6 23.5 115.8 24.7 115.8 26.4 L 115.8 31.6 C 115.8 33.3 114.6 34.5 112.8 34.5 L 100 34.5 Z"
                  fill="rgba(230, 160, 72, 0.48)"
                  stroke="#f2b179"
                  strokeWidth="0.95"
                />
                <line x1="102" y1="27.1" x2="113.2" y2="27.1" stroke="#ffe1a8" strokeWidth="0.95" strokeLinecap="round" />
                <line x1="102" y1="30.9" x2="113.2" y2="30.9" stroke="#ffe1a8" strokeWidth="0.95" strokeLinecap="round" />
              </g>
            </g>
          ) : arch === "erm" ? (
            <g transform={side === "left" ? "translate(132 0) scale(-1 1)" : undefined} data-motor-arch="erm">
              <g className="pt-lra-housing">
                <rect x="26" y="13" width="46" height="32" rx="5" fill="rgba(148,168,190,0.22)" stroke={firing ? "#7bdcc5" : "rgba(185,205,224,0.48)"} strokeWidth="1.2" />
                <line x1="34" y1="14" x2="34" y2="44" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
                <line x1="64" y1="14" x2="64" y2="44" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
                <rect x="21" y="21" width="5" height="16" rx="1.5" fill="#182230" stroke="rgba(255,255,255,0.28)" strokeWidth="0.9" />
                <path d="M 21 25 C 16 25 15 23 13 23" fill="none" stroke="#ff7a7a" strokeWidth="1.05" strokeLinecap="round" opacity="0.82" />
                <path d="M 21 33 C 16 33 15 35 13 35" fill="none" stroke="#9eb3c9" strokeWidth="1.05" strokeLinecap="round" opacity="0.82" />
                <rect x="72" y="26.5" width="32" height="5" rx="2" fill="rgba(220,234,248,0.55)" />
                <g className="pt-erm-weight">
                  <path
                    d={side === "left" ? "M 82 29 A 14 14 0 0 1 110 29 Z" : "M 86 29 A 11 11 0 0 1 108 29 Z"}
                    fill="rgba(242, 177, 121, 0.42)"
                    stroke="#f2b179"
                    strokeWidth="1.25"
                  />
                  {side === "left" && (
                    <path d="M 86 29 A 10 10 0 0 1 106 29" fill="none" stroke="#e6d58a" strokeWidth="1.2" />
                  )}
                </g>
              </g>
            </g>
          ) : (
            <g transform={side === "right" ? "translate(132 0) scale(-1 1)" : undefined} data-motor-arch="neutral">
              <g className="pt-lra-housing">
                {/* Neutral sealed grip haptic/rumble actuator module strictly for unidentified generic VID/PID controllers */}
                <rect
                  x="22"
                  y="11"
                  width="76"
                  height="36"
                  rx="11"
                  fill="rgba(26, 36, 50, 0.84)"
                  stroke="rgba(195, 214, 232, 0.34)"
                  strokeWidth="1.1"
                />
                <rect
                  x="29"
                  y="15.5"
                  width="62"
                  height="27"
                  rx="7.5"
                  fill="rgba(130, 160, 188, 0.16)"
                  stroke={firing ? "#7bdcc5" : "rgba(185, 208, 228, 0.48)"}
                  strokeWidth="1.2"
                />
                <g className="pt-lra-mass">
                  <circle
                    cx="60"
                    cy="29"
                    r="8.8"
                    fill={firing ? "rgba(123, 220, 197, 0.24)" : "rgba(98, 217, 245, 0.16)"}
                    stroke={firing ? "#7bdcc5" : "#62d9f5"}
                    strokeWidth="1.25"
                  />
                  <circle cx="60" cy="29" r="3.6" fill={firing ? "#7bdcc5" : "#f2b179"} />
                  <path d="M 46 22.5 Q 41.5 29 46 35.5" fill="none" stroke="rgba(123,220,197,0.7)" strokeWidth="1.2" strokeLinecap="round" />
                  <path d="M 40.5 19.5 Q 34.5 29 40.5 38.5" fill="none" stroke="rgba(98,217,245,0.45)" strokeWidth="1.05" strokeLinecap="round" />
                  <path d="M 74 22.5 Q 78.5 29 74 35.5" fill="none" stroke="rgba(123,220,197,0.7)" strokeWidth="1.2" strokeLinecap="round" />
                  <path d="M 79.5 19.5 Q 85.5 29 79.5 38.5" fill="none" stroke="rgba(98,217,245,0.45)" strokeWidth="1.05" strokeLinecap="round" />
                </g>
                {/* Inward-facing power/signal harness */}
                <rect x="98" y="22.5" width="7" height="13" rx="2" fill="#182230" stroke="rgba(255,255,255,0.28)" strokeWidth="0.9" />
                <path d="M 105 26 C 110 26 112 24 116 24" fill="none" stroke="#ff7a7a" strokeWidth="1.05" strokeLinecap="round" opacity="0.82" />
                <path d="M 105 32 C 110 32 112 34 116 34" fill="none" stroke="#62d9f5" strokeWidth="1.05" strokeLinecap="round" opacity="0.82" />
              </g>
            </g>
          )}
        </svg>
      </DialogButtonSecondary>
    </Focusable>
  );
}

interface HandheldSysBtnSpec {
  shape: "pill" | "rhomboid" | "orb";
  cx: number;
  cy: number;
  w: number;
  h: number;
  rx?: number;
  r?: number;
  skew?: number;
  lx: number;
  ly: number;
  onGrip?: boolean;
  xboxCrest?: boolean;
  customLabel?: string;
}

interface HandheldRearBtnSpec {
  id: string;
  bit: number;
  x: number;
  y: number;
  w: number;
  h: number;
  path?: string;
  lx: number;
  ly: number;
  label: string;
}

interface HandheldCadBlueprint {
  id: string;
  viewBox: string;
  lightShell: boolean;
  bodyStops: readonly [string, string, string];
  edgeColor: string;
  shellStroke: string;
  shellPath: string;
  gripOverlay?: {
    stops: readonly [string, string, string];
    opacity: number;
    leftPath: string;
    rightPath: string;
  };
  centerGlassIsland?: { x: number; y: number; w: number; h: number; rx: number };
  ltPath: string;
  rtPath: string;
  lbPath: string;
  rbPath: string;
  lbLabelPos: readonly [number, number];
  rbLabelPos: readonly [number, number];
  topEdgeTicks: readonly { x: number; y: number; w: number; h: number; accent?: boolean }[];
  accentLines: readonly { d: string; stroke: string; width: number; dash?: string }[];
  gripStippleCenters?: readonly (readonly [number, number])[];
  screen: { x: number; y: number; w: number; h: number; rx: number; stroke: string };
  frontCamera?: readonly [number, number];
  sysButtonLayout: {
    readonly VIEW: number;
    readonly MENU: number;
    readonly STEAM: number;
    readonly QAM: number;
  };
  viewBtn: HandheldSysBtnSpec;
  menuBtn: HandheldSysBtnSpec;
  homeBtn: HandheldSysBtnSpec;
  qamBtn: HandheldSysBtnSpec;
  auxBtn?: { cx: number; cy: number; w: number; h: number; rx?: number; lx: number; ly: number; label: string; bit: number; onGrip?: boolean };
  staticSilkscreens?: readonly {
    id: string;
    cx: number;
    cy: number;
    w: number;
    h: number;
    rx?: number;
    lx: number;
    ly: number;
    label: string;
    onGrip?: boolean;
  }[];
  lsPos: readonly [number, number];
  rsPos: readonly [number, number];
  dpadPos: readonly [number, number];
  dpadStyle: "cross" | "dish8";
  abxyCenter: readonly [number, number];
  leftStickRing: string;
  rightStickRing: string;
  stickInnerHalo?: boolean;
  radialDials?: boolean;
  rgbAbxy?: boolean;
  leftPadRect?: { x: number; y: number; w: number; h: number; rx: number };
  rightPadRect?: { x: number; y: number; w: number; h: number; rx: number };
  speakerStroke: string;
  speakerSegments: readonly (readonly [number, number, number, number])[];
  rumbleLeft: readonly [number, number];
  rumbleRight: readonly [number, number];
  rear2: readonly HandheldRearBtnSpec[];
  rear4: readonly HandheldRearBtnSpec[];
}

function makeWingRear2(leftLbl: string, rightLbl: string, style: "claw" | "rog_wing" | "compact" | "xbox" = "claw"): readonly HandheldRearBtnSpec[] {
  if (style === "rog_wing") {
    return [
      { id: "L4", bit: HID_BTN.L4, x: -179, y: -6, w: 26, h: 24, path: "M -179,-4 L -157,-7 L -153,16 L -175,18 Z", lx: -166, ly: 8.5, label: leftLbl },
      { id: "R4", bit: HID_BTN.R4, x: 153, y: -6, w: 26, h: 24, path: "M 179,-4 L 157,-7 L 153,16 L 175,18 Z", lx: 166, ly: 8.5, label: rightLbl },
    ];
  }
  if (style === "compact") {
    return [
      { id: "L4", bit: HID_BTN.L4, x: -176, y: -1, w: 22, h: 17, lx: -165, ly: 10.4, label: leftLbl },
      { id: "R4", bit: HID_BTN.R4, x: 154, y: -1, w: 22, h: 17, lx: 165, ly: 10.4, label: rightLbl },
    ];
  }
  if (style === "xbox") {
    return [
      { id: "L4", bit: HID_BTN.L4, x: -179, y: 2, w: 24, h: 21, path: "M -176,2 C -168,0 -160,1 -155,5 L -156,21 C -163,23 -172,22 -178,17 Z", lx: -166.5, ly: 14.5, label: leftLbl },
      { id: "R4", bit: HID_BTN.R4, x: 155, y: 2, w: 24, h: 21, path: "M 176,2 C 168,0 160,1 155,5 L 156,21 C 163,23 172,22 178,17 Z", lx: 166.5, ly: 14.5, label: rightLbl },
    ];
  }
  return [
    { id: "L4", bit: HID_BTN.L4, x: -178, y: -3, w: 24, h: 20, path: "M -178,-1 L -155,-4 L -154,16 L -176,18 Z", lx: -166, ly: 10.2, label: leftLbl },
    { id: "R4", bit: HID_BTN.R4, x: 154, y: -3, w: 24, h: 20, path: "M 178,-1 L 155,-4 L 154,16 L 176,18 Z", lx: 166, ly: 10.2, label: rightLbl },
  ];
}

const DEFAULT_REAR4: readonly HandheldRearBtnSpec[] = [
  { id: "L4", bit: HID_BTN.L4, x: -178, y: -15, w: 24, h: 18, lx: -166, ly: -3.4, label: "M1" },
  { id: "L5", bit: HID_BTN.L5, x: -176, y: 9, w: 24, h: 18, lx: -164, ly: 20.6, label: "M2" },
  { id: "R4", bit: HID_BTN.R4, x: 154, y: -15, w: 24, h: 18, lx: 166, ly: -3.4, label: "M3" },
  { id: "R5", bit: HID_BTN.R5, x: 152, y: 9, w: 24, h: 18, lx: 164, ly: 20.6, label: "M4" },
];

const LEGION_TRUSTRIKE_REAR4: readonly HandheldRearBtnSpec[] = [
  { id: "L4", bit: HID_BTN.L4, x: -180, y: -17, w: 23, h: 18, lx: -168.5, ly: -5.4, label: "Y1" },
  { id: "L5", bit: HID_BTN.L5, x: -180, y: 7, w: 23, h: 18, lx: -168.5, ly: 18.6, label: "Y2" },
  { id: "R4", bit: HID_BTN.R4, x: 157, y: -17, w: 23, h: 18, lx: 168.5, ly: -5.4, label: "Y3" },
  { id: "R5", bit: HID_BTN.R5, x: 157, y: 7, w: 23, h: 18, lx: 168.5, ly: 18.6, label: "M3" },
];

function buildXboxGripStipples(): readonly (readonly [number, number])[] {
  const pts: [number, number][] = [];
  for (const [bx, by] of [
    [-147, 26], [-142, 33], [-149, 40], [-143, 47], [-146, 55], [-139, 61],
    [147, 26], [142, 33], [149, 40], [143, 47], [146, 55], [139, 61],
  ] as const) {
    pts.push([bx, by]);
  }
  return pts;
}

const XBOX_ALLY_STIPPLES = buildXboxGripStipples();

export function resolveHandheldCadBlueprint(
  hmRaw?: HandheldGamepadModel | null,
  deviceName = "",
): HandheldCadBlueprint {
  const lower = deviceName.toLowerCase();
  let hm: HandheldGamepadModel = hmRaw ?? "generic_handheld";
  if (hm === "rog_xbox_ally_x" && lower.includes("rog xbox ally") && !lower.includes("ally x")) {
    hm = "rog_xbox_ally";
  } else if (hm === "generic_handheld") {
    if (lower.includes("legion go s")) hm = "legion_go_s";
    else if (lower.includes("legion go")) hm = "legion_go";
    else if (lower.includes("zotac") && lower.includes("zone")) hm = "zotac_zone";
    else if (lower.includes("ayaneo next") && !lower.includes("next 2")) hm = "ayaneo_next";
  }

  switch (hm) {
    case "msi_claw_a1m":
      return {
        id: "msi_claw_a1m",
        viewBox: "-180 -69 360 136",
        lightShell: false,
        bodyStops: ["#262e3a", "#141922", "#090c11"],
        edgeColor: "#171e28",
        shellStroke: "rgba(148, 196, 238, 0.30)",
        // QAM-matched Obsidian Claw silhouette with inward-chamfered lower grip horns
        shellPath:
          "M -108,-55 L 108,-55 C 122,-55 136,-52 145,-47 C 151,-44 154,-37 155,-24 L 158,18 C 159,34 158,43 155,48 L 141,59 C 137,62 132,62 126,60 C 121,58 115,58 106,58 L -106,58 C -115,58 -121,58 -126,60 C -132,62 -137,62 -141,59 L -155,48 C -158,43 -159,34 -158,18 L -155,-24 C -154,-37 -151,-44 -145,-47 C -136,-52 -122,-55 -108,-55 Z",
        ltPath: "M -146,-50 C -140,-59 -128,-61 -114,-58 L -115,-54 Z",
        rtPath: "M 146,-50 C 140,-59 128,-61 114,-58 L 115,-54 Z",
        lbPath: "M -151,-43 C -145,-53 -131,-57 -111,-57 L -111,-52 C -129,-52 -141,-49 -147,-40 Z",
        rbPath: "M 151,-43 C 145,-53 131,-57 111,-57 L 111,-52 C 129,-52 141,-49 147,-40 Z",
        lbLabelPos: [-133, -61],
        rbLabelPos: [133, -61],
        topEdgeTicks: [
          { x: -72, y: -57.2, w: 13, h: 2.2 }, // Top-left microSD
          { x: -38, y: -57.4, w: 10, h: 2.4, accent: true }, // TB4 port
          { x: -18, y: -56.8, w: 42, h: 1.8 }, // HyperFlow top exhaust
          { x: 32, y: -56.8, w: 42, h: 1.8 },
        ],
        accentLines: [
          { d: "M -92,-53 C -101,-24 -103,20 -95,57", stroke: "rgba(98,217,245,0.13)", width: 1.05 },
          { d: "M 92,-53 C 101,-24 103,20 95,57", stroke: "rgba(98,217,245,0.13)", width: 1.05 },
          { d: "M -148,32 L -136,53 M 148,32 L 136,53", stroke: "rgba(239,68,68,0.28)", width: 0.95 },
        ],
        screen: { x: -82, y: -46, w: 164, h: 92, rx: 4.2, stroke: "rgba(86, 224, 255, 0.30)" },
        sysButtonLayout: { VIEW: HID_BTN.VIEW, MENU: HID_BTN.MENU, STEAM: HID_BTN.STEAM, QAM: HID_BTN.QAM },
        viewBtn: { shape: "rhomboid", cx: -96, cy: -38, w: 10.6, h: 5.2, skew: 2.0, lx: -96, ly: -43.0 },
        homeBtn: { shape: "rhomboid", cx: -96, cy: -24, w: 10.6, h: 5.4, skew: 2.0, lx: -96, ly: -14.8 },
        menuBtn: { shape: "rhomboid", cx: 96, cy: -38, w: 10.6, h: 5.2, skew: -2.0, lx: 96, ly: -43.0 },
        qamBtn: { shape: "rhomboid", cx: 96, cy: -24, w: 10.6, h: 5.4, skew: -2.0, lx: 96, ly: -14.8 },
        lsPos: [-129, -21],
        rsPos: [116, 14],
        dpadPos: [-116, 15],
        dpadStyle: "cross",
        abxyCenter: [131, -22],
        leftStickRing: "rgba(56, 224, 255, 0.90)",
        rightStickRing: "rgba(56, 224, 255, 0.90)",
        stickInnerHalo: true,
        rgbAbxy: true,
        speakerStroke: "rgba(180,210,240,0.28)",
        speakerSegments: [
          [-104, 44, -95, 44], [-104, 47, -95, 47], [-104, 50, -95, 50],
          [95, 44, 104, 44], [95, 47, 104, 47], [95, 50, 104, 50],
        ],
        rumbleLeft: [-133, 37],
        rumbleRight: [133, 37],
        rear2: makeWingRear2("M2", "M1", "claw"),
        rear4: DEFAULT_REAR4,
      };

    case "msi_claw_8":
      return {
        id: "msi_claw_8",
        viewBox: "-180 -69 360 140",
        lightShell: false,
        bodyStops: ["#1f242d", "#12161d", "#090c10"],
        edgeColor: "#63594a",
        shellStroke: "rgba(216, 199, 172, 0.36)",
        // Broader 8.0" 16:10 two-tone Sandstorm chassis
        shellPath:
          "M -114,-57 L 114,-57 C 133,-57 146,-53 152,-44 C 156,-37 158,-22 159,18 C 160,36 158,48 153,55 C 147,62 136,63 122,62 L -122,62 C -136,63 -147,62 -153,55 C -158,48 -160,36 -159,18 C -158,-22 -156,-37 -152,-44 C -146,-53 -133,-57 -114,-57 Z",
        gripOverlay: {
          stops: ["#a79983", "#776c5c", "#494238"],
          opacity: 0.92,
          leftPath:
            "M -91,-56.5 L -114,-56.5 C -132,-56.5 -145,-52.5 -151,-43.5 C -155,-36.5 -157,-22 -158,18 C -159,35.5 -157,47.5 -152,54.5 C -146,61 -136,62 -122,61.5 L -91,61.2 C -96,24 -96,-20 -91,-56.5 Z",
          rightPath:
            "M 91,-56.5 L 114,-56.5 C 132,-56.5 145,-52.5 151,-43.5 C 155,-36.5 157,-22 158,18 C 159,35.5 157,47.5 152,54.5 C 146,61 136,62 122,61.5 L 91,61.2 C 96,24 96,-20 91,-56.5 Z",
        },
        ltPath: "M -147,-52 C -141,-60 -129,-62 -115,-59 L -116,-55 Z",
        rtPath: "M 147,-52 C 141,-60 129,-62 115,-59 L 116,-55 Z",
        lbPath: "M -152,-45 C -146,-54 -132,-58 -113,-58 L -113,-53 C -130,-53 -142,-50 -148,-42 Z",
        rbPath: "M 152,-45 C 146,-54 132,-58 113,-58 L 113,-53 C 130,-53 142,-50 148,-42 Z",
        lbLabelPos: [-134, -61.5],
        rbLabelPos: [134, -61.5],
        topEdgeTicks: [
          { x: -64, y: -59.0, w: 12, h: 2.2 }, // Top-left microSD
          { x: -34, y: -59.2, w: 9.5, h: 2.4, accent: true }, // Dual TB4 #1
          { x: -21, y: -59.2, w: 9.5, h: 2.4, accent: true }, // Dual TB4 #2
        ],
        accentLines: [
          { d: "M -91,-56 C -96,-20 -96,24 -91,61", stroke: "rgba(18,24,32,0.85)", width: 1.35 },
          { d: "M 91,-56 C 96,-20 96,24 91,61", stroke: "rgba(18,24,32,0.85)", width: 1.35 },
        ],
        // Taller 8.0" 16:10 screen
        screen: { x: -85, y: -50, w: 170, h: 103, rx: 4.5, stroke: "rgba(123, 220, 197, 0.30)" },
        sysButtonLayout: { VIEW: HID_BTN.VIEW, MENU: HID_BTN.MENU, STEAM: HID_BTN.STEAM, QAM: HID_BTN.QAM },
        viewBtn: { shape: "pill", cx: -100, cy: -42, w: 10.8, h: 5.2, rx: 2.4, lx: -100, ly: -46.8 },
        homeBtn: { shape: "pill", cx: -100, cy: -28, w: 10.8, h: 5.4, rx: 2.4, lx: -100, ly: -19.2 },
        menuBtn: { shape: "pill", cx: 100, cy: -42, w: 10.8, h: 5.2, rx: 2.4, lx: 100, ly: -46.8 },
        qamBtn: { shape: "pill", cx: 100, cy: -28, w: 10.8, h: 5.4, rx: 2.4, lx: 100, ly: -19.2 },
        lsPos: [-131, -22],
        rsPos: [118, 15],
        dpadPos: [-118, 16],
        dpadStyle: "dish8",
        abxyCenter: [132, -22],
        leftStickRing: "rgba(96, 228, 255, 0.92)",
        rightStickRing: "rgba(167, 139, 250, 0.92)",
        stickInnerHalo: true,
        rgbAbxy: true,
        speakerStroke: "rgba(25,30,38,0.62)",
        speakerSegments: [
          [-108, 47, -99, 47], [-108, 50.5, -99, 50.5],
          [99, 47, 108, 47], [99, 50.5, 108, 50.5],
        ],
        rumbleLeft: [-134, 38],
        rumbleRight: [134, 38],
        rear2: makeWingRear2("M2", "M1", "claw"),
        rear4: DEFAULT_REAR4,
      };

    case "rog_ally":
      return {
        id: "rog_ally",
        viewBox: "-180 -69 360 136",
        lightShell: true,
        // Authentic Glacier White polygonal Mecha RC71L chassis + dark screen slab
        bodyStops: ["#eef3f9", "#cfd8e4", "#9aa8ba"],
        edgeColor: "#b8c4d4",
        shellStroke: "rgba(255, 255, 255, 0.78)",
        shellPath:
          "M -118,-55 L 118,-55 L 144,-50 L 156,-34 L 159,23 L 155,46 L 145,59 L 122,61 L 106,58 L -106,58 L -122,61 L -145,59 L -155,46 L -159,23 L -156,-34 L -144,-50 Z",
        centerGlassIsland: { x: -91, y: -52, w: 182, h: 106, rx: 4.5 },
        ltPath: "M -146,-50 L -136,-59 L -116,-58 L -117,-54 Z",
        rtPath: "M 146,-50 L 136,-59 L 116,-58 L 117,-54 Z",
        lbPath: "M -152,-41 L -143,-53 L -115,-57 L -115,-52 L -140,-48 L -147,-38 Z",
        rbPath: "M 152,-41 L 143,-53 L 115,-57 L 115,-52 L 140,-48 L 147,-38 Z",
        lbLabelPos: [-134, -61],
        rbLabelPos: [134, -61],
        topEdgeTicks: [
          { x: -64, y: -57.2, w: 12, h: 2.2 }, // Top-left microSD
          { x: -24, y: -57.5, w: 28, h: 2.5, accent: true }, // Center XG Mobile + USB-C combo
        ],
        accentLines: [
          { d: "M -152,-12 L -126,-48 M 152,-12 L 126,-48", stroke: "rgba(51,65,85,0.24)", width: 1.0 },
          { d: "M -150,36 L -122,58 M 150,36 L 122,58", stroke: "rgba(51,65,85,0.28)", width: 1.05 },
        ],
        screen: { x: -83, y: -46, w: 166, h: 93, rx: 3.8, stroke: "rgba(168, 128, 255, 0.34)" },
        sysButtonLayout: { VIEW: HID_BTN.VIEW, MENU: HID_BTN.MENU, STEAM: HID_BTN.STEAM, QAM: HID_BTN.QAM },
        viewBtn: { shape: "rhomboid", cx: -99, cy: -38, w: 10.4, h: 5.2, skew: 2.4, lx: -99, ly: -43.2, onGrip: true },
        homeBtn: { shape: "rhomboid", cx: -99, cy: -23, w: 10.4, h: 5.4, skew: 2.4, lx: -99, ly: -14.0, onGrip: true },
        menuBtn: { shape: "rhomboid", cx: 99, cy: -38, w: 10.4, h: 5.2, skew: -2.4, lx: 99, ly: -43.2, onGrip: true },
        qamBtn: { shape: "rhomboid", cx: 99, cy: -23, w: 10.4, h: 5.4, skew: -2.4, lx: 99, ly: -14.0, onGrip: true },
        lsPos: [-129, -22],
        rsPos: [117, 14],
        dpadPos: [-116, 15],
        dpadStyle: "cross",
        abxyCenter: [132, -23],
        leftStickRing: "rgba(168, 85, 247, 0.92)",
        rightStickRing: "rgba(56, 189, 248, 0.92)",
        stickInnerHalo: true,
        speakerStroke: "rgba(30,41,59,0.58)",
        speakerSegments: [
          [-111, 43, -106, 50], [-107, 43, -102, 50], [-103, 43, -98, 50], [-99, 43, -94, 50],
          [111, 43, 106, 50], [107, 43, 102, 50], [103, 43, 98, 50], [99, 43, 94, 50],
        ],
        rumbleLeft: [-133, 37],
        rumbleRight: [133, 37],
        rear2: makeWingRear2("M2", "M1", "rog_wing"),
        rear4: DEFAULT_REAR4,
      };

    case "rog_ally_x":
      return {
        id: "rog_ally_x",
        viewBox: "-180 -69 360 136",
        lightShell: false,
        // Stealth Black RC72LA with deeper rounded comfort handles, dual left USB-C & 8-way dish D-pad
        bodyStops: ["#282f3b", "#151a22", "#090c11"],
        edgeColor: "#171c25",
        shellStroke: "rgba(168, 184, 210, 0.28)",
        shellPath:
          "M -115,-55 L 115,-55 C 130,-55 142,-51 149,-43 C 155,-36 158,-20 159,18 C 160,37 156,50 148,57 C 141,62 130,63 117,60 L 105,58 L -105,58 L -117,60 C -130,63 -141,62 -148,57 C -156,50 -160,37 -159,18 C -158,-20 -155,-36 -149,-43 C -142,-51 -130,-55 -115,-55 Z",
        ltPath: "M -145,-50 C -139,-59 -128,-61 -115,-58 L -116,-54 Z",
        rtPath: "M 145,-50 C 139,-59 128,-61 115,-58 L 116,-54 Z",
        lbPath: "M -151,-43 C -145,-53 -131,-57 -113,-57 L -113,-52 C -129,-52 -141,-49 -147,-40 Z",
        rbPath: "M 151,-43 C 145,-53 131,-57 113,-57 L 113,-52 C 129,-52 141,-49 147,-40 Z",
        lbLabelPos: [-133, -61],
        rbLabelPos: [133, -61],
        topEdgeTicks: [
          { x: -94, y: -57.4, w: 9.5, h: 2.4, accent: true }, // Outer USB4
          { x: -81, y: -57.4, w: 9.5, h: 2.4, accent: true }, // Inner USB-C
          { x: -15, y: -57.0, w: 30, h: 1.9 }, // Center 3rd exhaust vent
          { x: 30, y: -57.2, w: 13, h: 2.2 }, // Top-right UHS-II microSD
        ],
        accentLines: [
          { d: "M -93,-52 C -100,-20 -101,22 -94,57", stroke: "rgba(168,128,255,0.14)", width: 1.05 },
          { d: "M 93,-52 C 100,-20 101,22 94,57", stroke: "rgba(168,128,255,0.14)", width: 1.05 },
        ],
        screen: { x: -83, y: -46, w: 166, h: 93, rx: 4.2, stroke: "rgba(168, 128, 255, 0.30)" },
        sysButtonLayout: { VIEW: HID_BTN.VIEW, MENU: HID_BTN.MENU, STEAM: HID_BTN.STEAM, QAM: HID_BTN.QAM },
        viewBtn: { shape: "rhomboid", cx: -99, cy: -38, w: 10.4, h: 5.2, skew: 2.0, lx: -99, ly: -43.2 },
        homeBtn: { shape: "rhomboid", cx: -99, cy: -23, w: 10.4, h: 5.4, skew: 2.0, lx: -99, ly: -14.0 },
        menuBtn: { shape: "rhomboid", cx: 99, cy: -38, w: 10.4, h: 5.2, skew: -2.0, lx: 99, ly: -43.2 },
        qamBtn: { shape: "rhomboid", cx: 99, cy: -23, w: 10.4, h: 5.4, skew: -2.0, lx: 99, ly: -14.0 },
        lsPos: [-129, -22],
        rsPos: [117, 14],
        dpadPos: [-116, 15],
        dpadStyle: "dish8",
        abxyCenter: [132, -23],
        leftStickRing: "rgba(139, 92, 246, 0.88)",
        rightStickRing: "rgba(56, 189, 248, 0.88)",
        stickInnerHalo: true,
        speakerStroke: "rgba(255,255,255,0.22)",
        speakerSegments: [
          [-110, 44, -105, 50], [-106, 44, -101, 50], [-102, 44, -97, 50],
          [110, 44, 105, 50], [106, 44, 101, 50], [102, 44, 97, 50],
        ],
        rumbleLeft: [-133, 38],
        rumbleRight: [133, 38],
        rear2: makeWingRear2("M2", "M1", "compact"),
        rear4: DEFAULT_REAR4,
      };

    case "rog_xbox_ally_x":
    case "rog_xbox_ally": {
      const isWhite = hm === "rog_xbox_ally";
      return {
        id: isWhite ? "rog_xbox_ally" : "rog_xbox_ally_x",
        viewBox: "-180 -69 360 146",
        lightShell: isWhite,
        bodyStops: isWhite ? ["#f2f6fb", "#d5dde8", "#a4b1c2"] : ["#222730", "#11151c", "#07090d"],
        edgeColor: isWhite ? "#bcc7d6" : "#151a22",
        shellStroke: isWhite ? "rgba(255,255,255,0.86)" : "rgba(255,255,255,0.26)",
        // Deep Xbox-Controller-contoured protruding palm horns & recessed screen chin
        shellPath:
          "M -112,-55 L 112,-55 C 129,-55 142,-50 149,-39 C 156,-28 160,-8 161,18 C 162,41 159,60 151,69 C 146,74 137,75 130,72 C 122,68 116,57 110,50 C 106,46 102,45 95,45 L -95,45 C -102,45 -106,46 -110,50 C -116,57 -122,68 -130,72 C -137,75 -146,74 -151,69 C -159,60 -162,41 -161,18 C -160,-8 -156,-28 -149,-39 C -142,-50 -129,-55 -112,-55 Z",
        centerGlassIsland: isWhite ? { x: -91, y: -52, w: 182, h: 95, rx: 5.0 } : undefined,
        ltPath: "M -148,-49 C -142,-60 -129,-63 -114,-59 L -115,-54 Z",
        rtPath: "M 148,-49 C 142,-60 129,-63 114,-59 L 115,-54 Z",
        lbPath: "M -153,-42 C -147,-53 -132,-57 -112,-57 L -112,-52 C -129,-52 -141,-49 -148,-39 Z",
        rbPath: "M 153,-42 C 147,-53 132,-57 112,-57 L 112,-52 C 129,-52 141,-49 148,-39 Z",
        lbLabelPos: [-134, -61],
        rbLabelPos: [134, -61],
        topEdgeTicks: [
          { x: -94, y: -57.4, w: 9.5, h: 2.4, accent: !isWhite },
          { x: -81, y: -57.4, w: 9.5, h: 2.4, accent: true },
          { x: -15, y: -57.0, w: 30, h: 1.9 },
          { x: 30, y: -57.2, w: 13, h: 2.2 },
        ],
        accentLines: [
          { d: "M -108,-46 C -116,-22 -118,24 -111,50", stroke: isWhite ? "rgba(30,41,59,0.18)" : "rgba(255,255,255,0.12)", width: 1.05 },
          { d: "M 108,-46 C 116,-22 118,24 111,50", stroke: isWhite ? "rgba(30,41,59,0.18)" : "rgba(255,255,255,0.12)", width: 1.05 },
          { d: "M -91,-53 L -91,44 M 91,-53 L 91,44", stroke: isWhite ? "rgba(15,23,42,0.22)" : "rgba(255,255,255,0.09)", width: 1.0 },
        ],
        gripStippleCenters: XBOX_ALLY_STIPPLES,
        screen: { x: -85, y: -48, w: 170, h: 87, rx: 4.5, stroke: isWhite ? "rgba(74, 222, 128, 0.32)" : "rgba(148, 184, 220, 0.24)" },
        sysButtonLayout: { VIEW: HID_BTN.VIEW, MENU: HID_BTN.MENU, STEAM: HID_BTN.STEAM, QAM: HID_BTN.QAM },
        auxBtn: { cx: -98, cy: -40, w: 10.6, h: 5.2, rx: 1.9, lx: -98, ly: -44.5, label: "CC", bit: HID_BTN.CC, onGrip: isWhite },
        homeBtn: { shape: "orb", cx: -114, cy: -35, w: 9.2, h: 9.2, r: 4.7, lx: -114, ly: -42.0, onGrip: isWhite, xboxCrest: true },
        viewBtn: { shape: "pill", cx: -98, cy: -25, w: 10.6, h: 5.2, rx: 1.9, lx: -98, ly: -15.8, onGrip: isWhite },
        qamBtn: { shape: "pill", cx: 98, cy: -40, w: 10.6, h: 5.2, rx: 1.9, lx: 98, ly: -44.5, onGrip: isWhite },
        menuBtn: { shape: "pill", cx: 98, cy: -25, w: 10.6, h: 5.2, rx: 1.9, lx: 98, ly: -15.8, onGrip: isWhite },
        lsPos: [-130, -21],
        rsPos: [116, 15],
        dpadPos: [-117, 15],
        dpadStyle: "dish8",
        abxyCenter: [132, -23],
        leftStickRing: isWhite ? "rgba(16, 185, 129, 0.85)" : "rgba(56, 189, 248, 0.88)",
        rightStickRing: "rgba(74, 222, 128, 0.88)",
        stickInnerHalo: !isWhite,
        speakerStroke: isWhite ? "rgba(30,41,59,0.52)" : "rgba(255,255,255,0.22)",
        speakerSegments: [26, 29, 32, 35, 38].flatMap((sy) => [
          [-103.5, sy, -99.2, sy + 1.0] as const,
          [-97.5, sy, -93.2, sy + 1.0] as const,
          [93.2, sy + 1.0, 97.5, sy] as const,
          [99.2, sy + 1.0, 103.5, sy] as const,
        ]),
        rumbleLeft: [-137, 46],
        rumbleRight: [137, 46],
        rear2: makeWingRear2("M2", "M1", "xbox"),
        rear4: DEFAULT_REAR4,
      };
    }

    case "legion_go":
      return {
        id: "legion_go",
        viewBox: "-180 -69 360 142",
        lightShell: false,
        // Massive 8.8" 16:10 tablet + detachable angular Shadow-Black TrueStrike controllers with vertical rail seams
        bodyStops: ["#282d36", "#171b22", "#0c0f14"],
        edgeColor: "#1b2029",
        shellStroke: "rgba(168, 192, 224, 0.30)",
        shellPath:
          "M -92,-58 L 92,-58 L 92,-56 L 143,-56 C 152,-56 157,-51 159,-42 L 161,44 C 161,55 155,62 145,63 L 96,63 L 92,59 L 92,58 L -92,58 L -92,59 L -96,63 L -145,63 C -155,62 -161,55 -161,44 L -159,-42 C -157,-51 -152,-56 -143,-56 L -92,-56 Z",
        ltPath: "M -150,-53 L -141,-61 L -116,-60 L -117,-56 Z",
        rtPath: "M 150,-53 L 141,-61 L 116,-60 L 117,-56 Z",
        lbPath: "M -155,-46 C -150,-55 -137,-59 -114,-59 L -114,-54 C -134,-54 -145,-51 -151,-43 Z",
        rbPath: "M 155,-46 C 150,-55 137,-59 114,-59 L 114,-54 C 134,-54 145,-51 151,-43 Z",
        lbLabelPos: [-135, -62],
        rbLabelPos: [135, -62],
        topEdgeTicks: [
          { x: -58, y: -60.2, w: 11, h: 2.3, accent: true }, // Top USB4
          { x: 24, y: -60.0, w: 14, h: 2.2 }, // Top microSD
          { x: -24, y: -59.8, w: 40, h: 1.8 }, // Wide top exhaust
        ],
        accentLines: [
          // Detachable TrueStrike controller rail seams & release latch ticks!
          { d: "M -92,-56 L -92,58", stroke: "rgba(6,9,14,0.96)", width: 2.2 },
          { d: "M -92,-56 L -92,58", stroke: "rgba(123,220,197,0.28)", width: 0.8, dash: "3 3" },
          { d: "M 92,-56 L 92,58", stroke: "rgba(6,9,14,0.96)", width: 2.2 },
          { d: "M 92,-56 L 92,58", stroke: "rgba(123,220,197,0.28)", width: 0.8, dash: "3 3" },
          { d: "M 156,-8 L 156,6", stroke: "rgba(98,217,245,0.52)", width: 1.8 }, // Right TrueStrike scroll wheel hint
        ],
        // Massive 8.8" 16:10 ultra-thin-bezel tablet screen
        screen: { x: -87, y: -53, w: 174, h: 106, rx: 3.5, stroke: "rgba(123, 220, 197, 0.30)" },
        // Authentic TrueStrike placement: Legion L / Legion R at top corners; VIEW / MENU at lower-left below D-pad!
        sysButtonLayout: { VIEW: HID_BTN.VIEW, MENU: HID_BTN.MENU, STEAM: HID_BTN.STEAM, QAM: HID_BTN.QAM },
        homeBtn: { shape: "pill", cx: -105, cy: -45, w: 12.0, h: 5.2, rx: 2.0, lx: -105, ly: -49.6 },
        qamBtn: { shape: "pill", cx: 105, cy: -45, w: 12.0, h: 5.2, rx: 2.0, lx: 105, ly: -49.6 },
        viewBtn: { shape: "pill", cx: -105, cy: 36, w: 10.6, h: 4.8, rx: 1.8, lx: -105, ly: 31.8 },
        menuBtn: { shape: "pill", cx: -105, cy: 48, w: 10.6, h: 4.8, rx: 1.8, lx: -105, ly: 57.2 },
        lsPos: [-129, -23],
        rsPos: [125, 3],
        dpadPos: [-126, 13],
        dpadStyle: "cross",
        abxyCenter: [129, -25],
        leftStickRing: "rgba(192, 132, 252, 0.90)",
        rightStickRing: "rgba(56, 189, 248, 0.90)",
        stickInnerHalo: true,
        rightPadRect: { x: 115, y: 24, w: 21, h: 21, rx: 3.0 },
        speakerStroke: "rgba(255,255,255,0.20)",
        speakerSegments: [
          [-64, -57.2, -52, -57.2], [52, -57.2, 64, -57.2],
        ],
        rumbleLeft: [-136, 42],
        rumbleRight: [136, 42],
        rear2: makeWingRear2("Y1", "Y2", "compact"),
        rear4: LEGION_TRUSTRIKE_REAR4,
      };

    case "legion_go_s":
      return {
        id: "legion_go_s",
        viewBox: "-180 -69 360 140",
        lightShell: false,
        // Unibody rounded stadium-curve SteamOS Nebula Violet chassis + 8.0" 16:10 + 11x11 micro-trackpad nub
        bodyStops: ["#3b3256", "#231d37", "#120f1e"],
        edgeColor: "#2c2444",
        shellStroke: "rgba(196, 181, 253, 0.36)",
        shellPath:
          "M -112,-56 L 112,-56 C 134,-56 149,-48 155,-34 C 160,-20 161,12 156,34 C 151,50 139,60 121,61 L -121,61 C -139,60 -151,50 -156,34 C -161,12 -160,-20 -155,-34 C -149,-48 -134,-56 -112,-56 Z",
        ltPath: "M -144,-51 C -138,-59 -127,-61 -114,-58 L -115,-54 Z",
        rtPath: "M 144,-51 C 138,-59 127,-61 114,-58 L 115,-54 Z",
        lbPath: "M -150,-43 C -144,-53 -131,-57 -112,-57 L -112,-52 C -128,-52 -140,-49 -146,-40 Z",
        rbPath: "M 150,-43 C 144,-53 131,-57 112,-57 L 112,-52 C 128,-52 140,-49 146,-40 Z",
        lbLabelPos: [-133, -61],
        rbLabelPos: [133, -61],
        topEdgeTicks: [
          { x: -58, y: -58.4, w: 9.5, h: 2.3, accent: true }, // Dual top USB4 #1
          { x: -45, y: -58.4, w: 9.5, h: 2.3, accent: true }, // Dual top USB4 #2
          { x: -16, y: -58.0, w: 34, h: 1.8 },
        ],
        accentLines: [
          { d: "M -92,-51 C -99,-18 -99,22 -92,56", stroke: "rgba(196,181,253,0.14)", width: 1.05 },
          { d: "M 92,-51 C 99,-18 99,22 92,56", stroke: "rgba(196,181,253,0.14)", width: 1.05 },
        ],
        screen: { x: -85, y: -50, w: 170, h: 102, rx: 4.5, stroke: "rgba(196, 181, 253, 0.30)" },
        sysButtonLayout: { VIEW: HID_BTN.VIEW, MENU: HID_BTN.MENU, STEAM: HID_BTN.STEAM, QAM: HID_BTN.QAM },
        homeBtn: { shape: "orb", cx: -99, cy: -42, w: 7.4, h: 7.4, r: 3.8, lx: -99, ly: -48.0 },
        viewBtn: { shape: "pill", cx: -99, cy: -29, w: 10.2, h: 5.0, rx: 2.4, lx: -99, ly: -20.4 },
        qamBtn: { shape: "orb", cx: 99, cy: -42, w: 7.4, h: 7.4, r: 3.8, lx: 99, ly: -48.0 },
        menuBtn: { shape: "pill", cx: 99, cy: -29, w: 10.2, h: 5.0, rx: 2.4, lx: 99, ly: -20.4 },
        lsPos: [-128, -21],
        rsPos: [121, 9],
        dpadPos: [-118, 15],
        dpadStyle: "dish8",
        abxyCenter: [131, -23],
        leftStickRing: "rgba(192, 132, 252, 0.90)",
        rightStickRing: "rgba(96, 228, 255, 0.90)",
        stickInnerHalo: true,
        // Signature compact 12x12 micro-trackpad centered right below RS!
        rightPadRect: { x: 115, y: 28, w: 12, h: 12, rx: 2.4 },
        speakerStroke: "rgba(216,180,254,0.28)",
        speakerSegments: [
          [-108, 46, -100, 46], [-108, 49, -100, 49],
          [100, 46, 108, 46], [100, 49, 108, 49],
        ],
        rumbleLeft: [-134, 37],
        rumbleRight: [134, 37],
        rear2: makeWingRear2("Y1", "Y2", "compact"),
        rear4: LEGION_TRUSTRIKE_REAR4,
      };

    case "zotac_zone":
      return {
        id: "zotac_zone",
        viewBox: "-180 -69 360 138",
        lightShell: false,
        // Gunmetal-Titanium mecha-faceted shell + SYMMETRIC Radial-Dial lower sticks + Dual Outer Trackpads
        bodyStops: ["#3e4654", "#252b36", "#131720"],
        edgeColor: "#2d3440",
        shellStroke: "rgba(234, 179, 84, 0.36)",
        shellPath:
          "M -116,-55 L 116,-55 L 142,-51 L 155,-38 L 160,18 L 155,46 L 142,59 L 116,61 L 100,57 L -100,57 L -116,61 L -142,59 L -155,46 L -160,18 L -155,-38 L -142,-51 Z",
        ltPath: "M -146,-50 L -136,-59 L -115,-58 L -116,-54 Z",
        rtPath: "M 146,-50 L 136,-59 L 115,-58 L 116,-54 Z",
        lbPath: "M -152,-41 L -142,-52 L -114,-57 L -114,-52 L -139,-48 L -147,-38 Z",
        rbPath: "M 152,-41 L 142,-52 L 114,-57 L 114,-52 L 139,-48 L 147,-38 Z",
        lbLabelPos: [-134, -61],
        rbLabelPos: [134, -61],
        topEdgeTicks: [
          { x: -46, y: -57.4, w: 10, h: 2.4, accent: true }, // Top USB4
          { x: -18, y: -57.0, w: 36, h: 1.9 },
        ],
        accentLines: [
          { d: "M -92,-53 L -97,0 L -92,55", stroke: "rgba(234,179,84,0.22)", width: 1.0 },
          { d: "M 92,-53 L 97,0 L 92,55", stroke: "rgba(234,179,84,0.22)", width: 1.0 },
          { d: "M -42,56.2 L 42,56.2", stroke: "rgba(56,189,248,0.45)", width: 1.4 }, // ZOTAC Spectra bottom RGB strip
        ],
        screen: { x: -81, y: -46, w: 162, h: 92, rx: 3.8, stroke: "rgba(234, 179, 84, 0.30)" },
        frontCamera: [74, 41],
        sysButtonLayout: { VIEW: HID_BTN.VIEW, MENU: HID_BTN.MENU, STEAM: HID_BTN.STEAM, QAM: HID_BTN.QAM },
        viewBtn: { shape: "pill", cx: -94, cy: -41, w: 10.0, h: 4.8, rx: 1.8, lx: -94, ly: -45.5 },
        homeBtn: { shape: "pill", cx: -94, cy: -28, w: 10.0, h: 5.0, rx: 1.8, lx: -94, ly: -19.5 },
        menuBtn: { shape: "pill", cx: 94, cy: -41, w: 10.0, h: 4.8, rx: 1.8, lx: 94, ly: -45.5 },
        qamBtn: { shape: "pill", cx: 94, cy: -28, w: 10.0, h: 5.0, rx: 1.8, lx: 94, ly: -19.5 },
        // SYMMETRICAL inner thumbsticks + upper D-pad & upper ABXY + dual lower-outer trackpads!
        dpadPos: [-133, -24],
        dpadStyle: "dish8",
        abxyCenter: [133, -24],
        lsPos: [-110, 4],
        rsPos: [110, 4],
        leftStickRing: "rgba(234, 179, 84, 0.88)",
        rightStickRing: "rgba(234, 179, 84, 0.88)",
        radialDials: true,
        leftPadRect: { x: -151, y: 20, w: 22, h: 22, rx: 3.5 },
        rightPadRect: { x: 129, y: 20, w: 22, h: 22, rx: 3.5 },
        speakerStroke: "rgba(234,179,84,0.32)",
        speakerSegments: [
          [-116, 48, -106, 48], [-116, 51, -106, 51],
          [106, 48, 116, 48], [106, 51, 116, 51],
        ],
        rumbleLeft: [-140, 46],
        rumbleRight: [140, 46],
        rear2: makeWingRear2("M2", "M1", "claw"),
        rear4: DEFAULT_REAR4,
      };

    case "ayaneo_next":
      return {
        id: "ayaneo_next",
        viewBox: "-180 -69 360 136",
        lightShell: false,
        // Pure seamless organic S-curve Space Silver-Slate minimalist unibody
        bodyStops: ["#455366", "#2c3644", "#19202a"],
        edgeColor: "#313c4b",
        shellStroke: "rgba(203, 213, 225, 0.36)",
        shellPath:
          "M -110,-54 L 110,-54 C 132,-54 148,-46 155,-31 C 161,-16 161,14 155,33 C 149,49 136,58 119,58 C 109,58 102,55 92,55 L -92,55 C -102,55 -109,58 -119,58 C -136,58 -149,49 -155,33 C -161,14 -161,-16 -155,-31 C -148,-46 -132,-54 -110,-54 Z",
        ltPath: "M -143,-49 C -137,-57 -126,-59 -113,-57 L -114,-53 Z",
        rtPath: "M 143,-49 C 137,-57 126,-59 113,-57 L 114,-53 Z",
        lbPath: "M -149,-41 C -143,-51 -130,-55 -111,-55 L -111,-50 C -127,-50 -139,-47 -145,-38 Z",
        rbPath: "M 149,-41 C 143,-51 130,-55 111,-55 L 111,-50 C 127,-50 139,-47 145,-38 Z",
        lbLabelPos: [-132, -59.5],
        rbLabelPos: [132, -59.5],
        topEdgeTicks: [
          { x: -102, y: -55.8, w: 8.5, h: 1.9 }, // LC mini shoulder hotkey
          { x: 93.5, y: -55.8, w: 8.5, h: 1.9 }, // RC mini shoulder hotkey
          { x: -42, y: -56.4, w: 10, h: 2.3, accent: true }, // Top USB-C
        ],
        accentLines: [
          { d: "M -89,-51 C -94,-18 -94,18 -89,52", stroke: "rgba(255,255,255,0.10)", width: 0.95 },
          { d: "M 89,-51 C 94,-18 94,18 89,52", stroke: "rgba(255,255,255,0.10)", width: 0.95 },
        ],
        screen: { x: -82, y: -46, w: 164, h: 92, rx: 4.5, stroke: "rgba(203, 213, 225, 0.28)" },
        // Real AYANEO Next lower-left VIEW/MENU & lower-right Custom/AYA Space twin ovals!
        sysButtonLayout: { VIEW: HID_BTN.VIEW, MENU: HID_BTN.MENU, STEAM: HID_BTN.STEAM, QAM: HID_BTN.QAM },
        viewBtn: { shape: "pill", cx: -124, cy: 36, w: 9.6, h: 4.6, rx: 2.3, lx: -124, ly: 45.2 },
        menuBtn: { shape: "pill", cx: -107, cy: 36, w: 9.6, h: 4.6, rx: 2.3, lx: -107, ly: 45.2 },
        staticSilkscreens: [{ id: "aya_custom_key", cx: 109, cy: 36, w: 9.2, h: 4.6, rx: 2.3, lx: 109, ly: 45.2, label: "••" }],
        homeBtn: { shape: "pill", cx: 125, cy: 36, w: 10.2, h: 4.8, rx: 2.4, lx: 125, ly: 45.2 },
        qamBtn: { shape: "pill", cx: 99, cy: -38, w: 9.8, h: 4.8, rx: 2.3, lx: 99, ly: -42.8 },
        lsPos: [-126, -21],
        rsPos: [118, 11],
        dpadPos: [-116, 12],
        dpadStyle: "cross",
        abxyCenter: [129, -22],
        leftStickRing: "rgba(226, 232, 240, 0.65)",
        rightStickRing: "rgba(226, 232, 240, 0.65)",
        speakerStroke: "rgba(226,232,240,0.22)",
        speakerSegments: [
          [-72, 53.5, -58, 53.5], [58, 53.5, 72, 53.5],
        ],
        rumbleLeft: [-133, 34],
        rumbleRight: [133, 34],
        rear2: makeWingRear2("M2", "M1", "compact"),
        rear4: DEFAULT_REAR4,
      };

    default:
      return {
        id: "generic_handheld",
        viewBox: "-180 -69 360 136",
        lightShell: false,
        bodyStops: ["#293444", "#17202b", "#0d121a"],
        edgeColor: "#1c2633",
        shellStroke: "rgba(255,255,255,0.26)",
        shellPath:
          "M -116,-55 L 116,-55 C 132,-55 144,-51 151,-45 C 155,-41 156,-32 157,12 C 158,31 157,43 153,50 C 148,56 138,60 126,59 L 108,57 L -108,57 L -126,59 C -138,60 -148,56 -153,50 C -157,43 -158,31 -157,12 C -156,-32 -155,-41 -151,-45 C -144,-51 -132,-55 -116,-55 Z",
        ltPath: "M -144,-51 C -138,-59 -128,-61 -115,-58 L -116,-54 Z",
        rtPath: "M 144,-51 C 138,-59 128,-61 115,-58 L 116,-54 Z",
        lbPath: "M -150,-44 C -144,-53 -131,-57 -112,-57 L -112,-52 C -129,-52 -140,-49 -146,-41 Z",
        rbPath: "M 150,-44 C 144,-53 131,-57 112,-57 L 112,-52 C 129,-52 140,-49 146,-41 Z",
        lbLabelPos: [-133, -61],
        rbLabelPos: [133, -61],
        topEdgeTicks: [{ x: -5, y: -57.2, w: 10, h: 2.3, accent: true }],
        accentLines: [
          { d: "M -90,-54 L -90,56 M 90,-54 L 90,56", stroke: "rgba(255,255,255,0.09)", width: 1.0 },
        ],
        screen: { x: -84, y: -47, w: 168, h: 95, rx: 4.4, stroke: "rgba(98,217,245,0.26)" },
        sysButtonLayout: { VIEW: HID_BTN.VIEW, MENU: HID_BTN.MENU, STEAM: HID_BTN.STEAM, QAM: HID_BTN.QAM },
        viewBtn: { shape: "pill", cx: -98, cy: -39, w: 10.6, h: 5.2, rx: 1.8, lx: -98, ly: -43.8 },
        homeBtn: { shape: "pill", cx: -98, cy: -24, w: 10.6, h: 5.4, rx: 1.8, lx: -98, ly: -15.0 },
        menuBtn: { shape: "pill", cx: 98, cy: -39, w: 10.6, h: 5.2, rx: 1.8, lx: 98, ly: -43.8 },
        qamBtn: { shape: "pill", cx: 98, cy: -24, w: 10.6, h: 5.4, rx: 1.8, lx: 98, ly: -15.0 },
        lsPos: [-130, -23],
        rsPos: [116, 15],
        dpadPos: [-117, 14],
        dpadStyle: "cross",
        abxyCenter: [132, -23],
        leftStickRing: "rgba(123, 220, 197, 0.55)",
        rightStickRing: "rgba(123, 220, 197, 0.55)",
        speakerStroke: "rgba(255,255,255,0.18)",
        speakerSegments: [
          [-110, 44, -108, 49], [-106, 44, -104, 49], [-102, 44, -100, 49],
          [108, 44, 106, 49], [104, 44, 102, 49], [100, 44, 98, 49],
        ],
        rumbleLeft: [-132, 36],
        rumbleRight: [132, 36],
        rear2: makeWingRear2("M2", "M1", "compact"),
        rear4: DEFAULT_REAR4,
      };
  }
}

function Gyro3DViewer({
  kind,
  handheldModel,
  deviceName = "",
  hasTouchpad = false,
  dualTrackpads = false,
  pitch,
  roll,
  yaw,
  available,
  lightbarColor,
}: {
  kind: GamepadKind;
  handheldModel?: HandheldGamepadModel | null;
  deviceName?: string;
  hasTouchpad?: boolean;
  dualTrackpads?: boolean;
  pitch: number;
  roll: number;
  yaw: number;
  available: boolean;
  lightbarColor?: string;
}) {
  const rx = available ? Math.max(-72, Math.min(72, pitch)) : 18;
  const ry = available ? Math.max(-72, Math.min(72, yaw)) : -14;
  const rz = available ? Math.max(-72, Math.min(72, -roll)) : 0;
  const isDeck = kind === "steam_deck";
  const isHandheldConsole = isDeck || kind === "handheld_pc";
  const isSteamController = kind === "steam_controller";
  const isPs = kind === "dualsense" || kind === "dualshock";
  const isDualSense = kind === "dualsense";
  const isSwitch = kind === "switch";
  const isJoyConL = kind === "joycon_l";
  const isJoyConR = kind === "joycon_r";
  const isJoyConPair = kind === "joycon_pair";
  const hhBp = isHandheldConsole && !isDeck ? resolveHandheldCadBlueprint(handheldModel, deviceName) : null;
  const gyroModelTag = isDeck ? "steam_deck" : hhBp ? hhBp.id : kind;

  const jcLShell = "M 176 24 L 216 24 L 216 206 L 176 206 C 149 206 136 188 136 164 L 136 66 C 136 42 149 24 176 24 Z";
  const jcRShell = "M 184 24 L 144 24 L 144 206 L 184 206 C 211 206 224 188 224 164 L 224 66 C 224 42 211 24 184 24 Z";
  const jcPairShell = "M 90 27 L 126 27 L 126 42 L 234 42 L 234 27 L 270 27 C 296 27 308 44 308 68 L 308 162 C 308 186 296 203 270 203 L 234 203 L 234 188 L 126 188 L 126 203 L 90 203 C 64 203 52 186 52 162 L 52 68 C 52 44 64 27 90 27 Z";
  const scShell = "M 108 32 L 252 32 C 286 32 312 52 320 88 L 328 148 C 331 178 313 198 289 198 C 271 198 259 182 246 165 C 236 153 224 148 180 148 C 136 148 124 153 114 165 C 101 182 89 198 71 198 C 47 198 29 178 32 148 L 40 88 C 48 52 74 32 108 32 Z";
  const silhouette = isPs
    ? DUALSENSE_FRONT_ART.shell
    : isSwitch
      ? SWITCH_PRO_FRONT_ART.shell
      : isSteamController
        ? scShell
        : isJoyConL
          ? jcLShell
          : isJoyConR
            ? jcRShell
            : isJoyConPair
              ? jcPairShell
              : GAMEPAD_FRONT_ART.shell;
  const depthSlices = [-5.4, -2.7, 0, 2.7];

  return (
    <div
      className={`pt-gt-3d-scene${available ? "" : " dim"}`}
      data-gyro-kind={kind}
      data-gyro-model={gyroModelTag}
      role="img"
      aria-label={t("gamepad.gyro")}
    >
      <div className="pt-gt-3d-ring" />
      <div className="pt-gt-3d-shadow" />
      {isHandheldConsole ? (() => {
        const hhShell = isDeck ? DECK_FRONT_CAD.shell : hhBp!.shellPath;
        const hhEdge = isDeck ? "#17202b" : hhBp!.edgeColor;
        const hhStroke = isDeck ? "rgba(123,220,197,0.46)" : hhBp!.shellStroke;
        const scr = isDeck
          ? { x: -78, y: -45, w: 156, h: 90, rx: 4 }
          : hhBp!.screen;
        const bodyGradId = `pt-3d-hh-body-${gyroModelTag}`;
        const gripGradId = `pt-3d-hh-grip-${gyroModelTag}`;
        return (
          <div
            className="pt-gt-3d-body handheld"
            style={{
              transform: `rotateX(${rx.toFixed(1)}deg) rotateY(${ry.toFixed(1)}deg) rotateZ(${rz.toFixed(1)}deg)`,
            }}
          >
            {/* Distinct Rear Shell Plate (Intake Grille + Rear Paddles, visible when flipped) */}
            <svg
              viewBox="-180 -74 360 154"
              className="pt-gt-3d-layer"
              style={{ transform: "translateZ(-6.8px)" }}
              aria-hidden="true"
            >
              <path d={hhShell} fill="#090d14" stroke="rgba(98,217,245,0.44)" strokeWidth="3.0" />
              <rect x="-36" y="-14" width="72" height="22" rx="4" fill="#05080d" stroke="rgba(255,255,255,0.16)" strokeWidth="1.4" />
              {[-24, -14, -4, 6, 16, 26].map((vx) => (
                <line key={vx} x1={vx} y1="-9" x2={vx} y2="3" stroke="rgba(98,217,245,0.34)" strokeWidth="1.8" strokeLinecap="round" />
              ))}
              <rect x="-132" y="-6" width="18" height="24" rx="4" fill="rgba(123,220,197,0.14)" stroke="rgba(123,220,197,0.42)" strokeWidth="1.4" />
              <rect x="114" y="-6" width="18" height="24" rx="4" fill="rgba(123,220,197,0.14)" stroke="rgba(123,220,197,0.42)" strokeWidth="1.4" />
            </svg>

            {/* Extruded 3D Sidewall Depth Slices */}
            {depthSlices.map((z) => (
              <svg
                key={z}
                viewBox="-180 -74 360 154"
                className="pt-gt-3d-layer"
                style={{ transform: `translateZ(${z}px)` }}
                aria-hidden="true"
              >
                <path d={hhShell} fill={hhEdge} stroke="rgba(123,220,197,0.22)" strokeWidth="2.6" />
              </svg>
            ))}

            {/* Model-Specific Sculpted Front Face with Screen, Top Triggers & Forward Heading Vector */}
            <svg
              viewBox="-180 -74 360 154"
              className="pt-gt-3d-layer front"
              style={{ transform: "translateZ(6.8px)" }}
              aria-hidden="true"
            >
              <defs>
                <linearGradient id={bodyGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={isDeck ? "#2c3848" : hhBp!.bodyStops[0]} />
                  <stop offset="52%" stopColor={isDeck ? "#1a232f" : hhBp!.bodyStops[1]} />
                  <stop offset="100%" stopColor={isDeck ? "#0e141d" : hhBp!.bodyStops[2]} />
                </linearGradient>
                {hhBp?.gripOverlay && (
                  <linearGradient id={gripGradId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={hhBp.gripOverlay.stops[0]} />
                    <stop offset="55%" stopColor={hhBp.gripOverlay.stops[1]} />
                    <stop offset="100%" stopColor={hhBp.gripOverlay.stops[2]} />
                  </linearGradient>
                )}
              </defs>

              {/* Top Forward/Up Heading Chevron + Shoulder Bumpers & Triggers (breaks top/bottom symmetry unmistakably) */}
              <polygon points="0,-72 -7,-63 7,-63" fill="#7bdcc5" opacity="0.92" />
              {isDeck ? (
                <>
                  <path d={DECK_FRONT_CAD.l1} fill="#182332" stroke="#7bdcc5" strokeWidth="2.2" />
                  <path d={DECK_FRONT_CAD.r1} fill="#182332" stroke="#7bdcc5" strokeWidth="2.2" />
                </>
              ) : (
                <>
                  <path d={hhBp!.ltPath} fill="#131c28" stroke="#62d9f5" strokeWidth="2.0" />
                  <path d={hhBp!.rtPath} fill="#131c28" stroke="#62d9f5" strokeWidth="2.0" />
                  <path d={hhBp!.lbPath} fill="#1b2636" stroke="#7bdcc5" strokeWidth="2.0" />
                  <path d={hhBp!.rbPath} fill="#1b2636" stroke="#7bdcc5" strokeWidth="2.0" />
                </>
              )}

              {/* Sculpted Model Shell + Optional Two-Tone Grip Overlay / Dark Display Island / Rail Seams */}
              <path d={hhShell} fill={`url(#${bodyGradId})`} stroke={hhStroke} strokeWidth="2.8" />
              {hhBp?.gripOverlay && (
                <>
                  <path d={hhBp.gripOverlay.leftPath} fill={`url(#${gripGradId})`} opacity={hhBp.gripOverlay.opacity} />
                  <path d={hhBp.gripOverlay.rightPath} fill={`url(#${gripGradId})`} opacity={hhBp.gripOverlay.opacity} />
                </>
              )}
              {hhBp?.centerGlassIsland && (
                <rect
                  x={hhBp.centerGlassIsland.x}
                  y={hhBp.centerGlassIsland.y}
                  width={hhBp.centerGlassIsland.w}
                  height={hhBp.centerGlassIsland.h}
                  rx={hhBp.centerGlassIsland.rx}
                  fill="#0d131c"
                />
              )}
              {hhBp?.id === "legion_go" && (
                <>
                  <line x1="-92" y1="-56" x2="-92" y2="58" stroke="#06090e" strokeWidth="3.2" />
                  <line x1="92" y1="-56" x2="92" y2="58" stroke="#06090e" strokeWidth="3.2" />
                </>
              )}

              {/* Illuminated Widescreen Display with Top Status Bar & Upright Attitude Horizon */}
              <rect
                x={scr.x}
                y={scr.y}
                width={scr.w}
                height={scr.h}
                rx={scr.rx}
                fill="#0b1522"
                stroke="#62d9f5"
                strokeOpacity="0.62"
                strokeWidth="2.2"
              />
              <rect
                x={scr.x + 3}
                y={scr.y + 3}
                width={scr.w - 6}
                height="6.5"
                rx="2"
                fill="rgba(98, 217, 245, 0.28)"
              />
              <line x1={scr.x + 22} y1={scr.y + scr.h * 0.54} x2={scr.x + scr.w - 22} y2={scr.y + scr.h * 0.54} stroke="rgba(123,220,197,0.45)" strokeWidth="1.8" strokeDasharray="5 4" />
              <polygon
                points={`0,${(scr.y + scr.h * 0.34).toFixed(1)} -9,${(scr.y + scr.h * 0.50).toFixed(1)} 9,${(scr.y + scr.h * 0.50).toFixed(1)}`}
                fill="rgba(123,220,197,0.85)"
              />

              {/* Model-Accurate Thumbsticks, Cross/Dish D-Pad, Diamond ABXY & Trackpads */}
              {isDeck ? (
                <>
                  {/* Steam Deck: outer D-pad + ABXY, upper symmetric sticks, dual square trackpads below */}
                  <path d="M -135,-49 h 7 v 7 h 7 v 7 h -7 v 7 h -7 v -7 h -7 v -7 h 7 z" fill="#172230" stroke="rgba(255,255,255,0.45)" strokeWidth="1.5" />
                  <circle cx="-103" cy="-34" r="10.5" fill="#101823" stroke="#7bdcc5" strokeWidth="2.8" />
                  <circle cx="103" cy="-34" r="10.5" fill="#101823" stroke="#7bdcc5" strokeWidth="2.8" />
                  <circle cx="132" cy="-47" r="4.2" fill="#facc15" />
                  <circle cx="140" cy="-39" r="4.2" fill="#f87171" />
                  <circle cx="132" cy="-31" r="4.2" fill="#4ade80" />
                  <circle cx="124" cy="-39" r="4.2" fill="#38bdf8" />
                  <rect x="-121" y="-16" width="30" height="30" rx="4.5" fill="#0d141e" stroke="rgba(255,255,255,0.42)" strokeWidth="2.0" />
                  <rect x="91" y="-16" width="30" height="30" rx="4.5" fill="#0d141e" stroke="rgba(255,255,255,0.42)" strokeWidth="2.0" />
                </>
              ) : (
                <>
                  {/* Left & Right Sticks at exact model coordinates with OEM ring colors */}
                  <circle cx={hhBp!.lsPos[0]} cy={hhBp!.lsPos[1]} r="11.2" fill="#0e1520" stroke={hhBp!.leftStickRing} strokeWidth="3.0" />
                  <circle cx={hhBp!.rsPos[0]} cy={hhBp!.rsPos[1]} r="11.2" fill="#0e1520" stroke={hhBp!.rightStickRing} strokeWidth="3.0" />
                  {/* D-Pad (Dish8 vs Cross) */}
                  {hhBp!.dpadStyle === "dish8" ? (
                    <circle cx={hhBp!.dpadPos[0]} cy={hhBp!.dpadPos[1]} r="11.0" fill="#141d2a" stroke="rgba(203,213,225,0.52)" strokeWidth="2.0" />
                  ) : (
                    <path
                      d={`M ${hhBp!.dpadPos[0] - 3.5},${hhBp!.dpadPos[1] - 10.5} h 7 v 7 h 7 v 7 h -7 v 7 h -7 v -7 h -7 v -7 h 7 z`}
                      fill="#141d2a"
                      stroke="rgba(203,213,225,0.52)"
                      strokeWidth="1.6"
                    />
                  )}
                  {/* 4-Color Diamond ABXY */}
                  <circle cx={hhBp!.abxyCenter[0]} cy={hhBp!.abxyCenter[1] - 8.2} r="4.2" fill="#facc15" />
                  <circle cx={hhBp!.abxyCenter[0] + 8.2} cy={hhBp!.abxyCenter[1]} r="4.2" fill="#f87171" />
                  <circle cx={hhBp!.abxyCenter[0]} cy={hhBp!.abxyCenter[1] + 8.2} r="4.2" fill="#4ade80" />
                  <circle cx={hhBp!.abxyCenter[0] - 8.2} cy={hhBp!.abxyCenter[1]} r="4.2" fill="#38bdf8" />
                  {/* Optional Xbox Nexus Guide Orb */}
                  {hhBp!.homeBtn.xboxCrest && (
                    <circle cx={hhBp!.homeBtn.cx} cy={hhBp!.homeBtn.cy} r="5.0" fill={hhBp!.lightShell ? "#ffffff" : "#182230"} stroke="#4ade80" strokeWidth="2.0" />
                  )}
                  {/* Capability / Model Trackpads */}
                  {(dualTrackpads || hhBp!.id === "zotac_zone") && hhBp!.leftPadRect && (
                    <rect
                      x={hhBp!.leftPadRect.x}
                      y={hhBp!.leftPadRect.y}
                      width={hhBp!.leftPadRect.w}
                      height={hhBp!.leftPadRect.h}
                      rx={hhBp!.leftPadRect.rx}
                      fill="#0c131d"
                      stroke="rgba(234,179,84,0.65)"
                      strokeWidth="2.0"
                    />
                  )}
                  {(hasTouchpad || dualTrackpads || hhBp!.rightPadRect != null) && (hhBp!.rightPadRect) && (
                    <rect
                      x={hhBp!.rightPadRect.x}
                      y={hhBp!.rightPadRect.y}
                      width={hhBp!.rightPadRect.w}
                      height={hhBp!.rightPadRect.h}
                      rx={hhBp!.rightPadRect.rx}
                      fill="#0c131d"
                      stroke="rgba(196,181,253,0.62)"
                      strokeWidth="2.0"
                    />
                  )}
                </>
              )}
            </svg>
          </div>
        );
      })() : (
        <div
          className="pt-gt-3d-body pad"
          style={{
            transform: `rotateX(${rx.toFixed(1)}deg) rotateY(${ry.toFixed(1)}deg) rotateZ(${rz.toFixed(1)}deg)`,
          }}
        >
          {depthSlices.map((z, idx) => (
            <svg
              key={z}
              viewBox="0 0 360 220"
              className="pt-gt-3d-layer"
              style={{ transform: `translateZ(${z}px)` }}
              aria-hidden="true"
            >
              <path
                d={silhouette}
                fill={idx === 0 ? "#0a0f17" : "#16202e"}
                stroke={idx === 0 ? "rgba(98,217,245,0.48)" : "rgba(123,220,197,0.34)"}
                strokeWidth="3.5"
              />
            </svg>
          ))}
          <svg
            viewBox="0 0 360 220"
            className="pt-gt-3d-layer front"
            style={{ transform: "translateZ(6.5px)" }}
            aria-hidden="true"
          >
            {/* Top Forward Heading Chevron */}
            <polygon points="180,8 172,19 188,19" fill="#7bdcc5" opacity="0.92" />
            {isPs ? (
              <>
                <defs>
                  <clipPath id="pt-3d-ds-clip">
                    <path d={DUALSENSE_FRONT_ART.shell} />
                  </clipPath>
                </defs>
                <path d={DUALSENSE_FRONT_ART.l1} fill="#16202e" stroke="rgba(123,220,197,0.55)" strokeWidth="2.5" />
                <path d={DUALSENSE_FRONT_ART.r1} fill="#16202e" stroke="rgba(123,220,197,0.55)" strokeWidth="2.5" />
                <path
                  d={DUALSENSE_FRONT_ART.shell}
                  fill={isDualSense ? "#cad6e3" : "#243142"}
                  stroke={isDualSense ? "#eef6ff" : "#7bdcc5"}
                  strokeWidth="3.5"
                />
                <g clipPath="url(#pt-3d-ds-clip)">
                  <path d={DUALSENSE_FRONT_ART.blackChin} fill="#0e141e" />
                </g>
                <path d={DUALSENSE_FRONT_ART.touchpad} fill={isDualSense ? "#dde7f2" : "#182330"} stroke="rgba(255,255,255,0.5)" strokeWidth="2.5" />
                {lightbarColor !== "#000000" && (
                  <>
                    <path d={DUALSENSE_FRONT_ART.lightbarLeft} fill="none" stroke={lightbarColor || "#62d9f5"} strokeWidth="6" strokeLinecap="round" />
                    <path d={DUALSENSE_FRONT_ART.lightbarRight} fill="none" stroke={lightbarColor || "#62d9f5"} strokeWidth="6" strokeLinecap="round" />
                  </>
                )}
                <circle cx="134" cy="115" r="17" fill="#121a26" stroke="#7bdcc5" strokeWidth="4" />
                <circle cx="226" cy="115" r="17" fill="#121a26" stroke="#7bdcc5" strokeWidth="4" />
                <circle cx="78" cy="72" r="14" fill="rgba(18,28,42,0.45)" stroke="rgba(255,255,255,0.45)" strokeWidth="2.5" />
                <circle cx="282" cy="57" r="6" fill="#172230" />
                <circle cx="297" cy="72" r="6" fill="#172230" />
                <circle cx="282" cy="87" r="6" fill="#172230" />
                <circle cx="267" cy="72" r="6" fill="#172230" />
              </>
            ) : isSwitch ? (
              <>
                <path d={SWITCH_PRO_FRONT_ART.l} fill="#182332" stroke="rgba(123,220,197,0.55)" strokeWidth="2.5" />
                <path d={SWITCH_PRO_FRONT_ART.r} fill="#182332" stroke="rgba(123,220,197,0.55)" strokeWidth="2.5" />
                <path d={SWITCH_PRO_FRONT_ART.shell} fill="#2d3746" stroke="#7bdcc5" strokeWidth="3.5" />
                <path d={SWITCH_PRO_FRONT_ART.leftGripWing} fill="#151c26" />
                <path d={SWITCH_PRO_FRONT_ART.rightGripWing} fill="#151c26" />
                <circle cx="204" cy="78" r="8" fill="#101824" stroke="#56cdfc" strokeWidth="3" />
                <circle cx="88" cy="74" r="17" fill="#121a26" stroke="#7bdcc5" strokeWidth="4" />
                <circle cx="228" cy="118" r="17" fill="#121a26" stroke="#7bdcc5" strokeWidth="4" />
                <rect x="120" y="106" width="24" height="24" rx="5" fill="#121a26" stroke="rgba(255,255,255,0.4)" strokeWidth="2.5" />
                <circle cx="272" cy="57" r="7" fill="#192330" stroke="rgba(255,255,255,0.5)" strokeWidth="2" />
                <circle cx="289" cy="74" r="7" fill="#192330" stroke="rgba(255,255,255,0.5)" strokeWidth="2" />
                <circle cx="272" cy="91" r="7" fill="#192330" stroke="rgba(255,255,255,0.5)" strokeWidth="2" />
                <circle cx="255" cy="74" r="7" fill="#192330" stroke="rgba(255,255,255,0.5)" strokeWidth="2" />
              </>
            ) : isSteamController ? (
              <>
                <path d={scShell} fill="#222d3d" stroke="#7bdcc5" strokeWidth="3.5" />
                <circle cx="96" cy="82" r="28" fill="#101722" stroke="rgba(123,220,197,0.65)" strokeWidth="3" />
                <circle cx="264" cy="82" r="28" fill="#101722" stroke="rgba(123,220,197,0.65)" strokeWidth="3" />
                <circle cx="136" cy="120" r="14" fill="#121a26" stroke="#62d9f5" strokeWidth="3.5" />
                <circle cx="180" cy="64" r="9" fill="rgba(98,217,245,0.22)" stroke="#62d9f5" strokeWidth="2.5" />
                <circle cx="224" cy="111" r="5" fill="#facc15" />
                <circle cx="233" cy="120" r="5" fill="#f87171" />
                <circle cx="224" cy="129" r="5" fill="#4ade80" />
                <circle cx="215" cy="120" r="5" fill="#38bdf8" />
              </>
            ) : isJoyConL ? (
              <>
                <rect x="216" y="32" width="9" height="166" rx="3" fill="#121822" stroke="rgba(255,255,255,0.28)" strokeWidth="2" />
                <path d={jcLShell} fill="#00a6da" stroke="#8be7ff" strokeWidth="3.5" />
                <circle cx="176" cy="76" r="17" fill="#121a26" stroke="#c8f6ff" strokeWidth="3.5" />
                <circle cx="176" cy="119" r="7" fill="#141c26" />
                <circle cx="176" cy="153" r="7" fill="#141c26" />
                <circle cx="159" cy="136" r="7" fill="#141c26" />
                <circle cx="193" cy="136" r="7" fill="#141c26" />
                <rect x="190" y="170" width="13" height="13" rx="2.5" fill="#141c26" />
              </>
            ) : isJoyConR ? (
              <>
                <rect x="135" y="32" width="9" height="166" rx="3" fill="#121822" stroke="rgba(255,255,255,0.28)" strokeWidth="2" />
                <path d={jcRShell} fill="#eb433b" stroke="#ffb3ae" strokeWidth="3.5" />
                <circle cx="184" cy="59" r="7" fill="#141c26" />
                <circle cx="201" cy="76" r="7" fill="#141c26" />
                <circle cx="184" cy="93" r="7" fill="#141c26" />
                <circle cx="167" cy="76" r="7" fill="#141c26" />
                <circle cx="184" cy="134" r="17" fill="#121a26" stroke="#ffd4d1" strokeWidth="3.5" />
                <circle cx="164" cy="176" r="8" fill="#141c26" stroke="#7bdcc5" strokeWidth="2.5" />
              </>
            ) : isJoyConPair ? (
              <>
                <rect x="128" y="42" width="104" height="146" rx="12" fill="#1d2532" stroke="rgba(255,255,255,0.25)" strokeWidth="2.5" />
                <path d="M 90 27 L 126 27 L 126 203 L 90 203 C 64 203 52 186 52 162 L 52 68 C 52 44 64 27 90 27 Z" fill="#00a6da" stroke="#8be7ff" strokeWidth="3.2" />
                <path d="M 270 27 L 234 27 L 234 203 L 270 203 C 296 203 308 186 308 162 L 308 68 C 308 44 296 27 270 27 Z" fill="#eb433b" stroke="#ffb3ae" strokeWidth="3.2" />
                <circle cx="90" cy="78" r="15" fill="#121a26" stroke="#c8f6ff" strokeWidth="3.2" />
                <circle cx="270" cy="132" r="15" fill="#121a26" stroke="#ffd4d1" strokeWidth="3.2" />
                <circle cx="90" cy="135" r="12" fill="rgba(16,24,36,0.55)" />
                <circle cx="270" cy="77" r="12" fill="rgba(16,24,36,0.55)" />
              </>
            ) : (
              <>
                <path d={GAMEPAD_FRONT_ART.l1} fill="#182332" stroke="rgba(98,217,245,0.55)" strokeWidth="2.5" />
                <path d={GAMEPAD_FRONT_ART.r1} fill="#182332" stroke="rgba(98,217,245,0.55)" strokeWidth="2.5" />
                <path d={GAMEPAD_FRONT_ART.shell} fill="#233042" stroke="#7bdcc5" strokeWidth="3.5" />
                <circle cx="180" cy="56" r="11" fill="rgba(98,217,245,0.22)" stroke="#62d9f5" strokeWidth="3" />
                <circle cx="88" cy="76" r="17" fill="#121a26" stroke="#7bdcc5" strokeWidth="4" />
                <circle cx="228" cy="118" r="17" fill="#121a26" stroke="#7bdcc5" strokeWidth="4" />
                <rect x="120" y="106" width="24" height="24" rx="5" fill="#121a26" stroke="rgba(255,255,255,0.4)" strokeWidth="2.5" />
                <circle cx="272" cy="60" r="6" fill="#62d9f5" />
                <circle cx="288" cy="76" r="6" fill="#ff7a7a" />
                <circle cx="272" cy="92" r="6" fill="#7bdcc5" />
                <circle cx="256" cy="76" r="6" fill="#e6d58a" />
              </>
            )}
          </svg>
        </div>
      )}
    </div>
  );
}

function PollingTelemetryPanel({
  device,
  frame,
  history,
  peakHz,
}: {
  device: GamepadDeviceInfo;
  frame: GamepadLiveFrame | null;
  history: number[];
  peakHz: number;
}) {
  const curHz = frame?.polling.hz ?? 0;
  const maxScale = Math.max(125, peakHz * 1.15, ...history);
  const w = 280;
  const h = 76;
  const padX = 6;
  const padY = 8;
  const usableW = w - padX * 2;
  const usableH = h - padY * 2;
  const pts = history.length > 1
    ? history.map((v, i) => {
        const x = padX + (i / (history.length - 1)) * usableW;
        const y = padY + usableH - Math.min(1, Math.max(0, v / maxScale)) * usableH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
    : [];
  const areaPath = pts.length > 1
    ? `M ${padX},${(padY + usableH).toFixed(1)} L ${pts.join(" L ")} L ${(padX + usableW).toFixed(1)},${(padY + usableH).toFixed(1)} Z`
    : "";
  const ref125Y = (padY + usableH - Math.min(1, 125 / maxScale) * usableH).toFixed(1);
  const powerLabel = typeof device.battery_pct === "number"
    ? `${device.battery_pct}%${device.battery_status === "Charging" ? ` · ${t("gamepad.batteryCharging")}` : ""}`
    : device.transport === "usb"
      ? t("gamepad.usbPower")
      : "-";

  return (
    <div className="pt-gt-3d-wrap" data-telemetry-kind={device.kind}>
      <div className="pt-gt-poll-scope">
        <div className="pt-gt-poll-scope-head">
          <strong className={curHz > 0 ? "mint" : ""}>
            {curHz > 0 ? `${curHz.toFixed(1)} Hz` : "-"}
          </strong>
          <span>
            {t("gamepad.peakHz")} {peakHz > 0 ? `${peakHz.toFixed(0)} Hz` : "-"}
          </span>
        </div>
        <svg viewBox={`0 0 ${w} ${h}`} className="pt-gt-poll-svg" role="img" aria-label={t("gamepad.pollingRate")}>
          <defs>
            <linearGradient id="pt-gt-poll-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#7bdcc5" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#62d9f5" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <line x1={padX} y1={ref125Y} x2={w - padX} y2={ref125Y} stroke="rgba(123,220,197,0.22)" strokeDasharray="3 3" strokeWidth="0.9" />
          <text x={w - padX - 2} y={Math.max(10, Number(ref125Y) - 2.5)} textAnchor="end" className="pt-gt-poll-ref">125 Hz</text>
          {areaPath && <path d={areaPath} fill="url(#pt-gt-poll-fill)" />}
          {pts.length > 1 && (
            <polyline points={pts.join(" ")} fill="none" stroke="#7bdcc5" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" />
          )}
        </svg>
      </div>
      <div className="pt-gt-poll-strip">
        <div className="pt-gt-stat-cell"><span>{t("gamepad.pollingRate")}</span><strong>{frame && frame.polling.hz > 0 ? `${frame.polling.hz.toFixed(1)} Hz` : "-"}</strong></div>
        <div className="pt-gt-stat-cell"><span>{t("gamepad.interval")}</span><strong>{frame && frame.polling.interval_ms > 0 ? `${frame.polling.interval_ms.toFixed(2)} ms` : "-"}</strong></div>
        <div className="pt-gt-stat-cell"><span>{t("gamepad.jitter")}</span><strong>{frame && frame.polling.packets > 2 ? `${frame.polling.jitter_ms.toFixed(2)} ms` : "-"}</strong></div>
      </div>
      <div className="pt-gt-poll-strip">
        <div className="pt-gt-stat-cell"><span>{t("gamepad.samples")}</span><strong>{frame ? String(frame.polling.packets) : "0"}</strong></div>
        <div className="pt-gt-stat-cell"><span>{t("gamepad.motorArch")}</span><strong>{motorArchSummaryLabel(device)}</strong></div>
        <div className="pt-gt-stat-cell"><span>{t(`gamepad.transport.${device.transport}` as Parameters<typeof t>[0])}</span><strong>{powerLabel}</strong></div>
      </div>
    </div>
  );
}

export function GamepadTesterPage({ visible }: { visible: boolean }) {
  const locale = useLocale();
  const dev = useDevDevicePreview();
  const locked = useGamepadLock();
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  const devicesQuery = useQuery("gamepad:devices", listGamepads, visible, 0, true);
  const rawDevices = useMemo(
    () => (Array.isArray(devicesQuery.data?.devices) ? devicesQuery.data.devices : []),
    [devicesQuery.data],
  );
  const devices = useMemo(
    () => applyDevGamepadListPreview(dev.preset, rawDevices),
    [dev.preset, rawDevices],
  );
  const selectedId = useSelectedGamepadId();
  const activeDevice = useMemo(
    () => devices.find((d) => d.id === selectedId) ?? devices[0] ?? null,
    [devices, selectedId],
  );
  const activeDeviceId = activeDevice?.id ?? null;
  const loading = devicesQuery.loading;
  const [sessionError, setSessionError] = useState<string | null>(null);
  const error = sessionError ?? devicesQuery.error;
  const [deadzone, setDeadzone] = useState<number>(0.1);
  const [frame, setFrame] = useState<GamepadLiveFrame | null>(null);
  const [metrics, setMetrics] = useState<TesterSessionMetrics>(() => createSessionMetrics());
  const [rumbleBusy, setRumbleBusy] = useState<string | null>(null);
  const [rumbleError, setRumbleError] = useState<string | null>(null);
  const [yawDeg, setYawDeg] = useState(0);
  const [gyroZero, setGyroZero] = useState<{ pitch: number; roll: number }>({ pitch: 0, roll: 0 });
  const [adaptiveMode, setAdaptiveMode] = useState<AdaptiveTriggerMode>("off");
  const [lightbarColor, setLightbarColor] = useState<string>("#38bdf8");
  const [playerLedMask, setPlayerLedMask] = useState<number>(0x04);
  const [muteLedMode, setMuteLedMode] = useState<MuteLedMode>("off");
  const [guideLedPct, setGuideLedPct] = useState<number>(20);
  const [pollHistory, setPollHistory] = useState<number[]>([]);
  const [peakHz, setPeakHz] = useState<number>(0);
  const [featureError, setFeatureError] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const trapRef = useRef<HTMLDivElement>(null);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = activeDeviceId;
  const lastImuMsRef = useRef<number | null>(null);

  useEffect(() => {
    if (!visible || !activeDeviceId) {
      setGamepadLock(false);
      gamepadSession.setDesired({ enabled: false, deviceId: null });
      return;
    }
    let cancelled = false;
    setMetrics(createSessionMetrics());
    setFrame(null);
    setYawDeg(0);
    setGyroZero({ pitch: 0, roll: 0 });
    setAdaptiveMode("off");
    setLightbarColor("#38bdf8");
    setPlayerLedMask(0x04);
    setMuteLedMode("off");
    setFeatureError(null);
    setSessionError(null);
    lastImuMsRef.current = null;
    gamepadSession.setDesired({ enabled: true, deviceId: activeDeviceId }, (msg) => {
      if (!cancelled) setSessionError(msg);
    });
    return () => {
      cancelled = true;
      setGamepadLock(false);
      gamepadSession.setDesired({ enabled: false, deviceId: null });
    };
  }, [visible, activeDeviceId]);

  const activeDeviceRef = useRef<GamepadDeviceInfo | null>(null);

  useEffect(() => {
    if (!visible) return;
    return subscribeGamepadFrames(( rawIncoming ) => {
      if (selectedIdRef.current && rawIncoming.device_id !== selectedIdRef.current) return;
      const incoming = normalizeFrameForDevice(rawIncoming, activeDeviceRef.current);
      setFrame(incoming);
      setMetrics((prev) => applyFrameToMetrics(prev, incoming, lockedRef.current, performance.now()).metrics);
      if (incoming.polling.hz > 0) {
        setPeakHz((prev) => Math.max(prev, incoming.polling.hz));
        setPollHistory((prev) => {
          const next = prev.length >= 48 ? prev.slice(prev.length - 47) : prev.slice();
          next.push(incoming.polling.hz);
          return next;
        });
      }
      if (incoming.imu.available) {
        const now = performance.now();
        const dt = lastImuMsRef.current == null ? 0.016 : Math.min(0.1, Math.max(0.001, (now - lastImuMsRef.current) / 1000));
        lastImuMsRef.current = now;
        const gz = incoming.imu.gyro.z;
        setYawDeg((prev) => {
          const next = (prev + gz * dt * 0.85) * Math.pow(0.86, dt * 10);
          return Math.max(-70, Math.min(70, Math.abs(next) < 0.05 ? 0 : next));
        });
      }
    });
  }, [visible]);

  // L1 + R1 + Right Stick vertical smooth page scroll (same zero-idle-wakeup damping physics as QAM)
  useEffect(() => {
    if (!visible || !locked) return;
    let rsY = 0;
    let vel = 0;
    let pos = 0;
    let scroller: HTMLElement | null = null;
    let rafId: number | null = null;
    let lastTs = 0;

    const stop = () => {
      if (rafId != null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      rsY = 0;
      vel = 0;
      scroller = null;
      lastTs = 0;
    };

    const tick = (ts: number) => {
      if (!lockedRef.current) {
        stop();
        return;
      }
      const dt = lastTs > 0 ? Math.min(0.05, (ts - lastTs) / 1000) : 1 / 60;
      lastTs = ts;
      const mag = Math.abs(rsY);
      const targetVel = mag > 0.12 ? Math.sign(rsY) * Math.pow((mag - 0.12) / 0.88, 1.35) * 650 : 0;
      vel += (targetVel - vel) * Math.min(1, 18 * dt);
      if (mag <= 0.12 && Math.abs(vel) < 6) {
        stop();
        return;
      }
      if (!scroller) {
        scroller = findScrollContainer(rootRef.current);
        pos = scroller?.scrollTop ?? 0;
      }
      if (scroller) {
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        pos = Math.max(0, Math.min(maxTop, pos + vel * dt));
        scroller.scrollTop = pos;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    const SCROLL_CHORD = HID_BTN.L1 | HID_BTN.R1;
    const unsub = subscribeGamepadFrames((incoming) => {
      if (selectedIdRef.current && incoming.device_id !== selectedIdRef.current) return;
      const chordHeld = lockedRef.current && (incoming.buttons & SCROLL_CHORD) === SCROLL_CHORD;
      rsY = chordHeld ? incoming.rs.y : 0;
      if (Math.abs(rsY) > 0.12 && rafId == null) {
        scroller = findScrollContainer(rootRef.current);
        pos = scroller?.scrollTop ?? 0;
        lastTs = 0;
        rafId = window.requestAnimationFrame(tick);
      }
    });

    return () => {
      unsub();
      stop();
    };
  }, [visible, locked, selectedId]);

  const comboHeld = locked && isUnlockComboHeld(frame?.buttons ?? 0);
  const [holdProgress, setHoldProgress] = useState(0);

  useEffect(() => {
    if (!comboHeld) {
      setHoldProgress(0);
      return;
    }
    const started = performance.now();
    const timer = window.setInterval(() => {
      const pct = Math.min(1, (performance.now() - started) / UNLOCK_HOLD_MS);
      setHoldProgress(pct);
      if (pct >= 1) {
        window.clearInterval(timer);
        setHoldProgress(0);
        setGamepadLock(false);
      }
    }, 40);
    return () => window.clearInterval(timer);
  }, [comboHeld]);

  useEffect(() => {
    if (!locked) return;
    const focusTrap = () => {
      try { trapRef.current?.focus({ preventScroll: true }); } catch { trapRef.current?.focus(); }
    };
    const raf = window.requestAnimationFrame(focusTrap);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setGamepadLock(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [locked]);


  activeDeviceRef.current = activeDevice;
  useEffect(() => {
    setMetrics(createSessionMetrics());
    setGuideLedPct(activeDevice?.guide_led_pct ?? 20);
    setPollHistory([]);
    setPeakHz(0);
  }, [activeDevice?.id, activeDevice?.kind, activeDevice?.handheld_model, activeDevice?.guide_led_pct]);
  const activeFace = useMemo(
    () => faceLabelsForKind(activeDevice?.kind ?? "steam_deck", activeDevice?.handheld_model),
    [activeDevice?.kind, activeDevice?.handheld_model],
  );
  const capabilityChips = useMemo(
    () => summarizeDeviceCapabilities(activeDevice),
    [activeDevice],
  );
  const lockHintText = useMemo(() => {
    if (activeDevice?.kind === "joycon_l") {
      return t("gamepad.lockedHintSingle").replace("{combo}", "L + SL + SR");
    }
    if (activeDevice?.kind === "joycon_r") {
      return t("gamepad.lockedHintSingle").replace("{combo}", "R + SL + SR");
    }
    return t("gamepad.lockedHint")
      .replace("{primary}", `${activeFace.view} + ${activeFace.menu}`)
      .replace("{alt}", `${activeFace.lb} + ${activeFace.rb} + ${activeFace.b}`)
      .replace(/L1\+R1\+RS/g, `${activeFace.lb}+${activeFace.rb}+${activeFace.rs}`);
  }, [activeDevice?.kind, activeFace, locale]);
  const buttonDescriptors = useMemo<ButtonDescriptor[]>(() => {
    const rawBase = buttonDescriptorsForDevice(activeDevice);
    const base = hasGuideButtonCapability(activeDevice)
      ? rawBase
      : rawBase.filter((d) => d.bit !== HID_BTN.STEAM);
    if (
      hasXboxAllyCcCapability(activeDevice) &&
      !base.some((d) => d.bit === HID_BTN.CC)
    ) {
      return [...base, { id: "CC", bit: HID_BTN.CC, label: "CC", group: "system" }];
    }
    return base;
  }, [activeDevice]);
  const testedCount = useMemo(
    () => countTestedButtons(metrics.testedButtons, buttonDescriptors),
    [metrics.testedButtons, buttonDescriptors],
  );

  const liveButtons = frame?.buttons ?? 0;
  const activeNames = useMemo(() => {
    const names = buttonDescriptors.filter((d) => (liveButtons & d.bit) !== 0).map((d) => d.label);
    if ((liveButtons & HID_BTN.CC) !== 0 && !names.includes("CC")) names.push("CC");
    return names;
  }, [buttonDescriptors, liveButtons]);
  const l2 = frame?.triggers.l2 ?? 0;
  const r2 = frame?.triggers.r2 ?? 0;
  const imuAvailable = Boolean(activeDevice?.capabilities.gyro || frame?.imu.available);
  const rawTilt = useMemo(
    () => imuTiltDeg(frame?.imu.accel ?? { x: 0, y: 0, z: 1 }),
    [frame?.imu.accel],
  );
  const relPitch = Math.max(-90, Math.min(90, rawTilt.pitch - gyroZero.pitch));
  const relRoll = Math.max(-90, Math.min(90, rawTilt.roll - gyroZero.roll));

  const leftMotorOn = rumbleBusy === "left" || rumbleBusy === "both" || rumbleBusy === "pulse";
  const rightMotorOn = rumbleBusy === "right" || rumbleBusy === "both" || rumbleBusy === "pulse";

  const zeroGyroNow = () => {
    setGyroZero({ pitch: rawTilt.pitch, roll: rawTilt.roll });
    setYawDeg(0);
  };

  const applyFeature = useCallback(async (feature: string, params: Record<string, unknown>) => {
    if (!activeDevice || lockedRef.current) return;
    setFeatureError(null);
    try {
      const res = await setGamepadFeature(activeDevice.id, feature, params);
      if (!res.ok && res.error) setFeatureError(res.error);
    } catch (err) {
      setFeatureError(err instanceof Error ? err.message : String(err));
    }
  }, [activeDevice]);

  const selectAdaptiveMode = (mode: AdaptiveTriggerMode) => {
    if (locked) return;
    setAdaptiveMode(mode);
    void applyFeature("adaptive_trigger", { side: "both", mode, strength: 0.88 });
  };

  const selectLightbar = (sw: (typeof LIGHTBAR_SWATCHES)[number]) => {
    if (locked) return;
    setLightbarColor(sw.hex);
    void applyFeature("lightbar", { r: sw.r, g: sw.g, b: sw.b });
  };

  const togglePlayerLed = (index: number) => {
    if (locked) return;
    const next = playerLedMask ^ (1 << index);
    setPlayerLedMask(next);
    void applyFeature("player_leds", { mask: next });
  };

  const selectMuteLed = (mode: MuteLedMode) => {
    if (locked) return;
    setMuteLedMode(mode);
    void applyFeature("mute_led", { mode });
  };

  const selectGuideLed = (pct: number) => {
    if (locked) return;
    setGuideLedPct(pct);
    void applyFeature("guide_led", { brightness: pct });
  };

  const resetMetrics = () => {
    setMetrics(createSessionMetrics());
    setGyroZero({ pitch: rawTilt.pitch, roll: rawTilt.roll });
    setYawDeg(0);
    setPollHistory([]);
    setPeakHz(0);
    setRumbleError(null);
    setFeatureError(null);
    const defaultGuide = activeDevice?.guide_led_pct ?? 20;
    setAdaptiveMode("off");
    setLightbarColor("#38bdf8");
    setPlayerLedMask(0x04);
    setMuteLedMode("off");
    setGuideLedPct(defaultGuide);
    if (activeDevice) {
      void setGamepadFeature(activeDevice.id, "restore", {})
        .then((res) => {
          if (!res.ok && res.error) setFeatureError(res.error);
        })
        .catch((err) => {
          setFeatureError(err instanceof Error ? err.message : String(err));
        });
    }
  };

  const runRumble = useCallback(async (tag: string, left: number, right: number, durationMs: number) => {
    if (!activeDevice || lockedRef.current) return;
    setRumbleBusy(tag);
    setRumbleError(null);
    try {
      const res = await triggerGamepadRumble(activeDevice.id, left, right, durationMs);
      if (!res.ok && res.error) setRumbleError(res.error);
    } catch (err) {
      setRumbleError(err instanceof Error ? err.message : String(err));
    } finally {
      window.setTimeout(() => setRumbleBusy((cur) => (cur === tag ? null : cur)), Math.min(durationMs, 420));
    }
  }, [activeDevice]);

  const swallowGamepad = (event: { preventDefault?: () => void; stopPropagation?: () => void }) => {
    event.preventDefault?.();
    event.stopPropagation?.();
  };

  return (
    <div ref={rootRef} className={`pt-gt-root${locked ? " is-locked" : ""}`}>
      <style>{`
        .pt-gt-root { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
        .pt-gt-dev-name { max-width: 210px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .pt-gt-toolbar {
          display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between;
          gap: 8px; padding: 6px 10px; border-radius: 10px;
          background: linear-gradient(180deg, rgba(255,255,255,0.044), rgba(255,255,255,0.022));
          border: 1px solid var(--pt-border);
        }
        .pt-gt-devices {
          display: flex; flex-wrap: nowrap; align-items: center; gap: 5px;
          flex: 1 1 auto; min-width: 0; overflow-x: auto; scrollbar-width: none;
        }
        .pt-gt-devices::-webkit-scrollbar { display: none; }
        .pt-gt-actions { display: flex; flex-wrap: nowrap; align-items: center; gap: 5px; flex: 0 0 auto; }
        .pt-fullpage .pt-page-frame button.pt-gt-pill.DialogButton,
        .pt-fullpage .pt-page-frame button.pt-gt-pill.DialogButton:enabled {
          box-sizing: border-box !important; width: auto !important; min-width: 0 !important;
          min-height: 24px !important; height: 24px !important; padding: 0 9px !important;
          font-size: 10px !important; line-height: 22px !important; font-weight: 700 !important;
          border-radius: 7px !important; margin: 0 !important;
          background: rgba(255,255,255,0.05) !important; color: #b9c6d6 !important;
          border: 1px solid rgba(255,255,255,0.11) !important;
          display: inline-flex !important; align-items: center !important; gap: 5px !important;
          white-space: nowrap !important;
        }
        .pt-fullpage .pt-page-frame button.pt-gt-pill.DialogButton.active {
          background: linear-gradient(90deg, rgba(123,220,197,0.2), rgba(98,217,245,0.12)) !important;
          color: #fff !important; border-color: rgba(123,220,197,0.6) !important;
        }
        .pt-fullpage .pt-page-frame button.pt-gt-pill.DialogButton.primary {
          background: linear-gradient(90deg, rgba(123,220,197,0.26), rgba(98,217,245,0.18)) !important;
          color: #fff !important; border-color: rgba(123,220,197,0.72) !important;
        }
        .pt-fullpage .pt-page-frame button.pt-gt-pill.DialogButton:is(:hover, .gpfocus, :focus-visible) {
          background: rgba(123,220,197,0.22) !important; color: #fff !important;
          border-color: rgba(123,220,197,0.92) !important;
          box-shadow: 0 0 0 1.5px rgba(123,220,197,0.48) !important;
        }
        .pt-gt-transport {
          display: inline-flex; align-items: center; justify-content: center;
          line-height: 1; padding: 3px 4px; border-radius: 4px;
          background: rgba(255,255,255,0.09); color: #c7d6e6;
        }
        .pt-gt-transport.bt { color: #62d9f5; background: rgba(98,217,245,0.14); }
        .pt-gt-transport.usb { color: #dce7f3; background: rgba(255,255,255,0.1); }

        /* Subtle Single-Line Scroll-Lock Strip (secondary to hardware stage) */
        .pt-gt-lock-banner {
          display: flex; align-items: center; justify-content: space-between;
          flex-wrap: nowrap; gap: 10px; padding: 4px 10px; min-height: 24px; border-radius: 7px;
          background: rgba(255,255,255,0.032);
          border: 1px solid rgba(123,220,197,0.22);
          outline: none;
        }
        .pt-gt-lock-info { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1 1 auto; }
        .pt-gt-lock-hint {
          font-size: 9.5px; color: #94a8bd; font-weight: 650;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .pt-gt-unlock-track {
          width: 84px; height: 4px; flex: 0 0 84px; border-radius: 99px;
          background: rgba(255,255,255,0.08); overflow: hidden;
        }
        .pt-gt-unlock-fill { height: 100%; background: linear-gradient(90deg, #7bdcc5, #e6d58a); transition: width 50ms linear; }

        /* 3-Row Balanced Industrial Workbench (4K single-screen, 854x534 crisp & compact) */
        .pt-gt-row { display: grid; grid-template-columns: minmax(0, 1.42fr) minmax(0, 1fr); gap: 7px; min-width: 0; }
        .pt-gt-row.even { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .pt-gt-row.single { grid-template-columns: minmax(0, 1fr); }

        .pt-gt-poll-scope {
          border-radius: 8px; padding: 6px 8px 4px;
          background: radial-gradient(circle at 50% 42%, rgba(123,220,197,0.09), rgba(6,9,14,0.54) 76%);
          border: 1px solid rgba(255,255,255,0.08);
          display: flex; flex-direction: column; gap: 2px;
        }
        .pt-gt-poll-scope-head {
          display: flex; align-items: baseline; justify-content: space-between; gap: 6px;
        }
        .pt-gt-poll-scope-head strong { font-size: 15px; font-weight: 850; color: var(--pt-text); letter-spacing: -0.02em; }
        .pt-gt-poll-scope-head strong.mint { color: #7bdcc5; }
        .pt-gt-poll-scope-head span { font-size: 9px; font-weight: 700; color: var(--pt-muted); }
        .pt-gt-poll-svg { width: 100%; height: 64px; display: block; }
        .pt-gt-poll-ref { font-size: 8px; font-weight: 700; fill: rgba(123,220,197,0.55); }

        .pt-gt-guide-card { display: flex; flex-direction: column; justify-content: space-between; gap: 8px; flex: 1 1 auto; }
        .pt-gt-guide-stage {
          display: flex; align-items: center; gap: 12px; padding: 8px 10px; border-radius: 8px;
          background: radial-gradient(circle at 22% 50%, rgba(123,220,197,0.12), rgba(6,9,14,0.52) 72%);
          border: 1px solid rgba(255,255,255,0.08);
        }
        .pt-gt-guide-orb { width: 48px; height: 48px; flex: 0 0 48px; display: block; }
        .pt-gt-guide-meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
        .pt-gt-guide-meta strong { font-size: 16px; font-weight: 850; color: #7bdcc5; line-height: 1.1; }
        .pt-gt-guide-meta span { font-size: 9.5px; color: var(--pt-muted); font-weight: 650; }
        .pt-gt-guide-matrix { display: flex; flex-direction: column; gap: 5px; }
        .pt-gt-guide-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5px; }
        .pt-gt-guide-row > * { min-width: 0; display: flex; }
        .pt-fullpage .pt-page-frame .pt-gt-guide-row button.pt-gt-pill.DialogButton {
          width: 100% !important; min-width: 0 !important; justify-content: center !important;
        }

        @container pt-scroll (max-width: 680px) {
          .pt-gt-row, .pt-gt-row.even { grid-template-columns: minmax(0, 1fr); }
        }
        .pt-gt-card {
          border-radius: 10px; padding: 8px 10px; min-width: 0; box-sizing: border-box;
          background: linear-gradient(180deg, rgba(255,255,255,0.045), rgba(255,255,255,0.02));
          border: 1px solid var(--pt-border); display: flex; flex-direction: column; gap: 6px;
        }
        .pt-gt-card.hero {
          background:
            radial-gradient(320px 150px at 50% 50%, rgba(98,217,245,0.07), transparent 72%),
            linear-gradient(180deg, rgba(255,255,255,0.05), rgba(255,255,255,0.02));
        }
        .pt-gt-card-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
        .pt-gt-card-title { font-size: 11px; font-weight: 800; color: #fff; display: inline-flex; align-items: center; gap: 6px; }
        .pt-gt-card-title svg { color: var(--pt-mint); }
        .pt-gt-card-sub { font-size: 9.5px; color: var(--pt-muted); font-weight: 650; }
        .pt-gt-head-tools { display: inline-flex; align-items: center; gap: 4px; }

        /* Sculpted Miniature-Hardware CAD Model */
        .pt-gt-cad-wrap { display: flex; align-items: center; justify-content: center; flex: 1 1 auto; }
        .pt-gt-cad-svg { width: 100%; max-width: 490px; max-height: 176px; display: block; }
        .pt-gt-cad-svg.ps5, .pt-gt-cad-svg.xbox, .pt-gt-cad-svg.switch, .pt-gt-cad-svg.ext { max-width: 340px; max-height: 184px; }
        .pt-v-btn path, .pt-v-btn rect, .pt-v-btn circle, .pt-v-btn polygon {
          fill: rgba(16, 23, 34, 0.9); stroke: rgba(255,255,255,0.28); stroke-width: 1.05;
          transition: fill 45ms, stroke 45ms;
        }
        .pt-v-btn.rear rect, .pt-v-btn.rear path { fill: rgba(11, 17, 26, 0.82); stroke: rgba(123,220,197,0.40); }
        .pt-v-btn.tested path, .pt-v-btn.tested rect, .pt-v-btn.tested circle, .pt-v-btn.tested polygon {
          fill: rgba(98, 217, 245, 0.24); stroke: #62d9f5; stroke-width: 1.35;
        }
        .pt-v-btn.active path, .pt-v-btn.active rect, .pt-v-btn.active circle, .pt-v-btn.active polygon {
          fill: #7bdcc5; stroke: #ffffff; stroke-width: 1.6;
        }
        .pt-gt-cad-svg.light-shell .pt-v-sys.on-grip { fill: #1e293b; font-weight: 850; }
        .pt-gt-cad-svg.light-shell .pt-v-btn.tested path,
        .pt-gt-cad-svg.light-shell .pt-v-btn.tested rect,
        .pt-gt-cad-svg.light-shell .pt-v-btn.tested circle,
        .pt-gt-cad-svg.light-shell .pt-v-btn.tested polygon {
          fill: #0d5462; stroke: #20e3c2; stroke-width: 1.75;
        }
        .pt-gt-cad-svg.light-shell .pt-v-btn.active path,
        .pt-gt-cad-svg.light-shell .pt-v-btn.active rect,
        .pt-gt-cad-svg.light-shell .pt-v-btn.active circle,
        .pt-gt-cad-svg.light-shell .pt-v-btn.active polygon {
          fill: #35ebc0; stroke: #07262e; stroke-width: 1.85;
        }
        .pt-v-txt { font-size: 8.2px; font-weight: 800; fill: #e1ebf5; pointer-events: none; }
        .pt-v-txt.sm { font-size: 6px; }
        .pt-v-sys { font-size: 5.4px; font-weight: 800; fill: #c6d6e8; pointer-events: none; }
        .pt-v-btn.active .pt-v-txt, .pt-v-btn.active .pt-v-sys { fill: #071216; }
        .pt-v-ext-lbl { font-size: 6.4px; font-weight: 800; fill: #9eb3c9; pointer-events: none; }
        .pt-v-ext-lbl.sm { font-size: 5.4px; }
        .pt-v-btn.active .pt-v-ext-lbl { fill: #7bdcc5; }
        .pt-v-btn .pt-ds-sym { fill: none; stroke: #dce7f3; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
        .pt-gt-cad-svg.ps5 .pt-v-btn.tested path,
        .pt-gt-cad-svg.ps5 .pt-v-btn.tested rect,
        .pt-gt-cad-svg.ps5 .pt-v-btn.tested circle {
          fill: #0d5462; stroke: #20e3c2; stroke-width: 1.8;
        }
        .pt-gt-cad-svg.ps5 .pt-v-btn.active path,
        .pt-gt-cad-svg.ps5 .pt-v-btn.active rect,
        .pt-gt-cad-svg.ps5 .pt-v-btn.active circle {
          fill: #35ebc0; stroke: #07262e; stroke-width: 1.9;
        }
        .pt-gt-cad-svg.ps5 .pt-v-btn.tested .pt-v-sys { fill: #e9fffb; }
        .pt-v-btn.tested .pt-ds-sym { fill: none; stroke: #e9fffb; stroke-width: 1.65; }
        .pt-v-btn.active .pt-ds-sym { fill: none; stroke: #061e24; stroke-width: 1.95; }
        .pt-gt-cad-svg.xbox .pt-v-btn { color: #b9cadb; }
        .pt-gt-cad-svg.xbox .pt-v-btn.tested { color: #8af5df; }
        .pt-gt-cad-svg.xbox .pt-v-btn.active { color: #06141a; }
        .pt-gt-cad-svg.xbox .pt-v-btn .pt-xb-no-tint { stroke: none !important; }
        .pt-gt-cad-svg.xbox .pt-v-btn .pt-xb-x-slash { fill: none !important; stroke: #090d13 !important; stroke-width: 2.45; }
        .pt-gt-cad-svg.xbox .pt-v-btn.xb-nexus.tested .pt-xb-orb { fill: #9ef2dd !important; stroke: #7bdcc5 !important; stroke-width: 1.7; }
        .pt-gt-cad-svg.xbox .pt-v-btn.xb-nexus.active .pt-xb-orb { fill: #4ef0c8 !important; stroke: #ffffff !important; stroke-width: 1.9; }
        .pt-gt-cad-svg.xbox .pt-v-btn .pt-xb-icon { fill: none !important; stroke: currentColor !important; }
        .pt-gt-cad-svg.xbox .pt-v-btn.xb-a circle { stroke: rgba(74,222,128,0.58); }
        .pt-gt-cad-svg.xbox .pt-v-btn.xb-a .xb-glyph { fill: #4ade80; }
        .pt-gt-cad-svg.xbox .pt-v-btn.xb-b circle { stroke: rgba(248,113,113,0.58); }
        .pt-gt-cad-svg.xbox .pt-v-btn.xb-b .xb-glyph { fill: #f87171; }
        .pt-gt-cad-svg.xbox .pt-v-btn.xb-x circle { stroke: rgba(56,189,248,0.58); }
        .pt-gt-cad-svg.xbox .pt-v-btn.xb-x .xb-glyph { fill: #38bdf8; }
        .pt-gt-cad-svg.xbox .pt-v-btn.xb-y circle { stroke: rgba(250,204,21,0.58); }
        .pt-gt-cad-svg.xbox .pt-v-btn.xb-y .xb-glyph { fill: #facc15; }
        .pt-gt-cad-svg.xbox .pt-v-btn.tested circle:not(.pt-xb-no-tint):not(.pt-xb-orb) { fill: rgba(18,74,84,0.88); stroke: #7bdcc5; }
        .pt-gt-cad-svg.xbox .pt-v-btn.active circle:not(.pt-xb-no-tint):not(.pt-xb-orb) { fill: #7bdcc5; stroke: #e9fffb; }
        .pt-gt-cad-svg.xbox .pt-v-btn.active .xb-glyph { fill: #06141a; }
        .pt-gt-cad-svg.switch .pt-v-btn, .pt-gt-cad-svg.ext .pt-v-btn { color: #b9cadb; }
        .pt-gt-cad-svg.switch .pt-v-btn.tested, .pt-gt-cad-svg.ext .pt-v-btn.tested { color: #8af5df; }
        .pt-gt-cad-svg.switch .pt-v-btn.active, .pt-gt-cad-svg.ext .pt-v-btn.active { color: #06141a; }
        .pt-gt-cad-svg.switch .pt-v-btn .pt-sw-no-tint { stroke: none !important; }
        .pt-gt-cad-svg.switch .pt-v-btn .pt-sw-icon, .pt-gt-cad-svg.ext .pt-v-btn .pt-sw-icon { fill: none !important; stroke: currentColor !important; }
        .pt-gt-cad-svg.switch .pt-v-btn.sw-home .pt-sw-home-ring { stroke-width: 1.8; }
        .pt-gt-cad-svg.joycon { max-width: 340px; max-height: 184px; }
        .pt-gt-cad-svg.joycon .pt-v-btn { color: #d6e4f2; }
        .pt-gt-cad-svg.joycon .pt-v-btn path:not(.pt-jc-arrow):not(.pt-sw-icon),
        .pt-gt-cad-svg.joycon .pt-v-btn rect,
        .pt-gt-cad-svg.joycon .pt-v-btn circle:not(.pt-sw-no-tint):not(.pt-sw-icon) {
          fill: #1a212b; stroke: rgba(255,255,255,0.34); stroke-width: 1.1;
        }
        .pt-gt-cad-svg.joycon .pt-v-btn .pt-jc-arrow { fill: #d6e4f2 !important; stroke: none !important; }
        .pt-gt-cad-svg.joycon .pt-v-btn .pt-sw-icon { fill: none !important; stroke: currentColor !important; }
        .pt-gt-cad-svg.joycon .pt-v-btn .pt-sw-no-tint { stroke: none !important; }
        .pt-gt-cad-svg.joycon .pt-v-btn.tested { color: #a7ffeb; }
        .pt-gt-cad-svg.joycon .pt-v-btn.tested path:not(.pt-jc-arrow):not(.pt-sw-icon),
        .pt-gt-cad-svg.joycon .pt-v-btn.tested rect,
        .pt-gt-cad-svg.joycon .pt-v-btn.tested circle:not(.pt-sw-no-tint):not(.pt-sw-icon) {
          fill: #0d3c47; stroke: #8af5df; stroke-width: 1.75;
        }
        .pt-gt-cad-svg.joycon .pt-v-btn.tested .pt-jc-arrow { fill: #a7ffeb !important; }
        .pt-gt-cad-svg.joycon .pt-v-btn.active { color: #07131a; }
        .pt-gt-cad-svg.joycon .pt-v-btn.active path:not(.pt-jc-arrow):not(.pt-sw-icon),
        .pt-gt-cad-svg.joycon .pt-v-btn.active rect,
        .pt-gt-cad-svg.joycon .pt-v-btn.active circle:not(.pt-sw-no-tint):not(.pt-sw-icon) {
          fill: #ffffff; stroke: #7bdcc5; stroke-width: 2;
        }
        .pt-gt-cad-svg.joycon .pt-v-btn.active .pt-jc-arrow { fill: #07131a !important; }
        .pt-gt-cad-svg.joycon .pt-v-btn.active .pt-v-txt { fill: #07131a; }
        .pt-v-hud-val { font-size: 13.5px; font-weight: 850; fill: #eef4fa; pointer-events: none; }
        .pt-v-hud-val.sm { font-size: 10.5px; }
        .pt-v-hud-val.active { fill: #7bdcc5; }
        .pt-v-hud-sub { font-size: 6.4px; font-weight: 700; fill: #7d92a8; pointer-events: none; }

        @keyframes pt-lra-ring {
          0% { opacity: 0.9; transform: scale(0.75); }
          100% { opacity: 0; transform: scale(1.42); }
        }
        .pt-v-lra-wave { fill: none; stroke: #e6d58a; stroke-width: 1.35; transform-box: fill-box; transform-origin: center; animation: pt-lra-ring 380ms ease-out infinite; }
        .pt-v-lra-wave.w2 { animation-delay: 140ms; stroke: #7bdcc5; }

        /* Pure Graphical STL Side-Profile Triggers (no redundant bars) */
        .pt-gt-trig-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; flex: 1 1 auto; }
        .pt-gt-trig-pair.single { grid-template-columns: minmax(0, 240px); justify-content: center; }
        .pt-gt-trig-unit {
          border-radius: 8px; padding: 6px 10px; background: rgba(6,9,14,0.48);
          border: 1px solid rgba(255,255,255,0.08);
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
        }
        .pt-gt-trig-unit.active { border-color: rgba(98,217,245,0.58); background: rgba(98,217,245,0.06); }
        .pt-gt-trig-svg { width: 82px; height: 88px; flex: 0 0 82px; display: block; }
        .pt-gt-trig-readout { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; min-width: 0; }
        .pt-gt-trig-name { font-size: 11px; font-weight: 850; color: var(--pt-muted); }
        .pt-gt-trig-readout strong { font-size: 17px; line-height: 1.05; font-weight: 850; color: #eef3f8; }
        .pt-gt-trig-readout strong.mint { color: var(--pt-cyan); }
        .pt-gt-trig-readout small { font-size: 8.5px; color: var(--pt-gold); font-weight: 750; }

        /* Gamepad-Focusable Teardown LRA Motor Cards */
        .pt-gt-lra-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; flex: 1 1 auto; }
        .pt-gt-lra-pair.single { grid-template-columns: minmax(0, 260px); justify-content: center; }
        .pt-fullpage .pt-page-frame button.pt-gt-lra-card.DialogButton,
        .pt-fullpage .pt-page-frame button.pt-gt-lra-card.DialogButton:enabled {
          box-sizing: border-box !important; width: 100% !important; min-width: 0 !important;
          min-height: 0 !important; height: 100% !important; padding: 6px 8px !important; margin: 0 !important;
          border-radius: 8px !important; text-align: left !important;
          background: rgba(6,9,14,0.48) !important; color: #eef3f8 !important;
          border: 1px solid rgba(255,255,255,0.1) !important;
          display: flex !important; flex-direction: column !important; align-items: stretch !important;
          justify-content: space-between !important; gap: 4px !important;
        }
        .pt-fullpage .pt-page-frame button.pt-gt-lra-card.DialogButton:is(:hover, .gpfocus, :focus-visible) {
          background: rgba(123,220,197,0.14) !important; color: #fff !important;
          border-color: rgba(123,220,197,0.92) !important;
          box-shadow: 0 0 0 1.5px rgba(123,220,197,0.48) !important;
        }
        .pt-fullpage .pt-page-frame button.pt-gt-lra-card.DialogButton.firing {
          background: rgba(123,220,197,0.16) !important;
          border-color: #7bdcc5 !important;
          box-shadow: 0 0 14px rgba(123,220,197,0.28) !important;
        }
        .pt-gt-lra-head { display: flex; justify-content: space-between; align-items: baseline; gap: 4px; width: 100%; }
        .pt-gt-lra-head span { font-size: 9.5px; font-weight: 800; color: #eef3f8; }
        .pt-gt-lra-head small { font-size: 8px; color: var(--pt-muted); font-weight: 700; }
        .pt-gt-lra-svg { width: 100%; max-height: 82px; margin: auto 0; display: block; }
        .pt-lra-waves { opacity: 0; transition: opacity 80ms; }
        @keyframes pt-lra-osc {
          0%, 100% { transform: translateX(0px); }
          25% { transform: translateX(-3.2px); }
          75% { transform: translateX(3.2px); }
        }
        @keyframes pt-lra-shake {
          0%, 100% { transform: translate(0, 0); }
          33% { transform: translate(-0.8px, 0.4px); }
          66% { transform: translate(0.8px, -0.4px); }
        }
        .pt-gt-lra-card.firing .pt-lra-waves { opacity: 1; }
        @keyframes pt-erm-spin {
          0%, 100% { transform: translateY(0px) scaleY(1); }
          50% { transform: translateY(-2.5px) scaleY(-1); }
        }
        .pt-gt-lra-card.firing .pt-lra-mass { animation: pt-lra-osc 70ms linear infinite; }
        .pt-gt-lra-card.firing .pt-lra-housing { animation: pt-lra-shake 65ms linear infinite; }
        .pt-gt-lra-card.firing .pt-erm-weight { transform-box: fill-box; transform-origin: 50% 100%; animation: pt-erm-spin 90ms linear infinite; }

        /* 3D Gyroscope Attitude Stage */
        .pt-gt-3d-wrap { display: flex; flex-direction: column; gap: 6px; flex: 1 1 auto; justify-content: space-between; }
        .pt-gt-3d-scene {
          position: relative; height: 108px; display: flex; align-items: center; justify-content: center;
          perspective: 360px; overflow: hidden; border-radius: 9px;
          background:
            radial-gradient(130px 70px at 50% 55%, rgba(98,217,245,0.12), transparent 72%),
            rgba(6,9,14,0.55);
          border: 1px solid rgba(255,255,255,0.07);
        }
        .pt-gt-3d-scene.dim { opacity: 0.45; }
        .pt-gt-3d-ring {
          position: absolute; width: 94px; height: 94px; border-radius: 50%;
          border: 1px dashed rgba(98,217,245,0.22); pointer-events: none;
        }
        .pt-gt-3d-shadow {
          position: absolute; bottom: 9px; width: 100px; height: 11px; border-radius: 50%;
          background: radial-gradient(ellipse at center, rgba(123,220,197,0.24), transparent 72%);
          filter: blur(2px); pointer-events: none;
        }
        .pt-gt-3d-body {
          position: relative; width: 172px; height: 74px;
          transform-style: preserve-3d; transition: transform 45ms linear;
        }
        .pt-gt-3d-body.handheld { width: 176px; height: 76px; }
        .pt-gt-3d-body.pad { width: 126px; height: 78px; }
        .pt-gt-3d-layer {
          position: absolute; inset: 0; width: 100%; height: 100%;
          display: block; pointer-events: none;
        }
        .pt-gt-3d-face { position: absolute; box-sizing: border-box; border: 1px solid rgba(123,220,197,0.65); border-radius: 8px; }
        .pt-gt-3d-face.front {
          inset: 0; transform: translateZ(8px);
          background: linear-gradient(135deg, rgba(26,38,52,0.95), rgba(11,17,26,0.96));
          box-shadow: inset 0 0 12px rgba(123,220,197,0.16);
        }
        .pt-gt-3d-face.back { inset: 0; transform: rotateY(180deg) translateZ(8px); background: rgba(10,15,22,0.92); border-color: rgba(98,217,245,0.45); }
        .pt-gt-3d-face.top {
          left: 4px; right: 4px; top: 18px; height: 16px; border-radius: 4px; transform: rotateX(90deg) translateZ(26px);
          background: linear-gradient(90deg, rgba(98,217,245,0.38), rgba(20,29,40,0.9) 24%, rgba(20,29,40,0.9) 76%, rgba(98,217,245,0.38));
        }
        .pt-gt-3d-face.bottom {
          left: 4px; right: 4px; top: 18px; height: 16px; border-radius: 4px; transform: rotateX(-90deg) translateZ(26px);
          background: rgba(9,13,20,0.92); border-color: rgba(255,255,255,0.2);
        }
        .pt-gt-3d-screen {
          position: absolute; left: 28px; right: 28px; top: 7px; bottom: 7px; border-radius: 4px;
          background: linear-gradient(145deg, rgba(98,217,245,0.22), rgba(123,220,197,0.08));
          border: 1px solid rgba(98,217,245,0.48);
        }
        .pt-gt-3d-stick { position: absolute; top: 11px; width: 10px; height: 10px; border-radius: 50%; border: 1.5px solid #7bdcc5; background: rgba(123,220,197,0.22); }
        .pt-gt-3d-stick.left { left: 9px; }
        .pt-gt-3d-stick.right { right: 9px; }
        .pt-gt-3d-stick.right.asym { top: auto; bottom: 10px; right: 10px; }
        .pt-gt-3d-pad { position: absolute; bottom: 9px; width: 10px; height: 10px; border-radius: 2px; border: 1px solid rgba(255,255,255,0.35); background: rgba(255,255,255,0.06); }
        .pt-gt-3d-pad.left { left: 9px; }
        .pt-gt-3d-pad.right { right: 9px; }

        .pt-gt-angle-strip, .pt-gt-poll-strip { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5px; }
        .pt-gt-stat-cell {
          border-radius: 7px; padding: 4px 6px; background: rgba(6,9,14,0.46);
          border: 1px solid rgba(255,255,255,0.07); display: flex; flex-direction: column; gap: 1px;
        }
        .pt-gt-stat-cell span { font-size: 8px; color: var(--pt-muted); font-weight: 700; }
        .pt-gt-stat-cell strong { font-size: 10px; color: #eef3f8; font-weight: 800; }
        .pt-gt-stat-cell small { font-size: 8px; color: var(--pt-cyan); font-weight: 700; }

        /* Sticks */
        .pt-gt-dz-bar { display: inline-flex; align-items: center; gap: 3px; }
        .pt-gt-sticks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
        .pt-gt-sticks.single { grid-template-columns: minmax(0, 320px); justify-content: center; }
        @container pt-scroll (max-width: 560px) { .pt-gt-sticks { grid-template-columns: minmax(0, 1fr); } }
        .pt-gt-stick-box {
          border-radius: 8px; padding: 7px 8px; background: rgba(6,9,14,0.44);
          border: 1px solid rgba(255,255,255,0.07); display: flex; flex-direction: column; gap: 5px;
        }
        .pt-gt-stick-head { display: flex; align-items: center; justify-content: space-between; gap: 4px; }
        .pt-gt-stick-title { font-size: 10px; font-weight: 850; color: #fff; }
        .pt-gt-stick-badges { display: inline-flex; gap: 4px; }
        .pt-gt-mini-tag {
          font-size: 8px; font-weight: 800; padding: 1px 5px; border-radius: 4px;
          color: #8b9bb0; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.09);
        }
        .pt-gt-mini-tag.on { color: #071216; background: #7bdcc5; border-color: #7bdcc5; }
        .pt-gt-mini-tag.gold { color: #071216; background: #e6d58a; border-color: #e6d58a; }
        .pt-gt-stick-body { display: flex; align-items: center; gap: 8px; }
        .pt-gt-dial-svg { width: 88px; height: 88px; flex: 0 0 88px; display: block; }
        .pt-gt-stick-metrics { flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
        .pt-gt-kv { display: flex; justify-content: space-between; gap: 4px; font-size: 9px; color: var(--pt-muted); }
        .pt-gt-kv strong { color: #eef3f8; font-weight: 750; }
        .pt-gt-kv strong.mint { color: var(--pt-mint); }
        .pt-gt-kv strong.amber { color: var(--pt-amber); }
        .pt-gt-kv strong.muted { color: var(--pt-muted); }

        /* Touchpads */
        .pt-gt-pads { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; flex: 1 1 auto; }
        .pt-gt-pads.single { grid-template-columns: minmax(0, 1fr); }
        .pt-gt-pad-box {
          border-radius: 8px; padding: 6px 8px; background: rgba(6,9,14,0.44);
          border: 1px solid rgba(255,255,255,0.07); display: flex; flex-direction: column; gap: 4px;
          justify-content: space-between;
        }
        .pt-gt-pad-box.active { border-color: rgba(123,220,197,0.45); }
        .pt-gt-pad-box.pressed { border-color: rgba(230,213,138,0.65); }
        .pt-gt-pad-head { display: flex; justify-content: space-between; align-items: center; font-size: 9.5px; font-weight: 750; color: var(--pt-text-2); }
        .pt-gt-pad-svg { width: 100%; max-height: 76px; display: block; }
        .pt-gt-pad-svg.wide { max-height: 82px; }
        .pt-gt-pad-foot { display: flex; justify-content: space-between; align-items: center; gap: 6px; font-size: 8.5px; color: var(--pt-muted); }
        .pt-gt-pressure-wrap { display: inline-flex; align-items: center; gap: 4px; }
        .pt-gt-pressure-bar { width: 42px; height: 4px; border-radius: 99px; background: rgba(255,255,255,0.1); overflow: hidden; }
        .pt-gt-pressure-fill { height: 100%; background: linear-gradient(90deg, #7bdcc5, #e6d58a); }
        .pt-gt-empty { padding: 18px 10px; text-align: center; font-size: 10.5px; color: var(--pt-muted); }
        @keyframes pt-gt-pulse {
          0%, 100% { opacity: 0.56; }
          50% { opacity: 0.92; }
        }
        .pt-gt-loading-grid { display: grid; grid-template-columns: 1.5fr 1fr; gap: 8px; }
        .pt-gt-skel-card { min-height: 176px; justify-content: space-between; animation: pt-gt-pulse 1.35s ease-in-out infinite; }
        .pt-gt-skel-bar { height: 10px; width: 38%; border-radius: 5px; background: rgba(255,255,255,0.08); }
        .pt-gt-skel-stage {
          flex: 1 1 auto; min-height: 132px; border-radius: 8px;
          border: 1px dashed rgba(255,255,255,0.08); background: rgba(6,10,16,0.42);
          display: flex; align-items: center; justify-content: center;
          font-size: 10px; color: var(--pt-muted);
        }
        .pt-gt-bat-chip {
          display: inline-flex; align-items: center; gap: 3px;
          font-size: 8.5px; font-weight: 800; line-height: 1.25;
          padding: 2px 6px; margin: 2px 0 2px 1px; border-radius: 5px;
          background: rgba(123,220,197,0.14); color: #7bdcc5;
          border: 1px solid rgba(123,220,197,0.24);
        }
        .pt-gt-bat-chip.chg { background: rgba(242,177,121,0.18); color: #f2b179; border-color: rgba(242,177,121,0.32); }
        .pt-gt-fw-tag {
          display: inline-flex; align-items: center;
          font-size: 8.5px; font-weight: 750; line-height: 1.25; padding: 2px 6px; border-radius: 5px;
          background: rgba(255,255,255,0.06); color: #9db0c6; border: 1px solid rgba(255,255,255,0.08);
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        }

        .pt-gt-hero-meta { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
        .pt-gt-cap-strip {
          display: flex; flex-wrap: wrap; align-items: center; gap: 4px;
          padding-top: 4px; border-top: 1px solid rgba(255,255,255,0.06);
        }
        .pt-gt-cap-chip {
          font-size: 8.5px; font-weight: 750; line-height: 1.25; padding: 2px 6px; border-radius: 5px;
          color: #bfe9df; background: rgba(123,220,197,0.10); border: 1px solid rgba(123,220,197,0.24);
          white-space: nowrap;
        }
        @keyframes pt-mute-glow {
          0%, 100% { fill: rgba(242, 177, 121, 0.25); stroke: #f2b179; }
          50% { fill: #f2b179; stroke: #ffe1a8; }
        }
        .pt-v-btn.mute-on rect { fill: #f2b179; stroke: #ffe1a8; stroke-width: 1.3; }
        .pt-v-btn.mute-pulse rect { animation: pt-mute-glow 1.1s ease-in-out infinite; stroke-width: 1.25; }
        .pt-gt-light-grid {
          display: flex; flex-direction: column; align-items: stretch;
          gap: 6px;
        }
        .pt-gt-light-group { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; }
        .pt-gt-light-lbl { font-size: 9px; font-weight: 750; color: var(--pt-muted); margin-right: 2px; }
        .pt-gt-adaptive-matrix { display: flex; flex-direction: column; gap: 4px; margin-top: 2px; }
        .pt-gt-adaptive-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; }
        .pt-gt-adaptive-row > * { min-width: 0; display: flex; }
        .pt-fullpage .pt-page-frame .pt-gt-adaptive-row button.pt-gt-pill.DialogButton {
          width: 100% !important; min-width: 0 !important; justify-content: center !important;
          min-height: 21px !important; padding: 2px 5px !important; font-size: 9px !important;
        }
        .pt-gt-swatch {
          width: 10px; height: 10px; border-radius: 50%; display: inline-block;
          border: 1px solid rgba(255,255,255,0.45);
        }
        .pt-gt-swatch.off { background: linear-gradient(135deg, #101620 45%, #ff5a67 46%, #ff5a67 54%, #101620 55%); }
        .pt-gt-led-dot {
          width: 6px; height: 6px; border-radius: 50%; display: inline-block;
          background: rgba(255,255,255,0.18);
        }
        .pt-gt-pill.active .pt-gt-led-dot { background: #ffffff; box-shadow: 0 0 6px #7bdcc5; }

        /* Handheld 854x534 (scroll pane ~720x454) compact calibration */
        @container pt-scroll (max-width: 780px) {
          .pt-gt-root { gap: 6px; }
          .pt-gt-card { padding: 7px 8px; gap: 5px; }
          .pt-gt-cad-svg { max-height: 146px; }
          .pt-gt-3d-scene { height: 96px; }
          .pt-gt-3d-body.handheld { width: 148px; height: 64px; }
          .pt-gt-3d-body.pad { width: 106px; height: 65px; }
          .pt-gt-trig-svg { width: 68px; height: 74px; flex: 0 0 68px; }
          .pt-gt-trig-readout strong { font-size: 14px; }
          .pt-gt-dial-svg { width: 74px; height: 74px; flex: 0 0 74px; }
        }
      `}</style>

      {/* Clean Single-Authority Top Toolbar (no duplicate Hz / button count badges) */}
      <Focusable className="pt-gt-toolbar" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
        <Focusable className="pt-gt-devices" flow-children="row">
          {devices.map((dev) => (
            <Focusable key={dev.id}>
              <DialogButtonSecondary
                data-gamepad-id={dev.id}
                className={`pt-gt-pill${activeDevice?.id === dev.id ? " active" : ""}`}
                onClick={() => { if (!locked) setSelectedGamepadId(dev.id); }}
              >
                <FaGamepad size={11} />
                <span className="pt-gt-dev-name">{shortDeviceName(dev.name)}</span>
                <span
                  className={`pt-gt-transport${dev.transport === "bluetooth" ? " bt" : dev.transport === "usb" ? " usb" : ""}`}
                  title={t(`gamepad.transport.${dev.transport}`)}
                  aria-label={t(`gamepad.transport.${dev.transport}`)}
                >
                  {dev.transport === "bluetooth" ? (
                    <FaBluetoothB size={9} />
                  ) : dev.transport === "usb" ? (
                    <FaUsb size={10} />
                  ) : (
                    <FaMicrochip size={9} />
                  )}
                </span>
                {typeof dev.battery_pct === "number" && (
                  <span className={`pt-gt-bat-chip${dev.battery_status === "Charging" ? " chg" : ""}`}>
                    <FaBatteryThreeQuarters size={9} />
                    {dev.battery_pct}%
                  </span>
                )}
              </DialogButtonSecondary>
            </Focusable>
          ))}
          <Focusable>
            <DialogButtonSecondary className="pt-gt-pill" onClick={() => { if (!locked) devicesQuery.refresh(); }}>
              <FaSyncAlt size={10} />
              <span>{t("gamepad.refresh")}</span>
            </DialogButtonSecondary>
          </Focusable>
        </Focusable>
        <Focusable className="pt-gt-actions" flow-children="row">
          {dev.enabled && (
            <Focusable>
              <DialogButtonSecondary
                className="pt-gt-pill"
                data-dev-preview-cycle="gamepad"
                onClick={() => { if (!locked) cycleDevDevicePreview(); }}
              >
                <span>{`DEV · ${dev.spec.shortLabel} ↻`}</span>
              </DialogButtonSecondary>
            </Focusable>
          )}
          <Focusable>
            <DialogButton className="pt-gt-pill primary" onClick={() => setGamepadLock(!locked)}>
              {locked ? <FaLockOpen size={10} /> : <FaLock size={10} />}
              <span>{locked ? t("gamepad.unlockTest") : t("gamepad.lockTest")}</span>
            </DialogButton>
          </Focusable>
          <Focusable>
            <DialogButtonSecondary className="pt-gt-pill" onClick={() => { if (!locked) resetMetrics(); }}>
              <FaRedo size={10} />
              <span>{t("gamepad.reset")}</span>
            </DialogButtonSecondary>
          </Focusable>
        </Focusable>
      </Focusable>

      {/* Lock Banner */}
      {locked && (
        <Focusable
          ref={trapRef}
          noFocusRing
          {...({ focusableIfEmpty: true } as Record<string, unknown>)}
          tabIndex={0}
          className="pt-gt-lock-banner"
          aria-label={t("gamepad.lockedTitle")}
          onGamepadDirection={swallowGamepad}
          onButtonDown={swallowGamepad}
          onButtonUp={swallowGamepad}
          onCancel={swallowGamepad}
          onCancelButton={swallowGamepad}
          onOKButton={swallowGamepad}
          onSecondaryButton={swallowGamepad}
          onOptionsButton={swallowGamepad}
          onMenuButton={swallowGamepad}
          onGamepadBlur={() => {
            if (lockedRef.current) {
              window.requestAnimationFrame(() => {
                try { trapRef.current?.focus({ preventScroll: true }); } catch { trapRef.current?.focus(); }
              });
            }
          }}
        >
          <div className="pt-gt-lock-info">
            <FaLock size={10} color="#7bdcc5" style={{ opacity: 0.78, flexShrink: 0 }} />
            <span className="pt-gt-lock-hint">{lockHintText}</span>
          </div>
          <div className="pt-gt-unlock-track" aria-label={t("gamepad.unlockProgress")}>
            <div className="pt-gt-unlock-fill" style={{ width: `${Math.round(Math.max(holdProgress, metrics.unlockProgress) * 100)}%` }} />
          </div>
        </Focusable>
      )}

      {error && <div className="pt-gt-card"><span className="pt-gt-card-sub">{error}</span></div>}
      {loading && !activeDevice && !error && (
        <div className="pt-gt-loading-grid" role="status" data-gamepad-loading="1">
          <div className="pt-gt-card pt-gt-skel-card">
            <div className="pt-gt-skel-bar" />
            <div className="pt-gt-skel-stage">{t("common.loading")}</div>
          </div>
          <div className="pt-gt-card pt-gt-skel-card">
            <div className="pt-gt-skel-bar" />
            <div className="pt-gt-skel-stage" />
          </div>
        </div>
      )}
      {!loading && devices.length === 0 && (
        <div className="pt-gt-card pt-gt-empty">{t("gamepad.noDevices")}</div>
      )}

      {activeDevice && (
        <>
          {/* Row 1: Sculpted Miniature-Hardware CAD Model + 3D Gyroscope & Polling */}
          <Focusable className="pt-gt-row" flow-children="row">
            <div className="pt-gt-card hero">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title"><IconLabel icon={FaGamepad}>{t("gamepad.buttonsTitle")}</IconLabel></span>
                <div className="pt-gt-hero-meta">
                  <span className="pt-gt-card-sub">{shortDeviceName(activeDevice.name)}</span>
                  {activeDevice.firmware_version && (
                    <span className="pt-gt-fw-tag">FW {activeDevice.firmware_version}</span>
                  )}
                  {typeof activeDevice.battery_pct === "number" && (
                    <span className={`pt-gt-bat-chip${activeDevice.battery_status === "Charging" ? " chg" : ""}`}>
                      {activeDevice.battery_pct}%
                      {activeDevice.battery_status === "Charging"
                        ? ` · ${t("gamepad.batteryCharging")}`
                        : activeDevice.battery_status === "Full"
                          ? ` · ${t("gamepad.batteryFull")}`
                          : ""}
                    </span>
                  )}
                </div>
              </div>
              <div className="pt-gt-cad-wrap">
                <ControllerVectorStage
                  device={activeDevice}
                  buttons={liveButtons}
                  tested={metrics.testedButtons}
                  ls={metrics.ls}
                  rs={metrics.rs}
                  l2={l2}
                  r2={r2}
                  leftPad={metrics.leftPad}
                  rightPad={metrics.rightPad}
                  secondFinger={metrics.secondFinger}
                  leftMotorOn={leftMotorOn}
                  rightMotorOn={rightMotorOn}
                  lightbarColor={lightbarColor}
                  playerLedMask={playerLedMask}
                  muteLedMode={muteLedMode}
                  guideLedPct={guideLedPct}
                  activeNames={activeNames}
                  testedCount={testedCount}
                  totalCount={buttonDescriptors.length}
                />
              </div>
              {capabilityChips.length > 0 && (
                <div className="pt-gt-cap-strip" data-capability-strip="true">
                  {capabilityChips.map((chip) => (
                    <span key={chip} className="pt-gt-cap-chip" data-cap-chip={chip}>
                      {capabilityChipLabel(chip)}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title">
                  <IconLabel icon={imuAvailable ? FaCube : FaSignal}>
                    {imuAvailable ? t("gamepad.gyroPollingTitle") : t("gamepad.pollingTelemetryTitle")}
                  </IconLabel>
                </span>
                <div className="pt-gt-head-tools">
                  {imuAvailable ? (
                    <Focusable>
                      <DialogButtonSecondary className="pt-gt-pill" onClick={() => { if (!locked) zeroGyroNow(); }}>
                        {t("gamepad.zeroGyro")}
                      </DialogButtonSecondary>
                    </Focusable>
                  ) : activeDevice.vid && activeDevice.pid ? (
                    <span className="pt-gt-fw-tag">{`${activeDevice.vid}:${activeDevice.pid}`}</span>
                  ) : null}
                </div>
              </div>
              {imuAvailable ? (
                <div className="pt-gt-3d-wrap">
                  <Gyro3DViewer kind={activeDevice.kind} handheldModel={activeDevice.handheld_model} deviceName={activeDevice.name} hasTouchpad={activeDevice.capabilities.touchpad} dualTrackpads={activeDevice.capabilities.dual_trackpads} pitch={relPitch} roll={relRoll} yaw={yawDeg} available={imuAvailable} lightbarColor={lightbarColor} />
                  <div className="pt-gt-angle-strip">
                    <div className="pt-gt-stat-cell">
                      <span>{t("gamepad.pitch")}</span>
                      <strong>{frame ? `${relPitch.toFixed(1)}°` : "-"}</strong>
                      <small>{frame ? `${frame.imu.gyro.x.toFixed(1)}°/s` : "-"}</small>
                    </div>
                    <div className="pt-gt-stat-cell">
                      <span>{t("gamepad.roll")}</span>
                      <strong>{frame ? `${relRoll.toFixed(1)}°` : "-"}</strong>
                      <small>{frame ? `${frame.imu.gyro.y.toFixed(1)}°/s` : "-"}</small>
                    </div>
                    <div className="pt-gt-stat-cell">
                      <span>{t("gamepad.yaw")}</span>
                      <strong>{frame ? `${yawDeg.toFixed(1)}°` : "-"}</strong>
                      <small>{frame ? `${frame.imu.gyro.z.toFixed(1)}°/s` : "-"}</small>
                    </div>
                  </div>
                  <div className="pt-gt-poll-strip">
                    <div className="pt-gt-stat-cell"><span>{t("gamepad.pollingRate")}</span><strong>{frame && frame.polling.hz > 0 ? `${frame.polling.hz.toFixed(1)} Hz` : "-"}</strong></div>
                    <div className="pt-gt-stat-cell"><span>{t("gamepad.interval")}</span><strong>{frame && frame.polling.interval_ms > 0 ? `${frame.polling.interval_ms.toFixed(2)} ms` : "-"}</strong></div>
                    <div className="pt-gt-stat-cell"><span>{t("gamepad.jitter")}</span><strong>{frame && frame.polling.packets > 2 ? `${frame.polling.jitter_ms.toFixed(2)} ms` : "-"}</strong></div>
                  </div>
                </div>
              ) : (
                <PollingTelemetryPanel device={activeDevice} frame={frame} history={pollHistory} peakHz={peakHz} />
              )}
            </div>
          </Focusable>

          {/* Capability-Composed Dynamic Test Rows (zero hardcoded per-model card lists) */}
          {composeTesterRows(activeDevice.capabilities).map((row) => {
            const revealThisRow = () => revealCardBottom(rowRefs.current[row.id]);
            const renderModule = (modId: TesterModuleId) => {
              if (modId === "triggers") {
                return (
                  <div key="triggers" className="pt-gt-card" data-module-id="triggers">
                    <div className="pt-gt-card-head">
                      <span className="pt-gt-card-title">
                        <IconLabel icon={FaSlidersH}>
                          {activeDevice.capabilities.analog_triggers === false
                            ? t("gamepad.digitalTriggersTitle")
                            : t("gamepad.triggersTitle")}
                        </IconLabel>
                      </span>
                      {activeDevice.capabilities.adaptive_triggers && (
                        <span className={`pt-gt-mini-tag${adaptiveMode !== "off" ? " gold" : ""}`}>
                          {t(ADAPTIVE_MODE_ROWS.flat().find((m) => m.id === adaptiveMode)?.key ?? "gamepad.adaptiveOff")}
                        </span>
                      )}
                    </div>
                    {(() => {
                      const showLeftTrig = activeDevice.capabilities.left_trigger ?? true;
                      const showRightTrig = activeDevice.capabilities.right_trigger ?? true;
                      const singleTrig = showLeftTrig !== showRightTrig;
                      return (
                        <div className={`pt-gt-trig-pair${singleTrig ? " single" : ""}`}>
                          {showLeftTrig && (
                            <SideTriggerUnit kind={activeDevice.kind} label={activeFace.lt} value={l2} peak={metrics.l2Peak} adaptiveMode={adaptiveMode} />
                          )}
                          {showRightTrig && (
                            <SideTriggerUnit kind={activeDevice.kind} label={activeFace.rt} value={r2} peak={metrics.r2Peak} mirrored adaptiveMode={adaptiveMode} />
                          )}
                        </div>
                      );
                    })()}
                    {activeDevice.capabilities.adaptive_triggers && (
                      <Focusable className="pt-gt-adaptive-matrix" flow-children="column" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
                        {ADAPTIVE_MODE_ROWS.map((adRow, ri) => (
                          <Focusable key={ri} className="pt-gt-adaptive-row" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
                            {adRow.map((m) => (
                              <Focusable key={m.id} onFocus={revealThisRow} onGamepadFocus={revealThisRow}>
                                <DialogButtonSecondary
                                  data-adaptive-mode={m.id}
                                  className={`pt-gt-pill${adaptiveMode === m.id ? " active" : ""}`}
                                  onClick={() => selectAdaptiveMode(m.id)}
                                >
                                  {t(m.key)}
                                </DialogButtonSecondary>
                              </Focusable>
                            ))}
                          </Focusable>
                        ))}
                      </Focusable>
                    )}
                  </div>
                );
              }
              if (modId === "rumble") {
                return (
                  <Focusable key="rumble" className="pt-gt-card" data-module-id="rumble" flow-children="column">
                    <div className="pt-gt-card-head">
                      <span className="pt-gt-card-title"><IconLabel icon={FaBolt}>{t("gamepad.rumbleTitle")}</IconLabel></span>
                      <Focusable className="pt-gt-head-tools pt-gt-rumble-row" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
                        {rumbleError && <span className="pt-gt-card-sub">{rumbleError}</span>}
                        <Focusable onFocus={revealThisRow} onGamepadFocus={revealThisRow}>
                          <DialogButtonSecondary className={`pt-gt-pill${rumbleBusy === "both" ? " active" : ""}`} onClick={() => { void runRumble("both", 0.9, 0.9, 360); }}>
                            {activeDevice.capabilities.single_motor ? t("gamepad.rumbleSingle") : t("gamepad.rumbleBoth")}
                          </DialogButtonSecondary>
                        </Focusable>
                        <Focusable onFocus={revealThisRow} onGamepadFocus={revealThisRow}>
                          <DialogButtonSecondary className={`pt-gt-pill${rumbleBusy === "pulse" ? " active" : ""}`} onClick={() => { void runRumble("pulse", 0.45, 0.45, 65); }}>
                            {t("gamepad.rumblePulse")}
                          </DialogButtonSecondary>
                        </Focusable>
                      </Focusable>
                    </div>
                    {(() => {
                      const isSingleMotor = Boolean(activeDevice.capabilities.single_motor);
                      const motorArch = resolveMotorArch(activeDevice);
                      const showLeftMotor = !isSingleMotor || activeDevice.kind !== "joycon_r";
                      const showRightMotor = !isSingleMotor || activeDevice.kind === "joycon_r";
                      return (
                        <Focusable className={`pt-gt-lra-pair${isSingleMotor ? " single" : ""}`} flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
                          {showLeftMotor && (
                            <TeardownLraMotor
                              motorArch={motorArch}
                              side="left"
                              locationLabel={
                                motorArch === "trackpad_lra"
                                  ? t("gamepad.lraLeftLoc")
                                  : motorArch === "vcm"
                                    ? t("gamepad.vcmLeftLoc")
                                    : motorArch === "erm"
                                      ? t("gamepad.ermLeftLoc")
                                      : motorArch === "hd_lra"
                                        ? t("gamepad.hdRumbleLeftLoc")
                                        : t("gamepad.motorLeftLoc")
                              }
                              firing={leftMotorOn}
                              onActivate={() => { void runRumble("left", 0.75, 0.0, 280); }}
                            />
                          )}
                          {showRightMotor && (
                            <TeardownLraMotor
                              motorArch={motorArch}
                              side="right"
                              locationLabel={
                                motorArch === "trackpad_lra"
                                  ? t("gamepad.lraRightLoc")
                                  : motorArch === "vcm"
                                    ? t("gamepad.vcmRightLoc")
                                    : motorArch === "erm"
                                      ? t("gamepad.ermRightLoc")
                                      : motorArch === "hd_lra"
                                        ? t("gamepad.hdRumbleRightLoc")
                                        : t("gamepad.motorRightLoc")
                              }
                              firing={rightMotorOn}
                              onActivate={() => { void runRumble("right", 0.0, 0.75, 280); }}
                            />
                          )}
                        </Focusable>
                      );
                    })()}
                  </Focusable>
                );
              }
              if (modId === "sticks") {
                return (
                  <Focusable key="sticks" className="pt-gt-card" data-module-id="sticks" flow-children="column">
                    <div className="pt-gt-card-head">
                      <span className="pt-gt-card-title"><IconLabel icon={FaCrosshairs}>{t("gamepad.sticksTitle")}</IconLabel></span>
                      <Focusable className="pt-gt-dz-bar" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
                        <span className="pt-gt-card-sub">{t("gamepad.deadzone")}</span>
                        {DEADZONE_PRESETS.map((dz) => (
                          <Focusable key={dz} onFocus={revealThisRow} onGamepadFocus={revealThisRow}>
                            <DialogButtonSecondary
                              className={`pt-gt-pill${deadzone === dz ? " active" : ""}`}
                              onClick={() => { if (!locked) setDeadzone(dz); }}
                            >
                              {Math.round(dz * 100)}%
                            </DialogButtonSecondary>
                          </Focusable>
                        ))}
                      </Focusable>
                    </div>
                    {(() => {
                      const showLeftStick = activeDevice.capabilities.left_stick ?? true;
                      const showRightStick = activeDevice.capabilities.right_stick ?? true;
                      const singleStick = showLeftStick !== showRightStick;
                      const isSwitchLike = activeDevice.kind === "switch" || activeDevice.kind === "joycon_l" || activeDevice.kind === "joycon_r" || activeDevice.kind === "joycon_pair";
                      return (
                        <div className={`pt-gt-sticks${singleStick ? " single" : ""}`}>
                          {showLeftStick && (
                            <StickDial
                              label="LS"
                              clickLabel={activeDevice.kind === "xbox" ? "LSB" : isSwitchLike || activeDevice.kind === "handheld_pc" ? "LS" : "L3"}
                              stats={metrics.ls}
                              deadzone={deadzone}
                              clicked={(liveButtons & HID_BTN.L3) !== 0}
                              touched={(liveButtons & HID_BTN.LS_CAP) !== 0}
                              showTouch={activeDevice.capabilities.stick_touch}
                            />
                          )}
                          {showRightStick && (
                            <StickDial
                              label="RS"
                              clickLabel={activeDevice.kind === "xbox" ? "RSB" : isSwitchLike || activeDevice.kind === "handheld_pc" ? "RS" : "R3"}
                              stats={metrics.rs}
                              deadzone={deadzone}
                              clicked={(liveButtons & HID_BTN.R3) !== 0}
                              touched={(liveButtons & HID_BTN.RS_CAP) !== 0}
                              showTouch={activeDevice.capabilities.stick_touch}
                            />
                          )}
                        </div>
                      );
                    })()}
                  </Focusable>
                );
              }
              if (modId === "touchpad") {
                return (
                  <div key="touchpad" className="pt-gt-card" data-module-id="touchpad">
                    <div className="pt-gt-card-head">
                      <span className="pt-gt-card-title"><IconLabel icon={FaHandPointer}>{t("gamepad.touchpadTitle")}</IconLabel></span>
                      <span className="pt-gt-card-sub">
                        {activeDevice.capabilities.dual_trackpads
                          ? t("gamepad.dualPads")
                          : activeDevice.capabilities.multi_touch
                            ? t("gamepad.multiTouch")
                            : t("gamepad.singlePad")}
                      </span>
                    </div>
                    {activeDevice.capabilities.dual_trackpads ? (
                      <div className="pt-gt-pads">
                        <TrackpadBox title={t("gamepad.leftPad")} pad={metrics.leftPad} showPressure={activeDevice.capabilities.touchpad_pressure} />
                        <TrackpadBox title={t("gamepad.rightPad")} pad={metrics.rightPad} showPressure={activeDevice.capabilities.touchpad_pressure} />
                      </div>
                    ) : (
                      <div className="pt-gt-pads single">
                        <TrackpadBox
                          title={t("gamepad.centerPad")}
                          pad={metrics.leftPad}
                          secondFinger={activeDevice.capabilities.multi_touch ? metrics.secondFinger : undefined}
                          showPressure={false}
                          wide
                        />
                      </div>
                    )}
                  </div>
                );
              }
              if (modId === "guide_led") {
                const isSwitchGuide = activeDevice.kind === "switch" || activeDevice.kind === "joycon_r" || activeDevice.kind === "joycon_pair";
                const guideTitle = isSwitchGuide
                  ? t("gamepad.homeLedTitle")
                  : activeDevice.kind === "xbox"
                    ? t("gamepad.guideLedTitle")
                    : t("gamepad.indicatorLedTitle");
                return (
                  <Focusable
                    key="guide_led"
                    className="pt-gt-card"
                    data-module-id="guide_led"
                    flow-children="column"
                    onFocus={revealThisRow}
                    onGamepadFocus={revealThisRow}
                  >
                    <div className="pt-gt-card-head">
                      <span className="pt-gt-card-title"><IconLabel icon={FaLightbulb}>{guideTitle}</IconLabel></span>
                      <span className="pt-gt-card-sub">{featureError || `${t("gamepad.guideBrightness")} ${guideLedPct}%`}</span>
                    </div>
                    <div className="pt-gt-guide-card" data-guide-led-card="true">
                      <div className="pt-gt-guide-stage">
                        {(() => {
                          const ratio = Math.max(0, Math.min(1, guideLedPct / 100));
                          if (activeDevice.kind === "xbox") {
                            const lum = Math.round(46 + Math.pow(ratio, 0.72) * 209);
                            const orbFill = `rgb(${lum}, ${Math.min(255, lum + 3)}, ${Math.min(255, lum + 7)})`;
                            return (
                              <svg viewBox="0 0 56 56" className="pt-gt-guide-orb" role="img" aria-label={guideTitle}>
                                <defs>
                                  <radialGradient id="pt-gt-guide-halo" cx="50%" cy="50%" r="50%">
                                    <stop offset="0%" stopColor="#ffffff" stopOpacity={(ratio * 0.82).toFixed(2)} />
                                    <stop offset="60%" stopColor="#e6f2fa" stopOpacity={(ratio * 0.34).toFixed(2)} />
                                    <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
                                  </radialGradient>
                                </defs>
                                {ratio > 0.02 && <circle cx="28" cy="28" r="26" fill="url(#pt-gt-guide-halo)" />}
                                <circle
                                  cx="28"
                                  cy="28"
                                  r="17.5"
                                  fill={orbFill}
                                  stroke={ratio > 0.05 ? "rgba(255,255,255,0.9)" : "rgba(255,255,255,0.24)"}
                                  strokeWidth="1.4"
                                />
                                <path
                                  d="M 19.0 18.8 C 23.8 22.8 32.0 30.2 37.2 37.4 M 37.0 18.8 C 32.2 22.8 24.0 30.2 18.8 37.4"
                                  fill="none"
                                  stroke="#090d13"
                                  strokeWidth="3.5"
                                  strokeLinecap="round"
                                />
                              </svg>
                            );
                          }
                          const accent = isSwitchGuide ? "#38bdf8" : "#7bdcc5";
                          const ringStroke = isSwitchGuide ? "#56cdfc" : "#7bdcc5";
                          return (
                            <svg viewBox="0 0 56 56" className="pt-gt-guide-orb" role="img" aria-label={guideTitle}>
                              <defs>
                                <radialGradient id="pt-gt-home-halo" cx="50%" cy="50%" r="50%">
                                  <stop offset="0%" stopColor={accent} stopOpacity={(ratio * 0.85).toFixed(2)} />
                                  <stop offset="60%" stopColor={accent} stopOpacity={(ratio * 0.34).toFixed(2)} />
                                  <stop offset="100%" stopColor={accent} stopOpacity="0" />
                                </radialGradient>
                              </defs>
                              {ratio > 0.02 && <circle cx="28" cy="28" r="26" fill="url(#pt-gt-home-halo)" />}
                              <circle
                                cx="28"
                                cy="28"
                                r="17.5"
                                fill="#141b25"
                                stroke={ratio > 0.05 ? ringStroke : "rgba(255,255,255,0.24)"}
                                strokeOpacity={(0.28 + ratio * 0.72).toFixed(2)}
                                strokeWidth="3.2"
                              />
                              <path
                                d="M 19.6 28.4 L 28 21.0 L 36.4 28.4 M 22.4 27.6 L 22.4 34.8 L 33.6 34.8 L 33.6 27.6"
                                fill="none"
                                stroke="#dce9f6"
                                strokeWidth="2.3"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                          );
                        })()}
                        <div className="pt-gt-guide-meta">
                          <strong>{guideLedPct === 0 ? t("gamepad.adaptiveOff") : `${guideLedPct}%`}</strong>
                          <span>{t("gamepad.guideBrightness")}</span>
                        </div>
                      </div>
                      <Focusable className="pt-gt-guide-matrix" flow-children="column" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
                        {GUIDE_LED_ROWS.map((gRow, ri) => (
                          <Focusable key={ri} className="pt-gt-guide-row" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
                            {gRow.map((pct) => (
                              <Focusable key={pct} onFocus={revealThisRow} onGamepadFocus={revealThisRow}>
                                <DialogButtonSecondary
                                  data-guide-led-pct={pct}
                                  className={`pt-gt-pill${guideLedPct === pct ? " active" : ""}`}
                                  onClick={() => selectGuideLed(pct)}
                                >
                                  {pct === 0 ? t("gamepad.adaptiveOff") : `${pct}%`}
                                </DialogButtonSecondary>
                              </Focusable>
                            ))}
                          </Focusable>
                        ))}
                      </Focusable>
                    </div>
                  </Focusable>
                );
              }
              const playerCount = resolvePlayerLedCount(activeDevice);
              return (
                <Focusable
                  key="lighting"
                  className="pt-gt-card pt-gt-lighting-card"
                  data-module-id="lighting"
                  flow-children="column"
                  navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
                  onFocus={revealThisRow}
                  onGamepadFocus={revealThisRow}
                >
                  <div className="pt-gt-card-head">
                    <span className="pt-gt-card-title"><IconLabel icon={FaLightbulb}>{t("gamepad.lightingTitle")}</IconLabel></span>
                    {featureError && <span className="pt-gt-card-sub">{featureError}</span>}
                  </div>
                  <div className="pt-gt-light-grid">
                    {activeDevice.capabilities.lightbar && (
                      <Focusable className="pt-gt-light-group" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
                        <span className="pt-gt-light-lbl">{t("gamepad.lightbar")}</span>
                        {LIGHTBAR_SWATCHES.map((sw) => (
                          <Focusable key={sw.id} onFocus={revealThisRow} onGamepadFocus={revealThisRow}>
                            <DialogButtonSecondary
                              data-lightbar-id={sw.id}
                              className={`pt-gt-pill${lightbarColor === sw.hex ? " active" : ""}`}
                              onClick={() => selectLightbar(sw)}
                            >
                              <span
                                className={`pt-gt-swatch${sw.id === "off" ? " off" : ""}`}
                                style={sw.id === "off" ? undefined : { backgroundColor: sw.hex }}
                              />
                            </DialogButtonSecondary>
                          </Focusable>
                        ))}
                      </Focusable>
                    )}
                    {activeDevice.capabilities.player_leds && (
                      <Focusable className="pt-gt-light-group" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
                        <span className="pt-gt-light-lbl">{t("gamepad.playerLeds")}</span>
                        {Array.from({ length: playerCount }, (_, idx) => {
                          const lit = ((playerLedMask >> idx) & 1) !== 0;
                          return (
                            <Focusable key={idx} onFocus={revealThisRow} onGamepadFocus={revealThisRow}>
                              <DialogButtonSecondary
                                data-player-led={idx + 1}
                                className={`pt-gt-pill${lit ? " active" : ""}`}
                                onClick={() => togglePlayerLed(idx)}
                              >
                                <span className="pt-gt-led-dot" />
                                <span>{idx + 1}</span>
                              </DialogButtonSecondary>
                            </Focusable>
                          );
                        })}
                      </Focusable>
                    )}
                    {activeDevice.capabilities.mute_led && (
                      <Focusable className="pt-gt-light-group" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
                        <span className="pt-gt-light-lbl">{t("gamepad.muteLed")}</span>
                        {(
                          [
                            { id: "off", key: "gamepad.muteOff" },
                            { id: "on", key: "gamepad.muteOn" },
                            { id: "pulse", key: "gamepad.mutePulse" },
                          ] as const
                        ).map((m) => (
                          <Focusable key={m.id} onFocus={revealThisRow} onGamepadFocus={revealThisRow}>
                            <DialogButtonSecondary
                              data-mute-led={m.id}
                              className={`pt-gt-pill${muteLedMode === m.id ? " active" : ""}`}
                              onClick={() => selectMuteLed(m.id)}
                            >
                              {t(m.key)}
                            </DialogButtonSecondary>
                          </Focusable>
                        ))}
                      </Focusable>
                    )}
                  </div>
                </Focusable>
              );
            };
            return (
              <Focusable
                key={row.id}
                ref={(el: HTMLDivElement | null) => { rowRefs.current[row.id] = el; }}
                className={`pt-gt-row ${row.layout}`}
                data-tester-row={row.id}
                flow-children="row"
                navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
              >
                {row.modules.map((modId) => renderModule(modId))}
              </Focusable>
            );
          })}
        </>
      )}
    </div>
  );
}
