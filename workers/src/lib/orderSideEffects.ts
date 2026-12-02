/**
 * What happens after an order changes status (lib/orderMachine.ts commits the
 * move first; these run after, best-effort, and never undo it):
 *
 *   - push to the customer's devices (every status below)
 *   - SMS to the customer on accepted / declined / expired, and to ops on
 *     expired, only while vendorLinks.enabled (the V1 launch switch)
 *   - SMS to the customer on ready / out for delivery / delivered / cancelled,
 *     which ship switched off: the owner turns them on in the console
 *     (admin_config/sms). Who gets what, and the wording, is configurable there.
 *
 * SMS go through sendOrderSmsOnce, so a retried request can't double-send.
 */
import type { Env } from "./env";
import type { FirestoreClient } from "./firestoreRest";
import { sendPushToOrderCustomer } from "./fcm";
import { sendOrderSmsOnce, type PlannedSms } from "./orderSms";
import {
  customerAcceptedSms,
  customerCancelledSms,
  customerDeclinedSms,
  customerDeliveredSms,
  customerExpiredSms,
  customerOutSms,
  customerReadySms,
  opsExpiredSms,
} from "./orderMessages";
import { DEFAULT_SMS_CONFIG, isEnabled, loadSmsConfig, opsRecipients, templateFor, type SmsConfig } from "./smsConfig";
import type { TransitionResult } from "./orderMachine";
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

/**
 * The SMS a transition triggers, keyed for send-once. Messages the owner has
 * switched off are left out. `linksOn` is the vendor-links launch switch: the
 * original accepted/declined/expired SMS only go while it's on. Pure; exported for tests.
 */
export function smsForTransition(
  result: TransitionResult,
  expireMin: number,
  cfg: SmsConfig = DEFAULT_SMS_CONFIG,
  linksOn = true
): { key: string; planned: PlannedSms[] }[] {
  const { orderId, order, to } = result;
  const phone = customerPhoneDigits(order);
  const toCustomer = (id: string, message: (tpl: string) => string): PlannedSms[] =>
    phone && isEnabled(cfg, id) ? [{ role: "customer", to: phone, bucket: `c_${phone}`, message: message(templateFor(cfg, id)) }] : [];
  const toOps = (id: string, message: (tpl: string) => string): PlannedSms[] =>
    isEnabled(cfg, id) ? opsRecipients(cfg).map((p) => ({ role: "admin" as const, to: p, bucket: "admin", message: message(templateFor(cfg, id)) })) : [];
  // The newer events return nothing at all while switched off (or with no phone).
  const only = (key: string, planned: PlannedSms[]) => (planned.length > 0 ? [{ key, planned }] : []);
  switch (to) {
    case "preparing":
      return linksOn ? [{ key: "cust_accepted", planned: toCustomer("accepted.customer", (t) => customerAcceptedSms(orderId, order, Number(order.prepMinutes) || 20, t)) }] : [];
    case "declined":
      return linksOn ? [{ key: "cust_declined", planned: toCustomer("declined.customer", (t) => customerDeclinedSms(orderId, order, String(order.declineReason || "other"), t)) }] : [];
    case "expired":
      return linksOn
        ? [
            { key: "cust_expired", planned: toCustomer("expired.customer", (t) => customerExpiredSms(orderId, order, t)) },
            { key: "ops_expired", planned: toOps("expired.ops", (t) => opsExpiredSms(orderId, order, expireMin, t)) },
          ]
        : [];
    case "ready_for_pickup":
      return only("cust_ready", toCustomer("ready.customer", (t) => customerReadySms(orderId, order, t)));
    case "out_for_delivery":
      return only("cust_out", toCustomer("out_for_delivery.customer", (t) => customerOutSms(orderId, t)));
    case "delivered":
      return only("cust_delivered", toCustomer("delivered.customer", (t) => customerDeliveredSms(orderId, t)));
    case "cancelled":
      return only("cust_cancelled", toCustomer("cancelled.customer", (t) => customerCancelledSms(orderId, t)));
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

  // `smsEnabled` is the vendor-links launch switch; it only gates the original
  // accepted / declined / expired SMS. The rest follow the owner's routing.
  // One after another: each claims its key on the same order_notifications
  // doc, and parallel claims would just contend.
  tasks.push(
    (async () => {
      const cfg = await loadSmsConfig(db);
      for (const { key, planned } of smsForTransition(result, opts.expireMin, cfg, opts.smsEnabled)) {
        await sendOrderSmsOnce(env, db, result.orderId, key, planned).catch((e) =>
          console.warn(`[orderSideEffects] ${result.orderId} ${key}:`, e)
        );
      }
    })()
  );

  const settled = await Promise.allSettled(tasks);
  for (const s of settled) if (s.status === "rejected") console.warn(`[orderSideEffects] ${result.orderId} ${result.to}:`, s.reason);
}
