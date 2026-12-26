import { Context, Duration, Effect, Fiber, Layer, ManagedRuntime, SubscriptionRef } from "effect";
import { setUiActive as backendSetUiActive } from "./backend";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import {
  INITIAL_HID_STATE,
  INITIAL_QAM_UI,
  moveStageFocus,
  onPadHapticsReset,
  onRightStickScrollReset,
  readPadHaptics,
  readRightStickScroll,
  reconcileFocus,
  writePadHaptics,
  onSteamDeckStyleReset,
  readSteamDeckStyle,
  writeRightStickScroll,
  writeSteamDeckStyle,
  type SteamDeckVisualStyle,
  type NavDir,
  type PartId,
  type QamUiState,
  type Rect,
} from "./qamHardwareState";
import type {
  HardwareTopology,
  HidLiveState,
  HidWatchStatus,
  PowerInfo,
  Snapshot,
  Timeline,
} from "./types";

export interface PowerRpcService {
  readonly getSnapshot: () => Effect.Effect<Snapshot, Error>;
  readonly getPowerInfo: (refreshContract: boolean) => Effect.Effect<PowerInfo, Error>;
  readonly getHardwareTopology: (refresh: boolean) => Effect.Effect<HardwareTopology, Error>;
  readonly setHidWatch: (enabled: boolean, haptics?: boolean) => Effect.Effect<HidWatchStatus, Error>;
  readonly getTimeline24h?: () => Effect.Effect<Timeline, Error>;
  readonly setUiActive?: (owner: string, active: boolean) => Effect.Effect<{ active: boolean }, Error>;
}

export class PowerRpc extends Context.Service<PowerRpc, PowerRpcService>()("PowerRpc") {}

export interface TelemetryState {
  readonly snapshot: Snapshot | null;
  readonly powerInfo: PowerInfo | null;
  readonly topology: HardwareTopology | null;
  readonly timeline24h: Timeline | null;
  readonly loading: boolean;
  readonly error: string | null;
}

export const INITIAL_TELEMETRY: TelemetryState = {
  snapshot: null,
  powerInfo: null,
  topology: null,
  timeline24h: null,
  loading: true,
  error: null,
};

export interface QamSessionIntervals {
  readonly snapshotMs: number;
  readonly powerInfoMs: number;
  readonly topologyMs: number;
  readonly timelineMs?: number;
  readonly uiLeaseMs?: number;
}

export const DEFAULT_INTERVALS: QamSessionIntervals = {
  snapshotMs: 5000,
  powerInfoMs: 5000,
  topologyMs: 4000,
  timelineMs: 60000,
};

export interface PowerApp {
  readonly telemetryRef: SubscriptionRef.SubscriptionRef<TelemetryState>;
  readonly hidRef: SubscriptionRef.SubscriptionRef<HidLiveState>;
  readonly uiRef: SubscriptionRef.SubscriptionRef<QamUiState>;
  getTelemetry(): TelemetryState;
  getHid(): HidLiveState;
  getUi(): QamUiState;
  subscribeTelemetry(listener: () => void): () => void;
  subscribeHid(listener: (state: HidLiveState) => void): () => void;
  subscribeUi(listener: () => void): () => void;
  receiveSnapshot(next: Snapshot): void;
  receivePowerInfo(next: PowerInfo): void;
  receiveHid(next: HidLiveState): void;
  refreshNow(): Promise<void>;
  refreshTopology(force?: boolean): Promise<void>;
  refreshPowerInfo(refreshContract?: boolean): Promise<void>;
  setQamActive(active: boolean): void;
  setSessionActive(owner: symbol, active: boolean): void;
  setRailSessionActive(owner: symbol, active: boolean): void;
  setFullPageSessionActive(owner: symbol, active: boolean): void;
  setGlobalHidActive(owner: symbol, active: boolean): void;
  closeAllSessions(): void;
  selectPart(part: PartId): void;
  moveFocus(dir: NavDir, activeNodes: readonly PartId[], bounds: Partial<Record<PartId, Rect>>): PartId;
  enterDetail(): void;
  exitDetail(): void;
  toggleUnit(): void;
  setPadHaptics(enabled: boolean): void;
  togglePadHaptics(): void;
  setRightStickScroll(enabled: boolean): void;
  toggleRightStickScroll(): void;
  setSteamDeckStyle(style: SteamDeckVisualStyle): void;
  reconcileActiveNodes(activeNodes: readonly PartId[]): void;
  resetForTests(): void;
  dispose(): Promise<void>;
}

