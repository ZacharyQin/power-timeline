"""Observed sessions and measured intervals; graphs never drive the ledger.

Semantic index:
- local: timeline-bounded-query -- Strict sample caps keep complete events/energy and break across omitted boundaries.
"""

from array import array
from contextlib import closing
from copy import copy
import math
import sqlite3
import uuid
from pathlib import Path

from .storage import (INSERT_SAMPLE, NUMERIC_FIELDS, SampleReader, Storage, StorageFullError,
                      merge_session_reasons, sample_values, set_session_reasons)

MODEL = "activity-weighted-v1"


def number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def discontinuity(previous, current, sample_interval=1.0):
    """The same continuity rule must gate estimation and measured integration."""
    dt = current["monotonic"] - previous["monotonic"]
    wall = current["timestamp"] - previous["timestamp"]
    boot = current["boottime"] - previous["boottime"]
    if dt <= 0 or wall <= 0 or boot <= 0:
        return "clock_discontinuity"
    if boot - dt > 0.5:
        return "suspend"
    if abs(wall - dt) > 2 or dt - boot > 0.5:
        return "clock_discontinuity"
    if dt > 3 * sample_interval:
        return "sampling_gap"
    return None


def validate_points(max_points):
    if isinstance(max_points, bool) or not isinstance(max_points, int) or not 2 <= max_points <= 10000:
        raise ValueError("max_points must be an integer between 2 and 10000")

PLOT_QUERY = (
    "SELECT id,timestamp,segment," + ",".join(NUMERIC_FIELDS) + ",break_reason_id "
    "FROM samples WHERE timestamp>=? AND timestamp<=? ORDER BY timestamp,id"
)


def _plot_row_key(row):
    sys_w = row["system_w"]
    apu_w = row["apu_w"]
    return (
        sys_w is not None,
        sys_w if sys_w is not None else float("-inf"),
        apu_w is not None,
        apu_w if apu_w is not None else float("-inf"),
    )


def _bucket_rows(rows, _start, bucket_seconds, strings):
    """Select fixed epoch-aligned peak-preserving bucket representatives."""
    segment, last_bucket, last_source, held = 0, None, None, None
    for row in rows:
        bucket = int(math.floor(row["timestamp"] / bucket_seconds))
        gap = last_bucket is not None and bucket > last_bucket + 1
        reason_id = row["break_reason_id"]
        reason = strings[reason_id] if reason_id is not None else None
        battery = row["battery_percent"]
        source = row["segment"]
        broken = bool(reason) or battery is None or (last_source is not None and source != last_source)
        if held is not None and (bucket != last_bucket or gap or broken):
            yield held, segment
            held = None
            if gap or broken:
                segment += 1
        if battery is not None and not reason:
            if held is None or _plot_row_key(row) >= _plot_row_key(held):
                held = row
        last_bucket, last_source = bucket, source
    if held is not None:
        yield held, segment


def _limited_points(connection, reader, rows, max_points):
    """Keep real endpoints/extrema; coarsen conservatively if boundaries exceed the budget."""
    ids, segments, guards = array("q"), array("q"), array("q")
    required, extrema, global_extrema = {0}, {}, {}
    overflow = False
    previous_segment, previous_mask, guard = None, None, 0

    def require(indices):
        nonlocal overflow
        if not overflow:
            required.update(indices)
            if len(required) > max_points:
                required.clear()
                overflow = True

    def retain_extrema():
        if not overflow:
            for low, high in extrema.values():
                require((low[1], high[1]))

    for index, (row, segment) in enumerate(rows):
        changed = index > 0 and previous_segment != segment
        if changed:
            retain_extrema()
            extrema.clear()
        mask = 0
        for bit, key in enumerate(NUMERIC_FIELDS):
            value = row[key]
            if value is None:
                mask |= 1 << bit
                continue
            for limits in (global_extrema, extrema) if not overflow else (global_extrema,):
                if key not in limits:
                    limits[key] = [(value, index), (value, index)]
                else:
                    if value < limits[key][0][0]:
                        limits[key][0] = (value, index)
                    if value > limits[key][1][0]:
                        limits[key][1] = (value, index)
        boundary = index > 0 and (changed or previous_mask != mask or row["break_reason_id"] is not None)
        if boundary:
            guard += 1
            require((index - 1, index))
        ids.append(row["id"])
        segments.append(segment)
        guards.append(guard)
        previous_segment, previous_mask = segment, mask
    count = len(ids)
    if not count:
        return []
    retain_extrema()
    require((count - 1,))
    if overflow:
        # A hard budget cannot keep every boundary. Never reconnect across an omitted one.
        required = {0, count - 1}
        for key in NUMERIC_FIELDS:
            for _, index in global_extrema.get(key, ()):
                if len(required) < max_points:
                    required.add(index)
    remaining = min(max_points, count) - len(required)
    candidates = count - len(required)
    excluded = sorted(required)
    chosen = set(required)
    offset = 0
    for slot in range(remaining):
        rank = int((slot + 0.5) * candidates / remaining)
        index = rank + offset
        while offset < len(excluded) and excluded[offset] <= index:
            offset += 1
            index = rank + offset
        chosen.add(index)
    result = []
    for index in sorted(chosen):
        row = connection.execute("SELECT * FROM samples WHERE id=?", (ids[index],)).fetchone()
        point = reader.decode(row)
        point["segment"] = guards[index] if overflow else segments[index]
        result.append(point)
    return result


