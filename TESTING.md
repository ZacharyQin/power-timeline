# Testing Power Timeline

Use Node 22, pnpm 8, Python 3.12 or newer, Rust 1.89.0, Linux bubblewrap, and
Zig 0.14.1 (`requirements-build.txt`). The portable release targets glibc 2.31;
SQLite >=3.42.0 is provided by SteamOS (SteamOS 3.5+ baseline) rather than bundled in the plugin.
`system_sqlite.py` downloads and SHA-256 verifies Valve's SQLite 3.42.0-1 (`core-3.5`) package
as a pinned link/test input under `backend-rs/target/sqlite-sysroot`. Only the
linker's system dependency is shipped; the downloaded library and package are
excluded from both archives. Build/test hosts need glibc >=2.38, `tar`, `zstd`,
and an existing system `libsqlite3.so.0` mountpoint. The isolated native fixtures
read-only bind the pinned library for every descendant, including Python seeding,
so CI does not accidentally validate a different host SQLite. Run
`python3 scripts/system_sqlite.py` to prepare that input before standalone fixtures.
`POWER_RUSTC`, `POWER_ZIG` and `POWER_LLVM_BIN` select existing local tools.
Use the versions in the lockfiles.
The browser driver is pinned by the `playwright` development dependency. Tests do
not use a configured Deck, SSH alias, installed plugin, user Steam library, or
real hardware.

```sh
pnpm install --frozen-lockfile --registry=https://registry.npmjs.org
python3 -m venv .venv-test
.venv-test/bin/python -m pip install -r requirements-test.txt -r requirements-build.txt
pnpm exec playwright install chromium
pnpm check:release
pnpm test
```

`pnpm check:release` verifies version parity across metadata/tests, 6-locale i18n key and placeholder parity, zero unreferenced locale keys, 4-layer TSX-to-Rust RPC parity, bilingual `CHANGELOG.md` formatting, and all four static/formal checkers (`check-ui-invariants.mjs`, `check_effect_session.py`, `check_view_state.py`, and `check_third_party_hardware.py` with `--prove-ability-to-fail`). `pnpm test` runs the inventory check, mandatory static/formal checkers, typecheck, `bwrap`-isolated Rust native tests (exporting exact run-bound `replayed-devices` snapshots with zero cross-run or `/tmp` fallback), Python unit/integration tests, frontend unit tests, production build, full-page Playwright Chromium browser suite (covering every replayed handheld snapshot, `>3.5s` clock-advanced double `<20ms` stale-poll edit-hold checks, live timeline progression on detail return, and 32-session D-Pad `ArrowRight` viewport containment) and coverage gates.
`pnpm test:unit` omits the browser/build stages. `pnpm test:python` runs just the
Python-host suite with its native prerequisites and coverage gate. `pnpm test:frontend` is the fast Node unit
suite. `TEST_PYTHON` can select an existing interpreter with test requirements.

After packaging, `pnpm test:sources` extracts the matching source ZIP (which includes `.agents/skills` and `docs/verification/diag_disposition_ledger.json`) into an
owned temporary directory, creates its own Python test venv, installs its locked
Python/Node dependencies, executes all four static/formal checkers without silent `existsSync` skipping, reruns units, rebuilds and packages the application,
compares the names and content hashes of every runtime ZIP member, and runs the
same full-page browser suite and coverage gates. Before cutting a release, `pnpm verify:pre-release` prepends `python3 scripts/check-untracked-diags.py --require-credentials` against `https://diag.192168233.xyz` and `docs/verification/diag_disposition_ledger.json` (blocking undisposed `ERROR` and `WARN` triage findings by default, untracked `platform.dmi` boards, known-board non-zero `missing_mask` sensor gaps, malformed gateway payloads, or per-bundle fetch/triage errors). ZIP timestamps need not match.
Reports from the extracted checkout are retained before its owned directory is
removed. `pnpm package` still validates runtime/source identity, source freshness,
CRC, notices and release-tag identity.

## Embedded-browser execution

The browser-native scenarios are the same in CI and in any local embedded browser.
An agent using the embedded browser does not need to launch a second browser:

