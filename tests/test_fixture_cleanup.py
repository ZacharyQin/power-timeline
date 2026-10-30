"""Malformed shutdown replies still require reaping and a failing result."""
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
from helpers import fixture_process as client


class FixtureCleanupTests(unittest.TestCase):
    def fixture(self, program):
        folder = tempfile.TemporaryDirectory(prefix='power-cleanup-tests-')
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        log = (root / 'server.log').open('w+')
        process = subprocess.Popen([sys.executable, '-B', '-c', program], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, text=True)
        def safety():
            if process.poll() is None: process.kill(); process.wait(timeout=2)
            for stream in (process.stdout, process.stdin, log): stream.close()
        self.addCleanup(safety)
        self.assertEqual(client.read_ready_line(process), 'ready')
        fixture = object.__new__(client.FixtureProcess)
        fixture.process, fixture.log, fixture.artifacts = process, log, root
        fixture.url = 'http://127.0.0.1:1'
        return fixture, process

    def assert_reaped(self, fixture, process):
        self.assertIsNotNone(process.poll())
        self.assertIsNone(fixture.process)
        self.assertTrue(process.stdout.closed)
        self.assertTrue(process.stdin.closed)
        self.assertTrue(fixture.log.closed)
        self.assertIsNotNone(fixture.close_outcome['shutdown_error'])

    def test_bad_shutdown_json_reaps_a_still_running_child_and_fails(self):
        fixture, process = self.fixture("import threading;print('ready',flush=True);threading.Event().wait(20)")
        fixture.opener = types.SimpleNamespace(open=lambda *a, **k: io.BytesIO(b'not-json'))
        with patch.object(client, 'SHUTDOWN_TIMEOUT', .05), patch.object(client, 'TERMINATE_TIMEOUT', .1):
            with self.assertRaises(RuntimeError) as failure: fixture.close()
        self.assertIsInstance(failure.exception.__cause__, json.JSONDecodeError)
        self.assert_reaped(fixture, process)
        self.assertTrue(fixture.close_outcome['forced'])

    def test_bad_shutdown_json_is_not_success_even_if_child_exits_zero(self):
        fixture, process = self.fixture("print('ready',flush=True);input()")
        def respond(*args, **kwargs):
            process.stdin.write('stop\n'); process.stdin.flush()
            return io.BytesIO(b'not-json')
        fixture.opener = types.SimpleNamespace(open=respond)
        with self.assertRaises(RuntimeError): fixture.close()
        self.assert_reaped(fixture, process)
        self.assertEqual(process.returncode, 0)
        self.assertFalse(fixture.close_outcome['forced'])

    def test_other_ordinary_response_errors_also_reap_and_fail(self):
        fixture, process = self.fixture("import threading;print('ready',flush=True);threading.Event().wait(20)")
        with patch.object(fixture, 'request', side_effect=ValueError('response decoding failed')), patch.object(client, 'SHUTDOWN_TIMEOUT', .05), patch.object(client, 'TERMINATE_TIMEOUT', .1):
            with self.assertRaises(RuntimeError): fixture.close()
        self.assert_reaped(fixture, process)


if __name__ == '__main__': unittest.main()
