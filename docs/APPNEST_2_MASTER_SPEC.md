# APPNEST 2.0 — Stage 1 Audit and Product Specification

**Audit date:** 2026-12-03  
**Repository:** `anasgrowup3-rgb/APPNEST`  
**Audited implementation branch:** `feat/appnest-stable-api`  
**Branch HEAD before this audit document:** `8233bf7e14d5bde37d6ece25883157333c9f6354`  
**Scope:** Stage 1 (10/10 tasks). This is an implementation inventory and acceptance specification, not a claim that all listed features are finished.

## 1. Executive decision

Use `feat/appnest-stable-api` as the working baseline for the next phases, subject to normal code review and tests. At audit time it was 193 commits ahead of `main` and 0 commits behind it. Its latest observed GitHub Actions validation run (run `47038443497`, commit `8233bf7`) completed successfully.

Do not base new work on `appnest-rebuild-v2`: it has diverged from `main` (19 commits ahead, 116 behind) and contains a separate older rebuild direction. `work/audit-stages-1-3` is also divergent (25 ahead, 99 behind). `release/appnest-full-build` is 130 commits behind `main`. These branches may contain useful historical ideas, but are not the current source of truth.

There is one open Draft PR, **#24 — “Add per-app subscription and rewarded-ad access gates”**, on branch `feature/per-app-rewarded-access`. It adds Monetag integration and migration `0006_per_app_rewarded_access.sql`. Monetag was explicitly rejected by the product owner in prior requirements; do not merge this PR or enable Monetag. If per-app subscription gates remain a product requirement, review and implement that part independently without the rejected advertising provider.

The current implementation is a substantial APPNEST v1 foundation, not yet the requested complete APPNEST 2.0. In particular, **paid APK purchases using Telegram Stars are not implemented in the audited branch**. Course Stars payments and APPNEST Pro / promotion Stars flows exist in source, but do not substitute for paid-APK purchase entitlements.

## 2. Repository and architecture inventory

### Current baseline

- Mini App: `miniapp/index.html`, `miniapp/style.css`, `miniapp/admin.css`, `miniapp/script.js` (static HTML/CSS and Vanilla JS).
- API and Telegram webhook: `worker/src/index.js` (Cloudflare Worker).
- D1 schema: `worker/migrations/*.sql`.
- Object storage: Cloudflare R2 through Worker binding `FILES`.
- Database: Cloudflare D1 through Worker binding `DB`.
- Telegram: Worker webhook handles bot updates, Mini App authentication, channel membership and payment events.
- `main.py`: legacy Python bot code remains in the repository, but its direct entry point deliberately exits with a message that the live bot is hosted by the Worker webhook. Do not start it as a competing long-polling bot.
- Tests: Node Worker tests, Python frontend/bot/migration tests, and a separate real-integration harness.
- CI: `.github/workflows/appnest-validation.yml` and `.github/workflows/appnest-rebuild-check.yml`.

The audited tree has 54 Git tree entries, including 15 SQL migration files. The numbered sequence has a gap at `0006`: that migration is only in the separate open PR #24, not in the selected baseline. Later migrations `0007`–`0013` and date-stamped migrations are present. Do not create or replay migrations merely to fill a filename gap; reconcile schema intent first.

### Existing infrastructure names documented by the project

- Production: Worker `appnest-api`, D1 `appnest-db`, R2 `appnest-files`, Pages frontend `appnest`.
- Isolated integration: Worker `appnest-integration-api`, D1 `appnest-integration-db`, R2 `appnest-integration-files`.

The current CI job reached the integration Worker health endpoint and verified its read-only D1 and R2 checks, then exercised public categories/apps endpoints. This is evidence that the integration health path was working during that CI run. It is not a production health check and does not prove live Telegram payment or Android WebView behavior. No production resource was changed during this Stage 1 audit.

## 3. Feature inventory and status

Status vocabulary:
- **Source present:** implementation is visible in the audited source.
- **CI-checked:** automated checks pass in the current branch; scope is limited to the checks described.
- **Integration harness exists:** real test procedure is coded but still needs configured dedicated test identities/secrets and an executed result.
- **Not implemented / not evidenced:** no complete implementation was found in the audited branch.
- **Needs product/UX acceptance:** source exists, but actual rendered user flow and every control still require manual/device acceptance.

