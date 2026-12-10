import { Focusable } from "@decky/ui";
import { useMemo } from "react";
import { getSessionDetail } from "./backend";
import { GameIcon } from "./GameIcon";
import { Restrictions, SemanticValue, batteryStateText, durationText, reasonText, sessionLabel, supplyText, timeText } from "./components";
import { displayGameName, t } from "./i18n";
import { PageQueryStatus } from "./FullPage";
import { useQuery } from "./data";
import { useSailing } from "./sailing";
import { TimeSeriesChart } from "./TimeSeriesChart";
import type { GameTimelineEvent, Sample } from "./types";
import { getView, updateView, useView } from "./viewState";
import { isSleepEvent, timelineEventLabel } from "./timelineEvents";

const processDomains = [
  { label: "CPU", energy: "cpu_wh", seconds: "cpu_seconds", color: "var(--pt-blue)" },
  { label: "GPU", energy: "gpu_wh", seconds: "gpu_seconds", color: "var(--pt-violet)" },
] as const;

function gameAccent(gameId: string): { color: string; grad: string } {
  let hash = 2166136261;
  for (let i = 0; i < gameId.length; i += 1) hash = Math.imul(hash ^ gameId.charCodeAt(i), 16777619);
  const hue = Math.round(((hash >>> 0) / 4294967296) * 360);
  const hue2 = (hue + 48) % 360;
  return {
    color: `hsl(${hue} 78% 72%)`,
    grad: `linear-gradient(135deg, hsl(${hue} 44% 24%) 0%, hsl(${hue2} 36% 18%) 62%, #101622 100%)`,
  };
}

function nearestSample(points: Sample[], cursor: number | null): Sample | null {
  if (!points.length) return null;
  if (cursor === null) return points[points.length - 1] ?? null;
  let best = points[0];
  let bestDist = Math.abs(best.timestamp - cursor);
  for (let i = 1; i < points.length; i += 1) {
    const d = Math.abs(points[i].timestamp - cursor);
    if (d < bestDist) { best = points[i]; bestDist = d; }
  }
  return best;
}

