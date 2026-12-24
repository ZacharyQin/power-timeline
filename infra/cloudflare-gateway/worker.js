// Power Timeline Anonymous Telemetry & Sanitized Diagnostics Gateway
// Zero raw IP storage, strict size limits, 12-bit SHA-256 client PoW, 90-day private R2 lifecycle.

const MAX_HEARTBEAT_BYTES = 1024;
const MAX_DIAG_BYTES = 49152; // 48 KiB (reports are budgeted <= 40 KiB)
const POW_HEX_PREFIX = "000"; // 12 bits (~4096 hashes, < 1 ms in Rust)
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const VALID_CATEGORIES = new Set(["general", "power", "thermal", "hardware", "gamepad", "storage"]);
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jsonResp(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function cleanStr(val, maxLen = 48) {
  if (typeof val !== "string") return "";
  return val.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, maxLen);
}

async function sha256HexFromBytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const arr = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < arr.length; i++) {
    out += arr[i].toString(16).padStart(2, "0");
  }
  return out;
}

async function sha256Hex(str) {
  return sha256HexFromBytes(new TextEncoder().encode(str));
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length || ab.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

function checkAdminAuth(request, env) {
  const secret = env.ADMIN_BEARER_TOKEN;
  if (!secret || typeof secret !== "string" || secret.length < 16) return false;
  const hdr = request.headers.get("Authorization") || "";
  if (!hdr.startsWith("Bearer ")) return false;
  return constantTimeEqual(hdr.slice(7).trim(), secret);
}

function generateDiagCode() {
  const rnd = new Uint8Array(8);
  crypto.getRandomValues(rnd);
  let raw = "";
  for (let i = 0; i < 8; i++) {
    raw += CODE_ALPHABET[rnd[i] % CODE_ALPHABET.length];
  }
  return `PT-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

function normalizeDiagCode(input) {
  const stripped = String(input || "")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "");
  const body = stripped.startsWith("PT") ? stripped.slice(2) : stripped;
  if (body.length !== 8) return null;
  for (let i = 0; i < 8; i++) {
    if (!CODE_ALPHABET.includes(body[i])) return null;
  }
  return `PT-${body.slice(0, 4)}-${body.slice(4, 8)}`;
}

async function readBoundedBytes(request, maxBytes) {
  const cl = request.headers.get("Content-Length");
  if (cl !== null) {
    const parsedLen = Number(cl);
    if (!Number.isFinite(parsedLen) || parsedLen < 0 || parsedLen > maxBytes) {
      return { tooLarge: true, bytes: null };
    }
  }
  if (!request.body) return { tooLarge: false, bytes: new Uint8Array(0) };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch {}
      return { tooLarge: true, bytes: null };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { tooLarge: false, bytes: merged };
}

async function checkRateLimit(db, kind, windowId, clientIp, maxHits) {
  // Ephemeral Rotating Hash: raw IP is NEVER persisted.
  const ipHash = (await sha256Hex(`pt-rl-v1:${kind}:${windowId}:${clientIp}`)).slice(0, 20);
  const bucketKey = `${kind}:${windowId}:${ipHash}`;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket_key, window_id, hits)
       VALUES (?1, ?2, 1)
       ON CONFLICT(bucket_key) DO UPDATE SET
         hits = CASE WHEN rate_limits.window_id = excluded.window_id THEN rate_limits.hits + 1 ELSE 1 END,
         window_id = excluded.window_id
       RETURNING hits`
    )
    .bind(bucketKey, windowId)
    .first();
  if (Math.random() < 0.02) {
    await db
      .prepare(`DELETE FROM rate_limits WHERE bucket_key LIKE ?1 AND window_id < ?2`)
      .bind(`${kind}:%`, windowId - 2)
      .run()
      .catch(() => {});
  }
  return (row?.hits || 1) <= maxHits;
}

