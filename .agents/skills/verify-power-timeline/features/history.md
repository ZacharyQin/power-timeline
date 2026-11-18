# History and sessions

## Sub-features

Battery timeline, hardware traces and gaps, game groups/sessions, session detail, power information, battery-health ranges, and query retry.

## How to get to it (user POV)

Open the timeline from the QAM chart. Switch timeline ranges or open a session from a timeline event. Open game history to sort or change metrics and enter a group, then select a session. Open Power and battery for battery health and system readings.

## Driving it with the browser fixture

- Open wide and narrow timeline views, change the range, and toggle hardware traces. Check the selected interval reaches Rust, charts remain finite, the summary aligns with the chart, and there is no horizontal overflow.
- Switch between chip, battery, Wi-Fi, and SSD temperatures on the battery timeline without changing the selected range. Check that readings show °C and time, old records without temperatures show no invented values, and missing sensors or interrupted sampling leave gaps in the line. Restart the isolated fixture and verify that saved temperatures read back. On a real Deck, separately verify sensor identity and on-disk records.
- Navigate both game-group and timeline-event routes to actual session detail. Verify the detail query and that Back returns to the respective origin. Open and close Help from the original page. Change game metrics and sort, checking the requested query and resulting display.
- Switch all battery-health ranges, move the cursor and confirm the selected reading changes without resizing the plot. Trigger a history query failure and retry; verify actual page data returns. Check that empty history does not fabricate values.
- Run `pnpm test` for the full-page scenes and recording, retention, migration and history contracts. When changing persistence, verify actual data and loss/recovery behavior beyond the visible chart.

## Gotchas

Keep genuine missing intervals visible. Per-process power is modeled; matching the fixture's totals does not calibrate that estimate on hardware.
