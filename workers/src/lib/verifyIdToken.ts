/**
 * Firebase ID token verification without the Admin SDK. Uses `jose` (Web
 * Crypto based, Workers-compatible) to check the RS256 signature against
 * Google's published JWKS, then verifies the Firebase-specific issuer/
 * audience so a token from an unrelated Firebase project can't pass.
 */
import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";

const JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")
);

export interface VerifiedUser {
  uid: string;
  admin: boolean;
  email?: string;
}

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

  return {
    uid: payload.sub,
    admin: payload.admin === true,
    email: typeof payload.email === "string" ? payload.email : undefined,
  };
}
