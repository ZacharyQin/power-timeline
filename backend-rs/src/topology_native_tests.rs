use crate::{
    bluetooth::{
        classify_bt_device, normalize_mac, parse_bluez_objects, parse_hci_version,
        parse_modalias_vid_pid, parse_pactl_sinks, probe_bluetooth,
    },
    topology::{
        TopologyService, clean_usb_name, collect_with, is_dirty_scsi_model,
        parse_default_route_ifaces, parse_edid_monitor_name, parse_ipv4_from_ip_output,
        parse_iw_link, parse_mode_line, parse_mounts, parse_sd_ssr_classes, probe_extcon_protocol,
    },
    util::{self, Error},
};
use serde_json::Map;
use std::{
    fs,
    os::unix::fs::symlink,
    path::{Path, PathBuf},
};

struct TempTree(PathBuf);
impl TempTree {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "pt-topo-{tag}-{}",
            util::uuid().unwrap_or_else(|_| "test".into())
        ));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn write(&self, rel: &str, data: impl AsRef<[u8]>) -> PathBuf {
        let p = self.0.join(rel);
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(&p, data).unwrap();
        p
    }
    fn link(&self, rel: &str, target: &Path) {
        let p = self.0.join(rel);
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        symlink(target, &p).unwrap();
    }
}
impl Drop for TempTree {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn make_edid_with_name(name: Option<&str>) -> Vec<u8> {
    let mut edid = vec![0u8; 128];
    edid[0..8].copy_from_slice(&[0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00]);
    if let Some(label) = name {
        edid[54] = 0;
        edid[55] = 0;
        edid[56] = 0;
        edid[57] = 0xfc;
        edid[58] = 0;
        let bytes = label.as_bytes();
        for (i, b) in bytes.iter().take(13).enumerate() {
            edid[59 + i] = *b;
        }
        if bytes.len() < 13 {
            edid[59 + bytes.len()] = 0x0a;
        }
    }
    edid
}

#[test]
fn parsers_handle_real_hardware_edge_cases() {
    assert_eq!(
        clean_usb_name(Some("Razer"), Some("Razer Viper V3 Pro")),
        "Razer Viper V3 Pro"
    );
    assert_eq!(
        clean_usb_name(Some("Razer"), Some("Razer Razer Viper")),
        "Razer Viper"
    );
    assert_eq!(clean_usb_name(Some("Genesys"), None), "Genesys");
    assert_eq!(clean_usb_name(None, Some("USB3.2 Hub")), "USB3.2 Hub");
    assert_eq!(clean_usb_name(None, None), "USB Device");

    assert!(is_dirty_scsi_model("3.2"));
    assert!(is_dirty_scsi_model("Mass Storage"));
    assert!(!is_dirty_scsi_model("KINGSTON OM3PGP4512Q-A0"));

    assert_eq!(
        parse_edid_monitor_name(&make_edid_with_name(Some("DELL U2723QE"))).as_deref(),
        Some("DELL U2723QE")
    );
    assert_eq!(parse_edid_monitor_name(&make_edid_with_name(None)), None);
    assert_eq!(parse_edid_monitor_name(&[1, 2, 3]), None);

    assert_eq!(parse_mode_line("3840x2160@60"), (Some(3840), Some(2160), Some(60)));
    assert_eq!(parse_mode_line("1920x1080p120"), (Some(1920), Some(1080), Some(120)));
    assert_eq!(parse_mode_line("1920x1080"), (Some(1920), Some(1080), None));
    assert_eq!(parse_mode_line("invalid"), (None, None, None));

    // SSR: byte 8 = 0x04 (C10), byte 14 = 0x30 (U3), byte 15 = 30 (0x1e -> V30), byte 17 = 0x02 (A2)
    let mut ssr = [0u8; 20];
    ssr[8] = 0x04;
    ssr[14] = 0x30;
    ssr[15] = 30;
    ssr[17] = 0x02;
    let hex: String = ssr.iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(parse_sd_ssr_classes(&hex).as_deref(), Some("C10·U3·V30·A2"));
    assert_eq!(parse_sd_ssr_classes("short"), None);

    let routes = "Iface\tDestination\tGateway\tFlags\neth0\t00000000\t01EA10AC\t0003\nwlan0\t00EA10AC\t00000000\t0001\n";
    let defs = parse_default_route_ifaces(routes);
    assert!(defs.contains("eth0"));
    assert!(!defs.contains("wlan0"));

    assert_eq!(
        parse_ipv4_from_ip_output("2: eth0    inet 192.168.234.234/24 brd 192.168.234.255 scope global eth0\n").as_deref(),
        Some("192.168.234.234/24")
    );
    assert_eq!(parse_ipv4_from_ip_output("no address"), None);
    assert_eq!(crate::topology::ipv4_via_getifaddrs("lo").as_deref(), Some("127.0.0.1/8"));
    assert_eq!(crate::topology::ipv4_via_getifaddrs("nonexistent-iface-xyz"), None);

    let mounts = parse_mounts("/dev/nvme0n1p8 /home ext4 rw 0 0\n/dev/sda1 /run/media/My\\040Disk exfat rw 0 0\n");
    assert_eq!(mounts.len(), 2);
    assert_eq!(mounts[1].mountpoint, "/run/media/My Disk");

    let (ssid, band, rate, sig) = parse_iw_link(
        "Connected to aa:bb:cc\n\tSSID: Office6G\n\tfreq: 6175.0\n\tsignal: -52 dBm\n\ttx bitrate: 1201.0 MBit/s\n",
    );
    assert_eq!(ssid.as_deref(), Some("Office6G"));
    assert_eq!(band, Some(6.0));
    assert_eq!(rate, Some(1201));
    assert_eq!(sig, Some(-52));
}

#[test]
fn bluetooth_parsers_and_four_tier_battery_chain() {
    assert_eq!(parse_hci_version("0x0c"), Some("5.3"));
    assert_eq!(parse_hci_version("13"), Some("5.4"));
    assert_eq!(parse_hci_version("0x09"), Some("5.0"));
    assert_eq!(parse_hci_version("0xff"), None);

    assert_eq!(
        normalize_mac("aa_bb_cc_dd_ee_ff").as_deref(),
        Some("AA:BB:CC:DD:EE:FF")
    );
    assert_eq!(normalize_mac("invalid"), None);

    assert_eq!(classify_bt_device("Xbox Wireless Controller", Some("input-gaming"), None, false), "controller");
    assert_eq!(classify_bt_device("K380", Some("input-keyboard"), None, false), "keyboard");
    assert_eq!(classify_bt_device("MX Master", Some("input-mouse"), None, false), "mouse");
    assert_eq!(classify_bt_device("AirPods Pro", None, None, true), "audio");
    assert_eq!(classify_bt_device("Unknown Audio", None, Some(0x240404), false), "audio");
    assert_eq!(classify_bt_device("Mystery", None, Some(0x000508), false), "controller");
    assert_eq!(classify_bt_device("Mystery", None, Some(0x000540), false), "keyboard");
    assert_eq!(classify_bt_device("Mystery", None, Some(0x000580), false), "mouse");
    assert_eq!(classify_bt_device("OtherThing", None, None, false), "other");

    let tree = TempTree::new("bt");
    tree.write("sys/class/bluetooth/hci0/lmp_version", "0x0c\n");
    // Tier 2: K380 exact capacity
    tree.write("sys/class/power_supply/hid-11:22:33:44:55:66-battery/capacity", "30\n");
    // Tier 3: Joy-Con coarse capacity_level only (no capacity file)
    tree.write("sys/class/power_supply/nintendo_switch_controller_battery_77:88:99:aa:bb:cc/capacity_level", "Normal\n");
    tree.write("sys/class/power_supply/nintendo_switch_controller_battery_77:88:99:aa:bb:cc/device/uevent", "DRIVER=nintendo\nHID_UNIQ=77:88:99:aa:bb:cc\n");

    let bluez_json = r#"{
      "data": [{
        "/org/bluez/hci0": {
          "org.bluez.Adapter1": { "Powered": { "type": "b", "data": true } }
        },
        "/org/bluez/hci0/dev_AA_11_22_33_44_55": {
          "org.bluez.Device1": {
            "Address": { "data": "AA:11:22:33:44:55" },
            "Alias": { "data": "Xbox Series X|S" },
            "Connected": { "data": true },
            "Icon": { "data": "input-gaming" },
            "RSSI": { "data": -33 }
          },
          "org.bluez.Battery1": { "Percentage": { "data": 57 } }
        },
        "/org/bluez/hci0/dev_11_22_33_44_55_66": {
          "org.bluez.Device1": {
            "Address": { "data": "11:22:33:44:55:66" },
            "Name": { "data": "Keyboard K380" },
            "Connected": { "data": true },
            "Icon": { "data": "input-keyboard" }
          }
        },
        "/org/bluez/hci0/dev_77_88_99_AA_BB_CC": {
          "org.bluez.Device1": {
            "Address": { "data": "77:88:99:AA:BB:CC" },
            "Alias": { "data": "Joy-Con (R)" },
            "Connected": { "data": true }
          }
        },
        "/org/bluez/hci0/dev_00_4C_20_1B_00_01": {
          "org.bluez.Device1": {
            "Address": { "data": "00:4C:20:1B:00:01" },
            "Alias": { "data": "AirPods" },
            "Connected": { "data": true },
            "RSSI": { "data": -30 }
          }
        },
        "/org/bluez/hci0/dev_DE_AD_BE_EF_00_00": {
          "org.bluez.Device1": {
            "Address": { "data": "DE:AD:BE:EF:00:00" },
            "Alias": { "data": "Disconnected Pad" },
            "Connected": { "data": false }
          }
        }
      }]
    }"#;
    let parsed = parse_bluez_objects(bluez_json).unwrap();
    assert!(parsed.powered);
    assert_eq!(parsed.devices.len(), 4);

