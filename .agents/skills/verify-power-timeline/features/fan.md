# Fan control

## Sub-features

Reading and availability, Automatic/Maximum activation, owned restoration, and precedence of a manual target set elsewhere.

## How to get to it (user POV)

Open Power Timeline in Decky Quick Access. Use the fan status and Automatic/Maximum tabs in the QAM control.

## Driving it with the browser fixture

- Run `pnpm test`. In `Fan tabs require activation and restore automatic mode`, focus Maximum without activating it; confirm the fixture target does not change. Activate it, observe 7300 RPM as fixture target, then choose Automatic and verify the target resets. Also cover unavailable fan rendering without invented values.
- For takeover or restore changes, run `bash docs/verification/fan/replay.sh` and the native controller contracts. A manual target written externally before the final check must be preserved, including one equal to the plugin's maximum. Retain the controller's exit and restoration evidence alongside the page result.

## Gotchas

The model still exposes a race between the final read and hardware write; the replay proves the narrower behavior above. Physical response and SteamOS controller arbitration require an authorized device check. Do not manipulate real fan controls in an unattended fixture run.

- For ownership attribution, toast granularity and cross-surface UI parity (`QamDetailSheet` + `TemperaturePage`), run `node --experimental-strip-types docs/verification/fan_ui/replay.mjs`, `python3 docs/verification/check.py fan_ui --suite`, and verify `Fan conflicts attribute download and external owners, stay quiet on passive open, lock tabs uniformly, toast on preemption, and auto-recover` in `tests/browser/suite.ts`.
