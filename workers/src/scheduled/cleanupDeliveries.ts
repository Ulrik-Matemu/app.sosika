/**
 * Deletes price quotes and receiver links a day after they expire, used or
 * not: both hold exact places. A delivery keeps its own copy of the price
 * inputs and places.
 *
 * A Firestore TTL policy would need billing enabled, so the cron does it, a
 * small batch at a time (the Worker has a per-run request limit).
 */
import type { Env } from "../lib/env";
import { dbFor } from "../lib/db";

export const KEEP_EXPIRED_MS = 24 * 3600_000;
/** Small, because a Worker run may only make a limited number of requests. */
export const CLEANUP_BATCH = 10;

export async function cleanupDeliveries(env: Env, now: Date): Promise<number> {
  const db = dbFor(env);
  let deleted = 0;
  for (const collection of ["delivery_quotes", "delivery_location_links"]) {
    const old = await db.runQuery(collection, {
      where: [{ field: "expiresAt", op: "<", value: new Date(now.getTime() - KEEP_EXPIRED_MS) }],
      limit: CLEANUP_BATCH,
    });
    for (const doc of old) await db.deleteDoc(doc.path);
    deleted += old.length;
  }
  return deleted;
}

/**
 * Twelve months is what the forms promise. Rider sign-ups count from their last
 * update; "tell me when you open" entries and interest requests from creation.
 * Real deliveries are never touched.
 */
export const RETENTION_BATCH = 5;

export async function deleteOldInterest(env: Env, now: Date): Promise<number> {
  const db = dbFor(env);
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  const older = (collection: string, field: string, extra: { field: string; op: "=="; value: unknown }[] = []) =>
    db.runQuery(collection, {
      where: [...extra, { field, op: "<", value: cutoff }],
      // Newest of the old first: the order the existing (status, createdAt desc) index serves.
      orderBy: [{ field, direction: "desc" }],
      limit: RETENTION_BATCH,
    });

  let deleted = 0;
  for (const [collection, field] of [["rider_interest", "updatedAt"], ["delivery_interest", "createdAt"]]) {
    for (const doc of await older(collection, field)) {
      await db.deleteDoc(doc.path);
      deleted += 1;
    }
  }
  for (const delivery of await older("deliveries", "createdAt", [{ field: "status", op: "==", value: "interest" }])) {
    // Events first: if this run stops half way, the delivery is found again next time.
    for (const event of await db.runQuery("delivery_events", { where: [{ field: "deliveryId", op: "==", value: delivery.id }], limit: 10 })) {
      await db.deleteDoc(event.path);
    }
    await db.deleteDoc(delivery.path);
    deleted += 1;
  }
  return deleted;
}
