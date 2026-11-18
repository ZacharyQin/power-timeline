"""Bootstrap rejection must be read-only, and every owned child must be reaped."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from fixtures.isolation import FIXTURE_MARKER, MARKER_CONTENT
from fixtures import reporting
from helpers import fixture_process as client

ROOT = Path(__file__).resolve().parents[1]


class ArtifactBootstrapTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='power-bootstrap-tests-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def reject_server(self, destination, extra_env=None):
        env = {'PATH': '/usr/bin:/bin', 'HOME': str(self.root), 'PYTHONNOUSERSITE': '1', 'PYTHONDONTWRITEBYTECODE': '1', **(extra_env or {})}
        result = subprocess.run([sys.executable, '-B', str(ROOT / 'tests/fixtures/server.py'), '--artifacts', str(destination)],
                                cwd=ROOT, env=env, capture_output=True, text=True, timeout=8)
        self.assertNotEqual(result.returncode, 0)
        return result

    def test_external_directory_marker_is_not_overwritten_on_rejection(self):
        target = self.root / 'foreign'; target.mkdir()
        (target / FIXTURE_MARKER).write_text('ORIGINAL\n')
        (target / 'sentinel').write_text('owned by negative probe')
        before = {file.name: file.read_bytes() for file in target.iterdir()}
        self.reject_server(target)
        self.assertEqual({file.name: file.read_bytes() for file in target.iterdir()}, before)

    def test_missing_artifact_directory_is_not_created(self):
        target = self.root / 'not-created'
        self.reject_server(target)
        self.assertFalse(target.exists())

    def test_symlink_to_marked_report_is_rejected_without_writes(self):
        target = reporting.artifacts('bootstrap')
        (target / 'sentinel').write_text('unchanged')
        before = {file.name: file.read_bytes() for file in target.iterdir()}
        link = self.root / 'alias'; link.symlink_to(target, target_is_directory=True)
        self.reject_server(link)
        self.assertEqual({file.name: file.read_bytes() for file in target.iterdir()}, before)

    def test_coverage_output_is_validated_before_startup_hook(self):
        target = reporting.artifacts('bootstrap')
        outside = self.root / 'not-coverage'; outside.write_text('ORIGINAL\n')
        self.reject_server(target, {'COVERAGE_PROCESS_START': str(ROOT / '.coveragerc'), 'COVERAGE_FILE': str(outside)})
        self.assertEqual(outside.read_text(), 'ORIGINAL\n')
        self.assertEqual({file.name for file in target.iterdir()}, {FIXTURE_MARKER})

    def test_report_factory_rejects_symlink_before_creating_a_marker(self):
        repo = self.root / 'project'; repo.mkdir()
        outside = self.root / 'outside'; outside.mkdir()
        (repo / 'test-results').symlink_to(outside, target_is_directory=True)
        with patch.object(reporting, 'REPO', repo):
            with self.assertRaises(ValueError): reporting.artifacts('bootstrap')
        self.assertEqual(list(outside.iterdir()), [])


class ProcessBootstrapTests(unittest.TestCase):
    def invoke_bad_child(self, program, exception, *, start_timeout=client.START_TIMEOUT):
        processes, logs = [], []
        original = subprocess.Popen
        def launch(*args, **kwargs):
            process = original([sys.executable, '-B', '-c', program], **kwargs)
            processes.append(process); logs.append(kwargs['stderr'])
            return process
        with patch.object(client.subprocess, 'Popen', side_effect=launch), patch.object(client, 'START_TIMEOUT', start_timeout), patch.object(client, 'TERMINATE_TIMEOUT', .1):
            with self.assertRaises(exception): client.FixtureProcess()
        self.assertEqual(len(processes), 1)
        self.assertIsNotNone(processes[0].poll(), 'constructor left child running')
        self.assertTrue(processes[0].stdout.closed)
        self.assertTrue(logs[0].closed)
        return processes[0]

    def test_malformed_ready_json_reaps_the_child(self):
        self.invoke_bad_child("import threading; print('not-json',flush=True); threading.Event().wait(20)", json.JSONDecodeError)

    def test_nonloopback_ready_cannot_contact_a_service_and_reaps_child(self):
        self.invoke_bad_child("import threading; print('{\"url\":\"http://127.0.0.1:1234@example.invalid\"}',flush=True); threading.Event().wait(20)", RuntimeError)

    def test_partial_ready_line_has_a_bounded_timeout(self):
        self.invoke_bad_child("import sys,threading; sys.stdout.write('{\"url\":');sys.stdout.flush();threading.Event().wait(20)", RuntimeError, start_timeout=.2)

    def test_sigterm_ignoring_startup_failure_escalates_to_kill(self):
        process = self.invoke_bad_child("import signal,threading;signal.signal(signal.SIGTERM,signal.SIG_IGN);print('bad-json',flush=True);threading.Event().wait(20)", json.JSONDecodeError)
        self.assertEqual(process.returncode, -signal.SIGKILL)

    def test_ready_url_requires_exact_loopback_origin_and_valid_port(self):
        self.assertTrue(client.valid_fixture_url('http://127.0.0.1:12345'))
        for value in ('http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:1234@external.invalid', 'http://localhost:1234', 'http://127.0.0.1:1234/path', None):
            self.assertFalse(client.valid_fixture_url(value), value)


if __name__ == '__main__': unittest.main()
