import { DialogButton, Dropdown, Focusable, GamepadButton, Toggle } from "@decky/ui";
import { useEffect, useState } from "react";
import { FaGamepad, FaMicrochip, FaStream } from "react-icons/fa";
import { getTimeline } from "./backend";
import { batteryStateText, IconLabel, SemanticValue, supplyText, durationText, timeText, valueText } from "./components";
import { t } from "./i18n";
import { PageQueryStatus, PageReading } from "./FullPage";
import { useQuery, useSnapshot } from "./data";
import { TimeSeriesChart } from "./TimeSeriesChart";
import { getView, openSession, rangeBounds, rangeBucket, updateView, useView } from "./viewState";
import { isSleepEvent, timelineEventLabel } from "./timelineEvents";
import type { TemperaturePoint, TemperatureSensor, Timeline } from "./types";

const temperatureSensors = [
  ["chip_c", "qam.partChip"], ["battery_c", "qam.partBattery"],
  ["wireless_c", "qam.partWifi"], ["ssd_c", "qam.partSsd"],
] as const satisfies readonly (readonly [TemperatureSensor, Parameters<typeof t>[0]])[];

function TemperatureHistory({ timeline, cursor, onCursor }: { timeline: Timeline; cursor: number | null; onCursor: (value: number) => void }) {
  const [sensor, setSensor] = useState(0);
  const [key, label] = temperatureSensors[sensor];
  const points = timeline.temperatures?.[key] ?? [];
  const selectedIndex = cursor === null ? points.length - 1 : points.reduce((nearest, point, index) =>
    Math.abs(point.timestamp - cursor) < Math.abs(points[nearest].timestamp - cursor) ? index : nearest, 0);
  const selected = points[selectedIndex];
  const segments: TemperaturePoint[][] = [];
  for (const point of points) {
    const segment = segments[segments.length - 1];
    if (segment?.[0].segment === point.segment) segment.push(point);
    else segments.push([point]);
  }
  const values = points.map((point) => point.celsius);
  const low = Math.floor(Math.min(...values) / 5) * 5;
  const high = Math.max(low + 5, Math.ceil(Math.max(...values) / 5) * 5);
  const left = 62, right = 680, top = 12, bottom = 112;
  const span = Math.max(1, timeline.end - timeline.start);
  const x = (time: number) => left + (time - timeline.start) / span * (right - left);
  const y = (celsius: number) => bottom - (celsius - low) / (high - low) * (bottom - top);
  const move = (step: number) => onCursor(points[Math.max(0, Math.min(points.length - 1, selectedIndex + step))].timestamp);
  return <section className="pt-temperature-history" aria-labelledby="pt-temperature-title">
    <header className="pt-temperature-header">
      <h2 className="pt-section-title" id="pt-temperature-title">{t("temperature.title")}</h2>
      <Focusable className="pt-control">
        <span>{t("temperature.component")}</span>
        <Dropdown aria-label={t("temperature.component")} menuLabel={t("temperature.component")} selectedOption={sensor}
          rgOptions={temperatureSensors.map(([, name], index) => ({ data: index, label: t(name) }))}
          onChange={(option) => setSensor(Number(option.data))} />
      </Focusable>
    </header>
    {selected ? <>
      <Focusable className="pt-temperature-plot" tabIndex={0} onGamepadDirection={(event) => {
        const button = event.detail.button;
        if (button !== GamepadButton.DIR_LEFT && button !== GamepadButton.DIR_RIGHT) return false;
        move(button === GamepadButton.DIR_LEFT ? -1 : 1);
        return true;
      }}>
        <svg role="img" aria-label={`${t(label)} · °C`} viewBox="0 0 700 140" onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const time = timeline.start + ((event.clientX - rect.left) / rect.width * 700 - left) / (right - left) * span;
          const nearest = points.reduce((best, point) => Math.abs(point.timestamp - time) < Math.abs(best.timestamp - time) ? point : best);
          onCursor(nearest.timestamp);
        }}>
          {[low, (low + high) / 2, high].map((value) => <g key={value}>
            <line x1={left} x2={right} y1={y(value)} y2={y(value)} stroke="currentColor" opacity="0.18" />
            <text x={left - 8} y={y(value) + 4} textAnchor="end" fill="currentColor" fontSize="12">{valueText(value, "°C", Number.isInteger(value) ? 0 : 1)}</text>
          </g>)}
          <text x={left} y="133" fill="currentColor" fontSize="12">{timeText(timeline.start, true)}</text>
          <text x={right} y="133" textAnchor="end" fill="currentColor" fontSize="12">{timeText(timeline.end, true)}</text>
          <g className="pt-temperature-traces" fill="currentColor" stroke="currentColor">
            {segments.map((segment, index) => segment.length === 1
              ? <circle key={index} cx={x(segment[0].timestamp)} cy={y(segment[0].celsius)} r="2.5" />
              : <path key={index} d={segment.map((point, pointIndex) => `${pointIndex ? "L" : "M"}${x(point.timestamp)} ${y(point.celsius)}`).join(" ")} fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke" />)}
          </g>
          <line x1={x(selected.timestamp)} x2={x(selected.timestamp)} y1={top} y2={bottom} stroke="currentColor" opacity="0.35" strokeDasharray="3 3" />
          <circle cx={x(selected.timestamp)} cy={y(selected.celsius)} r="4" fill="currentColor" />
        </svg>
      </Focusable>
      <div className="pt-temperature-reading" aria-live="polite"><time dateTime={new Date(selected.timestamp * 1000).toISOString()}>{timeText(selected.timestamp, true)}</time><strong>{valueText(selected.celsius, "°C", 1)}</strong></div>
    </> : <PageReading label={t("temperature.empty")} />}
  </section>;
}

