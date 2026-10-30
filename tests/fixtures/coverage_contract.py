"""Require actual unit, Plugin and recovery-guard execution from this invocation."""
import ast
import json
from pathlib import Path
import coverage
from fixtures.run_contract import run_artifacts, validate_unit_result
from fixtures.lifecycle_contract import require_fixture_exit


def coverage_sources(root, record):
    root = Path(root).resolve()
    selected, ignored = [], []
    counts = {'unit': 0, 'backend': 0, 'guard': 0}
    directories = run_artifacts(root, record)
    units = [directory for directory, role in directories if role == 'unit']
    if record['mode'] != 'browser':
        if len(units) != 1: raise ValueError('exactly one unit suite is required')
        unit_file = units[0] / 'unittest.json'
        if unit_file.is_symlink(): raise ValueError('unit summary must not be a symlink')
        summary = validate_unit_result(json.loads(unit_file.read_text()))
        if summary.get('owner') != record['owner'] or summary.get('run_id') != record['run_id']: raise ValueError('unit suite belongs to another invocation')
    guard_node = next(node for node in ast.parse((root / 'py_modules/sailing.py').read_text()).body if isinstance(node, ast.FunctionDef) and node.name == 'run_guard')
    for directory, role in directories:
        if role not in ('unit', 'backend', 'browser'): raise ValueError('unknown coverage artifact role')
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
    required = {'backend', 'guard'} | ({'unit'} if record['mode'] != 'browser' else set())
    if any(counts[kind] == 0 for kind in required): raise ValueError('missing nonempty coverage sources: ' + str(sorted(kind for kind in required if counts[kind] == 0)))
    return selected, counts, ignored
