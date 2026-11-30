/**
 * `admin_audit/{auto}`: who did what from the admin console, for every admin
 * action that goes through the Worker. Admin-readable, server-written only.
 * Best-effort: a failed audit write is logged, never surfaced to the action.
 */
import type { FirestoreClient } from "./firestoreRest";

type Doc = Record<string, unknown>;

export async function audit(
  db: FirestoreClient,
  user: { uid: string; email?: string } | undefined,
  action: string,
  target: string,
  details: Doc = {},
  now = new Date()
): Promise<void> {
  await db
    .createDoc("admin_audit", { uid: user?.uid ?? null, email: user?.email ?? null, action, target: target.slice(0, 200), details, at: now })
    .catch((e) => console.warn(`[audit] ${action} ${target} not recorded:`, e));
}
