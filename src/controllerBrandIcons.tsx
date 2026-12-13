import type { ReactNode } from "react";
import {
  controllerBrandLabel,
  detectControllerBrand,
  resolveControllerShowcaseBrand,
  type ControllerBrand,
  type ControllerBrandHint,
} from "./gamepadTesterState";

export {
  controllerBrandLabel,
  detectControllerBrand,
  resolveControllerShowcaseBrand,
  type ControllerBrand,
  type ControllerBrandHint,
};

function BatteryChip({ x, y, batPct }: { x: number; y: number; batPct: number | null }) {
  if (batPct == null) return null;
  const pct = Math.max(0, Math.min(100, batPct));
  const batColor = pct <= 35 ? "#f2b179" : "#7bdcc5";
  const fillW = Math.max(2, Math.round((13.5 * pct) / 100));
  return (
    <g>
      <rect x={x} y={y} width="16" height="7.4" rx="1.6" fill="rgba(10,14,20,0.78)" stroke={batColor} strokeOpacity="0.76" strokeWidth="0.85" />
      <rect x={x + 16.5} y={y + 2.2} width="1.5" height="3" rx="0.5" fill={batColor} fillOpacity="0.76" />
      <rect x={x + 1.3} y={y + 1.3} width={fillW} height="4.8" rx="0.9" fill={batColor} />
    </g>
  );
}

/**
 * Brand-differentiated 90x58 vector controller illustration for the QAM Bluetooth showcase stage.
 */
