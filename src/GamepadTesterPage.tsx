import { DialogButton, DialogButtonSecondary, Focusable } from "@decky/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FaCompass, FaGamepad, FaLock, FaLockOpen, FaRedo, FaSyncAlt, FaWaveSquare } from "react-icons/fa";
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
  UNLOCK_HOLD_MS,
  setGamepadLock,
  subscribeGamepadFrames,
  useGamepadLock,
  type ButtonDescriptor,
  type PadTrailState,
  type StickStats,
  type TesterSessionMetrics,
} from "./gamepadTesterState";
import { t, useLocale } from "./i18n";
import { HID_BTN } from "./qamHardwareState";
import type { GamepadDeviceInfo, GamepadLiveFrame } from "./types";

function fmtSigned(v: number): string {
  return `${v >= 0 ? "+" : ""}${v.toFixed(3)}`;
}

function fmtPct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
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
          <rect x="18" y="18" width="92" height="92" rx="4" fill="rgba(6, 9, 14, 0.5)" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
          <line x1="64" y1="12" x2="64" y2="116" stroke="rgba(255,255,255,0.09)" strokeWidth="1" />
          <line x1="12" y1="64" x2="116" y2="64" stroke="rgba(255,255,255,0.09)" strokeWidth="1" />
          <circle cx={cx} cy={cy} r={rUnit} fill="none" stroke="rgba(98, 217, 245, 0.34)" strokeWidth="1.2" />
          <circle cx={cx} cy={cy} r={dzR} fill={outsideDz ? "rgba(123, 220, 197, 0.05)" : "rgba(123, 220, 197, 0.14)"} stroke="rgba(123, 220, 197, 0.58)" strokeDasharray="3 2" strokeWidth="1.1" />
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
  const w = wide ? 156 : 96;
  const h = 88;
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
        <rect x="4" y="4" width={w - 8} height={h - 8} rx="8" fill="rgba(6, 9, 14, 0.56)" stroke={pad.pressed ? "#e6d58a" : pad.touched ? "#7bdcc5" : "rgba(255,255,255,0.12)"} strokeWidth="1.2" />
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