const detailStyles = `
  .pt-fullpage .pt-session-detail {
    container: pt-session / inline-size;
    display: flex; flex-direction: column; gap: 7px;
    width: 100%; max-width: 1440px; margin-inline: auto;
  }
  .pt-fullpage .pt-session-banner {
    border-radius: 10px; padding: 7px 10px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    display: flex; align-items: center; justify-content: space-between;
    flex-wrap: wrap; gap: 6px 10px;
  }
  .pt-fullpage .pt-session-id { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 220px; }
  .pt-fullpage .pt-session-id img,
  .pt-fullpage .pt-session-id svg { width: 22px; height: 22px; border-radius: 5px; flex-shrink: 0; }
  .pt-fullpage .pt-session-title {
    margin: 0; font-size: 13px; font-weight: 850; color: #fff; line-height: 1.15;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .pt-fullpage .pt-session-sub {
    margin: 2px 0 0; font-size: 9px; color: rgba(238, 243, 248, 0.72);
    font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .pt-fullpage .pt-session-banner-actions {
    display: flex; align-items: center; gap: 6px; flex-wrap: wrap; flex-shrink: 0;
  }

  .pt-fullpage .pt-session-layout {
    display: grid; grid-template-columns: minmax(0, 1fr); gap: 9px; align-items: stretch;
  }
  .pt-fullpage .pt-session-layout > * { min-width: 0; }
  .pt-fullpage .pt-session-main { display: flex; flex-direction: column; min-width: 0; }
  .pt-fullpage .pt-session-main .pt-chart-panel { padding: 8px 10px 7px; flex: 1 1 auto; display: flex; flex-direction: column; }
  .pt-fullpage .pt-session-summary {
    box-sizing: border-box; padding: 9px 10px;
    display: flex; flex-direction: column; justify-content: space-between; gap: 6px;
  }
  .pt-fullpage .pt-sd-hero-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; align-items: end; }
  .pt-fullpage .pt-sd-hero-num { font-size: 20px; font-weight: 850; line-height: 1.05; letter-spacing: -0.4px; }
  .pt-fullpage .pt-sd-hero-num.md { font-size: 16px; }

  .pt-fullpage .pt-session-lower {
    display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; align-items: start;
  }
  .pt-fullpage .pt-session-lower > * { min-width: 0; }
  .pt-fullpage .pt-session-process { display: flex; flex-direction: column; gap: 7px; }
  .pt-fullpage .pt-sd-kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  .pt-fullpage .pt-sd-kpi {
    border-radius: 8px; padding: 6px 8px;
    background: rgba(6, 9, 14, 0.54); border: 1px solid rgba(255, 255, 255, 0.07);
    min-width: 0;
  }
  .pt-fullpage .pt-sd-kpi .k { font-size: 8.2px; color: var(--pt-muted); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pt-fullpage .pt-sd-kpi .v { font-size: 14px; font-weight: 850; margin-top: 2px; line-height: 1.1; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pt-fullpage .pt-sd-kpi .s { font-size: 8px; color: #8c9db2; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pt-fullpage .pt-session-restrictions { font-size: 9.5px; }
  .pt-fullpage .pt-session-restrictions .pt-data-status button.pt-compact-button.DialogButton {
    min-height: 22px !important; padding: 2px 9px !important; border-radius: 99px !important;
    font-size: 9px !important; line-height: 16px !important;
  }
  .pt-fullpage .pt-session-restrictions .pt-data-status-body {
    margin-top: 6px; padding: 6px 8px; border-radius: 8px;
    background: rgba(6, 9, 14, 0.52); border: 1px solid rgba(255, 255, 255, 0.07);
    font-size: 9.2px; line-height: 14px; color: var(--pt-text-2);
  }
  .pt-fullpage .pt-session-restrictions .pt-data-status-body p { margin: 3px 0; }

  .pt-fullpage .pt-session-events { display: flex; flex-direction: column; gap: 6px; }
  .pt-fullpage .pt-session-event-list { padding: 0; margin: 0; list-style: none; display: flex; flex-direction: column; }
  .pt-fullpage .pt-session-event {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 5px 0; font-size: 9.8px; line-height: 14px;
  }
  .pt-fullpage .pt-session-event + .pt-session-event { border-top: 1px solid rgba(255, 255, 255, 0.06); }
  .pt-fullpage .pt-session-event-l { display: flex; align-items: center; gap: 6px; min-width: 0; color: #e2ebf5; font-weight: 650; }
  .pt-fullpage .pt-session-event-l img,
  .pt-fullpage .pt-session-event-l svg { width: 13px; height: 13px; flex-shrink: 0; border-radius: 3px; }
  .pt-fullpage .pt-session-event-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
  .pt-fullpage .pt-session-event-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pt-fullpage .pt-session-event-time {
    display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0;
    font-size: 9px; color: var(--pt-muted); font-variant-numeric: tabular-nums; white-space: nowrap;
  }

  @container pt-session (min-width: 580px) {
    .pt-fullpage .pt-session-layout { grid-template-columns: minmax(0, 1fr) clamp(176px, 23%, 276px); }
    .pt-fullpage .pt-session-lower { grid-template-columns: 1.15fr 1fr; }
  }
  @container pt-session (min-width: 880px) {
    .pt-fullpage .pt-session-detail { gap: 11px; }
    .pt-fullpage .pt-session-banner { padding: 10px 14px; border-radius: 12px; }
    .pt-fullpage .pt-session-id img,
    .pt-fullpage .pt-session-id svg { width: 26px; height: 26px; }
    .pt-fullpage .pt-session-title { font-size: 16px; }
    .pt-fullpage .pt-session-sub { font-size: 11px; }
    .pt-fullpage .pt-session-layout { gap: 12px; min-height: 360px; }
    .pt-fullpage .pt-session-main .pt-chart-panel { padding: 12px 14px; }
    .pt-fullpage .pt-session-summary { padding: 14px 15px; gap: 10px; border-radius: 12px; }
    .pt-fullpage .pt-sd-hero-num { font-size: 28px; }
    .pt-fullpage .pt-sd-hero-num.md { font-size: 22px; }
    .pt-fullpage .pt-session-lower { gap: 12px; }
    .pt-fullpage .pt-sd-kpis { gap: 10px; }
    .pt-fullpage .pt-sd-kpi { padding: 9px 11px; border-radius: 10px; }
    .pt-fullpage .pt-sd-kpi .k { font-size: 10px; }
    .pt-fullpage .pt-sd-kpi .v { font-size: 18px; }
    .pt-fullpage .pt-sd-kpi .s { font-size: 10px; }
    .pt-fullpage .pt-session-event { padding: 7px 0; font-size: 11.5px; line-height: 17px; }
    .pt-fullpage .pt-session-event-time { font-size: 10.5px; }
    .pt-fullpage .pt-session-restrictions .pt-data-status button.pt-compact-button.DialogButton { min-height: 28px !important; padding: 4px 12px !important; font-size: 11px !important; }
  }
`;

