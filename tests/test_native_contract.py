"""Execution identity regressions use owned ELF copies and real OS namespaces."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
import uuid
from fixtures.native_contract import snapshot_object, native_suite, validate_execution, PROGRAM
from fixtures.native_exec import sealed_elf, SEALS
from fixtures.native_isolation import NativeIsolation, MARKER, MARKER_CONTENT
from fixtures.run_contract import reserve_run, register_artifact
from fixtures.reporting import report_directory

REPO = Path(__file__).resolve().parents[1]


class NativeExecutionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='power-native-binding-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / MARKER).write_text(MARKER_CONTENT)
        self.source = self.root / 'candidate'
        # Real native ELF; two variants remain fully executable and compatible.
        self.original = Path('/usr/bin/python3').resolve().read_bytes()
        self.source.write_bytes(self.original); self.source.chmod(0o500)
        self.expected = hashlib.sha256(self.original).hexdigest()

    def test_sealed_bytes_cannot_change_when_candidate_path_is_replaced(self):
        fd = sealed_elf(self.source, self.expected)
        try:
            self.assertEqual(fcntl.fcntl(fd, fcntl.F_GET_SEALS), SEALS)
            replacement = self.root / 'replacement'
            replacement.write_bytes(self.original + b'owned-compatible-candidate')
            replacement.replace(self.source)
            with self.assertRaises(OSError): os.write(fd, b'X')
            with self.assertRaises(OSError): os.ftruncate(fd, 0)
            self.assertEqual(hashlib.sha256(os.read(fd, len(self.original) + 1024)).hexdigest(), self.expected)
        finally: os.close(fd)

    def test_compatible_elf_replacement_is_rejected_before_execution_receipt(self):
        altered = self.original + b'owned-compatible-candidate'
        self.source.chmod(0o700); self.source.write_bytes(altered); self.source.chmod(0o500)
        boundary = NativeIsolation(self.root, REPO, artifacts=self.root)
        receipt = self.root / 'native-launch-owned.json'
        args, env = boundary.command(self.source, ['--version'], expected_sha256=self.expected, receipt=receipt)
        result = subprocess.run(args, env=env, close_fds=True, capture_output=True, text=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('binary hash mismatch', result.stderr)
        self.assertFalse(receipt.exists())
        # It really is a compatible executable; only its SHA differs.
        args, env = boundary.command(self.source, ['--version'])
        result = subprocess.run(args, env=env, close_fds=True, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('Python', result.stdout)

    def test_running_namespace_executes_sealed_object_after_host_path_replacement(self):
        boundary = NativeIsolation(self.root, REPO, artifacts=self.root)
        receipt = self.root / 'native-launch-owned.json'
        probe = "import hashlib,os,pathlib,subprocess,sys; p=os.readlink('/proc/self/exe'); assert pathlib.Path(p).is_file(); subprocess.run([p,'--version'],check=True,stdout=subprocess.PIPE,timeout=5); h=lambda:hashlib.sha256(open('/proc/self/exe','rb').read()).hexdigest(); print(h(),flush=True); sys.stdin.readline(); print(h(),flush=True)"
        args, env = boundary.command(self.source, ['-c', probe], expected_sha256=self.expected, receipt=receipt)
        child = subprocess.Popen(args, env=env, close_fds=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            # Bounded readiness uses select; no sleep/poll or unrelated process.
            import select
            self.assertTrue(select.select([child.stdout], [], [], 10)[0], 'native readiness timeout')
            first = child.stdout.readline().strip()
            replacement = self.root / 'replacement'
            replacement.write_bytes(self.original + b'owned-compatible-candidate')
            replacement.replace(self.source)
            output, errors = child.communicate('continue\n', timeout=10)
            self.assertEqual(child.returncode, 0, errors)
            self.assertEqual(first, self.expected)
            self.assertEqual(output.strip(), self.expected)
            proof = json.loads(receipt.read_text())
            self.assertEqual(proof['pid'], child.pid)
            self.assertEqual(proof['binary_sha256'], self.expected)
            self.assertTrue(proof['sealed'])
            self.assertNotEqual(hashlib.sha256(self.source.read_bytes()).hexdigest(), proof['binary_sha256'])
        finally:
            if child.poll() is None: child.kill(); child.wait(timeout=5)
            for stream in (child.stdin, child.stdout, child.stderr): stream.close()

    def test_snapshot_is_independent_of_build_path_and_rejects_changed_snapshot(self):
        repo = self.root / 'repo'; repo.mkdir()
        record = reserve_run(repo, 'identity', 'unit')
        report = report_directory(repo) / 'native-identity-owned'; report.mkdir()
        (report / MARKER).write_text(MARKER_CONTENT); register_artifact(repo, record, report, 'native')
        objects = report / 'objects'; objects.mkdir()
        proof = {key: record[key] for key in ('run_id', 'owner', 'source_fingerprint')}
        for key in ('binary', 'fixture_binary', 'production_binary'):
            proof[key], proof[key + '_sha256'] = snapshot_object(self.source, objects, key)
        (report / 'native-tests.json').write_text(json.dumps(proof))
        self.source.chmod(0o700); self.source.write_bytes(self.original + b'new-build')
        self.assertEqual(native_suite(repo, record)[1]['fixture_binary_sha256'], self.expected)
        changed = Path(proof['fixture_binary']); changed.chmod(0o700); changed.write_bytes(self.original + b'wrong-snapshot')
        with self.assertRaisesRegex(ValueError, 'binary changed'): native_suite(repo, record)


class NativeReceiptTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='power-native-receipt-')
        self.addCleanup(self.temp.cleanup); self.root = Path(self.temp.name)
        self.binding = dict(run_id='owned', owner='a' * 32, source_fingerprint='b' * 64)
        self.expected = 'c' * 64
        self.identity = uuid.uuid4().hex
        self.launch = dict(self.binding, version=1, execution_id=self.identity, pid=314,
                           binary_sha256=self.expected, sealed=True, readonly_program=PROGRAM)
        self.exit = dict(self.binding, backend='rust', execution_id=self.identity, pid=314,
                         binary_sha256=self.expected, observed_exit=True, exit_code=0, forced=False)
        self.file = self.root / f'native-launch-{self.identity}.json'
        self.file.write_text(json.dumps(self.launch))

    def test_gate_accepts_matching_start_exit_and_exact_run_object(self):
        self.assertEqual(len(validate_execution(self.root, self.expected, self.binding, [self.exit])), 1)

    def test_gate_rejects_compatible_different_elf_even_when_start_and_exit_agree(self):
        other = dict(self.launch, binary_sha256='d' * 64)
        self.file.write_text(json.dumps(other))
        with self.assertRaisesRegex(ValueError, 'binary hash'):
            validate_execution(self.root, self.expected, self.binding, [dict(self.exit, binary_sha256='d' * 64)])

    def test_missing_hash_launch_seal_exit_and_mismatched_invocation_cannot_pass(self):
        for field, value in [('binary_sha256', None), ('sealed', False), ('owner', 'd' * 32), ('source_fingerprint', 'd' * 64)]:
            self.file.write_text(json.dumps(dict(self.launch, **{field: value})))
            with self.subTest(launch_field=field), self.assertRaises(ValueError):
                validate_execution(self.root, self.expected, self.binding, [self.exit])
        self.file.write_text(json.dumps(self.launch))
        for field, value in [('binary_sha256', None), ('pid', 315), ('execution_id', 'e' * 32), ('forced', True), ('exit_code', 9), ('owner', 'd' * 32)]:
            with self.subTest(exit_field=field), self.assertRaises(ValueError):
                validate_execution(self.root, self.expected, self.binding, [dict(self.exit, **{field: value})])
        for exits in ([], [self.exit, self.exit]):
            with self.assertRaises(ValueError): validate_execution(self.root, self.expected, self.binding, exits)
        self.file.unlink()
        with self.assertRaises(ValueError): validate_execution(self.root, self.expected, self.binding, [self.exit])

    def test_every_launch_needs_its_own_exit_and_all_unit_object_roles(self):
        second = dict(self.launch, execution_id='f' * 32)
        (self.root / ('native-launch-' + 'f' * 32 + '.json')).write_text(json.dumps(second))
        with self.assertRaisesRegex(ValueError, 'no supervised exit'):
            validate_execution(self.root, self.expected, self.binding, [self.exit])
        self.file.write_text(json.dumps(dict(self.launch, object_key='binary', auxiliary_objects={'/native/fixture-core': 'd' * 64})))
        (self.root / ('native-launch-' + 'f' * 32 + '.json')).unlink()
        with self.assertRaisesRegex(ValueError, 'incomplete'):
            validate_execution(self.root, {'binary': self.expected, 'fixture_binary': 'd' * 64}, self.binding, [dict(self.exit, object_key='binary')])

    def test_native_unit_children_require_both_exact_sealed_auxiliary_objects(self):
        expected = {'binary': self.expected, 'fixture_binary': 'd' * 64, 'production_binary': 'e' * 64}
        for auxiliary in ({}, {'/native/fixture-core': 'd' * 64}, {'/native/fixture-core': 'f' * 64, '/native/production-core': 'e' * 64}):
            self.file.write_text(json.dumps(dict(self.launch, object_key='binary', auxiliary_objects=auxiliary)))
            with self.subTest(auxiliary=auxiliary), self.assertRaisesRegex(ValueError, 'auxiliary'):
                validate_execution(self.root, expected, self.binding, [dict(self.exit, object_key='binary')])


if __name__ == '__main__': unittest.main()
