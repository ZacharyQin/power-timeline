import { DialogButton, DialogButtonSecondary, Focusable } from "@decky/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FaBolt,
  FaCrosshairs,
  FaCube,
  FaGamepad,
  FaHandPointer,
  FaLock,
  FaLockOpen,
  FaRedo,
  FaSlidersH,
  FaSyncAlt,
  FaWaveSquare,
} from "react-icons/fa";
import { listGamepads, setGamepadTest, triggerGamepadRumble } from "./backend";
import { IconLabel } from "./components";
import {
  applyFrameToMetrics,
  buttonDescriptorsForDevice,
  countTestedButtons,
  createSessionMetrics,
  DEADZONE_PRESETS,
  faceLabelsForKind,
  imuTiltDeg,
  isUnlockComboHeld,
  setGamepadLock,
  subscribeGamepadFrames,
  UNLOCK_HOLD_MS,
  useGamepadLock,
  type ButtonDescriptor,
  type PadTrailState,
  type StickStats,
  type TesterSessionMetrics,
} from "./gamepadTesterState";
import { t, useLocale } from "./i18n";
import { HID_BTN } from "./qamHardwareState";
import { DECK_FRONT_CAD, DECK_SIDE_TRIGGER_CAD } from "./steamDeckVectorArt";
import type { GamepadDeviceInfo, GamepadLiveFrame } from "./types";

function fmtSigned(v: number): string {
  return `${v >= 0 ? "+" : ""}${v.toFixed(3)}`;
}

