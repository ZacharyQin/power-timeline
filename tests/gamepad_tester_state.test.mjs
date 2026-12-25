import assert from "node:assert/strict";
import { applyDevGamepadListPreview } from "../src/devPreview.ts";
import test from "node:test";
import {
  applyFrameToMetrics,
  buttonDescriptorsForDevice,
  composeTesterRows,
  normalizeFrameForDevice,
  resolveMotorArch,
  resolvePlayerLedCount,
  resolveRearButtonCount,
  summarizeDeviceCapabilities,
  countTestedButtons,
  createGamepadSessionController,
  createSessionMetrics,
  controllerBrandLabel,
  detectControllerBrand,
  resolveControllerShowcaseBrand,
  createStickStats,
  GAMEPAD_BTN,
  faceLabelsForKind,
  getGamepadLock,
  getLatestGamepadFrame,
  imuTiltDeg,
  isUnlockComboHeld,
  receiveGamepadFrame,
  setGamepadLock,
  subscribeGamepadFrames,
  UNLOCK_COMBO_ALT,
  UNLOCK_COMBO_PRIMARY,
  UNLOCK_HOLD_MS,
  updateStickStats,
} from "../src/gamepadTesterState.ts";

function makeFrame(overrides = {}) {
  return {
    device_id: "deck:hidraw2",
    timestamp_ms: 1000,
    buttons: 0,
    ls: { x: 0, y: 0, raw_x: 0, raw_y: 0 },
    rs: { x: 0, y: 0, raw_x: 0, raw_y: 0 },
    triggers: { l2: 0, r2: 0, l2_raw: 0, r2_raw: 0 },
    pads: {
      left: { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0 },
      right: { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0 },
    },
    imu: { available: true, gyro: { x: 0, y: 0, z: 0 }, accel: { x: 0, y: 0, z: 1 } },
    polling: { hz: 250, interval_ms: 4, jitter_ms: 0.1, packets: 10 },
    ...overrides,
  };
}

test("updateStickStats tracks rest drift, circularity error, coverage, and trail", () => {
  let st = createStickStats();
  // Transient slow push passing through 22% MUST NOT pollute restDriftPeak
  st = updateStickStats(st, 0.12, 0, 3900, 0, 100);
  st = updateStickStats(st, 0.22, 0, 7200, 0, 180);
  assert.equal(st.restDriftPeak, 0);
  assert.equal(st.isResting, false);

  // Stationary dwell at 3% for >= 300ms records true rest drift
  st = updateStickStats(st, 0.03, 0, 983, 0, 500);
  st = updateStickStats(st, 0.031, 0.001, 1015, 32, 850);
  assert.equal(st.isResting, true);
  assert.ok(Math.abs(st.restDriftPeak - 0.031) < 0.002);
  assert.equal(st.circularityErrorPct, null);

  // Rotate around perfect unit circle across all 72 bins
  for (let i = 0; i < 72; i += 1) {
    const rad = ((i + 0.5) / 72) * Math.PI * 2;
    st = updateStickStats(st, Math.cos(rad), Math.sin(rad), 32767, 0);
  }
  assert.equal(st.coveredBins, 72);
  assert.equal(st.coveragePct, 100);
  assert.ok(st.circularityErrorPct !== null && st.circularityErrorPct < 0.01);
  assert.ok(st.trail.length <= 20);

  // Under-range stick (~0.85 radius) reports ~15% circularity error
  let worn = createStickStats();
  for (let i = 0; i < 12; i += 1) {
    const rad = (i / 12) * Math.PI * 2;
    worn = updateStickStats(worn, 0.85 * Math.cos(rad), 0.85 * Math.sin(rad), 27852, 0);
  }
  assert.ok(worn.circularityErrorPct !== null && Math.abs(worn.circularityErrorPct - 15) < 0.1);
});

