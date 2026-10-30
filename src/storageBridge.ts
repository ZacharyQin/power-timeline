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
  const reconcile = () => { void storageOperations.reconcile(); };
  const visible = () => { if (!document.hidden) reconcile(); };
  reconcile();
  const timer = window.setInterval(reconcile, 5000);
  window.addEventListener("online", reconcile);
  document.addEventListener("visibilitychange", visible);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("online", reconcile);
    document.removeEventListener("visibilitychange", visible);
  };
}
