"""Synthetic, versioned data shared by API and browser regressions; no device data."""
import json
from pathlib import Path
import struct
import zlib

SCENARIO_VERSION = 1
NOW = 1793318400.0
SCENARIOS = ("standard", "empty", "external", "missing-sensors", "ambiguous-battery", "fan-unavailable", "rog-ally", "startup-failure", "unsupported-history", "legacy-history")

# Actual pre-typed schema, shared by upgrade unit and end-to-end scenarios.
LEGACY_SCHEMA = """
CREATE TABLE samples(id INTEGER PRIMARY KEY,timestamp REAL NOT NULL,monotonic REAL NOT NULL,
 boottime REAL NOT NULL,segment INTEGER NOT NULL,payload TEXT NOT NULL);
CREATE INDEX samples_time ON samples(timestamp);
CREATE TABLE games(game_id TEXT PRIMARY KEY,name TEXT NOT NULL);
CREATE TABLE sessions(session_id TEXT PRIMARY KEY,game_id TEXT NOT NULL REFERENCES games(game_id),
 started_at REAL NOT NULL,last_seen REAL NOT NULL,ended_at REAL,status TEXT NOT NULL,
 partial_start INTEGER NOT NULL,battery_start REAL,battery_end REAL,reasons TEXT NOT NULL);
CREATE INDEX sessions_game ON sessions(game_id,started_at);
CREATE INDEX sessions_time ON sessions(started_at,last_seen);
CREATE TABLE intervals(id INTEGER PRIMARY KEY,previous_id INTEGER NOT NULL REFERENCES samples(id),
 sample_id INTEGER NOT NULL UNIQUE REFERENCES samples(id),start REAL NOT NULL,end REAL NOT NULL,
 seconds REAL NOT NULL,system_start_w REAL,system_end_w REAL);
CREATE INDEX intervals_time ON intervals(start,end);
CREATE TABLE session_intervals(interval_id INTEGER NOT NULL REFERENCES intervals(id),
 session_id TEXT NOT NULL REFERENCES sessions(session_id),system_wh REAL,cpu_wh REAL,gpu_wh REAL,
 PRIMARY KEY(interval_id,session_id));
CREATE INDEX session_intervals_session ON session_intervals(session_id);
"""


def png():
    def chunk(name, data):
        return struct.pack('>I', len(data)) + name + data + struct.pack('>I', zlib.crc32(name + data) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(b'\0\x40\xa0\xff\xff')) + chunk(b'IEND', b'')


def put(root, name, value):
    path = Path(root) / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(value if isinstance(value, bytes) else str(value).encode())
    return path


def gpu_metrics(apu=5000, cpu=2000, soc=1000, gpu=2000):
    data = bytearray(168)
    struct.pack_into('<HBB', data, 0, 168, 2, 4)
    struct.pack_into('<4H', data, 40, apu, cpu, soc, gpu)
    struct.pack_into('<4H', data, 48, 500, 500, 500, 500)
    struct.pack_into('<6H', data, 152, 1000, 900, 1000, 2000, 1000, 2000)
    return bytes(data)


def proc_stat(pid, ticks=10, start=50):
    fields = ['0'] * 22
    fields[0], fields[11], fields[12], fields[19] = 'S', str(ticks), '0', str(start)
    return f'{pid} (fixture process (owned)) ' + ' '.join(fields)


def game(identity='10', ticks=10):
    return {'game_id': identity, 'name': 'Fixture Orbit' if identity == '10' else 'Fixture Harbor',
            'processes': [{'pid': int(identity) + 500, 'start_ticks': 50, 'cpu_ticks': ticks}],
            'cpu_total_ticks': ticks * 50 + 1000, 'gpu_complete': True,
            'gpu_clients': {'0000:04:00.0/fixture-' + identity: {'gfx': ticks * 10000000, 'compute': 0}}}