test("applyFrameToMetrics tracks tested buttons, triggers, pads, and dual-combo unlock hold", () => {
  let metrics = createSessionMetrics();
  const f1 = makeFrame({
    buttons: GAMEPAD_BTN.A | GAMEPAD_BTN.L4,
    triggers: { l2: 0.8, r2: 0.4, l2_raw: 26000, r2_raw: 13000 },
    pads: {
      left: { touched: true, pressed: true, x: 0.25, y: 0.75, pressure: 0.65 },
      right: { touched: true, pressed: false, x: 0.8, y: 0.2, pressure: 0.3 },
    },
  });
  let step = applyFrameToMetrics(metrics, f1, false, 1000);
  metrics = step.metrics;
  assert.equal(step.shouldUnlock, false);
  assert.equal(metrics.testedButtons, GAMEPAD_BTN.A | GAMEPAD_BTN.L4);
  assert.equal(metrics.l2Peak, 0.8);
  assert.equal(metrics.r2Peak, 0.4);
  assert.equal(metrics.leftPad.peakPressure, 0.65);
  assert.equal(metrics.leftPad.trail.length, 1);

  // Primary unlock combo VIEW + MENU held across UNLOCK_HOLD_MS
  assert.equal(isUnlockComboHeld(UNLOCK_COMBO_PRIMARY), true);
  assert.equal(isUnlockComboHeld(UNLOCK_COMBO_ALT), true);
  assert.equal(isUnlockComboHeld(GAMEPAD_BTN.VIEW), false);

  step = applyFrameToMetrics(metrics, makeFrame({ buttons: UNLOCK_COMBO_PRIMARY }), true, 2000);
  metrics = step.metrics;
  assert.equal(step.shouldUnlock, false);
  assert.equal(metrics.unlockProgress, 0);

  step = applyFrameToMetrics(metrics, makeFrame({ buttons: UNLOCK_COMBO_PRIMARY }), true, 2000 + UNLOCK_HOLD_MS / 2);
  metrics = step.metrics;
  assert.equal(step.shouldUnlock, false);
  assert.ok(Math.abs(metrics.unlockProgress - 0.5) < 0.01);

  step = applyFrameToMetrics(metrics, makeFrame({ buttons: UNLOCK_COMBO_PRIMARY }), true, 2000 + UNLOCK_HOLD_MS);
  assert.equal(step.shouldUnlock, true);
  assert.equal(step.metrics.unlockProgress, 0);
});

test("device descriptors, face labels, IMU tilt, and live stores behave cleanly", () => {
  assert.equal(faceLabelsForKind("dualsense").a, "×");
  assert.equal(faceLabelsForKind("switch").a, "B");
  assert.equal(faceLabelsForKind("xbox").a, "A");
  assert.equal(faceLabelsForKind("steam_deck").home, "STEAM");

  const deckDev = {
    id: "deck:hidraw2",
    name: "Steam Deck Controller",
    kind: "steam_deck",
    transport: "internal",
    vid: "28de",
    pid: "1205",
    capabilities: {
      sticks: true, triggers: true, touchpad: true, dual_trackpads: true,
      touchpad_pressure: true, back_buttons: true, stick_touch: true, gyro: true, rumble: true,
    },
  };
  const deckBtns = buttonDescriptorsForDevice(deckDev);
  assert.equal(deckBtns.length, 22);
  assert.equal(countTestedButtons(GAMEPAD_BTN.A | GAMEPAD_BTN.L4 | GAMEPAD_BTN.QAM, deckBtns), 3);

  const xboxDev = {
    ...deckDev,
    id: "evdev:event5",
    kind: "xbox",
    capabilities: { ...deckDev.capabilities, dual_trackpads: false, touchpad: false, back_buttons: false, stick_touch: false, gyro: false, share_button: true, guide_led: true },
  };
  assert.equal(faceLabelsForKind("xbox").lb, "LB");
  assert.equal(faceLabelsForKind("xbox").lt, "LT");
  assert.equal(buttonDescriptorsForDevice(xboxDev).length, 16);

  const level = imuTiltDeg({ x: 0, y: 0, z: 1 });
  assert.ok(Math.abs(level.pitch) < 0.1 && Math.abs(level.roll) < 0.1);
  const tilted = imuTiltDeg({ x: 1, y: 0, z: 0 });
  assert.ok(Math.abs(tilted.roll - 90) < 0.1);

  const seen = [];
  const off = subscribeGamepadFrames((f) => seen.push(f.device_id));
  const f = makeFrame({ device_id: "evdev:event2" });
  receiveGamepadFrame(f);
  assert.deepEqual(seen, ["evdev:event2"]);
  assert.equal(getLatestGamepadFrame()?.device_id, "evdev:event2");
  off();

  setGamepadLock(true);
  assert.equal(getGamepadLock(), true);
  setGamepadLock(false);
  assert.equal(getGamepadLock(), false);
});

