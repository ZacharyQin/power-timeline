---
name: verify-power-timeline
description: "Drive and verify Power Timeline end-to-end on Steam Deck (QAM + 6 full pages + Rust backend) and check repo-wide UI/focus/layout invariants. Use after any frontend, CSS, focus navigation, HID/haptics, or telemetry change before claiming a feature or bug class is fixed."
---

# Verify Power Timeline

Power Timeline is a Steam Deck Decky Loader plugin with two live UI surfaces (`qam` Quick Access panel and `steam` Big Picture full-page workspace) backed by a Rust core (`backend-rs`) and SQLite database. Verification uses `deck-dev` against the real Steam Deck (`sd`) for live UI/gamepad/visual proof and a local static UI-invariant checker for repo-wide bug-class checks.

**Single-instance rule:** A Steam Deck runs only one Decky Loader and one `Power Timeline` plugin instance. Never drive a shared Deck concurrently from two sessions, and never run `deck-dev deploy` while `Power Timeline` QAM or full-page is open.

## Launch

1. Verify repo build and UI invariants before touching the device:
   ```bash
   pnpm typecheck
   pnpm test:frontend
   pnpm check:release
   node .agents/skills/verify-power-timeline/scripts/check-ui-invariants.mjs
   python3 .agents/skills/verify-formal-third-party-hardware/scripts/check_third_party_hardware.py
   ```
2. Build a SteamOS-portable runtime ZIP (glibc <= 2.29 via `rust-1.89` + `zig` on `office`):
   ```bash
   export POWER_RUSTC=/home/Zachary/OpenBot/Agents/agent-a5ac60f0-5e3f-448a-9bf2-c450f549b40f/tools/rust-1.89/bin/rustc
   export POWER_ZIG=/home/Zachary/Documents/Code/Decky/steamdeck-power-analysis/.venv-test/lib/python3.14/site-packages/ziglang/zig
   pnpm build
   pnpm package
   ```
   Expected artifact: `dist/power-timeline-<version>.zip` and `dist/index.js`.
3. Close any open Power Timeline UI and deploy via Decky native overwrite:
   ```bash
   SDDEV=/home/Zachary/Documents/Code/Decky/deck-dev/scripts/deck-dev
   if "$SDDEV" ui snapshot --surface steam --root-selector ".pt-fullpage" --limit 10 >/dev/null 2>&1; then
     "$SDDEV" ui click --surface steam --selector ".pt-header-btn" >/dev/null || true
     sleep 1
   fi
   "$SDDEV" qam close --plugin "Power Timeline" >/dev/null || true
   "$SDDEV" deploy --zip dist/power-timeline-<version>.zip --folder power-timeline --plugin "Power Timeline"
   ```
   Ready means `deploy` exits `0` with `diskMatch: true`, `frontendMatch: true`, `backendRestarted: true`, and a single live backend PID in `observed.backendPids`.

For fast local headless regression without the Deck, run the Playwright browser suite (with system `rustc`, **unset** `POWER_RUSTC` first):
```bash
unset POWER_RUSTC
TEST_PYTHON=.venv-test/bin/python pnpm test:unit
```
Then run `pnpm test:e2e:build` and `pnpm test:e2e` using the `POWER_TEST_RUN_ID` and `POWER_TEST_RUN_OWNER` from that unit run.

## Doctor

Run this read-only check before driving or whenever anything looks unexpected:

```bash
.agents/skills/verify-power-timeline/scripts/verify-doctor.sh
```

It checks four things without modifying device UI state:
1. Static UI-invariant check (`check-ui-invariants.mjs`) passes across all `src/*.tsx`.
2. Installed runtime files and backend PID via `deck-dev plugin state --folder power-timeline --plugin "Power Timeline"`.
3. Current QAM surface state via `deck-dev qam state`.
4. Whether `.pt-fullpage` is currently mounted on `steam`.

## Drive

