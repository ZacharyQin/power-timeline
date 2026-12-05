import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PowerApp } from "./effectRuntime";
import {
  fanSpinDuration,
  HID_BTN,
  tempBandColor,
  tempCloudOpacity,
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
  onSelect,
}: {
  x: number;
  y: number;
  dock: NonNullable<HardwareTopology["usb_c"]["dock"]>;
  displaysCount: number;
  peripherals: HardwareTopology["usb_c"]["peripherals"];
  onSelect: () => void;
}) {
  const hasStorage = peripherals.some((p) => p.category === "storage");
  const hasOther = peripherals.some((p) => p.category !== "storage" && p.category !== "network");
  const ports: [string, boolean][] = [
    ["PD", dock.self_powered !== false],
    ["DP", displaysCount > 0 || dock.has_display_pass],
    ["LAN", dock.has_ethernet],
    ["10G", hasStorage],
    ["USB", hasOther],
  ];
  return (
    <g className="pt-hit" data-part="dock" onClick={onSelect}>
      <rect x={x} y={y} width="120" height="44" rx="8" fill="url(#pt-dock-metal)" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
      <line x1={x + 8} y1={y + 1.5} x2={x + 112} y2={y + 1.5} stroke="rgba(255,255,255,0.22)" strokeWidth="0.7" />
      <circle cx={x + 10} cy={y + 10} r="2.2" fill="#7bdcc5" />
      {ports.map(([label, on], i) => {
        const px = x + 6 + i * 22.5;
        const py = y + 18;
        return (
          <g key={label} transform={`translate(${px}, ${py})`} opacity={on ? 1 : 0.32}>
            <rect x="0" y="0" width="20" height="18" rx="3.5" fill={on ? "rgba(123,220,197,0.16)" : "rgba(255,255,255,0.04)"} stroke={on ? "rgba(123,220,197,0.58)" : "rgba(255,255,255,0.14)"} strokeWidth="0.85" />
            <text x="10" y="11.5" textAnchor="middle" fill={on ? "#d8f8ee" : "#8b98a8"} fontSize="5.8" fontWeight="800">{label}</text>
          </g>
        );
      })}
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
  return (
    <g className="pt-hit" data-part="display" onClick={onSelect}>
      {displays.length > 1 && (
        <rect x="16" y="4" width="94" height="50" rx="5" fill="#17202c" stroke="rgba(98,217,245,0.45)" strokeWidth="0.9" />
      )}
      <rect x="10" y="8" width="102" height="52" rx="5.5" fill="#101822" stroke="rgba(123,220,197,0.5)" strokeWidth="1.1" />
      <rect x="14" y="12" width="94" height="40" rx="2.5" fill="url(#pt-screen-glow)" />
      <text x="61" y="34.5" textAnchor="middle" fill="#e6f2fa" fontSize="9.2" fontWeight="800">{resText}</text>
      {displays.length > 1 && (
        <g>
          <rect x="76" y="13" width="30" height="11" rx="5.5" fill="rgba(16,24,34,0.9)" stroke="#62d9f5" strokeWidth="0.7" />
          <text x="91" y="20.6" textAnchor="middle" fill="#84e0f8" fontSize="6" fontWeight="800">×{displays.length} MST</text>
        </g>
      )}
      <rect x="52" y="60" width="18" height="4" rx="1" fill="#465466" />
      <rect x="38" y="64" width="46" height="3.2" rx="1.6" fill="#5e6d80" />
    </g>
  );
}

function GamepadSilhouette({ x, y, stackCount }: { x: number; y: number; stackCount: number }) {
  return (
    <g transform={`translate(${x}, ${y})`}>
      {stackCount > 1 && (
        <path
          d="M 15 11 C 21 5 61 5 67 11 L 75 33 C 77 41 69 47 62 43 L 52 35 L 30 35 L 20 43 C 13 47 5 41 7 33 Z"
          transform="translate(5, -4)"
          fill="#1b2432"
          stroke="rgba(120,185,255,0.34)"
          strokeWidth="0.9"
        />
      )}
      <path
        d="M 15 11 C 21 5 61 5 67 11 L 75 33 C 77 41 69 47 62 43 L 52 35 L 30 35 L 20 43 C 13 47 5 41 7 33 Z"
        fill="url(#pt-dock-metal)"
        stroke="rgba(120,185,255,0.58)"
        strokeWidth="1.05"
      />
      <circle cx="24" cy="21" r="4.8" fill="#131b26" stroke="rgba(255,255,255,0.28)" strokeWidth="0.8" />
      <circle cx="58" cy="21" r="4.8" fill="#131b26" stroke="rgba(255,255,255,0.28)" strokeWidth="0.8" />
      <circle cx="34" cy="28" r="3.4" fill="#131b26" stroke="rgba(120,185,255,0.45)" strokeWidth="0.7" />
      <circle cx="48" cy="28" r="3.4" fill="#131b26" stroke="rgba(120,185,255,0.45)" strokeWidth="0.7" />
      <circle cx="41" cy="18" r="2.2" fill="#78b9ff" />
      {stackCount > 1 && (
        <g>
          <rect x="60" y="1" width="20" height="11" rx="5.5" fill="#152030" stroke="#78b9ff" strokeWidth="0.85" />
          <text x="70" y="8.7" textAnchor="middle" fill="#a8d4ff" fontSize="6.4" fontWeight="800">×{stackCount}</text>
        </g>
      )}
    </g>
  );
}

const DeckThermalOverlay = memo(function DeckThermalOverlay({
  model,
  focus,
  onSelect,
}: {
  model: StageModel;
  focus: PartId;
  onSelect: (part: PartId) => void;
}) {
  const batPct = model.batteryPct != null ? Math.max(0, Math.min(100, Math.round(model.batteryPct))) : null;
  const nvmePct = model.nvmeUsedPct;
  const tfPct = model.tfUsedPct;
  const batCol = tempBandColor(model.thermals.battery);
  const apuCol = tempBandColor(model.thermals.chip);
  const wifiCol = tempBandColor(model.thermals.wifi);
  const ssdCol = tempBandColor(model.thermals.ssd);

  const batFillY = batPct != null ? 102 - Math.round((batPct / 100) * 76) : 102;
  const nvmeFillH = nvmePct != null ? Math.round((nvmePct / 100) * 34) : 0;
  const exhaustH = model.fanRpm > 4500 ? 40 : model.fanRpm > 2500 ? 30 : model.fanRpm > 0 ? 22 : 0;

  return (
    <svg className="pt-stage-svg pt-deck-overlay-svg" viewBox="0 0 292 118" aria-label="Steam Deck OLED">
      <defs>
        <filter id="pt-cloud-blur" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="5.5" />
        </filter>
        <clipPath id="pt-bat-clip">
          <path d="M 71 25 L 118 25 L 118 68 L 154 68 L 154 102 L 71 102 Z" />
        </clipPath>
        <linearGradient id="pt-exhaust-grad" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0%" stopColor={apuCol} stopOpacity="0.45" />
          <stop offset="100%" stopColor={apuCol} stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Exhaust plume above center top vent when fan is spinning */}
      {exhaustH > 0 && (
        <polygon
          points={`127,0 165,0 ${174},-${exhaustH} ${118},-${exhaustH}`}
          fill="url(#pt-exhaust-grad)"
          pointerEvents="none"
        />
      )}

      {/* Isolated low-frequency thermal clouds (screen blend, NO digits on chassis) */}
      <g style={{ mixBlendMode: "screen" }} pointerEvents="none" filter="url(#pt-cloud-blur)">
        {model.thermals.chip != null && (
          <ellipse cx="194" cy="49" rx="18" ry="15" fill={apuCol} opacity={tempCloudOpacity(model.thermals.chip)} />
        )}
        {model.thermals.battery != null && (
          <ellipse cx="104" cy="76" rx="26" ry="20" fill={batCol} opacity={tempCloudOpacity(model.thermals.battery) * 0.72} />
        )}
        {model.thermals.wifi != null && (
          <circle cx="182" cy="83" r="11" fill={wifiCol} opacity={tempCloudOpacity(model.thermals.wifi) * 0.85} />
        )}
        {model.thermals.ssd != null && (
          <ellipse cx="208" cy="84" rx="11" ry="16" fill={ssdCol} opacity={tempCloudOpacity(model.thermals.ssd) * 0.85} />
        )}
      </g>

      {/* Battery L-shape liquid level + single percentage */}
      <g className="pt-hit" data-part="battery" onClick={() => onSelect("battery")}>
        <path d="M 71 25 L 118 25 L 118 68 L 154 68 L 154 102 L 71 102 Z" fill="rgba(16,24,32,0.22)" />
        <g clipPath="url(#pt-bat-clip)">
          <rect x="70" y={batFillY} width="86" height={104 - batFillY} fill="rgba(123,220,197,0.24)" />
          {batPct != null && (
            <line x1="71" y1={batFillY} x2="154" y2={batFillY} stroke="#8ae8cf" strokeWidth="1" strokeDasharray="3 2" opacity="0.7" />
          )}
        </g>
        <path
          d="M 71 25 L 118 25 L 118 68 L 154 68 L 154 102 L 71 102 Z"
          fill="none"
          stroke={focus === "battery" ? "rgba(255,255,255,0.65)" : "rgba(123,220,197,0.58)"}
          strokeWidth="1.05"
        />
        <text x="95" y="57" textAnchor="middle" fill="#ffffff" fontSize="13.5" fontWeight="800" className="pt-svg-stroke">
          {batPct != null ? `${batPct}%` : "—"}
        </text>
      </g>

      {/* Fan hit zone (no RPM digits on chassis) */}
      <g className="pt-hit" data-part="fan" onClick={() => onSelect("fan")}>
        <rect x="121" y="17" width="48" height="50" rx="8" fill="transparent" />
      </g>

      {/* APU hit zone (clean wireframe + cloud only) */}
      <g className="pt-hit" data-part="apu" onClick={() => onSelect("apu")}>
        <rect x="179" y="35" width="30" height="27" rx="3.5" fill="transparent" stroke={focus === "apu" ? "rgba(255,255,255,0.55)" : "rgba(255,255,255,0.16)"} strokeWidth="0.8" />
      </g>

      {/* Wi-Fi chip hit zone */}
      <g className="pt-hit" data-part="wifi" onClick={() => onSelect("wifi")}>
        <rect x="171" y="72" width="22" height="22" rx="3" fill="transparent" stroke={focus === "wifi" ? "rgba(255,255,255,0.55)" : "rgba(255,255,255,0.16)"} strokeWidth="0.8" />
      </g>

      {/* NVMe M.2 capacity fill + single % */}
      <g className="pt-hit" data-part="nvme" onClick={() => onSelect("nvme")}>
        <rect x="198" y="67" width="21" height="34" rx="2.5" fill="rgba(16,24,32,0.28)" />
        {nvmeFillH > 0 && (
          <rect x="198" y={101 - nvmeFillH} width="21" height={nvmeFillH} rx="2" fill="rgba(123,220,197,0.28)" />
        )}
        <rect x="198" y="67" width="21" height="34" rx="2.5" fill="none" stroke={focus === "nvme" ? "rgba(255,255,255,0.65)" : "rgba(123,220,197,0.52)"} strokeWidth="0.95" />
        {nvmePct != null && (
          <text x="208.5" y="87" textAnchor="middle" fill="#ffffff" fontSize="8.2" fontWeight="800" className="pt-svg-stroke">
            {nvmePct}%
          </text>
        )}
      </g>

      {/* Bottom-left pure SVG Bluetooth Rune Pill (fixed anchor beside TF) */}
      {model.hasBt && (
        <g className="pt-hit" data-part="bt" onClick={() => onSelect("bt")}>
          <rect x="75" y="114" width="96" height="15" rx="7.5" fill="rgba(18,24,33,0.92)" stroke={focus === "bt" ? "rgba(255,255,255,0.65)" : "rgba(120,185,255,0.42)"} strokeWidth="0.95" />
          <path
            d="M 85.5 119.2 L 90.2 123.7 L 87.9 125.8 L 87.9 117.2 L 90.2 119.3 L 85.5 123.8"
            fill="none"
            stroke="#78b9ff"
            strokeWidth="1.15"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <text x="97" y="124.2" fill="#e8f1fa" fontSize="7.6" fontWeight="800">{model.btCount}</text>
        </g>
      )}

      {/* Bottom-right TF Card Slot (STRICTLY hidden when absent!) */}
      {model.hasTf && (
        <g className="pt-hit" data-part="tf" onClick={() => onSelect("tf")}>
          <rect x="194" y="114" width="58" height="15" rx="3.5" fill="rgba(18,24,33,0.92)" stroke={focus === "tf" ? "rgba(255,255,255,0.65)" : "rgba(230,213,138,0.55)"} strokeWidth="0.95" />
          {tfPct != null && (
            <rect x="195" y="115" width={Math.round((tfPct / 100) * 56)} height="13" rx="2.5" fill="rgba(230,213,138,0.22)" />
          )}
          <text x="223" y="124.2" textAnchor="middle" fill="#f3e7ae" fontSize="7.4" fontWeight="800">
            {tfPct != null ? `TF ${tfPct}%` : "TF"}
          </text>
        </g>
      )}
    </svg>
  );
});

