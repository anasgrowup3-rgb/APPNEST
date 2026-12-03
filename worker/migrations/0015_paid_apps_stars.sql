-- APPNEST Stage 4: paid APK distribution, immutable purchase receipts and price history.
ALTER TABLE appnest_apps ADD COLUMN distribution_mode TEXT NOT NULL DEFAULT 'free' CHECK(distribution_mode IN ('free','paid'));
ALTER TABLE appnest_apps ADD COLUMN price_stars INTEGER NOT NULL DEFAULT 0 CHECK(price_stars BETWEEN 0 AND 100000);
CREATE TABLE IF NOT EXISTS appnest_app_price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL REFERENCES appnest_apps(id) ON DELETE CASCADE,
  changed_by TEXT NOT NULL REFERENCES users(telegram_id),
  old_mode TEXT NOT NULL CHECK(old_mode IN ('free','paid')),
  old_price_stars INTEGER NOT NULL DEFAULT 0,
  new_mode TEXT NOT NULL CHECK(new_mode IN ('free','paid')),
  new_price_stars INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_app_price_history_app ON appnest_app_price_history(app_id,created_at DESC);
CREATE TABLE IF NOT EXISTS appnest_app_purchases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL REFERENCES appnest_apps(id),
  user_id TEXT NOT NULL REFERENCES users(telegram_id),
  invoice_payload TEXT NOT NULL UNIQUE,
  amount_stars INTEGER NOT NULL CHECK(amount_stars BETWEEN 1 AND 100000),
  currency TEXT NOT NULL DEFAULT 'XTR' CHECK(currency='XTR'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','failed','refunded','expired','cancelled')),
  telegram_charge_id TEXT UNIQUE,
  provider_charge_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT,
  refunded_at TEXT,
  UNIQUE(app_id,user_id,invoice_payload)
);
CREATE INDEX IF NOT EXISTS idx_app_purchases_user ON appnest_app_purchases(user_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_purchases_app ON appnest_app_purchases(app_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_purchases_pending ON appnest_app_purchases(status,created_at);

ALTER TABLE appnest_app_purchases ADD COLUMN platform_fee_stars INTEGER NOT NULL DEFAULT 0 CHECK(platform_fee_stars>=0);
ALTER TABLE appnest_app_purchases ADD COLUMN developer_net_stars INTEGER NOT NULL DEFAULT 0 CHECK(developer_net_stars>=0);
CREATE TABLE IF NOT EXISTS appnest_monetization_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  app_min_price_stars INTEGER NOT NULL DEFAULT 50 CHECK(app_min_price_stars BETWEEN 1 AND 100000),
  app_commission_percent INTEGER NOT NULL DEFAULT 15 CHECK(app_commission_percent BETWEEN 0 AND 50),
  fixed_fee_enabled INTEGER NOT NULL DEFAULT 0 CHECK(fixed_fee_enabled IN (0,1)),
  fixed_fee_stars INTEGER NOT NULL DEFAULT 0 CHECK(fixed_fee_stars BETWEEN 0 AND 100000),
  paid_apps_enabled INTEGER NOT NULL DEFAULT 1 CHECK(paid_apps_enabled IN (0,1)),
  free_apps_enabled INTEGER NOT NULL DEFAULT 1 CHECK(free_apps_enabled IN (0,1)),
  updated_by TEXT REFERENCES users(telegram_id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO appnest_monetization_settings(id,app_min_price_stars,app_commission_percent,paid_apps_enabled,free_apps_enabled)
VALUES(1,50,15,1,1);

ALTER TABLE appnest_app_versions ADD COLUMN status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('pending','published','archived','rejected'));
CREATE INDEX IF NOT EXISTS idx_app_versions_status ON appnest_app_versions(app_id,status,version_code DESC);

ALTER TABLE appnest_app_purchases ADD COLUMN terms_accepted_at TEXT;
ALTER TABLE appnest_app_purchases ADD COLUMN terms_version TEXT NOT NULL DEFAULT '2026-12-03';
ALTER TABLE appnest_apps ADD COLUMN seller_terms_accepted_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_purchase_one_pending_user_app ON appnest_app_purchases(app_id,user_id) WHERE status='pending';
