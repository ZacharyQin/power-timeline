"""Thin host transport failures and lifecycle; no business logic is substituted here."""
import asyncio
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import AsyncMock, Mock, patch
ROOT = Path(__file__).resolve().parents[1]


class Process:
    def __init__(self):
        self.stdout, self.stderr = asyncio.StreamReader(), asyncio.StreamReader()
        self.returncode = None
        self.exited = asyncio.Event()
        self.stdin = types.SimpleNamespace(write=self.write, drain=AsyncMock(), close=lambda: None)
        self.requests = []
        self.respond = True
    def write(self, body):
        request = json.loads(body); self.requests.append(request)
        if not self.respond: return
        method = request['method']
        result = {'protocol': 1, 'backend': 'rust', 'version': '0.7.0-rc.2', 'fixture': False} if method == 'get_backend_info' else {'stopped': True} if method == 'shutdown' else {'sample': 'owned transport response'}
        self.stdout.feed_data(json.dumps({'id': request['id'], 'result': result}).encode() + b'\n')
        if method == 'shutdown': self.exit(0)
    def exit(self, code):
        self.returncode = code; self.stdout.feed_eof(); self.stderr.feed_eof(); self.exited.set()
    async def wait(self): await self.exited.wait(); return self.returncode
    def terminate(self): self.exit(-15)
    def kill(self): self.exit(-9)


class NativeHostTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.decky = types.SimpleNamespace(logger=Mock(), emit=AsyncMock())
        spec = importlib.util.spec_from_file_location('native_host_contract', ROOT / 'main.py')
        self.module = importlib.util.module_from_spec(spec)
        with patch.dict('sys.modules', {'decky': self.decky}): spec.loader.exec_module(self.module)
        self.process = Process(); self.plugin = self.module.Plugin()
        self.plugin._command = lambda: (['owned-native-test-boundary'], {})
        self.spawn = patch.object(self.module.asyncio, 'create_subprocess_exec', AsyncMock(return_value=self.process))
        self.spawn.start(); self.addCleanup(self.spawn.stop)
        await self.plugin._main()
    async def asyncTearDown(self):
        if self.process.returncode is None: self.process.exit(0)
        try: await self.plugin._unload()
        except RuntimeError: pass
    async def test_real_transport_dispatches_result_and_drains_stderr(self):
        self.process.stderr.feed_data(b'native stderr tail')
        self.assertEqual(await self.plugin.get_snapshot(), {'sample': 'owned transport response'})
        await asyncio.sleep(0)
        self.assertIn(b'native stderr tail', self.plugin._stderr_tail)
        await self.plugin._unload(); self.assertEqual(self.process.returncode, 0)
    async def test_command_requires_real_executable_runtime_and_sanitizes_loader_environment(self):
        plugin = self.module.Plugin()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); binary = root / 'bin/power-timeline-core'; binary.parent.mkdir(); binary.write_text('owned executable fixture'); binary.chmod(0o700)
            with patch.object(self.module, '__file__', str(root / 'main.py')), patch.dict(os.environ, {'DECKY_PLUGIN_RUNTIME_DIR': str(root / 'data'), 'DECKY_PLUGIN_SETTINGS_DIR': str(root / 'settings'), 'DECKY_USER_HOME': str(root / 'user'), 'LD_LIBRARY_PATH': 'loader-value', 'LD_LIBRARY_PATH_ORIG': 'system-value', 'PYTHONHOME': 'unused', 'PYTHONPATH': 'unused'}, clear=True):
                args, env = plugin._command()
                self.assertIn(str(root / 'settings'), args); self.assertIn(str(root / 'user/.steam/steam'), args)
                self.assertEqual(env['LD_LIBRARY_PATH'], 'system-value'); self.assertNotIn('PYTHONHOME', env); self.assertNotIn('PYTHONPATH', env)
                os.environ.pop('LD_LIBRARY_PATH_ORIG'); _, env = plugin._command(); self.assertNotIn('LD_LIBRARY_PATH', env)
                os.environ.pop('DECKY_PLUGIN_RUNTIME_DIR')
                with self.assertRaisesRegex(RuntimeError, 'RUNTIME_DIR'): plugin._command()
                binary.chmod(0o600)
                with self.assertRaisesRegex(RuntimeError, 'not executable'): plugin._command()
    async def test_identity_rejects_wrong_version_protocol_and_fixture_build(self):
        for value in ({}, None, {'protocol': 1, 'backend': 'rust', 'version': '0.7.0-rc.2', 'fixture': True}, {'protocol': 2, 'backend': 'rust', 'version': '0.7.0-rc.2', 'fixture': False}):
            with self.subTest(value=value), self.assertRaisesRegex(RuntimeError, 'identity mismatch'): self.plugin._validate_identity(value)
    async def test_unready_stopping_failed_and_dead_transport_are_rejected(self):
        with self.assertRaisesRegex(RuntimeError, 'starting'): await self.module.Plugin().get_snapshot()
        self.plugin._failure = 'startup rejected'
        with self.assertRaisesRegex(RuntimeError, 'startup rejected'): await self.plugin.get_snapshot()
        self.plugin._failure = None; self.plugin._stopping = True
        with self.assertRaisesRegex(RuntimeError, 'stopping'): await self.plugin.get_snapshot()
        self.plugin._stopping = False; self.process.exit(7)
        with self.assertRaisesRegex(RuntimeError, 'unavailable'): await self.plugin._request('get_snapshot')
    async def test_pending_limit_frame_limit_and_timeouts_do_not_cancel_native_operation(self):
        limit = self.module.MAX_PENDING
        self.plugin._pending.update({n: asyncio.get_running_loop().create_future() for n in range(100, 100 + limit)})
        with self.assertRaisesRegex(RuntimeError, 'Too many'): await self.plugin._request('get_snapshot')
        self.plugin._pending.clear()
        with patch.object(self.module, 'MAX_FRAME', 8), self.assertRaisesRegex(ValueError, 'frame limit'): await self.plugin._request('get_snapshot')
        self.process.respond = False
        with patch.object(self.module, 'RPC_TIMEOUT', .01), self.assertRaisesRegex(RuntimeError, 'timed out'): await self.plugin._request('clear_storage')
        self.assertEqual(len(self.plugin._pending), 1)
        pending = next(iter(self.plugin._pending)); self.process.stdout.feed_data(json.dumps({'id': pending, 'result': {'state': 'completed'}}).encode() + b'\n')
        await asyncio.sleep(.01); self.assertFalse(self.plugin._pending)
        self.process.respond = True
    async def test_send_failure_removes_only_its_own_pending_request(self):
        self.process.stdin.drain.side_effect = BrokenPipeError('closed native input')
        self.process.respond = False
        with self.assertRaises(BrokenPipeError): await self.plugin._request('get_snapshot')
        self.assertFalse(self.plugin._pending)
        self.process.stdin.drain.side_effect = None; self.process.respond = True
    async def test_native_error_result_reaches_rpc_caller(self):
        self.process.respond = False
        task = asyncio.create_task(self.plugin.get_snapshot()); await asyncio.sleep(0); await asyncio.sleep(0)
        identity = self.process.requests[-1]['id']
        self.process.stdout.feed_data(json.dumps({'id': identity, 'error': {'message': 'native query rejected'}}).encode() + b'\n')
        with self.assertRaisesRegex(RuntimeError, 'native query rejected'): await task
        self.process.respond = True
    async def test_malformed_response_fails_all_waiters_and_retains_transport_error(self):
        self.process.respond = False
        task = asyncio.create_task(self.plugin.get_snapshot()); await asyncio.sleep(0); await asyncio.sleep(0)
        self.process.stdout.feed_data(b'{"id":999999,"result":{}}\n')
        with self.assertRaisesRegex(RuntimeError, 'Unknown.*ID'): await task
        self.assertIn('Unknown', self.plugin._transport_error); self.assertFalse(self.plugin._pending)
    async def test_events_are_bounded_and_emitter_failure_does_not_break_rpc(self):
        self.decky.emit.side_effect = RuntimeError('frontend disconnected')
        self.process.stdout.feed_data(b'{"event":"snapshot_changed","args":[{}]}\n')
        await asyncio.sleep(.01)
        self.assertTrue(self.decky.emit.called)
        self.assertEqual(await self.plugin.get_snapshot(), {'sample': 'owned transport response'})
    async def test_hid_state_coalesces_in_separate_slot_and_topology_rpc_forwards(self):
        self.process.stdout.feed_data(b'{"event":"hid_state","args":[{"ls_x":0.33}]}\n{"event":"hid_state","args":[{"ls_x":1.0}]}\n')
        await asyncio.sleep(.02)
        hid_calls = [c for c in self.decky.emit.await_args_list if c.args[0] == 'hid_state']
        self.assertTrue(hid_calls)
        self.assertEqual(hid_calls[-1].args[1], {'ls_x': 1.0})
        self.decky.emit.side_effect = RuntimeError('hid disconnected')
        self.process.stdout.feed_data(b'{"event":"hid_state","args":[{"ls_x":0.0}]}\n')
        await asyncio.sleep(.02)
        self.decky.emit.side_effect = None
        res = await self.plugin.get_hardware_topology(refresh=True)
        self.assertIsInstance(res, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'get_hardware_topology')
        self.assertEqual(self.process.requests[-1]['params'], {'refresh': True})
        hw = await self.plugin.set_hid_watch(enabled=True)
        self.assertIsInstance(hw, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'set_hid_watch')
        self.assertEqual(self.process.requests[-1]['params'], {'enabled': True})
        hw2 = await self.plugin.set_hid_watch(enabled=True, haptics=False)
        self.assertIsInstance(hw2, dict)
        self.assertEqual(self.process.requests[-1]['params'], {'enabled': True, 'haptics': False})
        self.process.stdout.feed_data(b'{"event":"gamepad_state","args":[{"device_id":"deck:hidraw2","buttons":1}]}\n')
        await asyncio.sleep(.02)
        gp_calls = [c for c in self.decky.emit.await_args_list if c.args[0] == 'gamepad_state']
        self.assertTrue(gp_calls)
        self.assertEqual(gp_calls[-1].args[1]['device_id'], 'deck:hidraw2')
        self.decky.emit.side_effect = RuntimeError('gamepad disconnected')
        self.process.stdout.feed_data(b'{"event":"gamepad_state","args":[{"device_id":"deck:hidraw2","buttons":0}]}\n')
        await asyncio.sleep(.02)
        self.decky.emit.side_effect = None
        gl = await self.plugin.list_gamepads()
        self.assertIsInstance(gl, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'list_gamepads')
        gt = await self.plugin.set_gamepad_test(enabled=True, device_id='deck:hidraw2')
        self.assertIsInstance(gt, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'set_gamepad_test')
        self.assertEqual(self.process.requests[-1]['params'], {'enabled': True, 'device_id': 'deck:hidraw2'})
        gt_off = await self.plugin.set_gamepad_test(enabled=False)
        self.assertIsInstance(gt_off, dict)
        self.assertEqual(self.process.requests[-1]['params'], {'enabled': False})
        gr = await self.plugin.trigger_gamepad_rumble('deck:hidraw2', left=0.5, right=0.25, duration_ms=200)
        self.assertIsInstance(gr, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'trigger_gamepad_rumble')
        self.assertEqual(self.process.requests[-1]['params'], {'device_id': 'deck:hidraw2', 'left': 0.5, 'right': 0.25, 'duration_ms': 200})
        gf = await self.plugin.set_gamepad_feature('evdev:event2', 'lightbar', {'r': 56, 'g': 189, 'b': 248})
        self.assertIsInstance(gf, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'set_gamepad_feature')
        self.assertEqual(self.process.requests[-1]['params'], {'device_id': 'evdev:event2', 'feature': 'lightbar', 'params': {'r': 56, 'g': 189, 'b': 248}})
        dr = await self.plugin.generate_diagnostic_report(locale='zh-cn', frontend_context={'route': 'settings'})
        self.assertIsInstance(dr, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'generate_diagnostic_report')
        self.assertEqual(self.process.requests[-1]['params']['locale'], 'zh-cn')
        self.assertEqual(self.process.requests[-1]['params']['frontend_context'], {'route': 'settings'})
        self.assertIn('decky_version', self.process.requests[-1]['params']['host_diagnostics'])
        ds = await self.plugin.start_diagnostic_share(ttl_seconds=300, locale='zh-cn')
        self.assertIsInstance(ds, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'start_diagnostic_share')
        self.assertEqual(self.process.requests[-1]['params']['ttl_seconds'], 300)
        self.assertEqual(self.process.requests[-1]['params']['locale'], 'zh-cn')
        self.assertIn('stderr_tail', self.process.requests[-1]['params']['host_diagnostics'])
        dst = await self.plugin.get_diagnostic_share_status()
        self.assertIsInstance(dst, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'get_diagnostic_share_status')
        dstop = await self.plugin.stop_diagnostic_share()
        self.assertIsInstance(dstop, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'stop_diagnostic_share')
        dup = await self.plugin.upload_diagnostic_report(category='hardware', locale='zh-cn', frontend_context={'route': 'settings'})
        self.assertIsInstance(dup, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'upload_diagnostic_report')
        self.assertEqual(self.process.requests[-1]['params']['category'], 'hardware')
        self.assertEqual(self.process.requests[-1]['params']['locale'], 'zh-cn')
        ts = await self.plugin.get_usage_telemetry_status()
        self.assertIsInstance(ts, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'get_usage_telemetry_status')
        ts_off = await self.plugin.set_usage_telemetry_enabled(False)
        self.assertIsInstance(ts_off, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'set_usage_telemetry_enabled')
        self.assertEqual(self.process.requests[-1]['params'], {'enabled': False})
        us = await self.plugin.get_update_status()
        self.assertIsInstance(us, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'get_update_status')
        uc = await self.plugin.check_for_updates(force=True)
        self.assertIsInstance(uc, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'check_for_updates')
        self.assertEqual(self.process.requests[-1]['params'], {'force': True})
        um = await self.plugin.set_update_mirror('https://mirror.example.com')
        self.assertIsInstance(um, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'set_update_mirror')
        self.assertEqual(self.process.requests[-1]['params'], {'mirror_prefix': 'https://mirror.example.com'})
        up = await self.plugin.prepare_native_install()
        self.assertIsInstance(up, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'prepare_native_install')
        ui = await self.plugin.install_update()
        self.assertIsInstance(ui, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'install_update')
        ur = await self.plugin.restart_plugin_loader()
        self.assertIsInstance(ur, dict)
        self.assertEqual(self.process.requests[-1]['method'], 'restart_plugin_loader')

    async def test_incomplete_json_and_event_frames_are_transport_failures(self):
        self.process.stdout.feed_data(b'{"event":"invalid-event","args":[]}\n')
        await asyncio.sleep(.01)
        self.assertIn('Invalid.*event'.split('.*')[0], self.plugin._transport_error)
    async def test_unload_during_process_creation_waits_for_startup_and_reaps_child(self):
        plugin = self.module.Plugin()
        plugin._command = lambda: (['owned-delayed-startup'], {})
        process = Process()
        entered, release = asyncio.Event(), asyncio.Event()
        async def delayed_spawn(*args, **kwargs):
            entered.set()
            await release.wait()
            return process
        with patch.object(self.module.asyncio, 'create_subprocess_exec', delayed_spawn):
            startup = asyncio.create_task(plugin._main())
            await entered.wait()
            unload = asyncio.create_task(plugin._unload())
            await asyncio.sleep(0)
            await asyncio.sleep(0)
            closed_before_spawn = plugin._close_task.done()
            release.set()
            await startup
            await unload
        try:
            self.assertFalse(closed_before_spawn, 'Cleanup finished before its child existed')
            self.assertEqual(process.returncode, 0)
            self.assertIsNone(plugin._process)
        finally:
            if process.returncode is None:
                await plugin._close_native()
    async def test_cancelling_one_unload_waiter_does_not_cancel_shared_cleanup(self):
        entered, release = asyncio.Event(), asyncio.Event()
        close = self.plugin._close_native
        async def delayed_close():
            entered.set()
            await release.wait()
            await close()
        self.plugin._close_native = delayed_close
        first = asyncio.create_task(self.plugin._unload())
        await entered.wait()
        first.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await first
        second = asyncio.create_task(self.plugin._unload())
        release.set()
        await second
        self.assertEqual(self.process.returncode, 0)
        self.assertIsNone(self.plugin._process)
    async def test_cancel_during_spawn_reaps_child_created_after_cancellation(self):
        plugin = self.module.Plugin()
        plugin._command = lambda: (['owned-delayed-startup'], {})
        process = Process()
        entered, release = asyncio.Event(), asyncio.Event()

        async def delayed_spawn(*args, **kwargs):
            entered.set()
            await release.wait()
            return process

        with patch.object(self.module.asyncio, 'create_subprocess_exec', delayed_spawn):
            startup = asyncio.create_task(plugin._main())
            await asyncio.wait_for(entered.wait(), 1)
            startup.cancel()
            await asyncio.sleep(0)
            returned_before_spawn = startup.done()
            release.set()
            with self.assertRaises(asyncio.CancelledError):
                await asyncio.wait_for(startup, 1)
        self.assertFalse(returned_before_spawn, 'Startup cancellation abandoned the in-flight spawn')
        self.assertEqual(process.returncode, 0)
        self.assertIsNone(plugin._process)
        self.assertEqual([request['method'] for request in process.requests], ['shutdown'])

    async def test_cancel_during_identity_handshake_reaps_without_unload(self):
        plugin = self.module.Plugin()
        plugin._command = lambda: (['owned-handshake'], {})
        process = Process()
        entered = asyncio.Event()

        def write(frame):
            if json.loads(frame)['method'] == 'get_backend_info':
                process.respond = False
                process.write(frame)
                entered.set()
            else:
                process.respond = True
                process.write(frame)

        process.stdin.write = write
        with patch.object(self.module.asyncio, 'create_subprocess_exec', AsyncMock(return_value=process)):
            startup = asyncio.create_task(plugin._main())
            try:
                await asyncio.wait_for(entered.wait(), 1)
                startup.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await asyncio.wait_for(startup, 1)
                self.assertEqual(process.returncode, 0, 'Startup cancellation left the native child running')
                self.assertIsNone(plugin._process)
                self.assertTrue(plugin._ready.is_set())
                self.assertTrue(plugin._reader.done() and plugin._stderr.done() and plugin._emitter.done())
                self.assertFalse(plugin._pending)
                with self.assertRaisesRegex(RuntimeError, 'startup cancelled'):
                    await plugin.get_snapshot()
                await plugin._unload()
                self.assertEqual([request['method'] for request in process.requests], ['get_backend_info', 'shutdown'])
            finally:
                if process.returncode is None:
                    process.exit(0)
                    await plugin._unload()

    async def test_startup_failure_closes_owned_native_process(self):
        plugin = self.module.Plugin(); plugin._command = Mock(side_effect=OSError('candidate unavailable'))
        await plugin._main()
        self.assertIn('candidate unavailable', plugin._failure); self.assertTrue(plugin._ready.is_set())
        self.assertIsNone(plugin._process)
        await plugin._unload()

    async def test_set_ui_active_forwards_owner_and_active(self):
        plugin = self.module.Plugin()
        plugin._command = lambda: (['owned-ui-lease'], {})
        process = Process()
        with patch.object(self.module.asyncio, 'create_subprocess_exec', AsyncMock(return_value=process)):
            await plugin._main()
            try:
                await plugin.set_ui_active('qam', True)
                await plugin.set_ui_active('fullpage', False)
                await plugin.set_ui_active()
            finally:
                await plugin._unload()
        lease_calls = [req for req in process.requests if req['method'] == 'set_ui_active']
        self.assertEqual(
            [req['params'] for req in lease_calls],
            [
                {'owner': 'qam', 'active': True},
                {'owner': 'fullpage', 'active': False},
                {'owner': 'default', 'active': True},
            ],
        )

    async def test_ha_mqtt_rpc_forwarding(self):
        plugin = self.module.Plugin()
        plugin._call = AsyncMock(side_effect=[
            {"state": "disabled", "connected": False},
            {"state": "disabled", "config": {"host": "192.168.1.10"}},
            {"ok": True, "latency_ms": 4, "error": None, "broker": "192.168.1.10:1883"},
        ])
        st = await plugin.get_ha_mqtt_status()
        self.assertEqual(st["state"], "disabled")
        cfg = await plugin.set_ha_mqtt_config({"host": "192.168.1.10", "port": 1883})
        self.assertEqual(cfg["config"]["host"], "192.168.1.10")
        res = await plugin.test_ha_mqtt_connection({"host": "192.168.1.10", "port": 1883})
        self.assertTrue(res["ok"])
        self.assertEqual(plugin._call.await_args_list[0].args, ("get_ha_mqtt_status",))
        self.assertEqual(plugin._call.await_args_list[1].args, ("set_ha_mqtt_config",))
        self.assertEqual(plugin._call.await_args_list[1].kwargs, {"host": "192.168.1.10", "port": 1883})
        self.assertEqual(plugin._call.await_args_list[2].args, ("test_ha_mqtt_connection",))
        self.assertEqual(plugin._call.await_args_list[2].kwargs, {"host": "192.168.1.10", "port": 1883})
