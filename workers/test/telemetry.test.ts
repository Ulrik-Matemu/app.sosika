import { afterEach, describe, it, expect, vi } from "vitest";
import { buildStructuredQuery, FirestoreClient } from "../src/lib/firestoreRest";
import { computeDay, eatDay, eatDayRange, addDays, percentile, type DayInput } from "../src/lib/metrics";
import { foldCustomerDay, firstDayOf, customerKeyOf } from "../src/scheduled/rollupMetrics";
import { verifySignature, applyDeliveryReport } from "../src/routes/smsWebhook";
import { recordLinkOpen, renderOrderPage } from "../src/routes/vendorLinks";
import { smsRecord, smsDocId } from "../src/lib/orderSms";
import { parseBalance } from "../src/lib/sms";
import { clampDays, webQueries } from "../src/lib/posthogQuery";
import worker from "../src/index";
import { parseSettingsPatch, parseVendorUpdate } from "../src/routes/admin";
import { lookupUser, revokeUserSessions, setUserDisabled, toAuthUser } from "../src/lib/authAdmin";
import type { Env } from "../src/lib/env";

type Doc = Record<string, unknown>;

function fakeDb(initial: Record<string, Doc> = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, { ...v }]));
  let commits = 0;
  async function runTransaction<T>(fn: (tx: { get(p: string): Promise<Doc | null>; set(p: string, d: Doc): void }) => Promise<T>) {
    const writes: [string, Doc][] = [];
    const result = await fn({
      get: async (p) => (store.has(p) ? structuredClone(store.get(p)!) : null),
      set: (p, d) => writes.push([p, d]),
    });
    if (writes.length) commits++;
    for (const [p, d] of writes) store.set(p, { ...(store.get(p) || {}), ...d });
    return result;
  }
  return { store, runTransaction, commits: () => commits };
}

afterEach(() => vi.unstubAllGlobals());

describe("Firestore queries", () => {
  it("builds range, in, select, orderBy and limit", () => {
    const q = buildStructuredQuery("orders", {
      where: [
        { field: "timestamp", op: ">=", value: new Date("2026-11-29T21:00:00Z") },
        { field: "status", op: "in", value: ["pending", "preparing"] },
      ],
      orderBy: [{ field: "timestamp", direction: "desc" }],
      limit: 50,
      select: ["status"],
    });
    expect(q).toEqual({
      from: [{ collectionId: "orders" }],
      select: { fields: [{ fieldPath: "status" }] },
      where: {
        compositeFilter: {
          op: "AND",
          filters: [
            { fieldFilter: { field: { fieldPath: "timestamp" }, op: "GREATER_THAN_OR_EQUAL", value: { timestampValue: "2026-11-29T21:00:00.000Z" } } },
            {
              fieldFilter: {
                field: { fieldPath: "status" },
                op: "IN",
                value: { arrayValue: { values: [{ stringValue: "pending" }, { stringValue: "preparing" }] } },
              },
            },
          ],
        },
      },
      orderBy: [{ field: { fieldPath: "timestamp" }, direction: "DESCENDING" }],
      limit: 50,
    });
    expect(buildStructuredQuery("x")).toEqual({ from: [{ collectionId: "x" }] });
  });

  it("count() sends an aggregation query and reads the alias back", async () => {
    const calls: { url: string; body: Doc }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify([{ result: { aggregateFields: { n: { integerValue: "42" } } } }]));
    });
    const c = new FirestoreClient("demo", null, "127.0.0.1:8080");
    expect(await c.count("fcm_tokens")).toBe(42);
    expect(calls[0].url).toMatch(/:runAggregationQuery$/);
    expect(calls[0].body).toEqual({
      structuredAggregationQuery: { structuredQuery: { from: [{ collectionId: "fcm_tokens" }] }, aggregations: [{ alias: "n", count: {} }] },
    });
  });
});

describe("EAT days", () => {
  it("maps instants to East Africa days", () => {
    expect(eatDay(new Date("2026-11-29T20:59:59Z"))).toBe("2026-11-29");
    expect(eatDay(new Date("2026-11-29T21:00:00Z"))).toBe("2026-11-30");
    expect(eatDayRange("2026-11-30")).toEqual({ start: new Date("2026-11-29T21:00:00Z"), end: new Date("2026-11-30T21:00:00Z") });
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("percentile is nearest-rank", () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([30, 10, 20], 50)).toBe(20);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
  });
});

