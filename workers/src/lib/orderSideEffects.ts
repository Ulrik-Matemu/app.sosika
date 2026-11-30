/**
 * What happens after an order changes status (lib/orderMachine.ts commits the
 * move first; these run after, best-effort, and never undo it):
 *
 *   - push to the customer's devices (every status below)
 *   - SMS to the customer on accepted / declined / expired, and to ops on
 *     expired, only while vendorLinks.enabled (the V1 launch switch)
 *
 * SMS go through sendOrderSmsOnce, so a retried request can't double-send.
 */
import type { Env } from "./env";
import type { FirestoreClient } from "./firestoreRest";
import { sendPushToOrderCustomer } from "./fcm";
import { sendOrderSmsOnce, type PlannedSms } from "./orderSms";
import { customerAcceptedSms, customerDeclinedSms, customerExpiredSms, opsExpiredSms } from "./orderMessages";
import type { TransitionResult } from "./orderMachine";
import { ADMIN_OPS_PHONE } from "./opsPhone";
import { normalizePhone } from "./phone";

type Doc = Record<string, unknown>;

export const STATUS_MESSAGES: Record<string, (vendorName: string, order: Doc) => { title: string; body: string }> = {
  preparing: (vendorName, order) => ({
    title: "Order accepted!",
    body:
      typeof order.prepMinutes === "number"
        ? `${vendorName} is preparing your order. Ready in about ${order.prepMinutes} min.`
        : `${vendorName} is preparing your order now.`,
  }),
  ready_for_pickup: (vendorName, order) => ({
    title: "Order ready!",
    body:
      order.deliveryOption === "pickup"
        ? `Your order from ${vendorName} is ready for pickup.`
        : `Your order from ${vendorName} is ready and waiting for delivery.`,
  }),
  out_for_delivery: (vendorName) => ({
    title: "On the way!",
    body: `Your order from ${vendorName} is on its way to you.`,
  }),
  delivered: (vendorName) => ({
    title: "Order delivered!",
    body: `Enjoy your meal from ${vendorName}. Bon appétit!`,
  }),
  declined: (vendorName) => ({
    title: "Order declined",
    body: `Sorry, ${vendorName} was unable to accept your order. You won't be charged.`,
  }),
  expired: (vendorName) => ({
    title: "Order cancelled",
    body: `${vendorName} didn't respond in time, so we cancelled your order. You won't be charged.`,
  }),
  cancelled: () => ({
    title: "Order cancelled",
    body: "Your order was cancelled. You won't be charged.",
  }),
};

export function customerPhoneDigits(order: Doc): string | null {
  const digits = normalizePhone(String(order.phone || "")).replace("+", "");
  return /^255\d{9}$/.test(digits) ? digits : null;
}

/** The SMS a transition triggers, keyed for send-once. Pure; exported for tests. */
export function smsForTransition(result: TransitionResult, expireMin: number): { key: string; planned: PlannedSms[] }[] {
  const { orderId, order, to } = result;
  const phone = customerPhoneDigits(order);
  const toCustomer = (message: string): PlannedSms[] => (phone ? [{ role: "customer", to: phone, bucket: `c_${phone}`, message }] : []);
  switch (to) {
    case "preparing":
      return [{ key: "cust_accepted", planned: toCustomer(customerAcceptedSms(orderId, order, Number(order.prepMinutes) || 20)) }];
    case "declined":
      return [{ key: "cust_declined", planned: toCustomer(customerDeclinedSms(orderId, order, String(order.declineReason || "other"))) }];
    case "expired":
      return [
        { key: "cust_expired", planned: toCustomer(customerExpiredSms(orderId, order)) },
        { key: "ops_expired", planned: [{ role: "admin", to: ADMIN_OPS_PHONE, bucket: "admin", message: opsExpiredSms(orderId, order, expireMin) }] },
      ];
    default:
      return [];
  }
}

export async function runSideEffects(
  env: Env,
  db: FirestoreClient,
  result: TransitionResult,
  opts: { smsEnabled: boolean; expireMin: number }
): Promise<void> {
  const tasks: Promise<unknown>[] = [];

  const compose = STATUS_MESSAGES[result.to];
  if (compose && (result.order.phone || result.order.pushToken)) {
    const vendorName = String(result.order.vendor_name || "the vendor").slice(0, 60);
    tasks.push(sendPushToOrderCustomer(env, db, result.order, { ...compose(vendorName, result.order), url: "/orders" }));
  }

  if (opts.smsEnabled) {
    // One after another: each claims its key on the same
    // order_notifications doc, and parallel claims would just contend.
    tasks.push(
      (async () => {
        for (const { key, planned } of smsForTransition(result, opts.expireMin)) {
          await sendOrderSmsOnce(env, db, result.orderId, key, planned).catch((e) =>
            console.warn(`[orderSideEffects] ${result.orderId} ${key}:`, e)
          );
        }
      })()
    );
  }

  const settled = await Promise.allSettled(tasks);
  for (const s of settled) if (s.status === "rejected") console.warn(`[orderSideEffects] ${result.orderId} ${result.to}:`, s.reason);
}
