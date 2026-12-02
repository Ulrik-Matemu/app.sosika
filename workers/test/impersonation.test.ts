import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env, Variables } from "../src/lib/env";

type Doc = Record<string, unknown>;

const store = new Map<string, Doc>();
const fakeDb = {
  getDoc: async (p: string) => (store.has(p) ? structuredClone(store.get(p)!) : null),
  patchDoc: async (p: string, d: Doc) => store.set(p, { ...(store.get(p) || {}), ...d }),
  createDoc: async (c: string, d: Doc, id?: string) => {
    store.set(`${c}/${id || `auto${store.size}`}`, d);
    return "x";
  },
  runTransaction: async <T>(fn: (tx: { get(p: string): Promise<Doc | null>; set(p: string, d: Doc): void }) => Promise<T>) => {
    const writes: [string, Doc][] = [];
    const r = await fn({ get: async (p) => (store.has(p) ? structuredClone(store.get(p)!) : null), set: (p, d) => writes.push([p, d]) });
    for (const [p, d] of writes) store.set(p, { ...(store.get(p) || {}), ...d });
    return r;
  },
};
vi.mock("../src/lib/db", () => ({ dbFor: () => fakeDb }));

import { registerAccountRoutes } from "../src/routes/adminAccounts";
import { requireAuth } from "../src/lib/adminGuard";
import { HttpError } from "../src/lib/errors";
import { CUSTOM_TOKEN_AUDIENCE, mintImpersonationToken } from "../src/lib/customToken";
import { IMP_MAX_SECONDS, verifyFirebaseIdToken } from "../src/lib/verifyIdToken";
import { transitionOrder } from "../src/lib/orderMachine";

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const unsigned = (claims: Record<string, unknown>) => `${b64({ alg: "none", typ: "JWT" })}.${b64(claims)}.`;
const nowS = () => Math.floor(Date.now() / 1000);
const idToken = (over: Record<string, unknown> = {}) => unsigned({ iss: "https://securetoken.google.com/demo", aud: "demo", sub: "v1", exp: nowS() + 600, auth_time: nowS(), ...over });
const decode = (jwt: string) => JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));