test("DualSense 2-finger multi-touch & MUTE descriptor", () => {
  const dsDev = {
    id: "evdev:event23",
    name: "DualSense Wireless Controller",
    kind: "dualsense",
    transport: "usb",
    vid: "054c",
    pid: "0ce6",
    capabilities: {
      sticks: true, triggers: true, touchpad: true, dual_trackpads: false,
      touchpad_pressure: false, multi_touch: true, back_buttons: false,
      stick_touch: false, gyro: true, rumble: true, mute_button: true,
    },
  };
  const descs = buttonDescriptorsForDevice(dsDev);
  assert.ok(descs.some((d) => d.id === "MUTE" && d.bit === GAMEPAD_BTN.MUTE));
  const m0 = createSessionMetrics();
  const { metrics: m1 } = applyFrameToMetrics(m0, {
    device_id: "evdev:event23",
    timestamp_ms: 100,
    buttons: GAMEPAD_BTN.MUTE,
    ls: { x: 0, y: 0, raw_x: 0, raw_y: 0 },
    rs: { x: 0, y: 0, raw_x: 0, raw_y: 0 },
    triggers: { l2: 0, r2: 0, l2_raw: 0, r2_raw: 0 },
    pads: {
      left: { touched: true, pressed: false, x: 0.25, y: 0.4, pressure: 0 },
      right: { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0 },
      second: { touched: true, pressed: false, x: 0.78, y: 0.62, pressure: 0 },
    },
    imu: { available: true, gyro: { x: 0, y: 0, z: 0 }, accel: { x: 0, y: 0, z: 1 } },
    polling: { hz: 250, interval_ms: 4, jitter_ms: 0.02, packets: 10 },
  }, false, 100);
  assert.equal(m1.leftPad.touched, true);
  assert.equal(m1.secondFinger.touched, true);
  assert.equal(m1.secondFinger.x, 0.78);
  assert.equal((m1.testedButtons & GAMEPAD_BTN.MUTE) !== 0, true);
});


