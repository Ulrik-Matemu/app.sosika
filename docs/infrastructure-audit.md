# Sosika Infrastructure & Order-Lifecycle Audit

Date: 2026-11-21 · Scope: the working tree at `main` (7ad14b9) **plus uncommitted changes** (rider dispatch, `workers/src/routes/riders.ts`, `sweepStaleJobs.ts`, rider portal). Read-only audit; no code or data was changed.

> **Stack correction.** The brief describes Next.js, Netlify and Cloud Functions. The code is a **Vite + React SPA** on Netlify (`netlify.toml`, `public/_redirects`), with backend logic in a **Cloudflare Worker** (`workers/`, Hono, Firestore REST with a service account). `functions/` is the legacy Firebase Functions codebase and is still listed in `firebase.json`. No Realtime Database usage was found. Storage is used for recipe uploads only, and **no Storage rules file is in the repo**.

---

## 1. Executive summary

**Why orders sat in `pending`:** checkout is a client-only script that writes the order and then *tries* to notify people from the customer's phone. The only vendor channels are:

1. **Email via EmailJS**, which only works if the vendor has an email on file, and which vendors don't read in real time.
2. **SMS, sent only to `premium`/`sms_notifications` vendors** (`src/hooks/useCart.ts:641-644`). Almost all vendors are on the free tier, so they get no SMS.
3. **The Vendor Dashboard**, which needs the vendor to be logged in with the tab open. Admin-created vendors (`VendorManager.tsx:312`, random doc ID) have **no auth account at all**, so they *cannot* log in and see their orders.

Nothing on the server knows an order exists. No timer starts, no job escalates, and nobody is alerted. The new 5-minute sweep (`sweepStaleJobs.ts`) only watches `delivery_jobs`, which exist only *after* a vendor accepts. An order the vendor never sees therefore stays `pending` forever.

**The second systemic problem is trust.** Orders are created by unauthenticated clients with client-computed prices, fees and totals (`firestore.rules:126-128`). Status transitions are free-form client writes by any vendor listed on the order, and the order lists its own vendors (`firestore.rules:130-137`). Dispatch then depends on the vendor's browser successfully making a *second* call (`notifyOrderStatus`) after the status write.

**Critical security issues (fix first, each under a day):**

| # | Issue | Evidence |
|---|---|---|
| C1 | **Open SMS relay.** `/sendSms` is unauthenticated. Any text goes to the ops phone with no order check, and to *any* phone by first creating an order carrying that phone (order create is unauthenticated). This burns SMS credit and enables phishing under the `SOSIKA-D` sender ID. | `workers/src/routes/sms.ts:33-75`, `firestore.rules:126` |
| C2 | **Anyone can mint orders with any prices, totals, vendors or delivery option.** No auth, no schema, no server pricing. | `firestore.rules:126-128`, `useCart.ts:455-480` |
| C3 | **Customer PII is world-listable.** `wallets`, `wallet_transactions`, `freeDeliveryPass` and `food_photo_submissions` allow `read: if true`, which includes `list`. Anyone can dump every customer's phone number and balance. `vendors` exposes `auth_info` (owner email and phone). | `firestore.rules:37,155,188,193,214` |
| C4 | **The delivery handover code is defeated.** `orders/{id}` is publicly gettable, the rider knows the orderId (the job doc ID), so they can read `deliveryCode` without reaching the customer. The rider's phone and live location are also public to anyone with the ID. | `firestore.rules:121`, `riders.ts:214-215,384` |
| C5 | **Vendors can set any status**, e.g. `delivered`, skipping rider, ledger and commission. The admin console can as well, with no transition validation. | `firestore.rules:134`, `LiveOrdersConsole.tsx:71` |
| C6 | **FCM token hijack.** `fcm_tokens` is `write: if true`, so a device can register itself under any customer's phone and receive that customer's order pushes. | `firestore.rules:308` |

