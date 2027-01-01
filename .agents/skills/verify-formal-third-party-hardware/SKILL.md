---
name: verify-formal-third-party-hardware
description: "Formally verify third-party handheld PC hardware onboarding invariants (P1-P13) across TypeScript X-Ray profiles, QAM/Hardware stage state, 6-locale traits, and Rust DMI/Gamepad Tester discovery. Use whenever editing src/deviceVisualProfile.ts, src/qamHardwareState.ts, src/devPreview.ts, src/QamHardwareStage.tsx, src/TemperaturePage.tsx, src/GamepadTesterPage.tsx, src/gamepadTesterState.ts, src/locales/*.ts, backend-rs/src/topology.rs, or backend-rs/src/gamepad_tester.rs."
---

# Formally verify third-party handheld hardware onboarding (`P1`–`P13`)

This skill runs an executable cross-language formal verifier (`scripts/check_third_party_hardware.py`) directly against the real TypeScript and Rust handheld-hardware modules in `Power Timeline`. It enforces the first batch of formal third-party hardware onboarding rules (`P1`–`P13`) derived from `AGENTS.md`'s `G1`–`G5` empirical hardware gate.

## Coverage record & sync commit

- **Covered files & functions:**
  - `src/deviceVisualProfile.ts`: `isSlotlessHandheldModel`, `computeSsdFillDirection`, `computeSsdFoilClipRect`, `computeTopEdgeTfCardRect`, `resolveDeviceVisualVariant`, `resolveDeviceVisualKind`, `resolveDeviceVisualProfile`
  - `src/qamHardwareState.ts`: `deriveStageModel`
  - `src/devPreview.ts`: `applyDevDevicePreview`
  - `src/QamHardwareStage.tsx` & `src/TemperaturePage.tsx`: horizontal vs vertical SSD fill rendering (`computeSsdFillDirection`)
  - `src/types.ts`, `src/gamepadTesterState.ts` (`faceLabelsForKind`, `buttonDescriptorsForDevice`, `summarizeDeviceCapabilities`), `src/GamepadTesterPage.tsx` (`handheld_pc` stage branches & dual/single trackpad rendering)
  - `src/locales/{en,zh-cn,ja,ko,es,pt}.ts`: `dev.traitClawA1m`, `dev.traitClaw8`, `dev.traitRogAlly`, `dev.traitRogXboxAllyX`
  - `backend-rs/src/topology.rs`: `slotless_board` predicate
  - `backend-rs/src/gamepad_tester.rs` & `backend-rs/src/hid_watch.rs`: `BTN_*` wire/evdev bitmasks, `fold_xbox_ally_cc_chord`, `HandheldHostProfile`, `is_zero_paddle_handheld`, `detect_handheld_host_profile`, `discover_gamepads`
- **Automatic enum & ground-truth drift lock (`P13`):** `scripts/check_third_party_hardware.py` parses `pub enum DeviceId` (`backend-rs/src/device_registry.rs`) and `export type DeviceVisualVariant` (`src/deviceVisualProfile.ts`) directly on every run, failing automatically whenever a new non-generic handheld variant is added without registering its G1–G5 physical ground truth in `tests/fixtures/hardware_ground_truth.json` (single source of truth; duplicate `docs/verification/hardware_ground_truth.json` removed).
- **Optional git log check across covered files:**
  ```bash
  git log -1 --format="%h %s" -- \
    src/deviceVisualProfile.ts src/qamHardwareState.ts src/devPreview.ts \
    src/QamHardwareStage.tsx src/TemperaturePage.tsx src/GamepadTesterPage.tsx \
    src/gamepadTesterState.ts src/types.ts src/locales \
    backend-rs/src/topology.rs backend-rs/src/gamepad_tester.rs
  ```
  Move the sync commit forward ONLY after confirming `scripts/check_third_party_hardware.py` still checks every new `DeviceVisualVariant` and `HandheldGamepadModel` added to the codebase.

## Properties verified (plain language)

- **P1 — Single-source coordinate, TF-slot & slotless equivalence:** For every DMI model string and Steam Deck visual style, `deriveStageModel` (`src/qamHardwareState.ts`), `applyDevDevicePreview` (`src/devPreview.ts`), and `slotless_board` (`backend-rs/src/topology.rs`) must agree 1-to-1 with `resolveDeviceVisualProfile` and `isSlotlessHandheldModel` (`src/deviceVisualProfile.ts`).
  *Harm if broken:* Clicking or D-pad navigating an X-Ray part highlights an offset empty box, or a physically slotless handheld renders a phantom microSD card.
