CREATE TABLE IF NOT EXISTS install_heartbeats (
  install_id TEXT PRIMARY KEY,
  first_seen_day TEXT NOT NULL,
  last_seen_day TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  version TEXT NOT NULL,
  prev_version TEXT NOT NULL DEFAULT '',
  pending_version TEXT NOT NULL DEFAULT '',
  update_source TEXT NOT NULL DEFAULT '',
  update_err TEXT NOT NULL DEFAULT '',
  board_vendor TEXT NOT NULL DEFAULT '',
  board_name TEXT NOT NULL DEFAULT '',
  product_name TEXT NOT NULL DEFAULT '',
  os_id TEXT NOT NULL DEFAULT '',
  os_ver TEXT NOT NULL DEFAULT '',
  power_path TEXT NOT NULL DEFAULT '',
  gpu_metrics_kind TEXT NOT NULL DEFAULT '',
  missing_mask TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT 'XX',
  heartbeat_count INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_hb_last_ver ON install_heartbeats(last_seen_day, version);
CREATE INDEX IF NOT EXISTS idx_hb_board ON install_heartbeats(board_name, os_id);

CREATE TABLE IF NOT EXISTS daily_rollups (
  day TEXT NOT NULL,
  version TEXT NOT NULL,
  board_name TEXT NOT NULL,
  country TEXT NOT NULL,
  active_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, version, board_name, country)
);

CREATE TABLE IF NOT EXISTS diag_reports (
  code TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  device_name TEXT NOT NULL DEFAULT '',
  os_name TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'general',
  missing_sensors TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT 'XX'
);
CREATE INDEX IF NOT EXISTS idx_diag_sha256 ON diag_reports(sha256);
CREATE INDEX IF NOT EXISTS idx_diag_created ON diag_reports(created_at DESC);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_id INTEGER NOT NULL,
  hits INTEGER NOT NULL
);
