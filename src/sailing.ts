import { addEventListener, removeEventListener } from "@decky/api";
import { Context, Effect, Exit, Layer, ManagedRuntime, Scope, SubscriptionRef } from "effect";
import { useSyncExternalStore } from "react";
import { getSailingStatus, setSailingMode, updateNativeChargeSettings } from "./backend";
import type { SailingStatus } from "./types";
import { registerBackendPollFlush } from "./useEditHoldSync";

const POLL_INTERVAL_MS = 2000;
const NATIVE_KEEPALIVE_MS = 8000;
const MAX_BOOT_NATIVE_RETRIES = 15;

export interface NativeChargeSettings {
  readonly enabled: boolean;
  readonly limit: number;
}

export interface SailingViewState {
  readonly status: SailingStatus | null;
  readonly error: string | null;
  readonly busy: boolean;
}

export const INITIAL_SAILING_VIEW: SailingViewState = {
  status: null,
  error: null,
  busy: false,
};

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

// Layer 3: Pure ViewModel predicates
export function readHostSteamChargeSettings(): NativeChargeSettings {
  const host = globalThis as {
    settingsStore?: { GetClientSetting?: (key: string) => unknown };
  };
  const store = host.settingsStore;
  if (!store?.GetClientSetting) {
    throw new Error("Steam charge settings are unavailable");
  }
  const enabled = store.GetClientSetting("steamos_charge_limit_enabled");
  const limit = store.GetClientSetting("steamos_charge_limit");
  if (
    !Array.isArray(enabled) ||
    typeof enabled[0] !== "boolean" ||
    !Array.isArray(limit) ||
    typeof limit[0] !== "number"
  ) {
    throw new Error("Steam charge settings are not ready");
  }
  return { enabled: enabled[0], limit: limit[0] };
}

export function shouldSyncNativeSettings(
  lastSynced: { enabled: boolean; limit: number; at: number } | null,
  current: NativeChargeSettings,
  now: number,
  force: boolean,
  initialSyncDone: boolean,
): boolean {
  if (force || !initialSyncDone || !lastSynced) return true;
  if (lastSynced.enabled !== current.enabled || lastSynced.limit !== current.limit) {
    return true;
  }
  return now - lastSynced.at >= NATIVE_KEEPALIVE_MS;
}

export function isSteamChargeSettingsUnready(errorMessage: string): boolean {
  return errorMessage.startsWith("Steam charge settings are ");
}

// Layer 1: Host & RPC Context.Service boundary
export interface SailingHostService {
  readonly readNativeSettings: () => Effect.Effect<NativeChargeSettings, Error>;
  readonly updateNativeChargeSettings: (
    enabled: boolean,
    limit: number,
  ) => Effect.Effect<SailingStatus, Error>;
  readonly getSailingStatus: () => Effect.Effect<SailingStatus, Error>;
  readonly setSailingMode: (
    enabled: boolean,
    delta: number,
  ) => Effect.Effect<SailingStatus, Error>;
  readonly isDocumentVisible: () => boolean;
  readonly now: () => number;
  readonly acquirePollInterval: (
    ms: number,
    onTick: () => Promise<void>,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly acquireSailingEvent: (
    onStatus: (status: SailingStatus) => void,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly acquireVisibilityListener: (
    onChange: () => void,
  ) => Effect.Effect<void, never, Scope.Scope>;
}

export class SailingHost extends Context.Service<SailingHost, SailingHostService>()(
  "SailingHost",
) {}

export const LiveSailingHostLayer = Layer.succeed(SailingHost, {
  readNativeSettings: () =>
    Effect.try({
      try: () => readHostSteamChargeSettings(),
      catch: toError,
    }),
  updateNativeChargeSettings: (enabled, limit) =>
    Effect.tryPromise({
      try: () => updateNativeChargeSettings(enabled, limit),
      catch: toError,
    }),
  getSailingStatus: () =>
    Effect.tryPromise({
      try: () => getSailingStatus(),
      catch: toError,
    }),
  setSailingMode: (enabled, delta) =>
    Effect.tryPromise({
      try: () => setSailingMode(enabled, delta),
      catch: toError,
    }),
  isDocumentVisible: () => typeof document === "undefined" || !document.hidden,
  now: () => Date.now(),
  acquirePollInterval: (ms, onTick) =>
    Effect.acquireRelease(
      Effect.sync(() => window.setInterval(onTick, ms)),
      (handle) => Effect.sync(() => window.clearInterval(handle)),
    ).pipe(Effect.asVoid),
  acquireSailingEvent: (onStatus) =>
    Effect.acquireRelease(
      Effect.sync(() => addEventListener<[status: SailingStatus]>("sailing_changed", onStatus)),
      (sub) => Effect.sync(() => removeEventListener("sailing_changed", sub)),
    ).pipe(Effect.asVoid),
  acquireVisibilityListener: (onChange) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
          document.addEventListener("visibilitychange", onChange);
          return onChange;
        }
        return null;
      }),
      (registered) =>
        Effect.sync(() => {
          if (
            registered &&
            typeof document !== "undefined" &&
            typeof document.removeEventListener === "function"
          ) {
            document.removeEventListener("visibilitychange", registered);
          }
        }),
    ).pipe(Effect.asVoid),
});

