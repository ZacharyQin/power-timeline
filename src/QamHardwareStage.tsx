import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ControllerBrandGlyph,
  detectControllerBrand,
  QamStageControllerSvg,
  resolveControllerShowcaseBrand,
} from "./controllerBrandIcons";
import type { PowerApp } from "./effectRuntime";
import {
  buildFanBladePaths,
  computeBatteryFillGeometry,
  resolveDeviceVisualProfile,
  type DeviceVisualProfile,
  type InternalPartId,
} from "./deviceVisualProfile";
import {
  fanSpinDuration,
  hasValidTemp,
  HID_BTN,
  APU_WARN_C,
  tempCloudPalette,
  type FocusLayer,
  type PartId,
  type StageModel,
} from "./qamHardwareState";
import type { HardwareTopology, HidLiveState } from "./types";

const ART = "http://127.0.0.1:1337/plugins/Power%20Timeline/dist";

const HID_BUTTON_MAP: readonly [string, number][] = [
  ["A", HID_BTN.A],
  ["B", HID_BTN.B],
  ["X", HID_BTN.X],
  ["Y", HID_BTN.Y],
  ["DU", HID_BTN.DU],
  ["DD", HID_BTN.DD],
  ["DL", HID_BTN.DL],
  ["DR", HID_BTN.DR],
  ["L1", HID_BTN.L1],
  ["R1", HID_BTN.R1],
  ["L4", HID_BTN.L4],
  ["L5", HID_BTN.L5],
  ["R4", HID_BTN.R4],
  ["R5", HID_BTN.R5],
  ["VIEW", HID_BTN.VIEW],
  ["MENU", HID_BTN.MENU],
  ["STEAM", HID_BTN.STEAM],
  ["QAM", HID_BTN.QAM],
];

const PersistentHidSvg = memo(function PersistentHidSvg({ app }: { app: PowerApp }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const prevVis = useRef({ lp: false, rp: false });

  useEffect(() => {
    const syncPad = (
      svg: SVGSVGElement,
      id: string,
      touched: boolean,
      pressed: boolean,
      nx: number,
      ny: number,
      key: "lp" | "rp",
    ) => {
      const grp = svg.querySelector<SVGGElement>(`#${id}`);
      const cur = svg.querySelector<SVGGElement>(`#${id}-cursor`);
      if (!grp || !cur) return;
      const nowVis = touched || pressed;
      const freshTouch = !prevVis.current[key] && nowVis;
      if (nowVis) {
        const tx = (nx * 31).toFixed(2);
        const ty = (ny * 31).toFixed(2);
        if (freshTouch) {
          cur.classList.add("no-trans");
          cur.style.transform = `translate(${tx}px, ${ty}px)`;
          void cur.getBoundingClientRect();
          cur.classList.remove("no-trans");
        } else {
          cur.style.transform = `translate(${tx}px, ${ty}px)`;
        }
      }
      grp.classList.toggle("active", nowVis);
      grp.classList.toggle("pressed", pressed);
      prevVis.current[key] = nowVis;
    };

    const apply = (hid: HidLiveState) => {
      const svg = svgRef.current;
      if (!svg) return;
      const b = hid.buttons;

      const lsActive =
        Math.abs(hid.ls_x) > 0.01 ||
        Math.abs(hid.ls_y) > 0.01 ||
        (b & (HID_BTN.L3 | HID_BTN.LS_CAP)) !== 0;
      const lsGrp = svg.querySelector<SVGGElement>("#pt-hid-ls");
      const lsWrap = svg.querySelector<SVGGElement>("#pt-hid-ls-wrap");
      if (lsGrp && lsWrap) {
        lsGrp.classList.toggle("active", lsActive);
        lsGrp.classList.toggle("l3-down", (b & HID_BTN.L3) !== 0);
        lsWrap.style.transform = `translate(${(hid.ls_x * 5.2).toFixed(2)}px, ${(hid.ls_y * 5.2).toFixed(2)}px)`;
      }

      const rsActive =
        Math.abs(hid.rs_x) > 0.01 ||
        Math.abs(hid.rs_y) > 0.01 ||
        (b & (HID_BTN.R3 | HID_BTN.RS_CAP)) !== 0;
      const rsGrp = svg.querySelector<SVGGElement>("#pt-hid-rs");
      const rsWrap = svg.querySelector<SVGGElement>("#pt-hid-rs-wrap");
      if (rsGrp && rsWrap) {
        rsGrp.classList.toggle("active", rsActive);
        rsGrp.classList.toggle("l3-down", (b & HID_BTN.R3) !== 0);
        rsWrap.style.transform = `translate(${(hid.rs_x * 5.2).toFixed(2)}px, ${(hid.rs_y * 5.2).toFixed(2)}px)`;
      }

      syncPad(svg, "pt-hid-lp", hid.lp_touched, hid.lp_pressed, hid.lp_x, hid.lp_y, "lp");
      syncPad(svg, "pt-hid-rp", hid.rp_touched, hid.rp_pressed, hid.rp_x, hid.rp_y, "rp");

      const l2Grp = svg.querySelector<SVGGElement>("#pt-hid-l2");
      const l2Fill = svg.querySelector<SVGRectElement>("#pt-hid-l2-fill");
      const l2Txt = svg.querySelector<SVGTextElement>("#pt-hid-l2-txt");
      if (l2Grp && l2Fill && l2Txt) {
        l2Grp.classList.toggle("active", hid.l2 > 0);
        l2Fill.style.transform = `translateX(${(-21 * (1 - hid.l2 / 100)).toFixed(2)}px)`;
        l2Txt.textContent = `L2 ${hid.l2}%`;
      }

      const r2Grp = svg.querySelector<SVGGElement>("#pt-hid-r2");
      const r2Fill = svg.querySelector<SVGRectElement>("#pt-hid-r2-fill");
      const r2Txt = svg.querySelector<SVGTextElement>("#pt-hid-r2-txt");
      if (r2Grp && r2Fill && r2Txt) {
        r2Grp.classList.toggle("active", hid.r2 > 0);
        r2Fill.style.transform = `translateX(${(21 * (1 - hid.r2 / 100)).toFixed(2)}px)`;
        r2Txt.textContent = `R2 ${hid.r2}%`;
      }

      for (const [id, mask] of HID_BUTTON_MAP) {
        const el = svg.querySelector(`[data-hid-el="${id}"]`);
        if (el) el.classList.toggle("active", (b & mask) !== 0);
      }
    };

    apply(app.getHid());
    return app.subscribeHid(apply);
  }, [app]);

  return (
    <svg
      ref={svgRef}
      className="pt-stage-svg pt-hid-svg"
      viewBox="0 0 292 118"
      aria-hidden="true"
    >
      <defs>
        <clipPath id="pt-clip-l2">
          <rect x="12.5" y="-5" width="21" height="3.2" rx="1.5" />
        </clipPath>
        <clipPath id="pt-clip-r2">
          <rect x="258.5" y="-5" width="21" height="3.2" rx="1.5" />
        </clipPath>
      </defs>
      <g pointerEvents="none">
        <g className="pt-hid-fade" id="pt-hid-l2">
          <rect x="12" y="-5.5" width="22" height="4.2" rx="2" fill="rgba(14,19,26,0.9)" stroke="#62d9f5" strokeWidth="0.7" />
          <g clipPath="url(#pt-clip-l2)">
            <rect className="pt-hid-trig-fill" id="pt-hid-l2-fill" x="12.5" y="-5" width="21" height="3.2" rx="1.5" fill="#62d9f5" style={{ transform: "translateX(-21px)" }} />
          </g>
          <text id="pt-hid-l2-txt" x="23" y="-7.8" textAnchor="middle" fill="#8ee2f8" fontSize="6.2" fontWeight="800">L2 0%</text>
        </g>
        <g className="pt-hid-fade" data-hid-el="L1">
          <rect x="37" y="-5.5" width="18" height="4.2" rx="2" fill="#7bdcc5" stroke="#ffffff" strokeWidth="0.7" />
          <text x="46" y="-7.8" textAnchor="middle" fill="#ffffff" fontSize="6.2" fontWeight="800">L1</text>
        </g>
        <g className="pt-hid-fade" data-hid-el="R1">
          <rect x="237" y="-5.5" width="18" height="4.2" rx="2" fill="#7bdcc5" stroke="#ffffff" strokeWidth="0.7" />
          <text x="246" y="-7.8" textAnchor="middle" fill="#ffffff" fontSize="6.2" fontWeight="800">R1</text>
        </g>
        <g className="pt-hid-fade" id="pt-hid-r2">
          <rect x="258" y="-5.5" width="22" height="4.2" rx="2" fill="rgba(14,19,26,0.9)" stroke="#62d9f5" strokeWidth="0.7" />
          <g clipPath="url(#pt-clip-r2)">
            <rect className="pt-hid-trig-fill" id="pt-hid-r2-fill" x="258.5" y="-5" width="21" height="3.2" rx="1.5" fill="#62d9f5" style={{ transform: "translateX(21px)" }} />
          </g>
          <text id="pt-hid-r2-txt" x="269" y="-7.8" textAnchor="middle" fill="#8ee2f8" fontSize="6.2" fontWeight="800">R2 0%</text>
        </g>

        {[
          ["L4", 4, 50],
          ["L5", 6, 64],
          ["R4", 273, 50],
          ["R5", 271, 64],
        ].map(([id, x, y]) => (
          <g key={id} className="pt-hid-fade" data-hid-el={id}>
            <rect x={x} y={y} width="15" height="10" rx="3" fill="rgba(123,220,197,0.34)" stroke="#7bdcc5" strokeWidth="1.2" strokeDasharray="2.5 1.8" />
            <text x={Number(x) + 7.5} y={Number(y) + 7.2} textAnchor="middle" fill="#ffffff" fontSize="6.2" fontWeight="800">{id}</text>
          </g>
        ))}

        {/* Calibrated Left & Right Sticks: (46.7, 26.2) and (245.3, 26.2) */}
        <g className="pt-hid-fade pt-hid-stick" id="pt-hid-ls">
          <circle className="pt-hid-stick-ring" cx="46.7" cy="26.2" r="10.2" fill="none" />
          <g className="pt-hid-stick-wrap" id="pt-hid-ls-wrap" style={{ transform: "translate(0px, 0px)" }}>
            <circle className="pt-hid-stick-dot" cx="46.7" cy="26.2" r="3.4" />
          </g>
        </g>
        <g className="pt-hid-fade pt-hid-stick" id="pt-hid-rs">
          <circle className="pt-hid-stick-ring" cx="245.3" cy="26.2" r="10.2" fill="none" />
          <g className="pt-hid-stick-wrap" id="pt-hid-rs-wrap" style={{ transform: "translate(0px, 0px)" }}>
            <circle className="pt-hid-stick-dot" cx="245.3" cy="26.2" r="3.4" />
          </g>
        </g>

        {[
          ["pt-hid-lp", 28.5, 42.5],
          ["pt-hid-rp", 232.5, 42.5],
        ].map(([id, bx, by]) => (
          <g key={id} className="pt-hid-fade pt-hid-tpad" id={String(id)}>
            <rect className="pt-hid-tpad-box" x={bx} y={by} width="31" height="31" rx="4.5" />
            <g className="pt-hid-tpad-cursor" id={`${id}-cursor`} style={{ transform: "translate(15.5px, 15.5px)" }}>
              <circle className="pt-hid-tpad-halo" cx={bx} cy={by} r="5.8" fill="none" stroke="rgba(123,220,197,0.42)" strokeWidth="0.8" />
              <circle className="pt-hid-tpad-ripple" cx={bx} cy={by} r="8" fill="none" stroke="#7bdcc5" strokeWidth="1.2" />
              <circle className="pt-hid-tpad-dot" cx={bx} cy={by} r="2.9" />
            </g>
          </g>
        ))}

        <rect className="pt-hid-fade" data-hid-el="DU" x="16.2" y="11.2" width="4.8" height="7.2" rx="1.2" fill="#ffffff" />
        <rect className="pt-hid-fade" data-hid-el="DD" x="16.2" y="23.8" width="4.8" height="7.2" rx="1.2" fill="#ffffff" />
        <rect className="pt-hid-fade" data-hid-el="DL" x="8.8" y="18.6" width="7.2" height="4.8" rx="1.2" fill="#ffffff" />
        <rect className="pt-hid-fade" data-hid-el="DR" x="21.2" y="18.6" width="7.2" height="4.8" rx="1.2" fill="#ffffff" />
        <circle className="pt-hid-fade" data-hid-el="Y" cx="273.5" cy="13.5" r="3.8" fill="#ffffff" />
        <circle className="pt-hid-fade" data-hid-el="B" cx="281.5" cy="21.5" r="3.8" fill="#ffffff" />
        <circle className="pt-hid-fade" data-hid-el="A" cx="273.5" cy="29.5" r="3.8" fill="#ffffff" />
        <circle className="pt-hid-fade" data-hid-el="X" cx="265.5" cy="21.5" r="3.8" fill="#ffffff" />
        <rect className="pt-hid-fade" data-hid-el="VIEW" x="30.5" y="8.2" width="8.5" height="3.6" rx="1.8" fill="#ffffff" />
        <rect className="pt-hid-fade" data-hid-el="MENU" x="253" y="8.2" width="8.5" height="3.6" rx="1.8" fill="#ffffff" />
        <rect className="pt-hid-fade" data-hid-el="STEAM" x="44" y="79.5" width="12.5" height="5" rx="2.5" fill="#ffffff" />
        <rect className="pt-hid-fade" data-hid-el="QAM" x="235.5" y="79.5" width="12.5" height="5" rx="2.5" fill="#ffffff" />
      </g>
    </svg>
  );
});

