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

# Full alignment with backend-rs/src/diagnostics.rs PRIVACY_EXCLUDED + EXTRA_DENIED_KEYS
PRIVACY_EXCLUDED_KEYS = frozenset({
    "serial_number",
    "board_serial",
    "product_uuid",
    "ip_address",
    "mac_address",
    "wifi_ssid",
    "steam_id",
    "game_history",
    "raw_samples",
    "credentials",
})
EXTRA_DENIED_SUBSTR_KEYS = (
    "serial_number",
    "board_serial",
    "product_uuid",
    "ip_address",
    "mac_address",
    "wifi_ssid",
    "steam_id",
    "account_id",
    "game_history",
    "raw_samples",
    "credentials",
    "machine_id",
    "product_serial",
    "hid_uniq",
    "hid_phys",
    "cmdline",
    "environ",
    "steam_app_id",
)

MAC_COLON_RE = re.compile(r"(?<![0-9A-Fa-f])(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f])")
MAC_DASH_RE = re.compile(r"(?<![0-9A-Fa-f])(?:[0-9A-Fa-f]{2}-){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f])")
UUID_RE = re.compile(
    r"(?<![0-9A-Fa-f])[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}(?![0-9A-Fa-f])"
)
IPV4_RE = re.compile(
    r"(?<![0-9A-Za-z.])(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?![0-9A-Za-z.])"
)
HOME_USER_RE = re.compile(r"/home/(?!<user>(?:/|\s|$))[^/\s]+")

ALLOWED_SYSFS_PREFIXES = (
    "class/",
    "bus/",
    "devices/",
    "firmware/",
    "module/",
    "block/",
)
SAFE_SEGMENT_RE = re.compile(r"^[A-Za-z0-9_.:@<>()-]+$")
SAFE_NODE_RE = re.compile(r"^[A-Za-z0-9_.:-]+$")
SUPPLY_SUFFIXES = ("_plugged", "_unplugged", "_battery", "_external")


