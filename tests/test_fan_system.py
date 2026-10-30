"""DBus/process adapters are fake peers; the FanSystem protocol logic is real."""
import asyncio
import os
from pathlib import Path
import stat
import sys
import tempfile
import types
import unittest
from unittest.mock import AsyncMock, patch
from py_modules import fan_worker as worker


class FanSystemTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.fd = os.open(self.root / 'inhibitor', os.O_CREAT | os.O_RDWR, 0o600)
        self.addCleanup(self.close_fd)
        self.owners = [True]
        self.inhibit_valid = True
        self.active = True
        self.identity = (1000, 1000, 0)
        self.identities, self.buses = [], []
        self.reply_override = 'normal'
        self.system = worker.FanSystem(); self.addCleanup(self.system.close)
        message_types = types.SimpleNamespace(ERROR='error', SIGNAL='signal', METHOD_RETURN='return')
        module = types.ModuleType('dbus_next')
        module.BusType = types.SimpleNamespace(SYSTEM='system')
        module.MessageType = message_types
        module.Message = lambda **values: types.SimpleNamespace(**values)
        aio = types.ModuleType('dbus_next.aio'); aio.MessageBus = self.bus
        stub = patch.dict(sys.modules, {'dbus_next': module, 'dbus_next.aio': aio})
        stub.start(); self.addCleanup(stub.stop)
        real_path = Path
        def fixture_path(value):
            if str(value) != '/run/user': return real_path(value)
            sockets = []
            for index in range(len(self.owners)):
                class Socket:
                    def __init__(self, root, number): self.root, self.number = root, number
                    def stat(self): return types.SimpleNamespace(st_mode=stat.S_IFSOCK, st_uid=2000 + self.number)
                    def __str__(self): return str(self.root / ('user-' + str(self.number)) / 'bus')
                sockets.append(Socket(self.root, index))
            return types.SimpleNamespace(glob=lambda pattern: sockets)
        for stub in (patch.object(worker, 'Path', fixture_path), patch.object(worker.os, 'getresuid', lambda: self.identity), patch.object(worker.os, 'setresuid', self.set_identity)):
            stub.start(); self.addCleanup(stub.stop)

    def close_fd(self):
        try: os.close(self.fd)
        except OSError: pass

    def set_identity(self, *values): self.identity = values; self.identities.append(values)

    def bus(self, **options):
        outer = self
        index = len([bus for bus in self.buses if 'bus_address' in bus.options])
        class Bus:
            def __init__(self): self.options, self.disconnected, self.handler = options, False, None
            async def connect(self): return self
            def disconnect(self): self.disconnected = True
            def add_message_handler(self, callback): self.handler = callback
            async def call(self, message):
                if outer.reply_override is None: return None
                if outer.reply_override == 'error': return types.SimpleNamespace(message_type='error', body=['fixture error'])
                if message.member == 'NameHasOwner': body = [outer.owners[index]]
                elif message.member == 'GetUnit': body = ['/fixture/fan']
                elif message.member == 'GetAll':
                    variant = lambda value: types.SimpleNamespace(value=value)
                    body = [{'ActiveState': variant('active' if outer.active else 'inactive'), 'SubState': variant('running' if outer.active else 'dead'), 'Job': variant((0, '/')), 'InvocationID': variant(bytes([1] * 16))}]
                elif message.member == 'Get': body = [types.SimpleNamespace(value=False)]
                elif message.member == 'ListDownloadModeHandles': body = [{'fixture-download': 1}]
                else: body = []
                if message.member == 'Inhibit': return types.SimpleNamespace(message_type='return', signature='h' if outer.inhibit_valid else '', body=[0], unix_fds=[outer.fd])
                return types.SimpleNamespace(message_type='return', body=body)
        bus = Bus(); self.buses.append(bus); return bus

    async def test_connect_discovers_user_bus_restores_identity_and_owns_sleep_inhibitor(self):
        await self.system.connect(monitor=True)
        self.assertEqual(self.identity, (1000, 1000, 0))
        self.assertIn((2000, 2000, 0), self.identities)
        self.assertEqual(self.system.inhibitor, self.fd)
        self.assertEqual((await self.system.service())['invocation'], '01' * 16)
        self.assertEqual(await self.system.downloads(), {'fixture-download': 1})
        self.system._signal(types.SimpleNamespace(message_type='signal', path='/org/freedesktop/login1', interface='org.freedesktop.login1.Manager', member='PrepareForSleep', body=[True]))
        self.assertTrue(self.system.sleeping); self.assertTrue(self.system.stop.is_set())
        self.system.close()
        with self.assertRaises(OSError): os.fstat(self.fd)
        self.fd = -1
        self.assertTrue(all(bus.disconnected for bus in self.buses))

    async def test_no_steam_bus_and_multiple_owners_fail_without_claiming_control(self):
        self.owners = [False]
        with self.assertRaisesRegex(worker.FanError, 'unavailable'): await self.system.connect()
        self.assertTrue(self.buses[-1].disconnected)
        self.system.close(); self.system = worker.FanSystem(); self.addCleanup(self.system.close)
        self.buses = []
        self.owners = [True, True]
        with self.assertRaisesRegex(worker.FanError, 'Multiple'): await self.system.connect()
        self.assertEqual(self.identity, (1000, 1000, 0))
        self.system.close()

    async def test_monitor_requires_actual_inhibitor_and_call_rejects_error_or_no_reply(self):
        self.inhibit_valid = False
        with self.assertRaisesRegex(worker.FanError, 'inhibitor'): await self.system.connect(monitor=True)
        for result in (None, 'error'):
            self.reply_override = result
            with self.assertRaises(worker.FanError): await self.system.call(self.buses[0], 'fixture', '/', 'fixture.Interface', 'Get')

    async def test_service_change_checks_completed_state_after_command(self):
        await self.system.connect()
        async def command(*args): self.active = args[1] == 'start'
        with patch.object(worker, 'command', command):
            await self.system.set_service(False); self.assertFalse(self.active)
            await self.system.set_service(True); self.assertTrue(self.active)
        with patch.object(worker, 'command', AsyncMock(return_value='')):
            with self.assertRaisesRegex(worker.FanError, 'requested state'): await self.system.set_service(False)

    async def test_command_failure_is_bounded_and_cancellation_kills_and_drains_owned_child(self):
        process = types.SimpleNamespace(returncode=7, communicate=AsyncMock(return_value=(b'out', b'x' * 900)))
        with patch.object(worker.asyncio, 'create_subprocess_exec', AsyncMock(return_value=process)):
            with self.assertRaises(worker.FanError) as caught: await worker.command('fixture-only')
            self.assertEqual(len(str(caught.exception)), 512)
            self.assertEqual(await worker.command('fixture-only', check=False), 'out')
        class Process:
            returncode = None
            calls = 0
            killed = False
            async def communicate(self):
                self.calls += 1
                if self.calls == 1: await asyncio.Event().wait()
                return b'', b''
            def kill(self): self.killed = True; self.returncode = -9
        process = Process()
        with patch.object(worker.asyncio, 'create_subprocess_exec', AsyncMock(return_value=process)):
            with self.assertRaises(asyncio.TimeoutError): await worker.command('fixture-only', timeout=.005)
        self.assertTrue(process.killed); self.assertEqual(process.calls, 2)

    def test_process_environment_does_not_pass_python_or_loader_overrides(self):
        with patch.dict(os.environ, {'LD_LIBRARY_PATH': 'fixture-transformed', 'LD_LIBRARY_PATH_ORIG': 'fixture-original', 'PYTHONHOME': 'fixture-home', 'PYTHONPATH': 'fixture-path'}):
            env = worker.system_environment()
            self.assertEqual(env['LD_LIBRARY_PATH'], 'fixture-original')
            self.assertNotIn('PYTHONHOME', env); self.assertNotIn('PYTHONPATH', env); self.assertNotIn('LD_LIBRARY_PATH_ORIG', env)


if __name__ == '__main__': unittest.main()
