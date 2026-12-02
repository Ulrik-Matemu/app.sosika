/**
 * Admin account security. Attached to adminRoutes (admin-only).
 *
 *   POST /admin/security/requireMfa
 *     Makes two-step verification mandatory for the signed-in admin's OWN account
 *     by setting the `mfa` custom claim. From then on a session that didn't use a
 *     second factor has no admin power, on the Worker and in Firestore (see
 *     lib/verifyIdToken.ts and firestore.rules). It only works from a session that
 *     did use a second factor, so you can't lock yourself out without having
 *     proved you can sign in with it. There is deliberately no route to switch it
 *     off: that is a script (scripts/set-admin-claim.mjs --mfa=off), so a stolen
 *     session can't do it.
 */
import type { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { audit } from "../lib/audit";
import { failedPrecondition, notFound } from "../lib/errors";
import { lookupUser, updateUser } from "../lib/authAdmin";

type App = Hono<{ Bindings: Env; Variables: Variables }>;

export function registerSecurityRoutes(app: App): void {
  app.post("/admin/security/requireMfa", async (c) => {
    const user = c.get("user")!;
    if (!user.secondFactor) throw failedPrecondition("Sign in with your authenticator code first, then turn this on.");
    const me = await lookupUser(c.env, user.uid);
    if (!me) throw notFound("Your sign-in account wasn't found.");
    if (me.claims.mfa === true) return c.json({ success: true, alreadyOn: true });
    await updateUser(c.env, user.uid, { customAttributes: JSON.stringify({ ...me.claims, mfa: true }) });
    await audit(dbFor(c.env), user, "require_mfa", `users/${user.uid}`, {});
    return c.json({ success: true, alreadyOn: false });
  });
}
