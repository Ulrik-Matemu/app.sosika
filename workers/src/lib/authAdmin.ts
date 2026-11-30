/**
 * Firebase Auth user admin over the Identity Toolkit REST API (firebase-admin
 * can't run in Workers). Uses the same service account as Firestore; it needs
 * the "Firebase Authentication Admin" role (the firebase-adminsdk account has it).
 *
 *   lookup        accounts:lookup   profile, providers, created, last sign-in, disabled
 *   setDisabled   accounts:update   disableUser true/false (blocks new sign-ins and token refresh)
 *   revoke        accounts:update   validSince=now: every session must sign in again (within ~1 h)
 *
 * Local dev: FIREBASE_AUTH_EMULATOR_HOST ("127.0.0.1:9099") points it at the Auth emulator.
 */
import type { Env } from "./env";
import { firestoreServiceAccount } from "./env";
import { getAccessToken } from "./firestoreRest";

export interface AuthUser {
  uid: string;
  email: string | null;
  phoneNumber: string | null;
  displayName: string | null;
  providers: string[];
  disabled: boolean;
  createdAt: string | null;
  lastSignInAt: string | null;
  lastActiveAt: string | null;
  admin: boolean;
}

export const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function base(env: Env): string {
  const host = env.FIREBASE_AUTH_EMULATOR_HOST;
  const root = host ? `http://${host}/identitytoolkit.googleapis.com` : "https://identitytoolkit.googleapis.com";
  return `${root}/v1/projects/${env.FIREBASE_PROJECT_ID}`;
}

async function token(env: Env): Promise<string> {
  if (env.FIREBASE_AUTH_EMULATOR_HOST) return "owner";
  return getAccessToken(firestoreServiceAccount(env), "https://www.googleapis.com/auth/cloud-platform");
}

async function call(env: Env, method: string, body: unknown): Promise<Record<string, unknown>> {
  const resp = await fetch(`${base(env)}/accounts:${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await token(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`Identity Toolkit ${method} failed (${resp.status}): ${text.slice(0, 300)}`);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

const iso = (ms: unknown) => (ms && Number(ms) > 0 ? new Date(Number(ms)).toISOString() : null);

/** Maps an Identity Toolkit user record. Pure; exported for tests. */
export function toAuthUser(u: Record<string, unknown>): AuthUser {
  let claims: Record<string, unknown> = {};
  try {
    claims = u.customAttributes ? (JSON.parse(String(u.customAttributes)) as Record<string, unknown>) : {};
  } catch {
    /* malformed claims: treat as none */
  }
  return {
    uid: String(u.localId),
    email: (u.email as string) || null,
    phoneNumber: (u.phoneNumber as string) || null,
    displayName: (u.displayName as string) || null,
    providers: ((u.providerUserInfo as { providerId?: string }[]) || []).map((p) => String(p.providerId)).filter(Boolean),
    disabled: u.disabled === true,
    createdAt: iso(u.createdAt),
    lastSignInAt: iso(u.lastLoginAt),
    lastActiveAt: u.lastRefreshAt ? String(u.lastRefreshAt) : null,
    admin: claims.admin === true,
  };
}

export async function lookupUser(env: Env, uid: string): Promise<AuthUser | null> {
  const r = await call(env, "lookup", { localId: [uid] });
  const users = (r.users as Record<string, unknown>[]) || [];
  return users.length ? toAuthUser(users[0]) : null;
}

export async function setUserDisabled(env: Env, uid: string, disabled: boolean): Promise<void> {
  await call(env, "update", { localId: uid, disableUser: disabled });
}

export async function revokeUserSessions(env: Env, uid: string, now = new Date()): Promise<void> {
  await call(env, "update", { localId: uid, validSince: String(Math.floor(now.getTime() / 1000)) });
}
