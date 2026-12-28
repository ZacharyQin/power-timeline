---
name: verify-power-timeline
description: "Verify Power Timeline end-to-end across static UI/focus/layout invariants, formal concurrency and hardware models, headless Playwright E2E, and live SteamOS CEF surfaces (QAM + 6 full pages + Rust backend). Use after any frontend, CSS, focus navigation, HID/haptics, or telemetry change before claiming a feature or bug class is fixed."
---

# Verify Power Timeline

Power Timeline is a SteamOS Decky Loader plugin with two live UI surfaces (`QuickAccess` QAM panel and `Steam Big Picture` full-page workspace) backed by a Rust core (`backend-rs`) and SQLite database. Repository verification uses self-contained static invariant checkers, formal model checkers, and headless Playwright browser suites, supplemented by optional on-device inspection via standard Steam CEF Remote Debugging (`Allow Remote Debugging` on port `8080`).

**Single-instance rule on real hardware:** A SteamOS device runs one Decky Loader and one `Power Timeline` instance. Close any open `Power Timeline` QAM panel or `.pt-fullpage` route before reinstalling or restarting the plugin on a live device.

## Launch

1. Verify repo build, release gates, and formal/UI invariants locally:
   ```bash
   pnpm typecheck
   pnpm test:frontend
   pnpm check:release
   .agents/skills/verify-power-timeline/scripts/verify-doctor.sh
   ```
2. Run the full native + host + unit + Playwright browser regression suite:
   ```bash
   pnpm test
   ```
   (If a custom `TEST_PYTHON` virtualenv is used, pass `TEST_PYTHON=/path/to/python pnpm test`.)
3. Build a SteamOS-portable runtime ZIP, verify the matching source archive (which bundles `.agents/skills` and `docs/verification/diag_disposition_ledger.json` and enforces all four static/formal gates inside the extracted checkout), or run the full pre-release gate when credentials are configured:
   ```bash
   pnpm build
   pnpm package
   pnpm test:sources
   # Full two-layer pre-release gate (requires PT_ADMIN_TOKEN or ~/.config/power-timeline/gateway-admin.env):
   pnpm verify:pre-release
   ```
   Expected artifacts: `dist/power-timeline-<version>.zip`, `dist/power-timeline-<version>-sources.zip`, and `dist/index.js`.
   For cloud diagnostic triage and fixture promotion before a release (`diag:check-cloud` blocks undisposed `ERROR` and `WARN` findings by default):
   ```bash
   pnpm diag:triage <report.json|PT-XXXX-XXXX>
   pnpm diag:ingest <report.json|PT-XXXX-XXXX> --slug <device_slug> --promote
   pnpm diag:check-cloud --require-credentials
   ```
4. Optional on-device deployment:
   - Close any open `Power Timeline` full-page view (`.pt-header-btn` inside `.pt-fullpage`) and close the QAM drawer.
   - Install `dist/power-timeline-<version>.zip` via Decky Loader's `Install Plugin from ZIP File` (Developer mode) or sync unpacked files into `~/homebrew/plugins/power-timeline` and reload the plugin.

## Doctor

Run this self-contained check before UI changes or whenever anything looks unexpected:

```bash
.agents/skills/verify-power-timeline/scripts/verify-doctor.sh
```

It runs four zero-device repository gates with `--prove-ability-to-fail` (also wired automatically into `pnpm check:release` and `pnpm test`, plus an optional CEF target probe if `STEAM_CEF_URL=http://<deck-ip>:8080` is exported):
1. Static UI-invariant check (`check-ui-invariants.mjs`) across all `src/*.tsx`.
2. Formal QAM `hid_watch` session-lease & edit-hold poll-isolation check (`check_effect_session.py`, `P1`–`P4`).
3. Formal `viewState.ts` subroute live-state preservation & back-stack convergence check (`check_view_state.py`, `V1`–`V2`).
4. Formal third-party handheld geometry, bezel polarity, zero-dead-button coverage, DMI routing, and 2D spatial focus proof (`check_third_party_hardware.py`, `P1`–`P13`).

## Walkthrough

When inspecting either the Playwright harness (`tests/browser/suite.ts`) or a live SteamOS CEF target (`QuickAccess` and `Steam Big Picture`):
- Prefer stable `data-*` selectors (`button[data-qam-nav="settings"]`, `.pt-locale-flag[data-locale="zh-cn"]`, `button[data-probe="usbc"]`) or exact ARIA roles/names, never screen coordinates.
- Confirm both Steam native focus (`.gpfocus`) and DOM focus (`document.activeElement`) stay aligned after directional gamepad navigation (`DIR_UP` / `DIR_DOWN` / `DIR_LEFT` / `DIR_RIGHT`).
- Open the matching feature recipe in [`features/README.md`](features/README.md) before modifying a view. A fix to one page is incomplete until sibling entries in the same bug class pass `check-ui-invariants.mjs` and the mapped feature walkthroughs.

## Evidence

Store optional visual proof artifacts under `evidence/verify-<run-id>/` (gitignored).
Proof standards:
- Capture both the interaction state (`.gpfocus` / `document.activeElement` / DOM attributes) and the rendered screenshot.
- Visually inspect captured screenshots to confirm:
  - Zero rectangular Steam white `FocusRing` leaks and consistent outer mint focus rings across all tab/pill bars.
  - Zero clipped borders/shadows and zero white-on-white `DialogButton.gpfocus` blobs.
  - Zero explanatory sentence-length prose subtitles inside charts or cards (use crisp 2–4 word status labels).
  - Consistent v3 OLED recessed dark-well styling (`rgba(6, 9, 14, 0.56)` well, compact header row, `8.5px` `#7c8da2` axis ticks, curve colors matching legends) across every chart page.
- For persistence or toggle changes (locale, haptics, right-stick scroll, charge limit), confirm the value survives a reload or second read-only view.
- Record which feature IDs and entry points ran; report any skipped hardware-dependent path (for example, unplugged AC charger or unconnected external controller) explicitly.

## Cleanup

- Restore any temporary setting toggled during testing (locale, haptics, right-stick scroll, charge limit) and close any opened `.pt-fullpage` or QAM view.
- When building preview packages (`pnpm build:dev:ui && pnpm package:dev` with `PT_DEV_PREVIEW=1` for multi-device visual inspection), always restore a clean production build (`pnpm build && pnpm package`) and verify `pnpm check:release` before committing or releasing.

## Helpers

- **Static UI/focus/layout class invariant guard:**
  ```bash
  node .agents/skills/verify-power-timeline/scripts/check-ui-invariants.mjs
  ```
  Checks every file in `src/*.tsx` for:
  1. Leaf `<Focusable>` elements missing `noFocusRing` (prevents Steam's sharp-cornered rectangular white focus ring from leaking onto rounded cards/pills/charts).
  2. Multi-row CSS grids mistakenly bound to 1D `flow-children="row"` or plain `<div>` wrappers around known multi-column interactive workbenches.
  3. `height: 100%` + `padding` rules inside `overflow: hidden` wrappers missing `box-sizing: border-box` (prevents hidden-overflow scroll clipping and shifted overlays).
- **Repository formal & UI doctor:**
  ```bash
  .agents/skills/verify-power-timeline/scripts/verify-doctor.sh
  ```
