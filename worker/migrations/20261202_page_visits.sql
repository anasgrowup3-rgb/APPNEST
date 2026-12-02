-- Privacy-preserving page analytics: random visitor/session keys, no IP or personal profile fields.
CREATE TABLE IF NOT EXISTS appnest_page_visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visitor_key TEXT NOT NULL,
  session_key TEXT NOT NULL,
  page_key TEXT NOT NULL CHECK(page_key IN ('home','catalog','details','courses','profile','favorites','admin')),
  visit_day TEXT NOT NULL DEFAULT (date('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(session_key,page_key,visit_day)
);
CREATE INDEX IF NOT EXISTS idx_page_visits_day ON appnest_page_visits(visit_day);
CREATE INDEX IF NOT EXISTS idx_page_visits_page_day ON appnest_page_visits(page_key,visit_day);