| Area | Existing implementation found | Stage 1 assessment |
|---|---|---|
| Home/catalogue | Home, popular/recent lists, categories, search, app details, recommendations, pagination/load-more logic | Source present; visual and interaction acceptance still required |
| User accounts | Guest/register/login, server sessions, Telegram auth path, profile, language persistence, logout | Source present; Telegram WebView and full auth abuse tests required |
| Favorites/history | Favorite routes, download history and app details | Source present; end-to-end user acceptance required |
| Feedback/notifications | User feedback, notification list/read state, admin management routes | Source present; full admin moderation and delivery semantics require verification |
| APK publishing | Admin upload sessions, multipart parts, completion/abort, APK/media types, version rows | Source present; isolated real R2 harness covers multipart and ticket paths |
| APK integrity | ZIP signature checks, server-side SHA-256, file-size validation | Source present; integrity checks do not constitute malware scanning or legal review |
| APK access | Private R2 streaming through Worker, short-lived single-use download tickets, subscription check | Source present; real Telegram membership matrix is in harness |
| App version history | Version route and D1 version records | Source present; release notes UX and update path require acceptance |
| Admin | Server-side admin checks, app/category/channel/ad/upload/user/feedback/notification/payment/course/reward/analytics-related routes | Broad API surface; current HTML's primary admin navigation is only Apps, Feedback and Statistics, with other panels rendered through secondary controls. Every panel/control must be verified |
| Telegram membership | `getChatMember`, all/any mode, fail-closed behavior on Telegram failure | Source and unit tests present; live Telegram matrix requires dedicated test accounts/channels |
| Telegram bot | Worker webhook, menu commands, Mini App launch, pre-checkout and successful-payment update handling | Source present; `main.py` is not the active long-polling runtime |
| Ads | Campaign CRUD, active campaign display, impression/click events and per-user frequency cap | Source present; analytics/cap integration acceptance required |
| Sponsor campaigns | Unique one-use invite links, membership attribution forwarding, campaign/member records, manual settlement status | Source present; bot must be admin in sponsor channel; attribution is limited to APPNEST-issued links |
| Growth/referrals | Referral code/claim, recommendations, in-app campaigns, partner pipeline | Source present; no cash reward or automatic external outreach promised |
| Promotion engine | Admin queue, preview, channel verification, scheduled posting logic, bounded retry/uncertain state | Source present; publishing disabled by default and requires real Telegram channel validation |
| Developer analytics | Download/user totals and 7/30-day summary endpoints | Source present; only real recorded events may be shown |
| Creator Rewards | Submission workflow and tiers exposed by source: 500/3 days, 2,000/7 days, 5,000/14 days, 10,000/30 days, 25,000/60 days | Submission/review foundation exists; eligibility evidence, fraud controls, reward fulfilment and complete UI need further verification |
| Courses | Course catalogue, enrollments, admin course/enrollment routes, `price_stars`, XTR course-payment table and payment handlers | Course Stars source exists; real Telegram checkout test is absent from the current real-integration harness |
| Course Telegram access | Course content URL and enrollment state are present | Personalized course-channel invite/access lifecycle was not evidenced. Sponsor invite-link code is not course access |
| APPNEST Pro | Telegram Stars products/invoices, pre-checkout and successful-payment processing, entitlements/history/refund path | Source present; real Stars checkout/refund acceptance remains outstanding |
| Paid promotions | Stars promotion products/payment records and admin handling | Source present; separate from paid app downloads |
| Paid APK marketplace | Publisher-set app price in Stars, app purchase invoice, verified receipt, purchase entitlement, protected APK release after payment | **Not implemented / not evidenced** |
| Localization | RU/TJ/EN dictionaries and language persistence | Foundation present; complete coverage of dynamic content, errors and admin UI not proven |
| UI design | Existing lime/neutral visual system and responsive CSS | Existing UI is not the new APPNEST 2.0 design; Stage 2 must establish a distinct design system |
| Tests | Worker tests, Python security/frontend/migration tests, integration harness | CI green; test coverage does not equal full product acceptance |

## 4. Existing user and admin scenarios

### User scenarios already represented in source

