-- Add the payout reservation guard separately because the original Stage 6 migration
-- may already have been applied in isolated integration environments.
CREATE UNIQUE INDEX IF NOT EXISTS idx_creator_one_open_payout
  ON appnest_creator_payout_requests(creator_id)
  WHERE status IN ('pending','approved');
