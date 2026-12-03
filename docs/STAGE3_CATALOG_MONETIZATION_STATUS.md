# APPNEST Stage 3 — Catalog and Monetization Integration

Branch: `feat/appnest-stable-api`

## Existing functionality retained and reused

The Stage 3 audit confirmed that the branch already contains the main catalogue foundations:
- home, catalog, category filtering, search, sorting and pagination;
- application detail pages with media, platform links and version history;
- favorites and download history;
- developer profile/workspace and per-app download analytics;
- recommendations based on favorites/download activity;
- Telegram Stars for APPNEST Pro, paid courses and developer promotion requests;
- Creator Rewards video submissions with the existing 500 / 2,000 / 5,000 / 10,000 / 25,000 view thresholds;
- admin moderation for Creator Rewards and paid promotion requests.

These existing flows were preserved rather than duplicated.

## Added in this checkpoint

### Moderated application reviews
- One review per user per published app; resubmission updates the existing review and returns it to pending moderation.
- Ratings are constrained to 1–5 and review text to 1,200 characters.
- Public API returns approved reviews only and a rating summary.
- Admin API lists pending/reviewed items and allows approve/reject decisions.
- Review moderation is recorded in the existing admin audit log.
- Mini App detail screen now loads ratings/reviews and provides a submission form with pending-state messaging.
- Admin workspace has a dedicated review moderation panel.

### Admin-curated manual promotion
- Additive D1 table supports home featured, catalog top, editor's choice, recommended and search boost placements.
- Admin-only API creates and pauses/resumes time-bounded placements.
- The public catalogue prioritizes active manual placements before ordinary catalogue ranking.
- Admin workspace has a dedicated form and list for manual placements.
- Creation and status changes are recorded in the admin audit log.

## Validation

The CI workflow validates:
- Worker and Mini App JavaScript syntax;
- existing isolated integration Worker health and read-only D1/R2 checks;
- public categories/apps API smoke tests;
- Worker unit tests;
- all additive D1 migrations against SQLite, including preservation of the existing schema.

The new migration-specific test also verifies review rating constraints, pending moderation defaults, promotion date ordering, and foreign-key integrity.

## Important remaining release gates

This checkpoint does **not** claim that every monetization item in the larger proposal is complete:
- Paid APK purchases, Stars invoice handling, per-app entitlements, refund handling and the APPNEST commission ledger are not yet implemented. Existing Pro/course/promotion Stars payments are separate products and must not be represented as APK purchases.
- The current Creator Rewards process accepts creator-submitted video URLs and claimed views, then relies on manual verification. It does not have authoritative platform analytics APIs or automated anti-fraud verification.
- Creator Rewards still uses its existing status model; a separate clarification-request state and reward payout ledger need a follow-up implementation.
- Real Telegram Stars transactions have not been executed in production. Do not use real user payments for test runs.
- Real D1/R2 integration checks against the named integration environment are separate from the local migration/unit tests.
- Production migration/deployment, merge to `main`, and bot restart are intentionally not performed.

## Safety

All schema changes are additive. No existing records, APK objects, production resources, production deployments, or `main` branch were modified by this checkpoint.
