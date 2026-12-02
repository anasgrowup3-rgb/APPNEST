-- APPNEST Growth System: referral attribution, in-app campaigns and consent-first partner pipeline.
CREATE TABLE IF NOT EXISTS appnest_referral_codes (
  user_id TEXT PRIMARY KEY REFERENCES users(telegram_id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS appnest_referral_attributions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  referrer_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  referred_user_id TEXT NOT NULL UNIQUE REFERENCES users(telegram_id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'registered' CHECK(status IN ('registered','activated','rejected')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  activated_at TEXT,
  CHECK(referrer_id <> referred_user_id)
);
CREATE INDEX IF NOT EXISTS idx_growth_referrals_referrer ON appnest_referral_attributions(referrer_id,status,created_at);

CREATE TABLE IF NOT EXISTS appnest_growth_campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  cta_label TEXT NOT NULL DEFAULT '',
  target_url TEXT NOT NULL,
  target_category TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','paused','archived')),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  impressions INTEGER NOT NULL DEFAULT 0 CHECK(impressions >= 0),
  clicks INTEGER NOT NULL DEFAULT 0 CHECK(clicks >= 0),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK(ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_growth_campaigns_live ON appnest_growth_campaigns(status,starts_at,ends_at);

CREATE TABLE IF NOT EXISTS appnest_growth_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES appnest_growth_campaigns(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK(event_type IN ('impression','click')),
  event_day TEXT NOT NULL DEFAULT (date('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(campaign_id,user_id,event_type,event_day)
);
CREATE INDEX IF NOT EXISTS idx_growth_events_campaign ON appnest_growth_events(campaign_id,event_type,event_day);

CREATE TABLE IF NOT EXISTS appnest_growth_partners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  contact_url TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'prospect' CHECK(status IN ('prospect','approved','contacted','replied','active','declined')),
  permission_confirmed INTEGER NOT NULL DEFAULT 0 CHECK(permission_confirmed IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_growth_partners_status ON appnest_growth_partners(status,created_at);
