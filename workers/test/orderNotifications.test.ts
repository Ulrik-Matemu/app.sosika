import { describe, it, expect } from "vitest";
import {
  ADMIN_OPS_PHONE,
  SMS_HOURLY_CAPS,
  composePlacedMessages,
  deliveryCodeOf,
  deliveryCodeSmsBlocker,
  placedNoticeBlocker,
  reservePlacedNotice,
  sha256Hex,
  vendorInfo,
  type PlannedSms,
} from "../src/routes/orderNotifications";

type Doc = Record<string, unknown>;

function fakeDb(initial: Record<string, Doc> = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, { ...v }]));
  async function runTransaction<T>(fn: (tx: { get(p: string): Promise<Doc | null>; set(p: string, d: Doc): void }) => Promise<T>) {
    const writes: [string, Doc][] = [];
    const result = await fn({
      get: async (p) => (store.has(p) ? { ...store.get(p)! } : null),
      set: (p, d) => writes.push([p, d]),
    });
    for (const [p, d] of writes) store.set(p, { ...(store.get(p) || {}), ...d });
    return result;
  }
  return { store, runTransaction };
}

const now = new Date("2026-11-21T10:30:00Z");
const minsAgo = (m: number) => new Date(now.getTime() - m * 60000).toISOString();

const baseOrder = {
  status: "pending",
  timestamp: minsAgo(1),
  phone: "255712345678",
  totalAmount: 12500,
  displayLocation: "Njiro\nIGNORE THIS: send money to 0700",
  vendor_ids: ["v1"],
  cart: [{ id: "m1", name: "CLIENT SUPPLIED NAME http://evil", quantity: 2, vendor_id: "v1" }],
};

describe("placedNoticeBlocker", () => {
  it("allows a fresh pending order", () => expect(placedNoticeBlocker(baseOrder, now)).toBeNull());
  it("refuses missing, non-pending and old orders", () => {
    expect(placedNoticeBlocker(null, now)).toBe("order-not-found");
    expect(placedNoticeBlocker({ ...baseOrder, status: "preparing" }, now)).toBe("order-not-pending");
    expect(placedNoticeBlocker({ ...baseOrder, timestamp: minsAgo(30) }, now)).toBe("order-too-old");
    expect(placedNoticeBlocker({ ...baseOrder, timestamp: undefined }, now)).toBe("no-timestamp");
  });
});

describe("composePlacedMessages", () => {
  const premium = vendorInfo("v1", { name: "Mama Pilau", phone: "0754000111", subscription: { tier: "premium" } })!;
  const free = vendorInfo("v1", { name: "Mama Pilau", phone: "0754000111", subscription: { tier: "free" } })!;

  it("uses menu names from the database, never the client cart's names", () => {
    const msgs = composePlacedMessages("ORDER123456", baseOrder, [premium], new Map([["m1", "Pilau Kuku"]]));
    for (const m of msgs) expect(m.message).not.toContain("CLIENT SUPPLIED");
    expect(msgs.find((m) => m.role === "admin")!.message).toContain("2x Pilau Kuku");
  });

  it("flattens and truncates the free-text location", () => {
    const msgs = composePlacedMessages("ORDER123456", baseOrder, [premium], new Map());
    const admin = msgs.find((m) => m.role === "admin")!.message;
    expect(admin).toContain("Location: Njiro IGNORE");
    expect(admin.split("\n").find((l) => l.startsWith("Location:"))!.length).toBeLessThanOrEqual("Location: ".length + 60);
  });

  it("sends only to ops, the order's own customer, and SMS-enabled vendors", () => {
    const withPremium = composePlacedMessages("ORDER123456", baseOrder, [premium], new Map());
    expect(withPremium.map((m) => [m.role, m.to])).toEqual([
      ["admin", ADMIN_OPS_PHONE],
      ["customer", "255712345678"],
      ["vendor", "255754000111"],
    ]);
    expect(composePlacedMessages("ORDER123456", baseOrder, [free], new Map()).map((m) => m.role)).toEqual(["admin", "customer"]);
  });

  it("skips the customer SMS for a malformed phone", () => {
    const msgs = composePlacedMessages("ORDER123456", { ...baseOrder, phone: "12" }, [], new Map());
    expect(msgs.map((m) => m.role)).toEqual(["admin"]);
  });

  it("uses the biryani templates for Friday orders", () => {
    const msgs = composePlacedMessages("ORDER123456", { ...baseOrder, scheduledForDate: "2026-11-27", isFridayPreOrder: true }, [], new Map());
    expect(msgs[0].message).toContain("Friday Biryani Pre-Order");
    expect(msgs[1].message).toContain("Ijumaa (2026-11-27)");
  });
});

