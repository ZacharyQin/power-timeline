import { Focusable, GamepadButton } from "@decky/ui";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { t } from "./i18n";
import {
  deckChipTargetRpm,
  deckFanHasPowerFeedForward,
  deckPowerFeedForwardRpm,
  deckSsdTargetRpm,
  nextDeckFanCurveView,
  type DeckFanCurveView,
  type TempUnit,
} from "./qamHardwareState";

const TEMP_MIN = 40;
const TEMP_MAX = 100;
const WATT_MAX = 20;
const RPM_MAX = 7300;
const CHIP = "#E6D58A";
const SSD_COLOR = "#7BDCC5";
const POWER = "#B5A0D4";
const WIDTH = 256;
const HEIGHT = 96;
const AXIS_L = 32;
const AXIS_R = 220;
const MEASURED_X = 240;
const PLOT_T = 12;
const PLOT_B = 76;

type CurveView = DeckFanCurveView;
type Overrides = { chip?: number; ssd?: number; watts?: number };

const clampRpm = (rpm: number) => Math.min(RPM_MAX, Math.max(0, rpm));
const yOf = (rpm: number) => PLOT_T + ((RPM_MAX - clampRpm(rpm)) / RPM_MAX) * (PLOT_B - PLOT_T);
const xT = (temp: number) => AXIS_L + ((Math.min(TEMP_MAX, Math.max(TEMP_MIN, temp)) - TEMP_MIN) / (TEMP_MAX - TEMP_MIN)) * (AXIS_R - AXIS_L);
const tOf = (x: number) => Math.min(TEMP_MAX, Math.max(TEMP_MIN, TEMP_MIN + ((x - AXIS_L) / (AXIS_R - AXIS_L)) * (TEMP_MAX - TEMP_MIN)));
const xP = (watts: number) => AXIS_L + (Math.min(WATT_MAX, Math.max(0, watts)) / WATT_MAX) * (AXIS_R - AXIS_L);
const pOf = (x: number) => Math.min(WATT_MAX, Math.max(0, ((x - AXIS_L) / (AXIS_R - AXIS_L)) * WATT_MAX));

function path(value: (input: number) => number, xOf: (input: number) => number, start: number, end: number, step: number) {
  const points: string[] = [];
  for (let input = start; input <= end + 1e-9; input += step) {
    points.push(`${xOf(input).toFixed(1)},${yOf(value(input)).toFixed(1)}`);
  }
  return points.join(" ");
}

function winningView(
  chip: number | null,
  ssd: number | null,
  watts: number,
  boardModel?: string | null,
): "chip" | "ssd" {
  const chipRpm = chip == null ? null : deckChipTargetRpm(chip, watts, boardModel);
  const ssdRpm = ssd == null ? null : deckSsdTargetRpm(ssd);
  if (ssdRpm == null || (chipRpm != null && chipRpm >= ssdRpm)) return "chip";
  return "ssd";
}