    let pactl_out = "\
Sink #55
\tName: bluez_output.00_4C_20_1B_00_01.1
\tVolume: front-left: 42598 /  65% / -11.22 dB
\tProperties:
\t\tapi.bluez5.codec = \"aac\"
\t\tapi.bluez5.profile = \"a2dp-sink\"
\t\tapi.bluez5.address = \"00:4C:20:1B:00:01\"
";
    let sinks = parse_pactl_sinks(pactl_out, Some("bluez_output.00_4C_20_1B_00_01.1"));
    assert_eq!(sinks["00:4C:20:1B:00:01"].codec.as_deref(), Some("aac"));
    assert_eq!(sinks["00:4C:20:1B:00:01"].volume_percent, Some(65));
    assert!(sinks["00:4C:20:1B:00:01"].is_default_sink);

    let mut runner = |args: &[String]| -> crate::util::Result<String> {
        match args[0].as_str() {
            "busctl" => Ok(bluez_json.to_string()),
            "pactl" if args.get(1).map(String::as_str) == Some("get-default-sink") => {
                Ok("bluez_output.00_4C_20_1B_00_01.1\n".into())
            }
            "pactl" => Ok(pactl_out.to_string()),
            _ => Err(Error("unexpected".into())),
        }
    };
    let mut errors = Map::new();
    let bt = probe_bluetooth(&tree.0.join("sys"), &mut runner, &mut errors);
    assert!(errors.is_empty());
    assert_eq!(bt["adapter_version"], "5.3");
    let devs = bt["devices"].as_array().unwrap();
    assert_eq!(devs.len(), 4);
    let by_name = |n: &str| devs.iter().find(|d| d["name"] == n).unwrap();
    assert_eq!(by_name("Xbox Series X|S")["battery_kind"], "percent");
    assert_eq!(by_name("Xbox Series X|S")["battery_percent"], 57);
    assert_eq!(by_name("Keyboard K380")["battery_kind"], "percent");
    assert_eq!(by_name("Keyboard K380")["battery_percent"], 30);
    assert_eq!(by_name("Joy-Con (R)")["battery_kind"], "level");
    assert_eq!(by_name("Joy-Con (R)")["battery_level"], "normal");
    assert_eq!(by_name("AirPods")["battery_kind"], "none");
    assert_eq!(by_name("AirPods")["audio"]["codec"], "aac");
    assert_eq!(by_name("AirPods")["audio"]["volume_percent"], 65);

