#!/usr/bin/env python3
"""Formal verifier for Power Timeline third-party handheld hardware onboarding (P1-P11).

Verification principles:
- True to the code: executes real TypeScript modules via `node --experimental-strip-types`
  and compiles + runs real Rust functions sliced verbatim from `backend-rs/src/gamepad_tester.rs`
  and `backend-rs/src/topology.rs` via `rustc` (zero hand-modeled approximations).
- Able to fail: `--prove-ability-to-fail` injects 7 targeted code-level mutations and
  proves that every property P1..P7 independently fails with a concrete counterexample.
- Cheap to rerun: < 1.0s single command using stdlib Python 3 + Node 22 + rustc.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any


REPO_ROOT = Path(__file__).resolve().parents[4]

MODEL_CORPUS: list[str] = [
    "",
    "   ",
    "Steam Deck",
    "Jupiter",
    "Valve Steam Deck LCD (Jupiter)",
    "Galileo",
    "Valve Steam Deck OLED",
    "Claw A1M",
    "MSI Claw A1M",
    "MS-1T41",
    "Claw 8 AI+ A2VM",
    "MS-1T52",
    "Claw 7 AI+ A2VM",
    "MS-1T42",
    "Claw A8 BZ2EM",
    "MS-1T8K",
    "ROG Ally RC71L",
    "ROG Ally RC71L_RC71L",
    "RC71L",
    "ROG Ally X RC72LA",
    "RC72LA",
    "ROG Xbox Ally X RC73XA_RC73XA",
    "RC73XA",
    "ROG Xbox Ally RC73YA_RC73YA",
    "RC73YA",
    "ROG Xbox Ally",
    "Legion Go 8APU1",
    "83E1",
    "Legion Go S 8ARP1",
    "83L3",
    "83N6",
    "Legion Go 2 8ASP2",
    "83N0",
    "83N1",
    "ZOTAC ZONE",
    "ZOTAC GAMING ZONE",
    "ROG Xbox Ally X RC73XA",
    "ROG Xbox Ally RC73YA",
    "AYANEO KUN",
    "AYANEO 3",
    "AYANEO NEXT",
    "AYANEO Next Lite",
    "AYANEO NEXT 2",
    "AYANEO 2021 Pro",
    "AYANEO 2S",
    "AYANEO AIR",
    "AYANEO SLIDE",
    "OneXPlayer Mini Pro",
    "OXP Mini",
    "GPD Win Mini",
    "GPD Win Max 2",
    "GPD Win 4",
]

RUST_DMI_MATRIX: list[tuple[str, str, str, str | None, str, int, bool, bool]] = [
    ("Valve", "Jupiter", "Jupiter", None, "", 0, False, False),
    ("Valve", "Galileo", "Galileo", None, "", 0, False, False),
    ("Micro-Star International", "Claw A1M", "MS-1T41", "msi_claw_a1m", "MSI Claw A1M Controller", 2, False, False),
    ("Micro-Star International", "Claw 8 AI+ A2VM", "MS-1T52", "msi_claw_8", "MSI Claw 8 AI+ Controller", 2, False, False),
    ("Micro-Star International", "Claw 7 AI+ A2VM", "MS-1T42", "msi_claw_a1m", "MSI Claw 7 AI+ Controller", 2, False, False),
    ("Micro-Star International", "Claw A8 BZ2EM", "MS-1T8K", "msi_claw_a1m", "MSI Claw A8 Controller", 2, False, False),
    ("ASUSTeK", "ROG Ally RC71L_RC71L", "RC71L", "rog_ally", "ROG Ally Controller", 2, False, False),
    ("ASUSTeK", "ROG Ally X RC72LA", "RC72LA", "rog_ally_x", "ROG Ally X Controller", 2, False, False),
    ("ASUSTeK", "ROG Xbox Ally X RC73XA_RC73XA", "RC73XA", "rog_xbox_ally_x", "ROG Xbox Ally X Controller", 2, False, False),
    ("ASUSTeK", "ROG Xbox Ally RC73YA_RC73YA", "RC73YA", "rog_xbox_ally", "ROG Xbox Ally Controller", 2, False, False),
    ("LENOVO", "83E1", "Legion Go 8APU1", "legion_go", "Legion Go Controller", 4, True, False),
    ("LENOVO", "83L3", "Legion Go S 8ARP1", "legion_go_s", "Legion Go S Controller", 2, True, False),
    ("LENOVO", "83N6", "LNVNB161216", "legion_go_s", "Legion Go S Controller", 2, True, False),
    ("LENOVO", "83N0", "Legion Go 8ASP2", "legion_go", "Legion Go 2 Controller", 4, True, False),
    ("LENOVO", "83N1", "Legion Go 8AHP2", "legion_go", "Legion Go 2 Controller", 4, True, False),
    ("ZOTAC", "ZOTAC ZONE", "G1A1W", "zotac_zone", "ZOTAC ZONE Controller", 2, True, True),
    ("AYANEO", "AYANEO KUN", "KUN", "generic_handheld", "AYANEO KUN Controller", 4, True, True),
    ("AYANEO", "AYANEO 3", "AYANEO 3", "generic_handheld", "AYANEO 3 Controller", 2, False, False),
    ("AYANEO", "AYANEO NEXT 2", "NEXT 2", "generic_handheld", "AYANEO NEXT 2 Controller", 4, True, True),
    ("AYANEO", "AYANEO NEXT", "NEXT", "ayaneo_next", "AYANEO NEXT Controller", 0, False, False),
    ("AYANEO", "AYANEO 2021 Pro", "AYANEO 2021", "generic_handheld", "AYANEO 2021 Pro Controller", 0, False, False),
    ("AYANEO", "AYANEO 2S", "AYANEO 2S", "generic_handheld", "AYANEO 2S Controller", 0, False, False),
    ("AYANEO", "AYANEO AIR", "AIR", "generic_handheld", "AYANEO AIR Controller", 0, False, False),
    ("AYANEO", "AYANEO SLIDE", "SLIDE", "generic_handheld", "AYANEO SLIDE Controller", 0, False, False),
    ("ONE-NETBOOK", "OneXPlayer Mini Pro", "OXP Mini", "generic_handheld", "OneXPlayer Mini Pro Controller", 0, False, False),
    ("GPD", "G1617-01", "GPD Win Mini", "generic_handheld", "G1617-01 Controller", 2, True, False),
    ("GPD", "G1619-04", "GPD Win Max 2", "generic_handheld", "G1619-04 Controller", 2, True, False),
    ("GPD", "G1618-04", "GPD Win 4", "generic_handheld", "G1618-04 Controller", 2, False, False),
    ("ASUS", "Desktop Z790", "MS-7D89", None, "", 0, False, False),
]


@dataclass
class PropertyResult:
    prop_id: str
    title: str
    passed: bool
    failures: list[str]


def find_node() -> str:
    env_path = os.environ.get("PATH", "")
    home = Path.home()
    extra = f"{home / '.local/bin'}:{home / '.local/share/mise/shims'}"
    search_path = f"{extra}:{env_path}" if extra not in env_path else env_path
    node = shutil.which("node", path=search_path)
    if not node:
        raise RuntimeError("node (>=22 with --experimental-strip-types) not found in PATH")
    return node


def find_rustc() -> str:
    rustc = shutil.which("rustc") or "/usr/bin/rustc"
    if not Path(rustc).exists():
        raise RuntimeError("rustc not found")
    return rustc


def run_ts_probe(repo_root: Path) -> dict[str, Any]:
    node = find_node()
    probe_js = r"""
import {
  STAGE_VIEWBOX_WIDTH,
  STAGE_VIEWBOX_HEIGHT,
  computeTopEdgeTfCardRect,
  computeTfCardGeometry,
  isSlotlessHandheldModel,
  resolveDeviceVisualKind,
  resolveDeviceVisualProfile,
  resolveDeviceVisualVariant,
  writeSteamDeckStyle,
  clearSteamDeckStyleOverride,
} from "./src/deviceVisualProfile.ts";
import * as dvpMod from "./src/deviceVisualProfile.ts";
import { deriveStageModel, moveStageFocus } from "./src/qamHardwareState.ts";
import { faceLabelsForKind, buttonDescriptorsForDevice, summarizeDeviceCapabilities } from "./src/gamepadTesterState.ts";
import { en } from "./src/locales/en.ts";
import { zhCn } from "./src/locales/zh-cn.ts";
import { zhTw } from "./src/locales/zh-tw.ts";
import { ja } from "./src/locales/ja.ts";
import { ko } from "./src/locales/ko.ts";
import { es } from "./src/locales/es.ts";
import { pt } from "./src/locales/pt.ts";

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};

const models = JSON.parse(process.argv[2]);
const hasComputeSsdFillDirection = typeof dvpMod.computeSsdFillDirection === "function";

function makeTopo(model) {
  return {
    observed_at: 1000,
    usb_c: {
      supply_protocol: "pd",
      is_direct_charger: false,
      is_reverse_power: false,
      displays: [],
      dock: null,
      peripherals: [],
    },
    internal: {
      board: { model, apu: "Probe SoC", ram_gb: 16, ram_type: "LPDDR5" },
      nvme: {
        model: "Probe NVMe",
        capacity_bytes: 512 * 1073741824,
        used_bytes: 256 * 1073741824,
        home_used_bytes: 128 * 1073741824,
        temp_composite_c: 42,
        temp_ctrl_c: 43,
        temp_nand_c: 40,
        pcie_gen: 4,
        pcie_lanes: 4,
      },
      tf_card: {
        name: "ProbeTF",
        capacity_bytes: 256 * 1073741824,
        used_bytes: 64 * 1073741824,
        fs: "ext4",
        speed_class: "A2",
        mounted: true,
      },
      wifi: {
        iface: "wlan0",
        ssid: "ProbeNet",
        band_ghz: 5,
        link_mbps: 1200,
        signal_dbm: -50,
        ipv4: "10.0.0.2/24",
        is_default_route: true,
      },
    },
    bluetooth: { powered: true, adapter_version: "5.3", devices: [] },
    errors: {},
  };
}

const records = [];
for (const style of ["classic", "dark_xray"]) {
  writeSteamDeckStyle(style);
  for (const model of models) {
    const topo = makeTopo(model);
    const profile = resolveDeviceVisualProfile(topo);
    const stage = deriveStageModel(null, null, topo);
    const ssdFillDir = hasComputeSsdFillDirection
      ? dvpMod.computeSsdFillDirection(profile.ssd)
      : (profile.ssd.style === "m2_2280_horizontal" ? "horizontal" : "vertical");
    let topTfCard = null;
    if (profile.tfSlotPlacement === "top_edge" && profile.vectorChassis?.tfSlotRect) {
      topTfCard = computeTopEdgeTfCardRect(profile.vectorChassis.tfSlotRect, profile.powerVeins.usbPort.cx);
    }
    records.push({
      style,
      model,
      slotless: isSlotlessHandheldModel(model),
      variant: resolveDeviceVisualVariant(model),
      kind: resolveDeviceVisualKind(model),
      profile,
      stage: {
        hasTf: stage.hasTf,
        deckOffsetY: stage.deckOffsetY,
        bounds: stage.bounds,
        activeNodes: stage.activeNodes,
      },
      ssdFillDir,
      topTfCard,
      tfGeom: computeTfCardGeometry(profile),
      focusGraph: Object.fromEntries(
        stage.activeNodes.map((u) => [
          u,
          {
            left: moveStageFocus(u, "left", stage.activeNodes, stage.bounds),
            right: moveStageFocus(u, "right", stage.activeNodes, stage.bounds),
            up: moveStageFocus(u, "up", stage.activeNodes, stage.bounds),
            down: moveStageFocus(u, "down", stage.activeNodes, stage.bounds),
          },
        ]),
      ),
    });
  }
}
clearSteamDeckStyleOverride();

const handheldGamepadModels = [
  "steam_deck",
  "msi_claw_a1m",
  "msi_claw_8",
  "rog_ally",
  "rog_ally_x",
  "rog_xbox_ally_x",
  "rog_xbox_ally",
  "legion_go",
  "legion_go_s",
  "zotac_zone",
  "ayaneo_next",
  "generic_handheld",
];
const gamepadLabels = {};
for (const hm of handheldGamepadModels) {
  gamepadLabels[hm] = faceLabelsForKind("handheld_pc", hm);
}

const zeroPaddleDevice = {
  id: "evdev:event0",
  name: "AYANEO NEXT Controller",
  kind: "handheld_pc",
  handheld_model: "generic_handheld",
  transport: "internal",
  vid: "045e",
  pid: "028e",
  battery_pct: null,
  battery_status: null,
  capabilities: {
    sticks: true,
    triggers: true,
    analog_triggers: true,
    touchpad: false,
    dual_trackpads: false,
    touchpad_pressure: false,
    back_buttons: false,
    rear_button_count: 0,
    stick_touch: false,
    gyro: true,
    rumble: true,
    qam_button: true,
  },
};
const dualPadDevice = {
  ...zeroPaddleDevice,
  name: "ZOTAC ZONE Controller",
  capabilities: {
    ...zeroPaddleDevice.capabilities,
    touchpad: true,
    dual_trackpads: true,
    back_buttons: true,
    rear_button_count: 2,
  },
};

const MATRIX_MODELS = [
  ["classic", "Jupiter"],
  ["dark_xray", "Jupiter"],
  ["classic", "Galileo"],
  ["dark_xray", "Galileo"],
  ["classic", "Claw A1M"],
  ["classic", "Claw 8 AI+ A2VM"],
  ["classic", "ROG Ally RC71L"],
  ["classic", "ROG Ally X RC72LA"],
  ["classic", "RC73YA"],
  ["classic", "RC73XA"],
  ["classic", "83E1"],
  ["classic", "83N6"],
  ["classic", "ZOTAC ZONE"],
  ["classic", "AYANEO NEXT"],
];
const USB_MODES = {
  handheld: { supply_protocol: null, is_direct_charger: false, is_reverse_power: false, displays: [], dock: null, peripherals: [] },
  single_charger: { supply_protocol: "pd", is_direct_charger: true, is_reverse_power: false, displays: [], dock: null, peripherals: [] },
  single_dock: { supply_protocol: "pd", is_direct_charger: false, is_reverse_power: false, displays: [], dock: { present: true, name: "Dock", pd_watts: 65, ports_summary: "USB" }, peripherals: [] },
  dual_dock: { supply_protocol: "pd", is_direct_charger: false, is_reverse_power: false, displays: [{ name: "4K", width: 3840, height: 2160, refresh_hz: 60 }], dock: { present: true, name: "Dock", pd_watts: 65, ports_summary: "USB" }, peripherals: [] },
  single_display: { supply_protocol: "pd", is_direct_charger: false, is_reverse_power: false, displays: [{ name: "4K", width: 3840, height: 2160, refresh_hz: 60 }], dock: null, peripherals: [] },
  single_storage: { supply_protocol: "pd", is_direct_charger: false, is_reverse_power: false, displays: [], dock: null, peripherals: [{ name: "SSD", category: "storage", speed_mbps: 10000, storage: { capacity_bytes: 1e12, used_bytes: 5e11 } }] },
  single_controller: { supply_protocol: "pd", is_direct_charger: false, is_reverse_power: false, displays: [], dock: null, peripherals: [{ name: "Pad", category: "controller", battery: { percent: 90 } }] },
};

const multiModeMatrix = [];
for (const [style, mdl] of MATRIX_MODELS) {
  writeSteamDeckStyle(style);
  for (const [usbMode, usbSpec] of Object.entries(USB_MODES)) {
    for (const hasTf of [false, true]) {
      for (const hasBt of [false, true]) {
        const t = makeTopo(mdl);
        t.usb_c = usbSpec;
        if (!hasTf) t.internal.tf_card = null;
        if (hasBt) {
          t.bluetooth.devices = [{ name: "Pad", mac: "AA:BB", category: "controller", connected: true, battery: { percent: 80 } }];
        }
        const prof = resolveDeviceVisualProfile(t);
        const st = deriveStageModel(null, null, t);
        const fg = {};
        for (const u of st.activeNodes) {
          fg[u] = {
            left: moveStageFocus(u, "left", st.activeNodes, st.bounds),
            right: moveStageFocus(u, "right", st.activeNodes, st.bounds),
            up: moveStageFocus(u, "up", st.activeNodes, st.bounds),
            down: moveStageFocus(u, "down", st.activeNodes, st.bounds),
          };
        }
        multiModeMatrix.push({
          style,
          model: mdl,
          variant: prof.variant,
          usbMode,
          hasTf: st.hasTf,
          hasBt: st.hasBt,
          layoutKind: st.layoutKind,
          deckOffsetY: st.deckOffsetY,
          activeNodes: st.activeNodes,
          bounds: st.bounds,
          batLabel: { x: prof.battery.labelX, y: st.deckOffsetY + prof.battery.labelY },
          batPath: prof.battery.path,
          focusGraph: fg,
        });
      }
    }
  }
}
clearSteamDeckStyleOverride();

console.log(JSON.stringify({
  viewBox: { w: STAGE_VIEWBOX_WIDTH, h: STAGE_VIEWBOX_HEIGHT },
  hasComputeSsdFillDirection,
  records,
  multiModeMatrix,
  gamepadLabels,
  zeroPaddleBtns: buttonDescriptorsForDevice(zeroPaddleDevice).map((b) => b.id),
  dualPadChips: summarizeDeviceCapabilities(dualPadDevice),
  locales: { en, "zh-cn": zhCn, "zh-tw": zhTw, ja, ko, es, pt },
}));
"""
    with tempfile.NamedTemporaryFile(
        mode="w",
        suffix=".mjs",
        dir=repo_root,
        prefix=".pt_formal_probe_",
        delete=False,
    ) as tf:
        tf.write(probe_js)
        probe_path = Path(tf.name)
    try:
        proc = subprocess.run(
            [node, "--experimental-strip-types", str(probe_path), json.dumps(MODEL_CORPUS)],
            cwd=repo_root,
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"TS probe failed:\n{proc.stderr}")
        return json.loads(proc.stdout)
    finally:
        probe_path.unlink(missing_ok=True)


def extract_rust_block(src: str, start_pat: str, end_pat: str) -> str:
    m_start = re.search(start_pat, src, flags=re.MULTILINE)
    if not m_start:
        raise RuntimeError(f"Anchor not found in Rust source: {start_pat}")
    sub = src[m_start.start():]
    m_end = re.search(end_pat, sub, flags=re.MULTILINE)
    if not m_end:
        raise RuntimeError(f"End anchor not found in Rust source: {end_pat}")
    return sub[: m_end.start()]


def run_rust_probe(reg_src: str, gt_src: str, topo_src: str) -> dict[str, Any]:
    rustc = find_rustc()
    if "crate::device_registry::is_slotless_board_model" not in topo_src:
        raise RuntimeError("backend-rs/src/topology.rs must delegate slotless_board to device_registry::is_slotless_board_model")
    if "crate::device_registry::" not in gt_src or "detect_handheld_host_profile" not in gt_src:
        raise RuntimeError("backend-rs/src/gamepad_tester.rs must delegate detect_handheld_host_profile to device_registry")
    reg_prod = reg_src.split("#[cfg(test)]")[0]
    has_dual_field = "pub has_dual_trackpads: bool" in reg_prod
    dual_json_expr = "p.has_dual_trackpads" if has_dual_field else "false"
    has_dual_lit = "true" if has_dual_field else "false"

    harness_rs = """
use std::fs;
use std::path::Path;

mod device_registry {
__REG_PROD__
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let tmp_base = Path::new(&args[1]);
    let cases_raw = fs::read_to_string(&args[2]).unwrap();
    let tab = char::from(9u8);
    let nl = char::from(10u8);
    let mut dmi_out = Vec::new();
    for (idx, line) in cases_raw.lines().enumerate() {
        if line.trim().is_empty() { continue; }
        let parts: Vec<&str> = line.split(tab).collect();
        let vendor = parts[0];
        let prod = parts[1];
        let board = parts[2];
        let sys_dir = tmp_base.join(format!("c_{idx}"));
        let dmi_a = sys_dir.join("class/dmi/id");
        let dmi_b = sys_dir.join("devices/virtual/dmi/id");
        fs::create_dir_all(&dmi_a).unwrap();
        fs::create_dir_all(&dmi_b).unwrap();
        if !vendor.is_empty() { fs::write(dmi_a.join("sys_vendor"), vendor).unwrap(); }
        if !prod.is_empty() { fs::write(dmi_a.join("product_name"), prod).unwrap(); }
        if !board.is_empty() { fs::write(dmi_b.join("board_name"), board).unwrap(); }
        let prof = device_registry::detect_handheld_host_profile(&sys_dir);
        let item = match prof {
            None => "null".to_string(),
            Some(p) => format!(
                r#"{{"model":"{}","display_name":"{}","default_rear_paddles":{},"has_native_touchpad":{},"has_dual_trackpads":{}}}"#,
                p.model,
                p.display_name,
                p.default_rear_paddles,
                p.has_native_touchpad,
                __DUAL_JSON_EXPR__
            ),
        };
        dmi_out.push(item);
    }

    let models_raw = fs::read_to_string(&args[3]).unwrap();
    let mut slot_out = Vec::new();
    for m in models_raw.split(nl) {
        slot_out.push(if device_registry::is_slotless_board_model(m) { "true" } else { "false" });
    }
    println!(
        r#"{{"has_dual_field":{},"dmi":[{}],"slotless":[{}]}}"#,
        __HAS_DUAL_LIT__,
        dmi_out.join(","),
        slot_out.join(",")
    );
}
"""
    harness_rs = (
        harness_rs
        .replace("__REG_PROD__", reg_prod)
        .replace("__DUAL_JSON_EXPR__", dual_json_expr)
        .replace("__HAS_DUAL_LIT__", has_dual_lit)
    )
    with tempfile.TemporaryDirectory(prefix="pt_formal_rust_") as td:
        td_path = Path(td)
        rs_file = td_path / "probe.rs"
        bin_file = td_path / "probe_bin"
        cases_file = td_path / "cases.tsv"
        models_file = td_path / "models.txt"
        sys_tmp = td_path / "sys_cases"
        sys_tmp.mkdir()

        rs_file.write_text(harness_rs, encoding="utf-8")
        cases_file.write_text(
            "\n".join(f"{v}\t{p}\t{b}" for (v, p, b, *_rest) in RUST_DMI_MATRIX),
            encoding="utf-8",
        )
        models_file.write_text("\n".join(MODEL_CORPUS), encoding="utf-8")

        comp = subprocess.run(
            [rustc, "--edition=2021", "-A", "dead_code", str(rs_file), "-o", str(bin_file)],
            capture_output=True,
            text=True,
            check=False,
        )
        if comp.returncode != 0:
            raise RuntimeError(f"rustc probe compile failed:\n{comp.stderr}")
        run = subprocess.run(
            [str(bin_file), str(sys_tmp), str(cases_file), str(models_file)],
            capture_output=True,
            text=True,
            check=False,
        )
        if run.returncode != 0:
            raise RuntimeError(f"rustc probe execution failed:\n{run.stderr}")
        return json.loads(run.stdout)


def rects_overlap(a: dict[str, float], b: dict[str, float], eps: float = 0.05) -> bool:
    return (
        a["x"] < b["x"] + b["w"] - eps
        and a["x"] + a["w"] > b["x"] + eps
        and a["y"] < b["y"] + b["h"] - eps
        and a["y"] + a["h"] > b["y"] + eps
    )


def sample_svg_path_points(path_d: str, steps_per_seg: int = 28) -> list[tuple[float, float]]:
    tokens = re.findall(r"[MLCQZmlcqz]|-?\d+(?:\.\d+)?", path_d)
    pts: list[tuple[float, float]] = []
    cx, cy = 0.0, 0.0
    sx, sy = 0.0, 0.0
    i = 0
    cmd = ""
    while i < len(tokens):
        tok = tokens[i]
        if re.match(r"^[A-Za-z]$", tok):
            cmd = tok
            i += 1
            if cmd in ("Z", "z"):
                pts.append((sx, sy))
                cx, cy = sx, sy
            continue
        if cmd == "M":
            x, y = float(tokens[i]), float(tokens[i + 1])
            i += 2
            cx, cy = x, y
            sx, sy = x, y
            pts.append((cx, cy))
            cmd = "L"
        elif cmd == "L":
            nx, ny = float(tokens[i]), float(tokens[i + 1])
            i += 2
            for s in range(1, steps_per_seg + 1):
                t = s / steps_per_seg
                pts.append((cx + (nx - cx) * t, cy + (ny - cy) * t))
            cx, cy = nx, ny
        elif cmd == "Q":
            qx, qy = float(tokens[i]), float(tokens[i + 1])
            nx, ny = float(tokens[i + 2]), float(tokens[i + 3])
            i += 4
            for s in range(1, steps_per_seg + 1):
                t = s / steps_per_seg
                u = 1.0 - t
                px = u * u * cx + 2 * u * t * qx + t * t * nx
                py = u * u * cy + 2 * u * t * qy + t * t * ny
                pts.append((px, py))
            cx, cy = nx, ny
        elif cmd == "C":
            x1, y1 = float(tokens[i]), float(tokens[i + 1])
            x2, y2 = float(tokens[i + 2]), float(tokens[i + 3])
            nx, ny = float(tokens[i + 4]), float(tokens[i + 5])
            i += 6
            for s in range(1, steps_per_seg + 1):
                t = s / steps_per_seg
                u = 1.0 - t
                px = (u**3) * cx + 3 * (u**2) * t * x1 + 3 * u * (t**2) * x2 + (t**3) * nx
                py = (u**3) * cy + 3 * (u**2) * t * y1 + 3 * u * (t**2) * y2 + (t**3) * ny
                pts.append((px, py))
            cx, cy = nx, ny
        else:
            i += 1
    return pts


def point_strictly_inside_rect(pt: tuple[float, float], r: dict[str, float], margin: float = 0.25) -> bool:
    px, py = pt
    return (
        r["x"] + margin < px < r["x"] + r["w"] - margin
        and r["y"] + margin < py < r["y"] + r["h"] - margin
    )



import threading
from concurrent.futures import ThreadPoolExecutor

_P13_CACHE_LOCK = threading.Lock()
_P13_RUST_CACHE: dict[str, tuple[list[str], dict[str, Any]]] = {}
_P13_SVG_CACHE: dict[str, list[str]] = {}


def run_p13_rust_input_bijection_probe(
    reg_src: str,
    hw_rs_src: str,
    gp_rs_src: str,
    truth_devices: list[dict[str, Any]],
) -> tuple[list[str], dict[str, Any]]:
    key = hashlib.sha256(
        (reg_src + "\0" + hw_rs_src + "\0" + gp_rs_src + "\0" + json.dumps(truth_devices, sort_keys=True)).encode("utf-8")
    ).hexdigest()
    with _P13_CACHE_LOCK:
        if key in _P13_RUST_CACHE:
            cached_f, cached_e2e = _P13_RUST_CACHE[key]
            return list(cached_f), copy.deepcopy(cached_e2e)

    failures: list[str] = []
    e2e_payload: dict[str, Any] = {}
    try:
        rustc = find_rustc()
        reg_prod = reg_src.split("#[cfg(test)]")[0]
        hw_prod = "use crate::libc;\n" + hw_rs_src.split("#[cfg(test)]")[0].replace("use serde_json::", "use crate::serde_json::")
        gp_prod = "use crate::libc;\n" + gp_rs_src.split("#[cfg(test)]")[0].replace("use serde_json::", "use crate::serde_json::")

        device_checks_rs: list[str] = []
        for dev in truth_devices:
            rid = dev["rust_device_id"]
            var = dev["variant"]
            req_cc = "true" if dev.get("requires_aux_cc") else "false"
            rear_cnt = int(dev["rear_button_count"])
            hm_opt = "None" if dev["is_steam_deck"] else f'Some("{var}")'
            device_checks_rs.append(
                f'    check_device(device_registry::DeviceId::{rid}, {hm_opt}, "{rid}/{var}", {rear_cnt}, {req_cc}, &mut errs);'
            )

        probe_rs = """
#![allow(dead_code, unused_variables, unused_imports, unused_mut)]

pub mod libc {
    #![allow(non_camel_case_types)]
    pub type c_int = i32;
    pub type c_short = i16;
    pub type c_ulong = u64;
    pub type c_char = i8;
    pub type c_void = core::ffi::c_void;
    pub type mode_t = u32;
    pub type nfds_t = u64;
    pub type Ioctl = u64;
    pub const O_NONBLOCK: c_int = 0o4000;
    pub const O_CLOEXEC: c_int = 0o2000000;
    pub const POLLIN: c_short = 0x0001;
    pub const POLLERR: c_short = 0x0008;
    pub const POLLHUP: c_short = 0x0010;
    pub const POLLNVAL: c_short = 0x0020;

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct pollfd {
        pub fd: c_int,
        pub events: c_short,
        pub revents: c_short,
    }

    unsafe extern "C" {
        pub fn poll(fds: *mut pollfd, nfds: nfds_t, timeout: c_int) -> c_int;
        pub fn ioctl(fd: c_int, request: Ioctl, ...) -> c_int;
        pub fn mkfifo(pathname: *const c_char, mode: mode_t) -> c_int;
    }
}

pub mod util {
    use std::{fs, path::{Path, PathBuf}};
    pub fn children(dir: impl AsRef<Path>) -> Vec<PathBuf> {
        let Ok(rd) = fs::read_dir(dir) else {
            return Vec::new();
        };
        let mut out: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
        out.sort();
        out
    }
}

pub mod serde_json {
    use std::collections::BTreeMap;

    #[derive(Clone, Debug, PartialEq)]
    pub enum Value {
        Null,
        Bool(bool),
        Int(i64),
        Uint(u64),
        Float(f64),
        Str(String),
        Array(Vec<Value>),
        Object(BTreeMap<String, Value>),
    }

    impl Value {
        pub fn get(&self, k: &str) -> Option<&Value> {
            match self {
                Value::Object(m) => m.get(k),
                _ => None,
            }
        }
        pub fn as_str(&self) -> Option<&str> {
            match self {
                Value::Str(s) => Some(s.as_str()),
                _ => None,
            }
        }
        pub fn as_f64(&self) -> Option<f64> {
            match self {
                Value::Float(v) => Some(*v),
                Value::Int(v) => Some(*v as f64),
                Value::Uint(v) => Some(*v as f64),
                _ => None,
            }
        }
        pub fn as_u64(&self) -> Option<u64> {
            match self {
                Value::Uint(v) => Some(*v),
                Value::Int(v) if *v >= 0 => Some(*v as u64),
                _ => None,
            }
        }
        pub fn as_bool(&self) -> Option<bool> {
            match self {
                Value::Bool(b) => Some(*b),
                _ => None,
            }
        }
        pub fn as_array(&self) -> Option<&Vec<Value>> {
            match self {
                Value::Array(a) => Some(a),
                _ => None,
            }
        }
        pub fn to_json_string(&self) -> String {
            match self {
                Value::Null => "null".into(),
                Value::Bool(b) => if *b { "true".into() } else { "false".into() },
                Value::Int(n) => n.to_string(),
                Value::Uint(n) => n.to_string(),
                Value::Float(f) => {
                    if f.is_finite() { f.to_string() } else { "0".into() }
                }
                Value::Str(s) => {
                    let mut out = String::with_capacity(s.len() + 2);
                    out.push('"');
                    for ch in s.chars() {
                        match ch {
                            '"' => out.push_str("\\\\\\""),
                            '\\\\' => out.push_str("\\\\\\\\"),
                            '\\n' => out.push_str("\\\\n"),
                            '\\r' => out.push_str("\\\\r"),
                            '\\t' => out.push_str("\\\\t"),
                            c => out.push(c),
                        }
                    }
                    out.push('"');
                    out
                }
                Value::Array(arr) => {
                    let items: Vec<String> = arr.iter().map(|v| v.to_json_string()).collect();
                    format!("[{}]", items.join(","))
                }
                Value::Object(map) => {
                    let items: Vec<String> = map
                        .iter()
                        .map(|(k, v)| format!("{}:{}", Value::Str(k.clone()).to_json_string(), v.to_json_string()))
                        .collect();
                    format!("{{{}}}", items.join(","))
                }
            }
        }
    }