**What the target needs (preview of Phase 3):** one server endpoint `placeOrder`, with server pricing, an idempotency key and an initial `awaiting_vendor` state with a deadline. One `transitionOrder` function with an allowed-transition table and an audit log. A server-sent, signed magic link to the vendor (SMS/WhatsApp) instead of relying on the dashboard. A 1-minute sweep over **orders** (not just jobs) that escalates, auto-cancels and alerts you. Much of the plumbing already exists in the Worker (transactions, FCM, Meseji SMS, cron, rider claim logic), so this is mostly an extension, not a rewrite.

---

## 2. Order lifecycle as it works today

### 2.1 Status values in use

| Status | Set by | Where |
|---|---|---|
| `pending` | Customer client (`setDoc`) | `useCart.ts:468,558`, `BiryaniPage.tsx:249-294` |
| `preparing` ("Accept") | Vendor client `updateDoc` → then `notifyOrderStatus` | `dashboard.tsx:1299-1317` |
| `declined` | Vendor client | same |
| `ready_for_pickup` | Vendor client (also writes `pickedUpAt`, which is semantically wrong) | `dashboard.tsx:1310` |
| `out_for_delivery` | **Server**: rider `picked_up` (transactional) | `riders.ts:259-281` |
| `delivered` | **Server**: rider with code (transactional, ledger). Also vendor or admin client, unchecked. | `riders.ts:284-331`, `dashboard.tsx:1311`, `LiveOrdersConsole.tsx:71` |
| *(any string)* | Admin client override | `LiveOrdersConsole.tsx:68-80` |

There is no `cancelled`, `expired`, `confirmed` or `refunded` status. A customer cannot cancel. `paymentStatus` is always `unpaid`, because wallet pay is disabled.

`delivery_jobs.state` (server-only): `open → assigned → completed | cancelled`, with `assigned → open` on rider release.

### 2.2 Diagram

```mermaid
flowchart TD
  subgraph Customer device
    A[Checkout tap] --> B{Local clock 06-22h?}
    B -- no --> X1[Blocked: closed]
    B -- yes --> C[Swal phone prompt]
    C --> D["setDoc orders/{id}<br/>status=pending<br/>client prices & totals"]
    D --> E1[EmailJS → admin email]
    D --> E2[EmailJS → vendor email<br/>if vendor has email]
    D --> E3["POST /sendSms → ops phone"]
    D --> E4["POST /sendSms → customer"]
    D --> E5["POST /sendSms → vendor<br/>ONLY if premium tier"]
  end

  D --> P[(orders: pending)]
  P -. "no server timer,<br/>no sweep" .-> STUCK[[Stuck forever]]

  subgraph Vendor dashboard - must be logged in & open
    P --> V{Vendor sees it?}
    V -- "accept: updateDoc status=preparing" --> PR[(preparing)]
    V -- "decline" --> DEC[(declined)]
    PR -- "then POST /notifyOrderStatus<br/>(separate call, best-effort)" --> J
    PR -- "Ready for dispatch" --> RFP[(ready_for_pickup)]
  end

  subgraph Worker
    J["openJobForOrder<br/>delivery_jobs: open<br/>FCM to online riders nearby"]
    J --> SW["cron */5: sweepStaleJobs<br/>3/6/10 min widen radius<br/>L3 → needsAttention (not shown in UI)"]
    J --> ACC["/acceptJob — tx, first wins<br/>job: assigned, order.riderId, deliveryCode"]
    ACC --> PU["/riderUpdateStatus picked_up — tx<br/>order: out_for_delivery"]
    PU --> DL["/riderUpdateStatus delivered + code — tx<br/>order: delivered, ledger entry"]
    ACC -. "/riderReleaseJob" .-> J
  end

  DEC -- "/notifyOrderStatus" --> CJ[cancelJobForOrder]
  ADM[Admin LiveOrdersConsole<br/>free-form status override] -.-> P & PR & RFP & DL
  V -- "never" --> STUCK
```

### 2.3 Transition ownership

