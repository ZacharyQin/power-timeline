# Quick Access

## Sub-features

Live battery, power flow, game name and icon, layered thermal image, fan reading, native charge limit and QAM block layout.

## How to get to it (user POV)

Open Quick Access (QAM), choose Decky, then Power Timeline. Use the QAM layout editor to move blocks; open the timeline via the QAM chart. Steam owns the charge-limit setting.

## Driving it with the browser fixture

- Open the QAM fixture and wait for a live sample. Check the battery reading, displayed game name and three decoded thermal artwork layers. Advance the fixture clock with stable readings; the power flow remains visible and fresh. Hide and reopen the page; polling pauses and then catches up.
- Lift, move, save and reload QAM blocks; verify the displayed order survives. Preview and commit the charge limit; verify preview does not write it and commit goes through Steam's settings boundary. Click the timeline chart and verify the full page opens.
- Run `pnpm test` for the QAM, visibility, layout and charge-limit scenes; use `pnpm test:frontend` for targeted freshness/order failures.

- On Steam Deck LCD (`Jupiter`), verify `front-hardware-lcd.webp` loads across all three thermal layers, the fan curve renders the pure quadratic processor curve (`55°C` threshold without APU power feed-forward), and plugged-in QAM displays live chip power / PD contract fallback when EC input current is unavailable.

## Gotchas

Capture actual Deck screenshots and verify native focus if QAM layout or controller navigation changes. Missing data must stay distinguishable from zero. Synthetic readings do not establish native sensor accuracy.
