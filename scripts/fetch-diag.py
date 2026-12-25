#!/usr/bin/env python3
"""Developer CLI to inspect anonymous version telemetry rollups and fetch uploaded diagnostic reports."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import pathlib
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_ENV_FILE = pathlib.Path.home() / ".config" / "power-timeline" / "gateway-admin.env"


def load_credentials(env_file: pathlib.Path) -> tuple[str, str]:
    url = os.environ.get("PT_GATEWAY_URL", "").strip()
    token = os.environ.get("PT_ADMIN_TOKEN", "").strip()
    if (not url or not token) and env_file.is_file():
        for raw in env_file.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k.strip() == "PT_GATEWAY_URL" and not url:
                url = v.strip()
            elif k.strip() == "PT_ADMIN_TOKEN" and not token:
                token = v.strip()
    if not url or not token:
        raise SystemExit(
            f"Missing PT_GATEWAY_URL / PT_ADMIN_TOKEN (checked env and {env_file})"
        )
    return url.rstrip("/"), token


def api_get(base_url: str, token: str, path: str) -> bytes:
    req = urllib.request.Request(
        f"{base_url}{path}",
        headers={
            "Authorization": f"Bearer {token}",
            "User-Agent": "power-timeline-admin/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            return resp.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise SystemExit(f"HTTP {exc.code}: {detail}") from exc


def fmt_ts(unix_sec: int | None) -> str:
    if not unix_sec:
        return "-"
    return dt.datetime.fromtimestamp(unix_sec, tz=dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("code", nargs="?", help="Diagnostic code, e.g. PT-8F3K-2A9C")
    parser.add_argument("--stats", action="store_true", help="Show version & hardware telemetry summary")
    parser.add_argument("--list", action="store_true", help="List recent uploaded diagnostic reports")
    parser.add_argument("--category", default="", help="Filter --list by category")
    parser.add_argument("--limit", type=int, default=25, help="Max rows for --list")
    parser.add_argument("--out", default="", help="Output file path when fetching a diagnostic code")
    parser.add_argument("--env-file", type=pathlib.Path, default=DEFAULT_ENV_FILE)
    args = parser.parse_args()

    base_url, token = load_credentials(args.env_file)

    if args.stats:
        data = json.loads(api_get(base_url, token, "/v1/admin/stats"))
        print(json.dumps(data, indent=2, ensure_ascii=False))
        return

    if args.list or not args.code:
        qs = urllib.parse.urlencode(
            {k: v for k, v in [("limit", args.limit), ("category", args.category)] if v}
        )
        data = json.loads(api_get(base_url, token, f"/v1/admin/diagnostics?{qs}"))
        reports = data.get("reports", [])
        if not reports:
            print("No diagnostic reports uploaded yet.")
            return
        for r in reports:
            print(
                f"{r['code']}  {fmt_ts(r.get('created_at'))}  "
                f"[{r.get('category', 'general')}]  v{r.get('version') or '?'}  "
                f"{r.get('device_name') or '?'} ({r.get('os_name') or '?'})  "
                f"{r.get('size_bytes', 0)} B  [{r.get('country', 'XX')}]"
            )
        return

    raw = api_get(base_url, token, f"/v1/admin/diagnostics/{urllib.parse.quote(args.code)}")
    doc = json.loads(raw)
    out_path = (
        pathlib.Path(args.out)
        if args.out
        else pathlib.Path(f"/tmp/pt-diag-{args.code.upper()}.json")
    )
    out_path.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    summary = doc.get("summary", {})
    print(
        f"Saved {args.code.upper()} ({len(raw)} bytes) -> {out_path}\n"
        f"Device: {summary.get('device_name')} | OS: {summary.get('os_name')} | "
        f"Plugin: v{doc.get('plugin_version')}\n"
        f"Missing sensors: {', '.join(summary.get('missing_sensors', [])) or 'none'}"
    )


if __name__ == "__main__":
    main()
