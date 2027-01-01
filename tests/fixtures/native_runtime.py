"""Same page/lifecycle fixtures, using the real thin host and OS-isolated Rust process."""
import asyncio
import importlib.util
import json
import logging
import os
from pathlib import Path
import sqlite3
import sys
import types
import uuid

from fixtures.native_contract import read_json

from fixtures.runtime import Runtime as SeededFixture, Clock, REPO, public_rpcs
from fixtures import scenarios


class Runtime(SeededFixture):
    async def start(self):
        decky = types.SimpleNamespace(logger=logging.getLogger('power-timeline-native-fixture'), emit=self._emit)
        spec = importlib.util.spec_from_file_location('native_fixture_host_' + self.case.name, REPO / 'main.py')
        module = importlib.util.module_from_spec(spec)
        from unittest.mock import patch
        with patch.dict(sys.modules, {'decky': decky}): spec.loader.exec_module(module)
        self.module = module
        self._write_clock()
        fan = self.case / 'run/fan'
        fan.mkdir(parents=True, exist_ok=True)
        system = fan / 'system.json'
        if not system.exists(): system.write_text(json.dumps({'active': True, 'invocation': 'fixture-original', 'job': 0, 'downloads': False, 'sleeping': False}))
        if self.scenario == 'fan-unavailable': (self.sys / 'class/hwmon/hwmon0/fan1_input').unlink(missing_ok=True)
        namespace = lambda path: '/fixture/' + Path(path).relative_to(self.root).as_posix()
        arguments = ['--fixture-root', '/fixture', '--runtime-dir', namespace(self.case / 'data'),
                     '--settings-dir', namespace(self.case / 'settings'), '--sys-root', namespace(self.sys),
                     '--proc-root', namespace(self.proc), '--steam-root', namespace(self.steam),
                     '--fan-dir', namespace(fan), '--clock-file', namespace(self.case / 'clock.json'),
                     '--plugin-root', '/app', '--manual']
        binary, expected, binding = self.isolation.native_object
        self.execution_id = uuid.uuid4().hex
        self.native_binding = binding
        self.launch_receipt = self.isolation.artifacts / f'native-launch-{self.execution_id}.json'
        template, environment = self.isolation.native_command
        command = [*template, *arguments]
        # NativeIsolation already validated all host paths before HostIsolation
        # installation. Bind only the launcher's receipt/identity arguments here.
        command[5] = str(self.launch_receipt)
        command[6] = json.dumps(dict(binding, execution_id=self.execution_id), sort_keys=True)
        at = command.index('--')
        command[at:at] = ['--setenv', 'LLVM_PROFILE_FILE', '/artifacts/native-%m-%p.profraw', '--setenv', 'TZ', 'UTC']
        self.isolation.native_commands[tuple(command)] = environment
        class Plugin(module.Plugin):
            def _command(self): return command, environment
            def _validate_identity(self, identity):
                if identity != {'backend': 'rust', 'protocol': 1, 'version': '0.7.0', 'fixture': True}:
                    raise RuntimeError('native fixture identity mismatch')
        self.plugin = Plugin()
        await self.plugin._main()
        if self.plugin._failure: raise RuntimeError(self.plugin._failure)
        self.isolation.native_pids.add(self.plugin._process.pid)
        self.native_pid = self.plugin._process.pid
        self.native_launch = read_json(self.launch_receipt)
        if self.native_launch.get('pid') != self.native_pid or self.native_launch.get('binary_sha256') != expected or self.native_launch.get('sealed') is not True:
            raise RuntimeError('native process launch identity mismatch')
        if self.broken_startup: await self.plugin._call('fixture_fail', error='fixture sensor startup failure')
        else: await self.plugin._call('fixture_tick')
        if self.scenario == 'external': await self.control('supply', {'external': True})
        self._snapshot = await self.plugin.get_snapshot()
        self.pending_clear = 0
        self.reader_gate = None
        return self

    async def _finish_close(self):
        process = self.plugin._process if self.plugin else None
        await super()._finish_close()
        if process is not None:
            proof = self.isolation.artifacts / 'native-exits.json'
            records = json.loads(proof.read_text()) if proof.exists() else []
            records.append(dict(self.native_binding, backend='rust', pid=process.pid,
                                execution_id=self.execution_id,
                                observed_exit=process.returncode is not None,
                                exit_code=process.returncode, forced=self.plugin._close_error is not None,
                                binary_sha256=self.native_launch['binary_sha256']))
            proof.write_text(json.dumps(records, indent=2))
            self.isolation.native_pids.discard(process.pid)

    def _write_clock(self):
        (self.case / 'clock.json').write_text(json.dumps({'timestamp': self.clock.now, 'monotonic': self.clock.mono,
                                                        'boottime': self.clock.mono + self.clock.suspended}))

    async def rpc(self, name, args):
        if name.startswith('_') or name not in public_rpcs(self.module): raise ValueError('unknown public fixture RPC')
        fault = self.faults.get(name)
        active = fault and fault['count'] > 0
        if active:
            fault['count'] -= 1
            if fault['kind'] == 'throw': raise RuntimeError('fixture RPC failure: ' + name)
            if fault['kind'] == 'delay': await asyncio.sleep(.25)
        if name == 'clear_storage': self.pending_clear += 1
        try:
            result = await getattr(self.plugin, name)(*args)
            if name == 'get_snapshot': self._snapshot = result
            if name == 'get_power_info': self.audit.append({'boundary': 'upower', 'native': True})
            self.audit.append({'method': name, 'args': args if name == 'clear_storage' else [],
                               'state': result.get('state') if isinstance(result, dict) else None})
            if active and fault['kind'] == 'lose': raise ConnectionResetError('fixture lost completed response')
            return result
        finally:
            if name == 'clear_storage': self.pending_clear -= 1

    async def control(self, action, data=None):
        data = data or {}
        if action == 'seed-many-sessions':
            count = data.get('count', 32)
            if type(count) is not int or not 1 <= count <= 128:
                raise ValueError('invalid session seed count')
            p510 = self.proc / '510'
            for _ in range(count):
                if (p510 / 'stat').exists():
                    (p510 / 'stat').unlink(missing_ok=True)
                    (p510 / 'environ').unlink(missing_ok=True)
                    if (p510 / 'fd').exists():
                        for child in list((p510 / 'fd').iterdir()):
                            child.unlink(missing_ok=True)
                        (p510 / 'fd').rmdir()
                    if p510.exists():
                        p510.rmdir()
                    self.clock.advance(20, 0); self._write_clock()
                    scenarios.put(self.proc, 'stat', f'cpu {1000 + int(self.clock.mono)} 0 500 50000 0 0 0 0 0 0\n')
                    self._snapshot = await self.plugin._call('fixture_tick')
                scenarios.put(self.proc, '510/environ', b'SteamAppId=10\0SteamGameId=10\0UNRELATED=not-inspected\0')
                (p510 / 'fd').mkdir(parents=True, exist_ok=True)
                for _ in range(2):
                    self.clock.advance(30, 0); self._write_clock()
                    scenarios.put(self.proc, 'stat', f'cpu {1000 + int(self.clock.mono)} 0 500 50000 0 0 0 0 0 0\n')
                    scenarios.put(self.proc, '510/stat', scenarios.proc_stat(510, int(self.clock.mono)))
                    self._snapshot = await self.plugin._call('fixture_tick')
            (p510 / 'stat').unlink(missing_ok=True)
            (p510 / 'environ').unlink(missing_ok=True)
            if (p510 / 'fd').exists():
                for child in list((p510 / 'fd').iterdir()):
                    child.unlink(missing_ok=True)
                (p510 / 'fd').rmdir()
            if p510.exists():
                p510.rmdir()
            self.clock.advance(20, 0); self._write_clock()
            scenarios.put(self.proc, 'stat', f'cpu {1000 + int(self.clock.mono)} 0 500 50000 0 0 0 0 0 0\n')
            self._snapshot = await self.plugin._call('fixture_tick')
            return self.state()
        if action == 'advance':
            seconds, suspend = data.get('seconds', 1), data.get('suspend', 0)
            if type(seconds) is not int or not 1 <= seconds <= 600 or not 0 <= suspend <= 86400: raise ValueError('invalid fixture step')
            self.clock.advance(seconds, suspend); self._write_clock()
            scenarios.put(self.proc, 'stat', f'cpu {1000 + int(self.clock.mono)} 0 500 50000 0 0 0 0 0 0\n')
            if (self.proc / '510').exists(): scenarios.put(self.proc, '510/stat', scenarios.proc_stat(510, int(self.clock.mono)))
            self._snapshot = await self.plugin._call('fixture_tick')
            return self.state()
        if action == 'temperature':
            sensors = {'chip': 1, 'wireless': 2, 'ssd': 3, 'battery': 0}
            value = data.get('millicelsius')
            if value is not None and (type(value) is not int or not -1000 <= value <= 150000):
                raise ValueError('invalid fixture temperature')
            path = self.sys / f"class/hwmon/hwmon{sensors[data['sensor']]}/temp1_input"
            path.write_text(str(value) if value is not None else 'unavailable')
            return await self.control('advance')
        if action == 'hold-history':
            self.reader_gate = self.case / 'data/.fixture-history-hold'
            self.reader_gate.write_text('held')
            (self.case / 'data/.fixture-history-started').unlink(missing_ok=True)
            return {'held': True}
        if action == 'release-history':
            if self.reader_gate: self.reader_gate.unlink(missing_ok=True)
            return {'released': True}
        if action in ('cancel-reader-before-clear', 'cancel-icon-before-clear'):
            reader = action == 'cancel-reader-before-clear'
            prefix = '.fixture-history' if reader else '.fixture-icon'
            gate = self.case / ('data/' + prefix + '-hold')
            started = self.case / ('data/' + prefix + '-started')
            started.unlink(missing_ok=True)
            gate.write_text('held')
            request = asyncio.create_task(self.plugin.get_timeline(scenarios.NOW - 86400, scenarios.NOW + 1)
                if reader else self.plugin.remember_game_icon('10', '1', 'data:image/png;base64,iVBORw0KGgoK'))
            removal = None
            try:
                async with asyncio.timeout(2):
                    while not started.exists(): await asyncio.sleep(.005)
                request.cancel()
                try:
                    await request
                    raise AssertionError('caller was not cancelled')
                except asyncio.CancelledError:
                    pass
                pending_after_cancel = len(self.plugin._pending)
                telemetry_unblocked = True
                if not reader:
                    snap = await asyncio.wait_for(self.plugin.get_snapshot(), 1)
                    info = await asyncio.wait_for(self.plugin.get_power_info(False), 1)
                    tl = await asyncio.wait_for(self.plugin.get_timeline(scenarios.NOW - 3600, scenarios.NOW + 1, 600, 60, True), 1)
                    telemetry_unblocked = bool(snap and info and 'temperatures' in tl)
                operation = str(uuid.uuid4())
                removal = asyncio.create_task(self.plugin.clear_storage('history' if reader else 'icons', True, operation))
                async with asyncio.timeout(2):
                    while len(self.plugin._pending) < pending_after_cancel + 1: await asyncio.sleep(.005)
                blocked = not removal.done()
            finally:
                gate.unlink(missing_ok=True)
                if not request.done():
                    request.cancel()
                    await asyncio.gather(request, return_exceptions=True)
            if removal is None: raise AssertionError('clear was not submitted')
            result = await asyncio.wait_for(removal, 3)
            async with asyncio.timeout(2):
                while self.plugin._pending: await asyncio.sleep(.005)
            cached = None if reader else await self.plugin.get_game_icon('10', '1', cache_only=True)
            return {'cancelled': True, 'native_request_retained': pending_after_cancel > 0,
                    'telemetry_unblocked': telemetry_unblocked,
                    'clear_blocked': blocked, 'state': result['state'], 'pending': len(self.plugin._pending),
                    'cached': cached, 'operation_id': result['operation_id']}
        if action == 'fail-sensor-once':
            await self.plugin._call('fixture_sensor_failure')
            return {'configured': True}
        if action == 'forget-receipts':
            (self.case / 'data/.storage-operations.json').unlink(missing_ok=True)
            return {'removed': True}
        if action == 'fan':
            fan_sys = self.case / 'run/fan/system.json'
            state = json.loads(fan_sys.read_text()) if fan_sys.exists() else {'active': True, 'invocation': 'fixture-original', 'job': 0, 'downloads': False, 'sleeping': False}
            for key in ('active', 'invocation', 'job', 'downloads', 'sleeping', 'active_state', 'sub_state'):
                if key in data:
                    if data[key] is None: state.pop(key, None)
                    else: state[key] = data[key]
            fan_sys.write_text(json.dumps(state))
            hw = self.sys / 'class/hwmon/hwmon0'
            if 'target_rpm' in data and (hw / 'fan1_target').exists():
                (hw / 'fan1_target').write_text(str(int(data['target_rpm'])))
            if 'actual_rpm' in data and (hw / 'fan1_input').exists():
                (hw / 'fan1_input').write_text(str(int(data['actual_rpm'])))
            if 'fault' in data and (hw / 'fan1_fault').exists():
                (hw / 'fan1_fault').write_text('1' if data['fault'] else '0')
            if 'fantastic' in data:
                fpid = self.proc / '777'
                if data['fantastic']:
                    fpid.mkdir(parents=True, exist_ok=True)
                    (fpid / 'cmdline').write_bytes(b'python3\0/home/deck/homebrew/plugins/Fantastic/main.py\0')
                elif fpid.exists():
                    (fpid / 'cmdline').unlink(missing_ok=True)
                    fpid.rmdir()
            return {'fan_system': state}
        if action == 'startup-repair': self.broken_startup = False; return {'repaired': True}
        return await super().control(action, data)

    def state(self):
        stats = {}
        path = self.case / 'data/timeline.sqlite3'
        if path.exists():
            with sqlite3.connect(path) as db:
                tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                stats = {name: db.execute('SELECT COUNT(*) FROM ' + name).fetchone()[0] for name in ('samples', 'games', 'sessions') if name in tables}
        return {'case': str(self.case), 'scenario': self.scenario, 'version': scenarios.SCENARIO_VERSION, 'now': self.clock.now,
                'stats': stats, 'epoch': self._snapshot['epoch'], 'events': len(self.events),
                'stopping': self.plugin._stopping, 'runtime_closed': self.closed,
                'close_error': str(self.close_error) if self.close_error else None,
                'pending_operations': self.pending_clear,
                'reader_blocked': bool(self.reader_gate and self.reader_gate.exists() and (self.case / 'data/.fixture-history-started').exists()),
                'clear_submissions': sum(row.get('method') == 'clear_storage' for row in self.audit),
                'audit': self.audit,
                'hardware_limit': int((self.sys / 'class/hwmon/hwmon0/max_battery_charge_level').read_text()) if (self.sys / 'class/hwmon/hwmon0/max_battery_charge_level').exists() else None,
                'fan_target': int((self.sys / 'class/hwmon/hwmon0/fan1_target').read_text()) if (self.sys / 'class/hwmon/hwmon0/fan1_target').exists() else None,
                'backend': 'rust', 'native_pid': self.native_pid,
                'native_exit_code': self.plugin._process.returncode if self.plugin._process else 0}
