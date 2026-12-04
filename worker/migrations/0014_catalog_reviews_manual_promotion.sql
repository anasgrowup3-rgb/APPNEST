-- APPNEST Stage 3 catalog: moderated user reviews and admin-curated placements.
CREATE TABLE IF NOT EXISTS appnest_app_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL REFERENCES appnest_apps(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
  review_text TEXT NOT NULL DEFAULT '' CHECK(length(review_text) <= 1200),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(app_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_app_reviews_public ON appnest_app_reviews(app_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_reviews_moderation ON appnest_app_reviews(status,created_at DESC);

CREATE TABLE IF NOT EXISTS appnest_manual_promotions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL REFERENCES appnest_apps(id) ON DELETE CASCADE,
  placement TEXT NOT NULL CHECK(placement IN ('home_featured','top','editors_choice','recommended','search_boost')),
  priority INTEGER NOT NULL DEFAULT 0 CHECK(priority BETWEEN 0 AND 1000),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_by TEXT NOT NULL REFERENCES users(telegram_id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK(ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_manual_promotions_live ON appnest_manual_promotions(active,starts_at,ends_at,placement,priority DESC);
CREATE INDEX IF NOT EXISTS idx_manual_promotions_app ON appnest_manual_promotions(app_id,active);