- **P2 — G1–G5 cross-generation & DMI substring routing isolation:** Distinct physical handheld models that share vendor substrings or chip suffixes (`Claw 7 AI+ A2VM` / `MS-1T42`, `Claw A8 BZ2EM` / `MS-1T8K`, `ROG Xbox Ally RC73YA` 60Wh, and `Jupiter` LCD vs `Galileo` OLED in `dark_xray`) must never borrow a sibling generation's custom vector cutaway or battery/SSD spec.
  *Harm if broken:* Owners of a 7-inch black `54.5Wh` or `60Wh` white handheld are shown a fake 8-inch Sandstorm `80Wh` or Strix Point `80Wh` X-Ray diagram with wrong ports, SoC, and battery capacity.
- **P3 — Front-facing X-Ray mirror symmetry & monotonic top-edge I/O disjointness:** Every `DeviceVisualProfile` must use front-facing coordinates (`x=0` Front-Left `LB/LT` → `x=146` centerline → `x=292` Front-Right `RB/RT`, dual-fan `fan1.cx + fan2.cx == 292` with `ccw`/`cw`, rear-PCB teardowns such as `MSI Claw A1M` horizontally mirrored so Front-Right M.2 2230 sits opposite Front-Left microSD, and top-edge I/O ports/buttons strictly non-overlapping).
  *Harm if broken:* Rear-view teardown coordinates pasted without mirroring place the SSD, Wi-Fi card, and top ports under the wrong side of the front controls.
- **P4 — Physical aspect-driven SSD capacity fill & QAM/Hardware dual-surface parity:** `computeSsdFillDirection(ssd)` must return `"horizontal"` (left-to-right fill, matching the TF card) whenever `ssd.w > ssd.h` or `ssd.style === "m2_2280_horizontal"` and `"vertical"` (bottom-to-top fill) otherwise, and both `QamHardwareStage.tsx` and `TemperaturePage.tsx` must drive SSD fill exclusively through `computeSsdFillDirection`.
  *Harm if broken:* Horizontally mounted M.2 drives (`ROG Ally X`, `ROG Xbox Ally X`, `MSI Claw A1M`, `Steam Deck LCD Jupiter`) fill sideways from bottom to top instead of left to right, or render inconsistently between QAM and the Hardware tab.
- **P5 — Zero geometric collision, hitbox coverage & power-vein clearance:** Across all resolved profiles, internal bounds must fit inside `0..292 × 0..118`, `fans[*]`/`apu`/`ram`/`wifi`/`nvme` hitboxes must be pairwise disjoint while covering `>= 85%` of `apu.frame` (`bounds.apu` or `bounds.apu ∪ bounds.ram` on MoP packages), top-edge TF badges must clear the `10u` USB-C plug by `>= 1.2u`, and `vector_xray` `powerVeins` must never cross `ramChips` or `wifi.frame`.
  *Harm if broken:* Overlapping hitboxes swallow adjacent chip clicks, animated power veins cut straight across RAM dies or Wi-Fi shields, or the microSD badge collides with the USB-C charger plug.
- **P6 — Frontend ↔ Rust Gamepad Tester host profile & capability parity:** Every `HandheldHostProfile` returned by Rust `detect_handheld_host_profile` must map to a valid `HandheldGamepadModel` with dedicated stage geometry (`rog_ally_x` distinct from `rog_ally` and `rog_xbox_ally_x`), accurate OEM/PSREF rear-paddle counts (`0` / `2` / `4`), and accurate single/dual touchpad capabilities (`83L3` `Legion Go S` 2-paddle + touchpad; `83E1`/`83N0`/`83N1` `Legion Go` / `Go 2` 4-paddle + touchpad; `ZOTAC ZONE` / `AYANEO Kun` / `AYANEO 3` dual trackpads propagated by `discover_gamepads` and rendered on `GamepadTesterPage.tsx`).
  *Harm if broken:* Gamepad Tester displays the wrong shell or Guide label, hides physical dual trackpads, or blocks 100% button completion by requiring non-existent rear paddles.
- **P7 — Hardware spec to 6-locale trait numeric fidelity:** Every fan blade count (`37`, `47`, `77`) and battery `Wh` figure (`40Wh`, `50Wh`, `53Wh`, `80Wh`) cited in `dev.trait*` across all 6 locales (`en`, `zh-cn`, `ja`, `ko`, `es`, `pt`) must match `resolveDeviceVisualProfile`.
  *Harm if broken:* Localized UI traits claim `29` or `33` fan blades while the X-Ray turbine renders `37` or `47` blades.

## Tool choice & bounds