function DockSlab({
  x,
  y,
  dock,
  displaysCount,
  peripherals,
  warn,
  onSelect,
}: {
  x: number;
  y: number;
  dock: NonNullable<HardwareTopology["usb_c"]["dock"]>;
  displaysCount: number;
  peripherals: HardwareTopology["usb_c"]["peripherals"];
  warn: boolean;
  onSelect: () => void;
}) {
  const hasStorage = peripherals.some((p) => p.category === "storage");
  const dockControllers = peripherals.filter((p) => p.category === "controller");
  const dockPadBrand = dockControllers.length > 0 ? resolveControllerShowcaseBrand(dockControllers) : null;
  const stdCount = peripherals.filter((p) => p.category !== "storage" && p.category !== "network").length;
  const tone = (on: boolean, color: string, isWarn = false) => {
    if (isWarn) return { stroke: "#f2b179", fill: "rgba(242,177,121,0.16)", icon: "#f2b179", op: 1 };
    if (on) return { stroke: color, fill: "rgba(255,255,255,0.08)", icon: color, op: 1 };
    return { stroke: "rgba(255,255,255,0.12)", fill: "rgba(10,14,20,0.65)", icon: "rgba(255,255,255,0.22)", op: 0.55 };
  };
  const pPd = tone(dock.self_powered !== false, "#e6d58a", warn);
  const pHdmi = tone(displaysCount > 0 || dock.has_display_pass, "#78b9ff");
  const pRj45 = tone(dock.has_ethernet, "#7bdcc5");
  const pFast = tone(hasStorage, "#62d9f5");
  const pStd = tone(stdCount > 0, "#dce7f4");
  const bx = x + 5;
  const by = y + 8.5;

  return (
    <g className="pt-hit" data-part="dock" onClick={onSelect}>
      <rect x={x} y={y} width="126" height="34" rx="7" fill="url(#pt-dock-metal)" stroke={warn ? "rgba(242,177,121,0.75)" : "rgba(255,255,255,0.22)"} strokeWidth="1.1" />
      <line x1={x + 6} y1={y + 1.2} x2={x + 120} y2={y + 1.2} stroke="rgba(255,255,255,0.24)" strokeWidth="0.8" />
      <circle cx={x + 7} cy={y + 4.8} r="1.7" fill={warn ? "#f2b179" : "#7bdcc5"} />
      <g transform={`translate(${bx}, ${by})`} opacity={pPd.op}>
        <rect x="0" y="0" width="21" height="19" rx="3.5" fill={pPd.fill} stroke={pPd.stroke} strokeWidth="0.9" />
        <rect x="4" y="12.5" width="13" height="4" rx="2" fill="none" stroke={pPd.icon} strokeWidth="1" />
        <path d="M 11.2 2.5 L 8.2 7.5 L 10.6 7.5 L 9.8 11.2 L 13 6.2 L 10.6 6.2 Z" fill={pPd.icon} />
      </g>
      <g transform={`translate(${bx + 24}, ${by})`} opacity={pHdmi.op}>
        <rect x="0" y="0" width="21" height="19" rx="3.5" fill={pHdmi.fill} stroke={pHdmi.stroke} strokeWidth="0.9" />
        <path d="M 3.5 6.5 L 17.5 6.5 L 17.5 11 L 15.2 13.5 L 5.8 13.5 L 3.5 11 Z" fill="none" stroke={pHdmi.icon} strokeWidth="1.15" />
        <line x1="6.5" y1="9.8" x2="14.5" y2="9.8" stroke={pHdmi.icon} strokeWidth="1.2" />
      </g>
      <g transform={`translate(${bx + 48}, ${by})`} opacity={pRj45.op}>
        <rect x="0" y="0" width="21" height="19" rx="3.5" fill={pRj45.fill} stroke={pRj45.stroke} strokeWidth="0.9" />
        <path d="M 4.5 14 L 4.5 7 L 7.5 7 L 7.5 5 L 13.5 5 L 13.5 7 L 16.5 7 L 16.5 14 Z" fill="none" stroke={pRj45.icon} strokeWidth="1.15" />
        <line x1="7.5" y1="11.5" x2="13.5" y2="11.5" stroke={pRj45.icon} strokeWidth="1" strokeDasharray="1.4 1.2" />
      </g>
      <g transform={`translate(${bx + 72}, ${by})`} opacity={pFast.op}>
        <rect x="0" y="0" width="21" height="19" rx="3.5" fill={pFast.fill} stroke={pFast.stroke} strokeWidth="0.9" />
        <rect x="3.8" y="6" width="13.4" height="7" rx="1.2" fill="none" stroke={pFast.icon} strokeWidth="1.1" />
        <rect x="5.4" y="7.6" width="10.2" height="2.6" rx="0.5" fill={pFast.icon} />
      </g>
      <g transform={`translate(${bx + 96}, ${by})`} opacity={pStd.op}>
        <rect x="0" y="0" width="21" height="19" rx="3.5" fill={pStd.fill} stroke={pStd.stroke} strokeWidth="0.9" />
        {dockPadBrand ? (
          <ControllerBrandGlyph brand={dockPadBrand} size={13} x={4} y={3} />
        ) : (
          <>
            <rect x="4" y="6.2" width="13" height="6.8" rx="1.2" fill="none" stroke={pStd.icon} strokeWidth="1.05" />
            <line x1="6" y1="9.6" x2="15" y2="9.6" stroke={pStd.icon} strokeWidth="1.4" />
          </>
        )}
        {stdCount > 0 && (
          <>
            <circle cx="18" cy="3" r="4.6" fill="#182230" stroke="#7bdcc5" strokeWidth="0.8" />
            <text x="18" y="5.3" textAnchor="middle" fill="#ffffff" fontSize="6.4" fontWeight="800">{stdCount}</text>
          </>
        )}
      </g>
    </g>
  );
}