    // Error path degrades gracefully
    let mut fail_runner = |_: &[String]| Err(Error("bus unavailable".into()));
    let mut err2 = Map::new();
    let bt_err = probe_bluetooth(&tree.0.join("sys"), &mut fail_runner, &mut err2);
    assert_eq!(bt_err["powered"], false);
    assert!(err2.contains_key("bluetooth"));
}

#[test]
fn full_dock_topology_merges_companion_hubs_multilun_ethernet_and_composites() {
    let tree = TempTree::new("dock");
    let sys = tree.0.join("sys");
    let proc = tree.0.join("proc");

    // AC online + extcon PD
    tree.write("sys/class/power_supply/ACAD/online", "1\n");
    tree.write("sys/class/extcon/extcon0/state", "USB_PD=1\nDCP=0\n");

    // External display (empty EDID name -> null fallback) + internal eDP ignored
    tree.write("sys/class/drm/card0-eDP-1/status", "connected\n");
    tree.write("sys/class/drm/card0-DP-1/status", "connected\n");
    tree.write("sys/class/drm/card0-DP-1/enabled", "enabled\n");
    tree.write("sys/class/drm/card0-DP-1/modes", "1920x1080@60\n");
    tree.write("sys/class/drm/card0-DP-1/edid", make_edid_with_name(None));

    // PCI 04:00.3 with usb1 & usb2
    tree.write("sys/bus/pci/devices/0000:04:00.3/usb1/busnum", "1\n");
    tree.write("sys/bus/pci/devices/0000:04:00.3/usb2/busnum", "2\n");

    // Companion Hubs 1-1 (480M, 4p) + 2-1 (10000M, 4p, self-powered e0)
    tree.write("sys/bus/usb/devices/1-1/bDeviceClass", "09\n");
    tree.write("sys/bus/usb/devices/1-1/speed", "480\n");
    tree.write("sys/bus/usb/devices/1-1/maxchild", "4\n");
    tree.write("sys/bus/usb/devices/1-1/bmAttributes", "e0\n");
    tree.write("sys/bus/usb/devices/1-1/product", "USB2.1 Hub\n");

    tree.write("sys/bus/usb/devices/2-1/bDeviceClass", "09\n");
    tree.write("sys/bus/usb/devices/2-1/speed", "10000\n");
    tree.write("sys/bus/usb/devices/2-1/maxchild", "4\n");
    tree.write("sys/bus/usb/devices/2-1/bmAttributes", "e0\n");
    tree.write("sys/bus/usb/devices/2-1/product", "USB3.2 Hub\n");

    // Cascade bridge hub 2-1.2 -> should be collapsed, child 2-1.2.4 AX88179A Ethernet -> eth0
    tree.write("sys/bus/usb/devices/2-1.2/bDeviceClass", "09\n");
    let eth_usb = tree.write("sys/bus/usb/devices/2-1.2.4/product", "AX88179A\n");
    tree.write("sys/bus/usb/devices/2-1.2.4/speed", "5000\n");
    tree.write("sys/class/net/eth0/carrier", "1\n");
    tree.write("sys/class/net/eth0/speed", "1000\n");
    tree.link("sys/class/net/eth0/device", eth_usb.parent().unwrap());

    // Multi-LUN stick 2-1.4 (sdb + sr0 -> 1 row) with dirty model
    let pe_usb = tree.write("sys/bus/usb/devices/2-1.4/product", "Zachary_PE\n");
    tree.write("sys/bus/usb/devices/2-1.4/speed", "5000\n");
    tree.write("sys/block/sdb/size", "55155097\n");
    tree.write("sys/block/sdb/device/model", "3.2\n");
    tree.write("sys/block/sdb/sdb1/size", "55155000\n");
    tree.write("sys/block/sdb/sdb1/uevent", "PARTNAME=Zachary_PE\n");
    tree.link("sys/block/sdb/device/usb_parent", pe_usb.parent().unwrap());
    // Link block/sdb/device directly under the USB node directory for canonicalize resolution
    let sdb_dev = pe_usb.parent().unwrap().join("scsi_sdb");
    fs::create_dir_all(&sdb_dev).unwrap();
    fs::write(sdb_dev.join("model"), "3.2\n").unwrap();
    let _ = fs::remove_dir_all(sys.join("block/sdb/device"));
    tree.link("sys/block/sdb/device", &sdb_dev);

    let sr0_dev = pe_usb.parent().unwrap().join("scsi_sr0");
    fs::create_dir_all(&sr0_dev).unwrap();
    tree.write("sys/block/sr0/size", "7759462\n");
    tree.link("sys/block/sr0/device", &sr0_dev);

    // PS5 DualSense composite on 1-1.2 + battery
    let ds_usb = tree.write("sys/bus/usb/devices/1-1.2/product", "DualSense Wireless Controller\n");
    tree.write("sys/bus/usb/devices/1-1.2/idVendor", "054c\n");
    tree.write("sys/bus/usb/devices/1-1.2/speed", "480\n");
    tree.write("sys/bus/usb/devices/1-1.2:1.0/bInterfaceClass", "01\n");
    tree.write("sys/bus/usb/devices/1-1.2:1.3/bInterfaceClass", "03\n");
    tree.write("sys/class/power_supply/ps-controller-battery-1/capacity", "100\n");
    tree.write("sys/class/power_supply/ps-controller-battery-1/status", "Full\n");
    tree.link("sys/class/power_supply/ps-controller-battery-1/device", ds_usb.parent().unwrap());

    // Razer Viper V3 Pro on 1-1.4 (mouse if0 + macro keyboard if1 + duplicated vendor)
    tree.write("sys/bus/usb/devices/1-1.4/manufacturer", "Razer\n");
    tree.write("sys/bus/usb/devices/1-1.4/product", "Razer Viper V3 Pro\n");
    tree.write("sys/bus/usb/devices/1-1.4/speed", "480\n");
    tree.write("sys/bus/usb/devices/1-1.4:1.0/bInterfaceClass", "03\n");
    tree.write("sys/bus/usb/devices/1-1.4:1.0/bInterfaceProtocol", "02\n");
    tree.write("sys/bus/usb/devices/1-1.4:1.1/bInterfaceClass", "03\n");
    tree.write("sys/bus/usb/devices/1-1.4:1.1/bInterfaceProtocol", "01\n");

    // Internal hardware: Galileo, NVMe 3 temps, NO TF card, Wi-Fi
    tree.write("sys/class/dmi/id/product_name", "Galileo\n");
    tree.write("proc/cpuinfo", "model name\t: AMD Custom APU 0932\n");
    tree.write("proc/meminfo", "MemTotal:       16384000 kB\n");
    tree.write("sys/block/nvme0n1/device/model", "WD PC SN740 1TB\n");
    tree.write("sys/block/nvme0n1/size", "2000409264\n");
    tree.write("sys/block/nvme0n1/device/current_link_speed", "8.0 GT/s PCIe\n");
    tree.write("sys/block/nvme0n1/device/current_link_width", "4\n");
    tree.write("sys/class/hwmon/hwmon3/name", "nvme\n");
    tree.write("sys/class/hwmon/hwmon3/temp1_input", "31500\n");
    tree.write("sys/class/hwmon/hwmon3/temp2_input", "32500\n");
    tree.write("sys/class/hwmon/hwmon3/temp3_input", "27000\n");
    tree.write("sys/class/net/wlan0/wireless/dummy", "");
    tree.write("proc/net/route", "Iface\tDestination\tGateway\tFlags\neth0\t00000000\t01EA10AC\t0003\n");
    tree.write("proc/mounts", "/dev/nvme0n1p8 / ext4 rw 0 0\n");

    let mut runner = |args: &[String]| -> crate::util::Result<String> {
        match args[0].as_str() {
            "ip" if args.last().map(String::as_str) == Some("eth0") => {
                Ok("2: eth0 inet 192.168.234.234/24 scope global eth0\n".into())
            }
            "ip" => Ok("3: wlan0 inet 192.168.1.50/24 scope global wlan0\n".into()),
            "iw" => Ok("SSID: Home5G\nfreq: 5180\nsignal: -48 dBm\ntx bitrate: 866.7 MBit/s\n".into()),
            "busctl" => Ok(r#"{"data":[{}]}"#.into()),
            _ => Err(Error("unused".into())),
        }
    };

    let snap = collect_with(&sys, &proc, 1700000000.0, &mut runner);
    assert_eq!(snap["usb_c"]["supply_protocol"], "pd");
    assert_eq!(snap["usb_c"]["is_direct_charger"], false);
    assert_eq!(snap["usb_c"]["is_reverse_power"], false);
    assert_eq!(snap["usb_c"]["displays"].as_array().unwrap().len(), 1);
    assert!(snap["usb_c"]["displays"][0]["name"].is_null());
    assert_eq!(snap["usb_c"]["displays"][0]["width"], 1920);

    let dock = &snap["usb_c"]["dock"];
    assert_eq!(dock["present"], true);
    assert_eq!(dock["speed_mbps"], 10000);
    assert_eq!(dock["physical_ports"], 4);
    assert_eq!(dock["self_powered"], true);
    assert_eq!(dock["has_ethernet"], true);
    assert_eq!(dock["has_display_pass"], true);

    // 4 converged peripherals: eth0 (2-1.2.4), Zachary_PE (2-1.4 merged sdb+sr0), DualSense (1-1.2), Razer (1-1.4)
    let periphs = snap["usb_c"]["peripherals"].as_array().unwrap();
    assert_eq!(periphs.len(), 4);
    let find_p = |path: &str| periphs.iter().find(|p| p["usb_path"] == path).unwrap();
    assert_eq!(find_p("2-1.2.4")["category"], "network");
    assert_eq!(find_p("2-1.2.4")["network"]["iface"], "eth0");
    assert_eq!(find_p("2-1.2.4")["network"]["is_default_route"], true);
    assert_eq!(find_p("2-1.4")["category"], "storage");
    assert_eq!(find_p("2-1.4")["name"], "Zachary_PE"); // dirty "3.2" ignored!
    assert_eq!(find_p("2-1.4")["storage"]["partitions"].as_array().unwrap().len(), 2);
    assert_eq!(find_p("1-1.2")["category"], "controller");
    assert_eq!(find_p("1-1.2")["battery"]["percent"], 100);
    assert_eq!(find_p("1-1.4")["category"], "mouse");
    assert_eq!(find_p("1-1.4")["name"], "Razer Viper V3 Pro");

    // Internal
    assert_eq!(snap["internal"]["board"]["model"], "Galileo");
    assert_eq!(snap["internal"]["board"]["ram_type"], "LPDDR5");
    assert_eq!(snap["internal"]["nvme"]["temp_composite_c"], 31.5);
    assert_eq!(snap["internal"]["nvme"]["pcie_gen"], 3);
    assert!(snap["internal"]["tf_card"].is_null());
    assert_eq!(snap["internal"]["wifi"]["ssid"], "Home5G");
    assert_eq!(snap["internal"]["wifi"]["band_ghz"], 5.0);
    assert_eq!(snap["internal"]["wifi"]["is_default_route"], false);
}

#[test]
fn direct_charger_reverse_power_tf_card_and_service_cache() {
    let tree = TempTree::new("charger");
    let sys = tree.0.join("sys");
    let proc = tree.0.join("proc");

    // Direct charger: AC online + PD contract voltage hwmon fallback + TF card present
    tree.write("sys/class/power_supply/ACAD/online", "1\n");
    tree.write("sys/class/hwmon/hwmon1/in0_label", "PD Contract Voltage\n");
    tree.write("sys/class/hwmon/hwmon1/in0_input", "15000\n");
    tree.write("sys/block/mmcblk0/size", "1000215216\n");
    tree.write("sys/block/mmcblk0/device/name", "SN512\n");
    let mut ssr = [0u8; 20];
    ssr[8] = 0x04;
    ssr[14] = 0x30;
    ssr[15] = 30;
    ssr[17] = 0x02;
    tree.write(
        "sys/block/mmcblk0/device/ssr",
        ssr.iter().map(|b| format!("{b:02x}")).collect::<String>(),
    );
    tree.write("proc/mounts", "");

    assert_eq!(probe_extcon_protocol(&sys, true), "pd");
    let mut noop = |_: &[String]| Err(Error("none".into()));
    let snap = collect_with(&sys, &proc, 1700000001.0, &mut noop);
    assert_eq!(snap["usb_c"]["is_direct_charger"], true);
    assert_eq!(snap["usb_c"]["is_reverse_power"], false);
    assert_eq!(snap["usb_c"]["supply_protocol"], "pd");
    assert_eq!(snap["internal"]["tf_card"]["name"], "SN512");
    assert_eq!(snap["internal"]["tf_card"]["speed_class"], "C10·U3·V30·A2");

    // Switch to battery + external USB device -> reverse power + extcon DCP test
    tree.write("sys/class/power_supply/ACAD/online", "0\n");
    tree.write("sys/class/extcon/extcon0/state", "DCP=1\n");
    assert_eq!(probe_extcon_protocol(&sys, false), "dcp");
    tree.write("sys/bus/usb/devices/2-1/product", "External NVMe\n");
    tree.write("sys/bus/usb/devices/2-1/speed", "10000\n");
    let rev = collect_with(&sys, &proc, 1700000002.0, &mut noop);
    assert_eq!(rev["usb_c"]["is_direct_charger"], false);
    assert_eq!(rev["usb_c"]["is_reverse_power"], true);

    // Lock-free TopologyService cache hit & force refresh
    let svc = TopologyService::new(sys, proc);
    let first = svc.snapshot(false);
    let second = svc.snapshot(false);
    assert_eq!(first["observed_at"], second["observed_at"]);
    let forced = svc.snapshot(true);
    assert!(forced["observed_at"].as_f64().unwrap() >= first["observed_at"].as_f64().unwrap());
}


#[test]
fn memory_zram_vram_and_charge_limit_probe() {
    let t = TempTree::new("mem-probe");
    let sys = t.0.join("sys");
    let proc = t.0.join("proc");
    t.write("sys/class/dmi/id/product_name", "Galileo
");
    t.write(
        "proc/meminfo",
        "MemTotal:       15153384 kB
MemAvailable:    7377816 kB
Buffers:          493712 kB
Cached:          3986808 kB
SReclaimable:     959440 kB
",
    );
    t.write(
        "proc/swaps",
        "Filename	Type	Size	Used	Priority
/dev/zram0	partition	7576572	1338856	100
/home/swapfile	file	1048572	11248	-1
",
    );
    t.write(
        "sys/block/zram0/mm_stat",
        "1082712064 403622821 416276480 0 5653053440 5969 90349 41907 8137266
",
    );
    t.write("sys/class/drm/card0/device/mem_info_vram_total", "1073741824
");
    t.write("sys/class/drm/card0/device/mem_info_vram_used", "412364800
");
    t.write("sys/class/drm/card0/device/mem_info_gtt_total", "8589934592
");
    t.write("sys/class/drm/card0/device/mem_info_gtt_used", "319700992
");
    t.write("sys/class/hwmon/hwmon0/max_battery_charge_level", "80
");

    let mut runner = |_: &[String]| Ok(String::new());
    let snap = collect_with(&sys, &proc, 100.0, &mut runner);
    let internal = &snap["internal"];
    assert_eq!(internal["board"]["ram_gb"], 16);
    assert_eq!(internal["charge_limit_pct"], 80);
    assert_eq!(internal["memory"]["total_bytes"], 15153384u64 * 1024);
    assert_eq!(internal["memory"]["available_bytes"], 7377816u64 * 1024);
    assert_eq!(internal["memory"]["zram_orig_bytes"], 1082712064u64);
    assert_eq!(internal["memory"]["zram_compr_bytes"], 403622821u64);
    assert_eq!(internal["memory"]["disk_swap_total_bytes"], 1048572u64 * 1024);
    assert_eq!(internal["memory"]["disk_swap_used_bytes"], 11248u64 * 1024);
    assert_eq!(internal["memory"]["vram_total_bytes"], 1073741824u64);
    assert_eq!(internal["memory"]["vram_used_bytes"], 412364800u64);
    assert_eq!(internal["memory"]["gtt_total_bytes"], 8589934592u64);
    assert_eq!(internal["memory"]["gtt_used_bytes"], 319700992u64);
    let _ = fs::remove_dir_all(&t.0);
}


#[test]
fn bluetooth_modalias_and_usb_controller_kind_metadata() {
    assert_eq!(
        parse_modalias_vid_pid("usb:v054Cp0CE6d0100"),
        Some(("054c".to_string(), "0ce6".to_string()))
    );
    assert_eq!(
        parse_modalias_vid_pid("bluetooth:v045Ep0B13d0523"),
        Some(("045e".to_string(), "0b13".to_string()))
    );
    assert_eq!(parse_modalias_vid_pid("invalid"), None);

    let t = TempTree::new("ctrl-meta");
    let sys = t.0.join("sys");
    let proc = t.0.join("proc");

    // USB-C direct Xbox controller (Microsoft Controller, 045e:0b12) + XInput third-party + js0 HID pad
    t.write("sys/bus/usb/devices/1-1/idVendor", "045e\n");
    t.write("sys/bus/usb/devices/1-1/idProduct", "0b12\n");
    t.write("sys/bus/usb/devices/1-1/manufacturer", "Microsoft\n");
    t.write("sys/bus/usb/devices/1-1/product", "Controller\n");
    t.write("sys/bus/usb/devices/1-1/speed", "12\n");
    t.write("sys/bus/usb/devices/1-1/bDeviceClass", "ff\n");

    t.write("sys/bus/usb/devices/1-2/idVendor", "1234\n");
    t.write("sys/bus/usb/devices/1-2/idProduct", "5678\n");
    t.write("sys/bus/usb/devices/1-2/product", "Vader 4 Pro\n");
    t.write("sys/bus/usb/devices/1-2/speed", "12\n");
    t.write("sys/bus/usb/devices/1-2:1.0/bInterfaceClass", "ff\n");
    t.write("sys/bus/usb/devices/1-2:1.0/bInterfaceSubClass", "5d\n");
    t.write("sys/bus/usb/devices/1-2:1.0/bInterfaceProtocol", "01\n");

    t.write("sys/bus/usb/devices/1-3/idVendor", "9999\n");
    t.write("sys/bus/usb/devices/1-3/idProduct", "0001\n");
    t.write("sys/bus/usb/devices/1-3/product", "Mystery Pad\n");
    t.write("sys/bus/usb/devices/1-3/speed", "12\n");
    std::fs::create_dir_all(sys.join("class/input/js0")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(
        sys.join("bus/usb/devices/1-3"),
        sys.join("class/input/js0/device"),
    )
    .unwrap();

    let bluez_json = serde_json::json!({
        "data": [{
            "/org/bluez/hci0": {
                "org.bluez.Adapter1": { "Powered": { "data": true } }
            },
            "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_01": {
                "org.bluez.Device1": {
                    "Connected": { "data": true },
                    "Address": { "data": "AA:BB:CC:DD:EE:01" },
                    "Name": { "data": "Wireless Controller" },
                    "Icon": { "data": "input-gaming" },
                    "Modalias": { "data": "usb:v054Cp0CE6d0100" }
                }
            },
            "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_02": {
                "org.bluez.Device1": {
                    "Connected": { "data": true },
                    "Address": { "data": "AA:BB:CC:DD:EE:02" },
                    "Name": { "data": "SN30 Pro" },
                    "Modalias": { "data": "usb:v2DC8p6101d0100" }
                }
            }
        }]
    })
    .to_string();

    let mut runner = |args: &[String]| {
        if args.first().map(String::as_str) == Some("busctl") {
            Ok(bluez_json.clone())
        } else {
            Ok(String::new())
        }
    };
    let snap = collect_with(&sys, &proc, 200.0, &mut runner);
    let periphs = snap["usb_c"]["peripherals"].as_array().unwrap();
    let xbox = periphs.iter().find(|p| p["usb_path"] == "1-1").unwrap();
    assert_eq!(xbox["category"], "controller");
    assert_eq!(xbox["vid"], "045e");
    assert_eq!(xbox["pid"], "0b12");
    assert_eq!(xbox["controller_kind"], "xbox");

    let xinput = periphs.iter().find(|p| p["usb_path"] == "1-2").unwrap();
    assert_eq!(xinput["category"], "controller");
    assert_eq!(xinput["controller_kind"], "generic");

    let jspad = periphs.iter().find(|p| p["usb_path"] == "1-3").unwrap();
    assert_eq!(jspad["category"], "controller");

    let bt_devs = snap["bluetooth"]["devices"].as_array().unwrap();
    let ds = bt_devs.iter().find(|d| d["address"] == "AA:BB:CC:DD:EE:01").unwrap();
    assert_eq!(ds["category"], "controller");
    assert_eq!(ds["vid"], "054c");
    assert_eq!(ds["pid"], "0ce6");
    assert_eq!(ds["controller_kind"], "dualsense");

    let eightbit = bt_devs.iter().find(|d| d["address"] == "AA:BB:CC:DD:EE:02").unwrap();
    assert_eq!(eightbit["category"], "controller");
    assert_eq!(eightbit["vid"], "2dc8");
    assert_eq!(eightbit["controller_kind"], "generic");

    let _ = fs::remove_dir_all(&t.0);
}

#[test]
fn tf_card_probe_skips_soldered_emmc_and_slotless_boards() {
    let tree = TempTree::new("tf_guard");
    let sys = tree.0.join("sys");
    let proc = tree.0.join("proc");
    tree.write("proc/mounts", "");

    // Case 1: Soldered eMMC on mmcblk0 (device/type == MMC + mmcblk0boot0) -> None
    tree.write("sys/class/dmi/id/product_name", "Claw A1M\n");
    tree.write("sys/block/mmcblk0/size", "125042688\n");
    tree.write("sys/block/mmcblk0/device/name", "G1M15L\n");
    tree.write("sys/block/mmcblk0/device/type", "MMC\n");
    tree.write("sys/block/mmcblk0boot0/size", "8192\n");

    let mut noop = |_: &[String]| Err(Error("none".into()));
    let snap_emmc = collect_with(&sys, &proc, 1700000010.0, &mut noop);
    assert!(snap_emmc["internal"]["tf_card"].is_null());

    // Case 2: Removable SD card on mmcblk1 alongside soldered eMMC on mmcblk0 -> picks mmcblk1!
    tree.write("sys/block/mmcblk1/size", "1000215216\n");
    tree.write("sys/block/mmcblk1/device/name", "SD512\n");
    tree.write("sys/block/mmcblk1/device/type", "SD\n");
    let snap_sd = collect_with(&sys, &proc, 1700000011.0, &mut noop);
    assert_eq!(snap_sd["internal"]["tf_card"]["name"], "SD512");

    // Case 3: Slotless handheld DMI board (AYANEO Next / OneXPlayer Mini) -> strictly null
    tree.write("sys/class/dmi/id/product_name", "AYANEO NEXT\n");
    let snap_slotless = collect_with(&sys, &proc, 1700000012.0, &mut noop);
    assert!(snap_slotless["internal"]["tf_card"].is_null());

    // Case 4: Newer AYANEO NEXT 2 includes a microSD 4.0 slot -> allowed
    tree.write("sys/class/dmi/id/product_name", "AYANEO NEXT 2\n");
    let snap_next2 = collect_with(&sys, &proc, 1700000013.0, &mut noop);
    assert_eq!(snap_next2["internal"]["tf_card"]["name"], "SD512");
}

#[test]
fn internal_emmc_on_mmcblk0_populates_internal_storage_and_picks_mmcblk1_for_tf() {
    let tree = TempTree::new("emmc64");
    let sys = tree.0.join("sys");
    let proc = tree.0.join("proc");

    tree.write("sys/class/dmi/id/product_name", "Jupiter\n");
    tree.write("sys/block/mmcblk0/size", "125042688\n");
    tree.write("sys/block/mmcblk0/device/model", "DF4064\n");
    tree.write("sys/block/mmcblk0/device/type", "MMC\n");
    tree.write("sys/block/mmcblk0boot0/size", "8192\n");
    tree.write("sys/block/mmcblk1/size", "500107608\n");
    tree.write("sys/block/mmcblk1/device/name", "SL256\n");
    tree.write("sys/block/mmcblk1/device/type", "SD\n");
    tree.write("proc/mounts", "/dev/mmcblk0p8 / ext4 rw 0 0\n/dev/mmcblk1p1 /tmp ext4 rw 0 0\n");

    let mut noop = |_: &[String]| Err(Error("none".into()));
    let snap = collect_with(&sys, &proc, 1700000010.0, &mut noop);
    assert_eq!(snap["internal"]["board"]["model"], "Jupiter");
    assert_eq!(snap["internal"]["board"]["ram_type"], "LPDDR5");
    assert_eq!(snap["internal"]["nvme"]["model"], "DF4064");
    assert_eq!(snap["internal"]["nvme"]["capacity_bytes"], 125042688u64 * 512);
    assert_eq!(snap["internal"]["tf_card"]["name"], "SL256");
    assert_eq!(snap["internal"]["tf_card"]["mounted"], true);
    assert_eq!(snap["internal"]["tf_card"]["capacity_bytes"], 500107608u64 * 512);

    fs::remove_file(sys.join("class/dmi/id/product_name")).unwrap();
    tree.write("sys/class/dmi/id/board_name", "F7A\n");
    let snap_f7a = collect_with(&sys, &proc, 1700000011.0, &mut noop);
    assert_eq!(snap_f7a["internal"]["board"]["model"], "Jupiter");

    tree.write("sys/class/dmi/id/board_name", "F7G\n");
    let snap_f7g = collect_with(&sys, &proc, 1700000012.0, &mut noop);
    assert_eq!(snap_f7g["internal"]["board"]["model"], "Galileo");

    tree.write("sys/class/dmi/id/board_name", "CustomBoard\n");
    let snap_other = collect_with(&sys, &proc, 1700000013.0, &mut noop);
    assert_eq!(snap_other["internal"]["board"]["model"], "CustomBoard");
}

#[test]
fn internal_fixed_usb_filter_preserves_external_dock_children() {
    let tree = TempTree::new("usb-removable");
    let usb_dir = tree.0.join("bus/usb/devices");
    tree.write("bus/usb/devices/1-3/removable", "fixed\n");
    tree.write("bus/usb/devices/1-4/removable", "non-removable\n");
    tree.write("bus/usb/devices/1-1/removable", "removable\n");
    tree.write("bus/usb/devices/1-1.2/removable", "fixed\n");
    tree.write("bus/usb/devices/1-2/removable", "unknown\n");

    assert!(crate::topology::is_internal_fixed_usb_node(&usb_dir, "1-3"));
    assert!(crate::topology::is_internal_fixed_usb_node(&usb_dir, "1-4"));
    assert!(!crate::topology::is_internal_fixed_usb_node(&usb_dir, "1-1"));
    assert!(!crate::topology::is_internal_fixed_usb_node(&usb_dir, "1-1.2"));
    assert!(!crate::topology::is_internal_fixed_usb_node(&usb_dir, "1-2"));
}