export function BatteryTimeline({ visible }: { visible: boolean }) {
  const view = useView();
  const live = useSnapshot(visible);
  const sample = live.snapshot?.sample ?? null;
  const key = `timeline:${view.range}`;
  const query = useQuery(key, () => {
    const current = getView();
    const bounds = current.live ? rangeBounds(current.range) : current.bounds;
    return getTimeline(bounds.start, bounds.end, 600, rangeBucket(current.range), true);
  }, visible);
  useEffect(() => {
    if (view.live && query.data) updateView({ bounds: { start: query.data.start, end: query.data.end } });
  }, [query.data, view.live]);
  const displayedBounds = query.data ?? view.bounds;
  const events = query.data?.events ?? [];
  const selectedEvent = events.findIndex((event) => view.event !== null && event.kind === view.event.kind && event.timestamp === view.event.timestamp && event.session_id === view.event.session_id);
  return <div className="pt-timeline">
    <style>{`
      .pt-fullpage .pt-timeline { container: pt-timeline / inline-size; }
      .pt-fullpage .pt-timeline .pt-control { min-width: 0; max-width: 100%; }
      .pt-fullpage .pt-timeline-workbench { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; align-items: stretch; }
      .pt-fullpage .pt-timeline-workbench > * { min-width: 0; }
      .pt-fullpage .pt-timeline-side { box-sizing: border-box; padding: 12px; border: 1px solid var(--pt-border); border-radius: 6px; background: var(--pt-surface); }
      .pt-fullpage .pt-timeline-side .pt-reading { margin: 0; }
      .pt-fullpage .pt-timeline-side .pt-reading + .pt-reading { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--pt-border); }
      .pt-fullpage .pt-timeline-side .pt-reading-value { font-size: 22px; line-height: 28px; font-weight: 600; }
      .pt-fullpage .pt-range-tabs { display: flex; gap: 3px; padding: 3px; border-radius: 6px; background: var(--pt-surface); }
      .pt-fullpage .pt-page-frame button.pt-range-tab.DialogButton { min-width: 64px; padding: 4px 8px; font-size: 12px; }
      .pt-fullpage .pt-range-tab-active:not(.gpfocus):not(:focus-visible) { background: color-mix(in srgb, currentColor 12%, transparent); box-shadow: inset 0 -2px 0 currentColor; }
      .pt-fullpage .pt-timeline-boundaries { margin: 0 0 8px; font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
      .pt-fullpage .pt-timeline-side .pt-coverage-duration { font-size: 14px; line-height: 22px; font-weight: 400; }
      .pt-fullpage .pt-temperature-history { margin-top: 24px; }
      .pt-fullpage .pt-temperature-header, .pt-fullpage .pt-temperature-reading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
      .pt-fullpage .pt-temperature-header .pt-section-title { margin: 0; }
      .pt-fullpage .pt-temperature-plot { margin-top: 10px; border: 1px solid var(--pt-border); border-radius: 6px; background: var(--pt-surface); }
      .pt-fullpage .pt-temperature-plot svg { display: block; width: 100%; }
      .pt-fullpage .pt-temperature-plot:focus-visible, .pt-fullpage .pt-temperature-plot.gpfocus { outline: 2px solid currentColor; outline-offset: 2px; }
      .pt-fullpage .pt-temperature-traces { color: #8ed8fc; }
      .pt-fullpage .pt-temperature-reading { margin-top: 6px; font-variant-numeric: tabular-nums; }
      .pt-fullpage .pt-timeline-events { margin-top: 24px; }
      .pt-fullpage .pt-timeline-event { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin-top: 12px; }
      .pt-fullpage .pt-timeline-event time { font-variant-numeric: tabular-nums; }
      @container pt-timeline (min-width: 620px) {
        .pt-fullpage .pt-timeline-workbench { grid-template-columns: minmax(0, 1fr) 165px; }
      }
    `}</style>
    <Focusable className="pt-toolbar" flow-children="row">
      <Focusable className="pt-range-tabs" flow-children="row" role="tablist" aria-label={t("range.aria")}>
        {([["1d", "range.1d"], ["3d", "range.3d"], ["7d", "range.7d"]] as const).map(([id, label]) => <Focusable key={id} preferredFocus={view.focus === "range" && view.range === id}><DialogButton className={`pt-compact-button pt-range-tab${view.range === id ? " pt-range-tab-active" : ""}`} onClick={() => updateView({ range: id, bounds: rangeBounds(id), live: true, cursor: null, event: null, focus: "range" })}>{t(label)}</DialogButton></Focusable>)}
      </Focusable>
      <Focusable className="pt-control" aria-label={t("range.hardware")}>
        <span><IconLabel icon={FaMicrochip}>{t("range.hardware")}</IconLabel></span>
        <Toggle aria-label={t("range.hardware")} value={view.hardware} onChange={(hardware) => updateView({ hardware })} />
      </Focusable>
    </Focusable>
    <p className="pt-timeline-boundaries pt-muted">{view.live ? t("range.live") : t("range.fixed")} · {timeText(displayedBounds.start, true)} — {timeText(displayedBounds.end, true)}</p>
    <PageQueryStatus loading={false} error={query.error} retry={query.refresh} />
    <div className="pt-timeline-workbench">
    <div className="pt-chart-panel"><TimeSeriesChart timeline={query.data ?? displayedBounds} totals={false} showGames cursor={view.cursor} onCursor={(cursor) => updateView({ cursor, live: false, focus: "cursor" })} hardware={view.hardware} preferredFocus={view.focus === "cursor"} /></div>
    <aside className="pt-timeline-side" aria-label={t("power.summary")}>
      <PageReading layout="below" label={t("power.level")} description={sample ? <>{batteryStateText(sample.battery_state)} · {supplyText(sample.supply)}</> : undefined}>
        <SemanticValue value={sample?.battery_percent ?? null} unit="%" role="battery" digits={0} />
      </PageReading>
      <PageReading layout="below" label={t("session.systemEnergy")}>
        <SemanticValue value={query.data?.system_wh ?? null} unit="Wh" role="system" />
      </PageReading>
      <PageReading layout="below" label={t("chart.coverage")}>
        <span className="pt-coverage-duration">{query.data ? `${durationText(query.data.coverage_seconds)} / ${durationText(query.data.end - query.data.start)}` : "—"}</span>
      </PageReading>
    </aside>
    </div>
    {query.data && <TemperatureHistory timeline={query.data} cursor={view.cursor} onCursor={(cursor) => updateView({ cursor, live: false })} />}
    <section className="pt-timeline-events" aria-labelledby="pt-timeline-events-title">
      <h2 className="pt-section-title" id="pt-timeline-events-title">{t("events.title")}</h2>
      {events.length === 0 ? <PageReading label={query.loading ? t("events.loading") : t("events.empty")} /> : <>
        <Focusable className="pt-control" preferredFocus={view.focus === "event"}>
          <span><IconLabel icon={FaStream}>{t("events.pick")}</IconLabel></span>
          <Dropdown aria-label={t("events.pick")} menuLabel={t("events.pick")} strDefaultLabel={t("events.placeholder")} selectedOption={selectedEvent < 0 ? null : selectedEvent} rgOptions={events.map((event, index) => ({ data: index, label: isSleepEvent(event) ? t("events.sleepOption", { time: timeText(event.timestamp), duration: durationText(event.end - event.timestamp) }) : t("events.option", { time: timeText(event.timestamp), kind: event.kind === "game" ? t("events.game") : event.kind === "supply" ? t("events.supply") : t("events.gap"), label: timelineEventLabel(event) }) }))} onChange={(option) => {
            const event = events[Number(option.data)];
            if (event) updateView({ event, cursor: event.timestamp, live: false, focus: "event" });
          }} />
        </Focusable>
        {view.event && <div className="pt-timeline-event">
          <time dateTime={new Date(view.event.timestamp * 1000).toISOString()} className="pt-muted">{timeText(view.event.timestamp, true)}{view.event.end !== null ? ` — ${timeText(view.event.end, true)}` : ""}</time>
          <span>{timelineEventLabel(view.event)}{isSleepEvent(view.event) && ` · ${durationText(view.event.end - view.event.timestamp)}`}</span>
          {view.event.session_id && <DialogButton className="pt-compact-button" onClick={() => { if (view.event?.session_id) openSession(view.event.session_id, "timeline"); }}><IconLabel icon={FaGamepad}>{t("events.openSession")}</IconLabel></DialogButton>}
        </div>}
      </>}
    </section>
  </div>;
}
