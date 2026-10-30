"""Require actual unit, Plugin and recovery-guard execution from this invocation."""
import ast
import json
from pathlib import Path
import coverage
from fixtures.run_contract import run_artifacts, validate_unit_result
from fixtures.lifecycle_contract import require_fixture_exit
from fixtures.native_contract import native_suite, validate_execution, OBJECTS


def coverage_sources(root, record):
    root = Path(root).resolve()
    selected, ignored = [], []
    counts = {'unit': 0, 'backend': 0, 'guard': 0}
    native_backend = (root / 'backend-rs/Cargo.toml').is_file()
    if native_backend: counts['native'] = 0
    directories = run_artifacts(root, record)
    native_proof = native_suite(root, record, directories)[1] if native_backend else None
    units = [directory for directory, role in directories if role == 'unit']
    if record['mode'] != 'browser':
        if len(units) != 1: raise ValueError('exactly one unit suite is required')
        unit_file = units[0] / 'unittest.json'
        if unit_file.is_symlink(): raise ValueError('unit summary must not be a symlink')
        summary = validate_unit_result(json.loads(unit_file.read_text()))
        if summary.get('owner') != record['owner'] or summary.get('run_id') != record['run_id']: raise ValueError('unit suite belongs to another invocation')
    guard_node = next(node for node in ast.parse((root / 'py_modules/sailing.py').read_text()).body if isinstance(node, ast.FunctionDef) and node.name == 'run_guard')
    for directory, role in directories:
        if role == 'native' and native_backend:
            proof = native_proof
            validate_execution(directory, {key: proof[key + '_sha256'] for key in OBJECTS}, record, proof.get('executions'))
            profiles = list(directory.glob('native-*.profraw'))
            if proof.get('passed') is not True or proof.get('total', 0) <= 0 or proof.get('exit_code') != 0 or proof.get('root_removed') is not True or not profiles or any(p.is_symlink() or p.stat().st_size <= 16 for p in profiles):
                raise ValueError('missing real native unit/guard execution')
            counts['native'] += len(profiles)
            continue
        if role not in ('unit', 'backend', 'browser'): raise ValueError('unknown coverage artifact role')
        if native_backend and role in ('backend', 'browser'):
            validate_execution(directory, native_proof['fixture_binary_sha256'], record)
            profiles = list(directory.glob('native-*.profraw'))
            if not profiles or any(p.is_symlink() or p.stat().st_size <= 16 for p in profiles):
                raise ValueError('native backend execution or supervised exit missing')
            counts['native'] += len(profiles)
        if role == 'browser': require_fixture_exit(record, directory)
        own_valid = 0
        for file in directory.iterdir():
            kind = next((name for name in counts if file.name.startswith('.coverage.' + name + '.')), None)
            if kind is None: continue
            if file.is_symlink() or not file.is_file(): raise ValueError('invalid raw coverage file')
            if kind == 'unit' and role != 'unit' or kind == 'backend' and role not in ('backend', 'browser'): raise ValueError('coverage origin does not match artifact role')
            data = coverage.CoverageData(basename=str(file)); data.read()
            lines = {Path(name).resolve(): set(data.lines(name) or ()) for name in data.measured_files()}
            if kind == 'unit': valid = bool(lines.get(root / 'py_modules/recorder.py'))
            elif kind == 'backend': valid = bool(lines.get(root / 'main.py'))
            else: valid = any(guard_node.lineno < line <= guard_node.end_lineno for line in lines.get(root / 'py_modules/sailing.py', ()))
            if not valid:
                ignored.append(str(file)); continue
            selected.append(str(file)); counts[kind] += 1
            if kind == ('unit' if role == 'unit' else 'backend'): own_valid += 1
        if not own_valid: raise ValueError('artifact lacks nonempty ' + ('unit' if role == 'unit' else 'backend') + ' coverage: ' + str(directory))
    required = {'backend', 'native' if native_backend else 'guard'} | ({'unit'} if record['mode'] != 'browser' else set())
    if any(counts[kind] == 0 for kind in required): raise ValueError('missing nonempty coverage sources: ' + str(sorted(kind for kind in required if counts[kind] == 0)))
    return selected, counts, ignored
