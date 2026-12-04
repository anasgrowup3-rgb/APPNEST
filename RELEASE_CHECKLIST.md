# APPNEST Release Checklist

This checklist is a release gate, not a statement that production is currently approved.

## Repository and CI

- [x] The reviewed source is synchronized from the latest `main` into the existing `feat/appnest-stable-api` branch.
- [x] PR #1 was merged into `main` on 2026-11-24; follow-up work stays on the existing feature branch pending separate review.
- [x] GitHub Actions passes JavaScript/Python syntax checks, Worker tests and SQLite migration/frontend acceptance tests for the synchronized branch.
- [ ] No secrets, local Wrangler files, test credentials or integration environment files are committed.

## Cloudflare isolation and data

- [x] Verify the test Worker is `appnest-integration-api`, bound to `appnest-integration-db` (D1 binding `DB`) and private `appnest-integration-files` (R2 binding `FILES`).
- [x] Confirm the R2 bucket has public access disabled and no public custom domain.
- [x] Reconcile D1 migration history with the already-present schema: 16 migration records, 69 tables, and zero foreign-key violations; no app/user rows were added.
- [ ] Run `cd worker && node --env-file=../.env.integration test/real-integration.mjs` with test-only credentials.
- [ ] Confirm real multipart create/part retry/complete/abort, object size, ZIP signature, server SHA-256, image media, and one-time APK ticket download.
- [ ] Confirm no test command targets the production Worker, Pages project, D1 or R2.

## Telegram

- [ ] Use a test bot token only in the private local environment or protected CI secrets.
- [ ] Confirm the bot is an administrator in both disposable test channels.
- [ ] Verify live `getChatMember` for joined-both, joined-one and joined-none test accounts in both `all` and `any` modes.
- [ ] Verify fail-closed behavior when Telegram is unavailable.
- [ ] Open the isolated Mini App from a real Telegram client and confirm the client-issued `Telegram.WebApp.initData` is accepted; synthetic HMAC test fixtures do not prove this.

## User interface

- [ ] Open the isolated Pages preview in Android Chrome at small and standard phone viewports.
- [ ] Open the same preview through Telegram WebView and check safe areas, theme, back navigation, modals, touch targets and keyboard behavior.
- [ ] Verify catalog, search, categories, details, media, versions, favorites, history, profile, feedback, notifications and subscription-gated downloads.
- [ ] Verify all admin panels and every visible control: apps, categories, versions, uploads, channels, campaigns, users, feedback, notifications, audit and analytics.
- [ ] Verify Russian, Tajik and English across static and dynamically rendered UI, including error and empty states.
- [ ] Verify multipart progress, retry on the same selected file, idempotent completion after a lost response, and expired-session recovery on a deliberately interrupted test upload.
- [ ] Verify categories created in the admin panel appear in the home/category filter UI and the admin activity log and daily download chart render correctly.

## Security and reliability

- [ ] Verify all admin routes reject missing/invalid Telegram auth and non-admin identities.
- [ ] Verify blocked users, rate limits, CORS origin restrictions and fail-closed Telegram membership checks.
- [ ] Verify cross-user upload-session access is denied.
- [ ] Verify arbitrary R2 keys and direct APK object paths are not publicly readable.
- [ ] Verify download tickets are short-lived and single-use.
- [ ] Verify request/file limits, content-type/signature checks, and server-computed SHA-256.
- [ ] Review logs and responses for tokens, secrets, internal stack traces or private object keys.
- [ ] Confirm APK validation is described as integrity/type checking only; it is not malware scanning or a safety verdict.

## Production authorization (separate approval required)

- [ ] Back up production D1 and document a rollback plan before any migration.
- [ ] Review the exact production bindings, Worker variables/secrets, allowed origin, Telegram bot and R2 privacy configuration.
- [ ] Obtain explicit user authorization before merging follow-up commits into `main` or deploying the production Worker/Pages site.
- [x] Production Worker, production D1/R2 and production Pages were not changed by this work.

## Current known limits

