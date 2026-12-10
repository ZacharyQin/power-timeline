import { DialogButton, Focusable } from "@decky/ui";
import { useEffect, useMemo, useState } from "react";
import { FaChevronDown, FaChevronUp, FaGamepad, FaStream } from "react-icons/fa";
import { getTimeline } from "./backend";
import { batteryStateText, IconLabel, SemanticValue, supplyText, durationText, timeText } from "./components";
import { t } from "./i18n";
import { PageQueryStatus } from "./FullPage";
import { useQuery, useSnapshot } from "./data";
import { useSailing } from "./sailing";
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
  const [pickerOpen, setPickerOpen] = useState(false);
  const live = useSnapshot(visible);
  const { status: sailing } = useSailing();
  const sample = live.snapshot?.sample ?? null;
  const key = `timeline:${view.range}`;
  const refreshMs = view.range === "1d" ? 10_000 : 30_000;
  const query = useQuery(key, () => {
    const current = getView();
    const bounds = current.live ? rangeBounds(current.range) : current.bounds;
    return getTimeline(bounds.start, bounds.end, 600, rangeBucket(current.range));
  }, visible, refreshMs, true);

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
  const limitPct = sailing?.native_enabled ? sailing.native_limit_percent : null;

  return <div className="pt-timeline">
    <style>{`
      .pt-fullpage .pt-timeline { container: pt-timeline / inline-size; display: flex; flex-direction: column; gap: 7px; width: 100%; max-width: 1440px; margin-inline: auto; }
      .pt-fullpage .pt-timeline .pt-toolbar { margin-bottom: 0; justify-content: space-between; align-items: center; }
      .pt-fullpage .pt-timeline .pt-toolbar-left { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; min-width: 0; }
      .pt-fullpage .pt-range-tabs {
        display: inline-flex; gap: 2px; padding: 2px; border-radius: 99px;
        background: rgba(0, 0, 0, 0.42); border: 1px solid rgba(255, 255, 255, 0.085);
      }
      .pt-fullpage .pt-range-tabs > div { flex: 0 0 auto; width: auto; }
      .pt-fullpage .pt-page-frame button.pt-range-tab.DialogButton {
        width: auto !important; min-width: 42px !important; min-height: 22px !important;
        padding: 2px 9px !important; font-size: 9.8px !important; line-height: 16px !important; border-radius: 99px !important; margin: 0 !important;
        background: transparent !important; border: 0 !important; color: #8c9db2 !important; white-space: nowrap !important;
      }
      .pt-fullpage .pt-page-frame button.pt-range-tab.DialogButton.pt-range-tab-active {
        background: rgba(255, 255, 255, 0.16) !important; color: #fff !important;
      }
      .pt-fullpage .pt-page-frame button.pt-range-tab.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.85) !important; color: #fff !important;
      }
      .pt-fullpage .pt-chip-switch {
        position: relative; display: inline-flex; align-items: center; gap: 5px;
        padding: 3px 9px; border-radius: 99px; cursor: pointer; font-size: 9.8px; font-weight: 700;
        border: 1px solid rgba(255, 255, 255, 0.11); background: rgba(255, 255, 255, 0.045); color: #b8c6d6;
        transition: all 0.14s ease;
      }
      .pt-fullpage .pt-chip-switch.on {
        background: rgba(123, 220, 197, 0.16); border-color: rgba(123, 220, 197, 0.48); color: var(--pt-mint);
      }
      .pt-fullpage .pt-chip-switch:is(:hover, .gpfocus, .gpfocuswithin, :focus-within) {
        border-color: rgba(123, 220, 197, 0.85); box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45); color: #fff; outline: none;
      }
      .pt-fullpage .pt-chip-switch i {
        width: 5.5px; height: 5.5px; border-radius: 50%; display: inline-block;
        background: #6f8096; transition: background 0.14s ease;
      }
      .pt-fullpage .pt-chip-switch.on i { background: var(--pt-mint); box-shadow: 0 0 6px var(--pt-mint); }
      .pt-fullpage .pt-chip-switch input {
        position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer;
      }
      .pt-fullpage .pt-timeline-boundaries { margin: 0; font-size: 9.2px; line-height: 14px; color: var(--pt-muted); }

      .pt-fullpage .pt-timeline-workbench { display: grid; grid-template-columns: minmax(0, 1fr); gap: 9px; align-items: stretch; }
      .pt-fullpage .pt-timeline-workbench > * { min-width: 0; }
      .pt-fullpage .pt-timeline-workbench .pt-chart-panel { padding: 8px 10px 7px; }
      .pt-fullpage .pt-timeline-side {
        box-sizing: border-box; padding: 9px 10px; border: 1px solid var(--pt-border); border-radius: 10px;
        background: linear-gradient(180deg, rgba(255, 255, 255, 0.044), rgba(255, 255, 255, 0.022));
        display: flex; flex-direction: column; justify-content: space-between; gap: 6px;
      }
      .pt-fullpage .pt-tl-hero-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; align-items: end; }
      .pt-fullpage .pt-tl-hero-num { font-size: 20px; font-weight: 850; line-height: 1.05; letter-spacing: -0.4px; }
      .pt-fullpage .pt-tl-hero-num.md { font-size: 16px; }

      .pt-fullpage .pt-filmstrip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 7px; }
      .pt-fullpage .pt-filmstrip > div { min-width: 0; width: 100%; }
      .pt-fullpage button.pt-story-card.DialogButton {
        position: relative; width: 100% !important; min-width: 0 !important; min-height: 0 !important;
        padding: 6px 8px 6px 10px !important; border-radius: 9px !important;
        background: rgba(255, 255, 255, 0.032); border: 1px solid rgba(255, 255, 255, 0.08);
        display: flex !important; flex-direction: column !important; align-items: stretch !important; gap: 2px;
        text-align: left !important; overflow: hidden; box-sizing: border-box;
      }
      .pt-fullpage button.pt-story-card.DialogButton::before {
        content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: var(--pt-story-accent, var(--pt-mint));
      }
      .pt-fullpage button.pt-story-card.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(255, 255, 255, 0.08) !important; border-color: rgba(255, 255, 255, 0.34) !important;
      }
      .pt-fullpage .pt-story-top { display: flex; justify-content: space-between; gap: 4px; font-size: 8.2px; color: var(--pt-muted); font-weight: 650; }
      .pt-fullpage .pt-story-title { font-size: 10px; font-weight: 780; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pt-fullpage .pt-story-meta { font-size: 8.6px; color: var(--pt-story-accent, var(--pt-mint)); font-weight: 750; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

      .pt-fullpage .pt-timeline-events {
        display: flex; flex-direction: column; gap: 6px;
        padding: 6px 9px; border-radius: 9px;
        background: linear-gradient(180deg, rgba(255, 255, 255, 0.036), rgba(6, 9, 14, 0.48));
        border: 1px solid rgba(255, 255, 255, 0.08);
      }
      .pt-fullpage .pt-ev-bar {
        display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 10px; min-width: 0;
      }
      .pt-fullpage .pt-ev-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; }
      .pt-fullpage .pt-ev-label { font-size: 10px; font-weight: 750; color: var(--pt-text-2); white-space: nowrap; flex-shrink: 0; }
      .pt-fullpage button.pt-ev-trigger.DialogButton {
        width: auto !important; max-width: 100%; min-width: 0 !important; min-height: 24px !important;
        padding: 2px 9px !important; border-radius: 7px !important;
        background: rgba(6, 9, 14, 0.62) !important; border: 1px solid rgba(255, 255, 255, 0.12) !important;
        color: #dde6f0 !important; font-size: 10px !important; font-weight: 650 !important;
        display: inline-flex !important; align-items: center !important; gap: 6px !important;
      }
      .pt-fullpage button.pt-ev-trigger.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(255, 255, 255, 0.11) !important; border-color: rgba(123, 220, 197, 0.52) !important; color: #fff !important;
      }
      .pt-fullpage .pt-ev-trigger-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 340px; }
      .pt-fullpage .pt-ev-count {
        padding: 0 5px; border-radius: 99px; font-size: 8.5px; font-weight: 750;
        background: rgba(123, 220, 197, 0.14); color: var(--pt-mint); border: 1px solid rgba(123, 220, 197, 0.34);
      }
      .pt-fullpage .pt-ev-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; display: inline-block; }
      .pt-fullpage .pt-ev-menu {
        display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px;
        max-height: 146px; overflow-y: auto; padding-top: 6px;
        border-top: 1px solid rgba(255, 255, 255, 0.07); scrollbar-width: none;
      }
      .pt-fullpage .pt-ev-menu::-webkit-scrollbar { display: none; }
      .pt-fullpage .pt-ev-menu > div { min-width: 0; width: 100%; }
      .pt-fullpage button.pt-ev-item.DialogButton {
        width: 100% !important; min-width: 0 !important; min-height: 25px !important;
        padding: 3px 8px !important; border-radius: 7px !important;
        background: rgba(255, 255, 255, 0.03) !important; border: 1px solid rgba(255, 255, 255, 0.07) !important;
        color: #cfdbe8 !important; font-size: 9.5px !important; font-weight: 650 !important;
        display: flex !important; align-items: center !important; justify-content: space-between !important; gap: 6px !important;
        text-align: left !important; box-sizing: border-box !important;
      }
      .pt-fullpage button.pt-ev-item.DialogButton.active {
        background: rgba(123, 220, 197, 0.14) !important; border-color: rgba(123, 220, 197, 0.45) !important; color: #fff !important;
      }
      .pt-fullpage button.pt-ev-item.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(255, 255, 255, 0.11) !important; border-color: rgba(255, 255, 255, 0.42) !important; color: #fff !important;
      }
      .pt-fullpage .pt-ev-item-main { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; }
      .pt-fullpage .pt-ev-item-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .pt-fullpage .pt-ev-item-meta { font-size: 8.5px; color: var(--pt-muted); white-space: nowrap; flex-shrink: 0; }
      .pt-fullpage .pt-timeline-event { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; font-size: 10px; }
      .pt-fullpage button.pt-ev-open.DialogButton {
        min-height: 24px !important; padding: 2px 9px !important; font-size: 9.8px !important;
        background: rgba(123, 220, 197, 0.14) !important; border-color: rgba(123, 220, 197, 0.42) !important; color: var(--pt-mint) !important;
      }
      .pt-fullpage button.pt-ev-open.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(123, 220, 197, 0.24) !important; border-color: rgba(123, 220, 197, 0.72) !important; color: #fff !important;
      }
      @container pt-timeline (min-width: 580px) {
        .pt-fullpage .pt-timeline-workbench { grid-template-columns: minmax(0, 1fr) clamp(168px, 22%, 276px); }
      }
      @container pt-scroll (min-height: 540px) {
        .pt-fullpage .pt-timeline { flex: 1 1 auto; min-height: calc(100cqh - 24px); }
      }
      @container pt-timeline (min-width: 880px) {
        .pt-fullpage .pt-timeline { gap: 11px; }
        .pt-fullpage .pt-timeline-workbench { flex: 1 1 auto; min-height: max(360px, calc(100cqh - 196px)); gap: 12px; }
        .pt-fullpage .pt-timeline-workbench .pt-chart-panel { padding: 12px 14px; }
        .pt-fullpage .pt-timeline-side { padding: 14px 15px; gap: 10px; border-radius: 12px; }
        .pt-fullpage .pt-tl-hero-num { font-size: 28px; }
        .pt-fullpage .pt-tl-hero-num.md { font-size: 22px; }
        .pt-fullpage .pt-page-frame button.pt-range-tab.DialogButton { min-height: 28px !important; padding: 4px 13px !important; font-size: 11.5px !important; }
        .pt-fullpage .pt-chip-switch { padding: 5px 13px; font-size: 11.5px; gap: 7px; }
        .pt-fullpage .pt-timeline-boundaries { font-size: 11px; }
        .pt-fullpage .pt-filmstrip { gap: 10px; }
        .pt-fullpage button.pt-story-card.DialogButton { padding: 9px 11px 9px 13px !important; gap: 4px; border-radius: 10px !important; }
        .pt-fullpage .pt-story-top { font-size: 10px; }
        .pt-fullpage .pt-story-title { font-size: 12px; }
        .pt-fullpage .pt-story-meta { font-size: 10.5px; }
        .pt-fullpage .pt-timeline-events { padding: 9px 13px; border-radius: 10px; }
        .pt-fullpage .pt-ev-label { font-size: 11.5px; }
        .pt-fullpage button.pt-ev-trigger.DialogButton { min-height: 29px !important; padding: 4px 12px !important; font-size: 11.5px !important; }
      }
      @container pt-timeline (max-width: 579px) {
        .pt-fullpage .pt-filmstrip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
    `}</style>

    <Focusable className="pt-toolbar" flow-children="row">
      <div className="pt-toolbar-left">
        <Focusable className="pt-range-tabs" flow-children="row" role="tablist" aria-label={t("range.aria")}>
          {([["1d", "range.1d"], ["3d", "range.3d"], ["7d", "range.7d"]] as const).map(([id, label]) => <Focusable key={id} preferredFocus={view.focus === "range" && view.range === id}><DialogButton className={`pt-compact-button pt-range-tab${view.range === id ? " pt-range-tab-active" : ""}`} onClick={() => updateView({ range: id, bounds: rangeBounds(id), live: true, cursor: null, event: null, focus: "range" })}>{t(label)}</DialogButton></Focusable>)}
        </Focusable>
        <Focusable
          noFocusRing
          className={`pt-chip-switch${view.hardware ? " on" : ""}`}
          onActivate={() => updateView({ hardware: !view.hardware })}
          onOKButton={() => updateView({ hardware: !view.hardware })}
        >
          <i aria-hidden="true" />
          <span>{t("range.hardware")}</span>
          <input
            type="checkbox"
            role="switch"
            aria-label={t("range.hardware")}
            checked={view.hardware}
            onChange={(e) => updateView({ hardware: e.target.checked })}
          />
        </Focusable>
      </div>
      <p className="pt-timeline-boundaries">{query.data ? `${t("chart.coverage")} ${durationText(query.data.coverage_seconds)} / ${durationText(query.data.end - query.data.start)}` : `${timeText(displayedBounds.start)} — ${timeText(displayedBounds.end)}`}</p>
    </Focusable>

    <PageQueryStatus loading={false} error={query.error} retry={query.refresh} />

    <div className="pt-timeline-workbench">
      <div className="pt-chart-panel">
        <TimeSeriesChart
          timeline={query.data ?? displayedBounds}
          totals={false}
          showGames
          v3
          chargeLimitPct={limitPct}
          cursor={view.cursor}
          onCursor={(cursor) => updateView({ cursor, live: false, focus: "cursor" })}
          hardware={view.hardware}
          preferredFocus={view.focus === "cursor"}
        />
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

        <div className="pt-v3-dark" style={{ padding: "4px 7px", fontSize: 9, color: "var(--pt-text-2)", display: "flex", justifyContent: "space-between" }}>
          <span>{inspected ? supplyText(inspected.supply) : "—"}</span>
          <span>{view.live ? t("range.live") : t("range.fixed")}</span>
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

    {events.length > 0 && <section className="pt-timeline-events" aria-label={t("events.title")}>
      <div className="pt-ev-bar">
        <div className="pt-ev-left">
          <span className="pt-ev-label"><IconLabel icon={FaStream}>{t("events.pick")}</IconLabel></span>
          <Focusable preferredFocus={view.focus === "event"}>
            <DialogButton
              className="pt-compact-button pt-ev-trigger"
              data-event-picker="1"
              aria-label={t("events.pick")}
              aria-expanded={pickerOpen}
              onClick={() => setPickerOpen((open) => !open)}
            >
              {view.event && <i className="pt-ev-dot" style={{ background: view.event.kind === "game" ? (gameColorMap.get((view.event as GameTimelineEvent).game_id) ?? "#78b9ff") : view.event.kind === "supply" ? "#e6d58a" : "#7c8da2" }} />}
              <span className="pt-ev-trigger-text">
                {view.event
                  ? (isSleepEvent(view.event)
                    ? t("events.sleepOption", { time: timeText(view.event.timestamp), duration: durationText(view.event.end - view.event.timestamp) })
                    : `${timeText(view.event.timestamp)} · ${timelineEventLabel(view.event)}`)
                  : t("events.placeholder")}
              </span>
              <span className="pt-ev-count">{events.length}</span>
              {pickerOpen ? <FaChevronUp size={9} aria-hidden="true" /> : <FaChevronDown size={9} aria-hidden="true" />}
            </DialogButton>
          </Focusable>
        </div>
        {view.event && <div className="pt-timeline-event">
          <time dateTime={new Date(view.event.timestamp * 1000).toISOString()} className="pt-muted">{timeText(view.event.timestamp, true)}</time>
          <span style={{ fontWeight: 700, color: "#eef4fa" }}>{timelineEventLabel(view.event)}</span>
          {view.event.session_id && <Focusable><DialogButton className="pt-compact-button pt-ev-open" onClick={() => { if (view.event?.session_id) openSession(view.event.session_id, "timeline"); }}><IconLabel icon={FaGamepad}>{t("events.openSession")}</IconLabel></DialogButton></Focusable>}
        </div>}
      </div>
      {pickerOpen && <Focusable className="pt-ev-menu" flow-children="column" role="listbox" aria-label={t("events.pick")}>
        {events.map((event, index) => {
          const isGame = event.kind === "game";
          const dotColor = isGame ? (gameColorMap.get((event as GameTimelineEvent).game_id) ?? "#78b9ff") : event.kind === "supply" ? "#e6d58a" : "#7c8da2";
          const kindLabel = isGame ? t("events.game") : event.kind === "supply" ? t("events.supply") : t("events.gap");
          const itemLabel = isSleepEvent(event)
            ? t("events.sleepOption", { time: timeText(event.timestamp), duration: durationText(event.end - event.timestamp) })
            : timelineEventLabel(event);
          return <Focusable key={`${event.kind}:${event.timestamp}:${index}`}>
            <DialogButton
              className={`pt-ev-item${selectedEvent === index ? " active" : ""}`}
              data-event-index={index}
              data-event-kind={event.kind}
              onClick={() => {
                updateView({ event, cursor: event.timestamp, live: false, focus: "event" });
                setPickerOpen(false);
              }}
            >
              <span className="pt-ev-item-main">
                <i className="pt-ev-dot" style={{ background: dotColor }} />
                <span className="pt-ev-item-title">{itemLabel}</span>
              </span>
              <span className="pt-ev-item-meta">{timeText(event.timestamp)} · {kindLabel}</span>
            </DialogButton>
          </Focusable>;
        })}
      </Focusable>}
    </section>}
  </div>;
}
