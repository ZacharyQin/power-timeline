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
import sys
import time
from typing import Any
from unittest.mock import patch
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_GATEWAY_URL = "https://diag.192168233.xyz"
DEFAULT_LEDGER_PATH = ROOT / "docs" / "verification" / "diag_disposition_ledger.json"
VALID_DISPOSITION_STATUSES = {"VERIFIED", "EXPECTED", "UNSUPPORTED"}
ZERO_MISSING_MASKS = {"", "none", "0", "0x0", "0x00"}
DEFAULT_BLOCKING_SEVERITIES = {"ERROR", "WARN"}

# Authoritative board-to-variant ownership derived from backend-rs/src/device_registry.rs & hardware_ground_truth.json.
# Dedicated board identifiers identify a single variant family on their own; contextual OEM board strings
# (such as Lenovo's shared "LNVNB161216" or AYANEO's short "NEXT") require product/vendor confirmation when
# full DMI metadata is available, or hardware_matrix / promoted-fixture linkage on sensor_gaps rollups.
DEDICATED_BOARD_TO_VARIANT: dict[str, str] = {
    "galileo": "steam_deck",
    "f7g": "steam_deck",
    "jupiter": "steam_deck",
    "f7a": "steam_deck",
    "ms-1t41": "msi_claw_a1m",
    "ms-1t42": "msi_claw_a1m",
    "ms-1t8k": "msi_claw_a1m",
    "ms-1t52": "msi_claw_8",
    "rc71l": "rog_ally",
    "rc72la": "rog_ally_x",
    "rc72l": "rog_ally_x",
    "rc73xa": "rog_xbox_ally_x",
    "rc73ya": "rog_xbox_ally",
    "legion go 8apu1": "legion_go",
    "8apu1": "legion_go",
    "83e1": "legion_go",
    "legion go 8asp2": "legion_go",
    "legion go 8ahp2": "legion_go",
    "8asp2": "legion_go",
    "8ahp2": "legion_go",
    "83n0": "legion_go",
    "83n1": "legion_go",
    "legion go s 8arp1": "legion_go_s",
    "8arp1": "legion_go_s",
    "83n6": "legion_go_s",
    "83l3": "legion_go_s",
    "83q2": "legion_go_s",
    "83q3": "legion_go_s",
    "g1a1w": "zotac_zone",
    "zotac zone": "zotac_zone",
    "zotac gaming zone": "zotac_zone",
    "ayaneo next": "ayaneo_next",
    "next pro": "ayaneo_next",
    "next advance": "ayaneo_next",
}

CONTEXTUAL_BOARD_CANDIDATES: dict[str, set[str]] = {
    "next": {"ayaneo_next"},
    "lnvnb161216": {"legion_go_s"},
}


def _load_module(name: str, rel_path: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel_path)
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
        if len(cleaned) >= 2 and cleaned[0] == cleaned[-1] and cleaned[0] in ("'", '"'):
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
        # Delegate through fetch-diag.py load_credentials so both CLIs share the credential loader contract.
        patched_env = dict(os.environ)
        patched_env["PT_GATEWAY_URL"] = gateway_url
        patched_env["PT_ADMIN_TOKEN"] = token
        with patch.dict(os.environ, patched_env, clear=False):
            gateway_url, token = fetch_mod.load_credentials(env_file)
    return gateway_url.rstrip("/"), token


def normalize_missing_mask(raw_mask: Any) -> str:
    if raw_mask is None:
        return ""
    text = str(raw_mask).strip()
    if text.lower() in ZERO_MISSING_MASKS:
        return ""
    if "," in text:
        parts = sorted({p.strip().lower() for p in text.split(",") if p.strip()})
        return ",".join(parts)
    return text.lower()


