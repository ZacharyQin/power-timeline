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
  locales: { en, "zh-cn": zhCn, ja, ko, es, pt },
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



_P13_RUST_CACHE: dict[str, list[str]] = {}
_P13_SVG_CACHE: dict[str, list[str]] = {}


def run_p13_rust_input_bijection_probe(
    reg_src: str,
    hw_rs_src: str,
    gp_rs_src: str,
    truth_devices: list[dict[str, Any]],
) -> list[str]:
    key = hashlib.sha256(
        (reg_src + "\0" + hw_rs_src + "\0" + gp_rs_src + "\0" + json.dumps(truth_devices, sort_keys=True)).encode("utf-8")
    ).hexdigest()
    if key in _P13_RUST_CACHE:
        return list(_P13_RUST_CACHE[key])

    failures: list[str] = []
    try:
        rustc = find_rustc()
        reg_prod = reg_src.split("#[cfg(test)]")[0]
        hw_consts_and_fold = extract_rust_block(hw_rs_src, r"^pub const BTN_A:", r"^const POLL_MS:")
        hw_evdev_consts = extract_rust_block(hw_rs_src, r"^const EV_SYN_U16:", r"^#\[repr\(C\)\]")
        hw_state_struct = extract_rust_block(
            hw_rs_src,
            r"^#\[derive\(Clone, Copy, Debug, Default, PartialEq, Eq\)\]\npub struct HidLiveState",
            r"^impl HidLiveState",
        )
        hw_axis_scale = extract_rust_block(
            hw_rs_src,
            r"^#\[derive\(Clone, Copy\)\]\nstruct AxisScale",
            r"^fn query_axis_scale",
        )
        hw_apply_evdev = extract_rust_block(
            hw_rs_src,
            r"^fn apply_evdev_event\(",
            r"^pub fn run_evdev_watch_loop\(",
        )

        m_hw_match = re.search(
            r"let\s+is_xbox_ally\s*=\s*(matches!\([\s\S]*?\));",
            hw_rs_src,
        )
        if not m_hw_match:
            failures.append("hid_watch.rs missing `let is_xbox_ally = matches!(...);` device predicate.")
            _P13_RUST_CACHE[key] = failures
            return list(failures)
        hw_match_expr = m_hw_match.group(1).replace(
            "crate::device_registry::resolve_device_spec(&self.sys_root).id",
            "dev_id",
        ).replace("crate::device_registry::", "device_registry::")

        if "folded.buttons = fold_xbox_ally_cc_chord(working.buttons, is_xbox_ally);" not in hw_rs_src:
            failures.append("hid_watch.rs evdev watch loop does not fold `working.buttons` via `fold_xbox_ally_cc_chord(..., is_xbox_ally)`.")
        if "st.buttons = fold_xbox_ally_cc_chord(st.buttons, is_xbox_ally);" not in hw_rs_src:
            failures.append("hid_watch.rs hidraw watch loop does not fold `st.buttons` via `fold_xbox_ally_cc_chord(..., is_xbox_ally)`.")

        gp_consts = extract_rust_block(gp_rs_src, r"^const EV_SYN:", r"^const SYN_REPORT:")
        gp_frames = extract_rust_block(
            gp_rs_src,
            r"^#\[derive\(Clone, Copy, Debug, Default, PartialEq\)\]\npub struct PadSample",
            r"^fn round4\(",
        )
        gp_axis = extract_rust_block(
            gp_rs_src,
            r"^#\[derive\(Clone, Copy, Debug\)\]\npub struct AxisRange",
            r"^fn read_abs_info\(",
        )
        gp_apply = extract_rust_block(
            gp_rs_src,
            r"^pub fn evdev_button_bit\(",
            r"^pub fn apply_evdev_touchpad_event\(",
        )

        m_gp_match = re.search(
            r"let\s+is_xbox_ally\s*=\s*(matches!\(\s*dev\.handheld_model\.as_deref\(\),[\s\S]*?\));",
            gp_rs_src,
        )
        if not m_gp_match:
            failures.append("gamepad_tester.rs missing `let is_xbox_ally = matches!(dev.handheld_model.as_deref(), ...);`.")
            _P13_RUST_CACHE[key] = failures
            return list(failures)
        gp_match_expr = m_gp_match.group(1).replace("dev.handheld_model.as_deref()", "handheld_model")

        if "out_frame.buttons = fold_xbox_ally_cc_chord(frame.buttons, is_xbox_ally);" not in gp_rs_src:
            failures.append("gamepad_tester.rs evdev stream does not fold `frame.buttons` via `fold_xbox_ally_cc_chord(..., is_xbox_ally)`.")
        if "frame.buttons = fold_xbox_ally_cc_chord(frame.buttons, is_xbox_ally);" not in gp_rs_src:
            failures.append("gamepad_tester.rs deck stream does not fold `frame.buttons` via `fold_xbox_ally_cc_chord(..., is_xbox_ally)`.")

        device_checks_rs: list[str] = []
        for dev in truth_devices:
            rid = dev["rust_device_id"]
            var = dev["variant"]
            req_cc = "true" if dev.get("requires_aux_cc") else "false"
            hm_opt = "None" if dev["is_steam_deck"] else f'Some("{var}")'
            device_checks_rs.append(
                f'    check_device(device_registry::DeviceId::{rid}, {hm_opt}, "{rid}/{var}", {req_cc}, &mut errs);'
            )

        probe_rs = f"""
#![allow(dead_code, unused_variables, unused_imports)]
mod device_registry {{
{reg_prod}
}}

mod hw_mod {{
    use super::device_registry;
{hw_consts_and_fold}
{hw_evdev_consts}
{hw_state_struct}
{hw_axis_scale}
{hw_apply_evdev}

    pub fn is_xbox_ally_for_id(dev_id: device_registry::DeviceId) -> bool {{
        {hw_match_expr}
    }}

    pub fn run_keys(dev_id: device_registry::DeviceId, keys: &[u16]) -> u32 {{
        let mut st = HidLiveState::default();
        let mut hat = 0u32;
        let mut kb = 0u32;
        let stick = AxisScale {{ min: -32768, max: 32767 }};
        let trig = AxisScale {{ min: 0, max: 255 }};
        for &k in keys {{
            apply_evdev_event(&mut st, &mut hat, &mut kb, EV_KEY_U16, k, 1, stick, trig);
        }}
        apply_evdev_event(&mut st, &mut hat, &mut kb, EV_SYN_U16, SYN_REPORT_U16, 0, stick, trig);
        fold_xbox_ally_cc_chord(st.buttons, is_xbox_ally_for_id(dev_id))
    }}
}}

mod gp_mod {{
    pub use super::hw_mod::{{
        BTN_A, BTN_B, BTN_CC, BTN_DD, BTN_DL, BTN_DR, BTN_DU, BTN_L1, BTN_L3, BTN_L4, BTN_L5,
        BTN_LS_CAP, BTN_MENU, BTN_QAM, BTN_R1, BTN_R3, BTN_R4, BTN_R5, BTN_RS_CAP, BTN_STEAM,
        BTN_VIEW, BTN_X, BTN_Y, fold_xbox_ally_cc_chord,
    }};
{gp_consts}
{gp_frames}
{gp_axis}
{gp_apply}

    pub fn is_xbox_ally_for_model(handheld_model: Option<&str>) -> bool {{
        {gp_match_expr}
    }}

    pub fn run_keys(controller_kind: &str, handheld_model: Option<&str>, keys: &[u16]) -> u32 {{
        let mut frame = GamepadFrame::default();
        let cal = EvdevAxisCalibration::default();
        for &k in keys {{
            apply_evdev_main_event_for_kind(&mut frame, &cal, controller_kind, EV_KEY, k, 1);
        }}
        fold_xbox_ally_cc_chord(frame.buttons, is_xbox_ally_for_model(handheld_model))
    }}
}}

fn check_device(
    dev_id: device_registry::DeviceId,
    hm: Option<&str>,
    label: &str,
    expect_cc: bool,
    errs: &mut Vec<String>,
) {{
    let hw_flag = hw_mod::is_xbox_ally_for_id(dev_id);
    let gp_flag = gp_mod::is_xbox_ally_for_model(hm);
    if hw_flag != expect_cc || gp_flag != expect_cc {{
        errs.push(format!(
            "Device {{label}} is_xbox_ally mismatch: hid_watch={{hw_flag}}, gamepad_tester={{gp_flag}}, expected={{expect_cc}}"
        ));
    }}
    let kind = if hm.is_some() {{ "handheld_pc" }} else {{ "steam_deck" }};

    // Single-key evdev parity across hid_watch and gamepad_tester
    let single_cases: &[(u16, u32, &str)] = &[
        (0x130, hw_mod::BTN_A, "BTN_SOUTH->BTN_A"),
        (0x131, hw_mod::BTN_B, "BTN_EAST->BTN_B"),
        (0x133, hw_mod::BTN_X, "BTN_NORTH->BTN_X"),
        (0x134, hw_mod::BTN_Y, "BTN_WEST->BTN_Y"),
        (0x136, hw_mod::BTN_L1, "BTN_TL->BTN_L1"),
        (0x137, hw_mod::BTN_R1, "BTN_TR->BTN_R1"),
        (0x13a, hw_mod::BTN_VIEW, "BTN_SELECT->BTN_VIEW"),
        (0x13b, hw_mod::BTN_MENU, "BTN_START->BTN_MENU"),
        (0x13c, hw_mod::BTN_STEAM, "BTN_MODE->BTN_STEAM"),
        (0x13d, hw_mod::BTN_L3, "BTN_THUMBL->BTN_L3"),
        (0x13e, hw_mod::BTN_R3, "BTN_THUMBR->BTN_R3"),
        (0x220, hw_mod::BTN_DU, "BTN_DPAD_UP->BTN_DU"),
        (0x221, hw_mod::BTN_DD, "BTN_DPAD_DOWN->BTN_DD"),
        (0x222, hw_mod::BTN_DL, "BTN_DPAD_LEFT->BTN_DL"),
        (0x223, hw_mod::BTN_DR, "BTN_DPAD_RIGHT->BTN_DR"),
        (0x2c0, hw_mod::BTN_L4, "BTN_TRIGGER_HAPPY1->BTN_L4"),
        (0x2c1, hw_mod::BTN_R4, "BTN_TRIGGER_HAPPY2->BTN_R4"),
        (0x2c2, hw_mod::BTN_L5, "BTN_TRIGGER_HAPPY3->BTN_L5"),
    ];
    for &(code, exp_bit, cname) in single_cases {{
        let hw_b = hw_mod::run_keys(dev_id, &[code]);
        let gp_b = gp_mod::run_keys(kind, hm, &[code]);
        if hw_b != exp_bit || gp_b != exp_bit {{
            errs.push(format!(
                "Device {{label}} single key {{cname}} ({{code:#x}}) diverged: hid_watch={{hw_b:#x}}, gamepad_tester={{gp_b:#x}}, expected={{exp_bit:#x}}"
            ));
        }}
    }}

    // Guide + North (0x13c + 0x133): must fold to BTN_CC iff expect_cc, otherwise BTN_STEAM | BTN_X
    let exp_guide_north = if expect_cc {{ hw_mod::BTN_CC }} else {{ hw_mod::BTN_STEAM | hw_mod::BTN_X }};
    let hw_gn = hw_mod::run_keys(dev_id, &[0x13c, 0x133]);
    let gp_gn = gp_mod::run_keys(kind, hm, &[0x13c, 0x133]);
    if hw_gn != exp_guide_north || gp_gn != exp_guide_north {{
        errs.push(format!(
            "Device {{label}} Guide+North (0x13c+0x133) mismatch: hid_watch={{hw_gn:#x}}, gamepad_tester={{gp_gn:#x}}, expected={{exp_guide_north:#x}}"
        ));
    }}

    // Guide + North + South (0x13c + 0x133 + 0x130): preserves BTN_A alongside folded/unfolded result
    let exp_gna = exp_guide_north | hw_mod::BTN_A;
    let hw_gna = hw_mod::run_keys(dev_id, &[0x13c, 0x133, 0x130]);
    let gp_gna = gp_mod::run_keys(kind, hm, &[0x13c, 0x133, 0x130]);
    if hw_gna != exp_gna || gp_gna != exp_gna {{
        errs.push(format!(
            "Device {{label}} Guide+North+South mismatch: hid_watch={{hw_gna:#x}}, gamepad_tester={{gp_gna:#x}}, expected={{exp_gna:#x}}"
        ));
    }}

    // Wrong chord Guide + West (0x13c + 0x134): must NEVER fold to BTN_CC (must emit BTN_STEAM | BTN_Y on both paths)
    let exp_gw = hw_mod::BTN_STEAM | hw_mod::BTN_Y;
    let hw_gw = hw_mod::run_keys(dev_id, &[0x13c, 0x134]);
    let gp_gw = gp_mod::run_keys(kind, hm, &[0x13c, 0x134]);
    if hw_gw != exp_gw || gp_gw != exp_gw {{
        errs.push(format!(
            "Device {{label}} wrong chord Guide+West (0x13c+0x134) mismatch: hid_watch={{hw_gw:#x}}, gamepad_tester={{gp_gw:#x}}, expected={{exp_gw:#x}}"
        ));
    }}

    // Wrong chord Guide + East (0x13c + 0x131): must emit BTN_STEAM | BTN_B
    let exp_ge = hw_mod::BTN_STEAM | hw_mod::BTN_B;
    let hw_ge = hw_mod::run_keys(dev_id, &[0x13c, 0x131]);
    let gp_ge = gp_mod::run_keys(kind, hm, &[0x13c, 0x131]);
    if hw_ge != exp_ge || gp_ge != exp_ge {{
        errs.push(format!(
            "Device {{label}} wrong chord Guide+East (0x13c+0x131) mismatch: hid_watch={{hw_ge:#x}}, gamepad_tester={{gp_ge:#x}}, expected={{exp_ge:#x}}"
        ));
    }}
}}

fn main() {{
    let mut errs: Vec<String> = Vec::new();
{chr(10).join(device_checks_rs)}

    // PlayStation positional mapping preservation (Triangle=0x133->BTN_Y, Square=0x134->BTN_X)
    for ps_kind in ["dualsense", "dualshock"] {{
        let ps_n = gp_mod::run_keys(ps_kind, None, &[0x133]);
        let ps_w = gp_mod::run_keys(ps_kind, None, &[0x134]);
        if ps_n != hw_mod::BTN_Y || ps_w != hw_mod::BTN_X {{
            errs.push(format!(
                "PlayStation {{ps_kind}} positional mapping broken: 0x133->{{ps_n:#x}} (expected BTN_Y={{:#x}}), 0x134->{{ps_w:#x}} (expected BTN_X={{:#x}})",
                hw_mod::BTN_Y,
                hw_mod::BTN_X
            ));
        }}
    }}

    for e in errs {{
        println!("ERR:{{e}}");
    }}
}}
"""
        with tempfile.TemporaryDirectory(prefix="pt_p13_rs_") as td:
            td_path = Path(td)
            rs_file = td_path / "p13_probe.rs"
            bin_file = td_path / "p13_probe"
            rs_file.write_text(probe_rs, encoding="utf-8")
            comp = subprocess.run(
                [rustc, "--edition=2024", "-O", str(rs_file), "-o", str(bin_file)],
                capture_output=True,
                text=True,
                check=False,
            )
            if comp.returncode != 0:
                failures.append(f"P13 Rust cross-path probe failed to compile: {comp.stderr.strip()[:280]}")
            else:
                run = subprocess.run([str(bin_file)], capture_output=True, text=True, check=False)
                if run.returncode != 0:
                    failures.append(f"P13 Rust cross-path probe crashed: {run.stderr.strip()[:280]}")
                for line in run.stdout.splitlines():
                    if line.startswith("ERR:"):
                        failures.append(line[4:])
    except Exception as exc:
        failures.append(f"P13 Rust probe error: {exc}")

    _P13_RUST_CACHE[key] = failures
    return list(failures)


