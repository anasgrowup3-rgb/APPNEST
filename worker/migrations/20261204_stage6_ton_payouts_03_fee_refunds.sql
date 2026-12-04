-- Keep platform commission history, but mark fees that were reversed by a Telegram Stars refund.
ALTER TABLE appnest_platform_fee_ledger ADD COLUMN status TEXT NOT NULL DEFAULT 'earned' CHECK(status IN ('earned','refunded'));
ALTER TABLE appnest_platform_fee_ledger ADD COLUMN refunded_at TEXT;
