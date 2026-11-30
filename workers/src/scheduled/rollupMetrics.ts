/**
 * Loads one EAT day's data and computes its metrics (lib/metrics.ts).
 *
 *  - Nightly, at 00:10 EAT, the minute cron finalises yesterday into
 *    `metrics_daily/{day}` and updates `customer_stats/{sha256(phone)}`.
 *  - The admin "today" view calls loadDay() live and writes nothing.
 *  - POST /admin/rebuildMetrics re-runs past days (backfill, fixes).
 *
 * Reads per run: that day's orders, sms_messages and vendor_links, plus one
 * customer_stats doc per customer who ordered that day.
 */
import type { Env } from "../lib/env";
import { dbFor } from "../lib/db";
import type { FirestoreClient, FirestoreDoc } from "../lib/firestoreRest";
import { addDays, computeDay, eatDay, eatDayRange, type DayMetrics } from "../lib/metrics";

type Doc = Record<string, unknown>;

const ORDER_FIELDS = [
  "timestamp",
  "status",
  "phone",
  "totalAmount",
  "subtotal",
  "deliveryFee",
  "serviceFee",
  "deliveryOption",
  "vendor_ids",
  "cart",
  "acceptedAt",
  "acceptedBy",
  "declinedBy",
  "declineReason",
  "lastTransitionBy",
];

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Customer identity for metrics: hash of the phone's last 9 digits (so 07…, 2557… and +2557… match). */
export async function customerKeyOf(order: Doc): Promise<string | null> {
  const digits = String(order.phone ?? "").replace(/\D/g, "");
  return digits.length >= 9 ? sha256Hex(`tz:${digits.slice(-9)}`) : null;
}

/** `customer_stats` day keys: "d20261130" (a plain identifier, safe in field paths). */
const dayKey = (day: string) => `d${day.replace(/-/g, "")}`;

/** Earliest day in a customer_stats doc, from firstDay or its day keys. */
export function firstDayOf(stats: Doc | null): string | null {
  if (!stats) return null;
  const days = Object.keys((stats.days as Doc) || {})
    .filter((k) => /^d\d{8}$/.test(k))
    .map((k) => `${k.slice(1, 5)}-${k.slice(5, 7)}-${k.slice(7, 9)}`)
    .sort();
  const fromField = typeof stats.firstDay === "string" ? stats.firstDay : null;
  return [fromField, days[0]].filter((d): d is string => Boolean(d)).sort()[0] ?? null;
}

async function ordersOn(db: FirestoreClient, day: string): Promise<FirestoreDoc[]> {
  const { start, end } = eatDayRange(day);
  // Orders store a Firestore timestamp (the rules require request.time).
  // Orders from before that rule may hold an ISO string, which sorts
  // separately in Firestore, so ask for both.
  const [asTimestamp, asString] = await Promise.all([
    db.runQuery("orders", { where: [{ field: "timestamp", op: ">=", value: start }, { field: "timestamp", op: "<", value: end }], select: ORDER_FIELDS }),
    db.runQuery("orders", {
      where: [{ field: "timestamp", op: ">=", value: start.toISOString() }, { field: "timestamp", op: "<", value: end.toISOString() }],
      select: ORDER_FIELDS,
    }),
  ]);
  const byId = new Map<string, FirestoreDoc>();
  for (const o of [...asTimestamp, ...asString]) byId.set(o.id, o);
  return [...byId.values()];
}

const inRange = (field: string, day: string) => {
  const { start, end } = eatDayRange(day);
  return [
    { field, op: ">=" as const, value: start },
    { field, op: "<" as const, value: end },
  ];
};

export interface LoadedDay {
  metrics: DayMetrics;
  /** customer key -> orders that day, and their stats doc as it was before. */
  customers: Map<string, { count: number; stats: Doc | null }>;
}

export async function loadDay(db: FirestoreClient, day: string, opts: { final: boolean; now?: Date }): Promise<LoadedDay> {
  const [orders, sms, links] = await Promise.all([
    ordersOn(db, day),
    db.runQuery("sms_messages", { where: inRange("sentAt", day) }),
    db.runQuery("vendor_links", { where: inRange("createdAt", day) }),
  ]);

  const keyed = await Promise.all(orders.map(async (o) => ({ id: o.id, data: o.data, customerKey: await customerKeyOf(o.data) })));
  const counts = new Map<string, number>();
  for (const o of keyed) if (o.customerKey) counts.set(o.customerKey, (counts.get(o.customerKey) || 0) + 1);

  const keys = [...counts.keys()];
  const stats: (Doc | null)[] = [];
  for (let i = 0; i < keys.length; i += 300) stats.push(...(await db.batchGet(keys.slice(i, i + 300).map((k) => `customer_stats/${k}`))));

  const customers = new Map(keys.map((k, i) => [k, { count: counts.get(k)!, stats: stats[i] }]));
  const priorFirstDay = new Map(keys.map((k, i) => [k, firstDayOf(stats[i])]));

  const metrics = computeDay({
    day,
    final: opts.final,
    now: opts.now ?? new Date(),
    orders: keyed,
    sms: sms.map((s) => s.data),
    links: links.map((l) => ({ id: l.id, data: l.data })),
    priorFirstDay,
  });
  return { metrics, customers };
}

const toDay = (k: string) => `${k.slice(1, 5)}-${k.slice(5, 7)}-${k.slice(7, 9)}`;

/** The customer_stats doc after folding in `count` orders on `day`. Pure; exported for tests. */
export function foldCustomerDay(stats: Doc | null, day: string, count: number, at: Date): Doc {
  const days = { ...((stats?.days as Record<string, number>) || {}), [dayKey(day)]: count };
  const sorted = Object.keys(days).sort();
  return {
    days,
    firstDay: toDay(sorted[0]),
    lastDay: toDay(sorted[sorted.length - 1]),
    orders: Object.values(days).reduce((a, b) => a + (Number(b) || 0), 0),
    updatedAt: at,
  };
}

/**
 * Writes metrics_daily/{day} and folds the day into customer_stats, in as
 * few commits as possible (Workers cap subrequests per invocation).
 * Idempotent: re-running a day overwrites the same fields.
 */
export async function writeDay(db: FirestoreClient, loaded: LoadedDay): Promise<void> {
  const m = loaded.metrics;
  const writes: [string, Doc][] = [[`metrics_daily/${m.day}`, m as unknown as Doc]];
  for (const [key, { count, stats }] of loaded.customers) writes.push([`customer_stats/${key}`, foldCustomerDay(stats, m.day, count, m.computedAt)]);
  for (let i = 0; i < writes.length; i += 400) {
    const chunk = writes.slice(i, i + 400);
    await db.runTransaction(async (tx) => {
      for (const [path, data] of chunk) tx.set(path, data);
    });
  }
}

/** Recomputes and rewrites one past day (POST /admin/rebuildMetrics; the console loops over a range). */
export async function rebuildDay(db: FirestoreClient, day: string, now = new Date()): Promise<DayMetrics> {
  const loaded = await loadDay(db, day, { final: true, now });
  await writeDay(db, loaded);
  return loaded.metrics;
}

/** 00:10 EAT: finalise the day that just ended. */
export async function rollupYesterday(env: Env, now = new Date()): Promise<{ day: string; orders: number }> {
  const db = dbFor(env);
  const day = addDays(eatDay(now), -1);
  const loaded = await loadDay(db, day, { final: true, now });
  await writeDay(db, loaded);
  return { day, orders: loaded.metrics.orders.placed };
}