describe("computeDay", () => {
  const day = "2026-11-30";
  const at = (hhmm: string, plusSec = 0) => new Date(Date.parse(`${day}T${hhmm}:00+03:00`) + plusSec * 1000).toISOString();
  const input: DayInput = {
    day,
    final: true,
    now: new Date("2026-11-30T21:10:00Z"),
    orders: [
      {
        id: "o1",
        customerKey: "c1",
        data: {
          timestamp: at("12:00"),
          status: "preparing",
          acceptedAt: at("12:00", 120),
          acceptedBy: "vendor_link",
          totalAmount: 11000,
          subtotal: 9000,
          deliveryFee: 1500,
          serviceFee: 500,
          deliveryOption: "bodaboda",
          vendor_ids: ["v1"],
          cart: [{ id: "m1", name: "Pilau", quantity: 2, price: 4500 }],
        },
      },
      {
        id: "o2",
        customerKey: "c2",
        data: { timestamp: at("12:30"), status: "expired", totalAmount: 5000, deliveryOption: "pickup", vendor_ids: ["v1"], cart: [{ id: "m2", quantity: 1, price: 5000 }] },
      },
      {
        id: "o3",
        customerKey: "c1",
        data: {
          timestamp: at("19:05"),
          status: "declined",
          declinedBy: "vendor",
          declineReason: "sold_out",
          totalAmount: 7000,
          deliveryOption: "bodaboda",
          vendor_ids: ["v2"],
        },
      },
    ],
    sms: [
      { orderId: "o1", key: "placed", role: "vendor", vendorId: "v1", status: "delivered", credits: 1, sentAt: at("12:00"), deliveredAt: at("12:00", 8) },
      { orderId: "o1", key: "placed", role: "customer", status: "accepted", credits: 1, sentAt: at("12:00") },
      { orderId: "o2", key: "placed", role: "vendor", vendorId: "v1", status: "failed", error: "UnknownSubscriber", credits: 1, sentAt: at("12:30") },
      { orderId: "o3", key: "placed", role: "admin", status: "send_failed", error: "rate-capped", sentAt: at("19:05") },
    ],
    links: [
      { id: "L1", data: { orderId: "o1", vendorId: "v1", createdAt: at("12:00"), firstOpenedAt: at("12:00", 60), actedAt: at("12:00", 120) } },
      { id: "L2", data: { orderId: "o2", vendorId: "v1", createdAt: at("12:30") } },
      { id: "L3", data: { orderId: "o3", vendorId: "v2", createdAt: at("19:05") } },
    ],
    priorFirstDay: new Map([
      ["c1", "2026-11-02"],
      ["c2", null],
    ]),
  };
  const m = computeDay(input);

  it("counts orders, money (lost orders excluded) and hours", () => {
    expect(m.orders).toEqual({ placed: 3, byStatus: { preparing: 1, expired: 1, declined: 1 }, byOption: { bodaboda: 2, pickup: 1 }, kept: 1 });
    expect(m.money).toEqual({ gmv: 11000, food: 9000, delivery: 1500, service: 500, aov: 11000 });
    expect(m.hours[12]).toBe(2);
    expect(m.hours[19]).toBe(1);
    expect(m.items).toEqual({ m1: { name: "Pilau", qty: 2, revenue: 9000 } });
  });

  it("measures vendor response", () => {
    expect(m.response).toMatchObject({
      accepted: 1,
      declined: 1,
      expired: 1,
      acceptP50Sec: 120,
      declineReasons: { sold_out: 1 },
      acceptedBy: { vendor_link: 1 },
    });
    expect(m.vendors.v1).toMatchObject({ orders: 2, accepted: 1, expired: 1, gmv: 11000, acceptSecs: [120], linksCreated: 2, linksOpened: 1, linksActed: 1 });
    expect(m.vendors.v2).toMatchObject({ orders: 1, declined: 1, declineReasons: { sold_out: 1 } });
  });

  it("summarises SMS delivery and errors", () => {
    expect(m.sms).toMatchObject({ sent: 4, accepted: 1, delivered: 1, failed: 1, send_failed: 1, credits: 3, deliveryP50Sec: 8 });
    expect(m.sms.byRole.vendor).toMatchObject({ sent: 2, delivered: 1, failed: 1 });
    expect(m.sms.errors).toEqual({ UnknownSubscriber: 1, "rate-capped": 1 });
  });

  it("builds the link funnel", () => {
    expect(m.links).toEqual({
      created: 3,
      smsDelivered: 1,
      opened: 1,
      acted: 1,
      actedViaDashboard: 1,
      expiredUnopened: 1,
      openP50Sec: 60,
      actP50Sec: 120,
    });
  });

  it("splits new and returning customers", () => {
    expect(m.customers).toEqual({ unique: 2, new: 1, returning: 1 });
  });
});

