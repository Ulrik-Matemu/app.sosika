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
import { normalizePhone } from "../lib/phone";
import { invalidArgument, notFound, HttpError } from "../lib/errors";
import { hourKey, reserveRateSlots, sendAndLog, SMS_HOURLY_CAPS, type PlannedSms, type Role, type TxLike } from "../lib/orderSms";
import { linkDoc, linkUrl, newToken } from "../lib/vendorLinks";
import { loadOrderSettings } from "../lib/orderSettings";
import { opsNoPhoneLine, vendorLines, vendorPlacedSms, type MenuInfo } from "../lib/orderMessages";
import { renderTemplate } from "../lib/smsCatalog";
import { DEFAULT_LIMITS, DEFAULT_SMS_CONFIG, isEnabled, loadSmsConfig, opsRecipients, templateFor, vendorTarget, type SmsCaps, type SmsConfig } from "../lib/smsConfig";
import { shortCode } from "../lib/smsText";
import { ADMIN_OPS_PHONE } from "../lib/opsPhone";

type Doc = Record<string, unknown>;

export { ADMIN_OPS_PHONE };

/** An order older than this can't trigger its "placed" SMS (stops replay of old order ids). */
export const PLACED_NOTICE_MAX_AGE_MIN = DEFAULT_LIMITS.placedMaxAgeMin;
export const DELIVERY_CODE_SMS_MAX = DEFAULT_LIMITS.deliveryCodeMax;
export const DELIVERY_CODE_SMS_GAP_MIN = DEFAULT_LIMITS.deliveryCodeGapMin;

const DELIVERY_CODE_LIVE = new Set(["preparing", "ready_for_pickup", "out_for_delivery"]);

// Re-exported for existing callers/tests; defined in lib/orderSms.ts.
export { SMS_HOURLY_CAPS, hourKey };
export type { Role, PlannedSms };

const clean = (s: unknown, max: number) =>
  String(s ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, max);

const tzs = (n: unknown) => `TZS ${Math.round(Number(n) || 0).toLocaleString("en-US")}`;


/** Why an order may not (or may) trigger its placed-notice right now. */
export function placedNoticeBlocker(order: Doc | null, now: Date, maxAgeMin = PLACED_NOTICE_MAX_AGE_MIN): string | null {
  if (!order) return "order-not-found";
  if (order.status !== "pending") return "order-not-pending";
  const created = new Date(String(order.timestamp ?? ""));
  if (Number.isNaN(created.getTime())) return "no-timestamp";
  const ageMin = (now.getTime() - created.getTime()) / 60000;
  if (ageMin > maxAgeMin || ageMin < -2) return "order-too-old";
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
    // Before V1 (vendorLinks.enabled = false) only premium / SMS-feature
    // vendors get an SMS. With links on, every vendor with a phone does; see
    // composePlacedMessages.
    smsEnabled: sub.tier === "premium" || features.sms_notifications === true,
  };
}

/**
 * Builds every SMS for a freshly placed order. Item names come from the
 * menuItems docs (`itemNames`, keyed by item id) rather than the client's cart
 * copy, so no client-chosen text reaches a third party's phone except the
 * truncated delivery-area label vendors and ops need.
 */
export interface PlacedLinks {
  /** vendorId -> link URL. Present only when vendorLinks.enabled. */
  urls: Map<string, string>;
  /** itemId -> name/price from menuItems, for the vendor's own lines and subtotal. */
  menu: Map<string, MenuInfo>;
}