1. Open the Mini App from Telegram or browser-compatible entry.
2. Create/restore a guest or standalone account; use Telegram identity where available.
3. Browse home, categories and catalogue; search and open app details.
4. Save favorites and view download history.
5. Submit feedback and view notifications.
6. View course catalogue; enroll free or start a paid course Stars flow.
7. View developer analytics and submit Creator Rewards / promotion requests where eligible.
8. Request an APK download; Worker checks account, app publication state and configured subscription rules before issuing a short-lived ticket and streaming from private R2.

### Admin scenarios represented in source

1. Authenticate through admin auth paths and server-side authorization.
2. View overview/analytics/diagnostics.
3. Manage apps, categories, uploads/media and app versions.
4. Manage required channels and subscription mode.
5. Manage ads, sponsor campaigns, notifications and feedback.
6. Review courses, enrollments, Creator Rewards, developer plans and promotions.
7. Manage APPNEST Pro / payment products and inspect payment records.
8. Verify promotion channel and control the scheduled posting queue.
9. Inspect audit and user-management routes.

These are route/source inventories, not proof that every visible button completes its intended workflow. Phase 3 onward must map every rendered control to a real action and verify loading, empty, success, retry and error states.

## 5. Payment and entitlement rules for APPNEST 2.0

### Paid APKs — required new capability

- Publisher selects Free or Paid during publication and sets a whole-number price in Telegram Stars.
- Store price, currency, publication state and price history server-side.
- Buyer sees Free or the exact Stars price.
- Create a Telegram invoice using currency `XTR`; validate amount and product on the server.
- Answer `pre_checkout_query` within Telegram's deadline.
- Grant no access based on button clicks, invoice opening, client callback or redirect.
- Verify authenticated Telegram `successful_payment` update, Telegram user, payload, product/app, amount, currency and unique charge ID.
- Process payment idempotently; duplicate updates cannot grant twice.
- Create durable app-purchase entitlement only after successful verification.
- Only then issue a short-lived, user-bound, app/version-scoped download ticket.
- Keep APK objects private in R2; never expose permanent public object URLs.
- Provide purchase history, failure/cancel/timeout/retry handling, support and Stars refund handling.
- Existing paid purchases remain valid after publisher price changes unless a documented refund/revocation rule applies.

Required new schema/API concepts (names are proposals, not existing tables): app price fields; `appnest_app_purchases`; invoice payload and XTR amount; unique Telegram charge ID; purchase status; entitlement and audit record; buyer-scoped download authorization. Design migration additively and test on integration D1 first.

### Paid courses — existing foundation, incomplete acceptance

Course XTR payment schema exists in `20261202_course_stars.sql`. Keep the same server-side verification and idempotency requirements. Add/verify a unique, user-bound Telegram channel invite, expiry/revocation and membership lifecycle only if the bot has the necessary channel permissions. Do not confuse sponsor CPA invite links with course enrollment access. Refund and revoked-access behavior must be specified and tested.

### Other Stars products

APPNEST Pro and paid promotions are separate products. Their records and entitlements must never be mistaken for an APK or course purchase.

## 6. Data model and migration map

The current migration set includes:
- Core catalogue, users, categories, favorites, downloads, feedback, notifications, required channels, settings and audit.
- Upload sessions/parts, ad frequency, download tokens and standalone account/session tables.
- Admin recovery codes.
- Sponsor campaign, invite, member, event and webhook-update tables.
- App promotion and developer plan tables.
- Course, enrollment and Creator Rewards submission tables.
- Promotion queue/settings.
- Referral, growth campaign/event and partner tables.
- Pro product/payment/entitlement and analytics snapshot tables.
- Promotion product/payment tables.
- Course Stars payment table.
- Page-visit analytics table.

Important compatibility rule: the product master plan documents legacy production tables whose schema differs from the APPNEST `appnest_*` tables and notes that production D1 has no `d1_migrations` ledger. Never replay the complete migration folder against production. Before any production schema operation, inspect actual table definitions, make a backup, compare schema and get explicit approval.

## 7. API surface map

