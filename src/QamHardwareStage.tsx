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
  computeSsdFillDirection,
  computeSsdFoilClipRect,
  computeTfCardGeometry,
  resolveDeviceVisualProfile,
  type DeviceVisualProfile,
} from "./deviceVisualProfile";
import {
  computeExternalCableRouting,
  deckHardwareBaseAsset,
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
  ["M1", HID_BTN.R4 | HID_BTN.R5],
  ["M2", HID_BTN.L4 | HID_BTN.L5],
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
    const maskForPaddleExpr = (expr: string | null): number => {
      switch (expr) {
        case "L4":
          return HID_BTN.L4;
        case "L5":
          return HID_BTN.L5;
        case "R4":
          return HID_BTN.R4;
        case "R5":
          return HID_BTN.R5;
        case "L4_OR_L5":
          return HID_BTN.L4 | HID_BTN.L5;
        case "R4_OR_R5":
          return HID_BTN.R4 | HID_BTN.R5;
        default:
          return 0;
      }
    };

    const syncPad = (
      svg: SVGSVGElement,
      id: string,
      touched: boolean,
      pressed: boolean,
      nx: number,
      ny: number,
      key: "lp" | "rp",
      padW: number,
      padH: number,
    ) => {
      const grp = svg.querySelector<SVGGElement>(`#${id}`);
      const cur = svg.querySelector<SVGGElement>(`#${id}-cursor`);
      if (!grp || !cur) return;
      const nowVis = touched || pressed;
      const freshTouch = !prevVis.current[key] && nowVis;
      if (nowVis) {
        const tx = (nx * padW).toFixed(2);
        const ty = (ny * padH).toFixed(2);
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

      if (hidLayout.trackpads?.lp) {
        syncPad(svg, "pt-hid-lp", hid.lp_touched, hid.lp_pressed, hid.lp_x, hid.lp_y, "lp", hidLayout.trackpads.lp.w, hidLayout.trackpads.lp.h);
      }
      if (hidLayout.trackpads?.rp) {
        syncPad(svg, "pt-hid-rp", hid.rp_touched, hid.rp_pressed, hid.rp_x, hid.rp_y, "rp", hidLayout.trackpads.rp.w, hidLayout.trackpads.rp.h);
      }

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
        const el = svg.querySelector(`[data-hid-el="${id}"]:not([data-hid-paddle-mask])`);
        if (el) el.classList.toggle("active", (b & mask) !== 0);
      }
      svg.querySelectorAll<SVGGElement>("[data-hid-paddle-mask]").forEach((el) => {
        const mask = maskForPaddleExpr(el.getAttribute("data-hid-paddle-mask"));
        el.classList.toggle("active", mask !== 0 && (b & mask) !== 0);
      });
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
          <g key={pad.id} className="pt-hid-fade" data-hid-el={pad.id} data-hid-paddle-mask={pad.maskExpr}>
            {pad.path ? (
              <path d={pad.path} fill="rgba(123,220,197,0.34)" stroke="#7bdcc5" strokeWidth="1.2" strokeDasharray="2.5 1.8" strokeLinejoin="round" />
            ) : (
              <rect x={pad.x} y={pad.y} width={pad.w} height={pad.h} rx="3" fill="rgba(123,220,197,0.34)" stroke="#7bdcc5" strokeWidth="1.2" strokeDasharray="2.5 1.8" />
            )}
            <text x={pad.labelX ?? (pad.x + pad.w / 2)} y={pad.labelY ?? (pad.y + pad.h * 0.71)} textAnchor="middle" fill="#ffffff" fontSize="6.4" fontWeight="800" paintOrder="stroke" stroke="rgba(6, 10, 16, 0.94)" strokeWidth="1.4">{pad.label}</text>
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
            trackpads.lp ? (["pt-hid-lp", trackpads.lp] as const) : null,
            trackpads.rp ? (["pt-hid-rp", trackpads.rp] as const) : null,
          ]
            .filter((entry): entry is readonly ["pt-hid-lp" | "pt-hid-rp", { x: number; y: number; w: number; h: number }] => entry !== null)
            .map(([id, tp]) => {
              const rx = tp.w < 15 ? 2.4 : 4.2;
              const dotR = tp.w < 15 ? 2.1 : 2.9;
              const haloR = tp.w < 15 ? 4.2 : 5.8;
              const ripR = tp.w < 15 ? 5.8 : 8.0;
              return (
                <g key={id} className="pt-hid-fade pt-hid-tpad" id={id}>
                  <rect className="pt-hid-tpad-box" x={tp.x} y={tp.y} width={tp.w} height={tp.h} rx={rx} />
                  <g className="pt-hid-tpad-cursor" id={`${id}-cursor`} style={{ transform: `translate(${(tp.w / 2).toFixed(2)}px, ${(tp.h / 2).toFixed(2)}px)` }}>
                    <circle className="pt-hid-tpad-halo" cx={tp.x} cy={tp.y} r={haloR} fill="none" stroke="rgba(123,220,197,0.42)" strokeWidth="0.8" />
                    <circle className="pt-hid-tpad-ripple" cx={tp.x} cy={tp.y} r={ripR} fill="none" stroke="#7bdcc5" strokeWidth="1.2" />
                    <circle className="pt-hid-tpad-dot" cx={tp.x} cy={tp.y} r={dotR} />
                  </g>
                </g>
              );
            })
        )}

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

