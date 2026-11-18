---
name: verify-power-sailing-guard
description: Verify Power Timeline independent sailing charge-limit guard when changing recovery journals, owner identity, lease or native charge priority.
---

# Verify the sailing recovery guard

Run from the repository root after `docs/verification/README.md` tool setup:

```sh
out=$(mktemp -d)
python3 docs/verification/check.py sailing --suite --out "$out/check"
```

One owner, one guarded write, one external override and one recovery: wait for guard readiness, persist the pending limit before writing it, recover owned or pending values on owner loss, preserve Steam overrides and nonmatching external values. A backend crash between write and ownership commit must not strand the plugin limit. The model treats each named journal step as completed and checks completed recovery, not disk failures, exact lease timing, AC hysteresis or SteamOS behavior.

Coverage at `f5281438c28d18b71254e7b2808131a76eb84a7e`: `backend-rs/src/sailing.rs` (`start_guard`, `apply`, `write_limit`, `run_guard`, `restore_owned`). Compare with `independent_sailing_guard_restores_dead_owner_and_stale_guard_cannot_write` and `charge_recovery_handles_pending_and_native_external_or_original_owners` in the isolated native suite described by `TESTING.md`. For new crash windows, replay with owned fixture state; check that the recovery lock, session and actual sysfs value support the modeled transition.

Read each result with `/statechart`. Use `/maintain-formal-verification-skill` after relevant changes; advance the coverage hash only after updating correspondence and rerunning the relevant checks.
