import { Effect, SubscriptionRef } from "effect";
import { useSyncExternalStore } from "react";
import type { Metric, Range, Sort, TimelineEvent } from "./types";

export type Page =
  | "timeline"
  | "temperature"
  | "power"
  | "flow"
  | "games"
  | "sessions"
  | "detail"
  | "gamepad"
  | "help"
  | "settings"
  | "hud_studio"
  | "licenses";
export type HardwareProbe = "overview" | "apu" | "usbc" | "fan";

export interface ViewState {
  page: Page;
  range: Range;
  bounds: { start: number; end: number };
  live: boolean;
  cursor: number | null;
  detailCursors: Record<string, number>;
  hardware: boolean;
  hardwareProbe: HardwareProbe;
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

export function createInitialViewState(): ViewState {
  return {
    page: "timeline",
    range: "1d",
    bounds: rangeBounds("1d"),
    live: true,
    cursor: null,
    detailCursors: {},
    hardware: false,
    hardwareProbe: "overview",
    metric: "system",
    sort: "recent",
    gameId: null,
    gameName: "",
    sessionId: null,
    detailOrigin: "timeline",
    helpOrigin: "timeline",
    event: null,
    focus: "range",
    gamesOffset: 0,
    sessionsOffset: 0,
    licenses: { entry: null, document: null },
    fromQam: false,
    focusByPage: {
      timeline: "range",
      temperature: "range",
      power: "back",
      flow: "back",
      games: "history",
      sessions: "history",
      detail: "back",
      gamepad: "content",
      help: "back",
      settings: "hud-studio-open",
      hud_studio: "content",
      licenses: "license-entry-project",
    },
  };
}

// Pure ViewModel reducers
export function computeUpdatedView(current: ViewState, change: Partial<ViewState>): ViewState {
  const page = change.page ?? current.page;
  const focus = change.focus ?? current.focusByPage[page];
  return {
    ...current,
    ...change,
    focus,
    focusByPage: {
      ...current.focusByPage,
      [current.page]: current.focus,
      [page]: focus,
    },
  };
}

export function computeClearedHistoryView(current: ViewState): Partial<ViewState> {
  const deletedPage = current.page === "detail" || current.page === "sessions";
  return {
    gameId: null,
    gameName: "",
    sessionId: null,
    event: null,
    cursor: null,
    detailCursors: {},
    gamesOffset: 0,
    sessionsOffset: 0,
    helpOrigin:
      current.helpOrigin === "detail" || current.helpOrigin === "sessions"
        ? "games"
        : current.helpOrigin,
    ...(deletedPage ? { page: "games", focus: "history" } : { focus: current.focus }),
  };
}

export function computeBackViewChange(current: ViewState): Partial<ViewState> | null {
  if (current.page === "help") {
    return { page: current.helpOrigin, focus: "help" };
  }
  if (current.page === "hud_studio") {
    return { page: "settings", focus: "hud-studio-open" };
  }
  if (current.page === "licenses") {
    const { entry, document } = current.licenses;
    if (document !== null) {
      return { licenses: { entry, document: null }, focus: `license-document-${document}` };
    }
    if (entry) {
      return { licenses: { entry: null, document: null }, focus: `license-entry-${entry}` };
    }
    return { page: "settings", focus: "licenses" };
  }
  if (current.page === "detail") {
    return {
      page: current.detailOrigin,
      focus: current.detailOrigin === "timeline" ? "event" : `session:${current.sessionId}`,
    };
  }
  if (current.page === "sessions") {
    return { page: "games", focus: `game:${current.gameId}` };
  }
  if (current.page === "games") {
    return { page: "timeline", focus: "games" };
  }
  return null;
}

// Effect SubscriptionRef state layer
export const viewRef: SubscriptionRef.SubscriptionRef<ViewState> = Effect.runSync(
  SubscriptionRef.make<ViewState>(createInitialViewState()),
);
const listeners = new Set<() => void>();

export function getView(): ViewState {
  return SubscriptionRef.getUnsafe(viewRef);
}

export function updateView(change: Partial<ViewState>): void {
  const next = computeUpdatedView(SubscriptionRef.getUnsafe(viewRef), change);
  Effect.runSync(SubscriptionRef.set(viewRef, next));
  listeners.forEach((listener) => listener());
}

function subscribeView(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useView(): ViewState {
  return useSyncExternalStore(subscribeView, getView, getView);
}

export function clearHistoryView(): void {
  updateView(computeClearedHistoryView(getView()));
}

export function openSession(sessionId: string, origin: "timeline" | "sessions"): void {
  updateView({ page: "detail", sessionId, detailOrigin: origin, live: false, focus: "back" });
}

export function openHelp(): void {
  const current = getView();
  if (current.page !== "help") {
    updateView({ page: "help", helpOrigin: current.page, focus: "back" });
  }
}

export function backPage(): void {
  const change = computeBackViewChange(getView());
  if (change) updateView(change);
}