export function SessionDetail({ visible }: { visible: boolean }) {
  const view = useView();
  const { status: sailing } = useSailing();
  const sessionId = view.sessionId;
  const query = useQuery(`session:${sessionId}`, () => {
    if (!sessionId) return Promise.reject(new Error(t("session.none")));
    return getSessionDetail(sessionId, 600);
  }, visible);

  const session = query.data?.session;
  const timeline = query.data?.timeline;
  const points = timeline?.points ?? [];
  const events = timeline?.events ?? [];
  const cursor = sessionId ? view.detailCursors[sessionId] ?? null : null;
  const inspected = useMemo(() => nearestSample(points, cursor), [points, cursor]);

  const duration = session ? Math.max(0, (session.ended_at ?? session.last_seen) - session.started_at) : 0;
  const accent = session ? gameAccent(session.game_id) : { color: "#78b9ff", grad: "linear-gradient(135deg,#1b2f56,#101622)" };
  const statusTone = session?.status === "ended" ? "mint" : session?.status === "active" ? "cyan" : "amber";
  const systemReason = session?.reasons.find((reason) => reason === "not_confirmed_battery_discharge" || reason === "system_measurement_unavailable" || reason === "shared_system_unallocated" || reason === "battery_missing_or_ambiguous" || reason === "external_supply_unavailable");
  const sessionAvgW = session && session.system_wh !== null && session.system_seconds > 0
    ? (session.system_wh * 3600) / session.system_seconds
    : null;
  const limitPct = sailing?.native_enabled ? sailing.native_limit_percent : null;
  const charging = inspected?.battery_state === "Charging";
  const cpuWh = session?.cpu_wh ?? 0;
  const gpuWh = session?.gpu_wh ?? 0;
  const procDenom = cpuWh + gpuWh;
  const cpuPct = procDenom > 0.0001 ? Math.round((cpuWh / procDenom) * 100) : 0;
  const gpuPct = procDenom > 0.0001 ? Math.max(0, 100 - cpuPct) : 0;

  return <Focusable className="pt-session-detail" flow-children="column">
    <style>{detailStyles}</style>
    <PageQueryStatus loading={query.loading && !query.data} error={query.error} retry={query.refresh} />
    {session && timeline && <>
      <Focusable className="pt-session-banner" flow-children="row" style={{ background: accent.grad }}>
        <div className="pt-session-id">
          <GameIcon gameId={session.game_id} />
          <div style={{ minWidth: 0 }}>
            <h2 className="pt-session-title">{displayGameName(session.name, session.game_id)}</h2>
            <p className="pt-session-sub">{timeText(session.started_at, true)} — {timeText(session.ended_at ?? session.last_seen, true)} · {durationText(duration)}</p>
          </div>
        </div>
        <div className="pt-session-banner-actions">
          <span className={`pt-v3-tag ${statusTone}`}>{sessionLabel(session.status)}</span>
          {session.partial_start && <span className="pt-v3-tag amber">{t("session.partialShort")}</span>}
          <Focusable
            noFocusRing
            preferredFocus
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
      </Focusable>

      <Focusable className="pt-session-layout" flow-children="row">
        <Focusable className="pt-session-main" flow-children="column">
          <div className="pt-chart-panel">
            <TimeSeriesChart
              v3
              totals={false}
              timeline={timeline}
              hardware={view.hardware}
              chargeLimitPct={limitPct}
              cursor={cursor}
              onCursor={(timestamp) => {
                if (sessionId) updateView({ detailCursors: { ...getView().detailCursors, [sessionId]: timestamp } });
              }}
            />
          </div>
        </Focusable>

        <aside className="pt-v3-card pt-session-summary" aria-label={t("session.systemTitle")}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
            <span className="pt-v3-tag cyan">{inspected ? timeText(inspected.timestamp) : "—"}</span>
            <span className={`pt-v3-tag ${charging ? "gold" : "mint"}`}>{inspected ? batteryStateText(inspected.battery_state) : sessionLabel(session.status)}</span>
          </div>

          <div className="pt-sd-hero-pair">
            <div className="pt-v3-kv">
              <span className="k">{t("power.level")}</span>
              <div className="pt-sd-hero-num"><SemanticValue value={inspected?.battery_percent ?? session.battery_end} unit="%" role="battery" digits={0} fallback="-" /></div>
            </div>
            <div className="pt-v3-kv">
              <span className="k">{t("series.systemPower")}</span>
              <div className="pt-sd-hero-num md"><SemanticValue value={inspected?.system_w ?? null} unit="W" role="system" digits={1} fallback="-" /></div>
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
              <span className="v"><SemanticValue value={session.system_wh} unit="Wh" role="system" fallback="-" /></span>
            </div>
            <div className="pt-v3-kv">
              <span className="k">{t("session.mean")}</span>
              <span className="v"><SemanticValue value={sessionAvgW} unit="W" role="system" digits={1} fallback="-" /></span>
            </div>
            <div className="pt-v3-kv">
              <span className="k">{t("session.batterySpan")}</span>
              <span className="v" style={{ color: "var(--pt-mint)" }}>
                {session.battery_start !== null || session.battery_end !== null
                  ? `${session.battery_start !== null ? `${Math.round(session.battery_start)}%` : "—"} → ${session.battery_end !== null ? `${Math.round(session.battery_end)}%` : "—"}`
                  : "—"}
              </span>
            </div>
            <div className="pt-v3-kv">
              <span className="k">{t("chart.coverage")}</span>
              <span className="v" style={{ fontSize: 10 }}>{durationText(session.system_seconds)}</span>
            </div>
          </div>

          <div className="pt-v3-dark" style={{ padding: "4px 7px", fontSize: 9, color: "var(--pt-text-2)", display: "flex", justifyContent: "space-between", gap: 6 }}>
            <span>{inspected ? supplyText(inspected.supply) : "—"}</span>
            <span style={{ color: systemReason || session.system_wh === null ? "var(--pt-amber)" : "var(--pt-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {systemReason ? reasonText(systemReason) : session.system_wh === null ? t("session.noSystem") : durationText(duration)}
            </span>
          </div>
        </aside>
      </Focusable>

      <div className="pt-session-lower">
        <section className="pt-v3-card pt-session-process" aria-labelledby="pt-session-process-title">
          <div className="pt-v3-head" style={{ marginBottom: 0 }}>
            <h3 className="pt-v3-title" id="pt-session-process-title">{t("session.processTitle")}</h3>
            <span className="pt-v3-tag violet"><SemanticValue value={session.process_wh} unit="Wh" role="process" fallback="-" /></span>
          </div>
          <div className="pt-sd-kpis">
            <div className="pt-sd-kpi">
              <div className="k">{t("session.processTotal")}</div>
              <div className="v"><SemanticValue value={session.process_wh} unit="Wh" role="process" fallback="-" /></div>
              <div className="s">{durationText(duration)}</div>
            </div>
            {processDomains.map((domain) => {
              const energy = session[domain.energy];
              const seconds = session[domain.seconds];
              const meanW = energy !== null && seconds > 0 ? (energy * 3600) / seconds : null;
              return <div className="pt-sd-kpi" key={domain.energy}>
                <div className="k">{t("session.domainEstimate", { domain: domain.label })}</div>
                <div className="v" style={{ color: domain.color }}><SemanticValue value={energy} unit="Wh" role="process" fallback="-" /></div>
                <div className="s">{meanW !== null ? `${meanW.toFixed(1)}W` : "—"} · {durationText(seconds)}</div>
              </div>;
            })}
          </div>
          <div>
            <div className="pt-v3-stack">
              <span style={{ width: `${cpuPct}%`, background: "var(--pt-blue)" }} />
              <span style={{ width: `${gpuPct}%`, background: "var(--pt-violet)" }} />
            </div>
            <div className="pt-v3-legend" style={{ marginTop: 4, fontSize: 8.5, justifyContent: "space-between" }}>
              <span><i style={{ background: "var(--pt-blue)" }} />CPU {session.cpu_wh !== null ? `${session.cpu_wh.toFixed(2)}Wh (${cpuPct}%)` : "—"}</span>
              <span><i style={{ background: "var(--pt-violet)" }} />GPU {session.gpu_wh !== null ? `${session.gpu_wh.toFixed(2)}Wh (${gpuPct}%)` : "—"}</span>
            </div>
          </div>
          {session.reasons.length > 0 && <div className="pt-session-restrictions"><Restrictions reasons={session.reasons} /></div>}
        </section>

        <section className="pt-v3-card pt-session-events" aria-labelledby="pt-session-events-title">
          <div className="pt-v3-head" style={{ marginBottom: 0 }}>
            <h3 className="pt-v3-title" id="pt-session-events-title">{t("session.events")}</h3>
            <span className="pt-v3-tag">{events.length}</span>
          </div>
          {events.length === 0 ? (
            <p className="pt-muted" style={{ margin: 0 }}>{t("session.noEvents")}</p>
          ) : (
            <ol className="pt-session-event-list">
              {events.map((event, index) => {
                const isGame = event.kind === "game";
                const dotColor = isGame ? "#78b9ff" : event.kind === "supply" ? "#e6d58a" : "#7c8da2";
                return <li className="pt-session-event" key={`${event.kind}:${event.timestamp}:${index}`}>
                  <span className="pt-session-event-l">
                    {isGame ? <GameIcon gameId={(event as GameTimelineEvent).game_id} /> : <i className="pt-session-event-dot" style={{ background: dotColor }} aria-hidden="true" />}
                    <span className="pt-session-event-name">{timelineEventLabel(event)}</span>
                    {isSleepEvent(event) && <span className="pt-v3-tag" style={{ padding: "1px 5px", fontSize: 8 }}>{durationText(event.end - event.timestamp)}</span>}
                  </span>
                  <span className="pt-session-event-time">
                    <time dateTime={new Date(event.timestamp * 1000).toISOString()}>{timeText(event.timestamp)}</time>
                    {event.end !== null && <time dateTime={new Date(event.end * 1000).toISOString()}>→ {timeText(event.end)}</time>}
                  </span>
                </li>;
              })}
            </ol>
          )}
        </section>
      </div>
    </>}
  </Focusable>;
}
