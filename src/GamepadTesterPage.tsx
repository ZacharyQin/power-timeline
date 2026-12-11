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
import type { GamepadDeviceInfo, GamepadLiveFrame } from "./types";

const ART = "http://127.0.0.1:1337/plugins/Power%20Timeline/dist";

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
  const h = 92;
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
            <circle cx={cx.toFixed(1)} cy={cy.toFixed(1)} r={pad.pressed ? "8" : "5.8"} fill={pad.pressed ? "rgba(230, 213, 138, 0.28)" : "rgba(123, 220, 197, 0.25)"} />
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
 * Interactive Hardware Stage:
 * - Steam Deck uses the real calibrated `front-hardware.webp` photorealistic base artwork
 *   aligned to the exact 292x118 coordinate system from QamHardwareStage.tsx, integrating:
 *   all 22 buttons, analog L2/R2 shoulder bars with peaks, dual sticks + capacitive touch,
 *   dual trackpads, rear grips, and clickable left/right grip motor ripple zones.
 * - External controllers render a sculpted industrial silhouette with matching shoulder triggers,
 *   grip motors, optional touchpad, and adaptive face labels.
 */
function HardwareModelStage({
  device,
  buttons,
  tested,
  ls,
  rs,
  l2,
  r2,
  l2Peak,
  r2Peak,
  leftPad,
  rightPad,
  rumbleBusy,
  onTriggerRumble,
}: {
  device: GamepadDeviceInfo;
  buttons: number;
  tested: number;
  ls: StickStats;
  rs: StickStats;
  l2: number;
  r2: number;
  l2Peak: number;
  r2Peak: number;
  leftPad: PadTrailState;
  rightPad: PadTrailState;
  rumbleBusy: string | null;
  onTriggerRumble: (tag: string, left: number, right: number, durationMs: number) => void;
}) {
  const isDeck = device.kind === "steam_deck";
  const labels = faceLabelsForKind(device.kind);
  const leftMotorOn = rumbleBusy === "left" || rumbleBusy === "both" || rumbleBusy === "pulse";
  const rightMotorOn = rumbleBusy === "right" || rumbleBusy === "both" || rumbleBusy === "pulse";
  const btnCls = (bit: number) =>
    (buttons & bit) !== 0 ? "pt-m-btn active" : (tested & bit) !== 0 ? "pt-m-btn tested" : "pt-m-btn";

  if (isDeck) {
    const l2Clamped = Math.max(0, Math.min(1, l2));
    const r2Clamped = Math.max(0, Math.min(1, r2));
    const l2Pk = Math.max(0, Math.min(1, l2Peak));
    const r2Pk = Math.max(0, Math.min(1, r2Peak));
    const lsActive = Math.hypot(ls.x, ls.y) > 0.03 || (buttons & (HID_BTN.L3 | HID_BTN.LS_CAP)) !== 0;
    const rsActive = Math.hypot(rs.x, rs.y) > 0.03 || (buttons & (HID_BTN.R3 | HID_BTN.RS_CAP)) !== 0;

    return (
      <div className="pt-gt-deck-stage">
        <img
          className="pt-gt-deck-img"
          src={`${ART}/front-hardware.webp`}
          alt="Steam Deck"
          draggable={false}
        />
        <svg viewBox="0 -18 292 142" className="pt-gt-deck-svg" role="img" aria-label={device.name}>
          {/* Top Analog Triggers (L2 / R2) integrated directly over shoulder contours */}
          <g className={`pt-m-trig${l2Clamped > 0.01 ? " active" : ""}`}>
            <rect x="8" y="-12" width="44" height="6.5" rx="3.2" fill="rgba(8,13,20,0.88)" stroke={l2Clamped > 0.01 ? "#62d9f5" : "rgba(255,255,255,0.22)"} strokeWidth="0.9" />
            <rect x="8.8" y="-11.2" width={(42.4 * l2Clamped).toFixed(1)} height="4.9" rx="2.4" fill="#62d9f5" />
            {l2Pk > 0.01 && <rect x={(8.8 + 41.4 * l2Pk).toFixed(1)} y="-11.8" width="1.2" height="6.1" rx="0.6" fill="#e6d58a" />}
            <text x="30" y="-13.6" textAnchor="middle" className="pt-m-trig-txt">L2 {Math.round(l2Clamped * 100)}%</text>
          </g>
          <g className={`pt-m-trig${r2Clamped > 0.01 ? " active" : ""}`}>
            <rect x="240" y="-12" width="44" height="6.5" rx="3.2" fill="rgba(8,13,20,0.88)" stroke={r2Clamped > 0.01 ? "#62d9f5" : "rgba(255,255,255,0.22)"} strokeWidth="0.9" />
            <rect x={(283.2 - 42.4 * r2Clamped).toFixed(1)} y="-11.2" width={(42.4 * r2Clamped).toFixed(1)} height="4.9" rx="2.4" fill="#62d9f5" />
            {r2Pk > 0.01 && <rect x={(282.2 - 41.4 * r2Pk).toFixed(1)} y="-11.8" width="1.2" height="6.1" rx="0.6" fill="#e6d58a" />}
            <text x="262" y="-13.6" textAnchor="middle" className="pt-m-trig-txt">R2 {Math.round(r2Clamped * 100)}%</text>
          </g>

          {/* L1 / R1 Shoulder Bumpers */}
          <g className={btnCls(HID_BTN.L1)}>
            <rect x="56" y="-11.5" width="22" height="5.8" rx="2.6" />
            <text x="67" y="-13.6" textAnchor="middle" className="pt-m-lbl">L1</text>
          </g>
          <g className={btnCls(HID_BTN.R1)}>
            <rect x="214" y="-11.5" width="22" height="5.8" rx="2.6" />
            <text x="225" y="-13.6" textAnchor="middle" className="pt-m-lbl">R1</text>
          </g>

          {/* Rear Paddles (L4 / L5 / R4 / R5) on outer grip edges */}
          {[
            ["L4", HID_BTN.L4, 1.5, 48],
            ["L5", HID_BTN.L5, 3.5, 62],
            ["R4", HID_BTN.R4, 275.5, 48],
            ["R5", HID_BTN.R5, 273.5, 62],
          ].map(([id, bit, x, y]) => (
            <g key={String(id)} className={`${btnCls(Number(bit))} rear`}>
              <rect x={Number(x)} y={Number(y)} width="15" height="10.5" rx="3" strokeDasharray="2.4 1.5" />
              <text x={Number(x) + 7.5} y={Number(y) + 7.4} textAnchor="middle" className="pt-m-lbl">{id}</text>
            </g>
          ))}

          {/* Calibrated D-Pad (matches front-hardware.webp) */}
          <rect className={btnCls(HID_BTN.DU)} x="16.2" y="11.2" width="4.8" height="7.2" rx="1.2" />
          <rect className={btnCls(HID_BTN.DD)} x="16.2" y="23.8" width="4.8" height="7.2" rx="1.2" />
          <rect className={btnCls(HID_BTN.DL)} x="8.8" y="18.6" width="7.2" height="4.8" rx="1.2" />
          <rect className={btnCls(HID_BTN.DR)} x="21.2" y="18.6" width="7.2" height="4.8" rx="1.2" />

          {/* Calibrated ABXY */}
          <circle className={btnCls(HID_BTN.Y)} cx="273.5" cy="13.5" r="4.1" />
          <circle className={btnCls(HID_BTN.B)} cx="281.5" cy="21.5" r="4.1" />
          <circle className={btnCls(HID_BTN.A)} cx="273.5" cy="29.5" r="4.1" />
          <circle className={btnCls(HID_BTN.X)} cx="265.5" cy="21.5" r="4.1" />

          {/* Calibrated System Buttons */}
          <rect className={btnCls(HID_BTN.VIEW)} x="30.5" y="8.2" width="8.5" height="3.8" rx="1.9" />
          <rect className={btnCls(HID_BTN.MENU)} x="253" y="8.2" width="8.5" height="3.8" rx="1.9" />
          <rect className={btnCls(HID_BTN.STEAM)} x="44" y="79.5" width="12.5" height="5.2" rx="2.5" />
          <rect className={btnCls(HID_BTN.QAM)} x="235.5" y="79.5" width="12.5" height="5.2" rx="2.5" />

          {/* Calibrated Left & Right Sticks: (46.7, 26.2) & (245.3, 26.2) */}
          <g>
            <circle
              cx="46.7"
              cy="26.2"
              r="10.4"
              fill="none"
              stroke={(buttons & HID_BTN.LS_CAP) ? "#62d9f5" : lsActive ? "rgba(123,220,197,0.7)" : "rgba(255,255,255,0.22)"}
              strokeWidth={(buttons & HID_BTN.LS_CAP) ? "1.6" : "1"}
            />
            <circle
              cx={(46.7 + ls.x * 5.6).toFixed(1)}
              cy={(26.2 + ls.y * 5.6).toFixed(1)}
              r={(buttons & HID_BTN.L3) ? "4.6" : "3.5"}
              className={btnCls(HID_BTN.L3)}
            />
          </g>
          <g>
            <circle
              cx="245.3"
              cy="26.2"
              r="10.4"
              fill="none"
              stroke={(buttons & HID_BTN.RS_CAP) ? "#62d9f5" : rsActive ? "rgba(123,220,197,0.7)" : "rgba(255,255,255,0.22)"}
              strokeWidth={(buttons & HID_BTN.RS_CAP) ? "1.6" : "1"}
            />
            <circle
              cx={(245.3 + rs.x * 5.6).toFixed(1)}
              cy={(26.2 + rs.y * 5.6).toFixed(1)}
              r={(buttons & HID_BTN.R3) ? "4.6" : "3.5"}
              className={btnCls(HID_BTN.R3)}
            />
          </g>

          {/* Calibrated Dual Trackpads: (28.5, 42.5) & (232.5, 42.5) 31x31 */}
          <g>
            <rect
              x="28.5"
              y="42.5"
              width="31"
              height="31"
              rx="4.5"
              fill={leftPad.pressed ? "rgba(230,213,138,0.2)" : leftPad.touched ? "rgba(123,220,197,0.16)" : "rgba(255,255,255,0.03)"}
              stroke={leftPad.pressed ? "#e6d58a" : leftPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.2)"}
              strokeWidth="1.1"
            />
            {(leftPad.touched || leftPad.pressed) && (
              <circle
                cx={(28.5 + leftPad.x * 31).toFixed(1)}
                cy={(42.5 + leftPad.y * 31).toFixed(1)}
                r={leftPad.pressed ? "4" : "3"}
                fill={leftPad.pressed ? "#e6d58a" : "#7bdcc5"}
              />
            )}
          </g>
          <g>
            <rect
              x="232.5"
              y="42.5"
              width="31"
              height="31"
              rx="4.5"
              fill={rightPad.pressed ? "rgba(230,213,138,0.2)" : rightPad.touched ? "rgba(123,220,197,0.16)" : "rgba(255,255,255,0.03)"}
              stroke={rightPad.pressed ? "#e6d58a" : rightPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.2)"}
              strokeWidth="1.1"
            />
            {(rightPad.touched || rightPad.pressed) && (
              <circle
                cx={(232.5 + rightPad.x * 31).toFixed(1)}
                cy={(42.5 + rightPad.y * 31).toFixed(1)}
                r={rightPad.pressed ? "4" : "3"}
                fill={rightPad.pressed ? "#e6d58a" : "#7bdcc5"}
              />
            )}
          </g>

          {/* Integrated Left & Right Grip LRA Motor Hotspots (clickable + live ripple) */}
          <g
            className={`pt-m-motor${leftMotorOn ? " firing" : ""}`}
            onClick={() => onTriggerRumble("left", 0.75, 0.0, 280)}
          >
            <circle cx="23" cy="92" r="14" className="pt-m-ripple r2" />
            <circle cx="23" cy="92" r="10" className="pt-m-ripple r1" />
            <circle cx="23" cy="92" r="7.2" className="pt-m-motor-core" />
            <path d="M23.6 88.2 L20.6 92.2 H23.0 L22.2 95.8 L25.4 91.6 H23.0 Z" fill={leftMotorOn ? "#091218" : "#7bdcc5"} />
          </g>
          <g
            className={`pt-m-motor${rightMotorOn ? " firing" : ""}`}
            onClick={() => onTriggerRumble("right", 0.0, 0.75, 280)}
          >
            <circle cx="269" cy="92" r="14" className="pt-m-ripple r2" />
            <circle cx="269" cy="92" r="10" className="pt-m-ripple r1" />
            <circle cx="269" cy="92" r="7.2" className="pt-m-motor-core" />
            <path d="M269.6 88.2 L266.6 92.2 H269.0 L268.2 95.8 L271.4 91.6 H269.0 Z" fill={rightMotorOn ? "#091218" : "#7bdcc5"} />
          </g>
        </svg>
      </div>
    );
  }

  // Sculpted external controller silhouette (DualSense / DualShock / Xbox / Switch / Generic)
  const l2Clamped = Math.max(0, Math.min(1, l2));
  const r2Clamped = Math.max(0, Math.min(1, r2));
  return (
    <div className="pt-gt-ext-stage">
      <svg viewBox="0 -14 340 162" className="pt-gt-ext-svg" role="img" aria-label={device.name}>
        <defs>
          <linearGradient id="pt-ext-shell" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgba(34, 44, 58, 0.92)" />
            <stop offset="100%" stopColor="rgba(12, 17, 25, 0.96)" />
          </linearGradient>
        </defs>
        {/* Shoulder L2 / R2 analog bars */}
        <g>
          <rect x="64" y="-8" width="52" height="7" rx="3.5" fill="rgba(8,13,20,0.88)" stroke={l2Clamped > 0.01 ? "#62d9f5" : "rgba(255,255,255,0.2)"} strokeWidth="0.9" />
          <rect x="65" y="-7" width={(50 * l2Clamped).toFixed(1)} height="5" rx="2.5" fill="#62d9f5" />
          <text x="90" y="-10" textAnchor="middle" className="pt-m-trig-txt">L2 {Math.round(l2Clamped * 100)}%</text>
          <rect x="224" y="-8" width="52" height="7" rx="3.5" fill="rgba(8,13,20,0.88)" stroke={r2Clamped > 0.01 ? "#62d9f5" : "rgba(255,255,255,0.2)"} strokeWidth="0.9" />
          <rect x={(275 - 50 * r2Clamped).toFixed(1)} y="-7" width={(50 * r2Clamped).toFixed(1)} height="5" rx="2.5" fill="#62d9f5" />
          <text x="250" y="-10" textAnchor="middle" className="pt-m-trig-txt">R2 {Math.round(r2Clamped * 100)}%</text>
        </g>
        {/* L1 / R1 */}
        <rect x="74" y="4" width="40" height="7" rx="3.5" className={btnCls(HID_BTN.L1)} />
        <rect x="226" y="4" width="40" height="7" rx="3.5" className={btnCls(HID_BTN.R1)} />
        {/* Sculpted Shell */}
        <path
          d="M84 14 C56 14 40 44 35 94 C32 128 50 144 72 138 C94 132 108 106 124 102 L216 102 C232 106 246 132 268 138 C290 144 308 128 305 94 C300 44 284 14 256 14 Z"
          fill="url(#pt-ext-shell)"
          stroke="rgba(255,255,255,0.18)"
          strokeWidth="1.5"
        />
        {/* Integrated Grip Motor Hotspots */}
        <g className={`pt-m-motor${leftMotorOn ? " firing" : ""}`} onClick={() => onTriggerRumble("left", 0.75, 0.0, 280)}>
          <circle cx="62" cy="112" r="15" className="pt-m-ripple r2" />
          <circle cx="62" cy="112" r="10.5" className="pt-m-ripple r1" />
          <circle cx="62" cy="112" r="7.5" className="pt-m-motor-core" />
          <path d="M62.6 108.2 L59.6 112.2 H62.0 L61.2 115.8 L64.4 111.6 H62.0 Z" fill={leftMotorOn ? "#091218" : "#7bdcc5"} />
        </g>
        <g className={`pt-m-motor${rightMotorOn ? " firing" : ""}`} onClick={() => onTriggerRumble("right", 0.0, 0.75, 280)}>
          <circle cx="278" cy="112" r="15" className="pt-m-ripple r2" />
          <circle cx="278" cy="112" r="10.5" className="pt-m-ripple r1" />
          <circle cx="278" cy="112" r="7.5" className="pt-m-motor-core" />
          <path d="M278.6 108.2 L275.6 112.2 H278.0 L277.2 115.8 L280.4 111.6 H278.0 Z" fill={rightMotorOn ? "#091218" : "#7bdcc5"} />
        </g>
        {/* Optional Center Touchpad */}
        {device.capabilities.touchpad && (
          <g transform="translate(132, 20)">
            <rect x="0" y="0" width="76" height="36" rx="6" fill="rgba(6,9,14,0.68)" stroke={leftPad.pressed ? "#e6d58a" : leftPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.2)"} strokeWidth="1.2" />
            {(leftPad.touched || leftPad.pressed) && (
              <circle cx={(6 + leftPad.x * 64).toFixed(1)} cy={(6 + leftPad.y * 24).toFixed(1)} r="3.6" fill={leftPad.pressed ? "#e6d58a" : "#7bdcc5"} />
            )}
          </g>
        )}
        {/* System Buttons */}
        <rect x="116" y="34" width="11" height="6.5" rx="3" className={btnCls(HID_BTN.VIEW)} />
        <circle cx="170" cy="70" r="7.5" className={btnCls(HID_BTN.STEAM)} />
        <rect x="213" y="34" width="11" height="6.5" rx="3" className={btnCls(HID_BTN.MENU)} />
        {/* D-Pad */}
        <g transform="translate(86, 52)">
          <rect x="-5" y="-15" width="10" height="10" rx="2" className={btnCls(HID_BTN.DU)} />
          <rect x="-5" y="5" width="10" height="10" rx="2" className={btnCls(HID_BTN.DD)} />
          <rect x="-15" y="-5" width="10" height="10" rx="2" className={btnCls(HID_BTN.DL)} />
          <rect x="5" y="-5" width="10" height="10" rx="2" className={btnCls(HID_BTN.DR)} />
        </g>
        {/* ABXY */}
        <g transform="translate(254, 52)">
          <circle cx="0" cy="-12" r="6.5" className={btnCls(HID_BTN.Y)} /><text x="0" y="-9.5" textAnchor="middle" className="pt-m-lbl">{labels.y}</text>
          <circle cx="0" cy="12" r="6.5" className={btnCls(HID_BTN.A)} /><text x="0" y="14.5" textAnchor="middle" className="pt-m-lbl">{labels.a}</text>
          <circle cx="-12" cy="0" r="6.5" className={btnCls(HID_BTN.X)} /><text x="-12" y="2.5" textAnchor="middle" className="pt-m-lbl">{labels.x}</text>
          <circle cx="12" cy="0" r="6.5" className={btnCls(HID_BTN.B)} /><text x="12" y="2.5" textAnchor="middle" className="pt-m-lbl">{labels.b}</text>
        </g>
        {/* Sticks */}
        <g transform="translate(128, 80)">
          <circle cx="0" cy="0" r="14" fill="rgba(255,255,255,0.04)" stroke="rgba(255,255,255,0.2)" strokeWidth="1.2" />
          <circle cx={(ls.x * 6.5).toFixed(1)} cy={(ls.y * 6.5).toFixed(1)} r="7.5" className={btnCls(HID_BTN.L3)} />
        </g>
        <g transform="translate(212, 80)">
          <circle cx="0" cy="0" r="14" fill="rgba(255,255,255,0.04)" stroke="rgba(255,255,255,0.2)" strokeWidth="1.2" />
          <circle cx={(rs.x * 6.5).toFixed(1)} cy={(rs.y * 6.5).toFixed(1)} r="7.5" className={btnCls(HID_BTN.R3)} />
        </g>
      </svg>
    </div>
  );
}

