# APPNEST Stage 4 — Publishing, APK and Paid Apps

Branch: `feat/appnest-stable-api`

## Implemented

### Developer publishing
- Developer-scoped routes use `/developer/uploads`, `/developer/apps/catalog` and owner-checked app update routes. The legacy `/admin/*` routes remain protected for administrators.
- A developer can create a draft, save it without an APK, edit their own draft/rejected app, upload the APK later, add icon/banner/screenshots, preview the card, and submit the app for moderation.
- New app submissions enter `draft` and then `pending_review`; administrators can publish or reject them.
- Uploads are owner-bound and use multipart R2 sessions with progress, retry, cancellation, server-side part tracking and reload recovery for incomplete sessions.
- APK completion verifies SHA-256, ZIP signatures, central-directory structure and the presence of `AndroidManifest.xml`.
- Published APK updates are staged as `pending` versions. Admins can approve/reject a staged version; approval archives the previous active version and switches the app's active APK. Public version history hides pending/rejected versions.
- Existing media uploads and version history were retained.

### Paid apps and Telegram Stars
- Each app has `distribution_mode` and `price_stars`; free is 0 Stars, paid prices are whole Stars. Paid listings must include an Android APK; an invoice is not created until the published app has an APK.
- Admin settings persist minimum paid-app price (default 50 Stars), APPNEST percentage commission (default 15%), optional fixed commission (disabled by default), and free/paid publication switches.
- Percentage commission is rounded to the nearest whole Star; an enabled fixed fee is added, capped at the purchase amount, and snapshotted per purchase. Each purchase stores gross price, platform fee, developer net, XTR currency, invoice payload, Telegram charge ID, provider charge ID, buyer terms acceptance and status.
- Developer price changes are stored in an immutable price-history table and do not alter prior purchase receipts.
- A buyer must accept APPNEST digital-goods terms before an invoice is created.
- Invoice creation uses Telegram Stars `XTR` and omits the physical-payment provider token.
- `pre_checkout_query` validates buyer, payload, XTR currency, amount and pending order; `successful_payment` validates the server-side receipt and charge ID before marking a purchase paid.
- Webhook processing is idempotent. A repeated update or repeated charge cannot create another entitlement.
- Both download-ticket and direct-download API paths check paid entitlement. The legacy direct stream path now returns a short-lived ticket instead of streaming an APK without an entitlement check. Ticket redemption rechecks purchase status, so a refunded purchase cannot use a previously issued ticket.
- Buyer purchase history, developer earnings, admin purchase ledger, APPNEST commission metrics and admin Stars refunds are available.
- Cancelled invoices can be retried. A late genuine successful-payment event can still be accepted after a user cancellation callback; only a server-verified receipt grants access.
- Bot commands `/terms` and `/paysupport` and a RU/TJ/EN terms page are included.

### Stage 3 follow-through
- Existing catalogue, categories, search, sorting, favorites, download history, recommendations and manual placements are retained.
- Moderated app reviews and manual admin placements remain in place.
- Manual placements are prioritized without replacing the catalogue's normal ranking.

## D1 migration

Added `worker/migrations/0015_paid_apps_stars.sql`:
- app distribution mode and Stars price;
- app price history;
- app purchase and idempotency ledger;
- configurable monetization settings;
- platform fee and developer net snapshots;
- buyer/seller terms acceptance;
- pending invoice uniqueness;
- moderated APK version status.

Migration is additive. No existing production database was migrated by this work.

## Validation added

Worker tests cover:
- APK central-directory manifest validation;
- paid APK download denial without a paid entitlement;
- direct download endpoint cannot bypass the payment gate;
- exact buyer/XTR/amount pre-checkout validation;
- successful-payment receipt and webhook retry idempotency;
- buyer terms acceptance and invoice/commission snapshot;
- existing multipart ownership and upload flows.

D1 migration tests cover:
- full schema application and foreign keys;
- paid app price and purchase constraints;
- immutable purchase amount after app price changes;
- default commission/minimum settings;
- review, manual promotion and version indexes.

CI also runs Worker/Mini App syntax, isolated integration Worker health, public API smoke tests and Worker unit tests.

## Release gates / limitations

- No real Telegram Stars charge or refund was executed. Use Telegram's dedicated test environment and the configured bot webhook before enabling paid apps in production.
- The test suite uses mocks for Telegram invoices and payment events; these are not real payments.
- No live Cloudflare production D1/R2 migration, APK upload or production deployment was performed.
- APK validation verifies ZIP structure, manifest presence and SHA-256; it does not verify APK signing certificate trust or install/run the APK on a physical Android device.
- Developer proceeds are accounted for as `developer_net_stars` and shown as awaiting manual processing. No automatic transfer/payout to developer accounts is implemented; do not promise automatic payouts.
- APPNEST terms are a product baseline and should receive legal review before public sales.
- A real device/Telegram WebView QA pass remains a release acceptance check.

## Safety

No merge to `main`, no production deployment, no production D1/R2 changes and no real user payments were performed.

## Final Stage 4 verification — 2026-12-03

### Automated acceptance on the working branch
- Branch: `feat/appnest-stable-api`.
- Verified head: `ae9910793aa47a85a19fcf164d589bab7b4f9f99`.
- GitHub Actions run: [47143056645](https://github.com/anasgrowup3-rgb/APPNEST/actions/runs/47143056645) — **success**.
- All workflow steps passed: Worker/Mini App/Python syntax; isolated integration Worker health; public categories/apps API smoke tests; Worker tests; D1 migration smoke tests.
- The Worker test suite completed with 91/91 passing tests. The Python suite completed with 47/47 passing tests, including migration constraints, preservation of an existing user row, integration-harness safety preflight and Mini App static acceptance.
- The isolated integration Worker health endpoint returned online with both read-only checks `DB=true` and `FILES=true`; public API smoke tests returned successful categories/apps responses with the exact preview origin. This is a real read-only check of the configured integration Worker bindings, not a write/multipart/payment test.
- The earlier failed test runs were caused by test fixture expectations/mocks for the fixed commission and paid APK invoice path. The current head's complete suite passes; no failure is being hidden or skipped.

### Stage 4 implementation decision
The paid-app publishing, Stars invoice/receipt/entitlement/refund paths, commission snapshots, APK eligibility checks, migration and admin/buyer/developer surfaces are implemented in the branch and pass the current automated suite. **Stage 4 implementation and automated validation are complete.**

### External release acceptance remains separate
These are not falsely counted as completed by CI: real Telegram Stars test-bot invoice/pre-checkout/success/refund; real R2 multipart APK upload and cancellation/retry in the integration bucket; and Android Chrome/Telegram WebView end-to-end acceptance. No real charge/refund, production migration, production deployment or production data mutation was performed. Keep paid apps disabled in production until the dedicated Telegram test flow and device acceptance are completed.
