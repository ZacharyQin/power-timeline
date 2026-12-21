import { useSyncExternalStore } from "react";
import type { Metric, Range, Sort, TimelineEvent } from "./types";

export type Page = "timeline" | "temperature" | "power" | "flow" | "games" | "sessions" | "detail" | "gamepad" | "help" | "settings" | "licenses";
interface ViewState {
  page: Page;
  range: Range;
  bounds: { start: number; end: number };
  live: boolean;
  cursor: number | null;
  detailCursors: Record<string, number>;
  hardware: boolean;
  hardwareProbe: "overview" | "apu" | "usbc" | "fan";
  metric: Metric;
  sort: Sort;
  gameId: string | null;
  gameName: string;
  sessionId: string | null;
  detailOrigin: "timeline" | "sessions";
  helpOrigin: Exclude<Page, "help">;
  event: TimelineEvent | null;
  focus: string;
  focusByPage: Record<Page, string>;
  gamesOffset: number;
  sessionsOffset: number;
  licenses: { entry: string | null; document: number | null };
  fromQam: boolean;
}

export function rangeBounds(range: Range, now = Date.now() / 1000) {
  const days = range === "7d" ? 7 : range === "3d" ? 3 : 1;
  return { start: now - days * 86400, end: now };
}

export function rangeBucket(range: Range) {
  const days = range === "7d" ? 7 : range === "3d" ? 3 : 1;
  return days * 300;
}

let state: ViewState = {
  page: "timeline", range: "1d", bounds: rangeBounds("1d"), live: true,
  cursor: null, detailCursors: {}, hardware: false, hardwareProbe: "overview", metric: "system", sort: "recent",
  gameId: null, gameName: "", sessionId: null, detailOrigin: "timeline", helpOrigin: "timeline",
  event: null, focus: "range", gamesOffset: 0, sessionsOffset: 0,
  licenses: { entry: null, document: null },
  fromQam: false,
  focusByPage: { timeline: "range", temperature: "range", power: "back", flow: "back", games: "history", sessions: "history", detail: "back", gamepad: "content", help: "back", settings: "licenses", licenses: "license-entry-project" },
};
const listeners = new Set<() => void>();
export function updateView(change: Partial<ViewState>) {
  const page = change.page ?? state.page;
  const focus = change.focus ?? state.focusByPage[page];
  state = { ...state, ...change, focus, focusByPage: { ...state.focusByPage, [state.page]: state.focus, [page]: focus } };
  listeners.forEach((listener) => listener());
}
export const getView = () => state;
export function useView() {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, getView);
}
export function clearHistoryView() {
  const current = getView();
  const deletedPage = current.page === "detail" || current.page === "sessions";
  updateView({ gameId: null, gameName: "", sessionId: null, event: null, cursor: null,
    detailCursors: {}, gamesOffset: 0, sessionsOffset: 0,
    helpOrigin: current.helpOrigin === "detail" || current.helpOrigin === "sessions" ? "games" : current.helpOrigin,
    ...(deletedPage ? { page: "games", focus: "history" } : { focus: current.focus }) });
}
export function openSession(sessionId: string, origin: "timeline" | "sessions") {
  updateView({ page: "detail", sessionId, detailOrigin: origin, live: false, focus: "back" });
}
export function openHelp() {
  const current = getView();
  if (current.page !== "help") updateView({ page: "help", helpOrigin: current.page, focus: "back" });
}
export function backPage() {
  const current = getView();
  if (current.page === "help") {
    updateView({ page: current.helpOrigin, focus: "help" });
  } else if (current.page === "licenses") {
    const { entry, document } = current.licenses;
    if (document !== null) updateView({ licenses: { entry, document: null }, focus: `license-document-${document}` });
    else if (entry) updateView({ licenses: { entry: null, document: null }, focus: `license-entry-${entry}` });
    else updateView({ page: "settings", focus: "licenses" });
  } else if (current.page === "detail") {
    updateView({ page: current.detailOrigin, focus: current.detailOrigin === "timeline" ? "event" : `session:${current.sessionId}` });
  } else if (current.page === "sessions") {
    updateView({ page: "games", focus: `game:${current.gameId}` });
  } else if (current.page === "games") {
    updateView({ page: "timeline", focus: "games" });
  }
}
