/**
 * SendAfrica delivery reports: POST /smsWebhook
 * (https://docs.sendafrica.online/api/webhooks).
 *
 *  - Signed: X-SendAfrica-Signature = hex HMAC-SHA256 of the raw body, keyed
 *    with the webhook secret (SENDAFRICA_WEBHOOK_SECRET). Anything else is
 *    refused before it touches Firestore.
 *  - Events sms.delivered / sms.failed update `sms_messages/{message id}`
 *    (written at send time by lib/orderSms.ts). Retries are deduped on
 *    message id + event. 2xx only after the write, so SendAfrica retries on
 *    our failures.
 *  - A vendor's new-order SMS that fails: ops gets one SMS with the vendor's
 *    phone and the link, while the order is still pending.
 */
import { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import type { FirestoreClient } from "../lib/firestoreRest";
import { sendOrderSmsOnce, smsDocId } from "../lib/orderSms";
import { isVendorPlacedSms, toDate } from "../lib/metrics";
import { opsVendorSmsFailedSms } from "../lib/orderMessages";
import { isEnabled, loadSmsConfig, opsRecipients, templateFor } from "../lib/smsConfig";
import { linkUrl } from "../lib/vendorLinks";
import { recordError } from "../lib/health";
import { vendorInfo } from "./orderNotifications";

type Doc = Record<string, unknown>;

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time check of the signature header against HMAC-SHA256(secret, raw body). */
export async function verifySignature(secret: string, rawBody: string, signature: string): Promise<boolean> {
  if (!secret || !signature) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
  const given = signature.trim().toLowerCase().replace(/^sha256=/, "");
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

export interface DeliveryEvent {
  event?: string;
  message_id?: string;
  to?: string;
  status?: string;
  error?: string | null;
  timestamp?: number;
}

const EVENTS: Record<string, "delivered" | "failed"> = { "sms.delivered": "delivered", "sms.failed": "failed" };

type TxDb = {
  runTransaction<T>(fn: (tx: { get(p: string): Promise<Doc | null>; set(p: string, d: Doc): void }) => Promise<T>): Promise<T>;
};

/**
 * Applies one delivery report. Returns the record after the update, or null
 * when there was nothing to do (unknown event, duplicate). Exported for tests.
 */
export async function applyDeliveryReport(db: TxDb, evt: DeliveryEvent, now: Date): Promise<{ record: Doc; status: "delivered" | "failed" } | null> {
  const status = EVENTS[String(evt.event)];
  if (!status || !evt.message_id) return null;
  const path = `sms_messages/${smsDocId(String(evt.message_id))}`;
  const at = typeof evt.timestamp === "number" && evt.timestamp > 0 ? new Date(evt.timestamp * 1000) : now;

  return db.runTransaction(async (tx) => {
    const doc = await tx.get(path);
    const events = { ...((doc?.events as Doc) || {}) };
    if (events[status]) return null; // a retry of a report we already have
    events[status] = at;

    const update: Doc = { events, providerStatus: String(evt.status ?? status).slice(0, 30), reportedAt: now };
    // "delivered" is final: a late "failed" is kept in events but doesn't overwrite it.
    if (doc?.status !== "delivered") update.status = status;
    if (status === "delivered") update.deliveredAt = at;
    if (status === "failed") {
      update.failedAt = at;
      update.error = String(evt.error ?? "failed").slice(0, 80);
    }
    const sentAt = toDate(doc?.sentAt);
    if (sentAt) update.latencyMs = Math.max(0, at.getTime() - sentAt.getTime());
    if (!doc) {
      // Sent before records existed, or by something else on this key.
      Object.assign(update, { messageId: String(evt.message_id).slice(0, 150), orphan: true, toTail: String(evt.to ?? "").replace(/\D/g, "").slice(-3) });
    }
    tx.set(path, update);
    return { record: { ...(doc || {}), ...update }, status };
  });
}

/** The vendor never got the order SMS: tell ops while the order can still be saved. */
async function alertOpsVendorSmsFailed(env: Env, db: FirestoreClient, record: Doc): Promise<void> {
  const orderId = String(record.orderId || "");
  const vendorId = String(record.vendorId || "");
  if (!orderId || !vendorId) return;
  const [order, vendor, notif] = await db.batchGet([`orders/${orderId}`, `vendors/${vendorId}`, `order_notifications/${orderId}`]);
  if (!order || order.status !== "pending") return;
  const token = ((notif?.links as Record<string, string>) || {})[vendorId];
  const cfg = await loadSmsConfig(db);
  if (!isEnabled(cfg, "vendor_sms_failed.ops")) return;
  const message = opsVendorSmsFailedSms(orderId, order, vendorInfo(vendorId, vendor)?.phone || "", token ? linkUrl(env, token) : "", templateFor(cfg, "vendor_sms_failed.ops"));
  await sendOrderSmsOnce(env, db, orderId, `ops_vsms_failed_${vendorId}`.slice(0, 60), opsRecipients(cfg).map((to) => ({ role: "admin" as const, to, bucket: "admin", message })));
}

export const smsWebhookRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

smsWebhookRoutes.post("/smsWebhook", async (c) => {
  const secret = c.env.SENDAFRICA_WEBHOOK_SECRET || "";
  if (!secret) return c.json({ error: "not-configured" }, 503);
  const raw = await c.req.text();
  if (raw.length > 20_000) return c.json({ error: "too-large" }, 413);
  if (!(await verifySignature(secret, raw, c.req.header("X-SendAfrica-Signature") || ""))) {
    await recordError(c.env, "sms_webhook_bad_signature");
    return c.json({ error: "bad-signature" }, 401);
  }

  let evt: DeliveryEvent;
  try {
    evt = JSON.parse(raw) as DeliveryEvent;
  } catch {
    return c.json({ error: "bad-json" }, 400);
  }

  const db = dbFor(c.env);
  const result = await applyDeliveryReport(db, evt, new Date());
  if (result && result.status === "failed" && isVendorPlacedSms(result.record)) {
    c.executionCtx.waitUntil(
      alertOpsVendorSmsFailed(c.env, db, result.record).catch((e) => console.warn("[smsWebhook] ops alert failed:", e))
    );
  }
  return c.json({ ok: true, applied: Boolean(result) });
});