- **Tool:** Direct cross-language code-execution verifier (`scripts/check_third_party_hardware.py`, Python 3 stdlib + `node --experimental-strip-types` + `rustc`, zero third-party packages, `~0.35s` total runtime).
- **Why chosen:** No single off-the-shelf SMT/model-checking binary spans TypeScript, React TSX, and Rust simultaneously, and external solver binaries (`tlc`/`z3`/`kani`) are not required on contributor machines. Rather than writing a detached hand model that can drift from production code, the verifier imports and executes the real TypeScript modules directly in Node 22 and compiles + runs the real Rust `detect_handheld_host_profile` and `slotless_board` slices via `rustc`.
- **Bounds & assumptions:**
  - Exhaustively evaluates `52` bounded DMI/board strings × `2` Steam Deck styles (`104` live TypeScript `resolveDeviceVisualProfile` + `deriveStageModel` evaluations), `29` live Rust `(sys_vendor, product_name, board_name)` sysfs DMI trees, `28`-step parametric SVG Bézier/polyline sampling per power vein, and all `6` locale catalogs.
  - **Not covered:** Browser CSS layout/font metrics at runtime (verified separately by Playwright Chromium 2× DPR inspection and `check-ui-invariants.mjs`), real kernel `hidraw`/`evdev` electrical packet framing (verified by `backend-rs/src/gamepad_tester_native_tests.rs`), or newly released handheld DMI strings absent from `MODEL_CORPUS` and `RUST_DMI_MATRIX` until added when onboarding that model.

## How to run

```bash
python3 .agents/skills/verify-formal-third-party-hardware/scripts/check_third_party_hardware.py
```

Flags:
- Default: executes the real TS + Rust probes across the full corpus, checks `P1`–`P13`, prints concrete code-level counterexamples on any violation, and exits `1` if any property fails (`0` when all pass).
- `--prove-ability-to-fail`: runs `47` adversarial proofs across `P1`..`P13`, explicitly categorized into:
  - `35` `[SOURCE-EXEC]` mutations on `P13` that mutate `.rs` / `.tsx` production source code in memory and re-compile / re-execute the live Rust (`rustc`) and/or Node/React (`esbuild`) probes (covering `VIEW <-> MENU` bit swap, `CC` bit shift/collision, unbacked `ayaneo_next` `CC`, static silkscreen `tested` leak, dead `auxBtn`, Xbox `L4 -> R4` paddle collision, broken `btnCls`, hidden handheld `QAM`, raw Deck `hidraw` `X -> Y`, `QAM -> MENU`, and `L4 -> R4` mis-mappings across all 22 raw HID bits, `run_deck_stream` dropped `buttons == 0` release frames, mounted `GamepadTesterPage` masking of `VIEW` or base `rog_xbox_ally` `deck:*` `CC`, dishonest evdev `qam_button = true` without `0x2c4`, `KEY_RECORD`/`KEY_SYSRQ => None` breaking `SHARE`, `hid_watch` `ABS_HAT0Y` direction inversion, `EV_ABS` D-pad short-tap loss, intra-`SYN_REPORT` `X down -> Guide up -> SYN` false `CC` chord latching, and external USB gamepad `handheld_pc` misclassification),
  - `1` `[SOURCE-STATIC]` source check mutation on `P9` (`QamHardwareStage.tsx` JSX micro-text floor), plus
  - `11` `[PROBE-DATA]` evaluator soundness mutations (`P1`..`P8`, `P10`..`P12`) that mutate probe result records directly to verify property judgment rules.

## Telling a real bug from a spec/corpus update

1. Inspect the printed counterexample (exact model string, coordinates, DMI tuple, or locale key).
2. Compare against primary hardware documentation (`AGENTS.md` `G1`–`G5`: official OEM spec sheet, PSREF/DMI dump, and front-mirrored rear teardown photo):
   - If the code routes an unverified sibling SKU into another model's cutaway, leaves rear-view coordinates unmirrored, drifts hitboxes, crosses a RAM/Wi-Fi obstacle, or mismatches blade/paddle/trackpad counts, it is a **real product bug** — fix the product code, never weaken `P1`–`P7`.
   - If you are onboarding a newly verified `G1`–`G5` device variant with a new `DeviceVisualVariant` or `HandheldGamepadModel`, add its ground-truth entry to `MODEL_CORPUS` / `RUST_DMI_MATRIX` in `scripts/check_third_party_hardware.py`, re-run with `--prove-ability-to-fail`, and advance the sync commit above.

## Extended Visual, Text, Hitbox & 2D Focus Properties (`P8`–`P11`)

