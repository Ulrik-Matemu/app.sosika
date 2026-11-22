# Security branch: critical fixes (C1–C6)

This is the version merged into **`main`** (branch `security/critical-fixes-main`). It contains **only the security fixes**, with no rider dispatch. Nothing has been deployed.

> **Rider dispatch is not in `main`.** It lives on `feature/rider-dispatch`, and `security/critical-fixes` holds the same fixes stacked on top of it. Merge those later, once rider dispatch is ready. Before deploying `main`'s rules, check §4: **if production already runs the rider rules, deploying `main`'s `firestore.rules` removes them**, and the rider portal stops working. In that case tell me, and I'll prepare the rules from the rider-based branch instead.
>
> **C4 on `main`:** `main` has no delivery codes at all, so there is nothing to leak. The `order_secrets` rules and the `/orderDeliveryCode` and `/sendDeliveryCodeSms` endpoints ship dormant, and orders already carry `customerKeyHash`, so rider dispatch works securely from the day it merges.

---

## 1. What changed, by finding

| ID | Status | Change | Phase 3 finishes |
|---|---|---|---|
| **C1** Open SMS relay | **Fixed** | `/sendSms` relay deleted (`workers/src/routes/sms.ts`). The client no longer composes SMS. New `POST /orderPlaced {orderId}` (`workers/src/routes/orderNotifications.ts`) sends fixed templates, only to ops, the order's own customer and SMS-enabled vendors, at most **once per order** (`order_notifications/{id}` marker in a transaction), only for a **pending order under 15 minutes old**, with **hourly caps** (customer 5, ops 40, vendor 20, in `sms_rate/*`). Item names are re-read from `menuItems`, not taken from the client cart. `/sendSms` survives only as an alias of `/orderPlaced` for cached old app bundles: it ignores `toPhone` and `message`. | Moves the trigger inside `placeOrder`. Removes the `/sendSms` alias. Caps move to `system_settings`. |
| **C2** Unvalidated order create | **Interim** | Rules pin order creation to the exact field set the two checkouts write. Required fields, types and string lengths are checked. Status must be `pending`/`unpaid`, with no rider. `timestamp == request.time`. TZ phone `^255[67]\d{8}$`. Cart 1–50 items, 1–5 vendors, first vendor must exist. Subtotal 1–2,000,000, delivery fee 0–50,000, service fee 0–10,000. **total = subtotal + fees (±1)** and **cashPayable = total**. Wallet pay and Free Delivery (both already disabled in the UI) are rejected. | **Per-item prices are still client-chosen within these bounds.** Rules can't loop over the cart. `placeOrder` prices from `menuItems` and closes client create entirely. |
| **C3** Customer PII listable | **Fixed for customers** | `wallets`, `freeDeliveryPass`, `food_photo_submissions`: `get` only, `list` admin-only. `wallet_transactions`: admin-only. The two client list queries that needed it now go through new Worker endpoints (`/walletTransactions`, `/photoSubmissionStatus`, in `customerReads.ts`). Photo submissions use the deterministic id `{orderId}_{menuItemId}`, so duplicates are impossible. | Phone-keyed `get` (anyone who knows a number can read that number's balance) closes when phone verification becomes mandatory. |
| **C3** Vendor `auth_info` public | **Not done. Needs your decision (§7)** | — | — |
| **C4** Delivery code readable by rider | **Fixed (interim tracking)** | The code now lives in `order_secrets/{orderId}` (server-only). The order doc no longer gets it. Checkout generates a per-order secret on the device and stores only its SHA-256 (`customerKeyHash`) on the order. `/track` fetches the code with that secret (`/orderDeliveryCode`). A different device can tap **"Send by SMS"** (`/sendDeliveryCodeSms`: to the order's phone only, max 2, 5 minutes apart, only during a live delivery). The rider check reads the secret first and the legacy field second, so in-flight orders keep working. | Rider phone, live location, and customer phone/location are still public by order id. Phase 3 replaces public `get` with a redacted tracking endpoint. |
| **C5** Vendor can write any status | **Partial (as agreed)** | Vendor transitions limited to `pending → preparing/declined` and `preparing → ready_for_pickup/declined`. Vendors can no longer write `out_for_delivery`/`delivered`, money fields, or rider fields. "Ready" now stamps `readyAt` (it wrongly used `pickedUpAt`). A stale dashboard's `pickedUpAt` is still accepted on the ready transition only, during rollout. | The server state machine replaces rule-level transitions. Admin override is still free-form until then. |
| **C6** FCM token hijack | **Fixed** | `fcm_tokens` doc id must equal the token, with a fixed key set. The free-text `phone` can't be written, and the server ignores it. Phone targeting (`sendPushToPhone`) now uses `verifiedPhone`, which rules accept only if it equals the writer's phone-auth `phone_number` claim. Order-status pushes go to the **device that placed the order** (`pushToken` stamped on the order at checkout) plus verified devices. | — |

### Behaviour changes you should know about
- **Guests lose phone-targeted pushes that aren't about an order**: wallet-credit pushes, and the admin console's "phone" target. Order pushes still reach the ordering device. Phone-verified customers get everything, from their next app load after verifying.
- **Checkout now requires a valid TZ mobile** (`0712…`, `255712…`, `+255 712…`). Before, any 7+ digits were accepted.
- **Vendor SMS is still premium-only.** Behaviour is unchanged on purpose; the magic links in Phase 3 change it. It's a one-line change in `vendorInfo()` if you want every vendor to get the SMS now.
- **Per-order SMS log:** `order_notifications/{orderId}.sms[]` records role, ok, error and segments per send. This is the seed for the cost tracking you asked for in Q2.

---

## 2. Client query inventory (what touched the tightened collections)

All hits came from searching `src/` and `public/`.

| Collection | Call site | Kind | Under new rules | Action taken |
|---|---|---|---|---|
| `wallets` | `src/context/WalletContext.tsx:52,60` | `get` (onSnapshot doc) | ✅ works | — |
| | `src/components/admin/WalletConsole.tsx:75` | `get` (admin) | ✅ | — |
| | `src/components/admin/OverviewMetrics.tsx:54` | `list` (admin) | ✅ admin | — |
| `wallet_transactions` | `src/context/WalletContext.tsx:82` | `list` where phone in […] | ❌ **would break** (empty history) | → Worker `/walletTransactions` |
| | `src/components/admin/WalletConsole.tsx:42,85` | `list` (admin) | ✅ admin | — |
| `freeDeliveryPass` | `src/hooks/useCart.ts:147` | `get` | ✅ | — |
| | `src/hooks/useCart.ts:496` | tx write | ❌ already denied before (feature disabled) | — (Phase 3) |
| | `src/components/admin/FreeDeliveryManager.tsx:94,118,144` | get/set (admin) | ✅ | — |
| `food_photo_submissions` | `UploadFoodPhotoModal.tsx:47,118` | `list` where orderId, menuItemId | ❌ **would break** | → Worker `/photoSubmissionStatus` |
| | `UploadFoodPhotoModal.tsx:136` | `addDoc` (random id) | ❌ **would break** | → `setDoc` at `{orderId}_{menuItemId}` |
| | `src/pages/orders/OrdersPage.tsx:47` | `list` where phone in […] | ❌ **would break** | → Worker `/photoSubmissionStatus` |
| | `PhotoModerationConsole.tsx`, `OverviewMetrics.tsx:61` | list/update (admin) | ✅ admin | — |
| `fcm_tokens` | `src/services/push-notifications.tsx:89` | `setDoc` with `phone` | ❌ **would break** | → no `phone`; `verifiedPhone` via `customerDb` |
| | `NotificationConsole.tsx:52` | `list` (admin) | ✅ admin | — |
| `orders` (create) | `src/hooks/useCart.ts:558`, `:527` (free tx) | `setDoc` | ✅ cash/lipa; ❌ free (already disabled) | phone validation aligned with the rule |
| | `src/pages/biryani/BiryaniPage.tsx:294` | `setDoc` | ✅ cash/lipa; ❌ wallet (already rejected) | — |
| `orders` (update) | `src/pages/vendor-portal/dashboard.tsx:1313` | vendor `updateDoc` | ✅ accept/decline/ready | `readyAt` instead of `pickedUpAt` |
| | `src/components/admin/LiveOrdersConsole.tsx:71` | admin `updateDoc` | ✅ admin | — |
| `order_secrets`, `order_notifications`, `sms_rate` | — (new, server-only) | — | — | — |

Worker reads use the service account and aren't affected by rules.

**Stale clients during rollout** (old bundles cached by the PWA or TWA): their wallet history shows empty, their photo upload fails, their push registration fails (non-fatal), and their order SMS still goes out through the `/sendSms` alias. Order creation, the vendor dashboard and tracking keep working.

---

## 3. Tests

| Suite | Command | Result |
|---|---|---|
| Worker unit (Vitest + workers pool) | `cd workers && npm test` | 26 pass on `main` (13 new in `test/orderNotifications.test.ts`); 54 on the rider-based branch |
| **Firestore rules (emulator)** | `npm --prefix tests/rules run test:emulator` | **46 pass** |
| Rules suite against the **pre-fix** rules | `RULES_FILE=<old rules> npm --prefix tests/rules run test:emulator` | 28 fail against both the old `main` rules and the old rider rules. The tests catch each original hole. |
| Frontend typecheck/build | `npx tsc -b && npx vite build` | pass. Lint count unchanged (60 before, 60 after). |

The rules suite needs **Java 21+** (firebase-tools requirement). This machine has 17, so I ran it with a portable JRE from the scratchpad. `sudo apt install openjdk-21-jre-headless` fixes it permanently. The emulator uses the offline `demo-sosika-rules` project and never touches `sosika-6442a`.

**Not tested end-to-end:** the new Worker endpoints against real Firestore and Meseji, and the new client flows in a browser. The smoke tests in §5 cover them.

---

## 4. Before deploying: what is actually in production?

**Worker**
```bash
cd workers
npx wrangler deployments list          # when, and which version ids
npx wrangler versions list             # version ids + upload messages
WORKER=https://<your-worker-host>      # the VITE_WORKER_API_URL value
curl -s -o /dev/null -w "%{http_code}\n" -X POST $WORKER/acceptJob -H 'content-type: application/json' -d '{}'
#   401 → rider routes are live · 404 → prod Worker predates rider dispatch
curl -s -X POST $WORKER/sendSms -H 'content-type: application/json' -d '{"toPhone":"0","message":"x","orderId":"x"}'
#   today: an error about the order not being found (old relay) — after deploy: {"success":true,"sent":0,"reason":...}
```
In the Cloudflare dashboard, open the Worker → Settings → Triggers. `*/5 * * * *` present means rider dispatch was deployed.

**Firestore rules**: Firebase console → Firestore → Rules shows the live source and a dated history. To compare from the terminal (needs `gcloud auth login`):
```bash
TOKEN=$(gcloud auth print-access-token)
RS=$(curl -s -H "Authorization: Bearer $TOKEN" \
  https://firebaserules.googleapis.com/v1/projects/sosika-6442a/releases/cloud.firestore | jq -r .rulesetName)
curl -s -H "Authorization: Bearer $TOKEN" https://firebaserules.googleapis.com/v1/$RS \
  | jq -r '.source.files[0].content' > /tmp/prod.rules
git diff --no-index /tmp/prod.rules <(git show main:firestore.rules)                    # prod == main?
git diff --no-index /tmp/prod.rules <(git show feature/rider-dispatch:firestore.rules)  # prod == rider?
```
**Legacy Cloud Functions (Q7):** `firebase functions:list --project sosika-6442a`

Send me what you find before deploying.

---

## 5. Deploy steps (in this order)

Order matters. The Worker goes first so the new client finds its endpoints, the client second, and the rules last so clients already send the new shapes.

1. **Code is on `main`** locally. Push it (`git push origin main`). If Netlify builds from `main`, that push *is* the frontend deploy, so do step 2 first or right after.
2. **Worker**
   ```bash
   cd workers && npm ci && npm test && npx wrangler deploy
   ```
   It uses the existing secrets (`FIRESTORE_SERVICE_ACCOUNT_KEY`, `MESEJI_API_KEY`). No new secrets, KV or bindings.
   Smoke test (this sends no SMS):
   ```bash
   curl -s -X POST $WORKER/sendSms    -H 'content-type: application/json' -d '{"toPhone":"255700000000","message":"hi","orderId":"doesNotExist1"}'
   curl -s -X POST $WORKER/orderPlaced -H 'content-type: application/json' -d '{"orderId":"doesNotExist1"}'
   # both → {"success":true,"sent":0,"reason":"order-not-found"}
   ```
3. **Frontend**: build and publish the way you normally do on Netlify (`npm run build`, Netlify deploys `dist`).
4. **Real order test (old rules still live)**: place a *pickup* order with your own phone. Expected:
   - SMS to the ops phone and to you.
   - `order_notifications/{orderId}` exists with `smsSent: 2`.
   - Re-running `curl …/orderPlaced -d '{"orderId":"<id>"}'` returns `already-notified`.
   Then cancel it from the admin console.
5. **Rules**
   ```bash
   firebase deploy --only firestore:rules --project sosika-6442a
   ```
   (If §4 showed the rider `delivery_jobs` index isn't live, also run `firebase deploy --only firestore:indexes --project sosika-6442a`.)
6. **Post-rules checks** (about 10 minutes):
   - Place a test order.
   - Accept it, then mark it Ready, on the vendor dashboard.
   - The wallet page shows history.
   - `/track/<id>` loads.
   - Settings → enable notifications succeeds.
   - Admin consoles load.

## 6. Rollback

| Layer | How | Notes |
|---|---|---|
| Rules | Firebase console → Firestore → Rules → history → pick the previous version → **Publish**. Or: `git show feature/rider-dispatch:firestore.rules > /tmp/r.rules`, point `firebase.json` at it, and `firebase deploy --only firestore:rules`. | Re-opens C2/C3/C5/C6. New clients keep working under the old rules. |
| Worker | `cd workers && npx wrangler rollback` (previous version), or `npx wrangler rollback <version-id>` | **Roll the frontend back too.** The new client calls `/orderPlaced`, which the old Worker doesn't have, so order SMS would stop. |
| Frontend | Netlify → Deploys → previous deploy → **Publish deploy** | Safe on its own: the new Worker keeps `/sendSms` as a safe alias. |

No data migration is involved, and no existing documents are modified. Legacy `fcm_tokens.phone` fields and legacy `orders.deliveryCode` are just ignored or honoured as before.

## 7. What to monitor (first week)

- `npx wrangler tail --format pretty`: watch for `[meseji] rejected`, `[orderPlaced]`, and 4xx bursts on `/orderPlaced`.
- Firestore `order_notifications`: `throttled > 0` on a legitimate order means a cap is too low.
- Meseji balance, daily. It should drop roughly 2–3 SMS per order and nothing else.
- PostHog `checkout_started` vs `order_placed`. A drop means valid orders are being rejected by the new create rule. Check the browser console for `permission-denied`.

## 8. Decision needed: vendor `auth_info` (rest of C3)

Firestore rules work per document, not per field, so owner email, phone and name on public `vendors/*` can't be hidden with rules. Fixing it means:

1. Move `auth_info.{email, owner_name, phone_number}` to a server-only `vendor_private/{vendorId}`. This needs a migration script, `--dry-run` by default, that you run.
2. Change vendor login (`src/pages/vendor-portal/auth.tsx:65-76`). It looks up the email by phone or owner name with an anonymous query, which is itself an email-lookup oracle. It would become a Worker endpoint.
3. Update the admin VendorManager/EditVendorModal, onboarding, and checkout's vendor email (EmailJS, which reads the vendor's email on the customer's device). That last one would move server-side, which needs an EmailJS private key secret.

That's about a day, with a staged deploy and a data migration. It also touches the only login vendors have today. I'd do it as its own branch, or fold it into Phase 3, where the magic links replace most of what the vendor email does. Your call.
