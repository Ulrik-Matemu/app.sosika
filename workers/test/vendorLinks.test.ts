import { describe, it, expect, vi, afterEach } from "vitest";
import { isGsm7, toGsm, smsSegments, itemsLine, shortCode, localPhone, eatTime } from "../src/lib/smsText";
import {
  vendorPlacedSms,
  vendorReminderSms,
  opsAlertSms,
  customerAcceptedSms,
  customerDeclinedSms,
  customerExpiredSms,
  opsExpiredSms,
  vendorLines,
  foodSubtotal,
  type MenuInfo,
} from "../src/lib/orderMessages";
import { canTransition, transitionFields, transitionOrder, type Actor } from "../src/lib/orderMachine";
import { sendOrderSmsOnce, appendSmsLog } from "../src/lib/orderSms";
import { sendSms } from "../src/lib/sms";
import { nextSweepStep } from "../src/scheduled/sweepOrders";
import { parseOrderSettings, DEFAULT_TIMEOUTS } from "../src/lib/orderSettings";
import { newToken, TOKEN_RE, linkProblem } from "../src/lib/vendorLinks";
import { composePlacedMessages, reservePlacedNotice, vendorInfo, ADMIN_OPS_PHONE } from "../src/routes/orderNotifications";
import { renderOrderPage, parseAction, vendorLinkRoutes, type PageView } from "../src/routes/vendorLinks";
import { smsForTransition } from "../src/lib/orderSideEffects";
import type { Env } from "../src/lib/env";

type Doc = Record<string, unknown>;

function fakeDb(initial: Record<string, Doc> = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, { ...v }]));
  async function runTransaction<T>(fn: (tx: { get(p: string): Promise<Doc | null>; set(p: string, d: Doc): void }) => Promise<T>) {
    const writes: [string, Doc][] = [];
    const result = await fn({
      get: async (p) => (store.has(p) ? structuredClone(store.get(p)!) : null),
      set: (p, d) => writes.push([p, d]),
    });
    for (const [p, d] of writes) store.set(p, { ...(store.get(p) || {}), ...d });
    return result;
  }
  return { store, runTransaction };
}

const now = new Date("2026-11-30T09:00:00Z"); // 12:00 EAT
const minsAgo = (m: number) => new Date(now.getTime() - m * 60000).toISOString();
const LINK = "https://app.sosika.co.tz/v/Xk3fP9qL2a";
const ORDER_ID = "GBd6Q6a5ZRUG6CZxdHdI";

const menu = new Map<string, MenuInfo>([
  ["m1", { name: "Chips Mayai", price: 4000 }],
  ["m2", { name: "Soda 500ml", price: 1000 }],
]);
const order: Doc = {
  status: "pending",
  timestamp: minsAgo(1),
  phone: "255712345678",
  vendor_ids: ["v1"],
  vendor_name: "Mama Pilau",
  deliveryOption: "bodaboda",
  displayLocation: "Njiro",
  cart: [
    { id: "m1", quantity: 2, vendor_id: "v1", price: 1 },
    { id: "m2", quantity: 1, vendor_id: "v1", price: 1 },
  ],
};

describe("SMS text helpers", () => {
  it("keeps text in GSM-7 and counts segments", () => {
    expect(toGsm("Café · “Kuku” — 😀")).toBe('Cafe - "Kuku" - ');
    expect(isGsm7(toGsm("Café · “Kuku” — 😀"))).toBe(true);
    expect(smsSegments("a".repeat(160))).toBe(1);
    expect(smsSegments("a".repeat(161))).toBe(2);
    expect(smsSegments("😀")).toBe(1);
    expect(smsSegments("😀" + "a".repeat(70))).toBe(2);
  });

  it("formats codes, phones and times", () => {
    expect(shortCode(ORDER_ID)).toBe("XDHDI");
    expect(localPhone("255712345678")).toBe("0712345678");
    expect(localPhone("+255712345678")).toBe("0712345678");
    expect(eatTime(now)).toBe("12:00");
  });

  it("caps the item list and says how many more", () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ name: `Item number ${i}`, qty: 1 }));
    const line = itemsLine(items, 45);
    expect(line.length).toBeLessThanOrEqual(45);
    expect(line).toMatch(/\+\d zaidi$/);
  });
});

