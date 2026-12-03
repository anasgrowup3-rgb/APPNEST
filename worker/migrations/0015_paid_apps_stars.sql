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
