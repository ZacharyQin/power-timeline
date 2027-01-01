#!/usr/bin/env python3
"""Pre-release dual-endpoint cloud diagnostic, disposition-ledger & heartbeat sensor-gap sweep.

Queries:
  1) GET /v1/admin/stats                 (hardware_matrix + sensor_gaps rollups)
  2) GET /v1/admin/diagnostics?limit=100 (14-day diagnostic bundles, ledger verification & full JSON triage)

Shares the default gateway URL (https://diag.192168233.xyz) and gateway-admin.env credential
loading contract with scripts/fetch-diag.py. Skips cleanly with exit 0 when credentials are
absent unless --require-credentials is passed (mandatory in verify:pre-release).
"""
from __future__ import annotations

import argparse
import http.client
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import sys
import time
from typing import Any
from unittest.mock import patch
import urllib.error
import urllib.parse
import urllib.request

CODE_ROOT = Path(__file__).resolve().parents[1]
ROOT = CODE_ROOT
DEFAULT_GATEWAY_URL = "https://diag.192168233.xyz"
DEFAULT_LEDGER_PATH = ROOT / "docs" / "verification" / "diag_disposition_ledger.json"
VALID_DISPOSITION_STATUSES = {"VERIFIED", "EXPECTED", "UNSUPPORTED"}
FORBIDDEN_FIXTURE_TOP_KEYS = {"game_history", "raw_samples", "steam_id", "account_id", "wifi_ssid"}
ZERO_MISSING_MASKS = {"", "none", "0", "0x0", "0x00"}
DEFAULT_BLOCKING_SEVERITIES = {"ERROR", "WARN"}

# Canonical physical hardware profiles keyed by Rust DeviceId (backend-rs/src/device_registry.rs
# and tests/fixtures/hardware_ground_truth.json). Keying physical ownership and sensor-gap ledger
# entries by DeviceId (rather than display `variant`, which is shared across Galileo/Jupiter as
# `steam_deck` and across MsiClaw7AiPlus/MsiClawA8/LegionGo2 as `generic_handheld`) prevents
# cross-motherboard disposition leakage and eliminates display-variant vs ground-truth conflicts.
BASE_DEVICE_PROFILES: dict[str, dict[str, Any]] = {
    "SteamDeckGalileo": {
        "variant": "steam_deck",
        "dedicated_boards": ("galileo", "f7g"),
        "contextual_boards": (),
        "product_tokens": ("galileo", "f7g"),
        "compatible_family_tokens": ("steam deck",),
        "exclude_tokens": ("jupiter", "f7a"),
        "exclude_regex": None,
    },
    "SteamDeckJupiter": {
        "variant": "steam_deck",
        "dedicated_boards": ("jupiter", "f7a"),
        "contextual_boards": (),
        "product_tokens": ("jupiter", "f7a"),
        "compatible_family_tokens": ("steam deck",),
        "exclude_tokens": ("galileo", "f7g"),
        "exclude_regex": None,
    },
    "MsiClawA1m": {
        "variant": "msi_claw_a1m",
        "dedicated_boards": ("ms-1t41",),
        "contextual_boards": (),
        "product_tokens": ("claw a1m", "ms-1t41"),
        "compatible_family_tokens": (),
        "exclude_tokens": ("claw 7", "ms-1t42", "claw a8", "ms-1t8k", "bz2em", "claw 8", "ms-1t52"),
        "exclude_regex": None,
    },
    "MsiClaw7AiPlus": {
        "variant": "generic_handheld",
        "dedicated_boards": ("ms-1t42",),
        "contextual_boards": (),
        "product_tokens": ("claw 7 ai+", "claw 7", "ms-1t42"),
        "compatible_family_tokens": (),
        "exclude_tokens": ("claw a1m", "ms-1t41", "claw a8", "ms-1t8k", "bz2em", "claw 8", "ms-1t52"),
        "exclude_regex": None,
    },
    "MsiClawA8": {
        "variant": "generic_handheld",
        "dedicated_boards": ("ms-1t8k",),
        "contextual_boards": (),
        "product_tokens": ("claw a8", "ms-1t8k", "bz2em"),
        "compatible_family_tokens": (),
        "exclude_tokens": ("claw a1m", "ms-1t41", "claw 7", "ms-1t42", "claw 8", "ms-1t52"),
        "exclude_regex": None,
    },
    "MsiClaw8AiPlus": {
        "variant": "msi_claw_8",
        "dedicated_boards": ("ms-1t52",),
        "contextual_boards": (),
        "product_tokens": ("claw 8 ai+", "claw 8", "ms-1t52"),
        "compatible_family_tokens": (),
        "exclude_tokens": ("claw a1m", "ms-1t41", "claw 7", "ms-1t42", "claw a8", "ms-1t8k", "bz2em"),
        "exclude_regex": None,
    },
    "RogAlly": {
        "variant": "rog_ally",
        "dedicated_boards": ("rc71l",),
        "contextual_boards": (),
        "product_tokens": ("rog ally rc71l", "rc71l", "rog ally"),
        "compatible_family_tokens": (),
        "exclude_tokens": ("rog ally x", "rc72la", "rc72l", "rog xbox ally", "rc73xa", "rc73ya"),
        "exclude_regex": r"\brog\s+ally\s+(?:[2-9]|ii|iii)\b",
    },
    "RogAllyX": {
        "variant": "rog_ally_x",
        "dedicated_boards": ("rc72la", "rc72l"),
        "contextual_boards": (),
        "product_tokens": ("rog ally x", "rc72la", "rc72l"),
        "compatible_family_tokens": (),
        "exclude_tokens": ("rc71l", "rog xbox ally", "rc73xa", "rc73ya"),
        "exclude_regex": None,
    },
    "RogXboxAllyX": {
        "variant": "rog_xbox_ally_x",
        "dedicated_boards": ("rc73xa",),
        "contextual_boards": (),
        "product_tokens": ("rog xbox ally x", "rc73xa"),
        "compatible_family_tokens": (),
        "exclude_tokens": ("rc73ya", "rc71l", "rc72la", "rc72l"),
        "exclude_regex": None,
    },
    "RogXboxAlly": {
        "variant": "rog_xbox_ally",
        "dedicated_boards": ("rc73ya",),
        "contextual_boards": (),
        "product_tokens": ("rog xbox ally rc73ya", "rc73ya", "rog xbox ally"),
        "compatible_family_tokens": (),
        "exclude_tokens": ("rog xbox ally x", "rc73xa", "rc71l", "rc72la", "rc72l"),
        "exclude_regex": None,
    },
    "LegionGo": {
        "variant": "legion_go",
        "dedicated_boards": ("legion go 8apu1", "8apu1", "83e1"),
        "contextual_boards": (),
        "product_tokens": ("83e1", "8apu1", "legion go 8apu1", "legion go"),
        "compatible_family_tokens": (),
        "exclude_tokens": (
            "legion go s",
            "go s",
            "83l3",
            "8arp1",
            "83n6",
            "83q2",
            "83q3",
            "legion go 2",
            "go 2",
            "83n0",
            "83n1",
            "8asp2",
            "8ahp2",
        ),
        "exclude_regex": r"\blegion\s+go\s+(?:s|[2-9]|ii|iii)\b",
    },
    "LegionGo2": {
        "variant": "generic_handheld",
        "dedicated_boards": ("legion go 8asp2", "legion go 8ahp2", "8asp2", "8ahp2", "83n0", "83n1"),
        "contextual_boards": (),
        "product_tokens": ("83n0", "83n1", "8asp2", "8ahp2", "legion go 2"),
        "compatible_family_tokens": ("legion go",),
        "exclude_tokens": ("legion go s", "go s", "83l3", "8arp1", "83n6", "83q2", "83q3", "83e1", "8apu1"),
        "exclude_regex": None,
    },
    "LegionGoS": {
        "variant": "legion_go_s",
        "dedicated_boards": ("legion go s 8arp1", "8arp1", "83n6", "83l3", "83q2", "83q3"),
        "contextual_boards": ("lnvnb161216",),
        "product_tokens": ("83n6", "83l3", "83q2", "83q3", "8arp1", "legion go s"),
        "compatible_family_tokens": (),
        "exclude_tokens": ("83e1", "8apu1", "83n0", "83n1", "8asp2", "8ahp2", "legion go 2", "go 2"),
        "exclude_regex": None,
    },
    "ZotacZone": {
        "variant": "zotac_zone",
        "dedicated_boards": ("g1a1w", "zotac zone", "zotac gaming zone"),
        "contextual_boards": (),
        "product_tokens": ("zotac gaming zone", "zotac zone", "g1a1w"),
        "compatible_family_tokens": (),
        "exclude_tokens": (),
        "exclude_regex": r"\bzotac\s+(?:gaming\s+)?zone\s+(?:[2-9]|ii|iii)\b",
    },
    "AyaneoNext": {
        "variant": "ayaneo_next",
        "dedicated_boards": ("ayaneo next", "next pro", "next advance"),
        "contextual_boards": ("next",),
        "product_tokens": ("ayaneo next", "next pro", "next advance"),
        "compatible_family_tokens": (),
        "exclude_tokens": ("next 2", "next ii", "next lite"),
        "exclude_regex": r"\bnext\s+(?:[2-9]|ii|iii|iv|lite)\b",
    },
}


