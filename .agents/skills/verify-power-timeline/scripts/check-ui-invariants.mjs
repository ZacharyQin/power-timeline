#!/usr/bin/env node
/**
 * Repo-wide UI/focus/layout class-invariant guard for Power Timeline.
 * Exits 0 if every invariant holds across src/*.tsx; exits 1 with exact file:line violations otherwise.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const srcDir = path.join(repoRoot, "src");
const files = fs.readdirSync(srcDir).filter((f) => f.endsWith(".tsx")).sort();
const allCss = files.map((f) => fs.readFileSync(path.join(srcDir, f), "utf8")).join("\n");

const violations = [];

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

// Parse balanced JSX opening tags <Focusable ...> cleanly even when attributes contain TS generics like Record<string, unknown>.
function findOpeningTags(text, tagName) {
  const results = [];
  const needle = `<${tagName}`;
  let pos = 0;
  while (true) {
    const start = text.indexOf(needle, pos);
    if (start < 0) break;
    const nextCh = text[start + needle.length];
    if (nextCh && !/[\s/>]/.test(nextCh)) {
      pos = start + needle.length;
      continue;
    }
    let i = start + needle.length;
    let braceDepth = 0;
    let quote = null;
    while (i < text.length) {
      const ch = text[i];
      if (quote) {
        if (ch === "\\") { i += 2; continue; }
        if (ch === quote) quote = null;
      } else {
        if (ch === '"' || ch === "'" || ch === "`") quote = ch;
        else if (ch === "{") braceDepth += 1;
        else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
        else if (ch === ">" && braceDepth === 0) break;
      }
      i += 1;
    }
    const raw = text.slice(start, i + 1);
    const selfClosing = raw.endsWith("/>");
    const attrs = text.slice(start + needle.length, selfClosing ? i - 1 : i);
    results.push({ start, end: i + 1, attrs, selfClosing, line: lineOf(text, start) });
    pos = i + 1;
  }
  return results;
}

function findMatchingClose(text, tagName, openEnd) {
  const openRe = new RegExp(`<${tagName}(?=[\\s/>])|</${tagName}>`, "g");
  openRe.lastIndex = openEnd;
  let depth = 1;
  while (true) {
    const m = openRe.exec(text);
    if (!m) return text.length;
    if (m[0].startsWith("</")) {
      depth -= 1;
      if (depth === 0) return m.index;
    } else {
      // Check if self-closing
      const rest = findOpeningTags(text.slice(m.index), tagName)[0];
      if (!rest || !rest.selfClosing) depth += 1;
    }
  }
}

for (const file of files) {
  const full = path.join(srcDir, file);
  const text = fs.readFileSync(full, "utf8");

  // Invariant 1: Every leaf <Focusable> (no flow-children, not wrapping DialogButton/ButtonItem/nested Focusable)
  // MUST declare noFocusRing so Steam's sharp white rectangular FocusRing never paints over rounded glass controls.
  for (const tag of findOpeningTags(text, "Focusable")) {
    if (tag.attrs.includes("flow-children")) continue;
    const body = tag.selfClosing ? "" : text.slice(tag.end, findMatchingClose(text, "Focusable", tag.end));
    if (/<DialogButton\b|<DialogButtonSecondary\b|<ButtonItem\b|<Toggle\b|<Focusable\b/.test(body)) continue;
    if (!tag.attrs.includes("noFocusRing")) {
      const cls = tag.attrs.match(/className=(?:"([^"]+)"|\{`([^`]+)`\})/);
      const clsName = cls ? (cls[1] || cls[2]) : "(no className)";
      violations.push(
        `[noFocusRing] ${file}:${tag.line}: leaf <Focusable class="${clsName}"> is missing noFocusRing (Steam default rectangular white FocusRing will leak).`
      );
    }
  }

  // Invariant 2: Multi-column interactive grids must not be plain <div> containers or 1D flow-children="row" over >1 row.
  // Check known 2D grids: .pt-locale-flags, .pt-lic-grid, .pt-settings-v3, .pt-games-workbench, .pt-hw-top, .pt-power-bottom.
  for (const cls of ["pt-locale-flags", "pt-lic-grid", "pt-settings-v3", "pt-games-workbench", "pt-hw-top", "pt-power-bottom"]) {
    const divRe = new RegExp(`<div\b[^>]*className="[^"]*\b${cls}\b[^"]*"`, "g");
    for (const m of text.matchAll(divRe)) {
      violations.push(
        `[2d-focus-grid] ${file}:${lineOf(text, m.index)}: interactive 2D container .${cls} uses plain <div> instead of <Focusable flow-children=...>.`
      );
    }
  }
  for (const tag of findOpeningTags(text, "Focusable")) {
    if (/className="(?:[^"]*\s)?pt-locale-flags(?:\s[^"]*)?"/.test(tag.attrs) && /flow-children="row"/.test(tag.attrs)) {
      violations.push(
        `[2d-focus-grid] ${file}:${tag.line}: .pt-locale-flags is a 3x2 grid and must use flow-children="column" + per-row flow-children="row", not 1D flow-children="row".`
      );
    }
  }

  // Invariant 3: No height: 100% + padding without box-sizing: border-box in the same CSS rule block (prevents overflow:hidden clipping & shifted overlays).
  const styleBlocks = [...text.matchAll(/<style>\{`([\s\S]*?)`\}<\/style>/g)];
  for (const sb of styleBlocks) {
    const css = sb[1];
    const baseOffset = sb.index;
    const ruleRe = /([^{}@]+)\{([^{}]+)\}/g;
    for (const rm of css.matchAll(ruleRe)) {
      const selector = rm[1].trim();
      const body = rm[2];
      const hasHeight100 = /(?:^|[;\s])height\s*:\s*100%/.test(body);
      const hasPadding = /(?:^|[;\s])padding(?:-(?:top|bottom|block))?\s*:\s*(?!0(?:px)?\s*(?:;|!|$))/.test(body);
      const hasBorderBox = /box-sizing\s*:\s*border-box/.test(body);
      const inheritedBorderBox = selector.includes(".pt-dossier") && allCss.includes(".pt-v3-card") && /\.pt-v3-card\s*\{[^}]*box-sizing\s*:\s*border-box/.test(allCss);
      if (hasHeight100 && hasPadding && !hasBorderBox && !inheritedBorderBox) {
        violations.push(
          `[box-sizing] ${file}:${lineOf(text, baseOffset + rm.index)}: "${selector}" combines height: 100% and padding without box-sizing: border-box.`
        );
      }
    }
  }
}

// Invariant 4: Every fullpage segmented/tab/pill bar button class MUST have an explicit .gpfocus box-shadow outer focus indicator.
const requiredFocusIndicators = [
  { name: ".pt-v3-seg button", pattern: /\.pt-v3-seg\s+button[^{]*\.gpfocus[^{]*\{[^}]*box-shadow\s*:/ },
  { name: ".pt-range-tab button", pattern: /\.pt-range-tab[^{]*\.gpfocus[^{]*\{[^}]*box-shadow\s*:/ },
  { name: ".pt-health-ranges button", pattern: /\.pt-health-ranges[^{]*\.gpfocus[^{]*\{[^}]*box-shadow\s*:/ },
  { name: ".pt-hw-probe-btn button", pattern: /\.pt-hw-probe-btn[^{]*\.gpfocus[^{]*\{[^}]*box-shadow\s*:/ },
  { name: ".pt-hw-fan-box button.pt-seg", pattern: /\.pt-hw-fan-box\s+button\.pt-seg[^{]*\.gpfocus[^{]*\{[^}]*box-shadow\s*:/ },
  { name: ".pt-tier-pill button", pattern: /\.pt-tier-pill[^{]*\.gpfocus[^{]*\{[^}]*box-shadow\s*:/ },
  { name: ".pt-sess-pill button", pattern: /\.pt-sess-pill[^{]*\.gpfocus[^{]*\{[^}]*box-shadow\s*:/ },
  { name: ".pt-locale-flag", pattern: /\.pt-locale-flag[^{]*\.gpfocus[^{]*\{[^}]*box-shadow\s*:/ },
  { name: ".pt-chip-switch", pattern: /\.pt-chip-switch[^{]*\.gpfocus[^{]*\{[^}]*box-shadow\s*:/ },
  { name: ".pt-v3-switch-btn", pattern: /\.pt-v3-switch-btn[^{]*\.gpfocus[^{]*\{[^}]*box-shadow\s*:/ },
];
for (const req of requiredFocusIndicators) {
  if (!req.pattern.test(allCss)) {
    violations.push(`[tab-focus-indicator] ${req.name} is missing a .gpfocus box-shadow outer focus indicator.`);
  }
}

// Invariant 5: Custom pill/probe/fan DialogButton .gpfocus rules must override background with !important
// so Steam's default DialogButton.gpfocus white background cannot create white-on-white blobs.
const requiredDarkFocusBg = [
  { name: "button.pt-hw-probe-btn.DialogButton:gpfocus", pattern: /button\.pt-hw-probe-btn\.DialogButton[^{]*\.gpfocus[^{]*\{[^}]*background\s*:[^;]*!important/ },
  { name: ".pt-hw-fan-box button.pt-seg.DialogButton:gpfocus", pattern: /\.pt-hw-fan-box\s+button\.pt-seg\.DialogButton[^{]*\.gpfocus[^{]*\{[^}]*background\s*:[^;]*!important/ },
  { name: "button.pt-tier-pill.DialogButton:gpfocus", pattern: /button\.pt-tier-pill\.DialogButton[^{]*\.gpfocus[^{]*\{[^}]*background\s*:[^;]*!important/ },
  { name: "button.pt-sess-pill.DialogButton:gpfocus", pattern: /button\.pt-sess-pill\.DialogButton[^{]*\.gpfocus[^{]*\{[^}]*background\s*:[^;]*!important/ },
];
for (const req of requiredDarkFocusBg) {
  if (!req.pattern.test(allCss)) {
    violations.push(`[dialogbutton-gpfocus-bg] ${req.name} is missing background: ... !important (Steam white DialogButton.gpfocus will bleed through).`);
  }
}

// Invariant 6: .pt-compact-button and .pt-page-nav must explicitly override Steam sp.css (0,5,1) :enabled:active:hover
// typography/height rules so touchscreen presses cannot cause button height jumps.
if (!/\.pt-page-nav\s+button\.pt-compact-button\.DialogButton:enabled:active:hover/.test(allCss)) {
  violations.push("[dialogbutton-active-override] .pt-page-nav button.pt-compact-button.DialogButton is missing :enabled:active:hover override against Steam sp.css font-size:16px/line-height:20px.");
}
if (!/\.pt-page-frame\s+button\.pt-compact-button\.DialogButton:enabled:active:hover/.test(allCss)) {
  violations.push("[dialogbutton-active-override] .pt-page-frame button.pt-compact-button.DialogButton is missing :enabled:active:hover override against Steam sp.css.");
}

// Invariant 7: No explanatory sentence-length prose overlays inside chart bands/cards (keep status labels terse).
for (const file of files) {
  const txt = fs.readFileSync(path.join(srcDir, file), "utf8");
  if (/chart\.externalBandHint|仅电池放电统计整机|Battery discharge only/.test(txt)) {
    violations.push(`[no-explanatory-chart-prose] ${file}: remove explanatory subtitle prose from chart band; use terse status label only.`);
  }
}

// Invariant 8: Never pass raw selected.errors straight into <Restrictions>; filter expected external-power not_confirmed_battery_discharge via visibleSampleErrors.
for (const file of files) {
  const txt = fs.readFileSync(path.join(srcDir, file), "utf8");
  if (/<Restrictions[^>]*errors=\{selected\.errors\}/.test(txt)) {
    violations.push(`[no-redundant-external-sample-status] ${file}: wrap selected.errors in visibleSampleErrors(selected.errors, selected.supply) so external power does not render redundant sample status.`);
  }
}

// Invariant 9: Never use preserveAspectRatio="none" on chart SVGs containing <text> or <circle> (distorts typography/markers on 16:9 / 4K / ultrawide).
for (const file of files) {
  const txt = fs.readFileSync(path.join(srcDir, file), "utf8");
  for (const tag of findOpeningTags(txt, "svg")) {
    if (!/preserveAspectRatio=["']none["']/.test(tag.attrs)) continue;
    const body = tag.selfClosing ? "" : txt.slice(tag.end, findMatchingClose(txt, "svg", tag.end));
    if (/<text\b|<circle\b/.test(body)) {
      violations.push(`[no-non-uniform-chart-svg] ${file}:${tag.line}: <svg preserveAspectRatio="none"> contains <text> or <circle>; use ResizeObserver real-pixel viewBox instead.`);
    }
  }
}

// Invariant 10: Focusable chart containers must not draw zero-padding or inset focus rings against chart text/axes.
if (/(?:^|\n)\s*\.pt-timeline-chart[^{]*\{[^}]*box-shadow\s*:/.test(allCss)) {
  violations.push("[chart-focus-ring-clearance] .pt-timeline-chart must not paint a direct zero-padding box-shadow; highlight the padded outer .pt-chart-panel via :has() instead.");
}
if (!/\.pt-chart-panel:has\(\.pt-timeline-chart[^{]*\{[^}]*box-shadow\s*:/.test(allCss)) {
  violations.push("[chart-focus-ring-clearance] .pt-chart-panel:has(.pt-timeline-chart...) focus ring rule is missing.");
}
for (const cls of [".pt-temperature-plot", ".pt-health-chart", ".pt-history-trace"]) {
  const reInset = new RegExp(cls.replace(".", "\\.") + "[^{]*\{[^}]*box-shadow\s*:[^;]*inset");
  if (reInset.test(allCss)) {
    violations.push(`[chart-focus-ring-clearance] ${cls} uses an inset focus box-shadow that crowds chart axis labels; use padded outer border-color + box-shadow instead.`);
  }
}

// Invariant 11: Every leaf <Focusable> with onGamepadDirection (and no onActivate/nested focusables) MUST declare focusableIfEmpty
// so Steam's GamepadNavigationTree never skips SVG-only interactive charts. Also guard TemperaturePage chart header row/card Focusables.
for (const file of files) {
  const txt = fs.readFileSync(path.join(srcDir, file), "utf8");
  for (const tag of findOpeningTags(txt, "Focusable")) {
    if (tag.attrs.includes("flow-children")) continue;
    if (!tag.attrs.includes("onGamepadDirection")) continue;
    if (tag.attrs.includes("onActivate") || tag.attrs.includes("focusableIfEmpty")) continue;
    const body = tag.selfClosing ? "" : txt.slice(tag.end, findMatchingClose(txt, "Focusable", tag.end));
    if (/<DialogButton\b|<DialogButtonSecondary\b|<ButtonItem\b|<Toggle\b|<Focusable\b/.test(body)) continue;
    violations.push(
      `[focusable-chart-nav] ${file}:${tag.line}: leaf <Focusable> with onGamepadDirection is missing focusableIfEmpty (Steam gamepad nav will skip it).`
    );
  }
}
for (const cls of ["pt-hw-temp-card", "pt-hw-chart-controls"]) {
  const tempTxt = fs.readFileSync(path.join(srcDir, "TemperaturePage.tsx"), "utf8");
  if (!new RegExp(`<Focusable[^>]*className="[^"]*\\b${cls}\\b`).test(tempTxt)) {
    violations.push(`[focusable-chart-nav] TemperaturePage.tsx: .${cls} must be a <Focusable flow-children=...> container so D-pad Right/Down navigates cleanly.`);
  }
}

// Invariant 12: Full-page v3 visual & focus consistency — all TimeSeriesChart usages pass v3,
// no full-page view uses legacy <Toggle>, and base pt-compact-button focus uses the unified mint ring with !important.
for (const file of files) {
  const txt = fs.readFileSync(path.join(srcDir, file), "utf8");
  for (const tag of findOpeningTags(txt, "TimeSeriesChart")) {
    if (!/\bv3\b/.test(tag.attrs)) {
      violations.push(`[v3-fullpage-consistency] ${file}:${tag.line}: <TimeSeriesChart> is missing v3 prop (would render legacy non-v3 chart).`);
    }
  }
}
for (const pageFile of ["BatteryTimeline.tsx", "GameHistory.tsx", "SessionDetail.tsx", "TemperaturePage.tsx", "PowerInfoPage.tsx", "LicensesPage.tsx"]) {
  const txt = fs.readFileSync(path.join(srcDir, pageFile), "utf8");
  if (/<Toggle\b/.test(txt)) {
    violations.push(`[v3-fullpage-consistency] ${pageFile}: uses legacy <Toggle> instead of shared v3 .pt-chip-switch or .pt-v3-switch-btn.`);
  }
}
if (!/\.pt-page-frame\s+button\.pt-compact-button\.DialogButton:is\([^)]*\.gpfocus[^)]*\)[^{]*\{[^}]*rgba\(123,\s*220,\s*197,\s*0\.85\)\s*!important/.test(allCss)) {
  violations.push("[v3-fullpage-consistency] .pt-page-frame button.pt-compact-button.DialogButton focus rule must enforce the unified mint focus ring with !important.");
}

// Invariant 13: Telemetry honesty & numeric readout formatting —
// (a) Full-page v3 numeric KPIs using <SemanticValue> must pass fallback="-" instead of rendering prose "Unknown"/"未知".
// (b) PowerInfoPage must not label whole-pack Wh metrics as per-cell CELL A / CELL B readings.
// (c) GameHistory trace readout pill must color-code system/apu/peripheral series to match the legend.
for (const pageFile of ["BatteryTimeline.tsx", "SessionDetail.tsx", "PowerInfoPage.tsx"]) {
  const txt = fs.readFileSync(path.join(srcDir, pageFile), "utf8");
  for (const tag of findOpeningTags(txt, "SemanticValue")) {
    if (!/\bfallback=/.test(tag.attrs)) {
      violations.push(`[telemetry-honesty-and-readouts] ${pageFile}:${tag.line}: <SemanticValue> is missing fallback="-" (would show prose "Unknown"/"未知" when telemetry is absent).`);
    }
  }
}
const powerTxt = fs.readFileSync(path.join(srcDir, "PowerInfoPage.tsx"), "utf8");
if (/power\.cell[AB]\b/.test(powerTxt)) {
  violations.push('[telemetry-honesty-and-readouts] PowerInfoPage.tsx must not attribute whole-pack Wh values to per-cell power.cellA/power.cellB labels.');
}
const historyTxt = fs.readFileSync(path.join(srcDir, "GameHistory.tsx"), "utf8");
for (const series of ["system", "apu", "peripheral"]) {
  if (!new RegExp(`pt-trace-readout[\\s\\S]*?data-series="${series}"`).test(historyTxt)) {
    violations.push(`[telemetry-honesty-and-readouts] GameHistory.tsx .pt-trace-readout is missing color-coded data-series="${series}" readout.`);
  }
}

// Invariant 14: Horizontal scrollable tab strips must never vertically squish in flex columns
// and must provide directional overflow fade cues when content extends past the container edge.
if (!/\.pt-sess-tabs-wrap[^{]*\{[^}]*flex:\s*0\s+0\s+auto/.test(allCss)) {
  violations.push("[horizontal-strip-no-clip] .pt-sess-tabs-wrap must declare flex: 0 0 auto so flex columns never squash tab height or clip focus rings.");
}
if (!/\.pt-sess-tabs[^{]*\{[^}]*overflow-x:\s*auto[^}]*overflow-y:\s*hidden/.test(allCss)) {
  violations.push("[horizontal-strip-no-clip] .pt-sess-tabs must explicitly pair overflow-x: auto with overflow-y: hidden.");
}
if (!/pt-sess-fade/.test(historyTxt)) {
  violations.push("[horizontal-strip-no-clip] GameHistory.tsx .pt-sess-tabs-wrap must render edge fade/chevron overflow cues.");
}


// Invariant 15: QAM Hardware Stage SVG text legibility (>= 6.2u floor) & non-occluding hit targets
const qamStageTxt = fs.readFileSync(path.join(srcDir, "QamHardwareStage.tsx"), "utf8");
for (const tag of findOpeningTags(qamStageTxt, "text")) {
  const nums = [...tag.attrs.matchAll(/fontSize=(?:"([0-9.]+)"|\{[^}]*?"([0-9.]+)"(?:[^}]*?"([0-9.]+)")?[^}]*\})/g)]
    .flatMap((m) => [m[1], m[2], m[3]].filter(Boolean).map(Number));
  for (const fv of nums) {
    if (fv < 6.2) {
      violations.push(`[qam-stage-legibility] QamHardwareStage.tsx:${tag.line}: <text> fontSize=${fv} < 6.2u minimum QAM legibility floor.`);
    }
  }
}
if (!/<path\s+className="pt-hit"\s+data-part="battery"\s+d=\{batPath\}/.test(qamStageTxt)) {
  violations.push('[qam-stage-hitboxes] QamHardwareStage.tsx must use polygon <path className="pt-hit" data-part="battery" d={batPath}> so L/U-shaped batteries never overlap fans or RAM.');
}
if (/x=\{route\.boundsRect\.x\}/.test(qamStageTxt)) {
  violations.push('[qam-stage-hitboxes] QamHardwareStage.tsx must not render a full-bounds transparent <rect x={route.boundsRect.x}> over dual_dock cable (occludes top-edge TF & Display).');
}

if (violations.length > 0) {
  console.error(`UI invariant check FAILED (${violations.length} violation(s)):`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

console.log(`UI invariant check PASSED across ${files.length} TSX files (noFocusRing, 2D focus grids, height:100%+padding box-sizing, tab/pill focus indicators).`);
