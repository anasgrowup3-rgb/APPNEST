-- Cloudflare-native, deterministic promotion queue. Publishing is opt-in and disabled by default.
CREATE TABLE IF NOT EXISTS appnest_promotion_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  channel_id TEXT,
  channel_title TEXT NOT NULL DEFAULT '',
  channel_username TEXT NOT NULL DEFAULT '',
  channel_verified_at TEXT,
  started_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO appnest_promotion_settings (id, enabled) VALUES (1, 0);

CREATE TABLE IF NOT EXISTS appnest_promotion_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL REFERENCES appnest_apps(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sending', 'retry', 'sent', 'failed', 'uncertain')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  lease_until TEXT,
  telegram_message_id TEXT,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT,
  UNIQUE (app_id)
);
CREATE INDEX IF NOT EXISTS idx_promotion_queue_due
  ON appnest_promotion_queue(status, next_attempt_at, created_at);
CREATE INDEX IF NOT EXISTS idx_promotion_queue_sent
  ON appnest_promotion_queue(status, sent_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_promotion_queue_content\n  ON appnest_promotion_queue(content_sha256);\n