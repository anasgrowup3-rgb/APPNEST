-- APPNEST Stage 3: analytics, safe autopilot and Telegram Stars Pro.
CREATE TABLE IF NOT EXISTS appnest_pro_products (
  product_key TEXT PRIMARY KEY CHECK(product_key IN ('pro_day','pro_30d')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  price_stars INTEGER NOT NULL CHECK(price_stars BETWEEN 1 AND 10000),
  duration_hours INTEGER NOT NULL CHECK(duration_hours IN (24,720)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO appnest_pro_products(product_key,title,description,price_stars,duration_hours,active)
VALUES
 ('pro_day','APPNEST Pro · 24 часа','Полный доступ к возможностям APPNEST Pro на 24 часа.',15,24,1),
 ('pro_30d','APPNEST Pro · 30 дней','Полный доступ к возможностям APPNEST Pro на 30 дней.',100,720,1);

CREATE TABLE IF NOT EXISTS appnest_pro_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  product_key TEXT NOT NULL REFERENCES appnest_pro_products(product_key),
  invoice_payload TEXT NOT NULL UNIQUE,
  amount_stars INTEGER NOT NULL CHECK(amount_stars > 0),
  duration_hours INTEGER NOT NULL CHECK(duration_hours IN (24,720)),
  currency TEXT NOT NULL DEFAULT 'XTR' CHECK(currency='XTR'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','refunded','failed')),
  telegram_charge_id TEXT UNIQUE,
  provider_charge_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT,
  refunded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pro_payments_user ON appnest_pro_payments(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pro_payments_status ON appnest_pro_payments(status,created_at);

CREATE TABLE IF NOT EXISTS appnest_pro_entitlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  product_key TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('trial','stars')),
  payment_id INTEGER UNIQUE REFERENCES appnest_pro_payments(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','expired','revoked')),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pro_entitlements_user ON appnest_pro_entitlements(user_id,status,ends_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pro_one_trial_per_user ON appnest_pro_entitlements(user_id) WHERE source='trial';

CREATE TABLE IF NOT EXISTS appnest_payment_webhook_updates (
  update_id INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS appnest_analytics_daily (
  day TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  app_id INTEGER,
  downloads INTEGER NOT NULL DEFAULT 0,
  new_users INTEGER NOT NULL DEFAULT 0,
  active_users INTEGER NOT NULL DEFAULT 0,
  referrals INTEGER NOT NULL DEFAULT 0,
  campaign_impressions INTEGER NOT NULL DEFAULT 0,
  campaign_clicks INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(day,scope_key)
);
CREATE INDEX IF NOT EXISTS idx_analytics_daily_day ON appnest_analytics_daily(day DESC,scope_key);

CREATE TABLE IF NOT EXISTS appnest_autopilot_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  last_run_day TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO appnest_autopilot_settings(id,enabled) VALUES(1,0);

CREATE TABLE IF NOT EXISTS appnest_autopilot_recommendations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recommendation_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('trending_app','low_downloads','campaign_conversion','catalog_health')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','dismissed','applied')),
  metrics_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_autopilot_recommendations_status ON appnest_autopilot_recommendations(status,priority,created_at DESC);