```sh
POWER_TEST_RUN_ID=localcheck pnpm test:unit
pnpm build
pnpm test:e2e:build
POWER_TEST_RUN_ID=localcheck pnpm test:e2e:serve
```

Open the printed loopback URL in the embedded browser. The page runs the suite
and writes `e2e-result.json` and `browser-coverage.json` in its printed owned
artifact directory. Read `window.__PT_E2E_RESULT` or the result file; a rendered
page alone is not a pass. Shut down that fixture using `POST /fixture/shutdown`
with JSON `{}` after reviewing it; an abandoned server also expires after ten
minutes. A supervisor retains the actual backend process handle after the
launcher exits. It publishes `fixture-exit.json` only after observing process
termination and validating `server-cleanup.json`, saved coverage and removal of
the synthetic root. Both reports require that receipt to bind the current run,
owner, source fingerprint, instance and PID, with zero exit and no forced stop.
A final-state snapshot alone cannot pass. The browser reporter waits briefly for
the atomic receipt; then merge the exact run's reports:

```sh
node scripts/report-frontend-coverage.mjs --run-id localcheck
.venv-test/bin/python scripts/report-coverage.py --run-id localcheck
.venv-test/bin/python scripts/report-native-coverage.py --run-id localcheck
```

Run IDs are single-use. The driver refuses existing IDs, artifacts or coverage,
and records invocation ownership plus a source fingerprint. The embedded-browser
command can add exactly one browser phase to a completed unit run with unchanged
sources; it cannot restart that run or merge another invocation's evidence.
Reports refuse empty, skipped, failed or incomplete unit suites, missing unit/
backend/native-unit execution, missing production modules and partial browser plans.
Do not lower coverage thresholds merely to make a regression green.

To validate a matching source package in the embedded browser, use a fresh ID:

```sh
POWER_TEST_RUN_ID=sourcecheck .venv-test/bin/python scripts/test-sources.py --serve
```

Run the printed page and shut down its fixture as above. Preparation leaves
`passed: false` and `awaiting_browser: true`. Finalize that same run with:

```sh
POWER_TEST_RUN_ID=sourcecheck .venv-test/bin/python scripts/test-sources.py --finish
```

Finalization checks both coverage gates and unchanged source/runtime archives,
retains reports, then removes only the marked extracted directory. A run still
awaiting supervised exit retains its checkout after an unsuccessful finish.
Add `--keep`
to retain that checkout for inspection.

## Fixture architecture

`tests/fixtures/scenarios.py` owns versioned synthetic observations, old SQLite
schema, Steam metadata, sysfs/procfs trees and a valid PNG. The sample wall/monotonic
clock is fixed and advances through `/fixture/control`; health dates are generated
in UTC. Controller/guard watchdogs use real bounded time so independent processes
agree about leases. Generate data through real `Recorder`/`BatteryHealth` code,
not copied production/user databases.

`tests/fixtures/native_runtime.py` calls the actual thin `main.py` host, launching
Rust under `tests/fixtures/native_isolation.py`'s bubblewrap user/PID/network/IPC/
UTS namespaces. The root, toolchain and source are read-only; only the marked
synthetic tree and report directory are writable. Native descendants inherit the
same boundary. There is no host-access fallback. Before native execution the
runner snapshots all three coverage objects in this run's owned report directory.
The launcher checks the expected SHA from one opened input, seals those bytes in
a Linux memfd, then bubblewrap copies that fd into a private read-only executable
bind. Native code and its guards execute that namespace path, so parallel builds
or replacement of the host path cannot substitute another running object. Each
start receipt and observed exit must match the run, owner, source fingerprint,
execution ID, PID and expected fixture ELF SHA; missing or mismatched receipts
fail both coverage gates. Exit-time hashing of a mutable build path is not used.
The 25 lifecycle tests and
32 browser scenes now execute the native SQLite, recorder, history, clearing,
receipts, fan and Sailing paths. The watchdog tests kill only an owned synthetic
parent while the namespace stays alive, then assert hardware restoration and
actual zero process exit.

