---
name: verify-power-fan-worker
description: Verify the independent Power Timeline fan worker when changing takeover, external owner detection or EC and OS service restoration.
---

# Verify the fan worker

Run from the repository root after `docs/verification/README.md` tool setup:

```sh
out=$(mktemp -d)
python3 docs/verification/check.py fan --suite --out "$out/check"
bash docs/verification/fan/replay.sh
```

One session, one competing writer, original EC or OS owner: persist recovery state before requesting maximum, respect a detected replacement owner, and reset EC to automatic before restarting the original service. The native regression injects 3500 and 7300 RPM after the initial inspection. It must reject takeover and leave either target unchanged after reloading the recovery record. `SkipTakeoverRecheck` breaks the guard; `AllowTakeoverRace` retains the external-write window between the final sysfs read and write. Check SteamOS actor availability and arbitration separately before claiming that the full race is gone.

Coverage at `aa27c896236cb602e2af227922902cb444bcb04b`: `backend-rs/src/fan.rs` (`FanSession::activate`, `check`, `restore`, `run_worker`), `backend-rs/src/fan_bus.rs` (service and sleep interface). Compare with `independent_fan_worker_restores_after_owner_death_without_namespace_exit`. Timing, D-Bus failures and actual hardware are checked outside the model.

Use `/statechart` to read every result, then replay unexpected orderings. To change this contract, use `/maintain-formal-verification-skill`; move the coverage hash after confirming correspondence and rerunning both layers.