export const SsdHarnessOverlay = memo(function SsdHarnessOverlay({
  profile,
}: {
  profile: DeviceVisualProfile;
}) {
  const { ssd } = profile;
  if (ssd.style !== "m2_2280_horizontal") return null;
  const foil = computeSsdFoilClipRect(ssd);
  const keyMX = ssd.x + ssd.w - 4.4;
  const screwCx = ssd.x + 1.7;
  const screwCy = ssd.y1 + ssd.h * 0.5;
  return (
    <g data-m2-2280-overlay="1" pointerEvents="none">
      {/* Front-Left PCB tab + semicircular mounting notch + retaining screw */}
      <path
        d={`M ${(ssd.x + 3.8).toFixed(2)} ${(ssd.y1 + 0.8).toFixed(2)} L ${(ssd.x + 0.8).toFixed(2)} ${(ssd.y1 + 0.8).toFixed(2)} L ${(ssd.x + 0.8).toFixed(2)} ${(screwCy - 1.9).toFixed(2)} A 1.9 1.9 0 0 1 ${(ssd.x + 0.8).toFixed(2)} ${(screwCy + 1.9).toFixed(2)} L ${(ssd.x + 0.8).toFixed(2)} ${(ssd.y1 + ssd.h - 0.8).toFixed(2)} L ${(ssd.x + 3.8).toFixed(2)} ${(ssd.y1 + ssd.h - 0.8).toFixed(2)} Z`}
        fill="#162722"
        stroke="rgba(126, 178, 158, 0.44)"
        strokeWidth="0.4"
      />
      <circle data-m2-screw="1" cx={screwCx} cy={screwCy} r="1.8" fill="#121a24" stroke="#64788e" strokeWidth="0.45" />
      <circle cx={screwCx} cy={screwCy} r="1.15" fill="#9fb2c6" />
      <path
        d={`M ${(screwCx - 0.58).toFixed(2)} ${screwCy.toFixed(2)} H ${(screwCx + 0.58).toFixed(2)} M ${screwCx.toFixed(2)} ${(screwCy - 0.58).toFixed(2)} V ${(screwCy + 0.58).toFixed(2)}`}
        stroke="#222d3a"
        strokeWidth="0.34"
      />

      {/* Matte-black beveled EMI/thermal foil wrap outline & longitudinal seam creases */}
      <rect
        data-m2-foil-rim="1"
        x={foil.x}
        y={foil.y}
        width={foil.w}
        height={foil.h}
        rx={foil.rx}
        fill="none"
        stroke="rgba(116, 152, 184, 0.54)"
        strokeWidth="0.52"
      />
      <path
        d={`M ${(foil.x + 12.5).toFixed(1)} ${(foil.y + 1.0).toFixed(1)} V ${(foil.y + foil.h - 1.0).toFixed(1)} M ${(foil.x + 36.0).toFixed(1)} ${(foil.y + 1.0).toFixed(1)} V ${(foil.y + foil.h - 1.0).toFixed(1)} M ${(foil.x + 58.0).toFixed(1)} ${(foil.y + 1.0).toFixed(1)} V ${(foil.y + foil.h - 1.0).toFixed(1)}`}
        stroke="rgba(148, 182, 214, 0.24)"
        strokeWidth="0.4"
        strokeDasharray="2.0 1.4"
      />

      {/* Front-Right vertical black M.2 Key-M socket housing + pin ticks */}
      <g data-m2-keym-socket="1">
        <rect
          x={keyMX}
          y={ssd.y1}
          width="4.4"
          height={ssd.h}
          rx="0.6"
          fill="#11161d"
          stroke="rgba(132, 166, 198, 0.52)"
          strokeWidth="0.48"
        />
        <rect x={keyMX + 0.45} y={ssd.y1 + 4.4} width="3.5" height="1.2" fill="#2c3846" />
        {Array.from({ length: 10 }, (_, idx) => {
          const py = ssd.y1 + 1.7 + idx * 1.75;
          return (
            <line
              key={idx}
              x1={(keyMX - 0.65).toFixed(2)}
              y1={py.toFixed(2)}
              x2={(keyMX + 1.15).toFixed(2)}
              y2={py.toFixed(2)}
              stroke="rgba(218, 182, 98, 0.72)"
              strokeWidth="0.42"
            />
          );
        })}
      </g>

      {/* Inter-bay multi-wire battery harness routed cleanly below SSD foil (y=61.4) into mainboard JST header */}
      {ssd.harnessHeaderRect && (
        <g data-battery-harness-header="1">
          <rect
            x={ssd.harnessHeaderRect.x}
            y={ssd.harnessHeaderRect.y}
            width={ssd.harnessHeaderRect.w}
            height={ssd.harnessHeaderRect.h}
            rx="0.45"
            fill="#1b2634"
            stroke="rgba(168, 206, 240, 0.48)"
            strokeWidth="0.42"
          />
          <line x1={+(ssd.harnessHeaderRect.x + ssd.harnessHeaderRect.w - 0.5).toFixed(2)} y1={+(ssd.harnessHeaderRect.y + 1.0).toFixed(2)} x2={+(ssd.harnessHeaderRect.x + ssd.harnessHeaderRect.w + 1.2).toFixed(2)} y2={+(ssd.harnessHeaderRect.y + 1.2).toFixed(2)} stroke="#ef4444" strokeWidth="0.45" strokeLinecap="round" />
          <line x1={+(ssd.harnessHeaderRect.x + ssd.harnessHeaderRect.w - 0.5).toFixed(2)} y1={+(ssd.harnessHeaderRect.y + 1.8).toFixed(2)} x2={+(ssd.harnessHeaderRect.x + ssd.harnessHeaderRect.w + 1.3).toFixed(2)} y2={+(ssd.harnessHeaderRect.y + 1.8).toFixed(2)} stroke="#e2e8f0" strokeWidth="0.42" strokeLinecap="round" />
          <line x1={+(ssd.harnessHeaderRect.x + ssd.harnessHeaderRect.w - 0.5).toFixed(2)} y1={+(ssd.harnessHeaderRect.y + 2.6).toFixed(2)} x2={+(ssd.harnessHeaderRect.x + ssd.harnessHeaderRect.w + 1.2).toFixed(2)} y2={+(ssd.harnessHeaderRect.y + 2.4).toFixed(2)} stroke="#64748b" strokeWidth="0.45" strokeLinecap="round" />
        </g>
      )}
      {ssd.harnessPath && (
        <g data-battery-harness="1">
          <path d={ssd.harnessPath} fill="none" stroke="#060a10" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" />
          <path d={ssd.harnessPath} fill="none" stroke="#1a2432" strokeWidth="1.22" strokeLinecap="round" strokeLinejoin="round" />
          <path
            d={ssd.harnessPath}
            fill="none"
            stroke="rgba(154, 194, 230, 0.32)"
            strokeWidth="0.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      )}
    </g>
  );
});

export const DeviceVectorChassis = memo(function DeviceVectorChassis({
  profile,
  spinDur,
  fanSpinDurs,
  active,
  hasTf = false,
  idPrefix = "pt-vec",
  className = "pt-stage-svg pt-deck-layer pt-deck-hw",
}: {
  profile: DeviceVisualProfile;
  spinDur: string | null;
  fanSpinDurs?: readonly (string | null)[];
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
  const blackPipeGradId = `${idPrefix}-black-pipe`;
  const deckShroudGradId = `${idPrefix}-deck-shroud`;
  const shroudGradId = `${idPrefix}-shroud`;
  const bladeGradId = `${idPrefix}-blade`;
  const stickDomeId = `${idPrefix}-stick-dome`;
  const btnDomeId = `${idPrefix}-btn-dome`;
  const haloGradId = `${idPrefix}-halo`;
  const outlineClipId = `${idPrefix}-outline-clip`;
  const batMaskId = `${idPrefix}-bat-mask`;

  const isRog = vec.theme === "mecha_rog";
  const isRogXbox = vec.theme === "obsidian_rog_xbox";
  const isFrostXbox = vec.theme === "frost_rog_xbox";
  const isLegion = vec.theme === "shadow_legion";
  const isLegionGoS = vec.theme === "nebula_legion_gos";
  const isZotac = vec.theme === "gunmetal_zotac";
  const isAyaneo = vec.theme === "space_ayaneo";
  const isSand = vec.theme === "sandstorm_claw8";
  const isDeckDark = vec.theme === "obsidian_deck";

  const shellStops = isRogXbox
    ? ["#1b2129", "#0f1319", "#06080c"]
    : isFrostXbox
      ? ["#242f3e", "#121924", "#070b11"]
      : isLegion
        ? ["#212733", "#11161f", "#070a10"]
        : isLegionGoS
          ? ["#27203a", "#141021", "#08060f"]
          : isZotac
            ? ["#28303e", "#141922", "#080b10"]
            : isAyaneo
              ? ["#263242", "#131a24", "#080c12"]
              : isRog
                ? ["#233244", "#141f2d", "#080d14"]
                : isSand
                  ? ["#202c3c", "#101824", "#080d14"]
                  : isDeckDark
                    ? ["#1e2b3c", "#111925", "#070c13"]
                    : ["#1a2636", "#101824", "#080d14"];
  const gripPlateStops = isSand
    ? ["rgba(198, 184, 158, 0.22)", "rgba(154, 140, 116, 0.14)", "rgba(104, 92, 74, 0.09)"]
    : isFrostXbox
      ? ["rgba(210, 226, 248, 0.21)", "rgba(148, 174, 206, 0.13)", "rgba(82, 106, 138, 0.08)"]
      : isRogXbox
        ? ["rgba(56, 68, 84, 0.30)", "rgba(24, 31, 40, 0.26)", "rgba(10, 14, 20, 0.22)"]
        : isLegionGoS
          ? ["rgba(196, 181, 253, 0.16)", "rgba(124, 102, 198, 0.10)", "rgba(58, 46, 104, 0.06)"]
          : isZotac
            ? ["rgba(234, 179, 84, 0.13)", "rgba(116, 136, 164, 0.08)", "rgba(44, 56, 74, 0.05)"]
            : isAyaneo
              ? ["rgba(203, 213, 225, 0.16)", "rgba(126, 148, 176, 0.09)", "rgba(52, 68, 88, 0.05)"]
              : ["rgba(148, 184, 220, 0.12)", "rgba(84, 112, 142, 0.07)", "rgba(38, 56, 76, 0.04)"];
  const rimTopColor = isFrostXbox
    ? "#e4effe"
    : isLegionGoS
      ? "#c4b5fd"
      : isZotac
        ? "#f3c978"
        : isAyaneo
          ? "#d6e2f0"
          : "#9ed2fc";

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
          <stop offset="0%" stopColor={rimTopColor} stopOpacity={isFrostXbox ? "0.72" : isRog ? "0.64" : "0.54"} />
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
        <linearGradient id={blackPipeGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2c3541" />
          <stop offset="52%" stopColor="#171d25" />
          <stop offset="100%" stopColor="#0c1016" />
        </linearGradient>
        <linearGradient id={deckShroudGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#253445" stopOpacity="0.91" />
          <stop offset="100%" stopColor="#182331" stopOpacity="0.95" />
        </linearGradient>
        <radialGradient id={haloGradId} cx="50%" cy="50%" r="50%">
          <stop
            offset="64%"
            stopColor={
              vec.stickHalo === "rog_aura"
                ? "#7cd4ff"
                : vec.stickHalo === "xbox_rog_aura"
                  ? "#38bdf8"
                  : vec.stickHalo === "frost_xbox_aura"
                    ? "#34d399"
                    : vec.stickHalo === "legion_rgb"
                      ? "#c084fc"
                      : vec.stickHalo === "zotac_dial"
                        ? "#eab354"
                        : vec.stickHalo === "satin_ring"
                          ? "#e2e8f0"
                          : "#5ce1e6"
            }
            stopOpacity="0"
          />
          <stop
            offset="86%"
            stopColor={
              vec.stickHalo === "rog_aura"
                ? "#8cc8ff"
                : vec.stickHalo === "xbox_rog_aura"
                  ? "#38bdf8"
                  : vec.stickHalo === "frost_xbox_aura"
                    ? "#34d399"
                    : vec.stickHalo === "legion_rgb"
                      ? "#a855f7"
                      : vec.stickHalo === "zotac_dial"
                        ? "#f59e0b"
                        : vec.stickHalo === "satin_ring"
                          ? "#cbd5e1"
                          : "#62e3dc"
            }
            stopOpacity={vec.stickHalo === "xbox_rog_aura" || vec.stickHalo === "frost_xbox_aura" ? "0.50" : "0.42"}
          />
          <stop
            offset="100%"
            stopColor={
              vec.stickHalo === "rog_aura"
                ? "#c2a5ff"
                : vec.stickHalo === "xbox_rog_aura"
                  ? "#0ea5e9"
                  : vec.stickHalo === "frost_xbox_aura"
                    ? "#10b981"
                    : vec.stickHalo === "legion_rgb"
                      ? "#38bdf8"
                      : vec.stickHalo === "zotac_dial"
                        ? "#38bdf8"
                        : vec.stickHalo === "satin_ring"
                          ? "#94a3b8"
                          : "#62d9f5"
            }
            stopOpacity="0"
          />
        </radialGradient>
        <radialGradient id={`${haloGradId}-rs`} cx="50%" cy="50%" r="50%">
          <stop offset="64%" stopColor="#4ade80" stopOpacity="0" />
          <stop offset="86%" stopColor="#4ade80" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#22c55e" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* 1. Rear L2/R2 trigger tips & sculpted L1/R1 bumpers */}
      {vec.triggerCapPaths.map((d, idx) => (
        <path key={`tr-${idx}`} d={d} fill="#1a2636" stroke="rgba(142, 196, 242, 0.42)" strokeWidth="0.65" />
      ))}
      {vec.bumperPaths.map((d, idx) => (
        <path key={`bm-${idx}`} d={d} fill="#26364a" stroke="rgba(170, 214, 250, 0.50)" strokeWidth="0.75" />
      ))}

      {/* 2. Orthographic Outer Chassis Silhouette + Front-Bezel Top-Rim I/O Strip */}
      <path
        d={vec.chassisOutlinePath}
        fill={`url(#${shellGradId})`}
        stroke={`url(#${rimGradId})`}
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path d={vec.fresnelRimPath} fill="none" stroke="rgba(164, 208, 246, 0.12)" strokeWidth="1.2" strokeLinejoin="round" />
      {vec.topPortRects.map((pr, idx) => (
        <rect
          key={`io-${idx}`}
          data-top-usb-port={idx}
          x={pr.x}
          y={pr.y}
          width={pr.w}
          height={pr.h}
          rx="0.65"
          fill="#090f17"
          stroke="rgba(154, 204, 248, 0.56)"
          strokeWidth="0.48"
        />
      ))}
      {(vec.topStatusLeds ?? []).map((led, idx) => (
        <circle
          key={`tled-${idx}`}
          data-top-status-led={idx}
          cx={led.cx}
          cy={led.cy}
          r={led.r}
          fill={idx === 0 ? "#cbd9e8" : "#7bdcc5"}
          fillOpacity="0.82"
          stroke="rgba(16, 24, 34, 0.9)"
          strokeWidth="0.28"
        />
      ))}
      {vec.topVolumeRockerRect && (
        <g data-top-volume-rocker="1">
          <rect
            x={vec.topVolumeRockerRect.x}
            y={vec.topVolumeRockerRect.y}
            width={vec.topVolumeRockerRect.w}
            height={vec.topVolumeRockerRect.h}
            rx="0.8"
            fill="#16202c"
            stroke="rgba(152, 196, 236, 0.48)"
            strokeWidth="0.45"
          />
          <line
            x1={(vec.topVolumeRockerRect.x + vec.topVolumeRockerRect.w * 0.5).toFixed(2)}
            y1={(vec.topVolumeRockerRect.y + 0.35).toFixed(2)}
            x2={(vec.topVolumeRockerRect.x + vec.topVolumeRockerRect.w * 0.5).toFixed(2)}
            y2={(vec.topVolumeRockerRect.y + vec.topVolumeRockerRect.h - 0.35).toFixed(2)}
            stroke="rgba(168, 208, 244, 0.42)"
            strokeWidth="0.4"
          />
        </g>
      )}
      {vec.centerExhaustVent && (
        <g data-center-third-vent="1">
          {(vec.centerExhaustVent.bypassPaths ?? []).map((bp, idx) => (
            <path
              key={`cbp-${idx}`}
              d={bp}
              fill="none"
              stroke="rgba(134, 184, 224, 0.22)"
              strokeWidth="0.65"
              strokeDasharray="1.8 1.5"
            />
          ))}
          {Array.from({ length: vec.centerExhaustVent.slitCount }, (_, i) => {
            const sx =
              vec.centerExhaustVent!.x +
              (i * vec.centerExhaustVent!.w) / Math.max(1, vec.centerExhaustVent!.slitCount - 1);
            return (
              <line
                key={i}
                data-center-vent-slit={i}
                x1={sx.toFixed(2)}
                y1={vec.centerExhaustVent!.y}
                x2={sx.toFixed(2)}
                y2={(vec.centerExhaustVent!.y + vec.centerExhaustVent!.h).toFixed(2)}
                stroke="rgba(176, 212, 244, 0.58)"
                strokeWidth="0.62"
                strokeLinecap="round"
              />
            );
          })}
        </g>
      )}
      {profile.supportsTfSlot && vec.tfSlotRect && !hasTf && (
        <rect
          data-top-tf-slot="1"
          x={vec.tfSlotRect.x}
          y={vec.tfSlotRect.y}
          width={vec.tfSlotRect.w}
          height={Math.min(1.9, vec.tfSlotRect.h)}
          rx="0.55"
          fill="#080d14"
          stroke="rgba(154, 198, 236, 0.46)"
          strokeWidth="0.45"
        />
      )}
      {profile.supportsTfSlot && !vec.tfSlotRect && !hasTf && (profile.tfSlotPlacement === "bottom_right" || profile.tfSlotPlacement === "bottom_center") && (() => {
        const btf = computeTfCardGeometry(profile);
        if (!btf) return null;
        return (
          <rect
            data-bottom-tf-slot={profile.tfSlotPlacement}
            x={btf.slotRect.x + 10}
            y={btf.slotRect.y}
            width="20"
            height="1.9"
            rx="0.6"
            fill="#080d14"
            stroke="rgba(154, 198, 236, 0.42)"
            strokeWidth="0.45"
          />
        );
      })()}
      {vec.topAudioJack && (
        <g data-top-audio-jack="1">
          <circle
            cx={vec.topAudioJack.cx}
            cy={vec.topAudioJack.cy}
            r={vec.topAudioJack.r}
            fill="#090e16"
            stroke="rgba(158, 202, 242, 0.56)"
            strokeWidth="0.45"
          />
          <circle cx={vec.topAudioJack.cx} cy={vec.topAudioJack.cy} r={vec.topAudioJack.r * 0.46} fill="#04070b" />
        </g>
      )}
      {vec.topPowerBtnRect && (
        <rect
          data-top-power-btn="1"
          x={vec.topPowerBtnRect.x}
          y={vec.topPowerBtnRect.y}
          width={vec.topPowerBtnRect.w}
          height={vec.topPowerBtnRect.h}
          rx="0.85"
          fill="#131c27"
          stroke="rgba(164, 210, 248, 0.54)"
          strokeWidth="0.46"
        />
      )}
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
        ssd.style === "m2_2280_horizontal" ? (
          (() => {
            const foil = computeSsdFoilClipRect(ssd);
            return (
              <g data-m2-2280-base="1">
                <rect
                  x={ssd.x + 0.6}
                  y={ssd.y1 + 0.6}
                  width={ssd.w - 1.2}
                  height={ssd.h - 1.2}
                  rx="0.9"
                  fill="#0b1319"
                />
                <rect
                  data-m2-foil-body="1"
                  x={foil.x}
                  y={foil.y}
                  width={foil.w}
                  height={foil.h}
                  rx={foil.rx}
                  fill="#0d131b"
                  stroke="rgba(104, 146, 180, 0.44)"
                  strokeWidth="0.55"
                />
                <rect x={+(foil.x + 4.4).toFixed(1)} y={+(foil.y + 2.4).toFixed(1)} width="21.5" height={+(foil.h - 4.8).toFixed(1)} rx="0.7" fill="rgba(24, 44, 64, 0.46)" stroke="rgba(124, 196, 232, 0.20)" strokeWidth="0.40" strokeDasharray="1.6 1.1" />
                <rect x={+(foil.x + 28.8).toFixed(1)} y={+(foil.y + 2.4).toFixed(1)} width="21.5" height={+(foil.h - 4.8).toFixed(1)} rx="0.7" fill="rgba(24, 44, 64, 0.46)" stroke="rgba(124, 196, 232, 0.20)" strokeWidth="0.40" strokeDasharray="1.6 1.1" />
                <rect x={+(foil.x + 53.8).toFixed(1)} y={+(foil.y + 4.0).toFixed(1)} width="11.2" height={+(foil.h - 8.0).toFixed(1)} rx="0.65" fill="rgba(32, 58, 84, 0.52)" stroke="rgba(142, 214, 246, 0.26)" strokeWidth="0.42" />
                <SsdHarnessOverlay profile={profile} />
              </g>
            );
          })()
        ) : (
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
        )
      )}
      {vec.wifiStyle === "onboard_rf_shield" ? (
        <g data-onboard-wifi-rf="1">
          <rect
            x={wifi.x}
            y={wifi.y}
            width={wifi.w}
            height={wifi.h}
            rx="0.9"
            fill="#1b2430"
            stroke="rgba(154, 184, 214, 0.46)"
            strokeWidth="0.55"
          />
          <rect
            x={wifi.x + 1.4}
            y={wifi.y + 1.4}
            width={wifi.w - 2.8}
            height={wifi.h - 2.8}
            rx="0.5"
            fill="none"
            stroke="rgba(196, 218, 240, 0.22)"
            strokeWidth="0.38"
          />
        </g>
      ) : (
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
      )}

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
        {vec.apuRetentionStyle === "ally_x_black_x_clamp" && (
          <rect
            data-apu-emi-frame="1"
            x={apu.x - 1.2}
            y={apu.y - 1.1}
            width={apu.w + 2.4}
            height={apu.h + 2.2}
            rx="1.2"
            fill="rgba(26, 35, 46, 0.65)"
            stroke="#b8c9da"
            strokeOpacity="0.76"
            strokeWidth="0.85"
          />
        )}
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
      {vec.apuRetentionStyle === "ally_x_black_x_clamp" && (
        <g data-apu-x-clamp="1">
          <path
            d={`M ${(apu.x - 1.3).toFixed(1)} ${(apu.y - 0.8).toFixed(1)} L ${(apu.x + 5.8).toFixed(1)} ${(apu.y + 4.0).toFixed(1)} L ${(apu.x + apu.w - 5.8).toFixed(1)} ${(apu.y + 4.0).toFixed(1)} L ${(apu.x + apu.w + 1.3).toFixed(1)} ${(apu.y - 0.8).toFixed(1)} M ${(apu.x - 1.3).toFixed(1)} ${(apu.y + apu.h + 0.8).toFixed(1)} L ${(apu.x + 5.8).toFixed(1)} ${(apu.y + apu.h - 4.0).toFixed(1)} L ${(apu.x + apu.w - 5.8).toFixed(1)} ${(apu.y + apu.h - 4.0).toFixed(1)} L ${(apu.x + apu.w + 1.3).toFixed(1)} ${(apu.y + apu.h + 0.8).toFixed(1)}`}
            fill="none"
            stroke="#10151c"
            strokeWidth="2.0"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d={`M ${(apu.x - 1.3).toFixed(1)} ${(apu.y - 0.8).toFixed(1)} L ${(apu.x + 5.8).toFixed(1)} ${(apu.y + 4.0).toFixed(1)} L ${(apu.x + apu.w - 5.8).toFixed(1)} ${(apu.y + 4.0).toFixed(1)} L ${(apu.x + apu.w + 1.3).toFixed(1)} ${(apu.y - 0.8).toFixed(1)} M ${(apu.x - 1.3).toFixed(1)} ${(apu.y + apu.h + 0.8).toFixed(1)} L ${(apu.x + 5.8).toFixed(1)} ${(apu.y + apu.h - 4.0).toFixed(1)} L ${(apu.x + apu.w - 5.8).toFixed(1)} ${(apu.y + apu.h - 4.0).toFixed(1)} L ${(apu.x + apu.w + 1.3).toFixed(1)} ${(apu.y + apu.h + 0.8).toFixed(1)}`}
            fill="none"
            stroke="rgba(128, 156, 184, 0.36)"
            strokeWidth="0.42"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {(
            [
              [apu.x - 1.3, apu.y - 0.8],
              [apu.x + apu.w + 1.3, apu.y - 0.8],
              [apu.x - 1.3, apu.y + apu.h + 0.8],
              [apu.x + apu.w + 1.3, apu.y + apu.h + 0.8],
            ] as const
          ).map(([sx, sy], idx) => (
            <g key={`clps-${idx}`} data-apu-clamp-screw={idx}>
              <circle cx={sx} cy={sy} r="1.25" fill="#141b24" stroke="#6d8299" strokeWidth="0.40" />
              <circle cx={sx} cy={sy} r="0.65" fill="#b4c6d8" />
            </g>
          ))}
        </g>
      )}
      {vec.copperHeatpipe && (() => {
        const isBlackPipe = vec.copperHeatpipe.tone === "blackened_copper";
        const lbl = vec.copperHeatpipe.labelRect;
        return (
          <g data-copper-heatpipe="1" data-heatpipe-tone={vec.copperHeatpipe.tone ?? "raw_copper"}>
            <path
              d={vec.copperHeatpipe.bodyPath}
              fill={`url(#${isBlackPipe ? blackPipeGradId : copperGradId})`}
              fillOpacity={isBlackPipe ? "0.96" : "0.90"}
              stroke={isBlackPipe ? "rgba(96, 118, 142, 0.62)" : "rgba(78, 52, 22, 0.78)"}
              strokeWidth={isBlackPipe ? "0.56" : "0.48"}
              strokeLinejoin="round"
            />
            <path
              d={vec.copperHeatpipe.creasePath}
              fill="none"
              stroke={isBlackPipe ? "rgba(10, 14, 20, 0.78)" : "rgba(86, 56, 22, 0.62)"}
              strokeWidth="0.56"
              strokeLinecap="round"
            />
            <path
              d={vec.copperHeatpipe.highlightPath}
              fill="none"
              stroke={isBlackPipe ? "rgba(176, 204, 232, 0.34)" : "rgba(244, 216, 162, 0.52)"}
              strokeWidth="0.40"
              strokeLinecap="round"
            />
            {lbl && (
              <g
                data-heatpipe-qr-label="1"
                transform={`translate(${lbl.x.toFixed(2)}, ${lbl.y.toFixed(2)}) rotate(${lbl.angleDeg})`}
              >
                <rect x="0" y="0" width={lbl.w} height={lbl.h} rx="0.45" fill="#dfe7ef" stroke="#4f5f70" strokeWidth="0.28" />
                <rect x="0.8" y="0.8" width="1.8" height="1.8" fill="#18202a" />
                <line x1="3.2" y1="1.3" x2={lbl.w - 0.7} y2="1.3" stroke="#1e2733" strokeWidth="0.45" />
                <line x1="3.2" y1="2.6" x2={lbl.w - 1.1} y2="2.6" stroke="#1e2733" strokeWidth="0.42" />
              </g>
            )}
          </g>
        );
      })()}

      {/* 6. Authentic Cooling Blower Assemblies (Valve Shrouded 27-Blade Impeller vs MSI HyperFlow vs ROG FCN D-Chord) */}
      {profile.fans.map((fan, fanIdx) => {
        const thisSpinDur = fanSpinDurs?.[fanIdx] !== undefined ? fanSpinDurs[fanIdx] : spinDur;
        const thisSpinning = active && thisSpinDur != null;
        const isShrouded = fan.rotorStyle === "shrouded_thin";
        const actualHoleR = fan.holeR ?? fan.r * 0.88;
        const actualHubR = fan.hubR ?? fan.r * 0.42;
        const hubRatio = Math.min(0.72, Math.max(0.32, (actualHubR - 0.3) / fan.r));
        const ringR = fan.shroudRingR ?? fan.r * 0.97;
        const shroudSweep = fan.sweepSign === 1 ? 0.323 : -0.323;
        const blades = isShrouded
          ? buildShroudedRotorBladePaths(ringR - 0.05, fan.bladeCount, Math.max(2.2, actualHubR - 0.15), shroudSweep)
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
                  animationDuration: thisSpinDur ?? "2.2s",
                  animationPlayState: thisSpinning ? "running" : "paused",
                }}
              >
                {isShrouded ? (() => {
                  const isDense = fan.bladeCount >= 60;
                  const tone = fan.bladeTone ?? "steel";
                  const bladeColor =
                    tone === "obsidian_lcp"
                      ? "#5b6f86"
                      : tone === "silver_lcp"
                        ? "#d8e9f8"
                        : "#9dc0e2";
                  const ringColor =
                    tone === "obsidian_lcp"
                      ? "#415266"
                      : tone === "silver_lcp"
                        ? "#c2daef"
                        : "#a8cce8";
                  const hubFill = tone === "obsidian_lcp" ? "#141b24" : "#212e3e";
                  const hubInnerFill = tone === "obsidian_lcp" ? "#0e141c" : "#1b2634";
                  return (
                    <>
                      {blades.map((d, idx) => {
                        const isAccent = idx === fan.accentBladeIndex;
                        return (
                          <g key={idx}>
                            <path
                              d={d}
                              fill="none"
                              stroke="rgba(5, 9, 15, 0.78)"
                              strokeWidth={isAccent ? "1.02" : isDense ? "0.31" : "0.86"}
                              strokeLinecap="round"
                            />
                            <path
                              d={d}
                              fill="none"
                              stroke={isAccent ? "#ebd06b" : bladeColor}
                              strokeWidth={isAccent ? "0.72" : isDense ? "0.19" : "0.56"}
                              strokeLinecap="round"
                              data-accent-blade={isAccent ? "1" : undefined}
                              data-blade-tone={tone}
                            />
                          </g>
                        );
                      })}
                      <circle cx="0" cy="0" r={ringR + (isDense ? 0.25 : 0.44)} fill="none" stroke="rgba(10, 18, 28, 0.85)" strokeWidth={isDense ? "0.24" : "0.34"} />
                      <circle cx="0" cy="0" r={ringR} fill="none" stroke={ringColor} strokeWidth={isDense ? "0.48" : "0.86"} data-rotor-shroud-ring="1" />
                      <circle cx="0" cy="0" r={ringR - (isDense ? 0.28 : 0.40)} fill="none" stroke="rgba(222, 240, 255, 0.28)" strokeWidth="0.22" />
                      <circle cx="0" cy="0" r={actualHubR} fill={hubFill} stroke="rgba(146, 186, 222, 0.48)" strokeWidth="0.48" />
                      <circle cx="0" cy="0" r={actualHubR * 0.76} fill={hubInnerFill} stroke="rgba(142, 182, 218, 0.28)" strokeWidth="0.34" />
                    </>
                  );
                })() : (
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

            {fan.deckSeamPath && (
              <path
                data-fan-deck-seam="1"
                d={fan.deckSeamPath}
                fill="none"
                stroke="rgba(10, 15, 22, 0.72)"
                strokeWidth="0.9"
                strokeLinecap="round"
              />
            )}
            {fan.foamBarRect && (
              <g data-fan-foam-bar="1">
                <rect
                  x={fan.foamBarRect.x}
                  y={fan.foamBarRect.y}
                  width={fan.foamBarRect.w}
                  height={fan.foamBarRect.h}
                  rx="0.55"
                  fill="#2a333f"
                  stroke="rgba(142, 176, 210, 0.36)"
                  strokeWidth="0.42"
                />
                <line
                  x1={(fan.foamBarRect.x + 1.2).toFixed(1)}
                  y1={(fan.foamBarRect.y + fan.foamBarRect.h * 0.5).toFixed(1)}
                  x2={(fan.foamBarRect.x + fan.foamBarRect.w - 1.2).toFixed(1)}
                  y2={(fan.foamBarRect.y + fan.foamBarRect.h * 0.5).toFixed(1)}
                  stroke="rgba(15, 20, 27, 0.68)"
                  strokeWidth="0.55"
                  strokeDasharray="1.1 0.9"
                />
              </g>
            )}
            {(fan.screwEars ?? []).map((ear, idx) => (
              <g key={`ear-${idx}`} data-fan-screw-ear={idx}>
                <circle cx={ear.cx} cy={ear.cy} r={ear.r} fill="#1b2634" stroke="rgba(148, 188, 224, 0.44)" strokeWidth="0.42" />
                <circle cx={ear.cx} cy={ear.cy} r={ear.r * 0.48} fill="#8ea4ba" />
              </g>
            ))}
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

      {/* 7b. Detachable Rail Seams (Legion Go TrueStrike) & Front Bezel Camera (ZOTAC ZONE) */}
      {(vec.railSeamXs ?? []).map((rx, idx) => (
        <g key={`rail-${idx}`} data-detach-rail={idx} pointerEvents="none">
          <line x1={rx} y1={vec.bezelRect.y} x2={rx} y2={vec.bezelRect.y + vec.bezelRect.h} stroke="rgba(4, 7, 12, 0.96)" strokeWidth="1.9" />
          <line x1={rx} y1={vec.bezelRect.y + 1.5} x2={rx} y2={vec.bezelRect.y + vec.bezelRect.h - 1.5} stroke="rgba(123, 220, 197, 0.34)" strokeWidth="0.65" strokeDasharray="2.6 2.6" />
          {rx > 146 && (
            <line x1="285.8" y1="44.0" x2="285.8" y2="56.0" stroke="rgba(98, 217, 245, 0.58)" strokeWidth="1.5" strokeLinecap="round" />
          )}
        </g>
      ))}
      {vec.frontCamera && (
        <g data-front-camera="1" pointerEvents="none">
          <circle cx={vec.frontCamera.cx} cy={vec.frontCamera.cy} r={vec.frontCamera.r + 0.85} fill="#0b1119" stroke="rgba(243, 201, 120, 0.46)" strokeWidth="0.48" />
          <circle cx={vec.frontCamera.cx} cy={vec.frontCamera.cy} r={vec.frontCamera.r * 0.62} fill="#38bdf8" fillOpacity="0.62" />
        </g>
      )}

      {/* 8. Foreground Controls (Thumbsticks, D-Pad, ABXY, Bezel Pills, Speakers — always cleanly ABOVE battery wings!) */}
      <g opacity="0.90">
        {(vec.trackpadRects ?? []).map((tp, idx) => {
          const inset = tp.w < 15 ? 1.6 : 2.2;
          const outerRx = tp.w < 15 ? 2.4 : 4.2;
          const innerRx = tp.w < 15 ? 1.5 : 2.8;
          return (
            <g key={`tp-${idx}`} data-xray-trackpad={idx}>
              <rect
                x={tp.x}
                y={tp.y}
                width={tp.w}
                height={tp.h}
                rx={outerRx}
                fill="#0f1824"
                stroke="rgba(154, 202, 242, 0.48)"
                strokeWidth="0.68"
              />
              <rect
                x={tp.x + inset}
                y={tp.y + inset}
                width={tp.w - inset * 2}
                height={tp.h - inset * 2}
                rx={innerRx}
                fill="none"
                stroke="rgba(123, 220, 197, 0.18)"
                strokeWidth="0.45"
              />
            </g>
          );
        })}

        {vec.sticks.map((st, idx) => {
          const useGreenRs = (vec.stickHalo === "xbox_rog_aura" || vec.stickHalo === "frost_xbox_aura") && st.cx > 146;
          return (
            <g key={`st-${idx}`}>
              {vec.stickHalo !== "none" && (
                <circle cx={st.cx} cy={st.cy} r={st.r + 2.4} fill={`url(#${useGreenRs ? `${haloGradId}-rs` : haloGradId})`} />
              )}
              {vec.stickHalo === "zotac_dial" && (
                <g data-zotac-radial-dial={idx}>
                  <circle cx={st.cx} cy={st.cy} r={st.r + 1.55} fill="none" stroke="rgba(234, 179, 84, 0.66)" strokeWidth="0.65" />
                  <circle cx={st.cx} cy={st.cy} r={st.r + 1.55} fill="none" stroke="rgba(123, 220, 197, 0.55)" strokeWidth="1.25" strokeDasharray="1.15 4.25" />
                </g>
              )}
              {vec.stickHalo === "satin_ring" && (
                <circle cx={st.cx} cy={st.cy} r={st.r + 1.05} fill="none" stroke="rgba(226, 232, 240, 0.52)" strokeWidth="0.62" />
              )}
              <circle cx={st.cx} cy={st.cy} r={st.r} fill={`url(#${stickDomeId})`} stroke="rgba(158, 202, 242, 0.54)" strokeWidth="0.72" />
              <circle cx={st.cx} cy={st.cy} r={st.r * 0.58} fill="#0e1622" stroke="rgba(118, 168, 214, 0.48)" strokeWidth="0.55" />
            </g>
          );
        })}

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
          <circle key={lbl} cx={bx} cy={by} r="2.9" fill={`url(#${btnDomeId})`} stroke="rgba(164, 208, 246, 0.54)" strokeWidth="0.62" />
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
  const ssdFoilClip = computeSsdFoilClipRect(profile.ssd);
  const isHorizSsd = computeSsdFillDirection(profile.ssd) === "horizontal";
  const ssdFillW = nvmePct != null ? Math.max(0, Math.min(ssdFoilClip.w, (ssdFoilClip.w * nvmePct) / 100)) : 0;
  const ssdFillH = nvmePct != null ? (ssdFoilClip.h * nvmePct) / 100 : 0;
  const ssdFillY = ssdFoilClip.y + (ssdFoilClip.h - ssdFillH);

  // Single-source physical microSD slot + card geometry (0.0px drift with deriveStageModel bounds.tf)
  const tfGeom = model.hasTf ? computeTfCardGeometry(profile) : null;
  const tfPath = tfGeom?.bevelPath ?? "M 194 115 L 228 115 L 228 127 L 198 127 L 194 123.5 Z";
  const tfFillW = tfPct != null && tfGeom ? Math.round(tfGeom.cardRect.w * (tfPct / 100) * 10) / 10 : 0;

  const cCpu = tempCloudPalette(model.thermals.chip, "cpu");
  const cBat = tempCloudPalette(model.thermals.battery, "bat");
  const cWifi = tempCloudPalette(model.thermals.wifi, "wifi");
  const cSsd = tempCloudPalette(model.thermals.ssd, "ssd");

  const exhaustHFor = (rpm: number) => (rpm > 5000 ? 44 : rpm > 3500 ? 34 : rpm > 1800 ? 26 : rpm > 0 ? 20 : 0);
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
        <linearGradient id="pt-ssd-fill" x1="0" y1={isHorizSsd ? "0" : "1"} x2={isHorizSsd ? "1" : "0"} y2="0">
          <stop offset="0%" stopColor="#6bd6c3" stopOpacity={isHorizSsd ? "0.22" : "0.28"} />
          <stop offset="100%" stopColor="#62d9f5" stopOpacity={isHorizSsd ? "0.36" : "0.18"} />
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
        <clipPath id="pt-ssd-clip"><rect x={ssdFoilClip.x} y={ssdFoilClip.y} width={ssdFoilClip.w} height={ssdFoilClip.h} rx={ssdFoilClip.rx} /></clipPath>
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

      {profile.fans.map((fan, idx) => {
        const eh = exhaustHFor(model.fanRpms[idx] ?? model.fanRpm);
        if (eh <= 0) return null;
        return (
          <polygon
            key={fan.id}
            points={`${fan.exhaust.x1},${fan.exhaust.y} ${fan.exhaust.x2},${fan.exhaust.y} ${fan.exhaust.x2 + fan.exhaust.spread},${fan.exhaust.y - eh} ${fan.exhaust.x1 - fan.exhaust.spread},${fan.exhaust.y - eh}`}
            fill="url(#pt-exhaust-grad)"
            pointerEvents="none"
          />
        );
      })}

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
          isHorizSsd ? (
            ssdFillW > 0 ? (
              <>
                <rect
                  data-ssd-fill-dir="horizontal"
                  x={ssdFoilClip.x}
                  y={ssdFoilClip.y}
                  width={ssdFillW.toFixed(1)}
                  height={ssdFoilClip.h}
                  fill="url(#pt-ssd-fill)"
                  opacity={profile.ssd.underFan ? 0.58 : 1}
                />
                {nvmePct < 100 && (
                  <line
                    x1={(ssdFoilClip.x + ssdFillW).toFixed(1)}
                    y1={ssdFoilClip.y}
                    x2={(ssdFoilClip.x + ssdFillW).toFixed(1)}
                    y2={(ssdFoilClip.y + ssdFoilClip.h).toFixed(1)}
                    stroke="#7bdcc5"
                    strokeOpacity="0.84"
                    strokeWidth="0.85"
                  />
                )}
              </>
            ) : null
          ) : (
            <>
              <rect
                data-ssd-fill-dir="vertical"
                x={ssdFoilClip.x}
                y={ssdFillY.toFixed(1)}
                width={ssdFoilClip.w}
                height={(ssdFillH + 1).toFixed(1)}
                fill="url(#pt-ssd-fill)"
                opacity={profile.ssd.underFan ? 0.58 : 1}
              />
              <line
                x1={ssdFoilClip.x}
                y1={ssdFillY.toFixed(1)}
                x2={ssdFoilClip.x + ssdFoilClip.w}
                y2={ssdFillY.toFixed(1)}
                stroke="#7bdcc5"
                strokeOpacity={profile.ssd.underFan ? "0.48" : "0.68"}
                strokeWidth="0.8"
              />
            </>
          )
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
      <SsdHarnessOverlay profile={profile} />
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
      ) : profile.ssd.style === "m2_2280_horizontal" ? (
        <rect x={ssdFoilClip.x} y={ssdFoilClip.y} width={ssdFoilClip.w} height={ssdFoilClip.h} rx={ssdFoilClip.rx} fill="none" stroke="rgba(123,220,197,0.50)" strokeWidth="0.65" pointerEvents="none" />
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
          <g clipPath="url(#pt-bat-clip)">
            <line x1={batSpec.limitX1} y1={limY.toFixed(1)} x2={limX2} y2={limY.toFixed(1)} stroke="rgba(255,255,255,0.82)" strokeWidth="0.95" strokeDasharray="2.4 2" />
          </g>
        )}
        <text x={batSpec.labelX} y={batSpec.labelY} fill="#ffffff" fontSize="11.5">{batPct != null ? `${batPct}%` : "—"}</text>
        {nvmePct != null && !(profile.ssd.underFan && profile.ssd.calloutRect) && (
          <g data-ssd-pct-pill="1">
            <text
              x={profile.ssd.labelX}
              y={profile.ssd.labelY}
              fill="#ffffff"
              fontSize={isHorizSsd ? "7.8" : "7.4"}
            >
              {`${nvmePct}%`}
            </text>
          </g>
        )}
      </g>

      {/* 4a. EXACT INTERNAL HIT TARGETS (Polygon battery path + disjoint chip/fan bounds; rendered before edge BT/TF pills so edge badges are never occluded) */}
      <path className="pt-hit" data-part="battery" d={batPath} fill="transparent" onClick={() => onSelect("battery")} />
      <rect className="pt-hit" data-part="apu" x={profile.bounds.apu.x} y={profile.bounds.apu.y} width={profile.bounds.apu.w} height={profile.bounds.apu.h} fill="transparent" onClick={() => onSelect("apu")} />
      <rect className="pt-hit" data-part="ram" x={profile.bounds.ram.x} y={profile.bounds.ram.y} width={profile.bounds.ram.w} height={profile.bounds.ram.h} fill="transparent" onClick={() => onSelect("ram")} />
      <rect className="pt-hit" data-part="wifi" x={profile.bounds.wifi.x} y={profile.bounds.wifi.y} width={profile.bounds.wifi.w} height={profile.bounds.wifi.h} fill="transparent" onClick={() => onSelect("wifi")} />
      <rect className="pt-hit" data-part="nvme" x={profile.bounds.nvme.x} y={profile.bounds.nvme.y} width={profile.bounds.nvme.w} height={profile.bounds.nvme.h} fill="transparent" onClick={() => onSelect("nvme")} />
      {profile.fans.map((fan, idx) => {
        const partId: PartId = idx === 1 ? "fan2" : "fan";
        return (
          <rect
            key={fan.id}
            className="pt-hit"
            data-part={partId}
            data-fan-idx={idx}
            x={fan.bounds.x}
            y={fan.bounds.y}
            width={fan.bounds.w}
            height={fan.bounds.h}
            fill="transparent"
            onClick={() => onSelect(partId)}
          />
        );
      })}

      {/* 4b. EDGE BADGES: Pure-SVG Bluetooth Pill + Single-Source Physical Slot TF Card (Topmost in DeckThermalOverlay) */}
      {model.hasBt && (() => {
        const btShiftX = tfGeom?.placement === "bottom_center" ? -51 : 0;
        return (
          <g className="pt-hit" data-part="bt" transform={btShiftX ? `translate(${btShiftX}, 0)` : undefined} onClick={() => onSelect("bt")}>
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
        );
      })()}
      {tfGeom && (tfGeom.placement === "bottom_right" || tfGeom.placement === "bottom_center") && (
        <g className="pt-hit" data-part="tf" data-tf-placement={tfGeom.placement} onClick={() => onSelect("tf")}>
          <rect x={tfGeom.slotRect.x} y={tfGeom.slotRect.y} width={tfGeom.slotRect.w} height={tfGeom.slotRect.h} rx="1.5" fill="#070a0f" />
          <path d={tfPath} fill="#171d26" />
          <g clipPath="url(#pt-tf-clip)">
            {tfFillW > 0 && (
              <>
                <rect x={tfGeom.cardRect.x} y={tfGeom.cardRect.y} width={tfFillW} height={tfGeom.cardRect.h} fill="url(#pt-tf-fill)" />
                <line
                  x1={(tfGeom.cardRect.x + tfFillW).toFixed(1)}
                  y1={tfGeom.cardRect.y}
                  x2={(tfGeom.cardRect.x + tfFillW).toFixed(1)}
                  y2={tfGeom.cardRect.y + tfGeom.cardRect.h}
                  stroke="#e6d58a"
                  strokeOpacity="0.72"
                  strokeWidth="0.85"
                />
              </>
            )}
          </g>
          <path d={tfPath} fill="none" stroke={focus === "tf" ? "#ffffff" : "rgba(230,213,138,0.52)"} strokeWidth={focus === "tf" ? "1.05" : "0.9"} />
          <text
            x={+(tfGeom.cardRect.x + tfGeom.cardRect.w * 0.5).toFixed(1)}
            y={(tfGeom.cardRect.y + 8.5).toFixed(1)}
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
      {tfGeom && tfGeom.placement === "top_edge" && (() => {
        const sr = tfGeom.slotRect;
        const card = tfGeom.cardRect;
        const fillW = tfPct != null ? Math.max(0, +(((card.w - 2.2) * tfPct) / 100).toFixed(1)) : 0;
        return (
          <g className="pt-hit" data-part="tf" data-tf-placement="top_edge" onClick={() => onSelect("tf")}>
            <rect x={sr.x} y={sr.y} width={sr.w} height={sr.h} rx="0.9" fill="#070b11" stroke="rgba(230,213,138,0.45)" strokeWidth="0.55" />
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

      {/* Twin-fan synchronized secondary highlight ring when either dual-fan blower is focused */}
      {(focus === "fan" || focus === "fan2") && profile.fans.length > 1 && profile.fans.map((fan, idx) => {
        const isPrimary = (focus === "fan" && idx === 0) || (focus === "fan2" && idx === 1);
        if (isPrimary) return null;
        return (
          <rect
            key={`fan-twin-${fan.id}`}
            data-fan-twin-highlight={fan.id}
            x={fan.bounds.x}
            y={fan.bounds.y}
            width={fan.bounds.w}
            height={fan.bounds.h}
            rx="4"
            fill="none"
            stroke="rgba(123, 220, 197, 0.55)"
            strokeWidth="0.9"
            strokeDasharray="3 2"
            pointerEvents="none"
          />
        );
      })}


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
  const ui = useQamUi(app);
  const profile = resolveDeviceVisualProfile(topology, ui.steamDeckStyle);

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
    const b = model.bounds[focus];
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
  }, [active, focus, focusLayer, stageFocused, model.bounds, model.deckOffsetY, scale]);

  const spinDur = fanSpinDuration(model.fanRpm);
  const fanSpinDurs = profile.fans.map((_, idx) => fanSpinDuration(model.fanRpms[idx] ?? model.fanRpm));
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
      : model.plugged && model.pdLimitW != null
        ? `${model.slowCharge ? "⚠" : "⚡"} PD ${Math.round(model.pdLimitW)}W`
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
                    <path d={route.cablePath} fill="none" stroke="transparent" strokeWidth="11" strokeLinecap="round" />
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
                  {route.leaderPath && (
                    <path
                      data-cable-leader="1"
                      d={route.leaderPath}
                      fill="none"
                      stroke={focus === "cable" ? "rgba(255,255,255,0.82)" : cableStroke}
                      strokeOpacity={focus === "cable" ? "0.95" : "0.72"}
                      strokeWidth="1.05"
                      strokeDasharray="2.5 2.0"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                  {route.leaderDot && (
                    <circle
                      data-cable-leader-dot="1"
                      cx={route.leaderDot.cx}
                      cy={route.leaderDot.cy}
                      r="1.95"
                      fill={cableStroke}
                      stroke="#0a1017"
                      strokeWidth="0.7"
                    />
                  )}
                  <rect
                    x={pill.x}
                    y={pill.y}
                    width={pill.w}
                    height={pill.h}
                    rx={Math.round(pill.h / 2)}
                    fill="rgba(20,27,36,0.92)"
                    stroke={focus === "cable" ? "rgba(255,255,255,0.6)" : "rgba(123,220,197,0.42)"}
                    strokeWidth="1"
                  />
                  <text
                    x={pill.x + pill.w / 2}
                    y={pill.y + pill.h * 0.5 + 2.9}
                    textAnchor="middle"
                    fill={cableStroke}
                    fontSize={pill.w < 60 ? "7.6" : "8.2"}
                    fontWeight="800"
                  >
                    {pillText}
                  </text>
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
            <img className="pt-deck-layer pt-deck-hw" src={`${ART}/${deckHardwareBaseAsset(topology?.internal.board.model)}`} alt="Steam Deck" />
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
          <DeviceVectorChassis profile={profile} spinDur={spinDur} fanSpinDurs={fanSpinDurs} active={active} hasTf={model.hasTf} idPrefix="pt-qam-vec" />
        )}
        <DeckThermalOverlay
          model={model}
          profile={profile}
          btDevices={topology?.bluetooth.devices ?? []}
          focus={focus}
          onSelect={onSelectPart}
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
