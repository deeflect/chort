-- Anonymous product & stability telemetry for chort (counts & closed enums only; no IP addresses, PII, error text, paths, or user content).
CREATE TABLE IF NOT EXISTS telemetry_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  day TEXT NOT NULL,
  install_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  version TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  os TEXT NOT NULL,
  arch TEXT NOT NULL,
  event TEXT NOT NULL,
  props TEXT NOT NULL DEFAULT '{}',
  UNIQUE (batch_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_telemetry_day_event ON telemetry_events (day, event);
CREATE INDEX IF NOT EXISTS idx_telemetry_day_install ON telemetry_events (day, install_id);
