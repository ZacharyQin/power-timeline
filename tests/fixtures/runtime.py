"""Actual Plugin/SQLite/controllers, replacing only OS and Decky host boundaries."""
import asyncio
import base64
import contextlib
import importlib.util
import json
import logging
import os
from pathlib import Path
import sqlite3
import struct
import sys
import time
import types
import uuid
from unittest.mock import patch

from fixtures import scenarios
from py_modules import battery_health, fan_control, fan_worker, power_flow, power_info, recorder, storage_operations, telemetry
from py_modules.attribution import Attribution
from py_modules.games import GameTracker
from py_modules.recorder import Recorder
from py_modules.battery_health import BatteryHealth

REPO = Path(__file__).resolve().parents[2]


class Clock:
    def __init__(self):
        self.now = scenarios.NOW
        self.mono = 100000.0
        self.suspended = 0.0
    def time(self): return self.now
    def monotonic(self): return self.mono
    def clock_gettime(self, which): return self.mono + self.suspended
    def __getattr__(self, name): return getattr(time, name)
    def advance(self, seconds=1, suspend=0):
        self.now += seconds + suspend
        self.mono += seconds
        self.suspended += suspend


class AsyncBoundary:
    def __init__(self, **overrides): self.overrides = overrides
    def __getattr__(self, name): return self.overrides.get(name, getattr(asyncio, name))


class FixtureFanSystem:
    """The systemd/DBus peer, not the production FanSession state machine."""
    def __init__(self, runtime):
        self.runtime = runtime
        self.active, self.invocation = True, 'fixture-original-invocation'
        self.sleeping, self.download_handles = False, []
        self.sessions = {}
        self.stopped = set()
        self.calls = []
    async def service(self):
        return {'active': 'active' if self.active else 'inactive', 'sub': 'running' if self.active else 'dead',
                'job': 0, 'invocation': self.invocation}
    async def downloads(self): return self.download_handles
    async def set_service(self, enabled):
        self.active = enabled
        self.runtime.hardware().write(0)
        if enabled: self.invocation = 'fixture-restored-invocation'
    def close(self): pass
    async def command(self, *args, **kwargs):
        self.calls.append(list(map(str, args)))
        if args[:2] == ('systemctl', 'show'):
            name = str(args[2])
            if name == fan_worker.FAN_SERVICE:
                return f'ActiveState={"active" if self.active else "inactive"}\nSubState={"running" if self.active else "dead"}\nJob=\n'
            session = name.removeprefix('power-timeline-fan-').removesuffix('.service')
            active = session in self.sessions and session not in self.stopped
            return f'LoadState={"loaded" if session in self.sessions else "not-found"}\nActiveState={"active" if active else "inactive"}\nSubState={"running" if active else "dead"}\nJob=\n'
        if args[:2] == ('systemctl', 'stop'):
            session = str(args[2]).removeprefix('power-timeline-fan-').removesuffix('.service')
            if session in self.sessions:
                await self.sessions[session].restore()
                self.stopped.add(session)
            return ''
        if args[0] == 'systemd-run':
            directory, session = Path(args[-2]), str(args[-1])
            self.runtime.isolation.check_path(directory, write=True)
            if directory != self.runtime.case / 'run/fan' or len(session) != 32:
                raise ValueError('unapproved fixture worker request')
            record = json.loads((directory / 'state.json').read_text())
            core = fan_worker.FanSession(directory, self.runtime.hardware(), self, record)
            self.sessions[session] = core
            await core.activate()
            return ''
        raise PermissionError('unexpected fixture service command')


