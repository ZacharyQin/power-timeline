"""Thin Decky host: bounded native IPC and events; business state belongs to Rust."""
import asyncio
import contextlib
import json
import os
from pathlib import Path
import stat

import decky

MAX_FRAME = 32 * 1024 * 1024
MAX_PENDING = 128
RPC_TIMEOUT = 35


class Plugin:
    def _command(self):
        root = Path(__file__).resolve().parent
        executable = root / "bin" / "power-timeline-core"
        info = executable.stat()
        if not stat.S_ISREG(info.st_mode) or not os.access(executable, os.X_OK):
            raise RuntimeError("Power Timeline Rust backend is not executable")
        runtime = os.environ.get("DECKY_PLUGIN_RUNTIME_DIR")
        if not runtime:
            raise RuntimeError("DECKY_PLUGIN_RUNTIME_DIR is unavailable")
        home = Path(os.environ.get("DECKY_USER_HOME") or Path.home())
        arguments = [str(executable), "--runtime-dir", runtime, "--plugin-root", str(root),
                     "--steam-root", str(home / ".steam/steam")]
        settings = os.environ.get("DECKY_PLUGIN_SETTINGS_DIR")
        if settings:
            arguments.extend(("--settings-dir", settings))
        environment = os.environ.copy()
        original = environment.pop("LD_LIBRARY_PATH_ORIG", None)
        if original is None:
            environment.pop("LD_LIBRARY_PATH", None)
        else:
            environment["LD_LIBRARY_PATH"] = original
        environment.pop("PYTHONHOME", None)
        environment.pop("PYTHONPATH", None)
        return arguments, environment

    def _validate_identity(self, identity):
        if (not isinstance(identity, dict) or identity.get("protocol") != 1
                or identity.get("backend") != "rust" or identity.get("version") != "0.7.0-rc.3"
                or identity.get("fixture") is not False):
            raise RuntimeError("Power Timeline Rust backend identity mismatch")

    async def _main(self):
        self._ready = asyncio.Event()
        self._process = None
        self._reader = self._stderr = self._emitter = self._hid_emitter = self._gamepad_emitter = None
        self._pending = {}
        self._sequence = 0
        self._write_lock = asyncio.Lock()
        self._senders = set()
        self._events = asyncio.Queue(maxsize=128)
        self._latest_hid = None
        self._hid_ready = asyncio.Event()
        self._latest_gamepad = None
        self._gamepad_ready = asyncio.Event()
        self._failure = self._transport_error = self._close_error = None
        self._stopping = False
        self._close_task = None
        self._stderr_tail = b""
        spawn = cleanup = None
        try:
            arguments, environment = self._command()
            # Cancellation must not lose the handle to a child still being created.
            spawn = asyncio.create_task(self._spawn_native(arguments, environment))
            await asyncio.shield(spawn)
            identity = await self._request("get_backend_info")
            self._validate_identity(identity)
            decky.logger.info("Power Timeline Rust backend started")
        except (Exception, asyncio.CancelledError) as exc:
            cancelled = isinstance(exc, asyncio.CancelledError)
            self._failure = "Power Timeline Rust backend startup cancelled" if cancelled else str(exc)
            self._stopping = True
            if not cancelled:
                decky.logger.exception("Power Timeline Rust backend startup failed")
            cleanup = asyncio.create_task(self._cleanup_startup(spawn))
            await asyncio.shield(cleanup)
            if cancelled:
                raise
        finally:
            if cleanup is None:
                self._ready.set()

    async def _spawn_native(self, arguments, environment):
        self._process = await asyncio.create_subprocess_exec(
            *arguments, stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            env=environment, start_new_session=True, close_fds=True,
            limit=MAX_FRAME + 1)
        self._reader = asyncio.create_task(self._read_responses())
        self._stderr = asyncio.create_task(self._read_stderr())
        self._emitter = asyncio.create_task(self._emit_events())
        self._hid_emitter = asyncio.create_task(self._emit_hid_events())
        self._gamepad_emitter = asyncio.create_task(self._emit_gamepad_events())

    async def _cleanup_startup(self, spawn):
        try:
            if spawn is not None:
                with contextlib.suppress(Exception):
                    await spawn
            await self._close_native()
        except Exception:
            decky.logger.exception("Power Timeline Rust startup cleanup failed")
        finally:
            # Unload and waiting RPCs must join this shutdown attempt before continuing.
            self._ready.set()

    @staticmethod
    def _consume(future):
        if not future.cancelled():
            future.exception()

    async def _request(self, method, **parameters):
        process = self._process
        if self._transport_error:
            raise RuntimeError(self._transport_error)
        if process is None or process.returncode is not None:
            raise RuntimeError("Power Timeline Rust backend is unavailable")
        if len(self._pending) >= MAX_PENDING:
            raise RuntimeError("Too many pending Power Timeline requests")
        self._sequence += 1
        identity = self._sequence
        body = json.dumps({"id": identity, "method": method, "params": parameters},
                          separators=(",", ":"), allow_nan=False).encode() + b"\n"
        if len(body) > MAX_FRAME:
            raise ValueError("Power Timeline request exceeds frame limit")
        future = asyncio.get_running_loop().create_future()
        future.add_done_callback(self._consume)
        self._pending[identity] = future
        sender = asyncio.create_task(self._send_request(process, body, identity, future))
        self._senders.add(sender)
        sender.add_done_callback(self._senders.discard)
        sender.add_done_callback(self._consume)
        await asyncio.shield(sender)
        # A disconnected caller must not cancel a destructive native operation.
        # Its ID stays registered until its actual response or transport failure.
        try:
            return await asyncio.wait_for(asyncio.shield(future), RPC_TIMEOUT)
        except asyncio.TimeoutError as exc:
            raise RuntimeError("Power Timeline Rust request timed out") from exc

    async def _send_request(self, process, body, identity, future):
        try:
            async with self._write_lock:
                if process.returncode is not None:
                    raise RuntimeError("Power Timeline Rust backend exited")
                process.stdin.write(body)
                await asyncio.wait_for(process.stdin.drain(), RPC_TIMEOUT)
        except Exception as exc:
            self._pending.pop(identity, None)
            if not future.done():
                future.set_exception(exc)
            raise

    async def _call(self, method, **parameters):
        ready = getattr(self, "_ready", None)
        if ready is None:
            raise RuntimeError("Power Timeline is starting")
        await ready.wait()
        if self._failure:
            raise RuntimeError(self._failure)
        if self._stopping:
            raise RuntimeError("Power Timeline is stopping")
        return await self._request(method, **parameters)

    async def _read_responses(self):
        problem = None
        try:
            while True:
                line = await self._process.stdout.readline()
                if not line:
                    if not self._stopping:
                        raise RuntimeError("Power Timeline Rust backend closed its response stream")
                    break
                if len(line) > MAX_FRAME or not line.endswith(b"\n"):
                    raise RuntimeError("Invalid Power Timeline response frame")
                message = json.loads(line)
                if not isinstance(message, dict):
                    raise RuntimeError("Invalid Power Timeline response")
                if "event" in message:
                    name, arguments = message.get("event"), message.get("args")
                    if not isinstance(arguments, list):
                        raise RuntimeError("Invalid Power Timeline event")
                    if name in ("snapshot_changed", "sailing_changed", "storage_changed"):
                        if self._events.full():
                            self._events.get_nowait()
                        self._events.put_nowait((name, arguments))
                    elif name == "hid_state":
                        self._latest_hid = arguments
                        self._hid_ready.set()
                    elif name == "gamepad_state":
                        self._latest_gamepad = arguments
                        self._gamepad_ready.set()
                    else:
                        raise RuntimeError("Invalid Power Timeline event")
                    continue
                identity = message.get("id")
                if type(identity) is not int or identity not in self._pending:
                    raise RuntimeError("Unknown Power Timeline response ID")
                future = self._pending[identity]
                if "error" in message:
                    failure = message["error"]
                    if not isinstance(failure, dict) or not isinstance(failure.get("message"), str):
                        raise RuntimeError("Invalid Power Timeline backend error")
                    self._pending.pop(identity)
                    future.set_exception(RuntimeError(failure["message"]))
                elif "result" in message:
                    self._pending.pop(identity)
                    future.set_result(message["result"])
                else:
                    raise RuntimeError("Incomplete Power Timeline response")
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            problem = str(exc)
            self._transport_error = problem
        finally:
            if self._pending:
                problem = problem or "Power Timeline Rust backend stopped before responding"
                for future in self._pending.values():
                    if not future.done():
                        future.set_exception(RuntimeError(problem))
                self._pending.clear()

    async def _read_stderr(self):
        while True:
            body = await self._process.stderr.read(8192)
            if not body:
                return
            self._stderr_tail = (self._stderr_tail + body)[-32768:]

    async def _emit_events(self):
        while True:
            name, arguments = await self._events.get()
            try:
                await decky.emit(name, *arguments)
            except Exception:
                decky.logger.warning("Power Timeline frontend event unavailable")

    async def _emit_hid_events(self):
        while True:
            await self._hid_ready.wait()
            self._hid_ready.clear()
            arguments = self._latest_hid
            self._latest_hid = None
            if arguments is None:
                continue
            try:
                await decky.emit("hid_state", *arguments)
            except Exception:
                decky.logger.warning("Power Timeline frontend HID event unavailable")

    async def _emit_gamepad_events(self):
        while True:
            await self._gamepad_ready.wait()
            self._gamepad_ready.clear()
            arguments = self._latest_gamepad
            self._latest_gamepad = None
            if arguments is None:
                continue
            try:
                await decky.emit("gamepad_state", *arguments)
            except Exception:
                decky.logger.warning("Power Timeline frontend gamepad event unavailable")

    async def _close_native(self):
        process = self._process
        if process is None:
            return
        problem = self._transport_error
        forced = False
        try:
            if process.returncode is None and not problem:
                try:
                    result = await self._request("shutdown")
                    if result != {"stopped": True}:
                        raise RuntimeError("Invalid Rust shutdown response")
                except Exception as exc:
                    problem = str(exc)
        finally:
            if process.stdin:
                process.stdin.close()
            try:
                await asyncio.wait_for(asyncio.shield(process.wait()), 5)
            except asyncio.TimeoutError:
                forced = True
                if process.returncode is None:
                    process.terminate()
                try:
                    await asyncio.wait_for(asyncio.shield(process.wait()), 3)
                except asyncio.TimeoutError:
                    if process.returncode is None:
                        process.kill()
                    await process.wait()
            for task in (self._reader, self._stderr):
                if task is not None:
                    await task
            for task in (self._emitter, self._hid_emitter, self._gamepad_emitter):
                if task is not None:
                    task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await task
        if forced:
            problem = problem or "Power Timeline Rust backend required forced termination"
        if process.returncode != 0:
            problem = problem or f"Power Timeline Rust backend exited with {process.returncode}"
        problem = problem or self._transport_error
        if problem:
            self._close_error = problem
            raise RuntimeError(problem)
        self._process = None

    async def _close_after_startup(self):
        # A spawn can finish after unload begins. Startup owns failure cleanup;
        # unload must join it before deciding that there is no child to reap.
        ready = getattr(self, "_ready", None)
        if ready is not None:
            await ready.wait()
        await self._close_native()

    async def _unload(self):
        task = getattr(self, "_close_task", None)
        if task is None:
            self._stopping = True
            task = self._close_task = asyncio.create_task(self._close_after_startup())
        await asyncio.shield(task)
        decky.logger.info("Power Timeline Rust backend stopped")

    async def get_snapshot(self):
        return await self._call("get_snapshot")

    async def set_ui_active(self, owner: str = "default", active: bool = True):
        return await self._call("set_ui_active", owner=owner, active=bool(active))

    async def get_power_info(self, refresh_contract=True):
        return await self._call("get_power_info", refresh_contract=refresh_contract)

    async def get_hardware_topology(self, refresh=False):
        return await self._call("get_hardware_topology", refresh=refresh)

    async def set_hid_watch(self, enabled=False, haptics=None):
        if haptics is None:
            return await self._call("set_hid_watch", enabled=enabled)
        return await self._call("set_hid_watch", enabled=enabled, haptics=bool(haptics))

    async def list_gamepads(self):
        return await self._call("list_gamepads")

    async def set_gamepad_test(self, enabled=False, device_id=None):
        if device_id is None:
            return await self._call("set_gamepad_test", enabled=enabled)
        return await self._call("set_gamepad_test", enabled=enabled, device_id=device_id)

    async def trigger_gamepad_rumble(self, device_id, left=0.0, right=0.0, duration_ms=280):
        return await self._call(
            "trigger_gamepad_rumble",
            device_id=device_id,
            left=float(left),
            right=float(right),
            duration_ms=int(duration_ms),
        )

    async def set_gamepad_feature(self, device_id, feature, params=None):
        return await self._call(
            "set_gamepad_feature",
            device_id=device_id,
            feature=str(feature),
            params=params if isinstance(params, dict) else {},
        )

    async def get_timeline(self, start, end, max_points=600, bucket_seconds=None, include_temperatures=False):
        return await self._call("get_timeline", start=start, end=end, max_points=max_points,
                                bucket_seconds=bucket_seconds, include_temperatures=include_temperatures)

    async def get_game_history(self, game_id=None, start=None, end=None, metric="system", sort="recent", offset=0, limit=50):
        return await self._call("get_game_history", game_id=game_id, start=start, end=end, metric=metric, sort=sort, offset=offset, limit=limit)

    async def get_session_detail(self, session_id, max_points=600):
        return await self._call("get_session_detail", session_id=session_id, max_points=max_points)

    async def get_game_icon(self, app_id, account_id, revision=None, cache_only=False):
        return await self._call("get_game_icon", app_id=app_id, account_id=account_id, revision=revision, cache_only=cache_only)

    async def remember_game_icon(self, app_id, account_id, source):
        try:
            return await self._call("remember_game_icon", app_id=app_id, account_id=account_id, source=source)
        except RuntimeError as exc:
            msg = str(exc)
            if isinstance(source, str) and any(
                tok in msg.lower()
                for tok in (
                    "curl:",
                    "unsupported game icon source",
                    "not an image",
                    "does not match its image type",
                    "exceeds the size limit",
                    "icon archive queue is full",
                )
            ):
                return {"stored": False, "skipped": True, "reason": msg}
            raise

    async def observe_games(self, games, source="", observed_at=0):
        return await self._call("observe_games", games=games, source=source, observed_at=observed_at)

    async def get_battery_health(self):
        return await self._call("get_battery_health")

    async def get_storage_usage(self):
        return await self._call("get_storage_usage")

    async def get_storage_operation(self, operation_id):
        return await self._call("get_storage_operation", operation_id=operation_id)

    async def clear_storage(self, category, confirmed=False, operation_id=None):
        return await self._call("clear_storage", category=category, confirmed=confirmed, operation_id=operation_id)

    async def get_sailing_status(self):
        return await self._call("get_sailing_status")

    async def update_native_charge_settings(self, enabled, limit):
        return await self._call("update_native_charge_settings", enabled=enabled, limit=limit)

    async def set_sailing_mode(self, enabled, delta_percent=10):
        return await self._call("set_sailing_mode", enabled=enabled, delta_percent=delta_percent)

    async def get_fan_status(self):
        return await self._call("get_fan_status")

    async def set_fan_mode(self, mode):
        return await self._call("set_fan_mode", mode=mode)

    async def get_mango_hud_studio(self):
        return await self._call("get_mango_hud_studio")

    async def set_mango_hud_studio(self, config=None):
        payload = config if isinstance(config, dict) else {}
        return await self._call("set_mango_hud_studio", config=payload)

    async def reset_mango_hud_studio(self):
        return await self._call("reset_mango_hud_studio")

    async def get_ha_mqtt_status(self):
        return await self._call("get_ha_mqtt_status")

    async def set_ha_mqtt_config(self, config=None):
        payload = config if isinstance(config, dict) else {}
        return await self._call("set_ha_mqtt_config", **payload)

    async def test_ha_mqtt_connection(self, config=None):
        payload = config if isinstance(config, dict) else {}
        return await self._call("test_ha_mqtt_connection", **payload)

    async def get_open_source_notices(self):
        return await self._call("get_open_source_notices")


    def _host_diagnostics(self):
        tail_raw = getattr(self, "_stderr_tail", b"") or b""
        lines = [line[:160] for line in tail_raw.decode("utf-8", errors="replace").splitlines()[-16:] if line.strip()]
        proc = getattr(self, "_process", None)
        return {
            "decky_version": os.environ.get("DECKY_VERSION") or getattr(decky, "DECKY_VERSION", None) or "unknown",
            "failure": getattr(self, "_failure", None),
            "transport_error": getattr(self, "_transport_error", None),
            "close_error": getattr(self, "_close_error", None),
            "process_alive": bool(proc is not None and proc.returncode is None),
            "returncode": proc.returncode if proc is not None else None,
            "stderr_tail": lines,
        }

    async def generate_diagnostic_report(self, locale="en", frontend_context=None):
        return await self._call(
            "generate_diagnostic_report",
            locale=str(locale or "en"),
            frontend_context=frontend_context if isinstance(frontend_context, dict) else None,
            host_diagnostics=self._host_diagnostics(),
        )

    async def start_diagnostic_share(self, ttl_seconds=600, locale="en", frontend_context=None):
        return await self._call(
            "start_diagnostic_share",
            ttl_seconds=int(ttl_seconds),
            locale=str(locale or "en"),
            frontend_context=frontend_context if isinstance(frontend_context, dict) else None,
            host_diagnostics=self._host_diagnostics(),
        )

    async def stop_diagnostic_share(self):
        return await self._call("stop_diagnostic_share")

    async def get_diagnostic_share_status(self):
        return await self._call("get_diagnostic_share_status")

    async def upload_diagnostic_report(self, category="general", locale="en", frontend_context=None):
        return await self._call(
            "upload_diagnostic_report",
            category=str(category or "general"),
            locale=str(locale or "en"),
            frontend_context=frontend_context if isinstance(frontend_context, dict) else None,
            host_diagnostics=self._host_diagnostics(),
        )

    async def get_usage_telemetry_status(self):
        return await self._call("get_usage_telemetry_status")

    async def set_usage_telemetry_enabled(self, enabled=True):
        return await self._call("set_usage_telemetry_enabled", enabled=bool(enabled))

    async def get_update_status(self):
        return await self._call("get_update_status")

    async def check_for_updates(self, force=False):
        return await self._call("check_for_updates", force=bool(force))

    async def set_update_mirror(self, mirror_prefix=""):
        return await self._call("set_update_mirror", mirror_prefix=str(mirror_prefix))

    async def prepare_native_install(self):
        return await self._call("prepare_native_install")

    async def install_update(self):
        return await self._call("install_update")

    async def restart_plugin_loader(self):
        return await self._call("restart_plugin_loader")
