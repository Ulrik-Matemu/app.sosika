/**
 * Sending order SMS exactly once, within hourly caps, with a per-order log.
 *
 * Every order-related SMS after the initial "placed" notice goes through
 * sendOrderSmsOnce(orderId, key, ...). The key (e.g. "cust_accepted") is
 * claimed in `order_notifications/{orderId}.sent` inside a transaction, so a
 * double tap, a retried request or two overlapping cron runs can't send the
 * same message twice. The same transaction reserves `sms_rate` slots, so one
 * phone can't be flooded. Both collections are server-only in firestore.rules.
 */
import type { Env } from "./env";
import { sendSms, smsConfigured, type SmsResult } from "./sms";
import { smsSegments } from "./smsText";
import { loadSmsConfig, type SmsCaps, type SmsConfig } from "./smsConfig";

type Doc = Record<string, unknown>;

/** "admin" is ops (kept under that name so sms_messages history and metrics don't split). */
export type Role = "customer" | "admin" | "vendor" | "rider";

export interface PlannedSms {
  role: Role;
  to: string;
  bucket: string;
  message: string;
}

/** Max SMS per recipient bucket per clock hour. */
/** Defaults; the owner can change them (admin_config/sms, lib/smsConfig.ts). */
export const SMS_HOURLY_CAPS: SmsCaps = { customer: 5, admin: 40, vendor: 20, rider: 20 };

export function hourKey(now: Date): string {
  return now.toISOString().slice(0, 13).replace(/\D/g, ""); // yyyymmddhh (UTC)
}

const capFor = (bucket: string, caps: SmsCaps) =>
  bucket === "admin" ? caps.admin : bucket.startsWith("v_") ? caps.vendor : bucket.startsWith("r_") ? caps.rider : caps.customer;

export interface TxLike {
  get(path: string): Promise<Doc | null>;
  set(path: string, data: Doc): void;
}

export interface SmsDb {
  runTransaction<T>(fn: (tx: TxLike) => Promise<T>): Promise<T>;
  /** Present on the real client; lets sends read admin_config/sms. Absent in unit-test fakes (= defaults). */
  getDoc?(path: string): Promise<Doc | null>;
}

/** Reserves hourly slots inside the caller's transaction; returns the messages allowed to go out. */
export async function reserveRateSlots(tx: TxLike, planned: PlannedSms[], now: Date, caps: SmsCaps = SMS_HOURLY_CAPS): Promise<PlannedSms[]> {
  const hour = hourKey(now);
  const allowed: PlannedSms[] = [];
  const counts = new Map<string, number>();
  for (const sms of planned) {
    const path = `sms_rate/${sms.bucket}_${hour}`;
    if (!counts.has(path)) counts.set(path, Number((await tx.get(path))?.count) || 0);
    const n = counts.get(path)!;
    if (n >= capFor(sms.bucket, caps)) continue;
    counts.set(path, n + 1);
    allowed.push(sms);
  }
  for (const [path, count] of counts) tx.set(path, { count, hour, updatedAt: now });
  return allowed;
}

export interface SmsLogEntry {
  role: Role;
  key: string;
  ok: boolean;
  error: string | null;
  segments: number;
  at: Date;
  /** SendAfrica's message id and the credits it charged, when it accepted the message. */
  messageId?: string;
  credits?: number;
  /** Message text, logged only when no SMS API key is configured (dev), so dev can see what would have gone out. */
  text?: string;
}

/**
 * `sms_messages/{id}`: one record per SMS attempt, across all orders, for the
 * admin SMS page and delivery reports (routes/smsWebhook.ts updates it by
 * SendAfrica's message id). No full phone number: only the last 3 digits.
 */
export type SmsStatus = "accepted" | "send_failed" | "delivered" | "failed";

/** Firestore-safe doc id for a provider message id (the webhook maps ids the same way). */
export function smsDocId(messageId: string): string {
  return messageId.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 150);
}

export function smsRecord(orderId: string | null, key: string, s: PlannedSms, r: SmsResult, now: Date): [string, Doc] {
  const id = r.messageId ? smsDocId(r.messageId) : `x_${now.getTime()}_${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}`;
  const digits = s.to.replace(/\D/g, "");
  return [
    `sms_messages/${id}`,
    {
      orderId,
      key,
      role: s.role,
      vendorId: s.bucket.startsWith("v_") ? s.bucket.slice(2) : null,
      toTail: digits.slice(-3),
      segments: smsSegments(s.message),
      credits: typeof r.credits === "number" ? r.credits : null,
      messageId: r.messageId ?? null,
      status: (r.ok ? "accepted" : "send_failed") as SmsStatus,
      error: r.ok ? null : r.error || "unknown",
      sentAt: now,
    },
  ];
}

