"""OS-launcher regressions; no production paths or services are made writable."""
import errno
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from fixtures.native_isolation import MARKER, MARKER_CONTENT, NativeIsolation

REPO = Path(__file__).resolve().parents[1]

PROBE = r'''
import errno,json,os,pathlib,pwd,socket,sqlite3,subprocess,sys
assert pwd.getpwuid(os.getuid()).pw_name == 'fixture'
root=pathlib.Path('/fixture')
assert not pathlib.Path(sys.argv[1]).exists()
assert not pathlib.Path('/sys/class/power_supply').exists()
assert not pathlib.Path('/dev/mem').exists()
assert not pathlib.Path('/run').exists()
assert not pathlib.Path('/home').exists()
assert not pathlib.Path('/proc/'+sys.argv[2]+'/stat').exists()
assert os.environ.get('HOME')=='/fixture'
for path in ('/etc/passwd','/app/.owned-isolation-negative','/usr/.owned-isolation-negative','/.owned-isolation-negative','/dev/.owned-isolation-negative','/dev/shm/.owned-isolation-negative'):
    try:
        pathlib.Path(path).write_text('owned probe')
    except OSError as error:
        assert error.errno==errno.EROFS,(path,error)
    else:
        raise AssertionError('readonly boundary was writable: '+path)
try:
    (root/'outside-link').read_text()
except OSError:
    pass
else:
    raise AssertionError('external symlink was readable')
if len(sys.argv)<4:
    with sqlite3.connect(root/'owned.sqlite3') as db:
        db.execute('CREATE TABLE owned(value TEXT)')
        db.execute('INSERT INTO owned VALUES (?)',('fixture',))
        assert db.execute('SELECT value FROM owned').fetchone()[0]=='fixture'
    connection=socket.socket()
    try:
        connection.connect(('192.0.2.1',443))
    except OSError as error:
        assert error.errno==errno.ENETUNREACH,error
    else:
        raise AssertionError('external network was reachable')
    finally:
        connection.close()
    child=subprocess.run(['/usr/bin/python3','-c',sys.argv[3] if len(sys.argv)>3 else pathlib.Path('/fixture/probe.py').read_text(),sys.argv[1],sys.argv[2],'child'],capture_output=True,text=True,close_fds=True,timeout=5)
    assert child.returncode==0,(child.stdout,child.stderr)
print(json.dumps({'boundary':'passed','pid':os.getpid()}))
'''


class NativeIsolationTests(unittest.TestCase):
    def test_rejected_marker_alias_and_artifact_inputs_leave_foreign_data_unchanged(self):
        with tempfile.TemporaryDirectory(prefix='power-timeline-native-validation-') as folder:
            base = Path(folder)
            root = base / 'root'; root.mkdir()
            foreign = base / 'foreign'; foreign.mkdir()
            saved = foreign / 'saved'; saved.write_bytes(b'protected')
            with self.assertRaises((ValueError, FileNotFoundError)):
                NativeIsolation(root, REPO)
            (root / MARKER).write_text(MARKER_CONTENT)
            alias = base / 'alias'; alias.symlink_to(root, target_is_directory=True)
            with self.assertRaises(ValueError):
                NativeIsolation(alias, REPO)
            with self.assertRaises(ValueError):
                NativeIsolation(root, REPO, artifacts=foreign)
            (root / MARKER).unlink()
            (root / MARKER).symlink_to(saved)
            with self.assertRaises((ValueError, OSError)):
                NativeIsolation(root, REPO)
            self.assertEqual(saved.read_bytes(), b'protected')
            self.assertEqual(sorted(p.name for p in foreign.iterdir()), ['saved'])

    def test_real_namespace_sqlite_host_denials_and_descendant_inheritance(self):
        with tempfile.TemporaryDirectory(prefix='power-timeline-native-launcher-') as folder, tempfile.TemporaryDirectory(prefix='power-timeline-outside-probe-') as outside:
            root = Path(folder)
            foreign = Path(outside) / 'saved'; foreign.write_bytes(b'protected')
            (root / MARKER).write_text(MARKER_CONTENT)
            (root / 'probe.py').write_text(PROBE)
            (root / 'outside-link').symlink_to(foreign)
            boundary = NativeIsolation(root, REPO)
            arguments, environment = boundary.command('/usr/bin/python3', ['/fixture/probe.py', str(foreign), str(os.getpid())])
            result = subprocess.run(arguments, env=environment, close_fds=True,
                                    stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            payload = json.loads(result.stdout)
            self.assertEqual(payload['boundary'], 'passed')
            self.assertNotEqual(payload['pid'], os.getpid())
            self.assertEqual(foreign.read_bytes(), b'protected')
            self.assertTrue((root / 'owned.sqlite3').is_file())


if __name__ == '__main__':
    unittest.main()
