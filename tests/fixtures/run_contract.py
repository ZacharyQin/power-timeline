"""Single-use invocation ownership, source identity and strict unit result contract."""
import hashlib
import json
import os
from pathlib import Path
import re
import uuid
from fixtures.reporting import report_directory
from fixtures.isolation import FIXTURE_MARKER, MARKER_CONTENT
INPUTS = (
    '.coveragerc', '.gitignore', '.packageignore', 'package.json', 'pnpm-lock.yaml', 'plugin.json',
    'tsconfig.json', 'rollup.config.js', 'requirements-test.txt', 'TESTING.md', 'README.md',
    'CHANGELOG.md', 'main.py', '.cargo/config.toml', 'backend-rs/Cargo.toml', 'backend-rs/Cargo.lock',
    'backend-rs/build.rs', 'requirements-build.txt', 'rust-toolchain.toml',
    'docs/verification/diag_disposition_ledger.json',
)
TREES = ('src', 'py_modules', 'scripts', 'tests', 'backend-rs/src', '.agents/skills')
EXTENSIONS = {'.py', '.ts', '.tsx', '.js', '.mjs', '.json', '.html', '.txt', '.md', '.png', '.webp', '.svg', '.rs', '.sql', '.sh'}


def source_fingerprint(root):
    root = Path(root).resolve()
    names = {name for name in INPUTS if (root / name).exists()}
    for tree in TREES:
        base = root / tree
        if not base.exists():
            continue
        if base.is_symlink():
            raise ValueError('source fingerprint rejects symlinks')
        for path in base.rglob('*'):
            if '__pycache__' in path.parts or 'node_modules' in path.parts: continue
            if path.is_symlink(): raise ValueError('source fingerprint rejects symlinks')
            if path.is_file() and path.suffix in EXTENSIONS: names.add(path.relative_to(root).as_posix())
    digest = hashlib.sha256()
    for name in sorted(names):
        path = root / name
        if path.is_symlink(): raise ValueError('source fingerprint rejects symlinks')
        digest.update(name.encode() + b'\0' + path.read_bytes() + b'\0')
    return digest.hexdigest()


def valid_id(token):
    if not isinstance(token, str) or not re.fullmatch('[A-Za-z0-9]{1,64}', token): raise ValueError('invalid run ID')


def reserve_run(root, token, mode):
    valid_id(token)
    reports = report_directory(root)
    if any(p.name == f'run-{token}.json' or f'-{token}-' in p.name or p.name.endswith((f'-{token}.json', f'-{token}.log')) for p in reports.iterdir()) or any((Path(root) / 'coverage' / kind / token).exists() for kind in ('python', 'browser', 'unit-frontend')):
        raise ValueError('run ID already exists: ' + token)
    record = dict(version=1, run_id=token, owner=uuid.uuid4().hex, mode=mode, state='running', source_fingerprint=source_fingerprint(root), steps=[])
    with (reports / f'run-{token}.json').open('x') as stream: json.dump(record, stream, indent=2)
    return record


def load_run(root, token):
    valid_id(token)
    file = report_directory(root) / f'run-{token}.json'
    if file.is_symlink(): raise ValueError('run manifest must not be a symlink')
    record = json.loads(file.read_text())
    if record.get('version') != 1 or record.get('run_id') != token or not re.fullmatch('[a-f0-9]{32}', record.get('owner', '')) or record.get('source_fingerprint') != source_fingerprint(root): raise ValueError('run ownership or source fingerprint mismatch')
    return record


def python_run(root, token):
    file = report_directory(root) / f'run-{token}.json'
    if file.exists():
        record = load_run(root, token)
        if record['owner'] != os.environ.get('POWER_TEST_RUN_OWNER') or record['state'] != 'running': raise ValueError('run ID is owned by another invocation')
    else:
        record = reserve_run(root, token, 'python')
        os.environ['POWER_TEST_RUN_OWNER'] = record['owner']
    with (report_directory(root) / f'python-{token}.json').open('x') as stream: json.dump({'owner': record['owner'], 'run_id': token}, stream)
    return record


def register_artifact(root, record, directory, role):
    directory = Path(directory)
    if directory.resolve() != directory or not directory.is_relative_to(report_directory(root)) or (directory / FIXTURE_MARKER).is_symlink() or (directory / FIXTURE_MARKER).read_text() != MARKER_CONTENT: raise ValueError('invalid artifact ownership')
    with (directory / '.run.json').open('x') as stream: json.dump({'run_id': record['run_id'], 'owner': record['owner'], 'source_fingerprint': record['source_fingerprint'], 'role': role}, stream)


def register_current_artifact(root, directory, role):
    token = os.environ.get('POWER_TEST_RUN_ID')
    if not token or not os.environ.get('POWER_TEST_RUN_OWNER'): return
    record = load_run(root, token)
    if record['owner'] != os.environ['POWER_TEST_RUN_OWNER']: raise ValueError('artifact invocation mismatch')
    register_artifact(root, record, directory, role)


def run_artifacts(root, record):
    result = []
    for directory in report_directory(root).iterdir():
        if not directory.is_dir() or f"-{record['run_id']}-" not in directory.name: continue
        proof = directory / '.run.json'
        if not proof.exists(): continue
        marker = directory / FIXTURE_MARKER
        if directory.is_symlink() or proof.is_symlink() or marker.is_symlink() or marker.read_text() != MARKER_CONTENT: raise ValueError('invalid report ownership marker')
        metadata = json.loads(proof.read_text())
        if metadata.get('owner') != record['owner'] or metadata.get('run_id') != record['run_id'] or metadata.get('source_fingerprint') != record['source_fingerprint']: raise ValueError('artifact belongs to another invocation')
        result.append((directory, metadata['role']))
    return result


def validate_unit_result(value):
    if value.get('passed') is not True or type(value.get('total')) is not int or value['total'] <= 0 or value.get('discovered') != value['total'] or any(value.get(key) != 0 for key in ('failures', 'errors', 'skipped', 'expected_failures', 'unexpected_successes')):
        raise ValueError('unit suite is empty, incomplete, skipped or unsuccessful')
    return value