test('composeTesterRows dynamically composes and packs modules strictly from capabilities', () => {
  assert.deepEqual(
    composeTesterRows({
      sticks: false,
      triggers: false,
      analog_triggers: false,
      touchpad: false,
      dual_trackpads: false,
      touchpad_pressure: false,
      back_buttons: false,
      stick_touch: false,
      gyro: false,
      rumble: false,
    }),
    [],
  );

  assert.deepEqual(
    composeTesterRows({
      sticks: true,
      triggers: false,
      touchpad: false,
      dual_trackpads: false,
      touchpad_pressure: false,
      back_buttons: false,
      stick_touch: false,
      gyro: false,
      rumble: true,
    }),
    [{ id: 'rumble-sticks', layout: 'even', modules: ['rumble', 'sticks'] }],
  );

  assert.deepEqual(
    composeTesterRows({
      sticks: true,
      triggers: true,
      analog_triggers: true,
      touchpad: false,
      dual_trackpads: false,
      touchpad_pressure: false,
      back_buttons: true,
      stick_touch: false,
      gyro: false,
      rumble: true,
    }),
    [
      { id: 'triggers-rumble', layout: 'even', modules: ['triggers', 'rumble'] },
      { id: 'sticks', layout: 'single', modules: ['sticks'] },
    ],
  );

  assert.deepEqual(
    composeTesterRows({
      sticks: true,
      triggers: true,
      analog_triggers: true,
      touchpad: true,
      dual_trackpads: false,
      touchpad_pressure: false,
      multi_touch: true,
      back_buttons: true,
      stick_touch: false,
      gyro: true,
      rumble: true,
      guide_led: true,
      lightbar: true,
      player_leds: true,
      player_led_count: 3,
    }),
    [
      { id: 'triggers-rumble', layout: 'even', modules: ['triggers', 'rumble'] },
      { id: 'sticks-touchpad', layout: 'even', modules: ['sticks', 'touchpad'] },
      { id: 'guide_led-lighting', layout: 'even', modules: ['guide_led', 'lighting'] },
    ],
  );

  assert.deepEqual(
    composeTesterRows({
      sticks: true,
      triggers: true,
      touchpad: true,
      dual_trackpads: false,
      touchpad_pressure: false,
      back_buttons: false,
      stick_touch: false,
      gyro: true,
      rumble: true,
      guide_led: true,
      player_leds: true,
      player_led_count: 4,
    }),
    [
      { id: 'triggers-rumble', layout: 'even', modules: ['triggers', 'rumble'] },
      { id: 'sticks-touchpad', layout: 'even', modules: ['sticks', 'touchpad'] },
      { id: 'guide_led-lighting', layout: 'even', modules: ['guide_led', 'lighting'] },
    ],
  );

  assert.equal(resolvePlayerLedCount({ kind: 'generic', capabilities: { player_led_count: 3 } }), 3);
  assert.equal(resolvePlayerLedCount({ kind: 'switch', capabilities: {} }), 4);
  assert.equal(resolvePlayerLedCount({ kind: 'dualsense', capabilities: {} }), 5);

  const retroButtons = buttonDescriptorsForDevice({
    kind: 'generic',
    capabilities: { sticks: false, triggers: false, touchpad: false, dual_trackpads: false, touchpad_pressure: false, back_buttons: false, stick_touch: false, gyro: false, rumble: false },
  });
  assert.equal(retroButtons.some((b) => b.id === 'L3' || b.id === 'R3'), false);
});

test('Joy-Con L/R/Pair button sets, rail unlock combos, and player LED counts', () => {
  const jcL = buttonDescriptorsForDevice({
    kind: 'joycon_l',
    capabilities: { sticks: true, left_stick: true, right_stick: false, triggers: true, left_trigger: true, right_trigger: false, share_button: true },
  });
  assert.equal(jcL.length, 10);
  assert.deepEqual(jcL.map((b) => b.id), ['DU', 'DD', 'DL', 'DR', 'L1', 'SL_L', 'SR_L', 'L3', 'VIEW', 'SHARE']);

  const jcR = buttonDescriptorsForDevice({
    kind: 'joycon_r',
    capabilities: { sticks: true, left_stick: false, right_stick: true, triggers: true, left_trigger: false, right_trigger: true },
  });
  assert.equal(jcR.length, 10);
  assert.deepEqual(jcR.map((b) => b.id), ['A', 'B', 'X', 'Y', 'R1', 'SL_R', 'SR_R', 'R3', 'MENU', 'STEAM']);

  const jcPair = buttonDescriptorsForDevice({
    kind: 'joycon_pair',
    capabilities: { sticks: true, triggers: true, share_button: true },
  });
  assert.equal(jcPair.length, 20);
  assert.ok(jcPair.some((b) => b.id === 'SL_L' && b.label === 'L·SL'));
  assert.ok(jcPair.some((b) => b.id === 'SR_R' && b.label === 'R·SR'));

  assert.equal(isUnlockComboHeld(GAMEPAD_BTN.L1 | GAMEPAD_BTN.SL_L | GAMEPAD_BTN.SR_L), true);
  assert.equal(isUnlockComboHeld(GAMEPAD_BTN.R1 | GAMEPAD_BTN.SL_R | GAMEPAD_BTN.SR_R), true);
  assert.equal(resolvePlayerLedCount({ kind: 'joycon_l', capabilities: {} }), 4);
  assert.equal(resolvePlayerLedCount({ kind: 'joycon_r', capabilities: {} }), 4);
  assert.equal(resolvePlayerLedCount({ kind: 'joycon_pair', capabilities: {} }), 4);
});

