const saved = new Map<string, Promise<unknown>>();
let generation = 0;
export function resetRememberedIcons() {
  generation += 1;
  saved.clear();
}

export async function rememberDisplayedIcon(appId: string, accountId: string, source: string, save: (app: string, account: string, source: string) => Promise<unknown>) {
  const started = generation;
  const hash = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  if (started !== generation) return;
  const digest = Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, "0")).join("");
  const key = `${accountId}:${appId}:${digest}`;
  const previous = saved.get(key);
  if (previous) return previous;
  const operation = save(appId, accountId, source);
  saved.set(key, operation);
  try {
    return await operation;
  } catch (error) {
    if (saved.get(key) === operation) saved.delete(key);
    throw error;
  } finally {
    while (saved.size > 128) saved.delete(saved.keys().next().value!);
  }
}