describe("vendor SMS templates", () => {
  const lines = vendorLines(order, "v1", menu);

  it("prices lines from the menu, not the client cart", () => {
    expect(lines).toEqual([
      { name: "Chips Mayai", qty: 2, price: 4000 },
      { name: "Soda 500ml", qty: 1, price: 1000 },
    ]);
    expect(foodSubtotal(lines)).toBe(9000);
  });

  it("fits a typical new-order SMS in one GSM-7 segment", () => {
    const sms = vendorPlacedSms(ORDER_ID, order, lines, LINK);
    expect(sms).toContain("Oda mpya #XDHDI");
    expect(sms).toContain("Chakula TZS 9,000, Delivery");
    expect(sms).toContain("Mteja 0712345678");
    expect(sms).toContain(LINK);
    expect(isGsm7(sms)).toBe(true);
    expect(sms.length).toBeLessThanOrEqual(160);
  });

  it("stays within two segments for a big cart and says pickup", () => {
    const big = Array.from({ length: 20 }, (_, i) => ({ name: `Very long dish name number ${i}`, qty: 3, price: 12500 }));
    const sms = vendorPlacedSms(ORDER_ID, { ...order, deliveryOption: "pickup" }, big, LINK);
    expect(sms).toContain("Mteja atachukua");
    expect(smsSegments(sms)).toBeLessThanOrEqual(2);
  });

  it("keeps every template GSM-7 even with an accented vendor name", () => {
    const o = { ...order, vendor_name: "Café Ñoño 😀" };
    for (const sms of [
      vendorReminderSms(ORDER_ID, LINK),
      opsAlertSms(ORDER_ID, o, "0754000111", 6, LINK),
      customerAcceptedSms(ORDER_ID, o, 20),
      customerDeclinedSms(ORDER_ID, o, "sold_out"),
      customerExpiredSms(ORDER_ID, o),
      opsExpiredSms(ORDER_ID, o, 10),
    ]) {
      expect(isGsm7(sms), sms).toBe(true);
      expect(smsSegments(sms)).toBeLessThanOrEqual(2);
    }
  });
});

describe("state machine", () => {
  it("lets only the right actors make each move", () => {
    expect(canTransition("pending", "preparing", "vendor_link")).toBe(true);
    expect(canTransition("pending", "expired", "vendor")).toBe(false);
    expect(canTransition("pending", "expired", "system")).toBe(true);
    expect(canTransition("pending", "cancelled", "vendor")).toBe(false);
    expect(canTransition("preparing", "declined", "vendor_link")).toBe(false);
    expect(canTransition("ready_for_pickup", "delivered", "vendor")).toBe(false);
  });

  it("validates prep time and decline reason", () => {
    const a: Actor = { kind: "vendor_link", vendorId: "v1" };
    expect(transitionFields("preparing", a, { prepMinutes: 20 }, now)).toMatchObject({
      status: "preparing",
      prepMinutes: 20,
      readyBy: new Date(now.getTime() + 20 * 60000),
      sweepActive: false,
    });
    expect(() => transitionFields("preparing", a, { prepMinutes: 2 }, now)).toThrow(/prepMinutes/);
    expect(() => transitionFields("declined", a, { reason: "lol" }, now)).toThrow(/reason/);
  });

  it("lets only admins make delivery and cancel moves", () => {
    expect(canTransition("ready_for_pickup", "delivered", "admin")).toBe(true);
    expect(canTransition("ready_for_pickup", "out_for_delivery", "admin")).toBe(true);
    expect(canTransition("out_for_delivery", "delivered", "admin")).toBe(true);
    expect(canTransition("preparing", "cancelled", "admin")).toBe(true);
    for (const kind of ["vendor", "vendor_link", "system"] as const) {
      expect(canTransition("ready_for_pickup", "delivered", kind)).toBe(false);
      expect(canTransition("preparing", "cancelled", kind)).toBe(false);
    }
    expect(canTransition("delivered", "cancelled", "admin")).toBe(false);
    const a: Actor = { kind: "admin", uid: "a1" };
    expect(transitionFields("delivered", a, {}, now)).toMatchObject({ status: "delivered", deliveredAt: now });
  });

  it("moves the order, records an event, and refuses a second move", async () => {
    const db = fakeDb({ [`orders/${ORDER_ID}`]: { ...order, sweepActive: true } });
    const actor: Actor = { kind: "vendor_link", vendorId: "v1" };
    const r = await transitionOrder(db, ORDER_ID, "preparing", actor, { prepMinutes: 10 }, now);
    expect(r.from).toBe("pending");
    expect(db.store.get(`orders/${ORDER_ID}`)).toMatchObject({ status: "preparing", prepMinutes: 10, sweepActive: false });
    const events = [...db.store.keys()].filter((k) => k.startsWith("order_events/"));
    expect(events).toHaveLength(1);
    expect(db.store.get(events[0])).toMatchObject({ from: "pending", to: "preparing", actor: { kind: "vendor_link", vendorId: "v1" } });

    await expect(transitionOrder(db, ORDER_ID, "declined", actor, { reason: "closed" }, now)).rejects.toMatchObject({ status: 403 });
    await expect(transitionOrder(db, ORDER_ID, "preparing", actor, {}, now)).rejects.toMatchObject({ status: 409 });
  });

  it("stops a vendor acting on another vendor's order", async () => {
    const db = fakeDb({ [`orders/${ORDER_ID}`]: { ...order } });
    await expect(transitionOrder(db, ORDER_ID, "preparing", { kind: "vendor", uid: "someoneElse" }, {}, now)).rejects.toMatchObject({
      status: 403,
    });
    expect(db.store.get(`orders/${ORDER_ID}`)!.status).toBe("pending");
  });
});

