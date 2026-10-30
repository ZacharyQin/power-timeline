"""Real standalone worker lifecycle with owned hardware and fake OS peers."""
import asyncio
import json
from pathlib import Path
import tempfile
import time
import types
import unittest
from unittest.mock import AsyncMock, patch
from fixtures.runtime import AsyncBoundary, FixtureFanSystem
from fixtures.scenarios import filesystem
from py_modules import fan_worker as worker


class FanWorkerLifecycleTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        sysroot, _, _ = filesystem(self.root)
        self.hardware = worker.FanHardware(sysroot)
        self.peer = FixtureFanSystem(types.SimpleNamespace(hardware=lambda: self.hardware))
        self.peer.stop = asyncio.Event()
        self.peer.connect = AsyncMock()
        self.peer.closed = False
        self.peer.close = lambda: setattr(self.peer, 'closed', True)
        self.session = 'e' * 32
        self.record = {'session': self.session, 'active': False, 'available': True, 'stage': 'prepared', 'mode': None, 'phase': 'starting', 'owner_pid': 1, 'owner_start': 'fixture-only'}
        self.save()
        self.signals = []
        for stub in (patch.object(worker, 'FanSystem', lambda: self.peer), patch.object(worker, 'FanHardware', lambda: self.hardware),
                     patch.object(worker, 'owner_alive', lambda record: False),
                     patch.object(worker, 'asyncio', AsyncBoundary(get_running_loop=lambda: types.SimpleNamespace(add_signal_handler=lambda *args: self.signals.append(args))))):
            stub.start(); self.addCleanup(stub.stop)

    def save(self): worker.atomic_json(self.root / 'state.json', self.record)
    def result(self): return json.loads((self.root / 'state.json').read_text())

    async def test_dead_owner_and_bad_heartbeat_restore_before_exit(self):
        for heartbeat in (None, 'broken', {'session': self.session, 'deadline': time.monotonic() + 60}):
            with self.subTest(heartbeat=heartbeat):
                self.record.update(active=False, stage='prepared'); self.save()
                if heartbeat is not None: (self.root / 'heartbeat.json').write_text(heartbeat if isinstance(heartbeat, str) else json.dumps(heartbeat))
                await worker.run(self.root, self.session)
                self.assertEqual(self.hardware.read()['target_rpm'], 0)
                self.assertFalse(self.result()['active']); self.assertTrue(self.peer.closed)
                self.assertEqual(self.result()['reason'], 'owner_lost')

    async def test_requested_stop_still_restores_maximum_after_activation(self):
        self.peer.stop.set()
        await worker.run(self.root, self.session)
        self.assertEqual(self.hardware.read()['target_rpm'], 0)
        self.assertEqual(self.result()['mode'], 'automatic')
        self.assertEqual(len(self.signals), 2)

    async def test_cleanup_uses_real_ownership_record_and_restores_original_service(self):
        core = worker.FanSession(self.root, self.hardware, self.peer, self.record)
        await core.activate()
        self.assertEqual(self.hardware.read()['target_rpm'], 7300)
        await worker.run(self.root, self.session, cleanup=True)
        self.assertTrue(self.peer.active); self.assertFalse(self.result()['active'])
        self.assertEqual(self.hardware.read()['target_rpm'], 0)

    async def test_monitor_failure_never_claims_hardware_and_session_mismatch_is_noop(self):
        await worker.run(self.root, 'f' * 32)
        self.peer.connect.assert_not_awaited()
        self.peer.connect.side_effect = OSError('fixture DBus unavailable')
        await worker.run(self.root, self.session)
        self.assertEqual(self.result()['reason'], 'monitor_failed')
        self.assertEqual(self.hardware.read()['target_rpm'], 0)
        self.assertTrue(self.peer.closed)


if __name__ == '__main__': unittest.main()
