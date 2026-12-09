import { DialogButtonSecondary, Focusable, GamepadButton } from "@decky/ui";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { getBatteryHealth } from "./backend";
import { dailyHealthSeries, healthDay } from "./batteryHealth";
import { SemanticValue, valueText } from "./components";
import { useQuery } from "./data";
import { PageQueryStatus } from "./FullPage";
import { numberLocale, t, useLocale } from "./i18n";

function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function BatteryHealthChart({ visible }: { visible: boolean }) {
  useLocale();
  const query = useQuery("battery-health", getBatteryHealth, visible, 60_000);
  const [days, setDays] = useState<number | null>(30);
  const [cursor, setCursor] = useState<string | null>(null);
  const gesture = useRef({ x: 0, y: 0, active: false, moved: false });
  const svgRef = useRef<SVGSVGElement>(null);
  const [plotWidth, setPlotWidth] = useState(420);
  useLayoutEffect(() => {
    const svg = svgRef.current;
    const view = svg?.ownerDocument.defaultView as typeof window | null;
    if (!svg || !view) return;
    const resize = () => {
      if (svg.clientWidth > 0) setPlotWidth(svg.clientWidth);
    };
    resize();
    const observer = new view.ResizeObserver(resize);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  const today = localToday();
  const plot = useMemo(() => dailyHealthSeries(query.data?.points ?? [], days, today), [query.data, days, today]);
  const selectedIndex = Math.max(0, cursor === null ? plot.points.length - 1 : plot.points.findIndex((point) => point.day === cursor));
  const selected = plot.points[selectedIndex];
  const left = 46, right = Math.max(left + 40, plotWidth - 14), top = 10, bottom = 104;
  const x = (day: number) => left + (day - plot.start) / (plot.end - plot.start) * (right - left);
  const y = (health: number) => bottom - (health - plot.minimum) / (plot.maximum - plot.minimum) * (bottom - top);
  const formatter = new Intl.DateTimeFormat(numberLocale(), { year: plot.end - plot.start > 180 ? "numeric" : undefined, month: "short", day: "numeric", timeZone: "UTC" });
  const dateText = (day: number) => formatter.format(new Date(day * 86_400_000));
  const tickCount = plotWidth < 360 ? 3 : 4;
  const ticks = Array.from(new Set(Array.from({ length: tickCount }, (_, index) => Math.round(plot.start + (plot.end - plot.start) * index / (tickCount - 1))))).filter((day) => day >= plot.start && day <= plot.end);
  const chooseAt = (clientX: number, svg: SVGSVGElement) => {
    const bounds = svg.getBoundingClientRect();
    if (bounds.width <= 0 || plot.points.length === 0) return;
    const localX = (clientX - bounds.left) / bounds.width * plotWidth;
    let nearest = plot.points[0];
    for (const point of plot.points) if (Math.abs(x(healthDay(point.day)) - localX) < Math.abs(x(healthDay(nearest.day)) - localX)) nearest = point;
    setCursor(nearest.day);
  };

  return <section className="pt-v3-card pt-health-history" aria-label={t("health.title")}>
    <style>{`
      .pt-fullpage .pt-health-history { display: flex; flex-direction: column; justify-content: space-between; gap: 4px; }
      .pt-fullpage .pt-health-header, .pt-fullpage .pt-health-reading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 10px; }
      .pt-fullpage .pt-health-header h2 { margin: 0; font-size: 11px; line-height: 16px; font-weight: 750; color: #dde6f0; }
      .pt-fullpage .pt-health-ranges { display: inline-flex; padding: 2px; border-radius: 99px; background: rgba(0, 0, 0, 0.42); border: 1px solid rgba(255, 255, 255, 0.085); gap: 2px; }
      .pt-fullpage .pt-health-ranges button.pt-compact-button.DialogButton { min-width: 0 !important; min-height: 20px !important; padding: 2px 7px !important; font-size: 9px !important; line-height: 15px !important; border-radius: 99px !important; margin: 0 !important; border: 0 !important; background: transparent !important; color: #8c9db2 !important; }
      .pt-fullpage .pt-health-ranges button.pt-compact-button.DialogButton.pt-health-range-selected { background: rgba(255, 255, 255, 0.16) !important; color: #fff !important; }
      .pt-fullpage .pt-health-ranges button.pt-compact-button.DialogButton:is(:hover, .gpfocus, :focus-visible) { box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.85) !important; color: #fff !important; }
      .pt-fullpage .pt-health-chart { display: block; border-radius: 8px; background: rgba(6, 9, 14, 0.48); border: 1px solid rgba(255, 255, 255, 0.06); padding: 2px 0; }
      .pt-fullpage .pt-health-chart:is(.gpfocus, .gpfocuswithin, :focus-visible) { box-shadow: inset 0 0 0 1.5px rgba(123, 220, 197, 0.72); outline: none; }
      .pt-fullpage .pt-health-reading { font-size: 10px; line-height: 15px; color: var(--pt-text-2); }
      .pt-fullpage .pt-health-reading strong { font-size: 11.5px; color: var(--pt-mint); }
      .pt-fullpage .pt-health-empty { margin: 6px 0; font-size: 11px; color: var(--pt-muted); }
    `}</style>

    <header className="pt-health-header">
      <h2>{t("health.title")}</h2>
      <Focusable className="pt-health-ranges" flow-children="row" aria-label={t("range.aria")}>
        {([[30, "health.30d"], [90, "health.90d"], [365, "health.365d"], [null, "health.all"]] as const).map(([range, label]) => <Focusable key={range ?? "all"}><DialogButtonSecondary className={`pt-compact-button${days === range ? " pt-health-range-selected" : ""}`} aria-pressed={days === range} onClick={() => { setDays(range); setCursor(null); }}>{t(label)}</DialogButtonSecondary></Focusable>)}
      </Focusable>
    </header>

    <PageQueryStatus loading={query.loading && !query.data} error={query.error} retry={query.refresh} />

    {selected ? <div className="pt-health-reading" aria-live="polite">
      <time dateTime={selected.day}>{dateText(healthDay(selected.day))}</time>
      <span>{valueText(selected.full_capacity, "", selected.capacity_unit === "mAh" ? 0 : 2).trimEnd()} / {valueText(selected.design_capacity, selected.capacity_unit, selected.capacity_unit === "mAh" ? 0 : 2)}</span>
      <strong><SemanticValue value={selected.health_percent} unit="%" role="battery" digits={1} /></strong>
    </div> : !query.loading && !query.error && <p className="pt-health-empty">{t("health.empty")}</p>}

    <Focusable noFocusRing className="pt-health-chart" tabIndex={plot.points.length ? 0 : -1} aria-label={t("health.title")} onGamepadDirection={(event) => {
      if (!plot.points.length) return false;
      if (event.detail.button !== GamepadButton.DIR_LEFT && event.detail.button !== GamepadButton.DIR_RIGHT) return false;
      const next = Math.max(0, Math.min(plot.points.length - 1, selectedIndex + (event.detail.button === GamepadButton.DIR_RIGHT ? 1 : -1)));
      setCursor(plot.points[next].day);
      event.preventDefault();
      return true;
    }}>
      <svg ref={svgRef} width="100%" height="132" viewBox={`0 0 ${plotWidth} 132`} style={{ display: "block", cursor: "crosshair" }}
        onPointerDown={(event) => { gesture.current = { x: event.clientX, y: event.clientY, active: true, moved: false }; chooseAt(event.clientX, event.currentTarget); }}
        onPointerMove={(event) => { if (!gesture.current.active) return; if (Math.abs(event.clientX - gesture.current.x) > 4) gesture.current.moved = true; chooseAt(event.clientX, event.currentTarget); }}
        onPointerUp={() => { gesture.current.active = false; }}
        onPointerCancel={() => { gesture.current.active = false; }}>
        <defs>
          <linearGradient id="ptHealthArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#7bdcc5" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#7bdcc5" stopOpacity="0.01" />
          </linearGradient>
        </defs>
        <title>{t("health.title")}</title>
        {[plot.minimum, (plot.minimum + plot.maximum) / 2, plot.maximum].map((value) => <g key={value}>
          <line x1={left} x2={right} y1={y(value)} y2={y(value)} stroke="rgba(255,255,255,0.08)" strokeDasharray="3 4" />
          <text x={left - 6} y={y(value) + 3} textAnchor="end" fill="#7c8da2" fontSize="9">{valueText(value, "%", 1)}</text>
        </g>)}
        {ticks.map((day) => <text key={day} x={x(day)} y="123" textAnchor={x(day) < left + 36 ? "start" : x(day) > right - 36 ? "end" : "middle"} fill="#7c8da2" fontSize="9">{dateText(day)}</text>)}
        <g stroke="#7bdcc5" fill="#7bdcc5">
          {plot.segments.filter((segment) => segment.length > 1).map((segment) => {
            const lineD = segment.map((point, index) => `${index ? "L" : "M"} ${x(healthDay(point.day)).toFixed(1)} ${y(point.health_percent).toFixed(1)}`).join(" ");
            const areaD = `${lineD} L ${x(healthDay(segment[segment.length - 1].day)).toFixed(1)} ${bottom} L ${x(healthDay(segment[0].day)).toFixed(1)} ${bottom} Z`;
            return <g key={segment[0].day}>
              <path d={areaD} fill="url(#ptHealthArea)" stroke="none" />
              <path d={lineD} fill="none" strokeWidth="2" strokeLinejoin="round" />
            </g>;
          })}
          {plot.points.map((point) => <circle key={point.day} cx={x(healthDay(point.day))} cy={y(point.health_percent)} r={point.day === selected?.day ? 4 : 2.4} fill={point.day === selected?.day ? "#fff" : "#7bdcc5"} stroke="#0c1017" strokeWidth="1.2"><title>{point.day} · {valueText(point.health_percent, "%", 1)}</title></circle>)}
        </g>
        {selected && <line x1={x(healthDay(selected.day))} x2={x(healthDay(selected.day))} y1={top} y2={bottom} stroke="#fff" opacity="0.35" strokeDasharray="3 3" />}
      </svg>
    </Focusable>
  </section>;
}
