export type CompositionHook = (mode: number, source: string) => unknown;

export interface CompositionStateStoreLike {
  AddMinimumCompositionStateRequest?: (mode: number, source: string) => unknown;
  RemoveMinimumCompositionStateRequest?: (mode: number, source: string) => unknown;
}

export interface SteamHistoryLike {
  location?: {
    pathname?: string;
    key?: string;
  };
  replace?: (path: string, state?: unknown) => void;
  push?: (path: string, state?: unknown) => void;
}

export interface SteamMainWindowLike {
  CompositionStateStore?: CompositionStateStoreLike;
  m_CompositionStateStore?: CompositionStateStoreLike;
  m_history?: SteamHistoryLike;
  m_arrBackstack?: string[];
  m_currentBackstackLevel?: number;
  Navigate?: (path: string, replace?: boolean, skipIfMatch?: boolean, state?: unknown) => void;
  NavigateBack?: () => void;
  NavigateBackToRoute?: (path: string) => void;
}

export interface RouterWindowStoreHost {
  m_WindowStore?: {
    GamepadUIMainWindowInstance?: SteamMainWindowLike;
  };
  WindowStore?: {
    GamepadUIMainWindowInstance?: SteamMainWindowLike;
  };
  m_GamepadUIAudioStore?: {
    PlayNavSound?: (id: number) => void;
  };
}

export interface NavAudioIds {
  up: number;
  down: number;
  decade: number;
  confirm: number;
}

export interface NavAudioPlayer {
  PlayNavSound: (id: number) => void;
}

export function resolveNativeCompositionHook(
  finder: ((predicate: (value: unknown) => boolean) => unknown) | undefined,
): CompositionHook | null {
  if (typeof finder !== "function") return null;
  try {
    const found = finder((value) => {
      const source = typeof value === "function" ? value.toString() : "";
      return (
        source.includes(".AddMinimumCompositionStateRequest(") &&
        source.includes(".RemoveMinimumCompositionStateRequest(") &&
        source.includes(".useEffect(")
      );
    });
    return typeof found === "function" ? (found as CompositionHook) : null;
  } catch {
    return null;
  }
}

export function getCompositionStateStore(
  router?: RouterWindowStoreHost | null,
  host: unknown = globalThis,
): CompositionStateStoreLike | null {
  const dflRouter = (host as { DFL?: { Router?: RouterWindowStoreHost } } | null)?.DFL?.Router;
  const candidate = router ?? dflRouter;
  const mainWin = candidate?.m_WindowStore?.GamepadUIMainWindowInstance;
  const store = mainWin?.CompositionStateStore ?? mainWin?.m_CompositionStateStore;
  if (
    store &&
    typeof store.AddMinimumCompositionStateRequest === "function" &&
    typeof store.RemoveMinimumCompositionStateRequest === "function"
  ) {
    return store;
  }
  return null;
}

export function attachCompositionStateRequest(
  mode: number,
  source: string,
  router?: RouterWindowStoreHost | null,
  host: unknown = globalThis,
): (() => void) | undefined {
  const store = getCompositionStateStore(router, host);
  if (!store?.AddMinimumCompositionStateRequest || !store.RemoveMinimumCompositionStateRequest) {
    return undefined;
  }
  try {
    store.AddMinimumCompositionStateRequest(mode, source);
  } catch {
    return undefined;
  }
  return () => {
    try {
      store.RemoveMinimumCompositionStateRequest?.(mode, source);
    } catch {
      /* teardown must never throw */
    }
  };
}