    pub trait ToJson {
        fn to_jv(&self) -> Value;
    }
    impl<T: ToJson + ?Sized> ToJson for &T {
        fn to_jv(&self) -> Value { (**self).to_jv() }
    }
    impl ToJson for Value { fn to_jv(&self) -> Value { self.clone() } }
    impl ToJson for bool { fn to_jv(&self) -> Value { Value::Bool(*self) } }
    impl ToJson for u8 { fn to_jv(&self) -> Value { Value::Uint(*self as u64) } }
    impl ToJson for u16 { fn to_jv(&self) -> Value { Value::Uint(*self as u64) } }
    impl ToJson for u32 { fn to_jv(&self) -> Value { Value::Uint(*self as u64) } }
    impl ToJson for u64 { fn to_jv(&self) -> Value { Value::Uint(*self) } }
    impl ToJson for usize { fn to_jv(&self) -> Value { Value::Uint(*self as u64) } }
    impl ToJson for i8 { fn to_jv(&self) -> Value { Value::Int(*self as i64) } }
    impl ToJson for i16 { fn to_jv(&self) -> Value { Value::Int(*self as i64) } }
    impl ToJson for i32 { fn to_jv(&self) -> Value { Value::Int(*self as i64) } }
    impl ToJson for i64 { fn to_jv(&self) -> Value { Value::Int(*self) } }
    impl ToJson for f64 { fn to_jv(&self) -> Value { Value::Float(*self) } }
    impl ToJson for str { fn to_jv(&self) -> Value { Value::Str(self.to_string()) } }
    impl ToJson for String { fn to_jv(&self) -> Value { Value::Str(self.clone()) } }
    impl<T: ToJson> ToJson for Option<T> {
        fn to_jv(&self) -> Value {
            match self {
                Some(x) => x.to_jv(),
                None => Value::Null,
            }
        }
    }
    impl<T: ToJson> ToJson for Vec<T> {
        fn to_jv(&self) -> Value {
            Value::Array(self.iter().map(|x| x.to_jv()).collect())
        }
    }
    pub fn to_value<T: ToJson + ?Sized>(v: &T) -> Value { v.to_jv() }

    #[macro_export]
    macro_rules! json_internal {
        (@array [ $($elems:expr,)* ]) => {
            vec![$($elems,)*]
        };
        (@array [ $($elems:expr),* ]) => {
            vec![$($elems),*]
        };
        (@array [ $($elems:expr,)* ] null $($rest:tt)*) => {
            $crate::json_internal!(@array [ $($elems,)* $crate::json!(null) ] $($rest)*)
        };
        (@array [ $($elems:expr,)* ] true $($rest:tt)*) => {
            $crate::json_internal!(@array [ $($elems,)* $crate::json!(true) ] $($rest)*)
        };
        (@array [ $($elems:expr,)* ] false $($rest:tt)*) => {
            $crate::json_internal!(@array [ $($elems,)* $crate::json!(false) ] $($rest)*)
        };
        (@array [ $($elems:expr,)* ] [ $($array:tt)* ] $($rest:tt)*) => {
            $crate::json_internal!(@array [ $($elems,)* $crate::json!([ $($array)* ]) ] $($rest)*)
        };
        (@array [ $($elems:expr,)* ] { $($map:tt)* } $($rest:tt)*) => {
            $crate::json_internal!(@array [ $($elems,)* $crate::json!({ $($map)* }) ] $($rest)*)
        };
        (@array [ $($elems:expr,)* ] $next:expr, $($rest:tt)*) => {
            $crate::json_internal!(@array [ $($elems,)* $crate::json!($next), ] $($rest)*)
        };
        (@array [ $($elems:expr,)* ] $last:expr) => {
            $crate::json_internal!(@array [ $($elems,)* $crate::json!($last) ])
        };
        (@array [ $($elems:expr),* ] , $($rest:tt)*) => {
            $crate::json_internal!(@array [ $($elems,)* ] $($rest)*)
        };

        (@object $obj:ident () () ()) => {};
        (@object $obj:ident [$($key:tt)+] ($val:expr) , $($rest:tt)*) => {
            let _ = $obj.insert(($($key)+).to_string(), $val);
            $crate::json_internal!(@object $obj () ($($rest)*) ($($rest)*));
        };
        (@object $obj:ident [$($key:tt)+] ($val:expr)) => {
            let _ = $obj.insert(($($key)+).to_string(), $val);
        };
        (@object $obj:ident ($($key:tt)+) (: null $($rest:tt)*) $copy:tt) => {
            $crate::json_internal!(@object $obj [$($key)+] ($crate::json!(null)) $($rest)*);
        };
        (@object $obj:ident ($($key:tt)+) (: true $($rest:tt)*) $copy:tt) => {
            $crate::json_internal!(@object $obj [$($key)+] ($crate::json!(true)) $($rest)*);
        };
        (@object $obj:ident ($($key:tt)+) (: false $($rest:tt)*) $copy:tt) => {
            $crate::json_internal!(@object $obj [$($key)+] ($crate::json!(false)) $($rest)*);
        };
        (@object $obj:ident ($($key:tt)+) (: [ $($array:tt)* ] $($rest:tt)*) $copy:tt) => {
            $crate::json_internal!(@object $obj [$($key)+] ($crate::json!([ $($array)* ])) $($rest)*);
        };
        (@object $obj:ident ($($key:tt)+) (: { $($map:tt)* } $($rest:tt)*) $copy:tt) => {
            $crate::json_internal!(@object $obj [$($key)+] ($crate::json!({ $($map)* })) $($rest)*);
        };
        (@object $obj:ident ($($key:tt)+) (: $val:expr , $($rest:tt)*) $copy:tt) => {
            $crate::json_internal!(@object $obj [$($key)+] ($crate::json!($val)) , $($rest)*);
        };
        (@object $obj:ident ($($key:tt)+) (: $val:expr) $copy:tt) => {
            $crate::json_internal!(@object $obj [$($key)+] ($crate::json!($val)));
        };
        (@object $obj:ident ($($key:tt)*) ($tt:tt $($rest:tt)*) $copy:tt) => {
            $crate::json_internal!(@object $obj ($($key)* $tt) ($($rest)*) ($($rest)*));
        };
    }

