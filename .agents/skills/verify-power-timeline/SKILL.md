---
name: verify-power-timeline
description: Own Power Timeline verification on every change. Select user journeys for Quick Access, history, storage, Sailing Mode and fan control; run existing isolated regressions and verify runtime/source archives before delivery.
---

# Verify Power Timeline

Run from the repository root. Choose journeys in the [feature map](features/README.md) before editing. [TESTING.md](../../../TESTING.md) owns toolchain setup, fixture architecture, coverage and the embedded-browser alternative.

## Launch

- For a narrow change, run the feature recipe's targeted tests. For a change that crosses host, RPC, persistence or UI boundaries, or a complete verification pass, run `pnpm test`. This builds and drives the real plugin UI, thin Python host and Rust backend against a disposable synthetic Deck, with no manual browser steps.
- For an interactive diagnosis, run the embedded-browser sequence from TESTING.md in one checkout and use one fresh run ID (1–64 ASCII letters or digits). Use the same ID for units, browser and coverage, with no source edits between phases. Running `pnpm test:e2e` or `pnpm test:e2e:serve` alone does not establish the same-run native proof required by the server.
- A delivery also runs `pnpm package` and `pnpm test:sources` after the full suite. Check runtime/source member hashes, absence of tests and caches in the runtime ZIP, and exact ZIP sizes when size changes. Use CI evidence for the precise commit when available; local results and current CI are separate.

## Doctor

The standard driver checks owned ephemeral `127.0.0.1` readiness before opening the page. The fixture verifies the matched Rust identity and sealed execution object before it publishes readiness. For a detached browser pass, check the printed `server.json` against this run's `.run.json` (run ID/owner through the manifest, instance and source fingerprint), then GET that loopback URL's `/fixture/state`: expect `backend: "rust"`, a native PID, and `stopping: false`. The first QAM snapshot in `tests/browser/suite.ts` then establishes usable data. On failure read this run's `server.log`, `supervisor.log` and `driver-failure.json` if present; return to a known fixture state or launch a fresh owned run before driving again.

## Drive and evidence

1. Follow the mapped user entry and verify both the visible result and the mapped side effect. The browser plan (`tests/browser/cases.json`) and driver (`tests/browser/suite.ts`) are the runnable recipes. Keep normal, cancellation, error and recovery cases for the behavior in scope. Keep state models as supplementary checks for order-sensitive bugs.
2. Retain the commit/diff, command and run ID, case results, relevant UI/RPC evidence, and the shutdown receipt under `test-results/`. Match `e2e-result.json`, `server-cleanup.json`, and `fixture-exit.json` to the same run and instance; use the existing coverage reporters for acceptance. A green scenario with a failed or missing exit receipt does not pass the run. Capture a screenshot with build/device context for real on-device layout claims.
3. Prove Steam focus, physical controls, suspend/resume, power/thermal behavior and other native-only cases on an authorized Deck when relevant and available. Use `steam-deck-shortcuts` for remote verification. Verify destructive paths and injected faults only on synthetic data. Report exact missing device prerequisites or failing cases; finish the rest without handing the checklist to the user.

## Cleanup

The standard driver stops its own fixture and validates zero exit without escalation. For a detached browser run, POST `{}` to `/fixture/shutdown` on the checked loopback URL (also on failure), verify the supervisor receipt and that the owned synthetic root is gone, and close the fixture tab. If shutdown fails, follow the owned supervisor path and record the failure. Keep evidence after cleanup. Never stop a shared or production instance to clean up a test.

## Maintain

Follow `maintain-verification-skill` to audit drift: review every feature against source, then drive all journeys on the same healthy fixture; add device evidence where the claim needs it. Keep corrections to recipes and harness separate from product defects. When changing a feature, keep its recipe and executable assertions in sync. Reuse existing runners and retain diagnostics rather than relaxing gates to pass.