export function resolveNavAudioFromHost(
  router?: RouterWindowStoreHost | null,
  host: unknown = globalThis,
): { player: NavAudioPlayer; ids: NavAudioIds } | null {
  const root = host as {
    DFL?: {
      Router?: RouterWindowStoreHost;
      ESteamUISound?: Partial<Record<"SliderUp" | "SliderDown" | "ChangeTabs" | "DefaultOk", number>>;
    };
    SteamUIStore?: { m_GamepadUIAudioStore?: { PlayNavSound?: (id: number) => void } };
    webpackChunksteamui?: unknown[];
  } | null;

  const audioStore =
    router?.m_GamepadUIAudioStore ??
    root?.DFL?.Router?.m_GamepadUIAudioStore ??
    root?.SteamUIStore?.m_GamepadUIAudioStore;
  if (!audioStore?.PlayNavSound) return null;

  const play = audioStore.PlayNavSound.bind(audioStore);

  // Decky v4 / Vite SteamUI exposes ESteamUISound directly on DFL
  const sounds = root?.DFL?.ESteamUISound;
  if (
    sounds &&
    typeof sounds.SliderUp === "number" &&
    typeof sounds.SliderDown === "number" &&
    typeof sounds.ChangeTabs === "number" &&
    typeof sounds.DefaultOk === "number"
  ) {
    return {
      player: { PlayNavSound: play },
      ids: {
        up: sounds.SliderUp,
        down: sounds.SliderDown,
        decade: sounds.ChangeTabs,
        confirm: sounds.DefaultOk,
      },
    };
  }

  // Legacy Decky v3 / Webpack SteamUI fallback
  const chunk = root?.webpackChunksteamui;
  if (!Array.isArray(chunk)) return null;
  let resolved: { player: NavAudioPlayer; ids: NavAudioIds } | null = null;
  try {
    chunk.push([
      ["pt-nav-audio"],
      {},
      (require: { m: Record<string, unknown> }) => {
        for (const factory of Object.values(require.m)) {
          const source = Function.prototype.toString.call(factory);
          if (!source.includes("SliderUp=") || !source.includes("ChangeTabs=") || !source.includes("DefaultOk=")) continue;
          const read = (name: string) => {
            const match = source.match(new RegExp(`${name}=(\\d+)`));
            return match ? Number(match[1]) : null;
          };
          const up = read("SliderUp");
          const down = read("SliderDown");
          const decade = read("ChangeTabs");
          const confirm = read("DefaultOk");
          if (up == null || down == null || decade == null || confirm == null) continue;
          resolved = { player: { PlayNavSound: play }, ids: { up, down, decade, confirm } };
          return;
        }
      },
    ]);
  } catch {
    return null;
  }
  return resolved;
}

export function probeNativeCompat(
  finder: ((predicate: (value: unknown) => boolean) => unknown) | undefined,
  router?: RouterWindowStoreHost | null,
  host: unknown = globalThis,
): { native_composition: "legacy" | "store" | "unavailable"; nav_audio: "direct" | "webpack" | "unavailable" } {
  const native_composition = resolveNativeCompositionHook(finder)
    ? "legacy"
    : getCompositionStateStore(router, host)
      ? "store"
      : "unavailable";
  const root = host as {
    DFL?: {
      Router?: RouterWindowStoreHost;
      ESteamUISound?: Partial<Record<"SliderUp" | "SliderDown" | "ChangeTabs" | "DefaultOk", number>>;
    };
    SteamUIStore?: { m_GamepadUIAudioStore?: { PlayNavSound?: (id: number) => void } };
  } | null;
  const audioStore =
    router?.m_GamepadUIAudioStore ??
    root?.DFL?.Router?.m_GamepadUIAudioStore ??
    root?.SteamUIStore?.m_GamepadUIAudioStore;
  const sounds = root?.DFL?.ESteamUISound;
  const hasDflSounds = Boolean(
    sounds &&
      typeof sounds.SliderUp === "number" &&
      typeof sounds.SliderDown === "number" &&
      typeof sounds.ChangeTabs === "number" &&
      typeof sounds.DefaultOk === "number",
  );
  const nav_audio = typeof audioStore?.PlayNavSound !== "function"
    ? "unavailable"
    : hasDflSounds
      ? "direct"
      : resolveNavAudioFromHost(router, host)
        ? "webpack"
        : "direct";
  return { native_composition, nav_audio };
}

const HOT_RELOAD_HANDOFF_KEY = "__ptReopenAfterReload";
const HOT_RELOAD_WATCHER_KEY = "__ptHotReloadWatcher";
const DEFAULT_HANDOFF_TTL_MS = 15_000;
const DEFAULT_LEGACY_SETTLE_MS = 1_100;
const DEFAULT_WATCH_POLL_MS = 200;

export interface HotReloadHandoffPayload {
  page: string;
  fromQam: boolean;
  at: number;
}

