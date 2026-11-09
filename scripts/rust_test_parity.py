"""Versioned legacy-to-native behavioral mapping; static inventory plus actual-run proof."""
import ast
from collections import Counter
import hashlib
import json
from pathlib import Path
import re

REFERENCE_FILES = (
    'test_recorder.py', 'test_sources.py', 'test_retention.py', 'test_storage_migration.py',
    'test_data_storage.py', 'test_fan_control.py', 'test_fan_system.py',
    'test_fan_worker_lifecycle.py', 'test_power_info.py', 'test_power_flow.py',
    'test_telemetry.py', 'test_battery_health.py', 'test_game_icons.py', 'test_sailing.py',
)

def python_cases(path):
    tree = ast.parse(path.read_text())
    return {path.name.removesuffix('.py') + '.' + cls.name + '.' + method.name
            for cls in tree.body if isinstance(cls, ast.ClassDef)
            for method in cls.body if isinstance(method, (ast.FunctionDef, ast.AsyncFunctionDef))
            and method.name.startswith('test_')}

def native_cases(root):
    cases = set()
    for path in (Path(root) / 'backend-rs/src').glob('*.rs'):
        module = path.stem + ('::' if path.stem.endswith('_tests') else '::tests::')
        for name in re.findall(r'#\[test\]\s*fn\s+([A-Za-z0-9_]+)\s*\(', path.read_text()):
            cases.add(module + name)
    return cases

def validate_inventory(root, manifest=None):
    root = Path(root)
    manifest = json.loads((root / 'tests/rust-parity.json').read_text()) if manifest is None else manifest
    if manifest.get('version') != 1: raise ValueError('Unsupported Rust parity manifest')
    cases = manifest.get('cases', [])
    expected = set().union(*(python_cases(root / 'tests' / name) for name in REFERENCE_FILES))
    counts = Counter(case.get('legacy') for case in cases)
    if set(counts) != expected or any(count != 1 for count in counts.values()):
        raise ValueError('Every legacy business case requires exactly one parity entry')
    required_files = set(REFERENCE_FILES)
    if set(manifest.get('legacy_files', {})) != required_files:
        raise ValueError('Legacy source inventory mismatch')
    for name, expected_hash in manifest['legacy_files'].items():
        if hashlib.sha256((root / 'tests' / name).read_bytes()).hexdigest() != expected_hash:
            raise ValueError('Legacy cases changed; review the Rust parity assertions: ' + name)
    native = native_cases(root)
    python = set().union(*(python_cases(p) for p in (root / 'tests').glob('test_*.py') if p.name not in REFERENCE_FILES))
    for case in cases:
        targets, host = case.get('native', []), case.get('python', [])
        if (case.get('kind') not in ('native', 'native-rpc', 'replacement') or not case.get('contract')
                or not targets and not host or len(set(targets)) != len(targets) or len(set(host)) != len(host)):
            raise ValueError('Incomplete parity contract: ' + case['legacy'])
        if not set(targets) <= native or not set(host) <= python:
            raise ValueError('Missing native/host regression target: ' + case['legacy'])
        if case['kind'] == 'native' and not targets:
            raise ValueError('Native parity cannot be supplied by a reference/host test')
        if case['kind'] == 'native-rpc' and not host:
            raise ValueError('Native RPC parity needs an actual integration case')
        if case['kind'] == 'replacement' and not case.get('reason'):
            raise ValueError('Replaced implementation contract needs an explanation')
    return manifest

def validate_execution(manifest, *, native=None, python=None):
    """Pass exact successful case IDs, not self-reported totals or coverage."""
    targets = set()
    if native is not None:
        targets = {target for case in manifest['cases'] for target in case['native']}
        actual = set(native)
    elif python is not None:
        targets = {target for case in manifest['cases'] for target in case['python']}
        actual = set(python)
    else:
        raise ValueError('Missing actual parity execution results')
    if targets - actual:
        raise ValueError('Mapped parity cases did not pass this run: ' + ', '.join(sorted(targets - actual)))
    return len(targets)

def summary(manifest):
    counts = Counter(case['kind'] for case in manifest['cases'])
    return dict(legacy_cases=len(manifest['cases']), kinds=dict(counts),
                native_targets=len({t for c in manifest['cases'] for t in c['native']}),
                python_targets=len({t for c in manifest['cases'] for t in c['python']}))

if __name__ == '__main__':
    print(json.dumps(summary(validate_inventory(Path(__file__).resolve().parents[1])), sort_keys=True))
