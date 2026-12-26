import { Context, Effect, Exit, Layer, ManagedRuntime, Scope } from "effect";
import { clearStorage, getStorageOperation } from "./backend";
import { receiveStorageChange } from "./storageChanges";
import { StorageOperationClient } from "./storageOperations";
import type { StorageClearResult } from "./types";

// Layer 1: Host boundary for Storage reconciliation lifecycle
export interface StorageBridgeHostService {
  readonly isDocumentVisible: () => boolean;
  readonly acquireReconcileInterval: (
    ms: number,
    onTick: () => Promise<void> | void,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly acquireOnlineListener: (
    onOnline: () => void,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly acquireVisibilityListener: (
    onVisible: () => void,
  ) => Effect.Effect<void, never, Scope.Scope>;
}

export class StorageBridgeHost extends Context.Service<
  StorageBridgeHost,
  StorageBridgeHostService
>()("StorageBridgeHost") {}

export const LiveStorageBridgeHostLayer = Layer.succeed(StorageBridgeHost, {
  isDocumentVisible: () => typeof document === "undefined" || !document.hidden,
  acquireReconcileInterval: (ms, onTick) =>
    Effect.acquireRelease(
      Effect.sync(() => window.setInterval(onTick, ms)),
      (handle) => Effect.sync(() => window.clearInterval(handle)),
    ).pipe(Effect.asVoid),
  acquireOnlineListener: (onOnline) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
          window.addEventListener("online", onOnline);
          return onOnline;
        }
        return null;
      }),
      (registered) =>
        Effect.sync(() => {
          if (
            registered &&
            typeof window !== "undefined" &&
            typeof window.removeEventListener === "function"
          ) {
            window.removeEventListener("online", registered);
          }
        }),
    ).pipe(Effect.asVoid),
  acquireVisibilityListener: (onVisible) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
          document.addEventListener("visibilitychange", onVisible);
          return onVisible;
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

const storageBridgeRuntime = ManagedRuntime.make(LiveStorageBridgeHostLayer);

// Layer 2: StorageOperationClient preserving Storage.tla TerminalFence & durable receipt recovery
export const storageOperations = new StorageOperationClient(
  {
    getItem: (key) => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value),
    removeItem: (key) => localStorage.removeItem(key),
  },
  clearStorage,
  getStorageOperation,
  receiveStorageChange,
);

export function receiveStorageOperation(result: StorageClearResult): void {
  try {
    storageOperations.accept(result);
  } catch (error) {
    console.warn("Power Timeline storage receipt needs reconciliation", String(error));
  }
}

export function startStorageBridge(): () => void {
  let stopped = false;
  const bridgeScope = storageBridgeRuntime.runSync(Scope.make());
  let timerScope: Scope.Closeable | null = null;

  const closeTimerScope = () => {
    if (timerScope !== null) {
      const active = timerScope;
      timerScope = null;
      storageBridgeRuntime.runSync(Scope.close(active, Exit.void));
    }
  };

  const syncTimerScope = () => {
    if (stopped) {
      closeTimerScope();
      return;
    }
    if (storageOperations.hasPending()) {
      if (timerScope === null) {
        const nextScope = storageBridgeRuntime.runSync(Scope.make());
        timerScope = nextScope;
        storageBridgeRuntime.runSync(
          Effect.gen(function* () {
            const host = yield* StorageBridgeHost;
            yield* host.acquireReconcileInterval(5000, () => runReconcile());
          }).pipe(Scope.provide(nextScope)),
        );
      }
    } else {
      closeTimerScope();
    }
  };

  const reconcileEffect = Effect.tryPromise({
    try: () => storageOperations.reconcile(),
    catch: (err) => (err instanceof Error ? err : new Error(String(err))),
  }).pipe(
    Effect.ignore,
    Effect.ensuring(Effect.sync(syncTimerScope)),
  );

  const runReconcile = (): Promise<void> => storageBridgeRuntime.runPromise(reconcileEffect);

  storageBridgeRuntime.runSync(
    Effect.gen(function* () {
      const host = yield* StorageBridgeHost;
      const unsubscribe = storageOperations.subscribe(syncTimerScope);
      yield* Scope.addFinalizer(
        bridgeScope,
        Effect.sync(() => {
          unsubscribe();
        }),
      );
      yield* host.acquireOnlineListener(() => {
        void runReconcile();
      });
      yield* host.acquireVisibilityListener(() => {
        if (host.isDocumentVisible()) {
          void runReconcile();
        }
      });
    }).pipe(Scope.provide(bridgeScope)),
  );

  void runReconcile();

  return () => {
    if (stopped) return;
    stopped = true;
    closeTimerScope();
    storageBridgeRuntime.runSync(Scope.close(bridgeScope, Exit.void));
  };
}
