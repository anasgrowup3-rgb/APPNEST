# APPNEST Stage 5 — Telegram, Users and Access

**Implementation branch:** `feat/appnest-stable-api`  
**Status:** implementation changes committed; automated CI and real-client acceptance pending.

## Implemented in this checkpoint

- Telegram Mini App `initData` validation uses the official WebAppData HMAC derivation, constant-time hash comparison, duplicate-field rejection, positive Telegram user ID validation, and an explicit configurable freshness window (60 seconds–24 hours; default 24 hours, with 30 seconds of future clock tolerance).
- Existing server sessions remain random 256-bit bearer values stored only as SHA-256 hashes in D1, with expiry, HttpOnly/Secure cookie support, logout invalidation, blocked-user checks and rate limits.
- Existing email/password and guest account flows are retained; verified Telegram admin login remains server-authorized.
- User language remains persisted in the users table. Theme preference (system/light/dark) is now stored per user in D1 and synchronized from the Mini App theme toggle.
- Required-channel membership continues to be checked live through Telegram `getChatMember`; `all` and `any` modes are supported. The admin channel enable flow verifies the bot is an administrator before enabling a requirement. Telegram API failures fail closed rather than granting a download.
- Free/paid APK entitlements and subscription rules are enforced server-side at download-ticket issuance and direct download-ticket creation paths; the browser cannot grant itself access.
- Per-user in-app notifications now support purchase, course payment and new-version events, with deduplication and read state. Existing admin announcements remain available.
- Telegram `my_chat_member` updates are now subscribed to and record when a user blocks or restores access to the bot. This state is exposed in the authenticated profile response.

## Schema

Migration `0016_telegram_user_access.sql` adds:
- `appnest_user_preferences` — theme and Telegram bot-access state.
- `appnest_user_notifications` — user-scoped event inbox, dedupe key and read timestamp.

The migration is additive and uses foreign keys to existing users. It does not alter production resources.

## Automated regression coverage added

- Duplicate Telegram initData fields and future timestamps are rejected.
- User theme can be stored independently of language; unsupported themes are rejected.
- User notification read endpoint is exercised.
- Migration tests verify preference constraints, notification deduplication and foreign-key integrity.

## Acceptance still required

These items are deliberately **not marked complete** until tested against real clients/resources:
- Real Telegram Mini App launch and Telegram-issued initData on Android Telegram.
- Real `getChatMember` matrix with the test bot administrator in disposable channels (joined/not joined; all/any).
- Bot blocked/unblocked status update from a real Telegram account.
- Android Chrome and normal desktop/mobile browser interaction checks.
- Full end-to-end UI pass for profile, language/theme, channels, notifications, paid/free downloads and expired sessions.
- Security checks using dedicated test identities, including non-admin route rejection and cross-user session isolation.

No production deployment, production database changes, production R2 writes, real payment, merge to `main`, or device acceptance is claimed by this checkpoint.

## Regression follow-up

The first CI run caught two static contract expectations (webhook update list and explicit notification route recognition); those checks were updated to the new behavior. A subsequent syntax run caught and corrected a temporarily missing favorites-route guard. The latest source parses successfully in the Worker, Mini App and Worker test files. The next GitHub Actions result remains the authority for the full automated suite.
