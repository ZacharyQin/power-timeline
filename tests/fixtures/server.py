"""Loopback-only fixture transport for the real Plugin. Never a production server."""
import asyncio
import contextlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import sys
import tempfile
import time
import uuid
from urllib.parse import parse_qs, unquote, urlsplit

REPO = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(REPO), str(REPO / 'tests')]
sys.dont_write_bytecode = True
os.environ['TZ'] = 'UTC'
if hasattr(time, 'tzset'): time.tzset()
from fixtures.isolation import FIXTURE_MARKER, MARKER_CONTENT, HostIsolation
from fixtures.native_runtime import Runtime
from fixtures.runtime import public_rpcs
from fixtures.native_isolation import NativeIsolation
from fixtures.native_contract import fixture_object
from fixtures.reporting import artifacts as owned_artifacts
from fixtures.scenarios import SCENARIOS



def _collect_replayed_devices_from_dir(directory: Path) -> dict:
    if not directory.is_dir():
        return {}
    out = {}
    for entry in sorted(directory.iterdir()):
        if entry.name.endswith('.replayed.json') and entry.is_file():
            slug = entry.name[:-len('.replayed.json')]
            out[slug] = json.loads(entry.read_text(encoding='utf-8'))
    return out


def _scan_replayed_devices(repo: Path, include_system_tmp: bool = False) -> dict:
    results_dir = repo / 'test-results'
    if results_dir.is_dir():
        candidates = sorted(
            (p / 'replayed-devices' for p in results_dir.iterdir() if p.is_dir() and p.name.startswith('native-')),
            key=lambda d: d.stat().st_mtime if d.exists() else 0.0,
            reverse=True,
        )
        for cand in candidates:
            loaded = _collect_replayed_devices_from_dir(cand)
            if len(loaded) >= 9:
                return loaded
    if include_system_tmp:
        tmp_root = Path(tempfile.gettempdir())
        candidates = sorted(
            (p for p in tmp_root.iterdir() if p.is_dir() and p.name.startswith('pt-replayed-devices-')),
            key=lambda d: d.stat().st_mtime if d.exists() else 0.0,
            reverse=True,
        )
        for cand in candidates:
            loaded = _collect_replayed_devices_from_dir(cand)
            if len(loaded) >= 9:
                return loaded
    return {}


