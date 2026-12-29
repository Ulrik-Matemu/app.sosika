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
export const CLEANUP_BATCH = 20;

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
