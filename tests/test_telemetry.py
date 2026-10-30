"""Sensor decoding against canonical owned sysfs trees, including bad ABI/data."""
from pathlib import Path
import struct
import tempfile
import unittest
from fixtures.scenarios import filesystem, gpu_metrics, put
from py_modules.telemetry import Telemetry, decode_gpu_metrics


class TelemetryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.sys, _, _ = filesystem(Path(self.temp.name))
        self.sensors = Telemetry(self.sys)
        self.battery = self.sys / 'class/power_supply/BAT1'
        self.metrics = self.sys / 'class/drm/card0/device/gpu_metrics'

    def test_battery_micro_units_and_gpu_milli_units_remain_distinct(self):
        data = self.sensors.read()
        self.assertEqual((data['battery_w'], data['system_w'], data['voltage_v'], data['current_a']), (8, 8, 8, 1))
        self.assertEqual((data['apu_w'], data['cpu_w'], data['soc_w'], data['gpu_w']), (5, 2, 1, 2))
        self.assertEqual(data['cores_w'], [.5] * 4)
        self.assertEqual(data['rails']['cpu']['voltage_v'], 1)
        self.assertEqual(data['apu_source'], 'gpu_metrics')

    def test_signed_current_does_not_turn_external_charging_into_discharge(self):
        put(self.battery, 'current_now', -1000000)
        put(self.battery, 'status', 'Charging')
        put(self.sys, 'class/power_supply/AC/online', 1)
        data = self.sensors.read()
        self.assertEqual(data['battery_w'], 8)
        self.assertIsNone(data['system_w'])
        self.assertEqual(data['errors']['system_w'], 'not_confirmed_battery_discharge')

    def test_invalid_percentage_is_missing_not_clamped_or_zero(self):
        for value in (-1, 101, 'not-a-number'):
            with self.subTest(value=value):
                put(self.battery, 'capacity', value)
                data = self.sensors.read()
                self.assertIsNone(data['battery_percent'])
                self.assertIn('battery_percent', data['errors'])

    def test_bad_voltage_and_missing_current_cannot_produce_system_watts(self):
        for value in (0, -1, 'broken'):
            with self.subTest(value=value):
                put(self.battery, 'voltage_now', value)
                data = self.sensors.read()
                self.assertIsNone(data['system_w']); self.assertIn('battery_w', data['errors'])
        put(self.battery, 'voltage_now', 8000000)
        (self.battery / 'current_now').unlink()
        self.assertIsNone(self.sensors.read()['system_w'])

    def test_missing_online_flag_is_unknown_supply_even_with_valid_battery(self):
        (self.sys / 'class/power_supply/AC/online').unlink()
        data = self.sensors.read()
        self.assertEqual(data['supply'], 'unknown')
        self.assertIsNone(data['system_w'])
        self.assertEqual(data['errors']['supply'], 'external_supply_unavailable')

    def test_invalid_online_flag_preserves_explicit_error(self):
        put(self.sys, 'class/power_supply/AC/online', 'invalid')
        data = self.sensors.read()
        self.assertEqual(data['supply'], 'unknown'); self.assertIn('supply', data['errors'])

    def test_missing_and_multiple_batteries_have_no_voltage_or_capacity(self):
        put(self.sys, 'class/power_supply/BAT2/type', 'Battery')
        data = self.sensors.read()
        self.assertIsNone(data['battery_percent']); self.assertIsNone(data['voltage_v'])
        self.assertEqual(data['errors']['system_w'], 'battery_missing_or_ambiguous')
        (self.sys / 'class/power_supply/BAT2/type').unlink()
        (self.battery / 'type').unlink()
        self.sensors._next_discovery = 0
        self.assertIsNone(self.sensors.read()['battery_percent'])

    def test_metrics_abi_rejects_truncation_version_and_declared_size(self):
        for raw in (b'', b'123', struct.pack('<HBB', 168, 1, 4) + bytes(164), struct.pack('<HBB', 169, 2, 4) + bytes(164)):
            with self.subTest(length=len(raw)):
                with self.assertRaises(ValueError): decode_gpu_metrics(raw)
        self.metrics.write_bytes(b'broken')
        data = self.sensors.read()
        for name in ('apu_w', 'cpu_w', 'soc_w', 'gpu_w'):
            self.assertIsNone(data[name]); self.assertIn(name, data['errors'])

    def test_firmware_missing_values_are_not_zero(self):
        raw = bytearray(gpu_metrics())
        struct.pack_into('<4H', raw, 40, 0xffff, 0, 0xffff, 2000)
        struct.pack_into('<H', raw, 152, 0xffff)
        self.metrics.write_bytes(raw)
        data = self.sensors.read()
        self.assertEqual(data['cpu_w'], 0)
        self.assertIsNone(data['soc_w']); self.assertIsNone(data['rails']['cpu']['voltage_v'])
        self.assertEqual(data['errors']['soc_w'], 'firmware_invalid_value')

    def test_hwmon_fallback_reports_its_source_and_keeps_other_metrics_missing(self):
        self.metrics.unlink()
        path = 'class/drm/card0/device/hwmon/hwmon9'
        put(self.sys, path + '/power1_label', 'slowPPT')
        put(self.sys, path + '/power1_average', 6500000)
        data = self.sensors.read()
        self.assertEqual((data['apu_w'], data['apu_source']), (6.5, 'hwmon'))
        self.assertNotIn('apu_w', data['errors'])
        self.assertEqual(data['errors']['cpu_w'], 'amdgpu_metrics_unavailable')
        put(self.sys, path + '/power1_average', -1)
        data = self.sensors.read()
        self.assertIsNone(data['apu_w']); self.assertIn('invalid APU power', data['errors']['apu_w'])

    def test_non_amd_device_and_unreadable_metadata_are_not_selected(self):
        put(self.sys, 'class/drm/card0/device/vendor', '0x8086')
        put(self.sys, 'class/drm/card1/device/gpu_metrics', gpu_metrics())
        data = self.sensors.read()
        self.assertIsNone(data['apu_w'])
        self.assertEqual(data['errors']['apu_w'], 'amdgpu_metrics_unavailable')


if __name__ == '__main__': unittest.main()