// Layer 2: Effect ManagedRuntime, SubscriptionRef & Scoped Bridge Orchestrator
const sailingRuntime = ManagedRuntime.make(LiveSailingHostLayer);
export const sailingViewRef = sailingRuntime.runSync(
  SubscriptionRef.make<SailingViewState>(INITIAL_SAILING_VIEW),
);

const listeners = new Set<() => void>();
let nativeRequest: Promise<SailingStatus> | null = null;
let lastSyncedNative: { enabled: boolean; limit: number; at: number } | null = null;
let stopBridge: (() => void) | null = null;
let onStateOrUiChange: (() => void) | null = null;
let onUiActivated: (() => void) | null = null;
let generation = 0;

const getViewSnapshot = (): SailingViewState => SubscriptionRef.getUnsafe(sailingViewRef);

function publish(next: SailingViewState): void {
  sailingRuntime.runSync(SubscriptionRef.set(sailingViewRef, next));
  listeners.forEach((listener) => listener());
}

function receive(status: SailingStatus): void {
  const current = getViewSnapshot();
  if (current.status && status.updated_at < current.status.updated_at) return;
  publish({ ...current, status: { ...status }, error: null });
  onStateOrUiChange?.();
}

function readHostVisible(): boolean {
  return sailingRuntime.runSync(
    Effect.gen(function* () {
      const host = yield* SailingHost;
      return host.isDocumentVisible();
    }),
  );
}

function syncNative(): Promise<SailingStatus> {
  if (nativeRequest) return nativeRequest;
  const own = generation;
  const effect = Effect.gen(function* () {
    const host = yield* SailingHost;
    const native = yield* host.readNativeSettings();
    const status = yield* host.updateNativeChargeSettings(native.enabled, native.limit);
    if (own === generation) {
      lastSyncedNative = { enabled: native.enabled, limit: native.limit, at: host.now() };
      receive(status);
    }
    return status;
  });
  const request = sailingRuntime.runPromise(effect).finally(() => {
    if (nativeRequest === request) nativeRequest = null;
  });
  nativeRequest = request;
  return request;
}

