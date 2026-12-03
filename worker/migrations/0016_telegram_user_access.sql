-- APPNEST Stage 5: per-user preferences, Telegram delivery state and event notifications.
CREATE TABLE IF NOT EXISTS appnest_user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(telegram_id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'system' CHECK(theme IN ('system','light','dark')),
  telegram_blocked INTEGER NOT NULL DEFAULT 0 CHECK(telegram_blocked IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS appnest_user_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('version','purchase','course','system')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  reference_type TEXT NOT NULL DEFAULT '',
  reference_id TEXT NOT NULL DEFAULT '',
  dedupe_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_user_notifications_inbox
  ON appnest_user_notifications(user_id, created_at DESC);
