-- APPNEST: separate Stars billing for paid app promotion.
-- Keeps Pro payment constraints and entitlements completely isolated.

CREATE TABLE IF NOT EXISTS appnest_promotion_products (
  product_key TEXT PRIMARY KEY CHECK(product_key IN ('promo_featured_7','promo_featured_30','promo_category_7','promo_category_30')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  price_stars INTEGER NOT NULL CHECK(price_stars BETWEEN 1 AND 10000),
  duration_days INTEGER NOT NULL CHECK(duration_days IN (7,30)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS appnest_promotion_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  promotion_id INTEGER NOT NULL REFERENCES appnest_app_promotions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  product_key TEXT NOT NULL REFERENCES appnest_promotion_products(product_key),
  invoice_payload TEXT NOT NULL UNIQUE,
  amount_stars INTEGER NOT NULL CHECK(amount_stars > 0),
  currency TEXT NOT NULL DEFAULT 'XTR' CHECK(currency='XTR'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','refunded','failed')),
  telegram_charge_id TEXT UNIQUE,
  provider_charge_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT,
  refunded_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_appnest_promotion_payments_promotion
  ON appnest_promotion_payments(promotion_id);
CREATE INDEX IF NOT EXISTS idx_appnest_promotion_payments_user_status
  ON appnest_promotion_payments(user_id,status);

INSERT OR IGNORE INTO appnest_promotion_products(product_key,title,description,price_stars,duration_days,active) VALUES
('promo_featured_7','Продвижение · Главная · 7 дней','Поднять приложение в главной подборке APPNEST на 7 дней',100,7,1),
('promo_featured_30','Продвижение · Главная · 30 дней','Поднять приложение в главной подборке APPNEST на 30 дней',300,30,1),
('promo_category_7','Продвижение · Категория · 7 дней','Поднять приложение в категории APPNEST на 7 дней',50,7,1),
('promo_category_30','Продвижение · Категория · 30 дней','Поднять приложение в категории APPNEST на 30 дней',150,30,1);