/**
 * Intuitive 3D Handheld Attitude Model:
 * Renders a 3D perspective Steam Deck / controller slab with thickness, screen bezel,
 * grips, and XYZ spatial axes that physically tilts and rotates in real time.
 */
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

  // Manage live backend input stream lifecycle cleanly.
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

  // Subscribe to backend gamepad_state stream.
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
  const l2 = frame?.triggers.l2 ?? 0;
  const r2 = frame?.triggers.r2 ?? 0;
  const imuAvailable = Boolean(activeDevice?.capabilities.gyro || frame?.imu.available);
  const tilt = useMemo(
    () => imuTiltDeg(frame?.imu.accel ?? { x: 0, y: 0, z: 1 }),
    [frame?.imu.accel],
  );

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
        .pt-gt-root { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
        .pt-gt-toolbar {
          display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
          gap: 6px 8px; padding: 7px 10px; border-radius: 10px;
          background: linear-gradient(180deg, rgba(255,255,255,0.044), rgba(255,255,255,0.022));
          border: 1px solid var(--pt-border);
        }
        .pt-gt-devices, .pt-gt-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-width: 0; }
        .pt-fullpage .pt-page-frame button.pt-gt-pill.DialogButton,
        .pt-fullpage .pt-page-frame button.pt-gt-pill.DialogButton:enabled {
          box-sizing: border-box !important; width: auto !important; min-width: 0 !important;
          min-height: 26px !important; height: 26px !important; padding: 0 9px !important;
          font-size: 10px !important; line-height: 24px !important; font-weight: 700 !important;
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
          flex-wrap: wrap; gap: 8px; padding: 8px 11px; border-radius: 10px;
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

        /* 2x2 Flagship Workbench Grid */
        .pt-gt-row { display: grid; grid-template-columns: minmax(0, 1.42fr) minmax(0, 1fr); gap: 8px; min-width: 0; }
        @container pt-scroll (max-width: 700px) {
          .pt-gt-row { grid-template-columns: minmax(0, 1fr); }
        }
        .pt-gt-card {
          border-radius: 11px; padding: 9px 11px; min-width: 0; box-sizing: border-box;
          background: linear-gradient(180deg, rgba(255,255,255,0.045), rgba(255,255,255,0.02));
          border: 1px solid var(--pt-border); display: flex; flex-direction: column; gap: 8px;
        }
        .pt-gt-card.hero {
          background:
            radial-gradient(360px 180px at 50% 42%, rgba(98,217,245,0.08), transparent 70%),
            linear-gradient(180deg, rgba(255,255,255,0.05), rgba(255,255,255,0.02));
        }
        .pt-gt-card-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
        .pt-gt-card-title { font-size: 11px; font-weight: 800; color: #fff; display: inline-flex; align-items: center; gap: 6px; }
        .pt-gt-card-title svg { color: var(--pt-mint); }
        .pt-gt-card-sub { font-size: 9.5px; color: var(--pt-muted); font-weight: 650; }

        /* Real Steam Deck Photo Stage */
        .pt-gt-deck-stage {
          position: relative; width: 100%; max-width: 560px; margin: 0 auto;
          aspect-ratio: 292 / 142; user-select: none;
        }
        .pt-gt-deck-img {
          position: absolute; left: 0; top: 12.676%; width: 100%; height: 83.099%;
          object-fit: fill; pointer-events: none;
          filter: drop-shadow(0 8px 18px rgba(0, 0, 0, 0.55));
        }
        .pt-gt-deck-svg { position: absolute; inset: 0; width: 100%; height: 100%; display: block; overflow: visible; }
        .pt-gt-ext-stage { width: 100%; max-width: 500px; margin: 0 auto; }
        .pt-gt-ext-svg { width: 100%; max-height: 224px; display: block; overflow: visible; }

        .pt-m-btn { fill: rgba(255,255,255,0.07); stroke: rgba(255,255,255,0.22); stroke-width: 0.9; transition: fill 45ms, stroke 45ms; }
        .pt-m-btn.rear rect, rect.pt-m-btn.rear { fill: rgba(8,13,20,0.72); stroke: rgba(123,220,197,0.34); }
        .pt-m-btn.tested, .pt-m-btn.tested rect { fill: rgba(98,217,245,0.24); stroke: #62d9f5; }
        .pt-m-btn.active, .pt-m-btn.active rect { fill: #7bdcc5; stroke: #ffffff; stroke-width: 1.2; }
        .pt-m-lbl { font-size: 5.8px; font-weight: 800; fill: #eef3f8; pointer-events: none; }
        .pt-m-trig-txt { font-size: 5.8px; font-weight: 800; fill: #8ee2f8; pointer-events: none; }

        /* Integrated Grip Motor Hotspots */
        .pt-m-motor { cursor: pointer; }
        .pt-m-motor-core { fill: rgba(10,16,24,0.82); stroke: rgba(123,220,197,0.58); stroke-width: 1.1; transition: fill 90ms, stroke 90ms; }
        .pt-m-motor:hover .pt-m-motor-core { fill: rgba(123,220,197,0.24); stroke: #7bdcc5; }
        .pt-m-motor.firing .pt-m-motor-core { fill: #7bdcc5; stroke: #ffffff; }
        .pt-m-ripple { fill: none; stroke: rgba(123,220,197,0.55); stroke-width: 1; opacity: 0; pointer-events: none; }
        @keyframes pt-gt-pulse-ring {
          0% { opacity: 0.9; transform: scale(0.75); }
          100% { opacity: 0; transform: scale(1.45); }
        }
        .pt-m-motor.firing .pt-m-ripple { transform-box: fill-box; transform-origin: center; animation: pt-gt-pulse-ring 420ms ease-out infinite; }
        .pt-m-motor.firing .pt-m-ripple.r2 { animation-delay: 140ms; }

        /* Stage Footer: Compact Button Micro-Strip + Integrated Motor Bar */
        .pt-gt-stage-foot {
          display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
          gap: 6px 10px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,0.07);
        }
        .pt-gt-micro-keys { display: flex; flex-wrap: wrap; gap: 3px; flex: 1 1 280px; }
        .pt-gt-key-pill {
          min-width: 22px; padding: 1.5px 4.5px; border-radius: 5px; text-align: center;
          font-size: 8.2px; font-weight: 800; color: #7e90a6;
          background: rgba(6,9,14,0.48); border: 1px solid rgba(255,255,255,0.08);
        }
        .pt-gt-key-pill.tested { color: var(--pt-cyan); border-color: rgba(98,217,245,0.44); background: rgba(98,217,245,0.1); }
        .pt-gt-key-pill.active { color: #071216; border-color: #7bdcc5; background: #7bdcc5; box-shadow: 0 0 7px rgba(123,220,197,0.55); }
        .pt-gt-rumble-row { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; }
        .pt-gt-rumble-lbl { display: inline-flex; align-items: center; gap: 4px; font-size: 9px; font-weight: 750; color: var(--pt-muted); margin-right: 2px; }
        .pt-gt-rumble-lbl svg { color: var(--pt-gold); }

        /* 3D Gyroscope Attitude Stage */
        .pt-gt-3d-wrap {
          display: flex; flex-direction: column; gap: 8px; flex: 1 1 auto; justify-content: space-between;
        }
        .pt-gt-3d-scene {
          position: relative; height: 146px; display: flex; align-items: center; justify-content: center;
          perspective: 360px; overflow: hidden; border-radius: 9px;
          background:
            radial-gradient(140px 80px at 50% 55%, rgba(98,217,245,0.12), transparent 72%),
            rgba(6,9,14,0.55);
          border: 1px solid rgba(255,255,255,0.07);
        }
        .pt-gt-3d-scene.dim { opacity: 0.45; }
        .pt-gt-3d-ring {
          position: absolute; width: 126px; height: 126px; border-radius: 50%;
          border: 1px dashed rgba(98,217,245,0.22); pointer-events: none;
        }
        .pt-gt-3d-body {
          position: relative; width: 132px; height: 60px;
          transform-style: preserve-3d; transition: transform 45ms linear;
        }
        .pt-gt-3d-face {
          position: absolute; box-sizing: border-box;
          border: 1px solid rgba(123,220,197,0.65); border-radius: 9px;
        }
        .pt-gt-3d-face.front {
          inset: 0; transform: translateZ(9px);
          background: linear-gradient(135deg, rgba(26,38,52,0.95), rgba(11,17,26,0.96));
          box-shadow: inset 0 0 14px rgba(123,220,197,0.16);
        }
        .pt-gt-3d-face.back {
          inset: 0; transform: rotateY(180deg) translateZ(9px);
          background: rgba(10,15,22,0.92); border-color: rgba(98,217,245,0.45);
        }
        .pt-gt-3d-face.top {
          left: 4px; right: 4px; top: 21px; height: 18px; border-radius: 4px;
          transform: rotateX(90deg) translateZ(30px);
          background: linear-gradient(90deg, rgba(98,217,245,0.38), rgba(20,29,40,0.9) 24%, rgba(20,29,40,0.9) 76%, rgba(98,217,245,0.38));
        }
        .pt-gt-3d-face.bottom {
          left: 4px; right: 4px; top: 21px; height: 18px; border-radius: 4px;
          transform: rotateX(-90deg) translateZ(30px);
          background: rgba(9,13,20,0.92); border-color: rgba(255,255,255,0.2);
        }
        .pt-gt-3d-screen {
          position: absolute; left: 32px; right: 32px; top: 8px; bottom: 8px; border-radius: 4px;
          background: linear-gradient(145deg, rgba(98,217,245,0.22), rgba(123,220,197,0.08));
          border: 1px solid rgba(98,217,245,0.48);
        }
        .pt-gt-3d-stick {
          position: absolute; top: 14px; width: 11px; height: 11px; border-radius: 50%;
          border: 1.5px solid #7bdcc5; background: rgba(123,220,197,0.22);
        }
        .pt-gt-3d-stick.left { left: 12px; }
        .pt-gt-3d-stick.right { right: 12px; }
        .pt-gt-3d-pad {
          position: absolute; bottom: 11px; width: 11px; height: 11px; border-radius: 2.5px;
          border: 1px solid rgba(255,255,255,0.35); background: rgba(255,255,255,0.06);
        }
        .pt-gt-3d-pad.left { left: 12px; }
        .pt-gt-3d-pad.right { right: 12px; }
        .pt-gt-3d-shadow {
          position: absolute; bottom: 16px; width: 112px; height: 14px; border-radius: 50%;
          background: radial-gradient(ellipse at center, rgba(123,220,197,0.24), transparent 72%);
          filter: blur(2px); pointer-events: none;
        }

        .pt-gt-angle-strip, .pt-gt-poll-strip { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5px; }
        .pt-gt-stat-cell {
          border-radius: 7px; padding: 5px 7px; background: rgba(6,9,14,0.46);
          border: 1px solid rgba(255,255,255,0.07); display: flex; flex-direction: column; gap: 1px;
        }
        .pt-gt-stat-cell span { font-size: 8.2px; color: var(--pt-muted); font-weight: 700; }
        .pt-gt-stat-cell strong { font-size: 10.5px; color: #eef3f8; font-weight: 800; }
        .pt-gt-stat-cell small { font-size: 8.2px; color: var(--pt-cyan); font-weight: 700; }

        /* Sticks */
        .pt-gt-dz-bar { display: inline-flex; align-items: center; gap: 3px; }
        .pt-gt-sticks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
        @container pt-scroll (max-width: 560px) {
          .pt-gt-sticks { grid-template-columns: minmax(0, 1fr); }
        }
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
        .pt-gt-dial-svg { width: 92px; height: 92px; flex: 0 0 92px; display: block; }
        .pt-gt-stick-metrics { flex: 1 1 auto; display: flex; flex-direction: column; gap: 2.5px; min-width: 0; }
        .pt-gt-kv { display: flex; justify-content: space-between; gap: 4px; font-size: 9px; color: var(--pt-muted); }
        .pt-gt-kv strong { color: #eef3f8; font-weight: 750; }
        .pt-gt-kv strong.mint { color: var(--pt-mint); }
        .pt-gt-kv strong.amber { color: var(--pt-amber); }
        .pt-gt-kv strong.muted { color: var(--pt-muted); }

        /* Touchpads */
        .pt-gt-pads { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; flex: 1 1 auto; }
        .pt-gt-pads.single { grid-template-columns: minmax(0, 1fr); }
        .pt-gt-pad-box {
          border-radius: 8px; padding: 7px 8px; background: rgba(6,9,14,0.44);
          border: 1px solid rgba(255,255,255,0.07); display: flex; flex-direction: column; gap: 5px;
          justify-content: space-between;
        }
        .pt-gt-pad-box.active { border-color: rgba(123,220,197,0.45); }
        .pt-gt-pad-box.pressed { border-color: rgba(230,213,138,0.65); }
        .pt-gt-pad-head { display: flex; justify-content: space-between; align-items: center; font-size: 9.5px; font-weight: 750; color: var(--pt-text-2); }
        .pt-gt-pad-svg { width: 100%; max-height: 82px; display: block; }
        .pt-gt-pad-svg.wide { max-height: 88px; }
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
                onClick={() => {
                  if (!locked) setSelectedId(dev.id);
                }}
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

      {/* Lock Mode Banner & Input Shield */}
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
            onPointerDown={(e) => {
              e.stopPropagation();
              setGamepadLock(false);
            }}
            onClick={(e) => {
              e.stopPropagation();
              setGamepadLock(false);
            }}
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
          {/* Row 1: Photorealistic Hardware Stage (Buttons + Triggers + Grip Motors) + 3D Gyroscope */}
          <div className="pt-gt-row">
            <div className="pt-gt-card hero">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title"><IconLabel icon={FaGamepad}>{t("gamepad.stageTitle")}</IconLabel></span>
                <span className="pt-gt-card-sub">
                  {activeDevice.vid}:{activeDevice.pid} · {testedCount}/{buttonDescriptors.length}
                  {rumbleError ? ` · ${rumbleError}` : ""}
                </span>
              </div>
              <HardwareModelStage
                device={activeDevice}
                buttons={liveButtons}
                tested={metrics.testedButtons}
                ls={metrics.ls}
                rs={metrics.rs}
                l2={l2}
                r2={r2}
                l2Peak={metrics.l2Peak}
                r2Peak={metrics.r2Peak}
                leftPad={metrics.leftPad}
                rightPad={metrics.rightPad}
                rumbleBusy={rumbleBusy}
                onTriggerRumble={runRumble}
              />
              <div className="pt-gt-stage-foot">
                <div className="pt-gt-micro-keys">
                  {buttonDescriptors.map((desc) => {
                    const isActive = (liveButtons & desc.bit) !== 0;
                    const isTested = (metrics.testedButtons & desc.bit) !== 0;
                    return (
                      <span
                        key={desc.id}
                        data-btn={desc.id}
                        className={`pt-gt-key-pill${isActive ? " active" : isTested ? " tested" : ""}`}
                      >
                        {desc.label}
                      </span>
                    );
                  })}
                </div>
                <Focusable className="pt-gt-rumble-row" flow-children="row">
                  <span className="pt-gt-rumble-lbl"><FaBolt size={9} />{t("gamepad.rumbleTitle")}</span>
                  <Focusable>
                    <DialogButtonSecondary
                      className={`pt-gt-pill${rumbleBusy === "left" ? " active" : ""}`}
                      onClick={() => { void runRumble("left", 0.75, 0.0, 280); }}
                    >
                      {t("gamepad.rumbleLeft")}
                    </DialogButtonSecondary>
                  </Focusable>
                  <Focusable>
                    <DialogButtonSecondary
                      className={`pt-gt-pill${rumbleBusy === "right" ? " active" : ""}`}
                      onClick={() => { void runRumble("right", 0.0, 0.75, 280); }}
                    >
                      {t("gamepad.rumbleRight")}
                    </DialogButtonSecondary>
                  </Focusable>
                  <Focusable>
                    <DialogButtonSecondary
                      className={`pt-gt-pill${rumbleBusy === "both" ? " active" : ""}`}
                      onClick={() => { void runRumble("both", 0.9, 0.9, 360); }}
                    >
                      {t("gamepad.rumbleBoth")}
                    </DialogButtonSecondary>
                  </Focusable>
                  <Focusable>
                    <DialogButtonSecondary
                      className={`pt-gt-pill${rumbleBusy === "pulse" ? " active" : ""}`}
                      onClick={() => { void runRumble("pulse", 0.45, 0.45, 65); }}
                    >
                      {t("gamepad.rumblePulse")}
                    </DialogButtonSecondary>
                  </Focusable>
                </Focusable>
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

          {/* Row 2: Sticks (Deadzone + Circularity) + Touchpad Precision Tracking */}
          <div className="pt-gt-row">
            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title"><IconLabel icon={FaCrosshairs}>{t("gamepad.sticksTitle")}</IconLabel></span>
                <Focusable className="pt-gt-dz-bar" flow-children="row">
                  <span className="pt-gt-card-sub">{t("gamepad.deadzone")}</span>
                  {DEADZONE_PRESETS.map((dz) => (
                    <Focusable key={dz}>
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
