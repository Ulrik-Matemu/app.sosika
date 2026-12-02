import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env, Variables } from "../src/lib/env";

type Doc = Record<string, unknown>;

// ---- an in-memory Firestore that understands the few query shapes the routes use ----------------------
const store = new Map<string, Doc>();
const inCollection = (c: string) => [...store.entries()].filter(([k]) => k.startsWith(`${c}/`) && !k.slice(c.length + 1).includes("/")).map(([k, data]) => ({ id: k.slice(c.length + 1), path: k, data }));
const field = (d: Doc, path: string) => path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Doc)[k] : undefined), d);
const asMs = (v: unknown) => (v instanceof Date ? v.getTime() : typeof v === "string" ? Date.parse(v) : NaN);
const fakeDb = {
  getDoc: async (p: string) => (store.has(p) ? structuredClone(store.get(p)!) : null),
  patchDoc: async (p: string, d: Doc) => void store.set(p, { ...(store.get(p) || {}), ...d }),
  createDoc: async (c: string, d: Doc, id?: string) => (store.set(`${c}/${id || `auto${store.size}`}`, d), "x"),
  batchGet: async (paths: string[]) => paths.map((p) => (store.has(p) ? structuredClone(store.get(p)!) : null)),
  listCollection: async (c: string) => store.size >= 0 ? [...store.entries()].filter(([k]) => k.startsWith(`${c}/`)).map(([k, data]) => ({ id: k.split("/").pop()!, path: k, data })) : [],
  runQuery: async (c: string, opts: { where?: { field: string; op: string; value: unknown }[]; limit?: number } = {}) =>
    inCollection(c)
      .filter(({ data }) =>
        (opts.where ?? []).every((w) => {
          const v = field(data, w.field);
          if (w.op === "==") return v === w.value;
          if (w.op === "array-contains") return Array.isArray(v) && v.includes(w.value);
          if (w.op === ">=") return typeof w.value === typeof v || w.value instanceof Date ? asMs(v) >= asMs(w.value) : false;
          return false;
        })
      )
      .slice(0, opts.limit ?? 1000),
};
vi.mock("../src/lib/db", () => ({ dbFor: () => fakeDb }));

import { registerActivityRoutes, seenOf } from "../src/routes/adminActivity";
import { HttpError } from "../src/lib/errors";
import { PRESENCE_GAP_MS, shouldTouchPresence, touchPresence } from "../src/lib/presence";
import { auditEvents, buildAttention, isoOf, lastSeenMs, linkEvents, mergeTimeline, orderEvents, smsEvents, statusEvents, type SeenInfo } from "../src/lib/activity";

