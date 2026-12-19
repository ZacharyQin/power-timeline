"""Owned fixture subprocess client; never points at a configured Deck or service."""
import json
import os
from pathlib import Path
import re
import select
import subprocess
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit
from fixtures.reporting import artifacts
from fixtures.run_contract import register_current_artifact

ROOT = Path(__file__).resolve().parents[2]
START_TIMEOUT, SHUTDOWN_TIMEOUT, TERMINATE_TIMEOUT = 20, 30, 10


def valid_fixture_url(value):
    if not isinstance(value, str) or not re.fullmatch(r'http://127\.0\.0\.1:\d+', value): return False
    try: return 1 <= urlsplit(value).port <= 65535
    except ValueError: return False


def read_ready_line(process):
    deadline, data = time.monotonic() + START_TIMEOUT, bytearray()
    while b'\n' not in data:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([process.stdout], [], [], remaining)[0]:
            raise RuntimeError('Fixture did not become ready before timeout')
        block = os.read(process.stdout.fileno(), 4096)
        if not block: raise RuntimeError('Fixture exited before ready')
        data.extend(block)
        if len(data) > 65536: raise RuntimeError('Fixture ready message exceeds limit')
    return bytes(data).split(b'\n', 1)[0].decode('utf8')


class FixtureProcess:
    def __init__(self):
        self.process = self.log = None
        self.artifacts = artifacts('backend')
        self.log = (self.artifacts / 'server.log').open('w+')
        env = {'PATH': '/usr/bin:/bin', 'HOME': str(self.artifacts), 'LANG': 'C.UTF-8', 'PYTHONNOUSERSITE': '1', 'PYTHONDONTWRITEBYTECODE': '1', 'TZ': 'UTC'}
        try:
            import coverage
            if coverage.Coverage.current() is not None or os.environ.get('COVERAGE_PROCESS_START'):
                env['COVERAGE_PROCESS_START'] = str(ROOT / '.coveragerc')
                env['COVERAGE_FILE'] = str(self.artifacts / '.coverage.backend')
        except ImportError: pass
        for key in ('POWER_TEST_RUN_ID', 'POWER_TEST_RUN_OWNER'):
            if os.environ.get(key): env[key] = os.environ[key]
        try:
            self.process = subprocess.Popen([sys.executable, '-B', str(ROOT / 'tests/fixtures/server.py'), '--artifacts', str(self.artifacts)],
                                            cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=self.log, text=True)
            self.meta = json.loads(read_ready_line(self.process))
            if not valid_fixture_url(self.meta.get('url')): raise RuntimeError('Fixture returned a non-loopback address')
            self.url = self.meta['url']
            self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            register_current_artifact(ROOT, self.artifacts, 'backend')
        except BaseException as error:
            try: self.close(check=False)
            except Exception as cleanup: error.add_note('Fixture cleanup failed: ' + str(cleanup))
            raise

    def request(self, path, body=None):
        req = urllib.request.Request(self.url + path,
              data=json.dumps(body, allow_nan=False).encode() if body is not None else None,
              headers={'Content-Type': 'application/json'})
        try:
            with self.opener.open(req, timeout=20) as response: return json.loads(response.read())
        except urllib.error.HTTPError as error:
            with error: result = json.loads(error.read())
            raise RuntimeError(result.get('error', str(error))) from error

    def rpc(self, method, *args): return self.request('/rpc', {'method': method, 'args': list(args)})
    def control(self, action, **data): return self.request('/fixture/control', {'action': action, 'data': data})
    def reset(self, scenario='standard'): return self.request('/fixture/reset', {'scenario': scenario})
    def state(self): return self.request('/fixture/state')

    def close(self, check=True):
        process = self.process
        forced = False
        shutdown_error = None
        try:
            if process is not None and process.poll() is None:
                if hasattr(self, 'url'):
                    try: self.request('/fixture/shutdown', {})
                    except Exception as error: shutdown_error = error
                    try: process.wait(timeout=SHUTDOWN_TIMEOUT)
                    except subprocess.TimeoutExpired:
                        forced = True; process.terminate()
                else:
                    forced = True; process.terminate()
                if process.poll() is None:
                    try: process.wait(timeout=TERMINATE_TIMEOUT)
                    except subprocess.TimeoutExpired:
                        forced = True; process.kill(); process.wait(timeout=TERMINATE_TIMEOUT)
        finally:
            try:
                if process is not None:
                    try:
                        if process.stdout: process.stdout.close()
                    finally:
                        if process.stdin: process.stdin.close()
            finally:
                try:
                    if self.log: self.log.close()
                finally:
                    # Retain the handle if an unexpected wait/kill failure left
                    # the child alive; never turn a live process into None.
                    self.process = process if process is not None and process.poll() is None else None
        self.close_outcome = {'exit_code': process.returncode if process else None, 'forced': forced,
                              'shutdown_error': str(shutdown_error) if shutdown_error else None}
        if check and process is not None and (forced or process.returncode != 0 or shutdown_error is not None):
            raise RuntimeError(f'Fixture did not exit cleanly ({self.close_outcome}): ' + (self.artifacts / 'server.log').read_text()) from shutdown_error

    def __enter__(self): return self
    def __exit__(self, *_): self.close()
