#!/usr/bin/env python3
"""Sanitize, validate, and promote a Power Timeline diagnostic JSON bundle into tests/fixtures/devices/."""
from __future__ import annotations

import argparse
import importlib.util
import json
import pathlib
import re
import sys
from typing import Any

ROOT = pathlib.Path(__file__).resolve().parents[1]
DEVICES_DIR = ROOT / "tests" / "fixtures" / "devices"

FORBIDDEN_TOP_KEYS = {"game_history", "raw_samples", "steam_id", "account_id", "wifi_ssid"}
FORBIDDEN_SUBSTR_KEYS = ("machine_id", "product_serial", "hid_uniq", "hid_phys", "cmdline", "environ")
MAC_RE = re.compile(r"\b(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}\b")


def load_triage_module():
    spec = importlib.util.spec_from_file_location("triage_diag", ROOT / "scripts" / "triage-diag.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def slugify_fixture_name(doc: dict[str, Any], explicit_slug: str = "") -> str:
    if explicit_slug.strip():
        clean = re.sub(r"[^a-z0-9_]+", "_", explicit_slug.strip().lower()).strip("_")
        return clean if clean.endswith(".json") else f"{clean}.json"
    platform = doc.get("platform") or {}
    dmi = platform.get("dmi") or {}
    raw_name = "_".join(
        part for part in (
            str(dmi.get("sys_vendor") or "").split()[0] if dmi.get("sys_vendor") else "",
            str(dmi.get("board_name") or dmi.get("product_name") or "device"),
        )
        if part
    )
    base = re.sub(r"[^a-z0-9]+", "_", raw_name.lower()).strip("_") or "device"
    supply = (doc.get("plugin_state") or {}).get("supply")
    suffix = "plugged" if supply == "external" else ("unplugged" if supply == "battery" else "")
    stem = f"{base}_{suffix}" if suffix and not base.endswith(f"_{suffix}") else base
    return f"{stem}.json"


def assert_privacy_clean(node: Any, path: str = "$") -> None:
    if isinstance(node, dict):
        for k, v in node.items():
            kl = str(k).lower()
            if kl in FORBIDDEN_TOP_KEYS or any(bad in kl for bad in FORBIDDEN_SUBSTR_KEYS):
                raise ValueError(f"Privacy denylist key rejected at {path}.{k}")
            assert_privacy_clean(v, f"{path}.{k}")
    elif isinstance(node, list):
        for idx, item in enumerate(node):
            assert_privacy_clean(item, f"{path}[{idx}]")
    elif isinstance(node, str):
        if "<redacted-mac>" not in node and MAC_RE.search(node):
            raise ValueError(f"Unredacted MAC address rejected at {path}: {node!r}")


def build_normalized_fixture(doc: dict[str, Any]) -> dict[str, Any]:
    platform = doc.get("platform") or {}
    sysfs = dict(doc.get("sysfs_tree") or {})
    pstate = doc.get("plugin_state") or {}
    trouble = doc.get("bug_troubleshooting") or {}
    fe = trouble.get("frontend") or {}
    rendered = (fe.get("frontend_probe") or {}).get("rendered_state")

    supply = pstate.get("supply")
    expected_supply = supply if supply in ("external", "battery") else doc.get("expected_supply", "battery")

    vram_bytes = doc.get("drm_vram_total_bytes")
    if vram_bytes is None:
        raw_vram = sysfs.get("class/drm/card0/device/mem_info_vram_total")
        if isinstance(raw_vram, str) and raw_vram.strip().isdigit():
            vram_bytes = int(raw_vram.strip())

    fixture: dict[str, Any] = {
        "expected_supply": expected_supply,
        "platform": {
            "arch": platform.get("arch", "x86_64"),
            "kernel": platform.get("kernel"),
            "os_release": platform.get("os_release") or {},
            "dmi": platform.get("dmi") or {},
            "cpu_model": platform.get("cpu_model"),
            "cpu_cores": platform.get("cpu_cores"),
            "physical_cores": platform.get("physical_cores"),
            **(
                {"cpu_core_ids": platform["cpu_core_ids"]}
                if platform.get("cpu_core_ids")
                else {}
            ),
        },
        "dbus_probes": doc.get("dbus_probes") or {},
        "services": doc.get("services") or {},
        "device_capabilities": doc.get("device_capabilities") or {},
        "sysfs_tree": dict(sorted(sysfs.items())),
    }
    if doc.get("proc_meminfo_kb"):
        fixture["proc_meminfo_kb"] = doc["proc_meminfo_kb"]
    if isinstance(vram_bytes, int) and vram_bytes > 0:
        fixture["drm_vram_total_bytes"] = vram_bytes
    if pstate:
        fixture["captured_plugin_state"] = {
            "plugin_version": doc.get("plugin_version"),
            "supply": pstate.get("supply"),
            "battery_state": pstate.get("battery_state"),
            "apu_source": pstate.get("apu_source"),
            "missing_sensors": pstate.get("missing_sensors") or [],
            "usb_c": ((pstate.get("hardware_topology") or {}).get("usb_c") or {}),
            **({"rendered_state": rendered} if rendered else {}),
        }

    assert_privacy_clean(fixture)
    return fixture


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", help="Diagnostic code (PT-XXXX-XXXX) or path to diagnostic JSON")
    parser.add_argument("--slug", default="", help="Explicit fixture filename or slug")
    parser.add_argument("--out", default="", help="Explicit output path (overrides tests/fixtures/devices/<slug>.json)")
    parser.add_argument("--promote", action="store_true", help="Write directly into tests/fixtures/devices/")
    parser.add_argument("--skip-audit", action="store_true", help="Skip printing triage findings before ingestion")
    parser.add_argument("--env-file", type=pathlib.Path, default=None)
    args = parser.parse_args()

    triage = load_triage_module()
    doc, _ = triage.load_diagnostic_document(args.target, args.env_file)
    if not args.skip_audit:
        report = triage.audit_bundle(doc)
        print(
            f"Triage summary: {report['device_name']} -> "
            f"{report['errors_count']} error(s), {report['warnings_count']} warning(s)"
        )
        for f in report["findings"]:
            print(f"  - [{f['severity']}] {f['rule_id']}: {f['message']}")

    fixture = build_normalized_fixture(doc)
    fname = slugify_fixture_name(doc, args.slug)
    if args.out:
        dest = pathlib.Path(args.out)
    elif args.promote:
        dest = DEVICES_DIR / fname
    else:
        dest = pathlib.Path("/tmp") / fname

    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(fixture, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote sanitized replay fixture ({dest.stat().st_size} bytes) -> {dest}")


if __name__ == "__main__":
    main()
