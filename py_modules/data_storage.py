"""Size and remove only this plugin's data; never follow directory symlinks."""

import contextlib
import errno
import fcntl
import json
import os
import re
import stat
import time
from pathlib import Path
from .storage_operations import NAME as OPERATIONS_FILE

CATEGORIES = ("history", "health", "icons", "backups", "settings")
_DATABASES = {"timeline.sqlite3": "history", "battery-health.sqlite3": "health", "game-icons.sqlite3": "icons"}
_SIDECARS = ("", "-journal", "-wal", "-shm")


class DataStorage:
    def __init__(self, runtime, settings=None):
        self.runtime = self._canonical_root(runtime)
        self.settings = self._canonical_root(settings) if settings else None
        if self.settings is not None:
            # Duplicate/nested roots must not be counted twice or cleared twice.
            a, b = self.runtime.absolute(), self.settings.absolute()
            if a == b or a in b.parents or b in a.parents:
                raise ValueError("Plugin data and settings directories must be separate")

    @staticmethod
    def _canonical_root(path):
        absolute = Path(os.path.abspath(path))
        return absolute.parent.resolve() / absolute.name

    @staticmethod
    def _mount_id(fd):
        for line in Path(f"/proc/self/fdinfo/{fd}").read_text().splitlines():
            if line.startswith("mnt_id:"):
                return int(line.split(":", 1)[1])
        raise RuntimeError("Cannot verify plugin storage mount boundary")

    @staticmethod
    def category(parts, settings=False):
        if settings:
            return "settings"
        if len(parts) == 1:
            for name, category in _DATABASES.items():
                if parts[0] in {name + suffix for suffix in _SIDECARS}:
                    return category
        if (re.fullmatch(r"timeline\.pre-typed-\d+\.sqlite3(?:-journal|-wal|-shm)?", parts[0])
                or parts[0].startswith(".typed-migration-")):
            return "backups"
        return "settings"

    def _walk(self, root, settings, visit, remove_empty=False, seen=None):
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
        try:
            fd = os.open(root, flags)
        except FileNotFoundError:
            return

        try:
            boundary = self._mount_id(fd)
        except Exception:
            os.close(fd)
            raise
        seen = set() if seen is None else seen

        def walk(directory, prefix):
            info = os.fstat(directory)
            identity = (info.st_dev, info.st_ino)
            if identity in seen:
                raise ValueError("Plugin storage directories overlap")
            seen.add(identity)
            if self._mount_id(directory) != boundary:
                raise ValueError("Mounted subdirectories are outside plugin storage management")
            for name in sorted(os.listdir(directory)):
                parts = (*prefix, name)
                if not settings and parts in (("timeline.lock",), ("sailing", "owner.lock"), ("sailing", "hardware.lock")):
                    continue  # Never replace live ownership/coordination lock inodes.
                if remove_empty and not settings and len(parts) == 1 and (name == OPERATIONS_FILE or name.startswith(OPERATIONS_FILE + ".")):
                    continue  # Receipts survive a wipe so reconnects never repeat it.
                try:
                    info = os.stat(name, dir_fd=directory, follow_symlinks=False)
                    if stat.S_ISDIR(info.st_mode):
                        child = os.open(name, flags, dir_fd=directory)
                        try:
                            walk(child, parts)
                        finally:
                            os.close(child)
                        if remove_empty and self.category(parts, settings) in remove_empty:
                            try:
                                os.rmdir(name, dir_fd=directory)
                            except OSError as exc:
                                if exc.errno not in (errno.ENOTEMPTY, errno.EEXIST):
                                    raise
                    elif stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode):
                        visit(directory, name, self.category(parts, settings), info)
                except FileNotFoundError:
                    continue  # Concurrently rotated SQLite journals have no retained size.
        try:
            walk(fd, ())
        finally:
            os.close(fd)

    def _roots(self, visit, remove_empty=False):
        seen = set()
        self._walk(self.runtime, False, visit, remove_empty, seen)
        if self.settings is not None:
            self._walk(self.settings, True, visit, remove_empty, seen)

    def usage(self):
        sizes = dict.fromkeys(CATEGORIES, 0)
        counts = dict.fromkeys(CATEGORIES, 0)

        def collect(directory, name, category, info):
            sizes[category] += info.st_size
            counts[category] += 1
        self._roots(collect)
        total = sum(sizes.values())
        return {"total_bytes": total, "categories": [
            {"id": category, "bytes": sizes[category], "files": counts[category],
             "percent": sizes[category] * 100 / total if total else 0}
            for category in CATEGORIES], "observed_at": time.time()}

    def preflight(self, categories):
        if not categories or not set(categories) <= set(CATEGORIES):
            raise ValueError("Unknown storage category")

        def validate(directory, name, category, info):
            if category in categories and stat.S_ISLNK(info.st_mode):
                raise ValueError("Refusing to clear linked plugin data")
        self._roots(validate)

    @contextlib.contextmanager
    def settings_guard(self):
        """Fence a missing/failed Sailing controller before touching its files."""
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
        with contextlib.ExitStack() as stack:
            try:
                root = os.open(self.runtime, flags)
                stack.callback(os.close, root)
                directory = os.open("sailing", flags, dir_fd=root)
                stack.callback(os.close, directory)
            except FileNotFoundError:
                yield
                return
            owner = os.open("owner.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC,
                            0o600, dir_fd=directory)
            stack.callback(os.close, owner)
            try:
                fcntl.flock(owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise RuntimeError("Charge-control settings are in use") from exc
            yield

    def ensure_charge_inactive(self):
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
        with contextlib.ExitStack() as stack:
            try:
                root = os.open(self.runtime, flags)
                stack.callback(os.close, root)
                directory = os.open("sailing", flags, dir_fd=root)
                stack.callback(os.close, directory)
                record = os.open("recovery.json", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
                                 dir_fd=directory)
                stack.callback(os.close, record)
            except FileNotFoundError:
                return
            info = os.fstat(record)
            if not stat.S_ISREG(info.st_mode) or info.st_size > 65536:
                raise RuntimeError("Charge restoration record is invalid; settings retained")
            recovery = json.loads(os.read(record, 65537))
            if recovery.get("active") is not False:
                raise RuntimeError("Charge restoration is pending; settings retained")

    def clear(self, categories):
        self.preflight(categories)
        removed = 0

        def remove(directory, name, category, info):
            nonlocal removed
            if category in categories:
                if not stat.S_ISREG(info.st_mode):
                    raise ValueError("Refusing to clear linked plugin data")
                os.unlink(name, dir_fd=directory)
                removed += info.st_size
        # Callers stop/drain the affected owners before entering this operation.
        self._roots(remove, remove_empty=set(categories))
        return removed
