/**
 * Every minute: chase orders the vendor hasn't answered.
 *
 *   remindMin   (3)  resend the vendor SMS with the same link
 *   alertOpsMin (6)  SMS ops with the vendor's phone and the link
 *   expireMin   (10) expire the order; customer and ops get an SMS
 *   extra reminders (optional, admin_config/sms): more vendor reminders between
 *   the first one and expiry, each sent once (keys vendor_remind_2, _3)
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
import { sendOrderSmsOnce, type PlannedSms } from "../lib/orderSms";
import { linkUrl } from "../lib/vendorLinks";
import { opsAlertSms, vendorReminderSms } from "../lib/orderMessages";
import { isEnabled, loadSmsConfig, opsRecipients, templateFor, vendorTarget, type SmsConfig } from "../lib/smsConfig";
import { vendorInfo } from "../routes/orderNotifications";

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

/**
 * Which extra reminder (0-based index into `extra`) is due now, if any. They
 * only run while the order is still being chased (before expiry) and one
 * minute's sweep sends at most one. Pure.
 */
export function nextExtraReminder(order: Doc, now: Date, extra: number[]): number | null {
  if (order.status !== "pending" || order.sweepActive !== true || typeof order.sweepLevel !== "number") return null;
  if (typeof order.scheduledForDate === "string") return null;
  const placed = new Date(String(order.timestamp ?? ""));
  if (Number.isNaN(placed.getTime())) return null;
  const sent = Number(order.extraReminders) || 0;
  if (sent >= extra.length) return null;
  const age = (now.getTime() - placed.getTime()) / 60000;
  // If the cron fell behind, skip to the latest due one rather than sending a burst.
  let due = -1;
  for (let i = sent; i < extra.length; i++) if (age >= extra[i]) due = i;
  return due >= 0 ? due : null;
}

/** Marks extra reminders up to and including `index` as sent, if still pending. False = lost the race. */
async function claimExtra(db: FirestoreClient, orderId: string, seenCount: number, index: number): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const o = await tx.get(`orders/${orderId}`);
    if (!o || o.status !== "pending" || (Number(o.extraReminders) || 0) !== seenCount) return false;
    tx.set(`orders/${orderId}`, { extraReminders: index + 1, lastSweepAt: new Date() });
    return true;
  });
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

/** The vendor reminder SMS for each vendor with someone to text (honours routing, muting and phone overrides). */
function reminderPlans(env: Env, cfg: SmsConfig, orderId: string, vendorIds: string[], vendorDocs: (Doc | null)[], links: Record<string, string>): PlannedSms[] {
  if (!isEnabled(cfg, "vendor_remind.vendor")) return [];
  const tpl = templateFor(cfg, "vendor_remind.vendor");
  return vendorIds.flatMap((vid, i) => {
    const to = vendorTarget(cfg, vid, vendorInfo(vid, vendorDocs[i])?.phone || "");
    return to ? [{ role: "vendor" as const, to, bucket: `v_${vid}`, message: vendorReminderSms(orderId, linkUrl(env, links[vid]), tpl) }] : [];
  });
}

export async function sweepOrders(env: Env, now = new Date()): Promise<Record<string, number>> {
  const db = dbFor(env);
  const settings = await loadOrderSettings(db);
  const counts = { checked: 0, remind: 0, remind_extra: 0, alert_ops: 0, expire: 0, errors: 0 };
  if (!settings.linksEnabled) return counts;
  const cfg = await loadSmsConfig(db);

  const pending = await db.queryEquals<Doc>("orders", [
    { field: "status", value: "pending" },
    { field: "sweepActive", value: true },
  ]);

  for (const { id: orderId, data: order } of pending) {
    counts.checked++;
    const step = nextSweepStep(order, now, settings.timeouts);
    if (step === "none") {
      const extraIdx = nextExtraReminder(order, now, cfg.extraReminders);
      if (extraIdx === null) continue;
      try {
        const seen = Number(order.extraReminders) || 0;
        if (!(await claimExtra(db, orderId, seen, extraIdx))) continue;
        const links = await linksFor(db, orderId);
        const vendorIds = (Array.isArray(order.vendor_ids) ? order.vendor_ids : []).map(String).filter((v) => links[v]);
        const vendorDocs = await db.batchGet(vendorIds.map((v) => `vendors/${v}`));
        const planned = reminderPlans(env, cfg, orderId, vendorIds, vendorDocs, links);
        await sendOrderSmsOnce(env, db, orderId, `vendor_remind_${extraIdx + 2}`, planned, now);
        counts.remind_extra++;
      } catch (e) {
        counts.errors++;
        console.warn(`[sweepOrders] ${orderId} extra reminder failed:`, e);
      }
      continue;
    }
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
        await sendOrderSmsOnce(env, db, orderId, "vendor_remind", reminderPlans(env, cfg, orderId, vendorIds, vendorDocs, links), now);
      } else {
        const planned = !isEnabled(cfg, "ops_alert.ops")
          ? []
          : vendorIds.flatMap((vid, i) =>
              opsRecipients(cfg).map((to) => ({
                role: "admin" as const,
                to,
                bucket: "admin",
                message: opsAlertSms(orderId, order, vendorInfo(vid, vendorDocs[i])?.phone || "", settings.timeouts.alertOpsMin, linkUrl(env, links[vid]), templateFor(cfg, "ops_alert.ops")),
              }))
            );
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
