/**
 * Server-composed customer/vendor/ops SMS. Replaces the old public /sendSms
 * relay, which accepted caller-supplied text and recipients.
 *
 *  - POST /orderPlaced         {orderId}               — once per order, fixed templates
 *                                                        (/sendSms is a temporary alias, see below)
 *  - POST /orderDeliveryCode   {orderId, customerKey}  — reveal handover code to the ordering device
 *  - POST /sendDeliveryCodeSms {orderId}               — SMS the code to the order's own phone
 *
 * All three are unauthenticated (checkout is anonymous) but can only ever
 * message the people already on the order, with text the server wrote, a
 * bounded number of times (order_notifications + sms_rate marker docs, both
 * server-only in firestore.rules).
 *
 * INTERIM (Phase 3 replaces with placeOrder): the order itself is still
 * client-created, so totals and the free-text location come from the client,
 * bounded by firestore.rules. Item names are re-read from menuItems.
 */
import { Hono, type Context } from "hono";
import type { Env, Variables } from "../lib/env";
import { FirestoreClient } from "../lib/firestoreRest";
import { dbFor } from "../lib/db";
import { sendSms, type SmsResult } from "../lib/meseji";
import { normalizePhone } from "../lib/phone";
import { invalidArgument, notFound, HttpError } from "../lib/errors";

type Doc = Record<string, unknown>;

export const ADMIN_OPS_PHONE = "255778903468";

/** Max SMS per recipient bucket per clock hour. */
export const SMS_HOURLY_CAPS = { customer: 5, admin: 40, vendor: 20 } as const;
/** An order older than this can't trigger its "placed" SMS (stops replay of old order ids). */
export const PLACED_NOTICE_MAX_AGE_MIN = 15;
export const DELIVERY_CODE_SMS_MAX = 2;
export const DELIVERY_CODE_SMS_GAP_MIN = 5;

const DELIVERY_CODE_LIVE = new Set(["preparing", "ready_for_pickup", "out_for_delivery"]);

export type Role = "customer" | "admin" | "vendor";
export interface PlannedSms {
  role: Role;
  to: string;
  bucket: string;
  message: string;
}

const clean = (s: unknown, max: number) =>
  String(s ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, max);

const tzs = (n: unknown) => `TZS ${Math.round(Number(n) || 0).toLocaleString("en-US")}`;

export function hourKey(now: Date): string {
  return now.toISOString().slice(0, 13).replace(/\D/g, ""); // yyyymmddhh (UTC)
}

/** Why an order may not (or may) trigger its placed-notice right now. */
export function placedNoticeBlocker(order: Doc | null, now: Date): string | null {
  if (!order) return "order-not-found";
  if (order.status !== "pending") return "order-not-pending";
  const created = new Date(String(order.timestamp ?? ""));
  if (Number.isNaN(created.getTime())) return "no-timestamp";
  const ageMin = (now.getTime() - created.getTime()) / 60000;
  if (ageMin > PLACED_NOTICE_MAX_AGE_MIN || ageMin < -2) return "order-too-old";
  return null;
}

export interface VendorInfo {
  id: string;
  name: string;
  phone: string;
  smsEnabled: boolean;
}

export function vendorInfo(id: string, v: Doc | null): VendorInfo | null {
  if (!v) return null;
  const listing = (v.listing_data || {}) as Doc;
  const authInfo = (v.auth_info || {}) as Doc;
  const sub = (v.subscription || {}) as Doc;
  const features = (sub.features_enabled || {}) as Doc;
  return {
    id,
    name: clean(v.name || listing.name || "Vendor", 60),
    phone: String(v.phone || listing.phone || authInfo.phone_number || ""),
    // Unchanged from the old client-side behaviour: only premium / SMS-feature
    // vendors get an SMS. Phase 3 (magic links) sends to every vendor.
    smsEnabled: sub.tier === "premium" || features.sms_notifications === true,
  };
}

/**
 * Builds every SMS for a freshly placed order. Item names come from the
 * menuItems docs (`itemNames`, keyed by item id) rather than the client's cart
 * copy, so no client-chosen text reaches a third party's phone except the
 * truncated delivery-area label vendors and ops need.
 */
