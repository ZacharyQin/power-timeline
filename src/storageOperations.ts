import type { StorageCategory, StorageClearResult } from "./types";

export const pendingStorageKey = "power-timeline.storage-pending";
type Pending = { operation_id: string; category: StorageCategory | "all" };
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export interface StorageOperationState {
  pending: Pending | null;
  result: StorageClearResult | null;
  error: string | null;
  unknown: boolean;
}

export class StorageOperationClient {
  private state: StorageOperationState = { pending: null, result: null, error: null, unknown: false };
  private listeners = new Set<() => void>();
  private reading = false;
  private applied = new Set<string>();
  private hasTracked = false;
  private store: Store;
  private submit: (category: StorageCategory | "all", confirmed: boolean, id: string) => Promise<StorageClearResult>;
  private status: (id: string) => Promise<StorageClearResult | null>;
  private apply: (result: StorageClearResult) => string | null;
  private id: () => string;
  constructor(store: Store,
    submit: (category: StorageCategory | "all", confirmed: boolean, id: string) => Promise<StorageClearResult>,
    status: (id: string) => Promise<StorageClearResult | null>,
    apply: (result: StorageClearResult) => string | null,
    id: () => string = () => globalThis.crypto.randomUUID()) {
    this.store = store; this.submit = submit; this.status = status; this.apply = apply; this.id = id;
  }

  snapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  hasPending = () => {
    try {
      return this.pending() !== null;
    } catch {
      return this.state.pending !== null;
    }
  };
  private publish(change: Partial<StorageOperationState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }
  private pending(): Pending | null {
    const saved = this.store.getItem(pendingStorageKey);
    if (saved === null) return null;
    if (saved.length > 512) throw new Error("Invalid pending storage operation");
    const value = JSON.parse(saved) as Pending;
    if (!/^[0-9a-f-]{36}$/i.test(value.operation_id) || !["history", "health", "icons", "backups", "settings", "all"].includes(value.category)) throw new Error("Invalid pending storage operation");
    this.hasTracked = true;
    return value;
  }
  private ownsView(pending: Pending | null, id: string) {
    return pending ? pending.operation_id === id : !this.hasTracked || this.state.result?.operation_id === id;
  }
  accept = (result: StorageClearResult) => {
    const id = result.operation_id;
    const applied = this.applied.has(id);
    if (result.state === "pending") {
      // A pending reply may arrive after an event with a terminal receipt.
      const pending = this.pending();
      if (this.ownsView(pending, id) && !applied && !(this.state.result?.operation_id === id && this.state.result.state !== "pending")) {
        this.publish({ pending, result, unknown: false, error: null });
      }
      return;
    }
    // Apply globally even if another operation owns this client's result view.
    const error = applied ? null : this.apply(result);
    if (!error && !applied) {
      this.applied.add(id);
      while (this.applied.size > 64) this.applied.delete(this.applied.values().next().value!);
    }
    let pending = this.pending();
    const show = this.ownsView(pending, id);
    if (!error && pending?.operation_id === id) {
      this.store.removeItem(pendingStorageKey);
      pending = null;
    } else if (applied) return;
    if (show) this.publish({ pending, result, unknown: false, error });
  };
  async run(category: StorageCategory | "all") {
    if (this.pending()) throw new Error("A previous storage operation still needs reconciliation");
    const pending = { operation_id: this.id(), category };
    // Persist before submitting; a failed local write must never start deletion.
    this.store.setItem(pendingStorageKey, JSON.stringify(pending));
    this.hasTracked = true;
    this.publish({ pending, result: null, error: null, unknown: false });
    try {
      const result = await this.submit(category, true, pending.operation_id);
      this.accept(result);
      return result;
    } catch (error) {
      const current = this.pending();
      if (!current && this.state.result?.operation_id === pending.operation_id && this.applied.has(pending.operation_id)) return this.state.result;
      if (current?.operation_id === pending.operation_id) this.publish({ error: String(error) });
      throw error; // Keep the same ID; reconnection only queries it, never resubmits.
    }
  }
  async reconcile() {
    if (this.reading) return;
    this.reading = true;
    let pending: Pending | null = null;
    try {
      pending = this.pending();
      this.publish({ pending });
      if (!pending) return;
      const result = await this.status(pending.operation_id);
      if (this.pending()?.operation_id !== pending.operation_id) return;
      if (result === null) this.publish({ unknown: true, error: null });
      else this.accept(result);
    } catch (error) {
      if (!pending || this.state.pending?.operation_id === pending.operation_id) this.publish({ error: String(error) });
    } finally {
      this.reading = false;
    }
  }
  abandon(operationId: string) {
    if (this.pending()?.operation_id !== operationId) return;
    this.store.removeItem(pendingStorageKey);
    this.publish({ pending: null, result: null, error: null, unknown: false });
  }
}
