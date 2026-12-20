import { clearStorage, getStorageOperation } from "./backend";
import { receiveStorageChange } from "./storageChanges";
import { StorageOperationClient } from "./storageOperations";
import type { StorageClearResult } from "./types";

export const storageOperations = new StorageOperationClient({
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
  removeItem: (key) => localStorage.removeItem(key),
}, clearStorage, getStorageOperation, receiveStorageChange);

export function receiveStorageOperation(result: StorageClearResult) {
  try { storageOperations.accept(result); }
  catch (error) { console.warn("Power Timeline storage receipt needs reconciliation", String(error)); }
}

export function startStorageBridge() {
  let timer: ReturnType<typeof window.setInterval> | null = null;
  let stopped = false;

  const stopTimer = () => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };

  const reconcile = () => {
    void storageOperations.reconcile().finally(syncTimer);
  };

  const syncTimer = () => {
    if (stopped) {
      stopTimer();
      return;
    }
    if (storageOperations.hasPending()) {
      if (timer === null) {
        timer = window.setInterval(reconcile, 5000);
      }
    } else {
      stopTimer();
    }
  };

  const visible = () => { if (!document.hidden) reconcile(); };
  const unsubscribe = storageOperations.subscribe(syncTimer);
  reconcile();
  window.addEventListener("online", reconcile);
  document.addEventListener("visibilitychange", visible);
  return () => {
    stopped = true;
    unsubscribe();
    stopTimer();
    window.removeEventListener("online", reconcile);
    document.removeEventListener("visibilitychange", visible);
  };
}