export function QamStageControllerSvg({
  brand,
  x,
  y,
  count,
  batPct,
  active,
}: {
  brand: ControllerBrand;
  x: number;
  y: number;
  count: number;
  batPct: number | null;
  active: boolean;
}) {
  const stroke = active ? "rgba(120,185,255,0.88)" : "rgba(255,255,255,0.28)";
  const padPath = `M ${x + 22} ${y + 7} C ${x + 28} ${y + 5}, ${x + 62} ${y + 5}, ${x + 68} ${y + 7} C ${x + 78} ${y + 10}, ${x + 84} ${y + 20}, ${x + 88} ${y + 39} C ${x + 90} ${y + 49}, ${x + 86} ${y + 58}, ${x + 78} ${y + 57} C ${x + 71} ${y + 56}, ${x + 67} ${y + 48}, ${x + 63} ${y + 41} L ${x + 27} ${y + 41} C ${x + 23} ${y + 48}, ${x + 19} ${y + 56}, ${x + 12} ${y + 57} C ${x + 4} ${y + 58}, ${x} ${y + 49}, ${x + 2} ${y + 39} C ${x + 6} ${y + 20}, ${x + 12} ${y + 10}, ${x + 22} ${y + 7} Z`;

  let body: ReactNode;
  if (brand === "dualsense") {
    const dsPath = `M ${x + 21} ${y + 7} C ${x + 30} ${y + 6}, ${x + 60} ${y + 6}, ${x + 69} ${y + 7} C ${x + 79} ${y + 11}, ${x + 86} ${y + 23}, ${x + 89} ${y + 43} C ${x + 90} ${y + 53}, ${x + 85} ${y + 58}, ${x + 79} ${y + 56} C ${x + 73} ${y + 53}, ${x + 68} ${y + 44}, ${x + 63} ${y + 39} L ${x + 27} ${y + 39} C ${x + 22} ${y + 44}, ${x + 17} ${y + 53}, ${x + 11} ${y + 56} C ${x + 5} ${y + 58}, ${x} ${y + 53}, ${x + 1} ${y + 43} C ${x + 4} ${y + 23}, ${x + 11} ${y + 11}, ${x + 21} ${y + 7} Z`;
    body = (
      <>
        {count >= 2 && <path d={dsPath} transform="translate(6, -5)" fill="#1d2430" stroke="rgba(120,185,255,0.34)" strokeWidth="0.95" />}
        {/* Two-tone white wing shell + matte black lower chin */}
        <path d={dsPath} fill="#e5edf7" stroke={active ? "#62d9f5" : "rgba(186,214,242,0.72)"} strokeWidth="1.15" />
        <path d={`M ${x + 25} ${y + 28} L ${x + 65} ${y + 28} L ${x + 63} ${y + 39} L ${x + 27} ${y + 39} Z`} fill="#171d27" />
        {/* Center touchpad with signature blue lightbar edges */}
        <path d={`M ${x + 32} ${y + 8.5} L ${x + 58} ${y + 8.5} L ${x + 55.5} ${y + 23.5} L ${x + 34.5} ${y + 23.5} Z`} fill="#f4f8fd" stroke="#38bdf8" strokeWidth="1.1" />
        {/* Symmetric black lower thumbsticks */}
        <circle cx={x + 33} cy={y + 32.5} r="5.1" fill="#131922" stroke="rgba(255,255,255,0.34)" strokeWidth="0.9" />
        <circle cx={x + 57} cy={y + 32.5} r="5.1" fill="#131922" stroke="rgba(255,255,255,0.34)" strokeWidth="0.9" />
        {/* Crisp D-pad & PlayStation symbol dots */}
        <rect x={x + 14.5} y={y + 19.5} width="8.5" height="2.6" rx="0.9" fill="#526275" />
        <rect x={x + 17.5} y={y + 16.5} width="2.6" height="8.5" rx="0.9" fill="#526275" />
        <circle cx={x + 71} cy={y + 16} r="1.8" fill="#526275" />
        <circle cx={x + 75.5} cy={y + 20.5} r="1.8" fill="#526275" />
        <circle cx={x + 71} cy={y + 25} r="1.8" fill="#526275" />
        <circle cx={x + 66.5} cy={y + 20.5} r="1.8" fill="#526275" />
        <BatteryChip x={x + 37} y={y + 12.2} batPct={batPct} />
      </>
    );
  } else if (brand === "dualshock") {
    body = (
      <>
        {count >= 2 && <path d={padPath} transform="translate(6, -5)" fill="#151b24" stroke="rgba(120,185,255,0.34)" strokeWidth="0.95" />}
        <path d={padPath} fill="#1b222d" stroke={stroke} strokeWidth="1.15" />
        <rect x={x + 33} y={y + 6.5} width="24" height="2.4" rx="1.2" fill="#38bdf8" />
        <rect x={x + 33} y={y + 10.5} width="24" height="12.5" rx="2.5" fill="#10151e" stroke="rgba(255,255,255,0.2)" strokeWidth="0.8" />
        <circle cx={x + 33} cy={y + 32} r="5.1" fill="#121822" stroke="rgba(255,255,255,0.34)" strokeWidth="0.9" />
        <circle cx={x + 57} cy={y + 32} r="5.1" fill="#121822" stroke="rgba(255,255,255,0.34)" strokeWidth="0.9" />
        <rect x={x + 14.5} y={y + 19.5} width="8.5" height="2.6" rx="0.9" fill="rgba(255,255,255,0.42)" />
        <rect x={x + 17.5} y={y + 16.5} width="2.6" height="8.5" rx="0.9" fill="rgba(255,255,255,0.42)" />
        <circle cx={x + 71} cy={y + 16} r="1.8" fill="#5ce1b8" />
        <circle cx={x + 75.5} cy={y + 20.5} r="1.8" fill="#f87171" />
        <circle cx={x + 71} cy={y + 25} r="1.8" fill="#60a5fa" />
        <circle cx={x + 66.5} cy={y + 20.5} r="1.8" fill="#f472b6" />
        <BatteryChip x={x + 37} y={y + 13} batPct={batPct} />
      </>
    );
  } else if (brand === "xbox") {
    body = (
      <>
        {count >= 2 && <path d={padPath} transform="translate(6, -5)" fill="#12171e" stroke="rgba(120,185,255,0.34)" strokeWidth="0.95" />}
        <path d={padPath} fill="#181e26" stroke={stroke} strokeWidth="1.15" />
        {/* Signature white Nexus orb with dark X */}
        <circle cx={x + 45} cy={y + 12.2} r="4.1" fill="#f4f8fd" />
        <path d={`M ${x + 43.2} ${y + 10.4} L ${x + 46.8} ${y + 14} M ${x + 46.8} ${y + 10.4} L ${x + 43.2} ${y + 14}`} stroke="#11161d" strokeWidth="1.2" strokeLinecap="round" />
        {/* Asymmetric Xbox sticks + circular hybrid D-pad */}
        <circle cx={x + 21.5} cy={y + 20.5} r="5.5" fill="#10151c" stroke="rgba(255,255,255,0.32)" strokeWidth="0.9" />
        <circle cx={x + 31.5} cy={y + 32.5} r="4.8" fill="#131922" stroke="rgba(255,255,255,0.22)" strokeWidth="0.8" />
        <rect x={x + 28} y={y + 31.4} width="7" height="2.2" rx="0.8" fill="rgba(255,255,255,0.38)" />
        <rect x={x + 30.4} y={y + 29} width="2.2" height="7" rx="0.8" fill="rgba(255,255,255,0.38)" />
        <circle cx={x + 58.5} cy={y + 32} r="5.2" fill="#10151c" stroke="rgba(255,255,255,0.32)" strokeWidth="0.9" />
        <circle cx={x + 69} cy={y + 15.5} r="2" fill="#facc15" />
        <circle cx={x + 74} cy={y + 20.5} r="2" fill="#ef4444" />
        <circle cx={x + 69} cy={y + 25.5} r="2" fill="#22c55e" />
        <circle cx={x + 64} cy={y + 20.5} r="2" fill="#3b82f6" />
        <BatteryChip x={x + 37} y={y + 21.5} batPct={batPct} />
      </>
    );
  } else if (brand === "switch") {
    body = (
      <>
        {count >= 2 && <path d={padPath} transform="translate(6, -5)" fill="#151b24" stroke="rgba(120,185,255,0.34)" strokeWidth="0.95" />}
        <path d={padPath} fill="#212833" stroke={stroke} strokeWidth="1.15" />
        {/* Player LED dots along bottom center & blue HOME ring */}
        <circle cx={x + 52} cy={y + 17.5} r="2.2" fill="#11161e" stroke="#62d9f5" strokeWidth="0.9" />
        <circle cx={x + 21.5} cy={y + 20.5} r="5.5" fill="#121720" stroke="rgba(255,255,255,0.34)" strokeWidth="0.9" />
        <rect x={x + 27} y={y + 31} width="8.5" height="2.6" rx="0.9" fill="rgba(255,255,255,0.38)" />
        <rect x={x + 30} y={y + 28} width="2.6" height="8.5" rx="0.9" fill="rgba(255,255,255,0.38)" />
        <circle cx={x + 58.5} cy={y + 32} r="5.2" fill="#121720" stroke="rgba(255,255,255,0.34)" strokeWidth="0.9" />
        <circle cx={x + 69} cy={y + 15.5} r="1.9" fill="#dce7f4" />
        <circle cx={x + 74} cy={y + 20.5} r="1.9" fill="#dce7f4" />
        <circle cx={x + 69} cy={y + 25.5} r="1.9" fill="#dce7f4" />
        <circle cx={x + 64} cy={y + 20.5} r="1.9" fill="#dce7f4" />
        <circle cx={x + 40} cy={y + 36.5} r="1.2" fill="#4ade80" />
        <circle cx={x + 43.3} cy={y + 36.5} r="1.2" fill="rgba(255,255,255,0.22)" />
        <circle cx={x + 46.6} cy={y + 36.5} r="1.2" fill="rgba(255,255,255,0.22)" />
        <circle cx={x + 50} cy={y + 36.5} r="1.2" fill="rgba(255,255,255,0.22)" />
        <BatteryChip x={x + 37} y={y + 22.5} batPct={batPct} />
      </>
    );
  } else if (brand === "joycon_pair") {
    body = (
      <>
        {/* Neon Blue Left Joy-Con */}
        <path
          d={`M ${x + 28} ${y + 6} L ${x + 39} ${y + 6} L ${x + 39} ${y + 56} L ${x + 28} ${y + 56} C ${x + 17} ${y + 56}, ${x + 13} ${y + 49}, ${x + 13} ${y + 40} L ${x + 13} ${y + 22} C ${x + 13} ${y + 13}, ${x + 17} ${y + 6}, ${x + 28} ${y + 6} Z`}
          fill="#0ea5e9"
          stroke={active ? "#bae6fd" : "rgba(255,255,255,0.34)"}
          strokeWidth="1.1"
        />
        <rect x={x + 39} y={y + 9} width="2.2" height="44" rx="1" fill="#0f1722" />
        <circle cx={x + 26} cy={y + 21} r="4.8" fill="#131922" stroke="rgba(255,255,255,0.34)" strokeWidth="0.85" />
        <circle cx={x + 26} cy={y + 33} r="1.6" fill="#131922" />
        <circle cx={x + 26} cy={y + 41} r="1.6" fill="#131922" />
        <circle cx={x + 22} cy={y + 37} r="1.6" fill="#131922" />
        <circle cx={x + 30} cy={y + 37} r="1.6" fill="#131922" />

        {/* Neon Red Right Joy-Con */}
        <path
          d={`M ${x + 62} ${y + 6} L ${x + 51} ${y + 6} L ${x + 51} ${y + 56} L ${x + 62} ${y + 56} C ${x + 73} ${y + 56}, ${x + 77} ${y + 49}, ${x + 77} ${y + 40} L ${x + 77} ${y + 22} C ${x + 77} ${y + 13}, ${x + 73} ${y + 6}, ${x + 62} ${y + 6} Z`}
          fill="#f43f5e"
          stroke={active ? "#fecdd3" : "rgba(255,255,255,0.34)"}
          strokeWidth="1.1"
        />
        <rect x={x + 48.8} y={y + 9} width="2.2" height="44" rx="1" fill="#0f1722" />
        <circle cx={x + 64} cy={y + 16} r="1.6" fill="#131922" />
        <circle cx={x + 64} cy={y + 24} r="1.6" fill="#131922" />
        <circle cx={x + 60} cy={y + 20} r="1.6" fill="#131922" />
        <circle cx={x + 68} cy={y + 20} r="1.6" fill="#131922" />
        <circle cx={x + 64} cy={y + 35} r="4.8" fill="#131922" stroke="rgba(255,255,255,0.34)" strokeWidth="0.85" />
        <BatteryChip x={x + 37} y={y + 47} batPct={batPct} />
      </>
    );
  } else if (brand === "joycon_l" || brand === "joycon_r") {
    const isL = brand === "joycon_l";
    const fill = isL ? "#0ea5e9" : "#f43f5e";
    const edge = active ? (isL ? "#bae6fd" : "#fecdd3") : "rgba(255,255,255,0.36)";
    body = (
      <>
        <path
          d={
            isL
              ? `M ${x + 42} ${y + 5} L ${x + 56} ${y + 5} L ${x + 56} ${y + 57} L ${x + 42} ${y + 57} C ${x + 30} ${y + 57}, ${x + 26} ${y + 50}, ${x + 26} ${y + 40} L ${x + 26} ${y + 22} C ${x + 26} ${y + 12}, ${x + 30} ${y + 5}, ${x + 42} ${y + 5} Z`
              : `M ${x + 48} ${y + 5} L ${x + 34} ${y + 5} L ${x + 34} ${y + 57} L ${x + 48} ${y + 57} C ${x + 60} ${y + 57}, ${x + 64} ${y + 50}, ${x + 64} ${y + 40} L ${x + 64} ${y + 22} C ${x + 64} ${y + 12}, ${x + 60} ${y + 5}, ${x + 48} ${y + 5} Z`
          }
          fill={fill}
          stroke={edge}
          strokeWidth="1.15"
        />
        <rect x={isL ? x + 56 : x + 31.6} y={y + 8} width="2.4" height="46" rx="1" fill="#0f1722" />
        <circle cx={x + 45} cy={isL ? y + 20 : y + 36} r="5.2" fill="#131922" stroke="rgba(255,255,255,0.34)" strokeWidth="0.9" />
        <circle cx={x + 45} cy={isL ? y + 34 : y + 16} r="1.7" fill="#131922" />
        <circle cx={x + 45} cy={isL ? y + 42 : y + 24} r="1.7" fill="#131922" />
        <circle cx={x + 41} cy={isL ? y + 38 : y + 20} r="1.7" fill="#131922" />
        <circle cx={x + 49} cy={isL ? y + 38 : y + 20} r="1.7" fill="#131922" />
        <BatteryChip x={x + 37} y={y + 47} batPct={batPct} />
      </>
    );
  } else if (brand === "steam_controller") {
    body = (
      <>
        {count >= 2 && <path d={padPath} transform="translate(6, -5)" fill="#151b24" stroke="rgba(120,185,255,0.34)" strokeWidth="0.95" />}
        <path d={padPath} fill="#1f2732" stroke={active ? "#62d9f5" : "rgba(186,214,242,0.44)"} strokeWidth="1.15" />
        {/* Central glowing Steam logo button */}
        <circle cx={x + 45} cy={y + 14} r="4.2" fill="#101824" stroke="#62d9f5" strokeWidth="1" />
        <circle cx={x + 46.2} cy={y + 13.1} r="1.1" fill="#dceeff" />
        <circle cx={x + 43.7} cy={y + 15.1} r="0.9" fill="#dceeff" />
        {/* Upper symmetric TMR sticks + lower angled square dual trackpads */}
        <circle cx={x + 25} cy={y + 18} r="4.8" fill="#111720" stroke="rgba(255,255,255,0.34)" strokeWidth="0.85" />
        <circle cx={x + 65} cy={y + 18} r="4.8" fill="#111720" stroke="rgba(255,255,255,0.34)" strokeWidth="0.85" />
        <rect x={x + 26} y={y + 27} width="11" height="11" rx="2.2" transform={`rotate(12 ${x + 31.5} ${y + 32.5})`} fill="#101620" stroke="rgba(123,220,197,0.62)" strokeWidth="0.9" />
        <rect x={x + 53} y={y + 27} width="11" height="11" rx="2.2" transform={`rotate(-12 ${x + 58.5} ${y + 32.5})`} fill="#101620" stroke="rgba(98,217,245,0.62)" strokeWidth="0.9" />
        <BatteryChip x={x + 37} y={y + 20.5} batPct={batPct} />
      </>
    );
  } else {
    body = (
      <>
        {count >= 2 && <path d={padPath} transform="translate(6, -5)" fill="#151b24" stroke="rgba(120,185,255,0.34)" strokeWidth="0.95" />}
        <path d={`M ${x + 16} ${y + 8} Q ${x + 23} ${y + 4} ${x + 31} ${y + 6}`} fill="none" stroke="rgba(255,255,255,0.34)" strokeWidth="1.6" strokeLinecap="round" />
        <path d={`M ${x + 59} ${y + 6} Q ${x + 67} ${y + 4} ${x + 74} ${y + 8}`} fill="none" stroke="rgba(255,255,255,0.34)" strokeWidth="1.6" strokeLinecap="round" />
        <path d={padPath} fill="url(#pt-dock-metal)" stroke={stroke} strokeWidth="1.15" />
        <circle cx={x + 21.5} cy={y + 20.5} r="5.6" fill="#161d27" stroke="rgba(255,255,255,0.32)" strokeWidth="0.9" />
        <circle cx={x + 21.5} cy={y + 20.5} r="2.8" fill="rgba(255,255,255,0.12)" />
        <rect x={x + 26.5} y={y + 30.8} width="9" height="3" rx="1" fill="rgba(255,255,255,0.36)" />
        <rect x={x + 29.5} y={y + 27.8} width="3" height="9" rx="1" fill="rgba(255,255,255,0.36)" />
        <circle cx={x + 58.5} cy={y + 32} r="5.2" fill="#161d27" stroke="rgba(255,255,255,0.32)" strokeWidth="0.9" />
        <circle cx={x + 58.5} cy={y + 32} r="2.5" fill="rgba(255,255,255,0.12)" />
        <circle cx={x + 69} cy={y + 15.5} r="2" fill="#e6d58a" opacity="0.9" />
        <circle cx={x + 74} cy={y + 20.5} r="2" fill="#f2b179" opacity="0.9" />
        <circle cx={x + 69} cy={y + 25.5} r="2" fill="#7bdcc5" opacity="0.9" />
        <circle cx={x + 64} cy={y + 20.5} r="2" fill="#78b9ff" opacity="0.9" />
        <BatteryChip x={x + 37} y={y + 16.5} batPct={batPct} />
      </>
    );
  }

  return (
    <g data-controller-brand={brand}>
      {body}
      {count >= 2 && (
        <>
          <rect x={x + 72} y={y - 2} width="22" height="12.5" rx="6.2" fill="#14232a" stroke="#7bdcc5" strokeWidth="1" />
          <text x={x + 83} y={y + 6.8} textAnchor="middle" fill="#7bdcc5" fontSize="7.5" fontWeight="800">×{count}</text>
        </>
      )}
    </g>
  );
}