`tests/fixtures/runtime.py` retains deterministic data seeding and host adapters.
The former Python backend is frozen in `tests/reference_backend.py` for the old
private-method fault-injection assertions. Those tests remain regression oracles,
not Rust coverage. Python modules remain source/test material and are excluded
from the installable ZIP. Native unit/guard and RPC/page execution are independently
required, with default-feature Rust source/branch mapping used for its coverage
gate. Fixture-only functions and Rust test bodies cannot inflate production coverage.

## Legacy-to-Rust behavior parity

`tests/rust-parity.json` maps every one of the 185 legacy business cases to named
current regressions. The reference tests remain unchanged. The mapping records
172 native-unit contracts, 7 native-RPC contracts, and 6 implementation replacements
(e.g. synchronous owned process groups replacing asyncio subprocess callbacks, and
Steam-home selection remaining in the thin Python host). Replacements include an
explicit explanation and their native/host evidence; they are not claimed to be
literal Rust translations of Python internals. See [the per-case matrix](docs/readme/rust-test-parity.md).

`python3 scripts/rust_test_parity.py` validates complete/unique legacy inventory,
reference file fingerprints and existing native/host targets. The standard test
commands run this check. The sealed Rust harness lists the actual test executable
then requires its complete zero-failure, zero-ignore execution; the Python runner
records individual successes. Both coverage gates require the mapped successful
case IDs from this invocation. Reference-only passes and aggregate coverage cannot
substitute for missing native cases. `tests/test_rust_parity.py` checks negative
manifest/execution cases.

Native tests use real temporary SQLite/files/processes and isolated D-Bus peers.
Permission/ownership/cutover, mount-identity and late-removal failures are injected
at the real Rust I/O boundaries using thread-local, `cfg(all(test, feature="fixture"))`
checkpoints. Remote icon tests intercept only the curl transport and check its
pinned arguments, download errors, real cache bytes and no-repeat behavior; no
public network is used. Those hooks do not exist in either shipped production
ELFs or fixture service ELFs. The service's history/icon hold gates are separately
fixture-only and exercise cancellation across the actual Python-to-Rust transport.

The synthetic sample wall/monotonic clock advances only on explicit fixture
controls. Watchdogs use real monotonic time. Reader/cutover/unload tests hold an
actual native query gate and probe the real SQLite ownership lock.

`tests/fixtures/server.py` exposes only loopback HTTP on an ephemeral port. The
fixture process installs `HostIsolation`, with a required ownership marker,
owned writes, approved loopback connections and exact guard-child commands.
An explicit `--artifacts` must already be an independent marked report directory;
the server validates ownership, symlinks and coverage paths before any write.
The clients retain subprocess ownership through startup and their outermost
cleanup, wait for exit and escalate when needed; forced or nonzero exits fail.
Runtime close marks success only after actual unload and adapter cleanup. It
shares an in-flight unload across callers and explicitly retains a failure;
cancelling one caller does not cancel the owned unload.
Negative subprocess probes check external files/URIs, `dir_fd`, symlinks, SQLite
ATTACH bindings/cursors/cache reuse/scripts, device paths, sockets, processes,
environment inheritance and tampered recovery paths. These Python audit hooks
are an accidental-access defense for our test processes, not kernel isolation
against malicious native code or concurrent path replacement.

The browser imports the actual `src/index.tsx`, pages, queries, state and bridges.
Only native Decky/Steam widgets, routing/events/settings and metadata are replaced.
The test build changes the single Decky artwork origin to the fixture's origin;
it fails if that known boundary changes. Visibility, navigator language and Date
are owned by the synthetic host. Browser CI rejects other network origins.
Native focus traversal, physical input/haptics, actual systemd/DBus/hardware,
suspend/charge/uninstall acceptance and the observed real-Deck stop timeout still
need native/device verification; fixture success is not evidence of those results.

The outer runner retains its execution state while its app iframe actually
reloads. Clearing tests use temporary data, retain a pending ID before deletion,
lose response/event delivery, reconcile receipts without resubmission and test
unknown-result blocking/abandonment. Never point this transport at a real plugin.