The Worker currently has route groups for:
- Authentication: guest/register/login/admin Telegram/admin recovery/logout.
- Telegram: webhook, payment pre-checkout, payment webhook, sponsor event webhook.
- Public data: health, categories, apps, app details, media, ads, sponsors, courses, subscription status.
- User: profile, favorites, download tickets/download, feedback, notifications, analytics visits, growth/referrals.
- Payments: products, trial, create, cancel, status.
- Developer: apps, promotions, plans, analytics, Creator Rewards.
- Admin: overview/analytics, payments/products, growth/campaigns/partners, subscriptions, recovery, diagnostics, Telegram menu button, categories, uploads, apps/versions, channels, ads, promotions, courses/enrollments, Creator Rewards, developer plans, sponsors, notifications, feedback, users and audit.

The Worker source has roughly 99 distinct literal route conditions/prefixes; that is not the same as 99 independent fully-tested endpoints. A static frontend/API contract test exists, but dynamic route parameters and actual browser event paths need runtime coverage.

## 8. Known risks, contradictions and unresolved decisions

1. **Paid APKs are missing.** Do not treat course Stars or Pro Stars as proof of paid APK capability.
2. **Course channel access is unproven.** A course payment record exists, but the personalized course invite and revoke lifecycle were not found in the audited route implementation.
3. **PR #24 is not approved.** It adds Monetag, which is not accepted. Its migration 0006 is absent from the selected branch; do not merge it as-is.
4. **Old documentation is stale.** `PRODUCT_MASTER_PLAN.md` was last updated 2026-11-27 and contains unchecked tasks and earlier resource/PR state. Some setup docs still describe legacy Python long-polling behavior, while current `main.py` explicitly disables that runtime and Worker webhook is active. Reconcile documentation in later implementation phases.
5. **Real Stars tests are missing from the real-integration harness.** That harness currently covers D1, R2, uploads, downloads, membership, ads, feedback, notifications and analytics; it does not exercise Stars invoices, course payments, app purchases or refunds.
6. **Telegram real acceptance is gated.** Dedicated test bot/account/channel permissions and secret configuration are needed for live `getChatMember` and real Telegram flows.
7. **UI completeness is unproven.** The main admin HTML exposes three primary tabs (Apps, Feedback, Statistics), while the Worker supports many more admin domains. Secondary panels/navigation must be audited and made discoverable.
8. **Dynamic upload markup repeats the IDs `uploadProgress` and `uploadStatus` in the JavaScript source.** This may be safe if only one form is mounted at a time, but must be checked in the rendered DOM.
9. **No malware verdict is provided by ZIP signature or SHA-256.** APK provenance, package metadata, signing identity, permissions, licensing and redistribution rights require separate review.
10. **Analytics must remain honest.** Empty datasets should render a meaningful zero/empty state, never fabricated users, downloads, ratings, rewards or revenue.
11. **Cloudflare quota limits and billing state must be checked against the actual account before any scaling promise.** No paid plan or new resource is authorized by this audit.

## 9. APPNEST 2.0 functional acceptance specification

A feature is complete only when all applicable layers pass: UI interaction, Worker authorization/validation, D1 persistence, R2 object lifecycle, Telegram behavior, localization, mobile/WebView rendering, automated regression tests and documented recovery behavior.

### User product
- Home: verified featured/popular/new content; real zero/empty state; no invented listings.
- Catalogue: category/search/sort/pagination; no duplicate results; clear no-result/error/retry states.
- App detail: verified publisher, package, version, size, Android minimum, permissions, screenshots, changelog, source/licence and release history.
- Free download: account and configured policy checks, private R2, one-time/short-lived ticket, digest and history.
- Paid download: invoice → Telegram confirmation → durable entitlement → protected download; every failure path denies access.
- Personal area: profile, language, favorites, history, notifications, feedback and clear auth state.
- Courses: free/paid enrolment, verified Stars receipt, protected course material/channel access, progress and refund/revoke behavior.

### Developer product
- Create/manage developer identity and owned apps.
- Publish free or Stars-priced APK; resumable APK/media upload; metadata and version history.
- See truthful downloads/users/dynamics, app-level reports and Creator Rewards eligibility.
- Submit Creator Rewards evidence; anti-fraud, moderation, decision history and reward fulfilment must be explicit.
- Request paid placements; payment and approval states are separate and auditable.

