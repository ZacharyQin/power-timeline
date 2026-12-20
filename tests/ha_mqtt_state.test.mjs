import assert from "node:assert/strict";
import test from "node:test";
import {
  buildHaMqttUpdatePayload,
  draftFromConfig,
  haStateTone,
  isHaMqttDraftDirty,
  parsePort,
  validateHaMqttDraft,
} from "../src/haMqttState.ts";

const baseConfig = {
  enabled: false,
  host: "",
  port: 1883,
  username: "",
  has_password: false,
  interval_seconds: 30,
  discovery_prefix: "homeassistant",
  base_topic: "power_timeline",
  device_name: "Steam Deck",
  share_game_activity: false,
  device_id: "steamdeck_1234abcd",
};

test("draftFromConfig initializes clean draft without password echo", () => {
  const draft = draftFromConfig({ ...baseConfig, host: "192.168.233.180", has_password: true });
  assert.equal(draft.host, "192.168.233.180");
  assert.equal(draft.port, "1883");
  assert.equal(draft.password, "");
  assert.equal(draft.clearPassword, false);
  assert.equal(isHaMqttDraftDirty(draft, { ...baseConfig, host: "192.168.233.180", has_password: true }), false);
});

test("parsePort and validateHaMqttDraft catch all invalid inputs", () => {
  assert.equal(parsePort("1883"), 1883);
  assert.equal(parsePort("0"), null);
  assert.equal(parsePort("65536"), null);
  assert.equal(parsePort("18a"), null);

  const disabledEmpty = draftFromConfig(baseConfig);
  assert.equal(validateHaMqttDraft(disabledEmpty, false), null);
  assert.equal(validateHaMqttDraft(disabledEmpty, true), "ha.errHostRequired");
  assert.equal(validateHaMqttDraft({ ...disabledEmpty, enabled: true }, false), "ha.errHostRequired");
  assert.equal(validateHaMqttDraft({ ...disabledEmpty, host: "bad host/1" }, false), "ha.errHostInvalid");
  assert.equal(validateHaMqttDraft({ ...disabledEmpty, host: "192.168.1.5", port: "70000" }, false), "ha.errPortInvalid");
  assert.equal(validateHaMqttDraft({ ...disabledEmpty, host: "192.168.1.5", discoveryPrefix: "ha/#" }, false), "ha.errTopicInvalid");
  assert.equal(validateHaMqttDraft({ ...disabledEmpty, host: "192.168.1.5", baseTopic: "pt/+" }, false), "ha.errTopicInvalid");
  assert.equal(validateHaMqttDraft({ ...disabledEmpty, host: "192.168.1.5", deviceName: "   " }, false), "ha.errDeviceNameInvalid");
  assert.equal(validateHaMqttDraft({ ...disabledEmpty, host: "192.168.1.5" }, true), null);
});

test("buildHaMqttUpdatePayload handles password keep, update, and clear cleanly", () => {
  const saved = { ...baseConfig, host: "192.168.1.10", has_password: true };
  const kept = draftFromConfig(saved);
  const keptPayload = buildHaMqttUpdatePayload(kept);
  assert.equal("password" in keptPayload, false);
  assert.equal("clear_password" in keptPayload, false);

  const updated = { ...kept, password: "new-secret", shareGameActivity: true };
  assert.equal(isHaMqttDraftDirty(updated, saved), true);
  const updatedPayload = buildHaMqttUpdatePayload(updated);
  assert.equal(updatedPayload.password, "new-secret");
  assert.equal(updatedPayload.share_game_activity, true);

  const cleared = { ...kept, clearPassword: true };
  assert.equal(isHaMqttDraftDirty(cleared, saved), true);
  const clearedPayload = buildHaMqttUpdatePayload(cleared);
  assert.equal(clearedPayload.clear_password, true);
  assert.equal("password" in clearedPayload, false);
});

test("haStateTone maps all runtime states", () => {
  assert.equal(haStateTone("connected"), "mint");
  assert.equal(haStateTone("connecting"), "cyan");
  assert.equal(haStateTone("error"), "amber");
  assert.equal(haStateTone("disabled"), "muted");
});
