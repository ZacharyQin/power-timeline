export type CompositionHook = (mode: number, source: string) => unknown;

export interface CompositionStateStoreLike {
  AddMinimumCompositionStateRequest?: (mode: number, source: string) => unknown;
  RemoveMinimumCompositionStateRequest?: (mode: number, source: string) => unknown;
}

export interface RouterWindowStoreHost {
  m_WindowStore?: {
    GamepadUIMainWindowInstance?: {
      CompositionStateStore?: CompositionStateStoreLike;
      m_CompositionStateStore?: CompositionStateStoreLike;
    };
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