async def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--artifacts', type=Path)
    parser.add_argument('--instance', default=uuid.uuid4().hex)
    parser.add_argument('--ui-dir', type=Path, default=REPO / 'test-results/ui-build')
    args = parser.parse_args()
    if len(args.instance) != 32 or any(char not in '0123456789abcdef' for char in args.instance): parser.error('invalid fixture instance')
    temporary = tempfile.TemporaryDirectory(prefix='power-timeline-fixture-')
    root = Path(temporary.name)
    (root / FIXTURE_MARKER).write_text(MARKER_CONTENT)
    if args.artifacts is None:
        # Cleanup evidence must outlive the synthetic filesystem being removed.
        artifacts = owned_artifacts('server')
    else:
        # The caller creates its own unique report directory and marker. Validate
        # both before writing anything there; invalid arguments are read-only.
        artifacts = args.artifacts
    # Imports and the event loop are initialized before the process-local guard.
    isolation = HostIsolation(root, REPO, artifacts=artifacts)
    artifacts = isolation.artifacts
    # Validate inherited coverage paths before its startup hook can write data.
    isolation.guard_environment()
    if os.environ.get('COVERAGE_PROCESS_START'):
        import coverage as coverage_module
        if coverage_module.Coverage.current() is None: coverage_module.process_startup()
    native = NativeIsolation(root, REPO, artifacts=artifacts)
    isolation.native_object = fixture_object(REPO, artifacts)
    binary, expected, binding = isolation.native_object
    isolation.native_command = native.command(binary, expected_sha256=expected,
        receipt=artifacts / 'native-launch-PENDING.json', identity=binding)
    preloaded_replayed_devices = _scan_replayed_devices(REPO, include_system_tmp=True)
    isolation.install()
    runtime = await Runtime(root, isolation).start()
    reset_lock = asyncio.Lock()
    done = asyncio.Event()
    # Bounded fixture lifetime also cleans up an abandoned external-browser run.
    asyncio.get_running_loop().call_later(600, done.set)
    results = []
    coverage = []
    transport = []
    transport_id = 0
    expected_origin = None

    async def request(method, target, headers, payload):
        nonlocal runtime
        path = urlsplit(target).path
        query = parse_qs(urlsplit(target).query)
        if headers.get('origin') not in (None, expected_origin):
            raise PermissionError('fixture origin mismatch')
        if method == 'GET' and path == '/fixture/state': return 'application/json', runtime.state()
        if method == 'GET' and path == '/fixture/transport': return 'application/json', transport
        if method == 'GET' and path == '/fixture/events':
            after = int(query.get('after', ['0'])[0])
            rows = [event for event in runtime.events if event['id'] > after][:128] if runtime.events_enabled else []
            return 'application/json', {'events': rows, 'now': runtime.clock.now}
        if method == 'GET' and path == '/fixture/replayed-devices':
            return 'application/json', (preloaded_replayed_devices or _scan_replayed_devices(REPO, include_system_tmp=False))
        if method == 'GET' and path == '/fixture/meta':
            return 'application/json', {'scenarioVersion': 1, 'now': runtime.clock.now, 'methods': public_rpcs(runtime.module), 'scenario': runtime.scenario}
        if method == 'POST':
            if headers.get('content-type', '').split(';')[0] != 'application/json': raise ValueError('JSON fixture request required')
            body = json.loads(payload)
            if path == '/rpc': return 'application/json', await runtime.rpc(body['method'], body.get('args', []))
            if path == '/fixture/reset':
                scenario = body.get('scenario', 'standard')
                if scenario not in SCENARIOS: raise ValueError('unknown scenario')
                async with reset_lock:
                    await runtime.close()
                    runtime = await Runtime(root, isolation, scenario).start()
                return 'application/json', runtime.state()
            if path == '/fixture/restart':
                async with reset_lock:
                    await runtime.close()
                    runtime.clock.advance()
                    runtime = await Runtime(root, isolation, runtime.scenario, clock=runtime.clock, case=runtime.case).start()
                return 'application/json', runtime.state()
            if path == '/fixture/control': return 'application/json', await runtime.control(body['action'], body.get('data'))
            if path == '/fixture/result':
                results.append(body)
                (artifacts / 'e2e-result.json').write_text(json.dumps(body, indent=2))
                (artifacts / 'transport.json').write_text(json.dumps(transport, indent=2))
                return 'application/json', {'received': True}
            if path == '/fixture/coverage':
                coverage.append(body)
                (artifacts / 'browser-coverage.json').write_text(json.dumps(coverage))
                return 'application/json', {'received': True}
            if path == '/fixture/shutdown':
                await runtime.close()
                done.set()
                return 'application/json', {'stopping': True}
            raise ValueError('unknown fixture action')
        if method != 'GET': raise ValueError('unsupported fixture method')
        if path == '/fixture/results': return 'application/json', {'results': results}
        if path == '/favicon.ico': return 'image/x-icon', b''
        if path.startswith('/customimages/'):
            name = Path(unquote(path)).name
            if not name.replace('_icon.png', '').isdigit() or not name.endswith('_icon.png'): raise ValueError('invalid fixture image')
            file = runtime.steam / 'userdata/1/config/grid' / name
            return 'image/png', file.read_bytes()
        known = {'/': 'runner.html', '/runner.html': 'runner.html', '/host.html': 'host.html',
                 '/app.js': 'app.js', '/suite.js': 'suite.js', '/app.js.map': 'app.js.map'}
        if path in known:
            file = args.ui_dir / known[path]
            return ('text/html; charset=utf-8' if file.suffix == '.html' else 'text/javascript'), file.read_bytes()
        decoded = unquote(path)
        if decoded.startswith('/plugins/Power Timeline/dist/'):
            name = decoded.rsplit('/', 1)[-1]
            if name not in ('front-hardware.webp', 'front-hardware-lcd.webp', 'front-rotor.webp', 'front-fan-front.webp'): raise ValueError('unknown fixture asset')
            return 'image/webp', (REPO / 'src/assets' / name).read_bytes()
        raise FileNotFoundError('unknown fixture resource')

    async def handle(reader, writer):
        nonlocal transport_id
        transport_id += 1
        trace = {'id': transport_id, 'stage': 'accepted'}
        transport.append(trace)
        if len(transport) > 2048: del transport[0]
        try:
            header = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 5)
            if len(header) > 16384: raise ValueError('header limit')
            lines = header.decode('ascii').split('\r\n')
            method, target, _ = lines[0].split(' ')
            trace.update(method=method, path=urlsplit(target).path, stage='headers')
            headers = {key.lower(): val.strip() for line in lines[1:] if ':' in line for key, val in [line.split(':', 1)]}
            if headers.get('host') != expected_origin.removeprefix('http://'): raise PermissionError('fixture host mismatch')
            length = int(headers.get('content-length', '0'))
            if not 0 <= length <= 8 * 1024 * 1024: raise ValueError('payload limit')
            payload = await asyncio.wait_for(reader.readexactly(length), 5) if length else b''
            content_type, body = await request(method, target, headers, payload)
            raw = body if isinstance(body, bytes) else json.dumps(body, allow_nan=False).encode()
            status = '200 OK'
        except Exception as exc:
            trace.update(error=type(exc).__name__ + ': ' + str(exc))
            status = '404 Not Found' if isinstance(exc, FileNotFoundError) else '400 Bad Request'
            content_type, raw = 'application/json', json.dumps({'error': str(exc), 'type': type(exc).__name__}).encode()
        trace.update(status=status, stage='response')
        try:
            writer.write(f'HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {len(raw)}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n'.encode() + raw)
            await writer.drain()
        except (ConnectionError, BrokenPipeError) as exc:
            trace['write_error'] = type(exc).__name__ + ': ' + str(exc)
        finally:
            trace['stage'] = 'closed'
            writer.close()
            with contextlib.suppress(ConnectionError): await writer.wait_closed()

    server = await asyncio.start_server(handle, '127.0.0.1', 0, family=socket.AF_INET, limit=32768)
    port = server.sockets[0].getsockname()[1]
    expected_origin = f'http://127.0.0.1:{port}'
    isolation.allow_loopback_port(port)
    for number in (signal.SIGINT, signal.SIGTERM): asyncio.get_running_loop().add_signal_handler(number, done.set)
    print(json.dumps({'url': expected_origin, 'pid': os.getpid(), 'root': str(root), 'artifacts': str(artifacts), 'instance': args.instance}), flush=True)
    try:
        async with server: await done.wait()
    finally:
        await runtime.close()
        (artifacts / 'final-state.json').write_text(json.dumps(runtime.state(), indent=2))
        (artifacts / 'transport.json').write_text(json.dumps(transport, indent=2))
        # Coverage subprocess output is explicitly owned by this run's artifact directory.
        coverage_saved = False
        try:
            import coverage as coverage_module
            current = coverage_module.Coverage.current()
            if current is not None:
                current.save()
                coverage_saved = True
            elif os.environ.get('COVERAGE_PROCESS_START'):
                raise RuntimeError('fixture coverage collector missing')
        except ImportError:
            if os.environ.get('COVERAGE_PROCESS_START'): raise
        metadata_file = artifacts / '.run.json'
        metadata = json.loads(metadata_file.read_text()) if metadata_file.exists() else {}
        temporary.cleanup()
        # This proves cleanup reached its end. The supervisor additionally waits
        # for the real process exit, including Python's remaining atexit hooks.
        (artifacts / 'server-cleanup.json').write_text(json.dumps({
            'version': 1, 'run_id': metadata.get('run_id'), 'owner': metadata.get('owner'),
            'source_fingerprint': metadata.get('source_fingerprint'), 'instance': args.instance,
            'pid': os.getpid(), 'root': str(root), 'runtime_closed': runtime.closed,
            'coverage_saved': coverage_saved, 'root_removed': not root.exists(),
        }, indent=2))


if __name__ == '__main__':
    asyncio.run(main())
