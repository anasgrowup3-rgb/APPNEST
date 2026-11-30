-- Paid app placements and manual developer subscriptions.
CREATE TABLE IF NOT EXISTS appnest_app_promotions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL REFERENCES appnest_apps(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  placement TEXT NOT NULL CHECK(placement IN ('featured','category_top')),
  duration_days INTEGER NOT NULL CHECK(duration_days IN (7,30)),
  price_usd REAL NOT NULL DEFAULT 0 CHECK(price_usd >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','expired')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','paid')),
  starts_at TEXT,
  ends_at TEXT,
  reviewed_by TEXT,
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  updated_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_app_promotions_active ON appnest_app_promotions(status,payment_status,starts_at,ends_at,placement);
CREATE INDEX IF NOT EXISTS idx_app_promotions_owner ON appnest_app_promotions(owner_id,created_at);
CREATE TABLE IF NOT EXISTS appnest_developer_plan_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  plan_key TEXT NOT NULL CHECK(plan_key IN ('pro_month','pro_year')),
  price_usd REAL NOT NULL DEFAULT 0 CHECK(price_usd >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','rejected','expired')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','paid')),
  starts_at TEXT,
  ends_at TEXT,
  reviewed_by TEXT,
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  updated_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_developer_plans_user ON appnest_developer_plan_requests(user_id,status,ends_at);
CREATE INDEX IF NOT EXISTS idx_developer_plans_admin ON appnest_developer_plan_requests(status,payment_status,created_at);
