/**
 * `user_presence/{uid}`: when a signed-in vendor, rider or customer last made an
 * authenticated Worker request. Admin-readable, Worker-written only
 * (firestore.rules). It's one signal among several for "last active" (the
 * others are Firebase Auth's last token refresh and the user's own orders), and
 * the only one that says which route they used.
 *
 * Written at most once per PRESENCE_GAP_MS per user per Worker instance, so it
 * costs one small write per active user every ten minutes, not one per request.
 * An admin logged in as a user (the `imp` claim) never counts: that's the admin
 * acting, not the user being active.
 */
import type { FirestoreClient } from "./firestoreRest";

export const PRESENCE_GAP_MS = 10 * 60_000;

const lastWrite = new Map<string, number>();

export function shouldTouchPresence(uid: string, now: number, cache = lastWrite): boolean {
  const last = cache.get(uid);
  if (last !== undefined && now - last < PRESENCE_GAP_MS) return false;
  if (cache.size > 5000) cache.clear(); // isolates are short-lived; this just bounds memory
  cache.set(uid, now);
  return true;
}

export async function touchPresence(db: Pick<FirestoreClient, "patchDoc">, user: { uid: string; admin: boolean; imp?: string }, path: string, now = Date.now()): Promise<void> {
  if (user.admin || user.imp) return;
  if (!shouldTouchPresence(user.uid, now)) return;
  await db.patchDoc(`user_presence/${user.uid}`, { uid: user.uid, lastSeenAt: new Date(now), lastPath: path.slice(0, 80) });
}
