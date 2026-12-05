import { DialogButton, Focusable, GamepadButton } from "@decky/ui";
import { useMemo, useState } from "react";
import { getTimeline } from "./backend";
import { timeText, valueText } from "./components";
import { useQuery } from "./data";
import { PageQueryStatus } from "./FullPage";
import { numberLocale, t } from "./i18n";
import type { TemperaturePoint, TemperatureSensor } from "./types";
import { useView } from "./viewState";

const ranges = [
  [3600, "temperature.hour"], [86400, "range.1d"], [259200, "range.3d"], [604800, "range.7d"],
] as const;
const sensors = [
  ["chip_c", "qam.partChip"], ["battery_c", "qam.partBattery"],
  ["wireless_c", "temperature.wifi"], ["ssd_c", "temperature.ssd"],
] as const satisfies ReadonlyArray<readonly [TemperatureSensor, Parameters<typeof t>[0]]>;

const width = 1000, height = 100;

function prepare(points: TemperaturePoint[], start: number, end: number) {
  const byTime = new Map(points.map((point) => [point.timestamp, point.celsius]));
  if (!points.length) return { byTime, ticks: [], traces: [] };
  const values = points.map((point) => point.celsius);
  const low = Math.floor(Math.min(...values) / 5) * 5;
  const high = Math.max(low + 5, Math.ceil(Math.max(...values) / 5) * 5);
  const ticks = [high, (low + high) / 2, low];
  const traces: string[][] = [];
  for (let index = 0; index < points.length; index++) {
    const { timestamp, celsius, segment } = points[index];
    const xy = `${((timestamp - start) / (end - start) * width).toFixed(2)} ${((high - celsius) / (high - low) * height).toFixed(2)}`;
    if (segment !== points[index - 1]?.segment) traces.push([xy]);
    else traces[traces.length - 1].push(xy);
  }
  return { byTime, ticks, traces };
}

