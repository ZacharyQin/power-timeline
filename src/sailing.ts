import { addEventListener, removeEventListener } from "@decky/api";
import { useSyncExternalStore } from "react";
import { getSailingStatus, setSailingMode, updateNativeChargeSettings } from "./backend";
import type { SailingStatus } from "./types";

const POLL_INTERVAL_MS = 2000;
const NATIVE_KEEPALIVE_MS = 8000;

const listeners = new Set<() => void>();
let view: { status: SailingStatus | null; error: string | null; busy: boolean } = { status: null, error: null, busy: false };
let nativeRequest: Promise<SailingStatus> | null = null;
let lastSyncedNative: { enabled: boolean; limit: number; at: number } | null = null;
let stopBridge: (() => void) | null = null;
let onStateOrUiChange: (() => void) | null = null;
let onUiActivated: (() => void) | null = null;
let generation = 0;

function isDocumentVisible() {
  return typeof document === "undefined" || !document.hidden;
}

function publish(next: typeof view) {
  view = next;
  listeners.forEach(listener => listener());
}

function receive(status: SailingStatus) {
  if (view.status && status.updated_at < view.status.updated_at) return;
  publish({ ...view, status, error: null });
  onStateOrUiChange?.();
}

function nativeSettings() {
  const host = globalThis as { settingsStore?: { GetClientSetting?: (key: string) => unknown } };
  const store = host.settingsStore;
  if (!store?.GetClientSetting) throw new Error("Steam charge settings are unavailable");
  const enabled = store.GetClientSetting("steamos_charge_limit_enabled");
  const limit = store.GetClientSetting("steamos_charge_limit");
  if (!Array.isArray(enabled) || typeof enabled[0] !== "boolean" || !Array.isArray(limit) || typeof limit[0] !== "number") {
    throw new Error("Steam charge settings are not ready");
  }
  return { enabled: enabled[0], limit: limit[0] };
}

function syncNative(): Promise<SailingStatus> {
  if (nativeRequest) return nativeRequest;
  const own = generation;
  const request = Promise.resolve().then(() => {
    const native = nativeSettings();
    return updateNativeChargeSettings(native.enabled, native.limit).then(status => ({ native, status }));
  }).then(({ native, status }) => {
    if (own === generation) {
      lastSyncedNative = { enabled: native.enabled, limit: native.limit, at: Date.now() };
      receive(status);
    }
    return status;
  }).finally(() => {
    if (nativeRequest === request) nativeRequest = null;
  });
  nativeRequest = request;
  return request;
}

export function startSailingBridge() {
  stopBridge?.();
  const own = ++generation;
  lastSyncedNative = null;
  const MAX_BOOT_NATIVE_RETRIES = 15;
  let stopped = false;
  let initialSyncDone = false;
  let bootNativeFailures = 0;
  let timer: ReturnType<typeof window.setInterval> | null = null;

  const hasActiveUi = () => listeners.size > 0 && isDocumentVisible();
  const shouldPoll = () => !stopped && (!initialSyncDone || view.status?.enabled === true || hasActiveUi());

  const stopTimer = () => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };

  const reconcileTimer = () => {
    if (shouldPoll()) {
      if (timer === null) {
        timer = window.setInterval(() => tick(false), POLL_INTERVAL_MS);
      }
    } else {
      stopTimer();
    }
  };

  const tick = async (force = false) => {
    if (stopped || view.busy || nativeRequest) {
      reconcileTimer();
      return;
    }
    try {
      const native = nativeSettings();
      const now = Date.now();
      const changed = !lastSyncedNative
        || lastSyncedNative.enabled !== native.enabled
        || lastSyncedNative.limit !== native.limit;
      const leaseDue = !lastSyncedNative || (now - lastSyncedNative.at) >= NATIVE_KEEPALIVE_MS;
      if (force || !initialSyncDone || changed || leaseDue) {
        await syncNative();
        if (!stopped && own === generation) {
          initialSyncDone = true;
        }
      }
    } catch (error) {
      if (stopped || own !== generation) return;
      bootNativeFailures += 1;
      const msg = error instanceof Error ? error.message : String(error);
      const settingsUnready = msg.startsWith("Steam charge settings are ");
      publish({ ...view, error: msg });
      if (!view.status) {
        try {
          const status = await getSailingStatus();
          if (!stopped && own === generation) {
            publish({ ...view, status });
            if (!settingsUnready || bootNativeFailures >= MAX_BOOT_NATIVE_RETRIES) {
              initialSyncDone = true;
            }
          }
        } catch (backendError) {
          if (!stopped && own === generation) {
            publish({ ...view, error: backendError instanceof Error ? backendError.message : String(backendError) });
            // Backend itself reports Sailing hardware unavailable; no orphan recovery applies.
            initialSyncDone = true;
          }
        }
      } else if (!settingsUnready || bootNativeFailures >= MAX_BOOT_NATIVE_RETRIES) {
        initialSyncDone = true;
      }
    } finally {
      reconcileTimer();
    }
  };

  const subscription = addEventListener<[status: SailingStatus]>("sailing_changed", status => {
    if (!stopped && own === generation) receive(status);
  });

  const handleStateOrUiChange = () => {
    if (!stopped && own === generation) reconcileTimer();
  };
  const handleUiActivated = () => {
    if (stopped || own !== generation) return;
    if (isDocumentVisible()) {
      void tick(true);
    } else {
      reconcileTimer();
    }
  };
  onStateOrUiChange = handleStateOrUiChange;
  onUiActivated = handleUiActivated;

  const onVisibilityChange = () => {
    if (stopped || own !== generation) return;
    if (isDocumentVisible() && listeners.size > 0) {
      void tick(true);
    } else {
      reconcileTimer();
    }
  };
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  void tick(true);

  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopTimer();
    removeEventListener("sailing_changed", subscription);
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    if (onStateOrUiChange === handleStateOrUiChange) onStateOrUiChange = null;
    if (onUiActivated === handleUiActivated) onUiActivated = null;
    if (own === generation) generation++;
    if (stopBridge === stop) stopBridge = null;
  };
  stopBridge = stop;
  return stop;
}

export async function changeSailing(enabled: boolean, delta: number) {
  if (view.busy) return;
  const own = generation;
  publish({ ...view, busy: true, error: null });
  try {
    if (enabled) {
      if (nativeRequest) await nativeRequest;
      await syncNative();
    }
    const status = await setSailingMode(enabled, delta);
    if (own === generation) receive(status);
  } catch (error) {
    if (own === generation) publish({ ...view, error: error instanceof Error ? error.message : String(error) });
  } finally {
    // Busy belongs to the in-flight mutation, not to its bridge generation.
    // Keep exclusion until it settles even when a replacement bridge is active.
    publish({ ...view, busy: false });
  }
}

function subscribe(listener: () => void) {
  const wasEmpty = listeners.size === 0;
  listeners.add(listener);
  if (wasEmpty) onUiActivated?.();
  else onStateOrUiChange?.();
  return () => {
    listeners.delete(listener);
    onStateOrUiChange?.();
  };
}

export function useSailing() {
  return useSyncExternalStore(subscribe, () => view, () => view);
}
