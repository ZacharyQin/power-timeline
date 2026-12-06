import { DialogButton, Dropdown, Focusable, Toggle } from "@decky/ui";
import { useEffect, useMemo } from "react";
import { FaGamepad, FaMicrochip, FaStream } from "react-icons/fa";
import { getTimeline } from "./backend";
import { batteryStateText, IconLabel, SemanticValue, supplyText, durationText, timeText } from "./components";
import { t } from "./i18n";
import { PageQueryStatus } from "./FullPage";
import { useQuery, useSnapshot } from "./data";
import { TimeSeriesChart } from "./TimeSeriesChart";
import { getView, openSession, rangeBounds, rangeBucket, updateView, useView } from "./viewState";
import { getGameIntervals, isSleepEvent, timelineEventLabel } from "./timelineEvents";
import type { GameTimelineEvent, Sample } from "./types";

function nearestSample(points: Sample[], cursor: number | null, fallback: Sample | null): Sample | null {
  if (!points.length) return fallback;
  if (cursor === null) return points[points.length - 1] ?? fallback;
  let best = points[0];
  let bestDist = Math.abs(best.timestamp - cursor);
  for (let i = 1; i < points.length; i += 1) {
    const d = Math.abs(points[i].timestamp - cursor);
    if (d < bestDist) { best = points[i]; bestDist = d; }
  }
  return best;
}