const env = { FIREBASE_PROJECT_ID: "demo", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" } as unknown as Env;

describe("the impersonation claim in a verified token", () => {
  it("is read, and strips admin power whatever the token says", async () => {
    const u = await verifyFirebaseIdToken(idToken({ imp: "adminUid", admin: true }), "demo", "127.0.0.1:9099");
    expect(u).toMatchObject({ uid: "v1", admin: false, imp: "adminUid" });
    expect((await verifyFirebaseIdToken(idToken({ admin: true }), "demo", "127.0.0.1:9099")).admin).toBe(true); // a real admin is unaffected
    expect((await verifyFirebaseIdToken(idToken(), "demo", "127.0.0.1:9099")).imp).toBeUndefined();
  });

  it("stops working an hour after the log-in, however fresh the ID token is", async () => {
    const fresh = idToken({ imp: "adminUid", auth_time: nowS() - (IMP_MAX_SECONDS - 60) });
    expect((await verifyFirebaseIdToken(fresh, "demo", "127.0.0.1:9099")).imp).toBe("adminUid");
    const stale = idToken({ imp: "adminUid", auth_time: nowS() - IMP_MAX_SECONDS - 5 });
    await expect(verifyFirebaseIdToken(stale, "demo", "127.0.0.1:9099")).rejects.toThrow(/expired/);
    await expect(verifyFirebaseIdToken(idToken({ imp: "adminUid", auth_time: undefined }), "demo", "127.0.0.1:9099")).rejects.toThrow(/expired/);
  });
});

describe("custom tokens for log-in-as", () => {
  it("emulator: an unsigned token for the target, carrying only the imp claim", async () => {
    const t = await mintImpersonationToken(env, "v1", "adminUid", 1_800_000_000_000);
    expect(t.endsWith(".")).toBe(true);
    expect(JSON.parse(atob(t.split(".")[0].replace(/-/g, "+").replace(/_/g, "/"))).alg).toBe("none");
    const p = decode(t);
    expect(p).toMatchObject({ uid: "v1", claims: { imp: "adminUid" }, aud: CUSTOM_TOKEN_AUDIENCE, iat: 1_800_000_000, exp: 1_800_000_120 });
    expect(JSON.stringify(p)).not.toMatch(/"admin"\s*:/);
  });

  it("production: signed RS256 with the service account key, verifiable with its public key", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pkcs8 = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8)).match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----`;
    const prodEnv = { FIREBASE_PROJECT_ID: "demo", FIRESTORE_SERVICE_ACCOUNT_KEY: JSON.stringify({ client_email: "sa@demo.iam.gserviceaccount.com", private_key: pem }) } as unknown as Env;
    const t = await mintImpersonationToken(prodEnv, "v1", "adminUid");
    const [h, p, sig] = t.split(".");
    expect(JSON.parse(atob(h.replace(/-/g, "+").replace(/_/g, "/"))).alg).toBe("RS256");
    expect(decode(t)).toMatchObject({ iss: "sa@demo.iam.gserviceaccount.com", sub: "sa@demo.iam.gserviceaccount.com", uid: "v1", claims: { imp: "adminUid" } });
    const bytes = Uint8Array.from(atob(sig.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    expect(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pair.publicKey, bytes, new TextEncoder().encode(`${h}.${p}`))).toBe(true);
  });

  it("never falls back to an unsigned token unless the emulator host is loopback", async () => {
    const odd = { ...env, FIREBASE_AUTH_EMULATOR_HOST: "evil.example.com:9099", FIRESTORE_SERVICE_ACCOUNT_KEY: "not json" } as unknown as Env;
    await expect(mintImpersonationToken(odd, "v1", "adminUid")).rejects.toThrow(); // tries the real key, which is unusable here
  });
});

// ---- the route -------------------------------------------------------------------------------

let authUsers: Map<string, Doc>;
beforeEach(() => {
  store.clear();
  authUsers = new Map([
    ["adminUid", { localId: "adminUid", customAttributes: '{"admin":true}' }],
    ["boss2", { localId: "boss2", customAttributes: '{"admin":true}' }],
    ["v1", { localId: "v1", email: "mama@x.co", displayName: "Mama Pilau" }],
    ["blocked", { localId: "blocked", disabled: true }],
  ]);
  vi.stubGlobal("fetch", async (_u: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Doc;
    const u = authUsers.get(String((body.localId as string[] | string)?.[0] ?? body.localId));
    return new Response(JSON.stringify({ users: u ? [u] : [] }));
  });
});
afterEach(() => vi.unstubAllGlobals());

const adminApp = new Hono<{ Bindings: Env; Variables: Variables }>();
adminApp.use("*", async (c, next) => {
  c.set("user", { uid: "adminUid", admin: true, email: "boss@sosika.co.tz" });
  await next();
});
adminApp.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.code, message: err.message }, err.status as 400) : c.json({ error: "internal", message: String(err) }, 500)));
registerAccountRoutes(adminApp);
const impersonate = async (body: Doc) => {
  const r = await adminApp.request("/admin/users/impersonate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env);
  return { status: r.status, json: (await r.json()) as Doc };
};
const audits = () => [...store.entries()].filter(([k]) => k.startsWith("admin_audit/")).map(([, v]) => v);

describe("POST /admin/users/impersonate", () => {
  it("returns a short-lived token for the target and audits it with the reason", async () => {
    const r = await impersonate({ uid: "v1", reason: "Menu prices wrong, checking with Mama" });
    expect(r.status).toBe(200);
    expect(decode(String(r.json.token))).toMatchObject({ uid: "v1", claims: { imp: "adminUid", impEmail: "boss@sosika.co.tz" } });
    expect(r.json).toMatchObject({ tokenExpiresIn: 120, sessionSeconds: 3600, target: { uid: "v1", name: "Mama Pilau", email: "mama@x.co" } });
    expect(audits()[0]).toMatchObject({ action: "impersonate_start", target: "users/v1", details: { reason: "Menu prices wrong, checking with Mama" } });
  });

  it("refuses yourself, other admins, blocked accounts and unknown ids; mints nothing", async () => {
    expect((await impersonate({ uid: "adminUid" })).status).toBe(403);
    expect((await impersonate({ uid: "boss2" })).status).toBe(403);
    const blocked = await impersonate({ uid: "blocked" });
    expect(blocked).toMatchObject({ status: 409 });
    expect(String(blocked.json.message)).toMatch(/blocked/);
    expect((await impersonate({ uid: "ghost" })).status).toBe(404);
    expect((await impersonate({})).status).toBe(400);
    expect(audits()).toHaveLength(0);
  });

  it("limits how many an admin can start in an hour", async () => {
    for (let i = 0; i < 20; i++) expect((await impersonate({ uid: "v1" })).status).toBe(200);
    expect((await impersonate({ uid: "v1" })).status).toBe(409);
  });
});

// ---- what an impersonated session can and can't do on the Worker ----------------------------------

describe("requireAuth while an admin is logged in as someone", () => {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.code, message: err.message }, err.status as 400) : c.json({ error: "internal" }, 500)));
  app.post("/transitionOrder", requireAuth, (c) => c.json({ uid: c.get("user")!.uid, admin: c.get("user")!.admin, imp: c.get("user")!.imp ?? null }));
  app.post("/verifyVendorSubscription", requireAuth, (c) => c.json({ ok: true }));
  const post = (path: string, token: string) => app.request(path, { method: "POST", headers: { Authorization: `Bearer ${token}` } }, env);

  it("lets normal actions through, recording each one against the admin", async () => {
    const r = await post("/transitionOrder", idToken({ imp: "adminUid", impEmail: "boss@sosika.co.tz" }));
    expect(await r.json()).toEqual({ uid: "v1", admin: false, imp: "adminUid" });
    expect(audits()[0]).toMatchObject({ uid: "adminUid", email: "boss@sosika.co.tz", action: "impersonated_request", target: "/transitionOrder", details: { as: "v1", method: "POST" } });
  });

  it("blocks the routes that touch the real person's subscription", async () => {
    const r = await post("/verifyVendorSubscription", idToken({ imp: "adminUid" }));
    expect(r.status).toBe(403);
    expect((await post("/verifyVendorSubscription", idToken())).status).toBe(200); // the vendor themselves is fine
  });

  it("leaves ordinary sessions out of the audit log, but notes that the user was active", async () => {
    await post("/transitionOrder", idToken({ sub: "presenceUser" }));
    expect(audits()).toHaveLength(0);
    expect(store.get("user_presence/presenceUser")).toMatchObject({ uid: "presenceUser", lastPath: "/transitionOrder" });
  });

  it("never counts an admin's log-in-as session as the user being active", async () => {
    await post("/transitionOrder", idToken({ sub: "actedAsUser", imp: "adminUid" }));
    expect(store.has("user_presence/actedAsUser")).toBe(false);
  });
});

describe("order events say when an admin was acting as the vendor", () => {
  it("records the admin in the event's actor (and nothing extra for a normal vendor)", async () => {
    store.set("orders/ORDER12345", { status: "pending", vendor_ids: ["v1"], phone: "255712345678" });
    store.set("orders/ORDER67890", { status: "pending", vendor_ids: ["v1"], phone: "255712345678" });
    const now = new Date("2026-12-02T10:00:00Z");
    await transitionOrder(fakeDb as never, "ORDER12345", "preparing", { kind: "vendor", uid: "v1", via: "adminUid" }, { prepMinutes: 20 }, now);
    await transitionOrder(fakeDb as never, "ORDER67890", "preparing", { kind: "vendor", uid: "v1" }, { prepMinutes: 20 }, now);
    const events = [...store.entries()].filter(([k]) => k.startsWith("order_events/")).map(([, v]) => v);
    expect(events.find((e) => e.orderId === "ORDER12345")!.actor).toEqual({ kind: "vendor", uid: "v1", via: "adminUid" });
    expect(events.find((e) => e.orderId === "ORDER67890")!.actor).toEqual({ kind: "vendor", uid: "v1" });
  });
});
