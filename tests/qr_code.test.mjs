import assert from "node:assert/strict";
import test from "node:test";
import { encodeQrMatrix, encodeUtf8Fallback, qrToSvgPath } from "../src/qrCode.ts";

test("encodes short URLs in Version 1-4 with valid finder and timing patterns", () => {
  const m = encodeQrMatrix("http://192.168.1.50:48123/d/0123456789abcdef0123456789abcdef");
  assert.ok(m.version >= 3 && m.version <= 5, `unexpected version ${m.version}`);
  assert.equal(m.size, m.version * 4 + 17);
  assert.equal(m.modules.length, m.size);
  // Top-left 7x7 finder outer ring must be dark
  for (let i = 0; i < 7; i++) {
    assert.equal(m.modules[0][i], true);
    assert.equal(m.modules[6][i], true);
    assert.equal(m.modules[i][0], true);
    assert.equal(m.modules[i][6], true);
  }
  // Center 3x3 finder core must be dark
  assert.equal(m.modules[3][3], true);
  // Timing pattern alternates starting dark at (6, 8)
  for (let i = 8; i < m.size - 8; i++) {
    assert.equal(m.modules[6][i], i % 2 === 0);
    assert.equal(m.modules[i][6], i % 2 === 0);
  }
  // Dark module at (size - 8, 8)
  assert.equal(m.modules[m.size - 8][8], true);

  const svg = qrToSvgPath(m, 4);
  assert.equal(svg.viewBoxSize, m.size + 8);
  assert.ok(svg.d.startsWith("M4 4h7v1h-7z"));
});

test("encodes long mailto payloads across Version 7+ (version info bits)", () => {
  const payload = "mailto:eliasjohnston2732@gmail.com?subject=%5BPowerTimeline%5D%20MSI%20Claw%20A1M%20Feedback&body=" + "a".repeat(120);
  const m = encodeQrMatrix(payload);
  assert.ok(m.version >= 7 && m.version <= 12, `expected version >= 7, got ${m.version}`);
  assert.equal(m.size, m.version * 4 + 17);
  const svg = qrToSvgPath(m, 2);
  assert.equal(svg.viewBoxSize, m.size + 4);
  assert.ok(svg.d.length > 500);
});

test("handles UTF-8 strings and rejects oversized payloads cleanly", () => {
  const utf8 = encodeQrMatrix("Power Timeline 诊断反馈");
  assert.ok(utf8.version >= 2);
  assert.throws(() => encodeQrMatrix("x".repeat(400)), /capacity/);
});

test("UTF-8 fallback handles ASCII, CJK, 4-byte surrogate pairs, and lone surrogates", () => {
  const bytes = encodeUtf8Fallback("Aé中🚀");
  assert.deepEqual(Array.from(bytes), Array.from(new TextEncoder().encode("Aé中🚀")));
  const loneHigh = encodeUtf8Fallback("\uD800x");
  assert.deepEqual(Array.from(loneHigh), [0xef, 0xbf, 0xbd, 0x78]);
  const loneLow = encodeUtf8Fallback("\uDC00");
  assert.deepEqual(Array.from(loneLow), [0xef, 0xbf, 0xbd]);
});