Use `deck-dev` (`SDDEV=/home/Zachary/Documents/Code/Decky/deck-dev/scripts/deck-dev`):
- Prefer stable `data-*` selectors (`button[data-qam-nav="settings"]`, `.pt-locale-flag[data-locale="zh-cn"]`, `button[data-probe="usbc"]`) or ARIA roles/names from `ui snapshot`, never screen coordinates.
- Check both `native` (`.gpfocus`) and `dom` focus via `ui focus-state --surface steam` after every `ui press --button DIR_*` step.
- Always open the matching feature recipe in [`features/README.md`](features/README.md) before driving a feature. A fix to one page is incomplete until sibling entries in the same bug class are checked via `check-ui-invariants.mjs` and the mapped feature recipes.

## Evidence

Store proof artifacts under `evidence/verify-<run-id>/` (gitignored, survives cleanup).
Proof standards:
- Capture the **action** (command + focus/DOM before and after) AND the **resulting visual state** (`screenshot --layers composed --output evidence/verify-<run-id>/<name>.png`).
- Visually inspect every captured PNG (`read_file`) to confirm:
  - Zero rectangular Steam white `FocusRing` leaks and consistent outer mint focus rings across all tab/pill bars.
  - Zero clipped borders/shadows and zero white-on-white `DialogButton.gpfocus` blobs.
  - Zero explanatory/process prose subtitles inside charts or cards (use crisp 2–4 word status labels like `休眠` / `外接供电`, never sentence-length disclaimers).
  - Consistent v3 OLED recessed dark-well styling (`rgba(6, 9, 14, 0.56)` well, compact header row, `8.5px` `#7c8da2` axis ticks, curve colors matching legends) across every chart page.
- For persistence or toggle changes (locale, haptics, right-stick scroll, charge limit), prove the value survives a reload or second read-only view.
- Record which feature IDs and entry points ran; report any skipped or unreachable path explicitly rather than claiming coverage via another entry point.

## Cleanup

Close only the UI opened by the verification run and leave proof artifacts intact:

```bash
SDDEV=/home/Zachary/Documents/Code/Decky/deck-dev/scripts/deck-dev
if "$SDDEV" ui snapshot --surface steam --root-selector ".pt-fullpage" --limit 10 >/dev/null 2>&1; then
  "$SDDEV" ui click --surface steam --selector ".pt-header-btn" >/dev/null || true
  sleep 1
fi
"$SDDEV" qam close --plugin "Power Timeline" >/dev/null || true
```

Never kill `PluginLoader` or `steamwebhelper` by process name, and never delete `evidence/verify-<run-id>/` during cleanup.

## Helpers

- **Static UI/focus/layout class invariant guard:**
  ```bash
  node .agents/skills/verify-power-timeline/scripts/check-ui-invariants.mjs
  ```
  Checks every file in `src/*.tsx` for:
  1. Leaf `<Focusable>` elements missing `noFocusRing` (prevents Steam's sharp-cornered rectangular white focus ring from leaking onto rounded cards/pills/charts).
  2. Multi-row CSS grids mistakenly bound to 1D `flow-children="row"` or plain `<div>` wrappers around known multi-column interactive workbenches.
  3. `height: 100%` + `padding` rules inside `overflow: hidden` wrappers missing `box-sizing: border-box` (prevents hidden-overflow scroll clipping and shifted overlays).
- **Read-only device and repo doctor:**
  ```bash
  .agents/skills/verify-power-timeline/scripts/verify-doctor.sh
  ```

- **Pre-Release On-Device Verification Rule (`PT_DEV_PREVIEW=1` Mandatory on `sd`)**: Until the user explicitly approves pushing/releasing upstream, EVERY deploy to `sd` MUST keep the `DEV` device-model switcher bar enabled via `pnpm build:dev:ui && pnpm package:dev` (`PT_DEV_PREVIEW=1` + `--allow-dev-preview`). Strip `PT_DEV_PREVIEW` (`pnpm build && pnpm package`) ONLY after user sign-off for upstream push/release.
