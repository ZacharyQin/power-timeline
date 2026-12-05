# History and sessions

## Sub-features

Battery timeline, hardware traces and gaps, component temperature history, game groups/sessions, session detail, power information, battery-health ranges, and query retry.

## How to get to it (user POV)

Open the timeline from the QAM chart. Switch timeline ranges or open a session from a timeline event. Open game history to sort or change metrics and enter a group, then select a session. Open Power and battery for battery health and system readings.

## Driving it with the browser fixture

- Open wide and narrow timeline views, change the range, and toggle hardware traces. Check the selected interval reaches Rust, charts remain finite, the summary aligns with the chart, and there is no horizontal overflow.
- Open **Component temperatures** from its own left menu item. Compare four simultaneous chip, battery, Wi-Fi and SSD charts, and check the shared last-hour window, 1/3/7-day alternatives and timestamp cursor. At 1280×800 all four traces fit without scrolling; at 3840×2160 the graphs stay bounded. At narrow widths the tracks stack. Check the same timestamp on every graph with pointer and left/right input. Missing readings and real gaps stay blank, and saved readings survive an isolated restart. On Deck, verify actual sensor identities, navigation focus and on-disk records separately.
- Navigate both game-group and timeline-event routes to actual session detail. Verify the detail query and that Back returns to the respective origin. Open and close Help from the original page. Change game metrics and sort, checking the requested query and resulting display.
- Switch all battery-health ranges, move the cursor and confirm the selected reading changes without resizing the plot. Trigger a history query failure and retry; verify actual page data returns. Check that empty history does not fabricate values.
- Run `pnpm test` for the full-page scenes and recording, retention, migration and history contracts. When changing persistence, verify actual data and loss/recovery behavior beyond the visible chart.

## Gotchas

Keep genuine missing intervals visible. Per-process power is modeled; matching the fixture's totals does not calibrate that estimate on hardware.
