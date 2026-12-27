// Only the Decky transport, router and event host are replaced.
import { useSyncExternalStore } from 'react';
export const host = globalThis.__PT_HOST ??= {
  routes: new Map(), listeners: new Map(), subscribers: new Set(), path: 'qam',
  calls: [], toasts: [], external: [], quickVisible: true, now: 0, errors: [],
};
export async function request(path, body?) {
  const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Fixture HTTP ${response.status}`);
  return result;
}
export const callable = (method) => async (...args) => {
  host.calls.push({ method, args });
  if (host.rpcOverrides && typeof host.rpcOverrides[method] === 'function') {
    return await host.rpcOverrides[method](...args);
  }
  return request('/rpc', { method, args });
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
