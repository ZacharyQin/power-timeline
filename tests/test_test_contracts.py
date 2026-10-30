"""Gate regressions use tiny owned sources/data; they never impersonate suite evidence."""
import json
from pathlib import Path
import tempfile
import unittest
import uuid
import coverage
from fixtures.isolation import FIXTURE_MARKER, MARKER_CONTENT
from fixtures.run_contract import reserve_run, load_run, register_artifact, run_artifacts, validate_unit_result
from fixtures.coverage_contract import coverage_sources
from fixtures.reporting import report_directory


class TestContracts(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='power-gate-tests-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / 'py_modules').mkdir()
        (self.root / 'main.py').write_text('VALUE = 1\n')
        (self.root / 'py_modules/recorder.py').write_text('VALUE = 1\n')
        (self.root / 'py_modules/sailing.py').write_text('def run_guard():\n    return 1\n')

    def summary(self):
        return dict(passed=True, total=1, discovered=1, skipped=0, failures=0, errors=0, expected_failures=0, unexpected_successes=0)

    def corpus(self):
        record = reserve_run(self.root, 'gatecase', 'unit')
        directories = {}
        for role, prefix in (('unit', 'python'), ('backend', 'backend')):
            directory = report_directory(self.root) / f"{prefix}-gatecase-{uuid.uuid4().hex}"
            directory.mkdir(); (directory / FIXTURE_MARKER).write_text(MARKER_CONTENT)
            register_artifact(self.root, record, directory, role); directories[role] = directory
        unit = dict(self.summary(), run_id=record['run_id'], owner=record['owner'])
        (directories['unit'] / 'unittest.json').write_text(json.dumps(unit))
        files = {
            'unit': (directories['unit'] / '.coverage.unit.probe', self.root / 'py_modules/recorder.py', [1]),
            'backend': (directories['backend'] / '.coverage.backend.probe', self.root / 'main.py', [1]),
            'guard': (directories['backend'] / '.coverage.guard.probe', self.root / 'py_modules/sailing.py', [2]),
        }
        for file, source, lines in files.values(): self.raw(file, source, lines)
        return record, directories, files

    def raw(self, file, source, lines):
        data = coverage.CoverageData(basename=str(file)); data.add_lines({str(source): lines}); data.write()

    def test_unit_gate_refuses_empty_skipped_expected_failure_and_partial_runs(self):
        self.assertIsNotNone(validate_unit_result(self.summary()))
        for change in (dict(total=0, discovered=0), dict(skipped=1), dict(expected_failures=1), dict(errors=1), dict(discovered=2), dict(total=True), dict(passed=False)):
            with self.subTest(change=change), self.assertRaises(ValueError): validate_unit_result(dict(self.summary(), **change))

    def test_run_id_reuse_cannot_overwrite_prior_manifest(self):
        reserve_run(self.root, 'single', 'unit')
        file = report_directory(self.root) / 'run-single.json'; before = file.read_bytes()
        with self.assertRaises(ValueError): reserve_run(self.root, 'single', 'unit')
        self.assertEqual(file.read_bytes(), before)

    def test_orphaned_old_token_directory_also_prevents_reuse(self):
        (report_directory(self.root) / 'backend-orphan-old').mkdir()
        with self.assertRaises(ValueError): reserve_run(self.root, 'orphan', 'unit')

    def test_changed_sources_invalidate_the_invocation(self):
        reserve_run(self.root, 'changed', 'unit')
        (self.root / 'main.py').write_text('VALUE = 2\n')
        with self.assertRaises(ValueError): load_run(self.root, 'changed')

    def test_nonempty_current_unit_backend_and_guard_are_all_required(self):
        record, _, files = self.corpus()
        selected, counts, _ = coverage_sources(self.root, record)
        self.assertEqual(len(selected), 3); self.assertEqual(counts, dict(unit=1, backend=1, guard=1))
        for kind, (file, source, lines) in files.items():
            file.unlink()
            with self.subTest(kind=kind), self.assertRaises(ValueError): coverage_sources(self.root, record)
            self.raw(file, source, lines)

    def test_empty_guard_data_cannot_substitute_for_guard_execution(self):
        record, _, files = self.corpus()
        file, source, _ = files['guard']; file.unlink(); self.raw(file, source, [])
        with self.assertRaises(ValueError): coverage_sources(self.root, record)

    def test_other_invocation_data_is_rejected_even_with_same_run_id(self):
        record, directories, _ = self.corpus()
        proof = directories['backend'] / '.run.json'; body = json.loads(proof.read_text()); body['owner'] = 'a' * 32; proof.write_text(json.dumps(body))
        with self.assertRaises(ValueError): run_artifacts(self.root, record)

    def test_passing_coverage_cannot_mask_a_skipped_unit_suite(self):
        record, directories, _ = self.corpus()
        file = directories['unit'] / 'unittest.json'; body = json.loads(file.read_text()); body['skipped'] = 1; file.write_text(json.dumps(body))
        with self.assertRaises(ValueError): coverage_sources(self.root, record)


if __name__ == '__main__': unittest.main()
