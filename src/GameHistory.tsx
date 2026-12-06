import { DialogButton, Focusable, GamepadButton, NavEntryPositionPreferences } from "@decky/ui";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { FiZap } from "react-icons/fi";
import { getGameHistory, getSessionDetail } from "./backend";
import { durationText, sessionLabel, timeText, valueText } from "./components";
import { useQuery } from "./data";
import { useTelemetry } from "./effectRuntime";
import { PageQueryStatus } from "./FullPage";
import { GameIcon } from "./GameIcon";
import { gameHeaderSources } from "./gamePresentation";
import { displayGameName, t } from "./i18n";
import { powerApp } from "./liveRuntime";
import type { MessageKey } from "./locales/en";
import type { Detail, GameSummary, History, Metric, Sort } from "./types";
import { openSession, updateView, useView } from "./viewState";

type LoadTier = "all" | "eco" | "mid" | "heavy";
type SortTab = "runtime" | "power" | "energy" | "recent";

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

function loadBandKey(avgW: number | null): MessageKey | null {
  if (avgW === null) return null;
  if (avgW <= 8.5) return "games.loadEco";
  if (avgW <= 11.5) return "games.loadLight";
  if (avgW <= 18) return "games.loadMid";
  return "games.loadHeavy";
}

function formatRuntime(avgW: number | null, fullWh: number) {
  if (avgW === null || avgW <= 0.5) return { short: "—", full: "—" };
  const hrs = fullWh / avgW;
  const h = Math.floor(hrs);
  const m = Math.round((hrs - h) * 60);
  return {
    short: `${hrs.toFixed(1)}h`,
    full: h > 0 ? t("common.aboutHoursMinutes", { hours: h, minutes: m }) : t("common.aboutMinutes", { minutes: Math.max(1, m) }),
  };
}

function metricWh(g: GameSummary, metric: Metric): number | null {
  if (metric === "system") return g.system_wh;
  if (metric === "process") return g.process_wh;
  if (metric === "cpu") return g.cpu_wh;
  return g.gpu_wh;
}

function GameCoverThumb({ gameId, grad }: { gameId: string; grad: string }) {
  const sources = useMemo(() => gameHeaderSources(gameId), [gameId]);
  const [failedIdx, setFailedIdx] = useState(0);
  const src = sources[failedIdx] ?? null;
  return <div className="pt-g-thumb" style={{ background: grad }}>
    {src && <img className="pt-g-cover" src={src} alt="" aria-hidden="true" onError={() => setFailedIdx((n) => n + 1)} />}
    <div className={`pt-g-icon-badge${src ? " has-cover" : ""}`}><GameIcon gameId={gameId} /></div>
  </div>;
}