## Reports and gates

Each invocation gets a run ID. Owned `test-results/*-<run-id>-*` directories retain
unit summaries, fixture logs, RPC metadata, E2E results and raw parent/backend/
guard coverage. CI captures a screenshot and trace on browser failure. Coverage
outputs live in `coverage/python/<run-id>`, `coverage/browser/<run-id>` and
`coverage/unit-frontend/<run-id>`. CI uploads fixture reports, never a user's DB,
Steam directory, real plugin settings, browser profile or credentials.

`tests/coverage-thresholds.json` gates the shipped Python host, Rust default-feature
production lines/branches, and browser production lines/branches. The former Python
business modules are still reported as reference-test coverage. Each invocation
requires both native unit/guard and actual native RPC execution, real zero exits,
and matching binary hashes; reference execution cannot replace the native sources. `tests/browser/cases.json` independently lists
the required complete browser plan. Update it when adding or renaming a scene;
self-reported counts alone cannot pass the gate. Browser coverage includes every production
TS/TSX module except type declarations and locale data. Locale key/placeholder
parity is unit-tested. Coverage identifies unexecuted branches; it does not imply
all input combinations or physical environments were tested.

## Coverage inventory

The inventory check fails when a new production module lacks an entry here.
Update this mapping together with a meaningful regression and its fixture when
adding a module, RPC or page. Add failure/empty/loading/retry/reload assertions
where they affect behavior; avoid counts-only tests and implementation mirrors.

