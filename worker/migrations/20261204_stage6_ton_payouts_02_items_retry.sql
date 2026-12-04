-- Allow a rejected payout's source earnings to be reserved again by a later request.
DROP INDEX IF EXISTS idx_creator_payout_items_request;
ALTER TABLE appnest_creator_payout_items RENAME TO appnest_creator_payout_items_legacy;
CREATE TABLE appnest_creator_payout_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payout_request_id INTEGER NOT NULL REFERENCES appnest_creator_payout_requests(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK(source_type IN ('app','course')),
  source_id INTEGER NOT NULL,
  amount_stars INTEGER NOT NULL CHECK(amount_stars > 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(payout_request_id,source_type,source_id)
);
INSERT INTO appnest_creator_payout_items(payout_request_id,source_type,source_id,amount_stars,created_at)
SELECT payout_request_id,source_type,source_id,amount_stars,created_at FROM appnest_creator_payout_items_legacy;
DROP TABLE appnest_creator_payout_items_legacy;
CREATE INDEX idx_creator_payout_items_request ON appnest_creator_payout_items(payout_request_id,source_type);
CREATE INDEX idx_creator_payout_items_source ON appnest_creator_payout_items(source_type,source_id,payout_request_id);
