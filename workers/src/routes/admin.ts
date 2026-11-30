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
