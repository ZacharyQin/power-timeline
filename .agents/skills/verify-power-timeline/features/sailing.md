# Sailing Mode

## Sub-features

Enable/disable, Steam upper limit and delta, lower-limit recharge, upper-limit hold, and restoration across disable, Steam overrides and process loss.

## How to get to it (user POV)

Enable Steam's charge limit. In the plugin's full page, open Power and battery, set Delta with Sailing Mode off, then enable it.

## Driving it with the browser fixture

- Run `pnpm test`. In `Sailing UI changes and restores only fixture hardware`, enable Sailing Mode and check the synthetic hardware limit changes from 80 to 70. Disable it and check 80 is restored. Review the native controller tests in `backend-rs/src/controller_native_tests.rs` for threshold, ownership and restore branches, including priority for a new Steam setting.
- For a threshold or ownership change, exercise the relevant native cases as well as the page journey; attach the visible mode response and before/after fixture limit. For a guard failure, use the existing isolated native tests and [model](../../../../docs/verification/README.md).

## Gotchas

Proving actual charging at the lower/upper boundary, unplug/replug, sleep/wake and reboot needs authorized device tests. Record Steam's starting settings and resulting charging state; preserve external changes and restore settings this run owns. Do not treat a fixture limit as a physical charge-cycle result.
