import { Effect, Layer } from "effect";
import { getHardwareTopology, getPowerInfo, getSnapshot, setHidWatch } from "./backend";
import { createPowerApp, PowerRpc } from "./effectRuntime";

function wrapRpc<T>(fn: () => Promise<T>): Effect.Effect<T, Error> {
  return Effect.tryPromise({
    try: fn,
    catch: (err) => (err instanceof Error ? err : new Error(String(err))),
  });
}

export const LivePowerRpcLayer = Layer.succeed(PowerRpc, {
  getSnapshot: () => wrapRpc(() => getSnapshot()),
  getPowerInfo: (refreshContract) => wrapRpc(() => getPowerInfo(refreshContract)),
  getHardwareTopology: (refresh) => wrapRpc(() => getHardwareTopology(refresh)),
  setHidWatch: (enabled) => wrapRpc(() => setHidWatch(enabled)),
});

export const powerApp = createPowerApp(LivePowerRpcLayer);
