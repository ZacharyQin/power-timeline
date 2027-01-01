#!/usr/bin/env python3
"""Deterministic self-audit engine for Power Timeline diagnostic bundles (PT-XXXX-XXXX or local JSON)."""
from __future__ import annotations

import argparse
import importlib.util
import json
import pathlib
import re
import sys
import urllib.parse
from typing import Any

ROOT = pathlib.Path(__file__).resolve().parents[1]
GROUND_TRUTH_PATH = ROOT / "tests" / "fixtures" / "hardware_ground_truth.json"

CRITICAL_TRUNCATED_SECTIONS = frozenset({
    "sysfs_tree",
    "gpu_metrics_raw",
    "evdev_hidraw",
    "evdev",
    "hidraw",
    "iio_imu",
    "inputplumber_maps",
    "input_and_imu",
    "usb_devices",
    "writable_nodes",
    "device_capabilities",
    "dbus_probes",
    "bug_troubleshooting",
    "gamepads",
    "plugin_state",
    "platform",
    "cpu_core_ids",
    "cores_w",
    "services",
    "header_fields",
})
CRITICAL_TRUNCATED_CATEGORIES = frozenset({
    "power_supply",
    "hwmon",
    "thermal",
    "drm",
    "gpu_metrics_raw",
    "powercap",
    "typec",
})
MAX_SINGLE_SESSION_HEALTH_WRITES = 4


