-- Paid course access through verified Telegram Stars receipts.
ALTER TABLE appnest_courses ADD COLUMN price_stars INTEGER NOT NULL DEFAULT 0 CHECK(price_stars BETWEEN 0 AND 10000);

CREATE TABLE IF NOT EXISTS appnest_course_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  enrollment_id INTEGER NOT NULL REFERENCES appnest_course_enrollments(id) ON DELETE CASCADE,
  course_id INTEGER NOT NULL REFERENCES appnest_courses(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  invoice_payload TEXT NOT NULL UNIQUE,
  amount_stars INTEGER NOT NULL CHECK(amount_stars > 0),
  currency TEXT NOT NULL DEFAULT 'XTR' CHECK(currency='XTR'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','failed','refunded')),
  telegram_charge_id TEXT UNIQUE,
  provider_charge_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  paid_at TEXT,
  refunded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_course_payments_user_status ON appnest_course_payments(user_id,status);
CREATE INDEX IF NOT EXISTS idx_course_payments_enrollment ON appnest_course_payments(enrollment_id,status);