def build_registered_board_catalog(repo_root: Path, triage_mod: Any) -> dict[str, Any]:
    known_tokens: dict[str, dict[str, Any]] = triage_mod.load_known_boards()
    dedicated_boards = dict(DEDICATED_BOARD_TO_VARIANT)
    contextual_boards: dict[str, set[str]] = {k: set(v) for k, v in CONTEXTUAL_BOARD_CANDIDATES.items()}
    fixture_boards: dict[str, set[str]] = {}
    known_variants: set[str] = {v["variant"] for v in known_tokens.values() if isinstance(v, dict) and v.get("variant")}

    gt_path = repo_root / "tests" / "fixtures" / "hardware_ground_truth.json"
    if gt_path.is_file():
        gt = json.loads(gt_path.read_text(encoding="utf-8"))
        for dev in gt.get("devices", []):
            variant = str(dev.get("variant") or "").strip()
            if not variant:
                continue
            known_variants.add(variant)

    devices_dir = repo_root / "tests" / "fixtures" / "devices"
    if devices_dir.is_dir():
        for fp in sorted(devices_dir.glob("*.json")):
            try:
                doc = json.loads(fp.read_text(encoding="utf-8"))
            except Exception:
                continue
            dmi = ((doc.get("platform") or {}).get("dmi") if isinstance(doc.get("platform"), dict) else None) or doc.get("dmi") or {}
            if not isinstance(dmi, dict):
                continue
            bname = str(dmi.get("board_name") or "").strip().lower()
            matched = triage_mod.match_known_board(dmi, known_tokens)
            variant = matched.get("variant") if isinstance(matched, dict) else None
            if bname and variant:
                known_variants.add(variant)
                fixture_boards.setdefault(bname, set()).add(variant)
                if bname not in dedicated_boards:
                    contextual_boards.setdefault(bname, set()).add(variant)

    return {
        "known_tokens": known_tokens,
        "dedicated_boards": dedicated_boards,
        "contextual_boards": contextual_boards,
        "fixture_boards": fixture_boards,
        "known_variants": known_variants,
    }


def _match_product_only_variant(
    product_name: str,
    product_family: str,
    triage_mod: Any,
    known_tokens: dict[str, dict[str, Any]],
) -> str | None:
    if not product_name.strip() and not product_family.strip():
        return None
    matched = triage_mod.match_known_board(
        {"board_name": "", "product_name": product_name, "product_family": product_family},
        known_tokens,
    )
    return str(matched["variant"]) if isinstance(matched, dict) and matched.get("variant") else None


def resolve_dmi_identity(
    dmi: dict[str, Any],
    catalog: dict[str, Any],
    triage_mod: Any,
) -> tuple[str | None, bool, str]:
    """Resolves (board_name, product_name, product_family) strictly without allowing a known product_name
    to mask an unregistered or conflicting board_name.

    Returns: (resolved_variant | None, is_ambiguous: bool, reason: str)
    """
    bname = str(dmi.get("board_name") or "").strip()
    pname = str(dmi.get("product_name") or "").strip()
    pfamily = str(dmi.get("product_family") or "").strip()
    b_low = bname.lower()

    if not b_low and not pname and not pfamily:
        return None, False, "missing_dmi_identity"

    known_tokens = catalog["known_tokens"]
    dedicated_boards: dict[str, str] = catalog["dedicated_boards"]
    contextual_boards: dict[str, set[str]] = catalog["contextual_boards"]
    product_variant = _match_product_only_variant(pname, pfamily, triage_mod, known_tokens)

    if b_low:
        if b_low in dedicated_boards:
            board_variant = dedicated_boards[b_low]
            if (pname or pfamily) and product_variant is not None and product_variant != board_variant:
                return None, True, f"board_product_conflict:{board_variant}!={product_variant}"
            return board_variant, False, "matched_dedicated_board"

        if b_low in contextual_boards:
            candidates = contextual_boards[b_low]
            if not pname and not pfamily:
                return None, True, f"contextual_board_requires_product_name:{bname}"
            if product_variant is None:
                return None, False, f"unrecognized_product_for_contextual_board:{bname}"
            if product_variant not in candidates:
                return None, False, f"contextual_board_variant_mismatch:{bname}->{product_variant}"
            return product_variant, False, "matched_contextual_board_with_product"

        # Non-empty board_name is NOT in any registered board table -> NEVER let product_name mask it!
        return None, False, f"unregistered_board_name:{bname}"

    # Empty board_name: accept only if product_name uniquely identifies a known variant
    if product_variant is not None:
        return product_variant, False, "matched_product_without_board_name"
    return None, False, "unrecognized_product_name"


