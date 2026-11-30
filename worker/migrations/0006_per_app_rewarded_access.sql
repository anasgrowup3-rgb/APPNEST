-- Per-app access policy and Monetag server-verified rewarded ad sessions.
-- Additive only: existing apps keep the legacy behavior (no extra gate).
ALTER TABLE appnest_apps ADD COLUMN access_mode TEXT NOT NULL DEFAULT 'none'
  CHECK(access_mode IN ('none','subscription','ad','both'));

CREATE TABLE IF NOT EXISTS appnest_rewarded_sessions (
  ymid TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  app_id INTEGER NOT NULL REFERENCES appnest_apps(id) ON DELETE CASCADE,
  zone_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','expired','consumed')),
  expires_at INTEGER NOT NULL,
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rewarded_sessions_user_app
  ON appnest_rewarded_sessions(user_id,app_id,status,expires_at);

CREATE TABLE IF NOT EXISTS appnest_rewarded_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ymid TEXT NOT NULL UNIQUE REFERENCES appnest_rewarded_sessions(ymid) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  reward_event_type TEXT NOT NULL,
  zone_id TEXT NOT NULL,
  estimated_price TEXT NOT NULL DEFAULT '',
  received_at TEXT NOT NULL DEFAULT(datetime('now'))
);

INSERT OR IGNORE INTO appnest_settings(key,value) VALUES('monetag_zone_id','');
INSERT OR IGNORE INTO appnest_settings(key,value) VALUES('monetag_sdk_url','');
