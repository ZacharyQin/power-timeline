#!/usr/bin/env python3
"""Merge only the selected run's parent/backend/guard data, then enforce gates."""
import argparse
import json
import os
from pathlib import Path
import re
import sys
import coverage

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
sys.path.insert(0, str(ROOT / 'tests'))
from fixtures.run_contract import load_run, run_artifacts
from rust_test_parity import validate_inventory, validate_execution
from fixtures.coverage_contract import coverage_sources
parser = argparse.ArgumentParser()
parser.add_argument('--run-id', required=True)
args = parser.parse_args()
if not re.fullmatch('[A-Za-z0-9]{1,64}', args.run_id): raise SystemExit('Invalid run ID')
record = load_run(ROOT, args.run_id)
if record['state'] == 'failed': raise SystemExit('Selected run failed')
paths, sources, ignored = coverage_sources(ROOT, record)
unit_reports = [directory / 'unittest.json' for directory, role in run_artifacts(ROOT, record) if role == 'unit']
if len(unit_reports) != 1: raise SystemExit('Exactly one unit parity report is required')
validate_execution(validate_inventory(ROOT), python=json.loads(unit_reports[0].read_text()).get('passed_cases', []))
output = ROOT / 'coverage/python' / args.run_id
output.mkdir(parents=True, exist_ok=True)
collector = coverage.Coverage(config_file=str(ROOT / '.coveragerc'), data_file=str(output / '.coverage'), data_suffix=False)
collector.combine(data_paths=paths, keep=True)
collector.save()
collector.json_report(outfile=str(output / 'coverage.json'))
collector.html_report(directory=str(output / 'html'))
collector.report()
report = json.loads((output / 'coverage.json').read_text())
totals = report['totals']
line = 100 * totals['covered_lines'] / totals['num_statements']
branch = 100 * totals['covered_branches'] / totals['num_branches']
main = next(value['summary'] for name, value in report['files'].items() if Path(name).name == 'main.py')
main_line = 100 * main['covered_lines'] / main['num_statements']
native = (ROOT / 'backend-rs/Cargo.toml').is_file()
if native:
    # The Python implementation is retained as a test oracle, not shipped code.
    totals = main
    line = main_line
    branch = 100 * main['covered_branches'] / main['num_branches']
expected = {'main.py'} if native else {'main.py'} | {'py_modules/' + file.name for file in (ROOT / 'py_modules').glob('*.py') if file.name != '__init__.py'}
measured = {Path(name).resolve().relative_to(ROOT).as_posix() for name in report['files']}
if not expected.issubset(measured): raise SystemExit('Missing production coverage: ' + str(expected - measured))
minimum = json.loads((ROOT / 'tests/coverage-thresholds.json').read_text())['python']
summary = {'scope': 'thin Python host' if native else 'Python backend', 'run_id': args.run_id, 'mode': record['mode'], 'raw_files': len(paths), 'sources': sources, 'ignored_empty': ignored, 'line_percent': line, 'branch_percent': branch, 'main_line_percent': main_line, 'minimum': minimum}
(output / 'summary.json').write_text(json.dumps(summary, indent=2))
print(json.dumps(summary))
if line < minimum['lines'] or branch < minimum['branches'] or main_line < minimum['main_lines']: raise SystemExit('Python coverage gate failed')