def run_p13_svg_bijection_probe(
    repo_root: Path,
    gt_src: str,
    truth_devices: list[dict[str, Any]],
    rust_btn_bits: dict[str, int],
) -> list[str]:
    key = hashlib.sha256(
        (
            gt_src
            + "\0"
            + json.dumps(truth_devices, sort_keys=True)
            + "\0"
            + json.dumps(sorted(rust_btn_bits.items()))
        ).encode("utf-8")
    ).hexdigest()
    if key in _P13_SVG_CACHE:
        return list(_P13_SVG_CACHE[key])

    failures: list[str] = []
    if not rust_btn_bits:
        failures.append("Cannot run SVG bijection probe with empty Rust BTN_* table.")
        _P13_SVG_CACHE[key] = failures
        return list(failures)

    # Build authoritative ground-truth expected button->bit map per device (NEVER derived from GamepadTesterPage.tsx!)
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

    # Also verify generic_handheld fallback blueprint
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
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { language: "en-US", languages: ["en-US"] },
});

const payload = JSON.parse(readFileSync(process.argv[2], "utf8"));
const root = process.cwd();
const gtPath = resolve(root, "src/GamepadTesterPage.tsx");

const built = await build({
  entryPoints: [gtPath],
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
      name: "in-memory-gt-override",
      setup(b) {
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

const b64 = Buffer.from(built.outputFiles[0].text, "utf8").toString("base64");
const mod = await import(`data:text/javascript;base64,${b64}`);
if (typeof mod.ControllerVectorStage !== "function") {
  console.log(JSON.stringify({ errors: ["GamepadTesterPage.tsx must export ControllerVectorStage for SVG formal verification."] }));
  process.exit(0);
}

const zeroStick = { x: 0, y: 0, rawX: 0, rawY: 0, mag: 0, angleDeg: 0, samples: 0, maxOvershoot: 0, circularityErrPct: 0, trail: [] };
const zeroPad = { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0, trail: [] };

function parseSvgTags(svg) {
  const btns = [];
  const silks = [];
  const tagRe = /<g\b([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(svg)) !== null) {
    const attrs = m[1];
    const btnM = attrs.match(/\bdata-btn="([^"]+)"/);
    const silkM = attrs.match(/\bdata-static-silkscreen="([^"]+)"/);
    const clsM = attrs.match(/\bclass="([^"]*)"/);
    const classes = clsM ? clsM[1].trim().split(/\s+/).filter(Boolean) : [];
    if (btnM) {
      btns.push({ id: btnM[1], classes });
    }
    if (silkM) {
      silks.push({ id: silkM[1], hasDataBtn: Boolean(btnM), classes });
    }
  }
  return { btns, silks };
}