export function QamHardwareStage({
  app,
  model,
  topology,
  focus,
  focusLayer,
  active,
  onSelectPart,
}: {
  app: PowerApp;
  model: StageModel;
  topology: HardwareTopology | null;
  focus: PartId;
  focusLayer: FocusLayer;
  active: boolean;
  onSelectPart: (part: PartId) => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const reticleRef = useRef<HTMLDivElement>(null);
  const prevState = useRef<{ focus: PartId | null; dy: number }>({ focus: null, dy: model.deckOffsetY });
  const [scale, setScale] = useState(1);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const sync = () => {
      const w = el.clientWidth;
      if (w > 20) setScale(w / 292);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const ret = reticleRef.current;
    if (!ret) return;
    const b = model.bounds[focus];
    if (!b) {
      ret.style.opacity = "0";
      return;
    }
    const isFirst = prevState.current.focus === null;
    const layoutOnly = !isFirst && prevState.current.focus === focus && prevState.current.dy !== model.deckOffsetY;
    ret.classList.toggle("instant", isFirst);
    ret.classList.toggle("layout-sync", layoutOnly);
    ret.classList.toggle("dimmed", focusLayer === "DETAIL_FOCUS");
    const pad = 2.5;
    ret.style.opacity = "";
    ret.style.transform = `translate3d(${((b.x - pad) * scale).toFixed(1)}px, ${((b.y - pad) * scale).toFixed(1)}px, 0)`;
    ret.style.width = `${((b.w + pad * 2) * scale).toFixed(1)}px`;
    ret.style.height = `${((b.h + pad * 2) * scale).toFixed(1)}px`;
    if (isFirst) {
      void ret.offsetWidth;
      ret.classList.remove("instant");
    }
    prevState.current = { focus, dy: model.deckOffsetY };
  }, [focus, focusLayer, model.bounds, model.deckOffsetY, scale]);

  const spinDur = fanSpinDuration(model.fanRpm);
  const showTop = model.stageMode !== "handheld";
  const displays = topology?.usb_c.displays ?? [];
  const dock = topology?.usb_c.dock?.present ? topology.usb_c.dock : null;
  const peripherals = topology?.usb_c.peripherals ?? [];
  const extSsd = peripherals.find((p) => p.category === "storage") ?? null;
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
      style={{ height: `${Math.round(model.stageHeight * scale)}px` }}
    >
      {/* Top 0/1/2-Core External Hardware / Handheld BT Showcase (fixed 292x96 viewBox) */}
      <div
        className={`pt-top-ext-host${showTop ? "" : " hidden"}`}
        style={{ height: `${Math.round(96 * scale)}px` }}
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
                <g className="pt-hit" data-part="cable" onClick={() => onSelectPart("cable")}>
                  <path d="M 188 92 L 188 58" fill="none" stroke="transparent" strokeWidth="14" />
                  <path d="M 188 92 L 188 58" fill="none" stroke="#0c1016" strokeWidth="5.4" strokeLinecap="round" />
                  <path d="M 188 92 L 188 58" fill="none" stroke="#4f5b6e" strokeWidth="3" strokeLinecap="round" />
                  <path d="M 188 92 L 188 58" fill="none" stroke={cableStroke} strokeWidth="1.4" className={cableAnim} />
                  <rect x="183" y="85" width="10" height="9" rx="2.5" fill="#6b788c" stroke={focus === "cable" ? "#ffffff" : "rgba(255,255,255,0.45)"} strokeWidth="0.9" />
                </g>
                <DisplayGraphic displays={displays} onSelect={() => onSelectPart("display")} />
                <DockSlab x={163} y={13} dock={dock} displaysCount={displays.length} peripherals={peripherals} onSelect={() => onSelectPart("dock")} />
              </>
            )}

            {(model.layoutKind === "single_dock" ||
              model.layoutKind === "single_display" ||
              model.layoutKind === "single_storage" ||
              model.layoutKind === "single_charger") && (
              <>
                <g className="pt-hit" data-part="cable" onClick={() => onSelectPart("cable")}>
                  <path d="M 188 92 L 188 46 Q 188 34 175 34 L 122 34" fill="none" stroke="transparent" strokeWidth="14" />
                  <path d="M 188 92 L 188 46 Q 188 34 175 34 L 122 34" fill="none" stroke="#0c1016" strokeWidth="5.4" strokeLinecap="round" />
                  <path d="M 188 92 L 188 46 Q 188 34 175 34 L 122 34" fill="none" stroke="#4f5b6e" strokeWidth="3" strokeLinecap="round" />
                  <path d="M 188 92 L 188 46 Q 188 34 175 34 L 122 34" fill="none" stroke={cableStroke} strokeWidth="1.4" className={cableAnim} />
                  <rect x="183" y="85" width="10" height="9" rx="2.5" fill="#6b788c" stroke={focus === "cable" ? "#ffffff" : "rgba(255,255,255,0.45)"} strokeWidth="0.9" />
                  <rect x="196" y="23" width="74" height="22" rx="11" fill="rgba(20,27,36,0.92)" stroke={focus === "cable" ? "rgba(255,255,255,0.6)" : "rgba(123,220,197,0.42)"} strokeWidth="1" />
                  <text x="233" y="37" textAnchor="middle" fill={cableStroke} fontSize="8.2" fontWeight="800">{pillText}</text>
                </g>

                {model.layoutKind === "single_dock" && dock && (
                  <DockSlab x={9} y={13} dock={dock} displaysCount={0} peripherals={peripherals} onSelect={() => onSelectPart("dock")} />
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
              <g className="pt-hit" data-part="bt" onClick={() => onSelectPart("bt")}>
                <GamepadSilhouette x={24} y={16} stackCount={Math.max(1, model.btControllerCount)} />
                <g transform="translate(182, 20)">
                  <rect x="0" y="6" width="84" height="34" rx="6" fill="url(#pt-dock-metal)" stroke="rgba(120,185,255,0.45)" strokeWidth="1" />
                  <rect x="8" y="13" width="68" height="4" rx="1.5" fill="rgba(255,255,255,0.18)" />
                  <rect x="8" y="21" width="54" height="4" rx="1.5" fill="rgba(255,255,255,0.18)" />
                  <rect x="20" y="29" width="44" height="4" rx="1.5" fill="rgba(120,185,255,0.35)" />
                </g>
              </g>
            )}
          </svg>
        )}
      </div>

      {/* Persistent Rigid-Body Deck Unit (ZERO SVG Scaling, ZERO Fan Rotor Restart!) */}
      <div
        className="pt-deck-box"
        style={{
          height: `${Math.round(118 * scale)}px`,
          transform: `translateY(${Math.round(model.deckOffsetY * scale)}px)`,
        }}
      >
        <img className="pt-deck-layer pt-deck-hw" src={`${ART}/front-hardware.webp`} alt="Steam Deck OLED" />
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
        <DeckThermalOverlay model={model} focus={focus} onSelect={onSelectPart} />
        <PersistentHidSvg app={app} />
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