/**
 * Appends to `order_notifications/{orderId}.sms` (read-modify-write, so
 * concurrent appends don't overwrite each other) and writes the matching
 * `sms_messages` records in the same transaction.
 */
export async function appendSmsLog(db: SmsDb, orderId: string, entries: SmsLogEntry[], records: [string, Doc][] = []): Promise<void> {
  if (entries.length === 0 && records.length === 0) return;
  await db.runTransaction(async (tx) => {
    const path = `order_notifications/${orderId}`;
    const doc = await tx.get(path);
    const sms = [...((doc?.sms as unknown[]) || []), ...entries];
    tx.set(path, {
      sms,
      smsSent: sms.filter((e) => (e as Doc).ok === true).length,
      smsSegments: sms.reduce((n: number, e) => n + (Number((e as Doc).segments) || 0), 0),
      smsCredits: sms.reduce((n: number, e) => n + (Number((e as Doc).credits) || 0), 0),
    });
    for (const [p, d] of records) tx.set(p, d);
  });
}

/**
 * One send, honouring the console's switches: "paused" sends nothing, "dry run"
 * logs what would have gone out. Both come back as a not-ok result with that
 * error, so the order's SMS log shows exactly why someone wasn't texted.
 */
export async function deliver(env: Env, cfg: SmsConfig, to: string, message: string): Promise<SmsResult> {
  if (cfg.paused) return { ok: false, error: "paused" };
  if (cfg.dryRun) return { ok: false, error: "dry-run" };
  return sendSms(env, to, message);
}

/**
 * Sends `list` and logs every message. `capped` are messages the hourly cap
 * held back; they are logged as not sent (error "rate-capped") so the order's
 * record shows that someone wasn't told, and why.
 */
export async function sendAndLog(
  env: Env,
  db: SmsDb,
  orderId: string,
  key: string,
  list: PlannedSms[],
  now: Date,
  capped: PlannedSms[] = []
): Promise<number> {
  const cfg = await loadSmsConfig(db);
  const dryRun = !smsConfigured(env) || cfg.dryRun || cfg.paused;
  const results = [
    ...(await Promise.all(list.map(async (s) => ({ s, r: await deliver(env, cfg, s.to, s.message) })))),
    ...capped.map((s) => ({ s, r: { ok: false, error: "rate-capped" } as SmsResult })),
  ];
  await appendSmsLog(
    db,
    orderId,
    results.map(({ s, r }) => ({
      role: s.role,
      key,
      ok: r.ok,
      error: r.error || null,
      segments: smsSegments(s.message),
      at: now,
      ...(r.messageId ? { messageId: r.messageId } : {}),
      ...(typeof r.credits === "number" ? { credits: r.credits } : {}),
      ...(dryRun ? { text: s.message } : {}),
    })),
    results.map(({ s, r }) => smsRecord(orderId, key, s, r, now))
  ).catch((e) => console.warn(`[orderSms] log write failed for ${orderId}:`, e));
  return results.filter(({ r }) => r.ok).length;
}

/** An SMS that belongs to no order (e.g. the low-balance alert): sent, then recorded in sms_messages. */
export async function sendSystemSms(env: Env, db: SmsDb, key: string, sms: PlannedSms, now = new Date()): Promise<boolean> {
  const r = await deliver(env, await loadSmsConfig(db), sms.to, sms.message);
  const [path, record] = smsRecord(null, key, sms, r, now);
  await db
    .runTransaction(async (tx) => {
      tx.set(path, record);
    })
    .catch((e) => console.warn(`[orderSms] record write failed for ${key}:`, e));
  return r.ok;
}

/**
 * Sends `planned` for this order unless `key` was already sent.
 * Returns how many went out, or "already-sent".
 */
export async function sendOrderSmsOnce(
  env: Env,
  db: SmsDb,
  orderId: string,
  key: string,
  planned: PlannedSms[],
  now = new Date()
): Promise<number | "already-sent"> {
  if (planned.length === 0) return 0;
  const { caps } = await loadSmsConfig(db);
  const allowed = await db.runTransaction(async (tx) => {
    const path = `order_notifications/${orderId}`;
    const doc = await tx.get(path);
    const sent = (doc?.sent as Doc | undefined) || {};
    if (sent[key]) return null;
    const ok = await reserveRateSlots(tx, planned, now, caps);
    tx.set(path, { orderId, sent: { ...sent, [key]: now } });
    return ok;
  });
  if (allowed === null) return "already-sent";
  return sendAndLog(env, db, orderId, key, allowed, now, planned.filter((p) => !allowed.includes(p)));
}