def sample(timestamp, monotonic, percent=75, power=8.0, supply='battery'):
    state = 'Discharging' if supply == 'battery' else 'Not charging'
    return {'timestamp': timestamp, 'monotonic': monotonic, 'boottime': monotonic,
            'battery_percent': percent, 'supply': supply, 'battery_state': state,
            'battery_w': power if supply == 'battery' else 0.0,
            'system_w': power if supply == 'battery' else None,
            'apu_w': 5.0, 'cpu_w': 2.0, 'soc_w': 1.0, 'gpu_w': 2.0,
            'errors': {} if supply == 'battery' else {'system_w': 'not_confirmed_battery_discharge'}}


def filesystem(case, scenario='standard'):
    if scenario not in SCENARIOS:
        raise ValueError('unknown fixture scenario')
    case = Path(case)
    sysroot, proc, steam = case / 'sys', case / 'proc', case / 'steam'
    for directory in (sysroot, proc, steam, case / 'data', case / 'settings', case / 'run'):
        directory.mkdir(parents=True, exist_ok=True)
    battery = sysroot / 'class/power_supply/BAT1'
    if scenario != 'missing-sensors':
        values = {'type': 'Battery', 'capacity': 75, 'status': 'Discharging', 'voltage_now': 8000000,
                  'current_now': 1000000, 'charge_now': 3800000, 'charge_full': 5100000,
                  'charge_full_design': 5000000, 'voltage_min_design': 7700000, 'cycle_count': 45,
                  'manufacturer': 'Fixture Vendor', 'model_name': 'Fixture Battery', 'technology': 'Li-ion'}
        for name, value in values.items(): put(battery, name, value)
        if scenario == 'ambiguous-battery':
            for name, value in values.items(): put(sysroot / 'class/power_supply/BAT2', name, value)
    put(sysroot, 'class/power_supply/AC/online', 0)
    put(sysroot, 'class/power_supply/AC/type', 'Mains')
    hw = sysroot / 'class/hwmon/hwmon0'
    if scenario == 'rog-ally':
        for name, value in {'name': 'asus',
                            'fan1_label': 'cpu_fan', 'fan1_input': 3100,
                            'fan2_label': 'gpu_fan', 'fan2_input': 3400}.items(): put(hw, name, value)
    else:
        for name, value in {'name': 'steamdeck_hwmon', 'max_battery_charge_level': 80,
                            'fan1_target': 0, 'fan1_input': 3200, 'fan1_fault': 0,
                            'temp1_label': 'Battery Temp', 'temp1_input': 30000,
                            'in0_label': 'PD Contract Voltage', 'in0_input': 15000,
                            'curr1_label': 'PD Contract Current', 'curr1_input': 3000}.items(): put(hw, name, value)
    for index, name, temp in ((1, 'acpitz', 60000), (2, 'ath11k_hwmon', 45000), (3, 'nvme', 40000)):
        put(sysroot, f'class/hwmon/hwmon{index}/name', name)
        put(sysroot, f'class/hwmon/hwmon{index}/temp1_input', temp)
    put(sysroot, 'class/drm/card0/device/vendor', '0x1002')
    put(sysroot, 'class/drm/card0/device/gpu_metrics', gpu_metrics())
    put(sysroot, 'class/drm/card0/device/mem_info_vram_total', '1073741824\n')
    put(sysroot, 'class/drm/card0/device/mem_info_vram_used', '412364800\n')
    put(sysroot, 'class/drm/card0/device/mem_info_gtt_total', '8589934592\n')
    put(sysroot, 'class/drm/card0/device/mem_info_gtt_used', '319700992\n')
    put(sysroot, 'block/zram0/mm_stat', '1082712064 403622821 416276480 0 5653053440 5969 90349 41907 8137266\n')
    put(sysroot, 'block/mmcblk0/size', '1000215216\n')
    put(sysroot, 'block/mmcblk0/device/name', 'SD512\n')
    put(proc, 'meminfo', 'MemTotal:       15153384 kB\nMemAvailable:    7377816 kB\nBuffers:          493712 kB\nCached:          3986808 kB\nSReclaimable:     959440 kB\n')
    put(proc, 'swaps', 'Filename\tType\tSize\tUsed\tPriority\n/dev/zram0\tpartition\t7576572\t1338856\t100\n/home/swapfile\tfile\t1048572\t11248\t-1\n')
    put(proc, 'stat', 'cpu 1000 0 500 50000 0 0 0 0 0 0\n')
    if scenario not in ('empty', 'unsupported-history', 'startup-failure'):
        put(proc, '510/stat', proc_stat(510))
        put(proc, '510/environ', b'SteamAppId=10\0SteamGameId=10\0UNRELATED=not-inspected\0')
        (proc / '510/fd').mkdir()
    for identity, title in (('10', 'Fixture Orbit'), ('20', 'Fixture Harbor')):
        put(steam, f'steamapps/appmanifest_{identity}.acf', f'"AppState" {{ "appid" "{identity}" "name" "{title}" }}')
    put(steam, 'userdata/1/config/grid/10_icon.png', png())
    def _cap_mask(bits):
        if not bits: return '0'
        wb = 64
        words = [0] * (max(bits) // wb + 1)
        for b in bits: words[b // wb] |= 1 << (b % wb)
        return ' '.join(f'{w:x}' for w in reversed(words))
    devroot = case / 'dev'
    put(sysroot, 'class/hidraw/hidraw2/device/uevent', 'HID_ID=0003:000028DE:00001205\n')
    put(sysroot, 'class/hidraw/hidraw2/device/bInterfaceNumber', '02\n')
    put(devroot, 'hidraw2', b'')
    for ev, name, ev_b, key_b, abs_b, ff_b in (
        ('event2', 'DualSense Wireless Controller', [0x01, 0x03, 0x15], [0x130, 0x131, 0x133, 0x134], [0x00, 0x01, 0x02, 0x03, 0x04, 0x05], [0x50]),
        ('event3', 'DualSense Wireless Controller Touchpad', [0x01, 0x03], [0x110, 0x14a], [0x2f, 0x35, 0x36, 0x39], []),
        ('event4', 'DualSense Wireless Controller Motion Sensors', [0x03], [], [0x00, 0x01, 0x02, 0x03, 0x04, 0x05], []),
    ):
        put(sysroot, f'class/input/{ev}/device/name', name + '\n')
        put(sysroot, f'class/input/{ev}/device/id/vendor', '054c\n')
        put(sysroot, f'class/input/{ev}/device/id/product', '0ce6\n')
        put(sysroot, f'class/input/{ev}/device/id/bustype', '0005\n')
        put(sysroot, f'class/input/{ev}/device/uniq', 'aa:bb:cc:dd:ee:ff\n')
        put(sysroot, f'class/input/{ev}/device/capabilities/ev', _cap_mask(ev_b) + '\n')
        put(sysroot, f'class/input/{ev}/device/capabilities/key', _cap_mask(key_b) + '\n')
        put(sysroot, f'class/input/{ev}/device/capabilities/abs', _cap_mask(abs_b) + '\n')
        put(sysroot, f'class/input/{ev}/device/capabilities/ff', _cap_mask(ff_b) + '\n')
        put(devroot, f'input/{ev}', b'')
    put(sysroot, 'class/hidraw/hidraw5/device/uevent', 'HID_ID=0003:0000054C:00000CE6\nHID_UNIQ=aa:bb:cc:dd:ee:ff\n')
    put(devroot, 'hidraw5', b'')
    put(sysroot, 'class/input/event2/device/firmware_version', '0x010d000a\n')
    put(sysroot, 'class/input/event2/device/hardware_version', '0x00000916\n')
    put(sysroot, 'class/input/event2/device/leds/input2:rgb:indicator/brightness', '255\n')
    put(sysroot, 'class/input/event2/device/leds/input2:rgb:indicator/multi_intensity', '0 0 255\n')
    for pi in range(1, 6):
        put(sysroot, f'class/input/event2/device/leds/input2:white:player-{pi}/brightness', '1\n' if pi == 3 else '0\n')
    put(sysroot, 'class/power_supply/ps-controller-battery-aa:bb:cc:dd:ee:ff/capacity', '88\n')
    put(sysroot, 'class/power_supply/ps-controller-battery-aa:bb:cc:dd:ee:ff/status', 'Discharging\n')
    put(sysroot, 'class/input/event5/device/name', 'Xbox Wireless Controller\n')
    put(sysroot, 'class/input/event5/device/id/vendor', '045e\n')
    put(sysroot, 'class/input/event5/device/id/product', '0b12\n')
    put(sysroot, 'class/input/event5/device/id/bustype', '0003\n')
    put(sysroot, 'class/input/event5/device/phys', 'usb-0000:04:00.3-1/input0\n')
    put(sysroot, 'class/input/event5/device/capabilities/ev', _cap_mask([0x01, 0x03, 0x15]) + '\n')
    put(sysroot, 'class/input/event5/device/capabilities/key', _cap_mask([0xa7, 0x130, 0x131, 0x133, 0x134]) + '\n')
    put(sysroot, 'class/input/event5/device/capabilities/abs', _cap_mask([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]) + '\n')
    put(sysroot, 'class/input/event5/device/capabilities/ff', _cap_mask([0x50]) + '\n')
    put(sysroot, 'class/input/event5/device/input5:white:power/brightness', '20\n')
    put(sysroot, 'class/input/event5/device/input5:white:power/max_brightness', '100\n')
    put(devroot, 'input/event5', b'')
    # Nintendo Switch Pro Controller (with IMU, Capture BTN_Z, HOME blue LED, 4 player LEDs, digital ZL/ZR)
    put(sysroot, 'class/input/event6/device/name', 'Nintendo Switch Pro Controller\n')
    put(sysroot, 'class/input/event6/device/id/vendor', '057e\n')
    put(sysroot, 'class/input/event6/device/id/product', '2009\n')
    put(sysroot, 'class/input/event6/device/id/bustype', '0005\n')
    put(sysroot, 'class/input/event6/device/uniq', '98:b6:e9:11:22:33\n')
    put(sysroot, 'class/input/event6/device/capabilities/ev', _cap_mask([0x01, 0x03, 0x15]) + '\n')
    put(sysroot, 'class/input/event6/device/capabilities/key', _cap_mask([0x130, 0x131, 0x133, 0x134, 0x135, 0x136, 0x137, 0x138, 0x139]) + '\n')
    put(sysroot, 'class/input/event6/device/capabilities/abs', _cap_mask([0x00, 0x01, 0x03, 0x04]) + '\n')
    put(sysroot, 'class/input/event6/device/capabilities/ff', _cap_mask([0x50]) + '\n')
    put(sysroot, 'class/input/event6/device/leds/input6:blue:home/brightness', '12\n')
    put(sysroot, 'class/input/event6/device/leds/input6:blue:home/max_brightness', '15\n')
    for pi in range(1, 5):
        put(sysroot, f'class/input/event6/device/leds/input6:green:player-{pi}/brightness', '1\n' if pi == 1 else '0\n')
    put(sysroot, 'class/power_supply/nintendo_switch_controller_battery_98:b6:e9:11:22:33/capacity_level', 'Normal\n')
    put(sysroot, 'class/power_supply/nintendo_switch_controller_battery_98:b6:e9:11:22:33/status', 'Discharging\n')
    put(devroot, 'input/event6', b'')
    put(sysroot, 'class/input/event7/device/name', 'Nintendo Switch Pro Controller IMU\n')
    put(sysroot, 'class/input/event7/device/id/vendor', '057e\n')
    put(sysroot, 'class/input/event7/device/id/product', '2009\n')
    put(sysroot, 'class/input/event7/device/id/bustype', '0005\n')
    put(sysroot, 'class/input/event7/device/uniq', '98:b6:e9:11:22:33\n')
    put(sysroot, 'class/input/event7/device/capabilities/ev', _cap_mask([0x03]) + '\n')
    put(sysroot, 'class/input/event7/device/capabilities/abs', _cap_mask([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]) + '\n')
    put(devroot, 'input/event7', b'')
    # Generic Third-Party Pro Controller (e.g. 8BitDo / Flydigi / GameSir native HID with M1-M4 paddles & Share)
    put(sysroot, 'class/input/event8/device/name', '8BitDo Ultimate 2C Wireless\n')
    put(sysroot, 'class/input/event8/device/id/vendor', '2dc8\n')
    put(sysroot, 'class/input/event8/device/id/product', '310a\n')
    put(sysroot, 'class/input/event8/device/id/bustype', '0003\n')
    put(sysroot, 'class/input/event8/device/phys', 'usb-0000:04:00.3-2/input0\n')
    put(sysroot, 'class/input/event8/device/capabilities/ev', _cap_mask([0x01, 0x03, 0x15]) + '\n')
    put(sysroot, 'class/input/event8/device/capabilities/key', _cap_mask([0xa7, 0x130, 0x131, 0x133, 0x134, 0x2c0, 0x2c1, 0x2c2, 0x2c3]) + '\n')
    put(sysroot, 'class/input/event8/device/capabilities/abs', _cap_mask([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]) + '\n')
    put(sysroot, 'class/input/event8/device/capabilities/ff', _cap_mask([0x50]) + '\n')
    put(devroot, 'input/event8', b'')
    # Minimal Retro Fightpad (face buttons + D-pad only: no sticks, no triggers, no rumble, no IMU)
    put(sysroot, 'class/input/event9/device/name', 'Retro Arcade Fightpad\n')
    put(sysroot, 'class/input/event9/device/id/vendor', '1234\n')
    put(sysroot, 'class/input/event9/device/id/product', '5678\n')
    put(sysroot, 'class/input/event9/device/id/bustype', '0003\n')
    put(sysroot, 'class/input/event9/device/phys', 'usb-0000:04:00.3-3/input0\n')
    put(sysroot, 'class/input/event9/device/capabilities/ev', _cap_mask([0x01, 0x03]) + '\n')
    put(sysroot, 'class/input/event9/device/capabilities/key', _cap_mask([0x130, 0x131, 0x132, 0x133, 0x134, 0x135]) + '\n')
    put(sysroot, 'class/input/event9/device/capabilities/abs', _cap_mask([0x10, 0x11]) + '\n')
    put(sysroot, 'class/input/event9/device/capabilities/ff', '0\n')
    put(devroot, 'input/event9', b'')
    # Feature-rich Third-Party Generic Elite Pad (IMU + Trackpad + RGB + 3 player LEDs + Guide LED + M1-M4 + Share)
    put(sysroot, 'class/input/event10/device/name', 'Custom Elite Gamepad\n')
    put(sysroot, 'class/input/event10/device/id/vendor', '1209\n')
    put(sysroot, 'class/input/event10/device/id/product', '9999\n')
    put(sysroot, 'class/input/event10/device/id/bustype', '0003\n')
    put(sysroot, 'class/input/event10/device/uniq', 'aa:bb:cc:dd:ee:10\n')
    put(sysroot, 'class/input/event10/device/capabilities/ev', _cap_mask([0x01, 0x03, 0x15]) + '\n')
    put(sysroot, 'class/input/event10/device/capabilities/key', _cap_mask([0x63, 0x130, 0x131, 0x133, 0x134, 0x2c0, 0x2c1, 0x2c2, 0x2c3]) + '\n')
    put(sysroot, 'class/input/event10/device/capabilities/abs', _cap_mask([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x10, 0x11]) + '\n')
    put(sysroot, 'class/input/event10/device/capabilities/ff', _cap_mask([0x50]) + '\n')
    put(sysroot, 'class/input/event10/device/leds/input10:rgb:lightbar/multi_intensity', '0 128 255\n')
    put(sysroot, 'class/input/event10/device/leds/input10:white:guide/brightness', '60\n')
    put(sysroot, 'class/input/event10/device/leds/input10:white:guide/max_brightness', '100\n')
    for pi in range(1, 4):
        put(sysroot, f'class/input/event10/device/leds/input10:green:player{pi}/brightness', '1\n' if pi == 1 else '0\n')
    put(devroot, 'input/event10', b'')
    put(sysroot, 'class/input/event11/device/name', 'Custom Elite Gamepad Accel\n')
    put(sysroot, 'class/input/event11/device/id/vendor', '1209\n')
    put(sysroot, 'class/input/event11/device/id/product', '9999\n')
    put(sysroot, 'class/input/event11/device/id/bustype', '0003\n')
    put(sysroot, 'class/input/event11/device/uniq', 'aa:bb:cc:dd:ee:10\n')
    put(sysroot, 'class/input/event11/device/capabilities/ev', _cap_mask([0x03]) + '\n')
    put(sysroot, 'class/input/event11/device/capabilities/abs', _cap_mask([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]) + '\n')
    put(devroot, 'input/event11', b'')
    put(sysroot, 'class/input/event12/device/name', 'Custom Elite Gamepad Trackpad\n')
    put(sysroot, 'class/input/event12/device/id/vendor', '1209\n')
    put(sysroot, 'class/input/event12/device/id/product', '9999\n')
    put(sysroot, 'class/input/event12/device/id/bustype', '0003\n')
    put(sysroot, 'class/input/event12/device/uniq', 'aa:bb:cc:dd:ee:10\n')
    put(sysroot, 'class/input/event12/device/capabilities/ev', _cap_mask([0x01, 0x03]) + '\n')
    put(sysroot, 'class/input/event12/device/capabilities/abs', _cap_mask([0x00, 0x01, 0x2f, 0x35, 0x36, 0x39]) + '\n')
    put(devroot, 'input/event12', b'')
    # Nintendo Switch Joy-Con (L) + (R) pair (exact SteamOS hid-nintendo capabilities)
    put(sysroot, 'class/input/event13/device/name', 'Joy-Con (L)\n')
    put(sysroot, 'class/input/event13/device/id/vendor', '057e\n')
    put(sysroot, 'class/input/event13/device/id/product', '2006\n')
    put(sysroot, 'class/input/event13/device/id/bustype', '0005\n')
    put(sysroot, 'class/input/event13/device/uniq', '98:b6:e9:01:64:bd\n')
    put(sysroot, 'class/input/event13/device/capabilities/ev', '20000b\n')
    put(sysroot, 'class/input/event13/device/capabilities/key', 'f00000000 0 0 0 27e0000000000000 0 0 0 0\n')
    put(sysroot, 'class/input/event13/device/capabilities/abs', '3\n')
    put(sysroot, 'class/input/event13/device/capabilities/ff', '107030000 0\n')
    put(sysroot, 'class/input/event13/device/device/power_supply/nintendo_switch_controller_battery_jcl/capacity_level', 'Normal\n')
    put(sysroot, 'class/input/event13/device/device/power_supply/nintendo_switch_controller_battery_jcl/status', 'Discharging\n')
    for pi in range(1, 5):
        put(sysroot, f'class/input/event13/device/device/leds/0005:057E:2006.0001:green:player-{pi}/brightness', '1\n' if pi == 1 else '0\n')
    put(devroot, 'input/event13', b'')
    put(sysroot, 'class/input/event14/device/name', 'Joy-Con (L) (IMU)\n')
    put(sysroot, 'class/input/event14/device/id/vendor', '057e\n')
    put(sysroot, 'class/input/event14/device/id/product', '2006\n')
    put(sysroot, 'class/input/event14/device/id/bustype', '0005\n')
    put(sysroot, 'class/input/event14/device/uniq', '98:b6:e9:01:64:bd\n')
    put(sysroot, 'class/input/event14/device/capabilities/ev', '19\n')
    put(sysroot, 'class/input/event14/device/capabilities/abs', '3f\n')
    put(devroot, 'input/event14', b'')

    put(sysroot, 'class/input/event15/device/name', 'Joy-Con (R)\n')
    put(sysroot, 'class/input/event15/device/id/vendor', '057e\n')
    put(sysroot, 'class/input/event15/device/id/product', '2007\n')
    put(sysroot, 'class/input/event15/device/id/bustype', '0005\n')
    put(sysroot, 'class/input/event15/device/uniq', '98:b6:e9:01:66:d9\n')
    put(sysroot, 'class/input/event15/device/capabilities/ev', '20000b\n')
    put(sysroot, 'class/input/event15/device/capabilities/key', '5bdb000000000000 0 0 0 0\n')
    put(sysroot, 'class/input/event15/device/capabilities/abs', '18\n')
    put(sysroot, 'class/input/event15/device/capabilities/ff', '107030000 0\n')
    put(sysroot, 'class/input/event15/device/device/power_supply/nintendo_switch_controller_battery_jcr/capacity_level', 'Full\n')
    put(sysroot, 'class/input/event15/device/device/power_supply/nintendo_switch_controller_battery_jcr/status', 'Charging\n')
    for pi in range(1, 5):
        put(sysroot, f'class/input/event15/device/device/leds/0005:057E:2007.0002:green:player-{pi}/brightness', '1\n' if pi <= 2 else '0\n')
    put(devroot, 'input/event15', b'')
    put(sysroot, 'class/input/event16/device/name', 'Joy-Con (R) (IMU)\n')
    put(sysroot, 'class/input/event16/device/id/vendor', '057e\n')
    put(sysroot, 'class/input/event16/device/id/product', '2007\n')
    put(sysroot, 'class/input/event16/device/id/bustype', '0005\n')
    put(sysroot, 'class/input/event16/device/uniq', '98:b6:e9:01:66:d9\n')
    put(sysroot, 'class/input/event16/device/capabilities/ev', '19\n')
    put(sysroot, 'class/input/event16/device/capabilities/abs', '3f\n')
    put(devroot, 'input/event16', b'')
    # Modern Steam Controller (2026 / Ibex: dual TMR sticks, angled square trackpads, 4 back paddles, QAM)
    put(sysroot, 'class/input/event17/device/name', 'Steam Controller\n')
    put(sysroot, 'class/input/event17/device/id/vendor', '28de\n')
    put(sysroot, 'class/input/event17/device/id/product', '1302\n')
    put(sysroot, 'class/input/event17/device/id/bustype', '0003\n')
    put(sysroot, 'class/input/event17/device/phys', 'usb-0000:04:00.3-4/input0\n')
    put(sysroot, 'class/input/event17/device/capabilities/ev', _cap_mask([0x01, 0x03, 0x15]) + '\n')
    put(sysroot, 'class/input/event17/device/capabilities/key', _cap_mask([0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x13a, 0x13b, 0x13c, 0x13d, 0x13e, 0x2c0, 0x2c1, 0x2c2, 0x2c3]) + '\n')
    put(sysroot, 'class/input/event17/device/capabilities/abs', _cap_mask([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x10, 0x11]) + '\n')
    put(sysroot, 'class/input/event17/device/capabilities/ff', _cap_mask([0x50]) + '\n')
    put(devroot, 'input/event17', b'')
    # Classic Steam Controller (2015: dual circular trackpads, single left stick, L4/R4 back paddles)
    put(sysroot, 'class/input/event18/device/name', 'Valve Software Steam Controller\n')
    put(sysroot, 'class/input/event18/device/id/vendor', '28de\n')
    put(sysroot, 'class/input/event18/device/id/product', '1102\n')
    put(sysroot, 'class/input/event18/device/id/bustype', '0003\n')
    put(sysroot, 'class/input/event18/device/phys', 'usb-0000:04:00.3-5/input0\n')
    put(sysroot, 'class/input/event18/device/capabilities/ev', _cap_mask([0x01, 0x03]) + '\n')
    put(sysroot, 'class/input/event18/device/capabilities/key', _cap_mask([0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x13a, 0x13b, 0x13c, 0x13d, 0x150, 0x151]) + '\n')
    put(sysroot, 'class/input/event18/device/capabilities/abs', _cap_mask([0x00, 0x01, 0x03, 0x04, 0x14, 0x15]) + '\n')
    put(devroot, 'input/event18', b'')
    put(case, 'settings/settings.json', json.dumps({'fixture_preference': True}))
    return sysroot, proc, steam
