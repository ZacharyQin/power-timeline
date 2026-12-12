import { HID_BTN } from "./qamHardwareState";
import type { GamepadDeviceInfo, GamepadPadReading } from "./types";

/**
 * Bespoke Valve Steam Controller vector stage.
 * Automatically adapts between:
 *  - Modern Steam Controller (2026 / Ibex): dual full-size TMR sticks, dual angled square pressure trackpads,
 *    D-pad + ABXY, Steam + QAM + View + Menu, 4 rear grip paddles (L4/L5/R4/R5), and Grip Sense zones.
 *  - Classic Steam Controller (2015, PID 1102/1142/1106): iconic dual large circular trackpads (left concave D-pad dish),
 *    lower-left analog stick, compact ABXY cluster, central glowing Steam button, and 2 rear grip paddles (L4/R4).
 */
export function SteamControllerStage({
  device,
  buttons,
  tested,
  lsX,
  lsY,
  rsX,
  rsY,
  l2,
  r2,
  leftPad,
  rightPad,
  testedCount,
  totalCount,
}: {
  device: GamepadDeviceInfo;
  buttons: number;
  tested: number;
  lsX: number;
  lsY: number;
  rsX: number;
  rsY: number;
  l2: number;
  r2: number;
  leftPad: GamepadPadReading;
  rightPad: GamepadPadReading;
  testedCount: number;
  totalCount: number;
}) {
  const isClassic = device.capabilities.right_stick === false;
  const btnCls = (bit: number) =>
    (buttons & bit) !== 0 ? "pt-v-btn active" : (tested & bit) !== 0 ? "pt-v-btn tested" : "pt-v-btn";
  const pct = totalCount > 0 ? Math.round((testedCount / totalCount) * 100) : 0;
  const shellPath =
    "M 118 32 C 138 26, 222 26, 242 32 C 274 40, 304 62, 318 106 C 329 144, 326 188, 302 200 C 282 208, 260 192, 242 158 C 228 148, 212 144, 180 144 C 148 144, 132 148, 118 158 C 100 192, 78 208, 58 200 C 34 188, 31 144, 42 106 C 56 62, 86 40, 118 32 Z";

  return (
    <svg viewBox="0 0 360 220" className="pt-gt-cad-svg ext sc" data-stage-kind="steam_controller" role="img" aria-label={device.name}>
      <defs>
        <linearGradient id="pt-sc-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2b3440" />
          <stop offset="46%" stopColor="#1b222c" />
          <stop offset="100%" stopColor="#0f141c" />
        </linearGradient>
        <linearGradient id="pt-sc-center" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#151b24" />
          <stop offset="100%" stopColor="#0b0f16" />
        </linearGradient>
        <radialGradient id="pt-sc-pad" cx="50%" cy="45%" r="58%">
          <stop offset="0%" stopColor="#1e2733" />
          <stop offset="100%" stopColor="#10151e" />
        </radialGradient>
        <radialGradient id="pt-sc-steam-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="rgba(120, 185, 255, 0.55)" />
          <stop offset="100%" stopColor="rgba(120, 185, 255, 0)" />
        </radialGradient>
      </defs>

      {/* Dual-stage / Analog Triggers L2 & R2 */}
      <g>
        <path
          d="M 78 38 C 86 20, 114 14, 132 22 L 128 36 C 110 32, 92 34, 80 42 Z"
          fill="#161d26"
          stroke={l2 > 0.04 ? "#62d9f5" : "rgba(255,255,255,0.22)"}
          strokeWidth={l2 > 0.04 ? "1.6" : "1"}
        />
        <rect x="86" y="23" width={Math.max(0, Math.round(38 * l2))} height="4.2" rx="2.1" fill="#62d9f5" opacity={l2 > 0.02 ? 0.92 : 0} />
        <text x="106" y="15" textAnchor="middle" fill="rgba(220,235,250,0.68)" fontSize="6.6" fontWeight="700">L2</text>

        <path
          d="M 282 38 C 274 20, 246 14, 228 22 L 232 36 C 250 32, 268 34, 280 42 Z"
          fill="#161d26"
          stroke={r2 > 0.04 ? "#62d9f5" : "rgba(255,255,255,0.22)"}
          strokeWidth={r2 > 0.04 ? "1.6" : "1"}
        />
        <rect x={274 - Math.max(0, Math.round(38 * r2))} y="23" width={Math.max(0, Math.round(38 * r2))} height="4.2" rx="2.1" fill="#62d9f5" opacity={r2 > 0.02 ? 0.92 : 0} />
        <text x="254" y="15" textAnchor="middle" fill="rgba(220,235,250,0.68)" fontSize="6.6" fontWeight="700">R2</text>
      </g>

      {/* Shoulder Bumpers L1 & R1 */}
      <g data-btn="L1" className={btnCls(HID_BTN.L1)}>
        <path d="M 74 49 C 88 36, 114 31, 134 33 L 130 43 C 112 42, 92 46, 80 56 Z" />
        <text x="104" y="42.5" textAnchor="middle" fontSize="6.2" fontWeight="700" fill="currentColor">L1</text>
      </g>
      <g data-btn="R1" className={btnCls(HID_BTN.R1)}>
        <path d="M 286 49 C 272 36, 246 31, 226 33 L 230 43 C 248 42, 268 46, 280 56 Z" />
        <text x="256" y="42.5" textAnchor="middle" fontSize="6.2" fontWeight="700" fill="currentColor">R1</text>
      </g>

      {/* Main Valve Matte-Charcoal Sculpted Shell */}
      <path d={shellPath} fill="url(#pt-sc-body)" stroke="rgba(186,214,242,0.34)" strokeWidth="1.35" />
      <path d="M 134 34 L 226 34 C 234 52, 232 104, 220 138 L 140 138 C 128 104, 126 52, 134 34 Z" fill="url(#pt-sc-center)" stroke="rgba(255,255,255,0.08)" strokeWidth="0.9" />

      {/* Subtle Grip Sense capacitive accents along outer handles (Modern 2026) */}
      {!isClassic && (
        <g opacity="0.55">
          <path d="M 46 118 C 39 144, 41 174, 54 191" fill="none" stroke="#62d9f5" strokeWidth="1.3" strokeDasharray="3 3" strokeLinecap="round" />
          <path d="M 314 118 C 321 144, 319 174, 306 191" fill="none" stroke="#62d9f5" strokeWidth="1.3" strokeDasharray="3 3" strokeLinecap="round" />
        </g>
      )}

      {/* Center Steam Home Glow Button + View / Menu (+ QAM on Modern) */}
      <circle cx="180" cy="64" r="18" fill="url(#pt-sc-steam-glow)" />
      <g data-btn="STEAM" className={btnCls(HID_BTN.STEAM)}>
        <circle cx="180" cy="64" r="11" />
        <circle cx="183.4" cy="61.5" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.15" />
        <circle cx="176.2" cy="67.1" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.15" />
        <line x1="178" y1="65.7" x2="181.4" y2="63.1" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      </g>
      <g data-btn="VIEW" className={btnCls(HID_BTN.VIEW)}>
        <polygon points="159,64 164.5,60.5 164.5,67.5" />
      </g>
      <g data-btn="MENU" className={btnCls(HID_BTN.MENU)}>
        <polygon points="201,64 195.5,60.5 195.5,67.5" />
      </g>
      {!isClassic && (
        <g data-btn="QAM" className={btnCls(HID_BTN.QAM)}>
          <rect x="170" y="81" width="20" height="9" rx="4.5" />
          <circle cx="176" cy="85.5" r="1.1" fill="currentColor" />
          <circle cx="180" cy="85.5" r="1.1" fill="currentColor" />
          <circle cx="184" cy="85.5" r="1.1" fill="currentColor" />
        </g>
      )}

      {isClassic ? (
        <>
          {/* Classic 2015: Iconic Dual Large Circular Trackpads */}
          <g>
            <circle
              cx="94"
              cy="84"
              r="26"
              fill="url(#pt-sc-pad)"
              stroke={leftPad.touched || leftPad.pressed ? "#7bdcc5" : "rgba(255,255,255,0.28)"}
              strokeWidth={leftPad.pressed ? "2" : "1.25"}
            />
            {/* Concave D-pad cross dish on left trackpad */}
            <g data-btn="DU" className={btnCls(HID_BTN.DU)}><rect x="90" y="64" width="8" height="12" rx="2.2" /></g>
            <g data-btn="DD" className={btnCls(HID_BTN.DD)}><rect x="90" y="92" width="8" height="12" rx="2.2" /></g>
            <g data-btn="DL" className={btnCls(HID_BTN.DL)}><rect x="74" y="80" width="12" height="8" rx="2.2" /></g>
            <g data-btn="DR" className={btnCls(HID_BTN.DR)}><rect x="102" y="80" width="12" height="8" rx="2.2" /></g>
            {leftPad.touched && (
              <circle cx={72 + leftPad.x * 44} cy={62 + leftPad.y * 44} r="4.2" fill="#7bdcc5" opacity="0.92" />
            )}

            <circle
              cx="266"
              cy="84"
              r="26"
              fill="url(#pt-sc-pad)"
              stroke={rightPad.touched || rightPad.pressed ? "#62d9f5" : "rgba(255,255,255,0.28)"}
              strokeWidth={rightPad.pressed ? "2" : "1.25"}
            />
            <circle cx="266" cy="84" r="14" fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="0.9" strokeDasharray="3 3" />
            {rightPad.touched && (
              <circle cx={244 + rightPad.x * 44} cy={62 + rightPad.y * 44} r="4.2" fill="#62d9f5" opacity="0.92" />
            )}
          </g>

          {/* Lower-left Analog Stick */}
          <g data-btn="L3" className={btnCls(HID_BTN.L3)}>
            <circle cx="136" cy="122" r="15.5" fill="#10151d" stroke="rgba(255,255,255,0.24)" strokeWidth="1.1" />
            <circle cx={136 + lsX * 8} cy={122 + lsY * 8} r="9.5" />
          </g>

          {/* Lower-right Compact ABXY */}
          <g transform="translate(224, 122)">
            <g data-btn="Y" className={btnCls(HID_BTN.Y)} transform="translate(0, -13)"><circle r="6.8" /><text y="2.4" textAnchor="middle" fontSize="6.4" fontWeight="800" fill="currentColor">Y</text></g>
            <g data-btn="B" className={btnCls(HID_BTN.B)} transform="translate(13, 0)"><circle r="6.8" /><text y="2.4" textAnchor="middle" fontSize="6.4" fontWeight="800" fill="currentColor">B</text></g>
            <g data-btn="A" className={btnCls(HID_BTN.A)} transform="translate(0, 13)"><circle r="6.8" /><text y="2.4" textAnchor="middle" fontSize="6.4" fontWeight="800" fill="currentColor">A</text></g>
            <g data-btn="X" className={btnCls(HID_BTN.X)} transform="translate(-13, 0)"><circle r="6.8" /><text y="2.4" textAnchor="middle" fontSize="6.4" fontWeight="800" fill="currentColor">X</text></g>
          </g>

          {/* Classic 2 Rear Grip Paddles: L4 / R4 */}
          <g data-btn="L4" className={btnCls(HID_BTN.L4)}>
            <rect x="64" y="156" width="26" height="12" rx="5" />
            <text x="77" y="164.5" textAnchor="middle" fontSize="6.2" fontWeight="800" fill="currentColor">L4</text>
          </g>
          <g data-btn="R4" className={btnCls(HID_BTN.R4)}>
            <rect x="270" y="156" width="26" height="12" rx="5" />
            <text x="283" y="164.5" textAnchor="middle" fontSize="6.2" fontWeight="800" fill="currentColor">R4</text>
          </g>
        </>
      ) : (
        <>
          {/* Modern 2026: Symmetric Upper TMR Thumbsticks (with capacitive touch ring) */}
          <g data-btn="L3" className={btnCls(HID_BTN.L3)}>
            <circle cx="110" cy="70" r="15.5" fill="#10151d" stroke={(buttons & HID_BTN.LS_CAP) !== 0 ? "#7bdcc5" : "rgba(255,255,255,0.24)"} strokeWidth={(buttons & HID_BTN.LS_CAP) !== 0 ? "1.8" : "1.1"} />
            <circle cx={110 + lsX * 8} cy={70 + lsY * 8} r="9.4" />
          </g>
          <g data-btn="R3" className={btnCls(HID_BTN.R3)}>
            <circle cx="250" cy="70" r="15.5" fill="#10151d" stroke={(buttons & HID_BTN.RS_CAP) !== 0 ? "#7bdcc5" : "rgba(255,255,255,0.24)"} strokeWidth={(buttons & HID_BTN.RS_CAP) !== 0 ? "1.8" : "1.1"} />
            <circle cx={250 + rsX * 8} cy={70 + rsY * 8} r="9.4" />
          </g>

          {/* Outer D-pad (left) & ABXY (right) */}
          <g transform="translate(72, 92)">
            <g data-btn="DU" className={btnCls(HID_BTN.DU)}><rect x="-4" y="-15" width="8" height="11" rx="2" /></g>
            <g data-btn="DD" className={btnCls(HID_BTN.DD)}><rect x="-4" y="4" width="8" height="11" rx="2" /></g>
            <g data-btn="DL" className={btnCls(HID_BTN.DL)}><rect x="-15" y="-4" width="11" height="8" rx="2" /></g>
            <g data-btn="DR" className={btnCls(HID_BTN.DR)}><rect x="4" y="-4" width="11" height="8" rx="2" /></g>
          </g>
          <g transform="translate(288, 92)">
            <g data-btn="Y" className={btnCls(HID_BTN.Y)} transform="translate(0, -13.5)"><circle r="6.8" /><text y="2.4" textAnchor="middle" fontSize="6.4" fontWeight="800" fill="currentColor">Y</text></g>
            <g data-btn="B" className={btnCls(HID_BTN.B)} transform="translate(13.5, 0)"><circle r="6.8" /><text y="2.4" textAnchor="middle" fontSize="6.4" fontWeight="800" fill="currentColor">B</text></g>
            <g data-btn="A" className={btnCls(HID_BTN.A)} transform="translate(0, 13.5)"><circle r="6.8" /><text y="2.4" textAnchor="middle" fontSize="6.4" fontWeight="800" fill="currentColor">A</text></g>
            <g data-btn="X" className={btnCls(HID_BTN.X)} transform="translate(-13.5, 0)"><circle r="6.8" /><text y="2.4" textAnchor="middle" fontSize="6.4" fontWeight="800" fill="currentColor">X</text></g>
          </g>

          {/* Iconic Lower Angled Square Pressure-Sensitive Dual Trackpads */}
          <g transform="translate(136, 114) rotate(12)">
            <rect
              x="-17"
              y="-17"
              width="34"
              height="34"
              rx="6"
              fill="url(#pt-sc-pad)"
              stroke={leftPad.touched || leftPad.pressed ? "#7bdcc5" : "rgba(186,214,242,0.34)"}
              strokeWidth={leftPad.pressed ? "2" : "1.2"}
            />
            {leftPad.touched && (
              <circle cx={-13 + leftPad.x * 26} cy={-13 + leftPad.y * 26} r={3.4 + leftPad.pressure * 2.4} fill="#7bdcc5" opacity="0.92" />
            )}
          </g>
          <g transform="translate(224, 114) rotate(-12)">
            <rect
              x="-17"
              y="-17"
              width="34"
              height="34"
              rx="6"
              fill="url(#pt-sc-pad)"
              stroke={rightPad.touched || rightPad.pressed ? "#62d9f5" : "rgba(186,214,242,0.34)"}
              strokeWidth={rightPad.pressed ? "2" : "1.2"}
            />
            {rightPad.touched && (
              <circle cx={-13 + rightPad.x * 26} cy={-13 + rightPad.y * 26} r={3.4 + rightPad.pressure * 2.4} fill="#62d9f5" opacity="0.92" />
            )}
          </g>

          {/* 4 Rear Grip Paddles: L4 / L5 & R4 / R5 */}
          <g data-btn="L4" className={btnCls(HID_BTN.L4)}>
            <rect x="64" y="148" width="24" height="11" rx="4.5" />
            <text x="76" y="156" textAnchor="middle" fontSize="6" fontWeight="800" fill="currentColor">L4</text>
          </g>
          <g data-btn="L5" className={btnCls(HID_BTN.L5)}>
            <rect x="58" y="164" width="24" height="11" rx="4.5" />
            <text x="70" y="172" textAnchor="middle" fontSize="6" fontWeight="800" fill="currentColor">L5</text>
          </g>
          <g data-btn="R4" className={btnCls(HID_BTN.R4)}>
            <rect x="272" y="148" width="24" height="11" rx="4.5" />
            <text x="284" y="156" textAnchor="middle" fontSize="6" fontWeight="800" fill="currentColor">R4</text>
          </g>
          <g data-btn="R5" className={btnCls(HID_BTN.R5)}>
            <rect x="278" y="164" width="24" height="11" rx="4.5" />
            <text x="290" y="172" textAnchor="middle" fontSize="6" fontWeight="800" fill="currentColor">R5</text>
          </g>
        </>
      )}

      {/* Center Verification Telemetry Pill */}
      <g transform="translate(180, 178)">
        <rect x="-38" y="-12" width="76" height="24" rx="12" fill="rgba(10,16,24,0.88)" stroke="rgba(123,220,197,0.34)" strokeWidth="1" />
        <text x="0" y="-1" textAnchor="middle" fill="#e8f3fc" fontSize="8.8" fontWeight="800">
          {testedCount}/{totalCount}
        </text>
        <text x="0" y="8" textAnchor="middle" fill="#7bdcc5" fontSize="6.4" fontWeight="700">
          {pct}%
        </text>
      </g>
    </svg>
  );
}
