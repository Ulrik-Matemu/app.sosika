// End-to-end check of the SMS control plane. Run via scripts/e2e-sms-control.sh.
// Refuses to run with an SMS API key set or against anything but the emulator.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("refusing: emulator only");
admin.initializeApp({ projectId: "sosika-dev" });
const db = admin.firestore();
const created = [];
let failures = 0;
const check = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rid = () => "e2e" + Array.from({ length: 17 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"[Math.floor(Math.random() * 56)]).join("");

async function main() {
  await db.doc("system_settings/global").set({ vendorLinks: { enabled: true } }, { merge: true });
  const vendorId = "seed_test_kitchen";
  const post = (path, body) => fetch(`${W}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  let phoneN = 40;
  const mkOrder = async () => {
    const id = rid();
    await db.doc(`orders/${id}`).set({
      userId: "guest", phone: `2557000000${phoneN++}`, orderId: id, status: "pending", paymentStatus: "unpaid",
      paymentMethod: "cash_on_delivery", deliveryOption: "bodaboda", vendor_ids: [vendorId], vendor_name: "Sosika Test Kitchen",
      displayLocation: "Njiro, Arusha", cart: [{ id: `${vendorId}_0`, name: "client name", price: 1, quantity: 2, vendor_id: vendorId }],
      subtotal: 4000, deliveryFee: 2000, serviceFee: 1000, totalAmount: 7000, cashPayable: 7000, riderId: null, timestamp: admin.firestore.Timestamp.now(),
    });
    created.push(`orders/${id}`, `order_notifications/${id}`);
    return id;
  };
  const sms = async (id) => (await db.doc(`order_notifications/${id}`).get()).data()?.sms || [];

  // 1. the owner switches ops off, rewords the vendor SMS, and adds an ops number
  await db.doc("admin_config/sms").set({
    paused: false, dryRun: false,
    routes: { "placed.ops": false },
    templates: { "placed.vendor.links": "NEW {{code}}: {{items}} {{link}}" },
    opsPhones: ["255711111111"],
  });
  created.push("admin_config/sms");
  const A = await mkOrder();
  const a = await post("/orderPlaced", { orderId: A });
  check(a.success === true, `/orderPlaced -> ${JSON.stringify(a)}`);
  const smsA = await sms(A);
  check(!smsA.some((e) => e.role === "admin"), "ops notice is off: no ops SMS");
  const v = smsA.find((e) => e.role === "vendor");
  check(!!v && v.text.startsWith("NEW ") && /\/v\//.test(v.text), `vendor SMS uses the owner's wording: ${JSON.stringify(v?.text)}`);
  check(smsA.some((e) => e.role === "customer"), "customer SMS still goes");
  const notifA = (await db.doc(`order_notifications/${A}`).get()).data();
  for (const t of Object.values(notifA.links || {})) created.push(`vendor_links/${t}`);

  // 2. switch ops back on with two numbers, and pause everything
  await db.doc("admin_config/sms").set({
    paused: true, dryRun: false,
    routes: {},
    templates: {},
    opsPhones: ["255711111111", "255722222222"],
  });
  console.log("waiting 31 s for the Worker's 30 s config cache...");
  await sleep(31_000);
  const B = await mkOrder();
  await post("/orderPlaced", { orderId: B });
  const smsB = await sms(B);
  check(smsB.filter((e) => e.role === "admin").length === 2, "two ops numbers -> two ops SMS");
  check(smsB.length >= 4 && smsB.every((e) => e.ok === false && e.error === "paused"), `paused: nothing sent, all logged as paused (${smsB.map((e) => e.error).join(",")})`);
  const vB = smsB.find((e) => e.role === "vendor");
  check(!!vB && vB.text.startsWith("Oda mpya #"), "default wording is back once the override is removed");
  const notifB = (await db.doc(`order_notifications/${B}`).get()).data();
  for (const t of Object.values(notifB.links || {})) created.push(`vendor_links/${t}`);
  for (const id of [A, B]) for (const d of (await db.collection("sms_messages").where("orderId", "==", id).get()).docs) created.push(`sms_messages/${d.id}`);
}

try {
  await main();
} catch (e) {
  console.error(e);
  failures++;
} finally {
  const uniq = [...new Set(created.filter((p) => !p.endsWith("/undefined")))];
  for (const p of uniq) await db.doc(p).delete().catch(() => {});
  console.log(`cleaned up ${uniq.length} docs`);
  console.log(failures === 0 ? "\nALL PASSED" : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
