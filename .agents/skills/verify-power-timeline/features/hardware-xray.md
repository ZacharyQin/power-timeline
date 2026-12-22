# Hardware X-Ray

Hardware X-Ray renders the interactive Steam Deck thermal cutaway, 4 probe views (`overview`, `apu`, `usbc`, `fan`), live sensor gauges, energy flow diagrams, and the 4-channel temperature history chart.

## Sub-features

- `xray-probes` switches between `overview`, `apu`, `usbc`, and `fan` via `button[data-probe=...]`.
- `xray-2d-top` navigates cleanly between the left cutaway/probes column and the right gauges/fan column inside `.pt-hw-top`.
- `xray-temp-plot` focuses `.pt-temperature-plot` with a rounded mint inset ring (`noFocusRing`) and scrubs timestamps with `DIR_LEFT` / `DIR_RIGHT`.
- `xray-energy-flow` shows accurate battery/external/deficit vein directions matching live power state.

## How to get to it (user POV)

- From any full-page view, select the second navigation item (`硬件透视` / `Hardware X-Ray`) in `.pt-page-nav`.

## Driving it with deck-dev

Preconditions:

- Full-page Power Timeline is open.

- **Open Hardware X-Ray.** Snapshot `.pt-page-nav` and click the second nav button (Hardware X-Ray). Wait for `.pt-temperature-plot` to be visible.
- **Cycle probes.** Click `button[data-probe="usbc"]`, `button[data-probe="fan"]`, and back to `button[data-probe="overview"]`. Verify each probe view renders cleanly without clipping.
- **Check plot focus ring.** Focus `.pt-temperature-plot` via `"$SDDEV" ui focus --surface steam --selector ".pt-temperature-plot"` and confirm `ui focus-state --surface steam` matches in `native` and `dom`.
- **Proof.** Capture `"$SDDEV" screenshot --layers composed --output "evidence/verify-$RUN_ID/hardware-xray.png"` and visually confirm rounded mint inset focus border with no sharp white overlay and valid energy-flow directions.

## Gotchas

- `button[data-probe="fan"]` opens `FanControl` and `QamFanCurve`; wait briefly for live RPM before inspecting fan state.
- New device cutaways must match verified teardown photos (APU, heatpipes, fan count/position, battery `Wh` polygon, M.2/Wi-Fi/RAM positions) per the 5-item gate in `AGENTS.md`; unverified devices must remain on `generic_handheld`.
