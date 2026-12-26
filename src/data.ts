import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getSnapshot } from "./backend";
import { powerApp } from "./liveRuntime";
import type { Snapshot } from "./types";

let snapshot: Snapshot | null = null;
let eventSequence = 0;
const listeners = new Set<() => void>();
const retiredEpochs = new Set<string>();
const QUERY_CACHE_LIMIT = 24;
const GAME_ICON_CACHE_LIMIT = 256;
const GAME_ICON_KEY_PREFIX = "game-icon:";
const queryCache = new Map<string, unknown>();
const gameIconCache = new Map<string, unknown>();
const inFlightQueries = new Map<string, Promise<unknown>>();
let queryVersion = 0;
const queryListeners = new Set<() => void>();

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

export function primeQuery<T>(key: string, load: () => Promise<T>): Promise<T> {
  const cached = readQueryCache<T>(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const version = queryVersion;
  const identity = `${version}:${key}`;
  let pending = inFlightQueries.get(identity) as Promise<T> | undefined;
  if (!pending) {
    const started = load()
      .then((data) => {
        if (version === queryVersion) writeQueryCache(key, data);
        return data;
      })
      .finally(() => {
        if (inFlightQueries.get(identity) === started) inFlightQueries.delete(identity);
      });
    inFlightQueries.set(identity, started);
    pending = started;
  }
  return pending;
}

export function invalidateQueries() {
  queryCache.clear();
  gameIconCache.clear();
  inFlightQueries.clear();
  queryVersion += 1;
  queryListeners.forEach((listener) => listener());
}
const subscribeQueries = (listener: () => void) => { queryListeners.add(listener); return () => { queryListeners.delete(listener); }; };
export const getQueryVersion = () => queryVersion;
export function useQueryVersion() {
  return useSyncExternalStore(subscribeQueries, getQueryVersion, getQueryVersion);
}

export function receiveSnapshot(next: Snapshot) {
  if (retiredEpochs.has(next.epoch)) return;
  if (snapshot?.epoch === next.epoch && snapshot.revision > next.revision) return;
  if (snapshot && snapshot.epoch !== next.epoch) retiredEpochs.add(snapshot.epoch);
  snapshot = next;
  writeQueryCache("snapshot", next);
  eventSequence += 1;
  powerApp.receiveSnapshot(next);
  listeners.forEach((listener) => listener());
}

export function useDocumentVisible() {
  const [visible, setVisible] = useState(!document.hidden);
  useEffect(() => {
    const changed = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  return visible;
}

export function useSnapshot(enabled: boolean) {
  const current = useSyncExternalStore((listener) => {
    if (!enabled) return () => {};
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => snapshot);
  const query = useQuery("snapshot", async () => {
    const before = eventSequence;
    const next = await getSnapshot();
    if (before === eventSequence || snapshot?.epoch === next.epoch) receiveSnapshot(next);
    return next;
  }, enabled, 5000);
  return { snapshot: current, error: query.error, loading: query.loading, refresh: query.refresh };
}

export function useQuery<T>(key: string, load: () => Promise<T>, enabled = true, interval = 5000, keepPrevious = false) {
  const version = useQueryVersion();
  const identity = `${version}:${key}`;
  const loader = useRef(load);
  loader.current = load;
  const cached = readQueryCache<T>(key);
  const [result, setResult] = useState<{ key: string; data: T | null; error: string | null; loading: boolean }>({ key: identity, data: cached ?? null, error: null, loading: cached === undefined });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let running = false;
    setResult((previous) => {
      if (previous.key === identity) return previous;
      const retained = keepPrevious && previous.key.startsWith(`${version}:`) ? previous.data : null;
      const nextData = cached ?? retained;
      return { key: identity, data: nextData, error: null, loading: nextData === null };
    });
    const refresh = async () => {
      if (running || cancelled) return;
      running = true;
      try {
        let pending = inFlightQueries.get(identity) as Promise<T> | undefined;
        if (!pending) {
          const started = loader.current().finally(() => {
            if (inFlightQueries.get(identity) === started) inFlightQueries.delete(identity);
          });
          inFlightQueries.set(identity, started);
          pending = started;
        }
        const data = await pending;
        if (!cancelled && version === queryVersion) {
          writeQueryCache(key, data);
          setResult({ key: identity, data, error: null, loading: false });
        }
      } catch (error) {
        if (!cancelled && version === queryVersion) setResult((previous) => ({ key: identity, data: previous.key === identity ? previous.data : null, error: error instanceof Error ? error.message : String(error), loading: false }));
      } finally {
        running = false;
      }
    };
    const hasFreshOneShotCache = interval <= 0 && retry === 0 && readQueryCache<T>(key) !== undefined;
    if (!hasFreshOneShotCache) {
      void refresh();
    }
    const timer = interval > 0 ? window.setInterval(() => void refresh(), interval) : null;
    return () => { cancelled = true; if (timer !== null) window.clearInterval(timer); };
  }, [identity, enabled, interval, retry]);
  const retained = keepPrevious && result.key.startsWith(`${version}:`) ? result.data : null;
  const fallbackData = cached ?? retained;
  const selected = result.key === identity ? result : { data: fallbackData, error: null, loading: fallbackData === null };
  const mutate = (next: T) => {
    writeQueryCache(key, next);
    setResult({ key: identity, data: next, error: null, loading: false });
  };
  return { ...selected, refresh: () => setRetry((value) => value + 1), mutate };
}