### Admin product
- Dashboard with real totals and clear empty/error states.
- App/category/version/media moderation and publication.
- User, channel and subscription-rule management.
- Ads/campaigns, frequency caps, sponsors and partner pipeline.
- Courses, enrollments, Creator Rewards, promotions and payment/refund support.
- Notifications, feedback, complaints, analytics, audit log, settings and diagnostics.
- Every visible action must have server authorization, validation, confirmation for destructive operations, loading/success/error feedback and audit trail.

### Platform-wide
- RU/TJ/EN complete for static and dynamic UI, validation and errors.
- Responsive Android layout and Telegram WebView safe areas, back navigation, keyboard and theme handling.
- Accessible semantic controls, visible focus, sufficient contrast and reduced-motion support.
- Secure secrets, origin allowlist, server-side roles, parameterized SQL, rate limits, private R2, expiring tickets and idempotent payment events.
- Tests distinguish unit/mocked, integration against isolated Cloudflare resources, live Telegram tests and production checks. Never label one category as another.

## 10. Stage 1 completion checklist and handoff

- [x] Inspected repository history, branches, active PR and latest commit.
- [x] Inventoried frontend, Worker, D1 migrations, R2 bindings/configuration, Telegram integration, tests and CI.
- [x] Identified the separate Monetag PR and rejected it as-is.
- [x] Classified existing features as source-present, CI-checked, integration-harness-only, missing or requiring device acceptance.
- [x] Mapped user and admin scenarios.
- [x] Recorded courses, Creator Rewards, developer analytics, ads, sponsorship, promotions and Stars scope.
- [x] Identified stale URLs/docs and migration-history discrepancy.
- [x] Mapped current D1 schema domains and API route groups.
- [x] Produced APPNEST 2.0 feature and acceptance specification.
- [ ] Stage 2 design system and architecture redesign — intentionally not part of Stage 1.

**Next phase entry rule:** Stage 2 must create a genuinely new visual system (no purple), screen map, responsive/mobile/Telegram WebView rules, design tokens and reusable Vanilla JS/CSS components. Do not begin paid-APK implementation until the purchase/entitlement schema and payment state machine in this specification are reflected in the architecture.


---

# Supplemental audit — history, route collisions, URLs and complete resource registry

**Supplemental verification:** 2026-12-03  
**Audited revision:** `7926893791363ce099403bc516c8945bf84585f1`  
This supplement corrects the initial audit checklist where repository evidence was not yet explicit enough. It is part of Stage 1; it does not claim to complete implementation work.

## A. Historical development and stages 0–12

The repository currently exposes 32 branches and pull requests #1–#28. The current selected implementation branch is `feat/appnest-stable-api`; its HEAD is the audited revision above. The GitHub PR history is the reliable reconstructable development record available in this repository.

### PR timeline recovered from GitHub

| PR | Historical scope | State |
|---|---|---|
| #1 | Authenticated catalogue, admin and resumable uploads | Closed |
| #2 | Standalone and guest accounts | Closed |
| #3 | Secure admin recovery, direct access and Telegram diagnostics | Closed |
| #4 | Admin control for subscription enforcement | Closed |
| #5 | Direct root-admin recovery entry | Closed |
| #6 | Secure Telegram root-admin sign-in | Closed |
| #7 | Admin sign-in entry in profile | Closed |
| #8 | Telegram retry handling and product-plan updates | Closed |
| #9 | Isolated integration preflight | Closed |
| #10 | Storage-only integration test mode | Closed |
| #11 | Tested Mini App frontend rebuild | Closed |
| #12 | CI validation on main and Worker tests | Closed |
| #13 | Admin sessions, downloads and upload authorization | Closed |
| #14 | Admin user-ID validation | Closed |
| #15 | Accurate 404 handling for admin mutations | Closed |
| #16–17 | Verify Telegram channel permissions before enabling subscription gates | Closed |
| #18 | Authenticated admin dashboard API smoke tests | Closed |
| #19 | Admin category/channel missing-record handling | Closed |
| #20 | Resilient admin workspace rebuild | Closed |
| #21–23 | Category icon rendering, layout and cache fixes | Closed |
| #24 | Per-app subscription and rewarded-ad gates; introduces Monetag and migration 0006 | **Open Draft — do not merge as-is** |
| #25–26 | Sponsor campaigns and subscriber attribution | Closed |
| #27 | Audit, developer analytics, courses and Creator Rewards | Closed |
| #28 | Growth, analytics, autopilot and Stars | Closed |