function StickDial({
  label,
  stats,
  deadzone,
  clicked,
  touched,
  showTouch,
}: {
  label: string;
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
          <span className={`pt-gt-mini-tag${clicked ? " on" : ""}`}>{label === "LS" ? "L3" : "R3"}</span>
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
          <div className="pt-gt-kv"><span>{t("gamepad.drift")}</span><strong>{(stats.restDriftPeak * 100).toFixed(1)}%</strong></div>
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
  showPressure,
  wide,
}: {
  title: string;
  pad: PadTrailState;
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

  return (
    <div className={`pt-gt-pad-box${pad.pressed ? " pressed" : pad.touched ? " active" : ""}`}>
      <div className="pt-gt-pad-head">
        <span>{title}</span>
        <span className={`pt-gt-mini-tag${pad.pressed ? " gold" : pad.touched ? " on" : ""}`}>
          {pad.pressed ? t("gamepad.pressed") : pad.touched ? t("gamepad.touched") : t("gamepad.idle")}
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
          stroke={pad.pressed ? "#e6d58a" : pad.touched ? "#7bdcc5" : "rgba(255,255,255,0.12)"}
          strokeWidth="1.2"
        />
        <line x1={w / 2} y1="6" x2={w / 2} y2={h - 6} stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
        <line x1="6" y1={h / 2} x2={w - 6} y2={h / 2} stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
        {pad.trail.length > 1 && (
          <polyline points={trailPts} fill="none" stroke="rgba(123, 220, 197, 0.55)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {(pad.touched || pad.pressed) && (
          <>
            <circle cx={cx.toFixed(1)} cy={cy.toFixed(1)} r={pad.pressed ? "7.5" : "5.5"} fill={pad.pressed ? "rgba(230, 213, 138, 0.28)" : "rgba(123, 220, 197, 0.25)"} />
            <circle cx={cx.toFixed(1)} cy={cy.toFixed(1)} r="3.4" fill={pad.pressed ? "#e6d58a" : "#7bdcc5"} />
          </>
        )}
      </svg>
      <div className="pt-gt-pad-foot">
        <span>{pad.touched || pad.pressed ? `${pad.x.toFixed(2)}, ${pad.y.toFixed(2)}` : "-"}</span>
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
 * Clean exterior-only Valve 2022 CAD vector Steam Deck / external controller model.
 * Zero internal thermal/motherboard clutter; crisp vector labels and active stroke glow;
 * LRA motor feedback pulses accurately behind the left/right trackpads (actual hardware location).
 */
function ControllerVectorStage({
  device,
  buttons,
  tested,
  ls,
  rs,
  leftPad,
  rightPad,
  leftMotorOn,
  rightMotorOn,
  activeNames,
  testedCount,
  totalCount,
}: {
  device: GamepadDeviceInfo;
  buttons: number;
  tested: number;
  ls: StickStats;
  rs: StickStats;
  leftPad: PadTrailState;
  rightPad: PadTrailState;
  leftMotorOn: boolean;
  rightMotorOn: boolean;
  activeNames: string[];
  testedCount: number;
  totalCount: number;
}) {
  const isDeck = device.kind === "steam_deck";
  const labels = faceLabelsForKind(device.kind);
  const btnCls = (bit: number) =>
    (buttons & bit) !== 0 ? "pt-v-btn active" : (tested & bit) !== 0 ? "pt-v-btn tested" : "pt-v-btn";
  const pct = totalCount > 0 ? Math.round((testedCount / totalCount) * 100) : 0;

  if (isDeck) {
    return (
      <svg viewBox="-162 -68 324 134" className="pt-gt-cad-svg" role="img" aria-label={device.name}>
        <defs>
          <linearGradient id="pt-deck-shell-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#202a36" />
            <stop offset="100%" stopColor="#0f151e" />
          </linearGradient>
          <linearGradient id="pt-deck-glass" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#121b27" />
            <stop offset="100%" stopColor="#080c12" />
          </linearGradient>
        </defs>

        {/* Official Valve CAD Shoulder Bumpers (L1 / R1) */}
        <g data-btn="L1" className={btnCls(HID_BTN.L1)}>
          <path d={DECK_FRONT_CAD.l1} />
          <text x="-124" y="-60.5" textAnchor="middle" className="pt-v-ext-lbl">L1</text>
        </g>
        <g data-btn="R1" className={btnCls(HID_BTN.R1)}>
          <path d={DECK_FRONT_CAD.r1} />
          <text x="124" y="-60.5" textAnchor="middle" className="pt-v-ext-lbl">R1</text>
        </g>

        {/* Official Valve CAD Exterior Shell (zero motherboard/thermal components) */}
        <path d={DECK_FRONT_CAD.shell} fill="url(#pt-deck-shell-grad)" stroke="rgba(255,255,255,0.22)" strokeWidth="1.35" />

        {/* Clean Dark Glass Screen with compact Live Input HUD & Rear Grip indicators */}
        <path d={DECK_FRONT_CAD.screenBezel} fill="url(#pt-deck-glass)" stroke="rgba(98,217,245,0.22)" strokeWidth="1" />
        <g>
          {/* Rear Grips (L4 / L5 / R4 / R5) positioned cleanly at screen sides with crisp vector text */}
          {[
            ["L4", HID_BTN.L4, -76, -24],
            ["L5", HID_BTN.L5, -76, 4],
            ["R4", HID_BTN.R4, 44, -24],
            ["R5", HID_BTN.R5, 44, 4],
          ].map(([id, bit, x, y]) => (
            <g key={String(id)} data-btn={String(id)} className={`${btnCls(Number(bit))} rear`}>
              <rect x={Number(x)} y={Number(y)} width="32" height="20" rx="5" strokeDasharray="3 2" />
              <text x={Number(x) + 16} y={Number(y) + 13} textAnchor="middle" className="pt-v-txt">{id}</text>
            </g>
          ))}

          {/* Screen Center HUD: Tested Progress + Live Pressed Buttons */}
          <text x="0" y="-26" textAnchor="middle" className="pt-v-hud-sub">{t("gamepad.rearPaddles")}</text>
          <text x="0" y="-4" textAnchor="middle" className="pt-v-hud-val">
            {activeNames.length > 0 ? activeNames.slice(0, 4).join(" · ") : `${testedCount} / ${totalCount}`}
          </text>
          <rect x="-34" y="8" width="68" height="4.5" rx="2.2" fill="rgba(255,255,255,0.09)" />
          <rect x="-34" y="8" width={(68 * pct / 100).toFixed(1)} height="4.5" rx="2.2" fill="#7bdcc5" />
          <text x="0" y="24" textAnchor="middle" className="pt-v-hud-sub">
            {t("gamepad.testedLabel")} {pct}%
          </text>
        </g>

        {/* Official CAD D-Pad around (-131.7, -39.0) */}
        <g>
          <g data-btn="DU" className={btnCls(HID_BTN.DU)}>
            <rect x="-135.2" y="-50.2" width="7" height="8.2" rx="1.6" />
            <text x="-131.7" y="-44.2" textAnchor="middle" className="pt-v-txt sm">↑</text>
          </g>
          <g data-btn="DD" className={btnCls(HID_BTN.DD)}>
            <rect x="-135.2" y="-36.0" width="7" height="8.2" rx="1.6" />
            <text x="-131.7" y="-30.0" textAnchor="middle" className="pt-v-txt sm">↓</text>
          </g>
          <g data-btn="DL" className={btnCls(HID_BTN.DL)}>
            <rect x="-142.8" y="-42.5" width="8.2" height="7" rx="1.6" />
            <text x="-138.7" y="-37.0" textAnchor="middle" className="pt-v-txt sm">←</text>
          </g>
          <g data-btn="DR" className={btnCls(HID_BTN.DR)}>
            <rect x="-128.8" y="-42.5" width="8.2" height="7" rx="1.6" />
            <text x="-124.7" y="-37.0" textAnchor="middle" className="pt-v-txt sm">→</text>
          </g>
        </g>

        {/* Official CAD ABXY exact centers */}
        {[
          ["Y", HID_BTN.Y, 131.7, -47.8, labels.y],
          ["A", HID_BTN.A, 131.7, -30.3, labels.a],
          ["X", HID_BTN.X, 123.0, -39.0, labels.x],
          ["B", HID_BTN.B, 139.6, -39.0, labels.b],
        ].map(([id, bit, cx, cy, lbl]) => (
          <g key={String(id)} data-btn={String(id)} className={btnCls(Number(bit))}>
            <circle cx={Number(cx)} cy={Number(cy)} r="4.6" />
            <text x={Number(cx)} y={Number(cy) + 2.1} textAnchor="middle" className="pt-v-txt sm">{lbl}</text>
          </g>
        ))}

        {/* View / Menu / Steam / QAM exact CAD paths */}
        <g data-btn="VIEW" className={btnCls(HID_BTN.VIEW)}>
          <path d={DECK_FRONT_CAD.view} />
          <text x="-115.2" y="-55.2" textAnchor="middle" className="pt-v-tiny">VIEW</text>
        </g>
        <g data-btn="MENU" className={btnCls(HID_BTN.MENU)}>
          <path d={DECK_FRONT_CAD.menu} />
          <text x="115.2" y="-55.2" textAnchor="middle" className="pt-v-tiny">MENU</text>
        </g>
        <g data-btn="STEAM" className={btnCls(HID_BTN.STEAM)}>
          <path d={DECK_FRONT_CAD.steam} />
          <text x="-97.7" y="26.8" textAnchor="middle" className="pt-v-tiny">STEAM</text>
        </g>
        <g data-btn="QAM" className={btnCls(HID_BTN.QAM)}>
          <path d={DECK_FRONT_CAD.qam} />
          <text x="97.7" y="26.8" textAnchor="middle" className="pt-v-tiny">···</text>
        </g>

        {/* Left & Right Sticks + Capacitive Touch Rings (exact CAD centers ±102.9, -34.0) */}
        <g data-btn="LS_CAP" className={btnCls(HID_BTN.LS_CAP)}>
          <path d={DECK_FRONT_CAD.lsRing} fill="rgba(8,13,20,0.75)" />
        </g>
        <g data-btn="L3" className={btnCls(HID_BTN.L3)}>
          <circle cx={(-102.9 + ls.x * 5.2).toFixed(1)} cy={(-34.0 + ls.y * 5.2).toFixed(1)} r="5.6" />
          <text x={(-102.9 + ls.x * 5.2).toFixed(1)} y={(-32.0 + ls.y * 5.2).toFixed(1)} textAnchor="middle" className="pt-v-tiny">L3</text>
        </g>
        <g data-btn="RS_CAP" className={btnCls(HID_BTN.RS_CAP)}>
          <path d={DECK_FRONT_CAD.rsRing} fill="rgba(8,13,20,0.75)" />
        </g>
        <g data-btn="R3" className={btnCls(HID_BTN.R3)}>
          <circle cx={(102.9 + rs.x * 5.2).toFixed(1)} cy={(-34.0 + rs.y * 5.2).toFixed(1)} r="5.6" />
          <text x={(102.9 + rs.x * 5.2).toFixed(1)} y={(-32.0 + rs.y * 5.2).toFixed(1)} textAnchor="middle" className="pt-v-tiny">R3</text>
        </g>

        {/* Dual Trackpads (exact CAD paths) + Accurate Behind-Trackpad LRA Vibration Ripples */}
        <g>
          <path
            d={DECK_FRONT_CAD.lp}
            fill={leftPad.pressed ? "rgba(230,213,138,0.22)" : leftPad.touched ? "rgba(123,220,197,0.16)" : "rgba(8,13,20,0.68)"}
            stroke={leftMotorOn ? "#e6d58a" : leftPad.pressed ? "#e6d58a" : leftPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.22)"}
            strokeWidth={leftMotorOn ? "1.6" : "1.1"}
          />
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
            fill={rightPad.pressed ? "rgba(230,213,138,0.22)" : rightPad.touched ? "rgba(123,220,197,0.16)" : "rgba(8,13,20,0.68)"}
            stroke={rightMotorOn ? "#e6d58a" : rightPad.pressed ? "#e6d58a" : rightPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.22)"}
            strokeWidth={rightMotorOn ? "1.6" : "1.1"}
          />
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

  // Clean sculpted external controller vector model
  return (
    <svg viewBox="0 0 340 148" className="pt-gt-cad-svg ext" role="img" aria-label={device.name}>
      <defs>
        <linearGradient id="pt-ext-shell2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#202a36" />
          <stop offset="100%" stopColor="#0f151e" />
        </linearGradient>
      </defs>
      <g data-btn="L1" className={btnCls(HID_BTN.L1)}>
        <rect x="74" y="6" width="42" height="9" rx="4" />
        <text x="95" y="13" textAnchor="middle" className="pt-v-tiny">L1</text>
      </g>
      <g data-btn="R1" className={btnCls(HID_BTN.R1)}>
        <rect x="224" y="6" width="42" height="9" rx="4" />
        <text x="245" y="13" textAnchor="middle" className="pt-v-tiny">R1</text>
      </g>
      <path
        d="M84 18 C56 18 40 48 35 96 C32 130 50 144 72 138 C94 132 108 106 124 102 L216 102 C232 106 246 132 268 138 C290 144 308 130 305 96 C300 48 284 18 256 18 Z"
        fill="url(#pt-ext-shell2)"
        stroke="rgba(255,255,255,0.2)"
        strokeWidth="1.4"
      />
      {leftMotorOn && <circle cx="62" cy="112" r="14" className="pt-v-lra-wave w1" />}
      {rightMotorOn && <circle cx="278" cy="112" r="14" className="pt-v-lra-wave w1" />}
      {device.capabilities.touchpad && (
        <g transform="translate(132, 24)">
          <rect x="0" y="0" width="76" height="34" rx="6" fill="rgba(8,13,20,0.72)" stroke={leftPad.pressed ? "#e6d58a" : leftPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.2)"} strokeWidth="1.1" />
          {(leftPad.touched || leftPad.pressed) && (
            <circle cx={(6 + leftPad.x * 64).toFixed(1)} cy={(6 + leftPad.y * 22).toFixed(1)} r="3.5" fill={leftPad.pressed ? "#e6d58a" : "#7bdcc5"} />
          )}
        </g>
      )}
      <g data-btn="VIEW" className={btnCls(HID_BTN.VIEW)}><rect x="115" y="38" width="12" height="7" rx="3" /></g>
      <g data-btn="STEAM" className={btnCls(HID_BTN.STEAM)}><circle cx="170" cy="72" r="7.5" /><text x="170" y="74.5" textAnchor="middle" className="pt-v-tiny">{labels.home}</text></g>
      <g data-btn="MENU" className={btnCls(HID_BTN.MENU)}><rect x="213" y="38" width="12" height="7" rx="3" /></g>
      <g transform="translate(86, 56)">
        <g data-btn="DU" className={btnCls(HID_BTN.DU)}><rect x="-5" y="-15" width="10" height="10" rx="2" /><text x="0" y="-7.5" textAnchor="middle" className="pt-v-txt sm">↑</text></g>
        <g data-btn="DD" className={btnCls(HID_BTN.DD)}><rect x="-5" y="5" width="10" height="10" rx="2" /><text x="0" y="12.5" textAnchor="middle" className="pt-v-txt sm">↓</text></g>
        <g data-btn="DL" className={btnCls(HID_BTN.DL)}><rect x="-15" y="-5" width="10" height="10" rx="2" /><text x="-10" y="2.5" textAnchor="middle" className="pt-v-txt sm">←</text></g>
        <g data-btn="DR" className={btnCls(HID_BTN.DR)}><rect x="5" y="-5" width="10" height="10" rx="2" /><text x="10" y="2.5" textAnchor="middle" className="pt-v-txt sm">→</text></g>
      </g>
      <g transform="translate(254, 56)">
        <g data-btn="Y" className={btnCls(HID_BTN.Y)}><circle cx="0" cy="-12" r="6.8" /><text x="0" y="-9.5" textAnchor="middle" className="pt-v-txt sm">{labels.y}</text></g>
        <g data-btn="A" className={btnCls(HID_BTN.A)}><circle cx="0" cy="12" r="6.8" /><text x="0" y="14.5" textAnchor="middle" className="pt-v-txt sm">{labels.a}</text></g>
        <g data-btn="X" className={btnCls(HID_BTN.X)}><circle cx="-12" cy="0" r="6.8" /><text x="-12" y="2.5" textAnchor="middle" className="pt-v-txt sm">{labels.x}</text></g>
        <g data-btn="B" className={btnCls(HID_BTN.B)}><circle cx="12" cy="0" r="6.8" /><text x="12" y="2.5" textAnchor="middle" className="pt-v-txt sm">{labels.b}</text></g>
      </g>
      <g transform="translate(128, 84)">
        <circle cx="0" cy="0" r="14" fill="rgba(8,13,20,0.75)" stroke="rgba(255,255,255,0.2)" strokeWidth="1.2" />
        <g data-btn="L3" className={btnCls(HID_BTN.L3)}><circle cx={(ls.x * 6.5).toFixed(1)} cy={(ls.y * 6.5).toFixed(1)} r="7.5" /><text x={(ls.x * 6.5).toFixed(1)} y={(ls.y * 6.5 + 2.2).toFixed(1)} textAnchor="middle" className="pt-v-tiny">L3</text></g>
      </g>
      <g transform="translate(212, 84)">
        <circle cx="0" cy="0" r="14" fill="rgba(8,13,20,0.75)" stroke="rgba(255,255,255,0.2)" strokeWidth="1.2" />
        <g data-btn="R3" className={btnCls(HID_BTN.R3)}><circle cx={(rs.x * 6.5).toFixed(1)} cy={(rs.y * 6.5).toFixed(1)} r="7.5" /><text x={(rs.x * 6.5).toFixed(1)} y={(rs.y * 6.5 + 2.2).toFixed(1)} textAnchor="middle" className="pt-v-tiny">R3</text></g>
      </g>
    </svg>
  );
}

/**
 * Real Steam Deck STL X=-128mm side-profile trigger animation:
 * The movable trigger silhouette pivots smoothly inward around the true internal shoulder hinge
 * as the user pulls L2 / R2 from 0% to 100%, paired with a radial travel arc and peak marker.
 */
function SideTriggerUnit({
  label,
  value,
  peak,
  mirrored,
}: {
  label: string;
  value: number;
  peak: number;
  mirrored?: boolean;
}) {
  const pull = Math.max(0, Math.min(1, value));
  const pk = Math.max(0, Math.min(1, peak));
  const deg = -pull * DECK_SIDE_TRIGGER_CAD.maxPullDeg;
  const active = pull > 0.01;
  // Arc indicator along finger travel path
  const arcLen = 28;

  return (
    <div className={`pt-gt-trig-unit${active ? " active" : ""}`}>
      <div className="pt-gt-trig-meta">
        <span className="pt-gt-trig-name">{label}</span>
        <strong className={active ? "mint" : ""}>{(pull * 100).toFixed(1)}%</strong>
      </div>
      <div className="pt-gt-trig-vis">
        <svg viewBox="0 0 54 64" className="pt-gt-trig-svg" role="img" aria-label={label}>
          <g transform={mirrored ? "translate(54 0) scale(-1 1)" : undefined}>
            {/* Fixed Steam Deck side shoulder & upper grip silhouette from official STL */}
            <path
              d={DECK_SIDE_TRIGGER_CAD.bodyPath}
              fill="rgba(20, 29, 40, 0.9)"
              stroke="rgba(255,255,255,0.18)"
              strokeWidth="1.05"
            />
            {/* Resting ghost outline so travel displacement is unmistakable */}
            <path
              d={DECK_SIDE_TRIGGER_CAD.triggerPath}
              fill="none"
              stroke="rgba(255,255,255,0.16)"
              strokeDasharray="2 1.8"
              strokeWidth="0.8"
            />
            {/* Movable L2/R2 trigger rotating inward around real internal shoulder hinge */}
            <g transform={`rotate(${deg.toFixed(2)} ${DECK_SIDE_TRIGGER_CAD.pivotX} ${DECK_SIDE_TRIGGER_CAD.pivotY})`}>
              <path
                d={DECK_SIDE_TRIGGER_CAD.triggerPath}
                fill={active ? "rgba(98, 217, 245, 0.34)" : "rgba(123, 220, 197, 0.14)"}
                stroke={active ? "#7bdcc5" : "#62d9f5"}
                strokeWidth={active ? "1.45" : "1.1"}
              />
            </g>
            {/* Internal hinge pin */}
            <circle cx={DECK_SIDE_TRIGGER_CAD.pivotX} cy={DECK_SIDE_TRIGGER_CAD.pivotY} r="1.7" fill="#0b1018" stroke="#62d9f5" strokeWidth="0.9" />
            {/* External curved travel meter */}
            <path d="M 3.2 15.5 Q 0.4 22.8 3.6 31.2" fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="2.2" strokeLinecap="round" />
            <path
              d="M 3.2 15.5 Q 0.4 22.8 3.6 31.2"
              fill="none"
              stroke="#62d9f5"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeDasharray={`${(arcLen * pull).toFixed(1)} ${arcLen}`}
            />
            {pk > 0.02 && (
              <circle
                cx={(3.2 - Math.sin(pk * Math.PI) * 1.4).toFixed(1)}
                cy={(15.5 + pk * 15.7).toFixed(1)}
                r="1.6"
                fill="#e6d58a"
              />
            )}
          </g>
        </svg>
        <div className="pt-gt-trig-bar-wrap">
          <div className="pt-gt-trig-track">
            <div className="pt-gt-trig-fill" style={{ width: `${Math.round(pull * 100)}%` }} />
            {pk > 0.01 && <div className="pt-gt-trig-peak" style={{ left: `${Math.min(98, Math.round(pk * 100))}%` }} />}
          </div>
          <span className="pt-gt-trig-peak-lbl">{t("gamepad.peak")} {(pk * 100).toFixed(0)}%</span>
        </div>
      </div>
    </div>
  );
}

/**
 * Steam Deck Teardown-Accurate LRA Linear Resonant Actuator SVG:
 * Rectangular metallic shielded housing + black suspension frame + internal copper voice-coil
 * & moving mass + dual flexure springs + orange-gold FPC ribbon cable, physically mounted
 * directly behind the left and right trackpads.
 */
function TeardownLraMotor({
  side,
  locationLabel,
  firing,
  onClick,
}: {
  side: "left" | "right";
  locationLabel: string;
  firing: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`pt-gt-lra-card${firing ? " firing" : ""}`}
      onClick={onClick}
    >
      <div className="pt-gt-lra-head">
        <span>{side === "left" ? t("gamepad.rumbleLeft") : t("gamepad.rumbleRight")}</span>
        <small>{locationLabel}</small>
      </div>
      <svg viewBox="0 0 132 58" className="pt-gt-lra-svg" role="img" aria-label={locationLabel}>
        {/* Vibration waves left & right */}
        <g className="pt-lra-waves">
          <path d="M 13 18 Q 7 29 13 40" fill="none" stroke="#7bdcc5" strokeWidth="1.5" strokeLinecap="round" className="w1" />
          <path d="M 7 13 Q 0 29 7 45" fill="none" stroke="#62d9f5" strokeWidth="1.3" strokeLinecap="round" className="w2" />
          <path d="M 119 18 Q 125 29 119 40" fill="none" stroke="#7bdcc5" strokeWidth="1.5" strokeLinecap="round" className="w1" />
          <path d="M 125 13 Q 132 29 125 45" fill="none" stroke="#62d9f5" strokeWidth="1.3" strokeLinecap="round" className="w2" />
        </g>

        <g className="pt-lra-housing">
          {/* Outer black damping suspension bracket with 4 corner mounting tabs */}
          <rect x="22" y="9" width="88" height="38" rx="6" fill="#131922" stroke="rgba(255,255,255,0.22)" strokeWidth="1.1" />
          <circle cx="27" cy="14" r="2" fill="#090d13" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
          <circle cx="105" cy="14" r="2" fill="#090d13" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
          <circle cx="27" cy="42" r="2" fill="#090d13" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />
          <circle cx="105" cy="42" r="2" fill="#090d13" stroke="rgba(255,255,255,0.3)" strokeWidth="0.8" />

          {/* Brushed metallic LRA shield can */}
          <rect x="31" y="13" width="70" height="30" rx="4" fill="rgba(165, 184, 204, 0.16)" stroke={firing ? "#7bdcc5" : "rgba(185,205,224,0.45)"} strokeWidth="1.15" />

          {/* Dual horizontal suspension flexure springs */}
          <path d="M 34 21 L 42 24 L 46 21" fill="none" stroke="rgba(255,255,255,0.42)" strokeWidth="1" />
          <path d="M 34 35 L 42 32 L 46 35" fill="none" stroke="rgba(255,255,255,0.42)" strokeWidth="1" />
          <path d="M 98 21 L 90 24 L 86 21" fill="none" stroke="rgba(255,255,255,0.42)" strokeWidth="1" />
          <path d="M 98 35 L 90 32 L 86 35" fill="none" stroke="rgba(255,255,255,0.42)" strokeWidth="1" />

          {/* Moving internal copper voice-coil & tungsten mass block */}
          <g className="pt-lra-mass">
            <rect x="46" y="17.5" width="40" height="21" rx="3" fill="rgba(242, 177, 121, 0.28)" stroke="#f2b179" strokeWidth="1.15" />
            <line x1="53" y1="19" x2="53" y2="37" stroke="rgba(230,213,138,0.65)" strokeWidth="1.1" />
            <line x1="58" y1="19" x2="58" y2="37" stroke="rgba(230,213,138,0.65)" strokeWidth="1.1" />
            <line x1="63" y1="19" x2="63" y2="37" stroke="rgba(230,213,138,0.65)" strokeWidth="1.1" />
            <line x1="69" y1="19" x2="69" y2="37" stroke="rgba(230,213,138,0.65)" strokeWidth="1.1" />
            <line x1="74" y1="19" x2="74" y2="37" stroke="rgba(230,213,138,0.65)" strokeWidth="1.1" />
            <line x1="79" y1="19" x2="79" y2="37" stroke="rgba(230,213,138,0.65)" strokeWidth="1.1" />
          </g>

          {/* Orange-gold FPC ribbon cable extending down to trackpad carrier */}
          <path d="M 59 47 L 59 55 L 73 55 L 73 47" fill="rgba(230, 160, 72, 0.45)" stroke="#f2b179" strokeWidth="0.9" />
          <line x1="63" y1="49" x2="63" y2="54" stroke="#ffe1a8" strokeWidth="1" />
          <line x1="66" y1="49" x2="66" y2="54" stroke="#ffe1a8" strokeWidth="1" />
          <line x1="69" y1="49" x2="69" y2="54" stroke="#ffe1a8" strokeWidth="1" />
        </g>
      </svg>
    </button>
  );
}

function Gyro3DViewer({
  pitch,
  roll,
  yaw,
  available,
}: {
  pitch: number;
  roll: number;
  yaw: number;
  available: boolean;
}) {
  const rx = available ? Math.max(-72, Math.min(72, pitch)) : 18;
  const ry = available ? Math.max(-72, Math.min(72, yaw)) : -14;
  const rz = available ? Math.max(-72, Math.min(72, -roll)) : 0;

  return (
    <div className={`pt-gt-3d-scene${available ? "" : " dim"}`} role="img" aria-label={t("gamepad.gyro")}>
      <div className="pt-gt-3d-ring" />
      <div className="pt-gt-3d-shadow" />
      <div
        className="pt-gt-3d-body"
        style={{
          transform: `rotateX(${rx.toFixed(1)}deg) rotateY(${ry.toFixed(1)}deg) rotateZ(${rz.toFixed(1)}deg)`,
        }}
      >
        <div className="pt-gt-3d-face front">
          <span className="pt-gt-3d-stick left" />
          <span className="pt-gt-3d-screen" />
          <span className="pt-gt-3d-stick right" />
          <span className="pt-gt-3d-pad left" />
          <span className="pt-gt-3d-pad right" />
        </div>
        <div className="pt-gt-3d-face back" />
        <div className="pt-gt-3d-face top" />
        <div className="pt-gt-3d-face bottom" />
      </div>
    </div>
  );
}

export function GamepadTesterPage({ visible }: { visible: boolean }) {
  useLocale();
  const locked = useGamepadLock();
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  const [devices, setDevices] = useState<GamepadDeviceInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deadzone, setDeadzone] = useState<number>(0.1);
  const [frame, setFrame] = useState<GamepadLiveFrame | null>(null);
  const [metrics, setMetrics] = useState<TesterSessionMetrics>(() => createSessionMetrics());
  const [rumbleBusy, setRumbleBusy] = useState<string | null>(null);
  const [rumbleError, setRumbleError] = useState<string | null>(null);
  const [yawDeg, setYawDeg] = useState(0);

  const trapRef = useRef<HTMLDivElement>(null);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  const lastImuMsRef = useRef<number | null>(null);

  const refreshDevices = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listGamepads();
      const list = Array.isArray(res?.devices) ? res.devices : [];
      setDevices(list);
      setSelectedId((prev) => {
        if (prev && list.some((d) => d.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    void refreshDevices();
  }, [visible, refreshDevices]);

  useEffect(() => {
    if (!visible || !selectedId) return;
    let cancelled = false;
    setMetrics(createSessionMetrics());
    setFrame(null);
    setYawDeg(0);
    lastImuMsRef.current = null;
    void setGamepadTest(true, selectedId).then((status) => {
      if (!cancelled && status?.error) setError(status.error);
    }).catch((err) => {
      if (!cancelled) setError(err instanceof Error ? err.message : String(err));
    });
    return () => {
      cancelled = true;
      void setGamepadTest(false).catch(() => {});
    };
  }, [visible, selectedId]);

  useEffect(() => {
    if (!visible) setGamepadLock(false);
    return () => {
      setGamepadLock(false);
      void setGamepadTest(false).catch(() => {});
    };
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    return subscribeGamepadFrames((incoming) => {
      if (selectedIdRef.current && incoming.device_id !== selectedIdRef.current) return;
      setFrame(incoming);
      setMetrics((prev) => applyFrameToMetrics(prev, incoming, lockedRef.current, performance.now()).metrics);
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

  const activeDevice = useMemo(
    () => devices.find((d) => d.id === selectedId) ?? devices[0] ?? null,
    [devices, selectedId],
  );
  const buttonDescriptors = useMemo<ButtonDescriptor[]>(
    () => buttonDescriptorsForDevice(activeDevice),
    [activeDevice],
  );
  const testedCount = useMemo(
    () => countTestedButtons(metrics.testedButtons, buttonDescriptors),
    [metrics.testedButtons, buttonDescriptors],
  );

  const liveButtons = frame?.buttons ?? 0;
  const activeNames = useMemo(
    () => buttonDescriptors.filter((d) => (liveButtons & d.bit) !== 0).map((d) => d.label),
    [buttonDescriptors, liveButtons],
  );
  const l2 = frame?.triggers.l2 ?? 0;
  const r2 = frame?.triggers.r2 ?? 0;
  const imuAvailable = Boolean(activeDevice?.capabilities.gyro || frame?.imu.available);
  const tilt = useMemo(
    () => imuTiltDeg(frame?.imu.accel ?? { x: 0, y: 0, z: 1 }),
    [frame?.imu.accel],
  );

  const leftMotorOn = rumbleBusy === "left" || rumbleBusy === "both" || rumbleBusy === "pulse";
  const rightMotorOn = rumbleBusy === "right" || rumbleBusy === "both" || rumbleBusy === "pulse";

  const resetMetrics = () => {
    setMetrics(createSessionMetrics());
    setYawDeg(0);
    setRumbleError(null);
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
    <div className={`pt-gt-root${locked ? " is-locked" : ""}`}>
      <style>{`
        .pt-gt-root { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
        .pt-gt-toolbar {
          display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
          gap: 6px 8px; padding: 6px 10px; border-radius: 10px;
          background: linear-gradient(180deg, rgba(255,255,255,0.044), rgba(255,255,255,0.022));
          border: 1px solid var(--pt-border);
        }
        .pt-gt-devices, .pt-gt-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-width: 0; }
        .pt-fullpage .pt-page-frame button.pt-gt-pill.DialogButton,
        .pt-fullpage .pt-page-frame button.pt-gt-pill.DialogButton:enabled {
          box-sizing: border-box !important; width: auto !important; min-width: 0 !important;
          min-height: 25px !important; height: 25px !important; padding: 0 9px !important;
          font-size: 10px !important; line-height: 23px !important; font-weight: 700 !important;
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
        .pt-gt-chip {
          display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 8px;
          border-radius: 6px; font-size: 9.5px; font-weight: 750; color: var(--pt-cyan);
          background: rgba(98,217,245,0.08); border: 1px solid rgba(98,217,245,0.24);
        }
        .pt-gt-chip.mint { color: var(--pt-mint); background: rgba(123,220,197,0.08); border-color: rgba(123,220,197,0.26); }
        .pt-gt-transport {
          font-size: 8px; font-weight: 800; padding: 1px 4px; border-radius: 4px;
          background: rgba(255,255,255,0.1); color: #dce7f3; text-transform: uppercase;
        }

        /* Lock Banner */
        .pt-gt-lock-banner {
          display: flex; align-items: center; justify-content: space-between;
          flex-wrap: wrap; gap: 8px; padding: 7px 11px; border-radius: 10px;
          background: linear-gradient(90deg, rgba(123,220,197,0.18), rgba(98,217,245,0.12));
          border: 1.5px solid rgba(123,220,197,0.72);
          box-shadow: 0 0 16px rgba(123,220,197,0.18);
          outline: none;
        }
        .pt-gt-lock-info { display: flex; align-items: center; gap: 10px; min-width: 0; }
        .pt-gt-lock-title { font-size: 11px; font-weight: 800; color: #fff; }
        .pt-gt-lock-hint { font-size: 9.5px; color: #c7d9ea; font-weight: 650; }
        .pt-gt-unlock-track {
          width: 120px; height: 6px; flex: 0 0 120px; border-radius: 99px;
          background: rgba(6,9,14,0.65); overflow: hidden; border: 1px solid rgba(255,255,255,0.18);
        }
        .pt-gt-unlock-fill { height: 100%; background: linear-gradient(90deg, #7bdcc5, #e6d58a); transition: width 50ms linear; }
        .pt-gt-touch-exit {
          appearance: none; border: 1.5px solid rgba(255,107,59,0.85); border-radius: 8px;
          padding: 5px 12px; font-size: 10.5px; font-weight: 800; color: #fff; cursor: pointer;
          background: linear-gradient(90deg, rgba(255,107,59,0.34), rgba(242,177,121,0.22));
          display: inline-flex; align-items: center; gap: 6px; pointer-events: auto;
        }

        /* 3-Row Balanced Industrial Dashboard */
        .pt-gt-row { display: grid; grid-template-columns: minmax(0, 1.38fr) minmax(0, 1fr); gap: 7px; min-width: 0; }
        .pt-gt-row.even { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        @container pt-scroll (max-width: 700px) {
          .pt-gt-row, .pt-gt-row.even { grid-template-columns: minmax(0, 1fr); }
        }
        .pt-gt-card {
          border-radius: 10px; padding: 8px 10px; min-width: 0; box-sizing: border-box;
          background: linear-gradient(180deg, rgba(255,255,255,0.045), rgba(255,255,255,0.02));
          border: 1px solid var(--pt-border); display: flex; flex-direction: column; gap: 7px;
        }
        .pt-gt-card-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
        .pt-gt-card-title { font-size: 11px; font-weight: 800; color: #fff; display: inline-flex; align-items: center; gap: 6px; }
        .pt-gt-card-title svg { color: var(--pt-mint); }
        .pt-gt-card-sub { font-size: 9.5px; color: var(--pt-muted); font-weight: 650; }

        /* Clean CAD Vector Model (crisp text, no blurry bitmap, restrained height) */
        .pt-gt-cad-wrap { display: flex; align-items: center; justify-content: center; flex: 1 1 auto; padding: 2px 0; }
        .pt-gt-cad-svg { width: 100%; max-width: 470px; max-height: 174px; display: block; }
        .pt-gt-cad-svg.ext { max-width: 390px; }
        .pt-v-btn path, .pt-v-btn rect, .pt-v-btn circle {
          fill: rgba(12, 18, 28, 0.84); stroke: rgba(255,255,255,0.28); stroke-width: 1.05;
          transition: fill 45ms, stroke 45ms;
        }
        .pt-v-btn.rear rect { fill: rgba(10, 16, 24, 0.72); stroke: rgba(123,220,197,0.34); }
        .pt-v-btn.tested path, .pt-v-btn.tested rect, .pt-v-btn.tested circle {
          fill: rgba(98, 217, 245, 0.22); stroke: #62d9f5; stroke-width: 1.3;
        }
        .pt-v-btn.active path, .pt-v-btn.active rect, .pt-v-btn.active circle {
          fill: #7bdcc5; stroke: #ffffff; stroke-width: 1.55;
        }
        .pt-v-txt { font-size: 8px; font-weight: 800; fill: #dce7f4; pointer-events: none; }
        .pt-v-txt.sm { font-size: 5.8px; }
        .pt-v-btn.active .pt-v-txt, .pt-v-btn.active .pt-v-tiny { fill: #071216; }
        .pt-v-tiny { font-size: 4.5px; font-weight: 800; fill: #b8c7d9; pointer-events: none; }
        .pt-v-ext-lbl { font-size: 6.2px; font-weight: 800; fill: #9db1c7; pointer-events: none; }
        .pt-v-btn.active .pt-v-ext-lbl { fill: #7bdcc5; }
        .pt-v-hud-val { font-size: 11px; font-weight: 850; fill: #eef4fa; pointer-events: none; }
        .pt-v-hud-sub { font-size: 6px; font-weight: 700; fill: #7d92a8; pointer-events: none; }

        @keyframes pt-lra-ring {
          0% { opacity: 0.9; transform: scale(0.75); }
          100% { opacity: 0; transform: scale(1.4); }
        }
        .pt-v-lra-wave { fill: none; stroke: #e6d58a; stroke-width: 1.3; transform-box: fill-box; transform-origin: center; animation: pt-lra-ring 380ms ease-out infinite; }
        .pt-v-lra-wave.w2 { animation-delay: 140ms; stroke: #7bdcc5; }

        /* Real STL Side-Profile Triggers */
        .pt-gt-trig-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; flex: 1 1 auto; }
        .pt-gt-trig-unit {
          border-radius: 8px; padding: 7px 9px; background: rgba(6,9,14,0.46);
          border: 1px solid rgba(255,255,255,0.08); display: flex; flex-direction: column; gap: 5px;
        }
        .pt-gt-trig-unit.active { border-color: rgba(98,217,245,0.52); }
        .pt-gt-trig-meta { display: flex; justify-content: space-between; align-items: baseline; }
        .pt-gt-trig-name { font-size: 10px; font-weight: 850; color: #fff; }
        .pt-gt-trig-meta strong { font-size: 11px; font-weight: 850; color: var(--pt-text-2); }
        .pt-gt-trig-meta strong.mint { color: var(--pt-cyan); }
        .pt-gt-trig-vis { display: flex; align-items: center; gap: 10px; }
        .pt-gt-trig-svg { width: 68px; height: 78px; flex: 0 0 68px; display: block; }
        .pt-gt-trig-bar-wrap { flex: 1 1 auto; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
        .pt-gt-trig-track { position: relative; height: 7px; border-radius: 99px; background: rgba(255,255,255,0.08); overflow: hidden; }
        .pt-gt-trig-fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, #62d9f5, #7bdcc5); }
        .pt-gt-trig-peak { position: absolute; top: 0; bottom: 0; width: 2px; background: #e6d58a; }
        .pt-gt-trig-peak-lbl { font-size: 8.5px; color: var(--pt-muted); font-weight: 700; }

        /* Teardown-Accurate LRA Motor Visuals */
        .pt-gt-lra-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
        .pt-gt-lra-card {
          appearance: none; text-align: left; cursor: pointer;
          border-radius: 8px; padding: 6px 8px; background: rgba(6,9,14,0.48);
          border: 1px solid rgba(255,255,255,0.09); display: flex; flex-direction: column; gap: 4px;
          transition: border-color 100ms, background 100ms;
        }
        .pt-gt-lra-card:hover { border-color: rgba(123,220,197,0.55); background: rgba(123,220,197,0.06); }
        .pt-gt-lra-card.firing { border-color: #7bdcc5; background: rgba(123,220,197,0.1); box-shadow: 0 0 12px rgba(123,220,197,0.2); }
        .pt-gt-lra-head { display: flex; justify-content: space-between; align-items: baseline; gap: 4px; }
        .pt-gt-lra-head span { font-size: 9.5px; font-weight: 800; color: #eef3f8; }
        .pt-gt-lra-head small { font-size: 8px; color: var(--pt-muted); font-weight: 700; }
        .pt-gt-lra-svg { width: 100%; max-height: 54px; display: block; }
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
        .pt-gt-lra-card.firing .pt-lra-mass { animation: pt-lra-osc 70ms linear infinite; }
        .pt-gt-lra-card.firing .pt-lra-housing { animation: pt-lra-shake 65ms linear infinite; }
        .pt-gt-rumble-row { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }

        /* 3D Gyroscope Attitude Stage */
        .pt-gt-3d-wrap { display: flex; flex-direction: column; gap: 6px; flex: 1 1 auto; justify-content: space-between; }
        .pt-gt-3d-scene {
          position: relative; height: 112px; display: flex; align-items: center; justify-content: center;
          perspective: 360px; overflow: hidden; border-radius: 9px;
          background:
            radial-gradient(130px 70px at 50% 55%, rgba(98,217,245,0.12), transparent 72%),
            rgba(6,9,14,0.55);
          border: 1px solid rgba(255,255,255,0.07);
        }
        .pt-gt-3d-scene.dim { opacity: 0.45; }
        .pt-gt-3d-ring {
          position: absolute; width: 98px; height: 98px; border-radius: 50%;
          border: 1px dashed rgba(98,217,245,0.22); pointer-events: none;
        }
        .pt-gt-3d-shadow {
          position: absolute; bottom: 10px; width: 104px; height: 12px; border-radius: 50%;
          background: radial-gradient(ellipse at center, rgba(123,220,197,0.24), transparent 72%);
          filter: blur(2px); pointer-events: none;
        }
        .pt-gt-3d-body {
          position: relative; width: 120px; height: 54px;
          transform-style: preserve-3d; transition: transform 45ms linear;
        }
        .pt-gt-3d-face { position: absolute; box-sizing: border-box; border: 1px solid rgba(123,220,197,0.65); border-radius: 8px; }
        .pt-gt-3d-face.front {
          inset: 0; transform: translateZ(8px);
          background: linear-gradient(135deg, rgba(26,38,52,0.95), rgba(11,17,26,0.96));
          box-shadow: inset 0 0 12px rgba(123,220,197,0.16);
        }
        .pt-gt-3d-face.back { inset: 0; transform: rotateY(180deg) translateZ(8px); background: rgba(10,15,22,0.92); border-color: rgba(98,217,245,0.45); }
        .pt-gt-3d-face.top {
          left: 4px; right: 4px; top: 19px; height: 16px; border-radius: 4px; transform: rotateX(90deg) translateZ(27px);
          background: linear-gradient(90deg, rgba(98,217,245,0.38), rgba(20,29,40,0.9) 24%, rgba(20,29,40,0.9) 76%, rgba(98,217,245,0.38));
        }
        .pt-gt-3d-face.bottom {
          left: 4px; right: 4px; top: 19px; height: 16px; border-radius: 4px; transform: rotateX(-90deg) translateZ(27px);
          background: rgba(9,13,20,0.92); border-color: rgba(255,255,255,0.2);
        }
        .pt-gt-3d-screen {
          position: absolute; left: 29px; right: 29px; top: 7px; bottom: 7px; border-radius: 4px;
          background: linear-gradient(145deg, rgba(98,217,245,0.22), rgba(123,220,197,0.08));
          border: 1px solid rgba(98,217,245,0.48);
        }
        .pt-gt-3d-stick { position: absolute; top: 12px; width: 10px; height: 10px; border-radius: 50%; border: 1.5px solid #7bdcc5; background: rgba(123,220,197,0.22); }
        .pt-gt-3d-stick.left { left: 10px; }
        .pt-gt-3d-stick.right { right: 10px; }
        .pt-gt-3d-pad { position: absolute; bottom: 10px; width: 10px; height: 10px; border-radius: 2px; border: 1px solid rgba(255,255,255,0.35); background: rgba(255,255,255,0.06); }
        .pt-gt-3d-pad.left { left: 10px; }
        .pt-gt-3d-pad.right { right: 10px; }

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
      `}</style>

      {/* Top Toolbar */}
      <Focusable className="pt-gt-toolbar" flow-children="row">
        <Focusable className="pt-gt-devices" flow-children="row">
          {devices.map((dev) => (
            <Focusable key={dev.id}>
              <DialogButtonSecondary
                data-gamepad-id={dev.id}
                className={`pt-gt-pill${activeDevice?.id === dev.id ? " active" : ""}`}
                onClick={() => { if (!locked) setSelectedId(dev.id); }}
              >
                <FaGamepad size={11} />
                <span>{dev.name}</span>
                <span className="pt-gt-transport">{t(`gamepad.transport.${dev.transport}`)}</span>
              </DialogButtonSecondary>
            </Focusable>
          ))}
          <Focusable>
            <DialogButtonSecondary className="pt-gt-pill" onClick={() => { if (!locked) void refreshDevices(); }}>
              <FaSyncAlt size={10} />
              <span>{t("gamepad.refresh")}</span>
            </DialogButtonSecondary>
          </Focusable>
        </Focusable>
        <Focusable className="pt-gt-actions" flow-children="row">
          <span className="pt-gt-chip">
            <FaWaveSquare size={9} />
            {frame && frame.polling.hz > 0 ? `${Math.round(frame.polling.hz)} Hz` : "-"}
          </span>
          <span className="pt-gt-chip mint">
            {testedCount}/{buttonDescriptors.length}
          </span>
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
            <FaLock size={13} color="#7bdcc5" />
            <div>
              <div className="pt-gt-lock-title">{t("gamepad.lockedTitle")}</div>
              <div className="pt-gt-lock-hint">{t("gamepad.lockedHint")}</div>
            </div>
            <div className="pt-gt-unlock-track" aria-label={t("gamepad.unlockProgress")}>
              <div className="pt-gt-unlock-fill" style={{ width: `${Math.round(Math.max(holdProgress, metrics.unlockProgress) * 100)}%` }} />
            </div>
          </div>
          <button
            type="button"
            className="pt-gt-touch-exit"
            onPointerDown={(e) => { e.stopPropagation(); setGamepadLock(false); }}
            onClick={(e) => { e.stopPropagation(); setGamepadLock(false); }}
          >
            <FaLockOpen size={11} />
            <span>{t("gamepad.touchExit")}</span>
          </button>
        </Focusable>
      )}

      {error && <div className="pt-gt-card"><span className="pt-gt-card-sub">{error}</span></div>}
      {!loading && devices.length === 0 && (
        <div className="pt-gt-card pt-gt-empty">{t("gamepad.noDevices")}</div>
      )}

      {activeDevice && (
        <>
          {/* Row 1: Clean CAD Exterior Controller Model + 3D Gyroscope & Polling */}
          <div className="pt-gt-row">
            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title"><IconLabel icon={FaGamepad}>{t("gamepad.buttonsTitle")}</IconLabel></span>
                <span className="pt-gt-card-sub">{activeDevice.vid}:{activeDevice.pid} · {testedCount}/{buttonDescriptors.length}</span>
              </div>
              <div className="pt-gt-cad-wrap">
                <ControllerVectorStage
                  device={activeDevice}
                  buttons={liveButtons}
                  tested={metrics.testedButtons}
                  ls={metrics.ls}
                  rs={metrics.rs}
                  leftPad={metrics.leftPad}
                  rightPad={metrics.rightPad}
                  leftMotorOn={leftMotorOn}
                  rightMotorOn={rightMotorOn}
                  activeNames={activeNames}
                  testedCount={testedCount}
                  totalCount={buttonDescriptors.length}
                />
              </div>
            </div>

            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title"><IconLabel icon={FaCube}>{t("gamepad.gyroPollingTitle")}</IconLabel></span>
                <span className="pt-gt-card-sub">{imuAvailable ? t("gamepad.supported") : t("gamepad.unsupported")}</span>
              </div>
              <div className="pt-gt-3d-wrap">
                <Gyro3DViewer pitch={tilt.pitch} roll={tilt.roll} yaw={yawDeg} available={imuAvailable} />
                <div className="pt-gt-angle-strip">
                  <div className="pt-gt-stat-cell">
                    <span>{t("gamepad.pitch")}</span>
                    <strong>{imuAvailable && frame ? `${tilt.pitch.toFixed(1)}°` : "-"}</strong>
                    <small>{imuAvailable && frame ? `${frame.imu.gyro.x.toFixed(1)}°/s` : "-"}</small>
                  </div>
                  <div className="pt-gt-stat-cell">
                    <span>{t("gamepad.roll")}</span>
                    <strong>{imuAvailable && frame ? `${tilt.roll.toFixed(1)}°` : "-"}</strong>
                    <small>{imuAvailable && frame ? `${frame.imu.gyro.y.toFixed(1)}°/s` : "-"}</small>
                  </div>
                  <div className="pt-gt-stat-cell">
                    <span>{t("gamepad.yaw")}</span>
                    <strong>{imuAvailable && frame ? `${yawDeg.toFixed(1)}°` : "-"}</strong>
                    <small>{imuAvailable && frame ? `${frame.imu.gyro.z.toFixed(1)}°/s` : "-"}</small>
                  </div>
                </div>
                <div className="pt-gt-poll-strip">
                  <div className="pt-gt-stat-cell"><span>{t("gamepad.pollingRate")}</span><strong>{frame && frame.polling.hz > 0 ? `${frame.polling.hz.toFixed(1)} Hz` : "-"}</strong></div>
                  <div className="pt-gt-stat-cell"><span>{t("gamepad.interval")}</span><strong>{frame && frame.polling.interval_ms > 0 ? `${frame.polling.interval_ms.toFixed(2)} ms` : "-"}</strong></div>
                  <div className="pt-gt-stat-cell"><span>{t("gamepad.jitter")}</span><strong>{frame && frame.polling.packets > 2 ? `${frame.polling.jitter_ms.toFixed(2)} ms` : "-"}</strong></div>
                </div>
              </div>
            </div>
          </div>

          {/* Row 2: STL Side-Profile Trigger Animation + Teardown-Accurate LRA Motors */}
          <div className="pt-gt-row even">
            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title"><IconLabel icon={FaSlidersH}>{t("gamepad.triggersTitle")}</IconLabel></span>
                <span className="pt-gt-card-sub">{t("gamepad.peak")}: {Math.round(metrics.l2Peak * 100)}% / {Math.round(metrics.r2Peak * 100)}%</span>
              </div>
              <div className="pt-gt-trig-pair">
                <SideTriggerUnit label="L2" value={l2} peak={metrics.l2Peak} />
                <SideTriggerUnit label="R2" value={r2} peak={metrics.r2Peak} mirrored />
              </div>
            </div>

            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title"><IconLabel icon={FaBolt}>{t("gamepad.rumbleTitle")}</IconLabel></span>
                <span className="pt-gt-card-sub">{rumbleError ?? (activeDevice.capabilities.rumble ? t("gamepad.supported") : t("gamepad.unsupported"))}</span>
              </div>
              <div className="pt-gt-lra-pair">
                <TeardownLraMotor
                  side="left"
                  locationLabel={activeDevice.kind === "steam_deck" ? t("gamepad.lraLeftLoc") : t("gamepad.motorLeftLoc")}
                  firing={leftMotorOn}
                  onClick={() => { void runRumble("left", 0.75, 0.0, 280); }}
                />
                <TeardownLraMotor
                  side="right"
                  locationLabel={activeDevice.kind === "steam_deck" ? t("gamepad.lraRightLoc") : t("gamepad.motorRightLoc")}
                  firing={rightMotorOn}
                  onClick={() => { void runRumble("right", 0.0, 0.75, 280); }}
                />
              </div>
              <Focusable className="pt-gt-rumble-row" flow-children="row">
                <Focusable>
                  <DialogButtonSecondary className={`pt-gt-pill${rumbleBusy === "left" ? " active" : ""}`} onClick={() => { void runRumble("left", 0.75, 0.0, 280); }}>
                    {t("gamepad.rumbleLeft")}
                  </DialogButtonSecondary>
                </Focusable>
                <Focusable>
                  <DialogButtonSecondary className={`pt-gt-pill${rumbleBusy === "right" ? " active" : ""}`} onClick={() => { void runRumble("right", 0.0, 0.75, 280); }}>
                    {t("gamepad.rumbleRight")}
                  </DialogButtonSecondary>
                </Focusable>
                <Focusable>
                  <DialogButtonSecondary className={`pt-gt-pill${rumbleBusy === "both" ? " active" : ""}`} onClick={() => { void runRumble("both", 0.9, 0.9, 360); }}>
                    {t("gamepad.rumbleBoth")}
                  </DialogButtonSecondary>
                </Focusable>
                <Focusable>
                  <DialogButtonSecondary className={`pt-gt-pill${rumbleBusy === "pulse" ? " active" : ""}`} onClick={() => { void runRumble("pulse", 0.45, 0.45, 65); }}>
                    {t("gamepad.rumblePulse")}
                  </DialogButtonSecondary>
                </Focusable>
              </Focusable>
            </div>
          </div>

          {/* Row 3: Sticks (Deadzone + Circularity) + Touchpad Precision Tracking */}
          <div className="pt-gt-row">
            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title"><IconLabel icon={FaCrosshairs}>{t("gamepad.sticksTitle")}</IconLabel></span>
                <Focusable className="pt-gt-dz-bar" flow-children="row">
                  <span className="pt-gt-card-sub">{t("gamepad.deadzone")}</span>
                  {DEADZONE_PRESETS.map((dz) => (
                    <Focusable key={dz}>
                      <DialogButtonSecondary className={`pt-gt-pill${deadzone === dz ? " active" : ""}`} onClick={() => { if (!locked) setDeadzone(dz); }}>
                        {Math.round(dz * 100)}%
                      </DialogButtonSecondary>
                    </Focusable>
                  ))}
                </Focusable>
              </div>
              <div className="pt-gt-sticks">
                <StickDial
                  label="LS"
                  stats={metrics.ls}
                  deadzone={deadzone}
                  clicked={(liveButtons & HID_BTN.L3) !== 0}
                  touched={(liveButtons & HID_BTN.LS_CAP) !== 0}
                  showTouch={activeDevice.capabilities.stick_touch}
                />
                <StickDial
                  label="RS"
                  stats={metrics.rs}
                  deadzone={deadzone}
                  clicked={(liveButtons & HID_BTN.R3) !== 0}
                  touched={(liveButtons & HID_BTN.RS_CAP) !== 0}
                  showTouch={activeDevice.capabilities.stick_touch}
                />
              </div>
            </div>

            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title"><IconLabel icon={FaHandPointer}>{t("gamepad.touchpadTitle")}</IconLabel></span>
                <span className="pt-gt-card-sub">
                  {activeDevice.capabilities.dual_trackpads
                    ? t("gamepad.dualPads")
                    : activeDevice.capabilities.touchpad
                      ? t("gamepad.singlePad")
                      : t("gamepad.unsupported")}
                </span>
              </div>
              {activeDevice.capabilities.dual_trackpads ? (
                <div className="pt-gt-pads">
                  <TrackpadBox title={t("gamepad.leftPad")} pad={metrics.leftPad} showPressure={activeDevice.capabilities.touchpad_pressure} />
                  <TrackpadBox title={t("gamepad.rightPad")} pad={metrics.rightPad} showPressure={activeDevice.capabilities.touchpad_pressure} />
                </div>
              ) : activeDevice.capabilities.touchpad ? (
                <div className="pt-gt-pads single">
                  <TrackpadBox title={t("gamepad.centerPad")} pad={metrics.leftPad} showPressure={false} wide />
                </div>
              ) : (
                <div className="pt-gt-empty">{t("gamepad.noTouchpad")}</div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