describe("customer_stats", () => {
  it("folds days idempotently and finds the first day", () => {
    const at = new Date("2026-11-30T21:10:00Z");
    const a = foldCustomerDay(null, "2026-11-30", 2, at);
    expect(a).toMatchObject({ days: { d20261130: 2 }, firstDay: "2026-11-30", lastDay: "2026-11-30", orders: 2 });
    const b = foldCustomerDay(a, "2026-11-02", 1, at);
    expect(b).toMatchObject({ firstDay: "2026-11-02", lastDay: "2026-11-30", orders: 3 });
    expect(foldCustomerDay(b, "2026-11-30", 2, at).orders).toBe(3); // re-running a day doesn't double count
    expect(firstDayOf(b)).toBe("2026-11-02");
    expect(firstDayOf(null)).toBeNull();
  });

  it("keys customers by phone regardless of format", async () => {
    const k = await customerKeyOf({ phone: "+255 712 345 678" });
    expect(await customerKeyOf({ phone: "0712345678" })).toBe(k);
    expect(await customerKeyOf({ phone: "255712345678" })).toBe(k);
    expect(await customerKeyOf({ phone: "" })).toBeNull();
  });
});

describe("SMS records", () => {
  it("records an attempt without the full phone", () => {
    const now = new Date("2026-11-30T09:00:00Z");
    const [path, rec] = smsRecord("o1", "placed", { role: "vendor", to: "255712345678", bucket: "v_v1", message: "hi" }, { ok: true, messageId: "msg/1", credits: 1 }, now);
    expect(path).toBe("sms_messages/msg_1");
    expect(rec).toMatchObject({ orderId: "o1", key: "placed", role: "vendor", vendorId: "v1", toTail: "678", status: "accepted", credits: 1, error: null, sentAt: now });
    expect(JSON.stringify(rec)).not.toContain("712345");
    const [failPath, fail] = smsRecord("o1", "placed", { role: "customer", to: "255712345678", bucket: "c_255712345678", message: "hi" }, { ok: false, error: "timeout" }, now);
    expect(failPath).toMatch(/^sms_messages\/x_/);
    expect(fail).toMatchObject({ status: "send_failed", error: "timeout", vendorId: null });
    expect(smsDocId("a b/c")).toBe("a_b_c");
  });

  it("finds the balance in likely response shapes", () => {
    expect(parseBalance({ success: true, data: { balance: 1234 } })).toBe(1234);
    expect(parseBalance({ data: { credits: "56" } })).toBe(56);
    expect(parseBalance({ balance: 0 })).toBe(0);
    expect(parseBalance({ data: { currency: "TZS" } })).toBeNull();
    expect(parseBalance(null)).toBeNull();
  });
});