### What can and cannot be claimed about stages 0–12

- The current branch contains no canonical stage-by-stage archive or index that maps every historical commit/PR to the user's exact numbered stages 0–12.
- `docs/PRODUCT_MASTER_PLAN.md`, `docs/stage3-analytics-stars.md`, and the PR history preserve product and implementation milestones, but do not provide a complete authoritative stage 0–12 completion ledger.
- Therefore, this audit reconstructs the verifiable history from branches, PRs, commits, source and migrations; it does **not** invent missing stage numbers or claim that all historical stage checklists were recovered verbatim.
- Stage 3's old document says a Python long-polling bot should process payment events. The current `main.py` explicitly disables that runtime and the current Worker handles webhook updates. The old bot-operating instructions are stale and must not be followed.
- PR #27 and #28 are closed, and their relevant source/migrations are present in the audited branch. This establishes source integration, not real-world payment or production acceptance.

## B. Route and handler collision audit

A static scan of `worker/src/index.js` found **122 route-condition statements and 118 distinct exact method/operator/path-prefix signatures**. Most repeated path strings are intentional because the same resource supports different HTTP methods or different suffixes.

Four repeated prefix+method patterns were inspected:
- `POST /sponsors/*`: separate `/view`, `/click` and `/join` suffix checks; not the same endpoint.
- `POST /apps/*`: separate `/download-ticket` and `/download` suffix checks; not the same endpoint.
- `POST /admin/promotion/queue/*`: separate `/resolve` and `/retry` suffix checks; not the same endpoint.
- `PATCH /admin/feedback/*`: **actual duplicate handler collision** at source lines 1738 and 1963.

### Confirmed defect: duplicate feedback PATCH handler

The earlier handler at approximately line 1738 accepts statuses `open`, `resolved`, and `rejected`, then writes a basic audit event. A second handler at approximately line 1963 matches the same `path.startsWith("/admin/feedback/") && method === "PATCH"` condition, but accepts only `open` and `resolved` and writes a different audit record shape. Because the earlier condition returns first, the later handler is unreachable. This is a real duplicate, not a false positive from different HTTP verbs.

**Classification:** broken/duplicated backend handler; preserve one canonical implementation and add regression tests in the implementation phase. No code was changed during this audit.

Other duplicate-looking conditions are not automatically defects: `GET` and `PATCH /me`, `GET` and `POST /developer/promotions`, or `GET` and `PUT /admin/autopilot/settings` are distinct method contracts. Route-prefix scans alone must not be used to delete them.

## C. Hard-coded, legacy and placeholder URL inventory

| Location | URL/reference | Assessment |
|---|---|---|
| `miniapp/index.html` meta `appnest-api-base` | `https://appnest-integration-api.anas-grow-up-3.workers.dev/api` | **High-risk environment coupling.** The checked-in frontend defaults to the integration Worker. Verify the actual served HTML and configure the API base per environment before any release. Never let production frontend silently call integration data. |
| `miniapp/script.js` fallback | Same integration Worker URL | Same risk remains even if the HTML meta tag is removed; replace with an explicit environment-safe configuration in a later implementation phase. |
| `worker/src/index.js` | `https://appnest-api.anas-grow-up-3.workers.dev/api` | Production Worker absolute reference used in a Telegram webhook/menu-related integration path; confirm it is the intended current canonical hostname before changing. |
| `worker/src/index.js` | `https://appnest-ekd.pages.dev` | Legacy Pages frontend reference, including referral/deep-link construction; verify current ownership and redirect behavior. |
| `worker/src/index.js` | `https://appnest-web.anas-grow-up-3.workers.dev/` | Older frontend Worker reference; verify whether it is still live or obsolete. |
| Source/docs/examples | `https://t.me/username`, `https://t.me/...`, `https://example.com`, `https://...` | Placeholders/examples, not valid production destinations. Ensure they cannot be published as real channel or app links. |
| Source compatibility | `http://t.me/`, `https://telegram.me/` | Legacy Telegram URL forms accepted by parsing/normalization logic; not necessarily broken, but canonical output should use HTTPS `t.me`. |

No live URL was opened or changed as part of this static repository audit. The current validity/ownership of old Pages and Worker hostnames remains an external deployment check.

## D. D1 table and migration registry

