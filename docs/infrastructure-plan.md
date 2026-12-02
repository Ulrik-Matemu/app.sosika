# Sosika: finish infrastructure, onboard vendors, launch riders

## Context

The audit (`docs/infrastructure-audit.md`) found that orders die in `pending` for three reasons:
- the server never learns an order exists;
- most vendors (the admin-created ones) have no login;
- nothing times out.

Security fixes C1–C6 are on local `main`, but none of them are deployed. Rider dispatch is built on `feature/rider-dispatch`, but it has not launched.

This plan finishes the audit's Phase 3 and then adds two workstreams on top of the new order backbone:
1. **Vendors:** a graceful path from "an admin added your shop" to "you run it yourself".
2. **Riders:** hardening and launch.

It follows the agreed workflow :
- one branch per milestone, never on `main`;
- no deploys by me, only exact deploy and rollback steps;
- scripts default to `--dry-run`;
- rules tests run on the emulator;
- before each milestone I restate scope and acceptance criteria and wait for your go-ahead.

### What production looks like today (checked read-only on 2026-11-28)
- **Firestore rules:** prod runs the *old* rider-era rules. None of C1–C6 is live: `fcm_tokens` is `write: if true`, and wallets and wallet transactions can be listed by anyone.
- **Worker:** `sosika-api.sosika-app.workers.dev` returns **404** for `/acceptJob` and `/orderPlaced`. It predates both rider dispatch and the security fixes.
- **Riders:** not launched, as you confirmed. Deploying `main`'s rules drops the `delivery_jobs` and `rider_ledger` rules, but nothing writes to those collections today, so this is safe.
- **Legacy Cloud Functions still deployed:** `generateDailyRecipes`, `triggerDailyRecipeGeneration`, `sendNotification`, `verifyVendorSubscription`. The Worker already covers all four and no client calls them. **`generateDailyRecipes` runs alongside the Worker's 03:00 cron, so recipes are generated twice a day.**
- **Storage:** prod has no Storage rules. The repo has no `storage.rules`.
- **Uncommitted:** a dependency bump in `workers/package.json` (vitest 4, wrangler 4).

### Fixed decisions
- **From 2026-11-21**:
  - vendor timeouts: resend at 3 min, alert at 6, auto-cancel at 10 (all configurable);
  - SMS through Meseji (replaced by SendAfrica on 2026-11-30, see S1);
  - customers may cancel before the vendor accepts;
  - new statuses `cancelled` and `expired`;
  - Free Delivery Pass: 3 per calendar month, enforced on the server;
  - hours: 06:00–22:00 EAT, checked on the server, plus a daily "open today?" link per vendor;
  - one vendor per cart.
- **From today:**
  - order of work is Infra → Vendors → Riders;
  - the vendor `auth_info` PII split is folded into vendor onboarding;
  - vendor login is phone + PIN after an SMS invite;
  - riders get an OTP at signup and for PIN reset;
  - rider ID documents move to private Firebase Storage.

---

## Track A: Infrastructure

### M0 · Ship what's already built (you run it; no new code)
1. Deploy `main` in the order given in `docs/security-critical-fixes.md` §5: Worker → frontend → real-order test → rules. Use `main`'s rules (safe for the reason above).
2. Delete the 4 legacy functions:
   ```
   firebase functions:delete generateDailyRecipes triggerDailyRecipeGeneration sendNotification verifyVendorSubscription --project sosika-6442a
   ```
3. Enable Firestore PITR (7 days) on `sosika-6442a`, in the console or with `gcloud firestore databases update --enable-pitr`.

**Acceptance:**
- `/orderPlaced` returns 200 on prod.
- Prod rules match `main`.
- `functions:list` is empty.
- PITR is on.

### M1 · `infra/environments`
- **Worker dependencies:** commit the bump (vitest 4 / wrangler 4) after `npm test` passes.
- **Dev Worker:** `workers/wrangler.toml` gets `[env.dev]` with `FIREBASE_PROJECT_ID="sosika-dev"`, its own name `sosika-api-dev` and its own KV. The `ACCESS_TOKEN_CACHE` KV is declared but unused; either wire it into `Env` and `firestoreRest.ts` token caching, or delete it.
- **Firebase config:**
  - `.firebaserc` gets aliases `prod` and `dev`.
  - Remove the `functions` block from `firebase.json` and move `functions/` to `legacy/functions/`. Keep the scripts `set-admin-claim.mjs` and `backfill-menu-embeddings.mjs` under `scripts/`.
  - Add `storage` with a new **`storage.rules`**: deny by default; recipe uploads match today's paths; a private `rider_kyc/{uid}/**` readable by self and admin.
  - Add the Storage emulator.
- **Client env:** `.env.development` points at `sosika-dev` and the dev Worker URL; `.env.production` points at prod. `src/firebase.ts` connects to the emulators when `VITE_USE_EMULATORS=1`.
- **Dev seed:** `scripts/seed-dev.mjs` (`--dry-run` by default, refuses any project other than `sosika-dev`). It seeds the 10 vendors' menus from `vendors/*.json` plus a test vendor, an admin and `system_settings/global`.
- **Worker hardening:**
  - restrict `cors()` (`workers/src/index.ts`) to the app's origins;
  - add a Cloudflare rate-limit binding on `/semanticSearchMenuItems`, `/orderPlaced`, and the future OTP and placeOrder routes;
  - require auth on `/rollupReview` or drop it (audit F24).

**Acceptance:**
- `wrangler dev --env dev` and the Vite dev build run end to end against `sosika-dev`.
- The rules and storage tests pass on the emulator.

### M2 · `infra/order-backbone` (the core of the audit, structural items 1 and 2)
- **`workers/src/lib/orderMachine.ts`:**
  - Allowed transitions:
    - `pending → preparing | declined | cancelled | expired`
    - `preparing → ready_for_pickup | cancelled(admin)`
    - `ready_for_pickup → out_for_delivery | delivered(pickup orders)`
    - `out_for_delivery → delivered`
  - Each transition lists which actor kinds may make it: `customer`, `vendor`, `vendor_link`, `rider`, `admin`, `system`.
  - `transitionOrder(db, orderId, to, actor, extra)` runs one Firestore transaction. It checks the `from` status and the actor, stamps `<status>At`, and writes `order_events/{orderId}_{seq}`.
  - Side effects are returned to the caller and run after commit: SMS and push. Later, opening the rider job joins them.
- **`firestoreRest.ts`:** add a create-only precondition (`currentDocument.exists=false`) to `tx.set`. It is needed for idempotent order creation and for events.
- **`POST /placeOrder`** (new `workers/src/routes/placeOrder.ts`):
  - The client generates an `idempotencyKey` (stored per cart), and the server uses it as the order doc id. A retry returns the existing order.
  - Pricing comes from `menuItems`, and the delivery fee from `system_settings/global.delivery`. Port the formula from `useCart.ts:200-264`, using the server clock for the night surcharge.
  - The cart must contain one vendor, and the vendor must be approved.
  - Hours are 06:00–22:00 EAT, checked on the server.
  - The Free Pass allows 3 per calendar month, checked in the same transaction.
  - The order is written as `status: pending` with a `vendorDeadlineAt`. The `customerKeyHash` and `pushToken` flow is reused.
  - Then the notification fan-out is called in-process. `orderNotifications.ts` is reused, with the premium gate kept until M5.
- **`POST /transitionOrder`:**
  - vendor (ID token, vendor membership);
  - customer cancel (proves the `customerKey` secret, `pending` only);
  - admin (admin claim, `reason` required).
- **Client:**
  - `src/hooks/useCart.ts` checkout and `src/pages/biryani/BiryaniPage.tsx` call `/placeOrder`:
    - `loading` stays true through the phone prompt;
    - 20 s timeout with an idempotent retry;
    - totals are shown as the server returns them;
    - the vendor email EmailJS call is removed.
  - The vendor dashboard (`dashboard.tsx:1336-1360`) and `LiveOrdersConsole.tsx:68-80` call `/transitionOrder`.
  - Honest copy (QW5): "Waiting for {vendor} to confirm" with a countdown, a **Cancel** button while pending, and `cancelled`/`expired` states in `OrdersPage.tsx:112-121` and `TrackOrderPage.tsx`. This also fixes `ready_for_pickup` being shown as "Out for delivery".
