# Power Timeline project instructions

- Own verification as part of every change. Start with [verify-power-timeline](.agents/skills/verify-power-timeline/SKILL.md), choose the affected user journeys and failure paths, run the applicable tests, and retain evidence. Fix regressions that are within scope; report the affected behavior and concrete remaining blockers without asking the user to choose or run tests.
- Update the affected feature recipe and regression together when observable behavior changes. Use the existing fixtures, coverage gates and CI rather than building a parallel harness. Use [formal models](docs/verification/README.md) and [verify-formal-effect-session](.agents/skills/verify-formal-effect-session/SKILL.md) for ordering, concurrency, or session-lease ownership questions.
- Before delivering a build, run the full regression, package the runtime and matching sources, and verify a clean rebuild. Record fixture, device and CI results separately. Use an isolated fixture for destructive or fault-injection tests; device-side writes, installation and publication still require applicable authorization.
- Keep verified changes in small independent commits. Keep version and changelog aligned with user-facing changes and actual release status; verification-only changes do not require a version bump.

## New device adaptation gate

Before building a visual X-Ray profile (`src/deviceVisualProfile.ts`), handheld controller stage (`src/GamepadTesterPage.tsx`), or device-specific hardware rule (`backend-rs`) for any new device, collect and verify all five empirical prerequisites first:

1. **Exterior shell & silhouette:** Official/real front-and-rear photos, physical dimensions, grip or chamfer contour, screen bezel proportions, and chassis finish.
2. **Control, gamepad & rear-paddle layout:** Stick symmetry/offset coordinates, D-pad and face buttons, bezel/system/vendor buttons (for example, dedicated Xbox, CC, QAM, or launcher keys — **explicitly verify top-to-bottom and left-to-right silkscreen order against real front-panel photos across both `deviceVisualProfile.ts` and `GamepadTesterPage.tsx`, and check any InputPlumber/HHD chord translations such as `CC -> Guide + X`**), shoulder bumpers/triggers, and **whether rear paddles exist** (exact count, labels such as `M1/M2` or `L4/R4`, and placement).
3. **Special hardware, ports & slots:** Trackpads, haptics motor architecture (`trackpad_lra`, `hd_lra` driver IC, `erm`, or `vcm`), Hall/adaptive triggers, RGB stick halos, 6-axis IMU, USB-C port count and edge coordinates, and TF/microSD slot presence/orientation (`none` when absent).
4. **Teardown & internal component placement:** Real teardown imagery confirming motherboard outline, APU package, heatpipe count and routing, single/dual fan coordinates and spin direction, battery polygon and occlusion order, M.2 SSD location (including under-fan placement), RAM, and Wi-Fi module positions.
5. **Public official specs & DMI/telemetry identity:** Rated battery capacity (`Wh`), SoC/GPU model and physical core count vs SMU `gpu_metrics` slot mask, USB-C XHCI `removable` attributes for internal motherboard USB peripherals, display specs, and official model/DMI identifiers, supplemented by `< 40 KiB` sanitized diagnostic snapshots when available.

**Hard gate:** Do not start device-specific visual modeling or hardware adaptation until all five items are established. Never reuse an older generation's shell or internal cutaway for a physically distinct model (keep unverified devices on `generic_handheld` fallback and read-only telemetry). Run [verify-formal-third-party-hardware](.agents/skills/verify-formal-third-party-hardware/SKILL.md) (`python3 .agents/skills/verify-formal-third-party-hardware/scripts/check_third_party_hardware.py`) whenever editing third-party handheld visual profiles, stage geometry, locale traits, or DMI/gamepad capability rules.

## Versioning and release workflow

- Follow pre-1.0 SemVer strictly:
  - `0.x.0` (**minor**): new user-facing feature modules, major UI/layout redesigns, or new hardware telemetry capabilities.
  - `0.x.y` (**patch**): bug fixes, performance optimizations, copy/translation updates, and visual polish on an existing feature set.
- Keep only a single `## Unreleased` section in `CHANGELOG.md` during active development; do **not** reserve future version numbers (`## 0.x.y — Unreleased`) mid-stream. Assign the target version number and release date only when preparing an actual release commit.
- Before opening a release PR or cutting a tag, run and verify:
  1. `pnpm check:release` (verifies version parity across `package.json`, `Cargo.toml`, `Cargo.lock`, `main.py`, `bin/backend.json`, and tests; 6-locale i18n key & placeholder parity; no hardcoded CJK or `t(...).slice(...)` truncation; bilingual `CHANGELOG.md` release section).
  2. `pnpm test` (typecheck, Rust, Python, frontend unit, and Playwright E2E coverage gates).
  3. `pnpm package` and `pnpm test:sources` (runtime whitelist ZIP, matching sources archive, `dist/notices.json` third-party attribution, and clean-checkout rebuild).
  4. Review user-facing docs (`README.md`, `docs/readme/README.*.md`, `plugin.json`) and hardware/upgrade compatibility (`Galileo` OLED + `Jupiter` LCD, SQLite migration from previous release).
- Push to a feature branch / PR first; only create and push a `vX.Y.Z` tag (which triggers `.github/workflows/release.yml`) after explicit owner approval.