| Transition | Client or server | Atomic / validated? |
|---|---|---|
| create → pending | Client | Rules check only `status`, `paymentStatus`, `riderId` |
| pending → preparing/declined | Client (vendor) | No transition table. Any status string allowed. |
| preparing → job open | Client-triggered Worker call | Separate request. Lost if the tab closes or the network drops between writes. |
| job open → assigned | Server | Firestore transaction, first-claim-wins ✔ |
| assigned → out_for_delivery → delivered | Server | Transaction, status preconditions, idempotent ledger ✔ |
| any → any | Admin client | No validation, no audit trail beyond `adminOverrideAt` |

The rider half is in good shape (transactional, idempotent, tested in `workers/test/riderAccept.test.ts`). The customer → vendor half, which is where orders actually die, has no server involvement.

---

## 3. Failure points (prioritized)

Severity: **S1** = loses orders/money or is exploitable now · **S2** = frequent operational failure · **S3** = latent/cost/quality.
Likelihood: H/M/L. Visibility: how fast you would notice (Low = silent).

| ID | Sev | Failure | Evidence | Likelihood / Visibility | Impact | Suggested fix |
|---|---|---|---|---|---|---|
| F1 | S1 | **Vendor never learns of the order.** SMS only for premium vendors. Email only if an address exists. No push to vendors. Dashboard requires login plus an open tab. | `useCart.ts:586-662` (premium gate 641-644), `dashboard.tsx:436-447` | H / Low | Order silently dies, customer waits indefinitely | Server sends a vendor SMS with a magic link for *every* order (Phase 3-B). Quick win: drop the premium gate. |
| F2 | S1 | **Admin-created vendors have no login.** Random doc ID with no matching auth uid, so `vendor_ids` never matches any user and nobody can act on the order except admin. | `VendorManager.tsx:312`, rules comment `firestore.rules:20-25` | H (most vendors) / Low | Same as F1, for the majority of the catalogue | Magic-link actions keyed by vendor doc ID, not auth uid |
| F3 | S1 | **No timeout or escalation on `pending`.** Sweep covers `delivery_jobs` only. No `expiresAt`, no auto-cancel. | `sweepStaleJobs.ts:268` (queries `delivery_jobs` only) | H / Low | Orders pending forever, customer gets no answer | Order-level deadlines plus sweep (Milestone 1) |
| F4 | S1 | **Notifications sent from the customer's device after the write.** Close the tab, lose the network or get the Swal timing wrong, and nothing is sent. No retry, no record of delivery. | `useCart.ts:561-662` (fire-and-forget `.catch`) | M / Low | Vendor and admin never told | Move all notifications server-side, triggered by `placeOrder` |
| F5 | S1 | Open SMS relay (C1) | `sms.ts:33-75` | M / Low until the bill | SMS credit drained, phishing under the brand | Make `/sendSms` internal-only (call from server code). Remove the client route. |
| F6 | S1 | Unvalidated order creation (C2): any `cart` prices, `totalAmount`, `deliveryFee`, `vendor_ids`, arbitrary extra keys | `firestore.rules:126-128` | M / Low | Rider collects the wrong cash, fake orders, ledger skew (`readOrderMoney` trusts order fields, `riders.ts:101`) | `placeOrder` Worker endpoint computes prices from `menuItems` and fees from `system_settings`. Then rules `create: false`. |
| F7 | S1 | Vendor or admin can write any status, including `delivered` (C5). Vendor list is chosen by the creator. | `firestore.rules:130-137`, `dashboard.tsx:1306-1313`, `LiveOrdersConsole.tsx:71` | M / Medium | Bypasses rider ledger and commission, wrong customer messages | `transitionOrder` endpoint with an allowed-transition map. Rules: orders server-write-only. |
| F8 | S1 | Accept ≠ dispatch: the job opens only if the vendor's browser makes the second `/notifyOrderStatus` call | `dashboard.tsx:1313-1317`, `orders.ts:60-64` | M / Low | Accepted orders with no rider | Single server transition that sets status and opens the job together |
| F9 | S1 | PII listable (C3), public order docs (C4), token hijack (C6) | see §1 | M / Low | Privacy breach (TZ PDPA 2022), defeated delivery code | Tighten rules. Serve tracking through a Worker endpoint returning a redacted view. |
| F10 | S2 | **No idempotency on order creation.** New doc ID per `checkout()` call. The `loading` flag is set to `false` during the phone prompt (`useCart.ts:322`), so a double tap or retry after a timeout creates duplicates. | `useCart.ts:451`, `:322-356` | M / Medium | Duplicate orders, double vendor/rider work | Client-generated `idempotencyKey`. Server dedupes with `createDoc(id=key)`. |
| F11 | S2 | **Offline/poor network:** no persistent cache. `await setDoc` hangs until online. The user sees a spinner, may close the app and lose the write, or retry and duplicate it. Success only shows after the server ack, with no "queued" state. | `firebase.ts` (`getFirestore` default), `useCart.ts:558` | H in Arusha / Medium | Lost or duplicated orders | A server call with timeout plus idempotent retry. Show an honest "sending…" state. |
| F12 | S2 | Operating hours use the **device clock** and are hard-coded (06–22). No per-vendor hours. Server never checks. `is_open` is a manual flag vendors don't touch, and admin-created vendors default to `is_open: true`. | `useCart.ts:300-311`, `mood-api.tsx:245-264`, `VendorManager.tsx:320` | H / Low | Orders to closed vendors, which feeds F1 | Daily "open today?" check plus server-side gate (Phase 3-C) |
| F13 | S2 | **Dishonest customer status.** `pending` shows as "Received". The success modal says "Order Placed!". The customer SMS says "imepokelewa kwa ufanisi". There is no "waiting for vendor", no ETA to a decision, and no cancel button. | `OrdersPage.tsx:120-121`, `useCart.ts:630,683-687`, `TrackOrderPage.tsx:116-130` | H / High (customers notice) | Trust loss | Honest labels plus visible deadline (Milestone 1) |
| F14 | S2 | Rider no-show/stall: an assigned job with no pickup has no timeout. At sweep level 3 the job is only flagged `needsAttention`, which **no UI reads**. The sweep is every 5 min, so the first re-ping comes 3–8 min in. | `sweepStaleJobs.ts:280-283`, `grep needsAttention src` → none | M / Low | Food goes cold, nobody alerted | Assigned-stall timeout → auto-release. Alerts to admin. Show the flag. |
| F15 | S2 | **No observability.** `console.warn` in the Worker only. No alerting, no structured event log, no notification-attempt record. The Admin "Live Orders" view is a raw list without stuck/expired filters. | `orders.ts`, `fcm.ts:29`, `sms.ts` | H / — | You find out from angry customers | `order_events` log plus a stuck-order alert to your phone (SMS/WhatsApp) |
| F16 | S2 | Free Delivery Pass is **broken and disabled**. The client transaction writes `freeDeliveryPass`, which rules deny. The reset is **14 days**, not monthly. The quota is not checked on the server. | `useCart.ts:484-555` (`twoWeeksMs`, 498), `CartDrawer.tsx:180-196`, `firestore.rules:156` | — / Medium | Feature off, and the rule you described (monthly) is not what is coded | Move the debit into `placeOrder` (transaction). Confirm the cycle rule with you. |
| F17 | S2 | Delivery fee computed on the client (`baseFee 1000 + 300/km`, hard-coded) with a fallback base fee when location is missing | `deliveryFee.tsx:95-100`, `useCart.ts:226` | M / Low | Wrong fees, and rider economics derived from them | Server-side fee computation from `system_settings` |
| F18 | S3 | **Unbounded listeners (cost).** Admin: `onSnapshot(collection(orders))`, all-time, in 3 consoles plus all `wallets` and `vendors`. Vendor: every historical order. Each page load re-reads the full collection, which grows linearly. | `LiveOrdersConsole.tsx:46-48`, `OverviewMetrics.tsx:40-58`, `GeoInsightsConsole.tsx:154`, `dashboard.tsx:436-440` | H / Low | Firestore bill and slow admin load as volume grows | `where(timestamp > now-Nd)` plus `limit`. Status-scoped queries. |
| F19 | S3 | **N+1 reads and fan-out in dispatch**: one `rider_notification_tokens` query per online rider. Stale FCM tokens never pruned (404/`UNREGISTERED` only logged). | `riders.ts:156-158`, `fcm.ts:28-31` | M / Low | Slower, more expensive pushes over time | Single `in` query (≤30) or denormalise tokens onto presence. Delete tokens on `UNREGISTERED`. |
| F20 | S3 | Rider presence written to Firestore from the client on GPS updates | `useRiderLocation.ts:48` | M / Low | Write cost scales with riders × minutes online | Throttle to ≥60 s or on significant movement |
| F21 | S3 | **No environment separation.** One Firebase project (`.firebaserc`), one Worker env (`wrangler.toml`), production `FIREBASE_PROJECT_ID` hard-coded. No emulator config for Firestore. No rules tests. | `.firebaserc`, `wrangler.toml:5-7`, `firebase.json` | — | Every test touches prod | Add `sosika-dev` project plus `[env.dev]` in wrangler. Add Firestore emulator and rules tests. |
| F22 | S3 | **No backups** configured anywhere in the repo (no PITR or scheduled export evidence) | — | L / catastrophic | Unrecoverable data loss | Enable PITR (7 days) or a weekly managed export to GCS (cheap) |
| F23 | S3 | **Legacy `functions/` still in `firebase.json`.** If those functions are still deployed (`onReviewCreated`, `onFoodPhotoApproved`, ...), they run *alongside* the Worker equivalents: double rollups or credits, and divergent code. | `firebase.json:6-20`, `functions/src/*.ts` | Unknown, **please verify** with `firebase functions:list` | Data drift | Delete deployed legacy functions once the Worker is confirmed. Remove from `firebase.json`. |
| F24 | S3 | Other unauthenticated, cost-bearing endpoints: `/semanticSearchMenuItems` (Gemini call per request), `/rollupReview`. Reviews can be created by anyone, enabling rating manipulation. No rate limiting on the Worker. `cors()` allows all origins. | `semanticSearch.ts:35`, `reviews.ts:23`, `firestore.rules:83`, `index.ts:20` | M / Low | Gemini bill, fake ratings | Cloudflare rate-limit rule (free tier), restrict CORS origin |
| F25 | S3 | Storage rules not version-controlled | `firebase.json` has no `storage` block | Unknown | Possibly open bucket | Add `storage.rules` to the repo and review it |
| F26 | S3 | Multi-vendor carts: `vendor_name` and the job use `vendor_ids[0]` only. Other vendors' food is never dispatched for pickup. | `useCart.ts:432,448`, `riders.ts:91` | L–M / Low | Partial deliveries | Restrict cart to one vendor (simplest), or split orders |
| F27 | S3 | **Rider dispatch is uncommitted.** `riders.ts`, the sweep, rules changes and the rider portal are not on any branch. Prod deploy status unknown. | `git status` | — | Work could be lost. Rules in prod may not match the repo. | Commit to a feature branch before Phase 4 |