- **Rules:** orders `create: false` and `update: false` for non-admin users. **Staged:** the Worker and client deploy first, and the rules close one release later, so cached PWAs still work. The `/sendSms` alias goes away at the same time.

**Tests:**
- Worker unit tests: the transition table, `placeOrder` pricing and idempotency, Free Pass monthly reset, hours gate.
- Rules tests on the emulator: client create and update are denied.

### M3 · `infra/sweep-and-ops`
- **Cron:** add `*/1 * * * *`, giving two crons in total. `scheduled()` dispatches on `event.cron`.
- **`workers/src/scheduled/sweepOrders.ts`** checks pending orders against `system_settings/global.orderTimeouts`:
  - 3 min: resend the vendor SMS;
  - 6 min: SMS to the ops phone;
  - 10 min: `transitionOrder(expired, system)` and an SMS to the customer.
  - Each step is idempotent, recorded as `sweepLevel` on the order.
- **Admin:**
  - `LiveOrdersConsole` gets bounded listeners (active statuses plus the last 7 days) and an **exceptions panel** at the top: pending older than 3 min, expired today, and later `needsAttention` jobs. It has one-tap actions such as resend, cancel and call vendor.
  - `OverviewMetrics.tsx` and `GeoInsightsConsole.tsx` are bounded to 30 days (QW7).
- **SMS cost:** an `smsCostTzs` total per order is read from `order_notifications`.

### M4 · `infra/private-orders` (rest of C4 and F9)
- **`GET /trackOrder`:**
  - takes the order id plus the `customerKey` and returns a redacted view: status, deadlines, vendor name, and rider first name and position only while a delivery is live;
  - without the key it returns status only.
- **Client pages:** `TrackOrderPage` polls it every 10–15 s instead of `onSnapshot`. `OrdersContext` history moves to the Worker `/myOrders`, keyed by the device's stored order keys plus a verified phone.
- **Rules:** order `get` is limited to admins, owning vendor members and the assigned rider.

---

## Track B: Vendors (graceful onboarding and adoption)

The idea is a **ladder**. A vendor gets value at every rung and never has to climb further than they want.

| Rung | What the vendor has | What they must do |
|---|---|---|
| 0 · Listed | Admin adds the shop and menu | Nothing. Every order arrives by SMS with a link (M5) |
| 1 · Claimed | Phone + PIN login, dashboard, own menu and hours (M6) | Tap the invite SMS, enter the code, set a PIN |
| 2 · Live and trusted | Go-live checklist done, ranking boost, premium upsell (M7) | Confirm orders quickly |

### M5 · `vendors/order-links` (rung 0, audit F1/F2/F3)
- **Signing:** `workers/src/lib/signedLink.ts` builds HMAC-SHA256 tokens `{vendorId, orderId|day, purpose, exp}` with a new secret `VENDOR_LINK_SECRET`. Each vendor's tokens can be revoked by bumping `vendors/{id}.linkEpoch`.
- **Order link:**
  - **Every** vendor gets the order SMS: remove the premium gate in `orderNotifications.ts:88-90,130`.
  - The SMS carries a short link `/v/{token}`. The page shows the items, the total, and the customer's first name and area (no phone).
  - Buttons: **Accept, ready in 10/20/30 min** · **Decline**, and later **Ready for pickup**.
  - Each button calls `/vendorLink/act` → `transitionOrder(actor: vendor_link)`.
  - The sweep's resend at 3 min reuses the same link.
- **"Open today?":**
  - The daily SMS goes out at a configurable time (default 07:00 EAT) with **Open until 22:00 / Open until… / Closed today**, which sets `openUntil` on the server.
  - `placeOrder` and the listing (`mood-api.tsx:245-264`) respect it.
  - Rolled out in two modes via `system_settings.availabilityMode`:
    - `soft` (default for the first 2 weeks): a vendor who doesn't answer stays orderable and the non-answer is logged;
    - `hard`: a vendor who doesn't answer is hidden.
  - Cost: about 10 vendors × 30 days ≈ 300 SMS a month.
- **Swahili-first copy:** big buttons, a page under 30 KB, and it works on 3G with no login.

### M6 · `vendors/claim-and-login` (rung 1, plus the `auth_info` PII split)
- **Shared OTP** (`workers/src/lib/otp.ts`, reused by riders in M9):
  - stored in `otp_challenges/{sha256(phone)}`;
  - 6 digits, valid 10 min, 5 attempts;
  - rate limits per phone and per IP;
  - sent through the Worker's SMS sender (`workers/src/lib/sms.ts`, SendAfrica).
- **Invite:**
  - VendorManager gets an **Invite owner** button → `/adminInviteVendor` → an SMS to the phone on file with a claim link `/vendor/claim/{token}`.
  - The claim page verifies the OTP and sets a 6-digit PIN.
  - The Worker then:
    - creates the Auth user `v{digits}@vendors.sosika.app`, reusing the Identity Toolkit pattern from the rider branch's `adminResetRiderPin`;
    - sets the custom claim `vendorId`;
    - writes `vendors/{id}.owner_uid`.
- **Doc id is no longer the uid:**
  - Rules gain `isVendorMember(vendorId) = isSelf(vendorId) || request.auth.token.vendorId == vendorId`, used for vendors, menuItems (`vendor_id`), the orders list and `supportTickets`.
  - The dashboard uses `vendorId = claims.vendorId ?? uid` (`dashboard.tsx:138`).
  - `verifyVendorSubscription` patches the claimed vendor id.
- **Login** (`src/pages/vendor-portal/auth.tsx`):
  - Phone + PIN is the primary method. Email/password stays as a secondary tab for the current self-onboarded vendors.
  - **Delete the phone/name→email lookup** (`auth.tsx:53-80`), which leaks email addresses. "Forgot PIN" uses the OTP.
- **Self-onboarding** (`vendor-onboarding.tsx`):
  - Switches to phone OTP + PIN, with email optional.
  - The doc is created by the Worker (`/vendorSignup`), which first checks whether the phone already belongs to a listed vendor and, if so, routes to the claim flow (no duplicates).
  - An SMS goes out on approval.
- **PII split:**
  - `auth_info.{email, phone_number, owner_name}` moves to server-only `vendor_private/{id}`.
  - `scripts/migrate-vendor-private.mjs` is `--dry-run` by default.
  - Readers are updated: `orderNotifications.vendorInfo`, `EditVendorModal`, `VendorManager.tsx:141`.
  - Vendor rules stop accepting `auth_info` on create.

### M7 · `vendors/adoption` (rung 2)
- **Go-live checklist** on the dashboard and in the admin view:
  - 5+ priced items with photos;
  - location pinned;
  - hours set;
  - one test order confirmed through the link.
  - Admin approval stays, and the checklist is shown next to the Approve button.
- **Vendor health:** computed nightly from `order_events`: median confirm time, confirm rate and expiries (30 days). It is shown in the admin vendor table and used as a listing-rank tie-breaker.
- **Admin bulk menu import** (`VendorManager.tsx:578-633`): calls reembed per item, and price strings are parsed safely.
- **Optional, needs your call when we reach it:** vendor push (FCM) on the dashboard as a free first channel before SMS; Gemini menu-photo import into draft items.

---

## Track C: Riders

### M8 · `riders/on-backbone`
- **Rebase:** move the 3 rider commits (`dc36323`, `225373b`, `f081770`) onto the M2–M4 `main`. The four security commits on `security/critical-fixes` are already in `main`.
- **Dispatch in the transition:** opening the job becomes a side effect of `transitionOrder(→ preparing)` in the same commit flow, which fixes F8. `/notifyOrderStatus` goes away. The rider pickup and delivered steps call `transitionOrder(actor: rider)`.
- **Admin cancel and override** clean up `delivery_jobs` and `riders.activeOrderId`.
- **Feature flag:** `system_settings.riderDispatch.enabled` (default **off**). When it is off, nothing opens jobs and you dispatch by phone as you do today.

### M9 · `riders/hardening`
- **Auth:**
  - OTP at signup (shared `otp.ts`) before the PIN is set.
  - Self-service "Forgot PIN" through OTP. Keep `adminResetRiderPin` as a fallback.
- **KYC:**
  - `RiderJoin.tsx:285-296` uploads to Storage `rider_kyc/{uid}/…`; Firestore stores only the path.
  - `RiderManager` reads the files through the Storage SDK under the rules.
  - `rider_documents` is locked after approval.
  - No migration is needed, since riders aren't launched.
