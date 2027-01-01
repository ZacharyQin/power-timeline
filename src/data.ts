import { Context, Effect, Exit, Layer, ManagedRuntime, Scope, SubscriptionRef } from "effect";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getSnapshot } from "./backend";
import { powerApp } from "./liveRuntime";
import type { Snapshot } from "./types";

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

// Layer 1: Host & RPC Context.Service boundary
export interface DataHostService {
  readonly fetchSnapshot: () => Effect.Effect<Snapshot, Error>;
  readonly isDocumentVisible: () => boolean;
  readonly acquireInterval: (
    ms: number,
    onTick: () => Promise<void> | void,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly acquireVisibility: (
    onChange: () => void,
  ) => Effect.Effect<void, never, Scope.Scope>;
}

export class DataHost extends Context.Service<DataHost, DataHostService>()("DataHost") {}

export const LiveDataHostLayer = Layer.succeed(DataHost, {
  fetchSnapshot: () =>
    Effect.tryPromise({
      try: () => getSnapshot(),
      catch: toError,
    }),
  isDocumentVisible: () => typeof document === "undefined" || !document.hidden,
  acquireInterval: (ms, onTick) =>
    Effect.acquireRelease(
      Effect.sync(() => window.setInterval(onTick, ms)),
      (handle) => Effect.sync(() => window.clearInterval(handle)),
    ).pipe(Effect.asVoid),
  acquireVisibility: (onChange) =>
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

// Layer 2: Effect ManagedRuntime, SubscriptionRefs & Scoped LRU Query Cache
const dataRuntime = ManagedRuntime.make(LiveDataHostLayer);
export const snapshotRef = dataRuntime.runSync(SubscriptionRef.make<Snapshot | null>(null));
export const queryVersionRef = dataRuntime.runSync(SubscriptionRef.make<number>(0));
const visibilityRef = dataRuntime.runSync(
  SubscriptionRef.make<boolean>(typeof document === "undefined" || !document.hidden),
);

let eventSequence = 0;
const snapshotListeners = new Set<() => void>();
const queryListeners = new Set<() => void>();
const visibilityListeners = new Set<() => void>();
let visibilityScope: Scope.Closeable | null = null;

const retiredEpochs = new Set<string>();
const QUERY_CACHE_LIMIT = 24;
const GAME_ICON_CACHE_LIMIT = 256;
const GAME_ICON_KEY_PREFIX = "game-icon:";
const queryCache = new Map<string, unknown>();
const gameIconCache = new Map<string, unknown>();
const inFlightQueries = new Map<string, Promise<unknown>>();

function cacheBucketFor(key: string) {
  return key.startsWith(GAME_ICON_KEY_PREFIX)
    ? { bucket: gameIconCache, limit: GAME_ICON_CACHE_LIMIT }
    : { bucket: queryCache, limit: QUERY_CACHE_LIMIT };
}

export function readQueryCache<T>(key: string): T | undefined {
  const { bucket } = cacheBucketFor(key);
  if (!bucket.has(key)) return undefined;
  const value = bucket.get(key) as T;
  bucket.delete(key);
  bucket.set(key, value);
  return value;
}

export function writeQueryCache<T>(key: string, value: T): void {
  const { bucket, limit } = cacheBucketFor(key);
  bucket.delete(key);
  bucket.set(key, value);
  while (bucket.size > limit) {
    const oldest = bucket.keys().next().value;
    if (oldest === undefined) break;
    bucket.delete(oldest);
  }
}

export const getQueryVersion = (): number => SubscriptionRef.getUnsafe(queryVersionRef);

function runDeduplicatedLoad<T>(
  key: string,
  version: number,
  load: () => Promise<T>,
  writeOnComplete: boolean,
): Promise<T> {
  const identity = `${version}:${key}`;
  let pending = inFlightQueries.get(identity) as Promise<T> | undefined;
  if (!pending) {
    const effectTask = Effect.tryPromise({
      try: () => load(),
      catch: toError,
    }).pipe(
      Effect.tap((data) =>
        Effect.sync(() => {
          if (writeOnComplete && version === getQueryVersion()) {
            writeQueryCache(key, data);
          }
        }),
      ),
    );
    const started = dataRuntime.runPromise(effectTask).finally(() => {
      if (inFlightQueries.get(identity) === started) {
        inFlightQueries.delete(identity);
      }
    });
    inFlightQueries.set(identity, started);
    pending = started;
  }
  return pending;
}

export function primeQuery<T>(key: string, load: () => Promise<T>): Promise<T> {
  const cached = readQueryCache<T>(key);
  if (cached !== undefined) return Promise.resolve(cached);
  return runDeduplicatedLoad(key, getQueryVersion(), load, true);
}

export function invalidateQueries(): void {
  queryCache.clear();
  gameIconCache.clear();
  inFlightQueries.clear();
  const nextVersion = getQueryVersion() + 1;
  dataRuntime.runSync(SubscriptionRef.set(queryVersionRef, nextVersion));
  queryListeners.forEach((listener) => listener());
}

const subscribeQueries = (listener: () => void) => {
  queryListeners.add(listener);
  return () => {
    queryListeners.delete(listener);
  };
};

export function useQueryVersion(): number {
  return useSyncExternalStore(subscribeQueries, getQueryVersion, getQueryVersion);
}

export function receiveSnapshot(next: Snapshot): void {
  const current = SubscriptionRef.getUnsafe(snapshotRef);
  if (retiredEpochs.has(next.epoch)) return;
  if (current?.epoch === next.epoch && current.revision > next.revision) return;
  if (current && current.epoch !== next.epoch) retiredEpochs.add(current.epoch);
  dataRuntime.runSync(SubscriptionRef.set(snapshotRef, next));
  writeQueryCache("snapshot", next);
  eventSequence += 1;
  powerApp.receiveSnapshot(next);
  snapshotListeners.forEach((listener) => listener());
}

function readHostDocumentVisible(): boolean {
  return dataRuntime.runSync(
    Effect.gen(function* () {
      const host = yield* DataHost;
      return host.isDocumentVisible();
    }),
  );
}

function syncVisibilityRef(): void {
  const next = readHostDocumentVisible();
  if (SubscriptionRef.getUnsafe(visibilityRef) !== next) {
    dataRuntime.runSync(SubscriptionRef.set(visibilityRef, next));
    visibilityListeners.forEach((listener) => listener());
  }
}

function subscribeDocumentVisible(listener: () => void): () => void {
  const wasEmpty = visibilityListeners.size === 0;
  visibilityListeners.add(listener);
  if (wasEmpty && !visibilityScope) {
    syncVisibilityRef();
    const scope = dataRuntime.runSync(Scope.make());
    visibilityScope = scope;
    dataRuntime.runSync(
      Effect.gen(function* () {
        const host = yield* DataHost;
        yield* host.acquireVisibility(syncVisibilityRef);
      }).pipe(Scope.provide(scope)),
    );
  }
  return () => {
    visibilityListeners.delete(listener);
    if (visibilityListeners.size === 0 && visibilityScope) {
      const scope = visibilityScope;
      visibilityScope = null;
      dataRuntime.runSync(Scope.close(scope, Exit.void));
    }
  };
}

const getDocumentVisibleSnapshot = (): boolean => {
  if (visibilityListeners.size === 0) {
    const live = readHostDocumentVisible();
    if (SubscriptionRef.getUnsafe(visibilityRef) !== live) {
      dataRuntime.runSync(SubscriptionRef.set(visibilityRef, live));
    }
  }
  return SubscriptionRef.getUnsafe(visibilityRef);
};

// Layer 4: Thin React hooks over Effect state & Scoped resources
export function useDocumentVisible(): boolean {
  return useSyncExternalStore(
    subscribeDocumentVisible,
    getDocumentVisibleSnapshot,
    getDocumentVisibleSnapshot,
  );
}

export function useSnapshot(enabled: boolean) {
  const current = useSyncExternalStore(
    (listener) => {
      if (!enabled) return () => {};
      snapshotListeners.add(listener);
      return () => {
        snapshotListeners.delete(listener);
      };
    },
    () => SubscriptionRef.getUnsafe(snapshotRef),
  );
  const query = useQuery(
    "snapshot",
    () =>
      dataRuntime.runPromise(
        Effect.gen(function* () {
          const host = yield* DataHost;
          const before = eventSequence;
          const next = yield* host.fetchSnapshot();
          const latest = SubscriptionRef.getUnsafe(snapshotRef);
          if (before === eventSequence || latest?.epoch === next.epoch) {
            receiveSnapshot(next);
          }
          return next;
        }),
      ),
    enabled,
    5000,
  );
  return {
    snapshot: current,
    error: query.error,
    loading: query.loading,
    refresh: query.refresh,
  };
}

export function useQuery<T>(
  key: string,
  load: () => Promise<T>,
  enabled = true,
  interval = 5000,
  keepPrevious = false,
) {
  const version = useQueryVersion();
  const identity = `${version}:${key}`;
  const loader = useRef(load);
  loader.current = load;
  const cached = readQueryCache<T>(key);
  const [result, setResult] = useState<{
    key: string;
    data: T | null;
    error: string | null;
    loading: boolean;
  }>({
    key: identity,
    data: cached ?? null,
    error: null,
    loading: cached === undefined,
  });
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let running = false;
    const queryScope = dataRuntime.runSync(Scope.make());

    setResult((previous) => {
      if (previous.key === identity) return previous;
      const retained =
        keepPrevious && previous.key.startsWith(`${version}:`) ? previous.data : null;
      const nextData = cached ?? retained;
      return { key: identity, data: nextData, error: null, loading: nextData === null };
    });

    const refresh = async () => {
      if (running || cancelled) return;
      running = true;
      try {
        const data = await runDeduplicatedLoad(
          key,
          version,
          () => loader.current(),
          false,
        );
        if (!cancelled && version === getQueryVersion()) {
          writeQueryCache(key, data);
          setResult({ key: identity, data, error: null, loading: false });
        }
      } catch (error) {
        if (!cancelled && version === getQueryVersion()) {
          setResult((previous) => ({
            key: identity,
            data: previous.key === identity ? previous.data : null,
            error: error instanceof Error ? error.message : String(error),
            loading: false,
          }));
        }
      } finally {
        running = false;
      }
    };

    const hasFreshOneShotCache =
      interval <= 0 && retry === 0 && readQueryCache<T>(key) !== undefined;
    if (!hasFreshOneShotCache) {
      void refresh();
    }

    if (interval > 0) {
      dataRuntime.runSync(
        Effect.gen(function* () {
          const host = yield* DataHost;
          yield* host.acquireInterval(interval, () => {
            if (host.isDocumentVisible()) {
              return refresh();
            }
            return undefined;
          });
          yield* host.acquireVisibility(() => {
            if (host.isDocumentVisible()) {
              void refresh();
            }
          });
        }).pipe(Scope.provide(queryScope)),
      );
    }

    return () => {
      cancelled = true;
      dataRuntime.runSync(Scope.close(queryScope, Exit.void));
    };
  }, [identity, enabled, interval, retry]);

  const retained =
    keepPrevious && result.key.startsWith(`${version}:`) ? result.data : null;
  const fallbackData = cached ?? retained;
  const selected =
    result.key === identity
      ? result
      : { data: fallbackData, error: null, loading: fallbackData === null };

  const mutate = (next: T) => {
    writeQueryCache(key, next);
    setResult({ key: identity, data: next, error: null, loading: false });
  };

  return { ...selected, refresh: () => setRetry((value) => value + 1), mutate };
}