    #[macro_export]
    macro_rules! json {
        (null) => { $crate::serde_json::Value::Null };
        (true) => { $crate::serde_json::Value::Bool(true) };
        (false) => { $crate::serde_json::Value::Bool(false) };
        ([]) => { $crate::serde_json::Value::Array(Vec::new()) };
        ([ $($tt:tt)+ ]) => {
            $crate::serde_json::Value::Array($crate::json_internal!(@array [] $($tt)+))
        };
        ({}) => { $crate::serde_json::Value::Object(std::collections::BTreeMap::new()) };
        ({ $($tt:tt)+ }) => {{
            let mut object = std::collections::BTreeMap::new();
            $crate::json_internal!(@object object () ($($tt)+) ($($tt)+));
            $crate::serde_json::Value::Object(object)
        }};
        ($other:expr) => {
            $crate::serde_json::to_value(&($other))
        };
    }
    pub use crate::json;
}

pub mod device_registry {
__REG_PROD__
}

pub mod hid_watch {
__HW_PROD__
}

pub mod gamepad_tester {
__GP_PROD__
}

use serde_json::Value;
use std::{
    collections::BTreeMap,
    ffi::CString,
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

fn mkfifo_at(path: &Path) {
    if let Some(p) = path.parent() {
        fs::create_dir_all(p).unwrap();
    }
    let c = CString::new(path.to_str().unwrap()).unwrap();
    let rc = unsafe { libc::mkfifo(c.as_ptr(), 0o600) };
    assert_eq!(rc, 0, "mkfifo failed for {:?}", path);
}

fn write_file(path: impl AsRef<Path>, content: &str) {
    let p = path.as_ref();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(p, content).unwrap();
}

fn make_evdev_pkt(ev_type: u16, code: u16, value: i32) -> [u8; 24] {
    let mut b = [0u8; 24];
    b[16..18].copy_from_slice(&ev_type.to_le_bytes());
    b[18..20].copy_from_slice(&code.to_le_bytes());
    b[20..24].copy_from_slice(&value.to_le_bytes());
    b
}

fn make_deck_raw_pkt(lo: u32, hi: u32) -> [u8; 64] {
    let mut b = [0u8; 64];
    b[0] = 0x01;
    b[1] = 0x00;
    b[2] = 0x09;
    b[8..12].copy_from_slice(&lo.to_le_bytes());
    b[12..16].copy_from_slice(&hi.to_le_bytes());
    b
}

fn wait_for_frame<F>(frames: &Arc<Mutex<Vec<Value>>>, timeout_ms: u64, pred: F) -> Option<Value>
where
    F: Fn(&Value) -> bool,
{
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(timeout_ms) {
        {
            let guard = frames.lock().unwrap();
            for f in guard.iter().rev() {
                if pred(f) {
                    return Some(f.clone());
                }
            }
        }
        thread::sleep(Duration::from_millis(3));
    }
    None
}

fn hw_single_key(kind: &str, dev_id: device_registry::DeviceId, keys: &[u16]) -> u32 {
    let mut st = hid_watch::HidLiveState::default();
    let mut hat = 0u32;
    let mut kb = 0u32;
    let stick = hid_watch::AxisScale { min: -32768, max: 32767 };
    let trig = hid_watch::AxisScale { min: 0, max: 255 };
    for &k in keys {
        hid_watch::apply_evdev_event_for_kind(&mut st, &mut hat, &mut kb, kind, 0x01, k, 1, stick, trig);
    }
    hid_watch::apply_evdev_event_for_kind(&mut st, &mut hat, &mut kb, kind, 0x00, 0x00, 0, stick, trig);
    let is_xbox = matches!(
        dev_id,
        device_registry::DeviceId::RogXboxAllyX | device_registry::DeviceId::RogXboxAlly
    ) && kind == "handheld_pc";
    hid_watch::fold_xbox_ally_cc_chord(st.buttons, is_xbox)
}

fn gp_single_key(kind: &str, hm: Option<&str>, keys: &[u16]) -> u32 {
    let mut frame = gamepad_tester::GamepadFrame::default();
    let cal = gamepad_tester::EvdevAxisCalibration::default();
    for &k in keys {
        gamepad_tester::apply_evdev_main_event_for_kind(&mut frame, &cal, kind, 0x01, k, 1);
    }
    let is_xbox = matches!(hm, Some("rog_xbox_ally_x" | "rog_xbox_ally")) && kind == "handheld_pc";
    hid_watch::fold_xbox_ally_cc_chord(frame.buttons, is_xbox)
}

fn cap_words_for_bits(bits: &[u16]) -> String {
    let max_word = bits.iter().map(|&b| (b as usize) / 64).max().unwrap_or(0).max(4);
    let mut words = vec![0u64; max_word + 1];
    for &b in bits {
        words[(b as usize) / 64] |= 1u64 << ((b as usize) % 64);
    }
    words.iter().rev().map(|w| format!("{w:x}")).collect::<Vec<_>>().join(" ")
}

fn has_key_cap(mask_str: &str, bit: u16) -> bool {
    let words: Vec<u64> = mask_str
        .split_whitespace()
        .filter_map(|w| u64::from_str_radix(w.trim(), 16).ok())
        .collect();
    if words.is_empty() {
        return false;
    }
    let word_idx_from_right = (bit as usize) / 64;
    let bit_in_word = (bit as usize) % 64;
    if word_idx_from_right >= words.len() {
        return false;
    }
    ((words[words.len() - 1 - word_idx_from_right] >> bit_in_word) & 1) != 0
}

fn check_device(
    dev_id: device_registry::DeviceId,
    hm: Option<&str>,
    label: &str,
    _rear_cnt: usize,
    expect_cc: bool,
    errs: &mut Vec<String>,
) {
    let kind = if hm.is_some() { "handheld_pc" } else { "steam_deck" };

    // 1. Exhaustive 768-keycode (0x000..=0x2ff) evdev parity between hid_watch and gamepad_tester
    if kind == "handheld_pc" {
        for code in 0u16..=0x2ffu16 {
            let hw_b = hw_single_key(kind, dev_id, &[code]);
            let gp_b = gp_single_key(kind, hm, &[code]);
            if hw_b != gp_b {
                errs.push(format!(
                    "Device {label} evdev keycode {code:#x} diverged: hid_watch={hw_b:#x} vs gamepad_tester={gp_b:#x}"
                ));
            }
        }
    }

    // 2. Chord checks: Guide + North (0x13c + 0x133), Guide + North + South, wrong chords Guide + West / East
    let exp_gn = if expect_cc { hid_watch::BTN_CC } else { hid_watch::BTN_STEAM | hid_watch::BTN_X };
    let hw_gn = hw_single_key(kind, dev_id, &[0x13c, 0x133]);
    let gp_gn = gp_single_key(kind, hm, &[0x13c, 0x133]);
    if hw_gn != exp_gn || gp_gn != exp_gn {
        errs.push(format!(
            "Device {label} Guide+North (0x13c+0x133) mismatch: hid_watch={hw_gn:#x}, gamepad_tester={gp_gn:#x}, expected={exp_gn:#x}"
        ));
    }
    let exp_gna = exp_gn | hid_watch::BTN_A;
    if hw_single_key(kind, dev_id, &[0x13c, 0x133, 0x130]) != exp_gna || gp_single_key(kind, hm, &[0x13c, 0x133, 0x130]) != exp_gna {
        errs.push(format!("Device {label} Guide+North+South mismatch"));
    }
    let exp_gw = hid_watch::BTN_STEAM | hid_watch::BTN_Y;
    if hw_single_key(kind, dev_id, &[0x13c, 0x134]) != exp_gw || gp_single_key(kind, hm, &[0x13c, 0x134]) != exp_gw {
        errs.push(format!("Device {label} wrong chord Guide+West mismatch"));
    }
    let exp_ge = hid_watch::BTN_STEAM | hid_watch::BTN_B;
    if hw_single_key(kind, dev_id, &[0x13c, 0x131]) != exp_ge || gp_single_key(kind, hm, &[0x13c, 0x131]) != exp_ge {
        errs.push(format!("Device {label} wrong chord Guide+East mismatch"));
    }
}

fn setup_handheld_root(base: &Path, tag: &str, vendor: &str, prod: &str, board: &str) -> (PathBuf, PathBuf) {
    let root = base.join(tag);
    let sys = root.join("sys");
    let dev = root.join("dev");
    fs::create_dir_all(&sys).unwrap();
    fs::create_dir_all(&dev).unwrap();
    if !vendor.is_empty() { write_file(sys.join("class/dmi/id/sys_vendor"), &format!("{vendor}\n")); }
    if !prod.is_empty() { write_file(sys.join("class/dmi/id/product_name"), &format!("{prod}\n")); }
    if !board.is_empty() { write_file(sys.join("devices/virtual/dmi/id/board_name"), &format!("{board}\n")); }
    (sys, dev)
}

fn add_deck_hidraw_fifo(sys: &Path, dev: &Path, node: &str, hid_id: &str) -> PathBuf {
    write_file(sys.join("class/hidraw").join(node).join("device/uevent"), &format!("HID_ID={hid_id}\n"));
    let fifo = dev.join(node);
    mkfifo_at(&fifo);
    fifo
}

fn add_evdev_fifo(sys: &Path, dev: &Path, node: &str, name: &str, vid: &str, pid: &str, bus: &str, key_caps: &str) -> PathBuf {
    let d = sys.join("class/input").join(node).join("device");
    write_file(d.join("name"), &format!("{name}\n"));
    write_file(d.join("id/vendor"), &format!("{vid}\n"));
    write_file(d.join("id/product"), &format!("{pid}\n"));
    write_file(d.join("id/bustype"), &format!("{bus}\n"));
    write_file(d.join("capabilities/ev"), "20000b\n");
    write_file(d.join("capabilities/abs"), "3003f\n");
    write_file(d.join("capabilities/key"), &format!("{key_caps}\n"));
    write_file(d.join("capabilities/ff"), "10000 0\n");
    let fifo = dev.join("input").join(node);
    mkfifo_at(&fifo);
    fifo
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let tmp = Path::new(&args[1]);
    let mut errs: Vec<String> = Vec::new();
    let mut e2e = BTreeMap::<String, Value>::new();

__DEVICE_CHECKS__

    // 2B. Exhaustive 768-keycode evdev parity across all 4 controller kinds (handheld_pc, dualsense, dualshock, generic)
    for ek in ["handheld_pc", "dualsense", "dualshock", "generic"] {
        for code in 0u16..=0x2ffu16 {
            let hw_b = hw_single_key(ek, device_registry::DeviceId::SteamDeckJupiter, &[code]);
            let gp_b = gp_single_key(ek, None, &[code]);
            if hw_b != gp_b {
                errs.push(format!("4-kind 768-keycode parity failed for kind={ek} code={code:#x}: hid_watch={hw_b:#x} vs gamepad_tester={gp_b:#x}"));
            }
        }
    }

    // 3. C3-01 & C4-01: Capability-bounded evdev discovery & advertised-only reachability bijection (including asymmetric rear keys + real HidWatch EV_ABS hat mapping!)
    {
        let base_xinput_keys: &[u16] = &[
            0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x138, 0x139, 0x13a, 0x13b, 0x13c, 0x13d, 0x13e,
        ];
        let base_15_bits: u32 = hid_watch::BTN_A | hid_watch::BTN_B | hid_watch::BTN_X | hid_watch::BTN_Y
            | hid_watch::BTN_DU | hid_watch::BTN_DD | hid_watch::BTN_DL | hid_watch::BTN_DR
            | hid_watch::BTN_L1 | hid_watch::BTN_R1 | hid_watch::BTN_L3 | hid_watch::BTN_R3
            | hid_watch::BTN_VIEW | hid_watch::BTN_MENU | hid_watch::BTN_STEAM;
        let cap_cases: [(&str, &[u16], bool, bool, u8, u32, bool); 10] = [
            ("c301_plain_xinput", &[], false, false, 0, 0, true),
            ("c301_qam_2c4", &[0x2c4], true, false, 0, hid_watch::BTN_QAM, true),
            ("c301_share_record_a7", &[0xa7], false, true, 0, hid_watch::BTN_SHARE, true),
            ("c301_share_sysrq_63", &[0x63], false, true, 0, hid_watch::BTN_SHARE, true),
            ("c301_cz_rear_132_135", &[0x132, 0x135], false, false, 2, hid_watch::BTN_L4 | hid_watch::BTN_R4, true),
            ("c301_th1_4_rear", &[0x2c0, 0x2c1, 0x2c2, 0x2c3], false, false, 4, hid_watch::BTN_L4 | hid_watch::BTN_R4 | hid_watch::BTN_L5 | hid_watch::BTN_R5, true),
            ("c401_asym_c_only", &[0x132], false, false, 0, 0, false),
            ("c401_asym_z_only", &[0x135], false, false, 0, 0, false),
            ("c401_asym_th1_only", &[0x2c0], false, false, 0, 0, false),
            ("c401_asym_th34_only", &[0x2c2, 0x2c3], false, false, 0, 0, false),
        ];
        let cal = gamepad_tester::EvdevAxisCalibration::default();
        let stick_sc = hid_watch::AxisScale { min: -32768, max: 32767 };
        let trig_sc = hid_watch::AxisScale { min: 0, max: 255 };
        for (ctag, extra_keys, exp_qam, exp_share, exp_rear, exp_ext_bits, strict_eq) in cap_cases {
            let (sys, dev) = setup_handheld_root(tmp, ctag, "ASUSTeK COMPUTER INC.", "ROG Xbox Ally X RC73XA_RC73XA", "RC73XA");
            let mut keys = base_xinput_keys.to_vec();
            keys.extend_from_slice(extra_keys);
            let key_mask = cap_words_for_bits(&keys);
            let _fifo = add_evdev_fifo(&sys, &dev, "event13", "ASUS ROG Ally X Gamepad", "0b05", "1b4c", "0003", &key_mask);
            let pads = gamepad_tester::discover_gamepads(&sys, &dev);
            if pads.len() != 1 {
                errs.push(format!("C3-01 {ctag}: expected 1 discovered gamepad, got {}", pads.len()));
                continue;
            }
            let pad = &pads[0];
            if pad.capabilities.qam_button != exp_qam
                || pad.capabilities.share_button != exp_share
                || pad.capabilities.rear_button_count != exp_rear
                || pad.capabilities.back_buttons != (exp_rear > 0)
            {
                errs.push(format!(
                    "C3-01 {ctag} capability mismatch: got (qam={}, share={}, rear={}, back={}), expected (qam={exp_qam}, share={exp_share}, rear={exp_rear}, back={})",
                    pad.capabilities.qam_button, pad.capabilities.share_button, pad.capabilities.rear_button_count, pad.capabilities.back_buttons, exp_rear > 0
                ));
            }
            // Enumerate strictly ONLY advertised keys in key_mask + advertised ABS_HAT0X/Y (executing EACH service's own EV_ABS mapping!) + valid advertised Guide+North chord
            let mut reached_gp: u32 = 0;
            let mut reached_hw: u32 = 0;
            for code in 0u16..=0x2ffu16 {
                if has_key_cap(&key_mask, code) {
                    reached_gp |= gp_single_key(&pad.kind, pad.handheld_model.as_deref(), &[code]);
                    reached_hw |= hw_single_key(&pad.kind, device_registry::DeviceId::RogXboxAllyX, &[code]);
                }
            }
            let abs_mask = "3003f";
            for axis_code in [0x10u16, 0x11u16] {
                if has_key_cap(abs_mask, axis_code) {
                    for v in [-1, 1] {
                        let mut f = gamepad_tester::GamepadFrame::default();
                        gamepad_tester::apply_evdev_main_event_for_kind(&mut f, &cal, &pad.kind, 0x03, axis_code, v);
                        let mut hw_st = hid_watch::HidLiveState::default();
                        let (mut hw_hat, mut hw_kb) = (0u32, 0u32);
                        hid_watch::apply_evdev_event_for_kind(&mut hw_st, &mut hw_hat, &mut hw_kb, &pad.kind, 0x03, axis_code, v, stick_sc, trig_sc);
                        if f.buttons != hw_st.buttons {
                            errs.push(format!("C4-04 {ctag} EV_ABS axis {axis_code:#x}={v} diverged: gamepad_tester={:#x} vs hid_watch={:#x}", f.buttons, hw_st.buttons));
                        }
                        reached_gp |= f.buttons;
                        reached_hw |= hw_st.buttons;
                    }
                }
            }
            if has_key_cap(&key_mask, 0x13c) && has_key_cap(&key_mask, 0x133) {
                reached_gp |= gp_single_key(&pad.kind, pad.handheld_model.as_deref(), &[0x13c, 0x133]);
                reached_hw |= hw_single_key(&pad.kind, device_registry::DeviceId::RogXboxAllyX, &[0x13c, 0x133]);
            }
            let declared_bits = base_15_bits
                | (if pad.capabilities.qam_button { hid_watch::BTN_QAM } else { 0 })
                | (if pad.capabilities.share_button { hid_watch::BTN_SHARE } else { 0 })
                | (if pad.capabilities.rear_button_count >= 2 { hid_watch::BTN_L4 | hid_watch::BTN_R4 } else { 0 })
                | (if pad.capabilities.rear_button_count == 4 { hid_watch::BTN_L5 | hid_watch::BTN_R5 } else { 0 })
                | hid_watch::BTN_CC;
            let expected_total_bits = base_15_bits | exp_ext_bits | hid_watch::BTN_CC;
            let ok = if strict_eq {
                reached_gp == declared_bits && reached_hw == declared_bits && declared_bits == expected_total_bits
            } else {
                reached_gp == reached_hw
                    && declared_bits == expected_total_bits
                    && (declared_bits & !reached_gp) == 0
            };
            if !ok {
                errs.push(format!(
                    "C3-01/C4-01 {ctag} advertised-key reachability mismatch: reached_gp={reached_gp:#x}, reached_hw={reached_hw:#x}, declared={declared_bits:#x}, expected={expected_total_bits:#x}"
                ));
            }
        }
    }

    // 4. C2-01 & C3-03: External controllers (PlayStation DualSense/DualShock USB/BT + 8BitDo Pro 2 USB/BT) vs internal MCU on Xbox Ally host
    for (ps_tag, ps_kind, ps_pid, ps_name, ps_bus) in [
        ("ps_dualsense_usb", "dualsense", "0ce6", "Sony Interactive Entertainment Wireless Controller", "0003"),
        ("ps_dualsense_bt", "dualsense", "0df2", "DualSense Edge Wireless Controller", "0005"),
        ("ps_dualshock_usb", "dualshock", "09cc", "Sony Interactive Entertainment Wireless Controller", "0003"),
    ] {
        let (sys, dev) = setup_handheld_root(tmp, ps_tag, "ASUSTeK COMPUTER INC.", "ROG Xbox Ally X RC73XA_RC73XA", "RC73XA");
        let fifo = add_evdev_fifo(&sys, &dev, "event3", ps_name, "054c", ps_pid, ps_bus, "7fdb000000000000 0 0 0 0");
        let found_hw = hid_watch::find_evdev_gamepad(&sys, &dev);
        let detected_hw_kind = found_hw
            .as_deref()
            .map(|p| hid_watch::detect_evdev_controller_kind(&sys, p))
            .unwrap_or_default();
        let gp_devs = gamepad_tester::discover_gamepads(&sys, &dev);
        if detected_hw_kind != ps_kind || gp_devs.len() != 1 || gp_devs[0].kind != ps_kind {
            errs.push(format!(
                "PlayStation {ps_tag} discovery/kind mismatch: hid_watch={detected_hw_kind:?}, gamepad_tester={:?}, expected={ps_kind}",
                gp_devs.first().map(|d| d.kind.as_str())
            ));
        }
        let hw_n = hw_single_key(ps_kind, device_registry::DeviceId::RogXboxAllyX, &[0x133]);
        let gp_n = gp_single_key(ps_kind, Some("rog_xbox_ally_x"), &[0x133]);
        let hw_w = hw_single_key(ps_kind, device_registry::DeviceId::RogXboxAllyX, &[0x134]);
        let gp_w = gp_single_key(ps_kind, Some("rog_xbox_ally_x"), &[0x134]);
        if hw_n != hid_watch::BTN_Y || gp_n != hid_watch::BTN_Y || hw_w != hid_watch::BTN_X || gp_w != hid_watch::BTN_X {
            errs.push(format!(
                "PlayStation {ps_kind} positional mapping broken: 0x133->(hw={hw_n:#x},gp={gp_n:#x},exp={:#x}), 0x134->(hw={hw_w:#x},gp={gp_w:#x},exp={:#x})",
                hid_watch::BTN_Y, hid_watch::BTN_X
            ));
        }
        if ps_tag == "ps_dualsense_usb" {
            let mut hold_rw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo).unwrap();
            let hw_svc = hid_watch::HidWatchService::new(sys.clone(), dev.clone());
            let hw_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let hw_f_cl = hw_frames.clone();
            hw_svc.set_enabled(true, Some(false), Arc::new(move |v| hw_f_cl.lock().unwrap().push(v)));
            let mut pkt = Vec::new();
            pkt.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 1));
            pkt.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
            hold_rw.write_all(&pkt).unwrap();
            let got_hw = wait_for_frame(&hw_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
            if got_hw.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64()) != Some(hid_watch::BTN_Y as u64) {
                errs.push(format!("Live HidWatchService DualSense 0x133 stream emitted {:?}, expected BTN_Y ({:#x})", got_hw, hid_watch::BTN_Y));
            }
            hw_frames.lock().unwrap().clear();
            let mut rel = Vec::new();
            rel.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 0));
            rel.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
            hold_rw.write_all(&rel).unwrap();
            if wait_for_frame(&hw_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)).is_none() {
                errs.push("Live HidWatchService DualSense failed to emit mandatory buttons=0 release frame".into());
            }
            hw_svc.close();
        }
    }

    // C3-03: External USB & Bluetooth 8BitDo Pro 2 vs internal ASUS controller live dual-service output bit parity on Xbox Ally X DMI host
    for (ext_tag, ext_name, ext_vid, ext_pid, ext_bus, exp_kind, exp_gn_bits) in [
        ("c303_ext_usb_8bitdo", "8BitDo Pro 2 Controller", "2dc8", "6003", "0003", "generic", (hid_watch::BTN_STEAM | hid_watch::BTN_X) as u64),
        ("c303_ext_bt_8bitdo", "8BitDo Pro 2 Controller", "2dc8", "6003", "0005", "generic", (hid_watch::BTN_STEAM | hid_watch::BTN_X) as u64),
        ("c303_int_asus_ally", "ASUS ROG Ally X Gamepad", "0b05", "1b4c", "0003", "handheld_pc", hid_watch::BTN_CC as u64),
    ] {
        let (sys, dev) = setup_handheld_root(tmp, ext_tag, "ASUSTeK COMPUTER INC.", "ROG Xbox Ally X RC73XA_RC73XA", "RC73XA");
        let fifo = add_evdev_fifo(&sys, &dev, "event3", ext_name, ext_vid, ext_pid, ext_bus, "7fdb000000000000 0 0 0 0");
        let mut rw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo).unwrap();



        let mut pkt_gn = Vec::new();
        pkt_gn.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 1));
        pkt_gn.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 1));
        pkt_gn.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
        let mut pkt_rel = Vec::new();
        pkt_rel.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 0));
        pkt_rel.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 0));
        pkt_rel.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));

        let hw_svc = hid_watch::HidWatchService::new(sys.clone(), dev.clone());
        let hw_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let hw_cl = hw_frames.clone();
        hw_svc.set_enabled(true, Some(false), Arc::new(move |v| hw_cl.lock().unwrap().push(v)));
        rw.write_all(&pkt_gn).unwrap();
        let f_hw = wait_for_frame(&hw_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
        if f_hw.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64()) != Some(exp_gn_bits) {
            errs.push(format!("C3-03 {ext_tag} HidWatchService Guide+North emitted {:?}, expected {exp_gn_bits:#x}", f_hw));
        }
        hw_frames.lock().unwrap().clear();
        rw.write_all(&pkt_rel).unwrap();
        if wait_for_frame(&hw_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)).is_none() {
            errs.push(format!("C3-03 {ext_tag} HidWatchService failed to emit mandatory buttons=0 release frame"));
        }
        hw_svc.close();

        let gp_svc = gamepad_tester::GamepadTesterService::new(sys.clone(), dev.clone());
        let gp_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let gp_cl = gp_frames.clone();
        gp_svc.set_active(true, Some("evdev:event3"), Arc::new(move |v| gp_cl.lock().unwrap().push(v)));
        let _ = wait_for_frame(&gp_frames, 160, |_| true);
        gp_frames.lock().unwrap().clear();
        rw.write_all(&pkt_gn).unwrap();
        let f_gp = wait_for_frame(&gp_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
        if f_gp.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64()) != Some(exp_gn_bits) {
            errs.push(format!("C3-03 {ext_tag} GamepadTesterService Guide+North emitted {:?}, expected {exp_gn_bits:#x}", f_gp));
        }
        gp_frames.lock().unwrap().clear();
        rw.write_all(&pkt_rel).unwrap();
        if wait_for_frame(&gp_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)).is_none() {
            errs.push(format!("C3-03 {ext_tag} GamepadTesterService failed to emit mandatory buttons=0 release frame"));
        }
        gp_svc.close();
        let hw_kind = hid_watch::detect_evdev_controller_kind(&sys, &fifo);
        let gp_devs = gamepad_tester::discover_gamepads(&sys, &dev);
        if hw_kind != exp_kind || gp_devs.len() != 1 || gp_devs[0].kind != exp_kind {
            errs.push(format!(
                "C3-03 {ext_tag} classification mismatch: hid_watch={hw_kind}, gamepad_tester={:?}, expected={exp_kind}",
                gp_devs.first().map(|d| d.kind.as_str())
            ));
        }
    }

    // 5. C3-04: Exhaustive 22-button Deck raw HID report press + mandatory release witness across BOTH HidWatchService & GamepadTesterService
    {
        let raw_hid_matrix: [(&str, u32, u32, u32); 22] = [
            ("R1", 0x0000_0004, 0, hid_watch::BTN_R1),
            ("L1", 0x0000_0008, 0, hid_watch::BTN_L1),
            ("Y", 0x0000_0010, 0, hid_watch::BTN_Y),
            ("B", 0x0000_0020, 0, hid_watch::BTN_B),
            ("X", 0x0000_0040, 0, hid_watch::BTN_X),
            ("A", 0x0000_0080, 0, hid_watch::BTN_A),
            ("DU", 0x0000_0100, 0, hid_watch::BTN_DU),
            ("DR", 0x0000_0200, 0, hid_watch::BTN_DR),
            ("DL", 0x0000_0400, 0, hid_watch::BTN_DL),
            ("DD", 0x0000_0800, 0, hid_watch::BTN_DD),
            ("VIEW", 0x0000_1000, 0, hid_watch::BTN_VIEW),
            ("STEAM", 0x0000_2000, 0, hid_watch::BTN_STEAM),
            ("MENU", 0x0000_4000, 0, hid_watch::BTN_MENU),
            ("L5", 0x0000_8000, 0, hid_watch::BTN_L5),
            ("R5", 0x0001_0000, 0, hid_watch::BTN_R5),
            ("L3", 0x0040_0000, 0, hid_watch::BTN_L3),
            ("R3", 0x0400_0000, 0, hid_watch::BTN_R3),
            ("L4", 0, 0x0000_0200, hid_watch::BTN_L4),
            ("R4", 0, 0x0000_0400, hid_watch::BTN_R4),
            ("LS_CAP", 0, 0x0000_4000, hid_watch::BTN_LS_CAP),
            ("RS_CAP", 0, 0x0000_8000, hid_watch::BTN_RS_CAP),
            ("QAM", 0, 0x0004_0000, hid_watch::BTN_QAM),
        ];

        // Parallel 4-shard live FIFO stream verification of all 22 single-bit raw HID reports (press + mandatory release!)
        let shard_errs: Mutex<Vec<String>> = Mutex::new(Vec::new());
        thread::scope(|sc| {
            for (shard_idx, chunk) in raw_hid_matrix.chunks(6).enumerate() {
                let se = &shard_errs;
                sc.spawn(move || {
                    let (sys_h, dev_h) = setup_handheld_root(tmp, &format!("deck22_hw_{shard_idx}"), "Valve", "Jupiter", "Jupiter");
                    let fifo_h = add_deck_hidraw_fifo(&sys_h, &dev_h, "hidraw0", "0003:000028DE:00001205");
                    let mut rw_h = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo_h).unwrap();
                    let hw_svc = hid_watch::HidWatchService::new(sys_h, dev_h);
                    let hw_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
                    let hw_cl = hw_frames.clone();
                    hw_svc.set_enabled(true, Some(false), Arc::new(move |v| hw_cl.lock().unwrap().push(v)));

                    let (sys_g, dev_g) = setup_handheld_root(tmp, &format!("deck22_gp_{shard_idx}"), "Valve", "Jupiter", "Jupiter");
                    let fifo_g = add_deck_hidraw_fifo(&sys_g, &dev_g, "hidraw0", "0003:000028DE:00001205");
                    let mut rw_g = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo_g).unwrap();
                    let gp_svc = gamepad_tester::GamepadTesterService::new(sys_g, dev_g);
                    let gp_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
                    let gp_cl = gp_frames.clone();
                    gp_svc.set_active(true, Some("deck:hidraw0"), Arc::new(move |v| gp_cl.lock().unwrap().push(v)));

                    for &(bname, lo, hi, exp_bit) in chunk {
                        hw_frames.lock().unwrap().clear();
                        rw_h.write_all(&make_deck_raw_pkt(lo, hi)).unwrap();
                        let fh_p = wait_for_frame(&hw_frames, 180, |v| v.get("buttons").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
                        if fh_p.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64()) != Some(exp_bit as u64) {
                            se.lock().unwrap().push(format!("C3-04 HidWatchService hidraw {bname} (lo={lo:#x}, hi={hi:#x}) emitted {:?}, expected {exp_bit:#x}", fh_p));
                        }
                        hw_frames.lock().unwrap().clear();
                        rw_h.write_all(&make_deck_raw_pkt(0, 0)).unwrap();
                        if wait_for_frame(&hw_frames, 180, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)).is_none() {
                            se.lock().unwrap().push(format!("C3-04 HidWatchService hidraw {bname} failed to emit mandatory buttons=0 release frame"));
                        }

                        gp_frames.lock().unwrap().clear();
                        rw_g.write_all(&make_deck_raw_pkt(lo, hi)).unwrap();
                        let fg_p = wait_for_frame(&gp_frames, 180, |v| v.get("buttons").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
                        if fg_p.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64()) != Some(exp_bit as u64) {
                            se.lock().unwrap().push(format!("C3-04 GamepadTesterService hidraw {bname} (lo={lo:#x}, hi={hi:#x}) emitted {:?}, expected {exp_bit:#x}", fg_p));
                        }
                        gp_frames.lock().unwrap().clear();
                        rw_g.write_all(&make_deck_raw_pkt(0, 0)).unwrap();
                        if wait_for_frame(&gp_frames, 180, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)).is_none() {
                            se.lock().unwrap().push(format!("C3-04 GamepadTesterService hidraw {bname} failed to emit mandatory buttons=0 release frame"));
                        }
                    }

                    hw_svc.close();
                    gp_svc.close();
                });
            }
        });
        errs.extend(shard_errs.into_inner().unwrap());
    }

    // 6. C2-03, C2-04, C3-01, C3-02, C3-04: Live HidWatchService & GamepadTesterService streams across BOTH hidraw AND evdev paths
    for (tag, hid_node, ev_node, vendor, prod, board, _model_slug, expect_cc) in [
        ("xbox_x", "hidraw7", "event13", "ASUSTeK COMPUTER INC.", "ROG Xbox Ally X RC73XA_RC73XA", "RC73XA", "rog_xbox_ally_x", true),
        ("xbox_y", "hidraw8", "event14", "ASUSTeK COMPUTER INC.", "ROG Xbox Ally RC73YA_RC73YA", "RC73YA", "rog_xbox_ally", true),
        ("claw_ctl", "hidraw9", "event16", "Micro-Star International Co., Ltd.", "Claw A1M", "MS-1T41", "msi_claw_a1m", false),
    ] {
        let exp_chord_bit = (if expect_cc { hid_watch::BTN_CC } else { hid_watch::BTN_STEAM | hid_watch::BTN_X }) as u64;
        let deck_dev_id = format!("deck:{hid_node}");
        let ev_dev_id = format!("evdev:{ev_node}");

        // 6A. Live HIDRAW path (with mandatory non-optional press AND release frames!)
        {
            let (sys, dev) = setup_handheld_root(tmp, &format!("{tag}_hidraw_hw"), vendor, prod, board);
            let fifo_hw = add_deck_hidraw_fifo(&sys, &dev, hid_node, "0003:000028DE:000012FD");
            let mut rw_hw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo_hw).unwrap();
            let hw_svc = hid_watch::HidWatchService::new(sys, dev);
            let hw_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let hw_f_cl = hw_frames.clone();
            hw_svc.set_enabled(true, Some(false), Arc::new(move |v| hw_f_cl.lock().unwrap().push(v)));

            rw_hw.write_all(&make_deck_raw_pkt(0x0000_0040, 0)).unwrap();
            let f_x = wait_for_frame(&hw_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
            if f_x.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64()) != Some(hid_watch::BTN_X as u64) {
                errs.push(format!("Live HidWatchService hidraw {tag} single X report emitted {:?}, expected BTN_X", f_x));
            }
            hw_frames.lock().unwrap().clear();
            rw_hw.write_all(&make_deck_raw_pkt(0, 0)).unwrap();
            if wait_for_frame(&hw_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)).is_none() {
                errs.push(format!("Live HidWatchService hidraw {tag} single X failed to emit mandatory buttons=0 release frame"));
            }
            hw_frames.lock().unwrap().clear();
            rw_hw.write_all(&make_deck_raw_pkt(0x0000_2040, 0)).unwrap();
            let f_cc = wait_for_frame(&hw_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
            if f_cc.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64()) != Some(exp_chord_bit) {
                errs.push(format!("Live HidWatchService hidraw {tag} Guide+X emitted {:?}, expected {exp_chord_bit:#x}", f_cc));
            }
            hw_frames.lock().unwrap().clear();
            rw_hw.write_all(&make_deck_raw_pkt(0, 0)).unwrap();
            if wait_for_frame(&hw_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)).is_none() {
                errs.push(format!("Live HidWatchService hidraw {tag} Guide+X failed to emit mandatory buttons=0 release frame"));
            }
            hw_svc.close();

            let (sys_g, dev_g) = setup_handheld_root(tmp, &format!("{tag}_hidraw_gp"), vendor, prod, board);
            let fifo_gp = add_deck_hidraw_fifo(&sys_g, &dev_g, hid_node, "0003:000028DE:000012FD");
            let mut rw_gp = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo_gp).unwrap();
            let gp_svc = gamepad_tester::GamepadTesterService::new(sys_g, dev_g);
            let listed = gp_svc.list_devices();
            if tag == "xbox_x" || tag == "xbox_y" {
                if let Some(arr) = listed.get("devices").and_then(|v| v.as_array()) {
                    if let Some(d0) = arr.first() {
                        e2e.insert(format!("{tag}_hidraw_device"), d0.clone());
                    }
                }
            }
            let gp_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let gp_f_cl = gp_frames.clone();
            gp_svc.set_active(true, Some(&deck_dev_id), Arc::new(move |v| gp_f_cl.lock().unwrap().push(v)));

            rw_gp.write_all(&make_deck_raw_pkt(0x0000_0040, 0)).unwrap();
            let gf_x = wait_for_frame(&gp_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
            if gf_x.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64()) != Some(hid_watch::BTN_X as u64) {
                errs.push(format!("Live GamepadTesterService hidraw {tag} single X report emitted {:?}, expected BTN_X", gf_x));
            }
            gp_frames.lock().unwrap().clear();
            rw_gp.write_all(&make_deck_raw_pkt(0, 0)).unwrap();
            if wait_for_frame(&gp_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)).is_none() {
                errs.push(format!("Live GamepadTesterService hidraw {tag} single X failed to emit mandatory buttons=0 release frame"));
            }
            gp_frames.lock().unwrap().clear();
            rw_gp.write_all(&make_deck_raw_pkt(0x0000_2040, 0)).unwrap();
            let gf_cc = wait_for_frame(&gp_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
            if gf_cc.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64()) != Some(exp_chord_bit) {
                errs.push(format!("Live GamepadTesterService hidraw {tag} Guide+X emitted {:?}, expected {exp_chord_bit:#x}", gf_cc));
            }
            gp_frames.lock().unwrap().clear();
            rw_gp.write_all(&make_deck_raw_pkt(0, 0)).unwrap();
            let gf_rel = wait_for_frame(&gp_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0));
            if gf_rel.is_none() {
                errs.push(format!("Live GamepadTesterService hidraw {tag} Guide+X failed to emit mandatory buttons=0 release frame"));
            }
            if tag == "xbox_x" || tag == "xbox_y" {
                if let Some(f) = gf_cc {
                    e2e.insert(format!("{tag}_hidraw_cc_press"), f);
                }
                if let Some(f_rel) = gf_rel {
                    e2e.insert(format!("{tag}_hidraw_cc_release"), f_rel);
                }
            }
            gp_svc.close();
        }

        // 6B. Live EVDEV fallback path (`0b05:1b4c` with `"7fdb000000000000 0 0 0 0"` -> rear_button_count=0, qam_button=false; NO fake 0x2c4 injection!)
        {
            let (sys, dev) = setup_handheld_root(tmp, &format!("{tag}_evdev_hw"), vendor, prod, board);
            let fifo_hw = add_evdev_fifo(&sys, &dev, ev_node, "ASUS ROG Ally Gamepad", "0b05", "1b4c", "0003", "7fdb000000000000 0 0 0 0");
            let mut rw_hw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo_hw).unwrap();
            let hw_svc = hid_watch::HidWatchService::new(sys, dev);
            let hw_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let hw_f_cl = hw_frames.clone();
            hw_svc.set_enabled(true, Some(false), Arc::new(move |v| hw_f_cl.lock().unwrap().push(v)));

            let mut pkt = Vec::new();
            pkt.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 1));
            pkt.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 1));
            pkt.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
            rw_hw.write_all(&pkt).unwrap();
            let f_cc = wait_for_frame(&hw_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
            if f_cc.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64()) != Some(exp_chord_bit) {
                errs.push(format!("Live HidWatchService evdev {tag} Guide+North emitted {:?}, expected {exp_chord_bit:#x}", f_cc));
            }
            hw_frames.lock().unwrap().clear();
            let mut rel_hw = Vec::new();
            rel_hw.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 0));
            rel_hw.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 0));
            rel_hw.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
            rw_hw.write_all(&rel_hw).unwrap();
            if wait_for_frame(&hw_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)).is_none() {
                errs.push(format!("Live HidWatchService evdev {tag} failed to emit mandatory buttons=0 release frame"));
            }
            hw_svc.close();

            let (sys_g, dev_g) = setup_handheld_root(tmp, &format!("{tag}_evdev_gp"), vendor, prod, board);
            let fifo_gp = add_evdev_fifo(&sys_g, &dev_g, ev_node, "ASUS ROG Ally Gamepad", "0b05", "1b4c", "0003", "7fdb000000000000 0 0 0 0");
            let mut rw_gp = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo_gp).unwrap();
            let gp_svc = gamepad_tester::GamepadTesterService::new(sys_g, dev_g);
            let listed = gp_svc.list_devices();
            if let Some(arr) = listed.get("devices").and_then(|v| v.as_array()) {
                if let Some(d0) = arr.first() {
                    let rear = d0.get("capabilities").and_then(|c| c.get("rear_button_count")).and_then(|x| x.as_u64());
                    let qam = d0.get("capabilities").and_then(|c| c.get("qam_button")).and_then(|x| x.as_bool());
                    if rear != Some(0) || qam != Some(false) {
                        errs.push(format!("Evdev fallback {tag} capability mismatch (expected rear=0, qam=false without 0x2c4): rear={rear:?}, qam={qam:?}"));
                    }
                    if tag == "xbox_x" || tag == "xbox_y" {
                        e2e.insert(format!("{tag}_evdev_device"), d0.clone());
                    }
                }
            }
            let gp_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let gp_f_cl = gp_frames.clone();
            gp_svc.set_active(true, Some(&ev_dev_id), Arc::new(move |v| gp_f_cl.lock().unwrap().push(v)));
            let _ = wait_for_frame(&gp_frames, 160, |_| true);
            gp_frames.lock().unwrap().clear();

            // C3-02A: All 4 EV_ABS hat directions (ABS_HAT0Y=-1/+1, ABS_HAT0X=-1/+1) fast press + release across BOTH 2-packet window AND single-packet (intra-SYN) MUST latch!
            if tag == "xbox_x" {
                for (dname, axis_code, axis_val, exp_dbit) in [
                    ("DU", 0x11u16, -1i32, hid_watch::BTN_DU as u64),
                    ("DD", 0x11u16, 1i32, hid_watch::BTN_DD as u64),
                    ("DL", 0x10u16, -1i32, hid_watch::BTN_DL as u64),
                    ("DR", 0x10u16, 1i32, hid_watch::BTN_DR as u64),
                ] {
                    // 2-packet same-window fast tap: ABS_HAT=val -> SYN -> ABS_HAT=0 -> SYN
                    gp_frames.lock().unwrap().clear();
                    let mut hat_seq = Vec::new();
                    hat_seq.extend_from_slice(&make_evdev_pkt(0x03, axis_code, axis_val));
                    hat_seq.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
                    hat_seq.extend_from_slice(&make_evdev_pkt(0x03, axis_code, 0));
                    hat_seq.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
                    rw_gp.write_all(&hat_seq).unwrap();
                    let f_hat = wait_for_frame(&gp_frames, 160, |v| v.get("buttons_latch").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
                    let got_hat_btn = f_hat.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64());
                    let got_hat_lat = f_hat.as_ref().and_then(|v| v.get("buttons_latch")).and_then(|x| x.as_u64());
                    if got_hat_btn != Some(0) || got_hat_lat != Some(exp_dbit) {
                        errs.push(format!(
                            "C3-02A 2-packet EV_ABS hat fast tap {dname} lost or corrupted: buttons={got_hat_btn:?}, latch={got_hat_lat:?}, expected (0, {exp_dbit:#x})"
                        ));
                    }

                    // 1-packet intra-SYN fast tap: ABS_HAT=val -> ABS_HAT=0 -> SYN
                    gp_frames.lock().unwrap().clear();
                    let mut hat_1pkt = Vec::new();
                    hat_1pkt.extend_from_slice(&make_evdev_pkt(0x03, axis_code, axis_val));
                    hat_1pkt.extend_from_slice(&make_evdev_pkt(0x03, axis_code, 0));
                    hat_1pkt.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
                    rw_gp.write_all(&hat_1pkt).unwrap();
                    let f_hat1 = wait_for_frame(&gp_frames, 160, |v| v.get("buttons_latch").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
                    let got_hat1_btn = f_hat1.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64());
                    let got_hat1_lat = f_hat1.as_ref().and_then(|v| v.get("buttons_latch")).and_then(|x| x.as_u64());
                    if got_hat1_btn != Some(0) || got_hat1_lat != Some(exp_dbit) {
                        errs.push(format!(
                            "C3-02A 1-packet EV_ABS hat fast tap {dname} lost or corrupted: buttons={got_hat1_btn:?}, latch={got_hat1_lat:?}, expected (0, {exp_dbit:#x})"
                        ));
                    }
                }
                gp_frames.lock().unwrap().clear();
            }

            // Timing Test A1: 4-packet non-overlapping Guide down -> Guide up -> North down -> North up MUST NOT emit BTN_CC!
            // Timing Test A2 (C3-02B): Intra-SYN event ordering Arrangement A vs Arrangement B MUST BOTH emit buttons=0x4, latch=0x100004 without BTN_CC!
            if expect_cc {
                let mut seq_non_overlap = Vec::new();
                seq_non_overlap.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 1));
                seq_non_overlap.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
                seq_non_overlap.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 0));
                seq_non_overlap.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
                seq_non_overlap.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 1));
                seq_non_overlap.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
                seq_non_overlap.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 0));
                seq_non_overlap.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
                rw_gp.write_all(&seq_non_overlap).unwrap();
                let f_no = wait_for_frame(&gp_frames, 160, |v| v.get("buttons_latch").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
                let latch_no = f_no.as_ref().and_then(|v| v.get("buttons_latch")).and_then(|x| x.as_u64()).unwrap_or(0);
                let exp_no = (hid_watch::BTN_STEAM | hid_watch::BTN_X) as u64;
                if (latch_no & (hid_watch::BTN_CC as u64)) != 0 || latch_no != exp_no {
                    errs.push(format!(
                        "C2-04B chord timing bug on {tag}: non-overlapping Guide->up->North->up latched {latch_no:#x}, expected {exp_no:#x} without BTN_CC"
                    ));
                }
                gp_frames.lock().unwrap().clear();

                for (arr_label, x_before_guide_up) in [("ArrangementA(X_down->Guide_up)", true), ("ArrangementB(Guide_up->X_down)", false)] {
                    let mut p_intra = Vec::new();
                    p_intra.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 1));
                    p_intra.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
                    if x_before_guide_up {
                        p_intra.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 1));
                        p_intra.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 0));
                    } else {
                        p_intra.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 0));
                        p_intra.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 1));
                    }
                    p_intra.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
                    rw_gp.write_all(&p_intra).unwrap();
                    let f_ord = wait_for_frame(&gp_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(hid_watch::BTN_X as u64));
                    let ord_btn = f_ord.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64());
                    let ord_lat = f_ord.as_ref().and_then(|v| v.get("buttons_latch")).and_then(|x| x.as_u64()).unwrap_or(0);
                    if ord_btn != Some(hid_watch::BTN_X as u64) || ord_lat != exp_no || (ord_lat & (hid_watch::BTN_CC as u64)) != 0 {
                        errs.push(format!(
                            "C3-02B intra-SYN chord ordering bug on {tag} {arr_label}: got buttons={ord_btn:?}, latch={ord_lat:#x}, expected (0x4, {exp_no:#x}) without BTN_CC"
                        ));
                    }
                    gp_frames.lock().unwrap().clear();
                    let mut p_clear = Vec::new();
                    p_clear.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 0));
                    p_clear.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
                    rw_gp.write_all(&p_clear).unwrap();
                    if wait_for_frame(&gp_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)).is_none() {
                        errs.push(format!("C3-02B {tag} {arr_label} failed to emit mandatory buttons=0 release frame"));
                    }
                    gp_frames.lock().unwrap().clear();
                }
            }

            // Timing Test B: True simultaneous Guide + North chord -> MUST emit BTN_CC (iff expect_cc) + mandatory buttons=0 release!
            let mut pkt_g = Vec::new();
            pkt_g.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 1));
            pkt_g.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 1));
            pkt_g.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
            rw_gp.write_all(&pkt_g).unwrap();
            let gf_cc = wait_for_frame(&gp_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()).unwrap_or(0) != 0);
            let got_btn = gf_cc.as_ref().and_then(|v| v.get("buttons")).and_then(|x| x.as_u64());
            let got_lat = gf_cc.as_ref().and_then(|v| v.get("buttons_latch")).and_then(|x| x.as_u64()).unwrap_or(0);
            if got_btn != Some(exp_chord_bit) || (expect_cc && (got_lat & (hid_watch::BTN_CC as u64)) == 0) {
                errs.push(format!(
                    "Live GamepadTesterService evdev {tag} Guide+North emitted buttons={got_btn:?}, latch={got_lat:#x}, expected {exp_chord_bit:#x}"
                ));
            }
            gp_frames.lock().unwrap().clear();
            let mut rel_g = Vec::new();
            rel_g.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 0));
            rel_g.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 0));
            rel_g.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
            rw_gp.write_all(&rel_g).unwrap();
            let gf_rel = wait_for_frame(&gp_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0));
            if gf_rel.is_none() {
                errs.push(format!("Live GamepadTesterService evdev {tag} Guide+North failed to emit mandatory buttons=0 release frame"));
            }
            if tag == "xbox_x" || tag == "xbox_y" {
                if let Some(f) = gf_cc {
                    e2e.insert(format!("{tag}_evdev_cc_press"), f);
                }
                if let Some(f_rel) = gf_rel {
                    e2e.insert(format!("{tag}_evdev_cc_release"), f_rel);
                }
            }
            gp_svc.close();
        }
    }

    // 7. Legitimate evdev 0x2c4 QAM-capable handheld witness (`evdev:event15` explicitly advertising 0x2c4 in capabilities/key!)
    {
        let (sys_q, dev_q) = setup_handheld_root(tmp, "xbox_x_evdev_qam2c4", "ASUSTeK COMPUTER INC.", "ROG Xbox Ally X RC73XA_RC73XA", "RC73XA");
        let qam_keys = cap_words_for_bits(&[0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x138, 0x139, 0x13a, 0x13b, 0x13c, 0x13d, 0x13e, 0x2c4]);
        let fifo_q = add_evdev_fifo(&sys_q, &dev_q, "event15", "ASUS ROG Ally X Gamepad", "0b05", "1b4c", "0003", &qam_keys);
        let mut rw_q = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo_q).unwrap();
        let gp_q = gamepad_tester::GamepadTesterService::new(sys_q, dev_q);
        if let Some(arr) = gp_q.list_devices().get("devices").and_then(|v| v.as_array()) {
            if let Some(d0) = arr.first() {
                if d0.get("capabilities").and_then(|c| c.get("qam_button")).and_then(|x| x.as_bool()) != Some(true) {
                    errs.push("Evdev device advertising 0x2c4 failed to set capabilities.qam_button=true".into());
                }
                e2e.insert("xbox_x_evdev_qam_device".into(), d0.clone());
            }
        }
        let q_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let q_cl = q_frames.clone();
        gp_q.set_active(true, Some("evdev:event15"), Arc::new(move |v| q_cl.lock().unwrap().push(v)));
        let _ = wait_for_frame(&q_frames, 160, |_| true);
        q_frames.lock().unwrap().clear();

        let mut p_cc = Vec::new();
        p_cc.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 1));
        p_cc.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 1));
        p_cc.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
        rw_q.write_all(&p_cc).unwrap();
        if let Some(f) = wait_for_frame(&q_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(hid_watch::BTN_CC as u64)) {
            e2e.insert("xbox_x_evdev_qam_cc_press".into(), f);
        } else {
            errs.push("evdev:event15 failed to emit CC press frame".into());
        }
        q_frames.lock().unwrap().clear();
        let mut r_cc = Vec::new();
        r_cc.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 0));
        r_cc.extend_from_slice(&make_evdev_pkt(0x01, 0x133, 0));
        r_cc.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
        rw_q.write_all(&r_cc).unwrap();
        if let Some(f) = wait_for_frame(&q_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)) {
            e2e.insert("xbox_x_evdev_qam_cc_release".into(), f);
        } else {
            errs.push("evdev:event15 failed to emit mandatory CC release frame".into());
        }
        q_frames.lock().unwrap().clear();

        let mut p_qam = Vec::new();
        p_qam.extend_from_slice(&make_evdev_pkt(0x01, 0x2c4, 1));
        p_qam.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
        rw_q.write_all(&p_qam).unwrap();
        if let Some(f) = wait_for_frame(&q_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(hid_watch::BTN_QAM as u64)) {
            e2e.insert("xbox_x_evdev_qam_press".into(), f);
        } else {
            errs.push("evdev:event15 advertising 0x2c4 failed to emit BTN_QAM press frame".into());
        }
        q_frames.lock().unwrap().clear();
        let mut r_qam = Vec::new();
        r_qam.extend_from_slice(&make_evdev_pkt(0x01, 0x2c4, 0));
        r_qam.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
        rw_q.write_all(&r_qam).unwrap();
        if let Some(f) = wait_for_frame(&q_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)) {
            e2e.insert("xbox_x_evdev_qam_release".into(), f);
        } else {
            errs.push("evdev:event15 advertising 0x2c4 failed to emit mandatory BTN_QAM release frame".into());
        }
        gp_q.close();
    }

    {
        let (sys_a, dev_a) = setup_handheld_root(tmp, "ayaneo_gp", "AYANEO", "AYANEO NEXT", "NEXT");
        let _fifo_a = add_deck_hidraw_fifo(&sys_a, &dev_a, "hidraw2", "0003:000028DE:000012F0");
        let gp_a = gamepad_tester::GamepadTesterService::new(sys_a, dev_a);
        if let Some(arr) = gp_a.list_devices().get("devices").and_then(|v| v.as_array()) {
            if let Some(d0) = arr.first() {
                e2e.insert("ayaneo_device".into(), d0.clone());
            }
        }
    }

    // 8. C4-01/C4-02/C4-03 runtime witnesses: no-Guide Xbox Ally fallback, external generic 0x2c4+C/Z, split pre-SYN CC guard, EVIOCGKEY alias recovery, removable USB & dual-device tiebreak
    {
        // 8A. Xbox Ally evdev fallback missing BTN_MODE (0x13c): guide_button=false, cc_button=false
        let (sys_ng, dev_ng) = setup_handheld_root(tmp, "xbox_x_noguide", "ASUSTeK COMPUTER INC.", "ROG Xbox Ally X RC73XA_RC73XA", "RC73XA");
        let ng_keys = cap_words_for_bits(&[0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x138, 0x139, 0x13a, 0x13b, 0x13d, 0x13e]);
        let _fifo_ng = add_evdev_fifo(&sys_ng, &dev_ng, "event22", "ASUS ROG Ally X Gamepad", "0b05", "1b4c", "0003", &ng_keys);
        let gp_ng = gamepad_tester::GamepadTesterService::new(sys_ng, dev_ng);
        if let Some(d0) = gp_ng.list_devices().get("devices").and_then(|v| v.as_array()).and_then(|a| a.first()) {
            let gb = d0.get("capabilities").and_then(|c| c.get("guide_button")).and_then(|x| x.as_bool());
            let cb = d0.get("capabilities").and_then(|c| c.get("cc_button")).and_then(|x| x.as_bool());
            if gb != Some(false) || cb != Some(false) {
                errs.push(format!("C4-01 no-Guide Xbox Ally fallback expected guide_button=false, cc_button=false, got ({gb:?}, {cb:?})"));
            }
            e2e.insert("xbox_x_noguide_device".into(), d0.clone());
        }

        // 8B. External generic controller (removable 8BitDo) with 0x2c4 (QAM) + BTN_C/BTN_Z (SHARE)
        let (sys_eg, dev_eg) = setup_handheld_root(tmp, "ext_generic_2c4_cz", "ASUSTeK COMPUTER INC.", "ROG Xbox Ally X RC73XA_RC73XA", "RC73XA");
        let eg_keys = cap_words_for_bits(&[0x130, 0x131, 0x132, 0x133, 0x134, 0x135, 0x136, 0x137, 0x138, 0x139, 0x13a, 0x13b, 0x13c, 0x13d, 0x13e, 0x2c0, 0x2c4]);
        let fifo_eg = add_evdev_fifo(&sys_eg, &dev_eg, "event25", "8BitDo Custom Pad", "2dc8", "310a", "0003", &eg_keys);
        let mut rw_eg = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo_eg).unwrap();
        let gp_eg = gamepad_tester::GamepadTesterService::new(sys_eg, dev_eg);
        if let Some(d0) = gp_eg.list_devices().get("devices").and_then(|v| v.as_array()).and_then(|a| a.first()) {
            e2e.insert("ext_generic_device".into(), d0.clone());
        }
        let eg_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let eg_cl = eg_frames.clone();
        gp_eg.set_active(true, Some("evdev:event25"), Arc::new(move |v| eg_cl.lock().unwrap().push(v)));
        let _ = wait_for_frame(&eg_frames, 160, |_| true);
        eg_frames.lock().unwrap().clear();
        let mut p_eg_q = Vec::new();
        p_eg_q.extend_from_slice(&make_evdev_pkt(0x01, 0x2c4, 1));
        p_eg_q.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
        rw_eg.write_all(&p_eg_q).unwrap();
        if let Some(f) = wait_for_frame(&eg_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(hid_watch::BTN_QAM as u64)) {
            e2e.insert("ext_generic_qam_press".into(), f);
        } else {
            errs.push("C4-01 external generic 0x2c4 failed to emit BTN_QAM press frame".into());
        }
        eg_frames.lock().unwrap().clear();
        let mut r_eg_q = Vec::new();
        r_eg_q.extend_from_slice(&make_evdev_pkt(0x01, 0x2c4, 0));
        r_eg_q.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
        rw_eg.write_all(&r_eg_q).unwrap();
        if let Some(f) = wait_for_frame(&eg_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)) {
            e2e.insert("ext_generic_qam_release".into(), f);
        } else {
            errs.push("C4-01 external generic 0x2c4 failed to emit BTN_QAM release frame".into());
        }
        eg_frames.lock().unwrap().clear();
        let mut p_eg_s = Vec::new();
        p_eg_s.extend_from_slice(&make_evdev_pkt(0x01, 0x135, 1));
        p_eg_s.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
        rw_eg.write_all(&p_eg_s).unwrap();
        if let Some(f) = wait_for_frame(&eg_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(hid_watch::BTN_SHARE as u64)) {
            e2e.insert("ext_generic_share_press".into(), f);
        } else {
            errs.push("C4-01 external generic BTN_Z (with BTN_C) failed to emit BTN_SHARE press frame".into());
        }
        eg_frames.lock().unwrap().clear();
        let mut r_eg_s = Vec::new();
        r_eg_s.extend_from_slice(&make_evdev_pkt(0x01, 0x135, 0));
        r_eg_s.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
        rw_eg.write_all(&r_eg_s).unwrap();
        if let Some(f) = wait_for_frame(&eg_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(0)) {
            e2e.insert("ext_generic_share_release".into(), f);
        } else {
            errs.push("C4-01 external generic BTN_Z failed to emit BTN_SHARE release frame".into());
        }
        gp_eg.close();

        // 8C. C4-02: Split pre-SYN_REPORT North down must NEVER emit premature BTN_CC + EVIOCGKEY alias preservation
        let (sys_sp, dev_sp) = setup_handheld_root(tmp, "xbox_x_split_syn", "ASUSTeK COMPUTER INC.", "ROG Xbox Ally X RC73XA_RC73XA", "RC73XA");
        let fifo_sp = add_evdev_fifo(&sys_sp, &dev_sp, "event19", "ASUS ROG Ally X Gamepad", "0b05", "1b4c", "0003", "7fdb000000000000 0 0 0 0");
        let mut rw_sp = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo_sp).unwrap();
        let gp_sp = gamepad_tester::GamepadTesterService::new(sys_sp, dev_sp);
        let sp_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let sp_cl = sp_frames.clone();
        gp_sp.set_active(true, Some("evdev:event19"), Arc::new(move |v| sp_cl.lock().unwrap().push(v)));
        let _ = wait_for_frame(&sp_frames, 160, |_| true);
        sp_frames.lock().unwrap().clear();
        let mut sp1 = Vec::new();
        sp1.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 1));
        sp1.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
        rw_sp.write_all(&sp1).unwrap();
        let _ = wait_for_frame(&sp_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(hid_watch::BTN_STEAM as u64));
        sp_frames.lock().unwrap().clear();
        rw_sp.write_all(&make_evdev_pkt(0x01, 0x133, 1)).unwrap();
        thread::sleep(Duration::from_millis(28));
        if sp_frames.lock().unwrap().iter().any(|v| {
            let b = v.get("buttons").and_then(|x| x.as_u64()).unwrap_or(0);
            let l = v.get("buttons_latch").and_then(|x| x.as_u64()).unwrap_or(0);
            (b & (hid_watch::BTN_CC as u64)) != 0 || (l & (hid_watch::BTN_CC as u64)) != 0
        }) {
            errs.push("C4-02A uncommitted pre-SYN_REPORT North down prematurely emitted BTN_CC!".into());
        }
        let mut sp2 = Vec::new();
        sp2.extend_from_slice(&make_evdev_pkt(0x01, 0x13c, 0));
        sp2.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
        rw_sp.write_all(&sp2).unwrap();
        let f_sp2 = wait_for_frame(&sp_frames, 160, |v| v.get("buttons").and_then(|x| x.as_u64()) == Some(hid_watch::BTN_X as u64));
        if f_sp2.as_ref().and_then(|v| v.get("buttons_latch")).and_then(|x| x.as_u64()).map(|l| (l & (hid_watch::BTN_CC as u64)) != 0).unwrap_or(true) {
            errs.push("C4-02A split report latched false BTN_CC after Guide up -> SYN!".into());
        }
        gp_sp.close();

        let cal_alias = gamepad_tester::EvdevAxisCalibration::default();
        for (acode, aexp) in [(0xa7u16, hid_watch::BTN_SHARE), (0x2c0u16, hid_watch::BTN_L4), (0x2c1u16, hid_watch::BTN_R4)] {
            let mut bm = [0u8; 96];
            bm[(acode as usize) / 8] |= 1u8 << ((acode as usize) % 8);
            let mut af = gamepad_tester::GamepadFrame::default();
            gamepad_tester::sync_evdev_key_bitmap(&bm, &mut af, &cal_alias, "handheld_pc", 0);
            if af.buttons != aexp {
                errs.push(format!("C4-02B EVIOCGKEY alias clobbered code {acode:#x}: got {:#x}, expected {aexp:#x}", af.buttons));
            }
        }

        // 8D. C4-03: Removable ASUS USB excluded + dual-device fixed vs removable selection parity under opposite phys order
        let (sys_rm, dev_rm) = setup_handheld_root(tmp, "xbox_x_rem_tie", "ASUSTeK COMPUTER INC.", "ROG Xbox Ally X RC73XA_RC73XA", "RC73XA");
        let _f3 = add_evdev_fifo(&sys_rm, &dev_rm, "event3", "ASUS ROG Ally Gamepad", "0b05", "1b4c", "0003", "7fdb000000000000 0 0 0 0");
        write_file(sys_rm.join("class/input/event3/device/phys"), "usb-0000:c4:00.3-9/input0
");
        write_file(sys_rm.join("class/input/event3/device/removable"), "fixed
");
        let _f6 = add_evdev_fifo(&sys_rm, &dev_rm, "event6", "ASUS ROG Raikiri Pro", "0b05", "1b4c", "0003", "7fdb000000000000 0 0 0 0");
        write_file(sys_rm.join("class/input/event6/device/phys"), "usb-0000:c4:00.3-1/input0
");
        write_file(sys_rm.join("class/input/event6/device/removable"), "removable
");
        let hw_found_rm = hid_watch::find_evdev_gamepad(&sys_rm, &dev_rm);
        let hw_k3 = hid_watch::detect_evdev_controller_kind(&sys_rm, &dev_rm.join("input/event3"));
        let hw_k6 = hid_watch::detect_evdev_controller_kind(&sys_rm, &dev_rm.join("input/event6"));
        let gp_rm = gamepad_tester::discover_gamepads(&sys_rm, &dev_rm);
        if hw_found_rm.as_ref().and_then(|p| p.file_name()).and_then(|n| n.to_str()) != Some("event3")
            || hw_k3 != "handheld_pc"
            || hw_k6 != "generic"
            || gp_rm.len() != 2
            || gp_rm[0].id != "evdev:event3"
            || gp_rm[0].kind != "handheld_pc"
            || gp_rm[1].id != "evdev:event6"
            || gp_rm[1].kind != "generic"
        {
            errs.push(format!("C4-03 removable/fixed dual-service selection diverged: hw_found={hw_found_rm:?}, hw_k3={hw_k3}, hw_k6={hw_k6}, gp_ids={:?}", gp_rm.iter().map(|d| (&d.id, &d.kind)).collect::<Vec<_>>()));
        }
    }

    for e in errs {
        println!("ERR:{e}");
    }
    println!("E2E_JSON:{}", Value::Object(e2e).to_json_string());
}
"""
        probe_rs = (
            probe_rs
            .replace("__REG_PROD__", reg_prod)
            .replace("__HW_PROD__", hw_prod)
            .replace("__GP_PROD__", gp_prod)
            .replace("__DEVICE_CHECKS__", "\n".join(device_checks_rs))
        )
        with tempfile.TemporaryDirectory(prefix="pt_p13_rs_") as td:
            td_path = Path(td)
            rs_file = td_path / "p13_probe.rs"
            bin_file = td_path / "p13_probe"
            work_dir = td_path / "work"
            work_dir.mkdir()
            rs_file.write_text(probe_rs, encoding="utf-8")
            comp = subprocess.run(
                [rustc, "--edition=2024", str(rs_file), "-o", str(bin_file)],
                capture_output=True,
                text=True,
                check=False,
            )
            if comp.returncode != 0:
                failures.append(f"P13 Rust full-module probe failed to compile: {comp.stderr.strip()[-900:]}")
            else:
                run = subprocess.run([str(bin_file), str(work_dir)], capture_output=True, text=True, check=False)
                if run.returncode != 0:
                    failures.append(f"P13 Rust full-module probe crashed: {run.stderr.strip()[:320]}")
                for line in run.stdout.splitlines():
                    if line.startswith("ERR:"):
                        failures.append(line[4:])
                    elif line.startswith("E2E_JSON:"):
                        e2e_payload = json.loads(line[9:])
    except Exception as exc:
        failures.append(f"P13 Rust probe error: {exc}")

    with _P13_CACHE_LOCK:
        _P13_RUST_CACHE[key] = (failures, e2e_payload)
    return list(failures), copy.deepcopy(e2e_payload)


def run_p13_svg_bijection_probe(
    repo_root: Path,
    gt_src: str,
    truth_devices: list[dict[str, Any]],
    rust_btn_bits: dict[str, int],
    rust_e2e: dict[str, Any],
) -> list[str]:
    key = hashlib.sha256(
        (
            gt_src
            + "\0"
            + json.dumps(truth_devices, sort_keys=True)
            + "\0"
            + json.dumps(sorted(rust_btn_bits.items()))
            + "\0"
            + json.dumps(rust_e2e, sort_keys=True)
        ).encode("utf-8")
    ).hexdigest()
    with _P13_CACHE_LOCK:
        if key in _P13_SVG_CACHE:
            return list(_P13_SVG_CACHE[key])

    failures: list[str] = []
    if not rust_btn_bits:
        failures.append("Cannot run SVG bijection probe with empty Rust BTN_* table.")
        with _P13_CACHE_LOCK:
            _P13_SVG_CACHE[key] = failures
        return list(failures)

    base_handheld_btns = [
        "A", "B", "X", "Y",
        "DU", "DD", "DL", "DR",
        "L1", "R1", "L3", "R3",
        "VIEW", "MENU", "STEAM", "QAM",
    ]
    probe_specs: list[dict[str, Any]] = []
    for dev in truth_devices:
        exp_btns = list(base_handheld_btns)
        if dev["is_steam_deck"]:
            exp_btns.extend(["LS_CAP", "RS_CAP"])
        rear_cnt = int(dev["rear_button_count"])
        if rear_cnt >= 2:
            exp_btns.extend(["L4", "R4"])
        if rear_cnt == 4:
            exp_btns.extend(["L5", "R5"])
        if dev.get("requires_aux_cc"):
            exp_btns.append("CC")
        missing_const = [b for b in exp_btns if b not in rust_btn_bits]
        if missing_const:
            failures.append(f"Ground-truth device {dev['rust_device_id']} references unknown Rust BTN_* {missing_const}.")
            continue
        probe_specs.append(
            {
                "label": f"{dev['rust_device_id']}({dev['variant']})",
                "kind": "steam_deck" if dev["is_steam_deck"] else "handheld_pc",
                "handheld_model": None if dev["is_steam_deck"] else dev["variant"],
                "name": dev["canonical_model"],
                "rear_button_count": rear_cnt,
                "dual_trackpads": bool(dev["dual_trackpads"]),
                "single_touchpad": bool(dev["single_touchpad"]),
                "qam_button": True,
                "expected_btn_bits": {b: rust_btn_bits[b] for b in exp_btns},
                "expected_silkscreens": list(dev.get("static_silkscreens") or []),
            }
        )

    base_no_qam_btns = [b for b in base_handheld_btns if b != "QAM"]
    if all(b in rust_btn_bits for b in base_handheld_btns + ["CC", "SHARE"]):
        for fb_label, fb_model, fb_name in (
            ("RogXboxAllyX_EvdevFallback(rog_xbox_ally_x:rear0:qam0)", "rog_xbox_ally_x", "ASUS ROG Ally X Gamepad"),
            ("RogXboxAlly_EvdevFallback(rog_xbox_ally:rear0:qam0)", "rog_xbox_ally", "ASUS ROG Ally Gamepad"),
        ):
            probe_specs.append(
                {
                    "label": fb_label,
                    "kind": "handheld_pc",
                    "handheld_model": fb_model,
                    "name": fb_name,
                    "rear_button_count": 0,
                    "dual_trackpads": False,
                    "single_touchpad": False,
                    "qam_button": False,
                    "share_button": False,
                    "expected_btn_bits": {b: rust_btn_bits[b] for b in (base_no_qam_btns + ["CC"])},
                    "expected_silkscreens": [],
                }
            )
        probe_specs.append(
            {
                "label": "RogXboxAllyX_EvdevWithQam(rog_xbox_ally_x:rear0:qam1)",
                "kind": "handheld_pc",
                "handheld_model": "rog_xbox_ally_x",
                "name": "ASUS ROG Ally X Gamepad",
                "rear_button_count": 0,
                "dual_trackpads": False,
                "single_touchpad": False,
                "qam_button": True,
                "share_button": False,
                "expected_btn_bits": {b: rust_btn_bits[b] for b in (base_handheld_btns + ["CC"])},
                "expected_silkscreens": [],
            }
        )
        probe_specs.append(
            {
                "label": "RogXboxAllyX_EvdevWithShare(rog_xbox_ally_x:rear0:share1)",
                "kind": "handheld_pc",
                "handheld_model": "rog_xbox_ally_x",
                "name": "ASUS ROG Ally X Gamepad",
                "rear_button_count": 0,
                "dual_trackpads": False,
                "single_touchpad": False,
                "qam_button": False,
                "share_button": True,
                "expected_btn_bits": {b: rust_btn_bits[b] for b in (base_no_qam_btns + ["CC", "SHARE"])},
                "expected_silkscreens": [],
            }
        )

    if all(b in rust_btn_bits for b in base_handheld_btns + ["L4", "R4"]):
        probe_specs.append(
            {
                "label": "GenericHandheld(generic_handheld)",
                "kind": "handheld_pc",
                "handheld_model": "generic_handheld",
                "name": "Generic Handheld Controller",
                "rear_button_count": 2,
                "dual_trackpads": False,
                "single_touchpad": False,
                "qam_button": True,
                "expected_btn_bits": {b: rust_btn_bits[b] for b in (base_handheld_btns + ["L4", "R4"])},
                "expected_silkscreens": [],
            }
        )

    node = find_node()
    node_script = r"""
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { language: "en-US", languages: ["en-US"] },
});
globalThis.window = Object.assign(globalThis, {
  location: { search: "", href: "http://localhost/" },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  setInterval: () => 1,
  clearInterval: () => {},
  setTimeout: () => 1,
  clearTimeout: () => {},
  requestAnimationFrame: () => 1,
  cancelAnimationFrame: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
});
globalThis.document = {
  hidden: false,
  documentElement: { lang: "en" },
  scrollingElement: null,
  addEventListener: () => {},
  removeEventListener: () => {},
};