- **Presence and dispatch cost (F19/F20):**
  - Fix the and/or bug in `useRiderLocation.ts:45`: write when **≥60 s or ≥150 m**.
  - `notifyNearbyRiders` skips riders whose `lastSeenAt` is older than 3 min or who have no position.
  - Batched `in` token query (30 at a time); prune tokens on `UNREGISTERED`/404; delete the token on sign-out.
  - Only approved riders may register tokens or presence.
- **Stalls (F14):**
  - `/riderReleaseJob` re-notifies riders and resets escalation.
  - The order sweep handles assigned jobs that aren't picked up N min after ready: SMS the rider, then auto-release, then alert ops.
  - `needsAttention` shows in the M3 exceptions panel.
- **App shell:**
  - A rider manifest (`start_url: /rider/app`) is swapped in on `/rider/*`.
  - Fix the service-worker scope clash between `firebase-messaging-sw.js` and VitePWA's `sw.js`.
- **Tests:** status update, release, delivery code, nearby notify, and route handlers.

### M10 · `riders/launch` (runbook, no code)
1. Run the full flow on `sosika-dev` with 2 test phones.
2. Onboard 3–5 prod riders.
3. Turn the flag on during lunch peak only and watch.
4. Settlement stays manual through `adminRecordRiderPayment`.

**Out of scope for now:**
- aggregator payments and payouts;
- double-entry ledger;
- trust scores;
- fare negotiation;
- WhatsApp.

---

## Verification (every milestone)
- **Worker:** `cd workers && npm test`, with new unit tests per milestone.
- **Firestore and Storage rules:** `npm --prefix tests/rules run test:emulator` (Java 21 from the portable JRE, project `demo-sosika-rules`). Before any rules tightening, I inventory every client query on the affected collections.
- **Frontend:** `npx tsc -b && npx vite build`, with the lint count not going up.
- **From M1 onward, end to end on `sosika-dev`:**
  - the dev Worker via `wrangler dev --env dev`, plus the Vite dev server;
  - test vendor phone and customer phone;
  - exercise the milestone's flow, e.g. M2: place → idempotent retry → cancel; M3: let an order expire; M5: accept via SMS link.
  - Any real deploy, even to dev, is your call.
- **Each milestone ends with:**
  - a deploy order and rollback section added to `docs/infrastructure-plan.md`, which I create first, from this plan;
  - smoke tests;
  - "what to monitor".

---

# Milestone notes

## M1 · `infra/environments`: done (not deployed)

### What changed
| Area | Change |
|---|---|
| Worker deps | vitest 4, wrangler 4. `vitest.config.mts` uses `cloudflareTest()`. `@cloudflare/vitest-pool-workers` is deprecated in favour of `@cloudflare/vitest-plugin`; it still works, so migrate later. |
| Worker env | `[env.dev]` → Worker `sosika-api-dev`, project `sosika-dev`, **no cron** (the recipe job costs Gemini). The unused `ACCESS_TOKEN_CACHE` KV binding was removed. |
| CORS | `ALLOWED_ORIGINS` var (`lib/cors.ts`). Prod: `https://app.sosika.co.tz` only (confirmed 2026-11-28). Empty means any origin. |
| Rate limits | `RL_EXPENSIVE` 30/min/IP on `/semanticSearchMenuItems` and `/rollupReview`. `RL_NOTIFY` 20/min/IP on `/orderPlaced`, `/sendSms`, `/orderDeliveryCode`, `/sendDeliveryCodeSms`, `/walletTransactions`, `/photoSubmissionStatus`. `/rollupReview` is rate-limited, not authenticated: guests leave reviews, and the rollup is already idempotent. |
| Legacy functions | `functions/` → `legacy/functions/`, removed from `firebase.json`. Admin scripts → `scripts/` (`cd scripts && npm install`). |
| Storage | New `storage.rules`: deny by default; `recipes/` create-only (no anonymous overwrite; the tests caught this); private `rider_kyc/{uid}/`. |
| Emulators | auth 9099, firestore 8080, storage 9199. `npm --prefix tests/rules run test:emulator` now runs Firestore + Storage: **54 pass**. Java 21 is at `/usr/lib/jvm/java-21-openjdk-amd64`. |
| Client modes | `npm run dev` is unchanged. `npm run dev:devproject` uses `.env.sosika-dev`: sosika-dev plus the local dev Worker. `npm run dev:emulators` uses `.env.emulators`: emulators plus the local dev Worker. |
| Seed | `scripts/seed-dev.mjs`: 11 vendors and 483 menu items from `vendors/*.json`, plus `system_settings/global`. Dry run by default. Refuses any project but `sosika-dev`. Fixed ids, so it is idempotent; verified twice on the emulator. |

### Heads-up: your `.env.local` is mixed
`.env.local` points Firebase at **sosika-dev** but `VITE_WORKER_API_URL` at the **prod** Worker, which reads and writes `sosika-6442a`. In a plain `npm run dev` session, Worker calls such as `/orderPlaced` look up dev order ids in prod and fail with `order-not-found`. Use `npm run dev:devproject` instead, or point `.env.local` at `http://localhost:8787`.

### One-time setup for sosika-dev (you)
1. In the sosika-dev console:
   - Project settings → Service accounts → generate a key → save it as `workers/.dev.vars` following `workers/.dev.vars.example` (gitignored).
   - Keep the key file outside the repo.
2. Seed:
   ```bash
   cd scripts && npm install
   GOOGLE_APPLICATION_CREDENTIALS=~/keys/sosika-dev.json node seed-dev.mjs           # check the dry run
   GOOGLE_APPLICATION_CREDENTIALS=~/keys/sosika-dev.json node seed-dev.mjs --apply
   ```
3. Admin user: Authentication → Add user, then:
   ```bash
   GOOGLE_APPLICATION_CREDENTIALS=~/keys/sosika-dev.json node set-admin-claim.mjs you@example.com
   ```
4. Rules on dev:
   ```bash
   firebase deploy --only firestore:rules,firestore:indexes,storage --project dev
   ```
   Storage needs the default bucket: console → Storage → Get started.
5. Run:
   ```bash
   cd workers && npx wrangler dev --env dev
   npm run dev:devproject      # in another terminal
   ```

### Deploying M1 to prod (after M0)
1. **Worker** (`cd workers && npm ci && npm test && npx wrangler deploy`):
   - `ALLOWED_ORIGINS` is `https://app.sosika.co.tz` only. Opening the app from any other address (e.g. the `*.netlify.app` URL or a deploy preview) will get CORS errors on every Worker call. That is by design.
   - The deploy also removes the KV binding (unused) and adds the rate limiters.
   - Smoke tests:
     ```bash
     curl -s -i $WORKER/health -H 'Origin: https://app.sosika.co.tz' | grep -i access-control-allow-origin   # → https://app.sosika.co.tz
     curl -s -i $WORKER/health -H 'Origin: https://evil.example' | grep -ci access-control-allow-origin # → 0
     ```
2. **Storage rules**:
   ```bash
   firebase deploy --only storage --project prod
   ```
   Prod showed **no active Storage rules** on 2026-11-28. Check console → Storage: if no bucket exists, recipe photo upload has been failing all along, and "Get started" creates the bucket.
3. **Do not** run `firebase deploy` without `--only`. `functions` is gone from `firebase.json`, but be explicit anyway.

### Rollback
| Layer | How |
|---|---|
| CORS too strict | `npx wrangler deploy --var ALLOWED_ORIGINS:""` (any origin) or `npx wrangler rollback` |
| Rate limits too tight | `npx wrangler rollback`, then raise `limit` in `wrangler.toml` |
| Storage rules | Console → Storage → Rules → history → previous version → Publish |

### What to monitor
`npx wrangler tail`: look for bursts of 429 `resource-exhausted` from legitimate users. Several customers behind one carrier NAT can share an IP, so raise the limits if that happens.

## V1 · `vendors/order-links`: done (not deployed)

Pulled forward from M2/M3/M5 at your request (2026-11-30): the order state-machine core (from M2), the pending-order sweep (from M3) and the vendor links (from M5).
- **M2 keeps:** `placeOrder`, customer cancel, and closing client order writes.
- **M3 keeps:** the admin exceptions panel and bounded listeners.
- **Next vendor milestone:** the "open today?" check-in.

