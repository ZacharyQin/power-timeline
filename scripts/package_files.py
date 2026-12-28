"""Shared runtime/source archive selection and matching-source checks."""

import fnmatch
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import tempfile
import zipfile

API_PREFIX = "third-party/decky-api/"
SOURCE_ROOT_FILES = (
    ".gitignore", ".packageignore", "package.json", "pnpm-lock.yaml", "plugin.json",
    "tsconfig.json", "rollup.config.js", "LICENSE", "CHANGELOG.md", "README.md", "main.py",
    ".coveragerc", "requirements-test.txt", "requirements-build.txt", "rust-toolchain.toml", "TESTING.md", ".cargo/config.toml",
    "backend-rs/Cargo.toml", "backend-rs/Cargo.lock", "backend-rs/build.rs",
    "scripts/backend_build.py", "scripts/system_sqlite.py", "scripts/zig-cc.py",
    "docs/verification/diag_disposition_ledger.json",
    ".agents/skills/verify-power-timeline/scripts/check-ui-invariants.mjs",
    ".agents/skills/verify-formal-effect-session/scripts/check_effect_session.py",
    ".agents/skills/verify-formal-effect-session/scripts/check_view_state.py",
    ".agents/skills/verify-formal-third-party-hardware/scripts/check_third_party_hardware.py",
)
RUNTIME_ROOT_FILES = (
    "plugin.json", "package.json", "main.py", "LICENSE",
    "dist/index.js", "dist/front-hardware.webp", "dist/front-hardware-lcd.webp", "dist/front-rotor.webp",
    "dist/front-fan-front.webp", "dist/notices.json",
    "bin/power-timeline-core", "bin/backend.json",
)
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".svg", ".webp", ".gif", ".ico"}
CODE_EXTENSIONS = {".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".css"}
SOURCE_TREES = {
    "src": CODE_EXTENSIONS | IMAGE_EXTENSIONS,
    "py_modules": {".py"},
    "backend-rs/src": {".rs", ".sql"},
    "scripts": {".py", ".js", ".mjs", ".json"},
    "tests": {".py", ".ts", ".tsx", ".html", ".js", ".mjs", ".json", ".txt"} | IMAGE_EXTENSIONS,
    "docs/readme": {".md"},
    ".agents/skills": {".py", ".js", ".mjs", ".sh", ".md", ".json"},
}


def archive_content_manifest(path):
    """Compare every uncompressed runtime member, independently of ZIP timestamps."""
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or archive.testzip() is not None:
            raise ValueError('archive contains duplicate or damaged members')
        result = {}
        for entry in archive.infolist():
            name = PurePosixPath(entry.filename)
            if name.is_absolute() or '..' in name.parts or '\\' in entry.filename or (entry.external_attr >> 16) & 0o170000 == 0o120000:
                raise ValueError('unsafe archive member')
            result[entry.filename] = hashlib.sha256(archive.read(entry)).hexdigest()
        return result


class PackageFiles:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.exclusions, self.runtime_exclusions = [], []
        selected = self.exclusions
        for line in (self.root / ".packageignore").read_text().splitlines():
            pattern = line.strip()
            if not pattern or pattern.startswith("#"): continue
            if pattern == "[runtime]":
                selected = self.runtime_exclusions
            else:
                selected.append(pattern.lstrip("/"))

    def excluded(self, name, *, runtime=False):
        rules = self.exclusions + self.runtime_exclusions if runtime else self.exclusions
        return any(fnmatch.fnmatchcase(name, pattern) or PurePosixPath(name).match(pattern)
                   for pattern in rules)

    def required(self, name, *, runtime=False):
        path = self.root / name
        if self.excluded(name, runtime=runtime):
            raise ValueError(f"required archive input is excluded: {name}")
        if path.is_symlink() or not path.resolve().is_relative_to(self.root):
            raise ValueError(f"archive input must be inside the project: {name}")
        if not path.is_file():
            raise FileNotFoundError(f"missing archive input: {name}")
        return path

    def tree(self, directory, extensions, *, runtime=False):
        return [self.required(path.relative_to(self.root).as_posix(), runtime=runtime)
                for path in sorted((self.root / directory).rglob("*"))
                if path.suffix in extensions and path.is_file()
                and not self.excluded(path.relative_to(self.root).as_posix(), runtime=runtime)]

    def licenses(self):
        # The licenses directory also holds authoring binaries: never recurse it.
        paths = [self.required(path.relative_to(self.root).as_posix())
                 for path in sorted((self.root / "licenses").glob("*.txt"))]
        paths += [self.required(name) for name in (
            "licenses/REBUILD.txt", "licenses/LGPL-2.1.txt", "licenses/assets/NOTICE.txt")]
        return sorted(set(paths))

    def sources(self):
        paths = [self.required(name) for name in SOURCE_ROOT_FILES]
        paths += self.licenses()
        paths.append(self.required("licenses/decky-api-tsconfig.json"))
        for directory, extensions in SOURCE_TREES.items():
            paths += self.tree(directory, extensions)
        return sorted(set(paths))

    def runtime(self):
        paths = [self.required(name, runtime=True) for name in RUNTIME_ROOT_FILES]
        return sorted(set(paths))

    def api_sources(self, directory):
        api = Path(directory).resolve()
        paths = [api / name for name in ("package.json", "LICENSE", "README.md")]
        for name in ("src", "dist"):
            paths += [p for p in (api / name).rglob("*") if p.suffix in CODE_EXTENSIONS and p.is_file()]
        result = []
        for path in sorted(set(paths)):
            relative = path.relative_to(api).as_posix()
            if self.excluded(API_PREFIX + relative):
                continue
            if path.is_symlink() or not path.resolve().is_relative_to(api) or not path.is_file():
                raise ValueError(f"invalid Decky API source input: {relative}")
            result.append((path, API_PREFIX + relative))
        return result

    def validate_sources(self):
        expected = {p.relative_to(self.root).as_posix(): p for p in self.sources()}
        with zipfile.ZipFile(self.root / "dist/license-sources.zip") as archive:
            names = archive.namelist()
            if len(names) != len(set(names)) or archive.testzip() is not None:
                raise ValueError("source archive has duplicate or damaged members")
            for name in names:
                path = PurePosixPath(name)
                if path.is_absolute() or ".." in path.parts or "\\" in name or self.excluded(name):
                    raise ValueError(f"unsafe or excluded source archive member: {name}")
            own = {name for name in names if not name.startswith(API_PREFIX)}
            if own != set(expected):
                raise ValueError(f"source archive manifest mismatch: missing={sorted(set(expected) - own)}, "
                                 f"unexpected={sorted(own - set(expected))}")
            for name, path in expected.items():
                if archive.read(name) != path.read_bytes():
                    raise ValueError(f"source archive is stale; rebuild before packaging: {name}")
            required_api = {API_PREFIX + name for name in (
                "package.json", "LICENSE", "README.md", "tsconfig.json", "src/index.ts", "dist/index.js")}
            if not required_api.issubset(names):
                raise ValueError("source archive is missing Decky API rebuild inputs")
            for name in set(names) - own:
                relative = PurePosixPath(name.removeprefix(API_PREFIX))
                if (str(relative) not in ("package.json", "LICENSE", "README.md", "tsconfig.json")
                        and (relative.parts[0] not in ("src", "dist") or relative.suffix not in CODE_EXTENSIONS)):
                    raise ValueError(f"unexpected Decky API archive member: {name}")
            api = json.loads(archive.read(API_PREFIX + "package.json"))
            if api.get("name") != "@decky/api" or api.get("version") != "1.1.3":
                raise ValueError("source archive does not contain the pinned Decky API")

    def package(self, output=None, ref="", *, allow_dev_preview=False):
        metadata = json.loads((self.root / "package.json").read_text())
        version = metadata["version"]
        if metadata.get("name") != "power-timeline" or not re.fullmatch(
                r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?", version):
            raise ValueError("invalid Power Timeline package identity/version")
        if ref.startswith("refs/tags/") and ref != f"refs/tags/v{version}":
            raise ValueError(f"{ref} does not match package.json version v{version}")
        paths = self.runtime()
        from backend_build import fingerprint
        from system_sqlite import validate_linkage, MINIMUM_VERSION
        backend = json.loads(self.required("bin/backend.json", runtime=True).read_text())
        executable = self.required("bin/power-timeline-core", runtime=True).read_bytes()
        if (backend.get("version") != version or backend.get("protocol") != 1
                or backend.get("fixture") is not False or backend.get("target") != "x86_64-unknown-linux-gnu"
                or backend.get("sqlite_linkage") != "system" or backend.get("sqlite_minimum") != MINIMUM_VERSION
                or backend.get("sha256") != hashlib.sha256(executable).hexdigest()
                or backend.get("source_sha256") != fingerprint(self.root)
                or not os.access(self.root / "bin/power-timeline-core", os.X_OK)
                or executable[:5] != b"\x7fELF\x02"
                or b"POWER_TIMELINE_PRODUCTION_V1" not in executable
                or b"POWER_TIMELINE_FIXTURE_ONLY_V1" in executable):
            raise ValueError("Rust backend is missing, stale or not a production build")
        needed = validate_linkage(self.root / "bin/power-timeline-core")
        if backend.get('needed') != needed:
            raise ValueError('Backend dynamic dependencies differ from build metadata')
        self.validate_sources()
        source_info = {
            "name": f"power-timeline-{version}-sources.zip",
            "url": f"https://github.com/ZacharyQin/power-timeline/raw/sources/power-timeline-{version}-sources.zip",
        }
        notices = json.loads((self.root / "dist/notices.json").read_text())
        documents = {doc["text"] for entry in notices["entries"] for doc in entry["documents"]}
        for path in [self.required("LICENSE"), *(p for p in self.licenses() if p.name != "DBus-Next-MIT.txt")]:
            if path.read_text() not in documents:
                raise ValueError(f"offline notices are missing license material: {path.name}")
        if notices.get("sourceArchive") != source_info:
            raise ValueError("offline notices do not identify the matching source artifact")
        bundle_bytes = (self.root / "dist/index.js").read_bytes()
        if re.search(rb"[#@]\s*sourceMappingURL\s*=", bundle_bytes):
            raise ValueError("runtime bundle still contains a source map reference")
        if not allow_dev_preview and b"PT_DEV_PREVIEW_ENABLED_BUILD" in bundle_bytes:
            raise ValueError("runtime bundle has dev preview enabled; rebuild without PT_DEV_PREVIEW before release packaging")
        output = Path(output) if output is not None else self.root / f"dist/power-timeline-{version}.zip"
        source_output = output.parent / source_info["name"]
        if output.resolve() == source_output.resolve():
            raise ValueError("runtime and source artifact paths must differ")
        content = io.BytesIO()
        with zipfile.ZipFile(content, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            for path in paths:
                archive.write(path, "power-timeline/" + path.relative_to(self.root).as_posix())
        with zipfile.ZipFile(content) as archive:
            if archive.testzip() is not None:
                raise ValueError("runtime archive failed CRC verification")
        payloads = [(output, content.getvalue()),
                    (source_output, (self.root / "dist/license-sources.zip").read_bytes())]
        staged = []
        try:
            for destination, payload in payloads:
                destination.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(prefix=".power-timeline-", suffix=".zip", dir=destination.parent,
                                                 delete=False) as stream:
                    staged.append((Path(stream.name), destination))
                    stream.write(payload)
            for temporary, destination in staged:
                os.replace(temporary, destination)
        finally:
            for temporary, _destination in staged:
                temporary.unlink(missing_ok=True)
        return output, source_output