const env = { FIREBASE_PROJECT_ID: "demo", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" } as unknown as Env;
const NOW = Date.parse("2026-12-02T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const daysAgo = (d: number) => hoursAgo(d * 24);

describe("timeline pieces", () => {
  it("reads timestamps however they arrive", () => {
    expect(isoOf("2026-12-02T10:00:00Z")).toBe("2026-12-02T10:00:00.000Z");
    expect(isoOf(new Date("2026-12-02T10:00:00Z"))).toBe("2026-12-02T10:00:00.000Z");
    expect(isoOf("nonsense")).toBeNull();
    expect(isoOf(undefined)).toBeNull();
  });

  it("orders: placement plus where it ended up, worded for who's reading", () => {
    const o = { id: "GBd6Q6a5ZRUG6CZxdHdI", data: { timestamp: hoursAgo(5), totalAmount: 11500, vendor_name: "Mama Pilau", status: "delivered", lastTransitionAt: hoursAgo(4) } };
    expect(orderEvents([o], "customer").map((e) => e.title)).toEqual(["Placed order #XDHDI", "Order #XDHDI delivered"]);
    expect(orderEvents([o], "vendor")[0].title).toBe("Received order #XDHDI");
    expect(orderEvents([o], "customer")[0].detail).toBe("TZS 11,500 · Mama Pilau");
    expect(orderEvents([{ ...o, data: { ...o.data, status: "pending" } }], "customer")).toHaveLength(1); // nothing happened yet
  });

  it("status events call out an admin acting as the vendor", () => {
    const [e] = statusEvents([{ id: "1", data: { at: hoursAgo(1), orderId: "GBd6Q6a5ZRUG6CZxdHdI", to: "preparing", actor: { kind: "vendor", uid: "v1", via: "adminUid" } } }]);
    expect(e.title).toBe("Moved order #XDHDI to being prepared (an admin, logged in as them)");
  });

  it("link, SMS and audit events read in plain words", () => {
    expect(linkEvents([{ id: "t", data: { orderId: "GBd6Q6a5ZRUG6CZxdHdI", firstOpenedAt: hoursAgo(2), opens: 3, actedAt: hoursAgo(1), action: "preparing" } }]).map((e) => e.title)).toEqual(["Opened the reply link for #XDHDI", "Answered #XDHDI from the link"]);
    expect(smsEvents([{ id: "s", data: { sentAt: hoursAgo(3), key: "vendor_remind", role: "vendor", status: "delivered" } }])[0].title).toBe("SMS delivered: Reminder to answer");
    expect(smsEvents([{ id: "s", data: { sentAt: hoursAgo(3), key: "ops_alert", role: "admin", status: "send_failed", error: "http-401" } }])[0]).toMatchObject({ title: "SMS not sent: Vendor not answering", detail: "http-401" });
    expect(auditEvents([{ id: "a", data: { at: hoursAgo(1), action: "impersonate_start", email: "boss@sosika.co.tz", details: { reason: "Checking prices" } } }])[0]).toEqual({ at: hoursAgo(1), kind: "audit", title: "An admin logged in as them", detail: "by boss@sosika.co.tz “Checking prices”" });
  });

  it("merges newest first, drops duplicates and caps the length", () => {
    const a = { at: "2026-12-02T10:00:00.000Z", kind: "order" as const, title: "A" };
    const b = { at: "2026-12-02T11:00:00.000Z", kind: "order" as const, title: "B" };
    expect(mergeTimeline([[a, b], [a]]).map((e) => e.title)).toEqual(["B", "A"]);
    expect(mergeTimeline([Array.from({ length: 200 }, (_, i) => ({ ...a, title: `T${i}` }))], 80)).toHaveLength(80);
  });
});

describe("last seen", () => {
  it("takes the latest of the three signals, and null when there are none", () => {
    expect(lastSeenMs({ activeAt: hoursAgo(5), signInAt: hoursAgo(50), presenceAt: hoursAgo(1) })).toBe(NOW - 3_600_000);
    expect(lastSeenMs({ activeAt: null, signInAt: null, presenceAt: null })).toBeNull();
    expect(lastSeenMs(undefined)).toBeNull();
    expect(seenOf(undefined, { lastSeenAt: hoursAgo(1) })).toEqual({ activeAt: null, signInAt: null, presenceAt: hoursAgo(1) });
  });

  it("presence is written at most every ten minutes per user, and never for admins or impersonation", async () => {
    const cache = new Map<string, number>();
    expect(shouldTouchPresence("u1", 0, cache)).toBe(true);
    expect(shouldTouchPresence("u1", PRESENCE_GAP_MS - 1, cache)).toBe(false);
    expect(shouldTouchPresence("u1", PRESENCE_GAP_MS, cache)).toBe(true);
    expect(shouldTouchPresence("u2", 5, cache)).toBe(true);

    const writes: string[] = [];
    const db = { patchDoc: async (p: string) => void writes.push(p) };
    await touchPresence(db, { uid: "p-admin", admin: true }, "/x", 1_000_000);
    await touchPresence(db, { uid: "p-imp", admin: false, imp: "adminUid" }, "/x", 1_000_000);
    await touchPresence(db, { uid: "p-vendor", admin: false }, "/transitionOrder", 1_000_000);
    await touchPresence(db, { uid: "p-vendor", admin: false }, "/transitionOrder", 1_000_001); // within the gap
    expect(writes).toEqual(["user_presence/p-vendor"]);
  });
});

describe("buildAttention", () => {
  const seen = (m: Record<string, Partial<SeenInfo>>) => new Map(Object.entries(m).map(([k, v]) => [k, { activeAt: null, signInAt: null, presenceAt: null, ...v }] as const));
  const base = { now: NOW, vendors: [], riders: [], seen: new Map<string, SeenInfo>(), vendorStats: new Map(), failedOrders: [] };

  it("flags riders waiting more than a day, worse after three", () => {
    const riders = [
      { id: "a", name: "Fresh", status: "submitted", suspended: false, submittedAt: hoursAgo(3) },
      { id: "b", name: "Waiting", status: "submitted", suspended: false, submittedAt: hoursAgo(30) },
      { id: "c", name: "Ignored", status: "submitted", suspended: false, submittedAt: daysAgo(4) },
      { id: "d", name: "Approved already", status: "approved", suspended: false, submittedAt: daysAgo(9) },
    ];
    const items = buildAttention({ ...base, riders });
    expect(items.map((i) => [i.title.split(" ")[0], i.severity])).toEqual([["Ignored", "high"], ["Waiting", "medium"]]);
  });

  it("flags approved vendors whose orders keep expiring", () => {
    const vendors = [{ id: "v1", name: "Slow Kitchen", approved: true, hasLogin: true }, { id: "v2", name: "Fine Kitchen", approved: true, hasLogin: true }, { id: "v3", name: "Unapproved", approved: false, hasLogin: true }];
    const vendorStats = new Map([["v1", { orders: 10, accepted: 3, declined: 0, expired: 7 }], ["v2", { orders: 10, accepted: 9, declined: 0, expired: 1 }], ["v3", { orders: 10, accepted: 0, declined: 0, expired: 10 }]]);
    const items = buildAttention({ ...base, vendors, vendorStats, seen: seen({ v1: { activeAt: hoursAgo(1) }, v2: { activeAt: hoursAgo(1) } }) });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "vendor_expiring", severity: "high", title: "Slow Kitchen: 70% of orders expired" });
  });

  it("flags vendors with a login nobody has seen in a week, more firmly if they're also quiet", () => {
    const vendors = [{ id: "q", name: "Quiet", approved: true, hasLogin: true }, { id: "s", name: "SMS only", approved: true, hasLogin: true }, { id: "n", name: "No login", approved: true, hasLogin: false }, { id: "r", name: "Recent", approved: true, hasLogin: true }];
    const items = buildAttention({
      ...base,
      vendors,
      seen: seen({ q: { activeAt: daysAgo(20) }, s: { activeAt: daysAgo(9) }, r: { activeAt: hoursAgo(2) } }),
      vendorStats: new Map([["s", { orders: 12, accepted: 12, declined: 0, expired: 0 }]]),
    });
    expect(items.map((i) => [i.title, i.severity])).toEqual([["Quiet hasn't been seen for 20 days", "medium"], ["SMS only hasn't been seen for 9 days", "low"]]);
    expect(items[1].detail).toMatch(/SMS link/);
  });

  it("flags a phone whose orders keep failing, but not one or two", () => {
    const failedOrders = [...Array(3).fill({ phone: "255712345678", status: "expired" }), ...Array(2).fill({ phone: "255754111222", status: "declined" }), { phone: "255754111222", status: "delivered" }];
    const items = buildAttention({ ...base, failedOrders });
    expect(items).toEqual([expect.objectContaining({ kind: "orders_failing", type: "customer", title: "3 orders for 0712345678 didn't go through", query: "0712345678" })]);
  });
});