export function BatteryTimeline({ visible }: { visible: boolean }) {
  const view = useView();
  const live = useSnapshot(visible);
  const sample = live.snapshot?.sample ?? null;
  const key = `timeline:${view.range}`;
  const query = useQuery(key, () => {
    const current = getView();
    const bounds = current.live ? rangeBounds(current.range) : current.bounds;
    return getTimeline(bounds.start, bounds.end, 600, rangeBucket(current.range));
  }, visible);

  useEffect(() => {
    if (view.live && query.data) updateView({ bounds: { start: query.data.start, end: query.data.end } });
  }, [query.data, view.live]);

  const displayedBounds = query.data ?? view.bounds;
  const events = query.data?.events ?? [];
  const points = query.data?.points ?? [];
  const inspected = useMemo(() => nearestSample(points, view.cursor, sample), [points, view.cursor, sample]);
  const gameColorMap = useMemo(() => {
    const map = new Map<string, string>();
    if (query.data) {
      for (const g of getGameIntervals(query.data).games) map.set(g.id, g.color);
    }
    return map;
  }, [query.data]);

  const filmstripEvents = useMemo(() => {
    const candidates = events.filter((e) => e.kind === "game" || e.kind === "supply");
    return candidates.slice(-4).reverse();
  }, [events]);

  const selectedEvent = events.findIndex((event) => view.event !== null && event.kind === view.event.kind && event.timestamp === view.event.timestamp && event.session_id === view.event.session_id);
  const charging = inspected?.battery_state === "Charging";
  const sysW = inspected?.system_w ?? null;

  return <div className="pt-timeline">
    <style>{`
      .pt-fullpage .pt-timeline { container: pt-timeline / inline-size; display: flex; flex-direction: column; gap: 8px; }
      .pt-fullpage .pt-timeline .pt-toolbar { margin-bottom: 0; justify-content: space-between; }
      .pt-fullpage .pt-timeline .pt-toolbar-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
      .pt-fullpage .pt-timeline .pt-control { min-width: 0; max-width: 100%; }
      .pt-fullpage .pt-range-tabs {
        display: inline-flex; gap: 2px; padding: 2px; border-radius: 99px;
        background: rgba(0, 0, 0, 0.4); border: 1px solid rgba(255, 255, 255, 0.085);
      }
      .pt-fullpage .pt-page-frame button.pt-range-tab.DialogButton {
        min-width: 44px; min-height: 24px; padding: 3px 9px; font-size: 10px; border-radius: 99px;
        background: transparent; border: 0; color: #8c9db2;
      }
      .pt-fullpage .pt-range-tab-active:not(.gpfocus):not(:focus-visible) {
        background: rgba(255, 255, 255, 0.16) !important; color: #fff !important;
      }
      .pt-fullpage .pt-timeline-boundaries { margin: 0; font-size: 9.5px; line-height: 14px; color: var(--pt-muted); }

      .pt-fullpage .pt-timeline-workbench { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; align-items: stretch; }
      .pt-fullpage .pt-timeline-workbench > * { min-width: 0; }
      .pt-fullpage .pt-timeline-side {
        box-sizing: border-box; padding: 10px 11px; border: 1px solid var(--pt-border); border-radius: 10px;
        background: linear-gradient(180deg, rgba(255, 255, 255, 0.044), rgba(255, 255, 255, 0.022));
        display: flex; flex-direction: column; justify-content: space-between; gap: 8px;
      }
      .pt-fullpage .pt-tl-hero-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; align-items: end; }
      .pt-fullpage .pt-tl-hero-num { font-size: 21px; font-weight: 850; line-height: 1.05; letter-spacing: -0.4px; }
      .pt-fullpage .pt-tl-hero-num.md { font-size: 17px; }

      .pt-fullpage .pt-filmstrip { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 7px; }
      .pt-fullpage button.pt-story-card.DialogButton {
        position: relative; width: 100%; min-height: 0; padding: 7px 9px 7px 11px; border-radius: 9px;
        background: rgba(255, 255, 255, 0.032); border: 1px solid rgba(255, 255, 255, 0.08);
        display: flex; flex-direction: column; align-items: stretch; gap: 2px; text-align: left; overflow: hidden;
      }
      .pt-fullpage button.pt-story-card.DialogButton::before {
        content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: var(--pt-story-accent, var(--pt-mint));
      }
      .pt-fullpage button.pt-story-card.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(255, 255, 255, 0.075); border-color: rgba(255, 255, 255, 0.28);
      }
      .pt-fullpage .pt-story-top { display: flex; justify-content: space-between; gap: 6px; font-size: 8.5px; color: var(--pt-muted); font-weight: 650; }
      .pt-fullpage .pt-story-title { font-size: 10.5px; font-weight: 780; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pt-fullpage .pt-story-meta { font-size: 9px; color: var(--pt-story-accent, var(--pt-mint)); font-weight: 750; }

      .pt-fullpage .pt-timeline-events {
        display: flex; flex-direction: column; gap: 6px;
        padding: 8px 10px; border-radius: 9px; background: rgba(6, 9, 14, 0.42); border: 1px solid rgba(255, 255, 255, 0.065);
      }
      .pt-fullpage .pt-timeline-event { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; font-size: 10.5px; }
      @container pt-timeline (min-width: 580px) {
        .pt-fullpage .pt-timeline-workbench { grid-template-columns: minmax(0, 1fr) 174px; }
      }
    `}</style>

    <Focusable className="pt-toolbar" flow-children="row">
      <div className="pt-toolbar-left">
        <Focusable className="pt-range-tabs" flow-children="row" role="tablist" aria-label={t("range.aria")}>
          {([["1d", "range.1d"], ["3d", "range.3d"], ["7d", "range.7d"]] as const).map(([id, label]) => <Focusable key={id} preferredFocus={view.focus === "range" && view.range === id}><DialogButton className={`pt-compact-button pt-range-tab${view.range === id ? " pt-range-tab-active" : ""}`} onClick={() => updateView({ range: id, bounds: rangeBounds(id), live: true, cursor: null, event: null, focus: "range" })}>{t(label)}</DialogButton></Focusable>)}
        </Focusable>
        <Focusable className="pt-control" aria-label={t("range.hardware")}>
          <span><IconLabel icon={FaMicrochip}>{t("range.hardware")}</IconLabel></span>
          <Toggle aria-label={t("range.hardware")} value={view.hardware} onChange={(hardware) => updateView({ hardware })} />
        </Focusable>
      </div>
      <p className="pt-timeline-boundaries">{view.live ? t("range.live") : t("range.fixed")} · {timeText(displayedBounds.start, true)} — {timeText(displayedBounds.end, true)}</p>
    </Focusable>

    <PageQueryStatus loading={false} error={query.error} retry={query.refresh} />

    <div className="pt-timeline-workbench">
      <div className="pt-chart-panel">
        <TimeSeriesChart timeline={query.data ?? displayedBounds} totals={false} showGames cursor={view.cursor} onCursor={(cursor) => updateView({ cursor, live: false, focus: "cursor" })} hardware={view.hardware} preferredFocus={view.focus === "cursor"} />
      </div>

      <aside className="pt-timeline-side" aria-label={t("power.summary")}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
          <span className="pt-v3-tag cyan">{inspected ? timeText(inspected.timestamp) : "—"}</span>
          <span className={`pt-v3-tag ${charging ? "gold" : "mint"}`}>{inspected ? batteryStateText(inspected.battery_state) : "—"}</span>
        </div>

        <div className="pt-tl-hero-pair">
          <div className="pt-v3-kv">
            <span className="k">{t("power.level")}</span>
            <div className="pt-tl-hero-num"><SemanticValue value={inspected?.battery_percent ?? null} unit="%" role="battery" digits={0} /></div>
          </div>
          <div className="pt-v3-kv">
            <span className="k">{t("series.systemPower")}</span>
            <div className="pt-tl-hero-num md"><SemanticValue value={sysW} unit="W" role="system" digits={1} /></div>
          </div>
        </div>

        <div className="pt-v3-divider" />

        <div className="pt-v3-kv-grid">
          <div className="pt-v3-kv"><span className="k">APU</span><span className="v" style={{ color: "var(--pt-gold)" }}>{inspected?.apu_w != null ? `${inspected.apu_w.toFixed(1)}W` : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">GPU</span><span className="v" style={{ color: "var(--pt-violet)" }}>{inspected?.gpu_w != null ? `${inspected.gpu_w.toFixed(1)}W` : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">CPU</span><span className="v" style={{ color: "var(--pt-blue)" }}>{inspected?.cpu_w != null ? `${inspected.cpu_w.toFixed(1)}W` : "—"}</span></div>
          <div className="pt-v3-kv"><span className="k">SoC</span><span className="v">{inspected?.soc_w != null ? `${inspected.soc_w.toFixed(1)}W` : "—"}</span></div>
        </div>

        <div className="pt-v3-divider" />

        <div className="pt-v3-kv-grid">
          <div className="pt-v3-kv">
            <span className="k">{t("session.systemEnergy")}</span>
            <span className="v"><SemanticValue value={query.data?.system_wh ?? null} unit="Wh" role="system" /></span>
          </div>
          <div className="pt-v3-kv">
            <span className="k">{t("chart.coverage")}</span>
            <span className="v" style={{ fontSize: 10 }}>{query.data ? durationText(query.data.coverage_seconds) : "—"}</span>
          </div>
        </div>

        <div className="pt-v3-dark" style={{ padding: "5px 7px", fontSize: 9.5, color: "var(--pt-text-2)", display: "flex", justifyContent: "space-between" }}>
          <span>{inspected ? supplyText(inspected.supply) : "—"}</span>
          <span>{query.data ? durationText(query.data.end - query.data.start) : "—"}</span>
        </div>
      </aside>
    </div>

    {filmstripEvents.length > 0 && <Focusable className="pt-filmstrip" flow-children="row">
      {filmstripEvents.map((event, idx) => {
        const isGame = event.kind === "game";
        const accent = isGame ? (gameColorMap.get((event as GameTimelineEvent).game_id) ?? "#78b9ff") : "#e6d58a";
        const spanSec = event.end !== null ? Math.max(0, event.end - event.timestamp) : null;
        return <Focusable key={`${event.kind}:${event.timestamp}:${idx}`}>
          <DialogButton className="pt-story-card" style={{ "--pt-story-accent": accent } as React.CSSProperties} onClick={() => {
            if (event.session_id) openSession(event.session_id, "timeline");
            else updateView({ event, cursor: event.timestamp, live: false, focus: "event" });
          }}>
            <div className="pt-story-top">
              <span>{timeText(event.timestamp)}{spanSec ? ` · ${durationText(spanSec)}` : ""}</span>
              <span>{isGame ? "→" : t("events.supply")}</span>
            </div>
            <div className="pt-story-title">{timelineEventLabel(event)}</div>
            <div className="pt-story-meta">{isGame ? t("events.game") : supplyText(event.label)}</div>
          </DialogButton>
        </Focusable>;
      })}
    </Focusable>}

    <section className="pt-timeline-events" aria-label={t("events.title")}>
      {events.length === 0 ? <span className="pt-muted">{query.loading ? t("events.loading") : t("events.empty")}</span> : <>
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
