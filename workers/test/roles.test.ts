import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env, Variables } from "../src/lib/env";

type Doc = Record<string, unknown>;
const store = new Map<string, Doc>();
const fakeDb = {
  getDoc: async (p: string) => (store.has(p) ? structuredClone(store.get(p)!) : null),
  patchDoc: async (p: string, d: Doc) => void store.set(p, { ...(store.get(p) || {}), ...d }),
  createDoc: async (c: string, d: Doc, id?: string) => (store.set(`${c}/${id || `auto${store.size}`}`, d), "x"),
};
vi.mock("../src/lib/db", () => ({ dbFor: () => fakeDb }));

import { atLeast, minRoleFor, roleFromClaims, ROUTE_MIN_ROLE } from "../src/lib/roles";
import { enforceRole, requireAdmin, requireAuth, requireOwner } from "../src/lib/adminGuard";
import { verifyFirebaseIdToken } from "../src/lib/verifyIdToken";
import { registerSecurityRoutes } from "../src/routes/adminSecurity";
import { toAuthUser } from "../src/lib/authAdmin";
import { HttpError } from "../src/lib/errors";

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const nowS = () => Math.floor(Date.now() / 1000);
const token = (over: Record<string, unknown> = {}) =>
  `${b64({ alg: "none", typ: "JWT" })}.${b64({ iss: "https://securetoken.google.com/demo", aud: "demo", sub: "a1", exp: nowS() + 600, auth_time: nowS(), admin: true, ...over })}.`;
const withSecondFactor = { firebase: { sign_in_provider: "password", sign_in_second_factor: "totp" } };
const env = { FIREBASE_PROJECT_ID: "demo", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" } as unknown as Env;

describe("roles", () => {
  it("an admin with no role is an owner; unknown values fail safe to viewer", () => {
    expect(roleFromClaims({ admin: true })).toBe("owner");
    expect(roleFromClaims({ admin: true, adminRole: "support" })).toBe("support");
    expect(roleFromClaims({ admin: true, adminRole: "viewer" })).toBe("viewer");
    expect(roleFromClaims({ admin: true, adminRole: "god" })).toBe("viewer");
    expect(roleFromClaims({ admin: true, adminRole: "" })).toBe("viewer");
  });

  it("ranks viewer < support < owner", () => {
    expect(atLeast("owner", "support")).toBe(true);
    expect(atLeast("support", "support")).toBe(true);
    expect(atLeast("viewer", "support")).toBe(false);
    expect(atLeast("support", "owner")).toBe(false);
  });

  it("anything not listed needs an owner (so a new route is locked down until someone decides)", () => {
    expect(minRoleFor("/admin/settings")).toBe("owner");
    expect(minRoleFor("/admin/accounts/create")).toBe("owner");
    expect(minRoleFor("/admin/users/impersonate")).toBe("owner");
    expect(minRoleFor("/admin/sms/save")).toBe("owner");
    expect(minRoleFor("/admin/brand-new-route")).toBe("owner");
    expect(minRoleFor("/admin/riders/review")).toBe("support");
    expect(minRoleFor("/admin/activity/overview")).toBe("viewer");
    // nothing that changes data or reaches a real person is open to viewers
    for (const [path, role] of Object.entries(ROUTE_MIN_ROLE)) if (role === "viewer") expect(path).toMatch(/lookup|metrics|web|smsBalance|status|config|preview|activity|lastSeen|overview|documents|requireMfa/);
  });
});

describe("tokens", () => {
  it("carry the role, defaulting to owner", async () => {
    expect(await verifyFirebaseIdToken(token(), "demo", "127.0.0.1:9099")).toMatchObject({ admin: true, role: "owner" });
    expect(await verifyFirebaseIdToken(token({ adminRole: "support" }), "demo", "127.0.0.1:9099")).toMatchObject({ role: "support" });
    expect((await verifyFirebaseIdToken(token({ admin: undefined }), "demo", "127.0.0.1:9099")).role).toBeUndefined();
  });

  it("two-step verification: a session without the second factor has no admin power once it's switched on", async () => {
    const skipped = await verifyFirebaseIdToken(token({ mfa: true }), "demo", "127.0.0.1:9099");
    expect(skipped).toMatchObject({ admin: false, mfaMissing: true });
    expect(skipped.role).toBeUndefined();
    const used = await verifyFirebaseIdToken(token({ mfa: true, ...withSecondFactor }), "demo", "127.0.0.1:9099");
    expect(used).toMatchObject({ admin: true, secondFactor: true });
    expect(used.mfaMissing).toBeUndefined();
    // an admin who hasn't switched it on is unaffected, with or without a second factor
    expect((await verifyFirebaseIdToken(token(), "demo", "127.0.0.1:9099")).admin).toBe(true);
  });
});

describe("the guards", () => {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.code, message: err.message }, err.status as 400) : c.json({ error: "internal", message: String(err) }, 500)));
  app.use("/admin/*", requireAuth, requireAdmin, enforceRole);
  for (const path of ["/admin/activity/overview", "/admin/riders/review", "/admin/settings", "/admin/anything-new"]) app.post(path, (c) => c.json({ ok: true }));
  app.post("/adminCreditWallet", requireAuth, requireOwner, (c) => c.json({ ok: true }));
  const post = async (path: string, t: string) => {
    const r = await app.request(path, { method: "POST", headers: { Authorization: `Bearer ${t}` } }, env);
    return { status: r.status, json: (await r.json()) as Doc };
  };

  it("viewers read, support handles problems, owners change settings", async () => {
    const viewer = token({ adminRole: "viewer" });
    const support = token({ adminRole: "support" });
    const owner = token();
    expect((await post("/admin/activity/overview", viewer)).status).toBe(200);
    expect((await post("/admin/riders/review", viewer)).status).toBe(403);
    expect((await post("/admin/riders/review", support)).status).toBe(200);
    expect((await post("/admin/settings", support)).status).toBe(403);
    expect((await post("/admin/settings", owner)).status).toBe(200);
    expect((await post("/admin/anything-new", support)).status).toBe(403);
    const denied = await post("/admin/settings", support);
    expect(String(denied.json.message)).toBe("Your access level (support) can't do this. Only an owner can.");
  });

  it("wallet credit and other admin routes outside /admin are owner-only too", async () => {
    expect((await post("/adminCreditWallet", token({ adminRole: "support" }))).status).toBe(403);
    expect((await post("/adminCreditWallet", token({ adminRole: "viewer" }))).status).toBe(403);
    expect((await post("/adminCreditWallet", token())).status).toBe(200);
  });

  it("a non-admin is refused, and an admin who skipped their second factor is told why", async () => {
    expect((await post("/admin/activity/overview", token({ admin: undefined }))).status).toBe(403);
    const r = await post("/admin/activity/overview", token({ mfa: true }));
    expect(r.status).toBe(401);
    expect(String(r.json.message)).toMatch(/Two-step verification/);
    expect((await post("/admin/activity/overview", token({ mfa: true, ...withSecondFactor }))).status).toBe(200);
  });
});