### What changed
| Area | Change |
|---|---|
| Vendor SMS | **Every** vendor with a phone gets it (the premium gate is gone). It fits one segment, e.g.<br>`Oda mpya #UQBAR` / `2x Chips Mayai, 1x Soda 500ml` / `Chakula TZS 9,000, Delivery` / `Mteja 0712345678` / `Jibu: https://app.sosika.co.tz/v/YiKQo91fNx`<br>The food total is the vendor's own items at menu prices, not the customer's total. |
| Link page | `app.sosika.co.tz/v/<token>`: Netlify proxies it to the Worker, which serves plain HTML with no JavaScript, in Swahili. The vendor can accept with a ready time (10/20/30 min), decline with a reason (sold out / closed / other), then mark it ready. No login. The token works for one order and one vendor for 24 h. GET never changes anything. |
| Server state machine | `workers/src/lib/orderMachine.ts`: one transition table, applied in a Firestore transaction, with an `order_events` audit record. The dashboard, the links and the sweep all use it. |
| Customer SMS | Sent on accept ("ready in ~20 min"), on decline (with the reason) and on expiry. Each is sent at most once per order. Customer push also covers expired and cancelled. |
| Sweep (every minute) | 3 min: remind the vendor. 6 min: SMS ops with the vendor's phone and the link, so ops can act for them. 10 min: expire the order, and SMS the customer and ops. Timings are in `system_settings/global.orderTimeouts`. It only watches orders placed with links (`sweepActive`), so old stuck orders are never touched. |
| Dashboard | Accept asks for a ready time and Decline asks for a reason, both through `POST /transitionOrder`. Cards show `#CODE`, a reply countdown and the ready-by time. |
| Customer app | Statuses read "Awaiting vendor", "No reply" (expired) and "Cancelled", with the ready-by time and the same `#CODE`. "Out for delivery" is no longer shown for orders that are only ready. |
| Cart | One restaurant per cart. Adding from another restaurant asks to start a new cart. |
| Reliability fixes found by the e2e run | Failed transactions now roll back (before, a refused double-accept left the order locked). Aborted commits are retried. A Worker boot crash from an exported constant is fixed. SMS held back by the hourly cap are logged as `rate-capped`. |
| Launch switch | `system_settings/global.vendorLinks.enabled`. Until it is `true`, the placed SMS and the sweep behave exactly as before. |

**Tests:**
- Worker: 65 pass.
- Rules: 56 pass, including the new `vendor_links` / `order_events` rules.
- e2e: **27 checks pass** against the emulator:
  ```bash
  firebase emulators:exec --only firestore --project sosika-dev "bash scripts/e2e-vendor-links.sh $PWD"
  ```

### Decisions for you
- **The customer phone is now in every vendor SMS and on the link page, as you chose.** The dashboard still hides it from free-tier vendors as a premium upsell ("Unlock"). That paywall no longer protects anything. Either drop it or change what premium offers.
- Your `workers/.dev.vars` still holds the example placeholder instead of the sosika-dev key. The emulator path above works without it. Running against real sosika-dev needs the key pasted in.

### Deploy (in this order)
1. **Merge:**
   ```bash
   git switch main
   git merge --ff-only vendors/order-links
   ```
2. **Worker:**
   ```bash
   cd workers && npm ci && npm test && npx wrangler deploy
   ```
   - Check `wrangler whoami` shows the sosika.app account.
   - The new minute cron starts, but it reads one settings doc and stops while the switch is off.
   - Smoke test:
     ```bash
     curl -s https://sosika-api.sosika-app.workers.dev/v/AAAAAAAAAA | grep -o "Link hii haipo"
     ```
3. **Rules:**
   ```bash
   firebase deploy --only firestore:rules --project sosika-6442a
   ```
4. **Frontend:** `git push origin main` (Netlify). Then open `https://app.sosika.co.tz/v/AAAAAAAAAA`. It must show the Sosika "Link hii haipo" page, not the app; that proves the proxy works. The dashboard's Accept and Decline now go through the server: push only, no SMS yet.
5. **Turn it on:** Firebase console → Firestore → `system_settings/global` → add a map `vendorLinks` with `enabled` (boolean) = `true`. `orderTimeouts` is optional.
6. **Live test** on "Sosika Eat" (your own number):
   - Place an order. You get the vendor SMS with the link. Tap it, accept with 10 min, and you get the customer "amethibitisha" SMS.
   - Place a second order and ignore it. Expect the reminder at 3 min, the ops alert at 6 and the expiry SMS at 10.

### Rollback
| Problem | Do |
|---|---|
| Anything about the new SMS or sweep | Set `vendorLinks.enabled` to `false`. Instant, and back to the old behaviour. |
| Worker | `npx wrangler rollback`. **Roll Netlify back too:** the new dashboard calls `/transitionOrder`, which the old Worker doesn't have. |
| Frontend only | Netlify → previous deploy. The old dashboard writes status directly, which the rules still allow. |

### Cost and monitoring
- **SMS per order:**
  - answered order: 4 (placed: ops, customer, vendor; plus customer accepted);
  - unanswered order: 6–7 (reminder, ops alert, customer and ops expiry).
  - Each order's real count is in `order_notifications/{id}.smsSegments`.
- **Firestore:** about 2 reads a minute from the sweep, roughly 3k a day. That is well inside the free 50k.
- **`npx wrangler tail`:** watch `[sweepOrders] {...}` lines (printed only when something happened) and `[vendorLink] POST failed`.

## S1 · `sms/sendafrica`: SMS provider switched from Meseji to SendAfrica (not deployed)

Requested 2026-11-30 because of technical issues with Meseji. Only the Worker changes; there are no rules changes and no frontend behaviour changes.

### What changed
| Area | Change |
|---|---|
| Sender | `workers/src/lib/meseji.ts` → `workers/src/lib/sms.ts`. It does `POST https://api.sendafrica.online/v1/sms/` with header `X-API-Key` and body `{to: "2557…", message, from?}`. A send counts as OK only on a 2xx with `success: true`. Errors are logged as `http-<status>[:<code>]`, `timeout` (10 s) or `unexpected-response`. |
| Secret | `SENDAFRICA_API_KEY` replaces `MESEJI_API_KEY`. Empty means dry run, exactly as before: SMS text is logged in `order_notifications`, never sent. |
| Sender ID | New var `SMS_SENDER_ID` in `wrangler.toml`. Empty means SendAfrica's default sender `SENDAFRICA`. Set it to your ID once SendAfrica approves it. |
| SMS log | Each `order_notifications/{id}.sms[]` entry now also stores SendAfrica's `messageId` and `credits`, and the doc keeps a `smsCredits` total (the real charge, next to the estimated `smsSegments`). |
| Encoding | Unchanged. SendAfrica bills like Meseji did (GSM-7: 160 per single SMS and 153 per part; Unicode: 70/67), so the GSM-7 helpers still apply. |

**Tests:**
- Worker: 72 pass, including the new `test/sms.test.ts` (request shape, sender ID, errors, timeouts, dry run).
- e2e: 27 pass against the emulator, three runs in a row. The sweep checks now poll instead of sleeping a fixed 4 s, which was flaky.

### Not done (later, if wanted)
- **Delivery reports.** SendAfrica can POST `sms.delivered` / `sms.failed` to a webhook signed with `X-SendAfrica-Signature` (HMAC-SHA256). The stored `messageId` is what a future `/smsWebhook` would match on.
- **Balance alert.** A daily cron could call `GET /v1/credits/balance` and SMS ops when it runs low. The docs don't show that endpoint's response shape yet, so check it with curl first.

### Deploy
1. **SendAfrica dashboard:**
   - Create an API key (Developer → API Keys; it is shown once). Use a separate key for dev.
   - Top up credits.
   - Request a sender ID such as `SOSIKA`. It must be 3–11 characters and is approved by review.
2. **Test the key from your terminal**, to your own phone:
   ```bash
   curl -s -X POST https://api.sendafrica.online/v1/sms/ \
     -H "X-API-Key: $SENDAFRICA_API_KEY" -H "Content-Type: application/json" \
     -d '{"to":"2557XXXXXXXX","message":"Sosika test"}'
   ```
   Expect `"success": true` and the SMS on your phone.
3. **Merge:**
   ```bash
   git switch main
   git merge --ff-only sms/sendafrica
   ```