interface DeckyRouterHookHost {
  DeckyPluginLoader?: {
    hasPlugin?: (name: string) => boolean;
    routerHook?: {
      routes?: unknown[];
      routerState?: {
        _routes?: { has?: (path: string) => boolean };
        notifyUpdate?: () => void;
      };
    };
  };
  DFL?: {
    Router?: RouterWindowStoreHost;
    Navigation?: {
      Navigate?: (path: string) => void;
      NavigateBack?: () => void;
    };
  };
  setTimeout?: typeof globalThis.setTimeout;
  clearTimeout?: typeof globalThis.clearTimeout;
  setInterval?: typeof globalThis.setInterval;
  clearInterval?: typeof globalThis.clearInterval;
}

export function getMainSteamWindow(
  router?: RouterWindowStoreHost | null,
  host: unknown = globalThis,
): SteamMainWindowLike | null {
  const dflRouter = (host as DeckyRouterHookHost | null)?.DFL?.Router;
  return (
    router?.m_WindowStore?.GamepadUIMainWindowInstance ??
    router?.WindowStore?.GamepadUIMainWindowInstance ??
    dflRouter?.WindowStore?.GamepadUIMainWindowInstance ??
    dflRouter?.m_WindowStore?.GamepadUIMainWindowInstance ??
    null
  );
}

/**
 * Decky Loader v4.0.0 RouterHook.processList skips rebuilding its injected <Route>[] array
 * when `routeList[last].length === routes.size` (e.g. fast unload+import with identical route count),
 * leaving the unmounted old plugin's component closure bound to the route.
 * Popping the trailing injected array forces processList to rebuild fresh <Route> elements safely.
 */
export function invalidateDeckyRouteCache(host: unknown = globalThis): boolean {
  const rp = (host as DeckyRouterHookHost | null)?.DeckyPluginLoader?.routerHook;
  const routeList = rp?.routes;
  if (!Array.isArray(routeList) || routeList.length === 0) return false;
  const tail = routeList[routeList.length - 1];
  if (!Array.isArray(tail)) return false;
  routeList.pop();
  try {
    rp?.routerState?.notifyUpdate?.();
  } catch {
    /* ignore router notify errors */
  }
  return true;
}

export function navigateToPowerTimeline(
  routePath: string,
  fallbackNavigate?: ((path: string) => void) | null,
  router?: RouterWindowStoreHost | null,
  host: unknown = globalThis,
): "already-mounted" | "navigated" {
  const main = getMainSteamWindow(router, host);
  if (main?.m_history?.location?.pathname === routePath) {
    return "already-mounted";
  }
  if (typeof fallbackNavigate === "function") {
    fallbackNavigate(routePath);
    return "navigated";
  }
  const dflNav = (host as DeckyRouterHookHost | null)?.DFL?.Navigation?.Navigate;
  if (typeof dflNav === "function") {
    dflNav(routePath);
    return "navigated";
  }
  main?.Navigate?.(routePath, false, true);
  return "navigated";
}

export function replacePowerTimelineRoute(
  routePath: string,
  fallbackNavigate?: ((path: string) => void) | null,
  router?: RouterWindowStoreHost | null,
  host: unknown = globalThis,
): boolean {
  invalidateDeckyRouteCache(host);
  const main = getMainSteamWindow(router, host);
  if (typeof main?.Navigate === "function") {
    main.Navigate(routePath, true, false);
    return true;
  }
  if (typeof main?.m_history?.replace === "function") {
    main.m_history.replace(routePath);
    return true;
  }
  if (typeof fallbackNavigate === "function") {
    fallbackNavigate(routePath);
    return true;
  }
  return false;
}

function findPreviousNonPluginRoute(main: SteamMainWindowLike | null, routePath: string): string {
  const stack = main?.m_arrBackstack;
  if (Array.isArray(stack)) {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const entry = stack[i];
      if (typeof entry === "string" && entry.length > 0 && entry !== routePath) {
        return entry;
      }
    }
  }
  return "/library/home";
}