export function composePlacedMessages(
  orderId: string,
  order: Doc,
  vendors: VendorInfo[],
  itemNames: Map<string, string>,
  links?: PlacedLinks,
  cfg: SmsConfig = DEFAULT_SMS_CONFIG
): PlannedSms[] {
  const cart = (Array.isArray(order.cart) ? order.cart : []) as Doc[];
  const lineFor = (i: Doc) => `${Math.min(99, Math.max(1, Math.round(Number(i.quantity) || 1)))}x ${itemNames.get(String(i.id)) || "item"}`;
  const items = (list: Doc[]) => clean(list.map(lineFor).join(", "), 200);
  const total = tzs(order.totalAmount);
  const customerPhone = normalizePhone(String(order.phone || "")).replace("+", "");
  const area = clean(order.displayLocation, 60) || "N/A";
  const isBiryani = typeof order.scheduledForDate === "string";
  const isPreOrder = order.isFridayPreOrder === true;
  const vendorNames = vendors.map((v) => v.name).join(", ") || clean(order.vendor_name, 60) || "Vendor";
  // The owner can switch any message off or reword it (admin_config/sms); defaults reproduce the original texts.
  const render = (id: string, vars: Record<string, string | number>) => renderTemplate(templateFor(cfg, id), vars);

  const out: PlannedSms[] = [];

  const v1 = links !== undefined && !isBiryani;
  // A vendor with nobody to text (no phone, or muted) gets flagged to ops with the reply link.
  const noPhoneLines = v1
    ? vendors.filter((v) => !vendorTarget(cfg, v.id, v.phone) && links.urls.has(v.id)).map((v) => "\n" + opsNoPhoneLine(v.name, links.urls.get(v.id)!))
    : [];
  if (isEnabled(cfg, "placed.ops")) {
    const message = render("placed.ops", {
      title: isBiryani ? `New Friday Biryani ${isPreOrder ? "Pre-Order" : "Order"}!` : "New Sosika Order!",
      orderRef: `${orderId}${v1 ? ` (#${shortCode(orderId)})` : ""}`,
      vendors: vendorNames,
      items: items(cart),
      total,
      customerPhone,
      area,
      extra: noPhoneLines.join(""),
    });
    for (const to of opsRecipients(cfg)) out.push({ role: "admin", to, bucket: "admin", message });
  }

  const customerId = isBiryani ? (isPreOrder ? "placed.customer.biryani_pre" : "placed.customer.biryani") : v1 ? "placed.customer.links" : "placed.customer.legacy";
  if (/^255\d{9}$/.test(customerPhone) && isEnabled(cfg, customerId)) {
    const message = render(customerId, { code: shortCode(orderId), vendors: vendorNames, total, orderId, date: clean(order.scheduledForDate, 10) });
    out.push({ role: "customer", to: customerPhone, bucket: `c_${customerPhone}`, message });
  }

  const vendorId = v1 ? "placed.vendor.links" : "placed.vendor.legacy";
  if (!isEnabled(cfg, vendorId)) return out;
  for (const v of vendors) {
    const to = vendorTarget(cfg, v.id, v.phone);
    if (v1) {
      const url = links.urls.get(v.id);
      if (!to || !url) continue;
      out.push({
        role: "vendor",
        to,
        bucket: `v_${v.id}`,
        message: vendorPlacedSms(orderId, order, vendorLines(order, v.id, links.menu), url, templateFor(cfg, vendorId)),
      });
      continue;
    }
    if (!v.smsEnabled || !to) continue;
    const own = cart.filter((i) => i.vendor_id === v.id);
    out.push({
      role: "vendor",
      to,
      bucket: `v_${v.id}`,
      message: render(vendorId, { vendor: v.name, orderId, items: items(own.length ? own : cart), total, customerPhone, area }),
    });
  }
  return out;
}

/**
 * Claims the once-per-order marker and reserves hourly rate-limit slots, in
 * one transaction. Returns the subset of planned messages allowed to go out,
 * or null if this order was already notified. `extraWrites` (V1: the vendor
 * link docs and the order's sweep fields) commit in the same transaction, so
 * they exist only if this call won the marker.
 */
export async function reservePlacedNotice(
  tx: TxLike,
  orderId: string,
  planned: PlannedSms[],
  now: Date,
  extraWrites: [string, Doc][] = [],
  markerExtra: Doc = {},
  caps?: SmsCaps
): Promise<PlannedSms[] | null> {
  const markerPath = `order_notifications/${orderId}`;
  const marker = await tx.get(markerPath);
  if (marker && marker.placedNoticeAt) return null;

  const allowed = await reserveRateSlots(tx, planned, now, caps);
  tx.set(markerPath, {
    orderId,
    placedNoticeAt: now,
    planned: planned.length,
    throttled: planned.length - allowed.length,
    ...markerExtra,
  });
  for (const [path, data] of extraWrites) tx.set(path, data);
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
  const [order, cfg] = await Promise.all([db.getDoc(`orders/${orderId}`), loadSmsConfig(db)]);
  const blocker = placedNoticeBlocker(order, now, cfg.limits.placedMaxAgeMin);
  if (blocker) return c.json({ success: true, sent: 0, reason: blocker });

  const vendorIds = (Array.isArray(order!.vendor_ids) ? (order!.vendor_ids as string[]) : []).slice(0, 5);
  const cart = (Array.isArray(order!.cart) ? (order!.cart as Doc[]) : []).slice(0, 50);
  const itemIds = [...new Set(cart.map((i) => String(i.id || "")).filter((id) => /^[A-Za-z0-9_-]{1,100}$/.test(id)))];

  const [vendorDocs, itemDocs, settings] = await Promise.all([
    db.batchGet(vendorIds.map((id) => `vendors/${id}`)),
    db.batchGet(itemIds.map((id) => `menuItems/${id}`)),
    loadOrderSettings(db),
  ]);
  const vendors = vendorIds.map((id, i) => vendorInfo(id, vendorDocs[i])).filter((v): v is VendorInfo => v !== null);
  const itemNames = new Map(itemIds.map((id, i) => [id, clean(itemDocs[i]?.name, 40)] as const).filter(([, n]) => n));

  // V1 (vendorLinks.enabled): one link per vendor, the order joins the
  // pending sweep. Biryani orders stay on the old flow (ops handles them).
  const useLinks = settings.linksEnabled && typeof order!.scheduledForDate !== "string";
  let links: PlacedLinks | undefined;
  const extraWrites: [string, Doc][] = [];
  const markerExtra: Doc = {};
  if (useLinks) {
    const urls = new Map<string, string>();
    const tokens: Record<string, string> = {};
    for (const v of vendors) {
      const token = newToken();
      tokens[v.id] = token;
      urls.set(v.id, linkUrl(c.env, token));
      extraWrites.push([`vendor_links/${token}`, { ...linkDoc(orderId, v.id, now) }]);
    }
    const menu = new Map<string, MenuInfo>(
      itemIds.map((id, i) => [id, { name: clean(itemDocs[i]?.name, 40), price: Number(itemDocs[i]?.price) || 0 }] as const)
    );
    links = { urls, menu };
    markerExtra.links = tokens;
    extraWrites.push([
      `orders/${orderId}`,
      {
        sweepActive: true,
        sweepLevel: 0,
        vendorDeadlineAt: new Date(now.getTime() + settings.timeouts.expireMin * 60_000),
      },
    ]);
  }

  const planned = composePlacedMessages(orderId, order!, vendors, itemNames, links, cfg);
  const allowed = await db.runTransaction((tx) => reservePlacedNotice(tx, orderId, planned, now, extraWrites, markerExtra, cfg.caps));
  if (allowed === null) return c.json({ success: true, sent: 0, reason: "already-notified" });

  // Per-order SMS log (role, ok, segments): the per-order SMS cost record.
  const sent = await sendAndLog(c.env, db, orderId, "placed", allowed, now, planned.filter((p) => !allowed.includes(p)));
  return c.json({ success: true, sent });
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
export function deliveryCodeSmsBlocker(order: Doc | null, secrets: Doc | null, now: Date, limits: { deliveryCodeMax: number; deliveryCodeGapMin: number } = DEFAULT_LIMITS): string | null {
  if (!order) return "order-not-found";
  if (!order.riderId || !DELIVERY_CODE_LIVE.has(String(order.status))) return "no-active-delivery";
  if (!deliveryCodeOf(order, secrets)) return "no-code";
  if ((Number(secrets?.codeSmsCount) || 0) >= limits.deliveryCodeMax) return "limit-reached";
  const last = new Date(String(secrets?.codeSmsAt ?? ""));
  if (!Number.isNaN(last.getTime()) && now.getTime() - last.getTime() < limits.deliveryCodeGapMin * 60000) return "too-soon";
  return null;
}

orderNotificationRoutes.post("/sendDeliveryCodeSms", async (c) => {
  const { orderId } = await c.req.json<{ orderId?: string }>();
  if (!orderId) throw invalidArgument("orderId is required.");
  const db: FirestoreClient = dbFor(c.env);
  const now = new Date();
  const cfg = await loadSmsConfig(db);
  if (!isEnabled(cfg, "delivery_code.customer")) return c.json({ success: false, reason: "disabled" });

  const reserved = await db.runTransaction(async (tx) => {
    const order = await tx.get(`orders/${orderId}`);
    const secrets = await tx.get(`order_secrets/${orderId}`);
    const blocker = deliveryCodeSmsBlocker(order, secrets, now, cfg.limits);
    if (blocker) return { blocker };
    tx.set(`order_secrets/${orderId}`, { codeSmsCount: (Number(secrets?.codeSmsCount) || 0) + 1, codeSmsAt: now });
    return { phone: String(order!.phone || ""), code: deliveryCodeOf(order, secrets)! };
  });
  if ("blocker" in reserved) return c.json({ success: false, reason: reserved.blocker });

  // Through sendAndLog so it lands in the order's SMS log and sms_messages
  // like every other SMS (its own count/gap limits above replace the hourly cap).
  const to = normalizePhone(reserved.phone).replace("+", "");
  const sent = await sendAndLog(
    c.env,
    db,
    orderId,
    "delivery_code",
    [{ role: "customer", to, bucket: `c_${to}`, message: renderTemplate(templateFor(cfg, "delivery_code.customer"), { deliveryCode: reserved.code, orderRef: orderId.slice(-6) }) }],
    now
  );
  return c.json({ success: sent > 0 });
});