4. **Secret, then deploy** (check that `npx wrangler whoami` shows the sosika.app account):
   ```bash
   cd workers
   npx wrangler secret put SENDAFRICA_API_KEY
   npm ci && npm test && npx wrangler deploy
   ```
   If the sender ID is already approved, first set `SMS_SENDER_ID = "SOSIKA"` in the top `[vars]` block and commit it.
5. **Live test:** place an order to your own number. You should get the SMS. Then check `order_notifications/{id}.sms`: each entry should have `ok: true`, a `messageId` and `credits`.
6. **After a quiet week:**
   ```bash
   npx wrangler secret delete MESEJI_API_KEY
   ```
   Until then it is the rollback path.

### Rollback
`cd workers && npx wrangler rollback` restores the previous Worker version, which still reads `MESEJI_API_KEY`. Nothing else changed, so nothing else needs rolling back.

### Monitoring
- **`npx wrangler tail`:** watch for `[sms] rejected (...)` and `[sms] unexpected response`.
- **Credits:** SendAfrica dashboard balance, plus `smsCredits` per order. Expect about 4 credits per answered order and 6–7 per unanswered one.


## A1 · `admin/telemetry`: server-side data for the new admin console (not deployed)

First of four admin branches (A1 telemetry, A2 shell, A3 insights, A4 people); the full plan was approved 2026-11-30. A1 only collects and serves data; the screens come in A2 and A3. Deploy it first so history builds up.

### What changed
| Area | Change |
|---|---|
| SMS records | Every SMS attempt writes `sms_messages/{id}` in the same transaction as the per-order log. Fields: order, key, role, vendor, last 3 digits of the phone (no full number), segments, credits, status `accepted` / `send_failed`. The delivery-code SMS now goes through the same path. |
| Delivery reports | New `POST /smsWebhook`. It checks the `X-SendAfrica-Signature` HMAC, sets `delivered` / `failed` with timestamps and latency, and ignores replays. If a vendor's new-order SMS fails while the order is pending, ops gets one SMS with the vendor's phone and the link. |
| Vendor links | The link page embeds a 1×1 image. Browsers load it, preview bots don't, so it marks real opens on the link doc (`firstOpenedAt`, `lastOpenedAt`, `opens`, at most one write per minute). Acting through the link records `actedAt` and `action`. Orders now carry `acceptedBy` / `declinedBy` (`vendor_link` / `vendor` / `admin`). |
| Metrics | `lib/metrics.ts` `computeDay()` covers orders, money, hours, response times, decline reasons, the SMS funnel, the link funnel, per-vendor numbers, top items, and new vs returning customers. Every night at 00:10 EAT it writes `metrics_daily/{day}` and `customer_stats/{phone hash}`. |
| Health | The minute cron writes `system_health/worker` (heartbeat and last sweep counts). Errors are counted in `health_daily/{day}.errors.{tag}`. The SendAfrica balance is checked nightly, and ops gets an SMS when it's below `system_settings/global.alerts.smsBalanceMin` (default 200). Workers Logs is turned on (`[observability]`). |
| Admin API | `POST /admin/metrics/today`, `/admin/web`, `/admin/smsBalance` and `/admin/rebuildMetrics {day}` are admin-only. Rebuilds are written to `admin_audit`. |
| PostHog | SPA page views, JS error tracking and web vitals are on, and debug is only on in dev. `/admin` and `/v/` traffic is excluded. The Worker reads PostHog through HogQL with a personal key. |
| Rules / indexes | Admins can read `sms_messages`, `metrics_daily`, `customer_stats`, `system_health`, `health_daily`, `admin_audit` and `vendor_links`; nobody can write them from a client. Three composite indexes were added for the console's queries. |

**Tests:**
- Worker: 92 pass (+20 in `test/telemetry.test.ts`).
- Rules: 57 pass.
- e2e: 51 checks pass on the emulator. They cover the pixel, the acted fields, SMS records, signed and unsigned webhooks, the failed-vendor-SMS ops alert, the heartbeat, and a real rollup run.

### Deploy (in this order)
1. **Merge:**
   ```bash
   git switch main
   git merge --ff-only admin/telemetry
   ```
2. **Rules and indexes:**
   ```bash
   firebase deploy --only firestore:rules,firestore:indexes --project sosika-6442a
   ```
   Wait until the new indexes show **Enabled** in the Firebase console.
3. **Worker:**
   ```bash
   cd workers
   npx wrangler whoami
   npm ci && npm test && npx wrangler deploy
   ```
4. **Delivery reports.**
   - In the SendAfrica developer portal, add the webhook `https://sosika-api.sosika-app.workers.dev/smsWebhook` for your API key, with events `sms.delivered` and `sms.failed`.
   - Copy the secret it shows (it is shown only once), then:
     ```bash
     npx wrangler secret put SENDAFRICA_WEBHOOK_SECRET
     ```
   - Until this secret is set, the endpoint answers 503 and SendAfrica will retry.
5. **PostHog** (optional until A3 ships the Web page):
   - Create a personal API key (PostHog → Settings → Personal API keys) with `query:read` for this project only. Store it with `npx wrangler secret put POSTHOG_PERSONAL_API_KEY`.
   - Set `POSTHOG_HOST` (`https://us.posthog.com` or `https://eu.posthog.com`, whichever region your project lives in) and `POSTHOG_PROJECT_ID` in the top `[vars]` of `wrangler.toml`, commit, and deploy again.
6. **Frontend:** `git push origin main` (Netlify), for the PostHog settings.

### Check it works
- **Vendor link opens:** open any vendor link in a browser. Within a minute, `vendor_links/{token}` gets `firstOpenedAt`.
- **SMS records:** a new order creates `sms_messages` docs. Once the webhook is set up they move to `delivered` within a few seconds to minutes.
- **Heartbeat:** `system_health/worker.sweepAt` updates every minute.
- **First rollup:** after 00:10 EAT, `metrics_daily/{yesterday}` exists.

### Rollback
`npx wrangler rollback` and/or Netlify's previous deploy. Every A1 write is additive and nothing customer-facing reads it. Rules can stay; they only add admin reads.

### Cost
- One extra write per SMS, plus one per delivery report.
- At most one write a minute per opened link.
- About 1,440 heartbeat writes a day.
- The nightly rollup reads that day's orders, SMS and links, and writes one doc plus one per customer.
- "Today" in the console reads only when an admin looks, with a 60 s cache.
- PostHog: page views and web vitals add events; the free tier is 1M a month.

## A2 · `admin/shell`: the new admin console (not deployed)

Built on `admin/telemetry` (A1), so merge A1 first.

### What changed
| Area | Change |
|---|---|
| Shell | `/admin/*` is lazy-loaded (`src/pages/admin/AdminApp.tsx`), so customers no longer download the admin or Leaflet. It has a sidebar grouped into Operations, Messaging, People, Catalog and Money, a URL per section (`/admin/orders`, `/admin/menu`, …), ⌘K / "/" quick search (sections, plus order search by id, code or phone), and a mobile drawer. Light, dark and system themes come from the app's theme tokens. Sections are registered in `src/pages/admin/nav.tsx`. |
| Primitives | `src/components/admin/ui/`: `Button`, `Input`/`Select`/`Switch`, `Panel`/`PageHeader`, `Badge` and the status map, `StatTile`, `DataTable`, `Tabs`, `Sheet`, toasts and confirm dialogs, `DateRangePicker`, and formatting helpers. |
| Orders | Rebuilt. The range is bounded (latest 500), with status tabs, search (also via `?q=`), and a details sheet with call and WhatsApp buttons. **Status changes go through `/transitionOrder`** (server state machine plus audit log) instead of direct writes. New admin-only moves: ready → on the way → delivered, and cancel from preparing/ready/on the way. |
| Overview | Rebuilt on bounded data. Wallet totals, photo counts and actual photo-reward payouts are server-side `count()`/`sum()` aggregations. The hardcoded 1000 TZS fallbacks and the dead `app_entries` panel are gone. |
| Map | Bounded orders, and vendors are read once. **No more invented positions:** orders without a location are counted ("48 without a location") instead of being drawn near the vendor. The average distance is measured from real routes. |
| Push | The subscriber count is a server `count()`; it used to download every token. |
| Other tools | Moved in and restyled onto the theme tokens by a codemod; behaviour is unchanged. `alert()` became toasts and `window.confirm` a confirm dialog. VendorManager's three forms and MenuItemManager's edit and price-history modals are now separate files, and the three copied Cloudinary uploaders use `services/cloudinary.ts`. |
| Customer popup | The "Free Delivery is Back" announcement no longer opens on admin or vendor pages. |

