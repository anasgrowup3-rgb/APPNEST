-- TON creator payout rail. Defaults are deliberately disabled and testnet-only.
CREATE TABLE IF NOT EXISTS appnest_ton_payout_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  network TEXT NOT NULL DEFAULT 'testnet' CHECK(network IN ('testnet','mainnet')),
  rate_nano_per_star TEXT NOT NULL DEFAULT '0',
  min_payout_stars INTEGER NOT NULL DEFAULT 100 CHECK(min_payout_stars BETWEEN 1 AND 100000000),
  hold_days INTEGER NOT NULL DEFAULT 7 CHECK(hold_days BETWEEN 0 AND 90),
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO appnest_ton_payout_settings(id,enabled,network,rate_nano_per_star,min_payout_stars,hold_days)
VALUES(1,0,'testnet','0',100,7);

CREATE TABLE IF NOT EXISTS appnest_creator_ton_wallets (
  creator_id TEXT PRIMARY KEY REFERENCES users(telegram_id) ON DELETE CASCADE,
  wallet_address TEXT NOT NULL,
  wallet_address_raw TEXT NOT NULL,
  network TEXT NOT NULL CHECK(network IN ('testnet','mainnet')),
  public_key_hex TEXT NOT NULL,
  proof_domain TEXT NOT NULL,
  verified_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(wallet_address_raw,network)
);

CREATE TABLE IF NOT EXISTS appnest_ton_wallet_challenges (
  challenge_id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  payload TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ton_wallet_challenge_expiry ON appnest_ton_wallet_challenges(expires_at,consumed_at);

CREATE TABLE IF NOT EXISTS appnest_creator_payout_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payout_request_id INTEGER NOT NULL REFERENCES appnest_creator_payout_requests(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK(source_type IN ('app','course')),
  source_id INTEGER NOT NULL,
  amount_stars INTEGER NOT NULL CHECK(amount_stars > 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(source_type,source_id)
);
CREATE INDEX IF NOT EXISTS idx_creator_payout_items_request ON appnest_creator_payout_items(payout_request_id,source_type);

CREATE TABLE IF NOT EXISTS appnest_ton_payouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payout_request_id INTEGER NOT NULL UNIQUE REFERENCES appnest_creator_payout_requests(id) ON DELETE RESTRICT,
  creator_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE RESTRICT,
  wallet_address TEXT NOT NULL,
  network TEXT NOT NULL CHECK(network IN ('testnet','mainnet')),
  amount_stars INTEGER NOT NULL CHECK(amount_stars > 0),
  rate_nano_per_star TEXT NOT NULL,
  amount_nano TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','broadcast','confirmed','failed','manual_review')),
  idempotency_key TEXT NOT NULL UNIQUE,
  seqno INTEGER,
  tx_hash TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  processing_started_at TEXT,
  broadcast_at TEXT,
  confirmed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ton_payout_queue ON appnest_ton_payouts(status,created_at);

CREATE TABLE IF NOT EXISTS appnest_platform_fee_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_type TEXT NOT NULL CHECK(source_type IN ('app','course','promotion','other')),
  source_id INTEGER NOT NULL,
  creator_id TEXT NOT NULL DEFAULT '',
  gross_stars INTEGER NOT NULL CHECK(gross_stars >= 0),
  platform_fee_stars INTEGER NOT NULL CHECK(platform_fee_stars >= 0),
  currency TEXT NOT NULL DEFAULT 'XTR',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(source_type,source_id)
);
CREATE INDEX IF NOT EXISTS idx_platform_fee_ledger_created ON appnest_platform_fee_ledger(created_at DESC);

