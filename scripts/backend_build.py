"""Portable, stripped Rust build and notices for the locked runtime dependency graph."""
import hashlib
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tomllib
from system_sqlite import configure as sqlite_environment, validate_linkage, MINIMUM_VERSION
ROOT = Path(__file__).resolve().parents[1]
CRATE = ROOT / 'backend-rs'
TARGET = 'x86_64-unknown-linux-gnu'


def fingerprint(root=ROOT):
    root = Path(root)
    crate = root / 'backend-rs'
    digest = hashlib.sha256()
    files = [crate / 'Cargo.toml', crate / 'Cargo.lock', crate / 'build.rs', root / '.cargo/config.toml']
    files += [root / 'scripts' / name for name in ('backend_build.py', 'system_sqlite.py', 'zig-cc.py')]
    files += [p for p in (crate / 'src').rglob('*') if p.is_file()]
    for path in sorted(files): digest.update(path.relative_to(root).as_posix().encode() + b'\0' + path.read_bytes() + b'\0')
    return digest.hexdigest()


def environment():
    env = os.environ.copy()
    (ROOT / 'scripts/zig-cc.py').chmod(0o755)
    if env.get('POWER_RUSTC'): env['RUSTC'] = env['POWER_RUSTC']
    rustc = env.get('RUSTC', 'rustc')
    version = subprocess.check_output([rustc, '--version'], env=env, text=True).split()[1]
    if version != '1.89.0': raise RuntimeError('Portable release builds require Rust 1.89.0 (POWER_RUSTC may select a local toolchain)')
    sysroot = Path(subprocess.check_output([rustc, '--print', 'sysroot'], env=env, text=True).strip())
    home = Path.home()
    cargo_home = Path(env.get('CARGO_HOME') or (home / '.cargo'))
    rustup_home = Path(env.get('RUSTUP_HOME') or (home / '.rustup'))
    remap_map = {}
    for src, dst in (
        (home, '/build'),
        (sysroot, '/rustc'),
        (rustup_home, '/rustup'),
        (cargo_home, '/cargo'),
        (ROOT, '/power-timeline'),
    ):
        remap_map[str(src)] = dst
        remap_map[str(src.resolve())] = dst
    ordered = sorted(remap_map.items(), key=lambda kv: (len(kv[0]), kv[0]))
    env.update(CC=str(ROOT / 'scripts/zig-cc.py'), CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=str(ROOT / 'scripts/zig-cc.py'), CARGO_TARGET_DIR=str(CRATE / 'target/steam'))
    env.pop('RUSTFLAGS', None)
    env['CARGO_ENCODED_RUSTFLAGS'] = '\x1f'.join(f'--remap-path-prefix={src}={dst}' for src, dst in ordered)
    return sqlite_environment(env, ROOT)


class Plain(HTMLParser):
    def __init__(self): super().__init__(convert_charrefs=True); self.parts = []; self.hidden = 0
    def handle_starttag(self, tag, attrs):
        if tag in ('style', 'script'): self.hidden += 1
    def handle_data(self, data):
        if not self.hidden: self.parts.append(data)
    def handle_endtag(self, tag):
        if tag in ('style', 'script'): self.hidden -= 1
        elif tag in ('p', 'li', 'h1', 'h2', 'div'): self.parts.append('\n')


def standard_notice(env):
    sysroot = Path(subprocess.check_output([env.get('RUSTC', 'rustc'), '--print', 'sysroot'], env=env, text=True).strip())
    path = sysroot / 'share/doc/rust/COPYRIGHT-library.html'
    if not path.is_file(): raise RuntimeError('Install the version-matched Rust standard library copyright document')
    html = path.read_text()
    if 'Copyright notices for The Rust Standard Library' not in html: raise ValueError('Invalid Rust standard library notices')
    parser = Plain(); parser.feed(html)
    return dict(id='rust-standard-library', name='Rust standard library', version='1.89.0', group='bundled', host=False,
                license='Apache-2.0 OR MIT; Unicode-3.0; BSD-2-Clause', source='https://github.com/rust-lang/rust/tree/1.89.0/library',
                attribution='The Rust Project Contributors', documents=[{'title': 'COPYRIGHT-library', 'text': ''.join(parser.parts).strip()}])


