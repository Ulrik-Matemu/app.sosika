import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env, Variables } from "../src/lib/env";

type Doc = Record<string, unknown>;

// An in-memory Firestore and Identity Toolkit, so the routes run for real.
const store = new Map<string, Doc>();
const fakeDb = {
  getDoc: async (p: string) => (store.has(p) ? structuredClone(store.get(p)!) : null),
  patchDoc: async (p: string, d: Doc) => {
    const cur = (store.get(p) || {}) as Doc;
    for (const [k, v] of Object.entries(d)) {
      if (k.includes(".")) {
        const [a, b] = k.split(".");
        cur[a] = { ...((cur[a] as Doc) || {}), [b]: v };
      } else cur[k] = v;
    }
    store.set(p, cur);
  },
  createDoc: async (c: string, d: Doc, id?: string) => {
    const docId = id || `auto${store.size}`;
    store.set(`${c}/${docId}`, d);
    return docId;
  },
};
vi.mock("../src/lib/db", () => ({ dbFor: () => fakeDb }));

import { registerAccountRoutes } from "../src/routes/adminAccounts";
import { HttpError } from "../src/lib/errors";

const env = { FIREBASE_PROJECT_ID: "demo", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" } as unknown as Env;

let authUsers: Map<string, Doc>;
let authCalls: { path: string; body: Doc }[];

function stubAuth() {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = String(url).split("/projects/demo/")[1];
    const body = JSON.parse(String(init?.body)) as Doc;
    authCalls.push({ path, body });
    if (path === "accounts:lookup") {
      const u = authUsers.get(String((body.localId as string[])[0]));
      return new Response(JSON.stringify({ users: u ? [u] : [] }));
    }
    if (path === "accounts") {
      const email = body.email as string | undefined;
      if (email && [...authUsers.values()].some((u) => u.email === email)) return new Response('{"error":{"message":"EMAIL_EXISTS"}}', { status: 400 });
      const id = String(body.localId || `gen${authUsers.size + 1}`);
      if (authUsers.has(id)) return new Response('{"error":{"message":"DUPLICATE_LOCAL_ID"}}', { status: 400 });
      authUsers.set(id, { localId: id, email, phoneNumber: body.phoneNumber });
      return new Response(JSON.stringify({ localId: id }));
    }
    if (path === "accounts:update") {
      const u = authUsers.get(String(body.localId));
      if (u) for (const k of ["email", "phoneNumber", "displayName"]) if (k in body) u[k] = body[k];
      return new Response("{}");
    }
    return new Response("{}", { status: 404 });
  });
}

const app = new Hono<{ Bindings: Env; Variables: Variables }>();
app.use("*", async (c, next) => {
  c.set("user", { uid: "adminUid", admin: true, email: "boss@sosika.co.tz" });
  await next();
});
app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.code, message: err.message }, err.status as 400) : c.json({ error: "internal", message: String(err) }, 500)));
registerAccountRoutes(app);

const call = async (path: string, body: Doc) => {
  const r = await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env);
  return { status: r.status, json: (await r.json()) as Doc };
};
const audits = () => [...store.entries()].filter(([k]) => k.startsWith("admin_audit/")).map(([, v]) => v);

beforeEach(() => {
  store.clear();
  authUsers = new Map([["adminUid", { localId: "adminUid", customAttributes: '{"admin":true}' }], ["boss2", { localId: "boss2", customAttributes: '{"admin":true}' }]]);
  authCalls = [];
  stubAuth();
});
afterEach(() => vi.unstubAllGlobals());

describe("POST /admin/accounts/create", () => {
  it("creates a customer: sign-in by phone, plus the profile the app expects", async () => {
    const r = await call("/admin/accounts/create", { type: "customer", displayName: "Asha Juma", phone: "0712345678" });
    expect(r.status).toBe(200);
    const uid = String(r.json.uid);
    expect(authCalls.find((c) => c.path === "accounts")!.body).toMatchObject({ phoneNumber: "+255712345678", displayName: "Asha Juma" });
    expect(store.get(`users/${uid}`)).toMatchObject({ uid, displayName: "Asha Juma", phone: "+255712345678", email: null, createdBy: "admin" });
    expect(audits()[0]).toMatchObject({ action: "create_account", target: `users/${uid}` });
  });

  it("gives an existing vendor a login with the same uid, verified, and keeps the approval flag in line", async () => {
    store.set("vendors/shop1", { name: "Mama Pilau", is_approved: true, owner_name: "Mama" });
    const r = await call("/admin/accounts/create", { type: "vendor", vendorId: "shop1", email: "mama@x.co", password: "longenough1" });
    expect(r.status).toBe(200);
    expect(authCalls.find((c) => c.path === "accounts")!.body).toMatchObject({ localId: "shop1", email: "mama@x.co", emailVerified: true });
    expect(store.get("vendors/shop1")).toMatchObject({ auth_info: { email: "mama@x.co", is_approved: true } });
    // the password never reaches the audit log
    expect(JSON.stringify(audits())).not.toContain("longenough1");
  });

  it("won't give a vendor a second login, or one for a vendor that doesn't exist", async () => {
    store.set("vendors/shop1", { name: "Mama Pilau" });
    authUsers.set("shop1", { localId: "shop1" });
    expect((await call("/admin/accounts/create", { type: "vendor", vendorId: "shop1", email: "m@x.co", password: "longenough1" })).status).toBe(409);
    expect((await call("/admin/accounts/create", { type: "vendor", vendorId: "ghost", email: "m@x.co", password: "longenough1" })).status).toBe(404);
  });

  it("creates a rider who signs in with phone + PIN and still has to be reviewed", async () => {
    const r = await call("/admin/accounts/create", { type: "rider", fullName: "Juma Ali", phone: "0787654321", pin: "123456" });
    const uid = String(r.json.uid);
    expect(authCalls.find((c) => c.path === "accounts")!.body).toMatchObject({ email: "r255787654321@riders.sosika.app", password: "123456" });
    expect(store.get(`riders/${uid}`)).toMatchObject({ phoneNumber: "+255787654321", role: "rider", verificationStatus: "draft", isSuspended: false, pinEmail: "r255787654321@riders.sosika.app" });
  });

  it("reports a taken email in plain words, and refuses to create an admin", async () => {
    authUsers.set("u9", { localId: "u9", email: "taken@x.co" });
    store.set("vendors/shop2", { name: "Kibanda" });
    const taken = await call("/admin/accounts/create", { type: "vendor", vendorId: "shop2", email: "taken@x.co", password: "longenough1" });
    expect(taken).toMatchObject({ status: 409, json: { message: "Another account already uses that email." } });
    expect((await call("/admin/accounts/create", { type: "admin", displayName: "x y", phone: "0712345678" })).status).toBe(400);
  });
});