export function exitPowerTimelineRoute(
  routePath: string,
  fallbackNavigateBack?: (() => void) | null,
  fallbackNavigate?: ((path: string) => void) | null,
  router?: RouterWindowStoreHost | null,
  host: unknown = globalThis,
): void {
  const main = getMainSteamWindow(router, host);
  const targetRoute = findPreviousNonPluginRoute(main, routePath);
  const dflBack = (host as DeckyRouterHookHost | null)?.DFL?.Navigation?.NavigateBack;
  try {
    if (typeof fallbackNavigateBack === "function") {
      fallbackNavigateBack();
    } else if (typeof dflBack === "function") {
      dflBack();
    } else {
      main?.NavigateBack?.();
    }
  } catch {
    /* ignore initial back navigation errors */
  }
  const setTimer = (host as DeckyRouterHookHost | null)?.setTimeout ?? globalThis.setTimeout;
  if (typeof setTimer === "function") {
    setTimer(() => {
      const current = getMainSteamWindow(router, host);
      if (current?.m_history?.location?.pathname !== routePath) return;
      try {
        if (typeof current?.Navigate === "function") {
          current.Navigate(targetRoute, true, false);
        } else if (typeof current?.m_history?.replace === "function") {
          current.m_history.replace(targetRoute);
        } else {
          fallbackNavigate?.(targetRoute);
        }
      } catch {
        /* ignore fallback exit errors */
      }
    }, 90);
  }
}

export function cancelHotReloadWatcher(host: unknown = globalThis): void {
  if (!host || typeof host !== "object") return;
  const bag = host as Record<string, unknown> & DeckyRouterHookHost;
  const existing = bag[HOT_RELOAD_WATCHER_KEY];
  if (existing !== undefined && existing !== null) {
    const clearInt = bag.clearInterval ?? globalThis.clearInterval;
    try {
      clearInt(existing as ReturnType<typeof globalThis.setInterval>);
    } catch {
      /* ignore timer cleanup errors */
    }
    delete bag[HOT_RELOAD_WATCHER_KEY];
  }
}

export function armHotReloadRouteHandoff(options: {
  routePath: string;
  pluginName?: string;
  page: string;
  fromQam: boolean;
  isMounted: boolean;
  fallbackNavigateBack?: (() => void) | null;
  fallbackNavigate?: ((path: string) => void) | null;
  router?: RouterWindowStoreHost | null;
  host?: unknown;
  now?: () => number;
  ttlMs?: number;
  settleMs?: number;
  pollMs?: number;
}): boolean {
  const hostObj = options.host ?? globalThis;
  if (!hostObj || typeof hostObj !== "object") return false;
  const bag = hostObj as Record<string, unknown> & DeckyRouterHookHost;
  const nowFn = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? DEFAULT_HANDOFF_TTL_MS;
  const settleMs = options.settleMs ?? DEFAULT_LEGACY_SETTLE_MS;
  const pollMs = options.pollMs ?? DEFAULT_WATCH_POLL_MS;
  const pluginName = options.pluginName ?? "Power Timeline";

  const main = getMainSteamWindow(options.router, hostObj);
  const onRoute = main?.m_history?.location?.pathname === options.routePath;
  const prior = bag[HOT_RELOAD_HANDOFF_KEY] as Partial<HotReloadHandoffPayload> | undefined;
  const hasFreshPrior = Boolean(
    prior && typeof prior.at === "number" && nowFn() - prior.at < ttlMs && typeof prior.page === "string",
  );

  if (!options.isMounted && !onRoute && !hasFreshPrior) {
    return false;
  }

  const startedAt = nowFn();
  const payload: HotReloadHandoffPayload = {
    page: !options.isMounted && hasFreshPrior && prior?.page ? prior.page : options.page,
    fromQam: !options.isMounted && hasFreshPrior ? Boolean(prior?.fromQam) : options.fromQam,
    at: startedAt,
  };
  bag[HOT_RELOAD_HANDOFF_KEY] = payload;

  // Do NOT NavigateBack() here: Steam's GamepadUIRouter retains the current location.key panel
  // cleanly on screen while Decky swaps the plugin, preventing any black screen or Home bounce.
  // Arm a SharedJSContext watcher so legacy target versions (e.g. v0.6.2) still hot-swap in place,
  // and genuine plugin uninstalls cleanly exit back to Steam once TTL expires.
  cancelHotReloadWatcher(hostObj);
  const setInt = bag.setInterval ?? globalThis.setInterval;
  const setTimer = bag.setTimeout ?? globalThis.setTimeout;
  if (typeof setInt === "function") {
    let readySince: number | null = null;
    const intervalId = setInt(() => {
      const currentTs = nowFn();
      const loader = bag.DeckyPluginLoader;
      const hasPlugin = Boolean(loader?.hasPlugin?.(pluginName));
      const hasRoute = Boolean(loader?.routerHook?.routerState?._routes?.has?.(options.routePath));
      if (hasPlugin && hasRoute) {
        if (readySince === null) {
          readySince = currentTs;
          return;
        }
        if (currentTs - readySince >= settleMs) {
          cancelHotReloadWatcher(hostObj);
          delete bag[HOT_RELOAD_HANDOFF_KEY];
          const curWin = getMainSteamWindow(options.router, hostObj);
          if (!curWin || curWin.m_history?.location?.pathname === options.routePath) {
            invalidateDeckyRouteCache(hostObj);
            if (typeof setTimer === "function") {
              setTimer(() => {
                replacePowerTimelineRoute(options.routePath, options.fallbackNavigate, options.router, hostObj);
              }, 60);
            } else {
              replacePowerTimelineRoute(options.routePath, options.fallbackNavigate, options.router, hostObj);
            }
          }
        }
        return;
      }
      readySince = null;
      if (currentTs - startedAt >= ttlMs) {
        cancelHotReloadWatcher(hostObj);
        delete bag[HOT_RELOAD_HANDOFF_KEY];
        const curWin = getMainSteamWindow(options.router, hostObj);
        if (curWin?.m_history?.location?.pathname === options.routePath) {
          exitPowerTimelineRoute(
            options.routePath,
            options.fallbackNavigateBack,
            options.fallbackNavigate,
            options.router,
            hostObj,
          );
        }
      }
    }, pollMs);
    bag[HOT_RELOAD_WATCHER_KEY] = intervalId;
  }
  return true;
}

