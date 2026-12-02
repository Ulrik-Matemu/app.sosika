/**
 * Firebase Auth user admin over the Identity Toolkit REST API (firebase-admin
 * can't run in Workers). Uses the same service account as Firestore; it needs
 * the "Firebase Authentication Admin" role (the firebase-adminsdk account has it).
 *
 *   lookup        accounts:lookup   profile, providers, created, last sign-in, disabled
 *   setDisabled   accounts:update   disableUser true/false (blocks new sign-ins and token refresh)
 *   revoke        accounts:update   validSince=now: every session must sign in again (within ~1 h)
 *   create        POST accounts     a new user (optionally with a chosen uid, to link an existing doc)
 *   update        accounts:update   email / phone / password / name / email-verified
 *
 * Local dev: FIREBASE_AUTH_EMULATOR_HOST ("127.0.0.1:9099") points it at the Auth emulator.
 */
import type { Env } from "./env";
import { firestoreServiceAccount } from "./env";
import { getAccessToken } from "./firestoreRest";
import { failedPrecondition, notFound, permissionDenied } from "./errors";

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
  /** The account's custom claims, as stored. */
  claims: Record<string, unknown>;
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

/** Identity Toolkit error codes an admin can act on, in plain words. */
const FRIENDLY: Record<string, string> = {
  EMAIL_EXISTS: "Another account already uses that email.",
  PHONE_NUMBER_EXISTS: "Another account already uses that phone number.",
  DUPLICATE_LOCAL_ID: "That account already has a sign-in.",
  INVALID_EMAIL: "That email address isn't valid.",
  WEAK_PASSWORD: "That password is too weak (use at least 6 characters).",
  INVALID_PHONE_NUMBER: "That phone number isn't valid.",
};

/** The code from an Identity Toolkit error body, e.g. "EMAIL_EXISTS" (they may carry a suffix after " : "). Pure. */
export function authErrorCode(text: string): string {
  try {
    const msg = String(((JSON.parse(text) as { error?: { message?: unknown } }).error || {}).message || "");
    return msg.split(" ")[0].toUpperCase();
  } catch {
    return "";
  }
}

async function post(env: Env, path: string, label: string, body: unknown): Promise<Record<string, unknown>> {
  const resp = await fetch(`${base(env)}/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await token(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await resp.text();
  if (!resp.ok) {
    const friendly = FRIENDLY[authErrorCode(text)];
    if (friendly) throw failedPrecondition(friendly);
    throw new Error(`Identity Toolkit ${label} failed (${resp.status}): ${text.slice(0, 300)}`);
  }
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

const call = (env: Env, method: string, body: unknown) => post(env, `accounts:${method}`, method, body);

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
    claims,
  };
}

export async function lookupUser(env: Env, uid: string): Promise<AuthUser | null> {
  const r = await call(env, "lookup", { localId: [uid] });
  const users = (r.users as Record<string, unknown>[]) || [];
  return users.length ? toAuthUser(users[0]) : null;
}

/** Several accounts in as few requests as possible (the API takes many ids at once). Missing ids are simply absent. */
export async function lookupUsers(env: Env, uids: string[]): Promise<Map<string, AuthUser>> {
  const out = new Map<string, AuthUser>();
  const ids = [...new Set(uids.filter((u) => UID_RE.test(u)))];
  for (let i = 0; i < ids.length; i += 100) {
    const r = await call(env, "lookup", { localId: ids.slice(i, i + 100) });
    for (const u of (r.users as Record<string, unknown>[]) || []) {
      const user = toAuthUser(u);
      out.set(user.uid, user);
    }
  }
  return out;
}

export async function setUserDisabled(env: Env, uid: string, disabled: boolean): Promise<void> {
  await call(env, "update", { localId: uid, disableUser: disabled });
}

export async function revokeUserSessions(env: Env, uid: string, now = new Date()): Promise<void> {
  await call(env, "update", { localId: uid, validSince: String(Math.floor(now.getTime() / 1000)) });
}

export interface NewUser {
  /** Pin the uid (to link an account to a document that already exists). Omit for a generated one. */
  uid?: string;
  email?: string;
  /** E.164 (+255...). */
  phoneNumber?: string;
  password?: string;
  displayName?: string;
  emailVerified?: boolean;
}

/** Creates a sign-in account. Returns its uid. Never sets claims, so it can never create an admin. */
export async function createUser(env: Env, u: NewUser): Promise<string> {
  const r = await post(env, "accounts", "create", {
    ...(u.uid ? { localId: u.uid } : {}),
    ...(u.email ? { email: u.email } : {}),
    ...(u.phoneNumber ? { phoneNumber: u.phoneNumber } : {}),
    ...(u.password ? { password: u.password } : {}),
    ...(u.displayName ? { displayName: u.displayName } : {}),
    ...(u.emailVerified !== undefined ? { emailVerified: u.emailVerified } : {}),
  });
  return String(r.localId || u.uid || "");
}

export interface UserPatch {
  email?: string;
  phoneNumber?: string;
  password?: string;
  displayName?: string;
  emailVerified?: boolean;
  /** Replaces ALL custom claims with this JSON string: merge into the existing ones first. */
  customAttributes?: string;
}

export async function updateUser(env: Env, uid: string, p: UserPatch): Promise<void> {
  await call(env, "update", { localId: uid, ...p });
}

/**
 * The console doesn't act on its own account or on another admin's. Throws
 * unless `uid` is a sign-in account that exists and isn't an admin; returns it.
 */
export async function manageableUser(env: Env, actorUid: string | undefined, uid: string): Promise<AuthUser> {
  if (uid === actorUid) throw permissionDenied("You can't do this to your own account.");
  const target = await lookupUser(env, uid);
  if (!target) throw notFound("No sign-in account with that uid.");
  if (target.admin) throw permissionDenied("That account is an admin; change admins outside the console.");
  return target;
}