def load_fetch_module():
    spec = importlib.util.spec_from_file_location("fetch_diag", ROOT / "scripts" / "fetch-diag.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def load_diagnostic_document(target: str, env_file: pathlib.Path | None = None) -> tuple[dict[str, Any], pathlib.Path]:
    candidate_path = pathlib.Path(target)
    if candidate_path.is_file():
        return json.loads(candidate_path.read_text(encoding="utf-8")), candidate_path
    if re.fullmatch(r"PT-[A-Z0-9]{4}-[A-Z0-9]{4}", target.strip().upper()):
        code = target.strip().upper()
        fetch_mod = load_fetch_module()
        base_url, token = fetch_mod.load_credentials(env_file or fetch_mod.DEFAULT_ENV_FILE)
        raw = fetch_mod.api_get(base_url, token, f"/v1/admin/diagnostics/{urllib.parse.quote(code)}")
        out_path = pathlib.Path(f"/tmp/pt-diag-{code}.json")
        doc = json.loads(raw)
        out_path.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        return doc, out_path
    raise FileNotFoundError(f"Target {target!r} is neither an existing JSON file nor a PT-XXXX-XXXX code")


def load_known_boards() -> dict[str, dict[str, Any]]:
    if not GROUND_TRUTH_PATH.is_file():
        raise FileNotFoundError(f"Required hardware ground-truth manifest missing: {GROUND_TRUTH_PATH}")
    raw = json.loads(GROUND_TRUTH_PATH.read_text(encoding="utf-8"))
    table: dict[str, dict[str, Any]] = {}
    for item in raw.get("devices", []):
        variant = item.get("variant", "generic_handheld")
        is_deck = bool(item.get("is_steam_deck", variant.startswith("steam_deck")))
        chords = list(item.get("handled_chords", []))
        for token in item.get("dmi_tokens", []):
            table[token.lower()] = {
                "rust_device_id": item.get("rust_device_id"),
                "canonical_model": item.get("canonical_model"),
                "variant": variant,
                "is_deck": is_deck,
                "chords": chords,
                "physical_cores": item.get("physical_cores"),
                "series_cells": item.get("series_cells"),
                "rear_button_count": item.get("rear_button_count"),
                "is_slotless": item.get("is_slotless"),
            }
    return table


def match_known_board(dmi: dict[str, Any], known: dict[str, dict[str, Any]]) -> dict[str, Any] | None:
    haystack = " ".join(
        str(dmi.get(k) or "") for k in ("board_name", "product_name", "product_family")
    ).lower()
    if not haystack.strip():
        return None
    # Match longest token first so "rog xbox ally x" / "rc73xa" wins over shorter substrings
    for tok in sorted(known.keys(), key=len, reverse=True):
        if tok in haystack:
            return known[tok]
    return None


def parse_kv_summary(text: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for token in (text or "").split():
        if "=" in token:
            k, v = token.split("=", 1)
            out[k] = v
    return out


def popcount_hex(hex_str: str | None) -> int | None:
    if not hex_str or not hex_str.startswith("0x"):
        return None
    try:
        return bin(int(hex_str, 16)).count("1")
    except ValueError:
        return None


def audit_bundle(doc: dict[str, Any]) -> dict[str, Any]:
    findings: list[dict[str, Any]] = []
    platform = doc.get("platform") or {}
    dmi = platform.get("dmi") or {}
    sysfs = doc.get("sysfs_tree") or {}
    caps = doc.get("device_capabilities") or {}
    pstate = doc.get("plugin_state") or {}
    trouble = doc.get("bug_troubleshooting") or {}
    topo = pstate.get("hardware_topology") or {}
    usb_c = topo.get("usb_c") or {}
    power_summary = pstate.get("power_summary") or {}
    db = trouble.get("database") or {}
    fe = trouble.get("frontend") or {}
    rendered = (fe.get("frontend_probe") or {}).get("rendered_state") or {}

    known_boards = load_known_boards()
    matched_board = match_known_board(dmi, known_boards)

    def add(rule_id: str, severity: str, message: str, evidence: dict[str, Any], suspected_files: list[str]) -> None:
        findings.append({
            "rule_id": rule_id,
            "severity": severity,
            "message": message,
            "evidence": evidence,
            "suspected_files": suspected_files,
        })

    # ANOM-TRUNC-00: Truncated critical hardware sections or sysfs categories cannot be certified CLEAN
    truncated_sections = [str(s) for s in (doc.get("truncated_sections") or []) if s]
    truncated_categories = [str(c) for c in (doc.get("truncated_categories") or []) if c]
    sysfs_truncated_flag = doc.get("sysfs_truncated") is True
    critical_dropped = sorted(
        {s for s in truncated_sections if s in CRITICAL_TRUNCATED_SECTIONS}
        | {f"sysfs:{c}" for c in truncated_categories if c in CRITICAL_TRUNCATED_CATEGORIES or sysfs_truncated_flag}
        | ({"sysfs:truncated"} if sysfs_truncated_flag and not truncated_categories else set())
    )
    insufficient_evidence = len(critical_dropped) > 0
    if insufficient_evidence:
        add(
            "ANOM-TRUNC-00",
            "ERROR",
            f"INSUFFICIENT_EVIDENCE: Diagnostic bundle truncated critical hardware section(s) ({', '.join(critical_dropped)}); cannot certify CLEAN",
            {
                "status": "INSUFFICIENT_EVIDENCE",
                "truncated_sections": truncated_sections,
                "truncated_categories": truncated_categories,
                "critical_dropped": critical_dropped,
            },
            ["backend-rs/src/diagnostics.rs"],
        )

    # Build USB fixed lookup
    usb_devices = caps.get("usb_devices") or []
    fixed_vid_pids: set[tuple[str, str]] = set()
    fixed_nodes: set[str] = set()
    non_fixed_external_usb = 0
    for u in usb_devices:
        is_fixed = bool(u.get("is_internal_fixed")) or str(u.get("removable") or "").strip() == "fixed"
        vid = str(u.get("vid") or "").lower()
        pid = str(u.get("pid") or "").lower()
        node = str(u.get("node") or "")
        dev_cls = str(u.get("device_class") or "").lower()
        if is_fixed:
            if vid and pid:
                fixed_vid_pids.add((vid, pid))
            if node:
                fixed_nodes.add(node)
        elif dev_cls != "09":
            non_fixed_external_usb += 1

    supply = pstate.get("supply")
    peripherals = usb_c.get("peripherals") or []
    leaked_fixed = [
        p for p in peripherals
        if (str(p.get("vid") or "").lower(), str(p.get("pid") or "").lower()) in fixed_vid_pids
        or str(p.get("usb_path") or "") in fixed_nodes
    ]
    if leaked_fixed:
        add(
            "ANOM-USB-01",
            "ERROR",
            "Internal fixed motherboard USB device leaked into external USB-C peripherals list",
            {"supply": supply, "leaked_peripherals": leaked_fixed},
            ["backend-rs/src/topology.rs"],
        )
    if supply == "battery" and usb_c.get("is_reverse_power") is True and non_fixed_external_usb == 0:
        has_active_source_partner = any(
            k.startswith("class/typec/") and "-partner/" in k for k in sysfs.keys()
        )
        if not has_active_source_partner:
            add(
                "ANOM-USB-01",
                "ERROR",
                "Unplugged battery state falsely asserts USB-C reverse 5V power with zero external USB devices",
                {"supply": supply, "usb_c": usb_c},
                ["backend-rs/src/topology.rs", "src/qamHardwareState.ts"],
            )

    # ANOM-USB-02: Direct charger icon suppressed
    if (
        supply == "external"
        and usb_c
        and not (usb_c.get("displays") or [])
        and not usb_c.get("dock_present")
        and len(peripherals) == 0
        and non_fixed_external_usb == 0
        and usb_c.get("is_direct_charger") is False
    ):
        add(
            "ANOM-USB-02",
            "ERROR",
            "External power with zero dock, displays, or external peripherals failed to set is_direct_charger=true",
            {"supply": supply, "usb_c": usb_c},
            ["backend-rs/src/topology.rs", "src/qamHardwareState.ts"],
        )

    # ANOM-APU-03: Distinguish physical_cores vs last-frame active_cores (C6 sleep allowed!) vs
    # union popcount(v3_observed_nonzero_mask) vs actual power_flow.cores_w length!
    phys_cores = platform.get("physical_cores")
    power_flow = power_summary.get("power_flow") if isinstance(power_summary.get("power_flow"), dict) else {}
    flow_cores = power_flow.get("cores_w") if isinstance(power_flow.get("cores_w"), list) else None

    reported_flow_len_mismatch = False
    expected_core_slots = phys_cores if isinstance(phys_cores, int) and phys_cores > 0 else None
    if expected_core_slots is not None and flow_cores is not None:
        if len(flow_cores) != expected_core_slots:
            reported_flow_len_mismatch = True
            add(
                "ANOM-APU-03",
                "ERROR",
                f"Backend power_flow.cores_w length ({len(flow_cores)}) mismatches platform.physical_cores ({expected_core_slots})",
                {"physical_cores": phys_cores, "power_flow_cores_w_len": len(flow_cores), "cores_w": flow_cores},
                ["backend-rs/src/telemetry.rs", "backend-rs/src/metrics.rs"],
            )

    for key, val in sysfs.items():
        if key.endswith("/gpu_metrics.decoded") and isinstance(val, str) and isinstance(phys_cores, int) and phys_cores > 0:
            kv = parse_kv_summary(val)
            active_cores = int(kv["active_cores"]) if kv.get("active_cores", "").isdigit() else None
            union_bits = popcount_hex(kv.get("v3_observed_nonzero_mask"))
            last_bits = popcount_hex(kv.get("v3_nonzero_mask"))
            observed_slots = union_bits if union_bits is not None else last_bits
            has_v3_mask = ("v3_observed_nonzero_mask" in kv) or ("v3_nonzero_mask" in kv)

            if observed_slots is not None and observed_slots > phys_cores:
                add(
                    "ANOM-APU-03",
                    "ERROR",
                    f"Observed non-zero v3 core slot count ({observed_slots}) exceeds physical_cores ({phys_cores})",
                    {"physical_cores": phys_cores, "observed_nonzero_slots": observed_slots, "gpu_metrics_decoded": val},
                    ["backend-rs/src/metrics.rs", "backend-rs/src/telemetry.rs"],
                )
            elif active_cores is not None and active_cores > phys_cores:
                add(
                    "ANOM-APU-03",
                    "ERROR",
                    f"Decoded gpu_metrics last-frame active_cores ({active_cores}) exceeds platform.physical_cores ({phys_cores})",
                    {"physical_cores": phys_cores, "active_cores": active_cores, "gpu_metrics_decoded": val},
                    ["backend-rs/src/metrics.rs", "backend-rs/src/telemetry.rs"],
                )
            elif not has_v3_mask and active_cores is not None and active_cores != phys_cores:
                # Legacy fixed-array v2.x gpu_metrics (no sparse v3 CCX mask) must match physical_cores
                add(
                    "ANOM-APU-03",
                    "ERROR",
                    f"Legacy gpu_metrics v2 active_cores ({active_cores}) mismatches platform.physical_cores ({phys_cores})",
                    {"physical_cores": phys_cores, "active_cores": active_cores, "gpu_metrics_decoded": val},
                    ["backend-rs/src/metrics.rs"],
                )
            elif (
                not reported_flow_len_mismatch
                and flow_cores is not None
                and ((active_cores or 0) > 0 or (observed_slots or 0) > 0)
                and len(flow_cores) != phys_cores
            ):
                add(
                    "ANOM-APU-03",
                    "ERROR",
                    f"Backend power_flow.cores_w length ({len(flow_cores)}) mismatches platform.physical_cores ({phys_cores}) despite active gpu_metrics cores",
                    {
                        "physical_cores": phys_cores,
                        "last_frame_active_cores": active_cores,
                        "observed_nonzero_slots": observed_slots,
                        "power_flow_cores_w_len": len(flow_cores),
                        "gpu_metrics_decoded": val,
                    },
                    ["backend-rs/src/telemetry.rs"],
                )

    # ANOM-HID-04: InputPlumber chord unhandled
    ip_maps = (caps.get("input_and_imu") or {}).get("inputplumber_maps") or []
    services = doc.get("services") or {}
    ip_active = services.get("inputplumber.service") == "active" or not services
    for m in ip_maps:
        if not ip_active:
            break
        if m.get("parse_error") or ("has_guide_x_chord" in m and m.get("has_guide_x_chord") is None):
            add(
                "ANOM-HID-04",
                "ERROR",
                f"InputPlumber capability map {m.get('file')!r} could not be parsed cleanly ({m.get('parse_error') or 'unknown parse error'}); refusing to silently certify chord absence",
                {"dmi": dmi, "map": m},
                ["backend-rs/src/diagnostics.rs"],
            )
            continue
        has_gx = bool(m.get("has_guide_x_chord"))
        chords = m.get("active_chords") or []
        if has_gx and (matched_board is None or "Guide+North" not in matched_board.get("chords", [])):
            add(
                "ANOM-HID-04",
                "ERROR",
                "InputPlumber capability map emits Guide+North chord, but board is not registered for CC chord folding",
                {"dmi": dmi, "map": m},
                ["backend-rs/src/device_registry.rs", "backend-rs/src/hid_watch.rs", "src/GamepadTesterPage.tsx"],
            )
        elif chords and matched_board is not None and not matched_board.get("chords"):
            add(
                "ANOM-HID-04",
                "WARN",
                "InputPlumber map defines multi-button chords not yet registered in hardware ground truth",
                {"dmi": dmi, "map": m},
                ["backend-rs/src/hid_watch.rs", "tests/fixtures/hardware_ground_truth.json"],
            )

    # ANOM-UCSI-05: Offline UCSI stale PD leak & contradictory power_summary.estimate state
    adapter_info = (
        power_summary.get("adapter")
        if isinstance(power_summary.get("adapter"), dict) and power_summary.get("adapter")
        else (power_summary.get("pd_contract") if isinstance(power_summary.get("pd_contract"), dict) else {})
    )
    if supply == "battery" and (
        adapter_info.get("protocol") is not None
        or adapter_info.get("current_a") is not None
        or adapter_info.get("voltage_v") is not None
    ):
        add(
            "ANOM-UCSI-05",
            "ERROR",
            "Battery discharge state leaked non-null adapter PD contract from offline UCSI/hwmon node",
            {"supply": supply, "adapter": adapter_info},
            ["backend-rs/src/power_info.rs", "backend-rs/src/topology.rs"],
        )

    estimate_info = (
        power_summary.get("estimate")
        if isinstance(power_summary.get("estimate"), dict) and power_summary.get("estimate")
        else (power_summary.get("charge_estimate") if isinstance(power_summary.get("charge_estimate"), dict) else {})
    )
    if estimate_info:
        est_status = str(estimate_info.get("status") or "").lower()
        est_secs = estimate_info.get("seconds")
        bat_state_lc = str(pstate.get("battery_state") or power_summary.get("battery_state") or "").strip().lower()
        is_discharging_or_noncharging = (
            supply == "battery" or bat_state_lc in ("discharging", "full", "not charging")
        )
        if is_discharging_or_noncharging and (
            est_status == "available" or (isinstance(est_secs, (int, float)) and est_secs > 0)
        ):
            add(
                "ANOM-UCSI-05",
                "ERROR",
                f"Non-charging power state (supply={supply!r}, battery_state={bat_state_lc!r}) leaked active charge time-to-full estimate (status={est_status!r}, seconds={est_secs!r})",
                {"supply": supply, "battery_state": bat_state_lc, "estimate": estimate_info},
                ["backend-rs/src/power_info.rs"],
            )
        elif est_status == "available" and not (isinstance(est_secs, (int, float)) and est_secs > 0):
            add(
                "ANOM-UCSI-05",
                "ERROR",
                f"power_summary.estimate reported status='available' without positive seconds ({est_secs!r})",
                {"supply": supply, "battery_state": bat_state_lc, "estimate": estimate_info},
                ["backend-rs/src/power_info.rs"],
            )

    # ANOM-PAD-06: Internal gamepad deduplication & mandatory presence on known handhelds
    # Even if external Bluetooth/USB gamepads are attached, a known handheld MUST expose its 1 internal controller,
    # and len(gamepads) == 0 on a known handheld is ALWAYS an ERROR!
    if matched_board is not None and "gamepads" in trouble and isinstance(trouble.get("gamepads"), list):
        gamepads = trouble["gamepads"]
        internals = [g for g in gamepads if g.get("transport") == "internal"]
        if len(gamepads) == 0:
            add(
                "ANOM-PAD-06",
                "ERROR",
                f"Known handheld ({matched_board['variant']}) discovered 0 gamepads (built-in handheld controller missing)",
                {"dmi": dmi, "matched_variant": matched_board["variant"], "gamepads": gamepads},
                ["backend-rs/src/gamepad_tester.rs", "backend-rs/src/device_registry.rs"],
            )
        elif len(internals) != 1:
            add(
                "ANOM-PAD-06",
                "ERROR",
                f"Expected exactly 1 internal handheld controller on {matched_board['variant']} (even with external controllers connected), found {len(internals)}",
                {"dmi": dmi, "matched_variant": matched_board["variant"], "gamepads": gamepads},
                ["backend-rs/src/gamepad_tester.rs"],
            )
        else:
            internal_pad = internals[0]
            pad_model = internal_pad.get("handheld_model")
            pad_kind = internal_pad.get("kind")
            if matched_board["is_deck"]:
                if pad_kind != "steam_deck":
                    add(
                        "ANOM-PAD-06",
                        "ERROR",
                        f"Steam Deck internal controller missing or misclassified kind={pad_kind!r} (expected 'steam_deck')",
                        {"dmi": dmi, "matched_variant": matched_board["variant"], "internal_gamepad": internal_pad},
                        ["backend-rs/src/gamepad_tester.rs"],
                    )
                elif pad_model != "steam_deck":
                    add(
                        "ANOM-PAD-06",
                        "ERROR",
                        f"Steam Deck internal controller missing or mismatched handheld_model={pad_model!r} (expected 'steam_deck')",
                        {"dmi": dmi, "matched_variant": matched_board["variant"], "internal_gamepad": internal_pad},
                        ["backend-rs/src/gamepad_tester.rs"],
                    )
            else:
                expected_variant = matched_board["variant"]
                rust_dev_id = matched_board.get("rust_device_id")
                if expected_variant == "generic_handheld":
                    if rust_dev_id in ("MsiClaw7AiPlus", "MsiClawA8"):
                        allowed_models = {"msi_claw_a1m", "generic_handheld"}
                    elif rust_dev_id == "LegionGo2":
                        allowed_models = {"legion_go", "generic_handheld"}
                    else:
                        allowed_models = {"generic_handheld"}
                else:
                    allowed_models = {expected_variant}

                if pad_kind != "handheld_pc":
                    add(
                        "ANOM-PAD-06",
                        "ERROR",
                        f"Non-Deck handheld ({expected_variant}) internal controller missing or misclassified kind={pad_kind!r} (expected 'handheld_pc')",
                        {"dmi": dmi, "matched_variant": expected_variant, "internal_gamepad": internal_pad},
                        ["backend-rs/src/gamepad_tester.rs", "backend-rs/src/device_registry.rs"],
                    )
                elif not isinstance(pad_model, str) or not pad_model.strip() or pad_model not in allowed_models:
                    add(
                        "ANOM-PAD-06",
                        "ERROR",
                        f"Internal handheld controller model ({pad_model!r}) missing or mismatches expected board variant ({sorted(allowed_models)!r})",
                        {"dmi": dmi, "matched_variant": expected_variant, "internal_gamepad": internal_pad},
                        ["backend-rs/src/gamepad_tester.rs", "backend-rs/src/device_registry.rs"],
                    )

    # ANOM-DB-07 & ANOM-DB-08: SQLite cold-start staged copy & per-session battery-health write amplification
    tl_db = db.get("timeline") or {}
    io_stats = db.get("io_stats") or (pstate.get("db_io_stats") or {})
    copied = io_stats.get("last_open_staged_copy_bytes")
    if copied is None:
        copied = io_stats.get("timeline_last_open_staged_copy_bytes")
    if isinstance(copied, int) and copied > 0:
        if not tl_db:
            add(
                "ANOM-DB-07",
                "ERROR",
                f"Timeline DB performed {copied}-byte staged copy on open",
                {"timeline": tl_db, "io_stats": io_stats},
                ["backend-rs/src/storage.rs"],
            )
        elif str(tl_db.get("journal_mode") or "").lower() == "wal" and tl_db.get("auto_vacuum") == 2:
            page_size = int(tl_db.get("page_size") or 4096)
            freelist_bytes = int(tl_db.get("freelist_count") or 0) * page_size
            total_bytes = int(tl_db.get("bytes") or 0)
            if freelist_bytes < max(4 * 1024 * 1024, total_bytes // 4):
                add(
                    "ANOM-DB-07",
                    "ERROR",
                    f"Mature WAL + incremental-vacuum timeline DB performed redundant {copied}-byte staged copy on open",
                    {"timeline": tl_db, "io_stats": io_stats},
                    ["backend-rs/src/storage.rs"],
                )

    bh_db = db.get("battery_health") or {}
    hwrites = io_stats.get("health_writes_count")
    # `health_writes_count` is an in-process AtomicU64 counter for the CURRENT daemon run (not historical lifetime!),
    # so scaling the threshold by historical `daily_rows * 3` masked real per-run write storms on older installs.
    if isinstance(hwrites, int) and hwrites > MAX_SINGLE_SESSION_HEALTH_WRITES:
        add(
            "ANOM-DB-08",
            "ERROR",
            f"BatteryHealth performed {hwrites} SQLite writes in a single daemon session (threshold <= {MAX_SINGLE_SESSION_HEALTH_WRITES}, independent of {int(bh_db.get('daily_rows') or 0)} historical daily_rows)",
            {"battery_health": bh_db, "io_stats": io_stats, "session_write_limit": MAX_SINGLE_SESSION_HEALTH_WRITES},
            ["backend-rs/src/health.rs"],
        )

    # ANOM-CAP-09: Sailing / charge-limit capability mismatch (reads power_summary.battery.* and top-level power_summary.*)
    ps_battery = power_summary.get("battery") if isinstance(power_summary.get("battery"), dict) else {}
    sailing_sup = (
        power_summary.get("sailing_supported")
        if power_summary.get("sailing_supported") is not None
        else ps_battery.get("sailing_supported")
    )
    charge_limit_sup = (
        power_summary.get("charge_limit_supported")
        if power_summary.get("charge_limit_supported") is not None
        else ps_battery.get("charge_limit_supported")
    )
    if matched_board is not None and not matched_board["is_deck"]:
        if sailing_sup is True or rendered.get("sailing_supported") is True:
            add(
                "ANOM-CAP-09",
                "ERROR",
                "Non-Steam-Deck handheld erroneously exposed Deck-only battery sailing capability",
                {"dmi": dmi, "power_summary": power_summary},
                ["backend-rs/src/device_registry.rs", "backend-rs/src/power_info.rs"],
            )
    writable_nodes = caps.get("writable_nodes") or {}
    has_end_threshold = any(
        k.endswith("/charge_control_end_threshold") and isinstance(v, dict) and v.get("exists") is True
        for k, v in writable_nodes.items()
    )
    if has_end_threshold and charge_limit_sup is False:
        add(
            "ANOM-CAP-09",
            "WARN",
            "Kernel sysfs exposes charge_control_end_threshold, yet charge_limit_supported is false",
            {"dmi": dmi, "writable_nodes": writable_nodes},
            ["backend-rs/src/device_registry.rs", "backend-rs/src/power_info.rs"],
        )

    # ANOM-SENS-10: Missing sensor reconciliation against candidate nodes in sysfs_tree
    # Exempts legitimate cold-start `rapl_baseline_pending` when only powercap RAPL energy counters exist
    # (first sample records baseline energy_uj and yields watts on sample >= 2).
    missing_sensors = pstate.get("missing_sensors") or []
    sample_errors = pstate.get("errors") if isinstance(pstate.get("errors"), dict) else {}
    for sensor in missing_sensors:
        candidates: list[str] = []
        if sensor == "fan_rpm":
            candidates = [
                k for k, v in sysfs.items()
                if "/fan" in k and k.endswith("_input") and str(v or "0").strip().isdigit() and int(str(v).strip()) > 0
            ]
        elif sensor in ("battery_percent", "battery_w"):
            candidates = [
                k for k in sysfs.keys()
                if k.startswith("class/power_supply/") and any(k.endswith(s) for s in ("/capacity", "/power_now", "/current_now"))
            ]
        elif sensor == "apu_w":
            gpu_abi_candidates = [
                k for k, v in sysfs.items()
                if k.endswith("/gpu_metrics.header") and "supported_abi=true" in str(v)
            ]
            rapl_candidates = [
                k for k in sysfs.keys()
                if k.startswith("class/powercap/") and k.endswith("/energy_uj")
            ]
            is_legit_rapl_pending = (
                sample_errors.get("apu_w") == "rapl_baseline_pending"
                and len(gpu_abi_candidates) == 0
                and len(rapl_candidates) > 0
            )
            if not is_legit_rapl_pending:
                candidates = gpu_abi_candidates + rapl_candidates
        if candidates:
            add(
                "ANOM-SENS-10",
                "ERROR",
                f"Sensor {sensor!r} reported missing despite candidate nodes present in sysfs_tree",
                {"missing_sensor": sensor, "sensor_error": sample_errors.get(sensor), "candidate_sysfs_nodes": candidates[:8]},
                ["backend-rs/src/telemetry.rs", "backend-rs/src/power_info.rs"],
            )

    # ANOM-UI-11: Runtime errors or rendered_state drift
    fe_errors = fe.get("recent_errors") or []
    engine_errors = {k: v for k, v in (pstate.get("engine_errors") or {}).items() if v is not None}
    if pstate.get("failure") or engine_errors or fe_errors:
        add(
            "ANOM-UI-11",
            "ERROR",
            "Diagnostic bundle contains active backend/engine failures or uncaught frontend errors",
            {
                "failure": pstate.get("failure"),
                "engine_errors": engine_errors,
                "frontend_recent_errors": fe_errors[:5],
            },
            ["backend-rs/src/engine.rs", "src/UpdateDiagnostics.tsx"],
        )
    if rendered.get("has_telemetry") is True:
        bars = rendered.get("core_bars_count")
        raw_cores_cnt = rendered.get("raw_cores_w_count")
        has_live_core_array = (raw_cores_cnt is None and isinstance(bars, int) and bars > 0) or (
            isinstance(raw_cores_cnt, int) and raw_cores_cnt > 0
        )
        if has_live_core_array and isinstance(bars, int) and bars > 0 and isinstance(phys_cores, int) and phys_cores > 0 and bars != phys_cores:
            add(
                "ANOM-UI-11",
                "ERROR",
                f"Live frontend rendered {bars} CPU core bars on a {phys_cores}-physical-core device",
                {"rendered_state": rendered, "physical_cores": phys_cores},
                ["backend-rs/src/metrics.rs", "src/TemperaturePage.tsx"],
            )
        if matched_board is not None and rendered.get("device_variant") not in (
            matched_board["variant"],
            "steam_deck_dark" if matched_board["is_deck"] else matched_board["variant"],
        ):
            add(
                "ANOM-UI-11",
                "ERROR",
                f"Live frontend rendered variant {rendered.get('device_variant')!r}, expected {matched_board['variant']!r}",
                {"rendered_state": rendered, "dmi": dmi},
                ["src/deviceVisualProfile.ts"],
            )

    # ANOM-DMI-12: Unknown motherboard DMI -> G1..G5 onboarding checklist
    has_dmi_id = any(str(dmi.get(k) or "").strip() for k in ("board_name", "product_name"))
    if has_dmi_id and matched_board is None:
        variant = rendered.get("device_variant")
        sev = "ERROR" if (variant and variant != "generic_handheld") else "WARN"
        add(
            "ANOM-DMI-12",
            sev,
            "Unregistered motherboard DMI requires AGENTS.md G1..G5 physical ground-truth onboarding (must stay generic_handheld until verified)",
            {
                "dmi": dmi,
                "physical_cores": phys_cores,
                "rendered_variant": variant,
                "required_gates": ["G1_shell", "G2_bezel_silkscreen_and_paddles", "G3_ports_and_tf_slot", "G4_teardown_fans_battery", "G5_dmi_and_usb_removable"],
            },
            ["tests/fixtures/hardware_ground_truth.json", "backend-rs/src/device_registry.rs", "src/deviceVisualProfile.ts"],
        )

    errors_count = sum(1 for f in findings if f["severity"] == "ERROR")
    warns_count = sum(1 for f in findings if f["severity"] == "WARN")
    status = (
        "INSUFFICIENT_EVIDENCE"
        if insufficient_evidence
        else ("FAILED" if errors_count > 0 else ("WARN" if warns_count > 0 else "CLEAN"))
    )
    return {
        "status": status,
        "insufficient_evidence": insufficient_evidence,
        "device_name": (doc.get("summary") or {}).get("device_name") or dmi.get("product_name") or dmi.get("board_name") or "Unknown",
        "plugin_version": doc.get("plugin_version"),
        "dmi": dmi,
        "supply": supply,
        "matched_variant": matched_board["variant"] if matched_board else "generic_handheld",
        "errors_count": errors_count,
        "warnings_count": warns_count,
        "clean": errors_count == 0 and not insufficient_evidence,
        "findings": findings,
    }


def render_markdown_report(report: dict[str, Any]) -> str:
    dmi = report.get("dmi") or {}
    dmi_summary = " / ".join(
        str(dmi.get(k)) for k in ("sys_vendor", "product_name", "board_name") if dmi.get(k)
    ) or "Unknown DMI"
    lines = [
        f"## Diagnostic Triage Report — {report['device_name']} (`{report['status']}`)",
        "",
        "| Field | Value |",
        "| :--- | :--- |",
        f"| **Status** | `{report['status']}` ({report['errors_count']} error(s), {report['warnings_count']} warning(s)) |",
        f"| **Plugin Version** | `{report.get('plugin_version') or 'unknown'}` |",
        f"| **DMI Identity** | `{dmi_summary}` |",
        f"| **Matched Variant** | `{report['matched_variant']}` |",
        f"| **Power Supply** | `{report.get('supply') or 'unknown'}` |",
    ]
    if report.get("source"):
        lines.append(f"| **Source Bundle** | `{report['source']}` |")
    lines.append("")

    findings = report.get("findings") or []
    if not findings:
        lines.append("### Findings")
        lines.append("- No hardware, sensor, UI-drift, or database anomalies detected.")
        return "\n".join(lines) + "\n"

    lines.append("### Findings")
    lines.append("")
    for idx, item in enumerate(findings, start=1):
        files = ", ".join(f"`{f}`" for f in item.get("suspected_files", []))
        lines.append(f"#### {idx}. `[{item['severity']}]` `{item['rule_id']}` — {item['message']}")
        if files:
            lines.append(f"- **Suspected Files:** {files}")
        lines.append("- **Evidence:**")
        lines.append("```json")
        lines.append(json.dumps(item.get("evidence") or {}, indent=2, ensure_ascii=False))
        lines.append("```")
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", help="Diagnostic code (PT-XXXX-XXXX) or path to diagnostic JSON")
    parser.add_argument("--json", action="store_true", help="Print machine-readable JSON audit report")
    parser.add_argument("--markdown", action="store_true", help="Print Markdown defect sheet for GitHub issues / PRs")
    parser.add_argument("--strict-warn", action="store_true", help="Exit non-zero on WARN findings as well as ERROR")
    parser.add_argument("--out", default="", help="Optional path to write findings (Markdown if --markdown and .md, else JSON)")
    parser.add_argument("--env-file", type=pathlib.Path, default=None)
    args = parser.parse_args()

    doc, source_path = load_diagnostic_document(args.target, args.env_file)
    report = audit_bundle(doc)
    report["source"] = str(source_path)

    if args.out:
        out_p = pathlib.Path(args.out)
        if args.markdown and out_p.suffix.lower() == ".md":
            out_p.write_text(render_markdown_report(report), encoding="utf-8")
        else:
            out_p.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    elif args.markdown:
        print(render_markdown_report(report), end="")
    else:
        status = report["status"]
        print(
            f"[{status}] {report['device_name']} (v{report['plugin_version'] or '?'}, supply={report['supply']}, "
            f"variant={report['matched_variant']}) -> {report['errors_count']} error(s), {report['warnings_count']} warning(s)"
        )
        for item in report["findings"]:
            files = ", ".join(item["suspected_files"])
            print(f"  - [{item['severity']}] {item['rule_id']}: {item['message']} ({files})")

    if (
        report["insufficient_evidence"]
        or report["errors_count"] > 0
        or (args.strict_warn and report["warnings_count"] > 0)
    ):
        sys.exit(1)


if __name__ == "__main__":
    main()