def load_triage_module():
    spec = importlib.util.spec_from_file_location("triage_diag", ROOT / "scripts" / "triage-diag.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def resolve_supply_suffix(doc: dict[str, Any]) -> str:
    supply = (doc.get("plugin_state") or {}).get("supply") or doc.get("expected_supply")
    if supply == "external":
        return "plugged"
    if supply == "battery":
        return "unplugged"
    return "unplugged"


def slugify_fixture_name(doc: dict[str, Any], explicit_slug: str = "") -> str:
    suffix = resolve_supply_suffix(doc)
    if explicit_slug.strip():
        stem = explicit_slug.strip().lower()
        if stem.endswith(".json"):
            stem = stem[:-5]
        clean = re.sub(r"[^a-z0-9_]+", "_", stem).strip("_") or "device"
        if not any(clean.endswith(sfx) for sfx in SUPPLY_SUFFIXES):
            clean = f"{clean}_{suffix}"
        return f"{clean}.json"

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
    if not any(base.endswith(sfx) for sfx in SUPPLY_SUFFIXES):
        base = f"{base}_{suffix}"
    return f"{base}.json"


def _check_string_privacy(text: str, location: str) -> None:
    if "<mac>" not in text and "<redacted-mac>" not in text:
        if MAC_COLON_RE.search(text) or MAC_DASH_RE.search(text):
            raise ValueError(f"Unredacted MAC address rejected at {location}: {text!r}")
    else:
        stripped = text.replace("<mac>", "").replace("<redacted-mac>", "")
        if MAC_COLON_RE.search(stripped) or MAC_DASH_RE.search(stripped):
            raise ValueError(f"Unredacted MAC address rejected at {location}: {text!r}")

    stripped_uuid = text.replace("<uuid>", "")
    if UUID_RE.search(stripped_uuid):
        raise ValueError(f"Unredacted UUID rejected at {location}: {text!r}")

    stripped_ip = text.replace("<ip>", "")
    if IPV4_RE.search(stripped_ip):
        raise ValueError(f"Unredacted IPv4 address rejected at {location}: {text!r}")

    if HOME_USER_RE.search(text):
        raise ValueError(f"Unredacted /home/<username> path rejected at {location}: {text!r}")


def assert_privacy_clean(node: Any, path: str = "$") -> None:
    if isinstance(node, dict):
        for k, v in node.items():
            ks = str(k)
            kl = ks.lower()
            if kl in PRIVACY_EXCLUDED_KEYS or any(bad in kl for bad in EXTRA_DENIED_SUBSTR_KEYS):
                raise ValueError(f"Privacy denylist key rejected at {path}.{ks}")
            # Also scan dynamic dictionary keys (e.g. sysfs paths, bluetooth ids) for MAC/IP/UUID/home username leaks!
            _check_string_privacy(ks, f"{path}.<key:{ks}>")
            assert_privacy_clean(v, f"{path}.{ks}")
    elif isinstance(node, list):
        for idx, item in enumerate(node):
            assert_privacy_clean(item, f"{path}[{idx}]")
    elif isinstance(node, str):
        _check_string_privacy(node, path)


def validate_relative_sysfs_path(rel: str, location: str, allowed_prefixes: tuple[str, ...] = ALLOWED_SYSFS_PREFIXES) -> None:
    if not rel or rel.startswith("/") or rel.startswith("~") or "\\" in rel or "\x00" in rel:
        raise ValueError(f"Absolute or malformed path rejected at {location}: {rel!r}")
    segments = rel.split("/")
    for seg in segments:
        if not seg or seg in (".", ".."):
            raise ValueError(f"Path traversal or empty segment rejected at {location}: {rel!r}")
        if not SAFE_SEGMENT_RE.fullmatch(seg):
            raise ValueError(f"Unsafe characters in path segment {seg!r} at {location}: {rel!r}")
    if allowed_prefixes and not any(rel.startswith(pfx) for pfx in allowed_prefixes):
        raise ValueError(f"Path outside whitelisted sysfs prefixes {allowed_prefixes} at {location}: {rel!r}")


def validate_single_node_name(node: str, location: str) -> None:
    if (
        not node
        or node in (".", "..")
        or "/" in node
        or "\\" in node
        or "\x00" in node
        or not SAFE_NODE_RE.fullmatch(node)
    ):
        raise ValueError(f"Unsafe device node identifier rejected at {location}: {node!r}")


def assert_fixture_paths_safe(fixture: dict[str, Any]) -> None:
    dmi = (fixture.get("platform") or {}).get("dmi") or {}
    for k in dmi.keys():
        validate_single_node_name(str(k), f"$.platform.dmi.{k}")

    sysfs = fixture.get("sysfs_tree") or {}
    for rel in sysfs.keys():
        validate_relative_sysfs_path(str(rel), f"$.sysfs_tree[{rel!r}]")

    caps = fixture.get("device_capabilities") or {}
    writable = caps.get("writable_nodes") or {}
    for rel in writable.keys():
        validate_relative_sysfs_path(str(rel), f"$.device_capabilities.writable_nodes[{rel!r}]")

    bat_paths = caps.get("battery_paths") or {}
    for bat_name, info in bat_paths.items():
        validate_single_node_name(str(bat_name), f"$.device_capabilities.battery_paths.{bat_name}")
        if isinstance(info, dict) and info.get("device_path"):
            validate_relative_sysfs_path(
                str(info["device_path"]),
                f"$.device_capabilities.battery_paths.{bat_name}.device_path",
                allowed_prefixes=(),
            )

    for idx, u in enumerate(caps.get("usb_devices") or []):
        if isinstance(u, dict):
            if u.get("node") is not None:
                validate_single_node_name(str(u["node"]), f"$.device_capabilities.usb_devices[{idx}].node")
            if u.get("pci_controller") is not None:
                validate_single_node_name(
                    str(u["pci_controller"]),
                    f"$.device_capabilities.usb_devices[{idx}].pci_controller",
                )

    inp = caps.get("input_and_imu") or {}
    for group in ("evdev", "hidraw", "iio"):
        for idx, item in enumerate(inp.get(group) or []):
            if isinstance(item, dict) and item.get("node") is not None:
                validate_single_node_name(
                    str(item["node"]),
                    f"$.device_capabilities.input_and_imu.{group}[{idx}].node",
                )


def build_normalized_fixture(
    doc: dict[str, Any],
    known_anomalies: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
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
    if isinstance(doc.get("gpu_metrics"), dict):
        fixture["gpu_metrics"] = dict(doc["gpu_metrics"])
    elif "class/drm/card0/device/gpu_metrics.raw_b64" in sysfs:
        raw_src = sysfs.get("class/drm/card0/device/gpu_metrics.raw_source") or "captured_sysfs"
        fixture["gpu_metrics"] = {
            "raw_source": raw_src,
            "raw_b64": sysfs["class/drm/card0/device/gpu_metrics.raw_b64"],
        }

    if doc.get("proc_meminfo_kb"):
        fixture["proc_meminfo_kb"] = doc["proc_meminfo_kb"]
    if isinstance(vram_bytes, int) and vram_bytes > 0:
        fixture["drm_vram_total_bytes"] = vram_bytes

    if pstate or known_anomalies:
        captured: dict[str, Any] = {
            "plugin_version": doc.get("plugin_version"),
            "supply": pstate.get("supply") if pstate else expected_supply,
            "battery_state": pstate.get("battery_state"),
            "apu_source": pstate.get("apu_source"),
            "missing_sensors": (pstate.get("missing_sensors") or []) if pstate else [],
            "usb_c": (((pstate.get("hardware_topology") or {}).get("usb_c") or {}) if pstate else {}),
            **({"rendered_state": rendered} if rendered else {}),
        }
        if known_anomalies:
            captured["known_anomalies"] = [
                {
                    "rule_id": a["rule_id"],
                    "severity": a["severity"],
                    "message": a["message"],
                }
                for a in known_anomalies
            ]
        fixture["captured_plugin_state"] = captured

    assert_privacy_clean(fixture)
    assert_fixture_paths_safe(fixture)
    return fixture


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", help="Diagnostic code (PT-XXXX-XXXX) or path to diagnostic JSON")
    parser.add_argument("--slug", default="", help="Explicit fixture filename or slug (supply suffix auto-appended if absent)")
    parser.add_argument("--out", default="", help="Explicit output file path (overrides --output-dir and tests/fixtures/devices/)")
    parser.add_argument("--output-dir", default="", help="Directory for output fixture (defaults to tests/fixtures/devices/)")
    parser.add_argument("--dry-run", action="store_true", help="Validate, triage, and sanitize in memory without writing to disk")
    parser.add_argument("--promote", action="store_true", help="Compatibility flag (tests/fixtures/devices/ is now the default destination)")
    parser.add_argument(
        "--allow-known-anomalies",
        action="store_true",
        help="Allow ingesting bundles with triage ERRORs by recording them in captured_plugin_state.known_anomalies",
    )
    parser.add_argument("--skip-audit", action="store_true", help="Suppress verbose triage output (ERROR gating still runs unless --allow-known-anomalies)")
    parser.add_argument("--env-file", type=pathlib.Path, default=None)
    args = parser.parse_args()

    triage = load_triage_module()
    doc, _ = triage.load_diagnostic_document(args.target, args.env_file)
    report = triage.audit_bundle(doc)
    if not args.skip_audit:
        print(
            f"Triage summary: [{report['status']}] {report['device_name']} -> "
            f"{report['errors_count']} error(s), {report['warnings_count']} warning(s)"
        )
        for f in report["findings"]:
            print(f"  - [{f['severity']}] {f['rule_id']}: {f['message']}")

    error_findings = [f for f in report["findings"] if f["severity"] == "ERROR"]
    recorded_anomalies: list[dict[str, Any]] | None = None
    if error_findings or report.get("insufficient_evidence"):
        if not args.allow_known_anomalies:
            rules = ", ".join(sorted({f["rule_id"] for f in error_findings})) or "INSUFFICIENT_EVIDENCE"
            print(
                f"Refusing silent fixture ingestion: triage detected {len(error_findings)} ERROR finding(s) ({rules}). "
                "Fix the root anomaly or pass --allow-known-anomalies to record known anomalies explicitly.",
                file=sys.stderr,
            )
            sys.exit(1)
        recorded_anomalies = error_findings

    try:
        fixture = build_normalized_fixture(doc, known_anomalies=recorded_anomalies)
    except ValueError as exc:
        print(f"Fixture validation failed: {exc}", file=sys.stderr)
        sys.exit(1)

    fname = slugify_fixture_name(doc, args.slug)
    if args.out:
        dest = pathlib.Path(args.out)
    elif args.output_dir:
        dest = pathlib.Path(args.output_dir) / fname
    else:
        dest = DEVICES_DIR / fname

    serialized = json.dumps(fixture, indent=2, ensure_ascii=False) + "\n"
    if args.dry_run:
        print(f"[DRY-RUN] Validated sanitized replay fixture ({len(serialized.encode('utf-8'))} bytes) -> {dest}")
        return

    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(serialized, encoding="utf-8")
    print(f"Wrote sanitized replay fixture ({dest.stat().st_size} bytes) -> {dest}")


if __name__ == "__main__":
    main()