describe("delivery-report webhook", () => {
  const secret = "whsec_test";
  async function sign(body: string, key = secret) {
    const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  it("accepts only the right signature over the exact body", async () => {
    const body = JSON.stringify({ event: "sms.delivered", message_id: "m1" });
    const sig = await sign(body);
    expect(await verifySignature(secret, body, sig)).toBe(true);
    expect(await verifySignature(secret, body, sig.toUpperCase())).toBe(true);
    expect(await verifySignature(secret, body + " ", sig)).toBe(false);
    expect(await verifySignature(secret, body, await sign(body, "other"))).toBe(false);
    expect(await verifySignature(secret, body, "")).toBe(false);
    expect(await verifySignature("", body, sig)).toBe(false);
  });

  it("applies delivered once, keeps delivered final, and records orphans", async () => {
    const sentAt = new Date("2026-11-30T09:00:00Z");
    const db = fakeDb({ "sms_messages/m1": { orderId: "o1", key: "placed", role: "vendor", vendorId: "v1", status: "accepted", sentAt: sentAt.toISOString() } });
    const now = new Date("2026-11-30T09:00:20Z");
    const r1 = await applyDeliveryReport(db, { event: "sms.delivered", message_id: "m1", status: "delivered", timestamp: 1796029210 }, now);
    expect(r1?.status).toBe("delivered");
    expect(db.store.get("sms_messages/m1")).toMatchObject({ status: "delivered", latencyMs: 10_000 });
    expect(await applyDeliveryReport(db, { event: "sms.delivered", message_id: "m1" }, now)).toBeNull(); // retry
    await applyDeliveryReport(db, { event: "sms.failed", message_id: "m1", error: "Late" }, now);
    expect(db.store.get("sms_messages/m1")!.status).toBe("delivered");

    await applyDeliveryReport(db, { event: "sms.failed", message_id: "zz9", to: "0712345678", error: "UnknownSubscriber" }, now);
    expect(db.store.get("sms_messages/zz9")).toMatchObject({ status: "failed", orphan: true, toTail: "678", error: "UnknownSubscriber" });
    expect(await applyDeliveryReport(db, { event: "sms.opened", message_id: "m1" }, now)).toBeNull();
  });

  it("refuses unsigned reports before touching Firestore", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const env = { SENDAFRICA_WEBHOOK_SECRET: secret, FIREBASE_PROJECT_ID: "demo", FIRESTORE_EMULATOR_HOST: "127.0.0.1:1" } as unknown as Env;
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    const resp = await worker.fetch(
      new Request("https://w/smsWebhook", { method: "POST", body: JSON.stringify({ event: "sms.failed", message_id: "m1" }), headers: { "X-SendAfrica-Signature": "00" } }),
      env,
      ctx
    );
    expect(resp.status).toBe(401);
  });
});

describe("vendor link opens", () => {
  it("records the first open and throttles to one write a minute", async () => {
    const db = fakeDb({ "vendor_links/Xk3fP9qL2a": { orderId: "o1", vendorId: "v1" } });
    const t0 = new Date("2026-11-30T09:00:00Z");
    expect(await recordLinkOpen(db, "Xk3fP9qL2a", t0)).toBe(true);
    expect(await recordLinkOpen(db, "Xk3fP9qL2a", new Date(t0.getTime() + 30_000))).toBe(false);
    expect(await recordLinkOpen(db, "Xk3fP9qL2a", new Date(t0.getTime() + 61_000))).toBe(true);
    expect(db.store.get("vendor_links/Xk3fP9qL2a")).toMatchObject({ opens: 2, firstOpenedAt: t0 });
    expect(await recordLinkOpen(db, "NOPENOPE00", t0)).toBe(false);
    expect(db.store.has("orders/o1")).toBe(false);
  });

  it("the page embeds the open pixel", () => {
    const html = renderOrderPage({
      token: "Xk3fP9qL2a",
      orderId: "GBd6Q6a5ZRUG6CZxdHdI",
      status: "pending",
      vendorName: "Mama Pilau",
      lines: [],
      pickup: false,
      area: "",
      customerPhone: "0712345678",
      placedAt: null,
      deadline: null,
      readyBy: null,
      declineReason: "",
      now: new Date(),
    });
    expect(html).toContain('<img src="/v/Xk3fP9qL2a/o.gif"');
  });
});

describe("PostHog queries", () => {
  it("clamps days and interpolates nothing else", () => {
    expect(clampDays("7")).toBe(7);
    expect(clampDays(1000)).toBe(90);
    expect(clampDays("1; DROP")).toBe(30);
    const q = webQueries(1000 as number);
    for (const sql of Object.values(q)) expect(sql).toContain("INTERVAL 90 DAY");
  });
});