The migration directory contains 15 files: numbered migrations 0001–0005, 0007–0013, plus three date-stamped migrations. There is no 0006 in the selected branch. Migration 0006 exists only in the separate open PR #24 and is coupled to the rejected Monetag implementation; do not cherry-pick or replay it without redesign.

### Legacy/base schema and compatibility copies

- Legacy/base entities in 0001: `users`, `categories`, `apps`, `app_versions`, `favorites`, `downloads`, `feedback`, `notifications`, `required_channels`, `settings`, `ad_campaigns`, `admin_audit`, `rate_limits`.
- Upload/ads/access entities in 0002: `upload_sessions`, `upload_parts`, `ad_frequency`, `download_tokens`.
- Production-compatible APPNEST namespace in 0003: `appnest_categories`, `appnest_apps`, `appnest_app_versions`, `appnest_favorites`, `appnest_downloads`, `appnest_feedback`, `appnest_notifications`, `appnest_required_channels`, `appnest_settings`, `appnest_ad_campaigns`, `appnest_admin_audit`, `appnest_rate_limits`, `appnest_upload_sessions`, `appnest_upload_parts`, `appnest_ad_frequency`, `appnest_download_tokens`.
- Identity/admin: `appnest_credentials`, `appnest_auth_sessions`, `appnest_admins` (0004), `appnest_admin_recovery_codes` (0005).
- Sponsor marketplace: `appnest_sponsor_campaigns`, `appnest_sponsor_invites`, `appnest_sponsor_members`, `appnest_sponsor_events`, `appnest_sponsor_webhook_updates` (0007).
- Developer monetization: `appnest_app_promotions`, `appnest_developer_plan_requests` (0008).
- Learning and rewards: `appnest_courses`, `appnest_course_enrollments`, `appnest_creator_reward_submissions` (0009).
- Promotion publishing: `appnest_promotion_settings`, `appnest_promotion_queue` (0010).
- Growth/referrals: `appnest_referral_codes`, `appnest_referral_attributions`, `appnest_growth_campaigns`, `appnest_growth_events`, `appnest_growth_partners` (0011).
- Pro/payments/analytics/autopilot: `appnest_pro_products`, `appnest_pro_payments`, `appnest_pro_entitlements`, `appnest_payment_webhook_updates`, `appnest_analytics_daily`, `appnest_autopilot_settings`, `appnest_autopilot_recommendations` (0012).
- Platform metadata: 0013 adds the `idx_appnest_apps_platforms` index.
- Course Stars: `appnest_course_payments` (20261202_course_stars.sql).
- Page analytics: `appnest_page_visits` (20261202_page_visits.sql).
- Promotion Stars: `appnest_promotion_products`, `appnest_promotion_payments` (20261202_promotion_stars.sql).

The legacy and `appnest_*` tables are parallel compatibility/data domains, not proof that the Worker writes to both. The audited Worker predominantly uses the `appnest_*` entities. Do not drop or consolidate the legacy tables until production usage and foreign keys are proven.

**Missing schema for requested capability:** no paid-APK purchase/entitlement table was found. Course Stars and Pro/promotion payments are separate products.

## E. R2 objects, Worker bindings and Telegram integrations

### Worker bindings and config

- Runtime code expects D1 binding `DB` and R2 binding `FILES`; Worker checks for missing bindings on relevant paths.
- Production Wrangler config declares the Worker name and hourly Cron, but deliberately contains no fabricated D1 ID or R2 bucket identifier.
- `worker/wrangler.integration.example.jsonc` explicitly declares `DB` → `appnest-integration-db` and `FILES` → `appnest-integration-files`, but its D1 ID and admin/origin values are placeholders. This file is a template, not proof that live Cloudflare bindings currently exist.
- Secrets/config expected by code/docs include `BOT_TOKEN`, `ADMIN_IDS`, `ALLOWED_ORIGIN` or `ALLOWED_ORIGINS`, optional upload size/auth age/subscription flags. Secret values are intentionally not recorded here.

### R2 object lifecycle found in source

