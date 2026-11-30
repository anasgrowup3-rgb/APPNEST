# Sponsor campaigns setup

This feature is intentionally separate from rewarded-video ads.

## How subscriber attribution works

1. An administrator creates a sponsor campaign in the APPNEST admin panel.
2. The API checks that the APPNEST bot is an administrator in the advertiser's channel and can invite users.
3. A signed-in Mini App user requests a campaign link. The API checks whether the user is already a member, then creates a one-use Telegram invite link tied to that user and campaign.
4. The Python bot continues using its existing long polling. It receives Telegram `chat_member` updates and forwards the relevant event to the Worker API.
5. The API verifies the shared secret, matches the unique invite link, and updates the member's current status. Existing members are not counted as new acquisitions; departures are removed from the active count.
6. The admin panel shows unique views, unique clicks, active attributed subscribers, total attributed members, estimated amount due, and a manual paid/unpaid status.

## Required configuration

Set the same strong random secret in both environments:


The Python bot also accepts `APPNEST_API_URL`; by default it uses the current APPNEST API URL. The running bot process must be updated/restarted to load the new forwarding handler.

Do not call Telegram `setWebhook` for this feature. APPNEST's existing bot runs long polling; Telegram does not allow long polling and an outgoing webhook at the same time. The Python bot now forwards member events while keeping its current polling architecture. Polling uses `skip_pending=False` so membership events received while the bot was offline are not deliberately discarded.

The bot must be an administrator in every advertiser channel and have permission to invite users. Telegram only sends `chat_member` updates for channels where the bot is an administrator and when polling explicitly requests that update type.

## Migration and rollout

Apply `worker/migrations/0007_sponsor_marketplace.sql` to the target D1 database before deploying the Worker code. Do this in integration first, test with a private test channel, then apply to production after approval.

Do not activate a CPA campaign until:
- the migration is applied;
- both copies of `SPONSOR_WEBHOOK_SECRET` are configured;
- the updated Python bot process is running;
- the bot is an administrator in the sponsor channel;
- a test account can join with its unique APPNEST link and appear in the campaign statistics.

## Billing caveat

The current active-subscriber count is the number of attributed users who are still members. It is a useful provisional CPA basis, not proof that every person who clicked joined through APPNEST. A user who joins via another route cannot be attributed to a campaign. The dashboard's payment marker is a manual accounting aid; it does not charge or transfer money automatically.