def resolve_sensor_gap_board(
    board_name: str,
    hardware_matrix: list[dict[str, Any]],
    catalog: dict[str, Any],
    triage_mod: Any,
) -> tuple[str | None, bool, str]:
    """Resolves a Worker `/v1/admin/stats` `sensor_gaps` entry (which has `board_name` but no `product_name`)
    by joining against `hardware_matrix` first and falling back to unambiguous registered device fixtures.
    """
    b_low = board_name.strip().lower()
    if not b_low or b_low == "unknown":
        return None, False, "missing_or_unknown_board_name"

    matching_hw = [
        row for row in hardware_matrix
        if isinstance(row, dict) and str(row.get("board_name") or "").strip().lower() == b_low
    ]
    if matching_hw:
        resolved_variants: set[str] = set()
        for row in matching_hw:
            variant, is_ambig, reason = resolve_dmi_identity(row, catalog, triage_mod)
            if variant is None:
                return None, is_ambig, f"hardware_matrix_{reason}"
            resolved_variants.add(variant)
        if len(resolved_variants) > 1:
            return None, True, f"ambiguous_hardware_matrix_variants:{sorted(resolved_variants)}"
        return next(iter(resolved_variants)), False, "resolved_via_hardware_matrix"

    dedicated_boards: dict[str, str] = catalog["dedicated_boards"]
    if b_low in dedicated_boards:
        return dedicated_boards[b_low], False, "resolved_via_dedicated_board"

    fixture_boards: dict[str, set[str]] = catalog["fixture_boards"]
    contextual_boards: dict[str, set[str]] = catalog["contextual_boards"]
    candidates = fixture_boards.get(b_low) or contextual_boards.get(b_low) or set()
    if len(candidates) == 1:
        return next(iter(candidates)), False, "resolved_via_registered_fixture_evidence"
    if len(candidates) > 1:
        return None, True, f"ambiguous_board_without_hardware_matrix:{sorted(candidates)}"
    return None, False, f"unregistered_board_name:{board_name}"


