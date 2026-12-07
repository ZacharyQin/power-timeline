"""Isolation probes execute in short-lived child processes and private fixtures."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[1]


class IsolationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='power-isolation-tests-')
        self.addCleanup(self.temp.cleanup)
        self.parent = Path(self.temp.name)
        self.root = self.parent / 'fixture'
        self.root.mkdir()
        (self.root / '.power-timeline-fixture').write_text('power-timeline-fixture-v1\n')
        self.outside = self.parent / 'outside'
        self.outside.mkdir()
        (self.outside / 'sentinel').write_text('private')
        (self.root / 'escape').symlink_to(self.outside, target_is_directory=True)

    def child(self, program):
        source = '''
import os, sys
from pathlib import Path
sys.dont_write_bytecode = True
root, repo, outside = map(Path, sys.argv[1:])
sys.path.insert(0, str(repo / 'tests'))
sys.path.insert(0, str(repo))
from fixtures.isolation import HostIsolation
''' + textwrap.dedent(program)
        result = subprocess.run([sys.executable, '-B', '-c', source, str(self.root), str(ROOT), str(self.outside)],
                                env={'HOME': str(self.root), 'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8', 'PYTHONNOUSERSITE': '1', 'PYTHONDONTWRITEBYTECODE': '1'},
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def test_missing_marker_and_dangerous_root_rejected(self):
        self.child('''
try: HostIsolation(outside, repo)
except ValueError: pass
else: raise AssertionError('missing marker accepted')
try: HostIsolation(Path('/'), repo)
except ValueError: pass
else: raise AssertionError('dangerous root accepted')
''')

    def test_file_fd_uri_network_and_process_boundaries(self):
        self.child('''
import sqlite3, socket, subprocess
outside_fd = os.open(outside / 'sentinel', os.O_RDWR)
isolation = HostIsolation(root, repo).install()
(root / 'inside').write_text('ok')
assert (root / 'inside').read_text() == 'ok'
(root / 'inside').unlink()
fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
try:
    probes = [
      lambda: (root / 'escape/sentinel').read_text(),
      lambda: os.open('../outside/sentinel', os.O_RDONLY, dir_fd=fd),
      lambda: sqlite3.connect('file:' + str(outside / 'escape.db') + '?mode=rwc', uri=True),
      lambda: open('/dev/mem', 'rb'),
      lambda: socket.socket(socket.AF_UNIX, socket.SOCK_STREAM),
      lambda: socket.socket(socket.AF_INET, socket.SOCK_DGRAM),
      lambda: socket.socket(socket.AF_INET6, socket.SOCK_STREAM),
      lambda: socket.socket(socket.AF_INET, socket.SOCK_STREAM).connect(('8.8.8.8', 53)),
      lambda: subprocess.run(['/bin/true']),
      lambda: os.setuid(os.getuid()),
      lambda: os.read(outside_fd, 1),
      lambda: os.fstat(outside_fd),
      lambda: os.write(outside_fd, b'bad'),
      lambda: os.ftruncate(outside_fd, 0),
      lambda: os.utime(outside / 'sentinel', None),
      lambda: os.scandir(outside),
      lambda: os.rename(root / 'safe.sqlite', outside / 'stolen'),
      lambda: open('/proc/self/environ', 'rb'),
    ]
    for probe in probes:
        try: probe()
        except (PermissionError, ValueError): pass
        else: raise AssertionError('unsafe action accepted')
finally:
    os.close(fd)
    os.close(outside_fd)
server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
server.bind(('127.0.0.1', 0)); server.listen(1)
port = server.getsockname()[1]; isolation.allow_loopback_port(port)
client = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
client.connect(('127.0.0.1', port)); accepted, _ = server.accept()
accepted.close(); client.close(); server.close()
conn = sqlite3.connect(root / 'safe.sqlite')
conn.execute('create table records (id integer)')
try: conn.execute('attach database ? as foreign_db', (str(outside / 'escape.db'),))
except sqlite3.DatabaseError: pass
else: raise AssertionError('sqlite attach escaped')
conn.close()
assert (root / 'safe.sqlite').exists()
from py_modules.data_storage import DataStorage
assert DataStorage(root).usage()['total_bytes'] > 0
''')
        self.assertFalse((self.outside / 'escape.db').exists())
        self.assertEqual((self.outside / 'sentinel').read_text(), 'private')

    def test_sqlite_attach_bindings_are_validated_on_every_execution(self):
        self.child('''
import sqlite3
with sqlite3.connect(root / 'source.sqlite') as source:
    source.execute('CREATE TABLE example (value TEXT)')
    source.execute("INSERT INTO example VALUES ('fixture')")
isolation = HostIsolation(root, repo).install()
with sqlite3.connect(root / 'target.sqlite', uri=True, cached_statements=100) as conn:
    for execute in (conn.execute, conn.cursor().execute):
        sql = 'ATTACH DATABASE ? AS selected'
        execute(sql, ((root / 'source.sqlite').as_uri() + '?mode=ro',))
        assert execute('SELECT value FROM selected.example').fetchone() == ('fixture',)
        execute('DETACH DATABASE selected')
        for path in (str(outside / 'escape.db'), (outside / 'escape.db').as_uri() + '?mode=rwc', str(root / 'escape/escape.db')):
            try: execute(sql, (path,))
            except sqlite3.DatabaseError: pass
            else: raise AssertionError('cached or cursor ATTACH escaped')
        execute('ATTACH DATABASE :path AS selected', {'path': str(root / 'source.sqlite')})
        execute('DETACH DATABASE selected')
    conn.executescript("ATTACH DATABASE '" + str(root / 'source.sqlite') + "' AS selected; DETACH DATABASE selected;")
    for sql in ("ATTACH DATABASE '" + str(outside / 'escape.db') + "' AS selected;", "ATTACH DATABASE '" + str(root / 'escape/escape.db') + "' AS selected;"):
        try: conn.executescript(sql)
        except sqlite3.DatabaseError: pass
        else: raise AssertionError('literal script ATTACH escaped')
    for execute in (conn.execute, conn.cursor().execute):
        try: execute("ATTACH DATABASE (? || '') AS selected", (str(outside / 'escape.db'),))
        except sqlite3.DatabaseError: pass
        else: raise AssertionError('unrecognized ATTACH expression accepted')
''')
        self.assertFalse((self.outside / 'escape.db').exists())

    def test_real_guard_restores_only_fixture_hardware(self):
        self.child('''
import json, subprocess, time
state = root / 'data/sailing'; state.mkdir(parents=True)
cap = root / 'sys/cap'; cap.parent.mkdir(); cap.write_text('70')
session = 'a' * 32
record = {'session':session,'active':True,'hardware':str(cap),'original':80,'owned':70,'pending':None,'native_changed':False}
(state / 'recovery.json').write_text(json.dumps(record))
(state / 'heartbeat').touch()
os.utime(state / 'heartbeat', (0, 0))
isolation = HostIsolation(root, repo).install()
command = isolation.guard_command(state, session, os.getpid())
try: subprocess.run(command, timeout=2, start_new_session=True)
except PermissionError: pass
else: raise AssertionError('inherited environment accepted')
child = subprocess.run(command, capture_output=True, text=True, timeout=8, start_new_session=True, env=isolation.guard_environment())
assert child.returncode == 0, child.stderr
assert cap.read_text().strip() == '80'
assert json.loads((state / 'recovery.json').read_text())['active'] is False
''')

    def test_guard_denies_hardware_tampering_after_start(self):
        self.child('''
import json, subprocess, time
state = root / 'data/sailing'; state.mkdir(parents=True)
cap = root / 'sys/cap'; cap.parent.mkdir(); cap.write_text('70')
session = 'c' * 32
record = {'session':session,'active':True,'hardware':str(cap),'original':80,'owned':70,'pending':None,'native_changed':False}
(state / 'recovery.json').write_text(json.dumps(record))
(state / 'heartbeat').touch(); os.utime(state / 'heartbeat', (0, time.monotonic()))
isolation = HostIsolation(root, repo).install()
command = isolation.guard_command(state, session, os.getpid())
child = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True, env=isolation.guard_environment())
deadline = time.monotonic() + 4
while not (state / ('guard-' + session + '.ready')).exists():
    if child.poll() is not None or time.monotonic() >= deadline: raise AssertionError('guard not ready')
    time.sleep(.02)
record['hardware'] = str(outside / 'sentinel')
(state / 'recovery.json').write_text(json.dumps(record))
os.utime(state / 'heartbeat', (0, 0))
out, err = child.communicate(timeout=8)
assert child.returncode != 0, (out, err)
assert 'PermissionError' in err, err
''')
        self.assertEqual((self.outside / 'sentinel').read_text(), 'private')

    def test_guard_rejects_escaped_recovery_before_process_start(self):
        self.child('''
import json
state = root / 'data/sailing'; state.mkdir(parents=True)
session = 'b' * 32
(state / 'recovery.json').write_text(json.dumps({'session':session,'active':True,'hardware':str(outside / 'sentinel')}))
isolation = HostIsolation(root, repo).install()
try: isolation.guard_command(state, session, os.getpid())
except PermissionError: pass
else: raise AssertionError('outside hardware accepted')
''')
        self.assertEqual((self.outside / 'sentinel').read_text(), 'private')


if __name__ == '__main__':
    unittest.main()
