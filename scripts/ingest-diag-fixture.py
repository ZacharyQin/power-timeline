#!/usr/bin/env python3
"""Sanitize, validate, and promote a Power Timeline diagnostic JSON bundle into tests/fixtures/devices/."""
from __future__ import annotations

import argparse
import base64
import importlib.util
import ipaddress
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
MAC_UNDER_RE = re.compile(r"(?<![0-9A-Fa-f])(?:[0-9A-Fa-f]{2}_){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f])")
MAC_DOT_RE = re.compile(r"(?<![0-9A-Fa-f])(?:[0-9A-Fa-f]{4}\.){2}[0-9A-Fa-f]{4}(?![0-9A-Fa-f])")
BLUEZ_COMPACT_DEV_RE = re.compile(r"(?<![A-Za-z0-9])(?i:dev)_[0-9A-Fa-f]{12}(?![0-9A-Fa-f])")
ALL_MAC_RES = (MAC_COLON_RE, MAC_DASH_RE, MAC_UNDER_RE, MAC_DOT_RE, BLUEZ_COMPACT_DEV_RE)
UUID_RE = re.compile(
    r"(?<![0-9A-Fa-f])[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}(?![0-9A-Fa-f])"
)
IPV4_RE = re.compile(
    r"(?<!\d)(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(?!\d)"
)
PCI_BDF_RE = re.compile(r"^[0-9A-Fa-f]{4}:[0-9A-Fa-f]{2}:[0-9A-Fa-f]{2}\.[0-7]$")
HID_ID_RE = re.compile(r"^[0-9A-Fa-f]{4}:[0-9A-Fa-f]{4}:[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}$")
IPV6_BRACKET_RE = re.compile(r"\[([^\[\]]+)\]")
IPV6_COLON_RUN_RE = re.compile(r"[0-9A-Fa-f:.]+(?:%[A-Za-z0-9_.-]+)?")
USB_PORT_NODE_RE = re.compile(
    r"^[1-9]\d?-(?:[1-9]|[12]\d|3[01])(?:\.(?:[1-9]|[12]\d|3[01]))*(?::\d+\.\d+)?$"
)
USB_NODE_FIELD_LOC_RE = re.compile(
    r"^\$\.(?:device_capabilities\.usb_devices\[\d+\]\.node|(?:plugin_state\.hardware_topology|captured_plugin_state)\.usb_c\.(?:peripherals|displays)\[\d+\]\.usb_path)$"
)
BATTERY_DEVICE_PATH_LOC_RE = re.compile(
    r"^\$\.device_capabilities\.battery_paths\.[^.]+\.device_path$"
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
ALLOWED_BATTERY_DEVICE_PREFIXES = (
    "devices/",
    "class/power_supply/",
    "LNXSYSTM:",
    "platform/",
    "pci",
    "ACPI",
    "PNP0C0A:",
)
SAFE_SEGMENT_RE = re.compile(r"^[A-Za-z0-9_.:@<>()-]+$")
SAFE_NODE_RE = re.compile(r"^[A-Za-z0-9_.:-]+$")
# Strictly contracted supply suffixes (`_external` intentionally excluded so `--slug console_external`
# never collides across plugged vs battery bundles!)
SUPPLY_SUFFIXES = ("_plugged", "_unplugged", "_battery")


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
    return f"{base}_{suffix}.json"


def _strip_semantic_usb_identifiers(text: str, location: str) -> str:
    if USB_NODE_FIELD_LOC_RE.fullmatch(location):
        if USB_PORT_NODE_RE.fullmatch(text):
            return "<usb-port>"
        return text

    is_sysfs_key = location.startswith("$.sysfs_tree.<key:") or location.startswith(
        "$.device_capabilities.writable_nodes.<key:"
    )
    is_bat_dev_path = bool(BATTERY_DEVICE_PATH_LOC_RE.fullmatch(location))
    if (is_sysfs_key or is_bat_dev_path) and (
        text.startswith("bus/usb/devices/") or "/usb" in text or text.startswith("usb")
    ):
        segs = text.split("/")
        cleaned_segs = [
            "<usb-port>" if USB_PORT_NODE_RE.fullmatch(seg) else seg
            for seg in segs
        ]
        return "/".join(cleaned_segs)
    return text


def _is_valid_ipv6_literal(cand: str) -> bool:
    if not cand or ":" not in cand:
        return False
    try:
        ipaddress.IPv6Address(cand)
        return True
    except ValueError:
        return False


def _contains_unredacted_ipv6(text: str) -> bool:
    # Detect full, compressed, bracketed, zone-qualified, and label-prefixed IPv6 BEFORE any hardware scrubbing
    # so HID/PCI patterns can never split 8-group IPv6 addresses like 2001:0db8:0000:0000:0000:0000:0000:0001.
    for bm in IPV6_BRACKET_RE.finditer(text):
        inner = bm.group(1).split("%", 1)[0]
        if PCI_BDF_RE.fullmatch(inner) or HID_ID_RE.fullmatch(inner):
            continue
        if _is_valid_ipv6_literal(inner):
            return True

    for m in IPV6_COLON_RUN_RE.finditer(text):
        raw = m.group(0)
        if raw.count(":") < 2:
            continue
        start, end = m.span()
        core, has_zone, _zone = raw.partition("%")
        left_char = text[start - 1] if start > 0 else ""
        right_char = text[end] if end < len(text) else ""
        left_in_word = left_char.isalpha()
        right_in_word = (not has_zone) and right_char.isalpha()

        sub_spans: list[tuple[str, int, int]] = [(core, 0, len(core))]
        trimmed_dots = core.strip(".")
        if trimmed_dots and trimmed_dots != core:
            l_trim = len(core) - len(core.lstrip("."))
            sub_spans.append((trimmed_dots, l_trim, l_trim + len(trimmed_dots)))
        for dm in re.finditer(r"[^.]+", core):
            if dm.group(0) != core:
                sub_spans.append((dm.group(0), dm.start(), dm.end()))

        for seg, r_start, r_end in sub_spans:
            if seg.count(":") < 2:
                continue
            if PCI_BDF_RE.fullmatch(seg) or HID_ID_RE.fullmatch(seg):
                continue
            touches_left = (r_start == 0) and left_in_word
            touches_right = (r_end == len(core)) and right_in_word
            parts = seg.split(":")
            n = len(parts)
            for i in range(n):
                for j in range(i + 3, n + 1):
                    if i == 0 and touches_left and parts[0] != "":
                        continue
                    if j == n and touches_right and parts[j - 1] != "":
                        continue
                    cand = ":".join(parts[i:j])
                    if cand == "::" and ((i == 0 and touches_left) or (j == n and touches_right)):
                        continue
                    if PCI_BDF_RE.fullmatch(cand) or HID_ID_RE.fullmatch(cand):
                        continue
                    if _is_valid_ipv6_literal(cand):
                        return True
    return False


def _check_string_privacy(text: str, location: str) -> None:
    stripped_mac = text.replace("<mac>", "").replace("<redacted-mac>", "")
    if any(rx.search(stripped_mac) for rx in ALL_MAC_RES):
        raise ValueError(f"Unredacted MAC address rejected at {location}: {text!r}")

    stripped_uuid = text.replace("<uuid>", "")
    if UUID_RE.search(stripped_uuid):
        raise ValueError(f"Unredacted UUID rejected at {location}: {text!r}")

    stripped_ip = _strip_semantic_usb_identifiers(text.replace("<ip>", ""), location)
    if IPV4_RE.search(stripped_ip):
        raise ValueError(f"Unredacted IPv4 address rejected at {location}: {text!r}")

    if _contains_unredacted_ipv6(stripped_ip):
        raise ValueError(f"Unredacted IPv6 address rejected at {location}: {text!r}")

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


def _matches_allowed_fixture_prefix(rel: str, first_seg: str, seg_count: int, pfx: str) -> bool:
    if pfx == "pci":
        return seg_count >= 2 and bool(re.fullmatch(r"pci[0-9A-Fa-f]{4}:[0-9A-Fa-f]{2}", first_seg))
    if pfx == "ACPI":
        return bool(re.fullmatch(r"ACPI[0-9A-Fa-f]{4}:[0-9A-Fa-f]{2,}", first_seg))
    if pfx in ("LNXSYSTM:", "PNP0C0A:"):
        return first_seg.startswith(pfx) and bool(re.fullmatch(r"[0-9A-Fa-f]{2,}", first_seg[len(pfx):]))
    return rel.startswith(pfx)


SYSFS_DERIVED_SUFFIXES = (".raw_b64", ".raw_source", ".decoded", ".header")
MAX_FS_SEGMENT_BYTES = 255
MAX_FS_REL_PATH_BYTES = 1024


def _assert_segment_byte_length(seg: str, location: str, full_rel: str) -> None:
    seg_bytes = len(seg.encode("utf-8"))
    if seg_bytes == 0 or seg_bytes > MAX_FS_SEGMENT_BYTES:
        raise ValueError(
            f"Path segment byte length ({seg_bytes}) exceeds {MAX_FS_SEGMENT_BYTES}-byte filesystem limit at {location}: {full_rel!r}"
        )


class _VirtualFsRegistry:
    def __init__(self, root_name: str) -> None:
        self.root_name = root_name
        self.dirs: dict[str, str] = {}
        self.files: dict[str, str] = {}

    def _validate_segments(self, rel: str, location: str) -> list[str]:
        raw_len = len(rel.encode("utf-8"))
        if raw_len == 0 or raw_len > MAX_FS_REL_PATH_BYTES:
            raise ValueError(f"Materialized path length ({raw_len}) invalid at {location}: {rel!r}")
        segs = rel.split("/")
        for seg in segs:
            _assert_segment_byte_length(seg, location, rel)
        return segs

    def register_dir(self, rel_dir: str, location: str) -> None:
        segs = self._validate_segments(rel_dir, location)
        cur = ""
        for seg in segs:
            cur = f"{cur}/{seg}" if cur else seg
            if cur in self.files:
                raise ValueError(
                    f"File/directory path collision under /{self.root_name} at {cur!r}: "
                    f"already materialized as file by {self.files[cur]}, required as directory by {location}"
                )
            self.dirs.setdefault(cur, location)

    def register_file(self, rel_file: str, location: str) -> None:
        segs = self._validate_segments(rel_file, location)
        cur = ""
        for seg in segs[:-1]:
            cur = f"{cur}/{seg}" if cur else seg
            if cur in self.files:
                raise ValueError(
                    f"File/directory path collision under /{self.root_name} at {cur!r}: "
                    f"already materialized as file by {self.files[cur]}, required as ancestor directory of {rel_file!r} by {location}"
                )
            self.dirs.setdefault(cur, location)
        if rel_file in self.dirs:
            raise ValueError(
                f"File/directory path collision under /{self.root_name} at {rel_file!r}: "
                f"already materialized as directory by {self.dirs[rel_file]}, required as file by {location}"
            )
        self.files.setdefault(rel_file, location)


def validate_relative_sysfs_path(rel: str, location: str, allowed_prefixes: tuple[str, ...] = ALLOWED_SYSFS_PREFIXES) -> None:
    if not isinstance(rel, str) or not rel or rel.startswith("/") or rel.startswith("~") or "\\" in rel or "\x00" in rel:
        raise ValueError(f"Absolute or malformed path rejected at {location}: {rel!r}")
    if len(rel.encode("utf-8")) > MAX_FS_REL_PATH_BYTES:
        raise ValueError(f"Relative path exceeds {MAX_FS_REL_PATH_BYTES}-byte limit at {location}: {rel!r}")
    segments = rel.split("/")
    for seg in segments:
        if not seg or seg in (".", "..") or seg.startswith("."):
            raise ValueError(f"Path traversal or empty segment rejected at {location}: {rel!r}")
        _assert_segment_byte_length(seg, location, rel)
        if not SAFE_SEGMENT_RE.fullmatch(seg):
            raise ValueError(f"Unsafe characters in path segment {seg!r} at {location}: {rel!r}")
    first_seg = segments[0]
    if allowed_prefixes and not any(
        _matches_allowed_fixture_prefix(rel, first_seg, len(segments), pfx) for pfx in allowed_prefixes
    ):
        raise ValueError(f"Path outside whitelisted sysfs prefixes {allowed_prefixes} at {location}: {rel!r}")


def validate_sysfs_key_and_derived_target(rel: Any, location: str) -> None:
    if not isinstance(rel, str):
        raise ValueError(f"Non-string sysfs path rejected at {location}: {rel!r}")
    validate_relative_sysfs_path(rel, location)
    for sfx in SYSFS_DERIVED_SUFFIXES:
        if rel.endswith(sfx):
            derived = rel[: -len(sfx)]
            validate_relative_sysfs_path(derived, f"{location}<derived:{derived!r}>")
            if sfx == ".raw_b64":
                src_sibling = f"{derived}.raw_source"
                validate_relative_sysfs_path(src_sibling, f"{location}<derived_source:{src_sibling!r}>")


def validate_single_node_name(node: str, location: str) -> None:
    if (
        not isinstance(node, str)
        or not node
        or node in (".", "..")
        or ".." in node
        or "/" in node
        or "\\" in node
        or "\x00" in node
        or not SAFE_NODE_RE.fullmatch(node)
    ):
        raise ValueError(f"Unsafe device node identifier rejected at {location}: {node!r}")
    _assert_segment_byte_length(node, location, node)


def validate_usb_port_node(node: Any, location: str) -> None:
    if not isinstance(node, str):
        raise ValueError(f"Non-string USB port node rejected at {location}: {node!r}")
    validate_single_node_name(node, location)
    if not USB_PORT_NODE_RE.fullmatch(node):
        raise ValueError(f"Invalid USB port topology identifier rejected at {location}: {node!r}")


def validate_inputplumber_map_filename(fname: Any, location: str) -> None:
    if not isinstance(fname, str):
        raise ValueError(f"Non-string InputPlumber map filename rejected at {location}: {fname!r}")
    validate_single_node_name(fname, location)
    if fname.startswith("."):
        raise ValueError(f"Dot-leading InputPlumber map filename rejected at {location}: {fname!r}")
    if fname.endswith(".yaml"):
        stem = fname[: -len(".yaml")]
    elif fname.endswith(".yml"):
        stem = fname[: -len(".yml")]
    else:
        raise ValueError(f"InputPlumber map filename must end with .yaml or .yml at {location}: {fname!r}")
    if not stem:
        raise ValueError(f"Empty InputPlumber map filename stem rejected at {location}: {fname!r}")


def validate_upower_device_token(dev_token: str, location: str) -> None:
    validate_single_node_name(dev_token, location)
    if dev_token.startswith("battery_"):
        native_name = dev_token[len("battery_"):]
    elif dev_token.startswith("line_power_"):
        native_name = dev_token[len("line_power_"):].replace("o", ":")
    else:
        native_name = dev_token
    validate_single_node_name(native_name, f"{location}<stripped:{native_name}>")


def _validate_usbc_topology_paths(usb_c: Any, loc_prefix: str) -> None:
    if not isinstance(usb_c, dict):
        return
    for idx, p in enumerate(usb_c.get("peripherals") or []):
        if not isinstance(p, dict):
            raise ValueError(f"Non-object usb_c.peripherals[{idx}] rejected at {loc_prefix}")
        if p.get("usb_path") is not None:
            validate_usb_port_node(p["usb_path"], f"{loc_prefix}.peripherals[{idx}].usb_path")
    for idx, d in enumerate(usb_c.get("displays") or []):
        if not isinstance(d, dict):
            raise ValueError(f"Non-object usb_c.displays[{idx}] rejected at {loc_prefix}")
        if d.get("usb_path") is not None:
            validate_usb_port_node(d["usb_path"], f"{loc_prefix}.displays[{idx}].usb_path")
        if d.get("connector") is not None:
            if not isinstance(d["connector"], str):
                raise ValueError(f"Non-string display connector rejected at {loc_prefix}.displays[{idx}].connector")
            validate_single_node_name(d["connector"], f"{loc_prefix}.displays[{idx}].connector")


def _validate_cpu_id_tuples(items: Any, field_name: str, allow_triple: bool) -> list[tuple[int, int, int | None]]:
    if items is None:
        return []
    if not isinstance(items, list):
        raise ValueError(f"Non-list $.platform.{field_name} rejected")
    out: list[tuple[int, int, int | None]] = []
    for idx, entry in enumerate(items):
        if not isinstance(entry, list) or (len(entry) not in ((2, 3) if allow_triple else (2,))):
            raise ValueError(f"Malformed CPU ID tuple at $.platform.{field_name}[{idx}]: {entry!r}")
        if any(isinstance(x, bool) or not isinstance(x, int) for x in entry):
            raise ValueError(f"Non-integer CPU ID value at $.platform.{field_name}[{idx}]: {entry!r}")
        logical, second = entry[0], entry[1]
        third = entry[2] if len(entry) == 3 else None
        if not (0 <= logical <= 4096) or not (0 <= second <= 65535) or (third is not None and not (0 <= third <= 65535)):
            raise ValueError(f"Out-of-range CPU topology ID at $.platform.{field_name}[{idx}]: {entry!r}")
        out.append((logical, second, third))
    return out


def assert_fixture_paths_safe(fixture: dict[str, Any]) -> None:
    sys_fs = _VirtualFsRegistry("sys")
    proc_fs = _VirtualFsRegistry("proc")
    dev_fs = _VirtualFsRegistry("dev")

    proc_fs.register_file("cpuinfo", "$.platform.cpu_cores")
    if isinstance(fixture.get("proc_meminfo_kb"), dict):
        proc_fs.register_file("meminfo", "$.proc_meminfo_kb")

    platform = fixture.get("platform") or {}
    dmi = platform.get("dmi") or {}
    if isinstance(dmi, dict) and dmi:
        sys_fs.register_dir("class/dmi/id", "$.platform.dmi")
    for k, v in (dmi.items() if isinstance(dmi, dict) else []):
        ks = str(k)
        validate_single_node_name(ks, f"$.platform.dmi.{ks}")
        if isinstance(v, str) and v:
            sys_fs.register_file(f"class/dmi/id/{ks}", f"$.platform.dmi.{ks}")

    core_tuples = _validate_cpu_id_tuples(platform.get("cpu_core_ids"), "cpu_core_ids", allow_triple=True)
    _validate_cpu_id_tuples(platform.get("cpu_package_ids"), "cpu_package_ids", allow_triple=False)
    if core_tuples:
        for logical, _cid, _pkg in core_tuples:
            sys_fs.register_file(
                f"devices/system/cpu/cpu{logical}/topology/core_id",
                "$.platform.cpu_core_ids",
            )
            sys_fs.register_file(
                f"devices/system/cpu/cpu{logical}/topology/physical_package_id",
                "$.platform.cpu_core_ids",
            )
    else:
        phys = platform.get("physical_cores")
        if isinstance(phys, int) and not isinstance(phys, bool) and phys > 0:
            raw_lc = platform.get("cpu_cores")
            lc = raw_lc if isinstance(raw_lc, int) and not isinstance(raw_lc, bool) else 1
            lc = max(1, min(512, lc))
            for idx in range(lc):
                sys_fs.register_file(
                    f"devices/system/cpu/cpu{idx}/topology/core_id",
                    "$.platform.physical_cores",
                )
                sys_fs.register_file(
                    f"devices/system/cpu/cpu{idx}/topology/physical_package_id",
                    "$.platform.physical_cores",
                )

    top_gm = fixture.get("gpu_metrics")
    if isinstance(top_gm, dict) and isinstance(top_gm.get("raw_b64"), str) and top_gm["raw_b64"].strip():
        sys_fs.register_file("class/drm/card0/device/gpu_metrics", "$.gpu_metrics.raw_b64")
        sys_fs.register_file("class/drm/card0/device/gpu_metrics.raw_source", "$.gpu_metrics.raw_b64")

    sysfs = fixture.get("sysfs_tree") or {}
    for rel, val in sysfs.items():
        loc = f"$.sysfs_tree[{rel!r}]"
        validate_sysfs_key_and_derived_target(rel, loc)
        if not isinstance(val, str):
            continue
        if rel.endswith(".raw_b64"):
            bin_rel = rel[: -len(".raw_b64")]
            sys_fs.register_file(bin_rel, loc)
            sys_fs.register_file(f"{bin_rel}.raw_source", loc)
        elif rel.endswith("/gpu_metrics.decoded"):
            card_prefix = rel[: -len("/gpu_metrics.decoded")]
            sys_fs.register_file(rel, loc)
            sys_fs.register_file(f"{card_prefix}/gpu_metrics", loc)
            sys_fs.register_file(f"{card_prefix}/gpu_metrics.raw_source", loc)
        else:
            sys_fs.register_file(rel, loc)

    vram_total = fixture.get("drm_vram_total_bytes")
    if isinstance(vram_total, int) and not isinstance(vram_total, bool) and vram_total > 0:
        sys_fs.register_file("class/drm/card0/device/mem_info_vram_total", "$.drm_vram_total_bytes")
        sys_fs.register_file("class/drm/card0/device/mem_info_vram_used", "$.drm_vram_total_bytes")

    dbus_upower = ((fixture.get("dbus_probes") or {}).get("upower")) or {}
    if isinstance(dbus_upower, dict):
        for idx, tok in enumerate(dbus_upower.get("devices") or []):
            if not isinstance(tok, str):
                raise ValueError(f"Non-string UPower device token rejected at $.dbus_probes.upower.devices[{idx}]: {tok!r}")
            validate_upower_device_token(tok, f"$.dbus_probes.upower.devices[{idx}]")
        up_props = dbus_upower.get("properties") or {}
        if isinstance(up_props, dict):
            for tok, prop_map in up_props.items():
                validate_upower_device_token(str(tok), f"$.dbus_probes.upower.properties[{tok!r}]")
                if isinstance(prop_map, dict) and prop_map.get("NativePath") is not None:
                    np_val = prop_map["NativePath"]
                    if not isinstance(np_val, str):
                        raise ValueError(
                            f"Non-string UPower NativePath rejected at $.dbus_probes.upower.properties[{tok!r}].NativePath: {np_val!r}"
                        )
                    validate_single_node_name(
                        np_val,
                        f"$.dbus_probes.upower.properties[{tok!r}].NativePath",
                    )

    caps = fixture.get("device_capabilities") or {}
    writable = caps.get("writable_nodes") or {}
    for rel in writable.keys():
        validate_sysfs_key_and_derived_target(rel, f"$.device_capabilities.writable_nodes[{rel!r}]")

    bat_paths = caps.get("battery_paths") or {}
    for bat_name, info in bat_paths.items():
        validate_single_node_name(str(bat_name), f"$.device_capabilities.battery_paths.{bat_name}")
        if not isinstance(info, dict):
            raise ValueError(f"Non-object battery_paths entry rejected at $.device_capabilities.battery_paths.{bat_name}")
        if info.get("device_path") is not None:
            dp_val = info["device_path"]
            if not isinstance(dp_val, str):
                raise ValueError(
                    f"Non-string battery device_path rejected at $.device_capabilities.battery_paths.{bat_name}.device_path: {dp_val!r}"
                )
            validate_relative_sysfs_path(
                dp_val,
                f"$.device_capabilities.battery_paths.{bat_name}.device_path",
                allowed_prefixes=ALLOWED_BATTERY_DEVICE_PREFIXES,
            )
        if info.get("acpi_node") is not None:
            acpi_val = info["acpi_node"]
            if not isinstance(acpi_val, str):
                raise ValueError(
                    f"Non-string battery acpi_node rejected at $.device_capabilities.battery_paths.{bat_name}.acpi_node: {acpi_val!r}"
                )
            validate_single_node_name(
                acpi_val,
                f"$.device_capabilities.battery_paths.{bat_name}.acpi_node",
            )

    for idx, u in enumerate(caps.get("usb_devices") or []):
        if isinstance(u, dict):
            loc_u = f"$.device_capabilities.usb_devices[{idx}]"
            if u.get("node") is not None:
                validate_usb_port_node(u["node"], f"{loc_u}.node")
            if u.get("pci_controller") is not None:
                if not isinstance(u["pci_controller"], str):
                    raise ValueError(f"Non-string usb_devices[{idx}].pci_controller rejected: {u['pci_controller']!r}")
                validate_single_node_name(
                    u["pci_controller"],
                    f"{loc_u}.pci_controller",
                )
            node = u.get("node") if isinstance(u.get("node"), str) else None
            if node:
                bus_val = u.get("busnum")
                busnum = (
                    bus_val
                    if isinstance(bus_val, int) and not isinstance(bus_val, bool) and bus_val >= 0
                    else (int(node.split("-", 1)[0]) if "-" in node and node.split("-", 1)[0].isdigit() else None)
                )
                pci = u.get("pci_controller") if isinstance(u.get("pci_controller"), str) else None
                if pci and busnum is not None:
                    sys_fs.register_dir(f"bus/pci/devices/{pci}/usb{busnum}", loc_u)
                sys_fs.register_dir(f"bus/usb/devices/{node}", loc_u)
                for jk, sf in (
                    ("vid", "idVendor"),
                    ("pid", "idProduct"),
                    ("device_class", "bDeviceClass"),
                    ("removable", "removable"),
                    ("product", "product"),
                ):
                    if isinstance(u.get(jk), str):
                        sys_fs.register_file(f"bus/usb/devices/{node}/{sf}", f"{loc_u}.{jk}")

    inp = caps.get("input_and_imu") or {}
    if isinstance(inp.get("evdev"), list):
        dev_fs.register_dir("input", "$.device_capabilities.input_and_imu.evdev")
    for group in ("evdev", "hidraw", "iio"):
        for idx, item in enumerate(inp.get(group) or []):
            if isinstance(item, dict) and item.get("node") is not None:
                loc_g = f"$.device_capabilities.input_and_imu.{group}[{idx}]"
                if not isinstance(item["node"], str):
                    raise ValueError(f"Non-string {group}[{idx}].node rejected: {item['node']!r}")
                node = item["node"]
                validate_single_node_name(node, f"{loc_g}.node")
                if group == "evdev":
                    for subf in (
                        "name",
                        "id/vendor",
                        "id/product",
                        "id/bustype",
                        "capabilities/ev",
                        "capabilities/key",
                        "capabilities/abs",
                        "capabilities/ff",
                    ):
                        sys_fs.register_file(f"class/input/{node}/device/{subf}", loc_g)
                    dev_fs.register_file(f"input/{node}", loc_g)
                elif group == "hidraw" and isinstance(item.get("hid_id"), str):
                    sys_fs.register_file(f"class/hidraw/{node}/device/uevent", loc_g)
                    if isinstance(item.get("interface"), str):
                        sys_fs.register_file(f"class/hidraw/{node}/device/bInterfaceNumber", loc_g)
                    dev_fs.register_file(node, loc_g)
                elif group == "iio":
                    sys_fs.register_dir(f"bus/iio/devices/{node}", loc_g)
                    if isinstance(item.get("name"), str):
                        sys_fs.register_file(f"bus/iio/devices/{node}/name", loc_g)
                    if item.get("has_accel") is True:
                        sys_fs.register_file(f"bus/iio/devices/{node}/in_accel_x_raw", loc_g)
                    if item.get("has_gyro") is True:
                        sys_fs.register_file(f"bus/iio/devices/{node}/in_anglvel_x_raw", loc_g)

    for idx, item in enumerate(inp.get("inputplumber_maps") or []):
        if not isinstance(item, dict):
            raise ValueError(f"Non-object inputplumber_maps[{idx}] rejected")
        if "file" in item and item["file"] is not None:
            validate_inputplumber_map_filename(
                item["file"],
                f"$.device_capabilities.input_and_imu.inputplumber_maps[{idx}].file",
            )

    cps = fixture.get("captured_plugin_state") or {}
    if isinstance(cps, dict):
        _validate_usbc_topology_paths(cps.get("usb_c"), "$.captured_plugin_state.usb_c")
    ps = fixture.get("plugin_state") or {}
    if isinstance(ps, dict):
        topo = ps.get("hardware_topology") or {}
        if isinstance(topo, dict):
            _validate_usbc_topology_paths(topo.get("usb_c"), "$.plugin_state.hardware_topology.usb_c")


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
            **(
                {"cpu_package_ids": platform["cpu_package_ids"]}
                if platform.get("cpu_package_ids")
                else {}
            ),
        },
        "dbus_probes": doc.get("dbus_probes") or {},
        "services": doc.get("services") or {},
        "device_capabilities": doc.get("device_capabilities") or {},
        "sysfs_tree": dict(sorted(sysfs.items())),
    }
    def _decode_b64_payload(val: Any) -> bytes | None:
        if not isinstance(val, str) or not val.strip():
            return None
        try:
            raw = base64.b64decode(val.strip(), validate=True)
            return raw if raw else None
        except Exception:
            return None

    def _clean_source_tag(val: Any) -> str | None:
        if not isinstance(val, str):
            return None
        s = val.strip()
        return s if s and s != "unknown" else None

    def _reconcile_identical_frame_source(top_s: str | None, sys_s: str | None) -> str:
        if top_s is None and sys_s is None:
            return "unknown"
        if top_s is None:
            return sys_s  # type: ignore[return-value]
        if sys_s is None or top_s == sys_s:
            return top_s
        if "synthetic_v3" in (top_s, sys_s):
            return "synthetic_v3"
        return top_s

    raw_sysfs_in = doc.get("sysfs_tree") or {}
    top_gm = doc.get("gpu_metrics") if isinstance(doc.get("gpu_metrics"), dict) else None
    top_b64 = top_gm.get("raw_b64").strip() if top_gm and isinstance(top_gm.get("raw_b64"), str) and top_gm.get("raw_b64").strip() else None
    top_bytes = _decode_b64_payload(top_b64)
    top_src = _clean_source_tag(top_gm.get("raw_source") if top_gm else None)

    card0_b64_key = "class/drm/card0/device/gpu_metrics.raw_b64"
    card0_src_key = "class/drm/card0/device/gpu_metrics.raw_source"
    sys_b64 = (
        raw_sysfs_in.get(card0_b64_key).strip()
        if isinstance(raw_sysfs_in.get(card0_b64_key), str) and raw_sysfs_in.get(card0_b64_key).strip()
        else None
    )
    sys_bytes = _decode_b64_payload(sys_b64)
    sys_src = _clean_source_tag(raw_sysfs_in.get(card0_src_key))

    # Never keep an orphan *.raw_source in sysfs_tree without valid paired *.raw_b64 bytes!
    for k in list(fixture["sysfs_tree"].keys()):
        if k.endswith(".raw_source"):
            base_bin = k[: -len(".raw_source")]
            bkey = f"{base_bin}.raw_b64"
            if _decode_b64_payload(fixture["sysfs_tree"].get(bkey)) is None:
                del fixture["sysfs_tree"][k]

    # Select raw_b64 and raw_source strictly as a byte-bound atomic unit (NEVER inherit source across different bytes!)
    if top_bytes is not None and top_b64 is not None:
        if sys_bytes is not None and top_bytes == sys_bytes:
            resolved_src = _reconcile_identical_frame_source(top_src, sys_src)
            fixture["gpu_metrics"] = {"raw_source": resolved_src, "raw_b64": top_b64}
            if card0_b64_key in fixture["sysfs_tree"]:
                fixture["sysfs_tree"][card0_src_key] = resolved_src
        else:
            fixture["gpu_metrics"] = {"raw_source": top_src or "unknown", "raw_b64": top_b64}
            if sys_bytes is not None and card0_b64_key in fixture["sysfs_tree"]:
                fixture["sysfs_tree"][card0_src_key] = sys_src or "unknown"
    elif sys_bytes is not None and sys_b64 is not None:
        resolved_sys_src = sys_src or "unknown"
        fixture["gpu_metrics"] = {"raw_source": resolved_sys_src, "raw_b64": sys_b64}
        if card0_b64_key in fixture["sysfs_tree"]:
            fixture["sysfs_tree"][card0_src_key] = resolved_sys_src

    # Ensure every remaining *.raw_b64 in sysfs_tree carries an explicit paired *.raw_source,
    # and NEVER allow plain sysfs_tree keys to clobber authoritative binary targets or CPU topology targets!
    protected_plain_targets: set[str] = set()
    if "gpu_metrics" in fixture and isinstance(fixture["gpu_metrics"], dict) and _decode_b64_payload(fixture["gpu_metrics"].get("raw_b64")) is not None:
        protected_plain_targets.add("class/drm/card0/device/gpu_metrics")

    for k in list(fixture["sysfs_tree"].keys()):
        if k.endswith(".raw_b64"):
            if _decode_b64_payload(fixture["sysfs_tree"].get(k)) is None:
                del fixture["sysfs_tree"][k]
                sb_src = f"{k[: -len('.raw_b64')]}.raw_source"
                fixture["sysfs_tree"].pop(sb_src, None)
                continue
            bin_target_rel = k[: -len(".raw_b64")]
            protected_plain_targets.add(bin_target_rel)
            sk = f"{bin_target_rel}.raw_source"
            cur_s = fixture["sysfs_tree"].get(sk)
            if not isinstance(cur_s, str) or not cur_s.strip():
                fixture["sysfs_tree"][sk] = "unknown"

    if platform.get("cpu_core_ids"):
        if isinstance(platform["cpu_core_ids"], list):
            for entry in platform["cpu_core_ids"]:
                if isinstance(entry, list) and len(entry) in (2, 3) and isinstance(entry[0], int) and not isinstance(entry[0], bool):
                    protected_plain_targets.add(f"devices/system/cpu/cpu{entry[0]}/topology/core_id")
                    protected_plain_targets.add(f"devices/system/cpu/cpu{entry[0]}/topology/physical_package_id")
    elif isinstance(platform.get("physical_cores"), int) and not isinstance(platform.get("physical_cores"), bool) and platform["physical_cores"] > 0:
        raw_lc = platform.get("cpu_cores")
        lc = raw_lc if isinstance(raw_lc, int) and not isinstance(raw_lc, bool) else 1
        for idx in range(max(1, min(512, lc))):
            protected_plain_targets.add(f"devices/system/cpu/cpu{idx}/topology/core_id")
            protected_plain_targets.add(f"devices/system/cpu/cpu{idx}/topology/physical_package_id")

    for plain_k in protected_plain_targets:
        fixture["sysfs_tree"].pop(plain_k, None)

    fixture["sysfs_tree"] = dict(sorted(fixture["sysfs_tree"].items()))

    if doc.get("proc_meminfo_kb"):
        fixture["proc_meminfo_kb"] = doc["proc_meminfo_kb"]
    if isinstance(vram_bytes, int) and vram_bytes > 0:
        fixture["drm_vram_total_bytes"] = vram_bytes

    raw_cps = doc.get("captured_plugin_state") if isinstance(doc.get("captured_plugin_state"), dict) else None
    if pstate or raw_cps or known_anomalies:
        usbc_src = (
            ((pstate.get("hardware_topology") or {}).get("usb_c") or {})
            if pstate
            else ((raw_cps.get("usb_c") or {}) if raw_cps else {})
        )
        rendered_eff = rendered or (raw_cps.get("rendered_state") if raw_cps else None)
        captured: dict[str, Any] = {
            "plugin_version": doc.get("plugin_version") or (raw_cps.get("plugin_version") if raw_cps else None),
            "supply": (pstate.get("supply") if pstate else None) or (raw_cps.get("supply") if raw_cps else None) or expected_supply,
            "battery_state": (pstate.get("battery_state") if pstate else None) or (raw_cps.get("battery_state") if raw_cps else None),
            "apu_source": (pstate.get("apu_source") if pstate else None) or (raw_cps.get("apu_source") if raw_cps else None),
            "missing_sensors": (pstate.get("missing_sensors") or []) if pstate else ((raw_cps.get("missing_sensors") or []) if raw_cps else []),
            "usb_c": usbc_src,
            **({"rendered_state": rendered_eff} if rendered_eff else {}),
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
