-- APPNEST Stage 8: first-party in-app ad complaint moderation.
CREATE TABLE IF NOT EXISTS appnest_ad_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ad_id INTEGER NOT NULL REFERENCES appnest_ad_campaigns(id) ON DELETE CASCADE,
  reporter_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 3 AND 80),
  details TEXT NOT NULL DEFAULT '' CHECK(length(details) <= 2000),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','investigating','resolved','rejected')),
  moderator_id TEXT,
  moderator_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(ad_id,reporter_id)
);
CREATE INDEX IF NOT EXISTS idx_ad_reports_queue ON appnest_ad_reports(status,created_at DESC);