function sameHid(a: HidLiveState, b: HidLiveState): boolean {
  return (
    a.buttons === b.buttons &&
    a.ls_x === b.ls_x &&
    a.ls_y === b.ls_y &&
    a.rs_x === b.rs_x &&
    a.rs_y === b.rs_y &&
    a.l2 === b.l2 &&
    a.r2 === b.r2 &&
    a.lp_touched === b.lp_touched &&
    a.lp_pressed === b.lp_pressed &&
    a.lp_x === b.lp_x &&
    a.lp_y === b.lp_y &&
    a.rp_touched === b.rp_touched &&
    a.rp_pressed === b.rp_pressed &&
    a.rp_x === b.rp_x &&
    a.rp_y === b.rp_y
  );
}

export function createPowerApp(
  rpcLayer: Layer.Layer<PowerRpc>,
  intervals: QamSessionIntervals = DEFAULT_INTERVALS,
): PowerApp {
  const runtime = ManagedRuntime.make(rpcLayer);
  const telemetryRef = runtime.runSync(SubscriptionRef.make<TelemetryState>(INITIAL_TELEMETRY));
  const hidRef = runtime.runSync(SubscriptionRef.make<HidLiveState>(INITIAL_HID_STATE));
  const uiRef = runtime.runSync(SubscriptionRef.make<QamUiState>({ ...INITIAL_QAM_UI, padHaptics: readPadHaptics(), rightStickScroll: readRightStickScroll(), steamDeckStyle: readSteamDeckStyle() }));

  const telemetryListeners = new Set<() => void>();
  const hidListeners = new Set<(state: HidLiveState) => void>();
  const uiListeners = new Set<() => void>();

  const retiredEpochs = new Set<string>();
  let eventSequence = 0;
  let lastSupply: string | null = null;
  let sessionFiber: Fiber.Fiber<void, never> | null = null;
  const activeSessionOwners = new Set<symbol>();
  const activeGlobalHidOwners = new Set<symbol>();
  const defaultSessionOwner = Symbol("default-qam-session");
  let qamActive = false;
  let globalHidActive = false;
  let railSessionFiber: Fiber.Fiber<void, never> | null = null;
  const activeRailOwners = new Set<symbol>();
  let railActive = false;
  let fullPageSessionFiber: Fiber.Fiber<void, never> | null = null;
  const activeFullPageOwners = new Set<symbol>();
  let fullPageActive = false;
  let disposed = false;

  const isHidWatchDesired = (): boolean => {
    if (disposed) return false;
    if (qamActive) return true;
    if (!globalHidActive) return false;
    const ui = SubscriptionRef.getUnsafe(uiRef);
    return ui.padHaptics || ui.rightStickScroll;
  };

  const notifyTelemetry = () => {
    telemetryListeners.forEach((fn) => fn());
  };
  const notifyUi = () => {
    uiListeners.forEach((fn) => fn());
  };

  const updateTelemetry = (fn: (prev: TelemetryState) => TelemetryState) => {
    const prev = SubscriptionRef.getUnsafe(telemetryRef);
    const next = fn(prev);
    if (next === prev) return;
    runtime.runSync(SubscriptionRef.set(telemetryRef, next));
    notifyTelemetry();
  };

  const updateUi = (fn: (prev: QamUiState) => QamUiState) => {
    const prev = SubscriptionRef.getUnsafe(uiRef);
    const next = fn(prev);
    if (
      next.focus === prev.focus &&
      next.focusLayer === prev.focusLayer &&
      next.unit === prev.unit &&
      next.padHaptics === prev.padHaptics &&
      next.rightStickScroll === prev.rightStickScroll &&
      next.steamDeckStyle === prev.steamDeckStyle
    ) {
      return;
    }
    runtime.runSync(SubscriptionRef.set(uiRef, next));
    notifyUi();
  };

  const receiveSnapshot = (next: Snapshot) => {
    const current = SubscriptionRef.getUnsafe(telemetryRef).snapshot;
    if (retiredEpochs.has(next.epoch)) return;
    if (current?.epoch === next.epoch && current.revision > next.revision) return;
    if (current && current.epoch !== next.epoch) retiredEpochs.add(current.epoch);
    eventSequence += 1;
    const supply = next.sample?.supply ?? null;
    const supplyChanged = lastSupply !== null && supply !== null && supply !== lastSupply;
    lastSupply = supply;
    updateTelemetry((prev) => ({
      ...prev,
      snapshot: next,
      loading: false,
      error: null,
    }));
    if (supplyChanged && qamActive) {
      void refreshTopology(true);
    }
  };

  const receiveHid = (next: HidLiveState) => {
    if (disposed) return;
    if (!isHidWatchDesired() && !sameHid(next, INITIAL_HID_STATE)) return;
    const prev = SubscriptionRef.getUnsafe(hidRef);
    if (sameHid(prev, next)) return;
    runtime.runSync(SubscriptionRef.set(hidRef, next));
    hidListeners.forEach((fn) => fn(next));
  };

  const pullSnapshot = Effect.gen(function* () {
    const rpc = yield* PowerRpc;
    const before = eventSequence;
    const next = yield* rpc.getSnapshot();
    const cur = SubscriptionRef.getUnsafe(telemetryRef).snapshot;
    if (before === eventSequence || cur?.epoch === next.epoch) {
      receiveSnapshot(next);
    }
  }).pipe(
    Effect.catch((err: Error) =>
      Effect.sync(() => {
        updateTelemetry((prev) => ({
          ...prev,
          loading: false,
          error: err.message || String(err),
        }));
      }),
    ),
  );

  const receivePowerInfo = (next: PowerInfo) => {
    if (disposed) return;
    updateTelemetry((prev) => ({ ...prev, powerInfo: next }));
  };

  const pullPowerInfo = (refreshContract: boolean) =>
    Effect.gen(function* () {
      const rpc = yield* PowerRpc;
      const info = yield* rpc.getPowerInfo(refreshContract);
      updateTelemetry((prev) => ({ ...prev, powerInfo: info }));
    }).pipe(Effect.ignore);

  const pullTopology = (force: boolean) =>
    Effect.gen(function* () {
      const rpc = yield* PowerRpc;
      const topo = yield* rpc.getHardwareTopology(force);
      updateTelemetry((prev) => ({ ...prev, topology: topo }));
    }).pipe(Effect.ignore);

  const pullTimeline24h = Effect.gen(function* () {
    const rpc = yield* PowerRpc;
    if (!rpc.getTimeline24h) return;
    const tl = yield* rpc.getTimeline24h();
    updateTelemetry((prev) => ({ ...prev, timeline24h: tl }));
  }).pipe(Effect.ignore);

  const refreshNow = () =>
    runtime.runPromise(
      Effect.all([pullSnapshot, pullPowerInfo(true), pullTopology(true)], {
        concurrency: "unbounded",
      }).pipe(Effect.asVoid),
    );

  const refreshTopology = (force = false) =>
    runtime.runPromise(pullTopology(force));

  const refreshPowerInfo = (refreshContract = false) =>
    runtime.runPromise(pullPowerInfo(refreshContract));

  // Single serialized hid_watch state-converging reconciler: at most one setHidWatch RPC
  // is ever in flight, and after each completion the loop re-reads the latest (qamActive, padHaptics)
  // so stale enable/haptics RPCs can never outrace newer toggles or session teardown (P1 & P2).
  // Only backend-acknowledged transitions are cached in hidWatchLastAck so failed/unavailable RPCs
  // are never mistaken for applied state and remain retryable.
  let hidWatchInFlight = false;
  let hidWatchNeedsSync = false;
  let hidWatchLastAck: { enabled: boolean; haptics: boolean } | null = null;
  let hidWatchDrainPromise: Promise<void> = Promise.resolve();

  const scheduleHidWatchSync = () => {
    hidWatchNeedsSync = true;
    if (hidWatchInFlight) return;
    hidWatchInFlight = true;
    hidWatchDrainPromise = runtime.runPromise(
      Effect.gen(function* () {
        const rpc = yield* PowerRpc;
        while (hidWatchNeedsSync) {
          hidWatchNeedsSync = false;
          const desiredEnabled = isHidWatchDesired();
          const desiredHaptics = SubscriptionRef.getUnsafe(uiRef).padHaptics;
          if (
            hidWatchLastAck &&
            hidWatchLastAck.enabled === desiredEnabled &&
            (!desiredEnabled || hidWatchLastAck.haptics === desiredHaptics)
          ) {
            continue;
          }
          if (desiredEnabled) {
            const status = yield* rpc
              .setHidWatch(true, desiredHaptics)
              .pipe(Effect.catch(() => Effect.succeed<HidWatchStatus | null>(null)));
            if (status && status.enabled && status.available !== false) {
              hidWatchLastAck = { enabled: true, haptics: desiredHaptics };
            } else {
              hidWatchLastAck = null;
            }
          } else {
            const status = yield* rpc
              .setHidWatch(false)
              .pipe(Effect.catch(() => Effect.succeed<HidWatchStatus | null>(null)));
            if (!disposed && !isHidWatchDesired()) {
              const prev = SubscriptionRef.getUnsafe(hidRef);
              if (!sameHid(prev, INITIAL_HID_STATE)) {
                runtime.runSync(SubscriptionRef.set(hidRef, INITIAL_HID_STATE));
                hidListeners.forEach((fn) => fn(INITIAL_HID_STATE));
              }
            }
            if (status && !status.enabled) {
              hidWatchLastAck = { enabled: false, haptics: false };
            } else {
              hidWatchLastAck = null;
            }
          }
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            hidWatchInFlight = false;
            if (hidWatchNeedsSync) scheduleHidWatchSync();
          }),
        ),
      ),
    );
  };

  let uiLeaseReleasePromise: Promise<void> = Promise.resolve();
  const notifyUiActive = (owner: string, active: boolean) =>
    Effect.gen(function* () {
      const rpc = yield* PowerRpc;
      if (rpc.setUiActive) {
        yield* rpc.setUiActive(owner, active).pipe(Effect.ignore);
      } else {
        yield* Effect.tryPromise(() => backendSetUiActive(owner, active)).pipe(Effect.ignore);
      }
    }).pipe(Effect.ignore);

  // Structured-concurrency QAM telemetry polling session (only runs while QAM is visible).
  const qamSessionEffect = Effect.scoped(
    Effect.gen(function* () {
      yield* Effect.all(
        [notifyUiActive("qam", true), pullSnapshot, pullPowerInfo(true), pullTopology(true), pullTimeline24h],
        { concurrency: "unbounded" },
      );
      const loopEvery = (ms: number, task: Effect.Effect<void, never, PowerRpc>) =>
        Effect.sleep(Duration.millis(ms)).pipe(Effect.andThen(task), Effect.forever);
      yield* Effect.forkScoped(loopEvery(intervals.uiLeaseMs ?? 8000, notifyUiActive("qam", true)));
      yield* Effect.forkScoped(loopEvery(intervals.snapshotMs, pullSnapshot));
      yield* Effect.forkScoped(loopEvery(intervals.powerInfoMs, pullPowerInfo(false)));
      yield* Effect.forkScoped(loopEvery(intervals.topologyMs, pullTopology(false)));
      yield* Effect.forkScoped(loopEvery(intervals.timelineMs ?? 60000, pullTimeline24h));
      return yield* Effect.never;
    }),
  );

  const clearHidStateIfUndesired = () => {
    if (!disposed && !isHidWatchDesired()) {
      const prev = SubscriptionRef.getUnsafe(hidRef);
      if (!sameHid(prev, INITIAL_HID_STATE)) {
        runtime.runSync(SubscriptionRef.set(hidRef, INITIAL_HID_STATE));
        hidListeners.forEach((fn) => fn(INITIAL_HID_STATE));
      }
    }
  };

  const syncPadHapticsIfActive = (_enabled: boolean) => {
    if (!qamActive && !globalHidActive) return;
    clearHidStateIfUndesired();
    scheduleHidWatchSync();
  };

  const setPadHaptics = (enabled: boolean) => {
    writePadHaptics(enabled);
    updateUi((prev) => ({ ...prev, padHaptics: enabled }));
    syncPadHapticsIfActive(enabled);
  };

  const setRightStickScroll = (enabled: boolean) => {
    writeRightStickScroll(enabled);
    updateUi((prev) => ({ ...prev, rightStickScroll: enabled }));
    syncPadHapticsIfActive(enabled);
  };

  const stopPadHapticsReset = onPadHapticsReset(() => {
    updateUi((prev) => ({ ...prev, padHaptics: true }));
    syncPadHapticsIfActive(true);
  });

  const setSteamDeckStyle = (style: SteamDeckVisualStyle) => {
    writeSteamDeckStyle(style);
    updateUi((prev) => ({ ...prev, steamDeckStyle: style }));
  };

  const stopRightStickScrollReset = onRightStickScrollReset(() => {
    updateUi((prev) => ({ ...prev, rightStickScroll: true }));
    syncPadHapticsIfActive(true);
  });

  const stopSteamDeckStyleReset = onSteamDeckStyleReset(() => {
    updateUi((prev) => ({ ...prev, steamDeckStyle: "classic" }));
  });

  const reconcileSessionActive = () => {
    const active = activeSessionOwners.size > 0;
    if (active === qamActive) return;
    qamActive = active;
    scheduleHidWatchSync();
    if (active) {
      sessionFiber = runtime.runFork(qamSessionEffect);
    } else {
      clearHidStateIfUndesired();
      if (sessionFiber) {
        const fiber = sessionFiber;
        sessionFiber = null;
        void runtime.runPromise(Fiber.interrupt(fiber));
      }
      uiLeaseReleasePromise = runtime.runPromise(notifyUiActive("qam", false)).catch(() => {});
    }
  };

  const setSessionActive = (owner: symbol, active: boolean) => {
    if (disposed && active) return;
    if (active) activeSessionOwners.add(owner);
    else activeSessionOwners.delete(owner);
    reconcileSessionActive();
  };

  const reconcileGlobalHidActive = () => {
    const active = activeGlobalHidOwners.size > 0;
    if (active === globalHidActive) return;
    globalHidActive = active;
    clearHidStateIfUndesired();
    scheduleHidWatchSync();
  };

  const setGlobalHidActive = (owner: symbol, active: boolean) => {
    if (disposed && active) return;
    if (active) activeGlobalHidOwners.add(owner);
    else activeGlobalHidOwners.delete(owner);
    reconcileGlobalHidActive();
  };

  const setQamActive = (active: boolean) => {
    setSessionActive(defaultSessionOwner, active);
  };

  const railPowerSessionEffect = Effect.scoped(
    Effect.gen(function* () {
      if (SubscriptionRef.getUnsafe(telemetryRef).powerInfo === null) {
        yield* pullPowerInfo(false);
      }
      const loop = Effect.sleep(Duration.millis(intervals.powerInfoMs)).pipe(
        Effect.andThen(pullPowerInfo(false)),
        Effect.forever,
      );
      yield* Effect.forkScoped(loop);
      return yield* Effect.never;
    }),
  );

  const reconcileRailActive = () => {
    const active = activeRailOwners.size > 0;
    if (active === railActive) return;
    railActive = active;
    if (active) {
      railSessionFiber = runtime.runFork(railPowerSessionEffect);
    } else if (railSessionFiber) {
      const fiber = railSessionFiber;
      railSessionFiber = null;
      void runtime.runPromise(Fiber.interrupt(fiber));
    }
  };

  const setRailSessionActive = (owner: symbol, active: boolean) => {
    if (disposed && active) return;
    if (active) activeRailOwners.add(owner);
    else activeRailOwners.delete(owner);
    reconcileRailActive();
  };

  const fullPageSessionEffect = Effect.scoped(
    Effect.gen(function* () {
      yield* notifyUiActive("fullpage", true);
      const loop = Effect.sleep(Duration.millis(intervals.uiLeaseMs ?? 8000)).pipe(
        Effect.andThen(notifyUiActive("fullpage", true)),
        Effect.forever,
      );
      yield* Effect.forkScoped(loop);
      return yield* Effect.never;
    }),
  );

  const reconcileFullPageActive = () => {
    const active = activeFullPageOwners.size > 0;
    if (active === fullPageActive) return;
    fullPageActive = active;
    if (active) {
      fullPageSessionFiber = runtime.runFork(fullPageSessionEffect);
    } else {
      if (fullPageSessionFiber) {
        const fiber = fullPageSessionFiber;
        fullPageSessionFiber = null;
        void runtime.runPromise(Fiber.interrupt(fiber));
      }
      uiLeaseReleasePromise = runtime.runPromise(notifyUiActive("fullpage", false)).catch(() => {});
    }
  };

  const setFullPageSessionActive = (owner: symbol, active: boolean) => {
    if (disposed && active) return;
    if (active) activeFullPageOwners.add(owner);
    else activeFullPageOwners.delete(owner);
    reconcileFullPageActive();
  };

  const closeAllSessions = () => {
    activeGlobalHidOwners.clear();
    reconcileGlobalHidActive();
    activeSessionOwners.clear();
    reconcileSessionActive();
    activeRailOwners.clear();
    reconcileRailActive();
    activeFullPageOwners.clear();
    reconcileFullPageActive();
  };

  return {
    telemetryRef,
    hidRef,
    uiRef,
    getTelemetry: () => SubscriptionRef.getUnsafe(telemetryRef),
    getHid: () => SubscriptionRef.getUnsafe(hidRef),
    getUi: () => SubscriptionRef.getUnsafe(uiRef),
    subscribeTelemetry(listener) {
      telemetryListeners.add(listener);
      return () => {
        telemetryListeners.delete(listener);
      };
    },
    subscribeHid(listener) {
      hidListeners.add(listener);
      return () => {
        hidListeners.delete(listener);
      };
    },
    subscribeUi(listener) {
      uiListeners.add(listener);
      return () => {
        uiListeners.delete(listener);
      };
    },
    receiveSnapshot,
    receivePowerInfo,
    receiveHid,
    refreshNow,
    refreshTopology,
    refreshPowerInfo,
    setQamActive,
    setSessionActive,
    setRailSessionActive,
    setFullPageSessionActive,
    setGlobalHidActive,
    closeAllSessions,
    selectPart(part) {
      updateUi((prev) => ({ ...prev, focus: part, focusLayer: "STAGE_NAV" }));
    },
    moveFocus(dir, activeNodes, bounds) {
      const prev = SubscriptionRef.getUnsafe(uiRef);
      const nextPart = moveStageFocus(prev.focus, dir, activeNodes, bounds);
      updateUi((p) => ({ ...p, focus: nextPart }));
      return nextPart;
    },
    enterDetail() {
      updateUi((prev) => ({ ...prev, focusLayer: "DETAIL_FOCUS" }));
    },
    exitDetail() {
      updateUi((prev) => ({ ...prev, focusLayer: "STAGE_NAV" }));
    },
    toggleUnit() {
      updateUi((prev) => ({ ...prev, unit: prev.unit === "C" ? "F" : "C" }));
    },
    setPadHaptics,
    togglePadHaptics() {
      setPadHaptics(!SubscriptionRef.getUnsafe(uiRef).padHaptics);
    },
    setRightStickScroll,
    toggleRightStickScroll() {
      setRightStickScroll(!SubscriptionRef.getUnsafe(uiRef).rightStickScroll);
    },
    setSteamDeckStyle,
    reconcileActiveNodes(activeNodes) {
      updateUi((prev) => {
        const safe = reconcileFocus(prev.focus, activeNodes);
        if (safe === prev.focus) return prev;
        return { ...prev, focus: safe, focusLayer: "STAGE_NAV" };
      });
    },
    resetForTests() {
      activeGlobalHidOwners.clear();
      reconcileGlobalHidActive();
      activeSessionOwners.clear();
      reconcileSessionActive();
      activeRailOwners.clear();
      reconcileRailActive();
      activeFullPageOwners.clear();
      reconcileFullPageActive();
      hidWatchLastAck = null;
      retiredEpochs.clear();
      eventSequence = 0;
      lastSupply = null;
      runtime.runSync(SubscriptionRef.set(telemetryRef, INITIAL_TELEMETRY));
      runtime.runSync(SubscriptionRef.set(hidRef, INITIAL_HID_STATE));
      runtime.runSync(SubscriptionRef.set(uiRef, INITIAL_QAM_UI));
      notifyTelemetry();
      notifyUi();
    },
    async dispose() {
      disposed = true;
      stopPadHapticsReset();
      stopRightStickScrollReset();
      stopSteamDeckStyleReset();
      activeGlobalHidOwners.clear();
      reconcileGlobalHidActive();
      activeSessionOwners.clear();
      reconcileSessionActive();
      activeRailOwners.clear();
      reconcileRailActive();
      activeFullPageOwners.clear();
      reconcileFullPageActive();
      try {
        await Promise.all([hidWatchDrainPromise, uiLeaseReleasePromise]);
      } finally {
        await runtime.dispose();
      }
    },
  };
}