test('buttons_latch preserves short taps and session controller serializes switches', async () => {
  const m0 = createSessionMetrics();
  const { metrics: m1 } = applyFrameToMetrics(
    m0,
    {
      device_id: 'deck:hidraw0',
      timestamp_ms: 100,
      buttons: 0,
      buttons_latch: GAMEPAD_BTN.X | GAMEPAD_BTN.Y,
      ls: { x: 0, y: 0, raw_x: 0, raw_y: 0 },
      rs: { x: 0, y: 0, raw_x: 0, raw_y: 0 },
      triggers: { l2: 0, r2: 0, l2_raw: 0, r2_raw: 0 },
      pads: {
        left: { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0 },
        right: { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0 },
      },
      imu: { available: false, gyro: { x: 0, y: 0, z: 0 }, accel: { x: 0, y: 0, z: 1 } },
      polling: { hz: 60, interval_ms: 16.6, jitter_ms: 0.2, packets: 1 },
    },
    false,
    100,
  );
  assert.equal((m1.testedButtons & GAMEPAD_BTN.X) !== 0, true);
  assert.equal((m1.testedButtons & GAMEPAD_BTN.Y) !== 0, true);

  const calls = [];
  const gates = [];
  let inFlight = 0;
  let maxConcurrent = 0;
  const ctrl = createGamepadSessionController((enabled, deviceId) => {
    inFlight += 1;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    calls.push({ enabled, deviceId });
    return new Promise((resolve) => {
      gates.push(() => {
        inFlight -= 1;
        resolve({ active: enabled });
      });
    });
  });

  ctrl.setDesired({ enabled: true, deviceId: 'evdev:event1' });
  ctrl.setDesired({ enabled: true, deviceId: 'evdev:event2' });
  ctrl.setDesired({ enabled: false, deviceId: null });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { enabled: true, deviceId: 'evdev:event1' });
  assert.equal(maxConcurrent, 1);

  gates.shift()();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { enabled: false, deviceId: null });
  assert.equal(maxConcurrent, 1);
  gates.shift()();
  await ctrl.drain();
});