def crate_notices(env):
    metadata = json.loads(subprocess.check_output(['cargo', 'metadata', '--manifest-path', str(CRATE / 'Cargo.toml'), '--locked', '--format-version', '1', '--filter-platform', TARGET], env=env, text=True))
    packages = {p['id']: p for p in metadata['packages']}
    tree = subprocess.check_output(['cargo', 'tree', '--manifest-path', str(CRATE / 'Cargo.toml'), '--locked', '--target', TARGET, '--edges', 'normal,no-proc-macro', '--prefix', 'none', '--format', '{p}'], env=env, text=True)
    selected = set()
    for line in tree.splitlines():
        match = re.match(r'^(\S+) v(\S+)(?:\s.*)?$', line.strip())
        if not match: raise ValueError('Unrecognized Cargo runtime package: ' + line)
        found = [p['id'] for p in packages.values() if (p['name'], p['version']) == match.groups()]
        if len(found) != 1: raise ValueError('Ambiguous Cargo package')
        selected.add(found[0])
    entries = []
    for identifier in sorted(selected):
        package = packages[identifier]
        if package['name'] == 'power-timeline-core': continue
        directory = Path(package['manifest_path']).parent
        files = [p for p in directory.iterdir() if p.is_file() and re.match(r'^(licen[cs]e|copying|notice)([._-]|$)', p.name, re.I)]
        if package.get('license_file'): files.append(directory / package['license_file'])
        documents = [{'title': p.relative_to(directory).as_posix(), 'text': p.read_text()} for p in sorted(set(files))]
        if not documents or not package.get('license'): raise ValueError('Missing locked crate license: ' + package['name'])
        if package['name'] == 'serde':
            macro = next(p for p in packages.values() if p['name'] == 'serde_derive')
            documents.append({'title': 'serde_derive generated-code LICENSE-MIT', 'text': (Path(macro['manifest_path']).parent / 'LICENSE-MIT').read_text()})
        if package['name'] == 'libdbus-sys':
            documents.append({'title': 'Bundled libdbus COPYING (AFL-2.1 selected)', 'text': (directory / 'vendor/dbus/COPYING').read_text()})
            # Keep the copyright/attribution notices from the actual compiled C inputs.
            notices = []
            for p in sorted((directory / 'vendor/dbus/dbus').glob('*')):
                if p.suffix not in ('.c', '.h'): continue
                content = p.read_text(errors='strict')
                header = content[:content.find('*/') + 2]
                if 'Copyright' in header: notices.append(p.name + '\n' + header)
            documents.append({'title': 'Bundled libdbus retained source notices', 'text': '\n\n'.join(notices)})
        if package['name'] == 'libsqlite3-sys':
            sqlite_notice = (directory / 'sqlite3/sqlite3.c').read_text()[:2500].split('*/', 1)[0] + '*/'
            documents.append({'title': 'SQLite public-domain notice', 'text': sqlite_notice})
            entries.append(dict(id='system-sqlite', name='SQLite', version=None, group='host', host=True,
                                license='Public Domain', source='https://sqlite.org/', attribution='',
                                documents=[{'title': 'SQLite public-domain notice', 'text': sqlite_notice}]))
        attribution = '\n'.join(dict.fromkeys(line.strip() for doc in documents for line in doc['text'].splitlines() if re.match(r'^\s*(?:\*\s*)?Copyright\s*(?:\(c\)|©)?\s*\d{4}', line, re.I)))
        entries.append(dict(id='rust:' + package['name'] + ':' + package['version'], name=package['name'], version=package['version'], group='bundled', host=False, license=package['license'], source=f"https://crates.io/crates/{package['name']}/{package['version']}", attribution=attribution, documents=documents))
    entries.append(standard_notice(env))
    return entries


def build():
    version = json.loads((ROOT / 'package.json').read_text())['version']
    if tomllib.loads((CRATE / 'Cargo.toml').read_text())['package']['version'] != version: raise ValueError('Rust/package version mismatch')
    env = environment()
    source_before = fingerprint()
    subprocess.run(['cargo', 'build', '--manifest-path', str(CRATE / 'Cargo.toml'), '--locked', '--release', '--target', TARGET], cwd=ROOT, env=env, check=True)
    if fingerprint() != source_before: raise RuntimeError('Backend sources changed during compilation')
    executable = CRATE / 'target/steam' / TARGET / 'release/power-timeline-core'
    binary = executable.read_bytes()
    if binary[:5] != b'\x7fELF\x02' or int.from_bytes(binary[18:20], 'little') != 62: raise ValueError('Not an ELF64 x86-64 backend')
    symbols = subprocess.check_output(['objdump', '-T', str(executable)], text=True)
    versions = {tuple(map(int, v.split('.'))) for v in re.findall(r'GLIBC_([0-9.]+)', symbols)}
    if not versions or max(versions) > (2, 31): raise ValueError('Backend exceeds the glibc 2.31 ABI ceiling')
    needed = validate_linkage(executable)
    destination = ROOT / 'bin/power-timeline-core'; destination.parent.mkdir(exist_ok=True)
    shutil.copyfile(executable, destination); destination.chmod(0o755)
    metadata = dict(version=version, protocol=1, target=TARGET, source_sha256=fingerprint(), sha256=hashlib.sha256(binary).hexdigest(), fixture=False, rustc='1.89.0', glibc_max='.'.join(map(str, max(versions))), bytes=len(binary), sqlite_linkage='system', sqlite_minimum=MINIMUM_VERSION, needed=needed)
    (ROOT / 'bin/backend.json').write_text(json.dumps(metadata, indent=2) + '\n')
    (ROOT / 'bin/rust-notices.json').write_text(json.dumps({'entries': crate_notices(env)}, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(metadata))


if __name__ == '__main__': build()