---

## 4. What blocks a self-operating ecosystem

1. **The server is not in the loop at order creation.** No server event exists, so nothing can start a timer, notify a vendor, or detect a stuck order. *Everything* downstream depends on fixing this first.
2. **Vendor action requires an authenticated web session** tied to a Firebase uid. Most vendors have no account, and the rest don't keep a tab open. Accept/reject must work from a link in an SMS or WhatsApp message.
3. **No state machine.** Statuses are free strings written by three different clients. There is no single place to attach deadlines, side effects (dispatch, notifications, refunds) or an audit log.
4. **No exception channel to you.** Failures only appear as `console.warn` or an unread `needsAttention` flag. Self-operation needs "the system pages a human only when its own fallbacks are exhausted".
5. **Availability is a stale manual flag**, so customers are routed to vendors who aren't there, which guarantees F1.
6. **Customer UI shows no deadlines and has no cancel/expire path**, so even a correct backend can't communicate failure honestly.

What already helps: the Worker has transactional Firestore, FCM, Meseji SMS, cron, ID-token auth and a tested first-claim-wins rider flow. The design in Phase 3 extends these and introduces no new infrastructure.

---

## 5. Quick wins (each under a day, low risk)

| QW | Change | Fixes |
|---|---|---|
| QW1 | Lock `/sendSms`: allow only server-originated sends, or at minimum require the order to be under 10 min old and cap one send per recipient per order (KV counter). Remove the ops-phone bypass. | C1/F5 |
| QW2 | Firestore rules: remove `list` on `wallets`, `wallet_transactions`, `freeDeliveryPass`, `food_photo_submissions` (keep `get`). Restrict `fcm_tokens` writes to the fixed key set, with the doc ID equal to the token. Remove vendor status writes to `delivered`/`out_for_delivery`. | C3, C6, C5 (partial) |
| QW3 | Order-level stuck sweep: extend the existing `*/5` cron to query `orders where status == pending and timestamp < now-N min` and SMS you (Meseji, already wired). No customer-visible change. | F3, F15 (partial) |
| QW4 | Send the vendor SMS for **every** order, not only premium, from the Worker (not the customer's phone). Interim step before magic links. | F1 (partial), F4 |
| QW5 | Honest customer copy: "Waiting for {vendor} to confirm" instead of "Received" / "Order Placed!", and the SMS wording to match | F13 |
| QW6 | Keep `loading` true across the phone prompt, plus a client idempotency key stored per cart | F10 (partial) |
| QW7 | Bound admin and vendor listeners to the last 7–30 days | F18 |
| QW8 | Show `needsAttention` jobs and pending orders older than N min at the top of LiveOrdersConsole | F14, F15 |
| QW9 | Enable Firestore PITR or a scheduled export. Commit the uncommitted rider work to a branch. Verify and retire legacy Cloud Functions. | F22, F27, F23 |

## 6. Structural changes (multi-day, ordered by reliability impact)

1. **`placeOrder` Worker endpoint**: server pricing, fees and free-pass quota, an idempotency key, initial `awaiting_vendor` status with `vendorDeadline`, and server-side notification fan-out. Then close `create` in the rules. (F2, F4, F6, F10, F11, F16, F17)
2. **Order state machine plus `order_events` audit log**: one `transitionOrder(orderId, from, to, actor)` used by vendor link, dashboard, rider and admin. Orders become server-write-only. (F7, F8, F15)
3. **Vendor magic links**: signed (HMAC) expiring URLs, a minimal Accept / Reject / Ready-in-N page, SMS-first with escalation, then auto-expire with customer notification. (F1, F2, F3)
4. **Availability gate**: a daily "open today?" link, a server-maintained `openUntil`, and ranking by acceptance rate. (F12)
5. **Redacted tracking endpoint**: replace public `get` on orders and hide `deliveryCode` from riders. (C4)
6. **Rider stall handling, alerting, admin exception view.** (F14, F15)
7. **Environments, emulator-based rules tests, backups, rate limiting.** (F21, F22, F24, F25)

These become the milestones of `docs/infrastructure-plan.md` in Phase 3.

---

## 7. Questions I need answered before Phase 3

1. **Vendor confirmation timeout:** how many minutes before re-send, before calling you, and before auto-cancel? (Suggestion: re-send at 3 min, alert you at 6, auto-cancel at 10.)
2. **SMS vs WhatsApp:** stay on Meseji SMS (already integrated, ~TZS 20–30/SMS) or add WhatsApp Cloud API (free for vendor-initiated replies within 24 h, but needs Business verification)? My default is Meseji SMS for the link, with WhatsApp later.
3. **Cancellation/refund policy:** orders are COD today. Can a customer cancel before the vendor accepts? After? Any refund flow needed now, or only once M-Pesa/aggregator payment exists?
4. **Free Delivery Pass rule:** the code says 3 uses per **14 days**. You said "monthly". Which is right?
5. **Operating hours:** keep a global 06:00–22:00 EAT, or per-vendor hours?
6. **Multi-vendor carts:** OK to restrict a cart to one vendor?
7. **Legacy Cloud Functions:** are any still deployed? (`firebase functions:list` will tell you.)
8. **Uncommitted rider work:** is it deployed to production (Worker and Firestore rules), or local only?
