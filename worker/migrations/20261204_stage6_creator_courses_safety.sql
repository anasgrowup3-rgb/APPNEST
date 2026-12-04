-- APPNEST Stage 6: creator-owned courses, structured lessons, progress, access invites,
-- creator revenue ledger, legal consent, content reports and APK review records.
ALTER TABLE appnest_courses ADD COLUMN telegram_channel_id TEXT NOT NULL DEFAULT '';
ALTER TABLE appnest_courses ADD COLUMN channel_access_enabled INTEGER NOT NULL DEFAULT 0 CHECK(channel_access_enabled IN (0,1));
ALTER TABLE appnest_courses ADD COLUMN terms_accepted_at TEXT;
ALTER TABLE appnest_courses ADD COLUMN review_status TEXT NOT NULL DEFAULT 'pending' CHECK(review_status IN ('pending','approved','rejected'));
CREATE TABLE IF NOT EXISTS appnest_course_monetization_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  commission_percent INTEGER NOT NULL DEFAULT 15 CHECK(commission_percent BETWEEN 0 AND 50),
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO appnest_course_monetization_settings(id,commission_percent) VALUES(1,15);
ALTER TABLE appnest_course_enrollments ADD COLUMN invite_url TEXT NOT NULL DEFAULT '';
ALTER TABLE appnest_course_enrollments ADD COLUMN invite_expires_at TEXT;
ALTER TABLE appnest_course_enrollments ADD COLUMN invite_error TEXT NOT NULL DEFAULT '';
ALTER TABLE appnest_app_purchases ADD COLUMN payout_status TEXT NOT NULL DEFAULT 'pending' CHECK(payout_status IN ('pending','requested','paid','refunded'));
CREATE INDEX IF NOT EXISTS idx_app_purchase_payout_owner ON appnest_apps(created_by);

CREATE TABLE IF NOT EXISTS appnest_course_lessons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES appnest_courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 140),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 2000),
  content_url TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  duration_minutes INTEGER NOT NULL DEFAULT 0 CHECK(duration_minutes BETWEEN 0 AND 10000),
  is_preview INTEGER NOT NULL DEFAULT 0 CHECK(is_preview IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_course_lessons_order ON appnest_course_lessons(course_id,sort_order,id);

CREATE TABLE IF NOT EXISTS appnest_course_progress (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  enrollment_id INTEGER NOT NULL REFERENCES appnest_course_enrollments(id) ON DELETE CASCADE,
  lesson_id INTEGER NOT NULL REFERENCES appnest_course_lessons(id) ON DELETE CASCADE,
  completed_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(enrollment_id,lesson_id)
);
CREATE INDEX IF NOT EXISTS idx_course_progress_enrollment ON appnest_course_progress(enrollment_id,completed_at DESC);

CREATE TABLE IF NOT EXISTS appnest_course_creator_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id INTEGER NOT NULL UNIQUE REFERENCES appnest_course_payments(id) ON DELETE CASCADE,
  course_id INTEGER NOT NULL REFERENCES appnest_courses(id) ON DELETE RESTRICT,
  creator_id TEXT NOT NULL,
  gross_stars INTEGER NOT NULL CHECK(gross_stars >= 0),
  platform_fee_stars INTEGER NOT NULL CHECK(platform_fee_stars >= 0),
  creator_net_stars INTEGER NOT NULL CHECK(creator_net_stars >= 0),
  payout_status TEXT NOT NULL DEFAULT 'pending' CHECK(payout_status IN ('pending','requested','approved','paid','rejected')),
  payout_reference TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_course_creator_ledger_owner ON appnest_course_creator_ledger(creator_id,payout_status,created_at DESC);

CREATE TABLE IF NOT EXISTS appnest_content_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK(target_type IN ('app','course','review','developer')),
  target_id INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 3 AND 80),
  details TEXT NOT NULL DEFAULT '' CHECK(length(details) <= 2000),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','investigating','resolved','rejected')),
  moderator_id TEXT,
  moderator_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(reporter_id,target_type,target_id,status)
);
CREATE INDEX IF NOT EXISTS idx_content_reports_queue ON appnest_content_reports(status,created_at DESC);

CREATE TABLE IF NOT EXISTS appnest_user_legal_acceptances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  terms_version TEXT NOT NULL,
  accepted_at TEXT NOT NULL DEFAULT (datetime('now')),
  ip_hash TEXT NOT NULL DEFAULT '',
  UNIQUE(user_id,terms_version)
);
CREATE INDEX IF NOT EXISTS idx_legal_acceptance_user ON appnest_user_legal_acceptances(user_id,accepted_at DESC);

CREATE TABLE IF NOT EXISTS appnest_apk_security_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL REFERENCES appnest_apps(id) ON DELETE CASCADE,
  apk_sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','not_scanned','clean','suspicious','malicious','error')),
  scanner_name TEXT NOT NULL DEFAULT '',
  scanner_reference TEXT NOT NULL DEFAULT '',
  findings_json TEXT NOT NULL DEFAULT '[]',
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(app_id,apk_sha256)
);
CREATE INDEX IF NOT EXISTS idx_apk_security_review_status ON appnest_apk_security_reviews(status,created_at DESC);

CREATE TABLE IF NOT EXISTS appnest_creator_payout_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  creator_id TEXT NOT NULL,
  amount_stars INTEGER NOT NULL CHECK(amount_stars > 0),
  payout_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','paid','rejected')),
  moderator_id TEXT,
  moderator_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_creator_payout_queue ON appnest_creator_payout_requests(status,created_at DESC);

-- One outstanding manual payout per creator prevents concurrent duplicate claims.
CREATE UNIQUE INDEX IF NOT EXISTS idx_creator_one_open_payout
  ON appnest_creator_payout_requests(creator_id)
  WHERE status IN ('pending','approved');