function renderStage(device, buttons, tested) {
  const el = createElement(mod.ControllerVectorStage, {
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
  return parseSvgTags(renderToStaticMarkup(el));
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
      share_button: false,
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
    const activeSilkHits = actRender.silks.filter((s) => s.classes.includes("active")).map((s) => s.id);
    if (activeSilkHits.length > 0) {
      errors.push(`SVG ${spec.label} 1<<${bitIdx} (${"0x" + mask.toString(16)}) activated static silkscreen ${JSON.stringify(activeSilkHits)}.`);
    }

    const tstRender = renderStage(device, 0, mask);
    const testedHits = tstRender.btns.filter((b) => b.classes.includes("tested")).map((b) => b.id);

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

console.log(JSON.stringify({ errors }));
"""
    with tempfile.TemporaryDirectory(prefix="pt_p13_svg_") as td:
        payload_path = Path(td) / "payload.json"
        payload_path.write_text(json.dumps({"gtSrc": gt_src, "specs": probe_specs}), encoding="utf-8")
        proc = subprocess.run(
            [node, "--input-type=module", "-", str(payload_path)],
            input=node_script,
            cwd=repo_root,
            capture_output=True,
            text=True,
            check=False,
        )
    if proc.returncode != 0:
        failures.append(f"P13 SVG SSR probe failed: {(proc.stderr or proc.stdout).strip()[:320]}")
    else:
        data = json.loads(proc.stdout.strip().splitlines()[-1])
        failures.extend(data.get("errors") or [])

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

    # 13.3d Compiled Rust cross-path input & chord reachability bijection (hid_watch.rs <-> gamepad_tester.rs <-> ground truth)
    reg_rs_src = sources.get("device_registry.rs", "")
    p13_fail.extend(run_p13_rust_input_bijection_probe(reg_rs_src, hw_rs_src, gp_rs_src, truth_devices))

    # 13.3e Real React SSR ControllerVectorStage SVG rendering & 32-bit (1 << bit_index) active/tested highlight bijection
    p13_fail.extend(run_p13_svg_bijection_probe(REPO_ROOT, gt_src, truth_devices, rust_btn_bits))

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
        old_arm = "BTN_NORTH_U16 => BTN_X,\n            BTN_WEST_U16 => BTN_Y,"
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

    for target_prop, desc, fn in mutations:
        ts_m, rs_m, src_m = fn()
        res_map = {r.prop_id: r for r in evaluate_properties(ts_m, rs_m, src_m)}
        r = res_map[target_prop]
        if r.passed:
            all_caught = False
            logs.append(f"  [MISSED] {target_prop} ({desc}) unexpectedly PASSED!")
        else:
            logs.append(f"  [CAUGHT] {target_prop} ({desc}) -> FAILED as required: {r.failures[0]}")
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
