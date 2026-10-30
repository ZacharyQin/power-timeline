"""Destructive storage operations run only against owned temporary fixtures."""
import asyncio
import base64
import fcntl
import hashlib
import importlib.util
import json
import sqlite3
import sys
import tempfile
import threading
import types
import unittest
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from py_modules.data_storage import CATEGORIES, DataStorage
from py_modules.battery_health import BatteryHealth
from py_modules.game_icons import GameIcons
from py_modules.recorder import Recorder
from py_modules.storage import Storage
from py_modules.storage_operations import StorageOperations, NAME as OPERATIONS_FILE
from test_recorder import sample, game


class DataStorageTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.runtime, self.settings = self.root / "data", self.root / "settings"
        self.runtime.mkdir(); self.settings.mkdir()
        self.manager = DataStorage(self.runtime, self.settings)

    def put(self, name, count):
        p = self.runtime / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"x" * count)
        return p

    def test_all_categories_sidecars_unknown_files_and_separate_settings_sum_once(self):
        self.put("timeline.sqlite3", 100)
        self.put("timeline.sqlite3-wal", 20)
        self.put("timeline.sqlite3-shm", 10)
        self.put("battery-health.sqlite3", 30)
        self.put("battery-health.sqlite3-journal", 3)
        self.put("game-icons.sqlite3", 40)
        self.put("timeline.pre-typed-123.sqlite3", 50)
        self.put(".typed-migration-old/legacy.sqlite3", 5)
        self.put("sailing/settings.json", 6)
        self.put("other.log", 7)
        self.put("timeline.lock", 0)
        (self.settings / "settings.json").write_bytes(b"123456789")
        usage = self.manager.usage()
        expected = dict(history=130, health=33, icons=40, backups=55, settings=22)
        self.assertEqual({c["id"]: c["bytes"] for c in usage["categories"]}, expected)
        self.assertEqual(usage["total_bytes"], sum(expected.values()))
        self.assertAlmostEqual(sum(c["percent"] for c in usage["categories"]), 100)
        self.assertEqual(DataStorage(self.runtime).usage()["total_bytes"], usage["total_bytes"] - 9)

    def test_empty_storage_has_five_zero_percentages(self):
        self.assertEqual(self.manager.usage()["total_bytes"], 0)
        self.assertTrue(all(c["percent"] == 0 for c in self.manager.usage()["categories"]))
        self.assertEqual(len(self.manager.usage()["categories"]), 5)

    def test_category_clear_does_not_remove_other_files_or_external_artwork(self):
        history = self.put("timeline.sqlite3", 100)
        backup = self.put("timeline.pre-typed-123.sqlite3", 50)
        health = self.put("battery-health.sqlite3", 20)
        outside = self.root / "steam-original.png"; outside.write_bytes(b"original")
        self.assertEqual(self.manager.clear({"backups"}), 50)
        self.assertFalse(backup.exists())
        self.assertTrue(history.exists() and health.exists() and outside.exists())

    def test_linked_files_and_directories_are_never_followed_or_cleared(self):
        outside = self.root / "foreign"; outside.mkdir()
        foreign = outside / "saved.json"; foreign.write_bytes(b"protected")
        (self.runtime / "linked").symlink_to(outside, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "linked"):
            self.manager.clear({"settings"})
        self.assertEqual(foreign.read_bytes(), b"protected")
        (self.runtime / "linked").unlink()
        (self.runtime / "battery-health.sqlite3").symlink_to(foreign)
        with self.assertRaisesRegex(ValueError, "linked"):
            self.manager.clear({"health"})
        self.assertEqual(foreign.read_bytes(), b"protected")
        with self.assertRaises(ValueError):
            DataStorage(self.runtime, self.runtime / "nested")
        linked_root = self.root / "linked-root"; linked_root.symlink_to(outside, target_is_directory=True)
        with self.assertRaises(OSError):
            DataStorage(linked_root).clear({"settings"})

    def test_all_clear_preserves_lock_inodes(self):
        locks = [self.put(name, 0) for name in ("timeline.lock", "sailing/owner.lock", "sailing/hardware.lock")]
        before = [p.stat().st_ino for p in locks]
        self.put("sailing/settings.json", 10)
        self.manager.clear(set(CATEGORIES))
        self.assertEqual([p.stat().st_ino for p in locks], before)
        self.assertEqual(self.manager.usage()["total_bytes"], 0)

    def test_charge_recovery_and_external_owner_are_preserved(self):
        record = self.put("sailing/recovery.json", 0)
        record.write_text(json.dumps({"active": True}))
        with self.assertRaisesRegex(RuntimeError, "pending"):
            self.manager.ensure_charge_inactive()
        record.write_text(json.dumps({"active": False}))
        self.manager.ensure_charge_inactive()
        owner = self.runtime / "sailing/owner.lock"
        with owner.open("a+b") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaisesRegex(RuntimeError, "in use"):
                with self.manager.settings_guard():
                    self.fail("must not acquire another owner's settings")
        self.assertTrue(record.exists())

    def test_mounted_subtree_is_rejected_before_any_file_removal(self):
        self.put("timeline.sqlite3", 20)
        foreign = self.put("mounted/foreign.sqlite3", 40)
        def mount_id(fd):
            return 2 if __import__("os").readlink(f"/proc/self/fd/{fd}").endswith("/mounted") else 1
        with patch.object(DataStorage, "_mount_id", side_effect=mount_id):
            with self.assertRaisesRegex(ValueError, "Mounted"):
                self.manager.clear(set(CATEGORIES))
        self.assertEqual(foreign.read_bytes(), b"x" * 40)
        self.assertTrue((self.runtime / "timeline.sqlite3").exists())

    def test_parent_alias_cannot_double_count_or_clear_nested_settings(self):
        alias = self.root / "alias"; alias.symlink_to(self.root, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "separate"):
            DataStorage(self.runtime, alias / "data")
        with self.assertRaisesRegex(ValueError, "separate"):
            DataStorage(self.runtime, alias / "data/nested")

    def test_unverifiable_mount_boundary_closes_its_directory_fd(self):
        import os
        before = len(os.listdir("/proc/self/fd"))
        with patch.object(DataStorage, "_mount_id", side_effect=RuntimeError("missing mount identity")):
            with self.assertRaisesRegex(RuntimeError, "mount identity"):
                self.manager.usage()
        self.assertEqual(len(os.listdir("/proc/self/fd")), before)

    def test_history_reset_keeps_exclusive_owner_and_reclaims_file_capacity(self):
        recorder = Recorder(self.runtime)
        recorder.start()
        self.addCleanup(recorder.close)
        for tick in range(200): recorder.ingest(sample(tick), [game()], {})
        before = recorder.storage.size()
        inode = (self.runtime / "timeline.lock").stat().st_ino
        recorder.db = recorder.storage.reset()
        self.assertLess(recorder.storage.size(), before)
        self.assertEqual(recorder.storage.connection.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 0)
        contender = Storage(self.runtime, 256 * 1024 * 1024)
        with self.assertRaises(BlockingIOError): contender.open()
        self.assertEqual((self.runtime / "timeline.lock").stat().st_ino, inode)
        self.assertEqual(recorder.storage.connection.execute("PRAGMA quick_check").fetchone()[0], "ok")


class ClearLifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        folder = tempfile.TemporaryDirectory(); self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        runtime, settings = self.root / "data", self.root / "settings"
        settings.mkdir(); (settings / "settings.json").write_text('{"custom":true}')
        spec = importlib.util.spec_from_file_location("storage_test_plugin", Path(__file__).resolve().parent / "reference_backend.py")
        module = importlib.util.module_from_spec(spec)
        self.decky = types.SimpleNamespace(logger=Mock(), emit=AsyncMock())
        with patch.dict(sys.modules, {"decky": self.decky}): spec.loader.exec_module(module)
        p = self.plugin = module.Plugin()
        p._ready = asyncio.Event(); p._ready.set()
        p._stopping = False; p._failure = None; p._health_error = None
        p._history_lock = asyncio.Lock(); p._clear_lock = asyncio.Lock(); p._storage_locks = {}; p._clear_jobs = {}
        p._recorder = Recorder(runtime); p._recorder.start()
        p._data_storage = DataStorage(runtime, settings)
        for tick in range(3): p._recorder.ingest(sample(tick), [game()], {})
        p._game_icons = GameIcons(self.root / "steam", runtime)
        p._game_icons.remember("10", "1", "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nicon-data").decode())
        self.battery = self.root / "BAT1"; self.battery.mkdir()
        (self.battery / "charge_full").write_text("4800000")
        (self.battery / "charge_full_design").write_text("5000000")
        p._battery_health = BatteryHealth(runtime)
        p._battery_health.record(self.battery, 1793145600)
        p._telemetry = types.SimpleNamespace(batteries=[])
        self.backup = runtime / "timeline.pre-typed-123.sqlite3"; self.backup.write_bytes(b"backup" * 200)
        p._sailing = None; p._flow_snapshot = None; p._power_info = Mock()
        p._task = None; p._health_task = None
        p._tracker = Mock(name_revision=0)
        p._tracker.scan.return_value = [game()]
        p._tracker.resolve_names.return_value = [game()]
        p._power_flow = Mock(); p._power_flow.read.return_value = (sample(500), None)
        p._attribution = Mock()
        self.allow_sampling = asyncio.Event()
        real_record_loop = p._record_loop
        async def controlled_record_loop():
            await self.allow_sampling.wait()
            await real_record_loop()
        p._record_loop = controlled_record_loop

    async def asyncTearDown(self):
        p = self.plugin; p._stopping = True
        tasks = [t for t in (p._task, p._health_task) if t is not None]
        tasks += [job for _, job in p._clear_jobs.values() if not job.done()]
        for task in tasks: task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        p._recorder.close()

    def digest(self, path): return hashlib.sha256(path.read_bytes()).hexdigest()
    async def clear(self, category, operation=None):
        return await self.plugin.clear_storage(category, True, operation or str(uuid.uuid4()))

    async def test_confirmation_category_and_operation_are_required(self):
        for args in (("all", False, str(uuid.uuid4())), ("../foreign", True, str(uuid.uuid4())), ("all", True, "bad-id")):
            with self.assertRaises(ValueError): await self.plugin.clear_storage(*args)
        self.assertEqual(self.plugin._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 3)

    async def test_history_clear_changes_epoch_keeps_other_categories_and_resumes_real_sampler(self):
        p = self.plugin; runtime = p._data_storage.runtime
        other = {name: self.digest(runtime / name) for name in ("battery-health.sqlite3", "game-icons.sqlite3", self.backup.name)}
        old_epoch = p._recorder.epoch
        old_session = p._recorder.game_history("10")["sessions"][0]["session_id"]
        result = await self.clear("history")
        self.assertNotEqual(old_epoch, result["snapshot"]["epoch"])
        self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 0)
        self.assertEqual({name: self.digest(runtime / name) for name in other}, other)
        recorded = asyncio.Event()
        async def emitted(name, *args):
            if name == "snapshot_changed": recorded.set()
        self.decky.emit.side_effect = emitted
        self.allow_sampling.set()
        await asyncio.wait_for(recorded.wait(), 3)
        self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 1)
        self.assertNotEqual(p._recorder.game_history("10")["sessions"][0]["session_id"], old_session)
        self.assertEqual(p._recorder.status, "recording")

    async def test_single_health_icons_backups_and_settings_do_not_touch_history(self):
        p = self.plugin; path = p._recorder.storage.path
        history = self.digest(path)
        for category in ("health", "icons", "backups", "settings"):
            await self.clear(category)
            self.assertEqual(self.digest(path), history)
            self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 3)
        self.assertEqual(p._battery_health.history(), [])
        self.assertEqual(p._game_icons.read("10", "1", cache_only=True)["source"], None)
        p._game_icons.remember("10", "1", "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nnew-icon").decode())
        self.assertTrue(p._game_icons.read("10", "1", cache_only=True)["cached"])

    async def test_all_clear_replays_same_operation_once_and_keeps_recording_owner(self):
        p = self.plugin; operation = str(uuid.uuid4())
        result = await self.clear("all", operation)
        self.assertEqual(set(result["categories"]), set(CATEGORIES))
        self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 0)
        self.assertFalse(self.backup.exists())
        self.assertEqual(p._battery_health.history(), [])
        self.assertEqual({c["id"]: c["bytes"] for c in result["usage"]["categories"] if c["id"] not in ("history", "settings")}, dict(health=0, icons=0, backups=0))
        self.assertTrue((p._data_storage.runtime / OPERATIONS_FILE).exists())
        self.assertEqual(result["state"], "completed")
        p._recorder.ingest(sample(800), [game()], {})
        replay = await self.clear("all", operation)
        self.assertEqual(result["operation_id"], replay["operation_id"])
        self.assertEqual(replay["state"], "completed")
        self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 1)
        with self.assertRaises(ValueError): await self.clear("history", operation)
        self.assertEqual(p._recorder.db.execute("PRAGMA quick_check").fetchone()[0], "ok")

    async def test_clear_waits_for_cancelled_icon_rpc_worker_and_survives_caller_disconnect(self):
        p = self.plugin
        entered = asyncio.Event(); release = threading.Event(); loop = asyncio.get_running_loop()
        def write_icon():
            loop.call_soon_threadsafe(entered.set)
            if not release.wait(5): raise RuntimeError("test worker not released")
            p._game_icons.remember("10", "1", "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nin-flight").decode())
        writer = asyncio.create_task(p._storage_worker("icons", write_icon))
        await asyncio.wait_for(entered.wait(), 2)
        writer.cancel()
        with self.assertRaises(asyncio.CancelledError): await writer
        operation = str(uuid.uuid4())
        caller = asyncio.create_task(self.clear("icons", operation))
        try:
            await asyncio.sleep(0)
            caller.cancel()
            with self.assertRaises(asyncio.CancelledError): await caller
        finally:
            release.set()
        result = await asyncio.wait_for(self.clear("icons", operation), 3)
        self.assertEqual(next(c["bytes"] for c in result["usage"]["categories"] if c["id"] == "icons"), 0)
        self.assertFalse(p._game_icons.cache_path.exists())

    async def test_pending_charge_recovery_prevents_all_clear_without_mutating_history(self):
        p = self.plugin; runtime = p._data_storage.runtime
        sailing = runtime / "sailing"; sailing.mkdir()
        (sailing / "recovery.json").write_text('{"active":true}')
        before = self.digest(p._recorder.storage.path)
        result = await self.clear("all")
        self.assertEqual(result["state"], "failed")
        self.assertIn("pending", result["error"])
        self.assertEqual(self.digest(p._recorder.storage.path), before)
        self.assertTrue(self.backup.exists())
        self.assertTrue((sailing / "recovery.json").exists())

    async def test_startup_uses_same_canonical_root_for_recorder_and_inventory(self):
        alias = self.root / "parent-alias"; alias.symlink_to(self.root, target_is_directory=True)
        other = type(self.plugin)()
        with patch.dict("os.environ", {"DECKY_PLUGIN_RUNTIME_DIR": str(alias / "data"), "DECKY_PLUGIN_SETTINGS_DIR": str(alias / "settings")}):
            await other._main()  # Existing fixture owns history, so initialization stops before hardware services.
        self.assertEqual(other._data_storage.runtime, self.plugin._data_storage.runtime)
        self.assertEqual(other._recorder.storage.directory, self.plugin._data_storage.runtime)
        self.assertEqual(other._recorder.status, "error")
        self.assertGreater((await other.get_storage_usage())["total_bytes"], 0)
        other._recorder.close()

    async def test_startup_database_failure_still_allows_inventory_and_explicit_history_reset(self):
        p = self.plugin
        p._recorder.close()
        with sqlite3.connect(p._data_storage.runtime / "timeline.sqlite3") as db:
            db.execute("PRAGMA user_version=999")
        p._recorder = Recorder(p._data_storage.runtime)
        with self.assertRaisesRegex(RuntimeError, "unsupported"):
            p._recorder.start()
        p._failure = "unsupported history schema version: 999"
        self.assertGreater((await p.get_storage_usage())["total_bytes"], 0)
        await self.clear("history")
        self.assertEqual(p._recorder.status, "recording")
        self.assertIsNone(p._failure)
        self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 0)

    async def test_failed_charge_restoration_aborts_without_deleting_other_data(self):
        p = self.plugin
        before = self.digest(p._recorder.storage.path)
        p._sailing = types.SimpleNamespace(lock=asyncio.Lock(), orphan=None,
            _release=AsyncMock(side_effect=RuntimeError("restoration failed")))
        result = await self.clear("all")
        self.assertEqual(result["state"], "failed")
        self.assertIn("restoration failed", result["error"])
        self.assertEqual(self.digest(p._recorder.storage.path), before)
        self.assertTrue(self.backup.exists())
        self.assertEqual(len(p._battery_health.history()), 1)

    async def test_history_clear_waits_for_reader_even_after_reader_rpc_cancellation(self):
        p = self.plugin
        entered = asyncio.Event(); release = threading.Event(); loop = asyncio.get_running_loop()
        def query(reader):
            loop.call_soon_threadsafe(entered.set)
            if not release.wait(5): raise RuntimeError("reader not released")
            return reader.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0]
        reader = asyncio.create_task(p._query_history(query))
        await asyncio.wait_for(entered.wait(), 2)
        reader.cancel()
        with self.assertRaises(asyncio.CancelledError): await reader
        clear = asyncio.create_task(self.clear("history"))
        try:
            await asyncio.sleep(0)
            self.assertFalse(clear.done())
            self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 3)
        finally:
            release.set()
        await asyncio.wait_for(clear, 3)
        self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 0)

    async def test_permissions_are_prepared_before_old_history_is_closed(self):
        p = self.plugin; before = self.digest(p._recorder.storage.path)
        with patch("py_modules.storage.os.fchmod", side_effect=OSError("injected chmod failure")):
            result = await self.clear("history")
        self.assertEqual(result["state"], "partial")
        self.assertIn("chmod", result["error"])
        self.assertEqual(self.digest(p._recorder.storage.path), before)
        self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 3)
        self.assertEqual((await p.get_snapshot())["status"], "recording")
        self.assertIsNone(result["report_error"])

    async def test_ownership_prepare_failure_keeps_old_connection_readable(self):
        p = self.plugin; before = self.digest(p._recorder.storage.path)
        with patch("py_modules.storage.os.geteuid", return_value=0), patch("py_modules.storage.os.fchown", side_effect=OSError("injected chown failure")):
            result = await self.clear("history")
        self.assertEqual(result["state"], "partial")
        self.assertEqual(self.digest(p._recorder.storage.path), before)
        self.assertEqual((await p.get_snapshot())["status"], "recording")
        self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 3)

    async def assert_failed_recorder_is_not_rescheduled(self, result):
        p = self.plugin
        self.assertEqual(result["state"], "partial")
        self.assertEqual((await p.get_snapshot())["status"], "error")
        self.assertIsNone(p._recorder.db)
        self.assertIsNone(p._task)
        self.assertIsNone(result["report_error"])
        self.assertTrue(any(args.args[0] == "storage_changed" and args.args[1]["state"] == "partial" for args in self.decky.emit.await_args_list))

    async def test_failure_after_reopening_cannot_restart_a_closed_old_recorder(self):
        p = self.plugin; reset = p._recorder.storage.reset
        def fail_after_reset():
            reset()
            raise OSError("injected post-reopen failure")
        with patch.object(p._recorder.storage, "reset", side_effect=fail_after_reset):
            result = await self.clear("history")
        await self.assert_failed_recorder_is_not_rescheduled(result)
        recovered = await self.clear("history")
        self.assertEqual(recovered["state"], "completed")
        self.assertEqual(p._recorder.status, "recording")

    async def test_failure_reopening_new_history_leaves_a_safe_error_snapshot(self):
        p = self.plugin
        with patch.object(p._recorder.storage, "open", side_effect=OSError("injected open failure")):
            result = await self.clear("history")
        await self.assert_failed_recorder_is_not_rescheduled(result)

    async def test_failure_syncing_cutover_directory_leaves_a_safe_error_snapshot(self):
        p = self.plugin; sync = p._recorder.storage._sync
        def fail_directory(path):
            if path == p._data_storage.runtime: raise OSError("injected cutover sync failure")
            return sync(path)
        with patch.object(p._recorder.storage, "_sync", side_effect=fail_directory):
            result = await self.clear("history")
        await self.assert_failed_recorder_is_not_rescheduled(result)

    async def test_failed_atomic_replace_preserves_old_file_and_stops_closed_recorder(self):
        p = self.plugin; before = self.digest(p._recorder.storage.path)
        replace = __import__("os").replace
        def fail_database(source, target, *args, **kwargs):
            if target == p._recorder.storage.path: raise OSError("injected replace failure")
            return replace(source, target, *args, **kwargs)
        with patch("py_modules.storage.os.replace", side_effect=fail_database):
            result = await self.clear("history")
        await self.assert_failed_recorder_is_not_rescheduled(result)
        self.assertEqual(self.digest(p._recorder.storage.path), before)

    async def test_durable_receipt_reconciles_without_events_or_repeating_deletion(self):
        p = self.plugin; operation = str(uuid.uuid4())
        self.decky.emit.side_effect = RuntimeError("frontend disconnected")
        result = await self.clear("all", operation)
        p._recorder.ingest(sample(900), [game()], {})
        p._clear_jobs.clear()
        p._operations = StorageOperations(p._data_storage.runtime)
        reconciled = await p.get_storage_operation(operation)
        self.assertEqual(reconciled["state"], "completed")
        self.assertEqual(reconciled["operation_id"], result["operation_id"])
        replayed = await self.clear("all", operation)
        self.assertEqual(replayed["state"], "completed")
        self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 1)
        receipt = (p._data_storage.runtime / OPERATIONS_FILE).read_text()
        self.assertNotIn("Game 10", receipt)
        self.assertNotIn("system_w", receipt)

    async def test_interrupted_receipt_is_reported_and_never_reexecuted(self):
        p = self.plugin; operation = str(uuid.uuid4())
        ledger = p._storage_operations()
        ledger.begin(operation, "all"); ledger.affect(operation, {"settings"})
        p._operations = StorageOperations(p._data_storage.runtime)
        result = await self.clear("all", operation)
        self.assertEqual(result["state"], "interrupted")
        self.assertEqual(result["categories"], ["settings"])
        self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 3)
        self.assertTrue(self.backup.exists())

    async def test_partial_failure_has_a_durable_receipt_and_frontend_notification(self):
        p = self.plugin; remove = p._data_storage.clear
        def partly_delete(categories):
            remove({"health"})
            raise OSError("injected partial removal failure")
        with patch.object(p._data_storage, "clear", side_effect=partly_delete):
            result = await self.clear("all")
        self.assertEqual(result["state"], "partial")
        self.assertEqual(result["completed_categories"], ["history"])
        self.assertEqual(p._battery_health.history(), [])
        self.assertTrue(self.backup.exists() and p._game_icons.cache_path.exists())
        self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 0)
        self.assertTrue(any(args.args[0] == "storage_changed" and args.args[1]["state"] == "partial" for args in self.decky.emit.await_args_list))
        self.assertEqual(StorageOperations(p._data_storage.runtime).get(result["operation_id"])["state"], "partial")

    async def test_receipt_write_failure_cannot_start_deletion(self):
        p = self.plugin; before = self.digest(p._recorder.storage.path)
        with patch.object(p._storage_operations(), "_save", side_effect=OSError("receipt disk full")):
            result = await self.clear("all")
        self.assertEqual(result["state"], "failed")
        self.assertEqual(result["categories"], [])
        self.assertEqual(self.digest(p._recorder.storage.path), before)
        self.assertTrue(self.backup.exists())

    async def test_settings_restore_active_charge_before_removal_and_preserve_native_preferences(self):
        p = self.plugin; folder = p._data_storage.runtime / "sailing"; folder.mkdir()
        record = folder / "recovery.json"; record.write_text('{"active":true}')
        saved = folder / "settings.json"; saved.write_text('{"enabled":true}')
        native = {"enabled": True, "limit": 80}
        controller = types.SimpleNamespace(lock=asyncio.Lock(), orphan=None, native=native,
            config={"enabled": True, "delta": 12, "upper": 80, "phase": "charging"},
            legacy_lower=None, paused=False, error=None, last_supply="external", _publish=AsyncMock())
        async def restore(): record.write_text('{"active":false}')
        controller._release = AsyncMock(side_effect=restore)
        p._sailing = controller
        await self.clear("settings")
        controller._release.assert_awaited_once()
        self.assertFalse(controller.config["enabled"])
        self.assertEqual(controller.config["delta"], 10)
        self.assertEqual(controller.native, native)
        self.assertFalse(saved.exists() or record.exists())
        self.assertEqual(p._recorder.db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 3)


if __name__ == "__main__": unittest.main()