export function QamFanCurve({
  chip,
  ssd,
  watts,
  rpm,
  open,
  unit = "C",
  boardModel = null,
}: {
  chip: number | null;
  ssd: number | null;
  watts: number | null;
  rpm: number | null;
  open: boolean;
  unit?: TempUnit;
  boardModel?: string | null;
}) {
  const [manual, setManual] = useState<CurveView | null>(null);
  const [override, setOverride] = useState<Overrides>({});
  const moved = useRef(false);
  const scrubView = useRef<CurveView>("chip");
  const gesture = useRef<{ id: number; x: number; y: number; dragging: boolean } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (!open) return;
    setManual(null);
    setOverride({});
  }, [open]);

  const hasPower = deckFanHasPowerFeedForward(boardModel);
  const chipTemp = override.chip ?? chip;
  const ssdTemp = override.ssd ?? ssd;
  const wattValue = override.watts ?? watts;
  const usedWatts = wattValue ?? 7;
  const rawView = manual ?? winningView(chipTemp, ssdTemp, usedWatts, boardModel);
  const view: CurveView = !hasPower && rawView === "power" ? "chip" : rawView;
  const chipAt = (temp: number) => deckChipTargetRpm(temp, usedWatts, boardModel);
  const ssdAt = (temp: number) => deckSsdTargetRpm(temp);
  const chipRpm = chipTemp == null ? null : chipAt(chipTemp);
  const ssdRpm = ssdTemp == null ? null : ssdAt(ssdTemp);

  const powerOn = hasPower && view === "power";
  const chipOn = view === "chip";
  const diskOn = view === "ssd";

  const activeX = powerOn
    ? xP(usedWatts)
    : diskOn && ssdTemp != null
      ? xT(ssdTemp)
      : chipTemp != null
        ? xT(chipTemp)
        : AXIS_L;
  const shownRpm = powerOn ? deckPowerFeedForwardRpm(usedWatts, boardModel) : diskOn ? ssdRpm ?? 0 : chipRpm ?? 0;
  const activeY = yOf(shownRpm);
  const activeColor = powerOn ? POWER : diskOn ? SSD_COLOR : CHIP;
  const measuredY = rpm != null ? yOf(rpm) : null;

  function scrubTo(x: number, target: CurveView, markMoved: boolean) {
    if (markMoved) moved.current = true;
    setManual(target);
    if (target === "power") setOverride((cur) => ({ ...cur, watts: Math.round(pOf(x) * 2) / 2 }));
    else if (target === "ssd") setOverride((cur) => ({ ...cur, ssd: Math.round(tOf(x)) }));
    else setOverride((cur) => ({ ...cur, chip: Math.round(tOf(x)) }));
  }

  function step(direction: number) {
    setManual(view);
    if (view === "power") {
      const base = wattValue ?? 0;
      setOverride((cur) => ({ ...cur, watts: Math.round(Math.min(WATT_MAX, Math.max(0, base + direction * 0.5)) * 2) / 2 }));
    } else if (view === "ssd") {
      const base = ssdTemp ?? TEMP_MIN;
      setOverride((cur) => ({ ...cur, ssd: Math.round(Math.min(TEMP_MAX, Math.max(TEMP_MIN, base + direction))) }));
    } else {
      const base = chipTemp ?? TEMP_MIN;
      setOverride((cur) => ({ ...cur, chip: Math.round(Math.min(TEMP_MAX, Math.max(TEMP_MIN, base + direction))) }));
    }
  }

  function pointerAt(event: ReactPointerEvent<SVGSVGElement>) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    return { x: ((event.clientX - rect.left) * WIDTH) / rect.width, y: ((event.clientY - rect.top) * HEIGHT) / rect.height };
  }

  const tickLbl = (c: number) => (unit === "F" ? `${Math.round((c * 9) / 5 + 32)}°` : `${c}°`);

  return (
    <Focusable
      className="pt-qam-fan-focus pt-full-curve-box"
      noFocusRing
      onOKActionDescription={t("qam.fanSwitch")}
      onOKButton={() => {
        moved.current = false;
        setManual(nextDeckFanCurveView(view, boardModel));
      }}
      onActivate={() => {
        if (moved.current) {
          moved.current = false;
          return;
        }
        setManual(nextDeckFanCurveView(view, boardModel));
      }}
      onGamepadDirection={(event) => {
        const button = event.detail.button;
        if (button !== GamepadButton.DIR_LEFT && button !== GamepadButton.DIR_RIGHT) return false;
        step(button === GamepadButton.DIR_RIGHT ? 1 : -1);
        return undefined;
      }}
    >
      <div className="pt-curve-legend">
        <span className={chipOn ? "on" : ""}>
          <i style={{ background: CHIP }} />
          {t("qam.fanProcessor")}
        </span>
        <span className={diskOn ? "on" : ""}>
          <i style={{ background: "none", borderTop: `2px dashed ${SSD_COLOR}` }} />
          {t("qam.fanSsd")}
        </span>
        {hasPower && (
          <span className={powerOn ? "on" : ""}>
            <i style={{ background: POWER }} />
            {t("qam.fanPower")}
          </span>
        )}
      </div>

      <svg
        ref={svgRef}
        className="pt-curve-svg"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={t("qam.fanCurve")}
        onPointerDown={(event) => {
          const pos = pointerAt(event);
          if (!pos || pos.x < AXIS_L - 8 || pos.x > AXIS_R + 8 || pos.y < 0 || pos.y > HEIGHT) return;
          moved.current = false;
          scrubView.current = view;
          const dragging = event.pointerType !== "touch";
          gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging };
          if (dragging) {
            scrubTo(pos.x, scrubView.current, false);
            try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* rapid-release or synthetic pointer */ }
          }
        }}
        onPointerMove={(event) => {
          const state = gesture.current;
          if (!state || state.id !== event.pointerId) return;
          if (!state.dragging) {
            const dx = Math.abs(event.clientX - state.x);
            const dy = Math.abs(event.clientY - state.y);
            if (dx < 8 && dy < 8) return;
            if (dy > dx) {
              gesture.current = null;
              return;
            }
            state.dragging = true;
            try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* rapid-release or synthetic pointer */ }
          }
          const pos = pointerAt(event);
          if (pos) scrubTo(pos.x, scrubView.current, true);
        }}
        onPointerUp={(event) => {
          if (gesture.current?.id === event.pointerId) gesture.current = null;
        }}
        onPointerCancel={(event) => {
          if (gesture.current?.id === event.pointerId) gesture.current = null;
        }}
      >
        {/* Horizontal grid lines */}
        <line x1={AXIS_L} y1={PLOT_T} x2={AXIS_R} y2={PLOT_T} stroke="rgba(255,255,255,0.09)" />
        <line x1={AXIS_L} y1="44" x2={AXIS_R} y2="44" stroke="rgba(255,255,255,0.06)" strokeDasharray="2 3" />
        <line x1={AXIS_L} y1={PLOT_B} x2={AXIS_R} y2={PLOT_B} stroke="rgba(255,255,255,0.14)" />

        {/* Y Axis Labels (RPM) */}
        <text x="28" y="15" textAnchor="end" fill="#6f8096" fontSize="7.5">7300</text>
        <text x="28" y="47" textAnchor="end" fill="#6f8096" fontSize="7.5">3650</text>
        <text x="28" y="79" textAnchor="end" fill="#6f8096" fontSize="7.5">0</text>

        {/* X Axis Labels (Temp °C / °F or Watts when Power curve selected) */}
        {powerOn
          ? [0, 5, 10, 15, 20].map((w) => (
              <text key={w} x={xP(w)} y="89" textAnchor="middle" fill="#6f8096" fontSize="7.5">
                {w}W
              </text>
            ))
          : [40, 55, 70, 85, 100].map((c) => (
              <text key={c} x={xT(c)} y="89" textAnchor="middle" fill="#6f8096" fontSize="7.5">
                {tickLbl(c)}
              </text>
            ))}

        {/* Official Steam Deck Curves (Galileo ffquad + power vs Jupiter pure quadratic) */}
        {hasPower && (
          <polyline
            points={path((w) => deckPowerFeedForwardRpm(w, boardModel), xP, 0, WATT_MAX, 1)}
            fill="none"
            stroke={POWER}
            strokeWidth={powerOn ? 2.0 : 1.3}
            opacity={powerOn ? 1 : 0.62}
          />
        )}
        <polyline
          points={path(ssdAt, xT, TEMP_MIN, TEMP_MAX, 2)}
          fill="none"
          stroke={SSD_COLOR}
          strokeWidth={diskOn ? 2.0 : 1.4}
          strokeDasharray="4 3"
          opacity={diskOn ? 1 : 0.7}
        />
        <polyline
          points={path(chipAt, xT, TEMP_MIN, TEMP_MAX, 2)}
          fill="none"
          stroke={CHIP}
          strokeWidth={chipOn ? 2.2 : 1.4}
          opacity={chipOn ? 1 : 0.58}
        />

        {/* Live Operating Point + Crosshair Guides */}
        <line x1={activeX} y1={activeY} x2={activeX} y2={PLOT_B} stroke={activeColor} strokeOpacity="0.45" strokeDasharray="2 2" />
        <line x1={AXIS_L} y1={activeY} x2={activeX} y2={activeY} stroke={activeColor} strokeOpacity="0.35" strokeDasharray="2 2" />
        <circle cx={activeX} cy={activeY} r="3.4" fill={activeColor} stroke="#ffffff" strokeWidth="1.2" />

        {/* Right-edge Measured RPM Indicator */}
        {measuredY != null && (
          <>
            <circle cx={MEASURED_X} cy={measuredY} r="3" fill="#ffffff" />
            <text x={MEASURED_X} y={Math.max(18, measuredY - 7)} textAnchor="middle" fill="#cdd8e4" fontSize="7.5" fontWeight="700">
              {t("qam.fanMeasured")}
            </text>
          </>
        )}
      </svg>
    </Focusable>
  );
}
