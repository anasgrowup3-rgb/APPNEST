-- Learning marketplace and creator reward submissions.
CREATE TABLE IF NOT EXISTS appnest_courses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'general',
  level TEXT NOT NULL DEFAULT 'beginner' CHECK(level IN ('beginner','intermediate','advanced','all')),
  language TEXT NOT NULL DEFAULT 'ru' CHECK(language IN ('ru','tj','en')),
  price_usd REAL NOT NULL DEFAULT 0 CHECK(price_usd >= 0),
  cover_url TEXT NOT NULL DEFAULT '',
  content_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  updated_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_appnest_courses_public ON appnest_courses(status,language,category,created_at);
CREATE TABLE IF NOT EXISTS appnest_course_enrollments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES appnest_courses(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','rejected')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','paid')),
  reviewed_by TEXT,
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  updated_at TEXT NOT NULL DEFAULT(datetime('now')),
  UNIQUE(course_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_course_enrollments_admin ON appnest_course_enrollments(status,payment_status,created_at);
CREATE TABLE IF NOT EXISTS appnest_creator_reward_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL REFERENCES appnest_apps(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK(platform IN ('tiktok','youtube','instagram')),
  video_url TEXT NOT NULL UNIQUE,
  claimed_views INTEGER NOT NULL DEFAULT 0 CHECK(claimed_views >= 0),
  verified_views INTEGER NOT NULL DEFAULT 0 CHECK(verified_views >= 0),
  reward_placement TEXT NOT NULL DEFAULT 'featured' CHECK(reward_placement IN ('featured','category_top')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  reward_days INTEGER NOT NULL DEFAULT 0 CHECK(reward_days >= 0),
  starts_at TEXT,
  ends_at TEXT,
  admin_notes TEXT NOT NULL DEFAULT '',
  reviewed_by TEXT,
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  updated_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_creator_rewards_active ON appnest_creator_reward_submissions(status,starts_at,ends_at,reward_placement);
CREATE INDEX IF NOT EXISTS idx_creator_rewards_owner ON appnest_creator_reward_submissions(owner_id,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_creator_rewards_one_pending_per_app ON appnest_creator_reward_submissions(owner_id,app_id) WHERE status='pending';