async function handleHeartbeat(request, env) {
  const { tooLarge, bytes } = await readBoundedBytes(request, MAX_HEARTBEAT_BYTES);
  if (tooLarge) return jsonResp({ ok: false, error: "payload_too_large" }, 413);
  if (!bytes || bytes.byteLength < 16) return jsonResp({ ok: false, error: "empty_payload" }, 400);

  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return jsonResp({ ok: false, error: "invalid_json" }, 400);
  }
  if (!payload || typeof payload !== "object") {
    return jsonResp({ ok: false, error: "invalid_object" }, 400);
  }

  const installId = cleanStr(payload.install_id, 40).toLowerCase();
  if (!UUID_V4_RE.test(installId)) {
    return jsonResp({ ok: false, error: "invalid_install_id" }, 400);
  }
  const version = cleanStr(payload.version, 32);
  if (!version) {
    return jsonResp({ ok: false, error: "missing_version" }, 400);
  }
  const nonce = cleanStr(payload.nonce, 32);
  const powDigest = await sha256Hex(`pt-hb-v1:${installId}:${version}:${nonce}`);
  if (!powDigest.startsWith(POW_HEX_PREFIX)) {
    return jsonResp({ ok: false, error: "invalid_pow" }, 400);
  }

  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const dayId = Math.floor(nowMs / 86400000);
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const clientIp = request.headers.get("CF-Connecting-IP") || "0.0.0.0";

  const allowed = await checkRateLimit(env.DB, "hb", dayId, clientIp, 24);
  if (!allowed) {
    return jsonResp({ ok: false, error: "rate_limited" }, 429);
  }

  const prevVersion = cleanStr(payload.prev_version, 32);
  const pendingVersion = cleanStr(payload.pending_version, 32);
  const updateSource = cleanStr(payload.update_source, 32);
  const updateErr = cleanStr(payload.update_err, 32);
  const boardVendor = cleanStr(payload.board_vendor, 48);
  const boardName = cleanStr(payload.board_name, 48) || "unknown";
  const productName = cleanStr(payload.product_name, 48);
  const osId = cleanStr(payload.os_id, 32);
  const osVer = cleanStr(payload.os_ver, 32);
  const powerPath = cleanStr(payload.power_path, 32);
  const gpuMetricsKind = cleanStr(payload.gpu_metrics_kind, 32);
  const missingMask = cleanStr(payload.missing_mask, 96);
  const country = cleanStr(String(request.cf?.country || "XX"), 4).toUpperCase() || "XX";

  const prior = await env.DB.prepare(
    `SELECT last_seen_day, version FROM install_heartbeats WHERE install_id = ?1`
  )
    .bind(installId)
    .first();

  await env.DB.prepare(
    `INSERT INTO install_heartbeats (
       install_id, first_seen_day, last_seen_day, updated_at,
       version, prev_version, pending_version, update_source, update_err,
       board_vendor, board_name, product_name, os_id, os_ver,
       power_path, gpu_metrics_kind, missing_mask, country, heartbeat_count
     ) VALUES (
       ?1, ?2, ?2, ?3,
       ?4, ?5, ?6, ?7, ?8,
       ?9, ?10, ?11, ?12, ?13,
       ?14, ?15, ?16, ?17, 1
     )
     ON CONFLICT(install_id) DO UPDATE SET
       last_seen_day = excluded.last_seen_day,
       updated_at = excluded.updated_at,
       prev_version = CASE
         WHEN excluded.prev_version != '' THEN excluded.prev_version
         WHEN install_heartbeats.version != excluded.version THEN install_heartbeats.version
         ELSE install_heartbeats.prev_version
       END,
       version = excluded.version,
       pending_version = excluded.pending_version,
       update_source = excluded.update_source,
       update_err = excluded.update_err,
       board_vendor = excluded.board_vendor,
       board_name = excluded.board_name,
       product_name = excluded.product_name,
       os_id = excluded.os_id,
       os_ver = excluded.os_ver,
       power_path = excluded.power_path,
       gpu_metrics_kind = excluded.gpu_metrics_kind,
       missing_mask = excluded.missing_mask,
       country = excluded.country,
       heartbeat_count = install_heartbeats.heartbeat_count + 1`
  )
    .bind(
      installId, today, nowSec,
      version, prevVersion, pendingVersion, updateSource, updateErr,
      boardVendor, boardName, productName, osId, osVer,
      powerPath, gpuMetricsKind, missingMask, country
    )
    .run();

  if (!prior || prior.last_seen_day !== today || prior.version !== version) {
    await env.DB.prepare(
      `INSERT INTO daily_rollups (day, version, board_name, country, active_count)
       VALUES (?1, ?2, ?3, ?4, 1)
       ON CONFLICT(day, version, board_name, country) DO UPDATE SET
         active_count = daily_rollups.active_count + 1`
    )
      .bind(today, version, boardName, country)
      .run();
  }

  return jsonResp({ ok: true, day: today });
}

