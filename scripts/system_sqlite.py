"""Pinned SteamOS SQLite link/test input; never copied into the runtime package."""
import hashlib
import os
from pathlib import Path
import re
import subprocess
import tempfile
import urllib.request

URL = ('https://steamdeck-packages.steamos.cloud/archlinux-mirror/'
       'core-3.7/os/x86_64/sqlite-3.47.2-1-x86_64.pkg.tar.zst')
PACKAGE_SHA256 = '3a68140a02506d0bfcf7de082dcd5d0d514f86a5d0272f047be4d80279621aa4'
LIBRARY_SHA256 = '4e71e2fcb85e294700c72de11e3956db2b73e81557da67f67f3fe00fb4d24c45'
MEMBER = 'usr/lib/libsqlite3.so.0.8.6'
MINIMUM_VERSION = '3.45.3'
SONAME = 'libsqlite3.so.0'


def cached_library(root):
    path = Path(root) / 'backend-rs/target/sqlite-sysroot/libsqlite3.so'
    if path.is_symlink() or not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != LIBRARY_SHA256:
        raise ValueError('Missing or invalid pinned SteamOS SQLite; run scripts/system_sqlite.py first')
    return path


def prepare(root):
    root = Path(root).resolve()
    path = root / 'backend-rs/target/sqlite-sysroot/libsqlite3.so'
    if path.exists() or path.is_symlink():
        return cached_library(root)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.parent.resolve() != path.parent:
        raise ValueError('SQLite build cache must not follow a symlink')
    with urllib.request.urlopen(URL, timeout=45) as response:
        payload = response.read(8 * 1024 * 1024 + 1)
    if hashlib.sha256(payload).hexdigest() != PACKAGE_SHA256:
        raise ValueError('SteamOS SQLite package SHA-256 mismatch')
    # Extract exactly one known regular-library member, never an archive tree.
    library = subprocess.run(['tar', '--zstd', '-xOf', '-', MEMBER], input=payload,
                             capture_output=True, check=True).stdout
    if hashlib.sha256(library).hexdigest() != LIBRARY_SHA256:
        raise ValueError('SteamOS SQLite library SHA-256 mismatch')
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.sqlite-', delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(library)
        temporary.chmod(0o644)
        os.replace(temporary, path)
    finally:
        if temporary is not None: temporary.unlink(missing_ok=True)
    return cached_library(root)


def configure(environment, root):
    path = prepare(root)
    environment.update(SQLITE3_LIB_DIR=str(path.parent), SQLITE3_STATIC='0',
                       PKG_CONFIG_LIBDIR=str(path.parent / 'no-host-pkgconfig'))
    return environment


def validate_linkage(executable):
    env = dict(os.environ, LC_ALL='C')
    dynamic = subprocess.check_output(['readelf', '-d', str(executable)], env=env, text=True)
    needed = sorted(re.findall(r'Shared library: \[(.*?)\]', dynamic))
    if SONAME not in needed or re.search(r'\((?:RPATH|RUNPATH)\)', dynamic):
        raise ValueError('Backend must use system libsqlite3.so.0 without a private library path')
    symbols = subprocess.check_output(['objdump', '-T', str(executable)], env=env, text=True)
    for line in symbols.splitlines():
        if re.search(r'\bsqlite3_\w+\s*$', line) and '*UND*' not in line:
            raise ValueError('Backend still contains a bundled SQLite implementation')
    return needed


if __name__ == '__main__':
    print(prepare(Path(__file__).resolve().parents[1]))