describe("send-once SMS", () => {
  const env = { SENDAFRICA_API_KEY: "" } as Env;
  const planned = [{ role: "customer" as const, to: "255712345678", bucket: "c_255712345678", message: "hello" }];

  afterEach(() => vi.unstubAllGlobals());

  it("never calls SendAfrica without an API key", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await sendSms(env, "255712345678", "x")).toEqual({ ok: false, error: "no-api-key" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends a key once and logs the text when in dry-run", async () => {
    const db = fakeDb();
    expect(await sendOrderSmsOnce(env, db, "o1", "cust_accepted", planned, now)).toBe(0);
    expect(await sendOrderSmsOnce(env, db, "o1", "cust_accepted", planned, now)).toBe("already-sent");
    const notif = db.store.get("order_notifications/o1")!;
    expect(Object.keys(notif.sent as Doc)).toEqual(["cust_accepted"]);
    expect(notif.sms).toHaveLength(1);
    expect((notif.sms as Doc[])[0]).toMatchObject({ key: "cust_accepted", role: "customer", ok: false, text: "hello", segments: 1 });
  });

  it("logs a message the hourly cap held back as rate-capped", async () => {
    const db = fakeDb({ "sms_rate/c_255712345678_2026113009": { count: 5 } });
    expect(await sendOrderSmsOnce(env, db, "o3", "cust_expired", planned, now)).toBe(0);
    expect((db.store.get("order_notifications/o3")!.sms as Doc[])[0]).toMatchObject({ key: "cust_expired", ok: false, error: "rate-capped" });
  });

  it("appends to the log instead of overwriting it", async () => {
    const db = fakeDb({ "order_notifications/o2": { sms: [{ ok: true, segments: 2 }] } });
    await appendSmsLog(db, "o2", [{ role: "admin", key: "k", ok: true, error: null, segments: 1, at: now }]);
    expect(db.store.get("order_notifications/o2")).toMatchObject({ smsSent: 2, smsSegments: 3 });
  });
});