function ControllerBlueprint({
  device,
  buttons,
  tested,
  ls,
  rs,
  l2,
  r2,
  leftPad,
  rightPad,
}: {
  device: GamepadDeviceInfo | null;
  buttons: number;
  tested: number;
  ls: StickStats;
  rs: StickStats;
  l2: number;
  r2: number;
  leftPad: PadTrailState;
  rightPad: PadTrailState;
}) {
  const isDeck = !device || device.kind === "steam_deck";
  const labels = faceLabelsForKind(device?.kind ?? "steam_deck");
  const cls = (bit: number) =>
    (buttons & bit) !== 0 ? "pt-svg-btn active" : (tested & bit) !== 0 ? "pt-svg-btn tested" : "pt-svg-btn";

  if (isDeck) {
    return (
      <svg viewBox="0 0 360 156" className="pt-gt-blueprint" role="img" aria-label={device?.name ?? "Steam Deck"}>
        {/* Shell */}
        <path d="M28 24 C14 24 8 38 8 60 L8 106 C8 130 22 146 42 146 L76 146 C86 146 92 138 96 132 L264 132 C268 138 274 146 284 146 L318 146 C338 146 352 130 352 106 L352 60 C352 38 346 24 332 24 Z" fill="rgba(11,16,24,0.85)" stroke="rgba(255,255,255,0.16)" strokeWidth="1.5" />
        {/* Screen bezel */}
        <rect x="104" y="28" width="152" height="96" rx="7" fill="rgba(6,9,14,0.72)" stroke="rgba(98,217,245,0.18)" strokeWidth="1" />
        {/* L2 / R2 analog bars */}
        <g>
          <rect x="24" y="5" width="44" height="9" rx="4" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.16)" strokeWidth="1" />
          <rect x="24" y="5" width={(44 * Math.max(0, Math.min(1, l2))).toFixed(1)} height="9" rx="4" fill="#62d9f5" />
          <text x="46" y="12" textAnchor="middle" className="pt-svg-lbl">L2</text>
          <rect x="292" y="5" width="44" height="9" rx="4" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.16)" strokeWidth="1" />
          <rect x={(336 - 44 * Math.max(0, Math.min(1, r2))).toFixed(1)} y="5" width={(44 * Math.max(0, Math.min(1, r2))).toFixed(1)} height="9" rx="4" fill="#62d9f5" />
          <text x="314" y="12" textAnchor="middle" className="pt-svg-lbl">R2</text>
        </g>
        {/* L1 / R1 */}
        <rect x="26" y="16" width="40" height="8" rx="3" className={cls(HID_BTN.L1)} />
        <rect x="294" y="16" width="40" height="8" rx="3" className={cls(HID_BTN.R1)} />
        {/* D-Pad */}
        <g transform="translate(36, 48)">
          <rect x="-5" y="-15" width="10" height="10" rx="2" className={cls(HID_BTN.DU)} />
          <rect x="-5" y="5" width="10" height="10" rx="2" className={cls(HID_BTN.DD)} />
          <rect x="-15" y="-5" width="10" height="10" rx="2" className={cls(HID_BTN.DL)} />
          <rect x="5" y="-5" width="10" height="10" rx="2" className={cls(HID_BTN.DR)} />
        </g>
        {/* ABXY */}
        <g transform="translate(324, 48)">
          <circle cx="0" cy="-11" r="6" className={cls(HID_BTN.Y)} /><text x="0" y="-8.5" textAnchor="middle" className="pt-svg-lbl">{labels.y}</text>
          <circle cx="0" cy="11" r="6" className={cls(HID_BTN.A)} /><text x="0" y="13.5" textAnchor="middle" className="pt-svg-lbl">{labels.a}</text>
          <circle cx="-11" cy="0" r="6" className={cls(HID_BTN.X)} /><text x="-11" y="2.5" textAnchor="middle" className="pt-svg-lbl">{labels.x}</text>
          <circle cx="11" cy="0" r="6" className={cls(HID_BTN.B)} /><text x="11" y="2.5" textAnchor="middle" className="pt-svg-lbl">{labels.b}</text>
        </g>
        {/* View / Menu / Steam / QAM */}
        <rect x="82" y="32" width="14" height="6" rx="2.5" className={cls(HID_BTN.VIEW)} />
        <rect x="264" y="32" width="14" height="6" rx="2.5" className={cls(HID_BTN.MENU)} />
        <rect x="80" y="114" width="16" height="9" rx="3" className={cls(HID_BTN.STEAM)} />
        <rect x="264" y="114" width="16" height="9" rx="3" className={cls(HID_BTN.QAM)} />
        {/* Left & Right Sticks */}
        <g transform="translate(72, 54)">
          <circle cx="0" cy="0" r="13" fill="rgba(255,255,255,0.04)" stroke={(buttons & HID_BTN.LS_CAP) ? "#62d9f5" : "rgba(255,255,255,0.18)"} strokeWidth="1.2" />
          <circle cx={(ls.x * 6).toFixed(1)} cy={(ls.y * 6).toFixed(1)} r="7.5" className={cls(HID_BTN.L3)} />
        </g>
        <g transform="translate(288, 54)">
          <circle cx="0" cy="0" r="13" fill="rgba(255,255,255,0.04)" stroke={(buttons & HID_BTN.RS_CAP) ? "#62d9f5" : "rgba(255,255,255,0.18)"} strokeWidth="1.2" />
          <circle cx={(rs.x * 6).toFixed(1)} cy={(rs.y * 6).toFixed(1)} r="7.5" className={cls(HID_BTN.R3)} />
        </g>
        {/* Left & Right Trackpads */}
        <g transform="translate(46, 78)">
          <rect x="0" y="0" width="28" height="28" rx="4" fill="rgba(255,255,255,0.04)" stroke={leftPad.pressed ? "#e6d58a" : leftPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.18)"} strokeWidth="1.2" />
          {(leftPad.touched || leftPad.pressed) && <circle cx={(4 + leftPad.x * 20).toFixed(1)} cy={(4 + leftPad.y * 20).toFixed(1)} r="3" fill={leftPad.pressed ? "#e6d58a" : "#7bdcc5"} />}
        </g>
        <g transform="translate(286, 78)">
          <rect x="0" y="0" width="28" height="28" rx="4" fill="rgba(255,255,255,0.04)" stroke={rightPad.pressed ? "#e6d58a" : rightPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.18)"} strokeWidth="1.2" />
          {(rightPad.touched || rightPad.pressed) && <circle cx={(4 + rightPad.x * 20).toFixed(1)} cy={(4 + rightPad.y * 20).toFixed(1)} r="3" fill={rightPad.pressed ? "#e6d58a" : "#7bdcc5"} />}
        </g>
        {/* Rear Paddles (L4/L5/R4/R5) rendered inside screen inset for clear visibility */}
        <g>
          <text x="180" y="45" textAnchor="middle" className="pt-svg-sub">{t("gamepad.rearPaddles")}</text>
          <rect x="120" y="54" width="44" height="17" rx="5" className={cls(HID_BTN.L4)} /><text x="142" y="65.5" textAnchor="middle" className="pt-svg-lbl">L4</text>
          <rect x="120" y="78" width="44" height="17" rx="5" className={cls(HID_BTN.L5)} /><text x="142" y="89.5" textAnchor="middle" className="pt-svg-lbl">L5</text>
          <rect x="196" y="54" width="44" height="17" rx="5" className={cls(HID_BTN.R4)} /><text x="218" y="65.5" textAnchor="middle" className="pt-svg-lbl">R4</text>
          <rect x="196" y="78" width="44" height="17" rx="5" className={cls(HID_BTN.R5)} /><text x="218" y="89.5" textAnchor="middle" className="pt-svg-lbl">R5</text>
          <text x="180" y="113" textAnchor="middle" className="pt-svg-sub">{device?.name ?? "Steam Deck Controller"}</text>
        </g>
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 360 156" className="pt-gt-blueprint" role="img" aria-label={device.name}>
      {/* Universal external gamepad contour */}
      <path d="M90 28 C64 28 48 56 44 102 C42 132 58 148 78 144 C98 140 112 118 128 114 L232 114 C248 118 262 140 282 144 C302 148 318 132 316 102 C312 56 296 28 270 28 Z" fill="rgba(11,16,24,0.85)" stroke="rgba(255,255,255,0.16)" strokeWidth="1.5" />
      {/* L2 / R2 */}
      <rect x="78" y="6" width="48" height="9" rx="4" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.16)" strokeWidth="1" />
      <rect x="78" y="6" width={(48 * Math.max(0, Math.min(1, l2))).toFixed(1)} height="9" rx="4" fill="#62d9f5" />
      <text x="102" y="13" textAnchor="middle" className="pt-svg-lbl">L2</text>
      <rect x="234" y="6" width="48" height="9" rx="4" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.16)" strokeWidth="1" />
      <rect x={(282 - 48 * Math.max(0, Math.min(1, r2))).toFixed(1)} y="6" width={(48 * Math.max(0, Math.min(1, r2))).toFixed(1)} height="9" rx="4" fill="#62d9f5" />
      <text x="258" y="13" textAnchor="middle" className="pt-svg-lbl">R2</text>
      {/* L1 / R1 */}
      <rect x="82" y="18" width="40" height="8" rx="3" className={cls(HID_BTN.L1)} />
      <rect x="238" y="18" width="40" height="8" rx="3" className={cls(HID_BTN.R1)} />
      {/* Center Touchpad (PS) or brand plaque */}
      {device.capabilities.touchpad && (
        <g transform="translate(144, 34)">
          <rect x="0" y="0" width="72" height="34" rx="5" fill="rgba(255,255,255,0.04)" stroke={leftPad.pressed ? "#e6d58a" : leftPad.touched ? "#7bdcc5" : "rgba(255,255,255,0.18)"} strokeWidth="1.2" />
          {(leftPad.touched || leftPad.pressed) && <circle cx={(6 + leftPad.x * 60).toFixed(1)} cy={(6 + leftPad.y * 22).toFixed(1)} r="3.5" fill={leftPad.pressed ? "#e6d58a" : "#7bdcc5"} />}
        </g>
      )}
      {/* View / Home / Menu */}
      <rect x="128" y="46" width="12" height="7" rx="3" className={cls(HID_BTN.VIEW)} />
      <circle cx="180" cy="82" r="7.5" className={cls(HID_BTN.STEAM)} />
      <rect x="220" y="46" width="12" height="7" rx="3" className={cls(HID_BTN.MENU)} />
      {/* D-Pad */}
      <g transform="translate(96, 62)">
        <rect x="-5" y="-15" width="10" height="10" rx="2" className={cls(HID_BTN.DU)} />
        <rect x="-5" y="5" width="10" height="10" rx="2" className={cls(HID_BTN.DD)} />
        <rect x="-15" y="-5" width="10" height="10" rx="2" className={cls(HID_BTN.DL)} />
        <rect x="5" y="-5" width="10" height="10" rx="2" className={cls(HID_BTN.DR)} />
      </g>
      {/* ABXY */}
      <g transform="translate(264, 62)">
        <circle cx="0" cy="-12" r="6.5" className={cls(HID_BTN.Y)} /><text x="0" y="-9.5" textAnchor="middle" className="pt-svg-lbl">{labels.y}</text>
        <circle cx="0" cy="12" r="6.5" className={cls(HID_BTN.A)} /><text x="0" y="14.5" textAnchor="middle" className="pt-svg-lbl">{labels.a}</text>
        <circle cx="-12" cy="0" r="6.5" className={cls(HID_BTN.X)} /><text x="-12" y="2.5" textAnchor="middle" className="pt-svg-lbl">{labels.x}</text>
        <circle cx="12" cy="0" r="6.5" className={cls(HID_BTN.B)} /><text x="12" y="2.5" textAnchor="middle" className="pt-svg-lbl">{labels.b}</text>
      </g>
      {/* Left & Right Sticks */}
      <g transform="translate(138, 92)">
        <circle cx="0" cy="0" r="14" fill="rgba(255,255,255,0.04)" stroke="rgba(255,255,255,0.18)" strokeWidth="1.2" />
        <circle cx={(ls.x * 6.5).toFixed(1)} cy={(ls.y * 6.5).toFixed(1)} r="8" className={cls(HID_BTN.L3)} />
      </g>
      <g transform="translate(222, 92)">
        <circle cx="0" cy="0" r="14" fill="rgba(255,255,255,0.04)" stroke="rgba(255,255,255,0.18)" strokeWidth="1.2" />
        <circle cx={(rs.x * 6.5).toFixed(1)} cy={(rs.y * 6.5).toFixed(1)} r="8" className={cls(HID_BTN.R3)} />
      </g>
    </svg>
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

  const trapRef = useRef<HTMLDivElement>(null);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;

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

  // Always unlock when leaving the page or hiding document.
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
    });
  }, [visible]);

  const comboHeld = locked && isUnlockComboHeld(frame?.buttons ?? 0);
  const [holdProgress, setHoldProgress] = useState(0);

  // Smooth wall-clock hold timer so event-driven external evdev controllers unlock cleanly even when held stationary.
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

  // Keep focus trapped in test shield while locked; also allow Escape key to unlock.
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
    setRumbleError(null);
  };

  const runRumble = async (tag: string, left: number, right: number, durationMs: number) => {
    if (!activeDevice) return;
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
  };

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
        .pt-gt-devices { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-width: 0; }
        .pt-gt-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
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

        /* Lock Mode Banner & Input Shield */
        .pt-gt-lock-banner {
          position: relative; display: flex; align-items: center; justify-content: space-between;
          flex-wrap: wrap; gap: 8px; padding: 8px 11px; border-radius: 10px;
          background: linear-gradient(90deg, rgba(123,220,197,0.18), rgba(98,217,245,0.12));
          border: 1.5px solid rgba(123,220,197,0.72);
          box-shadow: 0 0 16px rgba(123,220,197,0.18);
          outline: none;
        }
        .pt-gt-lock-info { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 220px; }
        .pt-gt-lock-title { font-size: 11px; font-weight: 800; color: #fff; }
        .pt-gt-lock-hint { font-size: 9.5px; color: #c7d9ea; font-weight: 650; }
        .pt-gt-unlock-track { width: 120px; height: 6px; margin-left: 6px; flex: 0 0 120px; border-radius: 99px; background: rgba(6,9,14,0.65); overflow: hidden; border: 1px solid rgba(255,255,255,0.16); }
        .pt-gt-unlock-fill { height: 100%; background: linear-gradient(90deg, #7bdcc5, #e6d58a); transition: width 60ms linear; }
        .pt-gt-touch-exit {
          appearance: none; border: 1.5px solid rgba(255,107,59,0.8); border-radius: 8px;
          padding: 5px 12px; font-size: 10.5px; font-weight: 800; color: #fff; cursor: pointer;
          background: linear-gradient(90deg, rgba(255,107,59,0.34), rgba(242,177,121,0.22));
          display: inline-flex; align-items: center; gap: 6px; pointer-events: auto;
        }
        .pt-gt-touch-exit:hover { background: rgba(255,107,59,0.5); }

        /* Main Workbench Grid */
        .pt-gt-grid { display: grid; grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr); gap: 8px; min-width: 0; }
        @container pt-scroll (max-width: 680px) {
          .pt-gt-grid { grid-template-columns: minmax(0, 1fr); }
        }
        .pt-gt-col { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
        .pt-gt-card {
          border-radius: 10px; padding: 9px 10px; min-width: 0; box-sizing: border-box;
          background: linear-gradient(180deg, rgba(255,255,255,0.044), rgba(255,255,255,0.022));
          border: 1px solid var(--pt-border); display: flex; flex-direction: column; gap: 7px;
        }
        .pt-gt-card-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
        .pt-gt-card-title { font-size: 11px; font-weight: 800; color: #fff; display: inline-flex; align-items: center; gap: 6px; }
        .pt-gt-card-sub { font-size: 9.5px; color: var(--pt-muted); font-weight: 650; }

        /* Blueprint & Buttons */
        .pt-gt-blueprint { width: 100%; max-height: 158px; display: block; }
        .pt-svg-btn { fill: rgba(255,255,255,0.07); stroke: rgba(255,255,255,0.22); stroke-width: 1; transition: fill 50ms, stroke 50ms; }
        .pt-svg-btn.tested { fill: rgba(98,217,245,0.18); stroke: rgba(98,217,245,0.72); }
        .pt-svg-btn.active { fill: #7bdcc5; stroke: #ffffff; }
        .pt-svg-lbl { font-size: 6.8px; font-weight: 800; fill: #eef3f8; pointer-events: none; }
        .pt-svg-sub { font-size: 7.2px; font-weight: 700; fill: #8b9bb0; pointer-events: none; }

        .pt-gt-btn-grid { display: flex; flex-wrap: wrap; gap: 4px; }
        .pt-gt-key-pill {
          min-width: 30px; padding: 2px 6px; border-radius: 6px; text-align: center;
          font-size: 9px; font-weight: 800; color: #8b9bb0;
          background: rgba(6,9,14,0.48); border: 1px solid rgba(255,255,255,0.09);
        }
        .pt-gt-key-pill.tested { color: var(--pt-cyan); border-color: rgba(98,217,245,0.42); background: rgba(98,217,245,0.1); }
        .pt-gt-key-pill.active { color: #071216; border-color: #7bdcc5; background: #7bdcc5; box-shadow: 0 0 8px rgba(123,220,197,0.55); }

        /* Triggers */
        .pt-gt-triggers { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
        .pt-gt-trig-row { display: flex; flex-direction: column; gap: 4px; }
        .pt-gt-trig-head { display: flex; justify-content: space-between; font-size: 9.5px; font-weight: 750; color: var(--pt-text-2); }
        .pt-gt-trig-track { position: relative; height: 8px; border-radius: 99px; background: rgba(6,9,14,0.62); border: 1px solid rgba(255,255,255,0.1); overflow: hidden; }
        .pt-gt-trig-fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, #62d9f5, #7bdcc5); }
        .pt-gt-trig-peak { position: absolute; top: 0; bottom: 0; width: 2px; background: #e6d58a; }

        /* Sticks */
        .pt-gt-dz-bar { display: inline-flex; align-items: center; gap: 3px; }
        .pt-gt-sticks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
        @container pt-scroll (max-width: 560px) {
          .pt-gt-sticks { grid-template-columns: minmax(0, 1fr); }
        }
        .pt-gt-stick-box {
          border-radius: 8px; padding: 7px; background: rgba(6,9,14,0.44);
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
        .pt-gt-stick-body { display: flex; align-items: center; gap: 7px; }
        .pt-gt-dial-svg { width: 92px; height: 92px; flex: 0 0 92px; display: block; }
        .pt-gt-stick-metrics { flex: 1 1 auto; display: flex; flex-direction: column; gap: 2.5px; min-width: 0; }
        .pt-gt-kv { display: flex; justify-content: space-between; gap: 4px; font-size: 9px; color: var(--pt-muted); }
        .pt-gt-kv strong { color: #eef3f8; font-weight: 750; }
        .pt-gt-kv strong.mint { color: var(--pt-mint); }
        .pt-gt-kv strong.amber { color: var(--pt-amber); }
        .pt-gt-kv strong.muted { color: var(--pt-muted); }

        /* Touchpads */
        .pt-gt-pads { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
        .pt-gt-pads.single { grid-template-columns: minmax(0, 1fr); }
        .pt-gt-pad-box {
          border-radius: 8px; padding: 6px 7px; background: rgba(6,9,14,0.44);
          border: 1px solid rgba(255,255,255,0.07); display: flex; flex-direction: column; gap: 4px;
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

        /* IMU + Polling + Rumble */
        .pt-gt-sensor-row { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: 8px; align-items: center; }
        .pt-gt-horizon { width: 74px; height: 74px; display: block; }
        .pt-gt-imu-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; }
        .pt-gt-imu-cell {
          border-radius: 6px; padding: 4px 5px; background: rgba(6,9,14,0.45);
          border: 1px solid rgba(255,255,255,0.07); display: flex; flex-direction: column; gap: 1px;
        }
        .pt-gt-imu-cell span { font-size: 8px; color: var(--pt-muted); font-weight: 700; }
        .pt-gt-imu-cell strong { font-size: 9.5px; color: #eef3f8; font-weight: 800; }

        .pt-gt-poll-strip { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5px; }
        .pt-gt-rumble-row { display: flex; flex-wrap: wrap; gap: 5px; }
        .pt-gt-empty { padding: 14px; text-align: center; font-size: 10.5px; color: var(--pt-muted); }
      `}</style>

      {/* Top device selector + lock & reset bar */}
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
            <DialogButton
              className="pt-gt-pill primary"
              onClick={() => setGamepadLock(!locked)}
            >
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

      {/* Active Lock-Mode Input Shield */}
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
        <div className="pt-gt-grid">
          {/* Left Column: Blueprint + Button Matrix + Analog Triggers + Rumble */}
          <div className="pt-gt-col">
            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title"><IconLabel icon={FaGamepad}>{t("gamepad.buttonsTitle")}</IconLabel></span>
                <span className="pt-gt-card-sub">
                  {activeDevice.vid}:{activeDevice.pid} · {testedCount}/{buttonDescriptors.length}
                </span>
              </div>
              <ControllerBlueprint
                device={activeDevice}
                buttons={liveButtons}
                tested={metrics.testedButtons}
                ls={metrics.ls}
                rs={metrics.rs}
                l2={l2}
                r2={r2}
                leftPad={metrics.leftPad}
                rightPad={metrics.rightPad}
              />
              <div className="pt-gt-btn-grid">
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
            </div>

            {/* Linear Triggers */}
            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title">{t("gamepad.triggersTitle")}</span>
                <span className="pt-gt-card-sub">{t("gamepad.peak")}: {fmtPct(metrics.l2Peak)} / {fmtPct(metrics.r2Peak)}</span>
              </div>
              <div className="pt-gt-triggers">
                <div className="pt-gt-trig-row">
                  <div className="pt-gt-trig-head"><span>L2</span><span>{fmtPct(l2)}</span></div>
                  <div className="pt-gt-trig-track">
                    <div className="pt-gt-trig-fill" style={{ width: `${Math.round(l2 * 100)}%` }} />
                    {metrics.l2Peak > 0.01 && <div className="pt-gt-trig-peak" style={{ left: `${Math.min(99, Math.round(metrics.l2Peak * 100))}%` }} />}
                  </div>
                </div>
                <div className="pt-gt-trig-row">
                  <div className="pt-gt-trig-head"><span>R2</span><span>{fmtPct(r2)}</span></div>
                  <div className="pt-gt-trig-track">
                    <div className="pt-gt-trig-fill" style={{ width: `${Math.round(r2 * 100)}%` }} />
                    {metrics.r2Peak > 0.01 && <div className="pt-gt-trig-peak" style={{ left: `${Math.min(99, Math.round(metrics.r2Peak * 100))}%` }} />}
                  </div>
                </div>
              </div>
            </div>

            {/* Vibration / Haptics Test */}
            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title">{t("gamepad.rumbleTitle")}</span>
                <span className="pt-gt-card-sub">{rumbleError ?? (activeDevice.capabilities.rumble ? t("gamepad.supported") : t("gamepad.unsupported"))}</span>
              </div>
              <Focusable className="pt-gt-rumble-row" flow-children="row">
                <Focusable>
                  <DialogButtonSecondary
                    className={`pt-gt-pill${rumbleBusy === "left" ? " active" : ""}`}
                    onClick={() => { if (!locked) void runRumble("left", 0.75, 0.0, 280); }}
                  >
                    {t("gamepad.rumbleLeft")}
                  </DialogButtonSecondary>
                </Focusable>
                <Focusable>
                  <DialogButtonSecondary
                    className={`pt-gt-pill${rumbleBusy === "right" ? " active" : ""}`}
                    onClick={() => { if (!locked) void runRumble("right", 0.0, 0.75, 280); }}
                  >
                    {t("gamepad.rumbleRight")}
                  </DialogButtonSecondary>
                </Focusable>
                <Focusable>
                  <DialogButtonSecondary
                    className={`pt-gt-pill${rumbleBusy === "both" ? " active" : ""}`}
                    onClick={() => { if (!locked) void runRumble("both", 0.9, 0.9, 360); }}
                  >
                    {t("gamepad.rumbleBoth")}
                  </DialogButtonSecondary>
                </Focusable>
                <Focusable>
                  <DialogButtonSecondary
                    className={`pt-gt-pill${rumbleBusy === "pulse" ? " active" : ""}`}
                    onClick={() => { if (!locked) void runRumble("pulse", 0.45, 0.45, 65); }}
                  >
                    {t("gamepad.rumblePulse")}
                  </DialogButtonSecondary>
                </Focusable>
              </Focusable>
            </div>
          </div>

          {/* Right Column: Sticks (Deadzone + Circularity) + Touchpads + Gyro + Polling */}
          <div className="pt-gt-col">
            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title">{t("gamepad.sticksTitle")}</span>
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

            {/* Touchpads */}
            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title">{t("gamepad.touchpadTitle")}</span>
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

            {/* Gyroscope & Polling Rate */}
            <div className="pt-gt-card">
              <div className="pt-gt-card-head">
                <span className="pt-gt-card-title"><IconLabel icon={FaCompass}>{t("gamepad.gyroPollingTitle")}</IconLabel></span>
                <span className="pt-gt-card-sub">{imuAvailable ? t("gamepad.supported") : t("gamepad.unsupported")}</span>
              </div>
              <div className="pt-gt-sensor-row">
                <svg viewBox="0 0 80 80" className="pt-gt-horizon" role="img" aria-label={t("gamepad.gyro")}>
                  <circle cx="40" cy="40" r="34" fill="rgba(6,9,14,0.62)" stroke="rgba(255,255,255,0.14)" strokeWidth="1.2" />
                  <g transform={`rotate(${(-tilt.roll).toFixed(1)} 40 40) translate(0 ${(tilt.pitch * 0.25).toFixed(1)})`}>
                    <line x1="12" y1="40" x2="68" y2="40" stroke="#7bdcc5" strokeWidth="1.6" />
                    <line x1="26" y1="30" x2="54" y2="30" stroke="rgba(98,217,245,0.45)" strokeWidth="1" />
                    <line x1="26" y1="50" x2="54" y2="50" stroke="rgba(230,213,138,0.45)" strokeWidth="1" />
                  </g>
                  <circle cx="40" cy="40" r="2.5" fill="#fff" />
                </svg>
                <div className="pt-gt-imu-grid">
                  <div className="pt-gt-imu-cell"><span>{t("gamepad.gyroX")}</span><strong>{imuAvailable && frame ? `${frame.imu.gyro.x.toFixed(1)}°/s` : "-"}</strong></div>
                  <div className="pt-gt-imu-cell"><span>{t("gamepad.gyroY")}</span><strong>{imuAvailable && frame ? `${frame.imu.gyro.y.toFixed(1)}°/s` : "-"}</strong></div>
                  <div className="pt-gt-imu-cell"><span>{t("gamepad.gyroZ")}</span><strong>{imuAvailable && frame ? `${frame.imu.gyro.z.toFixed(1)}°/s` : "-"}</strong></div>
                  <div className="pt-gt-imu-cell"><span>{t("gamepad.accelX")}</span><strong>{imuAvailable && frame ? `${frame.imu.accel.x.toFixed(2)}g` : "-"}</strong></div>
                  <div className="pt-gt-imu-cell"><span>{t("gamepad.accelY")}</span><strong>{imuAvailable && frame ? `${frame.imu.accel.y.toFixed(2)}g` : "-"}</strong></div>
                  <div className="pt-gt-imu-cell"><span>{t("gamepad.accelZ")}</span><strong>{imuAvailable && frame ? `${frame.imu.accel.z.toFixed(2)}g` : "-"}</strong></div>
                </div>
              </div>
              <div className="pt-gt-poll-strip">
                <div className="pt-gt-imu-cell"><span>{t("gamepad.pollingRate")}</span><strong>{frame && frame.polling.hz > 0 ? `${frame.polling.hz.toFixed(1)} Hz` : "-"}</strong></div>
                <div className="pt-gt-imu-cell"><span>{t("gamepad.interval")}</span><strong>{frame && frame.polling.interval_ms > 0 ? `${frame.polling.interval_ms.toFixed(2)} ms` : "-"}</strong></div>
                <div className="pt-gt-imu-cell"><span>{t("gamepad.jitter")}</span><strong>{frame && frame.polling.packets > 2 ? `${frame.polling.jitter_ms.toFixed(2)} ms` : "-"}</strong></div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