export function composePlacedMessages(orderId: string, order: Doc, vendors: VendorInfo[], itemNames: Map<string, string>): PlannedSms[] {
  const cart = (Array.isArray(order.cart) ? order.cart : []) as Doc[];
  const lineFor = (i: Doc) => `${Math.min(99, Math.max(1, Math.round(Number(i.quantity) || 1)))}x ${itemNames.get(String(i.id)) || "item"}`;
  const items = (list: Doc[]) => clean(list.map(lineFor).join(", "), 200);
  const total = tzs(order.totalAmount);
  const customerPhone = normalizePhone(String(order.phone || "")).replace("+", "");
  const area = clean(order.displayLocation, 60) || "N/A";
  const isBiryani = typeof order.scheduledForDate === "string";
  const isPreOrder = order.isFridayPreOrder === true;
  const vendorNames = vendors.map((v) => v.name).join(", ") || clean(order.vendor_name, 60) || "Vendor";

  const out: PlannedSms[] = [];

  out.push({
    role: "admin",
    to: ADMIN_OPS_PHONE,
    bucket: "admin",
    message: `${isBiryani ? `New Friday Biryani ${isPreOrder ? "Pre-Order" : "Order"}!` : "New Sosika Order!"}\nOrder ID: ${orderId}\nVendor: ${vendorNames}\nItems: ${items(cart)}\nTotal: ${total}\nCustomer: +${customerPhone}\nLocation: ${area}`,
  });

  if (/^255\d{9}$/.test(customerPhone)) {
    const message = isBiryani
      ? isPreOrder
        ? `Habari! Pre-order yako ya Friday Biryani imepokelewa kwa ufanisi.\nOda ID: ${orderId}\nJumla: ${total}\nSiku ya Delivery: Ijumaa (${clean(order.scheduledForDate, 10)}). Ahsante!`
        : `Habari! Oda yako ya Friday Biryani imepokelewa kwa ufanisi.\nOda ID: ${orderId}\nJumla: ${total}\nTunaiandaa sasa hivi. Ahsante!`
      : `Habari! Oda yako ya Sosika imepokelewa kwa ufanisi.\nOda ID: ${orderId}\nJumla: ${total}\nTunakujulisha punde itakapothibitishwa. Ahsante!`;
    out.push({ role: "customer", to: customerPhone, bucket: `c_${customerPhone}`, message });
  }

  for (const v of vendors) {
    if (!v.smsEnabled || !v.phone) continue;
    const own = cart.filter((i) => i.vendor_id === v.id);
    out.push({
      role: "vendor",
      to: normalizePhone(v.phone).replace("+", ""),
      bucket: `v_${v.id}`,
      message: `Sosika: ${v.name} unayo Oda Mpya!\nOda: ${orderId}\nBidhaa: ${items(own.length ? own : cart)}\nJumla: ${total}\nMteja: +${customerPhone}\nMahali: ${area}\nFungua Sosika Console kuthibitisha.`,
    });
  }
  return out;
}

const capFor = (bucket: string) =>
  bucket === "admin" ? SMS_HOURLY_CAPS.admin : bucket.startsWith("v_") ? SMS_HOURLY_CAPS.vendor : SMS_HOURLY_CAPS.customer;

interface TxLike {
  get(path: string): Promise<Doc | null>;
  set(path: string, data: Doc): void;
}

/**
 * Claims the once-per-order marker and reserves hourly rate-limit slots, in
 * one transaction. Returns the subset of planned messages allowed to go out,
 * or null if this order was already notified.
 */