test('Steam Controller descriptors and QAM brand detection', () => {
  const scModern = buttonDescriptorsForDevice({
    kind: 'steam_controller',
    capabilities: { sticks: true, left_stick: true, right_stick: true, stick_touch: true, back_buttons: true },
  });
  assert.ok(scModern.some((b) => b.id === 'QAM'));
  assert.ok(scModern.some((b) => b.id === 'L5') && scModern.some((b) => b.id === 'R5'));
  assert.ok(scModern.some((b) => b.id === 'LS_CAP') && scModern.some((b) => b.id === 'RS_CAP'));

  const scClassic = buttonDescriptorsForDevice({
    kind: 'steam_controller',
    capabilities: { sticks: true, left_stick: true, right_stick: false, stick_touch: false, back_buttons: true },
  });
  assert.equal(scClassic.some((b) => b.id === 'R3'), false);
  assert.equal(scClassic.some((b) => b.id === 'QAM'), false);
  assert.equal(scClassic.some((b) => b.id === 'L5'), false);
  assert.ok(scClassic.some((b) => b.id === 'L4') && scClassic.some((b) => b.id === 'R4'));
  assert.equal(faceLabelsForKind('steam_controller').home, 'STEAM');

  assert.equal(detectControllerBrand('DualSense Wireless Controller'), 'dualsense');
  assert.equal(detectControllerBrand('DualShock 4 Wireless Controller'), 'dualshock');
  assert.equal(detectControllerBrand('Xbox Wireless Controller'), 'xbox');
  assert.equal(detectControllerBrand('Nintendo Switch Pro Controller'), 'switch');
  assert.equal(detectControllerBrand('Joy-Con (L)'), 'joycon_l');
  assert.equal(detectControllerBrand('Joy-Con (R)'), 'joycon_r');
  assert.equal(detectControllerBrand('Combined Joy-Con'), 'joycon_pair');
  assert.equal(detectControllerBrand('Steam Controller'), 'steam_controller');
  assert.equal(detectControllerBrand('8BitDo Ultimate 2C'), 'generic');

  assert.equal(resolveControllerShowcaseBrand([{ name: 'Joy-Con (L)' }, { name: 'Joy-Con (R)' }]), 'joycon_pair');
  assert.equal(resolveControllerShowcaseBrand([{ name: 'DualSense Edge' }]), 'dualsense');
  assert.equal(resolveControllerShowcaseBrand([]), 'generic');

  // VID/PID & controller_kind metadata take precedence over generic names like "Wireless Controller" / "Microsoft Controller"
  assert.equal(detectControllerBrand({ name: 'Wireless Controller', vid: '054c', pid: '0ce6' }), 'dualsense');
  assert.equal(detectControllerBrand({ name: 'Wireless Controller', vid: '054c', pid: '09cc' }), 'dualshock');
  assert.equal(detectControllerBrand({ name: 'Microsoft Controller', vid: '045e', pid: '0b12' }), 'xbox');
  assert.equal(detectControllerBrand({ name: 'Controller', controller_kind: 'xbox' }), 'xbox');
  assert.equal(detectControllerBrand({ name: 'Valve', vid: '28de', pid: '1304' }), 'steam_controller');
  assert.equal(detectControllerBrand({ name: 'Pad', vid: '057e', pid: '2006' }), 'joycon_l');
  assert.equal(detectControllerBrand({ name: 'Pad', vid: '057e', pid: '2007' }), 'joycon_r');
  assert.equal(detectControllerBrand({ name: 'Pad', vid: '057e', pid: '2009' }), 'switch');
  assert.equal(
    resolveControllerShowcaseBrand([
      { name: 'Pad', vid: '057e', pid: '2006' },
      { name: 'Pad', vid: '057e', pid: '2007' },
    ]),
    'joycon_pair',
  );
  assert.equal(controllerBrandLabel('dualsense'), 'DualSense');
  assert.equal(controllerBrandLabel('dualshock'), 'DualShock');
  assert.equal(controllerBrandLabel('xbox'), 'Xbox');
  assert.equal(controllerBrandLabel('switch'), 'Switch Pro');
  assert.equal(controllerBrandLabel('joycon_l'), 'Joy-Con (L)');
  assert.equal(controllerBrandLabel('joycon_r'), 'Joy-Con (R)');
  assert.equal(controllerBrandLabel('joycon_pair'), 'Joy-Con');
  assert.equal(controllerBrandLabel('steam_controller'), 'Steam Controller');
  assert.equal(controllerBrandLabel('generic'), null);
});