- **`P8` — Authentic Teardown Fan Visual Fidelity**: Verifies fan count (`1` vs `2`), `rotorStyle` (`shrouded_thin` vs `open_airfoil`), teardown-calibrated `bladeCount` (e.g., Legion Go `79`, ROG Ally X / Xbox Ally `77`, AYANEO NEXT `67`, Legion Go S `65`, ZOTAC ZONE `63`, ROG Ally `47`, MSI Claw `37`, Steam Deck `27`), `bladeTone` (`obsidian_lcp` vs `silver_lcp` vs `steel`), bespoke `housingPath`, mounting `screwEars`, and exhaust foam/HyperFlow seals.
- **`P9` — QAM Model Text Legibility & Zero Control Collision**: Enforces a hard `fontSize >= 6.2` SVG-unit floor across every `<text>` on `QamHardwareStage.tsx` (banning blurry sub-6u micro-text), verifies bare SSD `%` has no dark `<rect>` backing, and proves `0.0 px²` overlap between `%` labels and thumbsticks, D-pad, ABXY, and trackpads.
- **`P10` — Zero Component Region Occlusion & 100% Pointer/Touch Selectability**: Verifies polygon `<path d={batPath}>` battery hit-testing, edge-topmost SVG Z-order for `bt`/`tf`, tight stroke hit-testing for `dual_dock` cables, `0.0 px²` pairwise bounds overlap across `392` `(device, style, usbMode, tf, bt)` combinations, and unobstructed visual center clickability (`centerStolen == False`) for every active component.
- **`P11` — 2D Geometric Spatial Focus Monotonicity, Strong Connectivity & Zero Cone Dead-Ends**: Across `392` live stage graphs (`10,000+` directed transitions), proves 100% strong connectivity, strict `cx`/`cy` directional monotonicity, zero 45°-cone dead-ends, and zero inline row/column neighbor skipping.
- **`P12` — OEM Front-Panel System-Button Vertical Polarity, `CC` Chord & Internal USB `removable` Isolation**: Proves cross-surface vertical silkscreen polarity (`CC`/`QAM` strictly above `VIEW`/`MENU` on `RC73XA`/`RC73YA` vs `VIEW`/`MENU` above `CC`/`AC` on `RC71L`/`RC72LA`) across both `deviceVisualProfile.ts` and `GamepadTesterPage.tsx`, enforces live `HID_BTN.CC` binding for `InputPlumber` `Guide + X` chords, and verifies `topology.rs` skips internal fixed USB nodes (`removable == "fixed"`).
- **`P13` — End-to-End Cross-Stack Rust ↔ TS ↔ Mounted Page/SVG Bit Bijection, Honest Capability-Bounded Reachability & Dual-Path Live Stream Witnesses**: Verifies 1-to-1 numeric equality and non-collision across all 29 `BTN_*` (`hid_watch.rs` + `gamepad_tester.rs`) and `HID_BTN.*` (`GamepadTesterPage.tsx`, `gamepadTesterState.ts`, `qamHardwareState.ts`) bitmasks; compiles the complete production `device_registry.rs`, `hid_watch.rs`, and `gamepad_tester.rs` modules to prove 768-keycode (`0x000..=0x2ff`) evdev parity across `handheld_pc`/`dualsense`/`dualshock`/`generic`, independent `GamepadTester` and `HidWatch` `EV_KEY` + `EV_ABS` (`ABS_HAT0X`/`ABS_HAT0Y`) capability-bounded reachability (paired `rear_button_count` `0/2/4` with zero asymmetric phantom paddles, `qam_button` on `0x2c4` across handheld and external `generic`, `share_button` aligned with `KEY_RECORD`/`KEY_SYSRQ`/`BTN_Z`, and `guide_button`/`cc_button` suppressed when `0x13c` Guide is unadvertised), `removable` external USB exclusion and deterministic dual-service built-in tie-breaking, live 22-button raw Deck `hidraw` press and mandatory `buttons == 0` release emission across both services, `SYN_REPORT`-committed working/emitted state isolation (preventing pre-`SYN_REPORT` split packets from emitting `BTN_CC`) plus logical-OR `EVIOCGKEY` alias recovery; renders `ControllerVectorStage` across all 32 single-bit masks (`1 << 0` .. `1 << 31`); mounts `GamepadTesterPage` across `RogXboxAllyX`/`RogXboxAlly` (`deck:*`, `evdev:*` fallback, `+0x2c4`, and no-Guide `evdev` profiles), external `generic` (`+0x2c4` + `SHARE`), and `AyaneoNext` static silkscreen (consuming live Rust frames for `CC`, `QAM`, and `SHARE`, plus per-bit frame sweeps across remaining declared buttons to `100%` HUD completion); and locks `DeviceId` / `DeviceVisualVariant` enum drift against `tests/fixtures/hardware_ground_truth.json`.