const noopUnsubscribe = () => {};

export function useTelemetry(app: PowerApp, enabled = true): TelemetryState {
  const subscribe = useCallback(
    (listener: () => void) => (enabled ? app.subscribeTelemetry(listener) : noopUnsubscribe),
    [app, enabled],
  );
  const getSnapshot = useCallback(() => app.getTelemetry(), [app]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useQamUi(app: PowerApp): QamUiState {
  return useSyncExternalStore(
    (listener) => app.subscribeUi(listener),
    () => app.getUi(),
  );
}

export function useQamSession(app: PowerApp, active: boolean): void {
  const ownerRef = useRef<symbol | null>(null);
  if (!ownerRef.current) ownerRef.current = Symbol("qam-session");
  useEffect(() => {
    const owner = ownerRef.current!;
    app.setSessionActive(owner, active);
    return () => {
      app.setSessionActive(owner, false);
    };
  }, [app, active]);
}

export function useGlobalHidSession(app: PowerApp, active: boolean): void {
  const ownerRef = useRef<symbol | null>(null);
  if (!ownerRef.current) ownerRef.current = Symbol("global-hid-session");
  useEffect(() => {
    const owner = ownerRef.current!;
    app.setGlobalHidActive(owner, active);
    return () => {
      app.setGlobalHidActive(owner, false);
    };
  }, [app, active]);
}

export function useRailPowerSession(app: PowerApp, active: boolean): void {
  const ownerRef = useRef<symbol | null>(null);
  if (!ownerRef.current) ownerRef.current = Symbol("rail-power-session");
  useEffect(() => {
    const owner = ownerRef.current!;
    app.setRailSessionActive(owner, active);
    return () => {
      app.setRailSessionActive(owner, false);
    };
  }, [app, active]);
}

export function useFullPageSession(app: PowerApp, active: boolean): void {
  const ownerRef = useRef<symbol | null>(null);
  if (!ownerRef.current) ownerRef.current = Symbol("fullpage-session");
  useEffect(() => {
    const owner = ownerRef.current!;
    app.setFullPageSessionActive(owner, active);
    return () => {
      app.setFullPageSessionActive(owner, false);
    };
  }, [app, active]);
}
