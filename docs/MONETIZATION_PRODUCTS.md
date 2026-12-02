# APPNEST monetization products

This feature set is deliberately staged so that no payment is falsely represented as completed.

## 1. Sponsor campaigns (Telegram channels)

- Campaigns can be priced per attributed active subscriber (CPA) or as fixed placement.
- APPNEST checks whether the visitor is already subscribed, then creates a one-use invite link tied to that Telegram user and campaign.
- The existing Python bot stays on long polling and forwards `chat_member` changes to the Worker API.
- The dashboard reports unique views/clicks, attributed active members, total attributed users, and a provisional amount due.
- The bot must be administrator in the sponsor channel with invite permission.
- The shared `SPONSOR_WEBHOOK_SECRET` must be configured in the Worker and bot host. Restart the bot after adding it.
- CPA billing is based on users attributed through APPNEST's invite links; other join routes cannot be attributed. It is not fraud-proof.

## 2. Paid app placements

Developers can request:
- Featured placement: $10 for 7 days or $30 for 30 days.
- Category top placement: $5 for 7 days or $15 for 30 days.

Only apps owned by the signed-in developer and already published can be submitted. Requests remain pending until an administrator approves and records actual payment. Paid featured placements appear at the top of the general catalog; category-top placements are prioritized when a category filter is selected.

The prices are initial test tariffs and should be reviewed before publicly advertising them.

## 3. Developer Pro

Initial manual plans:
- $4.99/month.
- $49/year.

After the administrator confirms that payment was actually received, the plan is activated. Pro unlocks a 30-day downloads analytics endpoint. It does not currently include payment automation, invoices, or any unimplemented features.

## 4. Manual settlement only

The current workflow records requests, prices, approvals, and payment status. It does not collect card data, initiate charges, send payouts, or integrate a payment provider. Do not mark an order paid until funds have actually been received and reconciled.

## 5. Safe rollout

- Apply migrations `0007_sponsor_marketplace.sql` and `0008_monetization_products.sql` to integration D1 first.
- Set `SPONSOR_WEBHOOK_SECRET` in the Worker and Python bot runtime; keep Telegram long polling.
- Restart the bot and test with a private test channel and a test account.
- Verify a sponsor join and leave, campaign attribution, owner-only promotion requests, admin approvals, and Developer Pro expiry.
- Do not activate public campaigns or announce prices until those end-to-end checks pass.
