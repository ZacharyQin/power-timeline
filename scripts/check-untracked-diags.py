#!/usr/bin/env python3
"""Pre-release dual-endpoint cloud diagnostic, disposition-ledger & heartbeat sensor-gap sweep.

Queries:
  1) GET /v1/admin/stats             (hardware_matrix + sensor_gaps rollups)
  2) GET /v1/admin/diagnostics?limit=100 (14-day diagnostic bundles, ledger verification & full JSON triage)

Shares the default gateway URL (https://diag.192168233.xyz) and gateway-admin.env credential
loading contract with scripts/fetch-diag.py. Skips cleanly with exit 0 when credentials are
absent unless --require-credentials is passed (mandatory in verify:pre-release).
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
from pathlib import Path
import pwd
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_GATEWAY_URL = "https://diag.192168233.xyz"
DEFAULT_LEDGER_PATH = ROOT / "docs" / "verification" / "diag_disposition_ledger.json"
VALID_DISPOSITION_STATUSES = {"VERIFIED", "EXPECTED", "UNSUPPORTED"}
ZERO_MISSING_MASKS = {"", "none", "0", "0x0", "0x00"}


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
    if explicit_env is not None:
        env_file: Path | None = explicit_env
    elif _should_use_implicit_home_env_file():
        fetch_mod = _load_module("fetch_diag", "scripts/fetch-diag.py")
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
    return gateway_url.rstrip("/"), token


def load_disposition_ledger(
    ledger_path: Path,
    repo_root: Path = ROOT,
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

    raw_gaps = [*(raw.get("sensor_gap_dispositions") or []), *(raw.get("allowed_sensor_gaps") or [])]
    if isinstance(raw_gaps, list):
        for gap_entry in raw_gaps:
            if not isinstance(gap_entry, dict):
                issues.append({"source": "ledger:invalid_sensor_gap", "entry": gap_entry})
                continue
            bname = str(gap_entry.get("board_name") or "").strip().lower()
            mask = str(gap_entry.get("missing_mask") or "").strip()
            gstatus = str(gap_entry.get("status") or "").strip().upper()
            gsummary = str(gap_entry.get("summary") or "").strip()
            if not bname or not mask or gstatus not in VALID_DISPOSITION_STATUSES or not gsummary:
                issues.append({"source": "ledger:invalid_sensor_gap", "entry": gap_entry})
                continue
            if gstatus == "VERIFIED" and not _verify_fixture_path(gap_entry.get("fixture"), f"{bname}:{mask}"):
                continue
            allowed_gaps.add((bname, mask))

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
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"HTTP {exc.code} for {url}: {detail[:240]}") from exc


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--gateway-url", default=None)
    ap.add_argument("--env-file", type=Path, default=None)
    ap.add_argument("--ledger", type=Path, default=DEFAULT_LEDGER_PATH)
    ap.add_argument("--limit", type=int, default=100)
    ap.add_argument("--window-days", type=float, default=14.0)
    ap.add_argument("--now", type=float, default=None, help="Override current unix timestamp for deterministic tests")
    ap.add_argument("--require-credentials", action="store_true")
    ap.add_argument("--strict-warn", action="store_true")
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
    known = triage.load_known_boards()
    ledger_by_code, allowed_gaps, issues = load_disposition_ledger(args.ledger, ROOT)

    req_limit = max(1, min(args.limit, 100))
    try:
        stats = _http_get_json(f"{base}/v1/admin/stats", token)
        diag_list = _http_get_json(f"{base}/v1/admin/diagnostics?limit={req_limit}", token)
    except (urllib.error.URLError, TimeoutError, ValueError, RuntimeError, OSError) as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}))
        else:
            print(f"ERROR: cloud gateway request failed: {exc}", file=sys.stderr)
        return 2

    for gap in stats.get("sensor_gaps", []):
        bname = str(gap.get("board_name") or "").strip()
        pname = str(gap.get("product_name") or "").strip()
        raw_mask = gap.get("missing_mask")
        mask = "" if raw_mask is None else str(raw_mask).strip()
        if mask.lower() in ZERO_MISSING_MASKS:
            continue
        matched = triage.match_known_board({"board_name": bname, "product_name": pname}, known)
        if matched is None:
            issues.append({
                "source": "admin/stats:sensor_gaps",
                "known_board": False,
                "board_name": bname,
                "missing_mask": mask,
                "installs": gap.get("installs", 0),
            })
        elif (bname.lower(), mask) not in allowed_gaps:
            issues.append({
                "source": "admin/stats:sensor_gaps",
                "known_board": True,
                "variant": matched.get("variant"),
                "board_name": bname,
                "missing_mask": mask,
                "installs": gap.get("installs", 0),
            })

    for hw in stats.get("hardware_matrix", []):
        bname = str(hw.get("board_name") or "").strip()
        pname = str(hw.get("product_name") or "").strip()
        if (bname or pname) and triage.match_known_board({"board_name": bname, "product_name": pname}, known) is None:
            issues.append({
                "source": "admin/stats:untracked_hardware",
                "board_name": bname,
                "product_name": pname,
                "installs": hw.get("installs", 0),
            })

    now_ts = float(args.now) if args.now is not None else time.time()
    cutoff_ts = now_ts - float(args.window_days) * 86400.0
    reports = diag_list.get("reports", [])
    if not isinstance(reports, list):
        reports = []

    if len(reports) >= req_limit:
        timestamps = [
            float(r["created_at"])
            for r in reports
            if isinstance(r, dict) and isinstance(r.get("created_at"), (int, float)) and r["created_at"] > 0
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

    for meta in reports:
        if not isinstance(meta, dict):
            continue
        created_at = meta.get("created_at")
        if isinstance(created_at, (int, float)) and created_at > 0 and float(created_at) < cutoff_ts:
            aged_out_reports += 1
            continue

        code = str(meta.get("code") or "").strip().upper()
        if not code:
            issues.append({
                "source": "admin/diagnostics:invalid_report_entry",
                "meta": meta,
            })
            continue

        if code in ledger_by_code:
            dispositioned_reports += 1
            continue

        encoded = urllib.parse.quote(code, safe="")
        try:
            bundle = _http_get_json(f"{base}/v1/admin/diagnostics/{encoded}", token)
        except (urllib.error.URLError, TimeoutError, ValueError, RuntimeError, OSError) as exc:
            issues.append({
                "source": "admin/diagnostics:fetch_failed",
                "code": code,
                "error": str(exc),
            })
            continue

        checked_reports += 1
        platform_dmi = (bundle.get("platform") or {}).get("dmi")
        legacy_dmi = (bundle.get("hardware") or {}).get("dmi")
        dmi = dict(platform_dmi if isinstance(platform_dmi, dict) and platform_dmi else (legacy_dmi or {}))
        if not dmi.get("board_name") and not dmi.get("product_name") and meta.get("device_name"):
            dmi["product_name"] = meta.get("device_name")

        bname = str(dmi.get("board_name") or "").strip()
        pname = str(dmi.get("product_name") or "").strip()
        if (bname or pname) and triage.match_known_board(dmi, known) is None:
            issues.append({
                "source": "admin/diagnostics:untracked_device",
                "code": code,
                "board_name": bname,
                "product_name": pname,
            })

        report_audit = triage.audit_bundle(bundle)
        blocking_severities = {"ERROR", "WARN"} if args.strict_warn else {"ERROR"}
        blocking = [
            f for f in report_audit.get("findings", [])
            if str(f.get("severity", "")).upper() in blocking_severities
        ]
        if blocking:
            issues.append({
                "source": "admin/diagnostics:anomalies",
                "code": code,
                "device_name": report_audit.get("device_name") or pname or bname,
                "findings": blocking,
            })

    summary = {
        "ok": len(issues) == 0,
        "skipped": False,
        "gateway_url": base,
        "checked_reports": checked_reports,
        "dispositioned_reports": dispositioned_reports,
        "aged_out_reports": aged_out_reports,
        "known_boards": len(known),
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
