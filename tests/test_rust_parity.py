"""Parity manifest refuses missing, duplicate, stale and reference-only evidence."""
import copy
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('rust_parity_contract', ROOT / 'scripts/rust_test_parity.py')
parity = importlib.util.module_from_spec(spec)
spec.loader.exec_module(parity)

class RustParityTests(unittest.TestCase):
    def setUp(self): self.manifest = parity.validate_inventory(ROOT)

    def test_every_legacy_case_has_an_explicit_current_native_or_replacement_contract(self):
        info = parity.summary(self.manifest)
        self.assertEqual(info['legacy_cases'], sum(len(parity.python_cases(ROOT / 'tests' / name)) for name in parity.REFERENCE_FILES))
        self.assertGreater(info['native_targets'], 0)
        parity.validate_execution(self.manifest, native=parity.native_cases(ROOT))

    def test_missing_duplicate_and_new_legacy_cases_cannot_hide_behind_total(self):
        for mode in ('missing', 'duplicate'):
            bad = copy.deepcopy(self.manifest)
            if mode == 'missing': bad['cases'].pop()
            else: bad['cases'].append(copy.deepcopy(bad['cases'][0]))
            with self.subTest(mode=mode), self.assertRaisesRegex(ValueError, 'exactly one'):
                parity.validate_inventory(ROOT, bad)

    def test_removed_native_target_or_reference_test_cannot_substitute(self):
        for targets in (['missing_native::case'], ['test_recorder.RecorderTests.test_exclusive_owner_releases_lock']):
            bad = copy.deepcopy(self.manifest); bad['cases'][0]['native'] = targets
            with self.subTest(target=targets), self.assertRaisesRegex(ValueError, 'Missing native'):
                parity.validate_inventory(ROOT, bad)

    def test_reference_source_changes_require_assertion_review(self):
        bad = copy.deepcopy(self.manifest)
        bad['legacy_files']['test_recorder.py'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'Legacy cases changed'): parity.validate_inventory(ROOT, bad)

    def test_coverage_and_passing_totals_cannot_replace_exact_native_execution(self):
        actual = parity.native_cases(ROOT)
        required = {t for c in self.manifest['cases'] for t in c['native']}
        actual.remove(next(iter(required)))
        with self.assertRaisesRegex(ValueError, 'did not pass'): parity.validate_execution(self.manifest, native=actual)
        with self.assertRaisesRegex(ValueError, 'did not pass'): parity.validate_execution(self.manifest, native=[])

    def test_actual_native_rpc_and_host_case_ids_are_required(self):
        ids = {t for c in self.manifest['cases'] for t in c['python']}
        self.assertGreater(len(ids), 0)
        parity.validate_execution(self.manifest, python=ids)
        ids.pop()
        with self.assertRaisesRegex(ValueError, 'did not pass'): parity.validate_execution(self.manifest, python=ids)

    def test_unexplained_replacement_or_empty_native_mapping_is_rejected(self):
        for mode in ('replacement', 'native'):
            bad = copy.deepcopy(self.manifest); case = bad['cases'][0]; case['kind'] = mode
            if mode == 'native': case['native'] = []; case['python'] = []
            else: case.pop('reason', None)
            with self.subTest(kind=mode), self.assertRaises(ValueError): parity.validate_inventory(ROOT, bad)

if __name__ == '__main__': unittest.main()