const payload = JSON.parse(readFileSync(process.argv[2], "utf8"));
const root = process.cwd();
const gtPath = resolve(root, "src/GamepadTesterPage.tsx");

const REACT_HARNESS = `
let activeFiber = null;
let activeRenderer = null;
export const Fragment = Symbol.for("react.fragment");
export function createElement(type, props, ...children) {
  const flat = [];
  const push = (arr) => { for (const c of arr) { if (Array.isArray(c)) push(c); else if (c !== null && c !== undefined && typeof c !== "boolean") flat.push(c); } };
  push(children);
  const nextProps = { ...(props || {}) };
  if (flat.length === 1) nextProps.children = flat[0];
  else if (flat.length > 1) nextProps.children = flat;
  const ref = nextProps.ref ?? null;
  const key = nextProps.key ?? null;
  delete nextProps.ref;
  delete nextProps.key;
  return { $$typeof: "pt.el", type, key, ref, props: nextProps };
}
export const jsx = (type, props, key) => {
  const nextProps = { ...(props || {}) };
  const ref = nextProps.ref ?? null;
  delete nextProps.ref;
  return { $$typeof: "pt.el", type, key: key ?? null, ref, props: nextProps };
};
export const jsxs = jsx;
export const jsxDEV = jsx;
export function cloneElement(el, extra, ...children) {
  if (!el || typeof el !== "object") return el;
  const merged = { ...(el.props || {}), ...(extra || {}) };
  if (children.length > 0) merged.children = children.length === 1 ? children[0] : children;
  return { ...el, props: merged };
}
export const forwardRef = (render) => ({ $$typeof: "pt.forward_ref", render });
export const memo = (comp) => comp;
function nextHook() {
  const idx = activeFiber.hookIndex++;
  return [idx, activeFiber.hooks];
}
function depsSame(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}
export function useState(initial) {
  const [idx, hooks] = nextHook();
  const renderer = activeRenderer;
  if (idx >= hooks.length) hooks.push({ value: typeof initial === "function" ? initial() : initial });
  const cell = hooks[idx];
  const setState = (updater) => {
    const next = typeof updater === "function" ? updater(cell.value) : updater;
    if (!Object.is(next, cell.value)) { cell.value = next; renderer.schedule(); }
  };
  return [cell.value, setState];
}
export function useRef(initial) {
  const [idx, hooks] = nextHook();
  if (idx >= hooks.length) hooks.push({ current: initial });
  return hooks[idx];
}
export function useMemo(factory, deps) {
  const [idx, hooks] = nextHook();
  if (idx >= hooks.length || !depsSame(hooks[idx].deps, deps)) hooks[idx] = { value: factory(), deps };
  return hooks[idx].value;
}
export function useCallback(fn, deps) { return useMemo(() => fn, deps); }
export function useEffect(effect, deps) {
  const [idx, hooks] = nextHook();
  const prev = hooks[idx];
  if (!prev || !depsSame(prev.deps, deps)) {
    const cell = { deps, cleanup: prev?.cleanup };
    hooks[idx] = cell;
    activeRenderer.pendingEffects.push(() => {
      if (typeof cell.cleanup === "function") { const old = cell.cleanup; cell.cleanup = undefined; old(); }
      const c = effect();
      if (typeof c === "function") cell.cleanup = c;
    });
  }
}
export function useSyncExternalStore(subscribe, getSnapshot) {
  const [val, setVal] = useState(() => getSnapshot());
  const snapRef = useRef(getSnapshot);
  snapRef.current = getSnapshot;
  const cur = getSnapshot();
  if (!Object.is(cur, val)) setVal(cur);
  useEffect(() => subscribe(() => setVal(snapRef.current())), [subscribe]);
  return cur;
}
export function __mountComponent(Component, initialProps = {}) {
  const fibers = new Map();
  let props = initialProps, tree = null, unmounted = false, dirty = false, rendering = false, flushing = false;
  const renderer = { pendingEffects: [], schedule() { if (unmounted) return; dirty = true; if (!rendering && !flushing) runRender(); } };
  function evalNode(node, path) {
    if (node == null || typeof node === "boolean") return null;
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map((c, i) => evalNode(c, path + "." + i)).filter((x) => x !== null);
    if (typeof node !== "object") return null;
    if (node.type === Fragment) return evalNode(node.props?.children, path + ".frag");
    if (typeof node.type === "function" || node.type?.$$typeof === "pt.forward_ref") {
      const fKey = path + ":" + (node.type.displayName || node.type.name || "fn") + ":" + (node.key ?? "");
      let fiber = fibers.get(fKey);
      if (!fiber) { fiber = { hooks: [], hookIndex: 0, seen: true }; fibers.set(fKey, fiber); }
      else { fiber.hookIndex = 0; fiber.seen = true; }
      const pF = activeFiber, pR = activeRenderer;
      activeFiber = fiber; activeRenderer = renderer;
      let rendered;
      try {
        rendered = node.type?.$$typeof === "pt.forward_ref"
          ? node.type.render(node.props || {}, node.ref ?? null)
          : node.type(node.props || {});
      } finally { activeFiber = pF; activeRenderer = pR; }
      return evalNode(rendered, fKey);
    }
    if (node.ref) {
      const domStub = {
        tagName: String(node.type || "div").toUpperCase(),
        focus() {}, scrollIntoView() {}, contains: () => false, querySelector: () => null, closest: () => null, setPointerCapture() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100 }),
      };
      if (typeof node.ref === "function") node.ref(domStub);
      else if (typeof node.ref === "object") node.ref.current = domStub;
    }
    const children = evalNode(node.props?.children, path + "/" + String(node.type));
    return { ...node, props: { ...(node.props || {}), children } };
  }
  function cleanupFiber(fiber) {
    for (let i = fiber.hooks.length - 1; i >= 0; i--) {
      const h = fiber.hooks[i];
      if (typeof h.cleanup === "function") { const fn = h.cleanup; h.cleanup = undefined; fn(); }
    }
  }
  function runRender() {
    if (unmounted) return;
    do {
      dirty = false; rendering = true; renderer.pendingEffects = [];
      for (const f of fibers.values()) f.seen = false;
      tree = evalNode(createElement(Component, props), "root");
      rendering = false;
      for (const [k, f] of [...fibers.entries()]) { if (!f.seen) { cleanupFiber(f); fibers.delete(k); } }
      const effects = renderer.pendingEffects.splice(0);
      flushing = true;
      try { for (const eff of effects) if (!unmounted) eff(); } finally { flushing = false; }
    } while (dirty && !unmounted);
  }
  runRender();
  return {
    get tree() { return tree; },
    rerender(nextProps = props) { props = nextProps; runRender(); },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      const all = [...fibers.values()].reverse();
      fibers.clear();
      for (const f of all) cleanupFiber(f);
      tree = null;
    },
  };
}
export default { Fragment, createElement, cloneElement, forwardRef, memo, useState, useRef, useMemo, useCallback, useEffect, useSyncExternalStore };
`;

