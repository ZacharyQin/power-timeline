"""Full Plugin startup/RPC/unload with real SQLite and guarded OS fixtures."""
import concurrent.futures
import json
from pathlib import Path
import re
import time
import unittest
import uuid

from fixtures.scenarios import NOW
from helpers.fixture_process import FixtureProcess, ROOT


class PluginLifecycleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): cls.fixture = FixtureProcess()
    @classmethod
    def tearDownClass(cls): cls.fixture.close()
    def setUp(self): self.fixture.reset()
    def rpc(self, method, *args): return self.fixture.rpc(method, *args)
    def clear(self, category): return self.rpc('clear_storage', category, True, str(uuid.uuid4()))

    def wait_for(self, predicate):
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            if predicate(): return
            time.sleep(.01)
        self.fail('fixture condition timed out')

    def test_unload_drains_live_reader_before_releasing_lock(self):
        self.fixture.control('hold-history')
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            reader = executor.submit(self.rpc, 'get_timeline', NOW - 86400, NOW + 1)
            self.wait_for(lambda: self.fixture.state()['reader_blocked'])
            restart = executor.submit(self.fixture.request, '/fixture/restart', {})
            try:
                self.wait_for(lambda: self.fixture.state()['stopping'])
                self.assertFalse(restart.done())
                self.assertTrue(self.fixture.control('probe-ownership')['locked'])
            finally:
                self.fixture.control('release-history')
            self.assertGreater(len(reader.result(timeout=3)['points']), 100)
            self.assertEqual(restart.result(timeout=3)['stats']['samples'], 183)

    def test_history_cutover_waits_for_real_reader_and_rotates_after_it_finishes(self):
        self.fixture.control('hold-history')
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            reader = executor.submit(self.rpc, 'get_timeline', NOW - 86400, NOW + 1)
            self.wait_for(lambda: self.fixture.state()['reader_blocked'])
            removal = executor.submit(self.clear, 'history')
            try:
                self.wait_for(lambda: self.fixture.state()['pending_operations'] == 1)
                self.assertFalse(removal.done())
                self.assertTrue(self.fixture.control('probe-ownership')['locked'])
            finally:
                self.fixture.control('release-history')
            self.assertGreater(len(reader.result(timeout=3)['points']), 100)
            self.assertEqual(removal.result(timeout=3)['state'], 'completed')
            self.assertLess(self.fixture.state()['stats']['samples'], 5)

    def test_cancelled_native_icon_writer_drains_before_clear(self):
        result = self.fixture.control('cancel-icon-before-clear')
        self.assertTrue(result['cancelled'] and result['native_request_retained'] and result['telemetry_unblocked'] and result['clear_blocked'])
        self.assertEqual((result['state'], result['pending']), ('completed', 0))
        self.assertIsNone(result['cached']['source'])
        self.assertEqual(self.rpc('get_storage_operation', result['operation_id'])['state'], 'completed')

    def test_cancelled_native_reader_drains_before_history_cutover(self):
        epoch = self.rpc('get_snapshot')['epoch']
        result = self.fixture.control('cancel-reader-before-clear')
        self.assertTrue(result['cancelled'] and result['native_request_retained'] and result['clear_blocked'])
        self.assertEqual((result['state'], result['pending']), ('completed', 0))
        self.assertNotEqual(self.rpc('get_snapshot')['epoch'], epoch)
        self.assertTrue(self.fixture.control('probe-ownership')['locked'])
        self.fixture.control('advance')
        self.assertEqual(self.rpc('get_snapshot')['status'], 'recording')

    def test_sampler_io_failure_publishes_error_and_replacement_recovers(self):
        self.fixture.control('fail-sensor-once')
        self.fixture.control('advance')
        self.assertEqual(self.rpc('get_snapshot')['status'], 'error')
        self.assertIn('sensor I/O', self.rpc('get_snapshot')['error'])
        self.assertEqual(self.clear('history')['state'], 'completed')
        self.assertEqual(self.rpc('get_snapshot')['status'], 'recording')

    def test_public_rpc_contract_matches_frontend(self):
        declared = set(re.findall(r'callable[\s\S]*?\("([a-z_]+)"\)', (ROOT / 'src/backend.ts').read_text()))
        available = set(self.fixture.request('/fixture/meta')['methods'])
        self.assertEqual(available, declared)
        with self.assertRaisesRegex(RuntimeError, 'unknown public'): self.rpc('_unload')

    def test_real_main_records_and_advances(self):
        before = self.rpc('get_snapshot')
        self.assertEqual(before['status'], 'recording')
        self.assertEqual(before['sample']['timestamp'], NOW)
        self.assertEqual(before['sample']['system_w'], 8.0)
        self.fixture.control('advance', seconds=1)
        after = self.rpc('get_snapshot')
        self.assertEqual(after['epoch'], before['epoch'])
        self.assertGreater(after['revision'], before['revision'])
        self.assertEqual(after['sample']['timestamp'], NOW + 1)
        events = self.fixture.request('/fixture/events?after=0')['events']
        self.assertTrue(any(row['name'] == 'snapshot_changed' for row in events))

    def test_full_history_sessions_detail_and_pagination(self):
        groups = self.rpc('get_game_history')
        self.assertEqual({row['game_id'] for row in groups['games']}, {'10', '20'})
        self.assertGreater(groups['games'][0]['system_wh'], 0)
        page = self.rpc('get_game_history', None, None, None, 'process', 'energy', 1, 1)
        self.assertEqual(page['total'], 2)
        self.assertEqual(len(page['games']), 1)
        sessions = self.rpc('get_game_history', '10')['sessions']
        ended = next(row for row in sessions if row['status'] == 'ended')
        detail = self.rpc('get_session_detail', ended['session_id'], 30)
        self.assertEqual(detail['session']['game_id'], '10')
        self.assertLessEqual(len(detail['timeline']['points']), 30)
        timeline = self.rpc('get_timeline', NOW - 86400, NOW + 1, 40, 3600)
        self.assertLessEqual(len(timeline['points']), 40)
        self.assertGreater(timeline['system_wh'], 0)
        self.assertGreater(timeline['coverage_seconds'], 0)

    def test_health_history_and_live_power_information(self):
        history = self.rpc('get_battery_health')
        self.assertEqual(len(history['points']), 6)
        self.assertTrue(all(point['health_percent'] == 102 for point in history['points']))
        info = self.rpc('get_power_info', True)
        self.assertEqual(info['battery']['capacity_ratio_percent'], 102)
        self.assertEqual(info['battery']['cycle_count'], 45)
        self.assertTrue(any(row.get('boundary') == 'upower' for row in self.fixture.state()['audit']))

    def test_external_power_does_not_become_system_discharge(self):
        self.fixture.control('supply', external=True)
        current = self.rpc('get_snapshot')['sample']
        self.assertEqual(current['supply'], 'external')
        self.assertIsNone(current['system_w'])
        self.assertEqual(self.rpc('get_snapshot')['status'], 'recording')

    def test_storage_inventory_has_five_categories_and_independent_quota(self):
        usage = self.rpc('get_storage_usage')
        self.assertEqual([row['id'] for row in usage['categories']], ['history', 'health', 'icons', 'backups', 'settings'])
        self.assertEqual(usage['total_bytes'], sum(row['bytes'] for row in usage['categories']))
        self.assertAlmostEqual(sum(row['percent'] for row in usage['categories']), 100)
        self.assertEqual(self.rpc('get_snapshot')['storage_limit_bytes'], 256 * 1024 * 1024)

    def test_backup_only_clear_preserves_history_and_continues_sampling(self):
        before = self.fixture.state()['stats']
        result = self.clear('backups')
        self.assertEqual(result['state'], 'completed')
        self.assertEqual(self.fixture.state()['stats'], before)
        self.assertEqual(next(row['bytes'] for row in result['usage']['categories'] if row['id'] == 'backups'), 0)
        self.fixture.control('advance')
        self.assertGreater(self.fixture.state()['stats']['samples'], before['samples'])

    def test_confirmation_category_and_identity_fail_before_deletion(self):
        before = self.fixture.state()['stats']
        for category, confirmed, identity in [('all', False, str(uuid.uuid4())), ('all', 1, str(uuid.uuid4())),
                                              ('other', True, str(uuid.uuid4())), ('all', True, 'invalid')]:
            with self.subTest(category=category, confirmed=confirmed, identity=identity):
                with self.assertRaises(RuntimeError): self.rpc('clear_storage', category, confirmed, identity)
                self.assertEqual(self.fixture.state()['stats'], before)

    def test_history_clear_rotates_epoch_but_receipt_replay_preserves_new_samples(self):
        original = self.rpc('get_snapshot')['epoch']
        identity = str(uuid.uuid4())
        result = self.rpc('clear_storage', 'history', True, identity)
        self.assertEqual(result['state'], 'completed')
        self.assertNotEqual(self.rpc('get_snapshot')['epoch'], original)
        self.fixture.control('advance')
        before_replay = self.fixture.state()['stats']
        self.assertLess(before_replay['samples'], 10)
        self.rpc('clear_storage', 'history', True, identity)
        self.assertEqual(self.fixture.state()['stats'], before_replay)
        with self.assertRaisesRegex(RuntimeError, 'another category'): self.rpc('clear_storage', 'health', True, identity)

    def test_lost_result_reconciles_from_persistent_receipt_after_backend_restart(self):
        identity = str(uuid.uuid4())
        self.fixture.control('events', enabled=False)
        self.fixture.control('fault', method='clear_storage', kind='lose')
        with self.assertRaisesRegex(RuntimeError, 'lost completed response'): self.rpc('clear_storage', 'all', True, identity)
        before_restart = self.rpc('get_snapshot')['epoch']
        self.fixture.request('/fixture/restart', {})
        result = self.rpc('get_storage_operation', identity)
        self.assertEqual(result['state'], 'completed')
        self.assertNotEqual(self.rpc('get_snapshot')['epoch'], before_restart)
        self.assertEqual(self.fixture.state()['clear_submissions'], 0)
        self.assertIsNone(self.rpc('get_storage_operation', str(uuid.uuid4())))

    def test_icon_archive_survives_source_disappearance(self):
        first = self.rpc('get_game_icon', '10', '1')
        self.assertIn('/customimages/', first['source'])
        saved = self.rpc('remember_game_icon', '10', '1', first['source'])
        self.assertTrue(saved['stored'])
        self.fixture.control('remove-icon')
        cached = self.rpc('get_game_icon', '10', '1')
        self.assertTrue(cached['cached'])
        self.assertTrue(cached['source'].startswith('data:image/png;base64,'))
        self.assertNotIn('source', self.rpc('get_game_icon', '10', '1', cached['revision']))
        self.assertEqual(self.clear('icons')['state'], 'completed')

    def test_real_fan_state_machine_restores_owned_hardware(self):
        maximum = self.rpc('set_fan_mode', 'maximum')
        self.assertEqual(maximum['mode'], 'maximum')
        self.assertEqual(self.fixture.state()['fan_target'], 7300)
        self.assertEqual(self.rpc('set_fan_mode', 'automatic')['mode'], 'automatic')
        self.assertEqual(self.fixture.state()['fan_target'], 0)
        with self.assertRaises(RuntimeError): self.rpc('set_fan_mode', 'not-a-mode')

    def test_sailing_real_child_guard_and_settings_clear_restore_charge(self):
        self.rpc('update_native_charge_settings', True, 80)
        result = self.rpc('set_sailing_mode', True, 10)
        self.assertTrue(result['enabled'])
        self.assertEqual(self.fixture.state()['hardware_limit'], 70)
        self.assertEqual(self.clear('settings')['state'], 'completed')
        self.assertFalse(self.rpc('get_sailing_status')['enabled'])
        self.assertEqual(self.fixture.state()['hardware_limit'], 80)

    def test_restart_reacquires_real_locks_and_restores_active_controllers(self):
        before = self.fixture.state()['stats']['samples']
        epoch = self.rpc('get_snapshot')['epoch']
        self.rpc('set_fan_mode', 'maximum')
        self.rpc('update_native_charge_settings', True, 80)
        self.rpc('set_sailing_mode', True, 10)
        restored = self.fixture.request('/fixture/restart', {})
        self.assertEqual(restored['fan_target'], 0)
        self.assertEqual(restored['hardware_limit'], 80)
        self.assertGreater(restored['stats']['samples'], before)
        self.assertNotEqual(restored['epoch'], epoch)

    def test_partial_startup_failure_can_recover_by_history_replacement(self):
        self.fixture.reset('startup-failure')
        self.assertEqual(self.rpc('get_snapshot')['status'], 'error')
        self.fixture.control('startup-repair')
        self.assertEqual(self.clear('history')['state'], 'completed')
        self.assertEqual(self.rpc('get_snapshot')['status'], 'recording')

    def test_fan_failure_does_not_stop_recorder(self):
        self.fixture.reset('fan-unavailable')
        self.assertFalse(self.rpc('get_fan_status')['available'])
        self.fixture.control('advance')
        self.assertEqual(self.rpc('get_snapshot')['status'], 'recording')
        with self.assertRaisesRegex(RuntimeError, 'unavailable'): self.rpc('set_fan_mode', 'maximum')

    def test_missing_and_ambiguous_batteries_do_not_create_false_health(self):
        for scenario in ('missing-sensors', 'ambiguous-battery'):
            with self.subTest(scenario=scenario):
                self.fixture.reset(scenario)
                info = self.rpc('get_power_info', False)
                self.assertIsNone(info['battery']['percent'])
                self.assertIsNone(self.rpc('get_snapshot')['sample']['system_w'])
                self.assertEqual(self.rpc('get_snapshot')['status'], 'recording')

    def test_unsupported_database_recovers_without_reusing_failed_recorder(self):
        self.fixture.reset('unsupported-history')
        self.assertEqual(self.rpc('get_snapshot')['status'], 'error')
        self.assertEqual(self.clear('history')['state'], 'completed')
        self.assertEqual(self.rpc('get_snapshot')['status'], 'recording')
        self.assertTrue(self.rpc('get_storage_usage')['total_bytes'])

    def test_legacy_database_migrates_under_same_path_boundary(self):
        self.fixture.reset('legacy-history')
        snapshot = self.rpc('get_snapshot')
        self.assertEqual(snapshot['status'], 'recording', snapshot['error'])
        self.assertGreaterEqual(self.fixture.state()['stats']['samples'], 4)
        backups = next(row for row in self.rpc('get_storage_usage')['categories'] if row['id'] == 'backups')
        self.assertGreater(backups['bytes'], 0)


    def test_diagnostics_and_updater_rpcs_work_inside_native_sandbox(self):
        self.fixture.reset('standard')
        # Start share auto-generates report if none cached yet
        started = self.rpc('start_diagnostic_share', 60, 'zh-cn', {'route': 'settings', 'recent_errors': [{'at': 1.0, 'source': 'rpc', 'message': 'demo'}]})
        self.assertTrue(started['active'])
        self.assertEqual(started['locale'], 'zh-cn')
        self.assertEqual(started['feedback_email'], 'eliasjohnston2732@gmail.com')
        live = self.rpc('get_diagnostic_share_status')
        self.assertTrue(live['active'])
        stopped = self.rpc('stop_diagnostic_share')
        self.assertFalse(stopped['active'])

        report = self.rpc('generate_diagnostic_report')
        self.assertEqual(report['feedback_email'], 'eliasjohnston2732@gmail.com')
        self.assertGreater(report['size_bytes'], 100)
        uploaded = self.rpc('upload_diagnostic_report', 'hardware', 'zh-cn', {'route': 'settings'})
        self.assertTrue(uploaded['code'].startswith('PT-'))
        self.assertEqual(uploaded['report']['cloud_code'], uploaded['code'])
        tel_st = self.rpc('get_usage_telemetry_status')
        self.assertTrue(tel_st['enabled'])
        tel_off = self.rpc('set_usage_telemetry_enabled', False)
        self.assertFalse(tel_off['enabled'])
        self.assertIsNone(tel_off['sample_payload']['install_id'])
        tel_on = self.rpc('set_usage_telemetry_enabled', True)
        self.assertTrue(tel_on['enabled'])

        status = self.rpc('get_update_status')
        self.assertFalse(status['restart_required'])
        mirrored = self.rpc('set_update_mirror', 'https://mirror.example.com/')
        self.assertEqual(mirrored['mirror_prefix'], 'https://mirror.example.com')
        cleared = self.rpc('set_update_mirror', '')
        self.assertEqual(cleared['mirror_prefix'], '')
        with self.assertRaisesRegex(RuntimeError, 'https://'):
            self.rpc('set_update_mirror', 'http://insecure.example.com')
        checked = self.rpc('check_for_updates', True)
        self.assertIsNotNone(checked['last_error'])
        with self.assertRaisesRegex(RuntimeError, 'update|manifest|latest'):
            self.rpc('install_update')
        with self.assertRaisesRegex(RuntimeError, 'restart'):
            self.rpc('restart_plugin_loader')
        gamepads = self.rpc('list_gamepads')
        self.assertIn('devices', gamepads)
        self.rpc('set_gamepad_test', True, 'steam_deck')
        self.rpc('trigger_gamepad_rumble', 'steam_deck', 0.4, 0.4, 80)
        self.rpc('set_gamepad_feature', 'steam_deck', 'player_led', {'slot': 1})
        self.rpc('set_gamepad_test', False)


    def test_external_steamos_sqlite_close_across_live_advances_preserves_wal_and_history_queries(self):
        import subprocess
        import sys
        sys.path.insert(0, str(ROOT / 'scripts'))
        from system_sqlite import cached_library
        sqlite_so = cached_library(ROOT)

        def active_db():
            dbs = sorted(
                Path(self.fixture.meta['root']).glob('case-*/data/timeline.sqlite3'),
                key=lambda p: p.stat().st_mtime_ns,
            )
            self.assertTrue(dbs, 'expected active fixture timeline.sqlite3')
            return dbs[-1]

        def external_sqlite342_count(db_file):
            probe = (
                "import ctypes, sys\n"
                "lib = ctypes.CDLL(sys.argv[1])\n"
                "db = ctypes.c_void_p()\n"
                "assert lib.sqlite3_open(sys.argv[2].encode(), ctypes.byref(db)) == 0\n"
                "out = []\n"
                "CB = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_int, ctypes.POINTER(ctypes.c_char_p), ctypes.POINTER(ctypes.c_char_p))\n"
                "cb = CB(lambda _u, _n, vals, _names: (out.append(ctypes.string_at(vals[0]).decode()), 0)[1])\n"
                "assert lib.sqlite3_exec(db, b'SELECT COUNT(*) FROM samples;', cb, None, None) == 0\n"
                "assert lib.sqlite3_close(db) == 0\n"
                "print(out[0])\n"
            )
            raw = subprocess.check_output(
                [sys.executable, '-c', probe, str(sqlite_so), str(db_file)],
                text=True,
            ).strip()
            return int(raw)

        db_file = active_db()
        c0 = external_sqlite342_count(db_file)
        self.assertTrue(Path(f'{db_file}-shm').exists() and Path(f'{db_file}-wal').exists())
        self.fixture.control('advance', seconds=2)
        self.fixture.control('advance', seconds=2)
        c1 = external_sqlite342_count(db_file)
        self.assertEqual(c1, c0 + 2)
        self.assertTrue(Path(f'{db_file}-shm').exists() and Path(f'{db_file}-wal').exists())
        tl = self.rpc('get_timeline', NOW - 3600, NOW + 10, 600, 60, True)
        self.assertGreater(len(tl['points']), 0)
        gh = self.rpc('get_game_history')
        self.assertEqual({row['game_id'] for row in gh['games']}, {'10', '20'})

        self.fixture.reset('empty')
        empty_db = active_db()
        self.assertEqual(external_sqlite342_count(empty_db), 1)
        st = self.fixture.control('seed-many-sessions', count=4)
        self.assertGreater(st['stats']['samples'], 1)
        self.assertEqual(external_sqlite342_count(empty_db), st['stats']['samples'])
        seeded_hist = self.rpc('get_game_history', '10', None, None, 'system', 'recent', 0, 50)
        self.assertEqual(len(seeded_hist['sessions']), 8)

if __name__ == '__main__': unittest.main()