export function startSailingBridge(): () => void {
  stopBridge?.();
  const own = ++generation;
  lastSyncedNative = null;
  let stopped = false;
  let initialSyncDone = false;
  let bootNativeFailures = 0;

  const bridgeScope = sailingRuntime.runSync(Scope.make());
  let pollScope: Scope.Closeable | null = null;

  const hasActiveUi = () => listeners.size > 0 && readHostVisible();
  const shouldPoll = () =>
    !stopped &&
    (!initialSyncDone || getViewSnapshot().status?.enabled === true || hasActiveUi());

  const closePollScope = () => {
    if (pollScope !== null) {
      const active = pollScope;
      pollScope = null;
      sailingRuntime.runSync(Scope.close(active, Exit.void));
    }
  };

  const reconcilePollScope = () => {
    if (shouldPoll()) {
      if (pollScope === null) {
        const nextScope = sailingRuntime.runSync(Scope.make());
        pollScope = nextScope;
        sailingRuntime.runSync(
          Effect.gen(function* () {
            const host = yield* SailingHost;
            yield* host.acquirePollInterval(POLL_INTERVAL_MS, () => runTick(false));
          }).pipe(Scope.provide(nextScope)),
        );
      }
    } else {
      closePollScope();
    }
  };

  const tickEffect = (force: boolean) =>
    Effect.gen(function* () {
      if (stopped || getViewSnapshot().busy || nativeRequest) {
        return;
      }
      const host = yield* SailingHost;
      const nativeOutcome = yield* host.readNativeSettings().pipe(
        Effect.map((native) => ({ ok: true as const, native })),
        Effect.catch((err: Error) => Effect.succeed({ ok: false as const, err })),
      );
      if (nativeOutcome.ok) {
        const { native } = nativeOutcome;
        const now = host.now();
        if (shouldSyncNativeSettings(lastSyncedNative, native, now, force, initialSyncDone)) {
          yield* Effect.tryPromise({
            try: () => syncNative(),
            catch: toError,
          });
          if (!stopped && own === generation) {
            initialSyncDone = true;
          }
        }
        return;
      }

      if (stopped || own !== generation) return;
      bootNativeFailures += 1;
      const msg = nativeOutcome.err.message || String(nativeOutcome.err);
      const settingsUnready = isSteamChargeSettingsUnready(msg);
      publish({ ...getViewSnapshot(), error: msg });

      if (!getViewSnapshot().status) {
        const statusOutcome = yield* host.getSailingStatus().pipe(
          Effect.map((status) => ({ ok: true as const, status })),
          Effect.catch((err: Error) => Effect.succeed({ ok: false as const, err })),
        );
        if (statusOutcome.ok) {
          if (!stopped && own === generation) {
            publish({ ...getViewSnapshot(), status: statusOutcome.status });
            if (!settingsUnready || bootNativeFailures >= MAX_BOOT_NATIVE_RETRIES) {
              initialSyncDone = true;
            }
          }
        } else if (!stopped && own === generation) {
          const beMsg = statusOutcome.err.message || String(statusOutcome.err);
          publish({ ...getViewSnapshot(), error: beMsg });
          initialSyncDone = true;
        }
      } else if (!settingsUnready || bootNativeFailures >= MAX_BOOT_NATIVE_RETRIES) {
        initialSyncDone = true;
      }
    }).pipe(
      Effect.catch(() => Effect.void),
      Effect.ensuring(Effect.sync(reconcilePollScope)),
    );

  const runTick = (force = false): Promise<void> => sailingRuntime.runPromise(tickEffect(force));
  const unregisterPollFlush = registerBackendPollFlush(() => runTick(true), "sailing");

  const handleStateOrUiChange = () => {
    if (!stopped && own === generation) reconcilePollScope();
  };
  const handleUiActivated = () => {
    if (stopped || own !== generation) return;
    if (readHostVisible()) {
      void runTick(true);
    } else {
      reconcilePollScope();
    }
  };
  onStateOrUiChange = handleStateOrUiChange;
  onUiActivated = handleUiActivated;

  sailingRuntime.runSync(
    Effect.gen(function* () {
      const host = yield* SailingHost;
      yield* host.acquireSailingEvent((status) => {
        if (!stopped && own === generation) receive(status);
      });
      yield* host.acquireVisibilityListener(() => {
        if (stopped || own !== generation) return;
        if (host.isDocumentVisible() && listeners.size > 0) {
          void runTick(true);
        } else {
          reconcilePollScope();
        }
      });
    }).pipe(Scope.provide(bridgeScope)),
  );

  void runTick(true);

  const stop = () => {
    if (stopped) return;
    stopped = true;
    unregisterPollFlush();
    closePollScope();
    sailingRuntime.runSync(Scope.close(bridgeScope, Exit.void));
    if (onStateOrUiChange === handleStateOrUiChange) onStateOrUiChange = null;
    if (onUiActivated === handleUiActivated) onUiActivated = null;
    if (own === generation) generation++;
    if (stopBridge === stop) stopBridge = null;
  };
  stopBridge = stop;
  return stop;
}

export async function changeSailing(enabled: boolean, delta: number): Promise<boolean> {
  if (getViewSnapshot().busy) return false;
  const own = generation;
  publish({ ...getViewSnapshot(), busy: true, error: null });

  const mutationEffect = Effect.gen(function* () {
    const host = yield* SailingHost;
    if (enabled) {
      if (nativeRequest) {
        yield* Effect.tryPromise({
          try: () => nativeRequest!,
          catch: toError,
        });
      }
      yield* Effect.tryPromise({
        try: () => syncNative(),
        catch: toError,
      });
    }
    const status = yield* host.setSailingMode(enabled, delta);
    if (own === generation) {
      receive(status);
    }
    return true;
  }).pipe(
    Effect.catch((error: Error) =>
      Effect.sync(() => {
        if (own === generation) {
          publish({ ...getViewSnapshot(), error: error.message || String(error) });
        }
        return false;
      }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        // Busy belongs to the in-flight mutation, not to its bridge generation.
        publish({ ...getViewSnapshot(), busy: false });
      }),
    ),
  );

  return sailingRuntime.runPromise(mutationEffect);
}

// Layer 4: React hook adapter
function subscribe(listener: () => void): () => void {
  const wasEmpty = listeners.size === 0;
  listeners.add(listener);
  if (wasEmpty) onUiActivated?.();
  else onStateOrUiChange?.();
  return () => {
    listeners.delete(listener);
    onStateOrUiChange?.();
  };
}

export function useSailing(): SailingViewState {
  return useSyncExternalStore(subscribe, getViewSnapshot, getViewSnapshot);
}