export function TemperaturePage({ visible }: { visible: boolean }) {
  const view = useView();
  const [range, setRange] = useState<(typeof ranges)[number][0]>(3600);
  const [cursor, setCursor] = useState<number | null>(null);
  const query = useQuery(`temperature:${range}`, () => {
    const end = Date.now() / 1000;
    return getTimeline(end - range, end, 600, Math.max(60, range / 288), true);
  }, visible);
  const timeline = query.data;
  const model = useMemo(() => {
    if (!timeline) return null;
    const { start, end } = timeline;
    const plots = sensors.map(([sensor]) => prepare(timeline.temperatures?.[sensor] ?? [], start, end));
    const times = [...new Set(plots.flatMap((plot) => [...plot.byTime.keys()]))].sort((a, b) => a - b);
    return { plots, times, axis: [start, (start + end) / 2, end] };
  }, [timeline]);
  const times = model?.times ?? [];
  // A rolling query may drop or downsample the pinned timestamp. Keep it while it's in view.
  const latest = times[times.length - 1];
  const pinned = timeline && cursor !== null && cursor >= timeline.start && cursor <= timeline.end;
  const selected = pinned ? cursor : latest;
  const move = (step: -1 | 1) => {
    if (selected == null) return false;
    const next = step === 1 ? times.find((time) => time > selected) : times.slice().reverse().find((time) => time < selected);
    if (next === undefined) return false;
    setCursor(next === latest ? null : next);
    return true;
  };
  const locale = numberLocale();
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(locale, {
    ...(range > 3600 ? { month: "numeric", day: "numeric" } as const : {}), hour: "2-digit", minute: "2-digit",
  }), [locale, range]);
  return <div className="pt-temperature-page">
    <style>{`
      .pt-fullpage .pt-temperature-page { container: pt-temperature / inline-size; max-width: 1480px; }
      .pt-temperature-toolbar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px 20px; margin-bottom: 14px; }
      .pt-temperature-ranges { display: flex; flex-wrap: wrap; gap: 4px; }
      .pt-fullpage .pt-page-frame .pt-temperature-ranges button.pt-compact-button.DialogButton { min-height: 44px; padding-inline: 12px; }
      .pt-temperature-toolbar button[aria-pressed="true"]:not(.gpfocus):not(:focus-visible) { background: color-mix(in srgb, currentColor 14%, transparent); box-shadow: inset 0 -2px 0 currentColor; }
      .pt-temperature-time-wrap { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
      .pt-temperature-time { margin: 0; font-size: 14px; font-variant-numeric: tabular-nums; }
      .pt-fullpage .pt-page-frame .pt-temperature-latest button.pt-compact-button.DialogButton { min-height: 44px; }
      .pt-temperature-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
      .pt-temperature-track { --trace: #8ed8fc; min-width: 0; padding: 12px 14px; border: 1px solid var(--pt-border); border-radius: 6px; background: var(--pt-surface); }
      .pt-temperature-track[data-sensor="battery_c"] { --trace: #8addb5; }
      .pt-temperature-track[data-sensor="wireless_c"] { --trace: #bdb3f3; }
      .pt-temperature-track[data-sensor="ssd_c"] { --trace: #f2c282; }
      .pt-temperature-track-header { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 2px 12px; margin-bottom: 10px; }
      .pt-temperature-track-header h2 { margin: 0; display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 16px; }
      .pt-temperature-track-header h2::before { content: ''; width: 14px; height: 3px; border-radius: 2px; background: var(--trace); }
      .pt-temperature-value { font-weight: 650; font-size: 20px; font-variant-numeric: tabular-nums; }
      .pt-temperature-graph { display: grid; grid-template-columns: 58px minmax(0, 1fr); gap: 8px; padding: 8px 0; }
      .pt-temperature-plot:focus-visible, .pt-temperature-plot.gpfocus { outline: 2px solid currentColor; outline-offset: 4px; border-radius: 2px; }
      .pt-temperature-y { display: flex; flex-direction: column; justify-content: space-between; align-items: end; height: 126px; font-size: 12px; font-variant-numeric: tabular-nums; }
      .pt-temperature-y > span:first-child { transform: translateY(-50%); }
      .pt-temperature-y > span:last-child { transform: translateY(50%); }
      .pt-temperature-svg { display: block; width: 100%; height: 126px; overflow: visible; cursor: crosshair; }
      .pt-temperature-x { grid-column: 2; display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; font-variant-numeric: tabular-nums; }
      .pt-temperature-x > span:last-child { text-align: right; }
      .pt-temperature-traces { color: var(--trace); }
      .pt-temperature-empty { min-height: 154px; display: grid; place-items: center; text-align: center; }
      @container pt-temperature (max-width: 469px) { .pt-temperature-x > span:nth-child(2) { display: none; } }
      @container pt-temperature (min-width: 740px) { .pt-temperature-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
      @container pt-temperature (min-width: 1180px) {
        .pt-temperature-grid { gap: 18px; }
        .pt-temperature-track { padding: 16px 18px; }
        .pt-temperature-y, .pt-temperature-svg { height: 220px; }
        .pt-temperature-empty { min-height: 248px; }
      }
    `}</style>
    <div className="pt-temperature-toolbar">
      <Focusable className="pt-temperature-ranges" flow-children="row" role="group" aria-label={t("range.aria")}>
        {ranges.map(([seconds, label]) => <Focusable key={seconds} preferredFocus={view.focus === "range" && seconds === range}>
          <DialogButton className="pt-compact-button" aria-pressed={seconds === range} onClick={() => {
            if (seconds !== range) { setRange(seconds); setCursor(null); }
          }}>{t(label)}</DialogButton>
        </Focusable>)}
      </Focusable>
      {selected != null && <div className="pt-temperature-time-wrap">
        <time className="pt-temperature-time" dateTime={new Date(selected * 1000).toISOString()}>{timeText(selected, true)}</time>
        <Focusable className="pt-temperature-latest"><DialogButton className="pt-compact-button" aria-pressed={!pinned} onClick={() => setCursor(null)}>{t("temperature.latest")}</DialogButton></Focusable>
      </div>}
    </div>
    <PageQueryStatus loading={query.loading} error={query.error} retry={query.refresh} />
    {timeline && model && <Focusable className="pt-temperature-grid pt-temperature-plot" role="group" aria-label={t("temperature.title")} tabIndex={times.length ? 0 : -1} onGamepadDirection={(event) => {
      const button = event.detail.button;
      if (button !== GamepadButton.DIR_LEFT && button !== GamepadButton.DIR_RIGHT) return false;
      if (!move(button === GamepadButton.DIR_LEFT ? -1 : 1)) return false;
      event.preventDefault();
      return true;
    }}>
      {sensors.map(([sensor, label], index) => {
        const { byTime, ticks, traces } = model.plots[index];
        const reading = selected == null ? undefined : byTime.get(selected);
        const span = timeline.end - timeline.start;
        const marker = selected == null ? null : (selected - timeline.start) / span * width;
        const markY = reading === undefined ? null : (ticks[0] - reading) / (ticks[0] - ticks[2]) * height;
        return <section key={sensor} className="pt-temperature-track" data-sensor={sensor} aria-label={t(label)}>
          <header className="pt-temperature-track-header">
            <h2>{t(label)}</h2>
            <strong className="pt-temperature-value">{reading === undefined ? "—" : valueText(reading, "°C", 1)}</strong>
          </header>
          {traces.length ? <div className="pt-temperature-graph">
              <div className="pt-temperature-y" aria-hidden="true">{ticks.map((tick) => <span key={tick}>{valueText(tick, "°C", Number.isInteger(tick) ? 0 : 1)}</span>)}</div>
              <svg className="pt-temperature-svg" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true" onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                const time = timeline.start + (event.clientX - rect.left) / rect.width * span;
                const nearest = times.reduce((best, point) => Math.abs(point - time) < Math.abs(best - time) ? point : best);
                setCursor(nearest === latest ? null : nearest);
              }}>
                {[0, height / 2, height].map((y) => <line key={y} x1="0" x2={width} y1={y} y2={y} vectorEffect="non-scaling-stroke" stroke="currentColor" opacity=".22" />)}
                <g className="pt-temperature-traces" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
                  {traces.map((trace, segment) => <path key={segment} d={`M${trace.join("L")}${trace.length === 1 ? "h0.01" : ""}`} strokeWidth={trace.length === 1 ? 4 : 2} vectorEffect="non-scaling-stroke" />)}
                </g>
                {marker !== null && <line className="pt-temperature-marker" x1={marker} x2={marker} y1="0" y2={height} vectorEffect="non-scaling-stroke" stroke="currentColor" opacity=".55" strokeDasharray="3 4" />}
                {marker !== null && markY !== null && <path d={`M${marker} ${markY}h0.01`} stroke="var(--trace)" strokeLinecap="round" strokeWidth="6" vectorEffect="non-scaling-stroke" />}
              </svg>
              <div className="pt-temperature-x" aria-hidden="true">{model.axis.map((time) => <span key={time}>{timeFormat.format(time * 1000)}</span>)}</div>
            </div> : <div className="pt-temperature-empty"><p className="pt-muted">{t("temperature.empty")}</p></div>}
        </section>;
      })}
    </Focusable>}
    <div className="pt-temperature-announcement" role="status" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)" }}>
      {pinned && selected != null && model && `${timeText(selected, true)} · ${sensors.map(([, label], index) => {
        const reading = model.plots[index].byTime.get(selected);
        return `${t(label)}: ${reading === undefined ? "—" : valueText(reading, "°C", 1)}`;
      }).join(" · ")}`}
    </div>
  </div>;
}
