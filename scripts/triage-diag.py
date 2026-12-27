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
GROUND_TRUTH_CANDIDATES = (
    ROOT / "docs" / "verification" / "hardware_ground_truth.json",
    ROOT / "tests" / "fixtures" / "hardware_ground_truth.json",
)

FALLBACK_KNOWN_BOARDS: dict[str, dict[str, Any]] = {
    "galileo": {"variant": "steam_deck", "is_deck": True, "chords": []},
    "jupiter": {"variant": "steam_deck", "is_deck": True, "chords": []},
    "f7a": {"variant": "steam_deck", "is_deck": True, "chords": []},
    "ms-1t41": {"variant": "msi_claw_a1m", "is_deck": False, "chords": []},
    "claw a1m": {"variant": "msi_claw_a1m", "is_deck": False, "chords": []},
    "ms-1t52": {"variant": "msi_claw_8", "is_deck": False, "chords": []},
    "claw 8": {"variant": "msi_claw_8", "is_deck": False, "chords": []},
    "rc71l": {"variant": "rog_ally", "is_deck": False, "chords": []},
    "rc72la": {"variant": "rog_ally", "is_deck": False, "chords": []},
    "rc73xa": {"variant": "rog_xbox_ally_x", "is_deck": False, "chords": ["Guide+North"]},
    "rc73ya": {"variant": "rog_xbox_ally", "is_deck": False, "chords": ["Guide+North"]},
    "83e1": {"variant": "legion_go", "is_deck": False, "chords": []},
    "83n6": {"variant": "legion_go_s", "is_deck": False, "chords": []},
    "83l3": {"variant": "legion_go_s", "is_deck": False, "chords": []},
    "83q2": {"variant": "legion_go_s", "is_deck": False, "chords": []},
    "83q3": {"variant": "legion_go_s", "is_deck": False, "chords": []},
    "g1a1w": {"variant": "zotac_zone", "is_deck": False, "chords": []},
    "zotac gaming zone": {"variant": "zotac_zone", "is_deck": False, "chords": []},
    "ayaneo next": {"variant": "ayaneo_next", "is_deck": False, "chords": []},
    "next pro": {"variant": "ayaneo_next", "is_deck": False, "chords": []},
    "next advance": {"variant": "ayaneo_next", "is_deck": False, "chords": []},
}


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
    table = dict(FALLBACK_KNOWN_BOARDS)
    for path in GROUND_TRUTH_CANDIDATES:
        if path.is_file():
            raw = json.loads(path.read_text(encoding="utf-8"))
            for item in raw.get("devices", []):
                variant = item.get("variant", "generic_handheld")
                is_deck = bool(item.get("is_steam_deck", variant.startswith("steam_deck")))
                chords = list(item.get("handled_chords", []))
                for token in item.get("dmi_tokens", []):
                    table[token.lower()] = {
                        "variant": variant,
                        "is_deck": is_deck,
                        "chords": chords,
                        "physical_cores": item.get("physical_cores"),
                        "rear_button_count": item.get("rear_button_count"),
                    }
            break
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

    # ANOM-APU-03: Physical core count vs gpu_metrics core bars
    phys_cores = platform.get("physical_cores")
    for key, val in sysfs.items():
        if key.endswith("/gpu_metrics.decoded") and isinstance(val, str) and isinstance(phys_cores, int) and phys_cores > 0:
            kv = parse_kv_summary(val)
            active_cores = int(kv["active_cores"]) if kv.get("active_cores", "").isdigit() else None
            apu_w = float(kv["apu_w"]) if kv.get("apu_w") not in (None, "null") else 0.0
            union_bits = popcount_hex(kv.get("v3_observed_nonzero_mask"))
            if union_bits is None:
                union_bits = popcount_hex(kv.get("v3_nonzero_mask"))
            if active_cores is not None and apu_w > 0.0 and active_cores != phys_cores:
                add(
                    "ANOM-APU-03",
                    "ERROR",
                    f"Decoded gpu_metrics active_cores ({active_cores}) mismatches platform.physical_cores ({phys_cores})",
                    {"physical_cores": phys_cores, "gpu_metrics_decoded": val},
                    ["backend-rs/src/metrics.rs", "backend-rs/src/telemetry.rs"],
                )
            elif union_bits is not None and union_bits > phys_cores:
                add(
                    "ANOM-APU-03",
                    "ERROR",
                    f"Observed non-zero v3 core slot count ({union_bits}) exceeds physical_cores ({phys_cores})",
                    {"physical_cores": phys_cores, "gpu_metrics_decoded": val},
                    ["backend-rs/src/metrics.rs"],
                )

    # ANOM-HID-04: InputPlumber chord unhandled
    ip_maps = (caps.get("input_and_imu") or {}).get("inputplumber_maps") or []
    services = doc.get("services") or {}
    ip_active = services.get("inputplumber.service") == "active" or not services
    for m in ip_maps:
        if not ip_active:
            break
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
                ["backend-rs/src/hid_watch.rs", "docs/verification/hardware_ground_truth.json"],
            )

    # ANOM-UCSI-05: Offline UCSI stale PD leak
    pd_contract = power_summary.get("pd_contract") or power_summary.get("adapter") or {}
    if supply == "battery" and pd_contract.get("protocol") is not None:
        add(
            "ANOM-UCSI-05",
            "ERROR",
            "Battery discharge state leaked non-null PD adapter protocol from offline UCSI node",
            {"supply": supply, "pd_contract": pd_contract},
            ["backend-rs/src/power_info.rs", "backend-rs/src/topology.rs"],
        )

    # ANOM-PAD-06: Internal gamepad deduplication / missing discovery
    gamepads = trouble.get("gamepads")
    if matched_board is not None and isinstance(gamepads, list) and len(gamepads) > 0:
        internals = [g for g in gamepads if g.get("transport") == "internal"]
        if len(internals) != 1:
            add(
                "ANOM-PAD-06",
                "ERROR",
                f"Expected exactly 1 internal handheld controller on known handheld, found {len(internals)}",
                {"dmi": dmi, "gamepads": gamepads},
                ["backend-rs/src/gamepad_tester.rs"],
            )

    # ANOM-DB-07 & ANOM-DB-08: SQLite cold-start staged copy & battery-health write amplification
    tl_db = db.get("timeline") or {}
    io_stats = db.get("io_stats") or {}
    copied = io_stats.get("last_open_staged_copy_bytes")
    if (
        isinstance(copied, int)
        and copied > 0
        and str(tl_db.get("journal_mode") or "").lower() == "wal"
        and tl_db.get("auto_vacuum") == 2
    ):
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
    daily_rows = int(bh_db.get("daily_rows") or 1)
    if isinstance(hwrites, int) and hwrites > max(4, daily_rows * 3):
        add(
            "ANOM-DB-08",
            "ERROR",
            f"BatteryHealth performed {hwrites} SQLite writes across only {daily_rows} recorded day(s)",
            {"battery_health": bh_db, "io_stats": io_stats},
            ["backend-rs/src/health.rs"],
        )

    # ANOM-CAP-09: Sailing / charge-limit capability mismatch
    if matched_board is not None and not matched_board["is_deck"]:
        if power_summary.get("sailing_supported") is True or rendered.get("sailing_supported") is True:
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
    if has_end_threshold and power_summary.get("charge_limit_supported") is False:
        add(
            "ANOM-CAP-09",
            "WARN",
            "Kernel sysfs exposes charge_control_end_threshold, yet charge_limit_supported is false",
            {"dmi": dmi, "writable_nodes": writable_nodes},
            ["backend-rs/src/device_registry.rs", "backend-rs/src/power_info.rs"],
        )

    # ANOM-SENS-10: Missing sensor reconciliation against candidate nodes in the same sysfs_tree
    missing_sensors = pstate.get("missing_sensors") or []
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
            candidates = [
                k for k, v in sysfs.items()
                if (k.endswith("/gpu_metrics.header") and "supported_abi=true" in str(v))
                or (k.startswith("class/powercap/") and k.endswith("/energy_uj"))
            ]
        if candidates:
            add(
                "ANOM-SENS-10",
                "ERROR",
                f"Sensor {sensor!r} reported missing despite candidate nodes present in sysfs_tree",
                {"missing_sensor": sensor, "candidate_sysfs_nodes": candidates[:8]},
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
        if isinstance(bars, int) and bars > 0 and isinstance(phys_cores, int) and phys_cores > 0 and bars != phys_cores:
            add(
                "ANOM-UI-11",
                "ERROR",
                f"Live frontend rendered {bars} CPU core bars on a {phys_cores}-physical-core device",
                {"rendered_state": rendered, "physical_cores": phys_cores},
                ["backend-rs/src/metrics.rs", "src/QamHardwareStage.tsx"],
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
            ["docs/verification/hardware_ground_truth.json", "backend-rs/src/device_registry.rs", "src/deviceVisualProfile.ts"],
        )

    errors_count = sum(1 for f in findings if f["severity"] == "ERROR")
    warns_count = sum(1 for f in findings if f["severity"] == "WARN")
    return {
        "device_name": (doc.get("summary") or {}).get("device_name") or dmi.get("product_name") or dmi.get("board_name") or "Unknown",
        "plugin_version": doc.get("plugin_version"),
        "dmi": dmi,
        "supply": supply,
        "matched_variant": matched_board["variant"] if matched_board else "generic_handheld",
        "errors_count": errors_count,
        "warnings_count": warns_count,
        "clean": errors_count == 0,
        "findings": findings,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", help="Diagnostic code (PT-XXXX-XXXX) or path to diagnostic JSON")
    parser.add_argument("--json", action="store_true", help="Print machine-readable JSON audit report")
    parser.add_argument("--strict-warn", action="store_true", help="Exit non-zero on WARN findings as well as ERROR")
    parser.add_argument("--out", default="", help="Optional path to write findings JSON")
    parser.add_argument("--env-file", type=pathlib.Path, default=None)
    args = parser.parse_args()

    doc, source_path = load_diagnostic_document(args.target, args.env_file)
    report = audit_bundle(doc)
    report["source"] = str(source_path)

    if args.out:
        pathlib.Path(args.out).write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        status = "CLEAN" if report["clean"] and report["warnings_count"] == 0 else (
            "FAILED" if not report["clean"] else "WARN"
        )
        print(
            f"[{status}] {report['device_name']} (v{report['plugin_version'] or '?'}, supply={report['supply']}, "
            f"variant={report['matched_variant']}) -> {report['errors_count']} error(s), {report['warnings_count']} warning(s)"
        )
        for item in report["findings"]:
            files = ", ".join(item["suspected_files"])
            print(f"  - [{item['severity']}] {item['rule_id']}: {item['message']} ({files})")

    if report["errors_count"] > 0 or (args.strict_warn and report["warnings_count"] > 0):
        sys.exit(1)


if __name__ == "__main__":
    main()
