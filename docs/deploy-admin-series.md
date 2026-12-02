# Deploying the admin series (C1–C7) to production

One runbook for everything on `admin/c7-levers`. It builds on A1–A4, the vendor order links (V1), SendAfrica (S1) and the security fixes already on `main`, so it also ships whatever of those production doesn't have yet. Nothing here has been deployed. Set aside about two hours the first time, and do it when you can watch it (not in the dinner rush).

**The one rule:** Worker → frontend → real-order test → rules. The Worker first so the new screens find their endpoints; the rules last so every client already sends the shapes they allow. Never run a bare `firebase deploy`; always `--only` and `--project sosika-6442a`.

---

## 1. Find out what production is running today (read-only, 2 minutes)

`main` and `origin/main` are identical, so Netlify has probably already built the A-series admin console. The docs say the Worker and rules were never deployed. If that's true, the live console is calling Worker routes that don't exist yet. Check, don't assume:

```bash
WORKER=https://sosika-api.sosika-app.workers.dev
curl -s -o /dev/null -w "orderPlaced      %{http_code}\n" -X POST $WORKER/orderPlaced -H 'content-type: application/json' -d '{}'
curl -s -o /dev/null -w "admin/status     %{http_code}\n" -X POST $WORKER/admin/status
curl -s -o /dev/null -w "admin/sms/config %{http_code}\n" -X POST $WORKER/admin/sms/config
firebase functions:list --project sosika-6442a
git rev-parse --short origin/main        # compare with Netlify → Deploys → latest commit
```

| Result | Meaning |
|---|---|
| `orderPlaced` 404 | Worker is very old (before the security fixes). Everything below applies. |
| `orderPlaced` 400, `admin/status` 404 | Worker has the security fixes, not the admin console routes. |
| `admin/status` 401, `admin/sms/config` 404 | Worker has A1–A4, not C1–C7. |
| `admin/sms/config` 401 | Worker already has the C-series. Skip to step 6 (rules) and check. |
| `functions:list` shows 4 functions | The legacy functions are still deployed (step 9). |

Rules: Firebase console → Firestore → Rules. If the text has no `fcmTokenDocIsValid`, the security-fix rules aren't live; if it has no `isOwner`, the C-series rules aren't.

## 2. Preparation (before any deploy)

1. **Safety net:** turn on point-in-time recovery (7 days of undo for Firestore).
   ```bash
   gcloud firestore databases update --database='(default)' --enable-pitr --project sosika-6442a
   ```
2. **Right accounts:** `cd workers && npx wrangler whoami` must show the sosika.app Cloudflare account. `firebase projects:list` must include `sosika-6442a`.
3. **Service-account role.** The key in the Worker secret `FIRESTORE_SERVICE_ACCOUNT_KEY` needs **Firebase Authentication Admin** (Google Cloud → IAM → that account). Block / sign out (A4), create accounts (C3), log in as (C5) and the MFA switch (C7) need it. A `firebase-adminsdk-…` account has it already. Without it only those buttons fail; nothing else is affected.
4. **SMS provider (S1).** If production still sends through Meseji, this deploy switches it to SendAfrica:
   - create a SendAfrica API key and top up credits;
   - test it to your own number with the `curl` in the S1 notes in `docs/infrastructure-plan.md`;
   - then `cd workers && npx wrangler secret put SENDAFRICA_API_KEY`.
   Until that secret exists the Worker **logs SMS instead of sending them**, which is safe but means no customer, vendor or ops SMS.