export async function reservePlacedNotice(tx: TxLike, orderId: string, planned: PlannedSms[], now: Date): Promise<PlannedSms[] | null> {
  const markerPath = `order_notifications/${orderId}`;
  if (await tx.get(markerPath)) return null;

  const hour = hourKey(now);
  const allowed: PlannedSms[] = [];
  const counts = new Map<string, number>();
  for (const sms of planned) {
    const path = `sms_rate/${sms.bucket}_${hour}`;
    if (!counts.has(path)) counts.set(path, Number((await tx.get(path))?.count) || 0);
    const n = counts.get(path)!;
    if (n >= capFor(sms.bucket)) continue;
    counts.set(path, n + 1);
    allowed.push(sms);
  }
  for (const [path, count] of counts) tx.set(path, { count, hour, updatedAt: now });
  tx.set(markerPath, {
    orderId,
    placedNoticeAt: now,
    planned: planned.length,
    throttled: planned.length - allowed.length,
  });
  return allowed;
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The handover code for an order: server-only doc first, legacy on-order field second. */
export function deliveryCodeOf(order: Doc | null, secrets: Doc | null): string | null {
  const code = (secrets?.deliveryCode as string) || (order?.deliveryCode as string) || "";
  return code || null;
}

async function sendAll(env: Env, list: PlannedSms[]): Promise<(PlannedSms & SmsResult)[]> {
  return Promise.all(list.map(async (s) => ({ ...s, ...(await sendSms(env, s.to, s.message)) })));
}

export const orderNotificationRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

/**
 * `/sendSms` is kept ONLY as a back-compat alias for app bundles cached
 * before this change (they call it 3× per order with their own text). It
 * ignores `toPhone` and `message` entirely and runs the same idempotent,
 * server-templated order-placed notice — so it can't relay anything. Remove
 * once Phase 3 ships (by then every client has refreshed).
 */
orderNotificationRoutes.post("/sendSms", (c) => handleOrderPlaced(c));
orderNotificationRoutes.post("/orderPlaced", (c) => handleOrderPlaced(c));

async function handleOrderPlaced(c: Context<{ Bindings: Env; Variables: Variables }>) {
  const { orderId } = await c.req.json<{ orderId?: string }>();
  if (!orderId || !/^[A-Za-z0-9]{10,40}$/.test(orderId)) throw invalidArgument("A valid orderId is required.");

  const db = dbFor(c.env);
  const now = new Date();
  const order = await db.getDoc(`orders/${orderId}`);
  const blocker = placedNoticeBlocker(order, now);
  if (blocker) return c.json({ success: true, sent: 0, reason: blocker });

  const vendorIds = (Array.isArray(order!.vendor_ids) ? (order!.vendor_ids as string[]) : []).slice(0, 5);
  const cart = (Array.isArray(order!.cart) ? (order!.cart as Doc[]) : []).slice(0, 50);
  const itemIds = [...new Set(cart.map((i) => String(i.id || "")).filter((id) => /^[A-Za-z0-9_-]{1,100}$/.test(id)))];

  const [vendorDocs, itemDocs] = await Promise.all([
    db.batchGet(vendorIds.map((id) => `vendors/${id}`)),
    db.batchGet(itemIds.map((id) => `menuItems/${id}`)),
  ]);
  const vendors = vendorIds.map((id, i) => vendorInfo(id, vendorDocs[i])).filter((v): v is VendorInfo => v !== null);
  const itemNames = new Map(itemIds.map((id, i) => [id, clean(itemDocs[i]?.name, 40)] as const).filter(([, n]) => n));

  const planned = composePlacedMessages(orderId, order!, vendors, itemNames);
  const allowed = await db.runTransaction((tx) => reservePlacedNotice(tx, orderId, planned, now));
  if (allowed === null) return c.json({ success: true, sent: 0, reason: "already-notified" });

  const results = await sendAll(c.env, allowed);
  // Per-order SMS log: the seed of the per-order SMS cost tracking (Phase 3).
  await db
    .patchDoc(`order_notifications/${orderId}`, {
      sms: results.map((r) => ({ role: r.role, ok: r.ok, error: r.error || null, segments: Math.ceil(r.message.length / 160) })),
      smsSent: results.filter((r) => r.ok).length,
    })
    .catch((e) => console.warn("[orderPlaced] log write failed:", e));

  return c.json({ success: true, sent: results.filter((r) => r.ok).length });
}

orderNotificationRoutes.post("/orderDeliveryCode", async (c) => {
  const { orderId, customerKey } = await c.req.json<{ orderId?: string; customerKey?: string }>();
  if (!orderId || !customerKey) throw invalidArgument("orderId and customerKey are required.");

  const db = dbFor(c.env);
  const [order, secrets] = await db.batchGet([`orders/${orderId}`, `order_secrets/${orderId}`]);
  if (!order) throw notFound("Order not found.");
  if (typeof order.customerKeyHash !== "string" || (await sha256Hex(customerKey)) !== order.customerKeyHash) {
    throw new HttpError(403, "wrong-key", "This device didn't place the order.");
  }
  const live = Boolean(order.riderId) && DELIVERY_CODE_LIVE.has(String(order.status));
  return c.json({ success: true, code: live ? deliveryCodeOf(order, secrets) : null });
});

/** SMS-decision for the "send me my code" button; exported for tests. */
export function deliveryCodeSmsBlocker(order: Doc | null, secrets: Doc | null, now: Date): string | null {
  if (!order) return "order-not-found";
  if (!order.riderId || !DELIVERY_CODE_LIVE.has(String(order.status))) return "no-active-delivery";
  if (!deliveryCodeOf(order, secrets)) return "no-code";
  if ((Number(secrets?.codeSmsCount) || 0) >= DELIVERY_CODE_SMS_MAX) return "limit-reached";
  const last = new Date(String(secrets?.codeSmsAt ?? ""));
  if (!Number.isNaN(last.getTime()) && now.getTime() - last.getTime() < DELIVERY_CODE_SMS_GAP_MIN * 60000) return "too-soon";
  return null;
}

orderNotificationRoutes.post("/sendDeliveryCodeSms", async (c) => {
  const { orderId } = await c.req.json<{ orderId?: string }>();
  if (!orderId) throw invalidArgument("orderId is required.");
  const db: FirestoreClient = dbFor(c.env);
  const now = new Date();

  const reserved = await db.runTransaction(async (tx) => {
    const order = await tx.get(`orders/${orderId}`);
    const secrets = await tx.get(`order_secrets/${orderId}`);
    const blocker = deliveryCodeSmsBlocker(order, secrets, now);
    if (blocker) return { blocker };
    tx.set(`order_secrets/${orderId}`, { codeSmsCount: (Number(secrets?.codeSmsCount) || 0) + 1, codeSmsAt: now });
    return { phone: String(order!.phone || ""), code: deliveryCodeOf(order, secrets)! };
  });
  if ("blocker" in reserved) return c.json({ success: false, reason: reserved.blocker });

  const r = await sendSms(
    c.env,
    normalizePhone(reserved.phone),
    `Sosika: Namba ya kuthibitisha oda yako ni ${reserved.code}. Mpe rider wako AKIFIKA tu. Oda: ${orderId.slice(-6)}`
  );
  return c.json({ success: r.ok });
});
