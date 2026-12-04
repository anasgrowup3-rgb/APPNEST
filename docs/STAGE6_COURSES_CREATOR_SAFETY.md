# APPNEST Stage 6 — Courses, Creator Earnings and Trust

**Branch:** `feat/appnest-stable-api`  
**Implementation status:** source and automated regression work added; CI passed and migration 20261204 was applied to the isolated integration D1. Real Telegram/device acceptance remains open.

## Implemented in source

- A dedicated Academy course catalogue remains separate from the Android app catalogue.
- Any authenticated creator can create a course draft, choose RU/TJ/EN, category, level, price in Telegram Stars, cover URL and optional Telegram channel.
- Course authors can add, edit and delete lessons. Each lesson stores title, description, HTTPS material URL, order, duration and preview flag.
- A creator must confirm rights to the course materials and platform publication rules. New/changed creator courses return to draft and require admin moderation before publication.
- The current legal-terms version is required for first-time email, guest and Telegram-authenticated access. The server stores the version and acceptance timestamp; a client-side checkbox alone never grants access.
- Paid course access is granted only by the signed Telegram payment webhook after matching invoice payload, buyer, XTR currency, amount and pending order. Client-side invoice status is not the authority.
- Paid lesson content URLs are returned only after the server confirms access; preview lessons can be exposed before purchase. Important: when an author supplies an ordinary public HTTPS URL, APPNEST cannot prevent that external host from being accessed or the URL being shared. Private paid materials need a private R2 object and an access-checked Worker delivery route; that upload/delivery flow is not yet implemented.
- Lesson completion is stored per enrollment and course progress is returned by the API.
- If a course uses a Telegram channel, creation verifies that the APPNEST bot is a channel administrator. After a verified payment, the server creates a per-user invite link with a one-member limit and a 24-hour expiry. No permanent shared channel link is used.
- Course payments create an immutable creator earnings ledger with gross Stars, platform commission and creator net Stars.
- Course and app creator earnings can be included in a payout request. A database uniqueness guard allows only one open payout request per creator, preventing concurrent duplicate claims. Payout requests are reviewed manually and the ledger can be marked paid/rejected by an administrator.
- Admin refund flow supports course Stars refunds through Telegram's `refundStarPayment`, revokes the stored personal invite when possible, closes enrollment and reverses the creator ledger status.
- Users can submit reports against published apps, published courses and approved reviews. Admins can triage, resolve or reject reports.
- New account registration requires an explicit acceptance checkbox. The accepted terms version and timestamp are stored.
- APK submission creates a security-review record. The record explicitly states when no malware scanner ran.

## Security boundaries and important limitations

- APK ZIP structure, manifest presence, SHA-256 and file integrity checks are **not antivirus scanning**. The current environment has no configured malware-scanning provider or API key. APK records therefore use `not_scanned`; APPNEST must not show a clean antivirus badge or promise virus-free files. The Mini App warns users before installation and provides a malware-report flow; a real scanner remains a release gate.
- Course channel invitations require the bot to remain an administrator with permission to create invite links. Telegram API failure leaves course material access tied to the verified enrollment but the invite is reported as unavailable and can be retried.
- Stars receipts and course access are server-authoritative. A browser callback alone never activates an enrollment.
- Creator earnings are an internal accounting ledger. The payout workflow is a manual request/review process; it does **not** automatically transfer Stars from the bot owner to another Telegram user. The administrator must only mark a request paid after an actual external settlement. Do not promise automatic withdrawals until a supported payout rail is implemented and tested.
- Legal acceptance is a platform record, not a blanket waiver of APPNEST's legal responsibilities. The final terms should receive legal review for the markets in which APPNEST operates.
- The migrations `20261204_stage6_creator_courses_safety.sql` and `20261204_stage6_payout_guard.sql` are applied to the isolated integration D1. The payout guard index exists, there were no duplicate open payout requests before it was added, and the existing user count remained 2. The Stage 6 Worker source is not deployed to the integration Worker yet; it is not deployed to production.
- Live Telegram Stars payment/refund, bot channel-admin permissions, real personal invite creation, real channel membership, Android Telegram WebView and Android Chrome acceptance remain separate external tests.

## Required acceptance

- [x] GitHub Actions run #816 succeeded: 101 Worker tests, 49 Python tests, syntax, integration Worker health, public API smoke and D1 migration smoke all passed.
- [x] Applied `20261204_stage6_creator_courses_safety.sql` and `20261204_stage6_payout_guard.sql` only to `appnest-integration-db`; all 8 new tables exist, both migration files are in `d1_migrations`, the unique payout index exists, `PRAGMA foreign_key_check` returned 0 rows, there were no duplicate open payout claims, and the user count stayed at 2.
- [ ] Create a course as a non-admin creator, add/edit/delete lessons, submit it, approve it as admin and confirm it appears in the public Academy.
- [ ] Verify free course access and progress.
- [ ] Run a real Telegram Stars paid-course purchase; verify no access before the signed webhook and access after it.
- [ ] Verify one-time invite creation for a test channel, member limit, expiry, retry after failure and revocation on refund.
- [ ] Verify duplicate webhook delivery cannot create duplicate ledger rows or duplicate payout balances.
- [x] Verify the D1 partial unique index rejects a second open payout request for the same creator.
- [ ] Exercise simultaneous payout API requests end-to-end under load.
- [ ] Verify real course Stars refund and enrollment revocation.
- [ ] Verify report submission and admin moderation with separate test accounts.
- [ ] Verify email, guest and Telegram first-access flows block until consent is checked and record the accepted terms version.
- [ ] Integrate and test an actual malware scanner before describing APKs as antivirus-scanned or malware-free.
- [ ] Test the full flow in Telegram Android WebView and Android Chrome.

Production Worker, production D1/R2, production Pages and `main` remain untouched. No live payment or real device acceptance is claimed by this source checkpoint.