describe("placed notice with links", () => {
  const free = vendorInfo("v1", { name: "Mama Pilau", phone: "0754000111", subscription: { tier: "free" } })!;
  const noPhone = vendorInfo("v2", { name: "Kibanda", subscription: { tier: "free" } })!;
  const links = { urls: new Map([["v1", LINK], ["v2", "https://app.sosika.co.tz/v/AAAAAAAAAA"]]), menu };

  it("texts every vendor with a phone, not only premium, with the link", () => {
    const msgs = composePlacedMessages(ORDER_ID, order, [free], new Map(), links);
    const v = msgs.find((m) => m.role === "vendor")!;
    expect(v.to).toBe("255754000111");
    expect(v.message).toContain(LINK);
    expect(msgs.find((m) => m.role === "customer")!.message).toContain("#XDHDI");
  });

  it("tells ops when a vendor has no phone, with the link to act for them", () => {
    const msgs = composePlacedMessages(ORDER_ID, order, [noPhone], new Map(), links);
    expect(msgs.map((m) => m.role)).toEqual(["admin", "customer"]);
    expect(msgs[0].message).toContain("HAKUNA SIMU: Kibanda. Jibu: https://app.sosika.co.tz/v/AAAAAAAAAA");
  });

  it("leaves Biryani orders and the switched-off flow unchanged", () => {
    const biryani = composePlacedMessages(ORDER_ID, { ...order, scheduledForDate: "2026-12-04" }, [free], new Map(), links);
    expect(biryani.map((m) => m.role)).toEqual(["admin", "customer"]); // free vendor, old premium gate
    const off = composePlacedMessages(ORDER_ID, order, [free], new Map());
    expect(off.map((m) => m.role)).toEqual(["admin", "customer"]);
    expect(off[1].message).toContain(`Oda ID: ${ORDER_ID}`);
  });

  it("commits the link docs and sweep fields only with the first notice", async () => {
    const db = fakeDb({ "order_notifications/o1": { sent: { cust_accepted: now } } }); // created by a later SMS first
    const writes: [string, Doc][] = [["vendor_links/Xk3fP9qL2a", { orderId: "o1" }], ["orders/o1", { sweepActive: true }]];
    expect(await db.runTransaction((tx) => reservePlacedNotice(tx, "o1", [], now, writes, { links: { v1: "Xk3fP9qL2a" } }))).toEqual([]);
    expect(db.store.get("vendor_links/Xk3fP9qL2a")).toEqual({ orderId: "o1" });
    expect(db.store.get("order_notifications/o1")).toMatchObject({ links: { v1: "Xk3fP9qL2a" } });

    db.store.delete("vendor_links/Xk3fP9qL2a");
    expect(await db.runTransaction((tx) => reservePlacedNotice(tx, "o1", [], now, writes))).toBeNull();
    expect(db.store.has("vendor_links/Xk3fP9qL2a")).toBe(false);
  });
});

describe("transition SMS", () => {
  const base = { orderId: ORDER_ID, from: "pending", actor: { kind: "vendor_link", vendorId: "v1" } as Actor, at: now };

  it("tells the customer on accept/decline and customer + ops on expiry", () => {
    expect(smsForTransition({ ...base, to: "preparing", order: { ...order, prepMinutes: 20 } }, 10)[0]).toMatchObject({
      key: "cust_accepted",
      planned: [{ role: "customer", to: "255712345678" }],
    });
    expect(smsForTransition({ ...base, to: "declined", order: { ...order, declineReason: "sold_out" } }, 10)[0].planned[0].message).toContain(
      "chakula kimeisha"
    );
    const exp = smsForTransition({ ...base, to: "expired", order }, 10);
    expect(exp.map((e) => e.key)).toEqual(["cust_expired", "ops_expired"]);
    expect(exp[1].planned[0].to).toBe(ADMIN_OPS_PHONE);
    expect(smsForTransition({ ...base, to: "ready_for_pickup", order }, 10)).toEqual([]);
  });
});