describe("POST /admin/accounts/update", () => {
  it("changes a customer's details in Auth and the profile together, and audits before/after", async () => {
    authUsers.set("c1", { localId: "c1", phoneNumber: "+255712345678" });
    store.set("users/c1", { uid: "c1", displayName: "Old Name", phone: "+255712345678", email: null });
    const r = await call("/admin/accounts/update", { type: "customer", uid: "c1", patch: { displayName: "New Name" } });
    expect(r.status).toBe(200);
    expect(authUsers.get("c1")!.displayName).toBe("New Name");
    expect(store.get("users/c1")!.displayName).toBe("New Name");
    expect(audits()[0]).toMatchObject({ action: "update_account", details: { before: { displayName: "Old Name" }, after: { displayName: "New Name" } } });
  });

  it("moves a rider's sign-in email when their phone changes", async () => {
    authUsers.set("r1", { localId: "r1", email: "r255787654321@riders.sosika.app" });
    store.set("riders/r1", { fullName: "Juma", phoneNumber: "+255787654321", pinEmail: "r255787654321@riders.sosika.app" });
    await call("/admin/accounts/update", { type: "rider", uid: "r1", patch: { phone: "0711111111" } });
    expect(authUsers.get("r1")!.email).toBe("r255711111111@riders.sosika.app");
    expect(store.get("riders/r1")).toMatchObject({ phoneNumber: "+255711111111", pinEmail: "r255711111111@riders.sosika.app" });
  });

  it("edits an admin-created vendor that has no sign-in yet (document only)", async () => {
    store.set("vendors/shop3", { name: "Kibanda", auth_info: { email: "old@x.co" } });
    const r = await call("/admin/accounts/update", { type: "vendor", uid: "shop3", patch: { phone: "0754000111" } });
    expect(r.status).toBe(200);
    expect(authCalls.some((c) => c.path === "accounts:update")).toBe(false);
    expect(store.get("vendors/shop3")).toMatchObject({ auth_info: { phone_number: "255754000111", email: "old@x.co" } });
  });

  it("never touches an admin or yourself, and rejects fields that aren't editable", async () => {
    store.set("users/boss2", { uid: "boss2" });
    store.set("users/adminUid", { uid: "adminUid" });
    expect((await call("/admin/accounts/update", { type: "customer", uid: "boss2", patch: { displayName: "Hacked" } })).status).toBe(403);
    expect((await call("/admin/accounts/update", { type: "customer", uid: "adminUid", patch: { displayName: "Me" } })).status).toBe(403);
    store.set("users/c2", { uid: "c2" });
    authUsers.set("c2", { localId: "c2" });
    expect((await call("/admin/accounts/update", { type: "customer", uid: "c2", patch: { admin: true } })).status).toBe(400);
    expect((await call("/admin/accounts/update", { type: "customer", uid: "ghost", patch: { displayName: "Nobody" } })).status).toBe(404);
  });
});

describe("POST /admin/accounts/resetCredential", () => {
  it("sets a rider's PIN and signs them out, without logging the PIN", async () => {
    authUsers.set("r1", { localId: "r1" });
    const r = await call("/admin/accounts/resetCredential", { type: "rider", uid: "r1", secret: "654321" });
    expect(r.status).toBe(200);
    const updates = authCalls.filter((c) => c.path === "accounts:update").map((c) => c.body);
    expect(updates[0]).toEqual({ localId: "r1", password: "654321" });
    expect(updates[1]).toMatchObject({ localId: "r1", validSince: expect.any(String) });
    expect(JSON.stringify(audits())).not.toContain("654321");
    expect(audits()[0]).toMatchObject({ action: "reset_credential", details: { kind: "pin" } });
  });

  it("validates the secret, and has nothing to reset for customers", async () => {
    authUsers.set("r1", { localId: "r1" });
    authUsers.set("v1", { localId: "v1" });
    expect((await call("/admin/accounts/resetCredential", { type: "rider", uid: "r1", secret: "12ab56" })).status).toBe(400);
    expect((await call("/admin/accounts/resetCredential", { type: "vendor", uid: "v1", secret: "short" })).status).toBe(400);
    expect((await call("/admin/accounts/resetCredential", { type: "customer", uid: "v1", secret: "longenough1" })).status).toBe(400);
    expect((await call("/admin/accounts/resetCredential", { type: "vendor", uid: "boss2", secret: "longenough1" })).status).toBe(403);
  });
});