The branch preview is configured to call only the isolated integration Worker, not the production Worker. The real-service script still requires disposable Telegram channel/member fixtures for full live Telegram validation. Android Chrome and Telegram WebView acceptance require a real device/client. No malware scanning service is included.

## Stage 5 implementation checkpoint — Telegram, users and access

Implementation changes are committed on `feat/appnest-stable-api`; this section records source work separately from live acceptance.

- [x] Harden Telegram initData validation: HMAC, freshness, duplicate fields and positive Telegram user IDs.
- [x] Preserve hashed server sessions, expiry, logout invalidation, rate limits and server-side role checks.
- [x] Persist per-user theme preference alongside existing language preference.
- [x] Keep live getChatMember checks fail-closed and verify bot administrator status before enabling required channels.
- [x] Keep free/paid purchase entitlements and subscription checks on server-side download paths.
- [x] Add user-scoped notifications for purchases, course payments and published app versions, including deduplication/read state.
- [x] Track Telegram bot blocked/unblocked updates through my_chat_member.
- [x] Run the updated Worker and migration tests in GitHub Actions and inspect their logs (run #745: 94/94 Worker tests, 48 Python tests; all workflow steps successful).
- [ ] Test live Telegram initData, membership matrix and bot block/unblock with disposable test identities (the integration D1 currently has no required-channel fixtures; `BOT_TOKEN` secret binding exists but token validity has not been probed).
- [ ] Test Android Telegram WebView, Android Chrome and regular browser on real devices.
- [ ] Complete end-to-end user/admin interaction and security acceptance.

A source-level implementation checkbox does not mean the corresponding real Telegram or device acceptance item has passed.


### Stage 5 automated acceptance record — 2026-12-03

- [x] GitHub Actions run #745 succeeded on the current Stage 5 code checkpoint.
- [x] Worker tests: 94 passed, 0 failed.
- [x] Python migration/frontend/security tests: 48 passed.
- [x] Integration Worker health: D1 read-only query and R2 list passed.
- [x] Public integration API smoke: `/categories` and `/apps` returned valid responses.
- [x] Integration D1 schema reconciled with repository migrations 0014, 0015 and 0016; 72/72 expected application tables present; foreign-key check returned zero violations; existing user count remained 2; no user preferences or notifications were inserted.
- [x] New-version notification SQL query passed an integration D1 EXPLAIN check and includes paid purchasers as recipients.
- [ ] Live Telegram Bot API `getChatMember` test with disposable channel/member fixtures.
- [ ] Real Telegram Mini App initData and bot blocked/unblocked webhook test.
- [ ] Physical-device Telegram Android WebView and Android Chrome acceptance.

Important: the current Stage 5 Worker source has not been deployed to `appnest-integration-api`. The successful Worker health/API smoke steps test the existing isolated integration Worker and its D1/R2 bindings, while Stage 5 handler behavior is covered by the CI unit/regression suite. Production Worker, production D1/R2, production Pages and `main` remain untouched.

## Stage 6 — Courses, Creator Earnings and Trust (2026-12-04)

- [x] Added migration 0017 for course lessons, per-enrollment progress, creator revenue ledger, course commission settings, payout requests, legal consent, user content reports, APK security review records, private course invite metadata and payout/refund state.
- [x] Added creator-owned course drafts and author-only course editing, lesson create/edit/delete, and submission to admin moderation.
- [x] Added public course lesson access checks, preview-only access before purchase, progress tracking and purchase history.
- [x] Added signed-webhook course Stars creator ledger accounting, creator commission and idempotent payment linkage.
- [x] Added one-user, expiring Telegram channel invitations after confirmed paid enrollment; bot admin permission is checked during course setup.
- [x] Added course Stars refund handling, enrollment revocation and personal invite revocation attempt.
- [x] Added user content reports and admin moderation queue for apps, courses and approved reviews.
- [x] Added mandatory registration terms checkbox and versioned consent record.
- [x] Added APK security review queue records that explicitly report `not_scanned` when no antivirus scanner is configured.
- [x] Added developer payout requests and admin review states; balances are not represented as automatic Telegram Stars transfers.
- [x] Added a partial unique D1 index and atomic insert guard so a creator cannot open duplicate pending/approved payout requests.
- [x] Added Mini App course search/sort, author workspace, lesson/progress views, course purchase history, report form, admin complaint/payout/security review panels and success animation.
- [x] GitHub Actions run #816 passed after Stage 6 hardening: 101 Worker tests, 49 Python tests, Worker/Mini App syntax, isolated integration Worker health, public API smoke and D1 migration smoke.
- [x] Applied `20261204_stage6_creator_courses_safety.sql` and `20261204_stage6_payout_guard.sql` only to `appnest-integration-db`; 8 new tables present, migration ledger updated, payout unique index exists, no duplicate open claims, `PRAGMA foreign_key_check` returned 0 rows and existing user count stayed at 2.
- [ ] Real Telegram Stars purchase/refund and private invite creation/revocation not yet verified.
- [ ] Physical Android Telegram WebView/Chrome acceptance not yet verified.
- [ ] Actual malware scanner integration is not configured; no antivirus guarantee may be made.
- [ ] Automatic creator Stars transfer is not implemented; current payout flow is manual accounting/review only.

Stage 6 is **implemented in source and automated checks passed, but not yet fully accepted**. Migration 20261204 is applied only to integration D1. The new Worker source has not been deployed even to the integration Worker. Production Worker, D1/R2, Pages and `main` were not changed or deployed.


## Stage 6 — courses, creator economy and third-party content safety

Implementation is present in the existing Worker and Mini App. Keep implementation, automated acceptance and live-provider acceptance separate.

- [x] Separate course catalog and creator course workspace.
- [x] Course metadata, lesson management, free/paid pricing, Telegram channel access settings and creator enrollment review.
- [x] Telegram Stars invoice creation and server-side successful-payment verification before paid enrollment activation.
- [x] One-user Telegram invite links for paid course channel access; bot must be channel administrator.
- [x] Course purchase notifications, lesson progress and creator revenue ledger.
- [x] Creator payout requests and admin review; the system explicitly labels payout as manual and does not claim to transfer Stars to creator accounts.
- [x] Require an external transaction/reference ID before an admin can mark a creator payout as paid. The reference is retained in the moderator audit note.
- [x] APK submissions are held for review and marked `not_scanned` when no malware scanner is configured.
- [ ] Configure and test a real malware scanning provider. ZIP signature, file type and SHA-256 checks are integrity checks only, not malware detection. Until an external scanner has returned a clean verdict, do not describe an APK as virus-free.
- [ ] Verify creator Stars withdrawal/settlement path against the actual Telegram account and payout provider. APPNEST ledger balances are accounting records, not a Telegram Stars wallet or automatic transfer.
- [ ] Run real Telegram Stars purchases, duplicate webhook delivery, payment mismatch, failed payment and refund scenarios with disposable test accounts.
- [ ] Verify personal course invite creation, expiry, one-member limit, retry after Telegram API failure and removal/revocation behavior with a disposable test channel.
- [ ] Verify paid lesson content is served only to active paid enrollments; public external URLs must not be treated as private course files.
- [ ] Verify course creator/admin moderation, reports, user consent and all UI controls on Android Telegram WebView and Android Chrome.

### Stage 6 safety rule

A paid entitlement is created only from the server-verified Telegram `successful_payment` event. A failed or mismatched payment must not grant access. A course invite is a convenience for channel access, not proof of payment. APPNEST must never claim that third-party APKs are malware-free solely because their archive, file type or checksum passed validation.


## Stage 9 — Developer Analytics, Creator Rewards and notifications (2026-12-04)

Implementation checkpoint — source and automated CI only; this is not a live-provider or production acceptance statement.

- [x] Developer summary reports downloads and distinct users over 7 and 30 days using owned-app download events.
- [x] Pro analytics supports 3, 7, 14, 30 and 60-day windows; distinct audience totals are counted across all owned apps rather than summed per-app (avoids double counting).
- [x] Reports include app, category, daily download/unique-user trends and published version inventory.
- [x] New download tickets capture the exact currently served APK version; successful downloads persist that version ID for future version-level counts.
- [x] Historical downloads with no version ID are not backfilled or guessed; they remain unassigned.
- [x] Creator Rewards retain the 500 / 2,000 / 5,000 / 10,000 / 25,000 view tiers and 3 / 7 / 14 / 30 / 60-day rewards.
- [x] Creator submissions validate app ownership/publication, platform domain, HTTPS URL, reject embedded credentials, normalize common tracking parameters, enforce a daily submission limit and rely on a globally unique video URL plus one pending request per app.
- [x] Only moderator-entered verified views determine reward duration; verified views cannot exceed the creator's claim.
- [x] Added immutable moderator decision history and user notifications for received, approved and rejected reward applications.
- [x] Existing user notifications for confirmed purchases and new app versions remain in place.
- [x] Refreshed Mini App visual hierarchy, cards, controls, responsive spacing and navigation surfaces while preserving existing page IDs and event hooks.
- [ ] Verify external TikTok / YouTube / Instagram view counts manually or via an approved platform API; APPNEST does not fabricate or automatically infer views.
- [ ] Verify notification delivery and the full analytics/rewards flows in the real Telegram Android WebView.
- [x] Applied 20261204_stage6_ton_payouts.sql, its two follow-up migrations, 20261204_stage8_ad_reports.sql and 20261204_stage9_developer_analytics_rewards.sql only to appnest-integration-db on 2026-12-04; no production migration was run.
- [ ] Verify version-level counters after real version-tagged APK downloads; earlier history remains unassigned by design.
- [x] Verified the isolated D1 version_id columns, foreign-key relationship and ticket/download write-read path with a disposable fixture; the fixture was removed. This is a database-level test, not a real Worker APK download.



## Stage 10 — Integration, Security and Release Readiness (2026-12-04)

### Verified on isolated infrastructure

- [x] Confirmed appnest-integration-api, appnest-integration-db and appnest-integration-files exist in the connected Cloudflare account.
- [x] Confirmed the integration Worker has DB bound to appnest-integration-db and FILES bound to appnest-integration-files; BOT_TOKEN is configured as a secret binding.
- [x] GitHub Actions run #949 for commit fc98cd660ced6f82749548c11d92bfd8c0c648fd completed successfully.
- [x] CI performed a real HTTPS health request to the isolated integration Worker. Its read-only D1 query and R2 list probes both passed.
- [x] CI performed real public API smoke requests to /api/categories and /api/apps, checked HTTP 200, JSON success and CORS for the preview origin.
- [x] Applied the five pending isolated D1 migrations: Stage 6 TON payout schema and follow-ups, Stage 8 ad reports, and Stage 9 developer analytics/reward reviews.
- [x] D1 migration ledger now contains 26 entries. The new version-tracking columns and indexes are present.
- [x] A disposable D1 fixture verified that a download ticket and download event can both reference the exact APK version. The fixture was deleted afterwards.
- [x] PRAGMA foreign_key_check returned zero rows after migration and fixture cleanup.
- [x] R2 control-plane probe successfully uploaded, read and deleted a disposable object in appnest-integration-files; a subsequent GET returned 404.
- [x] Latest verified CI passed 116 Worker tests and 54 Python tests; dependency installation and `npm audit --audit-level=high` completed with 0 vulnerabilities.
- [x] Replaced the legacy appnest-web.anas-grow-up-3.workers.dev Telegram menu-button target in Worker source with the stable Pages URL https://appnest-ekd.pages.dev/; removed the legacy origin from the Worker CORS allowlist and added a regression test.
- [x] Updated legacy immutable Pages URL normalization in main.py to resolve to the stable production Pages domain. The Python polling entrypoint remains intentionally disabled because the live bot is Worker-webhook based.

### Verified UI and dependency follow-up — 2026-12-04

- [x] Replace the previous green/mixed visual refresh with a single Soft 3D Neumorphism × Claymorphism system using the graphite/lavender palette; remove the user theme switch and obsolete theme controller.
- [x] Remove obsolete hero-orb, decorative star/symbol artwork and colored category glyphs; use consistent SVG line icons for navigation, categories and empty states.
- [x] Remove obsolete visual override layers from the base stylesheet; keep reduced-motion support, mobile safe areas, tactile button states and semantic status colors.
- [x] Static frontend/Worker route comparison found 92 frontend API request paths and no unmatched Worker route patterns.
- [x] Cloudflare Pages preview deployment for the updated branch succeeded. Preview deployment is not production publication.
- [x] Replace dependency lockfile with patched versions; 116 Worker tests, 54 Python tests and high-severity npm audit all pass.
- [ ] Visual acceptance on a physical Android device and inside Telegram WebView remains pending; no screenshot/manual visual sign-off is claimed.

### Not yet verified — do not mark as release-ready

- [ ] Run the full real integration harness with a dedicated test bot, separate disposable Telegram users and dedicated test channels.
- [ ] Verify actual Worker-bound R2 multipart create/part/complete/abort/retry flows, APK SHA-256 validation and private-object delivery. The direct R2 control-plane probe above is not a multipart Worker test.
- [ ] Verify real Telegram Stars invoices, pre_checkout_query, successful_payment, duplicate webhook delivery, mismatched amounts/users, cancellation and refund using a dedicated test bot/account. Current 116 Worker tests are automated tests, not real purchases.
- [ ] Verify initData age limits and replay/ticket replay against the deployed current Worker with real Telegram-signed test data.
- [ ] Verify cross-user APK access denial and R2 object privacy through the live Worker endpoints.
- [ ] Complete manual click-through of every user/admin button, form, navigation route, loading/error/empty state and purchase/download flow in Telegram Android WebView and Android Chrome.
- [ ] Verify notification delivery and external creator-view evidence against actual TikTok/YouTube/Instagram accounts or approved platform APIs.
- [ ] Verify real Android low-memory behavior, reduced-motion behavior, performance and browser console errors.
- [ ] Replace the deployed integration Worker source before testing Stage 9/paid-app/course flows. Read-only inspection of its deployed script shows it lacks the version_id download write, Stage 9 developer analytics route, paid-app purchase gate and course-lesson route, and still contains the legacy appnest-web menu URL. Its BOT_TOKEN secret identity cannot be verified from Cloudflare metadata, so do not overwrite bindings or call Telegram until a dedicated test-bot identity is confirmed.
- [ ] Deploy the Worker source update and invoke the authenticated /admin/telegram/menu-button action before claiming the live Telegram menu button has changed. The source fix alone does not update Telegram's already-stored menu button.
- [x] Resolve dependency advisories: Wrangler 4.171.0, Miniflare 5.20261201.0-beta, ws 8.23.1 and Zod 4.6.7 are locked; `npm audit` reports 0 vulnerabilities and TON wallet proof tests pass.

### Release and production boundary

- The current branch's Pages preview deployment succeeded, but the canonical production Pages deployment still points to the older main deployment.
- Production Worker appnest-api, production D1 appnest-db and production R2 appnest-files were not changed. Read-only inspection also shows the deployed production Worker is behind the current branch: it lacks the paid-app purchase gate, course-lesson route and Stage 9 version_id analytics write, and still contains the legacy menu URL. A Pages-only 2.0 deployment would therefore not be a complete release.
- No production migration, production Worker deployment, production Pages deployment, bot webhook change or live Telegram menu-button update was performed during this audit.
- The active bot is Worker-webhook based. The legacy Python entrypoint explicitly refuses to start a competing polling process. Its source can be corrected here, but changing a stored Telegram menu button requires the authenticated Worker action after deployment.
- Do not delete the old Worker, production database, APK objects or historical user records as part of a Mini App version replacement. Retire old entry points only after the new production release is accepted and the live bot has been switched.

**Stage 10 status: partially verified, not release-ready.** Isolated D1/R2 connectivity, migration integrity, R2 object lifecycle, CI and public API smoke checks have passed. Real Telegram Stars, live multipart Worker uploads, full security abuse scenarios, physical Telegram WebView acceptance and the live bot menu-button switch remain unverified.