**Checks:**
- `tsc -b` and `vite build` pass. Admin is its own chunk (`AdminApp` 80 KB, `MapSection` 166 KB, both out of the main bundle).
- Worker: 93 tests pass (+1 for the admin moves).
- No lint errors in the new files.
- Walked through Overview, Orders (with the sheet), Menu and Map on the emulators, in dark and light, at desktop and 390 px. At 390 px there is no sideways scroll.

### Deploy
1. Merge, after A1:
   ```bash
   git switch main
   git merge --ff-only admin/shell
   ```
2. Deploy the Worker first (new admin moves):
   ```bash
   cd workers && npm ci && npm test && npx wrangler deploy
   ```
3. Deploy the frontend: `git push origin main` (Netlify).
4. Check:
   - open `https://app.sosika.co.tz/admin`, sign in, and click through every section;
   - change an order's status from its sheet and see a row in `order_events`;
   - make sure `/admin/recipes` still opens.

### Rollback
- **Frontend:** Netlify → previous deploy brings back the old one-page dashboard.
- **Worker:** `npx wrangler rollback`. The old dashboard doesn't use the new moves.

## A3 · `admin/insights`: insight pages (not deployed)

Built on `admin/shell` (A2): merge A1, then A2, then A3.

### New pages
| Page | What it shows |
|---|---|
| **Overview** (extended) | Today so far against the same weekday last week: orders, order value, vendor accept rate and typical reply time. A 30-day orders chart. A red strip when orders need attention. The range figures from A2 stay below. |
| **Live** | Orders still moving, grouped as needs attention / awaiting vendor / preparing / ready and on the way. Each shows the step in the 3/6/10 chase and the time left before expiry. Actions: **Act for vendor** (opens the vendor's link page), **Re-send SMS** (at most once per 2 min, audited), call the customer, and open the order sheet. |
| **SMS** | Sent, accepted, problems, credits and balance. SMS per day by outcome, with breakdowns by recipient and by message. The top errors and the latest 50 failed SMS (live). It states plainly when delivery reports aren't set up. |
| **Vendor links** | Opened %, answered-by-link %, time to open and time to answer. A funnel. A per-vendor table that flags vendors who **never open** their links. The latest 40 links with their result. |
| **Web** | PostHog data: visitors, page views, sessions, visit→order conversion, visitors per day, top pages, sources, devices, Core Web Vitals (p75, rated good / needs work / poor) and the top JavaScript errors. Links into PostHog. It shows setup steps until the PostHog key is configured. |
| **Customer insights** | Customers, repeat rate, orders per customer, new vs returning per day, a weekday × hour heatmap, delivery vs pickup, and top items. |
| **Health** | Heartbeats (sweep, nightly rollup, balance check, with SendAfrica's raw balance reply when it isn't a number), integration status, Worker errors per day and by source, **Rebuild metrics** (backfills past days one at a time with progress and a stop button), and admin activity (the audit log). |
| **Settings** | The vendor-links switch (with a confirm), the reminder / ops alert / expiry minutes (validated), and the low-balance threshold. Saved through the Worker and audited, so `system_settings` no longer needs hand-editing in the Firebase console. |

**Worker:** `POST /admin/status` (which integrations are configured, with no secrets), `/admin/settings` (validated and audited), and `/admin/resendVendorSms` (pending orders only, once per 2 min, audited).

**Charts:** recharts, in the admin chunks only. Colours are the dataviz reference palette as `--viz-*` tokens, with separate light and dark steps.

**Checks:**
- `tsc -b` and `vite build` pass; each page is its own chunk (3–8 KB).
- Worker: 94 tests pass.
- No lint errors in the new files.
- Overview, SMS, Vendor links, Customer insights and Health were checked on the emulators against 30 days of synthetic data.

### After deploying
1. **Merge and deploy**, Worker first:
   ```bash
   git switch main
   git merge --ff-only admin/insights   # includes A2
   cd workers && npm test && npx wrangler deploy && cd ..
   git push origin main
   ```
2. **Backfill history:** in Health → Rebuild metrics, pick the day A1 went live up to yesterday and click Rebuild. Days before A1 work too for orders, but have no SMS or link data.
3. **Turn on links:** with no deliveries yet, flip Settings → Vendor order links when you're ready. It's the same switch as `vendorLinks.enabled`.

## A4 · `admin/people`: user management (not deployed)

Built on `admin/insights` (A3), so merge A1 → A2 → A3 → A4. This branch includes all of them.

### What changed
| Page | What you can do |
|---|---|
| **Customers** (new) | Signed-in customers (latest 500 by activity), searchable by name, email, phone or uid. The details sheet shows the sign-in account (providers, created, last sign-in, blocked or not), orders by account and by phone, total spent, Sosika Cash balance, free-delivery pass and devices with push. **Actions:** block or unblock sign-in, and sign out everywhere. Both go through the Worker and are audited. You can't target yourself or another admin. |
| **Vendors** (rebuilt) | A directory with 30-day columns: orders, accepted %, typical reply time, link opens, and whether they have a login. Filters: not approved, no phone, slow to reply (over 20% expired, or never opens links). The vendor sheet has the scorecard (accept/decline/expire, decline reasons, reply time, link use, order value), recent orders, approve/suspend and open/close switches, edit profile (the existing modal), and Menu (the catalog filtered to that vendor). Add vendor, Add item and Bulk import are tabs. |
| **Riders** (new, read-only) | Rider sign-ups with their status, and a sheet with the submitted document details (NIDA masked to the last 4 digits). Approving riders and reviewing photos arrive with the rider milestone (M9). |

**Worker:** `POST /admin/users/lookup`, `/admin/users/setDisabled` and `/admin/users/revokeSessions`, via the Identity Toolkit REST API (`lib/authAdmin.ts`). Worker tests: 96 pass.

**Index:** `orders (vendor_ids array-contains, timestamp desc)`, for a vendor's recent orders.

**Before using Customers' block and sign-out:** the Worker's service account (`FIRESTORE_SERVICE_ACCOUNT_KEY`) needs the **Firebase Authentication Admin** role.
- A `firebase-adminsdk-…` account has it already.
- If yours is a custom account, add the role in Google Cloud → IAM for `sosika-6442a`.
- Without it, the sheet shows "Couldn't load the sign-in account" and the buttons fail; nothing else is affected.
- Blocking takes effect for new sign-ins immediately; open sessions end within about an hour, when their token next refreshes.

### Deploy (the whole admin series at once)
1. **Merge:**
   ```bash
   git switch main
   git merge --ff-only admin/people
   ```
2. **Rules and indexes:**
   ```bash
   firebase deploy --only firestore:rules,firestore:indexes --project sosika-6442a
   ```
   Wait until the indexes show **Enabled**.
3. **Worker:**
   ```bash
   cd workers && npm ci && npm test && npx wrangler deploy && cd ..
   ```
4. **Frontend:** `git push origin main`.
5. **Backfill:** Health → Rebuild metrics, from the day A1 went live to yesterday.

## C1 · `admin/c1-foundations`: vendor approval locked down, audit log (not deployed)

Branched from `main`. First of the admin control-plane series (C1 foundations, C2 SMS control, then accounts, rider review, login-as, activity, extra levers).

- **Security fix:** a vendor could set root `is_approved`, `is_featured` or `featured_rank` on their own doc, which the customer app filters on. `firestore.rules` now blocks those on self-create and self-update (the vendor client never wrote them). 6 new rules tests; two of them fail against the old rules.
- **`POST /admin/vendors/update {vendorId, approved?, open?}`:** approve/suspend and open/close now go through the Worker and are audited with before/after. The console's vendor toggle calls it.
- **Audit log** section (System): search, action filter, load older, a detail panel with what changed. Health keeps a short "latest" list.
- `/admin/*` has a per-IP rate limit (RL_EXPENSIVE, 30/min).

**Deploy order for the whole admin series: `docs/deploy-admin-series.md` (Worker → frontend → rules).** **Rollback:** redeploy the previous rules and Worker; the old client's direct writes work again under the old rules.

## C2 · `admin/c2-sms-control`: the owner controls SMS (not deployed)

Built on C1.

### What you can control (Admin → SMS)
| Tab | What it does |
|---|---|
| **Routing** | A grid of every event × recipient (customer, vendor, ops, rider) with an on/off switch per message. Ops can be several phone numbers. Per-vendor exceptions: mute a vendor (ops still gets the reply link) or send theirs to another phone. |
| **Messages** | The wording of every SMS with `{{variables}}`, a live preview and SMS-part count, GSM-alphabet and required-variable checks, reset to default, send a test to your phone, and a history with restore. |
| **Timing & safety** | Extra vendor reminders (up to 2, between the first reminder and expiry), hourly limits per role, new-order SMS window, handover-code limits, **Pause all SMS** and **Dry run**. The three order timeouts stay in Settings (shown here for context). |

Newly sendable, **off by default**: customer SMS on ready, on the way, delivered and cancelled. Rider messages exist but are inert until rider dispatch merges.

### How it works
- `admin_config/sms` (admin-read, Worker-write only; not `system_settings/global`, which is public) holds the settings. `admin_config_history` keeps a snapshot per save. Saves go through `POST /admin/sms/save` (validated, audited, history written).
- `workers/src/lib/smsCatalog.ts` lists every message with its variables and default text; the defaults are tested byte-identical to the old hardcoded texts. `lib/smsConfig.ts` parses leniently (a bad stored value falls back to its default, so SMS can't break) and caches 30 s per isolate. Idempotency keys and metrics keys are unchanged.
- Client text is still cleaned before it reaches a template variable; templates can only use their message's variables, must be GSM-7, and must keep required ones (e.g. the vendor reply link).
- Worker tests: 124 pass (26 new). Rules tests: 63 pass. `scripts/e2e-sms-control.sh` runs the config end to end on the emulator (`E2E_PORT` picks the port).

### Deploy
1. **Order: `docs/deploy-admin-series.md`** (Worker → frontend → rules). With no `admin_config/sms` document, behaviour is exactly as before.
2. Open Admin → SMS → Routing to check the grid, send yourself a test from Messages, then change things.
**Rollback:** Pause/Dry run can be undone from the page. To revert fully, redeploy the previous Worker; an unread `admin_config/sms` is harmless.

### Notes
- Pausing doesn't queue: an order's accepted/expired SMS missed while paused isn't re-sent. It is logged on the order as "paused".
- The original accepted/declined/expired SMS still follow the vendor-links launch switch in Settings.
- Config changes reach every Worker within about 30 seconds.

## C3 · `admin/c3-accounts`: account management (not deployed)

Built on C2 (and C1).

### What you can do (Admin → People → Accounts)
- **One directory** of customers (latest 500 by activity), vendors and riders, with search by name, phone, email or id.
- **Edit details** (Details tab), kept in step across the sign-in account and the profile: customer name, email, phone; vendor owner name, login email, phone; rider name and phone (a rider's phone is also their sign-in, so it moves too). Changing a customer's phone asks you to confirm, because their orders, Sosika Cash and free-delivery pass stay with the old number.
- **Sign-in & security tab:** block or unblock, sign out everywhere, reset a vendor's password or a rider's 6-digit PIN (with a Generate button; the new secret is shown once with a copy button and is never written to the audit log). A vendor with no login yet gets a **Create login** form.
- **Create account:** a customer (name + phone, signs in with an SMS code), a vendor login (for a vendor you've already added under Vendors; the login uses the vendor's id so nothing else needs migrating, with the email pre-verified because the dashboard requires it), or a rider (phone + PIN; they still submit documents and wait for review). **Admins can't be created or changed here.**

### Worker
`POST /admin/accounts/create`, `/update`, `/resetCredential` (routes/adminAccounts.ts), and `createUser` / `updateUser` / `manageableUser` in `lib/authAdmin.ts` (Identity Toolkit REST). Every route is admin-only, refuses your own account and other admins, audits before/after, and turns "email already used" and similar into plain messages. Worker tests: 149 pass (23 new, including the routes run against an in-memory Firestore and Auth).

### Notes
- The Worker's service account needs the **Firebase Authentication Admin** role (same as A4's block/sign-out).
- Rider accounts follow the rider app on `feature/rider-dispatch` (`r<digits>@riders.sosika.app` + PIN). They'll only work in the app once that branch merges; the rules for rider signup on `main` are reconciled in C4.
- Not done here (later milestones): approving riders and viewing their documents (C4), login-as (C5), activity (C6). Vendor profile and menu edits stay in Vendors.

### Deploy
Order: `docs/deploy-admin-series.md` (no rules or index changes in C3). **Rollback:** redeploy the previous Worker; created accounts remain valid.

### Running the admin console locally against the emulators
`npm run dev:emulators` plus a dev Worker pointed at the emulators:
```bash
firebase emulators:start --only auth,firestore,storage --project sosika-dev
cd workers && npx wrangler dev --env dev --port 8787 \
  --var FIRESTORE_EMULATOR_HOST:127.0.0.1:8080 --var FIREBASE_AUTH_EMULATOR_HOST:127.0.0.1:9099
npx vite --mode emulators --port 4173   # 4173 is in the dev Worker's CORS list
```
The Auth emulator issues unsigned tokens, so the Worker reads them without a signature check, **only** when `FIREBASE_AUTH_EMULATOR_HOST` is set to a loopback address (`127.0.0.1`, `localhost`, `[::1]`). Production never sets it, a non-loopback value is ignored, and the token's project and expiry are still checked (`lib/verifyIdToken.ts`, with tests). Create an admin in the Auth emulator with `setCustomUserClaims(uid, { admin: true })`.

## C4 · `admin/c4-rider-review`: rider review (not deployed)

Built on C3 (stacked: C1 → C2 → C3 → C4).

### What you can do (Admin → People → Riders)
- **Review queue** with tabs: To review (oldest first, with how long they've waited), Asked to resubmit, Approved, Suspended, Rejected, Signing up, All. It opens on To review when there's work in it.
- **Rider sheet:** phone, vehicle, plate, NIDA number (shown as the last 4 digits; **Show** reveals it and is recorded in the Audit log), when they submitted, resubmission count, the three document photos (NIDA, licence, selfie) as tiles with a full-screen viewer (arrows to compare the selfie with the ID, click to zoom), the history of every submission and decision, and the decision panel.
- **Decisions:** Approve, Ask for changes, Reject (both need a short note), Suspend (needs a note, takes them offline) and Lift suspension. Each one records who decided and why, appends to the rider's review history, is audited with before/after, and **tells the rider by SMS and push**. The three SMS (approved, asked to resubmit, not approved) are editable under SMS → Messages and switchable under Routing; they ship **on**, unlike the other newer messages, because a person is waiting on the decision.
- Guard rails: you can only approve a rider who has submitted and has documents on file; reject / ask-for-changes only from sensible states; you can't act on an admin's own account.

### Worker
`POST /admin/riders/documents` (documents with the NIDA masked, plus history) and `POST /admin/riders/review` (`routes/adminRiders.ts`). Document images come back as `images: [{key, label, url}]` and only https links are passed on, so moving the photos from public Cloudinary links to private Storage later changes only this route, not the console. Worker tests: 164 pass.

### Rules
Reconciled `main`'s rider rules with what the rider app on `feature/rider-dispatch` writes: `pinEmail` and `vehicleType` are now allowed on signup, and `vehicleType` on draft edits. Without this the rider app's signup would be refused after merging. New rules tests (73 total) cover riders (signup, draft edits, submitting, going online, reads, documents, review log) and `users`; the rider cases fail against the old rules.

### Notes
- Rider KYC photos are still public Cloudinary links (known, tracked for M9). The console just shows them.
- Nothing pushes to riders until they have a notification token (rider app on its branch); SMS works with just the phone number.
- Not in C4: rider payments/ledger (branch only), login-as (C5), activity (C6).

### Deploy
Order: `docs/deploy-admin-series.md`. **Rollback:** previous rules and Worker; riders stay as they were.

## C5 · `admin/c5-impersonation`: log in as a user (not deployed)

Built on C4 (stacked C1 → C5). The riskiest piece of the admin series, so it's deliberately narrow.

### What you can do (Admin → Accounts → a customer, vendor or rider → **Log in as**)
Click it, optionally say why, confirm, and a **new tab** opens signed in as that user (their customer app, vendor dashboard, or rider app once it's on `main`). A red bar at the top shows who you are, how long is left, and an **Exit** button; the session ends itself after 60 minutes. Your own admin session is untouched.

### How it works
- `POST /admin/users/impersonate {uid, reason?}` mints a **2-minute Firebase custom token** (RS256, signed with the service-account key already used for Firestore, so no new IAM role) whose only extra claim is `imp` (your uid) plus your email. It never carries `admin`. You can't do it to yourself or another admin, or to a **blocked** account, and it's limited to 20 per admin per hour. Each start is audited with your reason.
- The token goes in the URL **fragment** (never sent to a server) and is wiped from the address bar and history on arrival.
- **Session isolation:** in a log-in-as tab both Firebase Auth instances keep their session in that tab's `sessionStorage` (`src/firebase.ts`, `src/lib/impersonation.ts`), so the browser's shared storage, and your admin login, aren't touched.
- The Worker treats an `imp` token as that user with **no admin power** and rejects it after 60 minutes from sign-in, however many times it refreshes. Every Worker request made in the session is written to the Audit log under **your** name ("impersonated request", with who you were acting as), and an order the "vendor" accepts has `actor.via = <your uid>` in `order_events`.
- **Blocked while logged in as someone:** registering the browser for that user's push notifications (client guard and Firestore rules), writing rider location/presence (rules), `/verifyVendorSubscription`, and analytics events. Everything else works as that user, including real SMS to customers when a vendor action sends one.

### Known limits
- Direct Firestore writes from the user's app (e.g. a vendor editing their menu) go straight to Firestore, not through the Worker, so they aren't in the Audit log; only the session start and Worker calls are. The banner says the actions are real.
- There is no MFA on admin sign-in yet. This feature makes that more important: anyone who takes over an admin account can act as any user. Recommended next (C7): TOTP MFA for admins.
- The vendor dashboard requires a verified email; accounts created from the console are verified, old self-signups are verified only if they confirmed their email.

### Tests and checks
Worker: 176 pass (new: token signing verified with a public key, claim handling, one-hour cap, route guards, blocked routes, audit trail, order-event actor). Rules: 77 pass (3 new rules tests fail on the old rules). Checked end to end in a browser against the emulators: vendor and customer log-in-as, banner, Exit, admin session unaffected, accept-order recorded with `via`, audit rows. To run it locally see "Running the admin console locally against the emulators" under C4; the Auth emulator mints and accepts unsigned tokens on loopback only.

### Deploy
Order: `docs/deploy-admin-series.md`. Nothing to configure. **Rollback:** previous Worker (the button then just fails) and rules. Sessions already open end within the hour.

## C6 · `admin/c6-activity`: activity monitoring (not deployed)

Built on C5 (stacked C1 → C6).

### What you can do
- **Admin → People → Activity (new):** vendors online now / seen today, riders online now, and a **Needs attention** list, each item with a severity and an "Open in Accounts" link (it opens the right tab with the search filled in):
  - riders whose application has waited more than a day (three days = act now);
  - approved vendors whose orders keep expiring (30% or more of the last 30 days, 50% = act now);
  - vendors with a login nobody has seen for a week (firmer at two weeks with no orders; if they still get orders it says they may be answering by SMS link);
  - customers whose orders keep failing (3 or more declined, expired or cancelled in 14 days).
  Below it, vendor and rider tables with last seen, 30-day orders and the no-reply rate.
- **Accounts → Last active column** for the accounts on the tab (the first 300), and an **Activity tab** on each account: the sources of "last seen" plus a merged timeline: orders, who moved them (an admin acting as the vendor is called out), reply-link use, SMS sent/delivered/failed, wallet activity, rider review history and admin actions on the account (including log-in-as sessions).

### How "last seen" works
No single signal covers everyone, so it blends: Firebase Auth's last token refresh (the app was open, about hourly while it is), the last authenticated request to the Worker (`user_presence/{uid}`, written at most once per 10 minutes per user, never for admins or log-in-as sessions), and the last sign-in. Guest customers have no sign-in; for them orders are the signal.

### Worker
`POST /admin/accounts/activity`, `/admin/activity/lastSeen` (up to 300 uids per call) and `/admin/activity/overview` (`routes/adminActivity.ts`, pure logic in `lib/activity.ts`, presence in `lib/presence.ts`). Every read is bounded and uses single-field equality queries, so **no new Firestore indexes**. `user_presence` is admin-read and Worker-write only in the rules (tested). Worker tests: 194 pass.

### Notes
- The overview reads the vendors and riders collections plus 30 daily-metrics docs and up to 1,000 recent orders, so it takes a couple of seconds. It loads on demand (and with Refresh), not on a timer.
- The metrics-based flags need the daily rollup to have run (Health → Rebuild metrics fills gaps).
- Checked in a browser against the emulators with seeded data: the Activity page, the deep link into Accounts, the Last active column and an account's Activity tab. The emulator stamps a sign-in at account creation, so in local testing every new account looks "online".

### Deploy
Order: `docs/deploy-admin-series.md` (the rules add `user_presence`; until they're live the history/last-seen reads degrade quietly). **Rollback:** previous Worker and rules; presence docs are harmless.

## C7 (first part) · `admin/c7-levers`: admin roles and two-step verification (not deployed)

Built on C6 (stacked C1 → C7). The rest of C7 (kill switch, ordering hours, audited pricing/promotion writes) is still to come.

### Roles
Three access levels, set with the `adminRole` claim by an owner outside the console (`node scripts/set-admin-claim.mjs helper@sosika.app --role=support`). **An admin with no role is an owner**, so nobody who is an admin today loses access.

| | Viewer | Support | Owner |
|---|---|---|---|
| Look at everything (orders, accounts, activity, audit) | ✓ | ✓ | ✓ |
| Move an order, re-send a vendor SMS, review riders, block / sign out an account, reveal a rider's NIDA number | | ✓ | ✓ |
| Edit or create accounts, reset sign-ins, **log in as**, SMS settings, order settings, vendor approval, pricing, promotions, menu, wallets, broadcasts | | | ✓ |

Enforced in three places: the **Worker** (every `/admin/*` route has a minimum role; a route not listed is owner-only, so a new route is locked until someone decides: `workers/src/lib/roles.ts`), **`firestore.rules`** (every admin can read; only an owner can write from the browser), and the **console** (menu sections and buttons a role can't use are hidden or read-only; `src/lib/adminRole.ts`). A role claim with an unknown value counts as viewer.

### Two-step verification (authenticator app)
- **Admin → System → Security:** your role, and a setup flow: scan a QR code (or type the key) into an authenticator app, confirm with a code, and you're signed out so you can sign in with it. Then **Make it mandatory for my account** (only works from a session that used the code, so you can't lock yourself out untested).
- Once mandatory (the `mfa` claim), a session that skipped the code is **not an admin** on the Worker **or in Firestore**: a stolen password alone opens nothing. Sign-in asks for the code after the password.
- **Turning it off is a script, not a button** (`--mfa=off`), so a stolen session can't do it. Until it's on, every admin sees a banner on every page.
- Rollout is per admin and reversible, so it can't strand anyone: enrol, check you can sign in with the code, then make it mandatory.

### Before you can use it (one-time, Firebase console)
Authentication → **Settings → upgrade to Identity Platform**, then **Sign-in method → Multi-factor authentication → enable**, and allow **authenticator apps (TOTP)**. Until then the setup button shows a message saying exactly this.

### Tests and checks
Worker: 206 pass (roles, claims, guards, MFA route, owner-only routes outside `/admin`). Rules: 83 pass (roles, support/viewer writes refused, second-factor required once switched on, ordinary users unaffected). Checked live against the emulators: signed in as support (trimmed menu, read-only details, no "Log in as", banner, Security page) and called the running Worker as viewer, support and owner (the matrix above held for every route tried).
**Not verified:** the authenticator enrolment and the code prompt at sign-in. The Auth emulator doesn't support authenticator apps (it answers "Missing phoneEnrollmentInfo"), so this needs a check against the real `sosika-dev` project once TOTP is enabled there.

### Deploy
1. Frontend + Worker + rules together are fine: nobody is affected until an admin switches things on (no role = owner, no `mfa` claim = no second-factor check). Deploy the rules **after** the Worker (see `docs/deploy-admin-series.md`).
2. Enable TOTP in Firebase (above), set your own account up, make it mandatory, then give teammates roles.
**Rollback:** previous Worker/rules/frontend. Admins who turned MFA on keep the claim; remove it with `--mfa=off` if you roll back the sign-in screen. New client dependency: `qrcode` (both lockfiles updated).
