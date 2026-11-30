/**
 * Every minute: chase orders the vendor hasn't answered.
 *
 *   remindMin   (3)  resend the vendor SMS with the same link
 *   alertOpsMin (6)  SMS ops with the vendor's phone and the link
 *   expireMin   (10) expire the order; customer and ops get an SMS
 *
 * Only orders placed while vendorLinks.enabled are watched: /orderPlaced sets
 * `sweepActive: true`, and any status change clears it (lib/orderMachine.ts).
 * The query is `status == pending && sweepActive == true`, so old stuck
 * orders already in the database are never read, touched or texted.
 *
 * Each step first bumps `sweepLevel` in a transaction (claim), and every SMS
 * goes through send-once, so overlapping cron runs can't double-send.
 */
import type { Env } from "../lib/env";
import { dbFor } from "../lib/db";
import type { FirestoreClient } from "../lib/firestoreRest";
import { loadOrderSettings, type OrderTimeouts } from "../lib/orderSettings";
import { transitionOrder } from "../lib/orderMachine";
import { runSideEffects } from "../lib/orderSideEffects";
import { sendOrderSmsOnce } from "../lib/orderSms";
import { linkUrl } from "../lib/vendorLinks";
import { opsAlertSms, vendorReminderSms } from "../lib/orderMessages";
import { ADMIN_OPS_PHONE } from "../lib/opsPhone";
import { vendorInfo } from "../routes/orderNotifications";
import { normalizePhone } from "../lib/phone";

type Doc = Record<string, unknown>;

export type SweepStep = "remind" | "alert_ops" | "expire" | "none";
const LEVEL: Record<Exclude<SweepStep, "none">, number> = { remind: 1, alert_ops: 2, expire: 3 };

/**
 * The step due for this order now. If the cron fell behind, it jumps straight
 * to the latest due step (no point reminding a vendor at minute 11). Pure.
 */
export function nextSweepStep(order: Doc, now: Date, t: OrderTimeouts): SweepStep {
  if (order.status !== "pending" || order.sweepActive !== true || typeof order.sweepLevel !== "number") return "none";
  if (typeof order.scheduledForDate === "string") return "none";
  const placed = new Date(String(order.timestamp ?? ""));
  if (Number.isNaN(placed.getTime())) return "none";
  const age = (now.getTime() - placed.getTime()) / 60000;
  const level = order.sweepLevel;
  if (age >= t.expireMin && level < LEVEL.expire) return "expire";
  if (age >= t.alertOpsMin && level < LEVEL.alert_ops) return "alert_ops";
  if (age >= t.remindMin && level < LEVEL.remind) return "remind";
  return "none";
}

/** Raises sweepLevel if the order is still pending at the level we saw. False = someone else got there first. */
async function claimLevel(db: FirestoreClient, orderId: string, seenLevel: number, newLevel: number): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const o = await tx.get(`orders/${orderId}`);
    if (!o || o.status !== "pending" || o.sweepLevel !== seenLevel) return false;
    tx.set(`orders/${orderId}`, { sweepLevel: newLevel, lastSweepAt: new Date() });
    return true;
  });
}

async function linksFor(db: FirestoreClient, orderId: string): Promise<Record<string, string>> {
  const notif = await db.getDoc<Doc>(`order_notifications/${orderId}`);
  return ((notif?.links as Record<string, string>) || {}) as Record<string, string>;
}

export async function sweepOrders(env: Env, now = new Date()): Promise<Record<string, number>> {
  const db = dbFor(env);
  const settings = await loadOrderSettings(db);
  const counts = { checked: 0, remind: 0, alert_ops: 0, expire: 0, errors: 0 };
  if (!settings.linksEnabled) return counts;

  const pending = await db.queryEquals<Doc>("orders", [
    { field: "status", value: "pending" },
    { field: "sweepActive", value: true },
  ]);

  for (const { id: orderId, data: order } of pending) {
    counts.checked++;
    const step = nextSweepStep(order, now, settings.timeouts);
    if (step === "none") continue;
    try {
      const seen = order.sweepLevel as number;
      if (step === "expire") {
        // transitionOrder re-checks `pending` in its own transaction.
        const result = await transitionOrder(db, orderId, "expired", { kind: "system", reason: "vendor-no-response" }, {}, now, {
          sweepLevel: LEVEL.expire,
        });
        await runSideEffects(env, db, result, { smsEnabled: true, expireMin: settings.timeouts.expireMin });
        counts.expire++;
        continue;
      }

      if (!(await claimLevel(db, orderId, seen, LEVEL[step]))) continue;
      const links = await linksFor(db, orderId);
      const vendorIds = (Array.isArray(order.vendor_ids) ? order.vendor_ids : []).map(String).filter((v) => links[v]);
      const vendorDocs = await db.batchGet(vendorIds.map((v) => `vendors/${v}`));

      if (step === "remind") {
        const planned = vendorIds.flatMap((vid, i) => {
          const phone = vendorInfo(vid, vendorDocs[i])?.phone;
          return phone
            ? [{ role: "vendor" as const, to: normalizePhone(phone).replace("+", ""), bucket: `v_${vid}`, message: vendorReminderSms(orderId, linkUrl(env, links[vid])) }]
            : [];
        });
        await sendOrderSmsOnce(env, db, orderId, "vendor_remind", planned, now);
      } else {
        const planned = vendorIds.map((vid, i) => ({
          role: "admin" as const,
          to: ADMIN_OPS_PHONE,
          bucket: "admin",
          message: opsAlertSms(orderId, order, vendorInfo(vid, vendorDocs[i])?.phone || "", settings.timeouts.alertOpsMin, linkUrl(env, links[vid])),
        }));
        await sendOrderSmsOnce(env, db, orderId, "ops_alert", planned, now);
      }
      counts[step]++;
    } catch (e) {
      counts.errors++;
      console.warn(`[sweepOrders] ${orderId} ${step} failed:`, e);
    }
  }
  return counts;
}