def transient(exc):
    """Busy/locked writes are retried on the next sample rather than failing the recorder."""
    code = getattr(exc, "sqlite_errorcode", None)
    message = str(exc).lower()
    return ((code is not None and (code & 0xFF) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED))
            or "busy" in message or "locked" in message)


class ChargeHistory:
    """Charge boundaries come from persisted samples, never UI uptime."""
    def __init__(self, sample_interval=1.0):
        self.sample_interval = sample_interval
        self.previous = None
        self.ended = None
        self.reason = "charge_end_unobserved"

    def restore(self, connection):
        self.previous, self.ended = None, None
        self.reason = "charge_end_unobserved"
        row = connection.execute("SELECT s.id FROM samples s JOIN strings d ON d.id=s.battery_state_id "
                                 "WHERE lower(d.value)='charging' ORDER BY s.id DESC LIMIT 1").fetchone()
        query = ("SELECT s.timestamp,s.monotonic,s.boottime,d.value AS battery_state "
                 "FROM samples s JOIN strings d ON d.id=s.battery_state_id ")
        if row:
            rows = connection.execute(query + "WHERE s.id>=? ORDER BY s.id", (row["id"],))
        else:
            rows = connection.execute(query + "ORDER BY s.id DESC LIMIT 1")
        for sample in rows:
            self.observe(sample)

    def observe(self, sample):
        state = str(sample["battery_state"]).lower()
        gap = discontinuity(self.previous, sample, self.sample_interval) if self.previous is not None else None
        if state == "charging":
            self.ended = None
            self.reason = "charging"
        elif self.previous is not None and str(self.previous["battery_state"]).lower() == "charging":
            if gap is None and state in ("full", "not charging", "discharging"):
                self.ended = {"timestamp": sample["timestamp"], "boottime": sample["boottime"],
                              "uncertainty_seconds": sample["timestamp"] - self.previous["timestamp"]}
                self.reason = None
            else:
                self.reason = gap or "charge_end_unobserved"
        elif self.ended is not None:
            # Elapsed is the boottime difference from the observed end, not an integral across samples.
            # A late sample does not hide that end; suspend and clock jumps still do.
            if gap not in (None, "sampling_gap"):
                self.reason = gap
            elif state not in ("full", "not charging", "discharging"):
                self.reason = "battery_state_unknown"
        self.previous = sample

    def status(self, now, current_state, recording=True):
        state = current_state.lower()
        charging = state == "charging"
        ended = None if charging else self.ended
        reason = self.reason
        if charging:
            reason = "charging"
        elif state not in ("full", "not charging", "discharging"):
            reason = "battery_state_unknown"
        elif reason == "charging":
            reason = "charge_end_unobserved"
        elapsed = None
        if ended is not None and reason is None:
            age = now - self.previous["timestamp"]
            if not recording or age > 10:
                reason = "sampling_stale"
            elif age < 0:
                reason = "clock_discontinuity"
            else:
                elapsed = self.previous["boottime"] - ended["boottime"] + age
        return {"ended_at": ended["timestamp"] if ended else None,
                "elapsed_seconds": elapsed,
                "uncertainty_seconds": ended["uncertainty_seconds"] if ended else None,
                "reason": reason or (None if ended else "charge_end_unobserved")}


