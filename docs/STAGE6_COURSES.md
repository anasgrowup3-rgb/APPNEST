# APPNEST Stage 6 — Courses and paid learning

## Implemented in the existing feature branch

- The Academy is a separate section from the Android app catalog.
- Creators can create and edit courses, course descriptions, categories, language, level, cover and lesson lists.
- Courses support free and Telegram Stars pricing.
- Optional Telegram channel access is checked when a creator configures the course. The APPNEST bot must be an administrator in that channel.
- Course payments use Telegram Stars (XTR). The Worker validates the invoice payload, payer ID, currency, amount, pending order and Telegram charge ID from the server-side successful-payment update before activating enrollment.
- Duplicate webhook updates and duplicate charge processing are guarded.
- Paid enrollment can receive a one-person, expiring Telegram invite link; the Worker does not expose a permanent public channel link as payment evidence.
- Learners have enrollment status, purchase history and lesson progress.
- Creators have a Stars revenue ledger, commission calculation and payout request history.
- Admins can review enrollments, courses, reports and creator payout requests.
- Admin payout completion now requires an external transaction/reference ID. The UI asks for that reference and the Worker rejects a "paid" status without it.

## Important boundaries — not to misrepresent

1. **Creator payouts:** Telegram Stars received by a bot are not automatically split or transferred to each APPNEST creator. APPNEST records net earnings and payout requests; an administrator must process the external settlement and record its transaction reference. A ledger balance is not a transferable Stars wallet.
2. **APK malware scanning:** the current APK checks verify file type/archive integrity and SHA-256. They do not detect malware. APKs submitted without a real scanning provider remain pending moderation and are explicitly marked `not_scanned`. Never show a "virus-free" or equivalent guarantee.
3. **Course file privacy:** a third-party HTTPS URL is public according to that provider's access rules. Paid lesson content should use private storage and entitlement-checked delivery, or a provider with equivalent signed access controls.
4. **Live Telegram acceptance:** code and mocked webhook tests do not replace a real XTR purchase, refund, duplicate delivery, bot-admin permission and invite-link test in disposable Telegram accounts/channels.
5. **Device acceptance:** Android Telegram WebView and Chrome need physical-device acceptance.

## Verification status

The code-level feature set and existing automated test coverage are in the repository. The payout-reference guard was added to the Worker and admin UI in the latest follow-up commits. The current GitHub connector did not return a workflow run for that latest commit, so the new change must not be described as CI-passed until Actions reports a successful run.

No production deployment, production database mutation, merge to `main`, or production R2 change is authorized by this document.
