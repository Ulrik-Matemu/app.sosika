/**
 * Order status endpoints for signed-in vendors and admins.
 *
 *  - POST /transitionOrder {orderId, to, prepMinutes?, reason?}
 *      The vendor dashboard's accept / decline / ready buttons, and the admin
 *      console's status changes (delivery steps, cancel). Runs the
 *      server state machine (lib/orderMachine.ts), then the customer push and
 *      SMS (lib/orderSideEffects.ts).
 *  - POST /notifyOrderStatus {orderId}
 *      Legacy: push-only, after a client-side status write. Still used by the
 *      admin console and by vendor dashboards cached before /transitionOrder.
 */
import { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { sendPushToOrderCustomer } from "../lib/fcm";
import { requireAuth } from "../lib/adminGuard";
import { invalidArgument, permissionDenied } from "../lib/errors";
import { transitionOrder, type Actor, type OrderStatus } from "../lib/orderMachine";
import { runSideEffects, STATUS_MESSAGES } from "../lib/orderSideEffects";
import { loadOrderSettings } from "../lib/orderSettings";

export const orderRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

// The state machine decides who may make each move; delivery steps and cancel are admin-only.
const DASHBOARD_TARGETS: OrderStatus[] = ["preparing", "declined", "ready_for_pickup", "out_for_delivery", "delivered", "cancelled"];

orderRoutes.post("/transitionOrder", requireAuth, async (c) => {
  const body = await c.req.json<{ orderId?: string; to?: string; prepMinutes?: number; reason?: string }>();
  if (!body.orderId || !/^[A-Za-z0-9]{10,40}$/.test(body.orderId)) throw invalidArgument("A valid orderId is required.");
  if (!body.to || !DASHBOARD_TARGETS.includes(body.to as OrderStatus)) throw invalidArgument("Unsupported target status.");

  const user = c.get("user")!;
  if (user.admin && user.role === "viewer") throw permissionDenied("Your access level (viewer) can't change orders.");
  const actor: Actor = user.admin ? { kind: "admin", uid: user.uid } : { kind: "vendor", uid: user.uid, ...(user.imp ? { via: user.imp } : {}) };

  const db = dbFor(c.env);
  const result = await transitionOrder(db, body.orderId, body.to as OrderStatus, actor, {
    prepMinutes: body.prepMinutes,
    reason: body.reason,
  });
  const settings = await loadOrderSettings(db);
  c.executionCtx.waitUntil(runSideEffects(c.env, db, result, { smsEnabled: settings.linksEnabled, expireMin: settings.timeouts.expireMin }));

  return c.json({
    success: true,
    status: result.to,
    readyBy: result.order.readyBy instanceof Date ? result.order.readyBy.toISOString() : result.order.readyBy ?? null,
  });
});

orderRoutes.post("/notifyOrderStatus", requireAuth, async (c) => {
  const body = await c.req.json<{ orderId?: string }>();
  if (!body.orderId) throw invalidArgument("orderId is required.");

  const db = dbFor(c.env);
  const order = await db.getDoc<Record<string, unknown>>(`orders/${body.orderId}`);
  if (!order) return c.json({ success: true, notified: false, reason: "Order not found." });

  const user = c.get("user")!;
  if (user.admin && user.role === "viewer") throw permissionDenied("Your access level (viewer) can't send notifications.");
  const isOwningVendor = Array.isArray(order.vendor_ids) && (order.vendor_ids as unknown[]).includes(user.uid);
  if (!user.admin && !isOwningVendor) {
    throw permissionDenied("You are not authorized to notify about this order.");
  }

  const status = String(order.status || "");
  const compose = STATUS_MESSAGES[status];
  if (!compose) {
    return c.json({ success: true, notified: false, reason: `No notification configured for status "${status}".` });
  }

  if (!order.phone && !order.pushToken) {
    return c.json({ success: true, notified: false, reason: "Order has no phone or device on file." });
  }

  const notification = compose(String(order.vendor_name || "the vendor"), order);
  const result = await sendPushToOrderCustomer(c.env, db, order, { ...notification, url: "/orders" });

  return c.json({ success: true, notified: result.success > 0, devicesReached: result.success, devicesFailed: result.failure });
});
