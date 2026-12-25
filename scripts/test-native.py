#!/usr/bin/env python3
"""Build/run exact Rust objects in an owned OS namespace, with sealed execution."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import uuid
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests'))
from fixtures.native_isolation import NativeIsolation, MARKER, MARKER_CONTENT
from fixtures.native_contract import snapshot_object, read_json, BINDING
from fixtures.reporting import artifacts
from fixtures.run_contract import register_current_artifact, load_run
from rust_test_parity import validate_inventory, validate_execution, summary as parity_summary
from system_sqlite import configure as sqlite_environment


def main():
    parity = validate_inventory(ROOT)
    report = artifacts('native')
    register_current_artifact(ROOT, report, 'native')
    token = os.environ.get('POWER_TEST_RUN_ID')
    binding = {key: load_run(ROOT, token)[key] for key in BINDING} if token else {}
    env = sqlite_environment(os.environ.copy(), ROOT)
    env.pop('CARGO_ENCODED_RUSTFLAGS', None)
    if env.get('POWER_RUSTC'): env['RUSTC'] = env['POWER_RUSTC']
    env.update(RUSTFLAGS='-Cinstrument-coverage -Zcoverage-options=branch', RUSTC_BOOTSTRAP='1')
    with (report / 'build.log').open('w') as log:
        subprocess.run(['cargo', 'build', '--locked', '--features', 'fixture', '--manifest-path', 'backend-rs/Cargo.toml'], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)
        built = subprocess.run(['cargo', 'test', '--lib', '--no-run', '--locked', '--features', 'fixture', '--manifest-path', 'backend-rs/Cargo.toml', '--message-format=json'], cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=log, text=True, check=True)
    messages = [json.loads(line) for line in built.stdout.splitlines() if line.startswith('{')]
    binaries = [Path(m['executable']) for m in messages if m.get('reason') == 'compiler-artifact' and m.get('executable') and m.get('profile', {}).get('test')]
    if len(binaries) != 1: raise RuntimeError('Missing or ambiguous native test executable')
    production = ROOT / 'backend-rs/target/production-coverage/debug/power-timeline-core'
    with (report / 'build.log').open('a') as log:
        subprocess.run(['cargo', 'build', '--locked', '--no-default-features', '--target-dir', str(production.parents[1]), '--manifest-path', 'backend-rs/Cargo.toml'], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)
    objects = report / 'objects'; objects.mkdir()
    metadata = dict(binding, passed=False, executions=[])
    for key, path in [('binary', binaries[0]), ('fixture_binary', ROOT / 'backend-rs/target/debug/power-timeline-core'), ('production_binary', production)]:
        metadata[key], metadata[key + '_sha256'] = snapshot_object(path, objects, key)
    # Publish the exact object set before any execution; exit-time path hashes
    # cannot substitute a different build. All later fixtures use these snapshots.
    (report / 'native-tests.json').write_text(json.dumps(metadata, indent=2))
    with tempfile.TemporaryDirectory(prefix='power-timeline-native-tests-') as folder, tempfile.TemporaryDirectory(prefix='power-timeline-native-outside-') as outside:
        root = Path(folder); forbidden = Path(outside) / 'owned.txt'; forbidden.write_text('owned negative proof\n')
        (root / MARKER).write_text(MARKER_CONTENT)
        (root / 'native-probe.json').write_text(json.dumps({'outside_file': str(forbidden), 'host_pid': os.getpid(), 'host_network': os.readlink('/proc/self/ns/net'), 'host_pid_namespace': os.readlink('/proc/self/ns/pid')}))
        native = NativeIsolation(root, ROOT, artifacts=report)
        def execute(key, arguments, *, profile=False):
            identity = uuid.uuid4().hex
            receipt = report / f'native-launch-{identity}.json'
            argv, environment = native.command(metadata[key], arguments,
                expected_sha256=metadata[key + '_sha256'], receipt=receipt,
                identity=dict(binding, execution_id=identity, object_key=key),
                objects=[(metadata[k], metadata[k + '_sha256'], destination) for k, destination in
                         [('fixture_binary', '/native/fixture-core'), ('production_binary', '/native/production-core')]] if key == 'binary' else ())
            at = argv.index('--')
            pattern = '/artifacts/native-production-%m-%p.profraw' if key == 'production_binary' else '/artifacts/native-%m-%p.profraw'
            argv[at:at] = ['--setenv', 'LLVM_PROFILE_FILE', pattern, '--setenv', 'TZ', 'UTC']
            try:
                result = subprocess.run(argv, env=environment, close_fds=True, capture_output=True, text=True, timeout=360 if profile else 20)
            except subprocess.TimeoutExpired as exc:
                out = exc.stdout.decode('utf-8', 'replace') if isinstance(exc.stdout, bytes) else (exc.stdout or '')
                err = exc.stderr.decode('utf-8', 'replace') if isinstance(exc.stderr, bytes) else (exc.stderr or '')
                (report / f'native-execution-{identity}.log').write_text(out + err)
                raise
            launch = read_json(receipt)
            metadata['executions'].append(dict(binding, backend='rust', execution_id=identity,
                object_key=key, pid=launch['pid'], binary_sha256=launch['binary_sha256'],
                observed_exit=True, exit_code=result.returncode, forced=False))
            (report / f'native-execution-{identity}.log').write_text(result.stdout + result.stderr)
            if not profile: result.check_returncode()
            return result
        execute('production_binary', ['--version'])
        execute('fixture_binary', ['--version'])
        listing = execute('binary', ['--list'])
        case_ids = re.findall(r'^(\S+): test$', listing.stdout, re.M)
        discovered = len(case_ids)
        if len(set(case_ids)) != discovered: raise RuntimeError('Duplicate native case IDs')
        validate_execution(parity, native=case_ids)
        result = execute('binary', ['--test-threads=1', '--nocapture'], profile=True)
        output = result.stdout + result.stderr; (report / 'native-tests.log').write_text(output)
        summaries = re.findall(r'test result: (\w+)\. (\d+) passed; (\d+) failed; (\d+) ignored', output)
        passed = bool(result.returncode == 0 and discovered > 0 and summaries and summaries[-1] == ('ok', str(discovered), '0', '0') and forbidden.read_text() == 'owned negative proof\n')
    metadata.update(passed=passed, total=discovered, exit_code=result.returncode,
                    case_ids=case_ids, passed_cases=case_ids if passed else [], parity=parity_summary(parity),
                    root_removed=not root.exists(), profiles=[p.name for p in sorted(report.glob('native-*.profraw'))])
    if not metadata['profiles'] or not metadata['root_removed']: metadata['passed'] = False
    (report / 'native-tests.json').write_text(json.dumps(metadata, indent=2))
    print(json.dumps({'artifacts':str(report), **metadata}))
    if not metadata['passed']:
        print(output[-20000:]); raise SystemExit(1)

if __name__ == '__main__': main()