async function handleDiagnosticsUpload(request, env) {
  const { tooLarge, bytes } = await readBoundedBytes(request, MAX_DIAG_BYTES);
  if (tooLarge) return jsonResp({ ok: false, error: "report_too_large" }, 413);
  if (!bytes || bytes.byteLength < 64) return jsonResp({ ok: false, error: "empty_report" }, 400);

  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return jsonResp({ ok: false, error: "invalid_json" }, 400);
  }
  if (!parsed || typeof parsed !== "object" || typeof parsed.summary !== "object" || !parsed.summary) {
    return jsonResp({ ok: false, error: "invalid_report_schema" }, 400);
  }

  const bodySha256 = await sha256HexFromBytes(bytes);
  const nonce = cleanStr(request.headers.get("X-PT-Nonce") || "", 32);
  const powDigest = await sha256Hex(`pt-diag-v1:${bodySha256}:${nonce}`);
  if (!powDigest.startsWith(POW_HEX_PREFIX)) {
    return jsonResp({ ok: false, error: "invalid_pow" }, 400);
  }

  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);

  // Deduplicate identical diagnostic report uploads first (saves R2 Class A writes).
  const existing = await env.DB.prepare(
    `SELECT code, expires_at FROM diag_reports WHERE sha256 = ?1 AND expires_at > ?2 LIMIT 1`
  )
    .bind(bodySha256, nowSec)
    .first();
  if (existing?.code) {
    return jsonResp({
      ok: true,
      code: existing.code,
      expires_at: existing.expires_at,
      retention_days: 90,
      deduped: true,
    });
  }

  const hourId = Math.floor(nowMs / 3600000);
  const clientIp = request.headers.get("CF-Connecting-IP") || "0.0.0.0";
  const allowed = await checkRateLimit(env.DB, "diag", hourId, clientIp, 10);
  if (!allowed) {
    return jsonResp({ ok: false, error: "rate_limited" }, 429);
  }

  const rawCat = cleanStr(
    request.headers.get("X-PT-Category") || parsed.upload_context?.category || "general",
    24
  ).toLowerCase();
  const category = VALID_CATEGORIES.has(rawCat) ? rawCat : "general";
  const version = cleanStr(
    parsed.plugin?.version || parsed.meta?.plugin_version || parsed.summary?.plugin_version || "",
    32
  );
  const deviceName = cleanStr(parsed.summary?.device_name || "", 64);
  const osName = cleanStr(parsed.summary?.os_name || "", 64);
  const missingSensors = Array.isArray(parsed.summary?.missing_sensors)
    ? cleanStr(parsed.summary.missing_sensors.join(","), 120)
    : "";
  const country = cleanStr(String(request.cf?.country || "XX"), 4).toUpperCase() || "XX";
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const expiresAt = nowSec + 90 * 86400;

  let code = null;
  let r2Key = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateDiagCode();
    const clash = await env.DB.prepare(`SELECT 1 FROM diag_reports WHERE code = ?1`)
      .bind(candidate)
      .first();
    if (!clash) {
      code = candidate;
      r2Key = `reports/${today}/${candidate}.json`;
      break;
    }
  }
  if (!code || !r2Key) {
    return jsonResp({ ok: false, error: "code_allocation_failed" }, 500);
  }

  await env.DIAG_BUCKET.put(r2Key, bytes, {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
    customMetadata: {
      code,
      category,
      version,
      device_name: deviceName,
      os_name: osName,
      country,
      sha256: bodySha256,
    },
  });

  await env.DB.prepare(
    `INSERT INTO diag_reports (
       code, sha256, created_at, expires_at, r2_key, size_bytes,
       version, device_name, os_name, category, missing_sensors, country
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`
  )
    .bind(
      code, bodySha256, nowSec, expiresAt, r2Key, bytes.byteLength,
      version, deviceName, osName, category, missingSensors, country
    )
    .run();

  return jsonResp({
    ok: true,
    code,
    expires_at: expiresAt,
    retention_days: 90,
    deduped: false,
  });
}

