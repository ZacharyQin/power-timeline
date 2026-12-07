"""Linux native fixture launcher. No fallback to process-local Python hooks."""
import os
import json
import re
import sys
from pathlib import Path
import stat
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
from system_sqlite import cached_library

MARKER = '.power-timeline-fixture'
MARKER_CONTENT = 'power-timeline-fixture-v1\n'
BWRAP = Path('/usr/bin/bwrap')


def _directory(path):
    supplied = Path(os.path.abspath(os.fspath(path)))
    resolved = supplied.resolve(strict=True)
    if supplied != resolved or not resolved.is_dir():
        raise ValueError('fixture paths must be real directories without symlinks')
    return resolved


def _marker(directory):
    path = directory / MARKER
    fd = os.open(path, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > 128:
            raise ValueError('invalid fixture ownership marker')
        if os.read(fd, 129) != MARKER_CONTENT.encode():
            raise ValueError('invalid fixture ownership marker')
    finally:
        os.close(fd)


def _reject_mounts(directory, *, include_root):
    # Bind mounts nested below a fixture could otherwise expose unrelated host data.
    with open('/proc/self/mountinfo', encoding='utf-8') as stream:
        for line in stream:
            fields = line.split(' - ', 1)[0].split()
            if len(fields) < 5:
                raise RuntimeError('cannot verify fixture mount boundaries')
            name = re.sub(r'\\([0-7]{3})', lambda match: chr(int(match.group(1), 8)), fields[4])
            mountpoint = Path(name)
            if directory in mountpoint.parents or (include_root and mountpoint == directory):
                raise ValueError('nested or mounted fixture path is not allowed')


def _inside(path, root):
    return path == root or root in path.parents


class NativeIsolation:
    """Build bwrap argv and restricted environment for one owned fixture.

    Pass ``close_fds=True`` and do not pass additional host file descriptors to
    subprocess.Popen. Child/guard programs must use namespace-local PID values.
    """
    def __init__(self, root, repo, *, artifacts=None):
        if os.geteuid() == 0:
            raise ValueError('native fixtures must not run as root')
        if not BWRAP.is_file() or not os.access(BWRAP, os.X_OK):
            raise RuntimeError('bubblewrap is unavailable')
        self.root = _directory(root)
        self.repo = _directory(repo)
        temporary = _directory(tempfile.gettempdir())
        if self.root == temporary or not _inside(self.root, temporary):
            raise ValueError('fixture root must be a dedicated temporary directory')
        if _inside(self.root, self.repo) or _inside(self.repo, self.root):
            raise ValueError('fixture root and repository must not overlap')
        _marker(self.root)
        _reject_mounts(self.root, include_root=True)
        _reject_mounts(self.repo, include_root=False)
        _reject_mounts(Path('/usr'), include_root=False)
        self.artifacts = None
        if artifacts is not None:
            self.artifacts = _directory(artifacts)
            _reject_mounts(self.artifacts, include_root=True)
            if self.artifacts != self.root and not _inside(self.artifacts, self.root):
                try:
                    parts = self.artifacts.relative_to(self.repo).parts
                except ValueError as exc:
                    raise ValueError('artifacts are outside allowed locations') from exc
                if len(parts) < 2 or parts[0] not in ('test-results', 'coverage'):
                    raise ValueError('artifacts must be a dedicated report directory')
                _marker(self.artifacts)
        self.system_files = self.root / '.native-system'
        self.system_files.mkdir(mode=0o700)
        uid, gid = os.getuid(), os.getgid()
        (self.system_files / 'passwd').write_text(f'fixture:x:{uid}:{gid}:Native fixture:/fixture:/usr/bin/nologin\n')
        (self.system_files / 'group').write_text(f'fixture:x:{gid}:\n')
        (self.system_files / 'nsswitch.conf').write_text('passwd: files\ngroup: files\nhosts: files\n')
        for file in self.system_files.iterdir(): file.chmod(0o600)
        self.sqlite_library = cached_library(self.repo)
        sqlite_candidates = (
            Path('/usr/lib/libsqlite3.so.0'),
            Path('/usr/lib/x86_64-linux-gnu/libsqlite3.so.0'),
            Path('/usr/lib64/libsqlite3.so.0'),
        )
        sqlite_host = next((c for c in sqlite_candidates if c.exists()), None)
        if sqlite_host is None:
            raise FileNotFoundError('system libsqlite3.so.0 is unavailable')
        self.sqlite_destination = str(sqlite_host.resolve(strict=True))
        self.fixture_path = '/fixture'
        self.repo_path = '/app'
        self.artifacts_path = '/artifacts' if self.artifacts is not None else None

    def command(self, executable, arguments=(), *, expected_sha256=None, receipt=None, identity=None, objects=()):
        """Return (argv, environment); arguments refer to namespace paths.

        Exact-run ELF launches use a verified sealed memfd, consumed by bwrap's
        read-only bind-data. No caller/host descriptors enter the native process.
        """
        path = Path(executable).resolve(strict=True)
        if not path.is_file() or not os.access(path, os.X_OK):
            raise ValueError('fixture executable is unavailable')
        if _inside(path, self.repo):
            program = '/app/' + path.relative_to(self.repo).as_posix()
        elif _inside(path, self.root):
            program = '/fixture/' + path.relative_to(self.root).as_posix()
        elif _inside(path, Path('/usr/bin')):
            program = str(path)
        else:
            raise ValueError('executable must belong to the fixture, repository or system toolchain')
        if not isinstance(arguments, (tuple, list)) or any(not isinstance(item, str) or '\0' in item for item in arguments):
            raise ValueError('native arguments must be NUL-free strings')
        argv = [str(BWRAP), '--unshare-user', '--unshare-pid', '--unshare-net',
                '--unshare-ipc', '--unshare-uts', '--die-with-parent', '--new-session',
                '--ro-bind', '/usr', '/usr']
        for name in ('bin', 'lib', 'lib64'):
            host = Path('/') / name
            if host.is_symlink():
                argv.extend(('--symlink', os.readlink(host), str(host)))
            elif host.is_dir():
                argv.extend(('--ro-bind', str(host), str(host)))
        argv += ['--ro-bind', str(self.sqlite_library), self.sqlite_destination]
        argv += ['--ro-bind', str(self.system_files), '/etc', '--dev', '/dev', '--proc', '/proc', '--ro-bind', str(self.repo), '/app',
                 '--bind', str(self.root), '/fixture']
        if self.artifacts is not None:
            argv += ['--bind', str(self.artifacts), '/artifacts']
        if expected_sha256 is not None:
            if not re.fullmatch('[0-9a-f]{64}', expected_sha256) or receipt is None:
                raise ValueError('sealed native execution requires its hash and receipt')
            receipt = Path(receipt)
            if self.artifacts is None or receipt.parent != self.artifacts or receipt.exists() or receipt.is_symlink():
                raise ValueError('native launch receipt must be new and owned')
            program = '/native/power-timeline-executable'
            argv += ['--perms', '0500', '--ro-bind-data', 'POWER_TIMELINE_SEALED_ELF_FD', program]
            # bind-data unlinks its backing file; Linux current_exe() includes
            # this suffix. Keep that exact name usable by independent guards
            # and test descendants, pointing only to the same read-only object.
            argv += ['--symlink', program, program + ' (deleted)']
        argv += ['--remount-ro', '/proc', '--remount-ro', '/dev', '--remount-ro', '/', '--chdir', '/fixture', '--clearenv', '--setenv', 'HOME', '/fixture',
                 '--setenv', 'TMPDIR', '/fixture', '--setenv', 'PATH', '/usr/bin:/bin',
                 '--setenv', 'LANG', 'C.UTF-8', '--', program, *arguments]
        if expected_sha256 is not None:
            bound = dict(identity or {})
            if objects:
                bound['objects'] = []
                for source, digest, destination in objects:
                    source = Path(source).resolve(strict=True)
                    if not (_inside(source, self.repo) or _inside(source, self.root)) or not source.is_file() or not re.fullmatch('[0-9a-f]{64}', digest) or destination not in ('/native/fixture-core', '/native/production-core'):
                        raise ValueError('invalid native auxiliary object')
                    bound['objects'].append({'source': str(source), 'sha256': digest, 'destination': destination})
            argv = [sys.executable, '-B', str(self.repo / 'tests/fixtures/native_exec.py'),
                    str(path), expected_sha256, str(receipt), json.dumps(bound, sort_keys=True), *argv]
        env = {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'}
        if expected_sha256 is not None and os.environ.get('LD_LIBRARY_PATH'):
            env['LD_LIBRARY_PATH'] = os.environ['LD_LIBRARY_PATH']
        return argv, env
