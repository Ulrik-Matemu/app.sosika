// End-to-end check of the vendor-link flow (V1). Run via scripts/e2e-vendor-links.sh,
// which starts the Firestore emulator Worker. Refuses to run with an SMS API key set.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, createHmac } from "node:crypto";

const [, , repo, W] = process.argv;
const require = createRequire(join(repo, "scripts", "package.json"));
const admin = require("firebase-admin");

const vars = Object.fromEntries(
  readFileSync(join(repo, "workers", ".dev.vars"), "utf8")
    .split("\n")
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])
);
if (vars.SENDAFRICA_API_KEY) throw new Error("refusing: SENDAFRICA_API_KEY is set");
if (process.env.FIRESTORE_EMULATOR_HOST) {
  admin.initializeApp({ projectId: "sosika-dev" }); // emulator: no credentials
} else {
  const sa = JSON.parse(vars.FIRESTORE_SERVICE_ACCOUNT_KEY);
  if (sa.project_id !== "sosika-dev") throw new Error("refusing: not sosika-dev");
  admin.initializeApp({ credential: admin.credential.cert(sa), projectId: "sosika-dev" });
}
const db = admin.firestore();
const created = [];
let failures = 0;
const check = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const eatToday = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const customerKey = (phone) => createHash("sha256").update(`tz:${phone.replace(/\D/g, "").slice(-9)}`).digest("hex");
const rid = () => "e2e" + Array.from({ length: 17 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"[Math.floor(Math.random() * 56)]).join("");

async function main() {
  const settingsRef = db.doc("system_settings/global");
  const before = (await settingsRef.get()).data() || {};

  // ---- a backlog like production's: orders left "pending" long ago, none of them
  // marked for the sweep (only /orderPlaced on the new Worker marks an order).
  const AGES_MIN = [16, 30, 60, 6 * 60, 24 * 60, 7 * 1440, 30 * 1440, 90 * 1440, 200 * 1440, 400 * 1440];
  const backlog = [];
  for (let i = 0; i < 120; i++) {
    const id = rid();
    backlog.push(id);
    created.push(`orders/${id}`, `order_notifications/${id}`);
    await db.doc(`orders/${id}`).set({
      userId: "guest", phone: `25571${String(i).padStart(7, "0")}`, orderId: id, status: "pending", deliveryOption: "bodaboda",
      vendor_ids: ["seed_test_kitchen"], vendor_name: "Sosika Test Kitchen", cart: [], totalAmount: 5000,
      timestamp: admin.firestore.Timestamp.fromDate(new Date(Date.now() - (AGES_MIN[i % AGES_MIN.length] + i / 100) * 60000)),
    });
  }
  const snapshot = async () => (await db.getAll(...backlog.map((id) => db.doc(`orders/${id}`)))).map((d) => JSON.stringify(d.data()));
  const asSeeded = await snapshot();
  const minute = () => fetch(`${W}/__scheduled?cron=${encodeURIComponent("* * * * *")}`);
  const untouched = async (when) => {
    await sleep(4000);
    const now = await snapshot();
    check(now.every((o, i) => o === asSeeded[i]), `${when}: all ${backlog.length} old pending orders are unchanged`);
    const notified = (await db.getAll(...backlog.map((id) => db.doc(`order_notifications/${id}`)))).filter((d) => d.exists).length;
    const texted = (await db.collection("sms_messages").get()).docs.filter((d) => backlog.includes(d.data().orderId)).length;
    check(notified === 0 && texted === 0, `${when}: none of them is texted about (${notified} notices, ${texted} SMS)`);
  };
  await settingsRef.set({ vendorLinks: { enabled: false } }, { merge: true });
  await minute();
  await untouched("links off");

  await settingsRef.set({ vendorLinks: { enabled: true } }, { merge: true });
  await minute();
  await untouched("links on");
  for (const id of [backlog[0], backlog[9]]) {
    const r = await (await fetch(`${W}/orderPlaced`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ orderId: id }) })).json();
    check(r.sent === 0 && r.reason === "order-too-old", `/orderPlaced for an old order sends nothing (${r.reason})`);
  }

  const vendorId = "seed_test_kitchen";
  const vendor = await db.doc(`vendors/${vendorId}`).get();
  check(vendor.exists, "seed vendor seed_test_kitchen exists in sosika-dev");
  const item0 = (await db.doc(`menuItems/${vendorId}_0`).get()).data();
  const item4 = (await db.doc(`menuItems/${vendorId}_4`).get()).data();

  let phoneN = 10;
  const orderIds = [];
  const mkOrder = async (minsAgo, opts = {}) => {
    const id = rid();
    const phone = `2557000000${phoneN++}`;
    orderIds.push(id);
    created.push(`customer_stats/${customerKey(phone)}`);
    const ts = admin.firestore.Timestamp.fromDate(new Date(Date.now() - minsAgo * 60000));
    const subtotal = 2 * item0.price + item4.price;
    await db.doc(`orders/${id}`).set({
      userId: "guest", phone, orderId: id, status: "pending", paymentStatus: "unpaid",
      paymentMethod: "cash_on_delivery", deliveryOption: opts.pickup ? "pickup" : "bodaboda",
      vendor_ids: [vendorId], vendor_name: "Sosika Test Kitchen", displayLocation: "Njiro, Arusha",
      cart: [
        { id: `${vendorId}_0`, name: "client name", price: 1, quantity: 2, vendor_id: vendorId },
        { id: `${vendorId}_4`, name: "client name", price: 1, quantity: 1, vendor_id: vendorId },
      ],
      subtotal, deliveryFee: 2000, serviceFee: 1000, totalAmount: subtotal + 3000, cashPayable: subtotal + 3000,
      riderId: null, timestamp: ts,
    });
    created.push(`orders/${id}`, `order_notifications/${id}`);
    return id;
  };
  const post = (path, body) => fetch(`${W}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const notif = async (id) => (await db.doc(`order_notifications/${id}`).get()).data() || {};
  const order = async (id) => (await db.doc(`orders/${id}`).get()).data();

  // ---- A: placed -> link -> accept
  const A = await mkOrder(0);
  const placed = await post("/orderPlaced", { orderId: A });
  check(placed.success === true, `/orderPlaced A -> ${JSON.stringify(placed)}`);
  let nA = await notif(A);
  const tokenA = nA.links?.[vendorId];
  check(/^[A-Za-z0-9]{10}$/.test(tokenA || ""), "link token stored in order_notifications.links");
  created.push(`vendor_links/${tokenA}`);
  const vendorSms = (nA.sms || []).find((e) => e.role === "vendor");
  check(!!vendorSms, "vendor SMS planned for a FREE-tier vendor");
  console.log("\n--- vendor SMS text ---\n" + vendorSms?.text + "\n--- (" + vendorSms?.text.length + " chars, " + vendorSms?.segments + " segment) ---\n");
  check(vendorSms?.segments === 1, "vendor SMS is one segment");
  check(vendorSms?.text.includes(`/v/${tokenA}`), "vendor SMS carries the link");
  console.log("--- customer SMS ---\n" + (nA.sms || []).find((e) => e.role === "customer")?.text + "\n");
  const oA = await order(A);
  check(oA.sweepActive === true && oA.sweepLevel === 0 && !!oA.vendorDeadlineAt, "order joined the sweep with a deadline");
  check(!JSON.stringify(oA).includes(tokenA), "token is NOT on the public order doc");

  const page = await fetch(`${W}/v/${tokenA}`);
  const html = await page.text();
  check(page.status === 200 && (html.match(/value="accept"/g) || []).length === 3, "GET link page shows 3 accept buttons");
  check(html.includes(`TZS ${(2 * item0.price + item4.price).toLocaleString("en-US")}`), "page shows food subtotal from menu prices");
  check(page.headers.get("x-frame-options") === "DENY" && page.headers.get("cache-control") === "no-store", "security headers present");
  check((await order(A)).status === "pending", "GET did not change the order");
  check(html.includes(`<img src="/v/${tokenA}/o.gif"`), "page embeds the open pixel");
  const px = await fetch(`${W}/v/${tokenA}/o.gif`);
  check(px.status === 200 && px.headers.get("content-type") === "image/gif", "open pixel serves a GIF");
  const lA = (await db.doc(`vendor_links/${tokenA}`).get()).data() || {};
  check(!!lA.firstOpenedAt && lA.opens === 1, "pixel marked the link opened (opens=1)");
  await fetch(`${W}/v/${tokenA}/o.gif`);
  check(((await db.doc(`vendor_links/${tokenA}`).get()).data() || {}).opens === 1, "a second open within a minute isn't written");

  const acc = await fetch(`${W}/v/${tokenA}`, { method: "POST", body: new URLSearchParams({ action: "accept", prepMinutes: "20" }), redirect: "manual" });
  check(acc.status === 303 && acc.headers.get("location") === `/v/${tokenA}?m=accepted`, `POST accept -> 303 ${acc.headers.get("location")}`);
  const oA2 = await order(A);
  check(oA2.status === "preparing" && oA2.prepMinutes === 20 && oA2.sweepActive === false && !!oA2.readyBy, "order is preparing, ready-by set, left the sweep");
  const lA2 = (await db.doc(`vendor_links/${tokenA}`).get()).data() || {};
  check(!!lA2.actedAt && lA2.action === "preparing", "link records when and how the vendor acted");
  check(oA2.acceptedBy === "vendor_link", "order records acceptedBy=vendor_link");
  const smsA = (await db.collection("sms_messages").where("orderId", "==", A).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  check(smsA.length >= 3 && smsA.every((m) => m.status === "send_failed" && m.error === "no-api-key"), `every SMS attempt has an sms_messages record (${smsA.length})`);
  check(smsA.every((m) => !String(JSON.stringify(m)).includes("7000000")), "sms_messages hold no full phone numbers");

  // ---- delivery reports (signed webhook)
  const hookSecret = vars.SENDAFRICA_WEBHOOK_SECRET;
  check(!!hookSecret, "workers/.dev.vars has SENDAFRICA_WEBHOOK_SECRET");
  const hook = (payload, secret = hookSecret) => {
    const body = JSON.stringify(payload);
    const sig = createHmac("sha256", secret || "x").update(body).digest("hex");
    return fetch(`${W}/smsWebhook`, { method: "POST", headers: { "content-type": "application/json", "X-SendAfrica-Signature": sig }, body });
  };
  const custRec = smsA.find((m) => m.role === "customer" && m.key === "placed");
  const bad = await hook({ event: "sms.delivered", message_id: custRec.id }, "wrong-secret");
  check(bad.status === 401, "webhook with a bad signature -> 401");
  const good = await hook({ event: "sms.delivered", message_id: custRec.id, status: "delivered", timestamp: Math.floor(Date.now() / 1000) });
  check(good.status === 200, "signed delivered report -> 200");
  check((await db.doc(`sms_messages/${custRec.id}`).get()).data().status === "delivered", "sms_messages record is now delivered");
  const replay = await (await hook({ event: "sms.delivered", message_id: custRec.id })).json();
  check(replay.applied === false, "a retried report is ignored");
  const ev = await db.collection("order_events").where("orderId", "==", A).get();
  ev.docs.forEach((d) => created.push(`order_events/${d.id}`));
  check(ev.size === 1 && ev.docs[0].data().actor.kind === "vendor_link", "one order_events record by vendor_link");
  await new Promise((r) => setTimeout(r, 2500)); // side effects run in waitUntil
  nA = await notif(A);
  const custAcc = (nA.sms || []).find((e) => e.key === "cust_accepted");
  check(!!custAcc, "customer 'accepted' SMS logged");
  console.log("--- customer accepted SMS ---\n" + custAcc?.text + "\n");

  const again = await fetch(`${W}/v/${tokenA}`, { method: "POST", body: new URLSearchParams({ action: "accept", prepMinutes: "10" }), redirect: "manual" });
  check(again.headers.get("location") === `/v/${tokenA}?m=moved`, "second accept is refused (moved)");
  const after = await (await fetch(`${W}/v/${tokenA}?m=accepted`)).text();
  check(after.includes('value="ready"') && after.includes("Umekubali oda"), "page now offers 'ready' with the flash");
  const ready = await fetch(`${W}/v/${tokenA}`, { method: "POST", body: new URLSearchParams({ action: "ready" }), redirect: "manual" });
  check(ready.status === 303 && (await order(A)).status === "ready_for_pickup", "POST ready -> ready_for_pickup");
  (await db.collection("order_events").where("orderId", "==", A).get()).docs.forEach((d) => created.push(`order_events/${d.id}`));

  // ---- B (4 min old) -> reminder; C (11 min old) -> expire
  const B = await mkOrder(4, { pickup: true });
  const C = await mkOrder(11);
  const D = await mkOrder(7);
  for (const id of [B, C, D]) {
    await post("/orderPlaced", { orderId: id });
    const n = await notif(id);
    for (const t of Object.values(n.links || {})) created.push(`vendor_links/${t}`);
  }
  // B's vendor SMS "fails" at SendAfrica: ops must be told while B is pending.
  const vB = (await db.collection("sms_messages").where("orderId", "==", B).get()).docs.find((d) => d.data().role === "vendor");
  const failed = await hook({ event: "sms.failed", message_id: vB?.id, status: "failed", error: "UnknownSubscriber" });
  check(failed.status === 200, "signed failed report -> 200");
  let opsKey = false;
  for (let i = 0; i < 20 && !opsKey; i++) {
    await sleep(500);
    opsKey = Boolean((await notif(B)).sent?.[`ops_vsms_failed_${vendorId}`]);
  }
  check(opsKey, "failed vendor SMS -> ops alerted once (ops_vsms_failed)");
  console.log("--- ops failed-SMS alert ---\n" + ((await notif(B)).sms || []).find((e) => String(e.key).startsWith("ops_vsms_failed"))?.text + "\n");

  const fire = () => fetch(`${W}/__scheduled?cron=${encodeURIComponent("* * * * *")}`).then((r) => r.status);
  check((await fire()) === 200, "triggered the minute cron");
  // The sweep keeps running after the trigger returns, over B, C and D in no
  // fixed order; wait (up to 20 s) until each one's last SMS is logged.
  const smsKeys = async (id) => ((await notif(id)).sms || []).map((e) => e.key);
  for (let i = 0; i < 40; i++) {
    const [kB, kC, kD] = await Promise.all([B, C, D].map(smsKeys));
    if (kB.includes("vendor_remind") && kC.includes("ops_expired") && kD.includes("ops_alert")) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const oB = await order(B), oC = await order(C);
  const nB = await notif(B), nC = await notif(C);
  check(oB.status === "pending" && oB.sweepLevel === 1, `B reminded (sweepLevel ${oB.sweepLevel})`);
  const remind = (nB.sms || []).find((e) => e.key === "vendor_remind");
  check(!!remind, "vendor reminder SMS logged");
  console.log("--- reminder ---\n" + remind?.text + "\n");
  check(oC.status === "expired" && oC.sweepActive === false, `C expired (status ${oC.status})`);
  const keysC = (nC.sms || []).map((e) => e.key);
  check(keysC.includes("cust_expired") && keysC.includes("ops_expired"), `C customer + ops told (${keysC.join(",")})`);
  console.log("--- expired (customer) ---\n" + (nC.sms || []).find((e) => e.key === "cust_expired")?.text + "\n");

  const oD = await order(D), nD = await notif(D);
  const alert = (nD.sms || []).find((e) => e.key === "ops_alert");
  check(oD.status === "pending" && oD.sweepLevel === 2 && alert?.role === "admin", `D (7 min) alerted ops (sweepLevel ${oD.sweepLevel})`);
  console.log("--- ops alert ---\n" + alert?.text + "\n");

  await fire();
  await new Promise((r) => setTimeout(r, 4000));
  const nB2 = await notif(B), nC2 = await notif(C);
  check((nB2.sms || []).filter((e) => e.key === "vendor_remind").length === 1, "second cron run: no duplicate reminder");
  check((nC2.sms || []).filter((e) => e.key === "cust_expired").length === 1, "second cron run: no duplicate expiry SMS");
  for (const id of [B, C, D]) (await db.collection("order_events").where("orderId", "==", id).get()).docs.forEach((d) => created.push(`order_events/${d.id}`));

  await untouched("after the sweep has worked on new orders");
  const hb = (await db.doc("system_health/worker").get()).data() || {};
  check(hb.sweepCounts?.checked <= 3, `the sweep reads only marked orders (${hb.sweepCounts?.checked} checked, ${backlog.length} old ones pending)`);
  check(!!hb.sweepAt && typeof hb.sweepCounts?.checked === "number", "cron wrote the health heartbeat");

  // ---- metrics rollup for today (emulator-only cron hook in workers/src/index.ts)
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    const day = eatToday();
    created.push(`metrics_daily/${day}`);
    await fetch(`${W}/__scheduled?cron=e2e-rollup`);
    let m;
    for (let i = 0; i < 40 && !m; i++) {
      await sleep(500);
      m = (await db.doc(`metrics_daily/${day}`).get()).data();
    }
    check(!!m, `rollup wrote metrics_daily/${day}`);
    check(m?.orders?.placed >= 4 && m?.orders?.byStatus?.expired >= 1, `metrics count today's orders (${m?.orders?.placed})`);
    check(m?.links?.created >= 4 && m?.links?.opened >= 1 && m?.links?.acted >= 1, `link funnel ${JSON.stringify(m?.links)}`);
    check(m?.sms?.delivered >= 1 && m?.sms?.failed >= 1, `SMS delivery counted (${m?.sms?.delivered} delivered, ${m?.sms?.failed} failed)`);
    check(m?.response?.acceptedBy?.vendor_link >= 1 && m?.vendors?.[vendorId]?.orders >= 4, "response + per-vendor numbers present");
    const cs = (await db.doc(`customer_stats/${customerKey("255700000010")}`).get()).data();
    check(cs?.orders === 1 && cs?.firstDay === day, "customer_stats records the customer's day");
  }

  // ---- restore + cleanup
  for (const id of orderIds) {
    for (const d of (await db.collection("sms_messages").where("orderId", "==", id).get()).docs) created.push(`sms_messages/${d.id}`);
  }
  if (before.vendorLinks === undefined) await settingsRef.update({ vendorLinks: admin.firestore.FieldValue.delete() });
  else await settingsRef.set({ vendorLinks: before.vendorLinks }, { merge: true });
}

try {
  await main();
} catch (e) {
  failures++;
  console.error("ERROR", e);
} finally {
  const uniq = [...new Set(created.filter((p) => !p.endsWith("/undefined")))];
  for (const p of uniq) await db.doc(p).delete().catch(() => {});
  console.log(`\ncleaned up ${uniq.length} docs; ${failures} failure(s)`);
  process.exit(failures ? 1 : 0);
}