async function handleAdminStats(env) {
  const nowMs = Date.now();
  const day7 = new Date(nowMs - 7 * 86400000).toISOString().slice(0, 10);
  const day30 = new Date(nowMs - 30 * 86400000).toISOString().slice(0, 10);
  const today = new Date(nowMs).toISOString().slice(0, 10);

  const [totals, byVersion, byHardware, byUpdateSrc, bySensorGaps, diagSummary] = await Promise.all([
    env.DB.prepare(
      `SELECT
         COUNT(*) AS total_installs,
         SUM(CASE WHEN last_seen_day = ?1 THEN 1 ELSE 0 END) AS active_today,
         SUM(CASE WHEN last_seen_day >= ?2 THEN 1 ELSE 0 END) AS active_7d,
         SUM(CASE WHEN last_seen_day >= ?3 THEN 1 ELSE 0 END) AS active_30d
       FROM install_heartbeats`
    ).bind(today, day7, day30).first(),
    env.DB.prepare(
      `SELECT
         version,
         COUNT(*) AS total,
         SUM(CASE WHEN last_seen_day >= ?1 THEN 1 ELSE 0 END) AS active_7d,
         SUM(CASE WHEN last_seen_day >= ?2 THEN 1 ELSE 0 END) AS active_30d,
         SUM(CASE WHEN pending_version != '' THEN 1 ELSE 0 END) AS has_pending_update,
         SUM(CASE WHEN update_err != '' AND update_err != 'none' THEN 1 ELSE 0 END) AS has_update_error
       FROM install_heartbeats
       GROUP BY version
       ORDER BY active_30d DESC, total DESC`
    ).bind(day7, day30).all(),
    env.DB.prepare(
      `SELECT
         board_vendor, board_name, product_name, os_id, os_ver,
         COUNT(*) AS installs,
         SUM(CASE WHEN last_seen_day >= ?1 THEN 1 ELSE 0 END) AS active_30d
       FROM install_heartbeats
       GROUP BY board_vendor, board_name, product_name, os_id, os_ver
       ORDER BY active_30d DESC, installs DESC
       LIMIT 40`
    ).bind(day30).all(),
    env.DB.prepare(
      `SELECT update_source, update_err, country, COUNT(*) AS installs
       FROM install_heartbeats
       WHERE last_seen_day >= ?1
       GROUP BY update_source, update_err, country
       ORDER BY installs DESC
       LIMIT 40`
    ).bind(day30).all(),
    env.DB.prepare(
      `SELECT board_name, power_path, gpu_metrics_kind, missing_mask, COUNT(*) AS installs
       FROM install_heartbeats
       WHERE missing_mask != '' AND missing_mask != 'none'
       GROUP BY board_name, power_path, gpu_metrics_kind, missing_mask
       ORDER BY installs DESC
       LIMIT 40`
    ).all(),
    env.DB.prepare(
      `SELECT category, COUNT(*) AS reports, MAX(created_at) AS latest_at
       FROM diag_reports
       GROUP BY category
       ORDER BY reports DESC`
    ).all(),
  ]);

  return jsonResp({
    ok: true,
    generated_at: new Date(nowMs).toISOString(),
    totals: totals || {},
    versions: byVersion.results || [],
    hardware_matrix: byHardware.results || [],
    update_channels_30d: byUpdateSrc.results || [],
    sensor_gaps: bySensorGaps.results || [],
    diagnostics_by_category: diagSummary.results || [],
  });
}