export function GameHistory({ visible }: { visible: boolean }) {
  const view = useView();
  const telemetry = useTelemetry(powerApp);
  const [tier, setTier] = useState<LoadTier>("all");
  const [sortTab, setSortTab] = useState<SortTab>(view.sort === "energy" ? "energy" : view.sort === "power" ? "power" : "recent");
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [traceIdx, setTraceIdx] = useState<number | null>(null);

  const backendSort: Sort = sortTab === "runtime" ? "power" : sortTab;
  const gamesQuery = useQuery<History>(
    `history:all:${view.metric}:${backendSort}`,
    () => getGameHistory(null, null, null, view.metric, backendSort, 0, 100),
    visible,
    15000,
    true,
  );

  const fullWh = telemetry.powerInfo?.battery?.energy_full_wh ?? 50.04;
  const allGames = gamesQuery.data?.games ?? [];
  const totalAllWh = useMemo(() => allGames.reduce((sum, g) => sum + (metricWh(g, view.metric) ?? 0), 0), [allGames, view.metric]);

  const visibleGames = useMemo(() => {
    const filtered = allGames.filter((g) => {
      if (tier === "all") return true;
      if (g.average_w === null) return false;
      if (tier === "eco") return g.average_w <= 10;
      if (tier === "mid") return g.average_w > 10 && g.average_w <= 18;
      return g.average_w > 18;
    });
    if (sortTab === "runtime") {
      return [...filtered].sort((a, b) => {
        if (a.average_w === null && b.average_w === null) return 0;
        if (a.average_w === null) return 1;
        if (b.average_w === null) return -1;
        return a.average_w - b.average_w;
      });
    }
    return filtered;
  }, [allGames, tier, sortTab]);

  const selectedGame = useMemo(
    () => visibleGames.find((g) => g.game_id === view.gameId) ?? visibleGames[0] ?? null,
    [visibleGames, view.gameId],
  );
  const selectedPos = selectedGame ? Math.max(1, visibleGames.findIndex((g) => g.game_id === selectedGame.game_id) + 1) : 0;

  const sessionsQuery = useQuery<History>(
    `history:game:${selectedGame?.game_id ?? "none"}:${view.metric}`,
    () => getGameHistory(selectedGame?.game_id ?? null, null, null, view.metric, "recent", 0, 12),
    visible && selectedGame !== null,
    15000,
    true,
  );
  const sessions = sessionsQuery.data?.sessions ?? [];

  useEffect(() => {
    if (!sessions.length) { setSelectedSessionId(null); return; }
    if (!selectedSessionId || !sessions.some((s) => s.session_id === selectedSessionId)) {
      setSelectedSessionId(sessions[0].session_id);
      setTraceIdx(null);
    }
  }, [sessions, selectedSessionId]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.session_id === selectedSessionId) ?? sessions[0] ?? null,
    [sessions, selectedSessionId],
  );

  const detailQuery = useQuery<Detail>(
    `session-detail:${activeSession?.session_id ?? "none"}`,
    () => getSessionDetail(activeSession!.session_id, 96),
    visible && activeSession !== null,
    activeSession?.status === "active" ? 5000 : 0,
    true,
  );

  const detail = detailQuery.data;
  const tracePoints = detail?.timeline.points ?? [];
  const validTraceIdx = tracePoints.length
    ? Math.max(0, Math.min(tracePoints.length - 1, traceIdx ?? Math.floor(tracePoints.length * 0.6)))
    : -1;
  const activePoint = validTraceIdx >= 0 ? tracePoints[validTraceIdx] : null;

  const peakW = useMemo(() => {
    let max: number | null = null;
    for (const p of tracePoints) {
      if (p.system_w !== null && (max === null || p.system_w > max)) max = p.system_w;
    }
    return max;
  }, [tracePoints]);

  const W = 386, H = 104, L = 28, R = 358, T = 10, B = 86;
  const traceMaxW = Math.max(25, Math.ceil((peakW ?? 20) / 5) * 5);
  const sx = (i: number) => tracePoints.length > 1 ? L + (i / (tracePoints.length - 1)) * (R - L) : (L + R) / 2;
  const syW = (w: number) => B - (Math.min(traceMaxW, Math.max(0, w)) / traceMaxW) * (B - T);
  const syB = (b: number) => B - (Math.min(100, Math.max(0, b)) / 100) * (B - T);

  const wPolyline = useMemo(() => {
    const segs: string[][] = [];
    let cur: string[] = [];
    for (let i = 0; i < tracePoints.length; i += 1) {
      const w = tracePoints[i].system_w;
      if (w === null) { if (cur.length) { segs.push(cur); cur = []; } continue; }
      cur.push(`${sx(i).toFixed(1)},${syW(w).toFixed(1)}`);
    }
    if (cur.length) segs.push(cur);
    return segs;
  }, [tracePoints, traceMaxW]);

  const bPolyline = useMemo(() => {
    const pts: string[] = [];
    for (let i = 0; i < tracePoints.length; i += 1) {
      const pct = tracePoints[i].battery_percent;
      if (pct !== null) pts.push(`${sx(i).toFixed(1)},${syB(pct).toFixed(1)}`);
    }
    return pts.join(" ");
  }, [tracePoints]);

  const selectSort = (next: SortTab) => {
    setSortTab(next);
    updateView({ sort: next === "runtime" ? "power" : next, gamesOffset: 0 });
  };

  const selectMetric = (metric: Metric) => {
    updateView({ metric, gamesOffset: 0, sessionsOffset: 0 });
  };

  const accent = selectedGame ? gameAccent(selectedGame.game_id) : { color: "#78b9ff", grad: "linear-gradient(135deg,#1b2f56,#101622)" };
  const sessWh = activeSession?.system_wh ?? null;
  const sessDurSec = activeSession ? Math.max(0, (activeSession.ended_at ?? activeSession.last_seen) - activeSession.started_at) : 0;
  const sessAvgW = activeSession?.average_w ?? (sessWh !== null && activeSession && activeSession.system_seconds > 0 ? (sessWh * 3600) / activeSession.system_seconds : selectedGame?.average_w ?? null);
  const sessRt = formatRuntime(sessAvgW, fullWh);
  const gpuWh = activeSession?.gpu_wh ?? 0;
  const cpuWh = activeSession?.cpu_wh ?? 0;
  const mixDenom = Math.max(0.01, sessWh ?? (gpuWh + cpuWh));
  const gpuPct = sessWh || gpuWh ? Math.min(100, Math.round((gpuWh / mixDenom) * 100)) : 0;
  const cpuPct = sessWh || cpuWh ? Math.min(100 - gpuPct, Math.round((cpuWh / mixDenom) * 100)) : 0;
  const restWh = sessWh !== null ? Math.max(0, sessWh - gpuWh - cpuWh) : null;
  const restPct = Math.max(0, 100 - gpuPct - cpuPct);
  const covPct = sessDurSec > 0 && activeSession ? Math.min(100, Math.round((activeSession.system_seconds / sessDurSec) * 100)) : null;

  return <Focusable className="pt-history pt-games-v3" flow-children="column" navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD}>
    <style>{`
      .pt-fullpage .pt-games-v3 { container: pt-games / inline-size; display: flex; flex-direction: column; gap: 8px; flex: 1 1 auto; min-height: 0; }
      .pt-fullpage .pt-games-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; }
      .pt-fullpage .pt-games-meta { font-size: 10px; color: var(--pt-muted); font-weight: 650; }
      .pt-fullpage .pt-games-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }

      .pt-fullpage .pt-games-workbench { display: grid; grid-template-columns: 272px minmax(0, 1fr); gap: 9px; align-items: stretch; height: 370px; min-height: 340px; }
      .pt-fullpage .pt-games-rail { display: flex; flex-direction: column; gap: 5px; min-height: 0; height: 100%; }
      .pt-fullpage .pt-tier-bar { display: flex; align-items: center; justify-content: space-between; gap: 4px; flex: 0 0 auto; }
      .pt-fullpage .pt-tier-pills { display: flex !important; flex-direction: row !important; flex-wrap: nowrap !important; gap: 3px; align-items: center; }
      .pt-fullpage .pt-tier-pills > div { flex: 0 0 auto; width: auto; min-width: 0; }
      .pt-fullpage button.pt-tier-pill.DialogButton {
        width: auto !important; min-width: 0 !important; white-space: nowrap !important;
        min-height: 22px !important; padding: 2px 6.5px !important; border-radius: 6px !important; font-size: 8.8px !important; font-weight: 700 !important;
        background: rgba(255, 255, 255, 0.032); border: 1px solid rgba(255, 255, 255, 0.085); color: #8c9db2;
      }
      .pt-fullpage button.pt-tier-pill.DialogButton.active {
        background: rgba(123, 220, 197, 0.16); border-color: rgba(123, 220, 197, 0.5); color: var(--pt-mint);
      }
      .pt-fullpage .pt-rail-pos { font-size: 8.5px; color: var(--pt-muted); font-weight: 700; white-space: nowrap; }

      .pt-fullpage .pt-game-list-wrap { position: relative; flex: 1 1 0; min-height: 0; overflow: hidden; }
      .pt-fullpage .pt-game-list-wrap::after {
        content: ""; position: absolute; left: 0; right: 4px; bottom: 0; height: 20px; pointer-events: none;
        background: linear-gradient(to bottom, rgba(11, 16, 24, 0), rgba(11, 16, 24, 0.92));
      }
      .pt-fullpage .pt-game-list {
        height: 100%; overflow-y: auto; display: flex; flex-direction: column; gap: 5px;
        padding: 1px 4px 16px 1px; scrollbar-width: thin; scrollbar-color: rgba(123, 220, 197, 0.34) transparent;
      }
      .pt-fullpage .pt-game-list::-webkit-scrollbar { width: 3px; }
      .pt-fullpage .pt-game-list::-webkit-scrollbar-thumb { background: rgba(123, 220, 197, 0.34); border-radius: 99px; }

      .pt-fullpage button.pt-history-row.DialogButton {
        position: relative; width: 100%; height: 50px; min-height: 50px; padding: 5px 7px;
        border-radius: 9px; background: rgba(18, 25, 36, 0.72); border: 1px solid rgba(255, 255, 255, 0.075);
        display: grid; grid-template-columns: 56px minmax(0, 1fr) auto; gap: 8px; align-items: center;
        text-align: left; overflow: hidden;
      }
      .pt-fullpage button.pt-history-row.DialogButton::before {
        content: ""; position: absolute; left: 0; top: 6px; bottom: 6px; width: 2.5px; border-radius: 0 2px 2px 0;
        background: var(--pt-g-accent, var(--pt-mint)); opacity: 0.35;
      }
      .pt-fullpage button.pt-history-row.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(255, 255, 255, 0.065); border-color: rgba(255, 255, 255, 0.28);
      }
      .pt-fullpage button.pt-history-row.DialogButton.selected {
        background: linear-gradient(90deg, rgba(123, 220, 197, 0.12), rgba(20, 28, 40, 0.94));
        border-color: rgba(255, 255, 255, 0.84); box-shadow: 0 0 0 1px rgba(123, 220, 197, 0.36);
      }
      .pt-fullpage button.pt-history-row.DialogButton.selected::before { opacity: 1; width: 3px; top: 0; bottom: 0; border-radius: 0; }

      .pt-fullpage .pt-g-thumb {
        width: 58px; height: 34px; border-radius: 5px; border: 1px solid rgba(255, 255, 255, 0.15);
        display: flex; align-items: center; justify-content: center; overflow: hidden; position: relative;
      }
      .pt-fullpage .pt-g-cover { position: absolute; inset: 0; width: 100% !important; height: 100% !important; object-fit: cover; display: block; }
      .pt-fullpage .pt-g-icon-badge { position: relative; z-index: 2; display: flex; align-items: center; justify-content: center; }
      .pt-fullpage .pt-g-icon-badge img, .pt-fullpage .pt-g-icon-badge svg { width: 22px; height: 22px; filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.7)); }
      .pt-fullpage .pt-g-icon-badge.has-cover { position: absolute; right: 2px; bottom: 2px; background: rgba(8, 12, 18, 0.72); border-radius: 3px; padding: 1px; }
      .pt-fullpage .pt-g-icon-badge.has-cover img, .pt-fullpage .pt-g-icon-badge.has-cover svg { width: 11px; height: 11px; }
      .pt-fullpage .pt-g-mid { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
      .pt-fullpage .pt-g-name { font-size: 10.2px; font-weight: 780; color: #eef4fa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.1; }
      .pt-fullpage .pt-g-meta { display: flex; align-items: center; gap: 4px; font-size: 8.2px; color: var(--pt-muted); white-space: nowrap; }
      .pt-fullpage .pt-g-bar { height: 2.5px; border-radius: 99px; background: rgba(255, 255, 255, 0.08); overflow: hidden; }
      .pt-fullpage .pt-g-bar > i { display: block; height: 100%; border-radius: 99px; }
      .pt-fullpage .pt-g-right { text-align: right; display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
      .pt-fullpage .pt-g-rt { font-size: 9.8px; font-weight: 850; line-height: 1.05; }
      .pt-fullpage .pt-g-last { font-size: 7.6px; color: #78899e; }

      .pt-fullpage .pt-dossier { display: flex; flex-direction: column; justify-content: space-between; gap: 5px; padding: 8px 10px; height: 100%; }
      .pt-fullpage .pt-dossier-banner {
        border-radius: 8px; padding: 6px 9px; border: 1px solid rgba(255, 255, 255, 0.12);
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
      }
      .pt-fullpage .pt-dossier-id { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .pt-fullpage .pt-dossier-title { font-size: 13px; font-weight: 850; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pt-fullpage .pt-dossier-sub { font-size: 8.8px; color: rgba(232, 241, 250, 0.82); margin-top: 1px; }
      .pt-fullpage .pt-sess-tabs { display: flex !important; flex-direction: row !important; gap: 4px; flex-wrap: nowrap !important; overflow-x: auto; scrollbar-width: none; }
      .pt-fullpage .pt-sess-tabs > div { flex: 0 0 auto; width: auto; min-width: 0; }
      .pt-fullpage button.pt-sess-pill.DialogButton {
        width: auto !important; min-width: 0 !important; white-space: nowrap !important;
        min-height: 22px !important; padding: 2px 7px !important; border-radius: 7px !important; font-size: 8.6px !important; font-weight: 650 !important;
        background: rgba(255, 255, 255, 0.036); border: 1px solid rgba(255, 255, 255, 0.1); color: #9db0c4;
      }
      .pt-fullpage button.pt-sess-pill.DialogButton.active {
        background: rgba(123, 220, 197, 0.15); border-color: rgba(123, 220, 197, 0.48); color: var(--pt-mint);
      }
      .pt-fullpage .pt-dossier-kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; }
      .pt-fullpage .pt-dkpi { border-radius: 8px; padding: 6px 8px; background: rgba(6, 9, 14, 0.54); border: 1px solid rgba(255, 255, 255, 0.07); min-width: 0; }
      .pt-fullpage .pt-dkpi .k { font-size: 8.2px; color: var(--pt-muted); font-weight: 600; }
      .pt-fullpage .pt-dkpi .v { font-size: 14.5px; font-weight: 850; margin-top: 2px; line-height: 1.05; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pt-fullpage .pt-dkpi .s { font-size: 8px; color: #8c9db2; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pt-fullpage .pt-moment-strip { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
      .pt-fullpage .pt-moment-chip { border-radius: 7px; padding: 5px 7px; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.065); font-size: 8.5px; color: #d3dfec; min-width: 0; }
      .pt-fullpage .pt-moment-chip b { display: block; font-size: 8px; color: var(--pt-muted); margin-bottom: 1px; }

      @container pt-games (max-width: 600px) {
        .pt-fullpage .pt-games-workbench { grid-template-columns: minmax(0, 1fr); }
        .pt-fullpage .pt-games-rail { max-height: 220px; }
      }
    `}</style>

    <div className="pt-games-top">
      <span className="pt-games-meta">{allGames.length} · {valueText(totalAllWh, "Wh", 1)}</span>
      <div className="pt-games-controls">
        <Focusable className="pt-v3-seg" flow-children="row" role="group" aria-label={t("history.metric")}>
          {([
            ["system", "series.system_w", "metric.system"],
            ["process", "games.energyMixEst", "metric.process"],
            ["cpu", "series.cpu_w", "metric.cpu"],
            ["gpu", "series.gpu_w", "metric.gpu"],
          ] as const).map(([m, shortLbl, fullLbl]) => <Focusable key={m}>
            <DialogButton className={`pt-compact-button${view.metric === m ? " on" : ""}`} data-metric={m} aria-label={t(fullLbl)} aria-pressed={view.metric === m} onClick={() => selectMetric(m)}>{m === "process" ? "CPU+GPU" : t(shortLbl)}</DialogButton>
          </Focusable>)}
        </Focusable>
        <Focusable className="pt-v3-seg" flow-children="row" role="group" aria-label={t("history.sort")}>
          {([
            ["runtime", "games.sortRuntime"],
            ["power", "games.sortPower"],
            ["energy", "games.sortEnergy"],
            ["recent", "games.sortRecent"],
          ] as const).map(([s, lbl]) => <Focusable key={s}>
            <DialogButton className={`pt-compact-button${sortTab === s ? " on" : ""}`} data-sort={s} aria-pressed={sortTab === s} onClick={() => selectSort(s)}>{t(lbl)}</DialogButton>
          </Focusable>)}
        </Focusable>
      </div>
    </div>

    <PageQueryStatus loading={gamesQuery.loading && !gamesQuery.data} error={gamesQuery.error} retry={gamesQuery.refresh} />

    {!gamesQuery.loading && allGames.length === 0 ? (
      <div className="pt-v3-card"><p className="pt-muted">{t("history.empty")}</p></div>
    ) : (
      <div className="pt-games-workbench">
        <div className="pt-games-rail">
          <div className="pt-tier-bar">
            <Focusable className="pt-tier-pills" flow-children="row">
              {([
                ["all", t("games.allTier", { count: allGames.length })],
                ["eco", t("games.tierEco")],
                ["mid", t("games.tierMid")],
                ["heavy", t("games.tierHeavy")],
              ] as const).map(([id, lbl]) => <Focusable key={id}>
                <DialogButton className={`pt-tier-pill${tier === id ? " active" : ""}`} data-tier={id} onClick={() => setTier(id)}>{lbl}</DialogButton>
              </Focusable>)}
            </Focusable>
            <span className="pt-rail-pos">{selectedPos} / {visibleGames.length}</span>
          </div>

          <div className="pt-game-list-wrap">
            <Focusable className="pt-game-list" flow-children="column">
              {visibleGames.map((g) => {
                const a = gameAccent(g.game_id);
                const selected = selectedGame?.game_id === g.game_id;
                const rt = formatRuntime(g.average_w, fullWh);
                const rtColor = g.average_w === null ? "var(--pt-muted)" : g.average_w <= 10 ? "var(--pt-mint)" : g.average_w >= 19 ? "var(--pt-amber)" : "#8be6ff";
                const loadPct = g.average_w === null ? 0 : Math.min(100, Math.round((g.average_w / 26) * 100));
                const wh = metricWh(g, view.metric);
                return <Focusable key={g.game_id} preferredFocus={view.focus === `game:${g.game_id}` || (view.focus === "history" && selected)}>
                  <DialogButton
                    className={`pt-history-row${selected ? " selected" : ""}`}
                    style={{ "--pt-g-accent": a.color } as CSSProperties}
                    data-game-id={g.game_id}
                    onClick={() => {
                      updateView({ gameId: g.game_id, gameName: g.name, focus: `game:${g.game_id}` });
                      setSelectedSessionId(null);
                      setTraceIdx(null);
                    }}
                  >
                    <GameCoverThumb gameId={g.game_id} grad={a.grad} />
                    <div className="pt-g-mid">
                      <div className="pt-g-name">{displayGameName(g.name, g.game_id)}</div>
                      <div className="pt-g-meta">
                        <b style={{ color: a.color }}>{g.average_w !== null ? `${g.average_w.toFixed(1)}W` : "—"}</b>
                        <span>·</span>
                        <span>{wh !== null ? `${wh.toFixed(1)}Wh` : "—"}</span>
                        <span>·</span>
                        <span>{t("games.sessionsCount", { count: g.session_count })}</span>
                      </div>
                      <div className="pt-g-bar"><i style={{ width: `${loadPct}%`, background: a.color }} /></div>
                    </div>
                    <div className="pt-g-right">
                      <span className="pt-g-rt" style={{ color: rtColor }}><FiZap size={9} style={{ verticalAlign: "-1px", marginRight: 2 }} aria-hidden="true" />{rt.short}</span>
                      <span className="pt-g-last">{timeText(g.last_seen)}</span>
                    </div>
                  </DialogButton>
                </Focusable>;
              })}
              {visibleGames.length === 0 && <p className="pt-muted">{t("history.empty")}</p>}
            </Focusable>
          </div>
        </div>

        <div className="pt-v3-card pt-dossier">
          {selectedGame ? <>
            <div className="pt-dossier-banner" style={{ background: accent.grad }}>
              <div className="pt-dossier-id">
                <GameIcon gameId={selectedGame.game_id} />
                <div style={{ minWidth: 0 }}>
                  <div className="pt-dossier-title">{displayGameName(selectedGame.name, selectedGame.game_id)}</div>
                  <div className="pt-dossier-sub">
                    {loadBandKey(selectedGame.average_w) ? `${t(loadBandKey(selectedGame.average_w)!)} · ` : ""}
                    {activeSession ? `${timeText(activeSession.started_at, true)} · ${durationText(sessDurSec)}` : timeText(selectedGame.last_seen, true)}
                  </div>
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                {activeSession && <span className={`pt-v3-tag ${activeSession.status === "ended" ? "mint" : "amber"}`}>{sessionLabel(activeSession.status)}</span>}
                {activeSession && <Focusable>
                  <DialogButton className="pt-compact-button" style={{ minHeight: 22, padding: "2px 7px", fontSize: 9 }} data-action="full-detail" onClick={() => openSession(activeSession.session_id, "sessions")}>{t("games.fullDetail")}</DialogButton>
                </Focusable>}
              </div>
            </div>

            {sessions.length > 0 && <Focusable className="pt-sess-tabs" flow-children="row">
              {sessions.slice(0, 5).map((s) => {
                const dur = Math.max(0, (s.ended_at ?? s.last_seen) - s.started_at);
                const on = activeSession?.session_id === s.session_id;
                return <Focusable key={s.session_id}>
                  <DialogButton className={`pt-sess-pill pt-history-session${on ? " active" : ""}`} data-status={s.status} aria-label={`${timeText(s.started_at)} · ${durationText(dur)} · ${sessionLabel(s.status)}`} onClick={() => { setSelectedSessionId(s.session_id); setTraceIdx(null); }}>
                    {timeText(s.started_at)} · {durationText(dur)}
                  </DialogButton>
                </Focusable>;
              })}
            </Focusable>}

            <div className="pt-dossier-kpis">
              <div className="pt-dkpi">
                <div className="k">{t("games.runtimeEst")}</div>
                <div className="v" style={{ color: "var(--pt-mint)" }}>{sessRt.full}</div>
                <div className="s">{t("games.runtimeBasis", { wh: fullWh.toFixed(1) })}</div>
              </div>
              <div className="pt-dkpi">
                <div className="k">{t("games.avgPeak")}</div>
                <div className="v" style={{ color: accent.color }}>{sessAvgW !== null ? `${sessAvgW.toFixed(1)}W` : "—"}</div>
                <div className="s">{t("games.peak")} {peakW !== null ? `${peakW.toFixed(1)}W` : "—"}</div>
              </div>
              <div className="pt-dkpi">
                <div className="k">{t("games.sessionSystem")}</div>
                <div className="v">{sessWh !== null ? `${sessWh.toFixed(2)}Wh` : "—"}</div>
                <div className="s">{t("games.processEst", { wh: activeSession?.process_wh != null ? `${activeSession.process_wh.toFixed(2)}Wh` : "—" })}</div>
              </div>
            </div>

            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                <span style={{ fontSize: 9.5, fontWeight: 750, color: "#dbe5f0" }}>{t("games.trajectory")}</span>
                <span className="pt-v3-tag cyan">
                  {activePoint
                    ? `${timeText(activePoint.timestamp)} · ${activePoint.system_w != null ? `${activePoint.system_w.toFixed(1)}W` : "—"} · ${activePoint.battery_percent != null ? `${Math.round(activePoint.battery_percent)}%` : "—"}`
                    : "—"}
                </span>
              </div>
              <Focusable
                className="pt-v3-dark"
                style={{ padding: "4px 6px" }}
                tabIndex={tracePoints.length ? 0 : -1}
                onGamepadDirection={(event) => {
                  if (!tracePoints.length) return false;
                  const b = event.detail.button;
                  if (b !== GamepadButton.DIR_LEFT && b !== GamepadButton.DIR_RIGHT) return false;
                  setTraceIdx((prev) => Math.max(0, Math.min(tracePoints.length - 1, (prev ?? validTraceIdx) + (b === GamepadButton.DIR_RIGHT ? 1 : -1))));
                  event.preventDefault();
                  return true;
                }}
              >
                <svg
                  viewBox={`0 0 ${W} ${H}`}
                  style={{ width: "100%", height: 84, display: "block", cursor: "crosshair" }}
                  onClick={(ev) => {
                    if (!tracePoints.length) return;
                    const rect = ev.currentTarget.getBoundingClientRect();
                    const frac = Math.max(0, Math.min(1, ((ev.clientX - rect.left) / rect.width * W - L) / (R - L)));
                    setTraceIdx(Math.round(frac * (tracePoints.length - 1)));
                  }}
                >
                  <defs>
                    <linearGradient id="ptGdFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={accent.color} stopOpacity="0.24" />
                      <stop offset="100%" stopColor={accent.color} stopOpacity="0.01" />
                    </linearGradient>
                  </defs>
                  {[traceMaxW, Math.round(traceMaxW * 0.5), 0].map((v) => (
                    <g key={v}>
                      <line x1={L} y1={syW(v).toFixed(1)} x2={R} y2={syW(v).toFixed(1)} stroke={`rgba(255,255,255,${v === 0 ? 0.15 : 0.07})`} strokeDasharray={v > 0 ? "3 4" : undefined} />
                      <text x={L - 4} y={(syW(v) + 2.5).toFixed(1)} textAnchor="end" fill="#7c8da2" fontSize="7.5">{v}W</text>
                    </g>
                  ))}
                  {[100, 50, 0].map((v) => (
                    <text key={v} x={R + 4} y={(syB(v) + 2.5).toFixed(1)} textAnchor="start" fill="#7bdcc5" fillOpacity="0.72" fontSize="7.5">{v}%</text>
                  ))}
                  {bPolyline && <polyline points={bPolyline} fill="none" stroke="#7bdcc5" strokeWidth="1.4" strokeDasharray="3 3" opacity="0.82" />}
                  {wPolyline.map((seg, i) => {
                    const firstX = seg[0].split(",")[0];
                    const lastX = seg[seg.length - 1].split(",")[0];
                    return <g key={i}>
                      <polygon points={`${firstX},${B} ${seg.join(" ")} ${lastX},${B}`} fill="url(#ptGdFill)" />
                      <polyline points={seg.join(" ")} fill="none" stroke={accent.color} strokeWidth="2" strokeLinejoin="round" />
                    </g>;
                  })}
                  {activePoint && validTraceIdx >= 0 && <>
                    <line x1={sx(validTraceIdx).toFixed(1)} y1={T} x2={sx(validTraceIdx).toFixed(1)} y2={B} stroke="#fff" strokeOpacity="0.55" strokeDasharray="3 3" />
                    {activePoint.system_w !== null && <circle cx={sx(validTraceIdx).toFixed(1)} cy={syW(activePoint.system_w).toFixed(1)} r="3.4" fill={accent.color} stroke="#fff" strokeWidth="1.3" />}
                  </>}
                  <text x={L} y={H - 3} fill="#7c8da2" fontSize="7.5">{t("games.start")}</text>
                  <text x={R} y={H - 3} textAnchor="end" fill="#7c8da2" fontSize="7.5">{durationText(sessDurSec)}</text>
                </svg>
              </Focusable>
            </div>

            <div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 8.6, color: "var(--pt-muted)", marginBottom: 4 }}>
                <span>{t("games.energyMix")} <span style={{ opacity: 0.72 }}>· {t("games.energyMixEst")}</span></span>
                <b style={{ color: "#eef4fa" }}>{sessWh !== null ? `${sessWh.toFixed(2)} Wh` : "—"}</b>
              </div>
              <div className="pt-v3-stack">
                <span style={{ width: `${gpuPct}%`, background: "var(--pt-violet)" }} />
                <span style={{ width: `${cpuPct}%`, background: "var(--pt-blue)" }} />
                <span style={{ width: `${restPct}%`, background: "rgba(205, 215, 227, 0.34)" }} />
              </div>
              <div className="pt-v3-legend" style={{ marginTop: 4, fontSize: 8.2, justifyContent: "space-between" }}>
                <span><i style={{ background: "var(--pt-violet)" }} />GPU {activeSession?.gpu_wh != null ? `${activeSession.gpu_wh.toFixed(2)}Wh (${gpuPct}%)` : "—"}</span>
                <span><i style={{ background: "var(--pt-blue)" }} />CPU {activeSession?.cpu_wh != null ? `${activeSession.cpu_wh.toFixed(2)}Wh (${cpuPct}%)` : "—"}</span>
                <span><i style={{ background: "rgba(205,215,227,0.45)" }} />{t("games.peripheral")} {restWh !== null ? `${restWh.toFixed(2)}Wh` : "—"}</span>
              </div>
            </div>

            {activeSession && <div className="pt-moment-strip">
              <div className="pt-moment-chip">
                <b>{timeText(activeSession.started_at)} {t("games.start")}</b>
                {activeSession.battery_start !== null && activeSession.battery_end !== null
                  ? `${Math.round(activeSession.battery_start)}% → ${Math.round(activeSession.battery_end)}%`
                  : "—"}
              </div>
              <div className="pt-moment-chip">
                <b>{t("games.peak")}</b>
                {peakW !== null ? `${peakW.toFixed(1)}W` : "—"}
              </div>
              <div className="pt-moment-chip">
                <b>{timeText(activeSession.ended_at ?? activeSession.last_seen)} {t("games.end")}</b>
                {covPct !== null ? `${t("chart.coverage")} ${covPct}%` : "—"}
              </div>
            </div>}
          </> : <p className="pt-muted">{t("history.empty")}</p>}
        </div>
      </div>
    )}
  </Focusable>;
}