5. **Rehearse two-step verification on `sosika-dev`** (strongly recommended: this is the one piece I couldn't test locally):
   - sosika-dev console → Authentication → upgrade to **Identity Platform** → Sign-in method → **Multi-factor authentication** → enable, allow **authenticator apps (TOTP)**;
   - make an admin there: `GOOGLE_APPLICATION_CREDENTIALS=~/keys/sosika-dev.json node scripts/set-admin-claim.mjs you@example.com`;
   - `cd workers && npx wrangler dev --env dev` and, in another terminal, `npm run dev:devproject`, open `/admin`, go to Security, scan the QR code, confirm, sign in again with the code, then "Make it mandatory";
   - check that signing in without the code now lands back on the login page.
6. **Netlify:** the lockfile is in sync (`pnpm install --frozen-lockfile` passes), so the build won't fail the way it did for recharts.

## 3. Merge locally (nothing is pushed yet)

```bash
git switch main
git merge --ff-only admin/c7-levers        # fast-forward: main is an ancestor, so this can't conflict
git log --oneline -3
```

## 4. Worker

```bash
cd workers
npm ci && npm test            # 206 tests
npx wrangler deploy
npx wrangler tail             # leave this open in a second terminal for the next steps
```
It also adds the per-minute sweep (idle until the vendor-links switch is on), the rate limiters, and the 21:10 UTC metrics job. No new bindings.

Smoke tests (none of them sends an SMS):
```bash
curl -s -X POST $WORKER/orderPlaced -H 'content-type: application/json' -d '{"orderId":"doesNotExist1"}'
#   → {"success":true,"sent":0,"reason":"order-not-found"}
curl -s -o /dev/null -w "%{http_code}\n" -X POST $WORKER/admin/sms/config      # → 401
curl -s -i $WORKER/health -H 'Origin: https://app.sosika.co.tz' | grep -i access-control-allow-origin   # → https://app.sosika.co.tz
```
The CORS list is `https://app.sosika.co.tz` only, so the console must be opened from that address (not a `*.netlify.app` preview).

If you set SendAfrica delivery reports up (S1 / A1): add the webhook `$WORKER/smsWebhook` for events `sms.delivered` and `sms.failed`, then `npx wrangler secret put SENDAFRICA_WEBHOOK_SECRET`. Until then the endpoint answers 503 and SMS show "accepted" rather than "delivered".

## 5. Frontend, then a real-order test

```bash
git push origin main          # Netlify builds and publishes
```
- Open `https://app.sosika.co.tz/v/AAAAAAAAAA`: it must show the Sosika "Link hii haipo" page, not the app (proves the `/v/*` proxy).
- Open `https://app.sosika.co.tz/admin`, sign in, click through the menu. Sections that ask for data should load, because the Worker is already live.
- **Real order, old rules still live:** place a *pickup* order with your own phone. Expect the ops and customer SMS, and `order_notifications/{orderId}` with `smsSent: 2`. Then cancel it from the console.

## 6. Rules, indexes, storage

Before you run this, confirm **your own admin account still works in Firestore**: you have the `admin` claim (it's what you sign in with). The new rules treat an admin with no role as an owner, so you keep full access.
```bash
firebase deploy --only firestore:rules,firestore:indexes --project sosika-6442a
firebase deploy --only storage --project sosika-6442a      # only if step 1 showed no Storage rules
```
Wait until every index shows **Enabled** in the console (Firestore → Indexes). If Storage has no bucket, console → Storage → Get started first.

Post-rules checks (10 minutes):
- place a test order, accept it and mark it Ready on the vendor dashboard;
- the wallet page shows history; `/track/<id>` loads; Settings → enable notifications succeeds;
- the admin console loads every section; a vendor's Accept still works.

## 7. Switch things on, one at a time (each is reversible)

1. **Backfill metrics:** Admin → Health → Rebuild metrics, from the day the Worker went live to yesterday.
2. **Look at SMS:** Admin → SMS → Routing. Everything that sent before is on. The customer "ready / on the way / delivered / cancelled" messages are off, and the new rider approval messages are on. Send yourself one from Messages → Send test.
3. **Vendor links (V1):** Settings → Vendor order links on (it's `system_settings/global.vendorLinks.enabled`). Live-test on your own vendor: place an order, tap the SMS link, accept; place another and ignore it, expecting the reminder at 3 minutes, the ops alert at 6 and the expiry at 10. Expect **4 SMS per answered order, 6–7 per unanswered one**.
4. **Two-step verification** (after you've rehearsed it on dev): enable Identity Platform and TOTP on **sosika-6442a** the same way, then Admin → Security → set up, sign in with the code, make it mandatory. Do this for every admin. Keep your service-account key handy: `node scripts/set-admin-claim.mjs you@sosika.app --mfa=off` is the recovery if a phone is lost.
5. **Roles for teammates:** `node scripts/set-admin-claim.mjs helper@sosika.app --role=support` (or `viewer`). They sign out and back in. Nobody else changes.

## 8. Check each feature once

| Feature | Check |
|---|---|
| Audit log | Admin → Audit log shows your actions. |
| Vendor approval (C1) | Approve/suspend a vendor from Vendors; it appears in the audit log. |
| SMS control (C2) | Reword one template, Save, place an order, see the new text in `order_notifications/{id}.sms`. Dry-run and Pause switches are under Timing & safety. |
| Accounts (C3) | Create a throwaway customer, edit its name, then block it. |
| Riders (C4) | Open a rider, view documents, try "Show" on the NIDA number (it's audited). |
| Log in as (C5) | Log in as a **test** vendor only. Accepting an order from that session sends **real SMS to the customer**. Exit with the red bar. |
| Activity (C6) | Admin → Activity lists vendors and riders and any needs-attention items. |
| Roles (C7) | Make a throwaway admin a viewer and confirm its menu is short and its saves are refused. |

## 9. Cleanup (once things are quiet)

```bash
firebase functions:delete generateDailyRecipes triggerDailyRecipeGeneration sendNotification verifyVendorSubscription --project sosika-6442a
```
(The Worker already does all four; `generateDailyRecipes` is currently generating recipes twice a day alongside the Worker's cron.) After a quiet week on SendAfrica: `cd workers && npx wrangler secret delete MESEJI_API_KEY`.

## 10. Rollback

| Problem | Do |
|---|---|
| Anything about the new SMS or sweep | Settings → vendor links off (instant), or Admin → SMS → Timing & safety → **Pause all SMS**. |
| A reworded SMS is wrong | Admin → SMS → Messages → Reset to default (or History → restore). |
| Worker | `cd workers && npx wrangler rollback`. **Roll Netlify back too** if the frontend needs routes the old Worker lacks. |
| Frontend | Netlify → Deploys → publish the previous deploy. |
| Rules | Firebase console → Firestore → Rules → history → publish the previous version. |
| Locked out of the console by MFA | `node scripts/set-admin-claim.mjs you@sosika.app --mfa=off` (needs the service-account key). |
| Someone has the wrong role | `node scripts/set-admin-claim.mjs them@sosika.app --role=owner|support|viewer`. |

## 11. Watch for the first week

- `npx wrangler tail`: `[sweepOrders] {…}` lines (only when something happened), `[vendorLink] POST failed`, `[sms] rejected`, and bursts of 429 from legitimate users (carrier NAT can share an IP; raise `limit` in `wrangler.toml` if so).
- SendAfrica credits: expect the per-order counts above; the SMS page and the low-balance alert (default 200 credits) show it.
- Admin → Audit log for anything you don't recognise; Admin → Activity for vendors going quiet.

## 12. What is deliberately not done

- **The rest of C7:** kill switch / maintenance mode, ordering hours as a setting, audited writes for pricing, promotions and featured, customer blocklist, per-vendor pause. Until then those still write straight to Firestore (owner-only now), unaudited.
- **Two-step verification:** enrolment and the sign-in code prompt were not exercised end to end (the local Auth emulator doesn't support authenticator apps). Rehearse on `sosika-dev` (step 2.5).
- **Log in as:** direct Firestore writes made by the user's app (e.g. a vendor editing their menu) aren't in the audit log; the session start and every Worker call are.
- **Server-side order placement (M2):** pricing, the 22:00–06:00 cutoff and the free-delivery pass are still enforced only in the customer app.
- **Rider app:** still on `feature/rider-dispatch`; the rider rules on `main` already accept what it writes.
- Rider ID photos are still public Cloudinary links (M9); vendor `auth_info` is still publicly readable (M6).