function DisplayGraphic({
  displays,
  onSelect,
}: {
  displays: HardwareTopology["usb_c"]["displays"];
  onSelect: () => void;
}) {
  const main = displays[0];
  const resText = main?.width && main?.height ? `${main.width >= 3840 ? "4K" : `${main.height}p`}${main.refresh_hz ? ` ${main.refresh_hz}Hz` : ""}` : "DP";
  const subText = main?.dp_lanes ? `${main.dp_lanes}L` : (main?.connector ?? "");
  return (
    <g className="pt-hit" data-part="display" onClick={onSelect}>
      {displays.length > 1 && (
        <rect x="20" y="3" width="96" height="44" rx="4" fill="#0d121a" stroke="rgba(120,185,255,0.45)" strokeWidth="1" />
      )}
      <path d="M 59 57 L 69 57 L 72 67 L 56 67 Z" fill="#2d3542" />
      <ellipse cx="64" cy="68" rx="22" ry="2.8" fill="#3e4859" />
      <rect x="12" y="8" width="104" height="51" rx="5" fill="#10151d" stroke="rgba(255,255,255,0.22)" strokeWidth="1.1" />
      <rect x="15" y="11" width="98" height="45" rx="3" fill="url(#pt-screen-glow)" />
      <polygon points="15,11 68,11 40,56 15,56" fill="rgba(255,255,255,0.07)" />
      {displays.length > 1 && (
        <>
          <rect x="82" y="13" width="28" height="11" rx="3" fill="rgba(123,220,197,0.25)" />
          <text x="96" y="21" textAnchor="middle" fill="#7bdcc5" fontSize="6.8" fontWeight="800">×{displays.length}</text>
        </>
      )}
      <text x="64" y="32" textAnchor="middle" fill="#ffffff" fontSize="9.8" fontWeight="800">{resText}</text>
      <text x="64" y="44.5" textAnchor="middle" fill="#b2dcff" fontSize="7.6" fontWeight="600">{subText}</text>
    </g>
  );
}

const KB_KEYS: readonly [number, number, number][] = [
  ...Array.from({ length: 27 }, (_, i): [number, number, number] => [8 + (i % 9) * 10, 17 + Math.floor(i / 9) * 7, 7.6]),
  [8, 38, 7.6], [17.5, 38, 7.6], [27, 38, 7.6], [36.5, 38, 24], [63, 38, 7.6], [72.5, 38, 7.6], [82, 38, 7.6],
];

function MiniKeyboardSvg({ x, y, batPct, active }: { x: number; y: number; batPct: number; active: boolean }) {
  const stroke = active ? "rgba(120,185,255,0.86)" : "rgba(255,255,255,0.24)";
  const batColor = batPct <= 35 ? "#f2b179" : "#7bdcc5";
  const fillW = Math.max(2, Math.round((13 * batPct) / 100));
  return (
    <g>
      <rect x={x} y={y + 6} width="106" height="43" rx="7" fill="url(#pt-dock-metal)" stroke={stroke} strokeWidth="1.1" />
      <line x1={x + 7} y1={y + 7.2} x2={x + 99} y2={y + 7.2} stroke="rgba(255,255,255,0.22)" strokeWidth="0.8" />
      <circle cx={x + 11} cy={y + 12} r="1.6" fill="#78b9ff" />
      <rect x={x + 82} y={y + 9.2} width="15" height="5.8" rx="1.3" fill="rgba(10,14,20,0.7)" stroke={batColor} strokeOpacity="0.72" strokeWidth="0.75" />
      <rect x={x + 97.4} y={y + 10.9} width="1.2" height="2.4" rx="0.4" fill={batColor} fillOpacity="0.72" />
      <rect x={x + 83.2} y={y + 10.3} width={fillW} height="3.6" rx="0.7" fill={batColor} />
      {KB_KEYS.map(([dx, dy, kw], idx) => (
        <rect key={idx} x={x + dx} y={y + dy} width={kw} height="4.8" rx="1.2" fill="rgba(255,255,255,0.16)" />
      ))}
    </g>
  );
}

function MiniAudioSvg({ x, y, codec, volPct, active }: { x: number; y: number; codec: string; volPct: number; active: boolean }) {
  const stroke = active ? "rgba(120,185,255,0.86)" : "rgba(255,255,255,0.24)";
  const volW = Math.max(3, Math.round((36 * Math.max(0, Math.min(100, volPct))) / 100));
  return (
    <g>
      <rect x={x} y={y + 7} width="104" height="42" rx="8.5" fill="url(#pt-dock-metal)" stroke={stroke} strokeWidth="1.1" />
      <line x1={x + 8} y1={y + 8.2} x2={x + 96} y2={y + 8.2} stroke="rgba(255,255,255,0.22)" strokeWidth="0.8" />
      <ellipse cx={x + 22} cy={y + 21.5} rx="5.5" ry="4.6" fill="#dce7f4" />
      <rect x={x + 23.3} y={y + 23.8} width="3.2" height="14" rx="1.6" fill="#c2d0df" />
      <circle cx={x + 20.5} cy={y + 21.5} r="1.4" fill="#232c38" />
      <ellipse cx={x + 41} cy={y + 21.5} rx="5.5" ry="4.6" fill="#dce7f4" />
      <rect x={x + 36.5} y={y + 23.8} width="3.2" height="14" rx="1.6" fill="#c2d0df" />
      <circle cx={x + 42.5} cy={y + 21.5} r="1.4" fill="#232c38" />
      <text x={x + 56} y={y + 25} fill="#84e0f8" fontSize="8.4" fontWeight="800">{codec}</text>
      <rect x={x + 56} y={y + 31} width="36" height="4" rx="2" fill="rgba(255,255,255,0.12)" />
      <rect x={x + 56} y={y + 31} width={volW} height="4" rx="2" fill="#62d9f5" />
    </g>
  );
}