async function handleAdminListDiag(url, env) {
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 25), 1), 100);
  const category = cleanStr(url.searchParams.get("category") || "", 24).toLowerCase();
  let rows;
  if (category) {
    rows = await env.DB.prepare(
      `SELECT code, created_at, expires_at, size_bytes, version, device_name, os_name, category, missing_sensors, country
       FROM diag_reports
       WHERE category = ?1
       ORDER BY created_at DESC
       LIMIT ?2`
    ).bind(category, limit).all();
  } else {
    rows = await env.DB.prepare(
      `SELECT code, created_at, expires_at, size_bytes, version, device_name, os_name, category, missing_sensors, country
       FROM diag_reports
       ORDER BY created_at DESC
       LIMIT ?1`
    ).bind(limit).all();
  }
  return jsonResp({ ok: true, reports: rows.results || [] });
}

async function handleAdminGetDiag(rawCode, env) {
  const code = normalizeDiagCode(rawCode);
  if (!code) return jsonResp({ ok: false, error: "invalid_code_format" }, 400);

  const meta = await env.DB.prepare(
    `SELECT code, sha256, created_at, expires_at, r2_key, size_bytes, version, device_name, os_name, category, missing_sensors, country
     FROM diag_reports WHERE code = ?1`
  ).bind(code).first();
  if (!meta) return jsonResp({ ok: false, error: "not_found" }, 404);

  const obj = await env.DIAG_BUCKET.get(meta.r2_key);
  if (!obj) return jsonResp({ ok: false, error: "r2_object_expired_or_missing", meta }, 404);

  return new Response(obj.body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-PT-Diag-Code": meta.code,
      "X-PT-Diag-Category": meta.category,
      "X-PT-Diag-Device": meta.device_name,
      "X-PT-Diag-Version": meta.version,
      "X-PT-Diag-Created": String(meta.created_at),
    },
  });
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, "") || "/";

      if (request.method === "GET" && path === "/v1/health") {
        return jsonResp({ ok: true, v: 1 });
      }
      if (request.method === "POST" && path === "/v1/heartbeat") {
        return await handleHeartbeat(request, env);
      }
      if (request.method === "POST" && path === "/v1/diagnostics") {
        return await handleDiagnosticsUpload(request, env);
      }
      if (path.startsWith("/v1/admin/")) {
        if (!checkAdminAuth(request, env)) {
          return jsonResp({ ok: false, error: "unauthorized" }, 401);
        }
        if (request.method === "GET" && path === "/v1/admin/stats") {
          return await handleAdminStats(env);
        }
        if (request.method === "GET" && path === "/v1/admin/diagnostics") {
          return await handleAdminListDiag(url, env);
        }
        const m = path.match(/^\/v1\/admin\/diagnostics\/([^/]+)$/);
        if (request.method === "GET" && m) {
          return await handleAdminGetDiag(decodeURIComponent(m[1]), env);
        }
      }
      return jsonResp({ ok: false, error: "not_found" }, 404);
    } catch {
      return jsonResp({ ok: false, error: "internal_error" }, 500);
    }
  },
};
