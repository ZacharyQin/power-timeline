"""Process-local test guard. Not an OS sandbox or a boundary against native code."""
import builtins
import json
import os
from pathlib import Path
import re
import socket
import stat
import sqlite3
import sys
import sysconfig
import tempfile
import threading
from urllib.parse import parse_qs, unquote, urlsplit

FIXTURE_MARKER = '.power-timeline-fixture'
MARKER_CONTENT = 'power-timeline-fixture-v1\n'


class HostIsolation:
    def __init__(self, root: Path, repo: Path, *, artifacts: Path | None = None, allowed_pids=()):
        self.root = Path(root).resolve(strict=True)
        self.repo = Path(repo).resolve(strict=True)
        temp = Path(tempfile.gettempdir()).resolve(strict=True)
        if self.root == temp or temp not in self.root.parents or self.root == self.repo or self.root in self.repo.parents:
            raise ValueError('fixture root must be a dedicated temporary directory')
        marker = self.root / FIXTURE_MARKER
        try:
            valid_marker = not marker.is_symlink() and marker.read_text() == MARKER_CONTENT
        except OSError:
            valid_marker = False
        if not valid_marker:
            raise ValueError('fixture marker missing or invalid')
        self.artifacts = None
        if artifacts is not None:
            supplied = Path(artifacts).absolute()
            resolved = supplied.resolve(strict=True)
            if supplied != resolved or supplied.is_symlink() or not supplied.is_dir():
                raise ValueError('artifacts must be an existing non-symlink directory')
            self.artifacts = resolved
        if self.artifacts is not None:
            inside_fixture = self.root == self.artifacts or self.root in self.artifacts.parents
            try:
                relative = self.artifacts.relative_to(self.repo)
                report_directory = len(relative.parts) >= 2 and relative.parts[0] in ('test-results', 'coverage')
            except ValueError:
                report_directory = False
            if not (inside_fixture or report_directory):
                raise ValueError('artifacts must be under the fixture or declared report directory')
            marker = self.artifacts / FIXTURE_MARKER
            if not inside_fixture and (marker.is_symlink() or not marker.is_file() or marker.read_text() != MARKER_CONTENT):
                raise ValueError('artifact ownership marker missing or invalid')
        self.pids = {os.getpid(), *(int(pid) for pid in allowed_pids)}
        self.ports = set()
        self.commands = set()
        self.native_commands = {}
        self.native_pids = set()
        self.pipes = set()
        self._local = threading.local()
        self._installed = False
        self._real = {name: getattr(os, name) for name in ('open', 'stat', 'lstat', 'readlink', 'scandir', 'listdir', 'remove', 'unlink', 'rmdir', 'mkdir', 'rename', 'replace', 'chmod', 'chown', 'fstat', 'fchmod', 'fchown', 'ftruncate', 'read', 'pread', 'readv', 'write', 'pwrite', 'writev', 'pipe', 'pipe2', 'kill')}
        self._read_roots = {self.repo, self.root, *(Path(p).resolve() for p in sysconfig.get_paths().values() if p and Path(p).is_absolute())}
        self._read_roots.add(Path(sys.executable).resolve())
        if self.artifacts:
            self._read_roots.add(self.artifacts)

    @staticmethod
    def _under(path, root):
        return path == root or root in path.parents

    def _fd_path(self, fd):
        if fd in (0, 1, 2):
            return None
        return Path(self._real['readlink'](f'/proc/self/fd/{fd}')).resolve(strict=False)

    def check_path(self, path, write=False, dir_fd=None, follow_final=True):
        if isinstance(path, int):
            info = self._real['fstat'](path)
            if stat.S_ISFIFO(info.st_mode) and (info.st_dev, info.st_ino) in self.pipes:
                return None
            target = self._fd_path(path)
            if target is None:
                if write and path == 0:
                    raise PermissionError('stdin is not writable')
                return None
        else:
            raw = os.fsdecode(path)
            if raw.startswith('file:'):
                parsed = urlsplit(raw)
                if parsed.netloc not in ('', 'localhost') or parsed.fragment:
                    raise PermissionError('unsafe SQLite URI')
                query = parse_qs(parsed.query)
                if query.get('mode') == ['memory'] and parsed.path == ':memory:':
                    return None
                raw = unquote(parsed.path)
            if raw == ':memory:':
                return None
            target = Path(raw)
            if not target.is_absolute():
                base = self._fd_path(dir_fd) if dir_fd is not None and dir_fd != -100 else Path.cwd()
                if base is None:
                    raise PermissionError('invalid directory fd')
                target = base / target
        before = getattr(self._local, 'checking', False)
        self._local.checking = True
        try:
            if follow_final or target.name in ('', '.', '..'):
                target = target.resolve(strict=False)
            else:
                target = target.parent.resolve(strict=False) / target.name
        finally:
            self._local.checking = before
        allowed = [self.root] + ([self.artifacts] if self.artifacts else []) if write else list(self._read_roots)
        if not write and str(target).startswith('/proc/'):
            parts = target.parts
            if len(parts) >= 4 and parts[2].isdigit() and int(parts[2]) in self.pids:
                own_fdinfo = int(parts[2]) == os.getpid() and parts[3] in ('fdinfo', 'fd')
                if parts[3] in ('stat', 'status') or own_fdinfo:
                    allowed.append(Path('/proc') / parts[2] / parts[3])
        if not any(self._under(target, root) for root in allowed):
            raise PermissionError(f'outside fixture boundary: {target}')
        return target

    def allow_loopback_port(self, port):
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError('invalid fixture port')
        self.ports.add(port)

    def guard_environment(self):
        env = {'HOME': str(self.root), 'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONNOUSERSITE': '1'}
        for key in ('COVERAGE_PROCESS_START', 'COVERAGE_FILE'):
            value = os.environ.get(key)
            if value:
                if self.artifacts is None:
                    raise ValueError('coverage requires an owned artifacts directory')
                self.check_path(value, write=key == 'COVERAGE_FILE')
                env[key] = str(self.artifacts / '.coverage.guard') if key == 'COVERAGE_FILE' else value
        return env

    def guard_command(self, directory, session, owner):
        directory = self.check_path(directory, write=True)
        if not re.fullmatch(r'[0-9a-f]{32}', session) or int(owner) not in self.pids:
            raise ValueError('invalid guard session or owner')
        record = directory / 'recovery.json'
        self.check_path(record)
        data = json.loads(record.read_text())
        if data.get('session') != session or data.get('active') is not True:
            raise ValueError('guard recovery session mismatch')
        hardware = data.get('hardware')
        if not isinstance(hardware, str) or not Path(hardware).is_absolute():
            raise ValueError('guard hardware path must be absolute')
        self.check_path(hardware, write=True)
        command = (sys.executable, str(self.repo / 'tests/fixtures/guard_entry.py'),
                   str(self.root), str(self.repo), str(self.artifacts or ''), str(directory), session, str(owner))
        self.commands.add(command)
        return list(command)

    def install(self):
        if self._installed:
            raise RuntimeError('isolation already installed')
        self._installed = True
        real = self._real
        local = self._local

        def audit(event, args):
            if getattr(local, 'checking', False) or getattr(local, 'validated', False):
                return
            if event == 'open':
                path, mode, flags = args
                write = bool(flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND)) if isinstance(flags, int) else any(c in (mode or '') for c in 'wax+')
                self.check_path(path, write)
            elif event == 'sqlite3.connect':
                self.check_path(args[0], write=True)
            elif event == 'subprocess.Popen':
                executable, argv, cwd, env = args
                native_env = self.native_commands.get(tuple(map(str, argv))) if isinstance(argv, (list, tuple)) else None
                if native_env is not None:
                    if str(executable) != str(argv[0]) or env != native_env or cwd is not None:
                        raise PermissionError('native fixture command mismatch')
                else:
                    if not isinstance(argv, (list, tuple)) or tuple(map(str, argv)) not in self.commands or str(executable) != str(argv[0]):
                        raise PermissionError('subprocess is not an approved fixture guard')
                    if env != self.guard_environment():
                        raise PermissionError('fixture guard requires a sanitized environment')
                    if cwd is not None:
                        self.check_path(cwd)
            elif event in ('os.system', 'os.posix_spawn', 'os.posix_spawnp', 'os.exec', 'os.spawn', 'os.fork', 'os.forkpty', 'ctypes.dlopen', 'ctypes.dlsym'):
                raise PermissionError(f'prohibited operation: {event}')
            elif event in ('os.setuid', 'os.seteuid', 'os.setreuid', 'os.setresuid', 'os.setgid', 'os.setegid', 'os.setregid', 'os.setresgid'):
                raise PermissionError('changing identity is prohibited')
            elif event == 'socket.__new__':
                _, family, kind, _ = args
                if family != socket.AF_INET or kind & 0xf != socket.SOCK_STREAM:
                    raise PermissionError('only IPv4 fixture TCP sockets are allowed')
            elif event == 'socket.getaddrinfo':
                if args[0] not in ('127.0.0.1', 'localhost'):
                    raise PermissionError('external name resolution is prohibited')
            elif event == 'socket.bind':
                address = args[1]
                if not isinstance(address, tuple) or address[0] != '127.0.0.1' or address[1] != 0:
                    raise PermissionError('only ephemeral loopback listeners are allowed')
            elif event in ('socket.connect', 'socket.sendto'):
                address = args[-1]
                if not isinstance(address, tuple) or address[0] != '127.0.0.1' or address[1] not in self.ports:
                    raise PermissionError('connection is not an approved fixture port')
            elif event == 'os.utime':
                self.check_path(args[0], True, args[3] if len(args) > 3 and args[3] != -1 else None)
            elif event == 'os.truncate':
                self.check_path(args[0], True)
            elif event == 'os.chdir':
                self.check_path(args[0])
            elif event == 'os.kill':
                if not (args[0] in self.pids and args[1] == 0) and not (args[0] in self.native_pids and args[1] in (0, 15, 9)):
                    raise PermissionError('signals are prohibited')
            elif event in ('os.symlink', 'os.link'):
                raise PermissionError('links are prohibited')
        sys.addaudithook(audit)

        def guarded(fn, path, *args, write=False, validate_dir_fd=None, follow_final=True, **kwargs):
            if getattr(local, 'checking', False):
                return fn(path, *args, **kwargs)
            self.check_path(path, write, validate_dir_fd, follow_final)
            local.validated = True
            try:
                return fn(path, *args, **kwargs)
            finally:
                local.validated = False

        def open_file(path, flags, mode=0o777, *, dir_fd=None):
            write = bool(flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND))
            return guarded(real['open'], path, flags, mode, write=write, validate_dir_fd=dir_fd, **({'dir_fd': dir_fd} if dir_fd is not None else {}))
        os.open = open_file
        for name in ('pipe', 'pipe2'):
            def make_pipe(*args, _name=name):
                pair = real[_name](*args)
                for fd in pair:
                    info = real['fstat'](fd)
                    self.pipes.add((info.st_dev, info.st_ino))
                return pair
            setattr(os, name, make_pipe)
        for name in ('stat', 'lstat', 'readlink', 'scandir', 'listdir', 'remove', 'unlink', 'rmdir', 'mkdir', 'chmod', 'chown'):
            def wrapper(path, *args, _name=name, **kwargs):
                write = _name in ('remove', 'unlink', 'rmdir', 'mkdir', 'chmod', 'chown')
                follow = not (_name in ('lstat', 'readlink') or (_name == 'stat' and kwargs.get('follow_symlinks') is False))
                return guarded(real[_name], path, *args, write=write, validate_dir_fd=kwargs.get('dir_fd'), follow_final=follow, **kwargs)
            setattr(os, name, wrapper)
        for name in ('rename', 'replace'):
            def move(src, dst, *args, _name=name, **kwargs):
                self.check_path(src, True, kwargs.get('src_dir_fd'))
                self.check_path(dst, True, kwargs.get('dst_dir_fd'))
                local.validated = True
                try:
                    return real[_name](src, dst, *args, **kwargs)
                finally:
                    local.validated = False
            setattr(os, name, move)
        for name in ('fstat', 'fchmod', 'fchown', 'ftruncate', 'read', 'pread', 'readv', 'write', 'pwrite', 'writev'):
            def fd_operation(fd, *args, _name=name):
                if not getattr(local, 'checking', False):
                    self.check_path(fd, _name in ('fchmod', 'fchown', 'ftruncate', 'write', 'pwrite', 'writev'))
                return real[_name](fd, *args)
            setattr(os, name, fd_operation)
        for name in ('mknod', 'mkfifo', 'sendfile', 'copy_file_range', 'splice', 'pwritev'):
            if hasattr(os, name):
                def deny_unchecked(*args, **kwargs):
                    raise PermissionError('unchecked filesystem operation is prohibited')
                setattr(os, name, deny_unchecked)
        for name in ('setuid', 'seteuid', 'setreuid', 'setresuid', 'setgid', 'setegid', 'setregid', 'setresgid', 'setgroups', 'initgroups'):
            if hasattr(os, name):
                def deny_identity(*args, **kwargs):
                    raise PermissionError('changing identity is prohibited')
                setattr(os, name, deny_identity)
        original_connect = sqlite3.connect
        attach_sql = re.compile(
            r'^\s*ATTACH\s+(?:DATABASE\s+)?(\?|:[A-Za-z_][A-Za-z0-9_]*)\s+AS\s+[A-Za-z_][A-Za-z0-9_]*\s*;?\s*$', re.I)

        class FixtureCursor(sqlite3.Cursor):
            def execute(cursor, sql, parameters=()):
                connection = cursor.connection
                match = attach_sql.fullmatch(sql) if isinstance(sql, str) else None
                previous = getattr(connection, '_fixture_attach_allowed', False)
                connection._fixture_attach_allowed = False
                try:
                    if match:
                        marker = match.group(1)
                        if marker == '?':
                            if not isinstance(parameters, (tuple, list)) or len(parameters) != 1:
                                raise sqlite3.DatabaseError('invalid ATTACH binding')
                            path = parameters[0]
                        else:
                            if not isinstance(parameters, dict) or marker[1:] not in parameters:
                                raise sqlite3.DatabaseError('invalid ATTACH binding')
                            path = parameters[marker[1:]]
                        if not isinstance(path, str):
                            raise sqlite3.DatabaseError('invalid ATTACH path')
                        try:
                            self.check_path(path, True)
                        except (PermissionError, TypeError, ValueError, OSError) as exc:
                            raise sqlite3.DatabaseError('ATTACH path outside fixture') from exc
                        connection._fixture_attach_allowed = True
                    return super().execute(sql, parameters)
                finally:
                    connection._fixture_attach_allowed = previous

        class FixtureConnection(sqlite3.Connection):
            def cursor(connection, factory=FixtureCursor):
                if factory is not FixtureCursor:
                    raise sqlite3.DatabaseError('custom cursors are not allowed in fixture isolation')
                return super().cursor(factory)

            def execute(connection, sql, parameters=()):
                return connection.cursor().execute(sql, parameters)

        def sqlite_connect(database, *args, **kwargs):
            self.check_path(database, True)
            if len(args) >= 5 or kwargs.get('factory', sqlite3.Connection) is not sqlite3.Connection:
                raise sqlite3.DatabaseError('custom SQLite connection factory is not allowed')
            kwargs['factory'] = FixtureConnection
            # ATTACH authorization must run again even when SQL text repeats with new bindings.
            kwargs['cached_statements'] = 0
            connection = original_connect(database, *args, **kwargs)
            connection._fixture_attach_allowed = False
            def authorizer(action, arg1, arg2, database_name, trigger):
                if action == sqlite3.SQLITE_ATTACH:
                    if arg1 is None:
                        return sqlite3.SQLITE_OK if connection._fixture_attach_allowed else sqlite3.SQLITE_DENY
                    try:
                        self.check_path(arg1, True)
                    except (PermissionError, TypeError, ValueError, OSError):
                        return sqlite3.SQLITE_DENY
                return sqlite3.SQLITE_OK
            connection.set_authorizer(authorizer)
            return connection
        sqlite3.connect = sqlite_connect
        return self
