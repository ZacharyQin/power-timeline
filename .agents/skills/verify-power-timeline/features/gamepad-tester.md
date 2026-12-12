# Gamepad Tester

Gamepad Tester provides hardware-accurate, capability-composed live diagnostics for the built-in Steam Deck controller and connected external controllers (PS5 DualSense, Xbox Series X|S, Nintendo Switch Pro, Joy-Con L / R / auto-paired L+R, and arbitrary third-party gamepads).

## Sub-features

- `gamepad-device-switch` lists all discovered controllers (`button[data-gamepad-id=...]`) with transport icons (internal / USB / Bluetooth), battery pill, and auto-synthesized `Joy-Con (L+R)` when both Joy-Cons are paired.
- `gamepad-capability-layout` dynamically composes rows from `device.capabilities` (Hero CAD stage + 3D Gyroscope or Polling Telemetry, Triggers, Rumble & Haptics, Sticks, Touchpad, Guide/HOME LED, Lightbar/Player LEDs) with `NavEntryPositionPreferences.MAINTAIN_X` 2D vertical focus alignment.
- `gamepad-scroll-lock` toggles scroll-lock mode (`滚动锁定` / `Scroll Lock`), shows the single-line unlock + `L1+R1+RS` scroll hint bar, and exits via either top button or hold combo (`View+Menu` / `−++` / single Joy-Con `L+SL+SR` or `R+SL+SR`).
- `gamepad-hardware-actuators` triggers left/right/dual/pulse rumble (independent L/R physical motors on paired Joy-Cons, single centered actuator on standalone Joy-Con L/R) and restores any mutated LED / adaptive-trigger state on switch or exit.
- `gamepad-joycon-fidelity` keeps official Nintendo Joy-Cons 100% on `evdev` (preserving factory/user SPI stick & IMU calibration), falling back per-channel to passive read-only `0x30` `hidraw` only when `evdev` stick calibration is corrupt or IMU produces no valid gravity vector.

## How to get to it (user POV)

- From any full-page view, select `手柄测试` (`Gamepad Tester`) in `.pt-page-nav` (`button[data-page="gamepad"]`).

## Driving it with deck-dev

Preconditions:

- Full-page Power Timeline is open.
- For external-controller checks (DualSense / Xbox / Switch Pro / Joy-Con), pair or connect the controller beforehand; report any unconnected controller type explicitly as skipped.

- **Open Gamepad Tester.** Click `button[data-page="gamepad"]` in `.pt-page-nav`. Wait for `.pt-gt-root` and `[data-stage-kind]` to mount.
- **Inspect built-in Steam Deck stage.** Confirm `[data-stage-kind="steam_deck"]`, `[data-gyro-kind="steam_deck"]`, dual analog triggers, dual LRA motors, dual sticks, and dual trackpads render without clipping.
- **Verify scroll lock toggle.** Click the Lock button in `.pt-gt-actions`, verify `.pt-gt-lock-banner` appears as a single muted line, then click the same top button to unlock.
- **Verify external / Joy-Con targets (when connected).** Click each available `[data-gamepad-id=...]` button (`joycon_pair:*`, `evdev:*`), confirm matching `[data-stage-kind]` and `[data-gyro-kind]`, verify centered idle sticks (no bogus corner pinning), non-zero live IMU attitude, and correct single vs dual trigger/motor/stick cards.
- **Proof.** Capture `"$SDDEV" screenshot --layers composed --out "evidence/verify-$RUN_ID"` for the built-in Deck stage and each connected external controller, and visually inspect every PNG via `read_file`.

## Gotchas

- Always verify external LEDs (DualSense lightbar/mute LED, Xbox Nexus LED, Switch/Joy-Con player LEDs) restore to their original brightness when switching away from the device or exiting the page.
- Never write HID subcommands to Joy-Con `hidraw` nodes during verification; Steam owns `hidraw` control while running in Game Mode.