/**
 * Compact crisp brand vector icon for QAM Bluetooth/USB device rows & bottom rail pill.
 */
export function ControllerBrandGlyph({
  brand,
  size = 18,
  x,
  y,
}: {
  brand: ControllerBrand;
  size?: number;
  x?: number;
  y?: number;
}) {
  return (
    <svg
      x={x}
      y={y}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      data-controller-brand={brand}
      style={{ display: "block", flexShrink: 0 }}
      aria-hidden="true"
    >
      {brand === "dualsense" && (
        <>
          <path d="M 6 6.5 C 8.5 6, 15.5 6, 18 6.5 C 20.5 7.5, 22 11.5, 22.4 16.2 C 22.6 18.6, 21 19.6, 19.5 18.5 L 16.8 15 L 7.2 15 L 4.5 18.5 C 3 19.6, 1.4 18.6, 1.6 16.2 C 2 11.5, 3.5 7.5, 6 6.5 Z" fill="#e5edf7" stroke="#38bdf8" strokeWidth="1" />
          <rect x="8.5" y="7.2" width="7" height="4.2" rx="1" fill="#ffffff" stroke="#38bdf8" strokeWidth="0.9" />
          <circle cx="9.2" cy="13.4" r="1.4" fill="#171d27" />
          <circle cx="14.8" cy="13.4" r="1.4" fill="#171d27" />
        </>
      )}
      {brand === "dualshock" && (
        <>
          <path d="M 6 6.5 C 8.5 6, 15.5 6, 18 6.5 C 20.5 7.5, 22 11.5, 22.4 16.2 C 22.6 18.6, 21 19.6, 19.5 18.5 L 16.8 15 L 7.2 15 L 4.5 18.5 C 3 19.6, 1.4 18.6, 1.6 16.2 C 2 11.5, 3.5 7.5, 6 6.5 Z" fill="#232c3a" stroke="rgba(186,214,242,0.55)" strokeWidth="1" />
          <rect x="8.5" y="6.8" width="7" height="1.5" rx="0.7" fill="#38bdf8" />
          <circle cx="9.2" cy="13.4" r="1.4" fill="#9fb5cb" />
          <circle cx="14.8" cy="13.4" r="1.4" fill="#9fb5cb" />
        </>
      )}
      {brand === "xbox" && (
        <>
          <path d="M 6 6.5 C 8.5 5.8, 15.5 5.8, 18 6.5 C 20.4 7.6, 21.8 11.4, 22.2 16 C 22.4 18.4, 20.8 19.4, 19.2 18.2 L 16.6 15 L 7.4 15 L 4.8 18.2 C 3.2 19.4, 1.6 18.4, 1.8 16 C 2.2 11.4, 3.6 7.6, 6 6.5 Z" fill="#1d242e" stroke="rgba(186,214,242,0.48)" strokeWidth="1" />
          <circle cx="12" cy="9.4" r="2.2" fill="#f4f8fd" />
          <path d="M 11 8.4 L 13 10.4 M 13 8.4 L 11 10.4" stroke="#11161d" strokeWidth="0.95" strokeLinecap="round" />
          <circle cx="7" cy="11" r="1.3" fill="#7bdcc5" />
          <circle cx="15.2" cy="13.2" r="1.3" fill="#78b9ff" />
        </>
      )}
      {brand === "switch" && (
        <>
          <path d="M 6 6.5 C 8.5 5.8, 15.5 5.8, 18 6.5 C 20.4 7.6, 21.8 11.4, 22.2 16 C 22.4 18.4, 20.8 19.4, 19.2 18.2 L 16.6 15 L 7.4 15 L 4.8 18.2 C 3.2 19.4, 1.6 18.4, 1.8 16 C 2.2 11.4, 3.6 7.6, 6 6.5 Z" fill="#293240" stroke="rgba(186,214,242,0.52)" strokeWidth="1" />
          <circle cx="7" cy="10.8" r="1.5" fill="#9fb5cb" />
          <circle cx="15.2" cy="13.2" r="1.5" fill="#9fb5cb" />
          <circle cx="10.5" cy="14" r="0.8" fill="#4ade80" />
          <circle cx="13.5" cy="9.5" r="1.1" fill="#62d9f5" />
        </>
      )}
      {brand === "joycon_pair" && (
        <>
          <path d="M 7.5 4.5 L 10.8 4.5 L 10.8 19.5 L 7.5 19.5 C 4.8 19.5, 3.5 17.8, 3.5 15 L 3.5 9 C 3.5 6.2, 4.8 4.5, 7.5 4.5 Z" fill="#0ea5e9" stroke="rgba(255,255,255,0.4)" strokeWidth="0.8" />
          <circle cx="7.2" cy="9.2" r="1.4" fill="#0f1722" />
          <path d="M 16.5 4.5 L 13.2 4.5 L 13.2 19.5 L 16.5 19.5 C 19.2 19.5, 20.5 17.8, 20.5 15 L 20.5 9 C 20.5 6.2, 19.2 4.5, 16.5 4.5 Z" fill="#f43f5e" stroke="rgba(255,255,255,0.4)" strokeWidth="0.8" />
          <circle cx="16.8" cy="14.2" r="1.4" fill="#0f1722" />
        </>
      )}
      {(brand === "joycon_l" || brand === "joycon_r") && (
        <>
          <path
            d={
              brand === "joycon_l"
                ? "M 10.5 4 L 15 4 L 15 20 L 10.5 20 C 7.5 20, 6 18, 6 15 L 6 9 C 6 6, 7.5 4, 10.5 4 Z"
                : "M 13.5 4 L 9 4 L 9 20 L 13.5 20 C 16.5 20, 18 18, 18 15 L 18 9 C 18 6, 16.5 4, 13.5 4 Z"
            }
            fill={brand === "joycon_l" ? "#0ea5e9" : "#f43f5e"}
            stroke="rgba(255,255,255,0.42)"
            strokeWidth="0.9"
          />
          <circle cx="12" cy={brand === "joycon_l" ? 9.5 : 14.5} r="1.8" fill="#0f1722" />
        </>
      )}
      {brand === "steam_controller" && (
        <>
          <path d="M 6 6.5 C 8.5 5.8, 15.5 5.8, 18 6.5 C 20.4 7.6, 21.8 11.4, 22.2 16 C 22.4 18.4, 20.8 19.4, 19.2 18.2 L 16.6 15 L 7.4 15 L 4.8 18.2 C 3.2 19.4, 1.6 18.4, 1.8 16 C 2.2 11.4, 3.6 7.6, 6 6.5 Z" fill="#1e2733" stroke="#62d9f5" strokeWidth="1" />
          <circle cx="12" cy="9.2" r="1.6" fill="#62d9f5" />
          <rect x="6.8" y="10.8" width="3.8" height="3.8" rx="0.9" fill="#0f151e" stroke="#7bdcc5" strokeWidth="0.8" />
          <rect x="13.4" y="10.8" width="3.8" height="3.8" rx="0.9" fill="#0f151e" stroke="#62d9f5" strokeWidth="0.8" />
        </>
      )}
      {brand === "generic" && (
        <>
          <path d="M 6 6.5 C 8.5 5.8, 15.5 5.8, 18 6.5 C 20.4 7.6, 21.8 11.4, 22.2 16 C 22.4 18.4, 20.8 19.4, 19.2 18.2 L 16.6 15 L 7.4 15 L 4.8 18.2 C 3.2 19.4, 1.6 18.4, 1.8 16 C 2.2 11.4, 3.6 7.6, 6 6.5 Z" fill="#232c39" stroke="rgba(186,214,242,0.55)" strokeWidth="1" />
          <rect x="5.8" y="10.8" width="4" height="1.4" rx="0.5" fill="#cbd5e1" />
          <rect x="7.1" y="9.5" width="1.4" height="4" rx="0.5" fill="#cbd5e1" />
          <circle cx="16" cy="10.2" r="1" fill="#7bdcc5" />
          <circle cx="17.8" cy="12" r="1" fill="#78b9ff" />
        </>
      )}
    </svg>
  );
}
