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
 *   POST /admin/users/lookup {uid}         a Firebase Auth account (providers, sign-ins, disabled)
 *   POST /admin/users/setDisabled {uid, disabled}  block or unblock sign-in (audited)
 *   POST /admin/users/revokeSessions {uid}  sign the account out everywhere (audited)
 */
import { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { requireAdmin, requireAuth } from "../lib/adminGuard";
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
import { normalizePhone } from "../lib/phone";
import { vendorInfo } from "./orderNotifications";
import { failedPrecondition, notFound, permissionDenied } from "../lib/errors";
import { lookupUser, revokeUserSessions, setUserDisabled, UID_RE } from "../lib/authAdmin";

export const adminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

adminRoutes.use("/admin/*", requireAuth, requireAdmin);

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
  const planned = vendorIds.flatMap((vid, i) => {
    const phone = vendorInfo(vid, vendorDocs[i])?.phone;
    return phone ? [{ role: "vendor" as const, to: normalizePhone(phone).replace("+", ""), bucket: `v_${vid}`, message: vendorReminderSms(orderId, linkUrl(c.env, links[vid])) }] : [];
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
async function guardTarget(c: { env: Env; get(k: "user"): Variables["user"] }, uid: string) {
  if (uid === c.get("user")?.uid) throw permissionDenied("You can't do this to your own account.");
  const target = await lookupUser(c.env, uid);
  if (!target) throw notFound("No sign-in account with that uid.");
  if (target.admin) throw permissionDenied("That account is an admin; change admins outside the console.");
  return target;
}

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