class Runtime:
    def __init__(self, root, isolation, scenario='standard', *, clock=None, case=None):
        if scenario not in scenarios.SCENARIOS: raise ValueError('unknown fixture scenario')
        self.root, self.isolation, self.scenario = Path(root), isolation, scenario
        self.case = Path(case) if case else self.root / ('case-' + uuid.uuid4().hex)
        isolation.check_path(self.case, write=True)
        self.sys, self.proc, self.steam = ((self.case / name for name in ('sys', 'proc', 'steam')) if case else scenarios.filesystem(self.case, scenario))
        self.clock = clock or Clock()
        self.events, self.audit = [], []
        self.events_enabled = True
        self.faults = {}
        self.reader_gate = self.reader_started = None
        self.record_gate, self.health_gate = asyncio.Semaphore(0), asyncio.Semaphore(0)
        self.patches = contextlib.ExitStack()
        self.system = FixtureFanSystem(self)
        self.plugin = None
        self.closed = False
        self.close_error = None
        self._close_task = None
        self.broken_startup = scenario == 'startup-failure'
        if case is None: self._seed()

    def hardware(self): return fan_worker.FanHardware(self.sys)

    def _seed(self):
        data = self.case / 'data'
        if self.scenario == 'unsupported-history':
            with sqlite3.connect(data / 'timeline.sqlite3') as db:
                db.execute('PRAGMA user_version=999')
            return
        if self.scenario == 'legacy-history':
            # Historical JSON rows are generated from the same canonical observations.
            with sqlite3.connect(data / 'timeline.sqlite3') as db:
                db.executescript(scenarios.LEGACY_SCHEMA)
                for i in range(3):
                    s = scenarios.sample(self.clock.now - 3 + i, self.clock.mono - 3 + i)
                    s.update(segment=1, break_reason='recording_start' if i == 0 else None)
                    payload = {key: value for key, value in s.items() if key not in ('monotonic', 'boottime')}
                    db.execute('INSERT INTO samples(timestamp,monotonic,boottime,segment,payload) VALUES(?,?,?,?,?)', (s['timestamp'], s['monotonic'], s['boottime'], 1, json.dumps(payload)))
            return
        rec = Recorder(data, sample_interval=60)
        rec.start()
        if self.scenario != 'empty':
            previous, old_games = None, []
            model = Attribution()
            for i in range(181):
                elapsed = (180 - i) * 60 + 1
                s = scenarios.sample(self.clock.now - elapsed, self.clock.mono - elapsed,
                                     percent=85 - i / 18, power=8 + i % 4)
                games = [scenarios.game('10' if i < 100 else '20', i + 1)] if i < 160 else []
                estimates = model.between(previous, s, old_games, games) if previous else {}
                rec.ingest(s, games, estimates)
                previous, old_games = s, games
            with rec.db:
                rec.db.execute('CREATE TABLE fixture_padding (data BLOB)')
                rec.db.execute('INSERT INTO fixture_padding VALUES (zeroblob(1048576))')
        rec.close()
        with sqlite3.connect(data / 'timeline.pre-typed-123.sqlite3') as backup:
            backup.execute('CREATE TABLE fixture_backup (value TEXT)')
            backup.execute('INSERT INTO fixture_backup VALUES (?)', ('owned synthetic migration backup',))
        health = BatteryHealth(data)
        battery = self.sys / 'class/power_supply/BAT1'
        if battery.exists():
            for days in (365, 90, 30, 2, 1): health.record(battery, self.clock.now - days * 86400)

    async def _emit(self, name, *args):
        self.events.append({'id': len(self.events) + 1, 'name': name, 'args': args})

    async def _sleep(self, seconds):
        await (self.health_gate if seconds >= 59 else self.record_gate).acquire()

    def _ec(self, sysroot):
        runtime = self
        class Reader:
            def read(self):
                path = runtime.sys / 'class/power_supply/BAT1'
                data = bytearray(4096)
                values = {'firmware': 4352, 'vbus_mv': 15000, 'ibus_ma': 2000,
                          'battery_mv': int((path / 'voltage_now').read_text()) // 1000 if path.exists() else 8000,
                          'battery_ma': int((path / 'current_now').read_text()) // 1000 if path.exists() else 1000,
                          'pd_voltage': 300, 'pd_current': 300}
                for name, offset in power_flow.EC_FIELDS.items(): struct.pack_into('<H', data, offset, values[name])
                return power_flow.read_ec_window(data), None
            def close(self): pass
        return Reader()

    def _power_info(self, sensors):
        runtime = self
        class Info(power_info.PowerInfo):
            async def _run(self, *args):
                runtime.audit.append({'boundary': 'upower', 'arguments': list(args)})
                if args[0] == 'call': return 'ao 1 "/fixture/BAT1"'
                if args[0] != 'get-property': raise ValueError('unexpected fixture bus request')
                current = sensors.read_battery(include_details=True)
                properties = {'NativePath': ('s', 'BAT1'), 'Type': ('u', 2), 'UpdateTime': ('t', int(runtime.clock.now)),
                              'State': ('u', 1 if current['battery_state'] == 'Charging' else 2),
                              'TimeToFull': ('x', 1800), 'Capacity': ('d', 99.0), 'ChargeCycles': ('i', 45)}
                return '\n'.join(f'{properties[name][0]} {json.dumps(properties[name][1])}' for name in args[4:])
        return Info(sensors)

    async def _guard_exec(self, *args, **kwargs):
        from fixtures.guard_process import GuardLauncher
        return await GuardLauncher(self.isolation)(*args, **kwargs)

    async def start(self):
        def patch_value(module, name, value): self.patches.enter_context(patch.object(module, name, value))
        decky = types.SimpleNamespace(logger=logging.getLogger('power-timeline-fixture'), emit=self._emit)
        name = 'fixture_main_' + uuid.uuid4().hex
        spec = importlib.util.spec_from_file_location(name, REPO / 'tests/reference_backend.py')
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {'decky': decky}): spec.loader.exec_module(module)
        self.module = module
        for target in (module, telemetry, power_flow, power_info, recorder, storage_operations):
            if hasattr(target, 'time'): patch_value(target, 'time', self.clock)
        patch_value(module, 'asyncio', AsyncBoundary(sleep=self._sleep))
        from py_modules import sailing
        patch_value(sailing, 'asyncio', AsyncBoundary(create_subprocess_exec=self._guard_exec))
        def sensors():
            if self.broken_startup: raise RuntimeError('fixture sensor startup failure')
            return telemetry.Telemetry(self.sys)
        patch_value(module, 'Telemetry', sensors)
        patch_value(module, 'GameTracker', lambda: GameTracker(self.proc, self.steam))
        patch_value(module, 'PowerInfo', self._power_info)
        patch_value(power_flow, 'ECInput', self._ec)
        patch_value(fan_control, 'FanHardware', self.hardware)
        patch_value(fan_control, 'command', self.system.command)
        real_fan = fan_control.FanController
        def fan():
            if self.scenario == 'fan-unavailable': raise RuntimeError('fixture fan unavailable')
            return real_fan(self.case / 'run/fan')
        patch_value(module, 'FanController', fan)
        self.patches.enter_context(patch.dict(os.environ, {
            'DECKY_PLUGIN_RUNTIME_DIR': str(self.case / 'data'),
            'DECKY_PLUGIN_SETTINGS_DIR': str(self.case / 'settings'),
            'DECKY_USER_HOME': str(self.case / 'home'),
        }))
        self.plugin = module.Plugin()
        await self.plugin._main()
        for _ in range(100):
            if self.plugin._failure or self.plugin._recorder.revision > 0: break
            await asyncio.sleep(.01)
        if self.scenario == 'external': await self.control('supply', {'external': True})
        return self

    async def rpc(self, name, args):
        from inspect import iscoroutinefunction
        if name.startswith('_') or not iscoroutinefunction(getattr(self.plugin, name, None)):
            raise ValueError('unknown public fixture RPC')
        fault = self.faults.get(name)
        active_fault = fault and fault['count'] > 0
        if active_fault:
            fault['count'] -= 1
            if fault['kind'] == 'throw': raise RuntimeError('fixture RPC failure: ' + name)
            if fault['kind'] == 'delay': await asyncio.sleep(.25)
        result = await getattr(self.plugin, name)(*args)
        self.audit.append({'method': name, 'args': args if name == 'clear_storage' else [],
                           'state': result.get('state') if isinstance(result, dict) else None})
        if active_fault and fault['kind'] == 'lose':
            raise ConnectionResetError('fixture lost completed response')
        return result

    async def control(self, action, data=None):
        data = data or {}
        if action == 'advance':
            seconds, suspend = data.get('seconds', 1), data.get('suspend', 0)
            if type(seconds) is not int or not 1 <= seconds <= 600 or not 0 <= suspend <= 86400: raise ValueError('invalid fixture step')
            self.clock.advance(seconds, suspend)
            scenarios.put(self.proc, 'stat', f'cpu {1000 + int(self.clock.mono)} 0 500 50000 0 0 0 0 0 0\n')
            if (self.proc / '510').exists(): scenarios.put(self.proc, '510/stat', scenarios.proc_stat(510, int(self.clock.mono)))
            revision = self.plugin._recorder.revision
            self.record_gate.release()
            for _ in range(100):
                if self.plugin._recorder.revision > revision or self.plugin._failure: break
                await asyncio.sleep(.01)
            return self.state()
        if action == 'supply':
            external = data.get('external') is True
            scenarios.put(self.sys, 'class/power_supply/AC/online', int(external))
            battery = self.sys / 'class/power_supply/BAT1'
            if battery.exists():
                scenarios.put(battery, 'status', 'Not charging' if external else 'Discharging')
                scenarios.put(battery, 'current_now', 0 if external else 1000000)
            return await self.control('advance')
        if action == 'fault':
            method, kind, count = data.get('method'), data.get('kind', 'throw'), data.get('count', 1)
            if method not in public_rpcs(self.module) or kind not in ('throw', 'delay', 'lose') or type(count) is not int or not 0 <= count <= 20: raise ValueError('invalid fixture fault')
            self.faults[method] = {'kind': kind, 'count': count}
            return {'configured': True}
        if action == 'probe-ownership':
            import fcntl
            with (self.case / 'data/timeline.lock').open('r+b') as stream:
                try: fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError: return {'locked': True}
                fcntl.flock(stream.fileno(), fcntl.LOCK_UN)
                return {'locked': False}
        if action == 'hold-history':
            import threading
            self.reader_gate, self.reader_started = threading.Event(), threading.Event()
            original = self.plugin._recorder.read_history
            def blocked(*args):
                self.reader_started.set()
                if not self.reader_gate.wait(3): raise TimeoutError('fixture history gate not released')
                return original(*args)
            self.patches.enter_context(patch.object(self.plugin._recorder, 'read_history', blocked))
            return {'held': True}
        if action == 'release-history':
            if self.reader_gate: self.reader_gate.set()
            return {'released': True}
        if action == 'fail-sensor-once':
            original, remaining = self.plugin._telemetry.read, [True]
            def sensor():
                if remaining:
                    remaining.pop(); raise OSError('fixture sensor I/O failure')
                return original()
            self.patches.enter_context(patch.object(self.plugin._telemetry, 'read', sensor))
            return {'configured': True}
        if action == 'forget-receipts':
            jobs = [job for _, job in self.plugin._clear_jobs.values() if not job.done()]
            if jobs: await asyncio.gather(*jobs)
            (self.case / 'data/.storage-operations.json').unlink(missing_ok=True)
            return {'removed': True}
        if action == 'events': self.events_enabled = data.get('enabled') is True; return {'enabled': self.events_enabled}
        if action == 'remove-icon':
            (self.steam / 'userdata/1/config/grid/10_icon.png').unlink(missing_ok=True)
            return {'removed': True}
        if action == 'forget-steam-name':
            (self.steam / 'steamapps/appmanifest_10.acf').unlink(missing_ok=True)
            return {'removed': True}
        if action == 'startup-repair': self.broken_startup = False; return {'repaired': True}
        raise ValueError('unknown fixture control')

    def state(self):
        rec = self.plugin._recorder
        stats = {}
        if rec and rec.storage.connection:
            stats = {name: rec.storage.connection.execute('SELECT COUNT(*) FROM ' + name).fetchone()[0] for name in ('samples', 'games', 'sessions')}
        return {'case': str(self.case), 'scenario': self.scenario, 'version': scenarios.SCENARIO_VERSION, 'now': self.clock.now,
                'stats': stats, 'epoch': rec.epoch if rec else None, 'events': len(self.events),
                'stopping': self.plugin._stopping, 'runtime_closed': self.closed,
                'close_error': str(self.close_error) if self.close_error is not None else None,
                'pending_operations': sum(not job.done() for _, job in self.plugin._clear_jobs.values()),
                'reader_blocked': bool(self.reader_started and self.reader_started.is_set() and not self.reader_gate.is_set()),
                'clear_submissions': sum(row.get('method') == 'clear_storage' for row in self.audit),
                'audit': self.audit,
                'hardware_limit': int((self.sys / 'class/hwmon/hwmon0/max_battery_charge_level').read_text()) if (self.sys / 'class/hwmon/hwmon0/max_battery_charge_level').exists() else None,
                'fan_target': self.hardware().read()['target_rpm'] if (self.sys / 'class/hwmon/hwmon0/fan1_target').exists() else None}

    async def close(self):
        if self.closed: return
        if self.close_error is not None:
            raise RuntimeError('fixture unload previously failed') from self.close_error
        if self._close_task is None:
            self._close_task = asyncio.create_task(self._finish_close())
        # Cancellation of one HTTP caller must not abandon the owned unload.
        await asyncio.shield(self._close_task)

    async def _finish_close(self):
        try:
            if self.plugin: await asyncio.wait_for(self.plugin._unload(), 5)
            self.patches.close()
        except BaseException as error:
            # Keep the isolated adapters in place on failure until process exit.
            self.close_error = error
            raise
        else:
            self.closed = True


def public_rpcs(module):
    import inspect
    return sorted(name for name, value in vars(module.Plugin).items() if not name.startswith('_') and inspect.iscoroutinefunction(value))