// ---- the routes ----------------------------------------------------------------------------------------

let authUsers: Map<string, Doc>;
beforeEach(() => {
  store.clear();
  authUsers = new Map();
  vi.stubGlobal("fetch", async (_u: string, init?: RequestInit) => {
    const ids = ((JSON.parse(String(init?.body)) as Doc).localId ?? []) as string[] | string;
    const users = (Array.isArray(ids) ? ids : [ids]).map((i) => authUsers.get(i)).filter(Boolean);
    return new Response(JSON.stringify({ users }));
  });
});
afterEach(() => vi.unstubAllGlobals());

const app = new Hono<{ Bindings: Env; Variables: Variables }>();
app.use("*", async (c, next) => {
  c.set("user", { uid: "adminUid", admin: true, email: "boss@sosika.co.tz" });
  await next();
});
app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.code, message: err.message }, err.status as 400) : c.json({ error: "internal", message: String(err) }, 500)));
registerActivityRoutes(app);
const call = async (path: string, b: Doc) => {
  const r = await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }, env);
  return { status: r.status, json: (await r.json()) as Doc };
};

describe("POST /admin/accounts/activity", () => {
  it("a vendor's timeline merges orders, their moves (flagging an admin acting as them), link use, SMS and admin changes", async () => {
    authUsers.set("v1", { localId: "v1", lastLoginAt: String(NOW - 86_400_000), lastRefreshAt: hoursAgo(2) });
    store.set("user_presence/v1", { lastSeenAt: hoursAgo(1), lastPath: "/transitionOrder" });
    store.set("orders/GBd6Q6a5ZRUG6CZxdHdI", { vendor_ids: ["v1"], timestamp: hoursAgo(5), totalAmount: 9000, status: "preparing", lastTransitionAt: hoursAgo(4), vendor_name: "Mama" });
    store.set("orders/OTHERORDER0000000001", { vendor_ids: ["someoneElse"], timestamp: hoursAgo(5), status: "pending" });
    store.set("order_events/e1", { orderId: "GBd6Q6a5ZRUG6CZxdHdI", to: "preparing", at: hoursAgo(3.9), actor: { kind: "vendor", uid: "v1", via: "adminUid" } });
    store.set("vendor_links/tok", { vendorId: "v1", orderId: "GBd6Q6a5ZRUG6CZxdHdI", firstOpenedAt: hoursAgo(4.5), opens: 1 });
    store.set("sms_messages/m1", { vendorId: "v1", sentAt: hoursAgo(5), key: "placed", role: "vendor", status: "delivered" });
    store.set("admin_audit/a1", { target: "vendors/v1", action: "update_vendor", at: hoursAgo(10), email: "boss@sosika.co.tz", details: {} });
    store.set("admin_audit/a2", { target: "vendors/other", action: "update_vendor", at: hoursAgo(10), details: {} });

    const r = await call("/admin/accounts/activity", { type: "vendor", uid: "v1" });
    expect(r.status).toBe(200);
    const titles = (r.json.events as { title: string }[]).map((e) => e.title);
    expect(titles).toEqual([
      "Moved order #XDHDI to being prepared (an admin, logged in as them)",
      "Order #XDHDI being prepared",
      "Opened the reply link for #XDHDI",
      "Received order #XDHDI",
      "SMS delivered: New order with reply link",
      "Vendor status changed by an admin",
    ]);
    expect(r.json.lastPath).toBe("/transitionOrder");
    expect(r.json.seen).toMatchObject({ presenceAt: hoursAgo(1), activeAt: hoursAgo(2) });
  });

  it("a customer's timeline finds orders by account and by phone (once each), plus wallet activity", async () => {
    store.set("users/c1", { phone: "+255712345678" });
    store.set("orders/AAAAAAAAAAAAAAAAAAA1", { userId: "c1", phone: "255712345678", timestamp: hoursAgo(3), totalAmount: 5000, status: "pending" });
    store.set("orders/AAAAAAAAAAAAAAAAAAA2", { userId: "guest", phone: "255712345678", timestamp: hoursAgo(30), totalAmount: 7000, status: "delivered", lastTransitionAt: hoursAgo(29) });
    store.set("orders/AAAAAAAAAAAAAAAAAAA3", { userId: "guest", phone: "255799999999", timestamp: hoursAgo(1), status: "pending" });
    store.set("wallet_transactions/w1", { phone: "+255712345678", amount: 1000, type: "photo_reward", timestamp: hoursAgo(8), description: "Photo reward" });
    const r = await call("/admin/accounts/activity", { type: "customer", uid: "c1" });
    expect((r.json.events as { title: string }[]).map((e) => e.title)).toEqual(["Placed order #AAAA1", "Sosika Cash +TZS 1,000", "Order #AAAA2 delivered", "Placed order #AAAA2"]);
  });

  it("rejects bad input", async () => {
    expect((await call("/admin/accounts/activity", { type: "admin", uid: "x" })).status).toBe(400);
    expect((await call("/admin/accounts/activity", { type: "vendor" })).status).toBe(400);
  });
});

