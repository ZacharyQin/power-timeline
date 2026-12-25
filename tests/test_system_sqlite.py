"""System SQLite build inputs and runtime linkage must fail closed on tampering."""
import hashlib
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import system_sqlite as sqlite


class SystemSQLiteTests(unittest.TestCase):
    def test_valid_cache_is_used_without_network_and_invalid_cache_is_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / 'backend-rs/target/sqlite-sysroot/libsqlite3.so'
            path.parent.mkdir(parents=True)
            path.write_bytes(b'owned library')
            with patch.object(sqlite, 'LIBRARY_SHA256', hashlib.sha256(path.read_bytes()).hexdigest()), patch.object(sqlite.urllib.request, 'urlopen') as network:
                self.assertEqual(sqlite.prepare(root), path)
                network.assert_not_called()
                path.write_bytes(b'tampered')
                with self.assertRaisesRegex(ValueError, 'invalid pinned'):
                    sqlite.prepare(root)
                network.assert_not_called()

    def test_symlink_cache_is_rejected_even_when_bytes_match(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / 'backend-rs/target/sqlite-sysroot/libsqlite3.so'
            path.parent.mkdir(parents=True)
            target = root / 'foreign'; target.write_bytes(b'owned library')
            path.symlink_to(target)
            with patch.object(sqlite, 'LIBRARY_SHA256', hashlib.sha256(target.read_bytes()).hexdigest()):
                with self.assertRaisesRegex(ValueError, 'invalid pinned'):
                    sqlite.cached_library(root)
            self.assertEqual(target.read_bytes(), b'owned library')

    def test_package_digest_is_checked_before_extraction_or_cache_write(self):
        with tempfile.TemporaryDirectory() as folder:
            with patch.object(sqlite.urllib.request, 'urlopen', return_value=io.BytesIO(b'bad package')), patch.object(sqlite.subprocess, 'run') as extract:
                with self.assertRaisesRegex(ValueError, 'package SHA-256'):
                    sqlite.prepare(folder)
                extract.assert_not_called()
            self.assertFalse((Path(folder) / 'backend-rs/target/sqlite-sysroot/libsqlite3.so').exists())

    def test_extracted_library_digest_is_checked_before_publishing(self):
        with tempfile.TemporaryDirectory() as folder:
            package = b'owned package'
            with patch.object(sqlite, 'PACKAGE_SHA256', hashlib.sha256(package).hexdigest()), patch.object(sqlite.urllib.request, 'urlopen', return_value=io.BytesIO(package)), patch.object(sqlite.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, b'bad library', b'')):
                with self.assertRaisesRegex(ValueError, 'library SHA-256'):
                    sqlite.prepare(folder)
            self.assertFalse((Path(folder) / 'backend-rs/target/sqlite-sysroot/libsqlite3.so').exists())

    def test_private_rpath_or_missing_system_dependency_is_rejected(self):
        for dynamic in ('', '(NEEDED) Shared library: [libsqlite3.so.0]\n(RUNPATH) Library runpath: [/tmp/private]', '(NEEDED) Shared library: [libsqlite3.so.0]\n(RPATH) Library rpath: [/tmp/private]'):
            with self.subTest(dynamic=dynamic), patch.object(sqlite.subprocess, 'check_output', return_value=dynamic):
                with self.assertRaisesRegex(ValueError, 'system libsqlite3'):
                    sqlite.validate_linkage('owned ELF')

    def test_bundled_sqlite_symbols_are_rejected_but_imports_are_accepted(self):
        dynamic = '(NEEDED) Shared library: [libsqlite3.so.0]\n(NEEDED) Shared library: [libc.so.6]'
        with patch.object(sqlite.subprocess, 'check_output', side_effect=[dynamic, '0000 g DF .text 0001 Base sqlite3_open_v2']):
            with self.assertRaisesRegex(ValueError, 'bundled SQLite'):
                sqlite.validate_linkage('owned ELF')
        with patch.object(sqlite.subprocess, 'check_output', side_effect=[dynamic, '0000 DF *UND* 0000 Base sqlite3_set_clientdata']):
            with self.assertRaisesRegex(ValueError, 'post-3.42 SQLite symbol'):
                sqlite.validate_linkage('owned ELF')
        with patch.object(sqlite.subprocess, 'check_output', side_effect=[dynamic, '0000 DF *UND* 0000 Base sqlite3_open_v2']):
            self.assertEqual(sqlite.validate_linkage('owned ELF'), ['libc.so.6', 'libsqlite3.so.0'])
