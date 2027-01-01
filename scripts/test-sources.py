#!/usr/bin/env python3
"""Cold matching-source tests and complete runtime-content comparison."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import subprocess
import sys
import tempfile
import uuid
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'tests'), str(ROOT / 'scripts')]
from fixtures.reporting import report_directory
from fixtures.run_contract import reserve_run, load_run
from package_files import archive_content_manifest
parser = argparse.ArgumentParser()
parser.add_argument('--serve', action='store_true', help='prepare and await the embedded browser')
parser.add_argument('--finish', action='store_true', help='validate and finalize that same served source run')
parser.add_argument('--rebuild-only', action='store_true', help='verify cold source-archive rebuild and runtime manifest equivalence without rerunning unit/E2E suites')
parser.add_argument('--keep', action='store_true')
args = parser.parse_args()
if sum(bool(x) for x in (args.finish, args.serve, args.rebuild_only)) > 1: parser.error('--serve, --finish, and --rebuild-only are mutually exclusive')
token = os.environ.get('POWER_TEST_RUN_ID', uuid.uuid4().hex)
reports = report_directory(ROOT)
report_path = reports / ('sources-' + token + '.json')
log_path = reports / ('sources-' + token + '.log')
version = json.loads((ROOT / 'package.json').read_text())['version']
source = ROOT / 'dist' / f'power-timeline-{version}-sources.zip'
runtime = ROOT / 'dist' / f'power-timeline-{version}.zip'
if args.finish:
    record = load_run(ROOT, token)
    result = json.loads(report_path.read_text())
    if result.get('owner') != record['owner'] or result.get('awaiting_browser') is not True or result.get('passed'): raise SystemExit('No pending source run to finalize')
    checkout = Path(result['checkout']); folder = checkout.parent
else:
    file = reports / f'run-{token}.json'
    if file.exists():
        record = load_run(ROOT, token)
        if record['owner'] != os.environ.get('POWER_TEST_RUN_OWNER') or record['mode'] != 'sources' or record['state'] != 'running': raise SystemExit('Source run ID already exists')
    else: record = reserve_run(ROOT, token, 'sources')
    if report_path.exists() or log_path.exists(): raise SystemExit('Source run ID already exists')
    folder = Path(tempfile.mkdtemp(prefix='power-timeline-source-tests-'))
    (folder / '.owned-source-check').write_text('power-timeline-source-check-v1\n')
    checkout = folder / 'project'; checkout.mkdir()
    result = dict(run_id=token, owner=record['owner'], checkout=str(checkout), steps=[], prepared=False, passed=False)
if folder.is_symlink() or checkout.is_symlink() or not folder.resolve().is_relative_to(Path(tempfile.gettempdir()).resolve()) or (folder / '.owned-source-check').read_text() != 'power-timeline-source-check-v1\n': raise SystemExit('Invalid source-check ownership')
# Resolve the actual Node before changing directories; version-manager shims can
# otherwise silently choose an older global runtime in the extracted checkout.
node = subprocess.check_output(['node', '-p', 'process.execPath'], cwd=ROOT, text=True).strip()
node_version = subprocess.check_output([node, '--version'], text=True).strip()
if int(node_version.lstrip('v').split('.')[0]) < 22: raise SystemExit('Matching-source tests require Node 22 or newer')
env = {key: value for key, value in os.environ.items() if key in ('PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'CI', 'BUILD_REF', 'GITHUB_REF', 'PLAYWRIGHT_BROWSERS_PATH', 'POWER_RUSTC', 'POWER_ZIG', 'POWER_LLVM_BIN', 'RUSTUP_HOME', 'CARGO_HOME')}
env.update(POWER_TEST_RUN_ID=token, TEST_PYTHON=str(checkout / '.venv-test/bin/python'), PATH=str(checkout / '.venv-test/bin') + os.pathsep + str(Path(node).parent) + os.pathsep + os.environ.get('PATH', ''), MISE_NODE_VERSION=node_version.lstrip('v'), PYTHONDONTWRITEBYTECODE='1', PYTHONNOUSERSITE='1')
result['node_version'] = node_version

def run(command, timeout=600):
    print('Source check: ' + ' '.join(command), flush=True)
    with log_path.open('a') as log:
        completed = subprocess.run(command, cwd=checkout, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=timeout)
    result['steps'].append({'command': command, 'returncode': completed.returncode})
    if completed.returncode: raise RuntimeError('Matching-source command failed; see ' + str(log_path))


def retain_reports():
    destination = reports / ('sources-' + token + '-artifacts')
    marker = destination / '.owned-source-artifacts'
    if destination.exists() or destination.is_symlink():
        if destination.is_symlink() or marker.is_symlink() or not marker.is_file() or marker.read_text() != record['owner']: raise ValueError('Source report ownership mismatch')
    else:
        destination.mkdir()
        marker.write_text(record['owner'])
    for tree in ('test-results', 'coverage'):
        origin = checkout / tree
        if not origin.exists(): continue
        for file in origin.rglob('*'):
            if file.is_symlink(): raise ValueError('Source report symlinks are not allowed')
            if not file.is_file(): continue
            if tree == 'test-results' and not (file.name.endswith(('.json', '.log', '.png', '.zip')) or file.name.startswith('.coverage.') or file.name == '.power-timeline-fixture'): continue
            target = destination / tree / file.relative_to(origin)
            target.parent.mkdir(parents=True, exist_ok=True); shutil.copyfile(file, target)
    result['artifacts'] = str(destination)

try:
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if args.finish:
        if result['source_sha256'] != digest: raise ValueError('Source ZIP changed while awaiting browser acceptance')
        if archive_content_manifest(runtime) != result['runtime_manifest'] or archive_content_manifest(checkout / 'dist' / runtime.name) != result['runtime_manifest']: raise ValueError('Runtime content changed while awaiting browser acceptance')
    else:
        result['source_sha256'] = digest
        with zipfile.ZipFile(source) as archive:
            names = archive.namelist()
            if len(names) != len(set(names)) or archive.testzip() is not None: raise ValueError('Source ZIP CRC/duplicates')
            for entry in archive.infolist():
                name = PurePosixPath(entry.filename)
                if name.is_absolute() or '..' in name.parts or '\\' in entry.filename or stat.S_ISLNK(entry.external_attr >> 16): raise ValueError('Unsafe source member')
            required = {'rust-toolchain.toml', '.cargo/config.toml', 'requirements-build.txt', 'backend-rs/Cargo.toml', 'backend-rs/Cargo.lock', 'backend-rs/build.rs', 'backend-rs/src/main.rs', 'scripts/test-native.py', 'scripts/backend_build.py', '.coveragerc', 'requirements-test.txt', 'TESTING.md', 'pnpm-lock.yaml', 'tests/browser/app.tsx', 'tests/browser/host.html', 'tests/browser/suite.ts', 'tests/browser/cases.json', 'tests/fixtures/server.py', 'scripts/test.mjs', 'scripts/run-contract.mjs', 'scripts/fixture-process.mjs', 'scripts/fixture-supervisor.mjs', 'scripts/fixture-exit.mjs', 'docs/verification/diag_disposition_ledger.json', '.agents/skills/verify-power-timeline/scripts/check-ui-invariants.mjs', '.agents/skills/verify-formal-effect-session/scripts/check_effect_session.py', '.agents/skills/verify-formal-effect-session/scripts/check_view_state.py', '.agents/skills/verify-formal-third-party-hardware/scripts/check_third_party_hardware.py'}
            if not required.issubset(names): raise ValueError('Source ZIP lacks test inputs: ' + str(required - set(names)))
            archive.extractall(checkout)
        run([sys.executable, '-m', 'venv', str(checkout / '.venv-test')])
        pip_reqs = ['-r', 'requirements-build.txt'] if args.rebuild_only else ['-r', 'requirements-test.txt', '-r', 'requirements-build.txt']
        run([env['TEST_PYTHON'], '-m', 'pip', 'install', '--disable-pip-version-check', '--index-url=https://pypi.org/simple', *pip_reqs])
        run(['pnpm', 'install', '--frozen-lockfile', '--prefer-offline', '--registry=https://registry.npmjs.org'])
        if not args.rebuild_only:
            run(['pnpm', 'test:unit'], timeout=1200)
        run(['pnpm', 'build'])
        run(['pnpm', 'package'])
        if not args.rebuild_only:
            run([node, 'scripts/test-ui-build.mjs'])
        expected = archive_content_manifest(runtime)
        rebuilt = archive_content_manifest(checkout / 'dist' / runtime.name)
        if expected != rebuilt: raise RuntimeError('Matching-source runtime members differ: ' + str(sorted(name for name in expected.keys() | rebuilt.keys() if expected.get(name) != rebuilt.get(name))))
        result.update(prepared=True, rebuild_only=bool(args.rebuild_only), runtime_manifest=rebuilt, runtime_js_sha256=hashlib.sha256((checkout / 'dist/index.js').read_bytes()).hexdigest())
    if args.rebuild_only:
        result.update(passed=True, awaiting_browser=False)
        record['state'] = 'passed'
    elif args.serve:
        result['awaiting_browser'] = True
        completed = subprocess.run([node, 'scripts/test-e2e.mjs', '--external'], cwd=checkout, env=env, capture_output=True, text=True, check=True, timeout=60)
        result.update(browser=json.loads(completed.stdout.strip()))
    else:
        if not args.finish:
            result['awaiting_browser'] = True
            run([node, 'scripts/test-e2e.mjs'], timeout=600)
            result['awaiting_browser'] = False
        run([node, 'scripts/report-frontend-coverage.mjs', '--run-id', token])
        run([env['TEST_PYTHON'], '-B', 'scripts/report-coverage.py', '--run-id', token])
        run([env['TEST_PYTHON'], '-B', 'scripts/report-native-coverage.py', '--run-id', token])
        result.update(passed=True, awaiting_browser=False)
        record['state'] = 'passed'
    print(json.dumps(result), flush=True)
except BaseException as error:
    result.update(passed=False, error=str(error)); record['state'] = 'failed'
    raise
finally:
    try:
        try: retain_reports()
        except BaseException as error:
            result.update(passed=False, error='Report retention failed: ' + str(error)); record['state'] = 'failed'
            raise
    finally:
        try:
            report_path.write_text(json.dumps(result, indent=2))
            (reports / f'run-{token}.json').write_text(json.dumps(record, indent=2))
        finally:
            if not args.keep and not result.get('awaiting_browser'):
                if (folder / '.owned-source-check').read_text() != 'power-timeline-source-check-v1\n': raise RuntimeError('Source-check ownership marker changed')
                shutil.rmtree(folder)
