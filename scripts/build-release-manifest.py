#!/usr/bin/env python3
"""Build latest.json and Ed25519 latest.json.sig for Power Timeline releases."""
import argparse
import base64
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

EXPECTED_PUBLIC_KEY_HEX = "7d52eb274e6b47cea709114441fec334af38947d6ab35eea0f4f91e02842fd8d"
ED25519_SPKI_PREFIX = bytes.fromhex("302a300506032b6570032100")


def extract_notes(changelog_path: Path, version: str) -> dict:
    lines = changelog_path.read_text(encoding="utf-8").splitlines()
    prefix = f"## {version}"
    start = next(
        (i for i, line in enumerate(lines) if line == prefix or line.startswith(prefix + " ")),
        None,
    )
    if start is None:
        return {"en": f"Release v{version}", "zh-cn": f"发布 v{version}"}
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
    section = lines[start + 1 : end]

    en_lines, zh_lines = [], []
    mode = "both"
    for line in section:
        stripped = line.strip()
        if stripped.startswith("### "):
            heading = stripped[4:].lower()
            if "中文" in stripped or "简体" in stripped:
                mode = "zh"
                continue
            if "english" in heading:
                mode = "en"
                continue
        if not stripped:
            continue
        if mode == "zh":
            zh_lines.append(stripped)
        elif mode == "en":
            en_lines.append(stripped)
        else:
            en_lines.append(stripped)
            zh_lines.append(stripped)

    en_text = "\n".join(en_lines[:12]).strip() or f"Release v{version}"
    zh_text = "\n".join(zh_lines[:12]).strip() or en_text
    return {"en": en_text, "zh-cn": zh_text}


def sign_bytes(manifest_bytes: bytes, pem_text: str, verify_pubkey_hex: str | None) -> str:
    with tempfile.TemporaryDirectory(prefix="pt-sign-") as tmp:
        tmp_dir = Path(tmp)
        key_path = tmp_dir / "signing.pem"
        msg_path = tmp_dir / "latest.json"
        sig_path = tmp_dir / "latest.json.sig.bin"
        key_path.write_text(pem_text, encoding="utf-8")
        os.chmod(key_path, 0o600)
        msg_path.write_bytes(manifest_bytes)

        pub_der = subprocess.check_output(
            ["openssl", "pkey", "-in", str(key_path), "-pubout", "-outform", "DER"],
            stderr=subprocess.PIPE,
        )
        raw_pub = pub_der[-32:].hex()
        if verify_pubkey_hex and raw_pub != verify_pubkey_hex.lower():
            raise SystemExit(
                f"Signing key public key mismatch: got {raw_pub}, expected {verify_pubkey_hex}"
            )

        subprocess.run(
            [
                "openssl",
                "pkeyutl",
                "-sign",
                "-inkey",
                str(key_path),
                "-rawin",
                "-in",
                str(msg_path),
                "-out",
                str(sig_path),
            ],
            check=True,
            stderr=subprocess.PIPE,
        )
        sig_bytes = sig_path.read_bytes()
        if len(sig_bytes) != 64:
            raise SystemExit(f"Expected 64-byte Ed25519 signature, got {len(sig_bytes)}")

        pub_der_path = tmp_dir / "pub.der"
        pub_der_path.write_bytes(ED25519_SPKI_PREFIX + bytes.fromhex(raw_pub))
        subprocess.run(
            [
                "openssl",
                "pkeyutl",
                "-verify",
                "-pubin",
                "-keyform",
                "DER",
                "-inkey",
                str(pub_der_path),
                "-rawin",
                "-in",
                str(msg_path),
                "-sigfile",
                str(sig_path),
            ],
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        return base64.b64encode(sig_bytes).decode("ascii") + "\n"


def main():
    parser = argparse.ArgumentParser(description="Build and sign Power Timeline release manifest")
    parser.add_argument("--version", required=True)
    parser.add_argument("--archive", required=True)
    parser.add_argument("--changelog", default="CHANGELOG.md")
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--signing-key-file", default=None)
    parser.add_argument("--signing-key-env", default="RELEASE_SIGNING_KEY")
    parser.add_argument("--expected-pubkey", default=EXPECTED_PUBLIC_KEY_HEX)
    parser.add_argument("--allow-unsigned", action="store_true")
    args = parser.parse_args()

    version = args.version.removeprefix("v").strip()
    archive = Path(args.archive)
    if not archive.is_file():
        raise SystemExit(f"Archive not found: {archive}")
    data = archive.read_bytes()
    sha256 = hashlib.sha256(data).hexdigest()

    manifest = {
        "schema_version": 1,
        "version": version,
        "published_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "asset_name": archive.name,
        "sha256": sha256,
        "size": len(data),
        "notes": extract_notes(Path(args.changelog), version),
        "mirrors": [
            f"https://fastly.jsdelivr.net/gh/ZacharyQin/power-timeline@dist/{archive.name}",
            f"https://gcore.jsdelivr.net/gh/ZacharyQin/power-timeline@dist/{archive.name}",
            f"https://zacharyqin.github.io/power-timeline/{archive.name}",
            f"https://cdn.jsdelivr.net/gh/ZacharyQin/power-timeline@dist/{archive.name}",
            f"https://github.com/ZacharyQin/power-timeline/releases/download/v{version}/{archive.name}",
        ],
    }

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest_bytes = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    (out_dir / "latest.json").write_bytes(manifest_bytes)

    pem_text = None
    if args.signing_key_file:
        pem_text = Path(args.signing_key_file).read_text(encoding="utf-8")
    elif os.environ.get(args.signing_key_env):
        pem_text = os.environ[args.signing_key_env]

    if pem_text:
        sig_b64 = sign_bytes(manifest_bytes, pem_text, args.expected_pubkey or None)
        (out_dir / "latest.json.sig").write_text(sig_b64, encoding="utf-8")
        print(f"Signed latest.json for v{version} (sha256={sha256[:16]}...)")
    elif args.allow_unsigned:
        print(f"Wrote unsigned latest.json for v{version} (no signing key provided)")
    else:
        raise SystemExit(
            f"Missing Ed25519 signing key ({args.signing_key_env} or --signing-key-file)"
        )


if __name__ == "__main__":
    main()
