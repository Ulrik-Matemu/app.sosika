/**
 * Firebase custom tokens for "log in as": a short-lived JWT the console hands to
 * the browser, which exchanges it with signInWithCustomToken. Firebase Auth then
 * issues real ID tokens for the target's uid, carrying our `imp` claim (the
 * admin's uid) so every Worker call, audit row and order event can say it was an
 * admin acting.
 *
 * Signed locally with the service account's private key (RS256), so no extra
 * IAM role is needed. Against the Auth emulator (loopback host only) an unsigned
 * token is accepted and used instead, so the flow can be tested offline.
 *
 * Never put `admin` in `claims`: an impersonated session must have no admin power.
 */
import type { Env } from "./env";
import { firestoreServiceAccount } from "./env";
import { base64url, importPrivateKey } from "./firestoreRest";

export const CUSTOM_TOKEN_AUDIENCE = "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit";
/** How long the browser has to redeem the token. The session that follows lasts up to IMP_MAX_SECONDS. */
export const CUSTOM_TOKEN_TTL_SECONDS = 120;

const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/;

export async function mintImpersonationToken(env: Env, uid: string, adminUid: string, now = Date.now(), adminEmail?: string): Promise<string> {
  const iat = Math.floor(now / 1000);
  const emulator = env.FIREBASE_AUTH_EMULATOR_HOST && LOOPBACK.test(env.FIREBASE_AUTH_EMULATOR_HOST);
  const sa = emulator ? null : firestoreServiceAccount(env);
  const email = sa?.client_email ?? "firebase-auth-emulator@example.com";
  const payload = { iss: email, sub: email, aud: CUSTOM_TOKEN_AUDIENCE, iat, exp: iat + CUSTOM_TOKEN_TTL_SECONDS, uid, claims: { imp: adminUid, ...(adminEmail ? { impEmail: adminEmail } : {}) } };
  const header = { alg: emulator ? "none" : "RS256", typ: "JWT" };
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  if (!sa) return `${unsigned}.`;
  const key = await importPrivateKey(sa.private_key);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64url(sig)}`;
}
