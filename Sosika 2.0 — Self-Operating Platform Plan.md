# Sosika 2.0 — Self-Operating Platform Plan

Nov 2, 2026 · @Ulrik

## Summary

Rebuild Sosika as a rules-first, event-driven system on the Firebase stack you already run, so every order moves itself from placement to payout and only exceptions reach a human. The design rule is simple: **automate the happy path, detect the unhappy path, and escalate with context and a one-tap fix.**

- **Keep the stack.** React/Next.js apps for customers, vendors and riders, Firestore for state, Cloud Functions for all business logic, FCM push as the main channel. No new servers.
- **Make the backend the operator.** A single order state machine, timers on every state, automatic dispatch, and a ledger that computes commissions and payouts without anyone touching a spreadsheet.
- **Pay through an aggregator, not a wallet you hold.** Mobile-money push checkout (ClickPesa, AzamPay or Selcom) for food; riders' commission on cash delivery fees is tracked as a balance they settle.
- **Spend money only on SMS and payment fees.** Push is free; SMS is the paid fallback for moments that matter. Expected running cost at today's volume is roughly TZS 20,000–60,000 a month, almost all of it SMS (approximate; see Budget).
- **Five phases over about six months**, each with an exit test measured as the share of orders nobody at Sosika had to touch.

## Starting point

Today Sosika works because you and Abbas are the operating system: you call vendors, chase riders and mark orders by hand. The rebuild replaces that labour with software, in the order it costs you the most time.

| Today | Why it blocks self-operation | Rebuild answer |
| --- | --- | --- |
| Orders stay `pending` in Firestore; status changed manually | No single source of truth for where an order is | Server-owned state machine; clients can only request transitions |
| Vendor portal has no adoption; you phone vendors | Nothing forces or rewards confirming in-app | Push + SMS escalation, auto-confirm option, tablet/KDS mode, payout tied to in-app confirmation |
| Riders engaged per delivery by phone, Bolt as backup | Dispatch lives in your head | Rider app with geo-based offers, timeouts and auto-fallback |
| Mostly cash on delivery, M-Pesa Lipa number | Money can't be reconciled or split automatically | Aggregator push checkout + webhook + ledger |
| SMS used for notifications | Paid channel used where a free one would do | Push first, SMS only on no-acknowledgement |

One honest constraint: at roughly 28 app deliveries in 90 days, automation will save founder time before it drives growth. Build it in the order below so each phase removes a manual job you do every week.

## Architecture

The backend, not the apps, owns every decision. Apps write *intents* ("place order", "accept job"); Cloud Functions validate them, move the order, and fire the next step.

&#91;embedded content: system architecture · 3 apps, 1 operator, 4 services\]

Apps still read their own order or job documents live; they just can't change status, prices or balances themselves.

**Order state machine** (extends the one planned for the Rider app):

1. `placed` → payment requested (or COD approved by trust score)
2. `paid` → offered to vendor
3. `vendor_confirmed` → dispatch starts in parallel with cooking
4. `rider_assigned` → `picked_up` → `delivered`
5. `settled` → ledger entries written, payouts queued
6. Side exits: `cancelled`, `refunded`, `disputed` — each reachable only through a function that records why

**Building blocks**

| Block | Firebase piece | Job |
| --- | --- | --- |
| Orders, users, vendors, menus | Firestore | Durable state; security rules block clients from writing status, prices or balances |
| Live rider location | Realtime Database | Frequent small writes stay cheap; Firestore keeps only the last snapshot per minute |
| Transitions | Firestore-triggered Cloud Functions | Validate, transition, emit the next event |
| Timers (SLAs) | Cloud Tasks scheduled per order | "If vendor hasn't confirmed in 5 min, run escalation" — cancelled when the state moves |
| Sweeper | Scheduled function every 5 min | Catches anything a timer missed: stuck orders, stale riders, unmatched payments |
| Money | `ledger` collection, double-entry, functions-only writes | Every shilling has a debit and a credit; balances are derived, never edited |
| Payments | HTTPS function for aggregator webhooks | Idempotent: the same callback twice changes nothing |
| Notifications | One `notify()` function | Push first, SMS fallback, per-user quiet rules, cost counter |
| Config | `config/` documents | Commission rates, SLA minutes, price multipliers editable without a deploy |

