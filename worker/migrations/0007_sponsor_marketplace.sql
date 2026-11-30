-- Sponsor marketplace: campaigns, attributed invite links, member lifecycle and audit-safe billing counters.
CREATE TABLE IF NOT EXISTS appnest_sponsor_campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sponsor_name TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  channel_id TEXT NOT NULL,
  channel_title TEXT NOT NULL,
  target_url TEXT NOT NULL,
  creative_url TEXT NOT NULL DEFAULT '',
  pricing_model TEXT NOT NULL DEFAULT 'cpa' CHECK(pricing_model IN ('cpa','fixed')),
  price_per_subscriber REAL NOT NULL DEFAULT 0 CHECK(price_per_subscriber >= 0),
  fixed_price REAL NOT NULL DEFAULT 0 CHECK(fixed_price >= 0),
  subscriber_goal INTEGER NOT NULL DEFAULT 0 CHECK(subscriber_goal >= 0),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','paid')),
  paid_amount REAL NOT NULL DEFAULT 0 CHECK(paid_amount >= 0),
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  updated_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sponsor_campaign_active_dates
  ON appnest_sponsor_campaigns(active, starts_at, ends_at);

CREATE TABLE IF NOT EXISTS appnest_sponsor_invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES appnest_sponsor_campaigns(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  invite_url TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT(datetime('now')),
  UNIQUE(campaign_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_sponsor_invites_campaign
  ON appnest_sponsor_invites(campaign_id);

CREATE TABLE IF NOT EXISTS appnest_sponsor_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES appnest_sponsor_campaigns(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  invite_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'joined' CHECK(status IN ('joined','left')),
  joined_at TEXT NOT NULL DEFAULT(datetime('now')),
  left_at TEXT,
  UNIQUE(campaign_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_sponsor_members_campaign_status
  ON appnest_sponsor_members(campaign_id,status);

CREATE TABLE IF NOT EXISTS appnest_sponsor_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES appnest_sponsor_campaigns(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('view','click')),
  created_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sponsor_events_campaign
  ON appnest_sponsor_events(campaign_id,event_type);

CREATE TABLE IF NOT EXISTS appnest_sponsor_webhook_updates (
  update_id INTEGER PRIMARY KEY,
  received_at TEXT NOT NULL DEFAULT(datetime('now'))
);
