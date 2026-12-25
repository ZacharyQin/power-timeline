# QAM hardware stage

The Quick Access panel displays the live interactive Steam Deck hardware stage, inline battery charge limit rail, real-time power flow, trackpad haptics toggle, and single-flag language tray.

## Sub-features

- `qam-stage-live` renders live battery/power telemetry and keeps `hid_watch` alive while QAM is open.
- `qam-haptics-toggle` toggles trackpad step haptics from the bottom-right QAM icon and stays synced with Settings.
- `qam-lang-tray` opens the inline horizontal language tray from the bottom-left flag button and closes on `B` or `UP`.
- `qam-nav-jumps` navigates cleanly to Battery Timeline, Game History, Power & Battery, and Settings.

## How to get to it (user POV)

- Press the `...` Quick Access button on Steam Deck, open the Decky tab, and select `Power Timeline`.

## Driving it with deck-dev

Preconditions:

- `verify-doctor.sh` reports `Power Timeline` installed and backend running.
- QAM is closed (`page: "closed"`).

- **Open QAM.** Run `"$SDDEV" qam open --plugin "Power Timeline"` followed by `"$SDDEV" ui snapshot --surface qam --limit 30`. `page` becomes `decky-plugin` and the hardware stage, charge limit, nav pills (`data-qam-nav`), and haptics icon (`button[data-qam-haptics-toggle]`) are visible.
- **Toggle haptics.** Inspect `button[data-qam-haptics-toggle]`, click it with `"$SDDEV" ui click --surface qam --plugin "Power Timeline" --selector "button[data-qam-haptics-toggle]"`, and confirm `aria-pressed` flips without killing the backend `hid_watch` thread. Click once more to restore.
- **Open and dismiss language tray.** Click `"$SDDEV" ui click --surface qam --plugin "Power Timeline" --selector "button.pt-flag-trigger"`. Confirm `.pt-qam-lang-tray` appears; press `DIR_UP` or click the trigger again to close it cleanly.
- **Proof.** Capture `"$SDDEV" screenshot --layers composed --output "evidence/verify-$RUN_ID/qam-stage.png"` and verify no overlapping badges, no broken cable flow direction, and crisp focus highlight.

- On Steam Deck LCD (`Jupiter`), verify `front-hardware-lcd.webp` loads in `classic` (`webp_layers`) mode across QAM and Hardware views, the fan curve renders the pure quadratic processor curve (`55°C` threshold without APU power feed-forward), and plugged-in QAM displays live chip power / PD contract fallback when EC input current is unavailable.

## Gotchas

- Always pass `--plugin "Power Timeline"` on QAM write commands.
- Leaving QAM open blocks `deck-dev deploy`; close it via `qam close --plugin "Power Timeline"` before redeploying.
- USB-C charger inflow arrow verification requires an external charger plugged in; if unplugged, report external-power arrow check as skipped due to battery-only state.
- For any newly added handheld visual variant, verify all 5 mandatory evidence items from `AGENTS.md` (real shell silhouette, front/shoulder/rear-paddle controls, special hardware/ports/TF slot, real teardown component placement, and public official `Wh`/DMI specs) against the rendered SVG before marking visual verification passed; never approve a cross-generation borrowed shell.

- For fan ownership attribution, toast granularity and cross-surface UI parity (`QamDetailSheet` + `TemperaturePage`), run `node --experimental-strip-types docs/verification/fan_ui/replay.mjs`, `python3 docs/verification/check.py fan_ui --suite`, and verify the `Fan conflicts attribute download and external owners` scene in `tests/browser/suite.ts`.
