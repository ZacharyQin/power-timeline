"""Failed or cancelled unloads cannot silently become successful closed fixtures."""
import asyncio
import types
import unittest
from unittest.mock import Mock
from fixtures.runtime import Runtime
from fixtures.lifecycle_contract import validate_fixture_exit


class RuntimeCloseTests(unittest.IsolatedAsyncioTestCase):
    def runtime(self, unload):
        value = object.__new__(Runtime)
        value.closed, value.close_error, value._close_task = False, None, None
        value.plugin = types.SimpleNamespace(_unload=unload)
        value.patches = Mock()
        return value

    async def test_unload_failure_is_retained_and_never_marks_closed(self):
        calls = []
        async def unload(): calls.append('unload'); raise RuntimeError('owned unload failed')
        value = self.runtime(unload)
        with self.assertRaisesRegex(RuntimeError, 'owned unload'): await value.close()
        self.assertFalse(value.closed); self.assertIsInstance(value.close_error, RuntimeError)
        value.patches.close.assert_not_called()
        with self.assertRaisesRegex(RuntimeError, 'previously failed'): await value.close()
        self.assertEqual(calls, ['unload'])

    async def test_concurrent_closes_wait_for_one_successful_unload(self):
        gate, entered = asyncio.Event(), asyncio.Event()
        calls = []
        async def unload(): calls.append('unload'); entered.set(); await gate.wait()
        value = self.runtime(unload)
        first = asyncio.create_task(value.close()); await entered.wait()
        second = asyncio.create_task(value.close())
        self.assertFalse(value.closed)
        gate.set(); await asyncio.gather(first, second)
        self.assertTrue(value.closed); self.assertEqual(calls, ['unload']); value.patches.close.assert_called_once()

    async def test_cancelling_one_caller_does_not_abandon_owned_unload(self):
        gate, entered = asyncio.Event(), asyncio.Event()
        async def unload(): entered.set(); await gate.wait()
        value = self.runtime(unload)
        caller = asyncio.create_task(value.close()); await entered.wait(); caller.cancel()
        with self.assertRaises(asyncio.CancelledError): await caller
        self.assertFalse(value.closed); self.assertFalse(value._close_task.cancelled())
        gate.set(); await value.close()
        self.assertTrue(value.closed); value.patches.close.assert_called_once()


class LifecycleReceiptTests(unittest.TestCase):
    def test_exit_receipt_requires_bound_identity_zero_exit_and_completed_cleanup(self):
        record = dict(run_id='owned', owner='a'*32, source_fingerprint='b'*64)
        metadata = dict(instance='c'*32)
        identity = dict(version=1, **record, **metadata)
        ready = dict(pid=123, supervisor_pid=456, root='/tmp/owned-fixture')
        cleanup = dict(identity, pid=123, root=ready['root'], runtime_closed=True, coverage_saved=True, root_removed=True)
        receipt = dict(identity, **ready, passed=True, observed_exit=True, exit_code=0, signal=None, forced=False, cleanup_passed=True)
        self.assertIs(validate_fixture_exit(record, metadata, ready, cleanup, receipt, False), receipt)
        for change in (dict(owner='d'*32), dict(instance='e'*32), dict(exit_code=1), dict(forced=True), dict(observed_exit=False), dict(pid=999), dict(cleanup_passed=False)):
            with self.subTest(change=change), self.assertRaises(ValueError): validate_fixture_exit(record, metadata, ready, cleanup, dict(receipt, **change), False)
        with self.assertRaises(ValueError): validate_fixture_exit(record, metadata, ready, dict(cleanup, runtime_closed=False), receipt, False)
        with self.assertRaises(ValueError): validate_fixture_exit(record, metadata, ready, cleanup, receipt, True)


if __name__ == '__main__': unittest.main()