def _contains_token(haystack_low: str, token_low: str) -> bool:
    if not haystack_low or not token_low:
        return False
    pattern = r"(?<![a-z0-9+])" + re.escape(token_low) + r"(?![a-z0-9+])"
    return re.search(pattern, haystack_low) is not None


def _load_module(name: str, rel_path: str):
    spec = importlib.util.spec_from_file_location(name, CODE_ROOT / rel_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _parse_env_file(env_file: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not env_file.is_file():
        return values
    for raw in env_file.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        cleaned = val.strip()
        if len(cleaned) >= 2 and cleaned[0] == cleaned[-1] and cleaned[0] in ('"', '\x27'):
            cleaned = cleaned[1:-1]
        values[key.strip()] = cleaned.strip()
    return values


def _should_use_implicit_home_env_file() -> bool:
    if not (os.environ.get("NODE_TEST_CONTEXT") or os.environ.get("POWER_TEST_RUN_ID")):
        return True
    try:
        passwd_home = Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()
        active_home = Path.home().resolve()
        return active_home != passwd_home
    except Exception:
        return False


def resolve_gateway_and_token(
    cli_gateway_url: str | None,
    cli_env_file: Path | None,
) -> tuple[str, str]:
    explicit_env = cli_env_file or (
        Path(os.environ["PT_GATEWAY_ENV_FILE"]) if os.environ.get("PT_GATEWAY_ENV_FILE") else None
    )
    fetch_mod = _load_module("fetch_diag", "scripts/fetch-diag.py")
    if explicit_env is not None:
        env_file: Path | None = explicit_env
    elif _should_use_implicit_home_env_file():
        env_file = Path(getattr(fetch_mod, "DEFAULT_ENV_FILE", Path.home() / ".config" / "power-timeline" / "gateway-admin.env"))
    else:
        env_file = None

    file_vars = _parse_env_file(env_file) if env_file is not None else {}
    gateway_url = (
        (cli_gateway_url or "").strip()
        or os.environ.get("PT_GATEWAY_URL", "").strip()
        or file_vars.get("PT_GATEWAY_URL", "").strip()
        or DEFAULT_GATEWAY_URL
    )
    token = (
        os.environ.get("PT_ADMIN_TOKEN", "").strip()
        or os.environ.get("ADMIN_BEARER_TOKEN", "").strip()
        or file_vars.get("PT_ADMIN_TOKEN", "").strip()
        or file_vars.get("ADMIN_BEARER_TOKEN", "").strip()
    )
    if env_file is not None and token:
        patched_env = dict(os.environ)
        patched_env["PT_GATEWAY_URL"] = gateway_url
        patched_env["PT_ADMIN_TOKEN"] = token
        with patch.dict(os.environ, patched_env, clear=False):
            gateway_url, token = fetch_mod.load_credentials(env_file)
    return gateway_url.rstrip("/"), token


def normalize_missing_mask(raw_mask: Any) -> str:
    if raw_mask is None or isinstance(raw_mask, bool):
        return ""
    if not isinstance(raw_mask, str):
        return ""
    text = raw_mask.strip()
    if text.lower() in ZERO_MISSING_MASKS:
        return ""
    if "," in text:
        parts = sorted({p.strip().lower() for p in text.split(",") if p.strip()})
        return ",".join(parts)
    return text.lower()


def _profile_is_excluded(profile: dict[str, Any], text_low: str) -> bool:
    for ex in profile.get("exclude_tokens", ()):
        if _contains_token(text_low, ex):
            return True
    ex_re = profile.get("exclude_regex")
    if ex_re and re.search(ex_re, text_low) is not None:
        return True
    return False


def _match_product_device_ids(
    product_name: str,
    product_family: str,
    devices: dict[str, dict[str, Any]],
) -> set[str]:
    text_low = f"{product_name.strip()} {product_family.strip()}".strip().lower()
    if not text_low:
        return set()
    matched_ids: set[str] = set()
    for dev_id, profile in devices.items():
        if _profile_is_excluded(profile, text_low):
            continue
        if any(_contains_token(text_low, tok) for tok in profile.get("product_tokens", ())):
            matched_ids.add(dev_id)
    return matched_ids


def validate_replayable_device_fixture(
    doc: Any,
    devices: dict[str, dict[str, Any]],
    dedicated_boards: dict[str, str],
) -> tuple[bool, str | None, str]:
    """Validates that a candidate JSON document under tests/fixtures/devices/*.json satisfies
    the mandatory replayable device fixture contract consumed by Rust device_replay_tests.rs,
    tests/device_replay.test.mjs, and tests/browser/suite.ts.
    """
    if not isinstance(doc, dict):
        return False, None, ""
    if any(str(k).lower() in FORBIDDEN_FIXTURE_TOP_KEYS for k in doc):
        return False, None, ""
    if doc.get("expected_supply") not in ("battery", "external"):
        return False, None, ""
    if "schema_version" in doc:
        sv = doc.get("schema_version")
        if isinstance(sv, bool) or not isinstance(sv, int) or sv < 1:
            return False, None, ""
    if "device_capabilities" in doc and not isinstance(doc.get("device_capabilities"), dict):
        return False, None, ""

    platform = doc.get("platform")
    if not isinstance(platform, dict) or not platform:
        return False, None, ""
    phys_cores = platform.get("physical_cores")
    if isinstance(phys_cores, bool) or not isinstance(phys_cores, int) or not (1 <= phys_cores <= 64):
        return False, None, ""
    cpu_cores = platform.get("cpu_cores")
    if cpu_cores is not None and (
        isinstance(cpu_cores, bool)
        or not isinstance(cpu_cores, int)
        or cpu_cores < phys_cores
        or cpu_cores > 128
    ):
        return False, None, ""

    dmi = platform.get("dmi")
    if not isinstance(dmi, dict) or not dmi:
        return False, None, ""
    for dmi_k, dmi_v in dmi.items():
        if not isinstance(dmi_k, str):
            return False, None, ""
        if dmi_k == "board_name":
            if not isinstance(dmi_v, str) or not dmi_v.strip():
                return False, None, ""
        elif dmi_v is not None and not isinstance(dmi_v, str):
            return False, None, ""
    raw_b = dmi.get("board_name")
    if not isinstance(raw_b, str) or not raw_b.strip():
        return False, None, ""

    sysfs_tree = doc.get("sysfs_tree")
    if not isinstance(sysfs_tree, dict) or not sysfs_tree:
        return False, None, ""
    has_power_supply_entry = False
    for sk, sv in sysfs_tree.items():
        if (
            not isinstance(sk, str)
            or not sk.strip()
            or sk.startswith("/")
            or ".." in Path(sk).parts
            or not isinstance(sv, str)
        ):
            return False, None, ""
        if sk.startswith("class/power_supply/"):
            has_power_supply_entry = True
    if not has_power_supply_entry:
        return False, None, ""

    bname = raw_b.strip().lower()
    raw_p = dmi.get("product_name")
    raw_pf = dmi.get("product_family")
    pname = raw_p.strip() if isinstance(raw_p, str) else ""
    pfamily = raw_pf.strip() if isinstance(raw_pf, str) else ""
    prod_text_low = f"{pname} {pfamily}".strip().lower()

    resolved_dev: str | None = None
    if bname in dedicated_boards:
        cand_dev = dedicated_boards[bname]
        profile = devices[cand_dev]
        if prod_text_low:
            if _profile_is_excluded(profile, prod_text_low):
                return False, None, ""
            p_matches = _match_product_device_ids(pname, pfamily, devices)
            if len(p_matches) > 1 or (len(p_matches) == 1 and next(iter(p_matches)) != cand_dev):
                return False, None, ""
            if not p_matches:
                compat_ok = any(
                    _contains_token(prod_text_low, fam_tok)
                    for fam_tok in profile.get("compatible_family_tokens", ())
                )
                if not compat_ok:
                    return False, None, ""
        resolved_dev = cand_dev
    else:
        p_matches = _match_product_device_ids(pname, pfamily, devices)
        if len(p_matches) == 1:
            resolved_dev = next(iter(p_matches))

    if resolved_dev is None:
        return False, None, ""
    return True, resolved_dev, bname


def build_registered_board_catalog(repo_root: Path, triage_mod: Any | None = None) -> dict[str, Any]:
    devices: dict[str, dict[str, Any]] = {}
    for dev_id, base in BASE_DEVICE_PROFILES.items():
        devices[dev_id] = {
            "device_id": dev_id,
            "variant": base["variant"],
            "dedicated_boards": set(base["dedicated_boards"]),
            "contextual_boards": set(base["contextual_boards"]),
            "product_tokens": list(base["product_tokens"]),
            "compatible_family_tokens": list(base["compatible_family_tokens"]),
            "exclude_tokens": list(base["exclude_tokens"]),
            "exclude_regex": base["exclude_regex"],
        }

    gt_path = repo_root / "tests" / "fixtures" / "hardware_ground_truth.json"
    if not gt_path.is_file():
        gt_path = CODE_ROOT / "tests" / "fixtures" / "hardware_ground_truth.json"
    if gt_path.is_file():
        gt = json.loads(gt_path.read_text(encoding="utf-8"))
        for item in gt.get("devices", []):
            dev_id = str(item.get("rust_device_id") or "").strip()
            variant = str(item.get("variant") or "").strip()
            if not dev_id or not variant:
                continue
            entry = devices.setdefault(
                dev_id,
                {
                    "device_id": dev_id,
                    "variant": variant,
                    "dedicated_boards": set(),
                    "contextual_boards": set(),
                    "product_tokens": [],
                    "compatible_family_tokens": [],
                    "exclude_tokens": [],
                    "exclude_regex": None,
                },
            )
            entry["variant"] = variant
            for tok in item.get("dmi_tokens", []):
                tok_low = str(tok or "").strip().lower()
                if tok_low and tok_low not in entry["product_tokens"]:
                    entry["product_tokens"].append(tok_low)

    dedicated_boards: dict[str, str] = {}
    contextual_boards: dict[str, set[str]] = {}
    variant_to_devices: dict[str, set[str]] = {}
    device_id_by_lower: dict[str, str] = {}

    for dev_id, entry in devices.items():
        device_id_by_lower[dev_id.lower()] = dev_id
        variant_to_devices.setdefault(entry["variant"], set()).add(dev_id)
        for b in entry["dedicated_boards"]:
            dedicated_boards[b] = dev_id
        for cb in entry["contextual_boards"]:
            contextual_boards.setdefault(cb, set()).add(dev_id)

    fixture_boards: dict[str, set[str]] = {}
    valid_device_fixtures: set[Path] = set()
    devices_dir = repo_root / "tests" / "fixtures" / "devices"
    if devices_dir.is_dir() and not devices_dir.is_symlink():
        for fp in sorted(devices_dir.iterdir()):
            if fp.is_symlink() or not fp.is_file() or not fp.name.endswith(".json"):
                continue
            try:
                doc = json.loads(fp.read_text(encoding="utf-8"))
            except Exception:
                continue
            ok_fixture, resolved_dev, bname = validate_replayable_device_fixture(doc, devices, dedicated_boards)
            if not ok_fixture or resolved_dev is None or not bname:
                continue
            valid_device_fixtures.add(fp.resolve())
            fixture_boards.setdefault(bname, set()).add(resolved_dev)
            if bname not in dedicated_boards:
                contextual_boards.setdefault(bname, set()).add(resolved_dev)

    return {
        "devices": devices,
        "device_id_by_lower": device_id_by_lower,
        "dedicated_boards": dedicated_boards,
        "contextual_boards": contextual_boards,
        "fixture_boards": fixture_boards,
        "valid_device_fixtures": valid_device_fixtures,
        "variant_to_devices": variant_to_devices,
        "known_variants": set(variant_to_devices.keys()),
    }


def resolve_dmi_identity(
    dmi: dict[str, Any],
    catalog: dict[str, Any],
    triage_mod: Any | None = None,
) -> tuple[str | None, str | None, bool, str]:
    """Resolves `(board_name, product_name, product_family)` to a physical `(device_id, variant)`
    without letting a known product_name mask an unregistered board_name or conflating distinct
    physical motherboards that share a display `variant`.

    Returns: `(resolved_device_id | None, resolved_variant | None, is_ambiguous: bool, reason: str)`
    """
    for dmi_key in ("board_name", "product_name", "product_family", "board_vendor", "sys_vendor"):
        if dmi_key in dmi and dmi[dmi_key] is not None and not isinstance(dmi[dmi_key], str):
            return None, None, False, f"malformed_dmi_field_type:{dmi_key}:{type(dmi[dmi_key]).__name__}"

    raw_bname = dmi.get("board_name")
    raw_pname = dmi.get("product_name")
    raw_pfamily = dmi.get("product_family")
    bname = raw_bname.strip() if isinstance(raw_bname, str) else ""
    pname = raw_pname.strip() if isinstance(raw_pname, str) else ""
    pfamily = raw_pfamily.strip() if isinstance(raw_pfamily, str) else ""
    b_low = bname.lower()
    prod_text_low = f"{pname} {pfamily}".strip().lower()

    if not b_low and not prod_text_low:
        return None, None, False, "missing_dmi_identity"
    if not b_low:
        return None, None, False, "missing_board_name"

    devices: dict[str, dict[str, Any]] = catalog["devices"]
    dedicated_boards: dict[str, str] = catalog["dedicated_boards"]
    contextual_boards: dict[str, set[str]] = catalog["contextual_boards"]

    product_matches = _match_product_device_ids(pname, pfamily, devices)
    if len(product_matches) > 1:
        return None, None, True, f"ambiguous_product_identity:{sorted(product_matches)}"
    product_dev_id = next(iter(product_matches)) if len(product_matches) == 1 else None

    if b_low:
        if b_low in dedicated_boards:
            board_dev_id = dedicated_boards[b_low]
            profile = devices[board_dev_id]
            if prod_text_low:
                if _profile_is_excluded(profile, prod_text_low):
                    return None, None, True, f"board_product_conflict:{board_dev_id}_excluded_by_{pname or pfamily}"
                if product_dev_id is not None and product_dev_id != board_dev_id:
                    return None, None, True, f"board_product_conflict:{board_dev_id}!={product_dev_id}"
                if product_dev_id is None:
                    compat_ok = any(
                        _contains_token(prod_text_low, fam_tok)
                        for fam_tok in profile.get("compatible_family_tokens", ())
                    )
                    if not compat_ok:
                        return None, None, True, f"board_product_conflict:{board_dev_id}_unrecognized_product:{pname or pfamily}"
            return board_dev_id, profile["variant"], False, "matched_dedicated_board"

        if b_low in contextual_boards:
            candidates = contextual_boards[b_low]
            if not prod_text_low:
                return None, None, True, f"contextual_board_requires_product_name:{bname}"
            if product_dev_id is None:
                return None, None, False, f"unrecognized_product_for_contextual_board:{bname}:{pname or pfamily}"
            if product_dev_id not in candidates:
                return None, None, True, f"contextual_board_device_conflict:{bname}->{product_dev_id}"
            return product_dev_id, devices[product_dev_id]["variant"], False, "matched_contextual_board_with_product"

        # Non-empty board_name is NOT in any registered board table -> NEVER let product_name mask it!
        return None, None, False, f"unregistered_board_name:{bname}"

    return None, None, False, "missing_board_name"


def resolve_sensor_gap_board(
    board_name: str,
    hardware_matrix: list[dict[str, Any]],
    catalog: dict[str, Any],
    triage_mod: Any | None = None,
) -> tuple[str | None, str | None, bool, str]:
    """Resolves a Worker `/v1/admin/stats` `sensor_gaps` entry (`board_name`, no `product_name`)
    to a physical `(device_id, variant)` by joining against `hardware_matrix` first and falling back
    to dedicated board rules or unambiguous single-device fixture evidence.
    """
    b_low = board_name.strip().lower()
    if not b_low or b_low == "unknown":
        return None, None, False, "missing_or_unknown_board_name"

    devices: dict[str, dict[str, Any]] = catalog["devices"]
    matching_hw = [
        row for row in hardware_matrix
        if isinstance(row, dict) and str(row.get("board_name") or "").strip().lower() == b_low
    ]
    if matching_hw:
        resolved_dev_ids: set[str] = set()
        unresolved_reasons: list[tuple[bool, str]] = []
        for row in matching_hw:
            dev_id, _variant, is_ambig, reason = resolve_dmi_identity(row, catalog, triage_mod)
            if dev_id is None:
                unresolved_reasons.append((is_ambig, reason))
            else:
                resolved_dev_ids.add(dev_id)

        if len(resolved_dev_ids) > 1:
            return None, None, True, f"ambiguous_hardware_matrix_devices:{sorted(resolved_dev_ids)}"
        if resolved_dev_ids and unresolved_reasons:
            # Same board_name paired with both a known handheld and an conflicting/unrecognized product
            # (e.g. LNVNB161216 -> 83N6 + IdeaPad Slim 5, or NEXT -> AYANEO NEXT + AYANEO NEXT 2)
            return None, None, True, f"ambiguous_hardware_matrix_mixed_products:{board_name}"
        if not resolved_dev_ids:
            any_ambig = any(a for a, _ in unresolved_reasons) or len(matching_hw) > 1
            first_reason = unresolved_reasons[0][1] if unresolved_reasons else "unresolved_hardware_matrix"
            return None, None, any_ambig, f"hardware_matrix_{first_reason}"

        sole_dev_id = next(iter(resolved_dev_ids))
        return sole_dev_id, devices[sole_dev_id]["variant"], False, "resolved_via_hardware_matrix"

    dedicated_boards: dict[str, str] = catalog["dedicated_boards"]
    if b_low in dedicated_boards:
        dev_id = dedicated_boards[b_low]
        return dev_id, devices[dev_id]["variant"], False, "resolved_via_dedicated_board"

    fixture_boards: dict[str, set[str]] = catalog["fixture_boards"]
    contextual_boards: dict[str, set[str]] = catalog["contextual_boards"]
    candidates = fixture_boards.get(b_low) or contextual_boards.get(b_low) or set()
    if len(candidates) == 1:
        dev_id = next(iter(candidates))
        return dev_id, devices[dev_id]["variant"], False, "resolved_via_registered_fixture_evidence"
    if len(candidates) > 1:
        return None, None, True, f"ambiguous_board_without_hardware_matrix:{sorted(candidates)}"
    return None, None, False, f"unregistered_board_name:{board_name}"


def _resolve_ledger_gap_keys(
    gap_entry: dict[str, Any],
    catalog: dict[str, Any],
    triage_mod: Any | None = None,
) -> tuple[set[tuple[str, str]], dict[str, Any] | None]:
    """Builds physical-device-scoped `(f"device:{DeviceId}", normalized_mask)` lookup entries for a
    ledger sensor-gap disposition. Validates EVERY present identity field (`board_name`, `device_id`,
    `rust_device_id`, `product_name`, `product_family`, `variant`) independently and rejects any
    cross-motherboard conflict, unregistered board_name, or multi-motherboard ambiguity.
    """
    raw_mask_val = gap_entry.get("missing_mask")
    if not isinstance(raw_mask_val, str):
        return set(), {"source": "ledger:invalid_sensor_gap", "entry": gap_entry, "message": "missing_mask must be a non-empty string"}
    mask = normalize_missing_mask(raw_mask_val)
    if not mask:
        return set(), {"source": "ledger:invalid_sensor_gap", "entry": gap_entry, "message": "Empty or zero missing_mask"}

    for id_field in ("device_id", "rust_device_id", "board_name", "product_name", "product_family", "variant"):
        if id_field in gap_entry and gap_entry[id_field] is not None and not isinstance(gap_entry[id_field], str):
            return set(), {
                "source": "ledger:invalid_sensor_gap",
                "entry": gap_entry,
                "message": f"Identity field {id_field} must be a string when present",
            }

    raw_dev_1 = (gap_entry.get("device_id") or "").strip()
    raw_dev_2 = (gap_entry.get("rust_device_id") or "").strip()
    raw_board = (gap_entry.get("board_name") or "").strip()
    raw_product = (gap_entry.get("product_name") or "").strip()
    raw_pfamily = (gap_entry.get("product_family") or "").strip()
    raw_variant = (gap_entry.get("variant") or "").strip().lower()
    b_low = raw_board.lower()

    if not (raw_dev_1 or raw_dev_2 or raw_board or raw_product or raw_pfamily or raw_variant):
        return set(), {
            "source": "ledger:invalid_sensor_gap",
            "entry": gap_entry,
            "message": "Sensor gap disposition must specify at least one physical target identity field",
        }

    devices: dict[str, dict[str, Any]] = catalog["devices"]
    dev_by_low: dict[str, str] = catalog["device_id_by_lower"]
    dedicated_boards: dict[str, str] = catalog["dedicated_boards"]
    contextual_boards: dict[str, set[str]] = catalog["contextual_boards"]
    fixture_boards: dict[str, set[str]] = catalog["fixture_boards"]
    variant_to_devices: dict[str, set[str]] = catalog["variant_to_devices"]

    constraints: list[tuple[str, set[str]]] = []

    if raw_dev_1:
        d1 = dev_by_low.get(raw_dev_1.lower())
        if d1 is None:
            return set(), {
                "source": "ledger:invalid_sensor_gap",
                "entry": gap_entry,
                "message": f"Unknown device_id: {raw_dev_1}",
            }
        constraints.append((f"device_id={raw_dev_1}", {d1}))

    if raw_dev_2:
        d2 = dev_by_low.get(raw_dev_2.lower())
        if d2 is None:
            return set(), {
                "source": "ledger:invalid_sensor_gap",
                "entry": gap_entry,
                "message": f"Unknown rust_device_id: {raw_dev_2}",
            }
        constraints.append((f"rust_device_id={raw_dev_2}", {d2}))

    if b_low:
        # Concrete board_name MUST be an exact registered board; NEVER feed unregistered board_name into product token matching!
        if b_low in dedicated_boards:
            board_cands = {dedicated_boards[b_low]}
        elif b_low in fixture_boards or b_low in contextual_boards:
            board_cands = set(fixture_boards.get(b_low, set())) | set(contextual_boards.get(b_low, set()))
        else:
            return set(), {
                "source": "ledger:invalid_sensor_gap",
                "entry": gap_entry,
                "message": f"Unregistered board_name in sensor_gap_dispositions: {raw_board}",
            }
        constraints.append((f"board_name={raw_board}", board_cands))

    if raw_product or raw_pfamily:
        if b_low:
            dmi_dev, _var, _ambig, reason = resolve_dmi_identity(
                {"board_name": raw_board, "product_name": raw_product, "product_family": raw_pfamily},
                catalog,
                triage_mod,
            )
            if dmi_dev is None:
                return set(), {
                    "source": "ledger:conflicting_sensor_gap_identity" if "conflict" in reason else "ledger:invalid_sensor_gap",
                    "entry": gap_entry,
                    "message": f"Cannot resolve (board_name, product_name) in sensor_gap_dispositions: {reason}",
                }
            constraints.append((f"dmi=({raw_board},{raw_product or raw_pfamily})", {dmi_dev}))
        else:
            p_matches = _match_product_device_ids(raw_product, raw_pfamily, devices)
            if not p_matches:
                return set(), {
                    "source": "ledger:invalid_sensor_gap",
                    "entry": gap_entry,
                    "message": f"Unrecognized product_name in sensor_gap_dispositions: {raw_product or raw_pfamily}",
                }
            constraints.append((f"product_name={raw_product or raw_pfamily}", p_matches))

    if raw_variant:
        v_cands = variant_to_devices.get(raw_variant)
        if not v_cands:
            return set(), {
                "source": "ledger:invalid_sensor_gap",
                "entry": gap_entry,
                "message": f"Unknown variant {raw_variant} in sensor_gap_dispositions",
            }
        constraints.append((f"variant={raw_variant}", set(v_cands)))

    effective = set(constraints[0][1])
    for _lbl, cset in constraints[1:]:
        effective &= cset

    if not effective:
        detail = "; ".join(f"{lbl}->{sorted(cset)}" for lbl, cset in constraints)
        return set(), {
            "source": "ledger:conflicting_sensor_gap_identity",
            "entry": gap_entry,
            "message": f"Conflicting physical hardware identities in sensor_gap_dispositions: {detail}",
        }

    if len(effective) > 1:
        return set(), {
            "source": "ledger:ambiguous_sensor_gap",
            "entry": gap_entry,
            "candidates": sorted(effective),
            "message": (
                f"Ambiguous sensor_gap_dispositions entry spans multiple physical motherboards {sorted(effective)}; "
                "specify exact board_name or rust_device_id instead."
            ),
        }

    resolved_dev_id = next(iter(effective))
    return {(f"device:{resolved_dev_id}", mask)}, None


def load_disposition_ledger(
    ledger_path: Path,
    repo_root: Path = ROOT,
    catalog: dict[str, Any] | None = None,
    triage_mod: Any | None = None,
) -> tuple[dict[str, dict[str, Any]], set[tuple[str, str]], list[dict[str, Any]]]:
    issues: list[dict[str, Any]] = []
    by_code: dict[str, dict[str, Any]] = {}
    allowed_gaps: set[tuple[str, str]] = set()
    resolved_root = repo_root.resolve()

    if not ledger_path.is_file():
        issues.append({
            "source": "ledger:missing_file",
            "ledger": str(ledger_path),
            "message": f"Disposition ledger file not found: {ledger_path}",
        })
        return by_code, allowed_gaps, issues

    try:
        raw = json.loads(ledger_path.read_text(encoding="utf-8"))
    except Exception as exc:
        issues.append({
            "source": "ledger:invalid_json",
            "ledger": str(ledger_path),
            "error": str(exc),
        })
        return by_code, allowed_gaps, issues

    if not isinstance(raw, dict) or raw.get("version") != 1:
        issues.append({
            "source": "ledger:invalid_schema",
            "ledger": str(ledger_path),
            "message": "Disposition ledger root must be a version=1 JSON object",
        })
        return by_code, allowed_gaps, issues

    active_catalog = (
        catalog
        if (catalog is not None and "valid_device_fixtures" in catalog)
        else build_registered_board_catalog(repo_root, triage_mod)
    )
    valid_device_fixtures: set[Path] = set(active_catalog["valid_device_fixtures"])

    def _verify_fixture_path(fixture_rel: Any, context_id: str) -> bool:
        if not isinstance(fixture_rel, str) or not fixture_rel.strip():
            issues.append({
                "source": "ledger:missing_fixture",
                "id": context_id,
                "fixture": fixture_rel,
                "message": f"VERIFIED entry {context_id} must reference a non-empty fixture path",
            })
            return False
        rel = Path(fixture_rel.strip())
        candidate = repo_root / rel
        if rel.is_absolute() or ".." in rel.parts or candidate.is_symlink():
            issues.append({
                "source": "ledger:unsafe_fixture_path",
                "id": context_id,
                "fixture": fixture_rel,
            })
            return False
        cur = repo_root
        for part in rel.parts:
            cur = cur / part
            if cur.is_symlink():
                issues.append({
                    "source": "ledger:unsafe_fixture_path",
                    "id": context_id,
                    "fixture": fixture_rel,
                })
                return False
        resolved = candidate.resolve()
        if not resolved.is_relative_to(resolved_root):
            issues.append({
                "source": "ledger:unsafe_fixture_path",
                "id": context_id,
                "fixture": fixture_rel,
            })
            return False
        if len(rel.parts) != 4 or rel.parts[:3] != ("tests", "fixtures", "devices") or not rel.name.endswith(".json"):
            issues.append({
                "source": "ledger:invalid_fixture",
                "id": context_id,
                "fixture": fixture_rel,
                "message": (
                    f"VERIFIED entry {context_id} must reference a valid replayable device fixture "
                    f"under tests/fixtures/devices/*.json, got: {fixture_rel}"
                ),
            })
            return False
        if not resolved.is_file():
            issues.append({
                "source": "ledger:missing_fixture",
                "id": context_id,
                "fixture": fixture_rel,
                "message": f"VERIFIED entry {context_id} references non-existent fixture: {fixture_rel}",
            })
            return False
        if resolved not in valid_device_fixtures:
            issues.append({
                "source": "ledger:invalid_fixture",
                "id": context_id,
                "fixture": fixture_rel,
                "message": (
                    f"VERIFIED entry {context_id} must reference a valid replayable device fixture "
                    f"under tests/fixtures/devices/*.json, got: {fixture_rel}"
                ),
            })
            return False
        return True

    dispositions = raw.get("dispositions", [])
    if not isinstance(dispositions, list):
        issues.append({
            "source": "ledger:invalid_schema",
            "message": "dispositions must be a list",
        })
        dispositions = []

    for entry in dispositions:
        if not isinstance(entry, dict):
            issues.append({"source": "ledger:invalid_entry", "entry": entry})
            continue
        code = str(entry.get("code") or "").strip().upper()
        status = str(entry.get("status") or "").strip().upper()
        version_reported = str(entry.get("version_reported") or "").strip()
        fix_commit = str(entry.get("fix_commit") or "").strip()
        summary = str(entry.get("summary") or "").strip()
        fixture = entry.get("fixture")

        if not code:
            issues.append({"source": "ledger:invalid_entry", "entry": entry, "message": "Missing diagnostic code"})
            continue
        if code in by_code:
            issues.append({"source": "ledger:duplicate_code", "code": code})
            continue
        if status not in VALID_DISPOSITION_STATUSES:
            issues.append({
                "source": "ledger:invalid_status",
                "code": code,
                "status": entry.get("status"),
            })
            continue
        if not version_reported or not summary:
            issues.append({
                "source": "ledger:incomplete_entry",
                "code": code,
                "message": "version_reported and summary are required",
            })
            continue
        if status == "VERIFIED":
            if not fix_commit:
                issues.append({
                    "source": "ledger:incomplete_entry",
                    "code": code,
                    "message": "VERIFIED disposition requires fix_commit",
                })
                continue
            if not _verify_fixture_path(fixture, code):
                continue
        by_code[code] = {
            "code": code,
            "status": status,
            "version_reported": version_reported,
            "fix_commit": fix_commit,
            "fixture": fixture,
            "summary": summary,
        }

    for field_name in ("sensor_gap_dispositions", "allowed_sensor_gaps"):
        if field_name in raw and raw[field_name] is not None and not isinstance(raw[field_name], list):
            issues.append({
                "source": "ledger:invalid_schema",
                "message": f"{field_name} must be a list",
            })

    raw_gaps = [
        *(raw.get("sensor_gap_dispositions") if isinstance(raw.get("sensor_gap_dispositions"), list) else []),
        *(raw.get("allowed_sensor_gaps") if isinstance(raw.get("allowed_sensor_gaps"), list) else []),
    ]
    for gap_entry in raw_gaps:
        if not isinstance(gap_entry, dict):
            issues.append({"source": "ledger:invalid_sensor_gap", "entry": gap_entry})
            continue
        raw_status = gap_entry.get("status")
        raw_summary = gap_entry.get("summary")
        raw_mask = gap_entry.get("missing_mask")
        gstatus = raw_status.strip().upper() if isinstance(raw_status, str) else ""
        gsummary = raw_summary.strip() if isinstance(raw_summary, str) else ""
        mask = normalize_missing_mask(raw_mask)
        if not mask or gstatus not in VALID_DISPOSITION_STATUSES or not gsummary:
            issues.append({"source": "ledger:invalid_sensor_gap", "entry": gap_entry})
            continue
        target_label = next(
            (
                gap_entry[k].strip()
                for k in ("board_name", "device_id", "rust_device_id", "product_name", "product_family", "variant")
                if isinstance(gap_entry.get(k), str) and gap_entry[k].strip()
            ),
            "",
        )
        if not target_label:
            issues.append({"source": "ledger:invalid_sensor_gap", "entry": gap_entry})
            continue
        if gstatus == "VERIFIED" and not _verify_fixture_path(gap_entry.get("fixture"), f"{target_label}:{mask}"):
            continue

        gap_keys, err_issue = _resolve_ledger_gap_keys(gap_entry, active_catalog, triage_mod)
        if err_issue is not None:
            issues.append(err_issue)
            continue
        allowed_gaps.update(gap_keys)

    return by_code, allowed_gaps, issues


def _http_get_json(url: str, token: str, timeout: float = 12.0) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "User-Agent": "power-timeline-diag-sweep/1.0",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw_bytes = resp.read()
    except urllib.error.HTTPError as exc:
        try:
            detail = exc.read().decode("utf-8", errors="replace").strip()
        except Exception as read_exc:
            detail = f"<body read failed: {read_exc}>"
        raise RuntimeError(f"HTTP {exc.code} for {url}: {detail[:240]}") from exc
    except http.client.HTTPException as exc:
        raise RuntimeError(f"HTTP transport error for {url}: {type(exc).__name__}: {exc}") from exc

    payload = json.loads(raw_bytes.decode("utf-8"))
    if not isinstance(payload, dict):
        raise ValueError(f"Expected JSON object from {url}, got {type(payload).__name__}")
    return payload


def _is_optional_str(val: Any) -> bool:
    return val is None or isinstance(val, str)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--gateway-url", default=None)
    ap.add_argument("--env-file", type=Path, default=None)
    ap.add_argument("--repo-root", type=Path, default=None, help="Override repository root for isolated fixture/ledger validation")
    ap.add_argument("--ledger", type=Path, default=None)
    ap.add_argument("--limit", type=int, default=100)
    ap.add_argument("--window-days", type=float, default=14.0)
    ap.add_argument("--now", type=float, default=None, help="Override current unix timestamp for deterministic tests")
    ap.add_argument("--require-credentials", action="store_true")
    ap.add_argument("--strict-warn", action="store_true", help="Compatibility flag (ERROR and WARN are both blocked by default)")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)

    base, token = resolve_gateway_and_token(args.gateway_url, args.env_file)
    if not token:
        msg = "PT_ADMIN_TOKEN not set (checked env and gateway-admin.env); skipping cloud diagnostic sweep (pass --require-credentials to enforce)."
        if args.require_credentials:
            if args.json:
                print(json.dumps({"ok": False, "skipped": False, "error": "missing_credentials"}))
            else:
                print(f"ERROR: {msg}", file=sys.stderr)
            return 2
        if args.json:
            print(json.dumps({"ok": True, "skipped": True, "reason": "missing_credentials"}))
        else:
            print(msg)
        return 0

    active_root = args.repo_root.resolve() if args.repo_root is not None else ROOT.resolve()
    ledger_path = args.ledger if args.ledger is not None else (active_root / "docs" / "verification" / "diag_disposition_ledger.json")
    triage = _load_module("triage_diag", "scripts/triage-diag.py")
    catalog = build_registered_board_catalog(active_root, triage)
    ledger_by_code, allowed_gaps, issues = load_disposition_ledger(ledger_path, active_root, catalog, triage)

    req_limit = max(1, min(args.limit, 100))
    try:
        stats = _http_get_json(f"{base}/v1/admin/stats", token)
        diag_list = _http_get_json(f"{base}/v1/admin/diagnostics?limit={req_limit}", token)
    except Exception as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}))
        else:
            print(f"ERROR: cloud gateway request failed: {exc}", file=sys.stderr)
        return 2

    if ("ok" in stats and stats.get("ok") is not True) or stats.get("error") is not None:
        issues.append({
            "source": "admin/stats:endpoint_failed",
            "ok": stats.get("ok"),
            "error": stats.get("error"),
            "message": "/v1/admin/stats returned explicit non-ok failure payload",
        })

    if ("ok" in diag_list and diag_list.get("ok") is not True) or diag_list.get("error") is not None:
        issues.append({
            "source": "admin/diagnostics:endpoint_failed",
            "ok": diag_list.get("ok"),
            "error": diag_list.get("error"),
            "message": "/v1/admin/diagnostics returned explicit non-ok failure payload",
        })

    raw_hw_matrix = stats.get("hardware_matrix")
    hardware_matrix: list[dict[str, Any]] = []
    indexed_hw_matrix: list[tuple[int, dict[str, Any]]] = []
    if not isinstance(raw_hw_matrix, list):
        issues.append({
            "source": "admin/stats:invalid_schema",
            "field": "hardware_matrix",
            "actual_type": type(raw_hw_matrix).__name__,
            "message": "/v1/admin/stats hardware_matrix must be a JSON list",
        })
    else:
        for idx, row in enumerate(raw_hw_matrix):
            if not isinstance(row, dict):
                issues.append({
                    "source": "admin/stats:invalid_entry",
                    "field": "hardware_matrix",
                    "index": idx,
                    "actual_type": type(row).__name__,
                    "message": "hardware_matrix row must be a JSON object",
                })
                continue
            raw_bname = row.get("board_name")
            if not isinstance(raw_bname, str) or not raw_bname.strip():
                issues.append({
                    "source": "admin/stats:invalid_entry",
                    "field": "hardware_matrix",
                    "index": idx,
                    "row": row,
                    "message": "hardware_matrix row must contain a non-empty string board_name",
                })
                continue
            if not (
                _is_optional_str(row.get("product_name"))
                and _is_optional_str(row.get("board_vendor"))
                and _is_optional_str(row.get("product_family"))
            ):
                issues.append({
                    "source": "admin/stats:invalid_entry",
                    "field": "hardware_matrix",
                    "index": idx,
                    "row": row,
                    "message": "hardware_matrix DMI identity fields must be strings when present",
                })
                continue
            hardware_matrix.append(row)
            indexed_hw_matrix.append((idx, row))

    raw_sensor_gaps = stats.get("sensor_gaps")
    indexed_sensor_gaps: list[tuple[int, dict[str, Any], str, str, str]] = []
    if not isinstance(raw_sensor_gaps, list):
        issues.append({
            "source": "admin/stats:invalid_schema",
            "field": "sensor_gaps",
            "actual_type": type(raw_sensor_gaps).__name__,
            "message": "/v1/admin/stats sensor_gaps must be a JSON list",
        })
    else:
        for idx, row in enumerate(raw_sensor_gaps):
            if not isinstance(row, dict):
                issues.append({
                    "source": "admin/stats:invalid_entry",
                    "field": "sensor_gaps",
                    "index": idx,
                    "actual_type": type(row).__name__,
                    "message": "sensor_gaps row must be a JSON object",
                })
                continue
            raw_bname = row.get("board_name")
            raw_mask = row.get("missing_mask")
            bname = raw_bname.strip() if isinstance(raw_bname, str) else ""
            norm_mask = normalize_missing_mask(raw_mask)
            if not isinstance(raw_bname, str) or not bname or not isinstance(raw_mask, str) or not norm_mask:
                issues.append({
                    "source": "admin/stats:invalid_entry",
                    "field": "sensor_gaps",
                    "index": idx,
                    "board_name": bname or None,
                    "missing_mask": raw_mask,
                    "row": row,
                    "message": "sensor_gaps row must contain non-empty string board_name and non-zero missing_mask",
                })
                continue
            indexed_sensor_gaps.append((idx, row, bname, raw_mask.strip(), norm_mask))

    # Pre-analyze hardware_matrix rows by board_name to surface multi-product ambiguity on shared boards
    hw_resolutions: list[tuple[int, dict[str, Any], str | None, str | None, bool, str]] = []
    board_outcomes: dict[str, set[str]] = {}
    for idx, hw in indexed_hw_matrix:
        dev_id, variant, is_ambig, reason = resolve_dmi_identity(hw, catalog, triage)
        hw_resolutions.append((idx, hw, dev_id, variant, is_ambig, reason))
        b_low = (hw.get("board_name") or "").strip().lower()
        if b_low:
            pname_low = (hw.get("product_name") or "").strip().lower()
            outcome_tag = f"dev:{dev_id}" if dev_id is not None else f"untracked:{pname_low or reason}"
            board_outcomes.setdefault(b_low, set()).add(outcome_tag)

    conflicted_boards: set[str] = {
        b_low for b_low, outcomes in board_outcomes.items() if len(outcomes) > 1
    }

    for idx, hw, dev_id, _variant, is_ambig, reason in hw_resolutions:
        bname = (hw.get("board_name") or "").strip()
        pname = (hw.get("product_name") or "").strip()
        bvendor = (hw.get("board_vendor") or "").strip()
        b_low = bname.lower()
        board_conflict = b_low in conflicted_boards
        if dev_id is None:
            effective_ambig = is_ambig or board_conflict
            effective_reason = (
                f"ambiguous_board_products:{bname}:{reason}"
                if (board_conflict and not is_ambig)
                else reason
            )
            issues.append({
                "source": "admin/stats:untracked_hardware",
                "index": idx,
                "board_vendor": bvendor,
                "board_name": bname,
                "product_name": pname,
                "ambiguous": effective_ambig,
                "reason": effective_reason,
                "installs": hw.get("installs", 0),
            })
        elif board_conflict:
            # Even if this individual row resolved, only flag board-level conflict if multiple VALID distinct
            # devices share the exact same board_name in hardware_matrix (mixed valid + invalid already
            # emits untracked_hardware with ambiguous=True on the conflicting row and blocks sensor_gaps).
            distinct_valid_devs = {
                out for out in board_outcomes.get(b_low, set()) if out.startswith("dev:")
            }
            if len(distinct_valid_devs) > 1:
                issues.append({
                    "source": "admin/stats:untracked_hardware",
                    "index": idx,
                    "board_vendor": bvendor,
                    "board_name": bname,
                    "product_name": pname,
                    "ambiguous": True,
                    "reason": f"ambiguous_board_multiple_devices:{bname}:{sorted(distinct_valid_devs)}",
                    "installs": hw.get("installs", 0),
                })

    for idx, gap, bname, raw_mask_str, norm_mask in indexed_sensor_gaps:
        dev_id, variant, is_ambig, reason = resolve_sensor_gap_board(bname, hardware_matrix, catalog, triage)
        if dev_id is None:
            issues.append({
                "source": "admin/stats:sensor_gaps",
                "index": idx,
                "known_board": False,
                "ambiguous": is_ambig,
                "reason": reason,
                "board_name": bname,
                "missing_mask": raw_mask_str,
                "installs": gap.get("installs", 0),
            })
        elif (f"device:{dev_id}", norm_mask) not in allowed_gaps:
            issues.append({
                "source": "admin/stats:sensor_gaps",
                "index": idx,
                "known_board": True,
                "device_id": dev_id,
                "variant": variant,
                "board_name": bname,
                "missing_mask": raw_mask_str,
                "installs": gap.get("installs", 0),
            })

    now_ts = float(args.now) if args.now is not None else time.time()
    cutoff_ts = now_ts - float(args.window_days) * 86400.0
    raw_reports = diag_list.get("reports")
    if not isinstance(raw_reports, list):
        issues.append({
            "source": "admin/diagnostics:invalid_schema",
            "field": "reports",
            "actual_type": type(raw_reports).__name__,
            "message": "/v1/admin/diagnostics reports must be a JSON list",
        })
        reports: list[Any] = []
    else:
        reports = raw_reports

    if len(reports) >= req_limit:
        timestamps = [
            float(r["created_at"])
            for r in reports
            if isinstance(r, dict)
            and isinstance(r.get("created_at"), (int, float))
            and not isinstance(r.get("created_at"), bool)
            and r["created_at"] > 0
        ]
        reached_cutoff = any(ts < cutoff_ts for ts in timestamps)
        if not reached_cutoff:
            issues.append({
                "source": "admin/diagnostics:window_truncated",
                "limit": req_limit,
                "returned": len(reports),
                "window_days": args.window_days,
                "oldest_created_at": int(min(timestamps)) if timestamps else None,
                "cutoff_ts": int(cutoff_ts),
                "message": (
                    f"/v1/admin/diagnostics?limit={req_limit} returned {len(reports)} report(s) without covering "
                    f"the full {args.window_days:g}-day window; paginate or archive older reports before release."
                ),
            })

    checked_reports = 0
    dispositioned_reports = 0
    aged_out_reports = 0

    for idx, meta in enumerate(reports):
        if not isinstance(meta, dict):
            issues.append({
                "source": "admin/diagnostics:invalid_report_entry",
                "index": idx,
                "actual_type": type(meta).__name__,
                "meta": meta,
            })
            continue

        created_at = meta.get("created_at")
        if created_at is not None:
            if isinstance(created_at, bool) or not isinstance(created_at, (int, float)) or created_at <= 0:
                issues.append({
                    "source": "admin/diagnostics:invalid_report_entry",
                    "code": str(meta.get("code") or "").strip().upper() or None,
                    "created_at": created_at,
                    "message": "Report entry has invalid created_at timestamp",
                })
            elif float(created_at) < cutoff_ts:
                aged_out_reports += 1
                continue

        code = str(meta.get("code") or "").strip().upper()
        if not code:
            issues.append({
                "source": "admin/diagnostics:invalid_report_entry",
                "meta": meta,
                "message": "Missing diagnostic report code",
            })
            continue

        if code in ledger_by_code:
            dispositioned_reports += 1
            continue

        encoded = urllib.parse.quote(code, safe="")
        try:
            bundle = _http_get_json(f"{base}/v1/admin/diagnostics/{encoded}", token)
        except Exception as exc:
            issues.append({
                "source": "admin/diagnostics:fetch_failed",
                "code": code,
                "error": str(exc),
            })
            continue

        checked_reports += 1
        try:
            if "ok" in bundle and bundle.get("ok") is not True:
                issues.append({
                    "source": "admin/diagnostics:malformed_bundle",
                    "code": code,
                    "ok": bundle.get("ok"),
                    "error": bundle.get("error"),
                    "message": "Diagnostic bundle payload returned explicit non-ok failure envelope",
                })
                continue

            platform_raw = bundle.get("platform")
            hardware_raw = bundle.get("hardware")
            if not isinstance(platform_raw, dict):
                issues.append({
                    "source": "admin/diagnostics:malformed_bundle",
                    "code": code,
                    "field": "platform",
                    "message": "Bundle platform must be a JSON object",
                })
                continue
            if hardware_raw is not None and not isinstance(hardware_raw, dict):
                issues.append({
                    "source": "admin/diagnostics:malformed_bundle",
                    "code": code,
                    "field": "hardware",
                    "message": "Bundle hardware field must be a JSON object when present",
                })
                continue

            platform_dmi = platform_raw.get("dmi")
            if not isinstance(platform_dmi, dict) or not platform_dmi:
                issues.append({
                    "source": "admin/diagnostics:malformed_bundle",
                    "code": code,
                    "field": "platform.dmi",
                    "message": "Bundle platform.dmi must be a non-empty JSON object",
                })
                continue

            bad_dmi_fields: list[str] = []
            for dmi_k, dmi_v in platform_dmi.items():
                if dmi_k == "board_name":
                    if not isinstance(dmi_v, str):
                        bad_dmi_fields.append(f"platform.dmi.{dmi_k}:{type(dmi_v).__name__}")
                elif not _is_optional_str(dmi_v):
                    bad_dmi_fields.append(f"platform.dmi.{dmi_k}:{type(dmi_v).__name__}")
            if bad_dmi_fields:
                issues.append({
                    "source": "admin/diagnostics:malformed_bundle",
                    "code": code,
                    "invalid_dmi_fields": bad_dmi_fields,
                    "message": f"Bundle platform.dmi fields must be strings, got invalid types: {bad_dmi_fields}",
                })
                continue

            dmi = dict(platform_dmi)
            raw_bname = dmi.get("board_name")
            if not isinstance(raw_bname, str) or not raw_bname.strip():
                issues.append({
                    "source": "admin/diagnostics:malformed_bundle",
                    "code": code,
                    "field": "platform.dmi.board_name",
                    "message": "Bundle platform.dmi.board_name must be a non-empty string",
                })
                continue
            bname = raw_bname.strip()
            pname = dmi["product_name"].strip() if isinstance(dmi.get("product_name"), str) else ""
            dev_id, _variant, is_ambig, reason = resolve_dmi_identity(dmi, catalog, triage)
            if dev_id is None:
                issues.append({
                    "source": "admin/diagnostics:untracked_device",
                    "code": code,
                    "board_name": bname,
                    "product_name": pname,
                    "ambiguous": is_ambig,
                    "reason": reason,
                })

            report_audit = triage.audit_bundle(bundle)
            if not isinstance(report_audit, dict) or not isinstance(report_audit.get("findings"), list):
                raise RuntimeError("triage.audit_bundle returned malformed audit dictionary")

            blocking = [
                f for f in report_audit["findings"]
                if isinstance(f, dict) and str(f.get("severity", "")).upper() in DEFAULT_BLOCKING_SEVERITIES
            ]
            if blocking:
                issues.append({
                    "source": "admin/diagnostics:anomalies",
                    "code": code,
                    "device_name": report_audit.get("device_name") or pname or bname,
                    "findings": blocking,
                })
        except Exception as exc:
            issues.append({
                "source": "admin/diagnostics:triage_failed",
                "code": code,
                "error": f"{type(exc).__name__}: {exc}",
            })
            continue

    summary = {
        "ok": len(issues) == 0,
        "skipped": False,
        "gateway_url": base,
        "checked_reports": checked_reports,
        "dispositioned_reports": dispositioned_reports,
        "aged_out_reports": aged_out_reports,
        "known_boards": len(catalog["dedicated_boards"]) + len(catalog["contextual_boards"]),
        "issues": issues,
    }
    if args.json:
        print(json.dumps(summary, indent=2))
    else:
        if summary["ok"]:
            print(
                f"Cloud diagnostic sweep PASSED ({base}): checked {checked_reports} live report(s), "
                f"{dispositioned_reports} dispositioned in ledger, 0 untracked hardware or triage anomalies."
            )
        else:
            print(f"Cloud diagnostic sweep FAILED with {len(issues)} issue(s):", file=sys.stderr)
            for item in issues:
                print(f"  - {json.dumps(item, ensure_ascii=False)}", file=sys.stderr)
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