**Repo shape:** one monorepo with a shared `@sosika/core` package (types, state machine, pricing and commission maths) imported by the customer app, vendor dashboard, rider app and functions. The same pricing code then runs on the phone (preview) and server (truth).

## Onboarding and experience

Each player gets a self-serve path that ends in a real first transaction, and only identity checks wait for a human.

|  | Customers | Vendors | Riders |
| --- | --- | --- | --- |
| Sign-up | Google sign-in (free) or phone OTP sent through your own SMS provider, not Firebase phone auth | Phone OTP + business name, location pin, opening hours | Phone OTP + NIDA ID photo, licence, plate number, selfie |
| Setup | Saved address pin, preferred payment | Menu builder; **photo-of-menu import** (AI reads a menu photo into draft items to approve); mobile-money payout number | Mobile-money number, zones they'll ride, availability toggle |
| Gate to go live | None | Auto-checks: 5+ items with prices and photos, hours set, test order confirmed in-app | **Human review** of documents (L3 queue), then a guided test delivery |
| First-week hooks | Free Delivery Pass (existing 3/month) | Commission-free first 20 orders | Guaranteed minimum on first 5 jobs, paid from the ledger |
| Ongoing value | Live tracking, reorder in one tap, honest ETAs | Daily sales summary, payouts without asking, KDS/tablet mode | Earnings screen, instant job offers, transparent fare breakdown |

**Fixing vendor adoption.** Vendors ignore the portal because orders are rare. Make in-app confirmation the easy path: a loud, repeating alert on a cheap Android tablet or phone, a one-tap "Confirm, ready in 15 min", and an **auto-confirm** setting for trusted vendors. Payout timing is tied to in-app confirmation, so the habit pays.

**Low-literacy and low-data design.** Swahili-first copy, big buttons, icons for states, and pages that work on 3G. The apps stay PWAs/TWAs, so updates ship without Play Store friction.

## Dispatch and delivery pricing

Dispatch starts the moment the vendor confirms, offers the job to the nearest available riders in widening rings, and falls back automatically when nobody takes it.

**Dispatch loop**

1. Find online riders within 1.5 km of the vendor (geohash query on their last location), ranked by distance, rating and idle time.
2. Offer to the top 3 at once for 45 seconds; first to accept wins (Firestore transaction prevents double assignment).
3. No taker → widen to 3 km, then 5 km, raising the fare by a small step each ring.
4. Still none after \~5 minutes → create a Bolt request suggestion for ops (L3) and tell the customer the real ETA.

Times and radii above are starting values in `config/`, to tune from real data.

**Fare formula**

```latex
fare = max(min\_fare,\ (base + per\_km \times d \times road) \times time \times weather)
```

- **Distance d:** straight-line distance × a road factor (start at 1.3, calibrate from rider GPS traces). This avoids paid map APIs on every quote.
- **road:** zone tag on the drop-off (tarmac, murram, steep or rough).
- **time:** night and peak multipliers from a config table.
- **weather:** raised when a free weather API (e.g. Open-Meteo) reports rain in Arusha.
- The customer sees one price before paying; the rider sees the same fare minus commission before accepting.

**Negotiation, later.** Your idea of customer–rider bargaining fits as a bounded counter-offer: a rider may ask up to +20% on an unclaimed job, and the customer accepts or waits. Ship it in Phase 4 once there are enough riders for it to matter.

## Money: payments, commission and payouts

Food is paid up front by mobile-money push; the ledger takes each party's commission automatically; payouts go out on a schedule without anyone approving them.

**Collecting**

