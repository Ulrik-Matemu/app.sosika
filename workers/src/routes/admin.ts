/**
 * Admin console API. Every route needs a signed-in admin (custom claim
 * `admin`). Lists and history are read straight from Firestore by the
 * console under firestore.rules; these routes are only for what needs the
 * server: live computation, third-party keys, and writes that must be audited.
 *
 *   POST /admin/metrics/today     today's metrics, computed live (60 s cache)
 *   POST /admin/web {days}        PostHog web analytics (10 min cache)
 *   POST /admin/smsBalance        SendAfrica balance, fetched now and stored
 *   POST /admin/rebuildMetrics {day}  recompute one past day into metrics_daily
 *   POST /admin/status            which integrations are configured (no secrets)
 *   POST /admin/settings {...}    order-flow switches and timings (validated, audited)
 *   POST /admin/resendVendorSms {orderId}  re-send the vendor's link SMS (pending orders)
 *   POST /admin/sms/{config,save,preview,test}  SMS control plane (routes/adminSms.ts)
 *   POST /admin/accounts/{create,update,resetCredential}  account management (routes/adminAccounts.ts)
 *   POST /admin/accounts/activity, /admin/activity/{lastSeen,overview}  activity monitoring (routes/adminActivity.ts)
 *   POST /admin/security/requireMfa  make two-step verification mandatory for your own account (routes/adminSecurity.ts)
 *   POST /admin/riders/{documents,review}  rider review (routes/adminRiders.ts)
 *   POST /admin/vendors/update {vendorId, approved?, open?}  approve/suspend or open/close a vendor (audited)
 *   POST /admin/users/lookup {uid}         a Firebase Auth account (providers, sign-ins, disabled)
 *   POST /admin/users/setDisabled {uid, disabled}  block or unblock sign-in (audited)
 *   POST /admin/users/revokeSessions {uid}  sign the account out everywhere (audited)
 */
import { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { enforceRole, requireAdmin, requireAuth } from "../lib/adminGuard";
import { dbFor } from "../lib/db";
import { invalidArgument } from "../lib/errors";
import { addDays, eatDay, type DayMetrics } from "../lib/metrics";
import { loadDay, rebuildDay } from "../scheduled/rollupMetrics";
import { posthogConfigured, webReport } from "../lib/posthogQuery";
import { checkSmsBalance } from "../lib/health";
import { audit } from "../lib/audit";
import { smsConfigured } from "../lib/sms";
import { sendOrderSmsOnce } from "../lib/orderSms";
import { vendorReminderSms } from "../lib/orderMessages";
import { linkUrl } from "../lib/vendorLinks";
import { loadSmsConfig, templateFor, vendorTarget } from "../lib/smsConfig";
import { vendorInfo } from "./orderNotifications";
import { failedPrecondition, notFound } from "../lib/errors";
import { registerSmsAdminRoutes } from "./adminSms";
import { registerAccountRoutes } from "./adminAccounts";
import { registerRiderAdminRoutes } from "./adminRiders";
import { registerDeliveryAdminRoutes } from "./adminDelivery";
import { registerActivityRoutes } from "./adminActivity";
import { registerSecurityRoutes } from "./adminSecurity";
import { lookupUser, manageableUser, revokeUserSessions, setUserDisabled, UID_RE } from "../lib/authAdmin";

export const adminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

adminRoutes.use("/admin/*", requireAuth, requireAdmin, enforceRole);
registerSmsAdminRoutes(adminRoutes);
registerAccountRoutes(adminRoutes);
registerRiderAdminRoutes(adminRoutes);
registerDeliveryAdminRoutes(adminRoutes);
registerActivityRoutes(adminRoutes);
registerSecurityRoutes(adminRoutes);

const body = async (c: { req: { json<T>(): Promise<T> } }) => (await c.req.json<Record<string, unknown>>().catch(() => ({}))) as Record<string, unknown>;

let todayCache: { at: number; data: DayMetrics } | null = null;
const TODAY_TTL_MS = 60_000;

adminRoutes.post("/admin/metrics/today", async (c) => {
  const { fresh } = await body(c);
  const now = new Date();
  if (!fresh && todayCache && now.getTime() - todayCache.at < TODAY_TTL_MS && todayCache.data.day === eatDay(now)) {
    return c.json({ metrics: todayCache.data, cached: true });
  }
  const { metrics } = await loadDay(dbFor(c.env), eatDay(now), { final: false, now });
  todayCache = { at: now.getTime(), data: metrics };
  return c.json({ metrics, cached: false });
});

adminRoutes.post("/admin/web", async (c) => {
  if (!posthogConfigured(c.env)) return c.json({ configured: false });
  const { days, fresh } = await body(c);
  return c.json({ configured: true, ...(await webReport(c.env, days, { fresh: fresh === true })) });
});

adminRoutes.post("/admin/smsBalance", async (c) => {
  const r = await checkSmsBalance(c.env, new Date(), { alert: false });
  return c.json(r);
});

adminRoutes.post("/admin/rebuildMetrics", async (c) => {
  const { day } = await body(c);
  const now = new Date();
  const today = eatDay(now);
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw invalidArgument("day must be YYYY-MM-DD.");
  if (day >= today) throw invalidArgument("Only past days can be rebuilt; today is computed live.");
  if (day < addDays(today, -400)) throw invalidArgument("That day is more than 400 days ago.");
  const db = dbFor(c.env);
  const metrics = await rebuildDay(db, day, now);
  await audit(db, c.get("user"), "rebuild_metrics", `metrics_daily/${day}`, { orders: metrics.orders.placed }, now);
  return c.json({ day, orders: metrics.orders.placed, sms: metrics.sms.sent, links: metrics.links.created });
});

adminRoutes.post("/admin/status", (c) =>
  c.json({
    smsConfigured: smsConfigured(c.env),
    deliveryReportsConfigured: Boolean(c.env.SENDAFRICA_WEBHOOK_SECRET),
    posthogConfigured: posthogConfigured(c.env),
    posthogUrl: posthogConfigured(c.env) ? `${String(c.env.POSTHOG_HOST).replace(/\/+$/, "")}/project/${c.env.POSTHOG_PROJECT_ID}` : null,
    smsSenderId: (c.env.SMS_SENDER_ID || "").trim() || null,
    project: c.env.FIREBASE_PROJECT_ID,
  })
);

type Doc = Record<string, unknown>;

/** Validates a settings change. Pure; exported for tests. Throws invalid-argument. */
export function parseSettingsPatch(input: Doc): Doc {
  const out: Doc = {};
  if ("vendorLinksEnabled" in input) {
    if (typeof input.vendorLinksEnabled !== "boolean") throw invalidArgument("vendorLinksEnabled must be true or false.");
    out["vendorLinks.enabled"] = input.vendorLinksEnabled;
  }
  if ("orderTimeouts" in input) {
    const t = (input.orderTimeouts || {}) as Doc;
    const vals = ["remindMin", "alertOpsMin", "expireMin"].map((k) => t[k]);
    if (!vals.every((v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 120)) {
      throw invalidArgument("Timeouts must be whole minutes from 1 to 120.");
    }
    const [r, a, e] = vals as number[];
    if (!(r < a && a < e)) throw invalidArgument("Reminder < ops alert < expiry, please.");
    out.orderTimeouts = { remindMin: r, alertOpsMin: a, expireMin: e };
  }
  if ("smsBalanceMin" in input) {
    const v = input.smsBalanceMin;
    if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 100000) throw invalidArgument("smsBalanceMin must be a whole number from 0 to 100000.");
    out["alerts.smsBalanceMin"] = v;
  }
  if (Object.keys(out).length === 0) throw invalidArgument("Nothing to change.");
  return out;
}

adminRoutes.post("/admin/settings", async (c) => {
  const patch = parseSettingsPatch(await body(c));
  const db = dbFor(c.env);
  await db.patchDoc("system_settings/global", patch);
  await audit(db, c.get("user"), "update_settings", "system_settings/global", patch);
  return c.json({ success: true, changed: Object.keys(patch) });
});

const VENDOR_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Validates a vendor approve/suspend or open/close request into dotted Firestore
 * paths. Both the root field (what the customer app filters on) and its legacy
 * nested twin are written, as the old client writes did. Pure; exported for tests.
 */
export function parseVendorUpdate(input: Doc): { vendorId: string; patch: Doc } {
  const vendorId = input.vendorId;
  if (typeof vendorId !== "string" || !VENDOR_ID_RE.test(vendorId)) throw invalidArgument("A valid vendorId is required.");
  const patch: Doc = {};
  if ("approved" in input) {
    if (typeof input.approved !== "boolean") throw invalidArgument("approved must be true or false.");
    patch.is_approved = input.approved;
    patch["auth_info.is_approved"] = input.approved;
  }
  if ("open" in input) {
    if (typeof input.open !== "boolean") throw invalidArgument("open must be true or false.");
    patch.is_open = input.open;
    patch["listing_data.is_open"] = input.open;
  }
  if (Object.keys(patch).length === 0) throw invalidArgument("Nothing to change.");
  return { vendorId, patch };
}

adminRoutes.post("/admin/vendors/update", async (c) => {
  const { vendorId, patch } = parseVendorUpdate(await body(c));
  const db = dbFor(c.env);
  const before = await db.getDoc(`vendors/${vendorId}`);
  if (!before) throw notFound("No vendor with that id.");
  const auth = (before.auth_info || {}) as Doc;
  const listing = (before.listing_data || {}) as Doc;
  const was = {
    approved: (before.is_approved ?? auth.is_approved ?? false) === true,
    open: (before.is_open ?? listing.is_open ?? false) === true,
  };
  await db.patchDoc(`vendors/${vendorId}`, patch);
  const after = {
    approved: "is_approved" in patch ? patch.is_approved === true : was.approved,
    open: "is_open" in patch ? patch.is_open === true : was.open,
  };
  await audit(db, c.get("user"), "update_vendor", `vendors/${vendorId}`, { name: String(before.name ?? ""), before: was, after });
  return c.json({ success: true, before: was, after });
});

adminRoutes.post("/admin/resendVendorSms", async (c) => {
  const { orderId } = await body(c);
  if (typeof orderId !== "string" || !/^[A-Za-z0-9]{10,40}$/.test(orderId)) throw invalidArgument("A valid orderId is required.");
  const db = dbFor(c.env);
  const [order, notif] = await db.batchGet([`orders/${orderId}`, `order_notifications/${orderId}`]);
  if (!order) throw notFound("Order not found.");
  if (order.status !== "pending") throw failedPrecondition("Only pending orders can be re-sent.");
  const links = (notif?.links as Record<string, string>) || {};
  const vendorIds = (Array.isArray(order.vendor_ids) ? order.vendor_ids : []).map(String).filter((v) => links[v]);
  if (vendorIds.length === 0) throw failedPrecondition("This order has no vendor link (placed before links were on).");
  const vendorDocs = await db.batchGet(vendorIds.map((v) => `vendors/${v}`));
  const cfg = await loadSmsConfig(db);
  const planned = vendorIds.flatMap((vid, i) => {
    const to = vendorTarget(cfg, vid, vendorInfo(vid, vendorDocs[i])?.phone || "");
    return to ? [{ role: "vendor" as const, to, bucket: `v_${vid}`, message: vendorReminderSms(orderId, linkUrl(c.env, links[vid]), templateFor(cfg, "vendor_remind.vendor")) }] : [];
  });
  if (planned.length === 0) throw failedPrecondition("The vendor has no phone number on file.");
  // One manual resend per order per 2 minutes (send-once key per window).
  const now = new Date();
  const result = await sendOrderSmsOnce(c.env, db, orderId, `admin_resend_${Math.floor(now.getTime() / 120_000)}`, planned, now);
  if (result === "already-sent") return c.json({ success: false, reason: "just-sent" });
  await audit(db, c.get("user"), "resend_vendor_sms", `orders/${orderId}`, { sent: result }, now);
  return c.json({ success: true, sent: result });
});

const uidOf = (v: unknown) => {
  if (typeof v !== "string" || !UID_RE.test(v)) throw invalidArgument("A valid uid is required.");
  return v;
};

adminRoutes.post("/admin/users/lookup", async (c) => {
  const uid = uidOf((await body(c)).uid);
  const user = await lookupUser(c.env, uid);
  if (!user) throw notFound("No sign-in account with that uid.");
  return c.json({ user });
});

/** Disabling or signing out yourself or another admin isn't done from the console. */
const guardTarget = (c: { env: Env; get(k: "user"): Variables["user"] }, uid: string) => manageableUser(c.env, c.get("user")?.uid, uid);

adminRoutes.post("/admin/users/setDisabled", async (c) => {
  const b = await body(c);
  const uid = uidOf(b.uid);
  if (typeof b.disabled !== "boolean") throw invalidArgument("disabled must be true or false.");
  await guardTarget(c, uid);
  await setUserDisabled(c.env, uid, b.disabled);
  await audit(dbFor(c.env), c.get("user"), b.disabled ? "disable_user" : "enable_user", `users/${uid}`);
  return c.json({ success: true, disabled: b.disabled });
});

adminRoutes.post("/admin/users/revokeSessions", async (c) => {
  const uid = uidOf((await body(c)).uid);
  await guardTarget(c, uid);
  await revokeUserSessions(c.env, uid);
  await audit(dbFor(c.env), c.get("user"), "revoke_sessions", `users/${uid}`);
  return c.json({ success: true });
});