test("multi-handheld PC controllers auto-compose button descriptors, capability chips, frame remapping, and dev previews", () => {
  const clawDev = {
    id: "evdev:event5",
    name: "MSI Claw A1M Controller",
    kind: "handheld_pc",
    handheld_model: "msi_claw_a1m",
    transport: "internal",
    vid: "0db0",
    pid: "1901",
    capabilities: {
      sticks: true,
      left_stick: true,
      right_stick: true,
      triggers: true,
      analog_triggers: true,
      touchpad: false,
      dual_trackpads: false,
      touchpad_pressure: false,
      back_buttons: true,
      rear_button_count: 2,
      stick_touch: false,
      qam_button: true,
      gyro: true,
      rumble: true,
    },
  };

  assert.equal(faceLabelsForKind("handheld_pc", "msi_claw_a1m").home, "MSI");
  assert.equal(faceLabelsForKind("handheld_pc", "rog_ally").home, "AC");
  assert.equal(faceLabelsForKind("handheld_pc", "rog_ally_x").home, "AC");
  assert.equal(faceLabelsForKind("handheld_pc", "rog_xbox_ally_x").home, "XBOX");
  assert.equal(faceLabelsForKind("handheld_pc", "rog_xbox_ally").home, "XBOX");
  assert.equal(faceLabelsForKind("handheld_pc", "legion_go").home, "LEGION");
  assert.equal(faceLabelsForKind("handheld_pc", "legion_go_s").home, "LEGION");
  assert.equal(faceLabelsForKind("handheld_pc", "zotac_zone").home, "ZONE");
  assert.equal(faceLabelsForKind("handheld_pc", "ayaneo_next").home, "AYA");
  assert.equal(faceLabelsForKind("handheld_pc", "generic_handheld").lb, "LB");
  assert.equal(resolveRearButtonCount(clawDev), 2);

  const clawBtns = buttonDescriptorsForDevice(clawDev);
  // 4 face + 4 dpad + 2 shoulder + 2 stick + 3 sys (VIEW/MENU/MSI) + 2 rear (M2/M1) + 1 QAM = 18
  assert.equal(clawBtns.length, 18);
  assert.equal(clawBtns.some((b) => b.id === "LS_CAP" || b.id === "RS_CAP"), false);
  assert.equal(clawBtns.filter((b) => b.group === "rear").length, 2);

  // Dynamic test row packing omits touchpad, lighting, and guide_led on Claw / Ally
  assert.deepEqual(composeTesterRows(clawDev.capabilities), [
    { id: "triggers-rumble", layout: "even", modules: ["triggers", "rumble"] },
    { id: "sticks", layout: "single", modules: ["sticks"] },
  ]);
  assert.equal(resolveMotorArch(clawDev), "hd_lra");
  assert.deepEqual(summarizeDeviceCapabilities(clawDev), [
    "dual_sticks",
    "analog_triggers",
    "rear_2",
    "imu_6axis",
    "motor_hd_lra",
  ]);

  // Motor architecture auto-detection across trackpad_lra, hd_lra, vcm, erm, unknown, and rumble-less controllers
  assert.equal(resolveMotorArch({ kind: "steam_deck", capabilities: { rumble: true } }), "trackpad_lra");
  assert.equal(resolveMotorArch({ kind: "steam_controller", capabilities: { rumble: true } }), "trackpad_lra");
  assert.equal(resolveMotorArch({ kind: "dualsense", vid: "054c", pid: "0ce6", capabilities: { rumble: true } }), "vcm");
  assert.equal(resolveMotorArch({ kind: "switch", vid: "057e", pid: "2009", capabilities: { rumble: true } }), "hd_lra");
  assert.equal(resolveMotorArch({ kind: "generic", vid: "2dc8", pid: "310a", name: "8BitDo Ultimate 2C", capabilities: { rumble: true } }), "erm");
  assert.equal(resolveMotorArch({ kind: "xbox", vid: "045e", pid: "0b12", capabilities: { rumble: true } }), "erm");
  assert.equal(resolveMotorArch({ kind: "generic", vid: "1209", pid: "9999", name: "GuliKit KK3 Max", capabilities: { rumble: true } }), "hd_lra");
  assert.equal(resolveMotorArch({ kind: "generic", vid: "1209", pid: "9999", name: "Custom Elite Gamepad", capabilities: { rumble: true } }), "unknown");
  assert.equal(resolveMotorArch({ kind: "generic", vid: "1234", pid: "5678", capabilities: { rumble: false } }), null);

  // normalizeFrameForDevice folds L5->L4 / R5->R4 on 2-paddle handhelds and suppresses phantom stick-touch & trackpads
  const raw = makeFrame({
    device_id: "evdev:event5",
    buttons: GAMEPAD_BTN.L5 | GAMEPAD_BTN.R5 | GAMEPAD_BTN.LS_CAP,
    pads: {
      left: { touched: true, pressed: true, x: 0.2, y: 0.3, pressure: 0.8 },
      right: { touched: true, pressed: false, x: 0.7, y: 0.6, pressure: 0.4 },
    },
  });
  const norm = normalizeFrameForDevice(raw, clawDev);
  assert.equal(norm.buttons, GAMEPAD_BTN.L4 | GAMEPAD_BTN.R4);
  assert.equal(norm.pads.left.touched, false);
  assert.equal(norm.pads.right.touched, false);

  // Legion Go with single right touchpad & 4 rear buttons composes 2 even rows (triggers+rumble, sticks+touchpad)
  const legionDev = {
    ...clawDev,
    name: "Legion Go Controller",
    handheld_model: "legion_go",
    capabilities: {
      ...clawDev.capabilities,
      touchpad: true,
      dual_trackpads: false,
      rear_button_count: 4,
    },
  };
  assert.equal(resolveRearButtonCount(legionDev), 4);
  assert.deepEqual(composeTesterRows(legionDev.capabilities), [
    { id: "triggers-rumble", layout: "even", modules: ["triggers", "rumble"] },
    { id: "sticks-touchpad", layout: "even", modules: ["sticks", "touchpad"] },
  ]);
  assert.ok(summarizeDeviceCapabilities(legionDev).includes("single_touchpad"));
  assert.ok(summarizeDeviceCapabilities(legionDev).includes("rear_4"));

  // applyDevGamepadListPreview stays inert when __PT_DEV_PREVIEW__ is off, and remaps internal controller when enabled
  const baseList = [
    {
      id: "deck:hidraw2",
      name: "Steam Deck Controller",
      kind: "steam_deck",
      transport: "internal",
      vid: "28de",
      pid: "1205",
      capabilities: {
        sticks: true, triggers: true, touchpad: true, dual_trackpads: true,
        touchpad_pressure: true, back_buttons: true, stick_touch: true, gyro: true, rumble: true,
      },
    },
  ];
  assert.equal(applyDevGamepadListPreview("msi_claw_a1m", baseList)[0].kind, "steam_deck");
  const prevFlag = globalThis.__PT_DEV_PREVIEW__;
  globalThis.__PT_DEV_PREVIEW__ = true;
  try {
    const pClaw = applyDevGamepadListPreview("msi_claw_a1m", baseList);
    assert.equal(pClaw[0].id, "deck:hidraw2");
    assert.equal(pClaw[0].kind, "handheld_pc");
    assert.equal(pClaw[0].handheld_model, "msi_claw_a1m");
    assert.equal(pClaw[0].capabilities.touchpad, false);
    assert.equal(resolveMotorArch(pClaw[0]), "hd_lra");
    assert.equal(resolveMotorArch(applyDevGamepadListPreview("rog_ally", baseList)[0]), "hd_lra");
    assert.equal(resolveMotorArch(applyDevGamepadListPreview("steam_deck_oled", baseList)[0]), "trackpad_lra");
    const pAyaneo = applyDevGamepadListPreview("ayaneo_next", baseList);
    assert.equal(pAyaneo[0].handheld_model, "ayaneo_next");
    assert.equal(applyDevGamepadListPreview("rog_xbox_ally", baseList)[0].handheld_model, "rog_xbox_ally");
    assert.equal(applyDevGamepadListPreview("legion_go_s", baseList)[0].handheld_model, "legion_go_s");
    assert.equal(applyDevGamepadListPreview("zotac_zone", baseList)[0].handheld_model, "zotac_zone");
    assert.equal(pAyaneo[0].capabilities.back_buttons, false);
    assert.equal(resolveRearButtonCount(pAyaneo[0]), 0);
  } finally {
    if (prevFlag === undefined) delete globalThis.__PT_DEV_PREVIEW__;
    else globalThis.__PT_DEV_PREVIEW__ = prevFlag;
  }
});
