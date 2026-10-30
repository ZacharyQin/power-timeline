"""Small durable receipts for destructive operations; never store history payloads."""
import json
import os
import stat
import time
import uuid
from pathlib import Path

NAME = ".storage-operations.json"
MAX_OPERATIONS = 64


class StorageOperations:
    def __init__(self, root):
        self.root = Path(root)
        self.records = {}
        self._load()

    def _directory(self):
        self.root.mkdir(parents=True, exist_ok=True)
        return os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)

    def _load(self):
        directory = self._directory()
        try:
            try:
                fd = os.open(NAME, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
            except FileNotFoundError:
                return
            with os.fdopen(fd, "rb") as stream:
                if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                    raise ValueError("Storage operation receipts must be a regular file")
                body = stream.read(262145)
            if len(body) > 262144:
                raise ValueError("Storage operation receipts exceed their limit")
            data = json.loads(body)
            if data.get("version") != 1 or not isinstance(data.get("operations"), list):
                raise ValueError("Unsupported storage operation receipts")
            allowed = {"history", "health", "icons", "backups", "settings"}
            if len(data["operations"]) > MAX_OPERATIONS:
                raise ValueError("Too many storage operation receipts")
            for record in data["operations"]:
                key = str(uuid.UUID(record["operation_id"]))
                if (record.get("category") not in allowed | {"all"}
                        or record.get("state") not in {"pending", "completed", "partial", "failed", "interrupted"}
                        or not isinstance(record.get("categories"), list)
                        or not isinstance(record.get("completed_categories"), list)
                        or not set(record["categories"]) <= allowed
                        or not set(record["completed_categories"]) <= allowed):
                    raise ValueError("Invalid storage operation receipt")
                if record["state"] == "pending":
                    record.update(state="interrupted", error="Previous storage operation was interrupted", finished_at=time.time())
                self.records[key] = record
        finally:
            os.close(directory)

    def _save(self):
        directory = self._directory()
        temporary = NAME + "." + uuid.uuid4().hex + ".tmp"
        try:
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
            with os.fdopen(fd, "w") as stream:
                json.dump({"version": 1, "operations": list(self.records.values())}, stream, separators=(",", ":"))
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, NAME, src_dir_fd=directory, dst_dir_fd=directory)
            os.fsync(directory)
        finally:
            try:
                os.unlink(temporary, dir_fd=directory)
            except FileNotFoundError:
                pass
            os.close(directory)

    def get(self, operation_id):
        record = self.records.get(operation_id)
        return dict(record) if record is not None else None

    def begin(self, operation_id, category):
        if operation_id in self.records:
            raise ValueError("Storage operation already exists")
        if len(self.records) >= MAX_OPERATIONS:
            oldest = next((key for key, value in self.records.items() if value["state"] != "pending"), None)
            if oldest is None:
                raise RuntimeError("Too many pending storage operations")
            del self.records[oldest]
        self.records[operation_id] = {"operation_id": operation_id, "category": category,
            "state": "pending", "categories": [], "completed_categories": [], "error": None,
            "created_at": time.time(), "finished_at": None}
        self._save()  # No deletion may start unless its receipt is durable.

    def affect(self, operation_id, categories):
        record = self.records[operation_id]
        record["categories"] = sorted(set(record["categories"]) | set(categories))
        self._save()  # A restart may conservatively invalidate these categories.

    def completed(self, operation_id, categories):
        record = self.records[operation_id]
        record["completed_categories"] = sorted(set(record["completed_categories"]) | set(categories))
        self._save()

    def finish(self, operation_id, error=None):
        record = self.records[operation_id]
        record.update(state=("partial" if record["categories"] else "failed") if error else "completed",
                      error=str(error)[:512] if error else None, finished_at=time.time())
        self._save()
        return self.get(operation_id)