export function consumeHotReloadRouteHandoff(options: {
  routePath: string;
  onRestoreView: (payload: { page: string; fromQam: boolean }) => void;
  fallbackNavigate?: ((path: string) => void) | null;
  router?: RouterWindowStoreHost | null;
  host?: unknown;
  now?: () => number;
  ttlMs?: number;
  replaceDelayMs?: number;
}): () => void {
  const hostObj = options.host ?? globalThis;
  invalidateDeckyRouteCache(hostObj);
  if (!hostObj || typeof hostObj !== "object") return () => {};
  cancelHotReloadWatcher(hostObj);

  const bag = hostObj as Record<string, unknown> & DeckyRouterHookHost;
  const nowFn = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? DEFAULT_HANDOFF_TTL_MS;
  const replaceDelayMs = options.replaceDelayMs ?? 120;
  const pending = bag[HOT_RELOAD_HANDOFF_KEY] as Partial<HotReloadHandoffPayload> | undefined;

  if (!pending || typeof pending.at !== "number" || nowFn() - pending.at >= ttlMs || typeof pending.page !== "string") {
    if (pending !== undefined) {
      delete bag[HOT_RELOAD_HANDOFF_KEY];
    }
    return () => {};
  }

  options.onRestoreView({
    page: pending.page,
    fromQam: Boolean(pending.fromQam),
  });

  const setTimer = bag.setTimeout ?? globalThis.setTimeout;
  const clearTimer = bag.clearTimeout ?? globalThis.clearTimeout;
  let outerTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let innerTimer: ReturnType<typeof globalThis.setTimeout> | null = null;

  if (typeof setTimer === "function") {
    outerTimer = setTimer(() => {
      outerTimer = null;
      delete bag[HOT_RELOAD_HANDOFF_KEY];
      const main = getMainSteamWindow(options.router, hostObj);
      if (main?.m_history?.location?.pathname && main.m_history.location.pathname !== options.routePath) {
        return;
      }
      invalidateDeckyRouteCache(hostObj);
      innerTimer = setTimer(() => {
        innerTimer = null;
        replacePowerTimelineRoute(options.routePath, options.fallbackNavigate, options.router, hostObj);
      }, 50);
    }, replaceDelayMs);
  } else {
    delete bag[HOT_RELOAD_HANDOFF_KEY];
    replacePowerTimelineRoute(options.routePath, options.fallbackNavigate, options.router, hostObj);
  }

  return () => {
    if (outerTimer !== null && typeof clearTimer === "function") {
      clearTimer(outerTimer);
      outerTimer = null;
    }
    if (innerTimer !== null && typeof clearTimer === "function") {
      clearTimer(innerTimer);
      innerTimer = null;
    }
  };
}