const built = await build({
  stdin: {
    contents: `
      export { __mountComponent, createElement } from "react";
      export { host } from "@decky/api";
      export { receiveGamepadFrame, setSelectedGamepadId } from "./src/gamepadTesterState.ts";
      export { ControllerVectorStage, GamepadTesterPage, HID_BTN } from "./src/GamepadTesterPage.tsx";
    `,
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  jsx: "automatic",
  alias: {
    "@decky/api": resolve(root, "tests/browser/decky-api.ts"),
    "@decky/ui": resolve(root, "tests/browser/decky-ui.tsx"),
  },
  plugins: [
    {
      name: "in-memory-gt-and-react-harness",
      setup(b) {
        b.onResolve({ filter: /^react(\/jsx-runtime|\/jsx-dev-runtime)?$/ }, () => ({
          path: "pt-react-harness",
          namespace: "pt-react-harness",
        }));
        b.onResolve({ filter: /^react-dom(\/client)?$/ }, () => ({
          path: "pt-react-dom-stub",
          namespace: "pt-react-harness",
        }));
        b.onLoad({ filter: /^pt-react-harness$/, namespace: "pt-react-harness" }, () => ({
          contents: REACT_HARNESS,
          loader: "js",
        }));
        b.onLoad({ filter: /^pt-react-dom-stub$/, namespace: "pt-react-harness" }, () => ({
          contents: "export const createRoot = () => ({ render() {}, unmount() {} }); export default { createRoot };",
          loader: "js",
        }));
        b.onLoad({ filter: /GamepadTesterPage\.tsx$/ }, (args) => {
          if (resolve(args.path) === gtPath) {
            return { contents: payload.gtSrc, loader: "tsx", resolveDir: resolve(root, "src") };
          }
          return null;
        });
      },
    },
  ],
});

const bundleFile = resolve(dirname(process.argv[2]), "p13_bundle.mjs");
writeFileSync(bundleFile, built.outputFiles[0].text, "utf8");
const mod = await import(pathToFileURL(bundleFile).href);
if (typeof mod.ControllerVectorStage !== "function" || typeof mod.GamepadTesterPage !== "function") {
  console.log(JSON.stringify({ errors: ["GamepadTesterPage.tsx must export ControllerVectorStage and GamepadTesterPage."] }));
  process.exit(0);
}

const zeroStick = { x: 0, y: 0, rawX: 0, rawY: 0, mag: 0, angleDeg: 0, samples: 0, maxOvershoot: 0, circularityErrPct: 0, trail: [] };
const zeroPad = { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0, trail: [] };

function extractStageTags(tree) {
  const btns = [];
  const silks = [];
  const hudTexts = [];
  function walk(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { for (const c of n) walk(c); return; }
    if (n.type === "g" && n.props) {
      const btnId = n.props["data-btn"];
      const silkId = n.props["data-static-silkscreen"];
      const clsStr = String(n.props.className ?? n.props.class ?? "").trim();
      const classes = clsStr ? clsStr.split(/\s+/).filter(Boolean) : [];
      if (btnId) btns.push({ id: String(btnId), classes });
      if (silkId) silks.push({ id: String(silkId), hasDataBtn: Boolean(btnId), classes });
    }
    if (n.type === "text" && n.props) {
      const cls = String(n.props.className ?? "");
      if (cls.includes("pt-v-hud-val")) {
        const ch = n.props.children;
        hudTexts.push(Array.isArray(ch) ? ch.join("") : String(ch ?? ""));
      }
    }
    if (n.props?.children !== undefined) walk(n.props.children);
  }
  walk(tree);
  return { btns, silks, hudTexts };
}

function renderStage(device, buttons, tested) {
  const mounted = mod.__mountComponent(mod.ControllerVectorStage, {
    device,
    buttons,
    tested,
    ls: zeroStick,
    rs: zeroStick,
    l2: 0,
    r2: 0,
    leftPad: zeroPad,
    rightPad: zeroPad,
    secondFinger: zeroPad,
    leftMotorOn: false,
    rightMotorOn: false,
    lightbarColor: "#38bdf8",
    playerLedMask: 1,
    muteLedMode: "off",
    guideLedPct: 50,
    activeNames: [],
    testedCount: 0,
    totalCount: 18,
  });
  const out = extractStageTags(mounted.tree);
  mounted.unmount();
  return out;
}

const errors = [];
for (const spec of payload.specs) {
  const device = {
    id: `probe:${spec.label}`,
    name: spec.name,
    kind: spec.kind,
    handheld_model: spec.handheld_model,
    transport: "internal",
    vid: "28de",
    pid: "1205",
    battery_pct: null,
    battery_status: null,
    capabilities: {
      sticks: true,
      triggers: true,
      analog_triggers: true,
      touchpad: Boolean(spec.dual_trackpads || spec.single_touchpad),
      dual_trackpads: Boolean(spec.dual_trackpads),
      touchpad_pressure: Boolean(spec.kind === "steam_deck"),
      back_buttons: spec.rear_button_count > 0,
      rear_button_count: spec.rear_button_count,
      stick_touch: Boolean(spec.kind === "steam_deck"),
      gyro: true,
      rumble: true,
      lightbar: false,
      player_leds: false,
      player_led_count: 0,
      mute_button: false,
      mute_led: false,
      share_button: Boolean(spec.share_button),
      guide_led: false,
      qam_button: Boolean(spec.qam_button),
      motor_arch: "hd_lra",
    },
  };

  const base = renderStage(device, 0, 0);
  const renderedIds = base.btns.map((b) => b.id);
  const dupIds = renderedIds.filter((id, idx) => renderedIds.indexOf(id) !== idx);
  if (dupIds.length > 0) {
    errors.push(`SVG ${spec.label} rendered duplicate data-btn node(s): ${JSON.stringify(dupIds)}.`);
  }

  const expectedIds = Object.keys(spec.expected_btn_bits).sort();
  const actualIdsSorted = [...new Set(renderedIds)].sort();
  if (JSON.stringify(actualIdsSorted) !== JSON.stringify(expectedIds)) {
    const missing = expectedIds.filter((x) => !actualIdsSorted.includes(x));
    const extra = actualIdsSorted.filter((x) => !expectedIds.includes(x));
    errors.push(`SVG ${spec.label} rendered interactive button set mismatch: missing=${JSON.stringify(missing)}, extra=${JSON.stringify(extra)}.`);
  }

  const idleActive = base.btns.filter((b) => b.classes.includes("active") || b.classes.includes("tested")).map((b) => b.id);
  if (idleActive.length > 0) {
    errors.push(`SVG ${spec.label} highlighted button(s) ${JSON.stringify(idleActive)} at buttons=0, tested=0.`);
  }

  const silkIds = base.silks.map((s) => s.id).sort();
  const expSilks = [...spec.expected_silkscreens].sort();
  if (JSON.stringify(silkIds) !== JSON.stringify(expSilks)) {
    errors.push(`SVG ${spec.label} static silkscreens ${JSON.stringify(silkIds)} != expected ${JSON.stringify(expSilks)}.`);
  }
  for (const sk of base.silks) {
    if (sk.hasDataBtn || sk.classes.includes("active") || sk.classes.includes("tested") || sk.classes.includes("pt-v-btn")) {
      errors.push(`SVG ${spec.label} static silkscreen ${sk.id} illegally carries interactive button classes/attributes.`);
    }
  }

  const bitToExpectedBtn = new Map();
  for (const [btnId, bitVal] of Object.entries(spec.expected_btn_bits)) {
    bitToExpectedBtn.set(Number(bitVal) >>> 0, btnId);
  }

  for (let bitIdx = 0; bitIdx < 32; bitIdx++) {
    const mask = (1 << bitIdx) >>> 0;
    const expBtn = bitToExpectedBtn.get(mask) ?? null;

    const actRender = renderStage(device, mask, 0);
    const activeHits = actRender.btns.filter((b) => b.classes.includes("active")).map((b) => b.id);
    const illegalActSilks = actRender.silks
      .filter((s) => s.hasDataBtn || s.classes.includes("active") || s.classes.includes("tested") || s.classes.includes("pt-v-btn"))
      .map((s) => s.id);
    if (illegalActSilks.length > 0) {
      errors.push(`SVG ${spec.label} buttons=(1<<${bitIdx}) (${"0x" + mask.toString(16)}) illegally styled static silkscreen ${JSON.stringify(illegalActSilks)}.`);
    }

    const tstRender = renderStage(device, 0, mask);
    const testedHits = tstRender.btns.filter((b) => b.classes.includes("tested")).map((b) => b.id);
    const illegalTstSilks = tstRender.silks
      .filter((s) => s.hasDataBtn || s.classes.includes("active") || s.classes.includes("tested") || s.classes.includes("pt-v-btn"))
      .map((s) => s.id);
    if (illegalTstSilks.length > 0) {
      errors.push(`SVG ${spec.label} tested=(1<<${bitIdx}) (${"0x" + mask.toString(16)}) illegally styled static silkscreen ${JSON.stringify(illegalTstSilks)}.`);
    }

    if (expBtn !== null) {
      if (activeHits.length !== 1 || activeHits[0] !== expBtn) {
        errors.push(`SVG ${spec.label} buttons=(1<<${bitIdx}) (${"0x" + mask.toString(16)}) highlighted active=${JSON.stringify(activeHits)}, expected unique ["${expBtn}"].`);
      }
      if (testedHits.length !== 1 || testedHits[0] !== expBtn) {
        errors.push(`SVG ${spec.label} tested=(1<<${bitIdx}) (${"0x" + mask.toString(16)}) highlighted tested=${JSON.stringify(testedHits)}, expected unique ["${expBtn}"].`);
      }
    } else {
      if (activeHits.length > 0 || testedHits.length > 0) {
        errors.push(`SVG ${spec.label} unbound bit 1<<${bitIdx} (${"0x" + mask.toString(16)}) unexpectedly highlighted active=${JSON.stringify(activeHits)}, tested=${JSON.stringify(testedHits)}.`);
      }
    }
  }
}

const turn = () => new Promise((r) => setImmediate(r));
const e2e = payload.rustE2e || {};
const requiredE2eKeys = [
  "xbox_x_hidraw_device",
  "xbox_x_hidraw_cc_press",
  "xbox_x_hidraw_cc_release",
  "xbox_y_hidraw_device",
  "xbox_y_hidraw_cc_press",
  "xbox_y_hidraw_cc_release",
  "xbox_x_evdev_device",
  "xbox_x_evdev_cc_press",
  "xbox_x_evdev_cc_release",
  "xbox_y_evdev_device",
  "xbox_y_evdev_cc_press",
  "xbox_y_evdev_cc_release",
  "xbox_x_evdev_qam_device",
  "xbox_x_evdev_qam_cc_press",
  "xbox_x_evdev_qam_cc_release",
  "xbox_x_evdev_qam_press",
  "xbox_x_evdev_qam_release",
  "ayaneo_device",
  "xbox_x_noguide_device",
  "ext_generic_device",
  "ext_generic_qam_press",
  "ext_generic_qam_release",
  "ext_generic_share_press",
  "ext_generic_share_release",
];
const missingE2e = requiredE2eKeys.filter((k) => !e2e[k]);
if (missingE2e.length > 0) {
  errors.push(`Missing mandatory Rust E2E emitted devices/press/release frames: ${JSON.stringify(missingE2e)}.`);
} else {
  const allE2eDevices = [
    e2e.xbox_x_hidraw_device,
    e2e.xbox_y_hidraw_device,
    e2e.xbox_x_evdev_device,
    e2e.xbox_y_evdev_device,
    e2e.xbox_x_evdev_qam_device,
    e2e.ayaneo_device,
    e2e.xbox_x_noguide_device,
    e2e.ext_generic_device,
  ];
  const base14NoGuide = ["A", "B", "X", "Y", "DU", "DD", "DL", "DR", "L1", "R1", "L3", "R3", "VIEW", "MENU"];
  const base15 = ["A", "B", "X", "Y", "DU", "DD", "DL", "DR", "L1", "R1", "L3", "R3", "VIEW", "MENU", "STEAM"];
  const pageCases = [
    {
      name: "RogXboxAllyX(deck:hidraw7)",
      dev: e2e.xbox_x_hidraw_device,
      ccPress: e2e.xbox_x_hidraw_cc_press,
      ccRelease: e2e.xbox_x_hidraw_cc_release,
      qamPress: null,
      qamRelease: null,
      expectQam: true,
      expectCc: true,
      expectedBtns: [...base15, "L4", "R4", "QAM", "CC"],
      expectedTotal: 19,
    },
    {
      name: "RogXboxAlly(deck:hidraw8)",
      dev: e2e.xbox_y_hidraw_device,
      ccPress: e2e.xbox_y_hidraw_cc_press,
      ccRelease: e2e.xbox_y_hidraw_cc_release,
      qamPress: null,
      qamRelease: null,
      expectQam: true,
      expectCc: true,
      expectedBtns: [...base15, "L4", "R4", "QAM", "CC"],
      expectedTotal: 19,
    },
    {
      name: "RogXboxAllyX(evdev:event13 rear=0 qam=false fallback)",
      dev: e2e.xbox_x_evdev_device,
      ccPress: e2e.xbox_x_evdev_cc_press,
      ccRelease: e2e.xbox_x_evdev_cc_release,
      qamPress: null,
      qamRelease: null,
      expectQam: false,
      expectCc: true,
      expectedBtns: [...base15, "CC"],
      expectedTotal: 16,
    },
    {
      name: "RogXboxAlly(evdev:event14 rear=0 qam=false fallback)",
      dev: e2e.xbox_y_evdev_device,
      ccPress: e2e.xbox_y_evdev_cc_press,
      ccRelease: e2e.xbox_y_evdev_cc_release,
      qamPress: null,
      qamRelease: null,
      expectQam: false,
      expectCc: true,
      expectedBtns: [...base15, "CC"],
      expectedTotal: 16,
    },
    {
      name: "RogXboxAllyX(evdev:event15 rear=0 qam=true via 0x2c4)",
      dev: e2e.xbox_x_evdev_qam_device,
      ccPress: e2e.xbox_x_evdev_qam_cc_press,
      ccRelease: e2e.xbox_x_evdev_qam_cc_release,
      qamPress: e2e.xbox_x_evdev_qam_press,
      qamRelease: e2e.xbox_x_evdev_qam_release,
      expectQam: true,
      expectCc: true,
      expectedBtns: [...base15, "QAM", "CC"],
      expectedTotal: 17,
    },
    {
      name: "AyaneoNext(deck:hidraw2 static silkscreen)",
      dev: e2e.ayaneo_device,
      ccPress: { ...e2e.xbox_x_hidraw_cc_press, device_id: e2e.ayaneo_device.id },
      ccRelease: { ...e2e.xbox_x_hidraw_cc_release, device_id: e2e.ayaneo_device.id, buttons: 0, buttons_latch: 0 },
      qamPress: null,
      qamRelease: null,
      expectQam: true,
      expectCc: false,
      expectedBtns: [...base15, "QAM"],
      expectedTotal: 16,
    },
    {
      name: "RogXboxAllyX_NoGuide(evdev:event22 guide=false cc=false)",
      dev: e2e.xbox_x_noguide_device,
      ccPress: { ...e2e.xbox_x_evdev_cc_press, device_id: e2e.xbox_x_noguide_device.id },
      ccRelease: { ...e2e.xbox_x_evdev_cc_release, device_id: e2e.xbox_x_noguide_device.id, buttons: 0, buttons_latch: 0 },
      qamPress: null,
      qamRelease: null,
      expectQam: false,
      expectCc: false,
      expectedBtns: [...base14NoGuide],
      expectedTotal: 14,
    },
    {
      name: "ExternalGeneric8BitDo(evdev:event25 qam=true share=true rear=0)",
      dev: e2e.ext_generic_device,
      ccPress: { ...e2e.xbox_x_evdev_cc_press, device_id: e2e.ext_generic_device.id },
      ccRelease: { ...e2e.xbox_x_evdev_cc_release, device_id: e2e.ext_generic_device.id, buttons: 0, buttons_latch: 0 },
      qamPress: e2e.ext_generic_qam_press,
      qamRelease: e2e.ext_generic_qam_release,
      sharePress: e2e.ext_generic_share_press,
      shareRelease: e2e.ext_generic_share_release,
      expectQam: true,
      expectCc: false,
      expectedBtns: [...base15, "SHARE", "QAM"],
      expectedTotal: 17,
    },
  ];

  for (const tc of pageCases) {
    mod.setSelectedGamepadId(tc.dev.id);
    mod.host.rpcOverrides = {
      list_gamepads: async () => ({ devices: allE2eDevices }),
      set_gamepad_test: async () => ({ enabled: true, device_id: tc.dev.id, active: true }),
    };
    const page = mod.__mountComponent(mod.GamepadTesterPage, { visible: true });
    await turn();
    await turn();

    const initTags = extractStageTags(page.tree);
    const hasRenderedQam = initTags.btns.some((b) => b.id === "QAM");
    if (hasRenderedQam !== tc.expectQam) {
      errors.push(`Mounted GamepadTesterPage ${tc.name} QAM SVG presence=${hasRenderedQam}, expected ${tc.expectQam}.`);
    }
    const fmtHud = (n, tot) => (tc.dev.kind === "handheld_pc" || tc.dev.kind === "steam_deck" ? `${n} / ${tot}` : `${n}/${tot}`);
    if (initTags.hudTexts[0] !== fmtHud(0, tc.expectedTotal)) {
      errors.push(`Mounted GamepadTesterPage ${tc.name} initial HUD="${initTags.hudTexts[0]}", expected "${fmtHud(0, tc.expectedTotal)}".`);
    }
    const initIdsSorted = [...new Set(initTags.btns.map((b) => b.id))].sort();
    const expIdsSorted = [...tc.expectedBtns].sort();
    if (JSON.stringify(initIdsSorted) !== JSON.stringify(expIdsSorted)) {
      errors.push(`Mounted GamepadTesterPage ${tc.name} SVG button set=${JSON.stringify(initIdsSorted)}, expected ${JSON.stringify(expIdsSorted)}.`);
    }

    // 1. Mandatory CC press AND mandatory CC release verification (never optional!)
    mod.receiveGamepadFrame(tc.ccPress);
    const pressTags = extractStageTags(page.tree);
    const pressAct = pressTags.btns.filter((b) => b.classes.includes("active")).map((b) => b.id);
    const pressBadSilks = pressTags.silks.filter((s) => s.hasDataBtn || s.classes.includes("active") || s.classes.includes("tested") || s.classes.includes("pt-v-btn"));
    if (pressBadSilks.length > 0) {
      errors.push(`Mounted GamepadTesterPage ${tc.name} CC press illegally styled static silkscreen.`);
    }
    if (tc.expectCc) {
      if (pressAct.length !== 1 || pressAct[0] !== "CC") {
        errors.push(`Mounted GamepadTesterPage ${tc.name} consuming Rust CC press frame highlighted active=${JSON.stringify(pressAct)}, expected ["CC"].`);
      }
      if (pressTags.hudTexts[0] !== "CC") {
        errors.push(`Mounted GamepadTesterPage ${tc.name} active HUD="${pressTags.hudTexts[0]}", expected "CC".`);
      }
    } else {
      if (pressAct.length > 0) {
        errors.push(`Mounted GamepadTesterPage ${tc.name} unexpectedly highlighted active=${JSON.stringify(pressAct)} on CC bit.`);
      }
    }

    mod.receiveGamepadFrame(tc.ccRelease);
    const relTags = extractStageTags(page.tree);
    const relAct = relTags.btns.filter((b) => b.classes.includes("active")).map((b) => b.id);
    const relTested = relTags.btns.filter((b) => b.classes.includes("tested")).map((b) => b.id);
    const relBadSilks = relTags.silks.filter((s) => s.hasDataBtn || s.classes.includes("active") || s.classes.includes("tested") || s.classes.includes("pt-v-btn"));
    if (relBadSilks.length > 0) {
      errors.push(`Mounted GamepadTesterPage ${tc.name} CC release illegally styled static silkscreen.`);
    }
    if (relAct.length > 0) {
      errors.push(`Mounted GamepadTesterPage ${tc.name} CC release left stuck active=${JSON.stringify(relAct)}.`);
    }
    let expectedTestedSoFar = 0;
    if (tc.expectCc) {
      expectedTestedSoFar = 1;
      if (relTested.length !== 1 || relTested[0] !== "CC") {
        errors.push(`Mounted GamepadTesterPage ${tc.name} after CC release highlighted tested=${JSON.stringify(relTested)}, expected ["CC"].`);
      }
      if (relTags.hudTexts[0] !== fmtHud(1, tc.expectedTotal)) {
        errors.push(`Mounted GamepadTesterPage ${tc.name} testedCount HUD="${relTags.hudTexts[0]}", expected "${fmtHud(1, tc.expectedTotal)}".`);
      }
    } else {
      if (relTested.length > 0 || relTags.hudTexts[0] !== fmtHud(0, tc.expectedTotal)) {
        errors.push(`Mounted GamepadTesterPage ${tc.name} non-CC device mutated tested=${JSON.stringify(relTested)} / HUD="${relTags.hudTexts[0]}".`);
      }
    }

    const alreadySwept = new Set(tc.expectCc ? ["CC"] : []);
    // 2. Consume real Rust evdev QAM and SHARE press/release frames when present
    if (tc.qamPress) {
      mod.receiveGamepadFrame(tc.qamPress);
      const qamTags = extractStageTags(page.tree);
      const qamAct = qamTags.btns.filter((b) => b.classes.includes("active")).map((b) => b.id);
      if (qamAct.length !== 1 || qamAct[0] !== "QAM") {
        errors.push(`Mounted GamepadTesterPage ${tc.name} consuming Rust evdev QAM frame highlighted active=${JSON.stringify(qamAct)}, expected ["QAM"].`);
      }
      mod.receiveGamepadFrame(tc.qamRelease);
      expectedTestedSoFar += 1;
      alreadySwept.add("QAM");
      const qamRelTags = extractStageTags(page.tree);
      if (qamRelTags.hudTexts[0] !== fmtHud(expectedTestedSoFar, tc.expectedTotal)) {
        errors.push(`Mounted GamepadTesterPage ${tc.name} after QAM release HUD="${qamRelTags.hudTexts[0]}", expected "${fmtHud(expectedTestedSoFar, tc.expectedTotal)}".`);
      }
    }
    if (tc.sharePress) {
      mod.receiveGamepadFrame(tc.sharePress);
      const shTags = extractStageTags(page.tree);
      const shAct = shTags.btns.filter((b) => b.classes.includes("active")).map((b) => b.id);
      if (shAct.length !== 1 || shAct[0] !== "SHARE") {
        errors.push(`Mounted GamepadTesterPage ${tc.name} consuming Rust evdev SHARE frame highlighted active=${JSON.stringify(shAct)}, expected ["SHARE"].`);
      }
      mod.receiveGamepadFrame(tc.shareRelease);
      expectedTestedSoFar += 1;
      alreadySwept.add("SHARE");
      const shRelTags = extractStageTags(page.tree);
      if (shRelTags.hudTexts[0] !== fmtHud(expectedTestedSoFar, tc.expectedTotal)) {
        errors.push(`Mounted GamepadTesterPage ${tc.name} after SHARE release HUD="${shRelTags.hudTexts[0]}", expected "${fmtHud(expectedTestedSoFar, tc.expectedTotal)}".`);
      }
    }

    // 3. Full mounted production GamepadTesterPage sweep across ALL remaining interactive buttons
    for (const btnId of tc.expectedBtns) {
      if (alreadySwept.has(btnId)) continue;
      const bit = mod.HID_BTN[btnId];
      mod.receiveGamepadFrame({ ...tc.ccPress, device_id: tc.dev.id, buttons: bit, buttons_latch: bit });
      const bPress = extractStageTags(page.tree);
      const bAct = bPress.btns.filter((b) => b.classes.includes("active")).map((b) => b.id);
      if (bAct.length !== 1 || bAct[0] !== btnId) {
        errors.push(`Mounted GamepadTesterPage ${tc.name} button ${btnId} (0x${(bit >>> 0).toString(16)}) active=${JSON.stringify(bAct)}, expected ["${btnId}"].`);
      }
      if (!bPress.hudTexts[0] || bPress.hudTexts[0] === fmtHud(expectedTestedSoFar, tc.expectedTotal)) {
        errors.push(`Mounted GamepadTesterPage ${tc.name} button ${btnId} failed to show active HUD label (got "${bPress.hudTexts[0]}").`);
      }
      mod.receiveGamepadFrame({ ...tc.ccRelease, device_id: tc.dev.id, buttons: 0, buttons_latch: 0 });
      expectedTestedSoFar += 1;
      const bRel = extractStageTags(page.tree);
      const bRelAct = bRel.btns.filter((b) => b.classes.includes("active")).map((b) => b.id);
      const bRelTst = bRel.btns.filter((b) => b.classes.includes("tested")).map((b) => b.id);
      if (bRelAct.length > 0 || !bRelTst.includes(btnId)) {
        errors.push(`Mounted GamepadTesterPage ${tc.name} button ${btnId} after release failed active->tested transition (active=${JSON.stringify(bRelAct)}, hasTested=${bRelTst.includes(btnId)}).`);
      }
      if (bRel.hudTexts[0] !== fmtHud(expectedTestedSoFar, tc.expectedTotal)) {
        errors.push(`Mounted GamepadTesterPage ${tc.name} after ${btnId} release HUD="${bRel.hudTexts[0]}", expected "${fmtHud(expectedTestedSoFar, tc.expectedTotal)}".`);
      }
    }

    page.unmount();
  }
}

console.log(JSON.stringify({ errors }));
"""
    with tempfile.TemporaryDirectory(prefix="pt_p13_svg_") as td:
        payload_path = Path(td) / "payload.json"
        payload_path.write_text(
            json.dumps({"gtSrc": gt_src, "specs": probe_specs, "rustE2e": rust_e2e}),
            encoding="utf-8",
        )
        proc = subprocess.run(
            [node, "--input-type=module", "-", str(payload_path)],
            input=node_script,
            cwd=repo_root,
            capture_output=True,
            text=True,
            check=False,
        )
    if proc.returncode != 0:
        failures.append(f"P13 SVG & Page probe failed: {(proc.stderr or proc.stdout).strip()[-900:]}")
    else:
        data = json.loads(proc.stdout.strip().splitlines()[-1])
        failures.extend(data.get("errors") or [])

    with _P13_CACHE_LOCK:
        _P13_SVG_CACHE[key] = failures
    return list(failures)
def evaluate_properties(
    ts_data: dict[str, Any],
    rust_data: dict[str, Any],
    sources: dict[str, str],
) -> list[PropertyResult]:
    results: list[PropertyResult] = []
    records = ts_data["records"]
    by_style_model = {(r["style"], r["model"]): r for r in records}

    # P1: Single-source coordinate, TF-slot & slotless equivalence
    p1_fail: list[str] = []
    if "function resolveStageModelDeviceSpec" in sources["qamHardwareState.ts"]:
        p1_fail.append(
            "src/qamHardwareState.ts still defines duplicate `resolveStageModelDeviceSpec` instead of delegating to `resolveDeviceVisualProfile`."
        )
    if "function isSlotlessPreviewBoard" in sources["devPreview.ts"]:
        p1_fail.append(
            "src/devPreview.ts still defines duplicate `isSlotlessPreviewBoard` instead of importing `isSlotlessHandheldModel` from `src/deviceVisualProfile.ts`."
        )

    for idx, model in enumerate(MODEL_CORPUS):
        ts_slotless = by_style_model[("classic", model)]["slotless"]
        rs_slotless = rust_data["slotless"][idx]
        if ts_slotless != rs_slotless:
            p1_fail.append(
                f"Slotless mismatch on model={model!r}: deviceVisualProfile.isSlotlessHandheldModel={ts_slotless} vs topology.rs slotless_board={rs_slotless}"
            )

    for rec in records:
        prof = rec["profile"]
        stage = rec["stage"]
        dy = stage["deckOffsetY"]
        for part in ("battery", "fan", "apu", "ram", "wifi", "nvme"):
            pb = prof["bounds"][part]
            sb = stage["bounds"][part]
            if (
                abs(pb["x"] - sb["x"]) > 1e-4
                or abs((pb["y"] + dy) - sb["y"]) > 1e-4
                or abs(pb["w"] - sb["w"]) > 1e-4
                or abs(pb["h"] - sb["h"]) > 1e-4
            ):
                p1_fail.append(
                    f"Bounds drift on ({rec['style']}, {rec['model']!r}) part={part}: deviceVisualProfile={pb} vs deriveStageModel(y-dy)={{'x':{sb['x']}, 'y':{sb['y']-dy}, 'w':{sb['w']}, 'h':{sb['h']}}}"
                )
        if prof["supportsTfSlot"] != stage["hasTf"]:
            p1_fail.append(
                f"TF visibility mismatch on ({rec['style']}, {rec['model']!r}): profile.supportsTfSlot={prof['supportsTfSlot']} vs stage.hasTf={stage['hasTf']}"
            )
        tfg = rec.get("tfGeom")
        tfb = stage["bounds"].get("tf")
        if stage["hasTf"]:
            if not tfg or not tfb:
                p1_fail.append(f"Missing tfGeom or stage.bounds.tf on ({rec['style']}, {rec['model']!r})")
            else:
                min_y = min(tfg["slotRect"]["y"], tfg["cardRect"]["y"])
                max_y = max(tfg["slotRect"]["y"] + tfg["slotRect"]["h"], tfg["cardRect"]["y"] + tfg["cardRect"]["h"])
                exp_tf = {
                    "x": max(2.0, round(tfg["cardRect"]["x"] - 1.0, 1)),
                    "y": max(0.0, round(dy + min_y - 0.6, 1)),
                    "w": round(tfg["cardRect"]["w"] + 2.0, 1),
                    "h": round(max_y - min_y + 1.2, 1),
                }
                for k_tf in ("x", "y", "w", "h"):
                    if abs(tfb[k_tf] - exp_tf[k_tf]) > 1e-4:
                        p1_fail.append(
                            f"TF reticle bounds drift on ({rec['style']}, {rec['model']!r}): stage.bounds.tf={tfb} != expected={exp_tf}"
                        )
                        break
        # Dual-fan independent fan2 node + strongly connected geometric focus graph check
        has_fan2 = "fan2" in stage["activeNodes"]
        if (len(prof["fans"]) > 1) != has_fan2:
            p1_fail.append(f"fan2 presence mismatch on ({rec['style']}, {rec['model']!r}): fans={len(prof['fans'])}, has_fan2={has_fan2}")
        if len(prof["fans"]) > 1:
            f2b = prof["fans"][1]["bounds"]
            sf2 = stage["bounds"].get("fan2")
            if not sf2 or abs(sf2["x"] - f2b["x"]) > 1e-4 or abs((sf2["y"] - dy) - f2b["y"]) > 1e-4 or abs(sf2["w"] - f2b["w"]) > 1e-4 or abs(sf2["h"] - f2b["h"]) > 1e-4:
                p1_fail.append(f"fan2 bounds drift on ({rec['style']}, {rec['model']!r}): {sf2} vs {f2b}")
        fg = rec["focusGraph"]
        anodes = stage["activeNodes"]
        for start_u in anodes:
            seen_u = {start_u}
            queue_u = [start_u]
            while queue_u:
                curr_u = queue_u.pop(0)
                for nxt_u in fg[curr_u].values():
                    if nxt_u not in seen_u:
                        seen_u.add(nxt_u)
                        queue_u.append(nxt_u)
            if len(seen_u) != len(anodes):
                p1_fail.append(f"Focus graph not strongly connected from {start_u} on ({rec['style']}, {rec['model']!r}): unreached={set(anodes)-seen_u}")
                break
        for u_id, moves in fg.items():
            ub = stage["bounds"][u_id]
            ucx, ucy = ub["x"] + ub["w"] * 0.5, ub["y"] + ub["h"] * 0.5
            for d_name, v_id in moves.items():
                if v_id == u_id:
                    continue
                vb = stage["bounds"][v_id]
                vcx, vcy = vb["x"] + vb["w"] * 0.5, vb["y"] + vb["h"] * 0.5
                if (d_name == "left" and vcx >= ucx) or (d_name == "right" and vcx <= ucx) or (d_name == "up" and vcy >= ucy) or (d_name == "down" and vcy <= ucy):
                    p1_fail.append(f"Non-geometric {d_name} focus move on ({rec['style']}, {rec['model']!r}): {u_id}({ucx:.1f},{ucy:.1f}) -> {v_id}({vcx:.1f},{vcy:.1f})")
        if has_fan2:
            cur_r = "fan"
            for _ in range(len(anodes)):
                if cur_r == "fan2":
                    break
                cur_r = fg[cur_r]["right"]
            cur_l = "fan2"
            for _ in range(len(anodes)):
                if cur_l == "fan":
                    break
                cur_l = fg[cur_l]["left"]
            if cur_r != "fan2" or cur_l != "fan":
                p1_fail.append(f"Dual-fan horizontal chain broken on ({rec['style']}, {rec['model']!r}): fan->right*={cur_r}, fan2->left*={cur_l}")
    results.append(PropertyResult("P1", "Single-source coordinate, TF-slot & slotless equivalence", not p1_fail, p1_fail))

    # P2: G1-G5 cross-generation & DMI substring routing isolation
    p2_fail: list[str] = []
    for bad_claw7 in ("Claw 7 AI+ A2VM", "MS-1T42"):
        r = by_style_model[("classic", bad_claw7)]
        if r["variant"] == "msi_claw_8":
            p2_fail.append(
                f"DMI substring hijack: {bad_claw7!r} (7\" 54.5Wh) resolved to `msi_claw_8` (8\" Sandstorm 80Wh MS-1T52) instead of `generic_handheld`."
            )
    for claw_a8 in ("Claw A8 BZ2EM", "MS-1T8K"):
        r = by_style_model[("classic", claw_a8)]
        if r["variant"] != "generic_handheld":
            p2_fail.append(
                f"Unverified sibling borrow: {claw_a8!r} resolved to {r['variant']!r} instead of `generic_handheld`."
            )
    for rc73ya in ("ROG Xbox Ally RC73YA_RC73YA", "RC73YA", "ROG Xbox Ally"):
        r = by_style_model[("classic", rc73ya)]
        if r["variant"] != "rog_xbox_ally":
            p2_fail.append(
                f"G1-G5 tier routing mismatch: {rc73ya!r} (60Wh white Zen2/RDNA2) must resolve to bespoke `rog_xbox_ally` (not {r['variant']!r})."
            )
    for go2 in ("Legion Go 2 8ASP2", "83N0", "83N1"):
        r = by_style_model[("classic", go2)]
        if r["variant"] != "generic_handheld":
            p2_fail.append(
                f"G1-G5 cross-generation borrow: {go2!r} (Legion Go 2) resolved to {r['variant']!r} instead of `generic_handheld`."
            )
    bespoke_qam_expectations = [
        ("Legion Go 8APU1", "legion_go"),
        ("83E1", "legion_go"),
        ("Legion Go S 8ARP1", "legion_go_s"),
        ("83L3", "legion_go_s"),
        ("83N6", "legion_go_s"),
        ("ZOTAC ZONE", "zotac_zone"),
        ("AYANEO NEXT", "ayaneo_next"),
    ]
    for m_name, exp_var in bespoke_qam_expectations:
        r = by_style_model[("classic", m_name)]
        if r["variant"] != exp_var:
            p2_fail.append(f"QAM <-> Gamepad Tester model parity broken: {m_name!r} resolved to {r['variant']!r}, expected bespoke Dark X-Ray `{exp_var}`.")
    jup_dark = by_style_model[("dark_xray", "Jupiter")]["profile"]
    gal_dark = by_style_model[("dark_xray", "Galileo")]["profile"]
    if not (jup_dark["ssd"]["w"] > jup_dark["ssd"]["h"] and gal_dark["ssd"]["h"] > gal_dark["ssd"]["w"]):
        p2_fail.append(
            f"Steam Deck dark_xray merges Jupiter LCD & Galileo OLED: Jupiter ssd=({jup_dark['ssd']['w']}x{jup_dark['ssd']['h']}) must be horizontal (w>h) while Galileo ssd=({gal_dark['ssd']['w']}x{gal_dark['ssd']['h']}) is vertical (h>w)."
        )
    jup_tag = (jup_dark.get("vectorChassis") or {}).get("pcbTag", "")
    if "40Wh" not in jup_tag and "JUPITER" not in jup_tag:
        p2_fail.append(f"Jupiter dark_xray pcbTag={jup_tag!r} missing `JUPITER` / `40Wh` identification.")
    results.append(PropertyResult("P2", "G1-G5 cross-generation & DMI substring routing isolation", not p2_fail, p2_fail))

    # P3: Front-facing X-Ray mirror symmetry & monotonic top-edge I/O disjointness
    p3_fail: list[str] = []
    seen_profiles: dict[str, dict[str, Any]] = {}
    for rec in records:
        vec_p = rec["profile"].get("vectorChassis") or {}
        key = f"{rec['style']}:{rec['profile']['variant']}:{rec['profile']['tfSlotPlacement']}:{rec['profile']['powerVeins']['usbPort']['cx']}:{vec_p.get('pcbTag', 'webp')}"
        seen_profiles.setdefault(key, rec["profile"])

    for key, prof in seen_profiles.items():
        hid = prof["hidLayout"]
        if not (hid["ls"]["cx"] < 146 and hid["dpad"]["cx"] < 146 < hid["rs"]["cx"] and 146 < hid["abxy"]["cx"]):
            p3_fail.append(f"{key}: HID controls violate front-facing left/right orientation.")
        for pad in hid.get("backPaddles") or []:
            px = pad["x"] + pad["w"] * 0.5
            me = pad.get("maskExpr", "")
            if px < 146 and not me.startswith(("L4", "L5")):
                p3_fail.append(f"{key}: Left-side backPaddle {pad['id']} (cx={px:.1f}<146) has right-side maskExpr={me!r}.")
            if px > 146 and not me.startswith(("R4", "R5")):
                p3_fail.append(f"{key}: Right-side backPaddle {pad['id']} (cx={px:.1f}>146) has left-side maskExpr={me!r}.")
        fans = prof["fans"]
        if len(fans) == 2:
            f1, f2 = fans[0], fans[1]
            if abs((f1["cx"] + f2["cx"]) - 292.0) > 0.25:
                p3_fail.append(f"{key}: Dual fans asymmetric across x=146 centerline ({f1['cx']} + {f2['cx']} != 292).")
            if not (f1["direction"] == "ccw" and f2["direction"] == "cw"):
                p3_fail.append(f"{key}: Dual fan directions must be left=ccw, right=cw (got {f1['direction']}, {f2['direction']}).")

        vec = prof.get("vectorChassis")
        if vec:
            io_items: list[tuple[float, float, str]] = []
            for idx_p, pr in enumerate(vec.get("topPortRects") or []):
                io_items.append((pr["x"], pr["x"] + pr["w"], f"usb_{idx_p}"))
            top_ports = vec.get("topPortRects") or []
            if top_ports:
                ucx = prof["powerVeins"]["usbPort"]["cx"]
                if not any(pr["x"] <= ucx <= pr["x"] + pr["w"] for pr in top_ports):
                    p3_fail.append(f"{key}: powerVeins.usbPort.cx={ucx} misses all physical topPortRects={top_ports}.")
            if vec.get("tfSlotRect"):
                tr = vec["tfSlotRect"]
                io_items.append((tr["x"], tr["x"] + tr["w"], "tfSlot"))
            if vec.get("topVolumeRockerRect"):
                vr = vec["topVolumeRockerRect"]
                io_items.append((vr["x"], vr["x"] + vr["w"], "volume"))
            if vec.get("topPowerBtnRect"):
                pw = vec["topPowerBtnRect"]
                io_items.append((pw["x"], pw["x"] + pw["w"], "power"))
            if vec.get("topAudioJack"):
                aj = vec["topAudioJack"]
                io_items.append((aj["cx"] - aj["r"], aj["cx"] + aj["r"], "audio"))
            if vec.get("centerExhaustVent"):
                cv = vec["centerExhaustVent"]
                io_items.append((cv["x"], cv["x"] + cv["w"], "centerVent"))
            for idx_l, led in enumerate(vec.get("topStatusLeds") or []):
                io_items.append((led["cx"] - led["r"], led["cx"] + led["r"], f"led_{idx_l}"))

            io_items.sort(key=lambda t: t[0])
            for i in range(len(io_items) - 1):
                a0, a1, aname = io_items[i]
                b0, _b1, bname = io_items[i + 1]
                if a1 > b0 - 0.4:
                    p3_fail.append(
                        f"{key}: Top-edge I/O collision between {aname}[{a0:.1f}..{a1:.1f}] and {bname}[{b0:.1f}..]"
                    )

            if prof["variant"] in (
                "msi_claw_a1m",
                "msi_claw_8",
                "rog_ally",
                "rog_ally_x",
                "rog_xbox_ally_x",
                "rog_xbox_ally",
                "legion_go",
                "legion_go_s",
                "zotac_zone",
                "ayaneo_next",
            ):
                for req_field in ("topPowerBtnRect", "topVolumeRockerRect", "topAudioJack"):
                    if not vec.get(req_field):
                        p3_fail.append(f"{key}: Missing physical top-edge I/O descriptor `{req_field}`.")

    # Official Lenovo HMM / TechPowerUp / Tom's Hardware front-facing X-Ray topology proofs:
    lgo_p = by_style_model[("classic", "83E1")]["profile"]
    if not (lgo_p["apu"]["frame"]["x"] < 125 and lgo_p["fans"][0]["cx"] > 146 and lgo_p["ssd"]["x"] < 95 and lgo_p["ssd"]["y1"] >= 60 and lgo_p["battery"]["fillX"] > lgo_p["ssd"]["x"] + lgo_p["ssd"]["w"]):
        p3_fail.append("Lenovo Legion Go (83E1) violates HMM layout: expected upper-left APU, upper-right fan, lower-left vertical 2242 SSD, and right-offset 49.2Wh battery.")
    lgos_p = by_style_model[("classic", "83N6")]["profile"]
    if not (lgos_p["fans"][0]["cx"] < 146 and lgos_p["ssd"]["x"] < 146 and lgos_p["ssd"]["w"] > lgos_p["ssd"]["h"] and lgos_p["ssd"]["y1"] > lgos_p["fans"][0]["cy"] and lgos_p["battery"]["fillX"] > 146 and (lgos_p["battery"]["y2"] - lgos_p["battery"]["y1"]) >= 75):
        p3_fail.append("Lenovo Legion Go S (83N6) violates HMM layout: expected upper-left fan, lower-left horizontal M.2 SSD below fan, and full-height right 55.5Wh battery.")
    zz_p = by_style_model[("classic", "ZOTAC ZONE")]["profile"]
    if not (zz_p["battery"]["fillX"] + zz_p["battery"]["fillW"] < 146 and (zz_p["battery"]["y2"] - zz_p["battery"]["y1"]) >= 75 and zz_p["fans"][0]["cx"] > 146 and zz_p["ssd"]["x"] > zz_p["fans"][0]["cx"] and zz_p["ssd"]["h"] > zz_p["ssd"]["w"]):
        p3_fail.append("ZOTAC ZONE violates TechPowerUp teardown layout: expected full-height left 48.5Wh battery, center-right blower fan, and far-right vertical M.2 2280 SSD.")
    aya_p = by_style_model[("classic", "AYANEO NEXT")]["profile"]
    if not (aya_p["ssd"]["x"] < 146 and aya_p["ssd"]["w"] > aya_p["ssd"]["h"] and aya_p["battery"]["fillX"] + aya_p["battery"]["fillW"] <= 146 and aya_p["ssd"]["y1"] + aya_p["ssd"]["h"] < aya_p["battery"]["y1"] and aya_p["fans"][0]["cx"] > 146):
        p3_fail.append("AYANEO NEXT violates teardown layout: expected upper-left horizontal M.2 2280 SSD above lower-left 47Wh battery, and right-half blower fan.")

    a1m = by_style_model[("classic", "Claw A1M")]["profile"]
    a1m_tf_x = a1m["vectorChassis"]["tfSlotRect"]["x"]
    if not (a1m_tf_x < 146.0 and a1m["ssd"]["x"] > 146.0 and a1m["wifi"]["frame"]["x"] < 146.0):
        p3_fail.append(
            f"MSI Claw A1M rear-view unmirrored defect: front-facing tfSlot.x={a1m_tf_x} is Front-Left (<146), so rear-PCB M.2 2230 SSD must mirror to Front-Right (>146, under fan2) and Wi-Fi to Front-Left (<146); got ssd.x={a1m['ssd']['x']}, wifi.x={a1m['wifi']['frame']['x']}."
        )
    results.append(PropertyResult("P3", "Front-facing X-Ray mirror symmetry & monotonic top-edge I/O disjointness", not p3_fail, p3_fail))

    # P4: Physical aspect-driven SSD capacity fill & QAM/Hardware dual-surface parity
    p4_fail: list[str] = []
    if not ts_data["hasComputeSsdFillDirection"]:
        p4_fail.append(
            "src/deviceVisualProfile.ts does not export `computeSsdFillDirection(ssd)` as single source of truth."
        )
    for tsx_name in ("QamHardwareStage.tsx", "TemperaturePage.tsx"):
        if "computeSsdFillDirection(" not in sources[tsx_name]:
            p4_fail.append(
                f"src/{tsx_name} does not call `computeSsdFillDirection(profile.ssd)` for horizontal vs vertical SSD fill."
            )
    for rec in records:
        ssd = rec["profile"]["ssd"]
        expected_dir = "horizontal" if (ssd.get("style") == "m2_2280_horizontal" or ssd["w"] > ssd["h"]) else "vertical"
        if rec["ssdFillDir"] != expected_dir:
            p4_fail.append(
                f"SSD fill direction mismatch on ({rec['style']}, {rec['model']!r}) ssd=({ssd['w']}x{ssd['h']}): got {rec['ssdFillDir']!r}, expected {expected_dir!r}."
            )
    results.append(PropertyResult("P4", "Physical aspect-driven SSD capacity fill & QAM/Hardware dual-surface parity", not p4_fail, p4_fail))

    # P5: Zero geometric collision, hitbox coverage & power-vein clearance
    p5_fail: list[str] = []
    for key, prof in seen_profiles.items():
        b = prof["bounds"]
        for part, r in b.items():
            if r["x"] < 0 or r["y"] < 0 or r["x"] + r["w"] > 292 or r["y"] + r["h"] > 118:
                p5_fail.append(f"{key}: bounds.{part}={r} exceeds 292x118 viewBox.")

        chip_boxes: list[tuple[str, dict[str, float]]] = [
            ("apu", b["apu"]),
            ("ram", b["ram"]),
            ("wifi", b["wifi"]),
            ("nvme", b["nvme"]),
        ]
        for f in prof["fans"]:
            chip_boxes.append((f["id"], f["bounds"]))
        for i in range(len(chip_boxes)):
            for j in range(i + 1, len(chip_boxes)):
                n1, r1 = chip_boxes[i]
                n2, r2 = chip_boxes[j]
                if rects_overlap(r1, r2):
                    p5_fail.append(f"{key}: Hitbox overlap between `{n1}` {r1} and `{n2}` {r2}.")

        apu_f = prof["apu"]["frame"]
        vec = prof.get("vectorChassis")
        is_mop = bool(vec and vec.get("socStyle") == "lunar_lake_mop")
        cov_w = (b["apu"]["w"] + b["ram"]["w"]) if is_mop else b["apu"]["w"]
        if cov_w < 0.85 * apu_f["w"]:
            p5_fail.append(
                f"{key}: APU hitbox width {cov_w:.1f} covers < 85% of apu.frame.w={apu_f['w']:.1f}."
            )

        if prof["tfSlotPlacement"] == "top_edge" and vec and vec.get("tfSlotRect"):
            tr = vec["tfSlotRect"]
            usb_cx = prof["powerVeins"]["usbPort"]["cx"]
            matching_card = next(
                (r["topTfCard"] for r in records if r["profile"]["variant"] == prof["variant"] and r["profile"]["powerVeins"]["usbPort"]["cx"] == usb_cx and (r["profile"].get("vectorChassis") or {}).get("tfSlotRect") == tr and r["topTfCard"]),
                None,
            )
            if matching_card:
                plug_l, plug_r = usb_cx - 5.0, usb_cx + 5.0
                if not (matching_card["x"] + matching_card["w"] <= plug_l - 1.2 or matching_card["x"] >= plug_r + 1.2):
                    p5_fail.append(
                        f"{key}: Top-edge TF badge [{matching_card['x']}..{matching_card['x']+matching_card['w']}] collides with USB-C plug [{plug_l}..{plug_r}]."
                    )
                slot_mid = tr["x"] + tr["w"] * 0.5
                if not (matching_card["x"] <= slot_mid <= matching_card["x"] + matching_card["w"]):
                    p5_fail.append(f"{key}: Top-edge TF badge does not cover physical tfSlotRect center.")

        if vec:
            obstacles: list[tuple[str, dict[str, float]]] = [("wifi.frame", prof["wifi"]["frame"])]
            for idx_rc, rc in enumerate(vec.get("ramChips") or []):
                obstacles.append((f"ramChip[{idx_rc}]", rc))
            for vein_name in ("externalToApuPath", "externalToBatPath", "batteryToApuPath"):
                pts = sample_svg_path_points(prof["powerVeins"][vein_name])
                for obs_name, obs_rect in obstacles:
                    hit_pt = next((pt for pt in pts if point_strictly_inside_rect(pt, obs_rect)), None)
                    if hit_pt is not None:
                        p5_fail.append(
                            f"{key}: powerVeins.{vein_name} crosses {obs_name} {obs_rect} at ({hit_pt[0]:.1f}, {hit_pt[1]:.1f})."
                        )
    results.append(PropertyResult("P5", "Zero geometric collision, hitbox coverage & power-vein clearance", not p5_fail, p5_fail))

    # P6: Frontend <-> Rust Gamepad Tester host profile & capability parity
    p6_fail: list[str] = []
    if '"rog_ally_x"' not in sources["types.ts"]:
        p6_fail.append('src/types.ts `HandheldGamepadModel` is missing `"rog_ally_x"`.')
    if ts_data["gamepadLabels"].get("rog_ally_x", {}).get("home") != "AC":
        p6_fail.append(
            f'src/gamepadTesterState.ts `faceLabelsForKind("handheld_pc", "rog_ally_x").home` must be `"AC"`, got {ts_data["gamepadLabels"].get("rog_ally_x", {}).get("home")!r}.'
        )
    for req_bp in ("msi_claw_a1m", "msi_claw_8", "rog_ally", "rog_ally_x", "rog_xbox_ally_x", "rog_xbox_ally", "legion_go", "legion_go_s", "zotac_zone", "ayaneo_next"):
        if f'case "{req_bp}":' not in sources["GamepadTesterPage.tsx"]:
            p6_fail.append(f'src/GamepadTesterPage.tsx `resolveHandheldCadBlueprint` is missing dedicated `case "{req_bp}":` blueprint.')
    if 'data-gyro-model={gyroModelTag}' not in sources["GamepadTesterPage.tsx"]:
        p6_fail.append('src/GamepadTesterPage.tsx `Gyro3DViewer` is missing model-specific `data-gyro-model` 3D orientation stage.')
    if 'data-trackpad="left"' not in sources["GamepadTesterPage.tsx"] or 'data-trackpad="right"' not in sources["GamepadTesterPage.tsx"]:
        p6_fail.append('src/GamepadTesterPage.tsx `handheld_pc` stage does not render dual left+right trackpads (`data-trackpad="left"` & `"right"`) when `dual_trackpads` is true.')
    if not rust_data["has_dual_field"]:
        p6_fail.append('backend-rs/src/gamepad_tester.rs `HandheldHostProfile` is missing `pub has_dual_trackpads: bool`.')
    if "dual_trackpads: host.has_dual_trackpads" not in sources["gamepad_tester.rs"]:
        p6_fail.append('backend-rs/src/gamepad_tester.rs `discover_gamepads` hardcodes `dual_trackpads: false` instead of propagating `host.has_dual_trackpads`.')

    for idx, (vendor, prod, board, exp_model, exp_name, exp_paddles, exp_tp, exp_dual) in enumerate(RUST_DMI_MATRIX):
        got = rust_data["dmi"][idx]
        label = f"DMI({vendor!r}, {prod!r}, {board!r})"
        if exp_model is None:
            if got is not None:
                p6_fail.append(f"{label}: expected None, got {got}")
            continue
        if got is None:
            p6_fail.append(f"{label}: expected model={exp_model!r}, got None")
            continue
        if (
            got["model"] != exp_model
            or exp_name not in got["display_name"]
            or got["default_rear_paddles"] != exp_paddles
            or got["has_native_touchpad"] != exp_tp
            or got["has_dual_trackpads"] != exp_dual
        ):
            p6_fail.append(
                f"{label}: got {got}, expected model={exp_model!r}, name~={exp_name!r}, paddles={exp_paddles}, touchpad={exp_tp}, dual_trackpads={exp_dual}"
            )
    results.append(PropertyResult("P6", "Frontend <-> Rust Gamepad Tester host profile & capability parity", not p6_fail, p6_fail))

    # P7: Hardware spec to 6-locale trait numeric fidelity
    p7_fail: list[str] = []
    a1m_blades = by_style_model[("classic", "Claw A1M")]["profile"]["fans"][0]["bladeCount"]
    ally_blades = by_style_model[("classic", "ROG Ally RC71L")]["profile"]["fans"][0]["bladeCount"]
    rc73_blades = by_style_model[("classic", "RC73XA")]["profile"]["fans"][0]["bladeCount"]

    if ally_blades != 47:
        p7_fail.append(f"ROG_ALLY_PROFILE (`RC71L`) fan bladeCount={ally_blades}, official ASUS spec is 47.")

    trait_checks = [
        ("dev.traitClawA1m", a1m_blades, "53Wh", ("29",)),
        ("dev.traitRogAlly", 47, "40Wh", ("33", "35")),
        ("dev.traitRogXboxAllyX", rc73_blades, "80Wh", ()),
        ("dev.traitRogXboxAlly", rc73_blades, "60Wh", ("80",)),
        ("dev.traitClaw8", 37, "80Wh", ("29",)),
        ("dev.traitLegionGo", 79, "49.2Wh", ("59",)),
        ("dev.traitLegionGoS", 65, "55.5Wh", ("57",)),
        ("dev.traitZotacZone", 63, "48.5Wh", ("53",)),
        ("dev.traitAyaneoNext", 67, "47Wh", ("49",)),
    ]
    for loc_name, loc_map in ts_data["locales"].items():
        for key, exp_blades, exp_wh, forbidden_nums in trait_checks:
            val = loc_map.get(key, "")
            if exp_wh not in val:
                p7_fail.append(f"Locale `{loc_name}` `{key}` missing `{exp_wh}`: {val!r}")
            for bad_n in forbidden_nums:
                if re.search(rf"(?<!\d){re.escape(bad_n)}(?!\d)", val):
                    p7_fail.append(
                        f"Locale `{loc_name}` `{key}` contains stale blade count `{bad_n}` (expected `{exp_blades}`): {val!r}"
                    )
            m_bl = re.search(r"(\d+)\s*(?:-blade|叶|枚羽根|블레이드)", val)
            if m_bl and int(m_bl.group(1)) != exp_blades:
                p7_fail.append(
                    f"Locale `{loc_name}` `{key}` states {m_bl.group(1)} blades != profile bladeCount {exp_blades}: {val!r}"
                )
    results.append(PropertyResult("P7", "Hardware spec to 6-locale trait numeric fidelity", not p7_fail, p7_fail))

    # P8: Authentic teardown fan visual fidelity (rotorStyle, bladeCount, bladeTone, housingPath, mounting ears & foam seals)
    p8_fail: list[str] = []
    fan_specs_expected = [
        # (style, model, count, rotorStyle, bladeCount, bladeTone, req_housing, req_ears, req_foam_or_hf)
        ("dark_xray", "Galileo", 1, "shrouded_thin", 27, "obsidian_lcp", True, 0, False),
        ("dark_xray", "Jupiter", 1, "shrouded_thin", 27, "steel", True, 0, False),
        ("classic", "Claw A1M", 2, "open_airfoil", 37, None, True, 0, True),
        ("classic", "Claw 8 AI+ A2VM", 2, "open_airfoil", 37, None, True, 0, True),
        ("classic", "ROG Ally RC71L", 2, "open_airfoil", 47, None, True, 0, False),
        ("classic", "ROG Ally X RC72LA", 2, "shrouded_thin", 77, "silver_lcp", True, 3, True),
        ("classic", "RC73YA", 2, "shrouded_thin", 77, "obsidian_lcp", True, 3, True),
        ("classic", "RC73XA", 2, "shrouded_thin", 77, "obsidian_lcp", True, 3, True),
        ("classic", "83E1", 1, "shrouded_thin", 79, "obsidian_lcp", True, 3, True),
        ("classic", "83N6", 1, "shrouded_thin", 65, "obsidian_lcp", True, 3, True),
        ("classic", "ZOTAC ZONE", 1, "shrouded_thin", 63, "obsidian_lcp", True, 3, True),
        ("classic", "AYANEO NEXT", 1, "shrouded_thin", 67, "silver_lcp", True, 3, True),
    ]
    for st_k, mdl_k, exp_cnt, exp_rotor, exp_blades, exp_tone, req_housing, req_ears, req_seal in fan_specs_expected:
        prof = by_style_model[(st_k, mdl_k)]["profile"]
        fans = prof["fans"]
        if len(fans) != exp_cnt:
            p8_fail.append(f"({st_k},{mdl_k}): expected {exp_cnt} fan(s), got {len(fans)}.")
            continue
        for f in fans:
            got_rotor = f.get("rotorStyle") or "open_airfoil"
            if got_rotor != exp_rotor:
                p8_fail.append(f"({st_k},{mdl_k}) {f['id']}: rotorStyle={got_rotor!r} != teardown spec {exp_rotor!r}.")
            if f["bladeCount"] != exp_blades:
                p8_fail.append(f"({st_k},{mdl_k}) {f['id']}: bladeCount={f['bladeCount']} != teardown spec {exp_blades}.")
            if exp_tone is not None and f.get("bladeTone") != exp_tone:
                p8_fail.append(f"({st_k},{mdl_k}) {f['id']}: bladeTone={f.get('bladeTone')!r} != teardown spec {exp_tone!r}.")
            if req_housing and not f.get("housingPath"):
                p8_fail.append(f"({st_k},{mdl_k}) {f['id']}: missing bespoke blower `housingPath`.")
            got_ears = len(f.get("screwEars") or [])
            if got_ears < req_ears:
                p8_fail.append(f"({st_k},{mdl_k}) {f['id']}: screwEars count={got_ears} < required {req_ears}.")
            has_seal = bool(f.get("foamBarRect") or f.get("foamRingPath") or f.get("hyperFlowNeck"))
            if req_seal and not has_seal:
                p8_fail.append(f"({st_k},{mdl_k}) {f['id']}: missing exhaust foam seal / HyperFlow neck.")
    results.append(PropertyResult("P8", "Authentic teardown fan visual fidelity (rotor, blades, tone, housing & mounts)", not p8_fail, p8_fail))

    # P9: QAM model stage text legibility & zero micro-text blur / control collision
    p9_fail: list[str] = []
    qam_src = sources["QamHardwareStage.tsx"]
    for m_tag in re.finditer(r"<text\b[^>]*>", qam_src, flags=re.DOTALL):
        tag_str = m_tag.group(0)
        line_no = qam_src[: m_tag.start()].count("\n") + 1
        fs_nums = [float(n) for n in re.findall(r'fontSize=(?:"([0-9.]+)"|\{[^}]*?"([0-9.]+)"(?:[^}]*?"([0-9.]+)")?[^}]*\})', tag_str) for n in n if n]
        if not fs_nums:
            p9_fail.append(f"QamHardwareStage.tsx:{line_no}: `<text>` tag missing explicit numeric fontSize.")
        for fv in fs_nums:
            if fv < 6.2:
                p9_fail.append(
                    f"QamHardwareStage.tsx:{line_no}: `<text>` fontSize={fv} < 6.2 SVG-unit legibility floor (renders blurry at QAM scale)."
                )
    if 'data-ssd-pct-pill="1"' in qam_src:
        m_pill = re.search(r'<g[^>]*data-ssd-pct-pill="1"[^>]*>([\s\S]*?)</g>', qam_src)
        if m_pill and "<rect" in m_pill.group(1):
            p9_fail.append("QamHardwareStage.tsx `data-ssd-pct-pill` contains an opaque `<rect>` backing incompatible with bare Deck capacity style.")
    for key, prof in seen_profiles.items():
        vec = prof.get("vectorChassis")
        if not vec:
            continue
        bat_lbl = {"x": prof["battery"]["labelX"] - 13.0, "y": prof["battery"]["labelY"] - 9.0, "w": 26.0, "h": 11.0}
        ssd_lbl = {"x": prof["ssd"]["labelX"] - 10.5, "y": prof["ssd"]["labelY"] - 7.0, "w": 21.0, "h": 9.0}
        fg_ctrls: list[tuple[str, dict[str, float]]] = []
        for idx_s, st in enumerate(vec.get("sticks") or []):
            fg_ctrls.append((f"stick[{idx_s}]", {"x": st["cx"] - st["r"] - 1.0, "y": st["cy"] - st["r"] - 1.0, "w": (st["r"] + 1.0) * 2, "h": (st["r"] + 1.0) * 2}))
        dp = vec["dpad"]
        fg_ctrls.append(("dpad", {"x": dp["cx"] - 8.5, "y": dp["cy"] - 8.5, "w": 17.0, "h": 17.0}))
        ab = vec["abxy"]
        fg_ctrls.append(("abxy", {"x": ab["cx"] - ab["spread"] - 3.0, "y": ab["cy"] - ab["spread"] - 3.0, "w": (ab["spread"] + 3.0) * 2, "h": (ab["spread"] + 3.0) * 2}))
        for idx_t, tp in enumerate(vec.get("trackpadRects") or []):
            fg_ctrls.append((f"trackpad[{idx_t}]", tp))
        for cname, crect in fg_ctrls:
            if rects_overlap(bat_lbl, crect):
                p9_fail.append(f"{key}: Battery `%` label {bat_lbl} collides with foreground control {cname} {crect}.")
            if not (prof["ssd"].get("underFan") and prof["ssd"].get("calloutRect")) and rects_overlap(ssd_lbl, crect):
                p9_fail.append(f"{key}: SSD `%` label {ssd_lbl} collides with foreground control {cname} {crect}.")
    results.append(PropertyResult("P9", "QAM model text legibility floor (>=6.2u) & zero control collision", not p9_fail, p9_fail))

    # P10: Zero component hitbox occlusion & 100% pointer/touch selectability across all external/handheld modes
    p10_fail: list[str] = []
    if '<path className="pt-hit" data-part="battery" d={batPath}' not in qam_src:
        p10_fail.append('QamHardwareStage.tsx must use `<path className="pt-hit" data-part="battery" d={batPath}` so L/U-shaped batteries never overlap fans or RAM.')
    if 'x={route.boundsRect.x}' in qam_src:
        p10_fail.append("QamHardwareStage.tsx must not render a `<rect x={route.boundsRect.x}>` transparent hit-box on `dual_dock` cable (occludes top-edge TF & Display).")
    idx_fan_hit = qam_src.find('data-fan-idx={idx}')
    idx_tf_hit = qam_src.find('data-part="tf"')
    if idx_fan_hit == -1 or idx_tf_hit == -1 or idx_fan_hit > idx_tf_hit:
        p10_fail.append("QamHardwareStage.tsx must render internal chip/fan `.pt-hit` targets before edge `bt`/`tf` badges so edge cards are never covered in SVG Z-order.")

    def pt_in_rect(px: float, py: float, r: dict[str, float]) -> bool:
        return r["x"] <= px <= r["x"] + r["w"] and r["y"] <= py <= r["y"] + r["h"]

    for mrec in ts_data.get("multiModeMatrix") or []:
        mtag = f"({mrec['style']},{mrec['model']},{mrec['usbMode']},tf={mrec['hasTf']},bt={mrec['hasBt']})"
        bmap = mrec["bounds"]
        anodes = mrec["activeNodes"]
        # Non-L-shaped pairwise bounds disjointness (all parts on vector models; all non-battery parts on classic L-shaped Steam Deck)
        check_parts = [p for p in anodes if not (mrec["variant"] in ("steam_deck", "steam_deck_dark") and p == "battery")]
        for i in range(len(check_parts)):
            for j in range(i + 1, len(check_parts)):
                p1, p2 = check_parts[i], check_parts[j]
                if rects_overlap(bmap[p1], bmap[p2]):
                    p10_fail.append(f"{mtag}: Stage bounds overlap between `{p1}` {bmap[p1]} and `{p2}` {bmap[p2]}.")
        # CSS + SVG Z-order center clickability check (.pt-top-ext-host z-index:2 ABOVE .pt-deck-box z-index:1):
        # Within DeckThermalOverlay: battery -> apu -> ram -> wifi -> nvme -> fan -> fan2 -> bt -> tf
        # Within TopExtHost: cable -> display -> dock -> ext_ssd -> ext_pad -> charger
        z_stack = [p for p in ["battery", "apu", "ram", "wifi", "nvme", "fan", "fan2", "bt", "tf", "cable", "display", "dock", "ext_ssd", "ext_pad", "charger"] if p in anodes]
        for idx_p, p in enumerate(z_stack):
            rp = bmap[p]
            if p == "battery":
                cx_p, cy_p = mrec["batLabel"]["x"], mrec["batLabel"]["y"]
            else:
                cx_p, cy_p = rp["x"] + rp["w"] * 0.5, rp["y"] + rp["h"] * 0.5
            for higher_p in z_stack[idx_p + 1 :]:
                if pt_in_rect(cx_p, cy_p, bmap[higher_p]):
                    p10_fail.append(f"{mtag}: `{p}` visual center ({cx_p:.1f},{cy_p:.1f}) is occluded by higher-Z `{higher_p}` {bmap[higher_p]}.")
    results.append(PropertyResult("P10", "Zero component hitbox occlusion & 100% pointer/touch selectability", not p10_fail, p10_fail))

    # P11: 2D geometric spatial focus monotonicity, strong connectivity, zero 45-deg cone dead-ends & zero inline skip
    p11_fail: list[str] = []
    for mrec in ts_data.get("multiModeMatrix") or []:
        mtag = f"({mrec['style']},{mrec['model']},{mrec['usbMode']},tf={mrec['hasTf']},bt={mrec['hasBt']})"
        anodes = mrec["activeNodes"]
        bmap = mrec["bounds"]
        fg = mrec["focusGraph"]

        # 11a. 100% Strong Connectivity (every node reachable from every starting node)
        for start in anodes:
            seen = {start}
            queue = [start]
            while queue:
                u = queue.pop(0)
                for nxt in fg[u].values():
                    if nxt not in seen:
                        seen.add(nxt)
                        queue.append(nxt)
            if len(seen) != len(anodes):
                missing = [n for n in anodes if n not in seen]
                p11_fail.append(f"{mtag}: Focus graph not strongly connected from `{start}`; unreachable={missing}.")
                break

        # 11b. Strict Axis Monotonicity, Zero 45-deg Cone Dead-Ends & Zero Inline Neighbor Skip
        for u in anodes:
            cu = bmap[u]
            ux, uy = cu["x"] + cu["w"] * 0.5, cu["y"] + cu["h"] * 0.5
            u_x2, u_y2 = cu["x"] + cu["w"], cu["y"] + cu["h"]
            for d_name in ("left", "right", "up", "down"):
                v = fg[u][d_name]
                if v != u:
                    cv = bmap[v]
                    vx, vy = cv["x"] + cv["w"] * 0.5, cv["y"] + cv["h"] * 0.5
                    if d_name == "left" and not (vx < ux):
                        p11_fail.append(f"{mtag}: `{u}` --left--> `{v}` violates X monotonicity ({vx:.1f} >= {ux:.1f}).")
                    elif d_name == "right" and not (vx > ux):
                        p11_fail.append(f"{mtag}: `{u}` --right--> `{v}` violates X monotonicity ({vx:.1f} <= {ux:.1f}).")
                    elif d_name == "up" and not (vy < uy):
                        p11_fail.append(f"{mtag}: `{u}` --up--> `{v}` violates Y monotonicity ({vy:.1f} >= {uy:.1f}).")
                    elif d_name == "down" and not (vy > uy):
                        p11_fail.append(f"{mtag}: `{u}` --down--> `{v}` violates Y monotonicity ({vy:.1f} <= {uy:.1f}).")
                    # Inline same-row / same-column intermediate neighbor anti-skip check
                    for mid in anodes:
                        if mid in (u, v):
                            continue
                        cm = bmap[mid]
                        mx, my = cm["x"] + cm["w"] * 0.5, cm["y"] + cm["h"] * 0.5
                        if d_name in ("left", "right"):
                            between_x = (vx + 4.0 < mx < ux - 4.0) if d_name == "left" else (ux + 4.0 < mx < vx - 4.0)
                            ov_uy = max(0.0, min(u_y2, cm["y"] + cm["h"]) - max(cu["y"], cm["y"]))
                            ov_vy = max(0.0, min(cv["y"] + cv["h"], cm["y"] + cm["h"]) - max(cv["y"], cm["y"]))
                            if between_x and ov_uy >= 0.7 * min(cu["h"], cm["h"]) and ov_vy >= 0.7 * min(cv["h"], cm["h"]):
                                p11_fail.append(f"{mtag}: `{u}` --{d_name}--> `{v}` skipped inline row neighbor `{mid}`.")
                        else:
                            between_y = (vy + 4.0 < my < uy - 4.0) if d_name == "up" else (uy + 4.0 < my < vy - 4.0)
                            ov_ux = max(0.0, min(u_x2, cm["x"] + cm["w"]) - max(cu["x"], cm["x"]))
                            ov_vx = max(0.0, min(cv["x"] + cv["w"], cm["x"] + cm["w"]) - max(cv["x"], cm["x"]))
                            if between_y and ov_ux >= 0.7 * min(cu["w"], cm["w"]) and ov_vx >= 0.7 * min(cv["w"], cm["w"]):
                                p11_fail.append(f"{mtag}: `{u}` --{d_name}--> `{v}` skipped inline column neighbor `{mid}`.")
                else:
                    # Dead-end check: ensure no non-stacked neighbor exists in 45-degree cone
                    cone_neighbors = []
                    for cand in anodes:
                        if cand == u:
                            continue
                        cb = bmap[cand]
                        bx, by = cb["x"] + cb["w"] * 0.5, cb["y"] + cb["h"] * 0.5
                        b_x2, b_y2 = cb["x"] + cb["w"], cb["y"] + cb["h"]
                        dx, dy = bx - ux, by - uy
                        ov_x = max(0.0, min(u_x2, b_x2) - max(cu["x"], cb["x"]))
                        ov_y = max(0.0, min(u_y2, b_y2) - max(cu["y"], cb["y"]))
                        min_w, min_h = min(cu["w"], cb["w"]), min(cu["h"], cb["h"])
                        if d_name == "left" and dx < -8 and (cu["w"] > 100 or cb["x"] < cu["x"] - 2) and not (ov_y <= 4 and cu["w"] <= 100 and ov_x >= 0.45 * min_w) and abs(dy) <= -dx * 0.95:
                            cone_neighbors.append(cand)
                        elif d_name == "right" and dx > 8 and (cu["w"] > 100 or b_x2 > u_x2 + 2) and not (ov_y <= 4 and cu["w"] <= 100 and ov_x >= 0.45 * min_w) and abs(dy) <= dx * 0.95:
                            cone_neighbors.append(cand)
                        elif d_name == "up" and dy < -8 and cb["y"] < cu["y"] - 2 and not (ov_x <= 3 and ov_y >= 0.45 * min_h) and ov_y < 0.75 * min_h and abs(dx) <= -dy * 0.95:
                            cone_neighbors.append(cand)
                        elif d_name == "down" and dy > 8 and b_y2 > u_y2 + 2 and not (ov_x <= 3 and ov_y >= 0.45 * min_h) and ov_y < 0.75 * min_h and abs(dx) <= dy * 0.95:
                            cone_neighbors.append(cand)
                    if cone_neighbors:
                        p11_fail.append(f"{mtag}: `{u}` --{d_name}--> stuck on `{u}` despite 45° geometric neighbors {cone_neighbors}.")
    results.append(PropertyResult("P11", "2D geometric spatial focus monotonicity, strong connectivity & zero cone dead-ends", not p11_fail, p11_fail))

    # P12: Universal OEM front-panel bezel silkscreen polarity across hardware_ground_truth.json, CC chord & USB `removable` isolation
    p12_fail: list[str] = []
    gt_src = sources["GamepadTesterPage.tsx"]
    topo_src = sources["topology.rs"]
    ground_truth = json.loads(sources["hardware_ground_truth.json"])

    # Extract GamepadTesterPage handheld CAD blocks keyed by variant
    gt_btn_key = {"view": "viewBtn", "menu": "menuBtn", "steam": "homeBtn", "qam": "qamBtn", "aux": "auxBtn"}
    cad_blocks: dict[str, str] = {}
    case_matches = list(re.finditer(r'case "(msi_claw_a1m|msi_claw_8|rog_ally|rog_ally_x|rog_xbox_ally_x|rog_xbox_ally|legion_go|legion_go_s|zotac_zone|ayaneo_next)":', gt_src))
    for idx, cm in enumerate(case_matches):
        vname = cm.group(1)
        start_pos = cm.start()
        # Shared fallthrough `case "rog_xbox_ally_x": case "rog_xbox_ally":` uses the body after the second case label
        next_idx = idx + 1
        while next_idx < len(case_matches) and gt_src[cm.end():case_matches[next_idx].start()].strip() == "":
            next_idx += 1
        end_pos = case_matches[next_idx].start() if next_idx < len(case_matches) else gt_src.find("default:", start_pos)
        if end_pos == -1:
            end_pos = start_pos + 3500
        cad_blocks[vname] = gt_src[start_pos:end_pos]

    for dev_entry in ground_truth.get("devices", []):
        cmodel = dev_entry["canonical_model"]
        variant = dev_entry["variant"]
        rec = by_style_model.get(("classic", cmodel))
        if not rec:
            p12_fail.append(f"hardware_ground_truth canonical_model `{cmodel}` missing from MODEL_CORPUS evaluation.")
            continue
        sb = rec["profile"]["hidLayout"]["systemButtons"]
        if dev_entry.get("requires_aux_cc") and not sb.get("aux"):
            p12_fail.append(f"{cmodel}: hidLayout.systemButtons.aux (CC pill) is missing.")
        for top_k, bot_k in dev_entry.get("bezel_y_pairs", []):
            b_top, b_bot = sb.get(top_k), sb.get(bot_k)
            if not b_top or not b_bot:
                p12_fail.append(f"{cmodel}: missing systemButtons `{top_k}` or `{bot_k}` in deviceVisualProfile.ts.")
            elif not (b_top["y"] < b_bot["y"]):
                p12_fail.append(f"{cmodel}: X-Ray `{top_k}` (y={b_top['y']}) must sit strictly above `{bot_k}` (y={b_bot['y']}).")
        for left_k, right_k in dev_entry.get("bezel_x_pairs", []):
            b_left, b_right = sb.get(left_k), sb.get(right_k)
            if not b_left or not b_right:
                p12_fail.append(f"{cmodel}: missing systemButtons `{left_k}` or `{right_k}` in deviceVisualProfile.ts.")
            elif not (b_left["x"] < b_right["x"]):
                p12_fail.append(f"{cmodel}: X-Ray `{left_k}` (x={b_left['x']}) must sit strictly left of `{right_k}` (x={b_right['x']}).")

        if rec["variant"] != variant:
            p12_fail.append(f"{cmodel}: resolved variant `{rec['variant']}` mismatches hardware_ground_truth `{variant}`.")
        if not dev_entry.get("is_steam_deck") and variant != "generic_handheld":
            blk = cad_blocks.get(variant)
            if not blk:
                p12_fail.append(f"GamepadTesterPage.tsx missing CAD case branch for `{variant}`.")
            else:
                def extract_coord(block: str, prop: str, axis: str) -> float | None:
                    m = re.search(rf"{prop}:\s*\{{[^}}]*?\b{axis}:\s*(-?\d+(?:\.\d+)?)[^}}]*\}}", block)
                    return float(m.group(1)) if m else None
                for top_k, bot_k in dev_entry.get("bezel_y_pairs", []):
                    cy_top = extract_coord(blk, gt_btn_key[top_k], "cy")
                    cy_bot = extract_coord(blk, gt_btn_key[bot_k], "cy")
                    if cy_top is None or cy_bot is None:
                        p12_fail.append(f"GamepadTesterPage.tsx `{variant}` missing {gt_btn_key[top_k]}/{gt_btn_key[bot_k]} cy.")
                    elif not (cy_top < cy_bot):
                        p12_fail.append(f"GamepadTesterPage.tsx `{variant}` `{top_k}` (cy={cy_top}) must sit above `{bot_k}` (cy={cy_bot}).")
                for left_k, right_k in dev_entry.get("bezel_x_pairs", []):
                    cx_l = extract_coord(blk, gt_btn_key[left_k], "cx")
                    cx_r = extract_coord(blk, gt_btn_key[right_k], "cx")
                    if cx_l is None or cx_r is None:
                        p12_fail.append(f"GamepadTesterPage.tsx `{variant}` missing {gt_btn_key[left_k]}/{gt_btn_key[right_k]} cx.")
                    elif not (cx_l < cx_r):
                        p12_fail.append(f"GamepadTesterPage.tsx `{variant}` `{left_k}` (cx={cx_l}) must sit left of `{right_k}` (cx={cx_r}).")

    if "is_internal_fixed_usb_node(" not in topo_src or 'lower == "fixed"' not in topo_src:
        p12_fail.append("backend-rs/src/topology.rs must filter internal motherboard USB nodes (`removable == 'fixed'`) via `is_internal_fixed_usb_node`.")

    results.append(PropertyResult("P12", "Universal OEM front-bezel silkscreen polarity (hardware_ground_truth.json), CC chord & USB `removable` isolation", not p12_fail, p12_fail))

    # P13: Cross-stack Rust <-> TS <-> SVG bitmask bijection, per-variant 1<<bit hit uniqueness, backend chord reachability & single ground-truth lock
    p13_fail: list[str] = []
    reg_src = sources["device_registry.rs"]
    dvp_src = sources["deviceVisualProfile.ts"]
    qam_src = sources["QamHardwareStage.tsx"]
    qhs_src = sources["qamHardwareState.ts"]
    gts_src = sources["gamepadTesterState.ts"]
    gp_rs_src = sources["gamepad_tester.rs"]
    hw_rs_src = sources["hid_watch.rs"]

    # 13.0 Single ground-truth file & enum coverage lock
    if sources.get("duplicate_docs_ground_truth_exists"):
        p13_fail.append("Duplicate `docs/verification/hardware_ground_truth.json` still exists; keep `tests/fixtures/hardware_ground_truth.json` as the sole ground-truth manifest.")

    truth_devices = ground_truth.get("devices", [])
    truth_rust_ids = {d["rust_device_id"] for d in truth_devices}
    truth_variants = {d["variant"] for d in truth_devices}
    truth_by_variant: dict[str, list[dict[str, Any]]] = {}
    for d in truth_devices:
        truth_by_variant.setdefault(d["variant"], []).append(d)
        ev_status = d.get("evidence_status")
        if not isinstance(ev_status, str) or not ev_status.strip():
            p13_fail.append(f"hardware_ground_truth `{d['rust_device_id']}` missing non-empty `evidence_status`.")
        fix_files = d.get("fixture_files")
        if not isinstance(fix_files, list):
            p13_fail.append(f"hardware_ground_truth `{d['rust_device_id']}` missing `fixture_files` list.")
        else:
            for rel_f in fix_files:
                if not (REPO_ROOT / rel_f).is_file():
                    p13_fail.append(f"hardware_ground_truth `{d['rust_device_id']}` references missing fixture `{rel_f}`.")

    m_rust_enum = re.search(r"pub enum DeviceId\s*\{([^}]+)\}", reg_src)
    if not m_rust_enum:
        p13_fail.append("Could not parse `pub enum DeviceId` in backend-rs/src/device_registry.rs.")
    else:
        for raw_line in m_rust_enum.group(1).splitlines():
            ident = raw_line.split("//")[0].strip().rstrip(",")
            if ident and ident not in ("GenericHandheld", "NonHandheld") and ident not in truth_rust_ids:
                p13_fail.append(f"Rust `DeviceId::{ident}` is missing from `hardware_ground_truth.json` (unverified device onboarding).")

    parsed_ts_variants: list[str] = []
    m_ts_variant = re.search(r"export type DeviceVisualVariant\s*=([^;]+);", dvp_src)
    if not m_ts_variant:
        p13_fail.append("Could not parse `export type DeviceVisualVariant` in src/deviceVisualProfile.ts.")
    else:
        parsed_ts_variants = re.findall(r'"([a-z0-9_]+)"', m_ts_variant.group(1))
        for v_match in parsed_ts_variants:
            if v_match not in ("generic_handheld", "steam_deck_dark") and v_match not in truth_variants:
                p13_fail.append(f"TS `DeviceVisualVariant` `{v_match}` is missing from `hardware_ground_truth.json`.")

    # 13.1 Cross-stack wire bitmask constant parity (Rust hid_watch.rs + gamepad_tester.rs <-> TS GamepadTesterPage.tsx / gamepadTesterState.ts / qamHardwareState.ts)
    def eval_bit_expr(expr: str) -> int | None:
        clean = expr.strip()
        if not re.fullmatch(r"(?:1(?:u32)?\s*<<\s*\d+|0x[0-9a-fA-F_]+|\d+)", clean):
            return None
        clean_py = re.sub(r"1u32\s*<<", "1 <<", clean).replace("_", "")
        return int(eval(clean_py, {"__builtins__": {}}, {}))

    rust_btn_bits: dict[str, int] = {}
    for rs_label, rs_text in (("hid_watch.rs", hw_rs_src), ("gamepad_tester.rs", gp_rs_src)):
        for bname, bexpr in re.findall(r"\b(?:pub\s+)?const\s+BTN_([A-Z0-9_]+)\s*:\s*u32\s*=\s*([^;]+);", rs_text):
            bval = eval_bit_expr(bexpr)
            if bval is None:
                p13_fail.append(f"{rs_label}: could not evaluate `BTN_{bname}` expression `{bexpr}`.")
                continue
            if bname in rust_btn_bits and rust_btn_bits[bname] != bval:
                p13_fail.append(f"Rust BTN_{bname} conflict between hid_watch.rs ({rust_btn_bits[bname]}) and {rs_label} ({bval}).")
            rust_btn_bits[bname] = bval

    # Verify u16 evdev keycode constants shared between gamepad_tester.rs and hid_watch.rs never drift
    gp_evdev_u16 = {
        k: eval_bit_expr(v)
        for k, v in re.findall(r"\bconst\s+BTN_([A-Z0-9_]+)\s*:\s*u16\s*=\s*([^;]+);", gp_rs_src)
    }
    hw_evdev_u16 = {
        k[:-4] if k.endswith("_U16") else k: eval_bit_expr(v)
        for k, v in re.findall(r"\bconst\s+BTN_([A-Z0-9_]+)\s*:\s*u16\s*=\s*([^;]+);", hw_rs_src)
    }
    for ek, ev in hw_evdev_u16.items():
        if ek in gp_evdev_u16 and gp_evdev_u16[ek] != ev:
            p13_fail.append(f"Linux evdev keycode BTN_{ek} mismatch: gamepad_tester.rs={gp_evdev_u16[ek]} vs hid_watch.rs={ev}.")

    # Verify gamepad_tester.rs re-exports/imports every hid_watch u32 BTN_* constant
    m_reexport = re.search(r"hid_watch::\{([^}]+)\}", gp_rs_src)
    reexported_btns = set(re.findall(r"\bBTN_([A-Z0-9_]+)\b", m_reexport.group(1))) if m_reexport else set()
    gp_own_btns = set(re.findall(r"\b(?:pub\s+)?const\s+BTN_([A-Z0-9_]+)\s*:\s*u32\b", gp_rs_src))
    if (reexported_btns | gp_own_btns) != set(rust_btn_bits.keys()):
        missing_gp = sorted(set(rust_btn_bits.keys()) - (reexported_btns | gp_own_btns))
        p13_fail.append(f"backend-rs/src/gamepad_tester.rs is missing u32 BTN_* visibility for {missing_gp}.")

    def parse_ts_bit_table(src_text: str, const_name: str, file_label: str) -> dict[str, int]:
        out: dict[str, int] = {}
        m_obj = re.search(rf"export const {const_name}\s*=\s*\{{([^}}]+)\}}", src_text)
        if not m_obj:
            p13_fail.append(f"Could not parse `export const {const_name}` in {file_label}.")
            return out
        for k, expr in re.findall(r"\b([A-Z0-9_]+):\s*([^,\n}]+)", m_obj.group(1)):
            val = eval_bit_expr(expr)
            if val is None:
                p13_fail.append(f"{file_label} `{const_name}.{k}` uses non-literal bitmask `{expr.strip()}`.")
                continue
            out[k] = val
        return out

    gt_hid_bits = parse_ts_bit_table(gt_src, "HID_BTN", "src/GamepadTesterPage.tsx")
    qam_hid_bits = parse_ts_bit_table(qhs_src, "HID_BTN", "src/qamHardwareState.ts")
    gp_state_bits = parse_ts_bit_table(gts_src, "GAMEPAD_BTN", "src/gamepadTesterState.ts")

    if not rust_btn_bits or not gt_hid_bits:
        p13_fail.append("Empty Rust BTN_* or GamepadTesterPage.tsx HID_BTN bitmask table.")
    else:
        seen_bit_vals: dict[int, str] = {}
        for bname, bval in sorted(rust_btn_bits.items()):
            if bval <= 0 or (bval & (bval - 1)) != 0:
                p13_fail.append(f"Rust `BTN_{bname}` ({bval:#x}) must be a positive single-bit power of two.")
            if bval in seen_bit_vals:
                p13_fail.append(f"Rust bitmask collision: `BTN_{bname}` and `BTN_{seen_bit_vals[bval]}` both use {bval:#x}.")
            seen_bit_vals[bval] = bname

        if set(rust_btn_bits.keys()) != set(gt_hid_bits.keys()):
            only_rs = sorted(set(rust_btn_bits.keys()) - set(gt_hid_bits.keys()))
            only_ts = sorted(set(gt_hid_bits.keys()) - set(rust_btn_bits.keys()))
            p13_fail.append(f"Rust BTN_* vs GamepadTesterPage.tsx HID_BTN key mismatch: only_rust={only_rs}, only_ts={only_ts}.")
        for k, rval in sorted(rust_btn_bits.items()):
            tval = gt_hid_bits.get(k)
            if tval != rval:
                p13_fail.append(f"Cross-stack bit mismatch for `{k}`: Rust BTN_{k}={rval:#x} vs GamepadTesterPage.tsx HID_BTN.{k}={tval!r}.")
            if gp_state_bits.get(k) != rval:
                p13_fail.append(f"Cross-stack bit mismatch for `{k}`: Rust BTN_{k}={rval:#x} vs gamepadTesterState.ts GAMEPAD_BTN.{k}={gp_state_bits.get(k)!r}.")
        for k, qval in sorted(qam_hid_bits.items()):
            if rust_btn_bits.get(k) != qval:
                p13_fail.append(f"Cross-stack bit mismatch for `{k}`: qamHardwareState.ts HID_BTN.{k}={qval:#x} vs Rust={rust_btn_bits.get(k)!r}.")

    # 13.2 Zero dead `auxBtn` primitives & mandatory JSX wiring to `sysButtonLayout`
    for aux_m in re.finditer(r"auxBtn:\s*\{([^}]+)\}", gt_src):
        body = aux_m.group(1)
        if not re.search(r"\bbit:\s*HID_BTN\.[A-Z0-9_]+", body):
            p13_fail.append(f"GamepadTesterPage.tsx defines dead `auxBtn` without `bit: HID_BTN.<NAME>`: `{{{body.strip()}}}`.")
    if re.search(r"bp\.auxBtn\.bit\s*\?", gt_src):
        p13_fail.append("GamepadTesterPage.tsx still contains dead `bp.auxBtn.bit ?` fallback branch.")

    for sys_k in ("VIEW", "MENU", "STEAM", "QAM"):
        if f'<g data-btn="{sys_k}" className={{btnCls(STEAM_DECK_SYS_BUTTON_LAYOUT.{sys_k})}}>' not in gt_src:
            p13_fail.append(f"GamepadTesterPage.tsx Steam Deck SVG must bind `{sys_k}` via `STEAM_DECK_SYS_BUTTON_LAYOUT.{sys_k}`.")
        if f'<g data-btn="{sys_k}" className={{btnCls(bp.sysButtonLayout.{sys_k})}}>' not in gt_src:
            p13_fail.append(f"GamepadTesterPage.tsx handheld_pc SVG must bind `{sys_k}` via `bp.sysButtonLayout.{sys_k}`.")
    if '<g data-btn={bp.auxBtn.label} className={btnCls(bp.auxBtn.bit)}>' not in gt_src:
        p13_fail.append("GamepadTesterPage.tsx handheld_pc SVG must bind `bp.auxBtn` via `btnCls(bp.auxBtn.bit)`.")

    # 13.3 Extract per-variant interactive button bindings & static silkscreens, verify 1<<bit bijection & backend reachability
    # Extract default (`generic_handheld`) CAD block as well as named cases
    all_cad_blocks = dict(cad_blocks)
    m_default_blk = re.search(r'default:\s*return\s*\{[\s\S]*?id:\s*"generic_handheld"[\s\S]*?\};', gt_src)
    if m_default_blk:
        all_cad_blocks["generic_handheld"] = m_default_blk.group(0)
    else:
        p13_fail.append("GamepadTesterPage.tsx missing `default:` `generic_handheld` CAD blueprint block.")

    # Parse Steam Deck sysButtonLayout + interactive buttons from Deck SVG branch
    m_deck_sys = re.search(r"export const STEAM_DECK_SYS_BUTTON_LAYOUT\s*=\s*\{([^}]+)\}", gt_src)
    deck_sys_map: dict[str, str] = {}
    if not m_deck_sys:
        p13_fail.append("GamepadTesterPage.tsx missing `STEAM_DECK_SYS_BUTTON_LAYOUT`.")
    else:
        for role, rhs in re.findall(r"\b([A-Z0-9_]+):\s*HID_BTN\.([A-Z0-9_]+)", m_deck_sys.group(1)):
            deck_sys_map[role] = rhs

    # Parse backend chord-supported models directly from Rust gamepad_tester.rs & hid_watch.rs
    backend_cc_models: set[str] = set()
    if "fold_xbox_ally_cc_chord(" in hw_rs_src and "fold_xbox_ally_cc_chord(" in gp_rs_src and "BTN_CC" in hw_rs_src:
        m_cc_match = re.search(
            r"is_xbox_ally\s*=\s*matches!\(\s*dev\.handheld_model\.as_deref\(\),\s*Some\(([^)]+)\)\s*\)",
            gp_rs_src,
        )
        if m_cc_match:
            backend_cc_models.update(re.findall(r'"([a-z0-9_]+)"', m_cc_match.group(1)))

    # Parse standard face/dpad/shoulder/stick/rear bindings directly from GamepadTesterPage.tsx handheld & deck SVG templates
    m_deck_branch = re.search(r'if \(isDeck\) \{([\s\S]*?)\n  \}\n\n  if \(device\.kind === "handheld_pc"\)', gt_src)
    deck_branch_src = m_deck_branch.group(1) if m_deck_branch else ""
    deck_direct_pairs = re.findall(r'data-btn="([A-Z0-9_]+)"\s+className=\{btnCls\(HID_BTN\.([A-Z0-9_]+)\)\}', deck_branch_src)
    deck_tuple_pairs = re.findall(r'\["([A-Z0-9_]+)",\s*HID_BTN\.([A-Z0-9_]+)', deck_branch_src)

    m_hh_branch = re.search(r'if \(device\.kind === "handheld_pc"\) \{([\s\S]*?)\n  \}\n\n  if \(device\.kind === "dualsense"', gt_src)
    hh_branch_src = m_hh_branch.group(1) if m_hh_branch else ""
    hh_direct_pairs = re.findall(r'data-btn="([A-Z0-9_]+)"\s+className=\{btnCls\(HID_BTN\.([A-Z0-9_]+)\)\}', hh_branch_src)
    hh_tuple_pairs = re.findall(r'\["([A-Z0-9_]+)",\s*HID_BTN\.([A-Z0-9_]+)', hh_branch_src)

    variants_to_verify = parsed_ts_variants or [
        "steam_deck", "steam_deck_dark", "msi_claw_a1m", "msi_claw_8",
        "rog_ally", "rog_ally_x", "rog_xbox_ally_x", "rog_xbox_ally",
        "legion_go", "legion_go_s", "zotac_zone", "ayaneo_next", "generic_handheld",
    ]

    for variant in variants_to_verify:
        variant_buttons: list[tuple[str, str, int]] = []  # (logical_btn_id, hid_const_name, bitmask)
        t_entries = truth_by_variant.get(variant, [])
        if variant in ("steam_deck", "steam_deck_dark"):
            for btn_id, hid_name in deck_direct_pairs + deck_tuple_pairs:
                if hid_name in gt_hid_bits:
                    variant_buttons.append((btn_id, hid_name, gt_hid_bits[hid_name]))
            for sys_id in ("VIEW", "MENU", "STEAM", "QAM"):
                rhs = deck_sys_map.get(sys_id)
                if not rhs or rhs not in gt_hid_bits:
                    p13_fail.append(f"Variant `{variant}` missing valid `STEAM_DECK_SYS_BUTTON_LAYOUT.{sys_id}` binding.")
                else:
                    variant_buttons.append((sys_id, rhs, gt_hid_bits[rhs]))
        else:
            blk = all_cad_blocks.get(variant)
            if not blk:
                p13_fail.append(f"GamepadTesterPage.tsx missing CAD blueprint block for variant `{variant}`.")
                continue

            m_sys = re.search(r"sysButtonLayout:\s*\{([^}]+)\}", blk)
            if not m_sys:
                p13_fail.append(f"GamepadTesterPage.tsx `{variant}` missing explicit `sysButtonLayout` record.")
                continue
            sys_pairs = dict(re.findall(r"\b([A-Z0-9_]+):\s*HID_BTN\.([A-Z0-9_]+)", m_sys.group(1)))
            for sys_id in ("VIEW", "MENU", "STEAM", "QAM"):
                rhs = sys_pairs.get(sys_id)
                if not rhs or rhs not in gt_hid_bits:
                    p13_fail.append(f"GamepadTesterPage.tsx `{variant}` `sysButtonLayout` missing `HID_BTN.*` for `{sys_id}`.")
                else:
                    # On AYANEO NEXT, QAM is only active when capabilities.qam_button is true; still its sysButtonLayout binding must map to QAM without collision
                    variant_buttons.append((sys_id, rhs, gt_hid_bits[rhs]))

            for btn_id, hid_name in hh_direct_pairs + hh_tuple_pairs:
                if hid_name in gt_hid_bits:
                    variant_buttons.append((btn_id, hid_name, gt_hid_bits[hid_name]))

            # Rear paddles based on ground-truth rear_button_count (default 2 for generic_handheld)
            rear_cnt = t_entries[0]["rear_button_count"] if t_entries else 2
            if rear_cnt == 2:
                variant_buttons.append(("L4", "L4", gt_hid_bits.get("L4", 0)))
                variant_buttons.append(("R4", "R4", gt_hid_bits.get("R4", 0)))
            elif rear_cnt == 4:
                for rk in ("L4", "L5", "R4", "R5"):
                    variant_buttons.append((rk, rk, gt_hid_bits.get(rk, 0)))

            # Auxiliary interactive button(s) & backend reachability check
            aux_m = re.search(r"auxBtn:\s*\{([^}]+)\}", blk)
            if aux_m:
                aux_body = aux_m.group(1)
                m_lbl = re.search(r'\blabel:\s*"([^"]+)"', aux_body)
                m_bit = re.search(r"\bbit:\s*HID_BTN\.([A-Z0-9_]+)", aux_body)
                if not m_lbl or not m_bit:
                    p13_fail.append(f"GamepadTesterPage.tsx `{variant}` `auxBtn` must declare literal `label` and `bit: HID_BTN.<NAME>`.")
                else:
                    aux_lbl, aux_hid = m_lbl.group(1), m_bit.group(1)
                    if aux_hid not in gt_hid_bits:
                        p13_fail.append(f"GamepadTesterPage.tsx `{variant}` `auxBtn` references unknown `HID_BTN.{aux_hid}`.")
                    else:
                        variant_buttons.append((aux_lbl, aux_hid, gt_hid_bits[aux_hid]))
                    # 13.3c Backend input reachability for synthetic extended bits (e.g. HID_BTN.CC)
                    if aux_hid == "CC":
                        has_gt_chord = bool(t_entries) and all(
                            bool(te.get("requires_aux_cc")) and "Guide+North" in (te.get("handled_chords") or [])
                            for te in t_entries
                        )
                        has_rs_chord = variant in backend_cc_models
                        if not has_gt_chord or not has_rs_chord:
                            p13_fail.append(
                                f"Variant `{variant}` binds synthetic `HID_BTN.CC`, which is unreachable in backend Rust "
                                f"(ground_truth_chord={has_gt_chord}, rust_chord_folded={has_rs_chord})."
                            )
            else:
                if any(te.get("requires_aux_cc") for te in t_entries):
                    p13_fail.append(f"Variant `{variant}` requires `HID_BTN.CC` (`requires_aux_cc=true`), but `auxBtn` is missing.")

            # Static silkscreen honesty check against hardware_ground_truth.json
            declared_silkscreens = re.findall(r'staticSilkscreens:\s*\[[^\]]*?\bid:\s*"([^"]+)"', blk)
            expected_silkscreens = t_entries[0].get("static_silkscreens", []) if (t_entries and variant != "generic_handheld") else []
            if sorted(declared_silkscreens) != sorted(expected_silkscreens):
                p13_fail.append(
                    f"Variant `{variant}` `staticSilkscreens` {declared_silkscreens} mismatches hardware_ground_truth.json {expected_silkscreens}."
                )

        # 13.2b Per-variant duplicate-bit check & exhaustive 1 << bit_index target bijection proof
        bit_owners: dict[int, list[str]] = {}
        for btn_id, hid_name, bmask in variant_buttons:
            bit_owners.setdefault(bmask, []).append(btn_id)
            expected_mask = rust_btn_bits.get(btn_id)
            if expected_mask is None:
                p13_fail.append(f"Variant `{variant}` interactive button `{btn_id}` (`HID_BTN.{hid_name}`) has no canonical Rust `BTN_{btn_id}` bit.")
            elif bmask != expected_mask:
                p13_fail.append(
                    f"Variant `{variant}` button `{btn_id}` bound to `HID_BTN.{hid_name}` ({bmask:#x}), "
                    f"expected canonical `BTN_{btn_id}` ({expected_mask:#x})."
                )

        for bmask, owners in bit_owners.items():
            if len(owners) > 1:
                p13_fail.append(f"Variant `{variant}` duplicate bitmask collision ({bmask:#x}) shared by buttons {owners}.")

        expected_active_by_bit: dict[int, str] = {}
        for btn_id, _hid_name, _bmask in variant_buttons:
            if btn_id in rust_btn_bits:
                expected_active_by_bit[rust_btn_bits[btn_id]] = btn_id

        for bit_idx in range(31):
            probe_mask = 1 << bit_idx
            hits = [btn_id for btn_id, _h, bmask in variant_buttons if (bmask & probe_mask) != 0]
            exp_btn = expected_active_by_bit.get(probe_mask)
            if exp_btn is not None:
                if hits != [exp_btn]:
                    p13_fail.append(
                        f"Variant `{variant}` 1<<{bit_idx} ({probe_mask:#x}) hit {hits}, expected unique target [`{exp_btn}`]."
                    )
            else:
                if hits:
                    p13_fail.append(
                        f"Variant `{variant}` 1<<{bit_idx} ({probe_mask:#x}) unexpectedly activated {hits} on an unbound bit."
                    )

    # 13.3d Compiled full-module Rust cross-path input, live HidWatch/GamepadTester FIFO stream & chord timing bijection
    reg_rs_src = sources.get("device_registry.rs", "")
    rust_p13_errs, rust_e2e = run_p13_rust_input_bijection_probe(reg_rs_src, hw_rs_src, gp_rs_src, truth_devices)
    p13_fail.extend(rust_p13_errs)

    # 13.3e Real React ControllerVectorStage 32-bit bijection + mounted GamepadTesterPage consuming real Rust frames
    p13_fail.extend(run_p13_svg_bijection_probe(REPO_ROOT, gt_src, truth_devices, rust_btn_bits, rust_e2e))

    # 13.4 QamHardwareStage.tsx HID_BUTTON_MAP 1 << bit_index bijection check
    qam_pairs = re.findall(r'\["([A-Z0-9_]+)",\s*HID_BTN\.([A-Z0-9_]+)\]', qam_src)
    qam_single_map = dict(qam_pairs)
    for required_sys_id in ("A", "B", "X", "Y", "DU", "DD", "DL", "DR", "L1", "R1", "L4", "L5", "R4", "R5", "VIEW", "MENU", "STEAM", "QAM", "CC"):
        mapped_const = qam_single_map.get(required_sys_id)
        if not mapped_const:
            p13_fail.append(f"QamHardwareStage.tsx HID_BUTTON_MAP missing single-bit binding for `{required_sys_id}`.")
        elif rust_btn_bits.get(mapped_const) != rust_btn_bits.get(required_sys_id):
            p13_fail.append(
                f"QamHardwareStage.tsx HID_BUTTON_MAP binds `{required_sys_id}` to `HID_BTN.{mapped_const}` instead of `HID_BTN.{required_sys_id}`."
            )
    if 'systemButtons.aux && renderSysBtn("CC", systemButtons.aux)' not in qam_src:
        p13_fail.append("QamHardwareStage.tsx must render `systemButtons.aux` bound to `CC` highlight element.")

    results.append(
        PropertyResult(
            "P13",
            "Cross-stack Rust<->TS<->SVG bit bijection, per-variant 1<<bit hit uniqueness & backend chord reachability",
            not p13_fail,
            p13_fail,
        )
    )

    return results


def load_sources(repo_root: Path) -> dict[str, Any]:
    return {
        "deviceVisualProfile.ts": (repo_root / "src/deviceVisualProfile.ts").read_text(encoding="utf-8"),
        "qamHardwareState.ts": (repo_root / "src/qamHardwareState.ts").read_text(encoding="utf-8"),
        "gamepadTesterState.ts": (repo_root / "src/gamepadTesterState.ts").read_text(encoding="utf-8"),
        "devPreview.ts": (repo_root / "src/devPreview.ts").read_text(encoding="utf-8"),
        "QamHardwareStage.tsx": (repo_root / "src/QamHardwareStage.tsx").read_text(encoding="utf-8"),
        "TemperaturePage.tsx": (repo_root / "src/TemperaturePage.tsx").read_text(encoding="utf-8"),
        "GamepadTesterPage.tsx": (repo_root / "src/GamepadTesterPage.tsx").read_text(encoding="utf-8"),
        "types.ts": (repo_root / "src/types.ts").read_text(encoding="utf-8"),
        "device_registry.rs": (repo_root / "backend-rs/src/device_registry.rs").read_text(encoding="utf-8"),
        "topology.rs": (repo_root / "backend-rs/src/topology.rs").read_text(encoding="utf-8"),
        "gamepad_tester.rs": (repo_root / "backend-rs/src/gamepad_tester.rs").read_text(encoding="utf-8"),
        "hid_watch.rs": (repo_root / "backend-rs/src/hid_watch.rs").read_text(encoding="utf-8"),
        "hardware_ground_truth.json": (repo_root / "tests/fixtures/hardware_ground_truth.json").read_text(encoding="utf-8"),
        "duplicate_docs_ground_truth_exists": (repo_root / "docs/verification/hardware_ground_truth.json").exists(),
    }


def run_ability_to_fail_proofs(
    base_ts: dict[str, Any],
    base_rust: dict[str, Any],
    base_sources: dict[str, Any],
) -> tuple[bool, list[str]]:
    logs: list[str] = []
    all_caught = True
    mutations: list[tuple[str, str, Any]] = []

    def mut_p1():
        ts_m = copy.deepcopy(base_ts)
        ts_m["records"][0]["stage"]["bounds"]["nvme"]["x"] += 2.5
        return ts_m, base_rust, base_sources
    mutations.append(("P1", "drift deriveStageModel bounds.nvme.x by +2.5u", mut_p1))

    def mut_p2():
        ts_m = copy.deepcopy(base_ts)
        for r in ts_m["records"]:
            if r["model"] == "Claw 7 AI+ A2VM":
                r["variant"] = "msi_claw_8"
        return ts_m, base_rust, base_sources
    mutations.append(("P2", "route `Claw 7 AI+ A2VM` to `msi_claw_8` via `a2vm` substring", mut_p2))

    def mut_p3():
        ts_m = copy.deepcopy(base_ts)
        for r in ts_m["records"]:
            if r["model"] == "Claw A1M":
                r["profile"]["ssd"]["x"] = 75.5
        return ts_m, base_rust, base_sources
    mutations.append(("P3", "place MSI Claw A1M rear-PCB SSD on Front-Left (x=75.5)", mut_p3))

    def mut_p4():
        ts_m = copy.deepcopy(base_ts)
        for r in ts_m["records"]:
            if r["profile"]["ssd"]["w"] > r["profile"]["ssd"]["h"]:
                r["ssdFillDir"] = "vertical"
                break
        return ts_m, base_rust, base_sources
    mutations.append(("P4", "force `vertical` bottom-to-top fill on horizontal `w > h` SSD", mut_p4))

    def mut_p5():
        ts_m = copy.deepcopy(base_ts)
        for r in ts_m["records"]:
            if r["profile"]["variant"] == "rog_ally":
                r["profile"]["powerVeins"]["batteryToApuPath"] = "M 148 68.8 L 148 44.4"
        return ts_m, base_rust, base_sources
    mutations.append(("P5", "route `batteryToApuPath` straight through `ramChips` at x=148", mut_p5))

    def mut_p6():
        rs_m = copy.deepcopy(base_rust)
        for idx, (_v, prod, *_rest) in enumerate(RUST_DMI_MATRIX):
            if prod == "83N0":
                rs_m["dmi"][idx] = {
                    "model": "generic_handheld",
                    "display_name": "Legion Go S Controller",
                    "default_rear_paddles": 2,
                    "has_native_touchpad": False,
                    "has_dual_trackpads": False,
                }
        return base_ts, rs_m, base_sources
    mutations.append(("P6", "misclassify Lenovo `83N0` (Legion Go 2) as 2-paddle touchpad-less `Legion Go S`", mut_p6))

    def mut_p7():
        ts_m = copy.deepcopy(base_ts)
        ts_m["locales"]["zh-cn"]["dev.traitClawA1m"] = "MS-1T41 · 双 29 叶 HyperFlow 风扇 · 53Wh"
        return ts_m, base_rust, base_sources
    mutations.append(("P7", "regress `zh-cn` `dev.traitClawA1m` blade count to `29 叶`", mut_p7))

    def mut_p8():
        ts_m = copy.deepcopy(base_ts)
        for r in ts_m["records"]:
            if r["model"] == "AYANEO NEXT":
                r["profile"]["fans"][0]["rotorStyle"] = "open_airfoil"
                r["profile"]["fans"][0]["bladeCount"] = 49
        return ts_m, base_rust, base_sources
    mutations.append(("P8", "regress `AYANEO NEXT` fan to 49-blade `open_airfoil` instead of 67-blade `silver_lcp` shrouded blower", mut_p8))

    def mut_p9():
        src_m = dict(base_sources)
        src_m["QamHardwareStage.tsx"] = src_m["QamHardwareStage.tsx"] + '\n<text x="10" y="10" fontSize="2.8">ABXY</text>'
        return base_ts, base_rust, src_m
    mutations.append(("P9", "inject blurry `fontSize='2.8'` micro-text onto QAM hardware stage", mut_p9))

    def mut_p10():
        ts_m = copy.deepcopy(base_ts)
        for mr in ts_m["multiModeMatrix"]:
            if mr["model"] == "83E1" and mr["usbMode"] == "dual_dock" and mr["hasTf"]:
                mr["bounds"]["cable"] = {"x": 107.0, "y": 54.0, "w": 76.0, "h": 42.0}
                break
        return ts_m, base_rust, base_sources
    mutations.append(("P10", "widen `dual_dock` cable hit-box over Legion Go top-edge `tf` center", mut_p10))

    def mut_p11():
        ts_m = copy.deepcopy(base_ts)
        for mr in ts_m["multiModeMatrix"]:
            if mr["model"] == "RC73YA" and mr["usbMode"] == "handheld" and mr["hasTf"]:
                mr["focusGraph"]["tf"]["right"] = "tf"
                break
        return ts_m, base_rust, base_sources
    mutations.append(("P11", "lock `tf` --right--> `tf` dead-end on ROG Xbox Ally despite `fan2` in 45° cone", mut_p11))

    def mut_p12():
        ts_m = copy.deepcopy(base_ts)
        for r in ts_m["records"]:
            if r["model"] == "ROG Xbox Ally X RC73XA":
                sb = r["profile"]["hidLayout"]["systemButtons"]
                sb["view"]["y"], sb["aux"]["y"] = 21.6, 29.6
        return ts_m, base_rust, base_sources
    mutations.append(("P12", "invert ROG Xbox Ally X bezel polarity (place VIEW y=21.6 above CC y=29.6)", mut_p12))

    def mut_p13_swap():
        src_m = dict(base_sources)
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"].replace(
            "sysButtonLayout: { VIEW: HID_BTN.VIEW, MENU: HID_BTN.MENU, STEAM: HID_BTN.STEAM, QAM: HID_BTN.QAM }",
            "sysButtonLayout: { VIEW: HID_BTN.MENU, MENU: HID_BTN.VIEW, STEAM: HID_BTN.STEAM, QAM: HID_BTN.QAM }",
            1,
        )
        return base_ts, base_rust, src_m
    mutations.append(("P13", "swap valid `VIEW` and `MENU` `HID_BTN` bits in `msi_claw_a1m` `sysButtonLayout`", mut_p13_swap))

    def mut_p13_dup_bit():
        src_m = dict(base_sources)
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"].replace(
            'label: "CC", bit: HID_BTN.CC',
            'label: "CC", bit: HID_BTN.MENU',
            1,
        )
        return base_ts, base_rust, src_m
    mutations.append(("P13", "collide `rog_xbox_ally_x` `CC` auxBtn onto `HID_BTN.MENU`", mut_p13_dup_bit))

    def mut_p13_unbacked_cc():
        src_m = dict(base_sources)
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"].replace(
            'staticSilkscreens: [{ id: "aya_custom_key", cx: 109, cy: 36, w: 9.2, h: 4.6, rx: 2.3, lx: 109, ly: 45.2, label: "••" }],',
            'auxBtn: { cx: 109, cy: 36, w: 9.2, h: 4.6, rx: 2.3, lx: 109, ly: 45.2, label: "CC", bit: HID_BTN.CC },',
            1,
        )
        return base_ts, base_rust, src_m
    mutations.append(("P13", "bind backend-unreachable `HID_BTN.CC` onto `ayaneo_next` without chord support", mut_p13_unbacked_cc))

    def mut_p13_dead_aux():
        src_m = dict(base_sources)
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"] + '\nconst _dead = { auxBtn: { cx: 10, cy: 10, w: 8, h: 4, lx: 10, ly: 10, label: "DEAD" } };'
        return base_ts, base_rust, src_m
    mutations.append(("P13", "inject unbound dead `auxBtn` SVG primitive missing `bit: HID_BTN.*`", mut_p13_dead_aux))

    def mut_p13_ts_cc_bit19():
        src_m = dict(base_sources)
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"].replace(
            "CC: 1 << 28",
            "CC: 1 << 19",
            1,
        )
        return base_ts, base_rust, src_m
    mutations.append(("P13", "shift TS `HID_BTN.CC` from bit 28 onto bit 19 (`MENU`)", mut_p13_ts_cc_bit19))

    def mut_p13_xbox_rear_l4_to_r4():
        src_m = dict(base_sources)
        old_blk = 'if (style === "xbox") {\n    return [\n      { id: "L4", bit: HID_BTN.L4,'
        new_blk = 'if (style === "xbox") {\n    return [\n      { id: "L4", bit: HID_BTN.R4,'
        assert old_blk in src_m["GamepadTesterPage.tsx"], "xbox makeWingRear2 block not found"
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"].replace(old_blk, new_blk, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "rebind Xbox `makeWingRear2` `L4` paddle onto `HID_BTN.R4`", mut_p13_xbox_rear_l4_to_r4))

    def mut_p13_btncls_always_a():
        src_m = dict(base_sources)
        old_cls = '(buttons & bit) !== 0 ? "pt-v-btn active" : (tested & bit) !== 0 ? "pt-v-btn tested" : "pt-v-btn"'
        new_cls = '(buttons & HID_BTN.A) !== 0 ? "pt-v-btn active" : (tested & HID_BTN.A) !== 0 ? "pt-v-btn tested" : "pt-v-btn"'
        assert old_cls in src_m["GamepadTesterPage.tsx"], "btnCls expression not found"
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"].replace(old_cls, new_cls, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "corrupt SVG `btnCls` to always test `HID_BTN.A` regardless of `bit`", mut_p13_btncls_always_a))

    def mut_p13_hide_handheld_qam():
        src_m = dict(base_sources)
        assert "{hasQam && (" in src_m["GamepadTesterPage.tsx"], "hasQam SVG condition not found"
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"].replace("{hasQam && (", "{false && (", 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "suppress handheld `QAM` SVG `<g data-btn='QAM'>` rendering", mut_p13_hide_handheld_qam))

    def mut_p13_rust_cc_fold_to_menu():
        src_m = dict(base_sources)
        old_fold = "(buttons & !(BTN_STEAM | BTN_X)) | BTN_CC"
        new_fold = "(buttons & !(BTN_STEAM | BTN_X)) | BTN_MENU"
        assert old_fold in src_m["hid_watch.rs"], "fold_xbox_ally_cc_chord body not found"
        src_m["hid_watch.rs"] = src_m["hid_watch.rs"].replace(old_fold, new_fold, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "mutate Rust `fold_xbox_ally_cc_chord` output from `BTN_CC` to `BTN_MENU`", mut_p13_rust_cc_fold_to_menu))

    def mut_p13_rust_hid_watch_north_swap():
        src_m = dict(base_sources)
        old_arm = "BTN_NORTH_U16 => if is_ps { BTN_Y } else { BTN_X },\n            BTN_WEST_U16 => if is_ps { BTN_X } else { BTN_Y },"
        new_arm = "BTN_NORTH_U16 => BTN_Y,\n            BTN_WEST_U16 => BTN_X,"
        assert old_arm in src_m["hid_watch.rs"], "hid_watch BTN_NORTH_U16 arm not found"
        src_m["hid_watch.rs"] = src_m["hid_watch.rs"].replace(old_arm, new_arm, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "invert `hid_watch.rs` evdev `BTN_NORTH_U16`/`BTN_WEST_U16` mapping against `gamepad_tester.rs`", mut_p13_rust_hid_watch_north_swap))

    def mut_p13_rust_gp_north_unmapped():
        src_m = dict(base_sources)
        old_arm = "BTN_NORTH => Some(BTN_X),"
        new_arm = "BTN_NORTH => None,"
        assert old_arm in src_m["gamepad_tester.rs"], "gamepad_tester BTN_NORTH arm not found"
        src_m["gamepad_tester.rs"] = src_m["gamepad_tester.rs"].replace(old_arm, new_arm, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "drop `BTN_NORTH => Some(BTN_X)` in `gamepad_tester.rs` `evdev_button_bit`", mut_p13_rust_gp_north_unmapped))

    def mut_p13_rust_drop_xbox_ally_sibling():
        src_m = dict(base_sources)
        old_m = 'Some("rog_xbox_ally_x" | "rog_xbox_ally")'
        new_m = 'Some("rog_xbox_ally_x")'
        assert old_m in src_m["gamepad_tester.rs"], "gamepad_tester is_xbox_ally match not found"
        src_m["gamepad_tester.rs"] = src_m["gamepad_tester.rs"].replace(old_m, new_m, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "drop `rog_xbox_ally` from `gamepad_tester.rs` `is_xbox_ally` chord branch", mut_p13_rust_drop_xbox_ally_sibling))

    def mut_p13_rust_hw_drop_xbox_ally_sibling():
        src_m = dict(base_sources)
        old_m = "| crate::device_registry::DeviceId::RogXboxAlly"
        assert old_m in src_m["hid_watch.rs"], "hid_watch RogXboxAlly match arm not found"
        src_m["hid_watch.rs"] = src_m["hid_watch.rs"].replace(old_m, "", 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "drop `DeviceId::RogXboxAlly` from `hid_watch.rs` `is_xbox_ally` chord branch", mut_p13_rust_hw_drop_xbox_ally_sibling))

    def mut_p13_ps_regression():
        src_m = dict(base_sources)
        old_arm = "BTN_NORTH_U16 => if is_ps { BTN_Y } else { BTN_X },\n            BTN_WEST_U16 => if is_ps { BTN_X } else { BTN_Y },"
        new_arm = "BTN_NORTH_U16 => BTN_X,\n            BTN_WEST_U16 => BTN_Y,"
        assert old_arm in src_m["hid_watch.rs"], "hid_watch PlayStation arm not found"
        src_m["hid_watch.rs"] = src_m["hid_watch.rs"].replace(old_arm, new_arm, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "regress `hid_watch.rs` PlayStation DualSense/DualShock `BTN_NORTH`/`BTN_WEST` override", mut_p13_ps_regression))

    def mut_p13_hw_evdev_force_false():
        src_m = dict(base_sources)
        old_call = "is_xbox_ally_evdev,"
        assert old_call in src_m["hid_watch.rs"], "is_xbox_ally_evdev arg not found"
        src_m["hid_watch.rs"] = src_m["hid_watch.rs"].replace(old_call, "false,", 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "pass `false` to `run_evdev_watch_loop_for_device` in `HidWatchService::set_enabled`", mut_p13_hw_evdev_force_false))

    def mut_p13_gp_emit_unfolded_frame():
        src_m = dict(base_sources)
        old_emit = "emit(out_frame.to_json());"
        assert old_emit in src_m["gamepad_tester.rs"], "emit(out_frame.to_json()) not found"
        src_m["gamepad_tester.rs"] = src_m["gamepad_tester.rs"].replace(old_emit, "emit(frame.to_json());", 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "emit raw unfolded `frame.to_json()` instead of `out_frame.to_json()` in `run_evdev_stream`", mut_p13_gp_emit_unfolded_frame))

    def mut_p13_hw_hidraw_force_false():
        src_m = dict(base_sources)
        old_call = "run_watch_loop_guarded(\n                    &dev_path,\n                    &stop,\n                    is_xbox_ally,"
        new_call = "run_watch_loop_guarded(\n                    &dev_path,\n                    &stop,\n                    false,"
        assert old_call in src_m["hid_watch.rs"], "run_watch_loop_guarded call not found"
        src_m["hid_watch.rs"] = src_m["hid_watch.rs"].replace(old_call, new_call, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "disable `is_xbox_ally` on `HidWatchService` hidraw startup path", mut_p13_hw_hidraw_force_false))

    def mut_p13_gp_hidraw_drop_sibling_only():
        src_m = dict(base_sources)
        old_blk = 'dev_thread.handheld_model.as_deref(),\n                        Some("rog_xbox_ally_x" | "rog_xbox_ally")'
        new_blk = 'dev_thread.handheld_model.as_deref(),\n                        Some("rog_xbox_ally_x")'
        assert old_blk in src_m["gamepad_tester.rs"], "dev_thread hidraw is_xbox_ally block not found"
        src_m["gamepad_tester.rs"] = src_m["gamepad_tester.rs"].replace(old_blk, new_blk, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "delete `rog_xbox_ally` ONLY from `GamepadTesterService::set_active` hidraw branch", mut_p13_gp_hidraw_drop_sibling_only))

    def mut_p13_hidraw_x_to_y():
        src_m = dict(base_sources)
        old_line = "if (lo & 0x0000_0040) != 0 { buttons |= BTN_X; }"
        new_line = "if (lo & 0x0000_0040) != 0 { buttons |= BTN_Y; }"
        assert old_line in src_m["gamepad_tester.rs"], "parse_deck_raw_report X bit line not found"
        src_m["gamepad_tester.rs"] = src_m["gamepad_tester.rs"].replace(old_line, new_line, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "mis-map raw Deck hidraw report `0x0000_0040` (`X`) to `BTN_Y` in `gamepad_tester.rs`", mut_p13_hidraw_x_to_y))

    def mut_p13_hw_hidraw_x_to_y():
        src_m = dict(base_sources)
        old_line = "if (lo & 0x0000_0040) != 0 { buttons |= BTN_X; }"
        new_line = "if (lo & 0x0000_0040) != 0 { buttons |= BTN_Y; }"
        assert old_line in src_m["hid_watch.rs"], "hid_watch parse_deck_report_filtered X bit line not found"
        src_m["hid_watch.rs"] = src_m["hid_watch.rs"].replace(old_line, new_line, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "mis-map raw Deck hidraw report `0x0000_0040` (`X`) to `BTN_Y` in `hid_watch.rs`", mut_p13_hw_hidraw_x_to_y))

    def mut_p13_cc_non_overlap_window_fold():
        src_m = dict(base_sources)
        old_out = "out_frame.buttons_latch = buttons_latch | folded_now;"
        assert old_out in src_m["gamepad_tester.rs"]
        src_m["gamepad_tester.rs"] = src_m["gamepad_tester.rs"].replace(
            old_out,
            "out_frame.buttons_latch = fold_xbox_ally_cc_chord(buttons_latch | folded_now, is_xbox_ally);",
            1,
        )
        return base_ts, base_rust, src_m
    mutations.append(("P13", "fold emit-window bitwise-OR into `BTN_CC` across non-overlapping sequential Guide then X taps", mut_p13_cc_non_overlap_window_fold))

    def mut_p13_page_mask_out_cc():
        src_m = dict(base_sources)
        old_prop = "buttons={liveButtons}"
        assert old_prop in src_m["GamepadTesterPage.tsx"], "buttons={liveButtons} prop not found"
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"].replace(old_prop, "buttons={liveButtons & ~HID_BTN.CC}", 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "mask out `HID_BTN.CC` in production `GamepadTesterPage` before passing `buttons` to `ControllerVectorStage`", mut_p13_page_mask_out_cc))

    def mut_p13_hide_qam_only_on_xbox_zero_rear():
        src_m = dict(base_sources)
        old_qam = "const hasQam = Boolean(device.capabilities.qam_button);"
        new_qam = 'const hasQam = Boolean(device.capabilities.qam_button) && !(device.handheld_model === "rog_xbox_ally_x" && rearCount === 0);'
        assert old_qam in src_m["GamepadTesterPage.tsx"], "hasQam definition not found"
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"].replace(old_qam, new_qam, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "hide `QAM` ONLY on `rog_xbox_ally_x` 0-paddle evdev fallback capability profile", mut_p13_hide_qam_only_on_xbox_zero_rear))

    def mut_p13_silkscreen_tested_cc():
        src_m = dict(base_sources)
        old_silk = 'data-static-silkscreen={sk.id} className="pt-v-static-silkscreen"'
        new_silk = 'data-static-silkscreen={sk.id} className={(tested & HID_BTN.CC) !== 0 ? "pt-v-btn tested" : "pt-v-static-silkscreen"}'
        assert old_silk in src_m["GamepadTesterPage.tsx"], "static silkscreen className not found"
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"].replace(old_silk, new_silk, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "highlight AYANEO static silkscreen as `pt-v-btn tested` when `tested` has `HID_BTN.CC`", mut_p13_silkscreen_tested_cc))

    # C3-04 mandatory real-source mutations (all 5 from Astra C3-04) + C3-01..C3-03 real-source mutations:
    def mut_p13_c304_gp_hidraw_qam_to_menu():
        src_m = dict(base_sources)
        old_line = "if (hi & 0x0004_0000) != 0 { buttons |= BTN_QAM; }"
        new_line = "if (hi & 0x0004_0000) != 0 { buttons |= BTN_MENU; }"
        assert old_line in src_m["gamepad_tester.rs"], "gamepad_tester hidraw QAM line not found"
        src_m["gamepad_tester.rs"] = src_m["gamepad_tester.rs"].replace(old_line, new_line, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "mutate `gamepad_tester.rs` hidraw `QAM` (`0x0004_0000`) to `BTN_MENU`", mut_p13_c304_gp_hidraw_qam_to_menu))

    def mut_p13_c304_hw_hidraw_l4_to_r4():
        src_m = dict(base_sources)
        old_line = "if (hi & 0x0000_0200) != 0 { buttons |= BTN_L4; }"
        new_line = "if (hi & 0x0000_0200) != 0 { buttons |= BTN_R4; }"
        assert old_line in src_m["hid_watch.rs"], "hid_watch hidraw L4 line not found"
        src_m["hid_watch.rs"] = src_m["hid_watch.rs"].replace(old_line, new_line, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "mutate `hid_watch.rs` hidraw `L4` (`0x0000_0200`) to `BTN_R4`", mut_p13_c304_hw_hidraw_l4_to_r4))

    def mut_p13_c304_page_mask_out_view():
        src_m = dict(base_sources)
        old_prop = "buttons={liveButtons}"
        assert old_prop in src_m["GamepadTesterPage.tsx"], "buttons={liveButtons} prop not found"
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"].replace(old_prop, "buttons={liveButtons & ~HID_BTN.VIEW}", 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "mask out `HID_BTN.VIEW` in production `GamepadTesterPage` before `ControllerVectorStage`", mut_p13_c304_page_mask_out_view))

    def mut_p13_c304_page_mask_base_xbox_ally_hidraw_cc():
        src_m = dict(base_sources)
        old_prop = "buttons={liveButtons}"
        new_prop = 'buttons={(activeDevice?.handheld_model === "rog_xbox_ally" && activeDevice?.id.startsWith("deck:")) ? (liveButtons & ~HID_BTN.CC) : liveButtons}'
        assert old_prop in src_m["GamepadTesterPage.tsx"], "buttons={liveButtons} prop not found"
        src_m["GamepadTesterPage.tsx"] = src_m["GamepadTesterPage.tsx"].replace(old_prop, new_prop, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "mask out `HID_BTN.CC` ONLY for base `rog_xbox_ally` on `deck:*` hidraw in `GamepadTesterPage`", mut_p13_c304_page_mask_base_xbox_ally_hidraw_cc))

    def mut_p13_c304_deck_stream_drop_release_frames():
        src_m = dict(base_sources)
        old_emit = "emit(latest.to_json());"
        new_emit = "if latest.buttons != 0 { emit(latest.to_json()); }"
        assert old_emit in src_m["gamepad_tester.rs"], "run_deck_stream emit(latest.to_json()) not found"
        src_m["gamepad_tester.rs"] = src_m["gamepad_tester.rs"].replace(old_emit, new_emit, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "drop all `buttons == 0` release frames in `gamepad_tester.rs` `run_deck_stream`", mut_p13_c304_deck_stream_drop_release_frames))

    def mut_p13_c301_unconditional_evdev_qam_true():
        src_m = dict(base_sources)
        old_qam = "builtin.capabilities.qam_button =\n                parse_cap_bit(&builtin_key_mask, BTN_TRIGGER_HAPPY5 as usize);"
        new_qam = "builtin.capabilities.qam_button = true;"
        assert old_qam in src_m["gamepad_tester.rs"], "builtin qam_button parse_cap_bit not found"
        src_m["gamepad_tester.rs"] = src_m["gamepad_tester.rs"].replace(old_qam, new_qam, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "unconditionally advertise `qam_button = true` on `evdev` fallback lacking `0x2c4`", mut_p13_c301_unconditional_evdev_qam_true))

    def mut_p13_c301_drop_share_key_record():
        src_m = dict(base_sources)
        old_arm = "BTN_TRIGGER_HAPPY5 => Some(BTN_QAM),"
        new_arm = "BTN_TRIGGER_HAPPY5 => Some(BTN_QAM),\n                    KEY_RECORD | KEY_SYSRQ => None,"
        assert old_arm in src_m["gamepad_tester.rs"], "handheld_pc BTN_TRIGGER_HAPPY5 arm not found"
        src_m["gamepad_tester.rs"] = src_m["gamepad_tester.rs"].replace(old_arm, new_arm, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "regress `KEY_RECORD | KEY_SYSRQ => None` on `handheld_pc` while advertising `share_button=true`", mut_p13_c301_drop_share_key_record))

    def mut_p13_c302a_drop_hat_fast_tap_only():
        src_m = dict(base_sources)
        old_latch = "main_syn_latch |= main_working.buttons & !prev_buttons;"
        new_latch = "if ev.kind == EV_KEY { main_syn_latch |= main_working.buttons & !prev_buttons; }"
        assert old_latch in src_m["gamepad_tester.rs"], "main_syn_latch newly_pressed line not found"
        src_m["gamepad_tester.rs"] = src_m["gamepad_tester.rs"].replace(old_latch, new_latch, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "drop `EV_ABS` (`ABS_HAT0X`/`ABS_HAT0Y`) short-press latching in `run_evdev_stream` while keeping `SYN_REPORT` chord folding", mut_p13_c302a_drop_hat_fast_tap_only))

    def mut_p13_c302b_fold_cc_mid_packet_before_syn():
        src_m = dict(base_sources)
        old_latch = "main_syn_latch |= main_working.buttons & !prev_buttons;"
        new_latch = "main_syn_latch |= fold_xbox_ally_cc_chord(main_working.buttons, is_xbox_ally);"
        assert old_latch in src_m["gamepad_tester.rs"], "main_syn_latch newly_pressed line not found"
        src_m["gamepad_tester.rs"] = src_m["gamepad_tester.rs"].replace(old_latch, new_latch, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "fold `BTN_CC` mid-packet before `SYN_REPORT` so `X down -> Guide up -> SYN` false-latches `0x10000000`", mut_p13_c302b_fold_cc_mid_packet_before_syn))

    def mut_p13_c303_external_usb_misclassified_handheld():
        src_m = dict(base_sources)
        old_ret = "return kind;"
        new_ret = 'if !matches!(_bustype.as_str(), "0005" | "5") && !matches!(kind.as_str(), "dualsense" | "dualshock" | "switch" | "joycon_l" | "joycon_r" | "joycon_pair" | "steam_controller") && crate::device_registry::detect_handheld_host_profile(sys_root).is_some() { return "handheld_pc".into(); }\n            return kind;'
        assert old_ret in src_m["hid_watch.rs"], "detect_evdev_controller_kind return kind not found"
        src_m["hid_watch.rs"] = src_m["hid_watch.rs"].replace(old_ret, new_ret, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "misclassify external USB gamepads as `handheld_pc` on handheld DMI hosts in `hid_watch.rs`", mut_p13_c303_external_usb_misclassified_handheld))

    def mut_p13_c404_hw_hat0y_invert():
        src_m = dict(base_sources)
        old_hat = "if value < 0 {\n                    *hat_mask |= BTN_DU;"
        new_hat = "if value < 0 {\n                    *hat_mask |= BTN_DD;"
        assert old_hat in src_m["hid_watch.rs"], "hid_watch ABS_HAT0Y BTN_DU arm not found"
        src_m["hid_watch.rs"] = src_m["hid_watch.rs"].replace(old_hat, new_hat, 1)
        return base_ts, base_rust, src_m
    mutations.append(("P13", "invert `hid_watch.rs` `ABS_HAT0Y` up (`value < 0`) to `BTN_DD`", mut_p13_c404_hw_hat0y_invert))

    source_exec_count = 0
    source_static_count = 0
    probe_data_mut_count = 0
    tagged_mutations: list[tuple[str, str, str, Any]] = []
    for target_prop, desc, fn in mutations:
        _, _, src_m = fn()
        if src_m is base_sources:
            kind_tag = "PROBE-DATA"
            probe_data_mut_count += 1
        elif target_prop == "P13":
            kind_tag = "SOURCE-EXEC"
            source_exec_count += 1
        else:
            kind_tag = "SOURCE-STATIC"
            source_static_count += 1
        tagged_mutations.append((target_prop, kind_tag, desc, fn))

    logs.append(
        f"  Mutation taxonomy: {len(tagged_mutations)} total = {source_exec_count} re-compiled/executed [SOURCE-EXEC] mutations "
        f"+ {source_static_count} static source [SOURCE-STATIC] mutation + {probe_data_mut_count} [PROBE-DATA] evaluator soundness mutations"
    )

    def _eval_one(item: tuple[str, str, str, Any]) -> tuple[bool, str]:
        target_prop, kind_tag, desc, fn = item
        ts_m, rs_m, src_m = fn()
        res_map = {r.prop_id: r for r in evaluate_properties(ts_m, rs_m, src_m)}
        r = res_map[target_prop]
        if r.passed:
            return False, f"  [MISSED][{kind_tag}] {target_prop} ({desc}) unexpectedly PASSED!"
        return True, f"  [CAUGHT][{kind_tag}] {target_prop} ({desc}) -> FAILED as required: {r.failures[0]}"

    with ThreadPoolExecutor(max_workers=8) as pool:
        for caught, msg in pool.map(_eval_one, tagged_mutations):
            if not caught:
                all_caught = False
            logs.append(msg)
    return all_caught, logs


def main() -> int:
    parser = argparse.ArgumentParser(description="Formally verify Power Timeline third-party hardware rules (P1-P13).")
    parser.add_argument(
        "--prove-ability-to-fail",
        action="store_true",
        help="Also run broken variants proving every property P1..P13 fails with a concrete counterexample.",
    )
    args = parser.parse_args()

    sources = load_sources(REPO_ROOT)
    ts_data = run_ts_probe(REPO_ROOT)
    rust_data = run_rust_probe(sources["device_registry.rs"], sources["gamepad_tester.rs"], sources["topology.rs"])
    results = evaluate_properties(ts_data, rust_data, sources)

    print("=== Formal Verification: Third-Party Handheld Hardware Onboarding (P1-P13) ===")
    print(f"Scope: {len(MODEL_CORPUS)} DMI models x 2 styles ({len(ts_data['records'])} live TS evaluations) + {len(RUST_DMI_MATRIX)} live Rust DMI probes + 6 locales")
    any_failed = False
    for r in results:
        status = "PASS" if r.passed else "FAIL"
        print(f"[{status}] {r.prop_id} — {r.title}")
        if not r.passed:
            any_failed = True
            for f in r.failures[:5]:
                print(f"       counterexample: {f}")
            if len(r.failures) > 5:
                print(f"       ... and {len(r.failures) - 5} more counterexample(s)")

    if args.prove_ability_to_fail:
        print("\n=== Ability-to-Fail Proofs (--prove-ability-to-fail) ===")
        caught_all, proof_logs = run_ability_to_fail_proofs(ts_data, rust_data, sources)
        for line in proof_logs:
            print(line)
        if not caught_all:
            any_failed = True

    return 1 if any_failed else 0


if __name__ == "__main__":
    sys.exit(main())