function HandheldBtShowcase({
  devices,
  active,
  onSelect,
}: {
  devices: HardwareTopology["bluetooth"]["devices"];
  active: boolean;
  onSelect: () => void;
}) {
  const byCat = (cat: string) => devices.filter((d) => d.category === cat);
  const pads = byCat("controller");
  const kbs = byCat("keyboard");
  const auds = byCat("audio");
  const levelToPct = (lvl: string | null | undefined): number | null => {
    switch (lvl) {
      case "full": return 100;
      case "high": return 75;
      case "normal": return 50;
      case "low": return 20;
      case "critical": return 10;
      default: return null;
    }
  };
  const firstBatOpt = (list: typeof devices): number | null => {
    for (const d of list) {
      if (d.battery_percent != null) return d.battery_percent;
      const lvl = levelToPct(d.battery_level);
      if (lvl != null) return lvl;
    }
    return null;
  };
  const firstBat = (list: typeof devices, fallback: number) => firstBatOpt(list) ?? fallback;
  const primaryPadBrand = resolveControllerShowcaseBrand(pads);
  const distinctPads =
    primaryPadBrand === "joycon_pair"
      ? []
      : pads.filter((p, idx, arr) => {
          const b = detectControllerBrand(p);
          return arr.findIndex((x) => detectControllerBrand(x) === b) === idx;
        });
  const showSecondPad = distinctPads.length >= 2 && kbs.length === 0 && auds.length === 0;
  const slots: ("pad" | "pad2" | "kb" | "audio")[] = [];
  if (pads.length > 0) slots.push("pad");
  if (showSecondPad) slots.push("pad2");
  if (kbs.length > 0) slots.push("kb");
  if (auds.length > 0) slots.push("audio");
  if (slots.length === 0) slots.push("pad");
  const [leftKind, rightKind] = slots;
  const renderSlot = (kind: "pad" | "pad2" | "kb" | "audio", isRight: boolean) => {
    if (kind === "pad") {
      return (
        <QamStageControllerSvg
          brand={primaryPadBrand}
          x={20}
          y={12}
          count={showSecondPad ? 1 : Math.max(1, pads.length)}
          batPct={firstBatOpt(showSecondPad ? [distinctPads[0]] : pads)}
          active={active}
        />
      );
    }
    if (kind === "pad2") {
      const p2 = distinctPads[1];
      return (
        <QamStageControllerSvg
          brand={detectControllerBrand(p2)}
          x={182}
          y={12}
          count={1}
          batPct={p2 ? firstBatOpt([p2]) : null}
          active={active}
        />
      );
    }
    if (kind === "kb") return <MiniKeyboardSvg x={isRight ? 174 : 12} y={14} batPct={firstBat(kbs, 50)} active={active} />;
    return (
      <MiniAudioSvg
        x={isRight ? 176 : 14}
        y={14}
        codec={(auds[0]?.audio?.codec ?? "BT").toUpperCase().slice(0, 5)}
        volPct={auds[0]?.audio?.volume_percent ?? 64}
        active={active}
      />
    );
  };
  return (
    <g className="pt-hit" data-part="bt" onClick={onSelect}>
      <path d="M 86 64 Q 98 76, 112 86" fill="none" stroke="rgba(120,185,255,0.34)" strokeWidth="1" strokeDasharray="2.5 2.5" />
      {rightKind && <path d="M 222 64 Q 210 76, 196 86" fill="none" stroke="rgba(120,185,255,0.34)" strokeWidth="1" strokeDasharray="2.5 2.5" />}
      {renderSlot(leftKind, false)}
      {rightKind && renderSlot(rightKind, true)}
    </g>
  );
}

const BT_ICONS: Record<string, string> = {
  audio: "🎧",
  controller: "🎮",
  keyboard: "⌨️",
  mouse: "🖱️",
  other: "ᛒ",
};

