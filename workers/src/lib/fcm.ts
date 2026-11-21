/**
 * Shared FCM v1 HTTP API sender, used by the admin broadcast console
 * (routes/sendNotification.ts) and by every server-side event that pushes to
 * a specific customer by phone (order status, wallet credits, free
 * delivery). Auth is the same service-account OAuth flow used for
 * Firestore, just a different scope.
 */
import type { Env } from "./env";
import { firestoreServiceAccount } from "./env";
import { FirestoreClient, getAccessToken } from "./firestoreRest";
import { normalizePhone } from "./phone";

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const CONCURRENCY = 20;

export interface PushNotification {
  title: string;
  body: string;
  icon?: string;
  url?: string;
}

async function sendOne(projectId: string, accessToken: string, message: Record<string, unknown>): Promise<boolean> {
  const resp = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  if (!resp.ok) {
    console.warn(`[fcm] send failed (${resp.status}): ${await resp.text()}`);
    return false;
  }
  return true;
}

export async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<boolean>
): Promise<{ success: number; failure: number }> {
  let successCount = 0;
  let failureCount = 0;
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const i = index++;
      const ok = await fn(items[i]).catch(() => false);
      if (ok) successCount++;
      else failureCount++;
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return { success: successCount, failure: failureCount };
}

function toMessagePayload(notification: PushNotification): { notification: Record<string, string>; data: Record<string, string> } {
  const msgNotification: Record<string, string> = { title: notification.title, body: notification.body };
  if (notification.icon) msgNotification.image = notification.icon;
  const data: Record<string, string> = {};
  if (notification.url) data.url = notification.url;
  if (notification.icon) data.icon = notification.icon;
  return { notification: msgNotification, data };
}

export async function sendToTokens(env: Env, tokens: string[], notification: PushNotification): Promise<{ success: number; failure: number }> {
  if (tokens.length === 0) return { success: 0, failure: 0 };
  const accessToken = await getAccessToken(firestoreServiceAccount(env), FCM_SCOPE);
  const { notification: msgNotification, data } = toMessagePayload(notification);
  return mapWithConcurrency(tokens, CONCURRENCY, (token) =>
    sendOne(env.FIREBASE_PROJECT_ID, accessToken, { token, notification: msgNotification, data })
  );
}

export async function sendToTopic(env: Env, topic: string, notification: PushNotification): Promise<boolean> {
  const accessToken = await getAccessToken(firestoreServiceAccount(env), FCM_SCOPE);
  const { notification: msgNotification, data } = toMessagePayload(notification);
  return sendOne(env.FIREBASE_PROJECT_ID, accessToken, { topic, notification: msgNotification, data });
}

/**
 * Pushes to devices whose phone ownership was proven: fcm_tokens docs carry
 * `verifiedPhone` (E.164) only when written by a session whose phone-auth
 * token matches it (enforced in firestore.rules). The legacy, unverified
 * `phone` field is ignored — any device could claim any number with it.
 * Zero devices is never an error, so callers can fire this best-effort.
 */
export async function sendPushToPhone(env: Env, db: FirestoreClient, phone: string, notification: PushNotification): Promise<{ success: number; failure: number }> {
  const tokens = await verifiedTokensForPhone(db, phone);
  return sendToTokens(env, tokens, notification);
}

async function verifiedTokensForPhone(db: FirestoreClient, phone: string): Promise<string[]> {
  if (!phone) return [];
  const tokenDocs = await db.queryEquals<{ token?: string }>("fcm_tokens", [{ field: "verifiedPhone", value: normalizePhone(phone) }]);
  return tokenDocs.map((d) => d.data.token).filter((t): t is string => Boolean(t));
}

/**
 * Pushes to the customer of an order: the device that placed it (its token
 * is stamped on the order at creation, and orders aren't client-updatable,
 * so nobody else can attach theirs) plus any phone-verified devices.
 */
export async function sendPushToOrderCustomer(
  env: Env,
  db: FirestoreClient,
  order: { phone?: unknown; pushToken?: unknown },
  notification: PushNotification
): Promise<{ success: number; failure: number }> {
  const tokens = new Set(await verifiedTokensForPhone(db, typeof order.phone === "string" ? order.phone : ""));
  if (typeof order.pushToken === "string" && order.pushToken) tokens.add(order.pushToken);
  return sendToTokens(env, [...tokens], notification);
}
