// Only the Decky transport, router and event host are replaced.
import { useSyncExternalStore } from 'react';
export const host = globalThis.__PT_HOST ??= {
  routes: new Map(), listeners: new Map(), subscribers: new Set(), path: 'qam',
  calls: [], callRecords: [], inFlightRpcs: 0, rpcSeq: 0, settingReads: [], editHoldDispatches: [],
  toasts: [], external: [], quickVisible: true, now: 0, errors: [],
};
function cloneRpcSnapshot<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value)) as T;
  }
}
export async function request(path, body?) {
  const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Fixture HTTP ${response.status}`);
  return result;
}
export const callable = (method) => async (...args) => {
  const seq = (host.rpcSeq = (host.rpcSeq ?? 0) + 1);
  const wireArgs = cloneRpcSnapshot(args);
  host.calls.push({ seq, method, args: wireArgs });
  host.inFlightRpcs = (host.inFlightRpcs ?? 0) + 1;
  try {
    const result =
      host.rpcOverrides && typeof host.rpcOverrides[method] === 'function'
        ? await host.rpcOverrides[method](...args)
        : await request('/rpc', { method, args });
    const wireResult = cloneRpcSnapshot(result);
    host.callRecords.push({ seq, method, args: wireArgs, result: wireResult, ok: true });
    return result;
  } catch (error) {
    host.callRecords.push({ seq, method, args: wireArgs, error: String(error), ok: false });
    throw error;
  } finally {
    host.inFlightRpcs = Math.max(0, (host.inFlightRpcs ?? 1) - 1);
  }
};
export const definePlugin = (factory) => factory;
export const routerHook = {
  addRoute: (path, component) => host.routes.set(path, component),
  removeRoute: (path) => host.routes.delete(path),
};
export function addEventListener(name, callback) {
  if (!host.listeners.has(name)) host.listeners.set(name, new Set());
  host.listeners.get(name).add(callback);
  return callback;
}
export function removeEventListener(name, callback) { host.listeners.get(name)?.delete(callback); }
export function publish(name, ...args) { host.listeners.get(name)?.forEach(callback => callback(...args)); }
export function navigate(path) { host.path = path; host.subscribers.forEach(callback => callback()); }
export function useQuickAccessVisible() { return useSyncExternalStore(callback => { host.subscribers.add(callback); return () => host.subscribers.delete(callback); }, () => host.quickVisible); }
export const toaster = { toast: (message) => host.toasts.push(message) };
