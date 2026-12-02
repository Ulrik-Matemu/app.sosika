/**
 * Admin account management: create accounts for customers, vendors and riders,
 * edit their details, and reset a vendor password or rider PIN. Attached to
 * adminRoutes, so every route sits behind requireAuth + requireAdmin.
 *
 *   POST /admin/accounts/create {type: "customer"|"vendor"|"rider", ...}
 *   POST /admin/accounts/update {type, uid, patch}
 *   POST /admin/accounts/resetCredential {type, uid, secret}
 *   POST /admin/users/impersonate {uid, reason?}   "log in as": a 2-minute custom token for the browser (audited)
 *
 * Auth and Firestore are kept in step (the old console edited only Firestore,
 * which could break a vendor's login). An admin account can never be created or
 * changed here (admins are made with scripts/set-admin-claim.mjs), and the
 * console never touches its own account. Secrets (passwords, PINs) are never
 * written to the audit log.
 *
 * Rider sign-in is phone + 6-digit PIN through a synthetic email, and the rider
 * doc shape follows the rider app on feature/rider-dispatch.
 */
import type { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { audit } from "../lib/audit";
import { failedPrecondition, invalidArgument, notFound, permissionDenied } from "../lib/errors";
import { createUser, lookupUser, manageableUser, revokeUserSessions, updateUser, UID_RE, type UserPatch } from "../lib/authAdmin";
import { normalizePhone } from "../lib/phone";
import { CUSTOM_TOKEN_TTL_SECONDS, mintImpersonationToken } from "../lib/customToken";
import { IMP_MAX_SECONDS } from "../lib/verifyIdToken";
import { reserveRateSlots, SMS_HOURLY_CAPS } from "../lib/orderSms";

type Doc = Record<string, unknown>;
type App = Hono<{ Bindings: Env; Variables: Variables }>;

export type AccountType = "customer" | "vendor" | "rider";

const body = async (c: { req: { json<T>(): Promise<T> } }) => (await c.req.json<Doc>().catch(() => ({}))) as Doc;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Single line, no control characters, capped. */
function name(v: unknown, label: string, min = 2, max = 80): string {
  const s = String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (s.length < min || s.length > max) throw invalidArgument(`${label}: ${min} to ${max} characters, please.`);
  return s;
}

function email(v: unknown): string {
  const s = String(v ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(s) || s.length > 120) throw invalidArgument("That email address doesn't look right.");
  return s;
}

/** A Tanzanian mobile as 255XXXXXXXXX. */
export function tzPhone(v: unknown): string {
  const d = normalizePhone(String(v ?? "")).replace("+", "");
  if (!/^255\d{9}$/.test(d)) throw invalidArgument("Enter a Tanzanian mobile number, e.g. 0712345678.");
  return d;
}

const password = (v: unknown): string => {
  const s = String(v ?? "");
  if (s.length < 8 || s.length > 64) throw invalidArgument("The password must be 8 to 64 characters.");
  return s;
};

const pin = (v: unknown): string => {
  const s = String(v ?? "");
  if (!/^\d{6}$/.test(s)) throw invalidArgument("The PIN must be exactly 6 digits.");
  return s;
};

/** The synthetic sign-in email a rider's phone + PIN maps to (mirrors the rider app's riderEmail). */
export const riderEmailFor = (phoneDigits: string) => `r${phoneDigits}@riders.sosika.app`;

const typeOf = (v: unknown): AccountType => {
  if (v === "customer" || v === "vendor" || v === "rider") return v;
  throw invalidArgument("type must be customer, vendor or rider.");
};

const uidOf = (v: unknown) => {
  if (typeof v !== "string" || !UID_RE.test(v)) throw invalidArgument("A valid uid is required.");
  return v;
};

export type CreateInput =
  | { type: "customer"; displayName: string; phone: string; email?: string }
  | { type: "vendor"; vendorId: string; email: string; password: string; ownerName?: string; phone?: string }
  | { type: "rider"; fullName: string; phone: string; pin: string };

/** Validates a create request. Pure; exported for tests. */
export function parseCreateAccount(input: Doc): CreateInput {
  const type = typeOf(input.type);
  if (type === "customer") {
    return { type, displayName: name(input.displayName, "Name"), phone: tzPhone(input.phone), ...(input.email ? { email: email(input.email) } : {}) };
  }
  if (type === "vendor") {
    return {
      type,
      vendorId: uidOf(input.vendorId),
      email: email(input.email),
      password: password(input.password),
      ...(input.ownerName ? { ownerName: name(input.ownerName, "Owner name") } : {}),
      ...(input.phone ? { phone: tzPhone(input.phone) } : {}),
    };
  }
  return { type, fullName: name(input.fullName, "Full name", 3), phone: tzPhone(input.phone), pin: pin(input.pin) };
}

export interface AccountUpdate {
  /** Fields to set on the Auth account. */
  auth: UserPatch;
  /** Dotted Firestore paths to set on the account's document. */
  doc: Doc;
  /** Human-readable summary for the audit log: field -> new value. */
  changes: Doc;
}

/** Validates an update patch against the per-type whitelist. Pure; exported for tests. */
export function parseAccountUpdate(type: AccountType, patch: Doc): AccountUpdate {
  const out: AccountUpdate = { auth: {}, doc: {}, changes: {} };
  const allowed = type === "customer" ? ["displayName", "email", "phone"] : type === "vendor" ? ["ownerName", "email", "phone"] : ["fullName", "phone"];
  for (const k of Object.keys(patch)) if (!allowed.includes(k)) throw invalidArgument(`"${k}" can't be changed here.`);

  if (type === "customer") {
    if ("displayName" in patch) {
      out.changes.displayName = out.auth.displayName = out.doc.displayName = name(patch.displayName, "Name");
    }
    if ("email" in patch) out.changes.email = out.auth.email = out.doc.email = email(patch.email);
    if ("phone" in patch) {
      const d = tzPhone(patch.phone);
      out.changes.phone = out.doc.phone = out.auth.phoneNumber = `+${d}`;
    }
  } else if (type === "vendor") {
    if ("ownerName" in patch) {
      const n = name(patch.ownerName, "Owner name");
      out.changes.ownerName = out.auth.displayName = n;
      out.doc["auth_info.owner_name"] = n;
    }
    if ("email" in patch) {
      const e = email(patch.email);
      out.changes.email = out.auth.email = e;
      out.doc["auth_info.email"] = e;
    }
    if ("phone" in patch) {
      const d = tzPhone(patch.phone);
      out.changes.phone = d;
      out.doc["auth_info.phone_number"] = d;
    }
  } else {
    if ("fullName" in patch) out.changes.fullName = out.auth.displayName = out.doc.fullName = name(patch.fullName, "Full name", 3);
    if ("phone" in patch) {
      const d = tzPhone(patch.phone);
      out.changes.phone = out.doc.phoneNumber = `+${d}`;
      out.auth.email = out.doc.pinEmail = riderEmailFor(d);
    }
  }
  if (Object.keys(out.changes).length === 0) throw invalidArgument("Nothing to change.");
  return out;
}

/** Account-collection path for a type. */
const docPath = (type: AccountType, uid: string) => `${type === "customer" ? "users" : type === "vendor" ? "vendors" : "riders"}/${uid}`;

/** The account's current values for the fields an update may touch, for before/after in the audit log. Pure. */
export function currentValues(type: AccountType, d: Doc): Doc {
  const auth = (d.auth_info || {}) as Doc;
  if (type === "customer") return { displayName: d.displayName ?? null, email: d.email ?? null, phone: d.phone ?? null };
  if (type === "vendor") return { ownerName: auth.owner_name ?? d.owner_name ?? null, email: auth.email ?? null, phone: auth.phone_number ?? null };
  return { fullName: d.fullName ?? null, phone: d.phoneNumber ?? null };
}

export function registerAccountRoutes(app: App): void {
  app.post("/admin/accounts/create", async (c) => {
    const input = parseCreateAccount(await body(c));
    const db = dbFor(c.env);
    const now = new Date();
    let uid: string;

    if (input.type === "customer") {
      uid = await createUser(c.env, { phoneNumber: `+${input.phone}`, displayName: input.displayName, ...(input.email ? { email: input.email } : {}) });
      await db.patchDoc(`users/${uid}`, {
        uid,
        displayName: input.displayName,
        email: input.email ?? null,
        phone: `+${input.phone}`,
        photoURL: null,
        createdAt: now,
        updatedAt: now,
        createdBy: "admin",
      });
    } else if (input.type === "vendor") {
      const vendor = await db.getDoc(`vendors/${input.vendorId}`);
      if (!vendor) throw notFound("No vendor with that id. Add the vendor first (Vendors → Add vendor), then create its login.");
      if (await lookupUser(c.env, input.vendorId)) throw failedPrecondition("That vendor already has a login.");
      const auth = (vendor.auth_info || {}) as Doc;
      uid = await createUser(c.env, {
        uid: input.vendorId,
        email: input.email,
        password: input.password,
        emailVerified: true, // the vendor dashboard requires a verified email
        displayName: input.ownerName || String(vendor.owner_name || vendor.name || "").slice(0, 80) || undefined,
      });
      await db.patchDoc(`vendors/${input.vendorId}`, {
        "auth_info.email": input.email,
        ...(input.ownerName ? { "auth_info.owner_name": input.ownerName } : {}),
        ...(input.phone ? { "auth_info.phone_number": input.phone } : {}),
        // The dashboard shows "live" from auth_info.is_approved; keep it in line with the root flag.
        ...(auth.is_approved === undefined ? { "auth_info.is_approved": vendor.is_approved === true } : {}),
        updated_at: now,
      });
    } else {
      const email = riderEmailFor(input.phone);
      uid = await createUser(c.env, { email, password: input.pin, displayName: input.fullName });
      await db.patchDoc(`riders/${uid}`, {
        uid,
        phoneNumber: `+${input.phone}`,
        pinEmail: email,
        fullName: input.fullName,
        role: "rider",
        verificationStatus: "draft",
        onboardingStep: "personal_info",
        profileCompletionPercent: 25,
        isSuspended: false,
        availabilityState: "offline",
        createdAt: now,
        updatedAt: now,
        createdBy: "admin",
      });
    }

    await audit(db, c.get("user"), "create_account", docPath(input.type, uid), { type: input.type, ...(input.type === "rider" ? { fullName: input.fullName } : {}) }, now);
    return c.json({ success: true, uid });
  });

  app.post("/admin/accounts/update", async (c) => {
    const b = await body(c);
    const type = typeOf(b.type);
    const uid = uidOf(b.uid);
    const change = parseAccountUpdate(type, (b.patch && typeof b.patch === "object" ? b.patch : {}) as Doc);
    const db = dbFor(c.env);
    const path = docPath(type, uid);
    const existing = await db.getDoc(path);
    if (!existing) throw notFound("No account document with that id.");
    const before = currentValues(type, existing);

    // An admin-created vendor may have no sign-in account yet; then only the document changes.
    const authUser = await lookupUser(c.env, uid);
    if (authUser) await manageableUser(c.env, c.get("user")?.uid, uid);
    else if (type !== "vendor") throw notFound("That account has no sign-in; nothing to update.");
    else if (uid === c.get("user")?.uid) throw permissionDenied("You can't do this to your own account.");

    if (authUser && Object.keys(change.auth).length > 0) await updateUser(c.env, uid, change.auth);
    await db.patchDoc(path, { ...change.doc, updatedAt: new Date() });

    await audit(db, c.get("user"), "update_account", path, { type, before, after: { ...before, ...change.changes } });
    return c.json({ success: true, before, after: { ...before, ...change.changes } });
  });

  app.post("/admin/accounts/resetCredential", async (c) => {
    const b = await body(c);
    const type = typeOf(b.type);
    const uid = uidOf(b.uid);
    if (type === "customer") throw invalidArgument("Customers sign in with Google or an SMS code, so they have no password to reset.");
    const secret = type === "rider" ? pin(b.secret) : password(b.secret);
    await manageableUser(c.env, c.get("user")?.uid, uid);
    await updateUser(c.env, uid, { password: secret });
    await revokeUserSessions(c.env, uid); // old sessions end; they sign in with the new secret
    await audit(dbFor(c.env), c.get("user"), "reset_credential", docPath(type, uid), { type, kind: type === "rider" ? "pin" : "password" });
    return c.json({ success: true });
  });

  app.post("/admin/users/impersonate", async (c) => {
    const b = await body(c);
    const uid = uidOf(b.uid);
    const reason = String(b.reason ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200);
    const admin = c.get("user");
    const target = await manageableUser(c.env, admin?.uid, uid); // not yourself, not an admin, and it exists
    if (target.disabled) throw failedPrecondition("That account is blocked. Unblock it first if you need to log in as them.");

    const db = dbFor(c.env);
    const now = new Date();
    // A brake on how often one admin can start these (the same hourly counters the SMS caps use).
    const allowed = await db.runTransaction((tx) => reserveRateSlots(tx, [{ role: "admin", to: "x", bucket: `imp_${admin?.uid}`, message: "" }], now, { ...SMS_HOURLY_CAPS, customer: 20 }));
    if (allowed.length === 0) throw failedPrecondition("That's a lot of log-ins in an hour. Try again later.");

    const token = await mintImpersonationToken(c.env, uid, admin!.uid, now.getTime(), admin?.email);
    await audit(db, admin, "impersonate_start", `users/${uid}`, { reason, target: { email: target.email, phone: target.phoneNumber, name: target.displayName } }, now);
    return c.json({
      token,
      tokenExpiresIn: CUSTOM_TOKEN_TTL_SECONDS,
      sessionSeconds: IMP_MAX_SECONDS,
      target: { uid, name: target.displayName || target.email || target.phoneNumber || uid, email: target.email, phone: target.phoneNumber },
    });
  });
}
