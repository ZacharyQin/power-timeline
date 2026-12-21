import { DialogButton, Focusable, GamepadButton, NavEntryPositionPreferences } from "@decky/ui";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { FiChevronLeft, FiChevronRight, FiZap } from "react-icons/fi";
import { getGameHistory, getSessionDetail } from "./backend";
import { durationText, sessionLabel, timeText, valueText, useChartBox } from "./components";
import { useQuery } from "./data";
import { useTelemetry } from "./effectRuntime";
import { PageQueryStatus } from "./FullPage";
import { GameIcon } from "./GameIcon";
import { gameHeaderSources } from "./gamePresentation";
import { displayGameName, t } from "./i18n";
import { powerApp } from "./liveRuntime";
import type { MessageKey } from "./locales/en";
import type { Detail, History, Sample, Sort } from "./types";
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

function systemAvgW(row: { system_wh: number | null; system_seconds: number; average_w?: number | null } | null | undefined): number | null {
  if (!row) return null;
  if (row.system_wh !== null && row.system_seconds > 0) return (row.system_wh * 3600) / row.system_seconds;
  return row.average_w ?? null;
}

function buildPowerSegments(
  points: Sample[],
  pick: (p: Sample) => number | null,
  sx: (i: number) => number,
  sy: (v: number) => number,
): string[][] {
  const segs: string[][] = [];
  let cur: string[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    const prev = i > 0 ? points[i - 1] : null;
    if (prev && (pt.segment !== prev.segment || pt.break_reason !== null) && cur.length) {
      segs.push(cur);
      cur = [];
    }
    const val = pick(pt);
    if (val === null) {
      if (cur.length) { segs.push(cur); cur = []; }
      continue;
    }
    cur.push(`${sx(i).toFixed(1)},${sy(val).toFixed(1)}`);
  }
  if (cur.length) segs.push(cur);
  return segs;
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
  const sessWrapRef = useRef<HTMLDivElement | null>(null);
  const [sessOverflow, setSessOverflow] = useState({ left: false, right: false });

  const backendSort: Sort = sortTab === "runtime" ? "power" : sortTab;
  const gamesQuery = useQuery<History>(
    `history:all:system:${backendSort}`,
    () => getGameHistory(null, null, null, "system", backendSort, 0, 100),
    visible,
    15000,
    true,
  );

  const fullWh = telemetry.powerInfo?.battery?.energy_full_wh ?? 50.04;
  const allGames = gamesQuery.data?.games ?? [];
  const totalAllWh = useMemo(() => allGames.reduce((sum, g) => sum + (g.system_wh ?? 0), 0), [allGames]);

  const visibleGames = useMemo(() => {
    const filtered = allGames.filter((g) => {
      if (tier === "all") return true;
      const w = systemAvgW(g);
      if (w === null) return false;
      if (tier === "eco") return w <= 10;
      if (tier === "mid") return w > 10 && w <= 18;
      return w > 18;
    });
    if (sortTab === "runtime") {
      return [...filtered].sort((a, b) => {
        const aw = systemAvgW(a);
        const bw = systemAvgW(b);
        if (aw === null && bw === null) return 0;
        if (aw === null) return 1;
        if (bw === null) return -1;
        return aw - bw;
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
    `history:game:${selectedGame?.game_id ?? "none"}:system`,
    () => getGameHistory(selectedGame?.game_id ?? null, null, null, "system", "recent", 0, 12),
    visible && selectedGame !== null,
    15000,
    false,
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

  const syncSessionOverflow = useCallback(() => {
    const scroller = sessWrapRef.current?.querySelector<HTMLElement>(".pt-sess-tabs");
    if (!scroller) {
      setSessOverflow((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const left = scroller.scrollLeft > 2;
    const right = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 2;
    setSessOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  const revealSessionPill = useCallback((target: HTMLElement | null) => {
    const scroller = sessWrapRef.current?.querySelector<HTMLElement>(".pt-sess-tabs");
    const btn = target?.closest<HTMLElement>("button.pt-sess-pill") ?? target?.querySelector<HTMLElement>("button.pt-sess-pill") ?? target;
    if (!scroller || !btn) return;
    const sRect = scroller.getBoundingClientRect();
    const bRect = btn.getBoundingClientRect();
    const pad = 26;
    if (bRect.left < sRect.left + pad) {
      const next = Math.max(0, scroller.scrollLeft + (bRect.left - sRect.left) - pad);
      scroller.scrollTo({ left: next, behavior: "smooth" });
    } else if (bRect.right > sRect.right - pad) {
      const next = scroller.scrollLeft + (bRect.right - sRect.right) + pad;
      scroller.scrollTo({ left: next, behavior: "smooth" });
    }
  }, []);

  useEffect(() => {
    const scroller = sessWrapRef.current?.querySelector<HTMLElement>(".pt-sess-tabs");
    if (!scroller) {
      setSessOverflow((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const onScroll = () => syncSessionOverflow();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const viewWin = scroller.ownerDocument?.defaultView;
    const rafId = viewWin?.requestAnimationFrame ? viewWin.requestAnimationFrame(syncSessionOverflow) : 0;
    syncSessionOverflow();
    const RO = viewWin?.ResizeObserver ?? (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
    const observer = RO ? new RO(syncSessionOverflow) : null;
    observer?.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (rafId && viewWin?.cancelAnimationFrame) viewWin.cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [sessions, selectedGame?.game_id, syncSessionOverflow]);

  const detailQuery = useQuery<Detail>(
    `session-detail:${activeSession?.session_id ?? "none"}`,
    () => getSessionDetail(activeSession!.session_id, 96),
    visible && activeSession !== null,
    activeSession?.status === "active" ? 5000 : 0,
    false,
  );

  const detail = detailQuery.data;
  const tracePoints = detail?.timeline.points ?? [];
  const validTraceIdx = tracePoints.length
    ? Math.max(0, Math.min(tracePoints.length - 1, traceIdx ?? Math.floor(tracePoints.length * 0.6)))
    : -1;
  const activePoint = validTraceIdx >= 0 ? tracePoints[validTraceIdx] : null;

  const hwStats = useMemo(() => {
    let sysPeak: number | null = null;
    let plotPeak: number | null = null;
    let sysSum = 0, sysN = 0, sysWeighted = 0, sysDt = 0;
    let apuSum = 0, apuN = 0, apuWeighted = 0, apuDt = 0;
    let periphSum = 0, periphN = 0, periphWeighted = 0, periphDt = 0;
    for (let i = 0; i < tracePoints.length; i += 1) {
      const p = tracePoints[i];
      if (p.system_w !== null) {
        sysSum += p.system_w; sysN += 1;
        if (sysPeak === null || p.system_w > sysPeak) sysPeak = p.system_w;
        if (plotPeak === null || p.system_w > plotPeak) plotPeak = p.system_w;
      }
      if (p.apu_w !== null) {
        apuSum += p.apu_w; apuN += 1;
        if (plotPeak === null || p.apu_w > plotPeak) plotPeak = p.apu_w;
      }
      if (p.system_w !== null && p.apu_w !== null) {
        periphSum += Math.max(0, p.system_w - p.apu_w);
        periphN += 1;
      }
      if (i > 0) {
        const prev = tracePoints[i - 1];
        const dt = p.timestamp - prev.timestamp;
        if (p.segment === prev.segment && p.break_reason === null && dt > 0) {
          if (prev.system_w !== null && p.system_w !== null) {
            sysWeighted += (prev.system_w + p.system_w) * 0.5 * dt;
            sysDt += dt;
          }
          if (prev.apu_w !== null && p.apu_w !== null) {
            apuWeighted += (prev.apu_w + p.apu_w) * 0.5 * dt;
            apuDt += dt;
          }
          if (prev.system_w !== null && prev.apu_w !== null && p.system_w !== null && p.apu_w !== null) {
            const p0 = Math.max(0, prev.system_w - prev.apu_w);
            const p1 = Math.max(0, p.system_w - p.apu_w);
            periphWeighted += (p0 + p1) * 0.5 * dt;
            periphDt += dt;
          }
        }
      }
    }
    return {
      sysPeak,
      plotPeak,
      avgSysW: sysDt > 0 ? sysWeighted / sysDt : (sysN ? sysSum / sysN : null),
      avgApuW: apuDt > 0 ? apuWeighted / apuDt : (apuN ? apuSum / apuN : null),
      avgPeriphW: periphDt > 0 ? periphWeighted / periphDt : (periphN ? periphSum / periphN : null),
    };
  }, [tracePoints]);
  const peakW = hwStats.sysPeak;

  const traceBox = useChartBox<HTMLDivElement>(386, 84);
  const W = traceBox.width;
  const H = traceBox.height;
  const wideTrace = W >= 560;
  const L = wideTrace ? 36 : 28;
  const R = Math.max(L + 40, W - (wideTrace ? 36 : 28));
  const T = wideTrace ? 12 : 10;
  const B = Math.max(T + 30, H - (wideTrace ? 20 : 16));
  const axisFs = wideTrace ? 9.5 : 7.5;
  const traceMaxW = Math.max(25, Math.ceil((hwStats.plotPeak ?? 20) / 5) * 5);
  const tStart = tracePoints.length > 0 ? tracePoints[0].timestamp : 0;
  const tSpan = tracePoints.length > 1 ? tracePoints[tracePoints.length - 1].timestamp - tStart : 0;
  const sx = (i: number) => {
    if (tracePoints.length <= 1) return (L + R) / 2;
    if (tSpan > 0) {
      const frac = Math.max(0, Math.min(1, (tracePoints[i].timestamp - tStart) / tSpan));
      return L + frac * (R - L);
    }
    return L + (i / (tracePoints.length - 1)) * (R - L);
  };
  const syW = (w: number) => B - (Math.min(traceMaxW, Math.max(0, w)) / traceMaxW) * (B - T);
  const syB = (b: number) => B - (Math.min(100, Math.max(0, b)) / 100) * (B - T);

  const wPolyline = useMemo(
    () => buildPowerSegments(tracePoints, (p) => p.system_w, sx, syW),
    [tracePoints, traceMaxW, L, R, T, B, tStart, tSpan],
  );
  const apuPolyline = useMemo(
    () => buildPowerSegments(tracePoints, (p) => p.apu_w, sx, syW),
    [tracePoints, traceMaxW, L, R, T, B, tStart, tSpan],
  );
  const periphPolyline = useMemo(
    () => buildPowerSegments(tracePoints, (p) => (p.system_w !== null && p.apu_w !== null ? Math.max(0, p.system_w - p.apu_w) : null), sx, syW),
    [tracePoints, traceMaxW, L, R, T, B, tStart, tSpan],
  );
  const bSegments = useMemo(
    () => buildPowerSegments(tracePoints, (p) => p.battery_percent, sx, syB),
    [tracePoints, L, R, T, B, tStart, tSpan],
  );

  const selectSort = (next: SortTab) => {
    setSortTab(next);
    updateView({ sort: next === "runtime" ? "power" : next, gamesOffset: 0 });
  };

  const accent = selectedGame ? gameAccent(selectedGame.game_id) : { color: "#78b9ff", grad: "linear-gradient(135deg,#1b2f56,#101622)" };
  const sessWh = activeSession?.system_wh ?? null;
  const sessDurSec = activeSession ? Math.max(0, (activeSession.ended_at ?? activeSession.last_seen) - activeSession.started_at) : 0;
  // Runtime estimate strictly uses measured whole-system battery power (never CPU/GPU/APU alone).
  const sessAvgW = systemAvgW(activeSession) ?? (activeSession ? null : systemAvgW(selectedGame));
  const sessRt = formatRuntime(sessAvgW, fullWh);
  const avgApuW = hwStats.avgApuW;
  const avgPeriphW = hwStats.avgPeriphW ?? (sessAvgW !== null && avgApuW !== null ? Math.max(0, sessAvgW - avgApuW) : null);
  const splitDenom = (avgApuW ?? 0) + (avgPeriphW ?? 0);
  const apuPct = splitDenom > 0.01 && avgApuW !== null ? Math.min(100, Math.round((avgApuW / splitDenom) * 100)) : 0;
  const periphPct = splitDenom > 0.01 && avgPeriphW !== null ? Math.max(0, 100 - apuPct) : 0;
  const activePeriphW = activePoint && activePoint.system_w !== null && activePoint.apu_w !== null
    ? Math.max(0, activePoint.system_w - activePoint.apu_w)
    : null;
  const covPct = sessDurSec > 0 && activeSession ? Math.min(100, Math.round((activeSession.system_seconds / sessDurSec) * 100)) : null;

  return <Focusable className="pt-history pt-games-v3" flow-children="column" navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD}>
    <style>{`
      .pt-fullpage .pt-games-v3 { container: pt-games / inline-size; display: flex; flex-direction: column; gap: 8px; flex: 1 1 auto; min-height: 0; width: 100%; max-width: 1440px; margin-inline: auto; }
      .pt-fullpage .pt-games-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; }
      .pt-fullpage .pt-games-meta { font-size: 10px; color: var(--pt-muted); font-weight: 650; }
      .pt-fullpage .pt-games-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }

      .pt-fullpage .pt-games-workbench { display: grid; grid-template-columns: clamp(272px, 30%, 420px) minmax(0, 1fr); gap: 9px; align-items: stretch; height: max(340px, calc(100cqh - 52px)); min-height: 340px; }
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
      .pt-fullpage button.pt-tier-pill.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(255, 255, 255, 0.09) !important; border-color: rgba(123, 220, 197, 0.85) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important; color: #fff !important;
      }
      .pt-fullpage button.pt-tier-pill.DialogButton.active:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(123, 220, 197, 0.22) !important;
      }
      .pt-fullpage .pt-rail-pos { font-size: 8.5px; color: var(--pt-muted); font-weight: 700; white-space: nowrap; }

      .pt-fullpage .pt-game-list-wrap { position: relative; flex: 1 1 0; min-height: 0; overflow: hidden; }
      .pt-fullpage .pt-game-list {
        box-sizing: border-box; height: 100%; overflow-y: auto; display: flex; flex-direction: column; gap: 5px;
        padding: 2px 4px 6px 1px; scroll-padding-block: 4px 6px;
        scrollbar-width: thin; scrollbar-color: rgba(123, 220, 197, 0.34) transparent;
      }
      .pt-fullpage .pt-game-list::-webkit-scrollbar { width: 3px; }
      .pt-fullpage .pt-game-list::-webkit-scrollbar-thumb { background: rgba(123, 220, 197, 0.34); border-radius: 99px; }

      .pt-fullpage button.pt-history-row.DialogButton {
        box-sizing: border-box !important; position: relative; width: 100% !important; height: 50px !important; min-height: 50px !important; padding: 5px 7px !important;
        border-radius: 9px !important; line-height: 16px !important; margin: 0 !important; background: rgba(18, 25, 36, 0.72) !important; border: 1px solid rgba(255, 255, 255, 0.075);
        display: grid !important; grid-template-columns: 56px minmax(0, 1fr) auto; gap: 8px; align-items: center;
        text-align: left; overflow: hidden;
      }
      .pt-fullpage button.pt-history-row.DialogButton::before {
        content: ""; position: absolute; left: 0; top: 6px; bottom: 6px; width: 2.5px; border-radius: 0 2px 2px 0;
        background: var(--pt-g-accent, var(--pt-mint)); opacity: 0.35;
      }
      .pt-fullpage button.pt-history-row.DialogButton:is(:hover, .gpfocus, :focus-visible, :active) {
        background: rgba(255, 255, 255, 0.065) !important; border-color: rgba(255, 255, 255, 0.28) !important;
      }
      .pt-fullpage button.pt-history-row.DialogButton.selected {
        background: linear-gradient(90deg, rgba(123, 220, 197, 0.12), rgba(20, 28, 40, 0.94)) !important;
        border-color: rgba(255, 255, 255, 0.84) !important; box-shadow: 0 0 0 1px rgba(123, 220, 197, 0.36) !important;
      }
      .pt-fullpage button.pt-history-row.DialogButton.selected::before { opacity: 1; width: 3px; top: 0; bottom: 0; border-radius: 0; }

      .pt-fullpage .pt-g-thumb {
        box-sizing: border-box; width: 56px; height: 34px; border-radius: 5px; border: 1px solid rgba(255, 255, 255, 0.15);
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

      .pt-fullpage .pt-dossier { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; height: 100%; box-sizing: border-box; overflow: hidden; }
      .pt-fullpage .pt-dossier > * { flex-shrink: 0; }
      .pt-fullpage .pt-dossier-trace-sec { flex: 1 1 0; min-height: 92px; display: flex; flex-direction: column; }
      .pt-fullpage .pt-history-trace { flex: 1 1 0; min-height: 84px; display: flex; flex-direction: column; }
      .pt-fullpage .pt-history-trace-svg-wrap { flex: 1 1 0; min-height: 76px; width: 100%; position: relative; }
      .pt-fullpage .pt-trace-readout {
        display: inline-flex; align-items: center; gap: 4px;
        background: rgba(6, 10, 16, 0.72); border-color: rgba(255, 255, 255, 0.14);
        color: var(--pt-text-2); font-variant-numeric: tabular-nums;
      }
      .pt-fullpage .pt-trace-readout .pt-trace-sep { color: var(--pt-muted); font-weight: 500; }
      .pt-fullpage .pt-history-trace:is(.gpfocus, .gpfocuswithin, :focus-visible) { border-color: rgba(123, 220, 197, 0.85); box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45); outline: none; }
      .pt-fullpage .pt-dossier-banner {
        border-radius: 8px; padding: 6px 9px; border: 1px solid rgba(255, 255, 255, 0.12);
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
      }
      .pt-fullpage .pt-page-frame button.pt-dossier-detail-btn.DialogButton,
      .pt-fullpage .pt-page-frame button.pt-dossier-detail-btn.DialogButton:enabled,
      .pt-fullpage .pt-page-frame button.pt-dossier-detail-btn.DialogButton:active,
      .pt-fullpage .pt-page-frame button.pt-dossier-detail-btn.DialogButton:enabled:active,
      .pt-fullpage .pt-page-frame button.pt-dossier-detail-btn.DialogButton:enabled:active:hover {
        width: auto !important; min-width: 0 !important; min-height: 22px !important;
        padding: 2px 9px !important; border-radius: 99px !important; margin: 0 !important;
        font-size: 9px !important; line-height: 16px !important; font-weight: 700 !important;
        white-space: nowrap !important;
        background: rgba(255, 255, 255, 0.06) !important;
        border: 1px solid rgba(255, 255, 255, 0.16) !important;
        color: #dbe5f0 !important;
      }
      .pt-fullpage .pt-page-frame button.pt-dossier-detail-btn.DialogButton:is(:hover, .gpfocus, :focus-visible, :active),
      .pt-fullpage .pt-page-frame button.pt-dossier-detail-btn.DialogButton:enabled:active:hover {
        background: rgba(255, 255, 255, 0.12) !important;
        border-color: rgba(123, 220, 197, 0.85) !important;
        box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important;
        color: #fff !important;
      }
      .pt-fullpage .pt-dossier-id { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .pt-fullpage .pt-dossier-title { font-size: 13px; font-weight: 850; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pt-fullpage .pt-dossier-sub { font-size: 8.8px; color: rgba(232, 241, 250, 0.82); margin-top: 1px; }
      .pt-fullpage .pt-sess-tabs-wrap { position: relative; flex: 0 0 auto; min-width: 0; }
      .pt-fullpage .pt-sess-tabs {
        display: flex !important; flex-direction: row !important; gap: 4px; flex-wrap: nowrap !important;
        overflow-x: auto; overflow-y: hidden; padding: 3px 2px;
        scroll-behavior: smooth; scroll-padding-inline: 26px; scrollbar-width: none;
      }
      .pt-fullpage .pt-sess-tabs::-webkit-scrollbar { display: none; }
      .pt-fullpage .pt-sess-tabs-wrap.fade-right .pt-sess-tabs {
        -webkit-mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 28px), transparent 100%);
        mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 28px), transparent 100%);
      }
      .pt-fullpage .pt-sess-tabs-wrap.fade-left .pt-sess-tabs {
        -webkit-mask-image: linear-gradient(to right, transparent 0, #000 28px, #000 100%);
        mask-image: linear-gradient(to right, transparent 0, #000 28px, #000 100%);
      }
      .pt-fullpage .pt-sess-tabs-wrap.fade-left.fade-right .pt-sess-tabs {
        -webkit-mask-image: linear-gradient(to right, transparent 0, #000 28px, #000 calc(100% - 28px), transparent 100%);
        mask-image: linear-gradient(to right, transparent 0, #000 28px, #000 calc(100% - 28px), transparent 100%);
      }
      .pt-fullpage .pt-sess-fade {
        position: absolute; top: 3px; bottom: 3px; width: 22px; z-index: 2;
        display: flex; align-items: center; pointer-events: none;
        color: rgba(123, 220, 197, 0.88);
      }
      .pt-fullpage .pt-sess-fade.left {
        left: 0; justify-content: flex-start; padding-left: 1px;
        background: linear-gradient(to right, rgba(13, 19, 28, 0.78), transparent);
      }
      .pt-fullpage .pt-sess-fade.right {
        right: 0; justify-content: flex-end; padding-right: 1px;
        background: linear-gradient(to left, rgba(13, 19, 28, 0.78), transparent);
      }
      .pt-fullpage .pt-sess-tabs > div { flex: 0 0 auto; width: auto; min-width: 0; }
      .pt-fullpage button.pt-sess-pill.DialogButton {
        width: auto !important; min-width: 0 !important; white-space: nowrap !important;
        min-height: 22px !important; padding: 2px 7px !important; border-radius: 7px !important; font-size: 8.6px !important; font-weight: 650 !important;
        background: rgba(255, 255, 255, 0.036); border: 1px solid rgba(255, 255, 255, 0.1); color: #9db0c4;
      }
      .pt-fullpage button.pt-sess-pill.DialogButton.active {
        background: rgba(123, 220, 197, 0.15); border-color: rgba(123, 220, 197, 0.48); color: var(--pt-mint);
      }
      .pt-fullpage button.pt-sess-pill.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(255, 255, 255, 0.09) !important; border-color: rgba(123, 220, 197, 0.85) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important; color: #fff !important;
      }
      .pt-fullpage button.pt-sess-pill.DialogButton.active:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(123, 220, 197, 0.22) !important;
      }
      .pt-fullpage .pt-dossier-kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; }
      .pt-fullpage .pt-dkpi { border-radius: 8px; padding: 6px 8px; background: rgba(6, 9, 14, 0.54); border: 1px solid rgba(255, 255, 255, 0.07); min-width: 0; }
      .pt-fullpage .pt-dkpi .k { font-size: 8.2px; color: var(--pt-muted); font-weight: 600; }
      .pt-fullpage .pt-dkpi .v { font-size: 14.5px; font-weight: 850; margin-top: 2px; line-height: 1.05; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pt-fullpage .pt-dkpi .s { font-size: 8px; color: #8c9db2; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pt-fullpage .pt-moment-strip { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
      .pt-fullpage .pt-moment-chip { border-radius: 7px; padding: 5px 7px; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.065); font-size: 8.5px; color: #d3dfec; min-width: 0; }
      .pt-fullpage .pt-moment-chip b { display: block; font-size: 8px; color: var(--pt-muted); margin-bottom: 1px; }

      @container pt-games (min-width: 880px) {
        .pt-fullpage .pt-games-v3 { gap: 11px; }
        .pt-fullpage .pt-games-meta { font-size: 12px; }
        .pt-fullpage .pt-games-workbench { height: max(480px, calc(100cqh - 68px)); gap: 12px; }
        .pt-fullpage .pt-games-rail { gap: 8px; }
        .pt-fullpage button.pt-tier-pill.DialogButton { min-height: 28px !important; padding: 3px 10px !important; font-size: 10.5px !important; border-radius: 7px !important; }
        .pt-fullpage .pt-rail-pos { font-size: 10.5px; }
        .pt-fullpage .pt-game-list { gap: 7px; }
        .pt-fullpage button.pt-history-row.DialogButton { height: 58px !important; min-height: 58px !important; padding: 7px 10px !important; grid-template-columns: 68px minmax(0, 1fr) auto; gap: 10px; border-radius: 10px !important; }
        .pt-fullpage .pt-g-thumb { width: 68px; height: 40px; border-radius: 6px; }
        .pt-fullpage .pt-g-name { font-size: 12px; }
        .pt-fullpage .pt-g-meta { font-size: 10px; gap: 6px; }
        .pt-fullpage .pt-g-bar { height: 3px; }
        .pt-fullpage .pt-g-rt { font-size: 12px; }
        .pt-fullpage .pt-g-last { font-size: 9.5px; }
        .pt-fullpage .pt-dossier { padding: 12px 14px; gap: 10px; }
        .pt-fullpage .pt-dossier-banner { padding: 9px 12px; border-radius: 10px; }
        .pt-fullpage .pt-page-frame button.pt-dossier-detail-btn.DialogButton { min-height: 28px !important; padding: 4px 12px !important; font-size: 11px !important; }
        .pt-fullpage .pt-dossier-title { font-size: 16px; }
        .pt-fullpage .pt-dossier-sub { font-size: 10.5px; }
        .pt-fullpage button.pt-sess-pill.DialogButton { min-height: 28px !important; padding: 3px 10px !important; font-size: 10.5px !important; }
        .pt-fullpage .pt-dossier-kpis { gap: 10px; }
        .pt-fullpage .pt-dkpi { padding: 9px 12px; border-radius: 10px; }
        .pt-fullpage .pt-dkpi .k { font-size: 10px; }
        .pt-fullpage .pt-dkpi .v { font-size: 19px; }
        .pt-fullpage .pt-dkpi .s { font-size: 10px; }
        .pt-fullpage .pt-history-trace-svg-wrap { min-height: 140px; }
        .pt-fullpage .pt-moment-strip { gap: 10px; }
        .pt-fullpage .pt-moment-chip { padding: 8px 10px; font-size: 10.5px; border-radius: 8px; }
        .pt-fullpage .pt-moment-chip b { font-size: 9.5px; }
      }
      @container pt-games (max-width: 600px) {
        .pt-fullpage .pt-games-workbench { grid-template-columns: minmax(0, 1fr); }
        .pt-fullpage .pt-games-rail { max-height: 220px; }
      }
    `}</style>

    <div className="pt-games-top">
      <span className="pt-games-meta">{allGames.length} · {valueText(totalAllWh, "Wh", 1)}</span>
      <div className="pt-games-controls">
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
      <Focusable className="pt-games-workbench" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_Y}>
        <Focusable className="pt-games-rail" flow-children="column">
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
                const sysW = systemAvgW(g);
                const rt = formatRuntime(sysW, fullWh);
                const rtColor = sysW === null ? "var(--pt-muted)" : sysW <= 10 ? "var(--pt-mint)" : sysW >= 19 ? "var(--pt-amber)" : "#8be6ff";
                const loadPct = sysW === null ? 0 : Math.min(100, Math.round((sysW / 26) * 100));
                const wh = g.system_wh;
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
                        <b style={{ color: a.color }}>{sysW !== null ? `${sysW.toFixed(1)}W` : "—"}</b>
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
        </Focusable>

        <Focusable className="pt-v3-card pt-dossier" flow-children="column">
          {selectedGame ? <>
            <div className="pt-dossier-banner" style={{ background: accent.grad }}>
              <div className="pt-dossier-id">
                <GameIcon gameId={selectedGame.game_id} />
                <div style={{ minWidth: 0 }}>
                  <div className="pt-dossier-title">{displayGameName(selectedGame.name, selectedGame.game_id)}</div>
                  <div className="pt-dossier-sub">
                    {loadBandKey(systemAvgW(selectedGame)) ? `${t(loadBandKey(systemAvgW(selectedGame))!)} · ` : ""}
                    {activeSession ? `${timeText(activeSession.started_at, true)} · ${durationText(sessDurSec)}` : timeText(selectedGame.last_seen, true)}
                  </div>
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                {activeSession && <span className={`pt-v3-tag ${activeSession.status === "ended" ? "mint" : "amber"}`}>{sessionLabel(activeSession.status)}</span>}
                {activeSession && <Focusable>
                  <DialogButton className="pt-compact-button pt-dossier-detail-btn" data-action="full-detail" onClick={() => openSession(activeSession.session_id, "sessions")}>{t("games.fullDetail")}</DialogButton>
                </Focusable>}
              </div>
            </div>

            {sessions.length > 0 && <div
              ref={sessWrapRef}
              className={`pt-sess-tabs-wrap${sessOverflow.left ? " fade-left" : ""}${sessOverflow.right ? " fade-right" : ""}`}
              onFocusCapture={(ev) => revealSessionPill(ev.target as HTMLElement | null)}
            >
              {sessOverflow.left && <span className="pt-sess-fade left" aria-hidden="true"><FiChevronLeft size={12} /></span>}
              <Focusable className="pt-sess-tabs" flow-children="row">
                {sessions.slice(0, 5).map((s) => {
                  const dur = Math.max(0, (s.ended_at ?? s.last_seen) - s.started_at);
                  const on = activeSession?.session_id === s.session_id;
                  return <Focusable
                    key={s.session_id}
                    onGamepadFocus={(ev) => revealSessionPill(ev.currentTarget as HTMLElement | null)}
                  >
                    <DialogButton
                      className={`pt-sess-pill pt-history-session${on ? " active" : ""}`}
                      data-status={s.status}
                      aria-label={`${timeText(s.started_at)} · ${durationText(dur)} · ${sessionLabel(s.status)}`}
                      onClick={(ev) => {
                        revealSessionPill(ev.currentTarget as HTMLElement | null);
                        setSelectedSessionId(s.session_id);
                        setTraceIdx(null);
                      }}
                    >
                      {timeText(s.started_at)} · {durationText(dur)}
                    </DialogButton>
                  </Focusable>;
                })}
              </Focusable>
              {sessOverflow.right && <span className="pt-sess-fade right" aria-hidden="true"><FiChevronRight size={12} /></span>}
            </div>}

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
                <div className="s">APU {avgApuW !== null ? `${avgApuW.toFixed(1)}W` : "—"} · {t("games.peripheral")} {avgPeriphW !== null ? `${avgPeriphW.toFixed(1)}W` : "—"}</div>
              </div>
            </div>

            <div className="pt-dossier-trace-sec">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, marginBottom: 4 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <span style={{ fontSize: 9.5, fontWeight: 750, color: "#dbe5f0", whiteSpace: "nowrap" }}>{t("games.trajectory")}</span>
                  <div className="pt-v3-legend" style={{ fontSize: 8.2, gap: 7 }}>
                    <span><i style={{ background: "#62d9f5" }} />{t("series.system_w")}</span>
                    <span><i style={{ background: "#e6d58a" }} />APU</span>
                    <span><i style={{ background: "#c2a5ff" }} />{t("games.peripheral")}</span>
                  </div>
                </div>
                <span className="pt-v3-tag pt-trace-readout">
                  {activePoint ? <>
                    <span>{timeText(activePoint.timestamp)}</span>
                    <span className="pt-trace-sep">·</span>
                    <span data-series="system" style={{ color: "#62d9f5", fontWeight: 750 }}>{activePoint.system_w != null ? `${activePoint.system_w.toFixed(1)}W` : "-"}</span>
                    <span className="pt-trace-sep">·</span>
                    <span data-series="apu" style={{ color: "#e6d58a", fontWeight: 750 }}>{activePoint.apu_w != null ? `${activePoint.apu_w.toFixed(1)}W` : "-"}</span>
                    <span className="pt-trace-sep">·</span>
                    <span data-series="peripheral" style={{ color: "#c2a5ff", fontWeight: 750 }}>{activePeriphW != null ? `${activePeriphW.toFixed(1)}W` : "-"}</span>
                  </> : "-"}
                </span>
              </div>
              <Focusable
                noFocusRing
                {...({ focusableIfEmpty: true } as Record<string, unknown>)}
                className="pt-v3-dark pt-history-trace"
                style={{ padding: "4px 6px" }}
                aria-label={t("games.trajectory")}
                onOKActionDescription={t("chart.selectSamples")}
                tabIndex={tracePoints.length ? 0 : -1}
                onGamepadDirection={(event) => {
                  if (!tracePoints.length) return false;
                  const b = event.detail.button;
                  if (b !== GamepadButton.DIR_LEFT && b !== GamepadButton.DIR_RIGHT) return false;
                  const cur = traceIdx ?? validTraceIdx;
                  const next = Math.max(0, Math.min(tracePoints.length - 1, cur + (b === GamepadButton.DIR_RIGHT ? 1 : -1)));
                  if (next === cur) return false;
                  setTraceIdx(next);
                  event.preventDefault();
                  return true;
                }}
              >
                <div ref={traceBox.ref} className="pt-history-trace-svg-wrap">
                <svg
                  viewBox={`0 0 ${W} ${H}`}
                  style={{ width: "100%", height: "100%", display: "block", cursor: "crosshair" }}
                  onClick={(ev) => {
                    if (!tracePoints.length) return;
                    const rect = ev.currentTarget.getBoundingClientRect();
                    const clickX = ((ev.clientX - rect.left) / rect.width) * W;
                    let bestIdx = 0;
                    let bestDist = Infinity;
                    for (let i = 0; i < tracePoints.length; i += 1) {
                      const dist = Math.abs(sx(i) - clickX);
                      if (dist < bestDist) {
                        bestDist = dist;
                        bestIdx = i;
                      }
                    }
                    setTraceIdx(bestIdx);
                  }}
                >
                  <defs>
                    <linearGradient id="ptGdFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#62d9f5" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#62d9f5" stopOpacity="0.01" />
                    </linearGradient>
                  </defs>
                  {[traceMaxW, Math.round(traceMaxW * 0.5), 0].map((v) => (
                    <g key={v}>
                      <line x1={L} y1={syW(v).toFixed(1)} x2={R} y2={syW(v).toFixed(1)} stroke={`rgba(255,255,255,${v === 0 ? 0.15 : 0.07})`} strokeDasharray={v > 0 ? "3 4" : undefined} />
                      <text x={L - 4} y={(syW(v) + 2.5).toFixed(1)} textAnchor="end" fill="#7c8da2" fontSize={axisFs}>{v}W</text>
                    </g>
                  ))}
                  {[100, 50, 0].map((v) => (
                    <text key={v} x={R + 4} y={(syB(v) + 2.5).toFixed(1)} textAnchor="start" fill="#7bdcc5" fillOpacity="0.72" fontSize={axisFs}>{v}%</text>
                  ))}
                  {bSegments.map((seg, i) => <polyline key={`b-${i}`} points={seg.join(" ")} fill="none" stroke="#7bdcc5" strokeWidth="1.2" strokeDasharray="3 3" opacity="0.72" />)}
                  {periphPolyline.map((seg, i) => (
                    <polyline key={`p-${i}`} data-series="peripheral" points={seg.join(" ")} fill="none" stroke="#c2a5ff" strokeWidth="1.4" strokeLinejoin="round" opacity="0.88" />
                  ))}
                  {apuPolyline.map((seg, i) => (
                    <polyline key={`a-${i}`} data-series="apu" points={seg.join(" ")} fill="none" stroke="#e6d58a" strokeWidth="1.6" strokeLinejoin="round" opacity="0.94" />
                  ))}
                  {wPolyline.map((seg, i) => {
                    const firstX = seg[0].split(",")[0];
                    const lastX = seg[seg.length - 1].split(",")[0];
                    return <g key={`s-${i}`}>
                      <polygon points={`${firstX},${B} ${seg.join(" ")} ${lastX},${B}`} fill="url(#ptGdFill)" />
                      <polyline data-series="system" points={seg.join(" ")} fill="none" stroke="#62d9f5" strokeWidth="2" strokeLinejoin="round" />
                    </g>;
                  })}
                  {activePoint && validTraceIdx >= 0 && <>
                    <line x1={sx(validTraceIdx).toFixed(1)} y1={T} x2={sx(validTraceIdx).toFixed(1)} y2={B} stroke="#fff" strokeOpacity="0.55" strokeDasharray="3 3" />
                    {activePeriphW !== null && <circle cx={sx(validTraceIdx).toFixed(1)} cy={syW(activePeriphW).toFixed(1)} r="2.6" fill="#c2a5ff" stroke="#0b1018" strokeWidth="1" />}
                    {activePoint.apu_w !== null && <circle cx={sx(validTraceIdx).toFixed(1)} cy={syW(activePoint.apu_w).toFixed(1)} r="2.8" fill="#e6d58a" stroke="#0b1018" strokeWidth="1" />}
                    {activePoint.system_w !== null && <circle cx={sx(validTraceIdx).toFixed(1)} cy={syW(activePoint.system_w).toFixed(1)} r="3.4" fill="#62d9f5" stroke="#fff" strokeWidth="1.3" />}
                  </>}
                  <text x={L} y={H - 3} fill="#7c8da2" fontSize={axisFs}>{t("games.start")}</text>
                  <text x={R} y={H - 3} textAnchor="end" fill="#7c8da2" fontSize={axisFs}>{durationText(sessDurSec)}</text>
                </svg>
                </div>
              </Focusable>
            </div>

            <div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 8.6, color: "var(--pt-muted)", marginBottom: 4 }}>
                <span>{t("games.energyMix")}</span>
                <b style={{ color: "#eef4fa" }}>{sessAvgW !== null ? `${sessAvgW.toFixed(1)}W` : (avgApuW !== null ? `APU ${avgApuW.toFixed(1)}W` : "—")}{sessWh !== null ? ` · ${sessWh.toFixed(2)} Wh` : ""}</b>
              </div>
              <div className="pt-v3-stack">
                <span style={{ width: `${apuPct}%`, background: "var(--pt-gold)" }} />
                <span style={{ width: `${periphPct}%`, background: "var(--pt-violet)" }} />
              </div>
              <div className="pt-v3-legend" style={{ marginTop: 4, fontSize: 8.2, justifyContent: "space-between" }}>
                <span><i style={{ background: "#62d9f5" }} />{t("series.system_w")} {sessAvgW !== null ? `${sessAvgW.toFixed(1)}W` : "—"}</span>
                <span><i style={{ background: "var(--pt-gold)" }} />APU {avgApuW !== null ? `${avgApuW.toFixed(1)}W (${apuPct}%)` : "—"}</span>
                <span><i style={{ background: "var(--pt-violet)" }} />{t("games.peripheral")} {avgPeriphW !== null ? `${avgPeriphW.toFixed(1)}W (${periphPct}%)` : "—"}</span>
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
        </Focusable>
      </Focusable>
    )}
  </Focusable>;
}
