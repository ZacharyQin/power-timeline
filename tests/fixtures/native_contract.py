"""Exact-run native object snapshots and per-process execution identity contract."""
import hashlib
import json
import os
from pathlib import Path
import re
from fixtures.run_contract import load_run, run_artifacts

OBJECTS = ('binary', 'fixture_binary', 'production_binary')
BINDING = ('run_id', 'owner', 'source_fingerprint')
PROGRAM = '/native/power-timeline-executable'


def read_json(path):
    path = Path(path)
    if path.is_symlink() or not path.is_file(): raise ValueError('missing or linked native evidence')
    return json.loads(path.read_text())


def snapshot_object(source, directory, name):
    source, directory = Path(source), Path(directory)
    if source.is_symlink(): raise ValueError('native object must not be a symlink')
    target = directory / name
    # Copy from one opened object; a parallel rename cannot change the input fd.
    digest = hashlib.sha256()
    with source.open('rb') as stream, target.open('xb') as output:
        prefix = stream.read(4)
        if prefix != b'\x7fELF': raise ValueError('native object must be an ELF')
        output.write(prefix); digest.update(prefix)
        while block := stream.read(1024 * 1024): output.write(block); digest.update(block)
    target.chmod(0o500)
    return str(target), digest.hexdigest()


def native_suite(root, record, directories=None):
    directories = run_artifacts(root, record) if directories is None else directories
    suites = [directory for directory, role in directories if role == 'native']
    if len(suites) != 1: raise ValueError('one exact-run native suite is required')
    directory = suites[0]
    proof = read_json(directory / 'native-tests.json')
    if any(proof.get(key) != record[key] for key in BINDING):
        raise ValueError('native suite belongs to another invocation')
    for key in OBJECTS:
        path = Path(proof.get(key, ''))
        expected = proof.get(key + '_sha256', '')
        if not re.fullmatch('[0-9a-f]{64}', expected) or path.parent != directory / 'objects' or path.is_symlink() or not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError('native coverage binary changed or is not its run snapshot')
    return directory, proof


def fixture_object(root, artifacts):
    # Browser artifacts are registered before start; Python backend artifacts are
    # registered after readiness, so their explicit inherited invocation is used.
    metadata = Path(artifacts) / '.run.json'
    binding = read_json(metadata) if metadata.exists() else dict(run_id=os.environ.get('POWER_TEST_RUN_ID'), owner=os.environ.get('POWER_TEST_RUN_OWNER'))
    if not binding.get('run_id'):
        # Standalone focused regressions are allowed, but cannot satisfy any run's
        # coverage contract without the exact-run suite and registered receipts.
        path = Path(root) / 'backend-rs/target/debug/power-timeline-core'
        return path, hashlib.sha256(path.read_bytes()).hexdigest(), {}
    record = load_run(root, binding['run_id'])
    if binding.get('owner') != record['owner']: raise ValueError('native fixture invocation mismatch')
    _, proof = native_suite(root, record)
    if proof.get('passed') is not True: raise ValueError('native fixture suite did not pass')
    return Path(proof['fixture_binary']), proof['fixture_binary_sha256'], {key: record[key] for key in BINDING}


def validate_execution(directory, expected, binding, exits=None):
    launches = [read_json(path) for path in sorted(Path(directory).glob('native-launch-*.json'))]
    if exits is None: exits = read_json(Path(directory) / 'native-exits.json')
    if not launches or not exits: raise ValueError('native execution receipts missing')
    by_id = {}
    for launch in launches:
        identity = launch.get('execution_id')
        if not isinstance(identity, str) or not re.fullmatch('[0-9a-f]{32}', identity) or identity in by_id:
            raise ValueError('invalid or duplicate native execution identity')
        wanted = expected.get(launch.get('object_key')) if isinstance(expected, dict) else expected
        if wanted is None or launch.get('version') != 1 or launch.get('binary_sha256') != wanted or launch.get('sealed') is not True or launch.get('readonly_program') != PROGRAM or type(launch.get('pid')) is not int or launch['pid'] <= 0 or any(launch.get(key) != binding[key] for key in BINDING):
            raise ValueError('native execution binary hash or invocation mismatch')
        if isinstance(expected, dict) and launch.get('object_key') == 'binary':
            auxiliary = {target: expected[key] for key, target in
                         [('fixture_binary', '/native/fixture-core'), ('production_binary', '/native/production-core')] if key in expected}
            if launch.get('auxiliary_objects') != auxiliary:
                raise ValueError('native auxiliary execution objects do not match the run')
        by_id[identity] = launch
    seen = set()
    for exit in exits:
        identity = exit.get('execution_id')
        launch = by_id.get(identity)
        wanted = expected.get(exit.get('object_key')) if isinstance(expected, dict) else expected
        if launch is None or identity in seen or wanted is None or exit.get('object_key') != launch.get('object_key') or exit.get('pid') != launch['pid'] or exit.get('binary_sha256') != wanted or exit.get('backend') != 'rust' or exit.get('observed_exit') is not True or exit.get('exit_code') != 0 or exit.get('forced') is not False or any(exit.get(key) != binding[key] for key in BINDING):
            raise ValueError('native backend execution identity or supervised exit missing')
        seen.add(identity)
    if seen != by_id.keys(): raise ValueError('native launch has no supervised exit')
    if isinstance(expected, dict) and {launch['object_key'] for launch in launches} != expected.keys():
        raise ValueError('native object execution is incomplete')
    return launches
