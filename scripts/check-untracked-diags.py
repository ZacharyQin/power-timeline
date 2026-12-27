#!/usr/bin/env python3
"""Pre-release dual-endpoint cloud diagnostic & heartbeat sensor-gap sweep.

Queries:
  1) GET /v1/admin/stats       (hardware_matrix + sensor_gaps rollups)
  2) GET /v1/admin/diagnostics (recent uploaded diagnostic bundles + full JSON triage)

Skips cleanly with exit 0 when PT_ADMIN_TOKEN is unset so offline CI never blocks on
cloud secrets; pass --require-credentials during pre-release verification to enforce live sweep.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_GATEWAY_URL = "https://pt-telemetry.zacharyqin.workers.dev"


def _load_triage_module():
    spec = importlib.util.spec_from_file_location("triage_diag", ROOT / "scripts/triage-diag.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _http_get_json(url: str, token: str, timeout: float = 10.0) -> dict:
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "User-Agent": "power-timeline-diag-sweep/1.0",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--gateway-url", default=os.environ.get("PT_GATEWAY_URL", DEFAULT_GATEWAY_URL))
    ap.add_argument("--limit", type=int, default=25)
    ap.add_argument("--require-credentials", action="store_true")
    ap.add_argument("--strict-warn", action="store_true")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)

    token = (os.environ.get("PT_ADMIN_TOKEN") or os.environ.get("ADMIN_BEARER_TOKEN") or "").strip()
    if not token:
        msg = "PT_ADMIN_TOKEN not set; skipping cloud diagnostic sweep (pass --require-credentials to enforce)."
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

    base = args.gateway_url.rstrip("/")
    triage = _load_triage_module()
    known = triage.load_known_boards()
    issues: list[dict] = []

    try:
        stats = _http_get_json(f"{base}/v1/admin/stats", token)
        diag_list = _http_get_json(f"{base}/v1/admin/diagnostics?limit={max(1, min(args.limit, 100))}", token)
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}))
        else:
            print(f"ERROR: cloud gateway request failed: {exc}", file=sys.stderr)
        return 2

    for gap in stats.get("sensor_gaps", []):
        bname = str(gap.get("board_name") or "")
        mask = str(gap.get("missing_mask") or "")
        if mask and mask != "none" and triage.match_known_board({"board_name": bname}, known) is None:
            issues.append({
                "source": "admin/stats:sensor_gaps",
                "board_name": bname,
                "missing_mask": mask,
                "installs": gap.get("installs", 0),
            })

    for hw in stats.get("hardware_matrix", []):
        bname = str(hw.get("board_name") or "")
        pname = str(hw.get("product_name") or "")
        if (bname or pname) and triage.match_known_board({"board_name": bname, "product_name": pname}, known) is None:
            issues.append({
                "source": "admin/stats:untracked_hardware",
                "board_name": bname,
                "product_name": pname,
                "installs": hw.get("installs", 0),
            })

    checked_reports = 0
    for meta in diag_list.get("reports", []):
        code = str(meta.get("code") or "").strip()
        if not code:
            continue
        encoded = urllib.parse.quote(code, safe="")
        bundle = _http_get_json(f"{base}/v1/admin/diagnostics/{encoded}", token)
        checked_reports += 1
        dmi = dict((bundle.get("hardware") or {}).get("dmi") or {})
        if not dmi.get("product_name") and meta.get("device_name"):
            dmi["product_name"] = meta.get("device_name")
        bname = str(dmi.get("board_name") or "")
        pname = str(dmi.get("product_name") or "")
        if (bname or pname) and triage.match_known_board(dmi, known) is None:
            issues.append({
                "source": "admin/diagnostics:untracked_device",
                "code": code,
                "board_name": bname,
                "product_name": pname,
            })
        report_audit = triage.audit_bundle(bundle)
        blocking_severities = {"ERROR", "WARN"} if args.strict_warn else {"ERROR"}
        blocking = [f for f in report_audit.get("findings", []) if str(f.get("severity", "")).upper() in blocking_severities]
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
        "checked_reports": checked_reports,
        "known_boards": len(known),
        "issues": issues,
    }
    if args.json:
        print(json.dumps(summary, indent=2))
    else:
        if summary["ok"]:
            print(f"Cloud diagnostic sweep PASSED: checked {checked_reports} report(s), 0 untracked hardware or triage anomalies.")
        else:
            print(f"Cloud diagnostic sweep FAILED with {len(issues)} issue(s):", file=sys.stderr)
            for item in issues:
                print(f"  - {json.dumps(item, ensure_ascii=False)}", file=sys.stderr)
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
