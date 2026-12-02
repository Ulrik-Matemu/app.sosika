import type { Context, Next } from "hono";
import type { Env, Variables } from "./env";
import { verifyFirebaseIdToken } from "./verifyIdToken";
import { unauthenticated, permissionDenied } from "./errors";
import { audit } from "./audit";
import { dbFor } from "./db";
import { touchPresence } from "./presence";
import { atLeast, minRoleFor, type AdminRole } from "./roles";

/** Worker routes an admin can't use through someone else's account (they'd act on the real person's money or subscription). */
export const IMPERSONATION_BLOCKED = new Set(["/verifyVendorSubscription"]);

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

/** Requires a valid Firebase ID token on Authorization: Bearer <token>. Any signed-in user passes. */
export async function requireAuth(c: Ctx, next: Next): Promise<Response | void> {
  const authz = c.req.header("Authorization") || "";
  const token = authz.startsWith("Bearer ") ? authz.slice(7) : null;
  if (!token) throw unauthenticated();

  try {
    const user = await verifyFirebaseIdToken(token, c.env.FIREBASE_PROJECT_ID, c.env.FIREBASE_AUTH_EMULATOR_HOST);
    c.set("user", user);
  } catch (e) {
    throw unauthenticated(`Invalid or expired session: ${e instanceof Error ? e.message : String(e)}`);
  }
  const user = c.get("user");
  if (user?.imp) {
    // An admin is logged in as this user. Some things stay off limits, and everything else is on the record.
    const path = new URL(c.req.url).pathname;
    if (IMPERSONATION_BLOCKED.has(path)) throw permissionDenied("That isn't available while you're logged in as someone else.");
    await audit(dbFor(c.env), { uid: user.imp, email: user.impEmail }, "impersonated_request", path, { as: user.uid, method: c.req.method });
  } else if (user && !user.admin) {
    // Remember when this user was last active (throttled, best effort, never delays the request).
    const write = touchPresence(dbFor(c.env), user, new URL(c.req.url).pathname).catch((e) => console.warn("[presence] not recorded:", e));
    try {
      c.executionCtx.waitUntil(write);
    } catch {
      await write; // no execution context (unit tests)
    }
  }
  await next();
}

/** Must run after requireAuth. Mirrors assertIsAdmin's two-stage 401-then-403 semantics. */
export async function requireAdmin(c: Ctx, next: Next): Promise<Response | void> {
  const user = c.get("user");
  if (!user) throw unauthenticated();
  if (user.mfaMissing) throw unauthenticated("Two-step verification is required for this account. Sign in again and enter your authenticator code.");
  if (!user.admin) throw permissionDenied();
  await next();
}

const roleError = (role: AdminRole | undefined, needs: AdminRole) =>
  permissionDenied(needs === "owner" ? `Your access level (${role ?? "none"}) can't do this. Only an owner can.` : `Your access level (${role ?? "none"}) can't do this. It needs ${needs} access or higher.`);

/** Must run after requireAdmin. Checks the route's minimum role (lib/roles.ts: anything unlisted is owner-only). */
export async function enforceRole(c: Ctx, next: Next): Promise<Response | void> {
  const needs = minRoleFor(new URL(c.req.url).pathname);
  const role = c.get("user")?.role;
  if (!role || !atLeast(role, needs)) throw roleError(role, needs);
  await next();
}

/** For admin-only routes outside /admin (wallet credit, broadcasts): owners only. */
export async function requireOwner(c: Ctx, next: Next): Promise<Response | void> {
  return requireAdmin(c, async () => {
    const role = c.get("user")?.role;
    if (role !== "owner") throw roleError(role, "owner");
    await next();
  });
}
