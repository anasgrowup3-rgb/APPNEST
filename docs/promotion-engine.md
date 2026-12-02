# APPNEST Promotion Engine — Stage 1

The Promotion Engine runs inside the existing Cloudflare Worker. It does not require Termux, a phone, a separate server, or an external AI API.

## Behavior

- Only published applications from `appnest_apps` can be promoted.
- Promotional text is assembled deterministically from the app's saved title, description, category, and version. The RU/TJ/EN headings are translated; app metadata remains exactly as entered in the catalog.
- No ratings, feature claims, downloads, prices, or links are invented.
- The queue deduplicates by app and content SHA-256.
- The existing hourly Cron is reused. The engine publishes at most one queued post per rolling 24 hours.
- Automatic discovery starts from the time an administrator enables the engine. Previously published apps are not bulk-posted. New published apps are queued gradually.
- Publishing is disabled by default. The bot must be verified as an administrator of the public channel before activation.
- A Telegram 429 response is retried with a bounded delay. Permanent Telegram errors become `failed`. If the request outcome is ambiguous, the job becomes `uncertain` and is never automatically resent.

## One-time setup

Use an authenticated administrator session.

1. Verify the public channel:

   `POST /api/admin/promotion/channel/verify`

   JSON body:

   ```json
   { "channel": "@your_public_channel" }
   ```

   The bot must already be an administrator of that channel. Verification stores the channel and keeps publishing disabled.

2. Enable automatic publishing only after confirming the channel:

   `PUT /api/admin/promotion/settings`

   JSON body:

   ```json
   { "enabled": true }
   ```

3. Emergency stop:

   ```json
   { "enabled": false }
   ```

   Send that body to the same settings endpoint.

## Admin endpoints

- `GET /api/admin/promotion/status` — configuration and queue counters.
- `POST /api/admin/promotion/channel/verify` — verify and save the channel without enabling posts.
- `PUT /api/admin/promotion/settings` — enable or stop automatic publishing.
- `POST /api/admin/promotion/preview` — preview a post; body: `{ "app_id": 123 }`.
- `POST /api/admin/promotion/queue` — manually queue a published app; body: `{ "app_id": 123 }`.
- `GET /api/admin/promotion/queue` — recent jobs and their states.
- `POST /api/admin/promotion/queue/{id}/resolve` — after checking Telegram, send `{ "sent": true }` if the post exists, or `{ "sent": false }` if it does not. This resolves an `uncertain` outcome safely.\n- `POST /api/admin/promotion/queue/{id}/retry` — retry only a `failed` job. An `uncertain` job must be resolved first.

All endpoints require an authenticated APPNEST administrator.

## Database

Migration `0010_promotion_engine.sql` is additive. It creates the settings singleton and the durable queue. The default state is disabled and has no channel configured.

## Operational note

The engine does not post when no new app is available, the channel is not verified, the bot token is missing, or the daily limit has been reached. The existing Worker Cron remains hourly; no additional Worker, Cron trigger, paid service, or AI usage is introduced.
