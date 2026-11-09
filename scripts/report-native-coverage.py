#!/usr/bin/env python3
"""Rust coverage: exact-run profiles, default-feature source map, fixture/helper code excluded."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests'))
from fixtures.run_contract import load_run, run_artifacts
from fixtures.coverage_contract import coverage_sources
from fixtures.native_contract import native_suite, OBJECTS
from rust_test_parity import validate_inventory, validate_execution
parser = argparse.ArgumentParser()
parser.add_argument('--run-id', required=True)
parser.add_argument('--measure-only', action='store_true')
args = parser.parse_args()
record = load_run(ROOT, args.run_id)
if record['state'] == 'failed': raise SystemExit('Selected run failed')
coverage_sources(ROOT, record)
artifacts = run_artifacts(ROOT, record)
_, unit = native_suite(ROOT, record, artifacts)
validate_execution(validate_inventory(ROOT), native=unit.get('passed_cases', []))
objects = [Path(unit[key]) for key in OBJECTS]
profiles = []
for directory, role in artifacts:
    if role not in ('native', 'backend', 'browser'): continue
    for path in directory.glob('native-*.profraw'):
        if path.is_symlink() or not path.is_file() or path.stat().st_size <= 16: raise SystemExit('Invalid native coverage profile')
        profiles.append(path)
if not profiles: raise SystemExit('Native coverage profiles missing')
rustc = os.environ.get('POWER_RUSTC') or os.environ.get('RUSTC', 'rustc')
sysroot = Path(subprocess.check_output([rustc, '--print', 'sysroot'], text=True).strip())
tools = Path(os.environ['POWER_LLVM_BIN']) if os.environ.get('POWER_LLVM_BIN') else sysroot / 'lib/rustlib/x86_64-unknown-linux-gnu/bin'
def tool(name):
    value = tools / name
    found = str(value) if value.is_file() else shutil.which(name)
    if not found: raise RuntimeError('Install the matching llvm-tools-preview component or select POWER_LLVM_BIN')
    return found
output = ROOT / 'coverage/native' / args.run_id; output.mkdir(parents=True, exist_ok=True)
profile = output / 'native.profdata'
subprocess.run([tool('llvm-profdata'), 'merge', '-sparse', '--failure-mode=any', *map(str, profiles), '-o', str(profile)], check=True)
def export(objects, format):
    command = [tool('llvm-cov'), 'export', str(objects[0]), '--instr-profile=' + str(profile), '--format=' + format]
    for path in objects[1:]: command += ['--object', str(path)]
    return subprocess.check_output(command, text=True)
def lines(lcov):
    result = {}; name = None
    for line in lcov.splitlines():
        if line.startswith('SF:'):
            path = Path(line[3:]).resolve()
            name = path.relative_to(ROOT).as_posix() if path.is_relative_to(ROOT / 'backend-rs/src') else None
        elif name and line.startswith('DA:'):
            number, count, *_ = line[3:].split(',')
            result.setdefault(name, {})[int(number)] = max(int(count), result.get(name, {}).get(int(number), 0))
    return result
def branches(report):
    result = {}
    for data in report['data']:
        for file in data['files']:
            path = Path(file['filename']).resolve()
            if not path.is_relative_to(ROOT / 'backend-rs/src'): continue
            name = path.relative_to(ROOT).as_posix()
            for branch in file['branches']:
                key = tuple(branch[:4])
                counts = result.setdefault(name, {}).setdefault(key, [0, 0])
                counts[0] = max(counts[0], branch[4]); counts[1] = max(counts[1], branch[5])
    return result
allowed_lines = lines(export([objects[2]], 'lcov'))
allowed_branches = branches(json.loads(export([objects[2]], 'text')))
measured_lines = lines(export(objects, 'lcov'))
measured_branches = branches(json.loads(export(objects, 'text')))
expected = {'backend-rs/src/' + p.name for p in (ROOT / 'backend-rs/src').glob('*.rs') if p.name not in ('lib.rs',) and not p.name.endswith('_tests.rs')}
if not expected.issubset(allowed_lines): raise SystemExit('Missing default-feature production source mapping: ' + str(expected - allowed_lines.keys()))
files = {}; covered_lines = covered_branches = total_lines = total_branches = 0
for name, numbers in allowed_lines.items():
    if name not in expected: continue
    line_hit = sum(measured_lines.get(name, {}).get(n, 0) > 0 for n in numbers)
    branch_hit = sum(count > 0 for key in allowed_branches.get(name, {}) for count in measured_branches.get(name, {}).get(key, [0, 0]))
    branch_total = 2 * len(allowed_branches.get(name, {}))
    files[name] = dict(covered_lines=line_hit, lines=len(numbers), covered_branches=branch_hit, branches=branch_total)
    covered_lines += line_hit; total_lines += len(numbers); covered_branches += branch_hit; total_branches += branch_total
minimum = json.loads((ROOT / 'tests/coverage-thresholds.json').read_text())['rust']
summary = dict(run_id=args.run_id, source_fingerprint=record['source_fingerprint'], profiles=len(profiles), files=files,
               line_percent=100 * covered_lines / total_lines, branch_percent=100 * covered_branches / total_branches, minimum=minimum)
summary['passed'] = summary['line_percent'] >= minimum['lines'] and summary['branch_percent'] >= minimum['branches']
(output / 'summary.json').write_text(json.dumps(summary, indent=2))
print(json.dumps(summary))
if not args.measure_only and not summary['passed']: raise SystemExit('Rust coverage gate failed')
