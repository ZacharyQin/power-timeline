"""Decky backend: one recorder independent of UI visibility."""

import asyncio
import contextlib
import json
import os
import sqlite3
import sys
import time
import uuid
from pathlib import Path

import decky

# Loader adds py_modules, not the plugin root, to its sandbox import path.
sys.path.insert(0, str(Path(__file__).resolve().parent))

from py_modules.data_storage import CATEGORIES, DataStorage
from py_modules.storage_operations import StorageOperations
from py_modules.attribution import Attribution
from py_modules.battery_health import BatteryHealth
from py_modules.games import GameTracker
from py_modules.game_icons import GameIcons
from py_modules.recorder import Recorder, discontinuity
from py_modules.telemetry import Telemetry
from py_modules.power_info import PowerInfo
from py_modules.power_flow import PowerFlow
from py_modules.sailing import SailingController
from py_modules.fan_control import FanController


class Plugin:
    async def _main(self):
        self._ready = asyncio.Event()
        self._task = None
        self._health_task = None
        self._battery_health = None
        self._health_error = None
        self._stopping = False
        self._history_lock = asyncio.Lock()
        self._storage_locks = {}
        self._clear_lock = asyncio.Lock()
        self._clear_jobs = {}
        self._failure = None
        self._recorder = None
        self._tracker = None
        self._telemetry = None
        self._attribution = None
        self._game_icons = None
        self._power_info = None
        self._power_flow = None
        self._flow_snapshot = None
        self._sailing = None
        self._sailing_error = None
        self._fan = None
        self._fan_error = None
        try:
            runtime = os.environ.get("DECKY_PLUGIN_RUNTIME_DIR")
            if not runtime:
                raise RuntimeError("DECKY_PLUGIN_RUNTIME_DIR is unavailable")
            self._data_storage = DataStorage(runtime, os.environ.get("DECKY_PLUGIN_SETTINGS_DIR"))
            recorder = Recorder(self._data_storage.runtime)
            self._recorder = recorder
            self._operations = StorageOperations(self._data_storage.runtime)
            recorder.start()
            self._prepare_sampler()
            self._task = asyncio.create_task(self._record_loop())
            self._health_task = asyncio.create_task(self._record_health_loop())
            decky.logger.info("Power Timeline recorder started")
            try:
                self._sailing = SailingController(self._data_storage.runtime / "sailing", self._telemetry, self._emit_sailing)
                await self._sailing.start()
            except Exception as exc:
                self._sailing_error = str(exc)
                if self._sailing is not None:
                    await self._sailing.close()
                    self._sailing = None
                decky.logger.exception("Sailing Mode startup failed; recording remains active")
            try:
                self._fan = FanController()
                await self._fan.start()
            except Exception as exc:
                self._fan_error = str(exc)
                if self._fan is not None:
                    try:
                        await self._fan.close()
                    except Exception:
                        decky.logger.exception("Fan startup recovery remains incomplete")
                    self._fan = None
                decky.logger.exception("Fan control startup failed; recording remains active")
        except Exception as exc:
            self._failure = str(exc)
            decky.logger.exception("Power Timeline startup failed")
        finally:
            self._ready.set()

    def _prepare_sampler(self):
        runtime = self._recorder.storage.directory
        if self._tracker is None:
            self._tracker = GameTracker()
        if self._game_icons is None:
            self._game_icons = GameIcons(self._tracker.steam_root, runtime)
        if self._telemetry is None:
            self._telemetry = Telemetry()
        if self._power_info is None:
            self._power_info = PowerInfo(self._telemetry)
        if self._power_flow is None:
            self._power_flow = PowerFlow(self._telemetry)
        if self._attribution is None:
            self._attribution = Attribution()
        if self._battery_health is None:
            self._battery_health = BatteryHealth(runtime)

    async def _record_loop(self):
        previous, previous_games = None, []
        names_revision = -1
        try:
            while not self._stopping:
                began = time.monotonic()
                sample, flow = self._power_flow.read()
                games = self._tracker.scan()
                estimates = {}
                if previous is not None and discontinuity(previous, sample) is None:
                    estimates = self._attribution.between(previous, sample, previous_games, games)
                try:
                    if self._tracker.name_revision != names_revision:
                        self._recorder.observe_games(self._tracker.resolve_names(self._recorder.names))
                        names_revision = self._tracker.name_revision
                    self._recorder.ingest(sample, games, estimates)
                except sqlite3.OperationalError as exc:
                    if exc.sqlite_errorcode != sqlite3.SQLITE_BUSY and "locked" not in str(exc).lower():
                        raise
                    decky.logger.warning("Power Timeline sample skipped; database is locked")
                    await asyncio.sleep(max(0.05, 1.0 - (time.monotonic() - began)))
                    continue
                self._flow_snapshot = flow
                previous, previous_games = sample, games
                try:
                    await decky.emit("snapshot_changed", await self.get_snapshot())
                except Exception:
                    # A disconnected frontend must not cancel the persistent sampler.
                    decky.logger.warning("Power Timeline frontend event unavailable")
                await asyncio.sleep(max(0.05, 1.0 - (time.monotonic() - began)))
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self._failure = str(exc)
            decky.logger.exception("Power Timeline recording stopped")
            self._recorder.fail(self._failure)
            self._failure = self._recorder.error or self._failure
            try:
                await decky.emit("snapshot_changed", await self.get_snapshot())
            except Exception:
                pass

    async def _record_health_loop(self):
        while not self._stopping:
            batteries = self._telemetry.batteries
            battery = batteries[0] if len(batteries) == 1 else None
            worker = asyncio.create_task(self._storage_worker("health", self._battery_health.record, battery, time.time()))
            try:
                # Drain an in-flight write before unload releases recorder ownership.
                await asyncio.shield(worker)
                self._health_error = None
            except asyncio.CancelledError:
                await asyncio.gather(worker, return_exceptions=True)
                raise
            except Exception as exc:
                self._health_error = str(exc)
                decky.logger.exception("Battery health history update failed; power recording remains active")
            await asyncio.sleep(60)

    async def get_battery_health(self):
        await self._require_recorder()
        if self._battery_health is None:
            raise RuntimeError("Battery health history is unavailable")
        points = await self._storage_worker("health", self._battery_health.history)
        return {"points": points, "error": self._health_error}

    async def _storage_worker(self, category, operation, *args):
        locks = getattr(self, "_storage_locks", None)
        if locks is None:
            locks = self._storage_locks = {}
        lock = locks.setdefault(category, asyncio.Lock())
        await lock.acquire()
        worker = asyncio.create_task(asyncio.to_thread(operation, *args))

        def finished(task):
            lock.release()
            if not task.cancelled():
                task.exception()
        worker.add_done_callback(finished)
        return await asyncio.shield(worker)

    async def get_storage_usage(self):
        await self._require_recorder()
        return await self._storage_worker("inventory", self._data_storage.usage)

    def _storage_operations(self):
        if getattr(self, "_operations", None) is None:
            self._operations = StorageOperations(self._data_storage.runtime)
        return self._operations

    async def _operation_result(self, record):
        result = dict(record)
        result.update(usage=None, snapshot=None, report_error=None)
        try:
            result["usage"] = await self.get_storage_usage()
            result["snapshot"] = await self.get_snapshot()
        except Exception as exc:
            result["report_error"] = str(exc)
        return result

    async def get_storage_operation(self, operation_id):
        await self._require_recorder()
        try:
            operation_id = str(uuid.UUID(operation_id))
        except (ValueError, TypeError, AttributeError) as exc:
            raise ValueError("Invalid storage operation ID") from exc
        record = self._storage_operations().get(operation_id)
        return await self._operation_result(record) if record else None

    async def clear_storage(self, category, confirmed=False, operation_id=None):
        await self._require_recorder()
        if type(category) is not str or category not in (*CATEGORIES, "all"):
            raise ValueError("Unknown storage category")
        if confirmed is not True:
            raise ValueError("Storage removal requires confirmation")
        if not isinstance(operation_id, str):
            raise ValueError("Storage removal requires an operation ID")
        try:
            operation_id = str(uuid.UUID(operation_id))
        except ValueError as exc:
            raise ValueError("Invalid storage operation ID") from exc
        if self._stopping:
            raise RuntimeError("Power Timeline is stopping")
        previous = self._clear_jobs.get(operation_id)
        if previous is not None:
            if previous[0] != category:
                raise ValueError("Storage operation ID already belongs to another category")
            record = await asyncio.shield(previous[1])
            return await self._operation_result(record)
        saved = self._storage_operations().get(operation_id)
        if saved is not None:
            if saved["category"] != category:
                raise ValueError("Storage operation ID already belongs to another category")
            return await self._operation_result(saved)
        for key, (_, job) in list(self._clear_jobs.items()):
            if len(self._clear_jobs) < 16:
                break
            if job.done():
                del self._clear_jobs[key]
        if len(self._clear_jobs) >= 16:
            raise RuntimeError("Too many storage operations")
        job = asyncio.create_task(self._clear_storage_now(category, operation_id))
        self._clear_jobs[operation_id] = (category, job)
        job.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)
        record = await asyncio.shield(job)
        return await self._operation_result(record)

    async def _clear_storage_now(self, category, operation_id):
        categories = set(CATEGORIES) if category == "all" else {category}
        record_paused = health_paused = False
        operations = self._storage_operations()
        async with self._clear_lock:
            if self._stopping:
                raise RuntimeError("Power Timeline is stopping")
            try:
                operations.begin(operation_id, category)
                async with contextlib.AsyncExitStack() as stack:
                    sailing = self._sailing if "settings" in categories else None
                    if sailing is not None:
                        await stack.enter_async_context(sailing.lock)
                        if sailing.orphan is not None:
                            raise RuntimeError("Charge restoration is pending; retain settings until restoration completes")
                    elif "settings" in categories:
                        stack.enter_context(self._data_storage.settings_guard())
                    await asyncio.to_thread(self._data_storage.preflight, categories)
                    for selected, name in (("history", "_task"), ("health", "_health_task")):
                        if selected not in categories:
                            continue
                        task = getattr(self, name, None)
                        if selected == "history":
                            record_paused = True
                        else:
                            health_paused = True
                        if task is not None:
                            task.cancel()
                            await asyncio.gather(task, return_exceptions=True)
                    if "history" in categories:
                        await stack.enter_async_context(self._history_lock)
                    for name in ("inventory", *sorted(categories & {"health", "icons"})):
                        lock = self._storage_locks.setdefault(name, asyncio.Lock())
                        await stack.enter_async_context(lock)
                    if self._stopping:
                        raise RuntimeError("Power Timeline is stopping")
                    if sailing is not None:
                        await sailing._release()
                        operations.affect(operation_id, {"settings"})
                        sailing.config = {"enabled": False, "delta": 10, "upper": None, "phase": "waiting"}
                        sailing.legacy_lower = None
                        sailing.paused = False
                        sailing.error = None
                        sailing.last_supply = None
                    if "settings" in categories:
                        await asyncio.to_thread(self._data_storage.ensure_charge_inactive)
                    if "history" in categories:
                        operations.affect(operation_id, {"history"})
                        original = self._recorder
                        original.storage.reset()
                        fresh = Recorder(original.storage.directory, original.sample_interval, original.storage.max_bytes)
                        fresh.storage = original.storage
                        fresh.start()
                        self._recorder = fresh
                        self._failure = None
                        try:
                            self._prepare_sampler()
                        except Exception as exc:
                            fresh.fail(str(exc))
                            self._failure = str(exc)
                            raise
                        operations.completed(operation_id, {"history"})
                    remaining = categories - {"history"}
                    if remaining:
                        operations.affect(operation_id, remaining)
                        await asyncio.to_thread(self._data_storage.clear, remaining)
                        operations.completed(operation_id, remaining)
                    if "health" in categories:
                        self._health_error = None
                    if sailing is not None:
                        await sailing._publish()
                operations.finish(operation_id)
            except Exception as exc:
                recorder = self._recorder
                if record_paused and (recorder.storage.connection is None or recorder.db is not recorder.storage.connection):
                    failed = Recorder(recorder.storage.directory, recorder.sample_interval, recorder.storage.max_bytes)
                    failed.storage = recorder.storage
                    failed.fail(str(exc))
                    self._recorder = failed
                    self._failure = str(exc)
                try:
                    operations.finish(operation_id, exc)
                except Exception:
                    decky.logger.exception("Storage operation receipt could not be persisted")
            finally:
                if not self._stopping:
                    if record_paused and self._recorder.status == "recording":
                        self._task = asyncio.create_task(self._record_loop())
                    if (health_paused or self._health_task is None) and self._battery_health is not None:
                        self._health_task = asyncio.create_task(self._record_health_loop())
            record = operations.get(operation_id)
            result = await self._operation_result(record)
            try:
                await decky.emit("storage_changed", result)
            except Exception:
                decky.logger.warning("Storage operation finished; frontend notification unavailable")
            return record

    async def _require_recorder(self):
        ready = getattr(self, "_ready", None)
        if ready is None:
            raise RuntimeError("Power Timeline is starting")
        await ready.wait()
        if self._recorder is None:
            raise RuntimeError(self._failure or "Power Timeline is unavailable")
        return self._recorder

    async def get_snapshot(self):
        recorder = await self._require_recorder()
        result = recorder.snapshot()
        result["power_flow"] = self._flow_snapshot
        if self._failure:
            result["status"] = "error"
            result["error"] = self._failure
        return result

    async def get_power_info(self, refresh_contract=True):
        recorder = await self._require_recorder()
        result = await self._power_info.read(refresh_contract)
        result["last_charge"] = recorder.charging.status(time.time(), result["battery"]["state"], recorder.status == "recording")
        return result

    async def _query_history(self, query, *args):
        await self._require_recorder()
        await self._history_lock.acquire()
        recorder = self._recorder
        if self._stopping:
            self._history_lock.release()
            raise RuntimeError("Power Timeline is stopping")
        worker = asyncio.create_task(asyncio.to_thread(recorder.read_history, query, *args))

        def finished(task):
            self._history_lock.release()
            if not task.cancelled():
                task.exception()  # Also consume errors if the RPC caller has disconnected.

        worker.add_done_callback(finished)
        # Caller cancellation must not release the lock while its worker still runs.
        return await asyncio.shield(worker)

    async def get_timeline(self, start, end, max_points=600, bucket_seconds=None):
        return await self._query_history(Recorder.timeline, start, end, max_points, bucket_seconds)

    async def get_game_history(self, game_id=None, start=None, end=None,
                               metric="system", sort="recent", offset=0, limit=50):
        return await self._query_history(Recorder.game_history, game_id, start, end, metric, sort, offset, limit)

    async def get_session_detail(self, session_id, max_points=600):
        return await self._query_history(Recorder.session_detail, session_id, max_points)

    async def get_game_icon(self, app_id, account_id, revision=None, cache_only=False):
        await self._require_recorder()
        return await self._storage_worker("icons", self._game_icons.read, app_id, account_id, revision, cache_only)

    async def remember_game_icon(self, app_id, account_id, source):
        await self._require_recorder()
        return await self._storage_worker("icons", self._game_icons.remember, app_id, account_id, source)

    async def observe_games(self, games, source="", observed_at=0):
        recorder = await self._require_recorder()
        if not isinstance(games, list) or len(games) > 128:
            raise ValueError("games must be a bounded list")
        self._tracker.observe_names(games)
        recorder.observe_games(games)
        return {"accepted": True}

    async def _emit_sailing(self, state):
        try:
            await decky.emit("sailing_changed", state)
        except Exception:
            decky.logger.warning("Sailing Mode frontend event unavailable")

    async def _require_sailing(self):
        await self._require_recorder()
        if self._sailing is None:
            raise RuntimeError(self._sailing_error or "Sailing Mode is unavailable")
        return self._sailing

    async def get_sailing_status(self):
        return (await self._require_sailing()).snapshot()

    async def update_native_charge_settings(self, enabled, limit):
        return await (await self._require_sailing()).update_native(enabled, limit)

    async def set_sailing_mode(self, enabled, delta_percent=10):
        return await (await self._require_sailing()).set_mode(enabled, delta_percent)

    async def get_open_source_notices(self):
        path = Path(__file__).resolve().parent / "dist" / "notices.json"
        return json.loads(await asyncio.to_thread(path.read_text, encoding="utf-8"))

    async def get_fan_status(self):
        await self._require_recorder()
        if self._fan is not None:
            return await self._fan.status()
        return {"available": False, "mode": None, "phase": "unavailable",
                "target_rpm": None, "actual_rpm": None, "fault": None,
                "original_mode": None, "reason": "monitor_failed",
                "error": self._fan_error or "Fan control is unavailable", "updated_at": time.time()}

    async def set_fan_mode(self, mode):
        await self._require_recorder()
        if self._fan is None:
            raise RuntimeError(self._fan_error or "Fan control is unavailable")
        return await self._fan.set_mode(mode)

    async def _unload(self):
        self._stopping = True
        jobs = [job for _, job in getattr(self, "_clear_jobs", {}).values() if not job.done()]
        if jobs:
            await asyncio.gather(*jobs, return_exceptions=True)
        fan = getattr(self, "_fan", None)
        if fan is not None:
            try:
                await fan.close()
            except Exception:
                decky.logger.exception("Fan restoration failed during unload; independent recovery remains available")
        sailing = getattr(self, "_sailing", None)
        if sailing is not None:
            try:
                await sailing.close()
            except Exception:
                decky.logger.exception("Sailing Mode restoration failed during unload")
        for task in (getattr(self, "_task", None), getattr(self, "_health_task", None)):
            if task:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        history_lock = getattr(self, "_history_lock", None)
        if history_lock is not None:
            async with history_lock:
                pass  # Drain the active reader before releasing recorder ownership.
        power_flow = getattr(self, "_power_flow", None)
        if power_flow:
            power_flow.close()
        power_info = getattr(self, "_power_info", None)
        if power_info:
            await power_info.close()
        recorder = getattr(self, "_recorder", None)
        if recorder:
            recorder.close()
        decky.logger.info("Power Timeline recorder stopped")