describe("sweep", () => {
  const t = DEFAULT_TIMEOUTS;
  const watched = (m: number, level: number) => ({ ...order, timestamp: minsAgo(m), sweepActive: true, sweepLevel: level });

  it("reminds at 3, alerts ops at 6, expires at 10, each once", () => {
    expect(nextSweepStep(watched(2, 0), now, t)).toBe("none");
    expect(nextSweepStep(watched(3, 0), now, t)).toBe("remind");
    expect(nextSweepStep(watched(4, 1), now, t)).toBe("none");
    expect(nextSweepStep(watched(6, 1), now, t)).toBe("alert_ops");
    expect(nextSweepStep(watched(7, 2), now, t)).toBe("none");
    expect(nextSweepStep(watched(10, 2), now, t)).toBe("expire");
  });

  it("jumps straight to the latest step if the cron fell behind", () => {
    expect(nextSweepStep(watched(12, 0), now, t)).toBe("expire");
  });

  it("ignores orders it doesn't watch", () => {
    expect(nextSweepStep({ ...order, timestamp: minsAgo(60) }, now, t)).toBe("none"); // old order, no sweep fields
    expect(nextSweepStep({ ...watched(12, 0), status: "preparing" }, now, t)).toBe("none");
    expect(nextSweepStep({ ...watched(12, 0), scheduledForDate: "2026-12-04" }, now, t)).toBe("none");
  });

  it("reads timings from settings, falling back on nonsense", () => {
    expect(parseOrderSettings({ vendorLinks: { enabled: true }, orderTimeouts: { remindMin: 2, alertOpsMin: 5, expireMin: 8 } })).toEqual({
      linksEnabled: true,
      timeouts: { remindMin: 2, alertOpsMin: 5, expireMin: 8 },
    });
    expect(parseOrderSettings({ orderTimeouts: { remindMin: 9, alertOpsMin: 5, expireMin: 8 } }).timeouts).toEqual(DEFAULT_TIMEOUTS);
    expect(parseOrderSettings(null).linksEnabled).toBe(false);
  });
});

describe("vendor links", () => {
  it("makes 10-char base62 tokens and rejects expired links", () => {
    const tokens = new Set(Array.from({ length: 200 }, newToken));
    expect(tokens.size).toBe(200);
    for (const t of tokens) expect(t).toMatch(TOKEN_RE);
    expect(linkProblem(null, now)).toBe("not-found");
    expect(linkProblem({ orderId: "o", vendorId: "v", expiresAt: minsAgo(1) }, now)).toBe("expired");
    expect(linkProblem({ orderId: "o", vendorId: "v", expiresAt: new Date(now.getTime() + 1000) }, now)).toBeNull();
  });

  const view = (status: string, extra: Partial<PageView> = {}): PageView => ({
    token: "Xk3fP9qL2a",
    orderId: ORDER_ID,
    status,
    vendorName: "Mama Pilau",
    lines: vendorLines(order, "v1", menu),
    pickup: false,
    area: "Njiro",
    customerPhone: "0712345678",
    placedAt: new Date(minsAgo(2)),
    deadline: new Date(now.getTime() + 8 * 60000),
    readyBy: new Date(now.getTime() + 20 * 60000),
    declineReason: "",
    now,
    ...extra,
  });

  it("shows accept/decline only while pending, and ready only while preparing", () => {
    const pending = renderOrderPage(view("pending"));
    expect(pending.match(/name="action" value="accept"/g)).toHaveLength(3);
    expect(pending.match(/name="action" value="decline"/g)).toHaveLength(3);
    expect(pending).toContain("Jibu ndani ya dakika 8");
    expect(pending).toContain("TZS 9,000");
    expect(pending).toContain('href="tel:0712345678"');

    const preparing = renderOrderPage(view("preparing"));
    expect(preparing).toContain('value="ready"');
    expect(preparing).not.toContain('value="accept"');
    expect(preparing).toContain("12:20");

    for (const s of ["expired", "declined", "ready_for_pickup", "cancelled"]) expect(renderOrderPage(view(s))).not.toContain("<form");
  });

  it("escapes order text", () => {
    const html = renderOrderPage(view("pending", { area: '<script>alert(1)</script>', vendorName: 'A "B"' }));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("maps only the offered choices to moves", () => {
    expect(parseAction({ action: "accept", prepMinutes: "20" })).toMatchObject({ to: "preparing", prepMinutes: 20 });
    expect(parseAction({ action: "accept", prepMinutes: "7" })).toBeNull();
    expect(parseAction({ action: "decline", reason: "closed" })).toMatchObject({ to: "declined", reason: "closed" });
    expect(parseAction({ action: "decline", reason: "x" })).toBeNull();
    expect(parseAction({ action: "deliver" })).toBeNull();
  });

  it("answers a malformed token with a not-found page and no Firestore call", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const res = await vendorLinkRoutes.request("/v/bad-token!", {}, {} as Env);
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("Link hii haipo");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    const post = await vendorLinkRoutes.request("/v/short", { method: "POST", body: new URLSearchParams({ action: "accept" }) }, {} as Env);
    expect(post.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