describe("POST /admin/security/requireMfa", () => {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.code, message: err.message }, err.status as 400) : c.json({ error: "internal", message: String(err) }, 500)));
  app.use("/admin/*", requireAuth, requireAdmin, enforceRole);
  registerSecurityRoutes(app);
  let claims: Record<string, unknown>;
  let updates: Doc[];
  beforeEach(() => {
    store.clear();
    claims = { admin: true, adminRole: "support" };
    updates = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Doc;
      if (String(url).endsWith(":lookup")) return new Response(JSON.stringify({ users: [{ localId: "a1", customAttributes: JSON.stringify(claims) }] }));
      updates.push(body);
      if (typeof body.customAttributes === "string") claims = JSON.parse(body.customAttributes);
      return new Response("{}");
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  const post = async (t: string) => {
    const r = await app.request("/admin/security/requireMfa", { method: "POST", headers: { Authorization: `Bearer ${t}` } }, env);
    return { status: r.status, json: (await r.json()) as Doc };
  };

  it("turns it on from a session that used the second factor, keeping the other claims, and audits it", async () => {
    const r = await post(token({ adminRole: "support", ...withSecondFactor }));
    expect(r).toMatchObject({ status: 200, json: { success: true, alreadyOn: false } });
    expect(claims).toEqual({ admin: true, adminRole: "support", mfa: true });
    expect([...store.keys()].some((k) => k.startsWith("admin_audit/"))).toBe(true);
    expect((await post(token({ adminRole: "support", mfa: true, ...withSecondFactor }))).json.alreadyOn).toBe(true);
    expect(updates).toHaveLength(1); // the second call changed nothing
  });

  it("refuses a session without a second factor, so nobody can lock themselves out untested", async () => {
    const r = await post(token());
    expect(r.status).toBe(409);
    expect(String(r.json.message)).toMatch(/authenticator code first/);
    expect(updates).toHaveLength(0);
  });
});

describe("claims on an Auth record", () => {
  it("are parsed so they can be merged, never replaced", () => {
    expect(toAuthUser({ localId: "a", customAttributes: '{"admin":true,"adminRole":"owner"}' }).claims).toEqual({ admin: true, adminRole: "owner" });
    expect(toAuthUser({ localId: "a" }).claims).toEqual({});
  });
});
