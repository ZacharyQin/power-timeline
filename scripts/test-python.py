#!/usr/bin/env python3
"""Run owned unit/integration fixtures and retain parent AND child coverage."""
import json
import os
from pathlib import Path
import sys
import unittest
import uuid
import coverage

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
sys.path[:0] = [str(ROOT), str(ROOT / 'tests')]
from fixtures.reporting import artifacts
from fixtures.run_contract import python_run, register_artifact, validate_unit_result

token = os.environ.setdefault('POWER_TEST_RUN_ID', uuid.uuid4().hex)
record = python_run(ROOT, token)
report = artifacts('python')
register_artifact(ROOT, record, report, 'unit')
os.environ.update(COVERAGE_PROCESS_START=str(ROOT / '.coveragerc'), COVERAGE_FILE=str(report / '.coverage.unit'))
sys.dont_write_bytecode = True
collector = coverage.Coverage(config_file=str(ROOT / '.coveragerc'))
collector.start()
try:
    suite = unittest.defaultTestLoader.discover(str(ROOT / 'tests'))
    discovered = suite.countTestCases()
    result = unittest.TextTestRunner(verbosity=2).run(suite)
finally:
    collector.stop()
    collector.save()
summary = {'run_id': token, 'owner': record['owner'], 'discovered': discovered, 'total': result.testsRun,
           'failures': len(result.failures), 'errors': len(result.errors), 'skipped': len(result.skipped),
           'expected_failures': len(result.expectedFailures), 'unexpected_successes': len(result.unexpectedSuccesses), 'passed': result.wasSuccessful()}
try: validate_unit_result(summary)
except ValueError as error: summary.update(passed=False, gate_error=str(error))
(report / 'unittest.json').write_text(json.dumps(summary, indent=2))
print(json.dumps({'run_id': token, 'artifacts': str(report), 'total': result.testsRun, 'passed': summary['passed']}))
raise SystemExit(0 if summary['passed'] else 1)
