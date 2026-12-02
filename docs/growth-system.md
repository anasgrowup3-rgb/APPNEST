# APPNEST Growth System — Stage 2

The Growth System extends the existing Worker and Mini App. It uses the current D1 database and requires no separate server, paid API, external AI provider, or device-side scheduler.

## Referral attribution
- Each authenticated account can request a unique 12-character referral code.
- Share URL: `https://appnest-ekd.pages.dev/?ref=<code>`.
- The Mini App stores the incoming code until the user is authenticated, then claims it once.
- Self-referrals and multiple attributions for one referred account are rejected.
- A referral becomes activated after the referred user saves a favorite or completes a download.
- No cash, subscription, or other reward is promised or automatically issued.

## Recommendations
- Uses the signed-in user's favorite and download categories.
- Excludes apps already saved to favorites.
- Falls back to popular published apps when there is no activity history.
- Results only include published catalog records.

## In-app campaigns
- Admin creates a campaign draft with factual copy, an HTTPS destination, optional category targeting, and a time window.
- Admin explicitly activates or pauses each campaign.
- Users see active campaigns in the Mini App; impressions and clicks are deduplicated per user, campaign, event type, and day.
- Campaign targeting uses the user's favorite or downloaded categories.
- No push messages or Telegram broadcasts are sent by this system.

## Partner pipeline and anti-spam controls
- Admin can keep a lightweight partner prospect list and track prospect / approved / contacted / replied / active / declined states.
- A partner must have explicit contact permission recorded before the status can become contacted or active.
- The system does not send messages, scrape contacts, post to third-party groups, or perform unsolicited outreach.

## Admin endpoints
- `GET /api/admin/growth/overview`
- `POST /api/admin/growth/campaigns`
- `PATCH /api/admin/growth/campaigns/:id`
- `DELETE /api/admin/growth/campaigns/:id`
- `POST /api/admin/growth/partners`
- `PATCH /api/admin/growth/partners/:id`

## User endpoints
- `GET /api/growth/referral`
- `POST /api/growth/referral/claim`
- `GET /api/growth/recommendations`
- `GET /api/growth/campaigns`
- `POST /api/growth/events`

## Database
Migration `0011_growth_system.sql` is additive. It creates referral attribution, in-app campaign/event, and partner pipeline tables. It does not alter existing app, user, payment, or production records.

## Rollout
The migration and code are included in the existing Draft PR #28. Production deployment and campaign activation remain separate, explicit steps. Partner outreach remains manual and consent-gated.