describe("POST /admin/activity/lastSeen", () => {
  it("returns one entry per uid, combining Auth and presence", async () => {
    authUsers.set("a", { localId: "a", lastRefreshAt: hoursAgo(3) });
    store.set("user_presence/b", { lastSeenAt: hoursAgo(1) });
    const r = await call("/admin/activity/lastSeen", { uids: ["a", "b", "c"] });
    const seen = r.json.seen as Record<string, SeenInfo & { lastMs: number | null }>;
    expect(seen.a.lastMs).toBe(Date.parse(hoursAgo(3)));
    expect(seen.a.activeAt).toBe(hoursAgo(3));
    expect(seen.b.presenceAt).toBe(hoursAgo(1));
    expect(seen.c).toMatchObject({ activeAt: null, signInAt: null, presenceAt: null, lastMs: null });
  });

  it("validates the list", async () => {
    expect((await call("/admin/activity/lastSeen", { uids: "nope" })).status).toBe(400);
    expect((await call("/admin/activity/lastSeen", { uids: ["bad/id"] })).status).toBe(400);
    expect((await call("/admin/activity/lastSeen", { uids: Array(301).fill("a") })).status).toBe(400);
  });
});

describe("POST /admin/activity/overview", () => {
  it("lists vendors and riders with last seen, and what needs attention", async () => {
    const now = Date.now();
    const ago = (d: number) => new Date(now - d * 86_400_000).toISOString();
    store.set("vendors/v1", { name: "Slow Kitchen", is_approved: true });
    store.set("vendors/v2", { name: "Ghost Kitchen", is_approved: true });
    store.set("riders/r1", { fullName: "Juma", verificationStatus: "submitted", submittedAt: ago(2) });
    authUsers.set("v1", { localId: "v1", lastRefreshAt: ago(0.01) });
    authUsers.set("v2", { localId: "v2", lastRefreshAt: ago(20) });
    store.set(`metrics_daily/${new Date(now).toISOString().slice(0, 10)}`, { vendors: { v1: { orders: 10, accepted: 3, declined: 0, expired: 7 } } });
    for (let i = 0; i < 3; i++) store.set(`orders/FAIL${i}00000000000000`, { phone: "255712345678", status: "expired", timestamp: new Date(now - 3600_000) });

    const r = await call("/admin/activity/overview", {});
    expect(r.status).toBe(200);
    const vendors = r.json.vendors as { id: string; hasLogin: boolean; orders30: number; lastSeenAt: string | null }[];
    expect(vendors.find((v) => v.id === "v1")).toMatchObject({ hasLogin: true, orders30: 10 });
    expect(vendors.find((v) => v.id === "v2")!.lastSeenAt).toBe(ago(20));
    const titles = (r.json.attention as { title: string }[]).map((a) => a.title);
    expect(titles).toContain("Slow Kitchen: 70% of orders expired");
    expect(titles).toContain("Juma has waited 2 days for review");
    expect(titles).toContain("Ghost Kitchen hasn't been seen for 20 days");
    expect(titles).toContain("3 orders for 0712345678 didn't go through");
  });
});