| Module | Regression location | Behavior |
|---|---|---|
| `backend-rs/src/lib.rs`, `backend-rs/src/main.rs`, `backend-rs/src/server.rs`, `backend-rs/src/engine.rs`, `backend-rs/src/controllers.rs` | `tests/test_plugin_lifecycle.py`, `tests/browser/suite.ts` | Native entry, bounded IPC, actual RPCs, sampling, queries, cutover and unload |
| `backend-rs/src/sailing.rs`, `backend-rs/src/fan.rs`, `backend-rs/src/fan_bus.rs` | Native controller contracts and existing lifecycle/page tests | Hysteresis, leases, native/external precedence, owned restoration and surviving guards |
| `backend-rs/src/model.rs`, `backend-rs/src/metrics.rs`, `backend-rs/src/telemetry.rs`, `backend-rs/src/power_flow.rs`, `backend-rs/src/power_info.rs`, `backend-rs/src/topology.rs`, `backend-rs/src/bluetooth.rs`, `backend-rs/src/hid_watch.rs`, `backend-rs/src/gamepad_tester.rs`, `backend-rs/src/mqtt.rs`, `backend-rs/src/ha_bridge.rs` | Native tests and real RPC fixtures | ABI/units, discontinuities, missing sensors, flow, power info, lock-free USB-C/storage/network topology, 4-tier Bluetooth battery/audio and non-grabbing Steam Deck hidraw watch |
| `backend-rs/src/storage.rs`, `backend-rs/src/recorder.rs`, `backend-rs/src/history.rs`, `backend-rs/src/attribution.rs`, `backend-rs/src/charging.rs`, `backend-rs/src/health.rs` | Native SQLite tests and existing lifecycle/page tests | Migration, quota, sessions, stream queries, capped plots, energy and calendar history |
| `backend-rs/src/cloud_gateway.rs`, `backend-rs/src/diagnostics.rs`, `backend-rs/src/ed25519.rs`, `backend-rs/src/updater.rs` | `backend-rs/src/cloud_gateway.rs`, `backend-rs/src/diagnostics.rs`, `backend-rs/src/ed25519.rs`, `backend-rs/src/updater.rs`, `tests/test_native_host.py`, `tests/browser/suite.ts` | Anonymous Opt-Out version/hardware telemetry heartbeat, one-click sanitized diagnostics upload, LAN QR micro-page, RFC 8032 Ed25519 verification, multi-source signed updater and atomic rollback |
| `backend-rs/src/device_registry.rs` | `tests/device_replay.test.mjs`, `tests/diag_triage_pipeline.test.mjs`, `tests/diag_cloud_sweep.test.mjs` | Centralized handheld DMI registry, isolated capability strategies, run-bound multi-device fixture replay lock and cloud disposition ledger sweep |
| `backend-rs/src/data_storage.rs`, `backend-rs/src/storage_operations.rs`, `backend-rs/src/icons.rs`, `backend-rs/src/games.rs`, `backend-rs/src/system.rs`, `backend-rs/src/util.rs` | Native tests and existing lifecycle/page tests | Filesystem boundaries, locks, receipts, icon cache, process identity and bounded commands |
| `backend-rs/src/native_tests.rs`, `backend-rs/src/data_native_tests.rs`, `backend-rs/src/controller_native_tests.rs` | Native harness (excluded from production mapping) | Behavior contracts and independent OS-boundary probes |
| `main.py` | `tests/test_plugin_lifecycle.py` | Real startup, all RPC contract, worker faults, query draining, lock retention, clearing/replay/restart/unload |
| `py_modules/attribution.py` | `tests/test_recorder.py` | CPU/GPU attribution, overlap, missing/reset counters |
| `py_modules/battery_health.py` | `tests/test_battery_health.py` | Daily persistence, units, invalid observations, >100% |
| `py_modules/data_storage.py` | `tests/test_data_storage.py` | Categories, no-follow traversal, ownership/mount/alias checks and failure preservation |
| `py_modules/fan_control.py` | `tests/test_plugin_lifecycle.py` | Automatic/maximum facade, failure, restoration and unload |
| `py_modules/fan_worker.py` | `tests/test_fan_control.py`, `tests/test_fan_system.py`, `tests/test_fan_worker_lifecycle.py` | Ownership, DBus peer protocol, subprocess drain, worker lifecycle/recovery |
| `py_modules/game_icons.py` | `tests/test_game_icons.py` | Accounts/AppIDs, formats, source selection, archive/revision/source loss |
| `py_modules/games.py` | `tests/test_recorder.py`, `tests/test_sources.py` | Discovery, identity, metadata and process counters |
| `py_modules/power_flow.py` | `tests/test_power_flow.py` | Direction, coherence, component totals and invalid input |
| `py_modules/power_info.py` | `tests/test_power_info.py` | Battery/thermal/PD details, refresh, charge estimates |
| `py_modules/recorder.py` | `tests/test_recorder.py`, `tests/test_retention.py` | Sessions, charging, ranges/paging, gaps, energy and quota |
| `py_modules/sailing.py` | `tests/test_sailing.py`, `tests/test_fixture_isolation.py` | Hysteresis, native precedence, sleep/leases and isolated independent recovery |
| `py_modules/storage.py` | `tests/test_storage_migration.py`, `tests/test_retention.py` | Typed migration, backups, atomic cutover, full/corrupt/future schemas and quota |
| `py_modules/storage_operations.py` | `tests/test_data_storage.py`, `tests/test_plugin_lifecycle.py` | Durable identities, partial/interrupted outcomes and lost-result restart |
| `py_modules/telemetry.py` | `tests/test_telemetry.py` | ABI, units, discovery, missing/ambiguous/invalid sensors and fallback |
| `src/backend.ts` | `tests/test_plugin_lifecycle.py`, `tests/browser/suite.ts` | Exact public RPC contract and actual transport |
| `src/batteryHealth.ts` | `tests/battery_health.test.mjs` | Calendar spacing/ranges, gaps and above-design values |
| `src/BatteryHealthChart.tsx` | `tests/browser/suite.ts` | All ranges, readings/cursor, fixed plot height |
| `src/BatteryTimeline.tsx` | `tests/browser/suite.ts` | Ranges, hardware traces, event/detail navigation, responsive aligned summary |
| `src/components.tsx` | `tests/frontend_state.test.mjs`, `tests/browser/suite.ts` | Missing vs zero, units/duration/reasons, statuses/retry and legends |
| `src/data.ts` | `tests/browser/suite.ts` | Snapshot/query lifecycle, visibility, stale invalidation, retry and reload |
| `src/effectRuntime.ts`, `src/liveRuntime.ts` | `tests/qam_hardware_state.test.mjs`, `tests/browser/suite.ts` | Effect-TS visibility-scoped QAM fibers, acquireRelease HID watch cleanup, epoch guards and SubscriptionRefs |
| `src/displaySemantics.ts` | `tests/frontend_state.test.mjs` | Raw power boundaries and distinct hardware traces |
| `src/ExplanationPage.tsx` | `tests/browser/suite.ts` | Settings-internal help guide and return focus to Settings |
| `src/FanControl.tsx`, `src/fanUiState.ts` | `tests/fan_ui_state.test.mjs`, `tests/browser/suite.ts` | Attribution-aligned tab lock, inline notice banner, cross-surface status parity, passive conflict toast suppression and preemption notification |
| `src/FullPage.tsx` | `tests/browser/suite.ts` | Page composition, readings/statuses and error recovery |
| `src/GameHistory.tsx` | `tests/browser/suite.ts` | Compact game library, whole-device runtime/power sorting, combined System/APU/Peripheral trace, sessions/detail and empty history |
| `src/GameIcon.tsx` | `tests/browser/suite.ts` | Actual displayed/archive/fallback image lifecycle |
| `src/gamePresentation.ts` | `tests/game_presentation.test.mjs` | Shortcut IDs, native names/artwork and account scope |
| `src/i18n.ts` | `tests/frontend_state.test.mjs`, `tests/browser/suite.ts` | Catalog parity, six languages, persistence and local reset |
| `src/iconCache.ts` | `tests/icon_cache.test.mjs`, `tests/storage_clear.test.mjs` | Shared writes, retry and pre-clear generation rejection |
| `src/index.tsx` | `tests/browser/suite.ts` | QAM/full routing, every page, back/help/keyboard cancel and teardown |
| `src/LicensesPage.tsx` | `tests/browser/suite.ts` | Settings separation, groups, source action and original full documents |
| `src/nativeCompat.ts` | `tests/native-compat.test.mjs`, `tests/browser/suite.ts` | Decky Loader v3/v4 composition hook fallback and ESteamUISound nav audio resolution |
| `src/LocaleFlags.tsx` | `tests/browser/suite.ts` | Six locale actions and real frontend reload |
| `src/PowerInfoPage.tsx` | `tests/browser/suite.ts` | Power/health data, controls, query error/retry |
| `src/powerStatus.ts` | `tests/frontend_state.test.mjs` | Freshness/future timestamps, charging/full/unavailable estimates and age |
| `src/QamChargeLimit.tsx`, `src/useEditHoldSync.ts` | `tests/frontend_state.test.mjs`, `tests/browser/suite.ts` | Edit-hold draft/pending state machine, millisecond poll-flush barrier, and native charge-limit slider sync |
| `src/QamFanCurve.tsx` | `tests/browser/suite.ts` | Live fan chart/readings and missing/unavailable fan state |
| `src/qamHardwareState.ts` | `tests/qam_hardware_state.test.mjs` | 4-dim USB-C/BT/TF layout derivation, 45-degree cone spatial navigation and micro-graphic scales |
| `src/gamepadTesterState.ts` | `tests/gamepad_tester_state.test.mjs` | Stick deadzone/circularity error math, pad trails, button checklists, IMU tilt and dual-exit lock hold state |
| `src/deviceVisualProfile.ts` | `tests/device_visual_profile.test.mjs` | DMI model classification, MSI Claw A1M dual-fan orthographic X-ray geometry, generic handheld wireframe fallback and null battery thermal degradation |
| `src/devPreview.ts` | `tests/dev_preview.test.mjs`, `tests/dev_preview_parity.test.mjs`, `tests/test_packaging.py`, `tests/browser/suite.ts` | Compile-time/dev-host gated handheld UI preview presets, null battery temperature masking, read-only fan state and release packaging sentinel guard |
| `src/QamHardwareStage.tsx` | `tests/browser/suite.ts` | Rigid-body matte deck WebP layers, isolated thermal clouds, spring reticle and imperative HID overlay |
| `src/QamDetailSheet.tsx` | `tests/browser/suite.ts` | Focused part detail sheet, single-owner Sankey, charge limit, fan control and micro-graphic device lists |
| `src/rightStickScroll.ts` | `tests/right_stick_scroll.test.mjs`, `tests/browser/suite.ts` | Focus-aware nested scroll container resolution, single-screen game list fallback, and velocity-damped right-stick scrolling across QAM and full-page views |
| `src/QamSummary.tsx` | `tests/browser/suite.ts` | Interactive hardware stage, detail sheet, inline charge limit, 24h curve and bottom nav strip with expandable flag language tray |
| `src/sailing.ts` | `tests/browser/suite.ts`, `tests/idle_zero_overhead.test.mjs` | Native synchronization, mode changes, idle zero-timer sleep and 8s NATIVE_LEASE keepalive |
| `src/SailingControl.tsx` | `tests/browser/suite.ts` | Enable/disable and owned fixture charge restoration |
| `src/SessionDetail.tsx` | `tests/browser/suite.ts` | Real session data/chart, origin and return |
| `src/storageBridge.ts` | `tests/browser/suite.ts` | Persisted pending startup reconciliation and read-only recovery |
| `src/storageChanges.ts` | `tests/storage_clear.test.mjs`, `tests/browser/suite.ts` | Cache/selection/preference invalidation, preserve unrelated keys |
| `src/storageOperations.ts` | `tests/storage_operations.test.mjs` | Lost response/event, unknown/partial results, local persistence and replay |
| `src/StorageUsage.tsx` | `tests/browser/suite.ts` | Five categories, confirmation/cancel, all clears, errors/retry and unknown-result blocking |
| `src/timelineEvents.ts` | `tests/browser/suite.ts` | Game/supply/gap events and session selection |
| `src/TemperaturePage.tsx` | `tests/browser/suite.ts` | Hardware X-Ray view: live cutaway, APU/USB-C/fan probes, four temperature traces, shared cursor and gap/restart layout |
| `src/steamDeckVectorArt.ts` | `tests/browser/suite.ts` | Valve 2022 CAD exterior silhouette, STL side trigger, and DualSense/external gamepad vector geometry |
| `src/controllerBrandIcons.tsx` | `tests/gamepad_tester_state.test.mjs`, `tests/browser/suite.ts` | Brand detection and mini/stage controller SVG badges for QAM Bluetooth/USB device views |
| `src/SteamControllerStage.tsx` | `tests/browser/suite.ts` | Bespoke Valve Steam Controller vector stage (2026 modern dual-TMR/angled-trackpad & 2015 classic dual-circle layouts) |
| `src/GamepadTesterPage.tsx` | `tests/browser/suite.ts` | Standalone controller tester: Steam Deck + external controllers, sticks/deadzone/circularity, dual/single touchpad, gyro/polling, rumble and touch+combo lock guard |
| `src/haMqttState.ts` | `tests/ha_mqtt_state.test.mjs` | Home Assistant MQTT draft validation, password keep/clear payload building, dirty state and badge tone mapping |
| `src/HaMqttSettings.tsx` | `tests/browser/suite.ts` | Settings page Home Assistant MQTT card: LAN broker configuration, test connection, opt-in game activity privacy toggle and non-echoing password handling |
| `src/TimeSeriesChart.tsx` | `tests/browser/suite.ts` | Responsive chart, traces, cursor/events, finite paths and legend |
| `src/qrCode.ts` | `tests/qr_code.test.mjs`, `tests/browser/suite.ts` | Dependency-free ISO/IEC 18004 Byte-mode QR matrix and SVG path generation |
| `src/UpdateDiagnostics.tsx` | `tests/browser/suite.ts` | Settings updater, custom mirror config, diagnostic report export, LAN/email QR codes and feedback UI |
| `src/viewState.ts` | `tests/frontend_state.test.mjs` | Back origins, focus, licenses, ranges and removed-history selections |

The runtime ZIP excludes this harness and its dependencies. The matching source
ZIP includes these tests, HTML/TSX adapters, scripts, requirements and this guide;
coverage output, browser downloads, venvs, logs and databases stay excluded.