describe("admin API", () => {
  it("needs a signed-in admin", async () => {
    const env = { FIREBASE_PROJECT_ID: "demo" } as unknown as Env;
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    for (const path of ["/admin/metrics/today", "/admin/web", "/admin/smsBalance", "/admin/rebuildMetrics", "/admin/status", "/admin/settings", "/admin/resendVendorSms", "/admin/users/lookup", "/admin/users/setDisabled", "/admin/users/revokeSessions"]) {
      const resp = await worker.fetch(new Request(`https://w${path}`, { method: "POST", body: "{}" }), env, ctx);
      expect(resp.status).toBe(401);
    }
  });
});

describe("admin settings", () => {
  it("validates and maps settings to dotted fields", () => {
    expect(parseSettingsPatch({ vendorLinksEnabled: true, orderTimeouts: { remindMin: 3, alertOpsMin: 6, expireMin: 10 }, smsBalanceMin: 300 })).toEqual({
      "vendorLinks.enabled": true,
      orderTimeouts: { remindMin: 3, alertOpsMin: 6, expireMin: 10 },
      "alerts.smsBalanceMin": 300,
    });
    expect(() => parseSettingsPatch({ vendorLinksEnabled: "true" })).toThrow(/true or false/);
    expect(() => parseSettingsPatch({ orderTimeouts: { remindMin: 6, alertOpsMin: 3, expireMin: 10 } })).toThrow(/Reminder/);
    expect(() => parseSettingsPatch({ orderTimeouts: { remindMin: 1.5, alertOpsMin: 3, expireMin: 10 } })).toThrow(/whole minutes/);
    expect(() => parseSettingsPatch({})).toThrow(/Nothing/);
  });
});

describe("auth user admin", () => {
  const env = { FIREBASE_PROJECT_ID: "demo", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" } as unknown as Env;

  it("maps Identity Toolkit records", () => {
    expect(
      toAuthUser({ localId: "u1", email: "a@b.c", providerUserInfo: [{ providerId: "google.com" }], disabled: true, createdAt: "1764460800000", lastLoginAt: "1764547200000", customAttributes: '{"admin":true}' })
    ).toMatchObject({ uid: "u1", email: "a@b.c", providers: ["google.com"], disabled: true, createdAt: "2025-11-30T00:00:00.000Z", admin: true });
    expect(toAuthUser({ localId: "u2", customAttributes: "not json" }).admin).toBe(false);
  });

  it("sends lookup, disable and revoke requests", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify(String(url).endsWith(":lookup") ? { users: [{ localId: "u1" }] } : {}));
    });
    expect((await lookupUser(env, "u1"))?.uid).toBe("u1");
    await setUserDisabled(env, "u1", true);
    await revokeUserSessions(env, "u1", new Date("2026-12-01T00:00:00Z"));
    expect(calls[0].url).toBe("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/demo/accounts:lookup");
    expect(calls[0].body).toEqual({ localId: ["u1"] });
    expect(calls[1].body).toEqual({ localId: "u1", disableUser: true });
    expect(calls[2].body).toEqual({ localId: "u1", validSince: "1796083200" });
  });
});

describe("parseVendorUpdate", () => {
  it("writes both the root field and its legacy nested twin", () => {
    expect(parseVendorUpdate({ vendorId: "v1", approved: true })).toEqual({ vendorId: "v1", patch: { is_approved: true, "auth_info.is_approved": true } });
    expect(parseVendorUpdate({ vendorId: "v1", open: false })).toEqual({ vendorId: "v1", patch: { is_open: false, "listing_data.is_open": false } });
    expect(Object.keys(parseVendorUpdate({ vendorId: "v1", approved: false, open: true }).patch)).toHaveLength(4);
  });
  it("rejects bad ids, non-booleans and empty changes; ignores anything else", () => {
    expect(() => parseVendorUpdate({ approved: true })).toThrow(/vendorId/);
    expect(() => parseVendorUpdate({ vendorId: "a/b", approved: true })).toThrow(/vendorId/);
    expect(() => parseVendorUpdate({ vendorId: "v1", approved: "yes" })).toThrow(/true or false/);
    expect(() => parseVendorUpdate({ vendorId: "v1" })).toThrow(/Nothing/);
    // fields outside the whitelist never reach the patch
    expect(() => parseVendorUpdate({ vendorId: "v1", subscription: { tier: "premium" } })).toThrow(/Nothing/);
  });
});