class Recorder:
    def __init__(self, runtime_dir: Path, sample_interval=1.0, max_bytes=256 * 1024 * 1024):
        if not number(sample_interval) or sample_interval <= 0:
            raise ValueError("sample_interval must be positive")
        if isinstance(max_bytes, bool) or not isinstance(max_bytes, int) or max_bytes <= 0:
            raise ValueError("max_bytes must be a positive integer")
        self.sample_interval = sample_interval
        self.storage = Storage(runtime_dir, max_bytes)
        self.db = None
        self.epoch = str(uuid.uuid4())
        self.revision = 0
        self.status = "stopped"
        self.error = None
        self.segment = 0
        self.previous = None
        self.previous_id = None
        self.active = {}
        self.names = {}
        self.latest = None
        self.charging = ChargeHistory(sample_interval)

    def start(self):
        if self.db is not None:
            raise RuntimeError("recorder already started")
        try:
            self.db = self.storage.open()
            self.storage.write(lambda: self.db.execute("UPDATE sessions SET status='interrupted', ended_at=last_seen WHERE status='active'"))
            self.segment = self.db.execute("SELECT COALESCE(MAX(segment), 0) + 1 FROM samples").fetchone()[0]
            self.names = {row["game_id"]: row["name"] for row in self.db.execute("SELECT * FROM games")}
            row = self.db.execute("SELECT * FROM samples ORDER BY id DESC LIMIT 1").fetchone()
            self.latest = SampleReader(self.db).decode(row) if row else None
            self.charging.restore(self.db)
            self.previous = None
            self.previous_id = None
            self.active = {}
            self.status, self.error = "recording", None
            self.epoch = str(uuid.uuid4())
            self.revision = 0
        except Exception as exc:
            self.db = None
            self.storage.close()
            self.status, self.error = "error", str(exc)
            raise

    def _require_db(self):
        if self.db is None:
            raise RuntimeError("recorder is not started")

    def read_history(self, query, *args):
        """Worker-owned snapshot: long reads must not pin the DELETE-journal writer."""
        self._require_db()
        reader = copy(self)
        with closing(sqlite3.connect(":memory:")) as snapshot:
            with closing(sqlite3.connect(self.storage.path.resolve().as_uri() + "?mode=ro", uri=True)) as source:
                source.backup(snapshot, pages=256)
            snapshot.row_factory = sqlite3.Row
            snapshot.execute("PRAGMA query_only=ON")
            reader.db = snapshot
            return query(reader, *args)

    def _storage_error(self, exc):
        message = ("storage-full: write cannot fit within the storage limit"
                   if isinstance(exc, StorageFullError) or getattr(exc, "sqlite_errorcode", None) == sqlite3.SQLITE_FULL
                   else str(exc))
        self.fail(message)
    def fail(self, message):
        """Stop writes without surrendering the readable ledger or ownership lock."""
        if not (self.error and self.error.startswith("storage-full")):
            self.error = str(message)
        self.status = "error"
        if self.db is not None:
            try:
                with self.db:
                    self.db.execute("UPDATE sessions SET status='interrupted', ended_at=last_seen WHERE status='active'")
            except sqlite3.Error as exc:
                # A full database may not have room even for the longer status string.
                # Query output remains interrupted; start() durably recovers these rows.
                self.error += "; interruption will be persisted on restart: " + str(exc)
        self.active = {}
        self.revision += 1


    def _retention_changed(self):
        self.names = {row["game_id"]: row["name"] for row in self.db.execute("SELECT * FROM games")}
        self.charging.restore(self.db)

    def observe_games(self, games):
        self._require_db()
        names = {}
        for game in games:
            if not isinstance(game, dict):
                raise ValueError("game observations must be objects")
            game_id, name = game.get("game_id"), game.get("name")
            if not isinstance(game_id, str) or not game_id or len(game_id) > 128:
                raise ValueError("invalid game_id")
            if not isinstance(name, str) or not name or len(name) > 512:
                raise ValueError("invalid game name")
            if self.names.get(game_id) != name:
                names[game_id] = name
        if not names:
            return
        if self.status != "recording":
            raise RuntimeError(self.error or "recording stopped")
        try:
            _, trimmed = self.storage.write(lambda: self.db.executemany(
                "INSERT INTO games VALUES (?,?) ON CONFLICT(game_id) DO UPDATE SET name=excluded.name", names.items()))
            if trimmed:
                self._retention_changed()
            self.names.update(names)
            self.revision += 1
        except sqlite3.OperationalError as exc:
            if transient(exc):
                raise
            self._storage_error(exc)
            raise
        except (sqlite3.Error, StorageFullError) as exc:
            self._storage_error(exc)
            raise

    def _normalize_sample(self, sample):
        for key in ("timestamp", "monotonic", "boottime"):
            if not number(sample.get(key)):
                raise ValueError(f"sample {key} must be finite")
        result = {key: float(sample[key]) for key in ("timestamp", "monotonic", "boottime")}
        for key in NUMERIC_FIELDS:
            value = sample.get(key)
            result[key] = float(value) if number(value) and value >= 0 else None
        if result["battery_percent"] is not None and result["battery_percent"] > 100:
            result["battery_percent"] = None
        result["supply"] = sample.get("supply") if sample.get("supply") in ("battery", "external", "unknown") else "unknown"
        result["battery_state"] = str(sample.get("battery_state", "unknown"))
        result["errors"] = {str(key): str(value) for key, value in sample.get("errors", {}).items()}
        if result["supply"] != "battery" or result["battery_state"].lower() != "discharging":
            result["system_w"] = None
        return result

    def _normalize_games(self, games):
        result = {}
        for game in games:
            game_id = game.get("game_id")
            if not isinstance(game_id, str) or not game_id or len(game_id) > 128:
                raise ValueError("invalid tracked game_id")
            identities = {(int(proc["pid"]), int(proc["start_ticks"])) for proc in game.get("processes", [])}
            if not identities:
                continue
            name = self.names.get(game_id, game.get("name") or game_id)
            if game_id in result:
                result[game_id]["identities"].update(identities)
            else:
                result[game_id] = {"identities": identities, "name": str(name)[:512]}
        return result

    def ingest(self, sample, games, estimates):
        self._require_db()
        if self.status != "recording":
            raise RuntimeError(self.error or "recording stopped")
        sample = self._normalize_sample(sample)
        games = self._normalize_games(games)
        if self.previous is not None and all(sample[key] == self.previous[key] for key in ("timestamp", "monotonic", "boottime")):
            return
        reason = discontinuity(self.previous, sample, self.sample_interval) if self.previous else "recording_start"
        segment = self.segment + (1 if reason and self.previous else 0)
        sample.update(segment=segment, break_reason=reason)
        wire = {key: value for key, value in sample.items() if key not in ("monotonic", "boottime")}
        try:
            def record():
                active = {}
                sample_id = self.db.execute(INSERT_SAMPLE, sample_values(self.db, sample)).lastrowid
                for game_id, old in self.active.items():
                    surviving = game_id in games and bool(old["identities"] & games[game_id]["identities"])
                    if reason or not surviving:
                        self.db.execute("UPDATE sessions SET status=?, ended_at=last_seen WHERE session_id=?",
                                        ("interrupted" if reason else "ended", old["session_id"]))
                for game_id, game in games.items():
                    old = self.active.get(game_id)
                    surviving = old and not reason and bool(old["identities"] & game["identities"])
                    if surviving:
                        session_id = old["session_id"]
                        self.db.execute("UPDATE sessions SET last_seen=?,battery_start=COALESCE(battery_start,?),battery_end=COALESCE(?,battery_end),last_sample_id=? WHERE session_id=?",
                                        (sample["timestamp"], sample["battery_percent"], sample["battery_percent"], sample_id, session_id))
                    else:
                        session_id = str(uuid.uuid4())
                        self.db.execute("INSERT INTO games VALUES (?,?) ON CONFLICT(game_id) DO NOTHING", (game_id, game["name"]))
                        self.db.execute("INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                                        (session_id, game_id, sample["timestamp"], sample["timestamp"], None,
                                         "active", int(bool(reason)), sample["battery_percent"], sample["battery_percent"], sample_id, sample_id))
                        if reason:
                            set_session_reasons(self.db, session_id, ["observed_mid_run"])
                    active[game_id] = {"session_id": session_id, "identities": game["identities"]}
                if self.previous is not None and not reason:
                    seconds = sample["monotonic"] - self.previous["monotonic"]
                    start_w, end_w = self.previous["system_w"], sample["system_w"]
                    valid_system = start_w is not None and end_w is not None
                    interval_id = self.db.execute(
                        "INSERT INTO intervals(previous_id,sample_id,start,end,seconds,system_start_w,system_end_w) VALUES (?,?,?,?,?,?,?)",
                        (self.previous_id, sample_id, self.previous["timestamp"], sample["timestamp"], seconds,
                         start_w if valid_system else None, end_w if valid_system else None),
                    ).lastrowid
                    sole = len(self.active) == len(active) == 1
                    for game_id, game in active.items():
                        old = self.active.get(game_id)
                        if not old or old["session_id"] != game["session_id"]:
                            continue
                        estimate = estimates.get(game_id, {})
                        values = []
                        reasons = set(estimate.get("reasons", []))
                        for domain in ("cpu", "gpu"):
                            value = estimate.get(domain + "_wh")
                            values.append(float(value) if number(value) and value >= 0 else None)
                            if values[-1] is None:
                                reasons.add(domain + "_estimate_unavailable")
                        if not sole:
                            reasons.add("shared_system_unallocated")
                        if not valid_system:
                            reasons.add("system_measurement_unavailable")
                        system_wh = (start_w + end_w) * 0.5 * seconds / 3600 if valid_system and sole else None
                        self.db.execute("INSERT INTO session_intervals VALUES (?,?,?,?,?)",
                                        (interval_id, game["session_id"], system_wh, *values))
                        if reasons:
                            merge_session_reasons(self.db, game["session_id"], reasons)
                return sample_id, active

            (sample_id, active), trimmed = self.storage.write(record)
            self.previous, self.previous_id, self.active = sample, sample_id, active
            self.segment, self.latest = segment, wire
            self.revision += 1
            if trimmed:
                self._retention_changed()
            else:
                self.charging.observe(sample)
                for game_id, game in games.items():
                    self.names[game_id] = game["name"]
        except sqlite3.OperationalError as exc:
            if transient(exc):
                raise
            self._storage_error(exc)
            raise
        except (sqlite3.Error, StorageFullError) as exc:
            self._storage_error(exc)
            raise

    def close(self):
        try:
            if self.db is not None:
                self.storage.write(lambda: self.db.execute("UPDATE sessions SET status='interrupted', ended_at=last_seen WHERE status='active'"))
        except sqlite3.Error as exc:
            self._storage_error(exc)
            raise
        finally:
            self.storage.close()
            self.db = None
            self.active = {}
            self.previous = None
            if self.status != "error":
                self.status = "stopped"
            self.revision += 1

    @staticmethod
    def _range(start, end):
        if start is not None and not number(start) or end is not None and not number(end):
            raise ValueError("time bounds must be finite numbers")
        if start is not None and end is not None and start > end:
            raise ValueError("start must not exceed end")

    @staticmethod
    def _clip(row, start, end):
        left = max(row["start"], start) if start is not None else row["start"]
        right = min(row["end"], end) if end is not None else row["end"]
        if right <= left:
            return None
        width = row["end"] - row["start"]
        a, b = (left - row["start"]) / width, (right - row["start"]) / width
        seconds = row["seconds"] * (b - a)
        energy = None
        if row["system_start_w"] is not None:
            p, q = row["system_start_w"], row["system_end_w"]
            energy = ((p + (q - p) * a) + (p + (q - p) * b)) * 0.5 * seconds / 3600
        return b - a, seconds, energy

    def _sessions(self, game_id=None, start=None, end=None, session_id=None, active_only=False):
        where, params = [], []
        for sql, value in (("s.game_id=?", game_id), ("s.session_id=?", session_id),
                           ("s.last_seen>=?", start), ("s.started_at<=?", end)):
            if value is not None:
                where.append(sql)
                params.append(value)
        if active_only:
            where.append("s.status='active'")
        rows = self.db.execute("SELECT s.*,g.name FROM sessions s JOIN games g USING(game_id)" +
                               (" WHERE " + " AND ".join(where) if where else ""), params).fetchall()
        reasons = {}
        if rows:
            query = ("SELECT r.session_id,d.value FROM session_reasons r JOIN strings d ON d.id=r.reason_id "
                     "JOIN sessions s ON s.session_id=r.session_id" +
                     (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY r.session_id,r.position")
            for session, reason in self.db.execute(query, params):
                reasons.setdefault(session, []).append(reason)
        results = {}
        for row in rows:
            result = dict(row)
            if self.status == "error" and result["status"] == "active":
                result["status"], result["ended_at"] = "interrupted", result["last_seen"]
            result["partial_start"] = bool(result["partial_start"])
            result["reasons"] = reasons.get(row["session_id"], [])
            result["model"] = MODEL
            for domain in ("system", "cpu", "gpu"):
                result[domain + "_wh"], result[domain + "_seconds"] = None, 0.0
            result["process_wh"], result["_joint_seconds"] = None, 0.0
            results[row["session_id"]] = result
        if not results:
            return []
        if start is None and end is None:
            # The live snapshot aggregates in SQLite, not a Python loop over hours of samples.
            columns = []
            for domain in ("system", "cpu", "gpu"):
                columns.extend((f"SUM(si.{domain}_wh) AS {domain}_wh",
                                f"SUM(CASE WHEN si.{domain}_wh IS NOT NULL THEN i.seconds ELSE 0 END) AS {domain}_seconds"))
            columns.append("SUM(CASE WHEN si.cpu_wh IS NOT NULL AND si.gpu_wh IS NOT NULL THEN i.seconds ELSE 0 END) AS joint_seconds")
            query = ("SELECT si.session_id," + ",".join(columns) +
                     " FROM session_intervals si JOIN intervals i ON i.id=si.interval_id "
                     "JOIN sessions s ON s.session_id=si.session_id" +
                     (" WHERE " + " AND ".join(where) if where else "") + " GROUP BY si.session_id")
            for row in self.db.execute(query, params):
                result = results[row["session_id"]]
                for domain in ("system", "cpu", "gpu"):
                    result[domain + "_wh"] = row[domain + "_wh"]
                    result[domain + "_seconds"] = row[domain + "_seconds"]
                result["_joint_seconds"] = row["joint_seconds"]
                if result["cpu_wh"] is not None and result["gpu_wh"] is not None:
                    result["process_wh"] = result["cpu_wh"] + result["gpu_wh"]
            return list(results.values())
        # Join the filtered sessions rather than binding one parameter per historical session.
        query = ("SELECT i.*,si.session_id,si.system_wh AS allocated_system_wh,si.cpu_wh,si.gpu_wh "
                 "FROM session_intervals si JOIN intervals i ON i.id=si.interval_id "
                 "JOIN sessions s ON s.session_id=si.session_id")
        interval_where, interval_params = list(where), list(params)
        if start is not None:
            interval_where.append("i.end>?")
            interval_params.append(start)
        if end is not None:
            interval_where.append("i.start<?")
            interval_params.append(end)
        if interval_where:
            query += " WHERE " + " AND ".join(interval_where)
        for row in self.db.execute(query, interval_params):
            clipped = self._clip(row, start, end)
            if clipped is None:
                continue
            fraction, seconds, system_wh = clipped
            result = results[row["session_id"]]
            values = {"system": system_wh if row["allocated_system_wh"] is not None else None,
                      "cpu": row["cpu_wh"] * fraction if row["cpu_wh"] is not None else None,
                      "gpu": row["gpu_wh"] * fraction if row["gpu_wh"] is not None else None}
            for domain, value in values.items():
                if value is not None:
                    result[domain + "_wh"] = (result[domain + "_wh"] or 0.0) + value
                    result[domain + "_seconds"] += seconds
            if values["cpu"] is not None and values["gpu"] is not None:
                result["_joint_seconds"] += seconds
        for result in results.values():
            if result["cpu_wh"] is not None and result["gpu_wh"] is not None:
                result["process_wh"] = result["cpu_wh"] + result["gpu_wh"]
        return list(results.values())

    @staticmethod
    def _public_session(session):
        return {key: value for key, value in session.items()
                if not key.startswith("_") and key not in ("first_sample_id", "last_sample_id")}

    def snapshot(self):
        return {"epoch": self.epoch, "revision": self.revision, "status": self.status,
                "error": self.error, "sample": dict(self.latest) if self.latest else None,
                "sessions": [self._public_session(row) for row in self._sessions(active_only=True)] if self.db is not None and self.status == "recording" else [],
                "model": MODEL, "storage_bytes": self.storage.size(), "storage_limit_bytes": self.storage.max_bytes}

    def timeline(self, start, end, max_points=600, bucket_seconds=None):
        self._require_db()
        self._range(start, end)
        if start is None or end is None:
            raise ValueError("timeline requires start and end")
        validate_points(max_points)
        if bucket_seconds is not None and (
            isinstance(bucket_seconds, bool) or not isinstance(bucket_seconds, int) or bucket_seconds < 60
        ):
            raise ValueError("bucket_seconds must be an integer of at least 60")
        reader = SampleReader(self.db)
        rows = self.db.execute(PLOT_QUERY, (start, end))
        candidates = ((row, row["segment"]) for row in rows) if bucket_seconds is None else _bucket_rows(
            rows, start, bucket_seconds, reader.strings
        )
        points = _limited_points(self.db, reader, candidates, max_points)
        events = []
        # Use ingestion order, not wall-clock ordering, to describe clock jumps honestly.
        for row in self.db.execute(
            "SELECT c.*,p.id AS previous_id,"
            "p.timestamp AS previous_timestamp,p.monotonic AS previous_monotonic,"
            "p.boottime AS previous_boottime FROM samples c LEFT JOIN samples p "
            "ON p.id=(SELECT MAX(id) FROM samples WHERE id<c.id) "
            "WHERE ((c.timestamp>=? AND c.timestamp<=?) OR c.id="
            "(SELECT id FROM samples WHERE timestamp>? ORDER BY timestamp,id LIMIT 1)) "
            "AND (c.break_reason_id IS NOT NULL OR c.supply_id IS NOT p.supply_id) "
            "ORDER BY c.id", (start, end, end)
        ):
            point = reader.decode(row)
            previous_row = self.db.execute("SELECT * FROM samples WHERE id=?", (row["previous_id"],)).fetchone() if row["previous_id"] is not None else None
            previous = reader.decode(previous_row) if previous_row is not None else None
            if point["break_reason"] is not None:
                old_time = previous["timestamp"] if previous else point["timestamp"]
                gap_start, gap_end = min(old_time, point["timestamp"]), max(old_time, point["timestamp"])
                if gap_start <= end and gap_end >= start:
                    label = point["break_reason"]
                    if label in ("clock_discontinuity", "suspend") and previous:
                        previous_clocks = {key: row["previous_" + key]
                                           for key in ("timestamp", "monotonic", "boottime")}
                        # Correct only the public event, retaining the original boundary payloads.
                        sleep = discontinuity(previous_clocks, row, self.sample_interval) == "suspend"
                        label = "suspend" if sleep else "clock_discontinuity"
                    event = {"kind": "gap", "timestamp": gap_start, "end": gap_end, "label": label}
                    if label == "suspend" and previous:
                        event.update(before=previous, after=point)
                    events.append(event)
            if start <= point["timestamp"] <= end and previous and previous["supply"] != point["supply"]:
                events.append({"kind": "supply", "timestamp": point["timestamp"], "end": None, "label": point["supply"]})
        for row in self.db.execute(
            "SELECT s.*,g.name FROM sessions s JOIN games g USING(game_id) WHERE s.last_seen>=? AND s.started_at<=?", (start, end)):
            ended_at = row["last_seen"] if self.status == "error" and row["status"] == "active" else row["ended_at"]
            events.append({"kind": "game", "timestamp": row["started_at"], "end": ended_at,
                           "label": row["name"], "session_id": row["session_id"],
                           "game_id": row["game_id"], "last_seen": row["last_seen"]})
        energy, seconds = None, 0.0
        for row in self.db.execute(
            "SELECT start,end,seconds,system_start_w,system_end_w FROM intervals "
            "WHERE end>? AND start<? AND system_start_w IS NOT NULL", (start, end)
        ):
            clipped = self._clip(row, start, end)
            if clipped and clipped[2] is not None:
                energy = (energy or 0.0) + clipped[2]
                seconds += clipped[1]
        return {"start": start, "end": end, "points": points,
                "events": sorted(events, key=lambda event: event["timestamp"]), "coverage_seconds": seconds, "system_wh": energy}

    @staticmethod
    def _sort(rows, metric, sort):
        for row in rows:
            value = row[metric + "_wh"]
            seconds = row[metric + "_seconds"] if metric != "process" else row["_joint_seconds"]
            if metric == "process" and (row["cpu_seconds"] != seconds or row["gpu_seconds"] != seconds):
                value = None
            row["average_w"] = value * 3600 / seconds if value is not None and seconds else None
        if sort == "recent":
            return sorted(rows, key=lambda row: (-row["last_seen"], row.get("session_id", row["game_id"])))
        def key(row):
            value = row["average_w"] if sort == "power" else row[metric + "_wh"]
            return (value is None, -(value or 0), -row["last_seen"], row.get("session_id", row["game_id"]))
        return sorted(rows, key=key)

    def game_history(self, game_id=None, start=None, end=None, metric="system", sort="recent", offset=0, limit=50):
        self._require_db()
        self._range(start, end)
        if game_id is not None and (not isinstance(game_id, str) or not game_id or len(game_id) > 128):
            raise ValueError("invalid game_id")
        if metric not in ("system", "process", "cpu", "gpu") or sort not in ("recent", "energy", "power"):
            raise ValueError("invalid metric or sort")
        if isinstance(offset, bool) or not isinstance(offset, int) or offset < 0:
            raise ValueError("offset must be a nonnegative integer")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 200:
            raise ValueError("limit must be between 1 and 200")
        sessions = self._sessions(game_id, start, end)
        if game_id is not None:
            rows = self._sort(sessions, metric, sort)
            return {"games": [], "sessions": [self._public_session(row) for row in rows[offset:offset + limit]], "total": len(rows)}
        grouped = {}
        for session in sessions:
            key = session["game_id"]
            if key not in grouped:
                grouped[key] = {"game_id": key, "name": session["name"], "session_count": 0,
                                "last_seen": session["last_seen"], "system_wh": None, "system_seconds": 0.0,
                                "cpu_wh": None, "cpu_seconds": 0.0, "gpu_wh": None, "gpu_seconds": 0.0,
                                "process_wh": None, "_joint_seconds": 0.0, "model": MODEL}
            result = grouped[key]
            result["session_count"] += 1
            result["last_seen"] = max(result["last_seen"], session["last_seen"])
            for domain in ("system", "cpu", "gpu"):
                if session[domain + "_wh"] is not None:
                    result[domain + "_wh"] = (result[domain + "_wh"] or 0.0) + session[domain + "_wh"]
                result[domain + "_seconds"] += session[domain + "_seconds"]
            result["_joint_seconds"] += session["_joint_seconds"]
        for row in grouped.values():
            if row["cpu_wh"] is not None and row["gpu_wh"] is not None:
                row["process_wh"] = row["cpu_wh"] + row["gpu_wh"]
        rows = self._sort(list(grouped.values()), metric, sort)
        return {"games": [{key: value for key, value in row.items() if key not in ("cpu_seconds", "gpu_seconds", "_joint_seconds")}
                          for row in rows[offset:offset + limit]], "sessions": [], "total": len(rows)}

    def session_detail(self, session_id, max_points=600):
        self._require_db()
        validate_points(max_points)
        if not isinstance(session_id, str) or not session_id:
            raise ValueError("invalid session_id")
        sessions = self._sessions(session_id=session_id)
        if not sessions:
            raise ValueError("session not found")
        session = sessions[0]
        return {"session": self._public_session(session),
                "timeline": self.timeline(session["started_at"], session["last_seen"], max_points)}