- Integrate one aggregator that covers M-Pesa, Mixx by Yas (Tigo), Airtel and HaloPesa through a single push-checkout API. Selcom, AzamPay and ClickPesa all offer this; [ClickPesa also does payouts](https://cartdna.com/shopify-payment-methods/clickpesa), which you need. Get quotes from all three.
- **Default: prepay the food, cash allowed for the delivery fee.** Vendors stop carrying risk and get paid automatically; riders still get cash in hand.
- Full cash on delivery stays available only to customers whose trust score is high (completed orders, no cancellations).

**Variable commission engine.** Rules live in `config/commissionRules`, checked in priority order; the first match wins.

| Rule input | Vendor example | Rider example |
| --- | --- | --- |
| Plan | Subscribers pay a lower rate | — |
| Volume last 30 days | Rate steps down as orders grow | Rate steps down as jobs grow |
| Promotion | 0% for first 20 orders | 0% for first 5 jobs |
| Time or zone | Optional peak or campus rate | Lower take on night or rain jobs |

Suggested starting rates to test, not market figures: vendors 5–8% of food value, riders 10–15% of the delivery fare, plus the customer service fee you already charge.

**Ledger and settlement**

- Every order writes balanced entries: customer → Sosika clearing; clearing → vendor payable, rider payable, Sosika revenue, payment fee.
- **Cash delivery fees:** the rider already holds the cash, so their commission becomes a negative balance. Above a limit (e.g. TZS 10,000) the rider gets no new jobs until they settle by mobile money, which the app requests with one tap.
- **Payouts:** vendors and riders are paid from the aggregator's disbursement API on a schedule (weekly at first, daily once reconciliation is proven), net of commission.
- A nightly function reconciles ledger totals with the aggregator's report; any difference opens an L3 ticket.

## Knowing when to ask for help

The system is "aware" because every state has a deadline, every deadline has a ladder of responses, and a human is paged only after the automatic steps fail.

**The escalation ladder**

| Level | What happens | Cost |
| --- | --- | --- |
| L0 Retry | Re-send push, retry webhook query, re-run dispatch ring | Free |
| L1 Nudge | SMS or auto-call to the stuck party; customer told the honest ETA | \~1 SMS |
| L2 Auto-remedy | Reassign rider, cancel and refund, issue a voucher, pause a vendor | Free |
| L3 Human | Ticket in an ops inbox + Telegram/WhatsApp alert to you, with the order, history and 2–3 one-tap actions | Your time |

**Detectors** (starting thresholds, all in `config/`)

| Signal | Trigger | Ladder |
| --- | --- | --- |
| Vendor silent | No confirm after 3 min → 6 min → 10 min | L1 → L1 call → L2 cancel + refund |
| No rider | Dispatch rings exhausted | L3 with Bolt suggestion |
| Rider stalled | GPS unchanged 8 min, or ETA exceeded by 15 min | L1 rider → L3 |
| Payment limbo | No webhook 3 min after push | L0 status query → L1 customer → L2 cancel |
| Money mismatch | Ledger ≠ aggregator report | L3 immediately, payouts paused |
| Complaint | Low rating or message flagged as refund, safety or missing item | L2 small voucher, or L3 above a value cap |
| Anomaly | Order value 5× a user's normal, many new accounts on one device | Hold for L3 |
| Budget | SMS or Firebase spend above daily cap | Switch to push-only, alert you |

**Where AI helps.** Keep decisions rule-based; they are predictable and cheap. Use an LLM (e.g. Gemini through Firebase AI Logic on its free tier) only to read free-text complaints and menu photos, then hand a structured result to the rules.

**Learn from every L3.** Each human action is logged with the order context. Review the log monthly; any fix you did the same way 3+ times becomes a new L2 rule.

## Trust and quality

A marketplace with no staff in the loop needs scores that reward good behaviour and limit bad behaviour automatically.

- **Two-way ratings** after every delivery: customer rates food and rider; rider rates pickup wait and drop-off; vendor can flag a no-show customer.
- **Trust score per user** (0–100) from completed orders, cancellations, disputes and ratings. It unlocks cash on delivery for customers, auto-confirm for vendors, and priority offers for riders.
- **Strikes:** a missed confirmation, a late pickup or a cancelled accepted job adds a strike; 3 in 30 days pauses the account for 24 hours and messages the reason. Strikes expire, so people recover.
- **Proof of delivery:** a 4-digit code the customer reads to the rider; photo at the door as backup. This settles most "never arrived" disputes without you.
- **Fraud basics:** one account per phone number and device, velocity limits on new accounts, refunds only to the original payment method, and the anomaly detector from the previous section.
- **Rider safety:** an in-app SOS that shares live location with you and records the job; included from day one.

## Near-zero-cost stack and budget

At a few hundred orders a month the only real costs are SMS and payment fees; everything else fits in free tiers.

| Item | Choice | Monthly cost at \~300 orders |
| --- | --- | --- |
| Database, auth, push | Firestore, Firebase Auth, FCM | TZS 0 — Blaze keeps the free quotas: 50K reads and 20K writes a day; FCM is free ([Firebase](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans)) |
| Backend logic | Cloud Functions + Cloud Tasks | TZS 0 — 2M function invocations a month free ([Firebase pricing](https://firebase.google.com/pricing)) |
| Web hosting | Netlify (current) | TZS 0 |
| SMS | Local bulk-SMS provider, registered sender ID | \~TZS 25,000–50,000 for 1,000–1,500 SMS (approximate) |
| Payments | Aggregator push checkout + payouts | Per-transaction fee, roughly 1–3% for mobile money (approximate); fold into the service fee |
| Maps | Straight-line distance × road factor; free map tiles | TZS 0 |
| Weather | Open-Meteo | TZS 0 |
| AI (complaints, menu import) | Gemini free tier | TZS 0 at this volume |
| Ops alerts | Telegram bot | TZS 0 |

**SMS: buy locally.** International APIs quote around USD 0.14–0.33 per SMS to Tanzania ([Plivo](https://www.plivo.com/sms/pricing/tz/)), while African bulk providers list about €0.01 ([Celcom Africa](https://www.celcomafrica.com/coverage-all-countries)). Compare Beem, NextSMS and similar local providers; avoid Firebase phone-auth SMS, which is billed per message too.

**Protect the free tier**

- Set a Cloud Billing budget with alerts at 50/80/100%, plus a function that switches the app to push-only and pages you when SMS spend crosses a daily cap. Blaze has no hard spending cap on its own.
- Avoid Firestore listeners on large collections; listen to one order or one rider's job document.
- Write rider GPS to Realtime Database, not Firestore.
- Batch notifications and sweeper jobs; never loop reads inside a trigger.

**One-off costs worth paying:** TCRA sender-ID registration through your SMS provider, and the TIN and business licence already on your priority list, because aggregators require them for onboarding.

## Roadmap

Five phases over about six months; each removes a manual job and must pass its gate before the next begins.

&#91;embedded content: roadmap · 5 phases, 4 gates\]

Dates assume roughly half your week on engineering. A missed gate extends that phase rather than skipping ahead, because each phase depends on the data the previous one produces.

## Risks, compliance and metrics

The biggest risks are regulatory (holding other people's money) and liquidity (too few orders to keep riders and vendors engaged), not technology.

| Risk | Mitigation |
| --- | --- |
| Holding customer funds or stored value may need a Bank of Tanzania licence | Don't offer top-up wallets; money stays with the licensed aggregator and your ledger only records what is owed. Confirm with a lawyer before launch. |
| Aggregator onboarding needs TIN, licence and a bank account | Finish these in Phase 0; it is the critical path. |
| Personal data (IDs, locations, phone numbers) | Collect only what dispatch and KYC need, restrict access in rules, and check registration duties under Tanzania's Personal Data Protection Act. |
| Riders and vendors stop opening the apps when orders are rare | SMS fallback for offers, Bolt fallback for dispatch, and campus lunch peaks to concentrate demand. |
| Runaway Firebase bill | Budget alerts, the spend kill-switch, and listener discipline (Budget section). |
| One engineer | Shared `@sosika/core`, typed state machine, and Phase-gated scope; each phase ships alone. |

**Metrics to watch weekly**

- **Touch rate:** share of orders that reached L3. This is the headline number for "self-operating".
- Vendor confirm time (median) and in-app confirm rate.
- Rider assignment time (median) and dispatch fallback rate.
- On-time delivery rate against the quoted ETA.
- Contribution per order after rider pay, payment fee and SMS.
- SMS cost per order.
- Ledger reconciliation differences (target: zero).

**Sources**

- [Firebase pricing plans](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans) and [Firebase pricing](https://firebase.google.com/pricing)
- [Selcom vs ClickPesa vs Pesapal vs direct API in Tanzania](https://mctaba.com/learn/tanzania/selcom-vs-clickpesa-vs-pesapal-vs-direct-api-tanzania)
- [ClickPesa payment rails and payouts](https://cartdna.com/shopify-payment-methods/clickpesa)
- [Tanzania payment providers and fees](https://paymentproviders.io/country/tz)
- [Plivo SMS pricing, Tanzania](https://www.plivo.com/sms/pricing/tz/) and [Celcom Africa SMS coverage](https://www.celcomafrica.com/coverage-all-countries)
