const saved = new Map<string, Promise<unknown>>();
const permanentFailures = new Set<string>();
let generation = 0;

const PERMANENT_ICON_ERROR = /curl:\s*\(22\).*\b4(?:03|04|10)\b|unsupported game icon source|not an image|does not match its image type|exceeds the size limit/i;

function isPermanentIconError(error: unknown): boolean {
  const text = error instanceof Error
    ? `${error.message}\n${error.stack ?? ""}`
    : error && typeof error === "object"
      ? `${(error as { message?: unknown }).message ?? ""}\n${(error as { stack?: unknown }).stack ?? ""}\n${String(error)}`
      : String(error ?? "");
  return PERMANENT_ICON_ERROR.test(text);
}

export function resetRememberedIcons() {
  generation += 1;
  saved.clear();
  permanentFailures.clear();
}

export async function rememberDisplayedIcon(appId: string, accountId: string, source: string, save: (app: string, account: string, source: string) => Promise<unknown>) {
  const started = generation;
  const hash = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  if (started !== generation) return;
  const digest = Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, "0")).join("");
  const key = `${accountId}:${appId}:${digest}`;
  if (permanentFailures.has(key)) return;
  const previous = saved.get(key);
  if (previous) return previous;
  const operation = save(appId, accountId, source);
  saved.set(key, operation);
  try {
    const result = await operation;
    if (
      result &&
      typeof result === "object" &&
      (result as { stored?: unknown }).stored === false &&
      started === generation &&
      isPermanentIconError((result as { reason?: unknown }).reason ?? "")
    ) {
      permanentFailures.add(key);
      while (permanentFailures.size > 256) permanentFailures.delete(permanentFailures.values().next().value!);
    }
    return result;
  } catch (error) {
    if (saved.get(key) === operation) saved.delete(key);
    if (started === generation && isPermanentIconError(error)) {
      permanentFailures.add(key);
      while (permanentFailures.size > 256) permanentFailures.delete(permanentFailures.values().next().value!);
    }
    throw error;
  } finally {
    while (saved.size > 128) saved.delete(saved.keys().next().value!);
  }
}
