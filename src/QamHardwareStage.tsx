import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ControllerBrandGlyph,
  detectControllerBrand,
  QamStageControllerSvg,
  resolveControllerShowcaseBrand,
} from "./controllerBrandIcons";
import { useQamUi, type PowerApp } from "./effectRuntime";
import {
  buildFanBladePaths,
  buildShroudedRotorBladePaths,
  computeBatteryFillGeometry,
  computeTopEdgeTfCardRect,
  resolveDeviceVisualProfile,
  type DeviceVisualProfile,
  type InternalPartId,
} from "./deviceVisualProfile";
import {
  computeExternalCableRouting,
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
  ["M1", HID_BTN.L4 | HID_BTN.L5],
  ["M2", HID_BTN.R4 | HID_BTN.R5],
  ["VIEW", HID_BTN.VIEW],
  ["MENU", HID_BTN.MENU],
  ["STEAM", HID_BTN.STEAM],
  ["QAM", HID_BTN.QAM],
];

const PersistentHidSvg = memo(function PersistentHidSvg({
  app,
  profile,
}: {
  app: PowerApp;
  profile: DeviceVisualProfile;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const prevVis = useRef({ lp: false, rp: false });
  const hidLayout = profile.hidLayout;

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
  }, [app, profile.variant]);

  const { ls, rs, trackpads, dpad, abxy, shoulders, systemButtons, backPaddles } = hidLayout;
  const dpHalfT = dpad.armThick / 2;
  const dpOffset = dpHalfT + 0.2;
  const renderSysBtn = (id: "VIEW" | "MENU" | "STEAM" | "QAM", spec: typeof systemButtons.view) => {
    const cx = spec.x + spec.w / 2;
    const cy = spec.y + spec.h / 2;
    const tf = spec.skewDeg ? `translate(${cx.toFixed(2)}, ${cy.toFixed(2)}) skewX(${spec.skewDeg}) translate(${(-cx).toFixed(2)}, ${(-cy).toFixed(2)})` : undefined;
    return (
      <rect
        key={id}
        className="pt-hid-fade"
        data-hid-el={id}
        x={spec.x}
        y={spec.y}
        width={spec.w}
        height={spec.h}
        rx={spec.rx}
        transform={tf}
        fill="#ffffff"
        stroke="#7bdcc5"
        strokeWidth="0.45"
      />
    );
  };

  return (
    <svg
      ref={svgRef}
      className="pt-stage-svg pt-hid-svg"
      viewBox="0 0 292 118"
      data-hid-variant={profile.variant}
      aria-hidden="true"
    >
      <defs>
        <clipPath id="pt-clip-l2">
          <rect x={shoulders.l2X + 0.5} y={shoulders.y + 0.5} width="21" height="3.2" rx="1.5" />
        </clipPath>
        <clipPath id="pt-clip-r2">
          <rect x={shoulders.r2X + 0.5} y={shoulders.y + 0.5} width="21" height="3.2" rx="1.5" />
        </clipPath>
      </defs>
      <g pointerEvents="none">
        <g className="pt-hid-fade" id="pt-hid-l2">
          <rect x={shoulders.l2X} y={shoulders.y} width="22" height="4.2" rx="2" fill="rgba(14,19,26,0.9)" stroke="#62d9f5" strokeWidth="0.7" />
          <g clipPath="url(#pt-clip-l2)">
            <rect className="pt-hid-trig-fill" id="pt-hid-l2-fill" x={shoulders.l2X + 0.5} y={shoulders.y + 0.5} width="21" height="3.2" rx="1.5" fill="#62d9f5" style={{ transform: "translateX(-21px)" }} />
          </g>
          <text id="pt-hid-l2-txt" x={shoulders.l2X + 11} y={shoulders.y - 2.3} textAnchor="middle" fill="#8ee2f8" fontSize="6.2" fontWeight="800">L2 0%</text>
        </g>
        <g className="pt-hid-fade" data-hid-el="L1">
          <rect x={shoulders.l1X} y={shoulders.y} width="18" height="4.2" rx="2" fill="#7bdcc5" stroke="#ffffff" strokeWidth="0.7" />
          <text x={shoulders.l1X + 9} y={shoulders.y - 2.3} textAnchor="middle" fill="#ffffff" fontSize="6.2" fontWeight="800">L1</text>
        </g>
        <g className="pt-hid-fade" data-hid-el="R1">
          <rect x={shoulders.r1X} y={shoulders.y} width="18" height="4.2" rx="2" fill="#7bdcc5" stroke="#ffffff" strokeWidth="0.7" />
          <text x={shoulders.r1X + 9} y={shoulders.y - 2.3} textAnchor="middle" fill="#ffffff" fontSize="6.2" fontWeight="800">R1</text>
        </g>
        <g className="pt-hid-fade" id="pt-hid-r2">
          <rect x={shoulders.r2X} y={shoulders.y} width="22" height="4.2" rx="2" fill="rgba(14,19,26,0.9)" stroke="#62d9f5" strokeWidth="0.7" />
          <g clipPath="url(#pt-clip-r2)">
            <rect className="pt-hid-trig-fill" id="pt-hid-r2-fill" x={shoulders.r2X + 0.5} y={shoulders.y + 0.5} width="21" height="3.2" rx="1.5" fill="#62d9f5" style={{ transform: "translateX(21px)" }} />
          </g>
          <text id="pt-hid-r2-txt" x={shoulders.r2X + 11} y={shoulders.y - 2.3} textAnchor="middle" fill="#8ee2f8" fontSize="6.2" fontWeight="800">R2 0%</text>
        </g>

        {backPaddles.map((pad) => (
          <g key={pad.id} className="pt-hid-fade" data-hid-el={pad.id}>
            {pad.path ? (
              <path d={pad.path} fill="rgba(123,220,197,0.34)" stroke="#7bdcc5" strokeWidth="1.2" strokeDasharray="2.5 1.8" strokeLinejoin="round" />
            ) : (
              <rect x={pad.x} y={pad.y} width={pad.w} height={pad.h} rx="3" fill="rgba(123,220,197,0.34)" stroke="#7bdcc5" strokeWidth="1.2" strokeDasharray="2.5 1.8" />
            )}
            <text x={pad.labelX ?? (pad.x + pad.w / 2)} y={pad.labelY ?? (pad.y + pad.h * 0.71)} textAnchor="middle" fill="#ffffff" fontSize="5.4" fontWeight="800">{pad.label}</text>
          </g>
        ))}

        {/* Profile-calibrated Left & Right Sticks */}
        <g className="pt-hid-fade pt-hid-stick" id="pt-hid-ls">
          <circle className="pt-hid-stick-ring" cx={ls.cx} cy={ls.cy} r={ls.r} fill="none" />
          <g className="pt-hid-stick-wrap" id="pt-hid-ls-wrap" style={{ transform: "translate(0px, 0px)" }}>
            <circle className="pt-hid-stick-dot" cx={ls.cx} cy={ls.cy} r="3.4" />
          </g>
        </g>
        <g className="pt-hid-fade pt-hid-stick" id="pt-hid-rs">
          <circle className="pt-hid-stick-ring" cx={rs.cx} cy={rs.cy} r={rs.r} fill="none" />
          <g className="pt-hid-stick-wrap" id="pt-hid-rs-wrap" style={{ transform: "translate(0px, 0px)" }}>
            <circle className="pt-hid-stick-dot" cx={rs.cx} cy={rs.cy} r="3.4" />
          </g>
        </g>

        {trackpads && (
          [
            ["pt-hid-lp", trackpads.lp.x, trackpads.lp.y],
            ["pt-hid-rp", trackpads.rp.x, trackpads.rp.y],
          ] as const
        ).map(([id, bx, by]) => (
          <g key={id} className="pt-hid-fade pt-hid-tpad" id={id}>
            <rect className="pt-hid-tpad-box" x={bx} y={by} width="31" height="31" rx="4.5" />
            <g className="pt-hid-tpad-cursor" id={`${id}-cursor`} style={{ transform: "translate(15.5px, 15.5px)" }}>
              <circle className="pt-hid-tpad-halo" cx={bx} cy={by} r="5.8" fill="none" stroke="rgba(123,220,197,0.42)" strokeWidth="0.8" />
              <circle className="pt-hid-tpad-ripple" cx={bx} cy={by} r="8" fill="none" stroke="#7bdcc5" strokeWidth="1.2" />
              <circle className="pt-hid-tpad-dot" cx={bx} cy={by} r="2.9" />
            </g>
          </g>
        ))}

        {/* Profile-calibrated D-Pad directional highlights */}
        <rect className="pt-hid-fade" data-hid-el="DU" x={(dpad.cx - dpHalfT).toFixed(2)} y={(dpad.cy - dpOffset - dpad.armLen).toFixed(2)} width={dpad.armThick} height={dpad.armLen} rx="1.2" fill="#ffffff" stroke="#7bdcc5" strokeWidth="0.4" />
        <rect className="pt-hid-fade" data-hid-el="DD" x={(dpad.cx - dpHalfT).toFixed(2)} y={(dpad.cy + dpOffset).toFixed(2)} width={dpad.armThick} height={dpad.armLen} rx="1.2" fill="#ffffff" stroke="#7bdcc5" strokeWidth="0.4" />
        <rect className="pt-hid-fade" data-hid-el="DL" x={(dpad.cx - dpOffset - dpad.armLen).toFixed(2)} y={(dpad.cy - dpHalfT).toFixed(2)} width={dpad.armLen} height={dpad.armThick} rx="1.2" fill="#ffffff" stroke="#7bdcc5" strokeWidth="0.4" />
        <rect className="pt-hid-fade" data-hid-el="DR" x={(dpad.cx + dpOffset).toFixed(2)} y={(dpad.cy - dpHalfT).toFixed(2)} width={dpad.armLen} height={dpad.armThick} rx="1.2" fill="#ffffff" stroke="#7bdcc5" strokeWidth="0.4" />

        {/* Profile-calibrated ABXY face button highlights */}
        <circle className="pt-hid-fade" data-hid-el="Y" cx={abxy.cx} cy={abxy.cy - abxy.spread} r={abxy.btnR} fill="#ffffff" stroke="#7bdcc5" strokeWidth="0.55" />
        <circle className="pt-hid-fade" data-hid-el="B" cx={abxy.cx + abxy.spread} cy={abxy.cy} r={abxy.btnR} fill="#ffffff" stroke="#7bdcc5" strokeWidth="0.55" />
        <circle className="pt-hid-fade" data-hid-el="A" cx={abxy.cx} cy={abxy.cy + abxy.spread} r={abxy.btnR} fill="#ffffff" stroke="#7bdcc5" strokeWidth="0.55" />
        <circle className="pt-hid-fade" data-hid-el="X" cx={abxy.cx - abxy.spread} cy={abxy.cy} r={abxy.btnR} fill="#ffffff" stroke="#7bdcc5" strokeWidth="0.55" />

        {renderSysBtn("VIEW", systemButtons.view)}
        {renderSysBtn("MENU", systemButtons.menu)}
        {renderSysBtn("STEAM", systemButtons.steam)}
        {renderSysBtn("QAM", systemButtons.qam)}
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

function buildVoluteChamberPath(cx: number, cy: number, r: number, side: "left" | "right", topY: number): string {
  const outerR = r + 2.2;
  const throatHalf = outerR * 0.78;
  const xL = side === "left" ? cx - outerR : cx - throatHalf;
  const xR = side === "right" ? cx + outerR : cx + throatHalf;
  return [
    `M ${xL.toFixed(1)} ${(topY + 0.6).toFixed(1)}`,
    `L ${xR.toFixed(1)} ${(topY + 0.6).toFixed(1)}`,
    `L ${(cx + outerR).toFixed(1)} ${(cy - 2).toFixed(1)}`,
    `A ${outerR.toFixed(1)} ${outerR.toFixed(1)} 0 1 1 ${(cx - outerR).toFixed(1)} ${(cy - 2).toFixed(1)}`,
    "Z",
  ].join(" ");
}

function buildIntakeHolePath(cx: number, cy: number, rEye: number, cutSide: "circle" | "right_top" | "left_top" = "circle"): string {
  const re = rEye.toFixed(2);
  if (cutSide === "right_top") {
    const a1 = (-70 * Math.PI) / 180;
    const a2 = (16 * Math.PI) / 180;
    const x1 = (cx + rEye * Math.cos(a1)).toFixed(2);
    const y1 = (cy + rEye * Math.sin(a1)).toFixed(2);
    const x2 = (cx + rEye * Math.cos(a2)).toFixed(2);
    const y2 = (cy + rEye * Math.sin(a2)).toFixed(2);
    return `M ${x1} ${y1} L ${x2} ${y2} A ${re} ${re} 0 1 1 ${x1} ${y1} Z`;
  }
  if (cutSide === "left_top") {
    const a1 = (-110 * Math.PI) / 180;
    const a2 = (-196 * Math.PI) / 180;
    const x1 = (cx + rEye * Math.cos(a1)).toFixed(2);
    const y1 = (cy + rEye * Math.sin(a1)).toFixed(2);
    const x2 = (cx + rEye * Math.cos(a2)).toFixed(2);
    const y2 = (cy + rEye * Math.sin(a2)).toFixed(2);
    return `M ${x1} ${y1} A ${re} ${re} 0 1 1 ${x2} ${y2} L ${x1} ${y1} Z`;
  }
  return `M ${(cx - rEye).toFixed(2)} ${cy.toFixed(2)} A ${re} ${re} 0 1 0 ${(cx + rEye).toFixed(2)} ${cy.toFixed(2)} A ${re} ${re} 0 1 0 ${(cx - rEye).toFixed(2)} ${cy.toFixed(2)} Z`;
}

export const DeviceVectorChassis = memo(function DeviceVectorChassis({
  profile,
  spinDur,
  active,
  hasTf = false,
  idPrefix = "pt-vec",
  className = "pt-stage-svg pt-deck-layer pt-deck-hw",
}: {
  profile: DeviceVisualProfile;
  spinDur: string | null;
  active: boolean;
  hasTf?: boolean;
  idPrefix?: string;
  className?: string;
}) {
  const vec = profile.vectorChassis;
  if (!vec) return null;
  const shellGradId = `${idPrefix}-shell`;
  const rimGradId = `${idPrefix}-rim`;
  const gripGradId = `${idPrefix}-grip`;
  const batGradId = `${idPrefix}-bat`;
  const copperGradId = `${idPrefix}-copper`;
  const deckShroudGradId = `${idPrefix}-deck-shroud`;
  const shroudGradId = `${idPrefix}-shroud`;
  const bladeGradId = `${idPrefix}-blade`;
  const stickDomeId = `${idPrefix}-stick-dome`;
  const btnDomeId = `${idPrefix}-btn-dome`;
  const haloGradId = `${idPrefix}-halo`;
  const outlineClipId = `${idPrefix}-outline-clip`;
  const batMaskId = `${idPrefix}-bat-mask`;
  const isSpinning = active && spinDur != null;

  const isRog = vec.theme === "mecha_rog";
  const isRogXbox = vec.theme === "obsidian_rog_xbox";
  const isSand = vec.theme === "sandstorm_claw8";
  const isDeckDark = vec.theme === "obsidian_deck";

  const shellStops = isRogXbox
    ? ["#1b2129", "#0f1319", "#06080c"]
    : isRog
      ? ["#233244", "#141f2d", "#080d14"]
      : isSand
        ? ["#202c3c", "#101824", "#080d14"]
        : isDeckDark
          ? ["#1e2b3c", "#111925", "#070c13"]
          : ["#1a2636", "#101824", "#080d14"];
  const gripPlateStops = isSand
    ? ["rgba(198, 184, 158, 0.22)", "rgba(154, 140, 116, 0.14)", "rgba(104, 92, 74, 0.09)"]
    : isRogXbox
      ? ["rgba(56, 68, 84, 0.30)", "rgba(24, 31, 40, 0.26)", "rgba(10, 14, 20, 0.22)"]
      : ["rgba(148, 184, 220, 0.12)", "rgba(84, 112, 142, 0.07)", "rgba(38, 56, 76, 0.04)"];

  const apu = profile.apu.frame;
  const wifi = profile.wifi.frame;
  const ssd = profile.ssd;
  const bat = profile.battery;
  const finTopY = vec.finStacks[0] ? vec.finStacks[0].y + vec.finStacks[0].h : 16;
  const leftGripW = vec.bezelRect.x;
  const rightGripX = vec.bezelRect.x + vec.bezelRect.w;
  const rightGripW = Math.max(0, 292 - rightGripX);

  return (
    <svg
      className={className}
      viewBox={profile.viewBox}
      data-device-kind={profile.kind}
      data-device-variant={profile.variant}
      aria-label={profile.displayName}
    >
      <style>{`
        @keyframes ptVecSpinCCW { from { transform: rotate(0deg); } to { transform: rotate(-360deg); } }
        @keyframes ptVecSpinCW { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .pt-vec-rotor-ccw { transform-origin: 0px 0px; animation: ptVecSpinCCW 2.2s linear infinite; }
        .pt-vec-rotor-cw { transform-origin: 0px 0px; animation: ptVecSpinCW 2.2s linear infinite; }
      `}</style>
      <defs>
        <clipPath id={outlineClipId}>
          <path d={vec.chassisOutlinePath} />
        </clipPath>
        <mask id={batMaskId}>
          <rect x="0" y="0" width="292" height="118" fill="#ffffff" />
          <circle cx={vec.dpad.cx} cy={vec.dpad.cy} r="11.8" fill="#181818" />
          {vec.sticks[1] && <circle cx={vec.sticks[1].cx} cy={vec.sticks[1].cy} r={vec.sticks[1].r + 2.8} fill="#181818" />}
          {(vec.trackpadRects ?? []).map((tp, idx) => (
            <rect key={`msk-tp-${idx}`} x={tp.x - 1.5} y={tp.y - 1.5} width={tp.w + 3} height={tp.h + 3} rx="5" fill="#141414" />
          ))}
          {vec.speakerGrilles.map((sg, idx) => (
            <circle key={`msk-sp-${idx}`} cx={sg.cx} cy={sg.cy} r="8.2" fill="#161616" />
          ))}
          {(vec.verticalSlashSpeakers ?? []).map((vs, idx) => (
            <rect
              key={`msk-vs-${idx}`}
              x={vs.x - 5.2}
              y={vs.y1 - 2.5}
              width="10.4"
              height={vs.y2 - vs.y1 + 5.0}
              rx="3.5"
              fill="#181818"
            />
          ))}
        </mask>
        <linearGradient id={shellGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={shellStops[0]} stopOpacity="0.96" />
          <stop offset="55%" stopColor={shellStops[1]} stopOpacity="0.98" />
          <stop offset="100%" stopColor={shellStops[2]} stopOpacity="0.99" />
        </linearGradient>
        <linearGradient id={rimGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#9ed2fc" stopOpacity={isRog ? "0.64" : "0.52"} />
          <stop offset="50%" stopColor="#74a8d8" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#5884b0" stopOpacity="0.38" />
        </linearGradient>
        <linearGradient id={batGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#122030" />
          <stop offset="100%" stopColor="#0b141f" />
        </linearGradient>
        <linearGradient id={shroudGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#223244" stopOpacity="0.74" />
          <stop offset="100%" stopColor="#101824" stopOpacity="0.82" />
        </linearGradient>
        <linearGradient id={bladeGradId} x1="0" y1="-1" x2="1" y2="1">
          <stop offset="0%" stopColor="#84a4c6" />
          <stop offset="55%" stopColor="#384a5e" />
          <stop offset="100%" stopColor="#1b2634" />
        </linearGradient>
        <radialGradient id={stickDomeId} cx="38%" cy="34%" r="65%">
          <stop offset="0%" stopColor="#3b4e64" />
          <stop offset="58%" stopColor="#1b2635" />
          <stop offset="100%" stopColor="#0e1520" />
        </radialGradient>
        <radialGradient id={btnDomeId} cx="36%" cy="30%" r="68%">
          <stop offset="0%" stopColor="#485e78" />
          <stop offset="55%" stopColor="#1f2c3d" />
          <stop offset="100%" stopColor="#101823" />
        </radialGradient>
        <linearGradient id={gripGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={gripPlateStops[0]} />
          <stop offset="55%" stopColor={gripPlateStops[1]} />
          <stop offset="100%" stopColor={gripPlateStops[2]} />
        </linearGradient>
        <linearGradient id={copperGradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#d8aa67" />
          <stop offset="52%" stopColor="#c18f4c" />
          <stop offset="100%" stopColor="#9f6f34" />
        </linearGradient>
        <linearGradient id={deckShroudGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#253445" stopOpacity="0.91" />
          <stop offset="100%" stopColor="#182331" stopOpacity="0.95" />
        </linearGradient>
        <radialGradient id={haloGradId} cx="50%" cy="50%" r="50%">
          <stop offset="64%" stopColor={vec.stickHalo === "rog_aura" ? "#7cd4ff" : vec.stickHalo === "xbox_rog_aura" ? "#38bdf8" : "#5ce1e6"} stopOpacity="0" />
          <stop offset="86%" stopColor={vec.stickHalo === "rog_aura" ? "#8cc8ff" : vec.stickHalo === "xbox_rog_aura" ? "#38bdf8" : "#62e3dc"} stopOpacity={vec.stickHalo === "xbox_rog_aura" ? "0.50" : "0.38"} />
          <stop offset="100%" stopColor={vec.stickHalo === "rog_aura" ? "#c2a5ff" : vec.stickHalo === "xbox_rog_aura" ? "#0ea5e9" : "#62d9f5"} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${haloGradId}-rs`} cx="50%" cy="50%" r="50%">
          <stop offset="64%" stopColor="#4ade80" stopOpacity="0" />
          <stop offset="86%" stopColor="#4ade80" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#22c55e" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* 1. Rear L2/R2 trigger tips, sculpted L1/R1 bumpers & top-rim ports/TF slot */}
      {vec.triggerCapPaths.map((d, idx) => (
        <path key={`tr-${idx}`} d={d} fill="#1a2636" stroke="rgba(142, 196, 242, 0.42)" strokeWidth="0.65" />
      ))}
      {vec.bumperPaths.map((d, idx) => (
        <path key={`bm-${idx}`} d={d} fill="#26364a" stroke="rgba(170, 214, 250, 0.50)" strokeWidth="0.75" />
      ))}
      {vec.topPortRects.map((pr, idx) => (
        <rect key={`io-${idx}`} x={pr.x} y={pr.y} width={pr.w} height={pr.h} rx="0.6" fill="#0d1520" stroke="rgba(142, 194, 242, 0.46)" strokeWidth="0.5" />
      ))}
      {profile.supportsTfSlot && vec.tfSlotRect && !hasTf && (
        <rect
          x={vec.tfSlotRect.x}
          y={vec.tfSlotRect.y}
          width={vec.tfSlotRect.w}
          height={Math.min(1.6, vec.tfSlotRect.h)}
          rx="0.5"
          fill="#0a111a"
          stroke="rgba(138, 182, 220, 0.28)"
          strokeWidth="0.45"
        />
      )}

      {/* 2. Orthographic Outer Chassis Silhouette + Recessed Central X-Ray Bay */}
      <path
        d={vec.chassisOutlinePath}
        fill={`url(#${shellGradId})`}
        stroke={`url(#${rimGradId})`}
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path d={vec.fresnelRimPath} fill="none" stroke="rgba(164, 208, 246, 0.12)" strokeWidth="1.2" strokeLinejoin="round" />
      <rect
        x={vec.bezelRect.x}
        y={vec.bezelRect.y - (isDeckDark ? 0.2 : 1.2)}
        width={vec.bezelRect.w}
        height={vec.bezelRect.h + (isDeckDark ? 1.8 : 3.4)}
        rx="2.6"
        fill="rgba(5, 9, 15, 0.56)"
      />

      {/* 3. Harmonized Recessed Dark Multi-Cell Battery (Underneath Frosted Grip Deck & Controls!) */}
      <g mask={`url(#${batMaskId})`}>
        <path
          d={bat.path}
          fill={`url(#${batGradId})`}
          fillOpacity="0.86"
          stroke="rgba(98, 200, 218, 0.34)"
          strokeWidth="0.75"
          strokeLinejoin="round"
        />
        {vec.batteryCells.map((c, idx) => (
          <rect
            key={`bc-${idx}`}
            x={c.x}
            y={c.y}
            width={c.w}
            height={c.h}
            rx="1.8"
            fill="rgba(22, 38, 56, 0.30)"
            stroke="rgba(128, 186, 224, 0.14)"
            strokeWidth="0.5"
          />
        ))}
      </g>

      {/* 4. Exhaust Fin Stacks, Mainboard Substrate & Background Heatpipes */}
      {(vec.boardPaths ?? []).map((d, idx) => (
        <path
          key={`pcb-${idx}`}
          d={d}
          fill="rgba(16, 36, 52, 0.50)"
          stroke="rgba(108, 166, 210, 0.24)"
          strokeWidth="0.58"
          strokeLinejoin="round"
        />
      ))}
      {vec.finStacks.map((fin, idx) => {
        const finCount = fin.finCount ?? 15;
        if (fin.bareFins) {
          return (
            <g key={`fin-${idx}`} data-fin-stack="bare">
              <rect
                x={fin.x - 0.8}
                y={fin.y - 0.3}
                width={fin.w + 1.6}
                height={fin.h + 0.7}
                rx="0.8"
                fill="rgba(7, 12, 19, 0.72)"
              />
              {Array.from({ length: finCount }, (_, i) => {
                const fx = fin.x + i * (fin.w / Math.max(1, finCount - 1));
                return (
                  <line
                    key={i}
                    x1={fx.toFixed(2)}
                    y1={fin.y}
                    x2={fx.toFixed(2)}
                    y2={fin.y + fin.h}
                    stroke={i % 2 === 0 ? "rgba(180, 212, 240, 0.68)" : "rgba(140, 176, 208, 0.54)"}
                    strokeWidth="0.72"
                    strokeLinecap="butt"
                  />
                );
              })}
            </g>
          );
        }
        return (
          <g key={`fin-${idx}`} opacity="0.44">
            <rect x={fin.x} y={fin.y} width={fin.w} height={fin.h} rx="0.8" fill="#0f1722" stroke="rgba(158, 196, 232, 0.34)" strokeWidth="0.55" />
            {Array.from({ length: finCount }, (_, i) => {
              const fx = fin.x + 1.5 + i * ((fin.w - 3.0) / Math.max(1, finCount - 1));
              return (
                <line
                  key={i}
                  x1={fx.toFixed(2)}
                  y1={fin.y + 0.5}
                  x2={fx.toFixed(2)}
                  y2={fin.y + fin.h - 0.5}
                  stroke={i % 2 === 0 ? "rgba(182, 216, 246, 0.40)" : "rgba(116, 154, 188, 0.24)"}
                  strokeWidth="0.52"
                />
              );
            })}
          </g>
        );
      })}
      {vec.heatpipePaths.length > 0 && (
        <g opacity="0.24" fill="none" strokeLinecap="round" strokeLinejoin="round">
          {vec.heatpipePaths.map((d, idx) => (
            <g key={`hp-${idx}`}>
              <path d={d} stroke="rgba(164, 198, 230, 0.28)" strokeWidth="2.8" />
              <path d={d} stroke="#6c87a4" strokeWidth="2.2" />
            </g>
          ))}
        </g>
      )}

      {/* 5. Core Silicon Packages: SSD, Wi-Fi, APU & RAM */}
      {!ssd.underFan && (
        <rect
          x={ssd.x}
          y={ssd.y1}
          width={ssd.w}
          height={ssd.h}
          rx="1.2"
          fill="#10364e"
          stroke="rgba(107, 214, 195, 0.72)"
          strokeWidth="0.78"
        />
      )}
      <rect
        x={wifi.x}
        y={wifi.y}
        width={wifi.w}
        height={wifi.h}
        rx="1.1"
        fill="#17352c"
        stroke="rgba(245, 185, 99, 0.68)"
        strokeWidth="0.72"
      />

      <g>
        {(vec.apuTabs ?? []).map((tb, idx) => (
          <rect
            key={`aputab-${idx}`}
            x={tb.x}
            y={tb.y}
            width={tb.w}
            height={tb.h}
            rx="0.55"
            fill="#324960"
            stroke="rgba(176, 214, 248, 0.44)"
            strokeWidth="0.45"
          />
        ))}
        <rect
          x={apu.x}
          y={apu.y}
          width={apu.w}
          height={apu.h}
          rx="1.5"
          fill={isDeckDark ? "#111b27" : "#192e42"}
          stroke={isDeckDark ? "rgba(124, 188, 236, 0.58)" : "rgba(124, 212, 255, 0.82)"}
          strokeWidth="0.82"
        />
        {vec.socStyle === "meteor_lake_tiles" && (
          <rect
            x={apu.x + 8.5}
            y={apu.y + 3.8}
            width={apu.w - 17.0}
            height={apu.h - 7.7}
            rx="0.8"
            fill="#284763"
            stroke="rgba(182, 235, 255, 0.52)"
            strokeWidth="0.5"
          />
        )}
        {vec.socStyle === "lunar_lake_mop" && (
          <g>
            <rect x={apu.x + 2.0} y={apu.y + 2.6} width="11.0" height="18.4" rx="0.7" fill="#284863" stroke="rgba(174, 228, 255, 0.52)" strokeWidth="0.5" />
            <rect x={apu.x + 14.3} y={apu.y + 2.6} width="7.2" height="8.8" rx="0.6" fill="#252842" stroke="rgba(182, 156, 255, 0.80)" strokeWidth="0.62" />
            <rect x={apu.x + 14.3} y={apu.y + 12.2} width="7.2" height="8.8" rx="0.6" fill="#252842" stroke="rgba(182, 156, 255, 0.80)" strokeWidth="0.62" />
          </g>
        )}
        {vec.socStyle === "ryzen_strix_point" && (
          <g>
            <rect
              x={apu.x + 3.6}
              y={apu.y + 3.2}
              width={apu.w - 7.2}
              height={apu.h - 6.4}
              rx="0.9"
              fill="#233f59"
              stroke="rgba(164, 230, 255, 0.64)"
              strokeWidth="0.55"
            />
            <line
              x1={apu.x + 9.8}
              y1={apu.y + 3.6}
              x2={apu.x + 9.8}
              y2={apu.y + apu.h - 3.6}
              stroke="rgba(123, 220, 197, 0.34)"
              strokeWidth="0.45"
            />
          </g>
        )}
        {vec.socStyle === "ryzen_phoenix" && (
          <rect
            x={isDeckDark ? apu.x + 2.2 : apu.x + 4.4}
            y={isDeckDark ? apu.y + 2.2 : apu.y + 3.8}
            width={isDeckDark ? apu.w - 4.4 : apu.w - 8.8}
            height={isDeckDark ? apu.h - 4.4 : apu.h - 8.0}
            rx="0.8"
            fill={isDeckDark ? "#0b121c" : "#294864"}
            stroke={isDeckDark ? "rgba(136, 186, 228, 0.28)" : "rgba(182, 235, 255, 0.55)"}
            strokeWidth="0.5"
          />
        )}
        {vec.socStyle === "generic_bga" && (
          <rect
            x={apu.x + 4.8}
            y={apu.y + 4.8}
            width={apu.w - 9.6}
            height={apu.h - 9.6}
            rx="1.0"
            fill="#24384e"
            stroke="rgba(154, 214, 250, 0.50)"
            strokeWidth="0.55"
          />
        )}
        {vec.ramChips.map((rc, idx) => (
          <rect
            key={`ram-${idx}`}
            x={rc.x}
            y={rc.y}
            width={rc.w}
            height={rc.h}
            rx="0.75"
            fill="#20263c"
            stroke="rgba(182, 156, 255, 0.78)"
            strokeWidth="0.65"
          />
        ))}
      </g>

      {/* 5b. Blower Mounting Backplates & Flattened Copper Heatpipe (Over APU coldplate, tucked under Blower Front Lip) */}
      {profile.fans.map((fan) =>
        fan.backplatePath ? (
          <path
            key={`bp-${fan.id}`}
            d={fan.backplatePath}
            fill="rgba(15, 24, 35, 0.86)"
            stroke="rgba(118, 162, 202, 0.22)"
            strokeWidth="0.48"
            strokeLinejoin="round"
          />
        ) : null,
      )}
      {vec.copperHeatpipe && (
        <g data-copper-heatpipe="1">
          <path
            d={vec.copperHeatpipe.bodyPath}
            fill={`url(#${copperGradId})`}
            fillOpacity="0.90"
            stroke="rgba(78, 52, 22, 0.78)"
            strokeWidth="0.48"
            strokeLinejoin="round"
          />
          <path
            d={vec.copperHeatpipe.creasePath}
            fill="none"
            stroke="rgba(86, 56, 22, 0.62)"
            strokeWidth="0.56"
            strokeLinecap="round"
          />
          <path
            d={vec.copperHeatpipe.highlightPath}
            fill="none"
            stroke="rgba(244, 216, 162, 0.52)"
            strokeWidth="0.38"
            strokeLinecap="round"
          />
        </g>
      )}

      {/* 6. Authentic Cooling Blower Assemblies (Valve Shrouded 27-Blade Impeller vs MSI HyperFlow vs ROG FCN D-Chord) */}
      {profile.fans.map((fan) => {
        const isShrouded = fan.rotorStyle === "shrouded_thin";
        const actualHoleR = fan.holeR ?? fan.r * 0.88;
        const actualHubR = fan.hubR ?? fan.r * 0.42;
        const hubRatio = Math.min(0.72, Math.max(0.32, (actualHubR - 0.3) / fan.r));
        const ringR = fan.shroudRingR ?? fan.r * 0.97;
        const blades = isShrouded
          ? buildShroudedRotorBladePaths(ringR - 0.05, fan.bladeCount, Math.max(2.2, actualHubR - 0.15))
          : buildFanBladePaths(fan.r, fan.bladeCount, fan.direction, hubRatio, fan.sweepSign);
        const volutePath = fan.housingPath ?? buildVoluteChamberPath(fan.cx, fan.cy, fan.r, fan.voluteSide, finTopY);
        const holePath = buildIntakeHolePath(fan.cx, fan.cy, actualHoleR, fan.cutSide ?? "circle");
        const shroudCompound = `${volutePath} ${holePath}`;
        const dotAng = ((fan.balanceDotDeg ?? -90) * Math.PI) / 180;
        const dotX = (Math.cos(dotAng) * actualHubR * 0.64).toFixed(2);
        const dotY = (Math.sin(dotAng) * actualHubR * 0.64).toFixed(2);
        const hf = fan.hyperFlowNeck;

        return (
          <g key={fan.id} data-fan-housing={fan.id} data-fan-rotor-style={fan.rotorStyle ?? "open_airfoil"}>
            {hf && (
              <g>
                <rect x={hf.x} y={hf.y} width={hf.w} height={hf.h} rx="0.7" fill="#111a26" stroke="rgba(148, 192, 232, 0.42)" strokeWidth="0.58" />
                <rect x={hf.slotX} y={hf.y + 0.8} width={hf.slotW} height={Math.max(1.8, hf.h - 1.6)} rx="0.5" fill="#090f17" stroke="rgba(132, 178, 220, 0.36)" strokeWidth="0.48" />
                {hf.slotFins > 1 &&
                  Array.from({ length: hf.slotFins }, (_, i) => {
                    const fx = hf.slotX + 1.2 + i * ((hf.slotW - 2.4) / (hf.slotFins - 1));
                    return (
                      <line
                        key={i}
                        x1={fx.toFixed(2)}
                        y1={hf.y + 1.2}
                        x2={fx.toFixed(2)}
                        y2={hf.y + hf.h - 1.2}
                        stroke="rgba(176, 212, 244, 0.38)"
                        strokeWidth="0.46"
                      />
                    );
                  })}
                {hf.posts.map((px, i) => (
                  <rect key={i} x={px} y={hf.y + 0.3} width="2.2" height={hf.h - 0.5} rx="0.4" fill="#1c293a" stroke="rgba(162, 204, 242, 0.44)" strokeWidth="0.46" />
                ))}
              </g>
            )}

            <path
              d={volutePath}
              fill={isShrouded ? "#141e2b" : "#080e16"}
              stroke={isShrouded ? "none" : "rgba(164, 210, 248, 0.58)"}
              strokeWidth={isShrouded ? "0" : "0.82"}
              strokeLinejoin="round"
            />
            <circle
              cx={fan.cx}
              cy={fan.cy}
              r={isShrouded ? actualHoleR : actualHoleR + 0.5}
              fill={isShrouded ? "#060b12" : "#080f18"}
              stroke={isShrouded ? "none" : "rgba(116, 168, 212, 0.18)"}
              strokeWidth={isShrouded ? "0" : "0.45"}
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
                {isShrouded ? (
                  <>
                    {blades.map((d, idx) => {
                      const isAccent = idx === fan.accentBladeIndex;
                      return (
                        <g key={idx}>
                          <path d={d} fill="none" stroke="rgba(7, 12, 20, 0.68)" strokeWidth={isAccent ? "1.02" : "0.86"} strokeLinecap="round" />
                          <path
                            d={d}
                            fill="none"
                            stroke={isAccent ? "#ebd06b" : "#9dc0e2"}
                            strokeWidth={isAccent ? "0.72" : "0.56"}
                            strokeLinecap="round"
                            data-accent-blade={isAccent ? "1" : undefined}
                          />
                        </g>
                      );
                    })}
                    <circle cx="0" cy="0" r={ringR + 0.44} fill="none" stroke="rgba(10, 18, 28, 0.85)" strokeWidth="0.34" />
                    <circle cx="0" cy="0" r={ringR} fill="none" stroke="#a8cce8" strokeWidth="0.86" data-rotor-shroud-ring="1" />
                    <circle cx="0" cy="0" r={ringR - 0.40} fill="none" stroke="rgba(222, 240, 255, 0.36)" strokeWidth="0.24" />
                    <circle cx="0" cy="0" r={actualHubR} fill="#212e3e" stroke="rgba(146, 186, 222, 0.48)" strokeWidth="0.48" />
                    <circle cx="0" cy="0" r={actualHubR * 0.83} fill="#1b2634" stroke="rgba(116, 158, 196, 0.18)" strokeWidth="0.34" />
                  </>
                ) : (
                  <>
                    {blades.map((d, idx) => (
                      <path key={idx} d={d} fill={`url(#${bladeGradId})`} stroke="rgba(190, 226, 255, 0.46)" strokeWidth="0.30" />
                    ))}
                    <circle cx="0" cy="0" r={actualHubR} fill="#162130" stroke="rgba(176, 214, 248, 0.56)" strokeWidth="0.60" />
                    <circle cx="0" cy="0" r={actualHubR * 0.82} fill="#111a26" stroke="rgba(130, 174, 214, 0.22)" strokeWidth="0.40" />
                    {!fan.hideBalanceDot && <circle cx={dotX} cy={dotY} r="0.8" fill="#e6f7ff" />}
                  </>
                )}
              </g>
            </g>

            <path
              d={shroudCompound}
              fill={`url(#${isShrouded ? deckShroudGradId : shroudGradId})`}
              fillRule="evenodd"
              stroke={isShrouded ? "none" : "rgba(182, 218, 250, 0.44)"}
              strokeWidth={isShrouded ? "0" : "0.58"}
              strokeLinejoin="round"
            />
            {isShrouded && (
              <path
                d={volutePath}
                fill="none"
                stroke="rgba(144, 186, 224, 0.24)"
                strokeWidth="0.50"
                strokeLinejoin="round"
              />
            )}
            <path
              d={holePath}
              fill="none"
              stroke={isShrouded ? "rgba(5, 9, 15, 0.90)" : "rgba(172, 214, 250, 0.50)"}
              strokeWidth={isShrouded ? "0.56" : "0.52"}
            />

            {fan.foamRingPath && (
              <>
                <path d={fan.foamRingPath} fill="none" stroke="rgba(11, 17, 25, 0.94)" strokeWidth={fan.foamWidth ?? 1.9} strokeLinejoin="round" />
                <path d={fan.foamRingPath} fill="none" stroke="rgba(132, 176, 216, 0.28)" strokeWidth="0.46" strokeLinejoin="round" />
              </>
            )}
          </g>
        );
      })}

      {/* 7. Frosted Grip Controller Deck & Outer Bezel Boundary (Defines grip/button zones & battery wing occlusion; inner screenRect omitted) */}
      <g clipPath={`url(#${outlineClipId})`} pointerEvents="none">
        <rect x="0" y="0" width={leftGripW} height="118" fill="rgba(13, 21, 32, 0.78)" />
        <rect x={rightGripX} y="0" width={rightGripW} height="118" fill="rgba(13, 21, 32, 0.78)" />
        {vec.leftGripPlatePath && <path d={vec.leftGripPlatePath} fill={`url(#${gripGradId})`} />}
        {vec.rightGripPlatePath && <path d={vec.rightGripPlatePath} fill={`url(#${gripGradId})`} />}
        <line x1={leftGripW} y1="4.8" x2={leftGripW} y2="113.2" stroke="rgba(138, 184, 226, 0.20)" strokeWidth="0.58" />
        <line x1={rightGripX} y1="4.8" x2={rightGripX} y2="113.2" stroke="rgba(138, 184, 226, 0.20)" strokeWidth="0.58" />
      </g>
      {vec.gripContourPaths.map((d, idx) => (
        <path
          key={`gc-${idx}`}
          d={d}
          fill="none"
          stroke="rgba(156, 196, 234, 0.16)"
          strokeWidth="0.65"
          strokeLinecap="round"
        />
      ))}
      <rect
        data-bezel-outline="1"
        x={vec.bezelRect.x}
        y={vec.bezelRect.y}
        width={vec.bezelRect.w}
        height={vec.bezelRect.h}
        rx="2.4"
        fill="none"
        stroke="rgba(148, 192, 232, 0.22)"
        strokeWidth="0.65"
      />

      {/* 8. Foreground Controls (Thumbsticks, D-Pad, ABXY, Bezel Pills, Speakers — always cleanly ABOVE battery wings!) */}
      <g opacity="0.90">
        {(vec.trackpadRects ?? []).map((tp, idx) => (
          <g key={`tp-${idx}`}>
            <rect
              x={tp.x}
              y={tp.y}
              width={tp.w}
              height={tp.h}
              rx="4.2"
              fill="#0f1824"
              stroke="rgba(154, 202, 242, 0.46)"
              strokeWidth="0.68"
            />
            <rect
              x={tp.x + 2.2}
              y={tp.y + 2.2}
              width={tp.w - 4.4}
              height={tp.h - 4.4}
              rx="2.8"
              fill="none"
              stroke="rgba(123, 220, 197, 0.16)"
              strokeWidth="0.45"
            />
          </g>
        ))}

        {vec.sticks.map((st, idx) => (
          <g key={`st-${idx}`}>
            {vec.stickHalo !== "none" && (
              <circle cx={st.cx} cy={st.cy} r={st.r + 2.4} fill={`url(#${vec.stickHalo === "xbox_rog_aura" && st.cx > 146 ? `${haloGradId}-rs` : haloGradId})`} />
            )}
            <circle cx={st.cx} cy={st.cy} r={st.r} fill={`url(#${stickDomeId})`} stroke="rgba(158, 202, 242, 0.54)" strokeWidth="0.72" />
            <circle cx={st.cx} cy={st.cy} r={st.r * 0.58} fill="#0e1622" stroke="rgba(118, 168, 214, 0.48)" strokeWidth="0.55" />
          </g>
        ))}

        <g>
          {vec.dpad.style !== "cross" && (
            <circle
              cx={vec.dpad.cx}
              cy={vec.dpad.cy}
              r="9.1"
              fill="#0d1622"
              stroke="rgba(142, 186, 228, 0.48)"
              strokeWidth="0.68"
            />
          )}
          <path
            d={`M ${vec.dpad.cx - 2.5} ${vec.dpad.cy - 7.6} L ${vec.dpad.cx + 2.5} ${vec.dpad.cy - 7.6} L ${vec.dpad.cx + 2.5} ${vec.dpad.cy - 2.5} L ${vec.dpad.cx + 7.6} ${vec.dpad.cy - 2.5} L ${vec.dpad.cx + 7.6} ${vec.dpad.cy + 2.5} L ${vec.dpad.cx + 2.5} ${vec.dpad.cy + 2.5} L ${vec.dpad.cx + 2.5} ${vec.dpad.cy + 7.6} L ${vec.dpad.cx - 2.5} ${vec.dpad.cy + 7.6} L ${vec.dpad.cx - 2.5} ${vec.dpad.cy + 2.5} L ${vec.dpad.cx - 7.6} ${vec.dpad.cy + 2.5} L ${vec.dpad.cx - 7.6} ${vec.dpad.cy - 2.5} L ${vec.dpad.cx - 2.5} ${vec.dpad.cy - 2.5} Z`}
            fill="#182638"
            stroke="rgba(164, 206, 244, 0.54)"
            strokeWidth="0.66"
            strokeLinejoin="round"
          />
        </g>

        {(
          [
            ["Y", vec.abxy.cx, vec.abxy.cy - vec.abxy.spread],
            ["B", vec.abxy.cx + vec.abxy.spread, vec.abxy.cy],
            ["A", vec.abxy.cx, vec.abxy.cy + vec.abxy.spread],
            ["X", vec.abxy.cx - vec.abxy.spread, vec.abxy.cy],
          ] as const
        ).map(([lbl, bx, by]) => (
          <g key={lbl}>
            <circle cx={bx} cy={by} r="2.9" fill={`url(#${btnDomeId})`} stroke="rgba(164, 208, 246, 0.54)" strokeWidth="0.62" />
            <text x={bx} y={by + 1.0} textAnchor="middle" fill="rgba(222, 240, 255, 0.74)" fontSize="2.8" fontWeight="800">
              {lbl}
            </text>
          </g>
        ))}

        {vec.xboxGuideOrb && (
          <g data-xbox-guide-orb="1">
            <circle
              cx={vec.xboxGuideOrb.cx}
              cy={vec.xboxGuideOrb.cy}
              r={vec.xboxGuideOrb.r}
              fill="#15202d"
              stroke="rgba(182, 228, 255, 0.72)"
              strokeWidth="0.62"
            />
            <path
              d={`M ${(vec.xboxGuideOrb.cx - 1.35).toFixed(2)} ${(vec.xboxGuideOrb.cy - 1.25).toFixed(2)} Q ${vec.xboxGuideOrb.cx.toFixed(2)} ${(vec.xboxGuideOrb.cy + 0.1).toFixed(2)} ${(vec.xboxGuideOrb.cx + 1.35).toFixed(2)} ${(vec.xboxGuideOrb.cy + 1.35).toFixed(2)} M ${(vec.xboxGuideOrb.cx + 1.35).toFixed(2)} ${(vec.xboxGuideOrb.cy - 1.25).toFixed(2)} Q ${vec.xboxGuideOrb.cx.toFixed(2)} ${(vec.xboxGuideOrb.cy + 0.1).toFixed(2)} ${(vec.xboxGuideOrb.cx - 1.35).toFixed(2)} ${(vec.xboxGuideOrb.cy + 1.35).toFixed(2)}`}
              fill="none"
              stroke="rgba(226, 244, 255, 0.86)"
              strokeWidth="0.58"
              strokeLinecap="round"
            />
          </g>
        )}
        {vec.bezelButtons.map((bb, idx) => {
          const cx = bb.x + bb.w / 2;
          const cy = bb.y + bb.h / 2;
          const tf = bb.skewDeg ? `translate(${cx.toFixed(2)}, ${cy.toFixed(2)}) skewX(${bb.skewDeg}) translate(${(-cx).toFixed(2)}, ${(-cy).toFixed(2)})` : undefined;
          return (
            <rect
              key={`bb-${idx}`}
              x={bb.x}
              y={bb.y}
              width={bb.w}
              height={bb.h}
              rx={bb.rx}
              transform={tf}
              fill="#19283a"
              stroke="rgba(164, 210, 248, 0.54)"
              strokeWidth="0.58"
            />
          );
        })}

        {vec.speakerGrilles.map((sg, idx) => (
          <g
            key={`sp-${idx}`}
            transform={`translate(${sg.cx}, ${sg.cy}) rotate(${sg.angleDeg})`}
            stroke="rgba(142, 196, 242, 0.48)"
            strokeWidth="0.82"
            strokeLinecap="round"
          >
            {Array.from({ length: sg.slots }, (_, i) => {
              const sx = (i - (sg.slots - 1) / 2) * 2.2;
              return <line key={i} x1={sx.toFixed(1)} y1="-2.1" x2={sx.toFixed(1)} y2="2.1" />;
            })}
          </g>
        ))}

        {(vec.verticalSlashSpeakers ?? []).map((vs, idx) => {
          const rows: number[] = [];
          for (let y = vs.y1; y <= vs.y2; y += 2.6) rows.push(y);
          return (
            <g key={`vs-${idx}`} stroke="rgba(142, 196, 242, 0.46)" strokeWidth="0.78" strokeLinecap="round">
              {rows.map((y, ri) => (
                <line key={ri} x1={(vs.x - 2.4).toFixed(1)} y1={(y - 1.5 * vs.dir).toFixed(1)} x2={(vs.x + 2.4).toFixed(1)} y2={(y + 1.5 * vs.dir).toFixed(1)} />
              ))}
            </g>
          );
        })}
      </g>

      {/* Subtle model stencil at clean bottom bezel margin */}
      <text
        x="146"
        y={vec.pcbTagY ?? 106.5}
        textAnchor="middle"
        fill="rgba(158, 198, 234, 0.28)"
        fontSize="3.4"
        fontWeight="750"
        letterSpacing="0.6"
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
  selectedFanIdx,
  onSelect,
  onSelectFan,
}: {
  model: StageModel;
  profile: DeviceVisualProfile;
  btDevices: HardwareTopology["bluetooth"]["devices"];
  focus: PartId;
  selectedFanIdx: number;
  onSelect: (part: PartId) => void;
  onSelectFan: (fanIdx: number) => void;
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
        {profile.vectorChassis && (
          <>
            <linearGradient id="pt-bat-grip-grad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="292" y2="0">
              <stop offset="0%" stopColor="#1f1f1f" />
              <stop offset={`${(((profile.vectorChassis.bezelRect.x - 3.6) / 292) * 100).toFixed(2)}%`} stopColor="#222222" />
              <stop offset={`${((profile.vectorChassis.bezelRect.x / 292) * 100).toFixed(2)}%`} stopColor="#ffffff" />
              <stop offset={`${(((profile.vectorChassis.bezelRect.x + profile.vectorChassis.bezelRect.w) / 292) * 100).toFixed(2)}%`} stopColor="#ffffff" />
              <stop offset={`${(((profile.vectorChassis.bezelRect.x + profile.vectorChassis.bezelRect.w + 3.6) / 292) * 100).toFixed(2)}%`} stopColor="#222222" />
              <stop offset="100%" stopColor="#1f1f1f" />
            </linearGradient>
            <mask id="pt-bat-grip-mask">
              <rect x="0" y="0" width="292" height="118" fill="url(#pt-bat-grip-grad)" />
              <circle cx={profile.vectorChassis.dpad.cx} cy={profile.vectorChassis.dpad.cy} r="11.5" fill="#000000" />
              {profile.vectorChassis.sticks[1] && (
                <circle cx={profile.vectorChassis.sticks[1].cx} cy={profile.vectorChassis.sticks[1].cy} r={profile.vectorChassis.sticks[1].r + 2.6} fill="#000000" />
              )}
            </mask>
          </>
        )}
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
      <g mask={profile.vectorChassis ? "url(#pt-bat-grip-mask)" : undefined} pointerEvents="none">
        <g clipPath="url(#pt-bat-clip)">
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
        <path d={batPath} fill="none" stroke={batTone} strokeOpacity={profile.vectorChassis ? "0.42" : "0.54"} strokeWidth={profile.vectorChassis ? "0.85" : "1.05"} strokeLinejoin="round" />
      </g>

      <g clipPath="url(#pt-ssd-clip)" pointerEvents="none">
        {nvmePct != null && (
          <>
            <rect
              x={ssdX}
              y={ssdFillY.toFixed(1)}
              width={ssdW}
              height={(ssdFillH + 1).toFixed(1)}
              fill="url(#pt-ssd-fill)"
              opacity={profile.ssd.underFan ? 0.58 : 1}
            />
            <line
              x1={ssdX}
              y1={ssdFillY.toFixed(1)}
              x2={ssdX + ssdW}
              y2={ssdFillY.toFixed(1)}
              stroke="#7bdcc5"
              strokeOpacity={profile.ssd.underFan ? "0.48" : "0.68"}
              strokeWidth="0.8"
            />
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
      {profile.ssd.underFan ? (
        <g pointerEvents="none" data-under-fan-ssd="1">
          <rect
            x={ssdX}
            y={ssdY1}
            width={ssdW}
            height={ssdH}
            rx="1.2"
            fill="rgba(16, 54, 78, 0.22)"
            stroke={focus === "nvme" ? "rgba(255, 255, 255, 0.92)" : "rgba(123, 220, 197, 0.76)"}
            strokeWidth={focus === "nvme" ? "1.05" : "0.8"}
            strokeDasharray="2.2 1.5"
          />
          <circle
            cx={ssdX + 1.1}
            cy={ssdY1 + ssdH * 0.5}
            r="1.15"
            fill="#0b1520"
            stroke="rgba(123, 220, 197, 0.72)"
            strokeWidth="0.55"
          />
          {profile.ssd.calloutRect && (() => {
            const cr = profile.ssd.calloutRect;
            const pinX = +(ssdX + ssdW * 0.54).toFixed(1);
            const innerX = +(cr.x + 3.0).toFixed(1);
            const innerW = +(cr.w - 4.0).toFixed(1);
            const barW = nvmePct != null ? Math.max(0, +((innerW * nvmePct) / 100).toFixed(1)) : 0;
            return (
              <g data-ssd-callout-badge="1">
                <line
                  x1={pinX}
                  y1={ssdY1 + ssdH}
                  x2={pinX}
                  y2={cr.y}
                  stroke={focus === "nvme" ? "#ffffff" : "rgba(123, 220, 197, 0.85)"}
                  strokeWidth="0.95"
                  strokeDasharray="1.8 1.2"
                />
                <circle
                  cx={pinX}
                  cy={ssdY1 + ssdH}
                  r="1.15"
                  fill="#7bdcc5"
                  stroke="#08111a"
                  strokeWidth="0.5"
                />
                <rect
                  x={cr.x}
                  y={cr.y}
                  width={cr.w}
                  height={cr.h}
                  rx="2.6"
                  fill="rgba(9, 16, 25, 0.96)"
                  stroke={focus === "nvme" ? "#ffffff" : "rgba(123, 220, 197, 0.84)"}
                  strokeWidth={focus === "nvme" ? "1.1" : "0.9"}
                />
                {barW > 0 && (
                  <>
                    <rect
                      x={innerX}
                      y={+(cr.y + 1.0).toFixed(1)}
                      width={barW}
                      height={+(cr.h - 2.0).toFixed(1)}
                      rx="1.6"
                      fill="rgba(107, 214, 195, 0.34)"
                    />
                    <line
                      x1={+(innerX + barW).toFixed(1)}
                      y1={+(cr.y + 1.1).toFixed(1)}
                      x2={+(innerX + barW).toFixed(1)}
                      y2={+(cr.y + cr.h - 1.1).toFixed(1)}
                      stroke="#7bdcc5"
                      strokeOpacity="0.82"
                      strokeWidth="0.85"
                    />
                  </>
                )}
                {[0, 1, 2].map((k) => (
                  <rect
                    key={k}
                    x={(cr.x + 1.0).toFixed(1)}
                    y={(cr.y + 2.0 + k * 2.9).toFixed(1)}
                    width="1.35"
                    height="2.1"
                    rx="0.3"
                    fill="rgba(238, 206, 122, 0.88)"
                  />
                ))}
                <text
                  x={+(cr.x + cr.w * 0.53).toFixed(1)}
                  y={+(cr.y + 8.4).toFixed(1)}
                  textAnchor="middle"
                  fill="#ffffff"
                  fontSize="7.0"
                  fontWeight="800"
                  paintOrder="stroke"
                  stroke="rgba(6, 10, 16, 0.96)"
                  strokeWidth="1.45"
                >
                  {nvmePct != null ? `M.2 ${nvmePct}%` : "M.2 SSD"}
                </text>
              </g>
            );
          })()}
        </g>
      ) : (
        <rect x={ssdX} y={ssdY1} width={ssdW} height={ssdH} rx="1.2" fill="none" stroke="rgba(123,220,197,0.50)" strokeWidth="0.9" pointerEvents="none" />
      )}

      {/* 2. THERMAL CLOUD PARTS (APU & Wi-Fi) */}
      <g filter="url(#pt-cloud-blur)" style={{ mixBlendMode: "screen" }} pointerEvents="none">
        {hasValidTemp(model.thermals.chip) && cCpu.op > 0 && (
          <ellipse cx={profile.apu.cloud.cx} cy={profile.apu.cloud.cy} rx={profile.apu.cloud.rx} ry={profile.apu.cloud.ry} fill="url(#pt-cloud-cpu)" />
        )}
        {hasValidTemp(model.thermals.wifi) && cWifi.op > 0 && (
          <ellipse cx={profile.wifi.cloud.cx} cy={profile.wifi.cloud.cy} rx={profile.wifi.cloud.rx} ry={profile.wifi.cloud.ry} fill="url(#pt-cloud-wifi)" />
        )}
      </g>
      {!profile.vectorChassis && (
        <>
          <rect x={profile.apu.frame.x} y={profile.apu.frame.y} width={profile.apu.frame.w} height={profile.apu.frame.h} rx="1.2" fill="none" stroke="rgba(255,255,255,0.24)" strokeWidth="0.75" pointerEvents="none" />
          <rect x={profile.ram.frame.x} y={profile.ram.frame.y} width={profile.ram.frame.w} height={profile.ram.frame.h} rx="1.2" fill="none" stroke="rgba(194,165,255,0.28)" strokeWidth="0.7" pointerEvents="none" />
          <rect x={profile.wifi.frame.x} y={profile.wifi.frame.y} width={profile.wifi.frame.w} height={profile.wifi.frame.h} rx="1.2" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="0.7" pointerEvents="none" />
        </>
      )}

      {/* 3. RESTRAINED ON-CHASSIS LABELS (Capacity % + Charge Limit Dashed Line) */}
      <g fontWeight="800" textAnchor="middle" pointerEvents="none" className="pt-svg-stroke">
        {limY != null && (
          <line x1={batSpec.limitX1} y1={limY.toFixed(1)} x2={limX2} y2={limY.toFixed(1)} stroke="rgba(255,255,255,0.82)" strokeWidth="0.95" strokeDasharray="2.4 2" />
        )}
        <text x={batSpec.labelX} y={batSpec.labelY} fill="#ffffff" fontSize="11.5">{batPct != null ? `${batPct}%` : "—"}</text>
        {nvmePct != null && !(profile.ssd.underFan && profile.ssd.calloutRect) && (() => {
          const pillW = nvmePct >= 100 ? 22.4 : 19.6;
          const pillH = 9.6;
          return (
            <g data-ssd-pct-pill="1">
              <rect
                x={+(profile.ssd.labelX - pillW / 2).toFixed(1)}
                y={+(profile.ssd.labelY - 7.1).toFixed(1)}
                width={pillW}
                height={pillH}
                rx="2.6"
                fill="rgba(7, 13, 21, 0.88)"
                stroke={focus === "nvme" ? "rgba(255, 255, 255, 0.82)" : "rgba(123, 220, 197, 0.48)"}
                strokeWidth="0.6"
              />
              <text
                x={profile.ssd.labelX}
                y={profile.ssd.labelY}
                fill="#ffffff"
                fontSize="7.2"
                paintOrder="stroke"
                stroke="rgba(6, 10, 16, 0.96)"
                strokeWidth="1.35"
              >
                {nvmePct}%
              </text>
            </g>
          );
        })()}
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
      {model.hasTf && profile.supportsTfSlot && profile.tfSlotPlacement === "bottom_right" && (
        <g className="pt-hit" data-part="tf" data-tf-placement="bottom_right" onClick={() => onSelect("tf")}>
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
          <text
            x="211"
            y="123.5"
            textAnchor="middle"
            fill="#ffffff"
            fontSize="6.8"
            fontWeight="800"
            paintOrder="stroke"
            stroke="rgba(7, 11, 17, 0.96)"
            strokeWidth="1.45"
          >
            {tfPct != null ? `TF ${tfPct}%` : "TF"}
          </text>
        </g>
      )}
      {model.hasTf && profile.supportsTfSlot && profile.tfSlotPlacement === "top_edge" && profile.vectorChassis?.tfSlotRect && (() => {
        const tr = profile.vectorChassis.tfSlotRect;
        const card = computeTopEdgeTfCardRect(tr, profile.powerVeins.usbPort.cx);
        const fillW = tfPct != null ? Math.max(0, +(((card.w - 2.2) * tfPct) / 100).toFixed(1)) : 0;
        return (
          <g className="pt-hit" data-part="tf" data-tf-placement="top_edge" onClick={() => onSelect("tf")}>
            <rect x={tr.x - 1.2} y={tr.y - 0.5} width={tr.w + 2.4} height="2.8" rx="0.9" fill="#070b11" stroke="rgba(230,213,138,0.45)" strokeWidth="0.55" />
            <rect
              x={card.x}
              y={card.y}
              width={card.w}
              height={card.h}
              rx="2.5"
              fill="rgba(14, 19, 27, 0.96)"
              stroke={focus === "tf" ? "#ffffff" : "rgba(236, 214, 134, 0.88)"}
              strokeWidth={focus === "tf" ? "1.1" : "0.95"}
            />
            {fillW > 0 && (
              <>
                <rect
                  x={+(card.x + 1.1).toFixed(1)}
                  y={+(card.y + 1.1).toFixed(1)}
                  width={fillW}
                  height={+(card.h - 2.2).toFixed(1)}
                  rx="1.5"
                  fill="rgba(232, 206, 122, 0.36)"
                />
                <line
                  x1={+(card.x + 1.1 + fillW).toFixed(1)}
                  y1={+(card.y + 1.2).toFixed(1)}
                  x2={+(card.x + 1.1 + fillW).toFixed(1)}
                  y2={+(card.y + card.h - 1.2).toFixed(1)}
                  stroke="#f0dc88"
                  strokeOpacity="0.84"
                  strokeWidth="0.85"
                />
              </>
            )}
            <text
              x={+(card.x + card.w / 2).toFixed(1)}
              y={+(card.y + 8.3).toFixed(1)}
              textAnchor="middle"
              fill="#ffffff"
              fontSize="6.8"
              fontWeight="800"
              paintOrder="stroke"
              stroke="rgba(7, 11, 17, 0.96)"
              strokeWidth="1.45"
            >
              {tfPct != null ? `TF ${tfPct}%` : "TF"}
            </text>
          </g>
        );
      })()}

      {/* Twin-fan synchronized secondary highlight ring when dual-fan cooling is focused */}
      {focus === "fan" && profile.fans.length > 1 && profile.fans.map((fan, idx) =>
        idx === selectedFanIdx ? null : (
          <rect
            key={`fan-twin-${fan.id}`}
            data-fan-twin-highlight={fan.id}
            x={fan.bounds.x}
            y={fan.bounds.y}
            width={fan.bounds.w}
            height={fan.bounds.h}
            rx="4"
            fill="none"
            stroke="rgba(123, 220, 197, 0.62)"
            strokeWidth="0.95"
            strokeDasharray="3 2"
            pointerEvents="none"
          />
        ),
      )}

      {/* 5. EXACT HIT TARGETS MATCHING RETICLE BOUNDS (All fans placed above neighbor chips so either fan responds reliably!) */}
      <rect className="pt-hit" data-part="battery" x={profile.bounds.battery.x} y={profile.bounds.battery.y} width={profile.bounds.battery.w} height={profile.bounds.battery.h} fill="transparent" onClick={() => onSelect("battery")} />
      <rect className="pt-hit" data-part="apu" x={profile.bounds.apu.x} y={profile.bounds.apu.y} width={profile.bounds.apu.w} height={profile.bounds.apu.h} fill="transparent" onClick={() => onSelect("apu")} />
      <rect className="pt-hit" data-part="ram" x={profile.bounds.ram.x} y={profile.bounds.ram.y} width={profile.bounds.ram.w} height={profile.bounds.ram.h} fill="transparent" onClick={() => onSelect("ram")} />
      <rect className="pt-hit" data-part="wifi" x={profile.bounds.wifi.x} y={profile.bounds.wifi.y} width={profile.bounds.wifi.w} height={profile.bounds.wifi.h} fill="transparent" onClick={() => onSelect("wifi")} />
      <rect className="pt-hit" data-part="nvme" x={profile.bounds.nvme.x} y={profile.bounds.nvme.y} width={profile.bounds.nvme.w} height={profile.bounds.nvme.h} fill="transparent" onClick={() => onSelect("nvme")} />
      {profile.fans.map((fan, idx) => (
        <rect
          key={fan.id}
          className="pt-hit"
          data-part="fan"
          data-fan-idx={idx}
          x={fan.bounds.x}
          y={fan.bounds.y}
          width={fan.bounds.w}
          height={fan.bounds.h}
          fill="transparent"
          onClick={() => onSelectFan(idx)}
        />
      ))}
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
  const [selectedFanIdx, setSelectedFanIdx] = useState(0);
  const ui = useQamUi(app);
  const profile = resolveDeviceVisualProfile(topology, ui.steamDeckStyle);
  const safeFanIdx = selectedFanIdx < profile.fans.length ? selectedFanIdx : 0;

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
    const internalBound =
      focus === "fan"
        ? (profile.fans[safeFanIdx]?.bounds ?? profile.bounds.fan)
        : focus in profile.bounds
          ? profile.bounds[focus as InternalPartId]
          : null;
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
  }, [active, focus, focusLayer, stageFocused, model.bounds, model.deckOffsetY, profile, safeFanIdx, scale]);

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

            {model.layoutKind === "dual_dock" && dock && (() => {
              const route = computeExternalCableRouting(model.layoutKind, profile.powerVeins.usbPort)!;
              return (
                <>
                  <path d="M 154 35 L 118 35" fill="none" stroke="#0c1016" strokeWidth="5" />
                  <path d="M 154 35 L 118 35" fill="none" stroke="#505c6f" strokeWidth="2.6" />
                  <path d="M 154 35 L 118 35" fill="none" stroke="#78b9ff" strokeWidth="1.3" className="pt-flow-dash" />
                  <g className="pt-hit" data-part="cable" data-usb-x={route.usbX} onClick={() => onSelectPart("cable")}>
                    <rect x={route.boundsRect.x} y={route.boundsRect.y} width={route.boundsRect.w} height={route.boundsRect.h} fill="transparent" />
                    <path d={route.cablePath} fill="none" stroke="#0c1016" strokeWidth="5.6" strokeLinecap="round" />
                    <path d={route.cablePath} fill="none" stroke="#4f5b6e" strokeWidth="3.2" strokeLinecap="round" />
                    <path d={route.cablePath} fill="none" stroke={cableStroke} strokeWidth="1.4" className={cableAnim} />
                    <rect
                      x={route.plugRect.x}
                      y={route.plugRect.y}
                      width={route.plugRect.w}
                      height={route.plugRect.h + 1}
                      rx="2.5"
                      fill="#6b788c"
                      stroke={focus === "cable" ? "#ffffff" : "rgba(255,255,255,0.45)"}
                      strokeWidth={focus === "cable" ? "1.4" : "0.8"}
                    />
                  </g>
                  <DisplayGraphic displays={displays} onSelect={() => onSelectPart("display")} />
                  <DockSlab x={154} y={18} dock={dock} displaysCount={displays.length} peripherals={peripherals} warn={model.slowCharge} onSelect={() => onSelectPart("dock")} />
                </>
              );
            })()}

            {(model.layoutKind === "single_dock" ||
              model.layoutKind === "single_display" ||
              model.layoutKind === "single_storage" ||
              model.layoutKind === "single_controller" ||
              model.layoutKind === "single_charger") && (() => {
              const route = computeExternalCableRouting(model.layoutKind, profile.powerVeins.usbPort)!;
              const pill = route.pillRect ?? { x: 196, y: 23, w: 74, h: 22 };
              return (
              <>
                <g className="pt-hit" data-part="cable" data-usb-x={route.usbX} onClick={() => onSelectPart("cable")}>
                  <path d={route.cablePath} fill="none" stroke="transparent" strokeWidth="14" />
                  <path d={route.cablePath} fill="none" stroke="#0c1016" strokeWidth="5.4" strokeLinecap="round" />
                  <path d={route.cablePath} fill="none" stroke="#4f5b6e" strokeWidth="3" strokeLinecap="round" />
                  <path d={route.cablePath} fill="none" stroke={cableStroke} strokeWidth="1.4" className={cableAnim} />
                  <rect
                    x={route.plugRect.x}
                    y={route.plugRect.y}
                    width={route.plugRect.w}
                    height={route.plugRect.h}
                    rx="2.5"
                    fill="#6b788c"
                    stroke={focus === "cable" ? "#ffffff" : "rgba(255,255,255,0.45)"}
                    strokeWidth="0.9"
                  />
                  <rect
                    x={pill.x}
                    y={pill.y}
                    width={pill.w}
                    height={pill.h}
                    rx="11"
                    fill="rgba(20,27,36,0.92)"
                    stroke={focus === "cable" ? "rgba(255,255,255,0.6)" : "rgba(123,220,197,0.42)"}
                    strokeWidth="1"
                  />
                  <text x={pill.x + pill.w / 2} y={pill.y + 14} textAnchor="middle" fill={cableStroke} fontSize="8.2" fontWeight="800">{pillText}</text>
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
              );
            })()}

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
        data-device-variant={profile.variant}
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
          <DeviceVectorChassis profile={profile} spinDur={spinDur} active={active} hasTf={model.hasTf} idPrefix="pt-qam-vec" />
        )}
        <DeckThermalOverlay
          model={model}
          profile={profile}
          btDevices={topology?.bluetooth.devices ?? []}
          focus={focus}
          selectedFanIdx={safeFanIdx}
          onSelect={onSelectPart}
          onSelectFan={(fanIdx) => {
            setSelectedFanIdx(fanIdx);
            onSelectPart("fan");
          }}
        />
        {profile.supportsHidOverlay && <PersistentHidSvg app={app} profile={profile} />}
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
