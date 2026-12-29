/**
 * Firebase ID token verification without the Admin SDK. Uses `jose` (Web
 * Crypto based, Workers-compatible) to check the RS256 signature against
 * Google's published JWKS, then verifies the Firebase-specific issuer/
 * audience so a token from an unrelated Firebase project can't pass.
 */
import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import { roleFromClaims, type AdminRole } from "./roles";

const JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")
);

export interface VerifiedUser {
  uid: string;
  admin: boolean;
  email?: string;
  /** E.164, only on sessions signed in by phone. */
  phone?: string;
  /** Set when an admin is logged in as this user: the admin's uid. Never true for `admin`. */
  imp?: string;
  /** The admin's email, for the audit log. */
  impEmail?: string;
  /** Owner / support / viewer. Only set for admins (lib/roles.ts). */
  role?: AdminRole;
  /**
   * True when this admin has two-step verification switched on but this session
   * didn't use it. Such a session is treated as a plain user: no admin power.
   */
  mfaMissing?: boolean;
  /** This session was signed in with a second factor (e.g. an authenticator app). */
  secondFactor?: boolean;
}

/** A "log in as" session ends after this long, however it's kept alive (counted from the moment of sign-in). */
export const IMP_MAX_SECONDS = 60 * 60;

/** Only a loopback address counts as "the emulator on this machine". */
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/;

/**
 * Local development only. The Firebase Auth emulator issues UNSIGNED tokens, which
 * no real verification accepts, so with `emulatorHost` set to a loopback address
 * (FIREBASE_AUTH_EMULATOR_HOST, which only exists in local .dev.vars / --var) the
 * token's claims are read without a signature check. Anywhere else, including a
 * non-loopback value of that variable, this refuses and the normal signed check runs.
 */
export function emulatorPayload(idToken: string, projectId: string, emulatorHost: string | undefined) {
  if (!emulatorHost || !LOOPBACK_HOST.test(emulatorHost)) return null;
  const payload = decodeJwt(idToken);
  if (payload.iss !== `https://securetoken.google.com/${projectId}` || payload.aud !== projectId) throw new Error("Emulator token is for another project.");
  if (typeof payload.exp === "number" && payload.exp * 1000 < Date.now()) throw new Error("Token expired.");
  return payload;
}

export async function verifyFirebaseIdToken(idToken: string, projectId: string, emulatorHost?: string): Promise<VerifiedUser> {
  const payload =
    emulatorPayload(idToken, projectId, emulatorHost) ??
    (
      await jwtVerify(idToken, JWKS, {
        issuer: `https://securetoken.google.com/${projectId}`,
        audience: projectId,
      })
    ).payload;

  if (!payload.sub) throw new Error("Token missing sub claim.");
  if (typeof payload.auth_time === "number" && payload.auth_time * 1000 > Date.now() + 5000) {
    throw new Error("Token auth_time is in the future.");
  }

  const imp = typeof payload.imp === "string" && payload.imp ? payload.imp : undefined;
  if (imp) {
    const signedInAt = typeof payload.auth_time === "number" ? payload.auth_time : typeof payload.iat === "number" ? payload.iat : 0;
    if (!signedInAt || Date.now() / 1000 - signedInAt > IMP_MAX_SECONDS) throw new Error("This log-in-as session has expired.");
  }

  const secondFactor = typeof (payload.firebase as { sign_in_second_factor?: unknown } | undefined)?.sign_in_second_factor === "string";
  // Two-step verification is switched on per admin with the `mfa` claim. From then on a session that
  // skipped the second factor (e.g. a stolen password) keeps no admin power, here or in Firestore.
  const mfaMissing = payload.admin === true && payload.mfa === true && !secondFactor;
  const admin = !imp && payload.admin === true && !mfaMissing;

  return {
    uid: payload.sub,
    // An impersonated session never carries admin powers, whatever the token says.
    admin,
    ...(admin ? { role: roleFromClaims(payload as Record<string, unknown>) } : {}),
    ...(mfaMissing ? { mfaMissing: true } : {}),
    ...(secondFactor ? { secondFactor: true } : {}),
    email: typeof payload.email === "string" ? payload.email : undefined,
    ...(typeof payload.phone_number === "string" ? { phone: payload.phone_number } : {}),
    ...(imp ? { imp, ...(typeof payload.impEmail === "string" ? { impEmail: payload.impEmail } : {}) } : {}),
  };
}