- APK objects are private and streamed through Worker after authorization; direct public object URLs are not used by the normal download path.
- Upload sessions persist the R2 object key and multipart upload ID in D1; parts are uploaded, completed, validated, or aborted.
- APK upload validates ZIP signature and server-side SHA-256; this is integrity validation, not malware scanning.
- Media objects include app icons, banners and screenshots; image signatures are checked against PNG/JPEG/WebP content types.
- The Worker reads/deletes objects by the stored D1 key and uses generated object keys (including the legacy direct-upload `apk/` and `icons/` prefixes). The full key namespace is dynamic; do not infer an exhaustive prefix list from the few literals.
- Hourly cleanup aborts expired multipart sessions and prunes expired tickets/session metadata; it does not delete app/user records or all historical APK/media objects.

### Telegram integration map

- Mini App: Telegram WebApp SDK, initData validation, user identity, invoice UI, theme/back-button integration paths.
- Bot API: Worker webhook; `getChatMember` for required channel checks; invoice creation; payment pre-checkout/successful-payment processing; refund handling for supported products; menu-button setup.
- Sponsor workflow: generated invite links and membership attribution; bot must have appropriate rights in sponsor channels.
- Courses: course catalogue, enrollment and Stars payment records exist, but a complete personalized course invite/revoke/access lifecycle was not found.
- Real test boundary: the harness can make real Telegram membership calls with dedicated fixtures when configured; its signed initData fixtures are synthetic. The harness does not currently prove real Stars invoice, course purchase, paid APK purchase or refund behavior.

## F. Consolidated feature classification

| Classification | Confirmed items |
|---|---|
| Ready in source / CI-covered in part | Catalogue APIs, auth/session foundation, favorites/history, multipart R2 upload, SHA-256 and private download tickets, app version history, admin authorization foundation, channel membership logic, ads and frequency cap, sponsor attribution, growth/referrals, promotion queue, analytics snapshots, Pro and promotion Stars foundations, course Stars payment storage/handlers. “Ready in source” does not mean production acceptance. |
| Partially ready | Complete user/admin UI coverage; RU/TJ/EN dynamic translation; Android/Telegram WebView acceptance; Creator Rewards fulfilment/anti-fraud; developer analytics depth; course lessons/progress/private access; course invite/revoke; real Stars/refund tests; live Telegram and Cloudflare integration verification. |
| Broken / collision found | Duplicate `PATCH /admin/feedback/:id` handlers; frontend's hard-coded integration API default is unsafe for an unambiguous production/test split; old bot-operating instructions conflict with Worker webhook runtime. |
| Missing | Paid APK Stars purchase and entitlement flow; a verified complete course-channel access lifecycle; canonical stage 0–12 completion ledger; real Stars integration coverage; complete proof that every visible control has a working handler and useful empty/error states. |
| Rejected / not to restore without approval | Monetag integration from PR #24; competing Python long-polling bot runtime; fake catalogue data, invented analytics/rewards, public APK URLs, unapproved paid infrastructure. |

## G. Corrected Stage 1 completion checklist

- [x] Current repository and selected branch inspected; visible branch refs and PR metadata #1–#28 inventoried (not every historical branch's full source diff).
- [x] Historical development milestones reconstructed from available PR metadata; limits of missing canonical stage 0–12 records explicitly documented.
- [x] User, admin, Worker API, D1, R2, Telegram and test/CI inventories documented.
- [x] Features classified as source-present, partial, broken, missing or rejected.
- [x] User journeys and admin domains mapped; paid APK and course access gaps separated from existing Stars products.
- [x] Creator Rewards, Developer Analytics, ads, sponsor campaigns, growth and Stars promotion requirements recovered.
- [x] Migration/table registry and migration 0006 conflict documented.
- [x] Duplicate route scan completed; unreachable duplicate feedback handler identified precisely.
- [x] Hard-coded integration/production/legacy/placeholder URLs listed and assessed.
- [x] R2 lifecycle, DB/FILES bindings, Telegram webhook and Bot API responsibilities documented.
- [x] APPNEST 2.0 acceptance specification and unresolved risks documented.
- [ ] Stage 2 — separate design-system work; not part of Stage 1.

**Stage 1 outcome:** audit and requirements registry are complete to the extent supported by the accessible repository and GitHub history. Historical stage-number checklists that are not present in repository records are explicitly marked unrecoverable rather than fabricated. The confirmed defects above remain implementation tasks for subsequent phases; this audit did not modify runtime code, D1, R2, Cloudflare configuration, production or deployment.