def _resolve_ledger_gap_keys(
    gap_entry: dict[str, Any],
    catalog: dict[str, Any],
    triage_mod: Any,
) -> set[tuple[str, str]]:
    """Builds exact `(key_kind_and_value, normalized_mask)` lookup keys for a ledger sensor-gap disposition."""
    mask = normalize_missing_mask(gap_entry.get("missing_mask"))
    if not mask:
        return set()
    raw_board = str(gap_entry.get("board_name") or "").strip()
    raw_product = str(gap_entry.get("product_name") or "").strip()
    raw_variant = str(gap_entry.get("variant") or "").strip().lower()
    keys: set[tuple[str, str]] = set()
    b_low = raw_board.lower()

    if b_low:
        keys.add((f"board:{b_low}", mask))

    resolved_variant: str | None = None
    if raw_variant and raw_variant in catalog["known_variants"]:
        resolved_variant = raw_variant
    elif raw_board or raw_product:
        if raw_board and raw_product:
            v, _, _ = resolve_dmi_identity({"board_name": raw_board, "product_name": raw_product}, catalog, triage_mod)
            resolved_variant = v
        if resolved_variant is None and b_low:
            if b_low in catalog["known_variants"]:
                resolved_variant = b_low
            elif b_low in catalog["dedicated_boards"]:
                resolved_variant = catalog["dedicated_boards"][b_low]
            else:
                cands = catalog["fixture_boards"].get(b_low) or catalog["contextual_boards"].get(b_low) or set()
                if len(cands) == 1:
                    resolved_variant = next(iter(cands))
                else:
                    pv = _match_product_only_variant(raw_board, "", triage_mod, catalog["known_tokens"])
                    if pv is not None:
                        resolved_variant = pv

    # Only add variant-level match when the ledger entry wrote a variant/product alias (not a distinct dedicated board code)
    is_specific_board_code = b_low in catalog["dedicated_boards"] or b_low in catalog["contextual_boards"] or b_low in catalog["fixture_boards"]
    if resolved_variant and (not b_low or not is_specific_board_code or raw_variant):
        keys.add((f"variant:{resolved_variant}", mask))
    elif resolved_variant and is_specific_board_code:
        # Also bind `(variant, board, mask)` and allow exact fixture board alias (e.g. `83n6` <-> `lnvnb161216`, `ayaneo next` <-> `next`)
        for fb, fvars in catalog["fixture_boards"].items():
            if fvars == {resolved_variant}:
                keys.add((f"board:{fb}", mask))
    return keys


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
        resolved = candidate.resolve()
        if not resolved.is_relative_to(resolved_root) or not resolved.is_file():
            issues.append({
                "source": "ledger:missing_fixture",
                "id": context_id,
                "fixture": fixture_rel,
                "message": f"VERIFIED entry {context_id} references non-existent fixture: {fixture_rel}",
            })
            return False
        return True

    dispositions = raw.get("dispositions", [])
    if not isinstance(dispositions, list):
        issues.append({
            "source": "ledger:invalid_schema",
            "message": "'dispositions' must be a list",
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
                "message": f"'{field_name}' must be a list",
            })

    raw_gaps = [
        *(raw.get("sensor_gap_dispositions") if isinstance(raw.get("sensor_gap_dispositions"), list) else []),
        *(raw.get("allowed_sensor_gaps") if isinstance(raw.get("allowed_sensor_gaps"), list) else []),
    ]
    for gap_entry in raw_gaps:
        if not isinstance(gap_entry, dict):
            issues.append({"source": "ledger:invalid_sensor_gap", "entry": gap_entry})
            continue
        bname = str(gap_entry.get("board_name") or gap_entry.get("variant") or "").strip().lower()
        mask = normalize_missing_mask(gap_entry.get("missing_mask"))
        gstatus = str(gap_entry.get("status") or "").strip().upper()
        gsummary = str(gap_entry.get("summary") or "").strip()
        if not bname or not mask or gstatus not in VALID_DISPOSITION_STATUSES or not gsummary:
            issues.append({"source": "ledger:invalid_sensor_gap", "entry": gap_entry})
            continue
        if gstatus == "VERIFIED" and not _verify_fixture_path(gap_entry.get("fixture"), f"{bname}:{mask}"):
            continue
        if catalog is not None and triage_mod is not None:
            allowed_gaps.update(_resolve_ledger_gap_keys(gap_entry, catalog, triage_mod))
        else:
            allowed_gaps.add((f"board:{bname}", mask))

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


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--gateway-url", default=None)
    ap.add_argument("--env-file", type=Path, default=None)
    ap.add_argument("--ledger", type=Path, default=DEFAULT_LEDGER_PATH)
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

    triage = _load_module("triage_diag", "scripts/triage-diag.py")
    catalog = build_registered_board_catalog(ROOT, triage)
    ledger_by_code, allowed_gaps, issues = load_disposition_ledger(args.ledger, ROOT, catalog, triage)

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

    raw_hw_matrix = stats.get("hardware_matrix")
    if not isinstance(raw_hw_matrix, list):
        issues.append({
            "source": "admin/stats:invalid_schema",
            "field": "hardware_matrix",
            "actual_type": type(raw_hw_matrix).__name__,
            "message": "/v1/admin/stats 'hardware_matrix' must be a JSON list",
        })
        hardware_matrix: list[dict[str, Any]] = []
    else:
        hardware_matrix = []
        for idx, row in enumerate(raw_hw_matrix):
            if not isinstance(row, dict):
                issues.append({
                    "source": "admin/stats:invalid_entry",
                    "field": "hardware_matrix",
                    "index": idx,
                    "actual_type": type(row).__name__,
                })
            else:
                hardware_matrix.append(row)

    raw_sensor_gaps = stats.get("sensor_gaps")
    if not isinstance(raw_sensor_gaps, list):
        issues.append({
            "source": "admin/stats:invalid_schema",
            "field": "sensor_gaps",
            "actual_type": type(raw_sensor_gaps).__name__,
            "message": "/v1/admin/stats 'sensor_gaps' must be a JSON list",
        })
        sensor_gaps: list[dict[str, Any]] = []
    else:
        sensor_gaps = []
        for idx, row in enumerate(raw_sensor_gaps):
            if not isinstance(row, dict):
                issues.append({
                    "source": "admin/stats:invalid_entry",
                    "field": "sensor_gaps",
                    "index": idx,
                    "actual_type": type(row).__name__,
                })
            else:
                sensor_gaps.append(row)

    for hw in hardware_matrix:
        bname = str(hw.get("board_name") or "").strip()
        pname = str(hw.get("product_name") or "").strip()
        bvendor = str(hw.get("board_vendor") or "").strip()
        if not (bname or pname):
            continue
        variant, is_ambig, reason = resolve_dmi_identity(hw, catalog, triage)
        if variant is None:
            issues.append({
                "source": "admin/stats:untracked_hardware",
                "board_vendor": bvendor,
                "board_name": bname,
                "product_name": pname,
                "ambiguous": is_ambig,
                "reason": reason,
                "installs": hw.get("installs", 0),
            })

    for gap in sensor_gaps:
        bname = str(gap.get("board_name") or "").strip()
        raw_mask = gap.get("missing_mask")
        raw_mask_str = "" if raw_mask is None else str(raw_mask).strip()
        norm_mask = normalize_missing_mask(raw_mask)
        if not norm_mask:
            continue
        variant, is_ambig, reason = resolve_sensor_gap_board(bname, hardware_matrix, catalog, triage)
        if variant is None:
            issues.append({
                "source": "admin/stats:sensor_gaps",
                "known_board": False,
                "ambiguous": is_ambig,
                "reason": reason,
                "board_name": bname,
                "missing_mask": raw_mask_str,
                "installs": gap.get("installs", 0),
            })
        elif (f"board:{bname.lower()}", norm_mask) not in allowed_gaps and (f"variant:{variant}", norm_mask) not in allowed_gaps:
            issues.append({
                "source": "admin/stats:sensor_gaps",
                "known_board": True,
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
            "message": "/v1/admin/diagnostics 'reports' must be a JSON list",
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
            platform_raw = bundle.get("platform")
            hardware_raw = bundle.get("hardware")
            if (platform_raw is not None and not isinstance(platform_raw, dict)) or (
                hardware_raw is not None and not isinstance(hardware_raw, dict)
            ):
                issues.append({
                    "source": "admin/diagnostics:malformed_bundle",
                    "code": code,
                    "message": "Bundle 'platform'/'hardware' field is not a JSON object",
                })
                continue

            platform_dmi = platform_raw.get("dmi") if isinstance(platform_raw, dict) else None
            legacy_dmi = hardware_raw.get("dmi") if isinstance(hardware_raw, dict) else None
            if (platform_dmi is not None and not isinstance(platform_dmi, dict)) or (
                legacy_dmi is not None and not isinstance(legacy_dmi, dict)
            ):
                issues.append({
                    "source": "admin/diagnostics:malformed_bundle",
                    "code": code,
                    "message": "Bundle 'dmi' field is not a JSON object",
                })
                continue

            dmi = dict(platform_dmi if isinstance(platform_dmi, dict) and platform_dmi else (legacy_dmi or {}))
            bname = str(dmi.get("board_name") or "").strip()
            pname = str(dmi.get("product_name") or "").strip()
            variant, is_ambig, reason = resolve_dmi_identity(dmi, catalog, triage)
            if variant is None:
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
