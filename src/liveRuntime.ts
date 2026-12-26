import { Effect, Layer } from "effect";
import { getHardwareTopology, getPowerInfo, getSnapshot, getTimeline, setHidWatch } from "./backend";
import { createPowerApp, PowerRpc } from "./effectRuntime";

function wrapRpc<T>(fn: () => Promise<T>): Effect.Effect<T, Error> {
  return Effect.tryPromise({
    try: () => fn(),
    catch: (err) => (err instanceof Error ? err : new Error(String(err))),
  });
}

export const LivePowerRpcLayer = Layer.succeed(PowerRpc, {
  getSnapshot: () => wrapRpc(() => getSnapshot()),
  getPowerInfo: (refreshContract) => wrapRpc(() => getPowerInfo(refreshContract)),
  getHardwareTopology: (refresh) => wrapRpc(() => getHardwareTopology(refresh)),
  setHidWatch: (enabled, haptics) => wrapRpc(() => setHidWatch(enabled, haptics)),
  getTimeline24h: () =>
    wrapRpc(() => {
      const end = Math.floor(Date.now() / 1000);
      return getTimeline(end - 86400, end, 120, 300, false);
    }),
});

export const powerApp = createPowerApp(LivePowerRpcLayer);