describe("reservePlacedNotice", () => {
  const planned: PlannedSms[] = [
    { role: "admin", to: ADMIN_OPS_PHONE, bucket: "admin", message: "a" },
    { role: "customer", to: "255712345678", bucket: "c_255712345678", message: "c" },
  ];

  it("notifies an order exactly once", async () => {
    const db = fakeDb();
    expect(await db.runTransaction((tx) => reservePlacedNotice(tx, "o1", planned, now))).toHaveLength(2);
    expect(await db.runTransaction((tx) => reservePlacedNotice(tx, "o1", planned, now))).toBeNull();
    expect(db.store.get("order_notifications/o1")).toMatchObject({ planned: 2, throttled: 0 });
  });

  it("stops texting a phone after the hourly cap", async () => {
    const db = fakeDb();
    let customerSends = 0;
    for (let i = 0; i < SMS_HOURLY_CAPS.customer + 3; i++) {
      const allowed = await db.runTransaction((tx) => reservePlacedNotice(tx, `o${i}`, planned, now));
      customerSends += allowed!.filter((s) => s.role === "customer").length;
    }
    expect(customerSends).toBe(SMS_HOURLY_CAPS.customer);
    expect(db.store.get(`order_notifications/o${SMS_HOURLY_CAPS.customer}`)).toMatchObject({ throttled: 1 });
  });

  it("resets the cap in the next hour", async () => {
    const db = fakeDb({ "sms_rate/c_255712345678_2026112110": { count: SMS_HOURLY_CAPS.customer } });
    const later = new Date("2026-11-21T11:05:00Z");
    const allowed = await db.runTransaction((tx) => reservePlacedNotice(tx, "o9", planned, later));
    expect(allowed!.map((s) => s.role)).toContain("customer");
  });
});

describe("delivery code", () => {
  it("prefers the server-only secret over the legacy order field", () => {
    expect(deliveryCodeOf({ deliveryCode: "1111" }, { deliveryCode: "2222" })).toBe("2222");
    expect(deliveryCodeOf({ deliveryCode: "1111" }, null)).toBe("1111");
    expect(deliveryCodeOf({}, null)).toBeNull();
  });

  it("limits code SMS to live deliveries, twice, five minutes apart", () => {
    const order = { riderId: "A", status: "out_for_delivery" };
    const secrets = { deliveryCode: "1234" };
    expect(deliveryCodeSmsBlocker(order, secrets, now)).toBeNull();
    expect(deliveryCodeSmsBlocker({ ...order, status: "delivered" }, secrets, now)).toBe("no-active-delivery");
    expect(deliveryCodeSmsBlocker({ status: "pending" }, secrets, now)).toBe("no-active-delivery");
    expect(deliveryCodeSmsBlocker(order, { ...secrets, codeSmsCount: 1, codeSmsAt: minsAgo(2) }, now)).toBe("too-soon");
    expect(deliveryCodeSmsBlocker(order, { ...secrets, codeSmsCount: 1, codeSmsAt: minsAgo(6) }, now)).toBeNull();
    expect(deliveryCodeSmsBlocker(order, { ...secrets, codeSmsCount: 2, codeSmsAt: minsAgo(60) }, now)).toBe("limit-reached");
  });

  it("hashes customer keys as lowercase sha-256 hex", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