export const DeviceVectorChassis = memo(function DeviceVectorChassis({
  profile,
  spinDur,
  active,
  idPrefix = "pt-vec",
  className = "pt-stage-svg pt-deck-layer pt-deck-hw",
}: {
  profile: DeviceVisualProfile;
  spinDur: string | null;
  active: boolean;
  idPrefix?: string;
  className?: string;
}) {
  const vec = profile.vectorChassis;
  if (!vec) return null;
  const shellGradId = `${idPrefix}-shell`;
  const pcbGradId = `${idPrefix}-pcb`;
  const pipeGradId = `${idPrefix}-pipe`;
  const isSpinning = active && spinDur != null;

  return (
    <svg
      className={className}
      viewBox={profile.viewBox}
      data-device-kind={profile.kind}
      aria-label={profile.displayName}
    >
      <style>{`
        @keyframes ptVecSpinCCW { from { transform: rotate(0deg); } to { transform: rotate(-360deg); } }
        @keyframes ptVecSpinCW { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .pt-vec-rotor-ccw { transform-origin: 0px 0px; animation: ptVecSpinCCW 2.2s linear infinite; }
        .pt-vec-rotor-cw { transform-origin: 0px 0px; animation: ptVecSpinCW 2.2s linear infinite; }
      `}</style>
      <defs>
        <linearGradient id={shellGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1c2533" />
          <stop offset="55%" stopColor="#121822" />
          <stop offset="100%" stopColor="#0b0f16" />
        </linearGradient>
        <linearGradient id={pcbGradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#0d141e" />
          <stop offset="100%" stopColor="#080d14" />
        </linearGradient>
        <linearGradient id={pipeGradId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#8d6548" />
          <stop offset="50%" stopColor="#cf9b72" />
          <stop offset="100%" stopColor="#8d6548" />
        </linearGradient>
      </defs>

      {/* Top shoulder triggers */}
      {vec.shoulderPaths.map((d, idx) => (
        <path
          key={idx}
          d={d}
          fill="none"
          stroke="rgba(164, 194, 224, 0.36)"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
      ))}

      {/* Main chassis silhouette */}
      <path
        d={vec.chassisOutlinePath}
        fill={`url(#${shellGradId})`}
        stroke="rgba(154, 186, 218, 0.34)"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d={vec.leftGripDetailPath}
        fill="none"
        stroke="rgba(140, 172, 206, 0.16)"
        strokeWidth="0.9"
        strokeLinecap="round"
      />
      <path
        d={vec.rightGripDetailPath}
        fill="none"
        stroke="rgba(140, 172, 206, 0.16)"
        strokeWidth="0.9"
        strokeLinecap="round"
      />

      {/* Ergonomic handheld controls (thumbsticks, D-pad, ABXY — no dual trackpads) */}
      {vec.sticks.map((st, idx) => (
        <g key={idx} opacity="0.62">
          <circle cx={st.cx} cy={st.cy} r={st.r} fill="rgba(7,11,17,0.72)" stroke="rgba(154,186,218,0.34)" strokeWidth="0.9" />
          <circle cx={st.cx} cy={st.cy} r={st.r * 0.56} fill="rgba(26,35,48,0.85)" stroke="rgba(123,220,197,0.24)" strokeWidth="0.7" />
        </g>
      ))}
      <g opacity="0.58" fill="rgba(22,30,42,0.9)" stroke="rgba(154,186,218,0.32)" strokeWidth="0.7">
        <rect x={vec.dpad.cx - 2.6} y={vec.dpad.cy - 8.2} width="5.2" height="16.4" rx="1.4" />
        <rect x={vec.dpad.cx - 8.2} y={vec.dpad.cy - 2.6} width="16.4" height="5.2" rx="1.4" />
      </g>
      <g opacity="0.62" fill="rgba(22,30,42,0.9)" stroke="rgba(154,186,218,0.34)" strokeWidth="0.75">
        <circle cx={vec.abxy.cx} cy={vec.abxy.cy - 6.8} r="2.7" />
        <circle cx={vec.abxy.cx + 6.8} cy={vec.abxy.cy} r="2.7" />
        <circle cx={vec.abxy.cx} cy={vec.abxy.cy + 6.8} r="2.7" />
        <circle cx={vec.abxy.cx - 6.8} cy={vec.abxy.cy} r="2.7" />
      </g>

      {/* Inner X-Ray PCB bay */}
      <path
        d={vec.innerFramePath}
        fill={`url(#${pcbGradId})`}
        stroke="rgba(123, 220, 197, 0.20)"
        strokeWidth="0.85"
      />
      <g stroke="rgba(123, 220, 197, 0.06)" strokeWidth="0.6">
        <line x1={vec.bezelRect.x} y1="60" x2={vec.bezelRect.x + vec.bezelRect.w} y2="60" />
        <line x1="146" y1={vec.bezelRect.y} x2="146" y2={vec.bezelRect.y + vec.bezelRect.h} />
      </g>

      {/* Exhaust fin stacks */}
      {vec.finStacks.map((fin, idx) => (
        <g key={idx}>
          <rect
            x={fin.x}
            y={fin.y}
            width={fin.w}
            height={fin.h}
            rx="1"
            fill="rgba(164, 194, 224, 0.16)"
            stroke="rgba(164, 194, 224, 0.34)"
            strokeWidth="0.6"
          />
          {Array.from({ length: 7 }, (_, i) => {
            const fx = fin.x + 3 + i * ((fin.w - 6) / 6);
            return (
              <line
                key={i}
                x1={fx.toFixed(1)}
                y1={fin.y}
                x2={fx.toFixed(1)}
                y2={fin.y + fin.h}
                stroke="rgba(164, 194, 224, 0.32)"
                strokeWidth="0.55"
              />
            );
          })}
        </g>
      ))}

      {/* Dual/single copper heatpipes */}
      {vec.heatpipePaths.map((d, idx) => (
        <g key={idx} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d={d} stroke="rgba(26, 20, 18, 0.9)" strokeWidth="3.6" />
          <path d={d} stroke={`url(#${pipeGradId})`} strokeWidth="2.1" strokeOpacity="0.84" />
        </g>
      ))}

      {/* Central SoC silicon package */}
      <g>
        <rect
          x={profile.apu.frame.x}
          y={profile.apu.frame.y}
          width={profile.apu.frame.w}
          height={profile.apu.frame.h}
          rx="2"
          fill="#161f2c"
          stroke="rgba(154, 186, 218, 0.36)"
          strokeWidth="0.8"
        />
        <rect
          x={profile.apu.frame.x + 5}
          y={profile.apu.frame.y + 5}
          width={profile.apu.frame.w - 10}
          height={profile.apu.frame.h - 10}
          rx="1.2"
          fill="#223246"
          stroke="rgba(98, 217, 245, 0.42)"
          strokeWidth="0.7"
        />
      </g>

      {/* RAM & Wi-Fi & M.2 2230 NVMe PCB footprints */}
      <rect
        x={profile.ram.frame.x}
        y={profile.ram.frame.y}
        width={profile.ram.frame.w}
        height={profile.ram.frame.h}
        rx="1.2"
        fill="rgba(22, 28, 42, 0.85)"
        stroke="rgba(194, 165, 255, 0.24)"
        strokeWidth="0.65"
      />
      <rect
        x={profile.wifi.frame.x}
        y={profile.wifi.frame.y}
        width={profile.wifi.frame.w}
        height={profile.wifi.frame.h}
        rx="1.5"
        fill="rgba(18, 25, 36, 0.88)"
        stroke="rgba(230, 213, 138, 0.24)"
        strokeWidth="0.65"
      />
      <g>
        <rect
          x={profile.ssd.x}
          y={profile.ssd.y1}
          width={profile.ssd.w}
          height={profile.ssd.h}
          rx="1.4"
          fill="rgba(16, 24, 34, 0.86)"
          stroke="rgba(123, 220, 197, 0.24)"
          strokeWidth="0.65"
        />
        <circle
          cx={profile.ssd.x + profile.ssd.w / 2}
          cy={profile.ssd.y1 + 3.2}
          r="1.5"
          fill="none"
          stroke="rgba(154, 186, 218, 0.45)"
          strokeWidth="0.6"
        />
        <rect
          x={profile.ssd.x + 2.5}
          y={profile.ssd.y1 + profile.ssd.h - 2.6}
          width={profile.ssd.w - 5}
          height="2.2"
          rx="0.5"
          fill="rgba(230, 213, 138, 0.32)"
        />
      </g>

      {/* Battery structural bay backdrop */}
      <path
        d={profile.battery.path}
        fill="rgba(13, 21, 30, 0.84)"
        stroke="rgba(123, 220, 197, 0.22)"
        strokeWidth="0.7"
      />

      {/* HyperFlow / Cooling Fan Turbines */}
      {profile.fans.map((fan) => {
        const blades = buildFanBladePaths(fan.r, fan.bladeCount, fan.direction);
        return (
          <g key={fan.id} data-fan-housing={fan.id}>
            <circle
              cx={fan.cx}
              cy={fan.cy}
              r={fan.r + 1.4}
              fill="rgba(9, 13, 20, 0.92)"
              stroke="rgba(154, 186, 218, 0.34)"
              strokeWidth="0.9"
            />
            <circle
              cx={fan.cx}
              cy={fan.cy}
              r={fan.r - 0.6}
              fill="rgba(14, 21, 31, 0.95)"
              stroke="rgba(98, 217, 245, 0.20)"
              strokeWidth="0.6"
            />
            <g transform={`translate(${fan.cx}, ${fan.cy})`}>
              <g
                className={fan.direction === "cw" ? "pt-vec-rotor-cw" : "pt-vec-rotor-ccw"}
                data-fan-id={fan.id}
                data-fan-dir={fan.direction}
                style={{
                  animationDuration: spinDur ?? "2.2s",
                  animationPlayState: isSpinning ? "running" : "paused",
                }}
              >
                {blades.map((d, idx) => (
                  <path
                    key={idx}
                    d={d}
                    fill="none"
                    stroke="rgba(164, 214, 232, 0.62)"
                    strokeWidth="1.45"
                    strokeLinecap="round"
                  />
                ))}
                <circle cx="0" cy="0" r={fan.r * 0.32} fill="#1b2636" stroke="rgba(123, 220, 197, 0.55)" strokeWidth="0.8" />
                <circle cx="0" cy={-(fan.r * 0.16)} r="0.9" fill="#7bdcc5" />
              </g>
            </g>
          </g>
        );
      })}

      {/* Subtle etched PCB engineering tag */}
      <text
        x="146"
        y="62.5"
        textAnchor="middle"
        fill="rgba(154, 186, 218, 0.28)"
        fontSize="4.6"
        fontWeight="700"
        letterSpacing="0.8"
      >
        {vec.pcbTag}
      </text>
    </svg>
  );
});

const DeckThermalOverlay = memo(function DeckThermalOverlay({
  model,
  profile,
  btDevices,
  focus,
  onSelect,
}: {
  model: StageModel;
  profile: DeviceVisualProfile;
  btDevices: HardwareTopology["bluetooth"]["devices"];
  focus: PartId;
  onSelect: (part: PartId) => void;
}) {
  // Unified 292 x 118 coordinates driven by DeviceVisualProfile
  const batPct = model.batteryPct != null ? Math.max(0, Math.min(100, Math.round(model.batteryPct))) : null;
  const nvmePct = model.nvmeUsedPct;
  const tfPct = model.tfUsedPct;

  const batSpec = profile.battery;
  const batGeom = computeBatteryFillGeometry(batSpec, batPct, model.chargeLimitPct);
  const batPath = batSpec.path;
  const batFillY = batGeom.fillY;
  const batMeniscusX2 = batGeom.meniscusX2;
  const limY = batGeom.limitY;
  const limX2 = batGeom.limitX2;
  const batTone = model.slowCharge ? "#f2b179" : "#6bd6c3";

  const ssdX = profile.ssd.x;
  const ssdY1 = profile.ssd.y1;
  const ssdW = profile.ssd.w;
  const ssdH = profile.ssd.h;
  const ssdFillH = nvmePct != null ? (ssdH * nvmePct) / 100 : 0;
  const ssdFillY = ssdY1 + (ssdH - ssdFillH);

  // Exact Demo v9 physical slot + beveled microSD card silhouette
  const tfPath = "M 194 115 L 228 115 L 228 127 L 198 127 L 194 123.5 Z";
  const tfFillW = tfPct != null ? Math.round(34 * (tfPct / 100) * 10) / 10 : 0;

  const cCpu = tempCloudPalette(model.thermals.chip, "cpu");
  const cBat = tempCloudPalette(model.thermals.battery, "bat");
  const cWifi = tempCloudPalette(model.thermals.wifi, "wifi");
  const cSsd = tempCloudPalette(model.thermals.ssd, "ssd");

  const exhaustH = model.fanRpm > 5000 ? 44 : model.fanRpm > 3500 ? 34 : model.fanRpm > 1800 ? 26 : model.fanRpm > 0 ? 20 : 0;
  const exhaustColor = hasValidTemp(model.thermals.chip) && model.thermals.chip >= APU_WARN_C ? "#f2a154" : "#7bdcc5";
  const btPads = btDevices.filter((d) => d.category === "controller");
  const btPadBrand = btPads.length > 0 ? resolveControllerShowcaseBrand(btPads) : null;
  const btOtherIcons = [...new Set(btDevices.filter((d) => d.category !== "controller").map((d) => BT_ICONS[d.category] ?? "ᛒ"))]
    .slice(0, btPadBrand ? 2 : 3)
    .join(" ");

  return (
    <svg className="pt-stage-svg pt-deck-overlay-svg" viewBox={profile.viewBox} aria-label={profile.displayName}>
      <defs>
        <linearGradient id="pt-exhaust-grad" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0%" stopColor={exhaustColor} stopOpacity={model.fanRpm > 5000 ? 0.48 : 0.30} />
          <stop offset="100%" stopColor={exhaustColor} stopOpacity="0" />
        </linearGradient>
        <linearGradient id="pt-bat-fill" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0%" stopColor={batTone} stopOpacity="0.30" />
          <stop offset="100%" stopColor={batTone} stopOpacity="0.18" />
        </linearGradient>
        <linearGradient id="pt-ssd-fill" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0%" stopColor="#6bd6c3" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#62d9f5" stopOpacity="0.18" />
        </linearGradient>
        <linearGradient id="pt-tf-fill" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#e6c87a" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#e6d58a" stopOpacity="0.36" />
        </linearGradient>
        <radialGradient id="pt-cloud-cpu" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={cCpu.core} stopOpacity={cCpu.op} />
          <stop offset="48%" stopColor={cCpu.halo} stopOpacity={+(cCpu.op * 0.52).toFixed(2)} />
          <stop offset="100%" stopColor={cCpu.halo} stopOpacity="0" />
        </radialGradient>
        <radialGradient id="pt-cloud-wifi" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={cWifi.core} stopOpacity={cWifi.op} />
          <stop offset="52%" stopColor={cWifi.halo} stopOpacity={+(cWifi.op * 0.48).toFixed(2)} />
          <stop offset="100%" stopColor={cWifi.halo} stopOpacity="0" />
        </radialGradient>
        <radialGradient id="pt-cloud-ssd" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={cSsd.core} stopOpacity={cSsd.op} />
          <stop offset="55%" stopColor={cSsd.halo} stopOpacity={+(cSsd.op * 0.46).toFixed(2)} />
          <stop offset="100%" stopColor={cSsd.halo} stopOpacity="0" />
        </radialGradient>
        <radialGradient id="pt-cloud-bat" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={cBat.core} stopOpacity={cBat.op} />
          <stop offset="55%" stopColor={cBat.halo} stopOpacity={+(cBat.op * 0.44).toFixed(2)} />
          <stop offset="100%" stopColor={cBat.halo} stopOpacity="0" />
        </radialGradient>
        <clipPath id="pt-bat-clip"><path d={batPath} /></clipPath>
        <clipPath id="pt-ssd-clip"><rect x={ssdX} y={ssdY1} width={ssdW} height={ssdH} rx="1.2" /></clipPath>
        <clipPath id="pt-tf-clip"><path d={tfPath} /></clipPath>
        <filter id="pt-cloud-blur" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="4.8" />
        </filter>
      </defs>

      {exhaustH > 0 && profile.fans.map((fan) => (
        <polygon
          key={fan.id}
          points={`${fan.exhaust.x1},${fan.exhaust.y} ${fan.exhaust.x2},${fan.exhaust.y} ${fan.exhaust.x2 + fan.exhaust.spread},${fan.exhaust.y - exhaustH} ${fan.exhaust.x1 - fan.exhaust.spread},${fan.exhaust.y - exhaustH}`}
          fill="url(#pt-exhaust-grad)"
          pointerEvents="none"
        />
      ))}

      {/* 1. CAPACITY PARTS: Profile Battery & M.2 SSD with clipped thermal clouds */}
      <g clipPath="url(#pt-bat-clip)" pointerEvents="none">
        {batPct != null && (
          <>
            <rect x={batSpec.fillX} y={batFillY.toFixed(1)} width={batSpec.fillW} height={batGeom.fillH.toFixed(1)} fill="url(#pt-bat-fill)" />
            <line x1={batSpec.meniscusX1} y1={batFillY.toFixed(1)} x2={batMeniscusX2} y2={batFillY.toFixed(1)} stroke={batTone} strokeOpacity="0.72" strokeWidth="0.95" />
          </>
        )}
        {hasValidTemp(model.thermals.battery) && cBat.op > 0 && (
          <ellipse
            cx={batSpec.cloud.cx}
            cy={batSpec.cloud.cy}
            rx={batSpec.cloud.rx}
            ry={batSpec.cloud.ry}
            fill="url(#pt-cloud-bat)"
            filter="url(#pt-cloud-blur)"
            style={{ mixBlendMode: "screen" }}
          />
        )}
      </g>
      <path d={batPath} fill="none" stroke={batTone} strokeOpacity="0.54" strokeWidth="1.05" strokeLinejoin="round" pointerEvents="none" />

      <g clipPath="url(#pt-ssd-clip)" pointerEvents="none">
        {nvmePct != null && (
          <>
            <rect x={ssdX} y={ssdFillY.toFixed(1)} width={ssdW} height={(ssdFillH + 1).toFixed(1)} fill="url(#pt-ssd-fill)" />
            <line x1={ssdX} y1={ssdFillY.toFixed(1)} x2={ssdX + ssdW} y2={ssdFillY.toFixed(1)} stroke="#7bdcc5" strokeOpacity="0.68" strokeWidth="0.85" />
          </>
        )}
        {hasValidTemp(model.thermals.ssd) && cSsd.op > 0 && (
          <ellipse
            cx={profile.ssd.cloud.cx}
            cy={profile.ssd.cloud.cy}
            rx={profile.ssd.cloud.rx}
            ry={profile.ssd.cloud.ry}
            fill="url(#pt-cloud-ssd)"
            filter="url(#pt-cloud-blur)"
            style={{ mixBlendMode: "screen" }}
          />
        )}
      </g>
      <rect x={ssdX} y={ssdY1} width={ssdW} height={ssdH} rx="1.2" fill="none" stroke="rgba(123,220,197,0.50)" strokeWidth="0.9" pointerEvents="none" />

      {/* 2. THERMAL CLOUD PARTS (APU & Wi-Fi) */}
      <g filter="url(#pt-cloud-blur)" style={{ mixBlendMode: "screen" }} pointerEvents="none">
        {hasValidTemp(model.thermals.chip) && cCpu.op > 0 && (
          <ellipse cx={profile.apu.cloud.cx} cy={profile.apu.cloud.cy} rx={profile.apu.cloud.rx} ry={profile.apu.cloud.ry} fill="url(#pt-cloud-cpu)" />
        )}
        {hasValidTemp(model.thermals.wifi) && cWifi.op > 0 && (
          <ellipse cx={profile.wifi.cloud.cx} cy={profile.wifi.cloud.cy} rx={profile.wifi.cloud.rx} ry={profile.wifi.cloud.ry} fill="url(#pt-cloud-wifi)" />
        )}
      </g>
      <rect x={profile.apu.frame.x} y={profile.apu.frame.y} width={profile.apu.frame.w} height={profile.apu.frame.h} rx="1.2" fill="none" stroke="rgba(255,255,255,0.24)" strokeWidth="0.75" pointerEvents="none" />
      <rect x={profile.ram.frame.x} y={profile.ram.frame.y} width={profile.ram.frame.w} height={profile.ram.frame.h} rx="1.2" fill="none" stroke="rgba(194,165,255,0.28)" strokeWidth="0.7" pointerEvents="none" />
      <rect x={profile.wifi.frame.x} y={profile.wifi.frame.y} width={profile.wifi.frame.w} height={profile.wifi.frame.h} rx="1.2" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="0.7" pointerEvents="none" />

      {/* 3. RESTRAINED ON-CHASSIS LABELS (Capacity % + Charge Limit Dashed Line) */}
      <g fontWeight="800" textAnchor="middle" pointerEvents="none" className="pt-svg-stroke">
        {limY != null && (
          <line x1={batSpec.limitX1} y1={limY.toFixed(1)} x2={limX2} y2={limY.toFixed(1)} stroke="rgba(255,255,255,0.82)" strokeWidth="0.95" strokeDasharray="2.4 2" />
        )}
        <text x={batSpec.labelX} y={batSpec.labelY} fill="#ffffff" fontSize="11.5">{batPct != null ? `${batPct}%` : "—"}</text>
        {nvmePct != null && <text x={profile.ssd.labelX} y={profile.ssd.labelY} fill="#ffffff" fontSize="7.4">{nvmePct}%</text>}
      </g>

      {/* 4. BOTTOM RAIL: Pure-SVG Bluetooth Pill + Physical Slot Beveled TF Card */}
      {model.hasBt && (
        <g className="pt-hit" data-part="bt" onClick={() => onSelect("bt")}>
          <rect x="75" y="114" width="96" height="15" rx="7.5" fill="rgba(18,24,33,0.92)" stroke={focus === "bt" ? "rgba(255,255,255,0.6)" : "rgba(120,185,255,0.38)"} strokeWidth="0.95" />
          <path
            d="M 84.5 119.2 L 89.2 123.7 L 86.9 125.8 L 86.9 117.2 L 89.2 119.3 L 84.5 123.8"
            fill="none"
            stroke="#78b9ff"
            strokeWidth="1.15"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <text x="94.5" y="124" fill="#e8f1fa" fontSize="7.4" fontWeight="800">{model.btCount}</text>
          {btPadBrand && (
            <ControllerBrandGlyph brand={btPadBrand} size={12} x={152} y={115.5} />
          )}
          {btOtherIcons && (
            <text x={btPadBrand ? 149 : 164} y="123.8" textAnchor="end" fill="#8fd4ff" fontSize="7.0">
              {btOtherIcons}
            </text>
          )}
        </g>
      )}
      {model.hasTf && (
        <g className="pt-hit" data-part="tf" onClick={() => onSelect("tf")}>
          <rect x="191" y="114" width="40" height="3.2" rx="1.5" fill="#070a0f" />
          <path d={tfPath} fill="#171d26" />
          <g clipPath="url(#pt-tf-clip)">
            {tfFillW > 0 && (
              <>
                <rect x="194" y="115" width={tfFillW} height="12" fill="url(#pt-tf-fill)" />
                <line x1={(194 + tfFillW).toFixed(1)} y1="115" x2={(194 + tfFillW).toFixed(1)} y2="127" stroke="#e6d58a" strokeOpacity="0.72" strokeWidth="0.85" />
              </>
            )}
          </g>
          <path d={tfPath} fill="none" stroke="rgba(230,213,138,0.52)" strokeWidth="0.9" />
          <text x="211" y="123.3" textAnchor="middle" fill="#ffffff" fontSize="6.4" fontWeight="800" className="pt-svg-stroke">
            {tfPct != null ? `TF ${tfPct}%` : "TF"}
          </text>
        </g>
      )}

      {/* 5. EXACT HIT TARGETS MATCHING RETICLE BOUNDS */}
      <rect className="pt-hit" data-part="battery" x={profile.bounds.battery.x} y={profile.bounds.battery.y} width={profile.bounds.battery.w} height={profile.bounds.battery.h} fill="transparent" onClick={() => onSelect("battery")} />
      <rect className="pt-hit" data-part="fan" x={profile.bounds.fan.x} y={profile.bounds.fan.y} width={profile.bounds.fan.w} height={profile.bounds.fan.h} fill="transparent" onClick={() => onSelect("fan")} />
      {profile.fans.slice(1).map((fan) => (
        <rect
          key={fan.id}
          className="pt-hit"
          data-part="fan"
          x={fan.cx - fan.r - 2}
          y={fan.cy - fan.r - 2}
          width={(fan.r + 2) * 2}
          height={(fan.r + 2) * 2}
          fill="transparent"
          onClick={() => onSelect("fan")}
        />
      ))}
      <rect className="pt-hit" data-part="apu" x={profile.bounds.apu.x} y={profile.bounds.apu.y} width={profile.bounds.apu.w} height={profile.bounds.apu.h} fill="transparent" onClick={() => onSelect("apu")} />
      <rect className="pt-hit" data-part="ram" x={profile.bounds.ram.x} y={profile.bounds.ram.y} width={profile.bounds.ram.w} height={profile.bounds.ram.h} fill="transparent" onClick={() => onSelect("ram")} />
      <rect className="pt-hit" data-part="wifi" x={profile.bounds.wifi.x} y={profile.bounds.wifi.y} width={profile.bounds.wifi.w} height={profile.bounds.wifi.h} fill="transparent" onClick={() => onSelect("wifi")} />
      <rect className="pt-hit" data-part="nvme" x={profile.bounds.nvme.x} y={profile.bounds.nvme.y} width={profile.bounds.nvme.w} height={profile.bounds.nvme.h} fill="transparent" onClick={() => onSelect("nvme")} />
    </svg>
  );
});

export function QamHardwareStage({
  app,
  model,
  topology,
  focus,
  focusLayer,
  stageFocused = true,
  active,
  onSelectPart,
}: {
  app: PowerApp;
  model: StageModel;
  topology: HardwareTopology | null;
  focus: PartId;
  focusLayer: FocusLayer;
  stageFocused?: boolean;
  active: boolean;
  onSelectPart: (part: PartId) => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const reticleRef = useRef<HTMLDivElement>(null);
  const prevState = useRef<{ focus: PartId | null; dy: number }>({ focus: null, dy: model.deckOffsetY });
  const [scale, setScale] = useState(1);
  const profile = resolveDeviceVisualProfile(topology);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const sync = () => {
      const w = el.getBoundingClientRect().width || el.clientWidth;
      if (w > 20) {
        const next = w / 292;
        setScale((prev) => (Math.abs(prev - next) > 0.0005 ? next : prev));
      }
    };
    sync();
    const RO = el.ownerDocument?.defaultView?.ResizeObserver ?? (typeof ResizeObserver !== "undefined" ? ResizeObserver : null);
    if (!RO) return;
    const ro = new RO(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active, model.stageMode]);

  useLayoutEffect(() => {
    const el = stageRef.current;
    const ret = reticleRef.current;
    if (!ret) return;
    const measuredW = el ? el.getBoundingClientRect().width || el.clientWidth : 0;
    const liveScale = measuredW > 20 ? measuredW / 292 : scale;
    if (Math.abs(liveScale - scale) > 0.0005) setScale(liveScale);
    const internalBound = focus in profile.bounds ? profile.bounds[focus as InternalPartId] : null;
    const b = internalBound
      ? { x: internalBound.x, y: internalBound.y + model.deckOffsetY, w: internalBound.w, h: internalBound.h }
      : model.bounds[focus];
    if (!b) {
      ret.style.opacity = "0";
      return;
    }
    const isFirst = prevState.current.focus === null;
    const layoutOnly = !isFirst && prevState.current.focus === focus && prevState.current.dy !== model.deckOffsetY;
    ret.classList.toggle("instant", isFirst);
    ret.classList.toggle("layout-sync", layoutOnly);
    ret.classList.toggle("dimmed", focusLayer === "DETAIL_FOCUS" || !stageFocused);
    const pad = 2.5;
    ret.style.opacity = "";
    ret.style.transform = `translate3d(${((b.x - pad) * liveScale).toFixed(1)}px, ${((b.y - pad) * liveScale).toFixed(1)}px, 0)`;
    ret.style.width = `${((b.w + pad * 2) * liveScale).toFixed(1)}px`;
    ret.style.height = `${((b.h + pad * 2) * liveScale).toFixed(1)}px`;
    if (isFirst) {
      void ret.offsetWidth;
      ret.classList.remove("instant");
    }
    prevState.current = { focus, dy: model.deckOffsetY };
  }, [active, focus, focusLayer, stageFocused, model.bounds, model.deckOffsetY, profile, scale]);

  const spinDur = fanSpinDuration(model.fanRpm);
  const showTop = model.stageMode !== "handheld";
  const displays = topology?.usb_c.displays ?? [];
  const dock = topology?.usb_c.dock?.present ? topology.usb_c.dock : null;
  const peripherals = topology?.usb_c.peripherals ?? [];
  const extSsd = peripherals.find((p) => p.category === "storage") ?? null;
  const usbControllers = peripherals.filter((p) => p.category === "controller");
  const cableStroke = model.slowCharge ? "#f2b179" : model.reversePower ? "#62d9f5" : "#7bdcc5";
  const cableAnim = model.reversePower ? "pt-flow-rev" : "pt-flow-dash";
  const pillText = model.reversePower
    ? "← 5V"
    : model.liveInputW != null
      ? `${model.slowCharge ? "⚠" : "⚡"} ${model.liveInputW.toFixed(1)}W`
      : "USB-C";

  return (
    <div
      ref={stageRef}
      className={`pt-hw-stage pt-stage-${model.stageMode}`}
      data-active={active ? "1" : "0"}
      style={{ height: `${(model.stageHeight * scale).toFixed(2)}px` }}
    >
      {/* Top 0/1/2-Core External Hardware / Handheld BT Showcase (fixed 292x96 viewBox) */}
      <div
        className={`pt-top-ext-host${showTop ? "" : " hidden"}`}
        style={{ height: `${(96 * scale).toFixed(2)}px` }}
      >
        {showTop && (
          <svg className="pt-stage-svg" viewBox="0 0 292 96" aria-hidden="true">
            <defs>
              <linearGradient id="pt-dock-metal" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#323e4f" />
                <stop offset="100%" stopColor="#1b2330" />
              </linearGradient>
              <linearGradient id="pt-screen-glow" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#182a3a" />
                <stop offset="100%" stopColor="#0f1824" />
              </linearGradient>
            </defs>

            {model.layoutKind === "dual_dock" && dock && (
              <>
                <path d="M 154 35 L 118 35" fill="none" stroke="#0c1016" strokeWidth="5" />
                <path d="M 154 35 L 118 35" fill="none" stroke="#505c6f" strokeWidth="2.6" />
                <path d="M 154 35 L 118 35" fill="none" stroke="#78b9ff" strokeWidth="1.3" className="pt-flow-dash" />
                <g className="pt-hit" data-part="cable" onClick={() => onSelectPart("cable")}>
                  <rect x="179" y="54" width="42" height="34" fill="transparent" />
                  <path d="M 217 52 C 217 72, 188 65, 188 93" fill="none" stroke="#0c1016" strokeWidth="5.6" strokeLinecap="round" />
                  <path d="M 217 52 C 217 72, 188 65, 188 93" fill="none" stroke="#4f5b6e" strokeWidth="3.2" strokeLinecap="round" />
                  <path d="M 217 52 C 217 72, 188 65, 188 93" fill="none" stroke={cableStroke} strokeWidth="1.4" className={cableAnim} />
                  <rect x="183" y="86" width="10" height="10" rx="2.5" fill="#6b788c" stroke={focus === "cable" ? "#ffffff" : "rgba(255,255,255,0.45)"} strokeWidth={focus === "cable" ? "1.4" : "0.8"} />
                </g>
                <DisplayGraphic displays={displays} onSelect={() => onSelectPart("display")} />
                <DockSlab x={154} y={18} dock={dock} displaysCount={displays.length} peripherals={peripherals} warn={model.slowCharge} onSelect={() => onSelectPart("dock")} />
              </>
            )}

            {(model.layoutKind === "single_dock" ||
              model.layoutKind === "single_display" ||
              model.layoutKind === "single_storage" ||
              model.layoutKind === "single_controller" ||
              model.layoutKind === "single_charger") && (
              <>
                <g className="pt-hit" data-part="cable" onClick={() => onSelectPart("cable")}>
                  <path d={`M ${model.layoutKind === "single_controller" ? 106 : 122} 34 L 175 34 Q 188 34 188 46 L 188 92`} fill="none" stroke="transparent" strokeWidth="14" />
                  <path d={`M ${model.layoutKind === "single_controller" ? 106 : 122} 34 L 175 34 Q 188 34 188 46 L 188 92`} fill="none" stroke="#0c1016" strokeWidth="5.4" strokeLinecap="round" />
                  <path d={`M ${model.layoutKind === "single_controller" ? 106 : 122} 34 L 175 34 Q 188 34 188 46 L 188 92`} fill="none" stroke="#4f5b6e" strokeWidth="3" strokeLinecap="round" />
                  <path d={`M ${model.layoutKind === "single_controller" ? 106 : 122} 34 L 175 34 Q 188 34 188 46 L 188 92`} fill="none" stroke={cableStroke} strokeWidth="1.4" className={cableAnim} />
                  <rect x="183" y="85" width="10" height="9" rx="2.5" fill="#6b788c" stroke={focus === "cable" ? "#ffffff" : "rgba(255,255,255,0.45)"} strokeWidth="0.9" />
                  <rect x="196" y="23" width="74" height="22" rx="11" fill="rgba(20,27,36,0.92)" stroke={focus === "cable" ? "rgba(255,255,255,0.6)" : "rgba(123,220,197,0.42)"} strokeWidth="1" />
                  <text x="233" y="37" textAnchor="middle" fill={cableStroke} fontSize="8.2" fontWeight="800">{pillText}</text>
                </g>

                {model.layoutKind === "single_dock" && dock && (
                  <DockSlab x={10} y={18} dock={dock} displaysCount={0} peripherals={peripherals} warn={model.slowCharge} onSelect={() => onSelectPart("dock")} />
                )}
                {model.layoutKind === "single_display" && (
                  <DisplayGraphic displays={displays} onSelect={() => onSelectPart("display")} />
                )}
                {model.layoutKind === "single_storage" && (
                  <g className="pt-hit" data-part="ext_ssd" onClick={() => onSelectPart("ext_ssd")}>
                    <rect x="12" y="16" width="124" height="34" rx="6" fill="url(#pt-dock-metal)" stroke="rgba(98,217,245,0.48)" strokeWidth="1.1" />
                    <circle cx="24" cy="27" r="2.2" fill="#62d9f5" />
                    <text x="32" y="30" fill="#ffffff" fontSize="8.4" fontWeight="800">
                      {extSsd?.storage ? `${Math.round(extSsd.storage.capacity_bytes / 1073741824)} GB` : "USB"}
                    </text>
                    <text x="126" y="29.5" textAnchor="end" fill="#84e0f8" fontSize="7.2" fontWeight="700">
                      {extSsd?.speed_mbps ? `${Math.round(extSsd.speed_mbps / 1000)}G` : "USB"}
                    </text>
                    <rect x="32" y="37" width="94" height="3.8" rx="1.9" fill="rgba(255,255,255,0.1)" />
                    <rect x="32" y="37" width="52" height="3.8" rx="1.9" fill="#62d9f5" />
                  </g>
                )}
                {model.layoutKind === "single_controller" && usbControllers.length > 0 && (
                  <g className="pt-hit" data-part="ext_pad" onClick={() => onSelectPart("ext_pad")}>
                    <QamStageControllerSvg
                      brand={resolveControllerShowcaseBrand(usbControllers)}
                      x={20}
                      y={12}
                      count={usbControllers.length}
                      batPct={usbControllers.find((c) => c.battery?.percent != null)?.battery?.percent ?? null}
                      active={focus === "ext_pad"}
                    />
                  </g>
                )}
                {model.layoutKind === "single_charger" && (
                  <g className="pt-hit" data-part="charger" onClick={() => onSelectPart("charger")}>
                    <rect x="6" y="25.5" width="6" height="4" rx="1" fill="#8b98a8" />
                    <rect x="6" y="38.5" width="6" height="4" rx="1" fill="#8b98a8" />
                    <rect x="12" y="17" width="108" height="34" rx="8" fill="url(#pt-dock-metal)" stroke={model.slowCharge ? "rgba(242,177,121,0.75)" : "rgba(255,255,255,0.22)"} strokeWidth="1.1" />
                    <rect x="19" y="23" width="22" height="22" rx="6" fill={model.slowCharge ? "rgba(242,177,121,0.18)" : "rgba(123,220,197,0.16)"} />
                    <text x="30" y="37.6" textAnchor="middle" fill={model.slowCharge ? "#f2b179" : "#7bdcc5"} fontSize="11.5">{model.slowCharge ? "⚠" : "⚡"}</text>
                    <text x="48" y="33.5" fill={model.slowCharge ? "#ffd099" : "#ffffff"} fontSize="10.2" fontWeight="800">
                      {model.pdLimitW != null ? `${Math.round(model.pdLimitW)}W` : "AC"}
                    </text>
                    <text x="111" y="33" textAnchor="end" fill="#8fa2b7" fontSize="7.2" fontWeight="700">
                      {(topology?.usb_c.supply_protocol ?? "pd").toUpperCase()}
                    </text>
                    <rect x="48" y="39.5" width="63" height="3.6" rx="1.8" fill="rgba(255,255,255,0.1)" />
                    <rect x="48" y="39.5" width={Math.max(4, Math.round(63 * model.chargerLoadRatio))} height="3.6" rx="1.8" fill={model.slowCharge ? "#f2b179" : "#7bdcc5"} />
                  </g>
                )}
              </>
            )}

            {model.layoutKind === "handheld_bt" && (
              <HandheldBtShowcase
                devices={topology?.bluetooth.devices ?? []}
                active={focus === "bt"}
                onSelect={() => onSelectPart("bt")}
              />
            )}
          </svg>
        )}
      </div>

      {/* Persistent Rigid-Body Device Unit (ZERO SVG Scaling, ZERO Fan Rotor Restart!) */}
      <div
        className="pt-deck-box"
        data-device-kind={profile.kind}
        style={{
          height: `${(118 * scale).toFixed(2)}px`,
          transform: `translateY(${(model.deckOffsetY * scale).toFixed(2)}px)`,
        }}
      >
        {profile.renderMode === "webp_layers" ? (
          <>
            <img className="pt-deck-layer pt-deck-hw" src={`${ART}/front-hardware.webp`} alt="Steam Deck" />
            <img className="pt-deck-layer pt-deck-fan" src={`${ART}/front-fan-front.webp`} alt="" />
            <img
              className="pt-deck-layer pt-deck-rotor"
              src={`${ART}/front-rotor.webp`}
              alt=""
              style={{
                animationDuration: spinDur ?? "2.2s",
                animationPlayState: active && spinDur ? "running" : "paused",
              }}
            />
          </>
        ) : (
          <DeviceVectorChassis profile={profile} spinDur={spinDur} active={active} idPrefix="pt-qam-vec" />
        )}
        <DeckThermalOverlay model={model} profile={profile} btDevices={topology?.bluetooth.devices ?? []} focus={focus} onSelect={onSelectPart} />
        {profile.supportsHidOverlay && <PersistentHidSvg app={app} />}
      </div>

      {/* Persistent Spring-Animated Corner Reticle */}
      <div ref={reticleRef} className="pt-spring-reticle instant" aria-hidden="true">
        <i className="rc tl" />
        <i className="rc tr" />
        <i className="rc bl" />
        <i className="rc br" />
      </div>
    </div>
  );
}
