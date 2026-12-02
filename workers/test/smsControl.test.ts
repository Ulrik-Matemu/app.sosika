import { describe, it, expect } from "vitest";
import { CATALOG, CATALOG_BY_ID, DEFAULT_TEMPLATES, renderTemplate, validateTemplate } from "../src/lib/smsCatalog";
import {
  DEFAULT_SMS_CONFIG,
  invalidateSmsConfig,
  isEnabled,
  loadSmsConfig,
  opsRecipients,
  parseSmsConfig,
  parseSmsConfigInput,
  templateFor,
  vendorTarget,
  type SmsConfig,
} from "../src/lib/smsConfig";
import {
  customerAcceptedSms,
  customerDeclinedSms,
  customerExpiredSms,
  opsAlertSms,
  opsExpiredSms,
  opsVendorSmsFailedSms,
  vendorLines,
  vendorPlacedSms,
  vendorReminderSms,
  type MenuInfo,
} from "../src/lib/orderMessages";
import { composePlacedMessages, vendorInfo, ADMIN_OPS_PHONE } from "../src/routes/orderNotifications";
import { smsForTransition } from "../src/lib/orderSideEffects";
import { nextExtraReminder } from "../src/scheduled/sweepOrders";
import { reserveRateSlots, sendOrderSmsOnce } from "../src/lib/orderSms";
import { changedMessages } from "../src/routes/adminSms";
import type { Actor, OrderStatus } from "../src/lib/orderMachine";
import type { Env } from "../src/lib/env";

type Doc = Record<string, unknown>;

function fakeDb(initial: Record<string, Doc> = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, { ...v }]));
  async function runTransaction<T>(fn: (tx: { get(p: string): Promise<Doc | null>; set(p: string, d: Doc): void }) => Promise<T>) {
    const writes: [string, Doc][] = [];
    const result = await fn({ get: async (p) => (store.has(p) ? structuredClone(store.get(p)!) : null), set: (p, d) => writes.push([p, d]) });
    for (const [p, d] of writes) store.set(p, { ...(store.get(p) || {}), ...d });
    return result;
  }
  return { store, runTransaction, getDoc: async (p: string) => (store.has(p) ? structuredClone(store.get(p)!) : null) };
}

const now = new Date("2026-11-30T09:00:00Z");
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
  totalAmount: 11500,
  cart: [
    { id: "m1", quantity: 2, vendor_id: "v1", price: 1 },
    { id: "m2", quantity: 1, vendor_id: "v1", price: 1 },
  ],
};
const vendor = vendorInfo("v1", { name: "Mama Pilau", phone: "0754000111", subscription: { tier: "free" } })!;
const links = { urls: new Map([["v1", LINK]]), menu };
const cfgWith = (over: Partial<SmsConfig>): SmsConfig => ({ ...DEFAULT_SMS_CONFIG, ...over });

describe("catalog", () => {
  it("every default template is valid for its own variables, GSM-7 and within its segment target", () => {
    for (const e of CATALOG) {
      const check = validateTemplate(e, e.default);
      expect(check.errors, e.id).toEqual([]);
      expect(check.warnings, e.id).toEqual([]);
    }
  });

  it("ids are unique; rider job messages are inert until dispatch exists, review messages are live", () => {
    expect(new Set(CATALOG.map((e) => e.id)).size).toBe(CATALOG.length);
    for (const id of ["rider_job_available.rider", "rider_assigned.rider"]) expect([id, CATALOG_BY_ID.get(id)!.wired, CATALOG_BY_ID.get(id)!.defaultEnabled]).toEqual([id, false, false]);
    for (const id of ["rider_approved.rider", "rider_rejected.rider", "rider_resubmit.rider"]) expect([id, CATALOG_BY_ID.get(id)!.wired, CATALOG_BY_ID.get(id)!.defaultEnabled]).toEqual([id, true, true]);
  });

  it("renders missing variables as empty and leaves unrelated braces alone", () => {
    expect(renderTemplate("a {{x}} b {{y}}", { x: 1 })).toBe("a 1 b ");
    expect(renderTemplate("{x} {{ y }}", {})).toBe("{x} {{ y }}");
  });
});

describe("default texts are byte-identical to the originals", () => {
  const dflt = DEFAULT_SMS_CONFIG;

  it("vendor and ops messages", () => {
    expect(vendorPlacedSms(ORDER_ID, order, vendorLines(order, "v1", menu), LINK)).toBe(
      `Oda mpya #XDHDI\n2x Chips Mayai, 1x Soda 500ml\nChakula TZS 9,000, Delivery\nMteja 0712345678\nJibu: ${LINK}`
    );
    expect(vendorReminderSms(ORDER_ID, LINK)).toBe(`Ukumbusho: oda #XDHDI bado inasubiri jibu lako.\nJibu: ${LINK}`);
    expect(opsAlertSms(ORDER_ID, order, "255754000111", 6, LINK)).toBe(`#XDHDI: Mama Pilau hajajibu dk 6. Simu 0754000111.\nJibu kwa niaba: ${LINK}`);
    expect(opsAlertSms(ORDER_ID, order, "", 6, LINK)).toContain("HAKUNA SIMU YA VENDOR.");
    expect(opsExpiredSms(ORDER_ID, order, 10)).toBe("#XDHDI imefutwa: Mama Pilau hakujibu dk 10. Mteja 0712345678 ameambiwa.");
    expect(opsVendorSmsFailedSms(ORDER_ID, order, "255754000111", LINK)).toBe(`#XDHDI: SMS kwa Mama Pilau HAIKUFIKA. Piga 0754000111.\nJibu kwa niaba: ${LINK}`);
    expect(opsVendorSmsFailedSms(ORDER_ID, order, "", "")).toBe("#XDHDI: SMS kwa Mama Pilau HAIKUFIKA. HAKUNA SIMU YA VENDOR.");
  });

  it("customer messages", () => {
    expect(customerAcceptedSms(ORDER_ID, order, 20)).toBe("Sosika: Mama Pilau amethibitisha oda yako #XDHDI. Itakuwa tayari baada ya dk ~20. Ahsante!");
    expect(customerAcceptedSms(ORDER_ID, { ...order, deliveryOption: "pickup" }, 15)).toContain("Unaweza kuichukua baada ya dk ~15.");
    expect(customerDeclinedSms(ORDER_ID, order, "sold_out")).toBe(
      "Samahani, Mama Pilau hawezi kupokea oda yako #XDHDI (chakula kimeisha). Hutatozwa chochote. Jaribu mgahawa mwingine kwenye Sosika."
    );
    expect(customerDeclinedSms(ORDER_ID, order, "other")).toContain("oda yako #XDHDI. Hutatozwa");
    expect(customerExpiredSms(ORDER_ID, order)).toBe("Samahani, Mama Pilau hakujibu kwa wakati, oda yako #XDHDI imefutwa. Hutatozwa chochote. Jaribu tena kwenye Sosika.");
  });

  it("the placed notice for every flow", () => {
    const names = new Map([["m1", "Chips Mayai"], ["m2", "Soda"]]);
    const cart = (o: Doc) => composePlacedMessages(ORDER_ID, o, [vendor], names, undefined, dflt);
    const legacy = cart(order);
    expect(legacy[0]).toMatchObject({ role: "admin", to: ADMIN_OPS_PHONE });
    expect(legacy[0].message).toBe(
      `New Sosika Order!\nOrder ID: ${ORDER_ID}\nVendor: Mama Pilau\nItems: 2x Chips Mayai, 1x Soda\nTotal: TZS 11,500\nCustomer: +255712345678\nLocation: Njiro`
    );
    expect(legacy[1].message).toBe(
      `Habari! Oda yako ya Sosika imepokelewa kwa ufanisi.\nOda ID: ${ORDER_ID}\nJumla: TZS 11,500\nTunakujulisha punde itakapothibitishwa. Ahsante!`
    );

    const withLinks = composePlacedMessages(ORDER_ID, order, [vendor], names, links, dflt);
    expect(withLinks[0].message).toContain(`Order ID: ${ORDER_ID} (#XDHDI)`);
    expect(withLinks[1].message).toBe("Habari! Oda yako ya Sosika #XDHDI imetumwa kwa Mama Pilau.\nJumla: TZS 11,500\nTutakujulisha kwa SMS wakiithibitisha. Ahsante!");

    const biryani = composePlacedMessages(ORDER_ID, { ...order, scheduledForDate: "2026-12-04" }, [vendor], names, undefined, dflt);
    expect(biryani[0].message.startsWith("New Friday Biryani Order!")).toBe(true);
    expect(biryani[1].message).toBe(`Habari! Oda yako ya Friday Biryani imepokelewa kwa ufanisi.\nOda ID: ${ORDER_ID}\nJumla: TZS 11,500\nTunaiandaa sasa hivi. Ahsante!`);
    const pre = composePlacedMessages(ORDER_ID, { ...order, scheduledForDate: "2026-12-04", isFridayPreOrder: true }, [vendor], names, undefined, dflt);
    expect(pre[0].message.startsWith("New Friday Biryani Pre-Order!")).toBe(true);
    expect(pre[1].message).toContain("Siku ya Delivery: Ijumaa (2026-12-04). Ahsante!");

    const premium = vendorInfo("v1", { name: "Mama Pilau", phone: "0754000111", subscription: { tier: "premium" } })!;
    const legacyVendor = composePlacedMessages(ORDER_ID, order, [premium], names, undefined, dflt).find((m) => m.role === "vendor")!;
    expect(legacyVendor.message).toBe(
      `Sosika: Mama Pilau unayo Oda Mpya!\nOda: ${ORDER_ID}\nBidhaa: 2x Chips Mayai, 1x Soda\nJumla: TZS 11,500\nMteja: +255712345678\nMahali: Njiro\nFungua Sosika Console kuthibitisha.`
    );
  });
});

describe("validateTemplate", () => {
  const entry = CATALOG_BY_ID.get("vendor_remind.vendor")!;
  it("accepts a reworded message that keeps the link", () => {
    const r = validateTemplate(entry, "Oda #{{code}} inasubiri. Bonyeza: {{link}}");
    expect(r.ok).toBe(true);
    expect(r.preview).toBe("Oda #A7K2Q inasubiri. Bonyeza: https://app.sosika.co.tz/v/Xk3fP9qL2a");
  });
  it("rejects what would break or cost a lot", () => {
    expect(validateTemplate(entry, "Oda #{{code}} inasubiri").errors[0]).toMatch(/must include \{\{link\}\}/);
    expect(validateTemplate(entry, "{{code}} {{link}} {{customerPhone}}").errors[0]).toMatch(/customerPhone/);
    expect(validateTemplate(entry, "{{code}} {{link}} {{broken").errors.join()).toMatch(/broken/);
    expect(validateTemplate(entry, "Oda {{code}} 😀 {{link}}").errors.join()).toMatch(/standard SMS alphabet/);
    expect(validateTemplate(entry, "   ").errors[0]).toMatch(/empty/);
    expect(validateTemplate(entry, `{{link}} ${"x".repeat(700)}`).errors.join()).toMatch(/under 600/);
  });
  it("warns when a typical message runs past its segment target", () => {
    const r = validateTemplate(entry, `{{code}} ${"habari ".repeat(30)} {{link}}`);
    expect(r.ok).toBe(true);
    expect(r.warnings[0]).toMatch(/SMS parts/);
  });
});

describe("parseSmsConfig (what's stored)", () => {
  it("defaults when nothing is stored", () => expect(parseSmsConfig(null)).toEqual(DEFAULT_SMS_CONFIG));

  it("drops anything invalid field by field instead of failing", () => {
    const cfg = parseSmsConfig({
      paused: "yes",
      routes: { "placed.ops": false, "nope.x": true, "accepted.customer": "no" },
      templates: { "vendor_remind.vendor": "no link here", "accepted.customer": "Sawa {{vendor}} #{{code}}" },
      opsPhones: ["0712345678", "garbage", "255712345678"],
      caps: { customer: 0, vendor: 12 },
      limits: { deliveryCodeMax: 99 },
      extraReminders: [8, 5],
      vendorOverrides: { v9: { mute: true, phone: "x" }, "bad id!": { mute: true } },
    });
    expect(cfg.paused).toBe(false);
    expect(cfg.routes).toEqual({ "placed.ops": false });
    expect(cfg.templates).toEqual({ "accepted.customer": "Sawa {{vendor}} #{{code}}" });
    expect(cfg.opsPhones).toEqual(["255712345678"]);
    expect(cfg.caps).toEqual({ customer: 5, admin: 40, vendor: 12, rider: 20 });
    expect(cfg.limits.deliveryCodeMax).toBe(2);
    expect(cfg.extraReminders).toEqual([]);
    expect(cfg.vendorOverrides).toEqual({ v9: { mute: true } });
  });

  it("caches for 30 seconds, falls back to defaults without a db, and survives a failed read", async () => {
    invalidateSmsConfig();
    const db = fakeDb({ "admin_config/sms": { paused: true } });
    expect((await loadSmsConfig(db, 1000)).paused).toBe(true);
    db.store.set("admin_config/sms", { paused: false });
    expect((await loadSmsConfig(db, 20_000)).paused).toBe(true);
    expect((await loadSmsConfig(db, 40_000)).paused).toBe(false);
    expect(await loadSmsConfig({ getDoc: async () => { throw new Error("down"); } }, 100_000)).toMatchObject({ paused: false });
    invalidateSmsConfig();
    expect(await loadSmsConfig({})).toEqual(DEFAULT_SMS_CONFIG);
  });
});

describe("parseSmsConfigInput (what the console submits)", () => {
  const good = {
    paused: false,
    dryRun: false,
    routes: { "cancelled.customer": true },
    templates: { "accepted.customer": "Sawa {{vendor}} #{{code}}. {{when}}", "declined.customer": DEFAULT_TEMPLATES["declined.customer"] },
    opsPhones: ["0712345678", "255712345678", "0787654321"],
    vendorOverrides: { v1: { mute: false, phone: "0754000111" } },
    caps: { customer: 5, admin: 40, vendor: 20, rider: 20 },
    extraReminders: [5],
    limits: { placedMaxAgeMin: 15, deliveryCodeMax: 2, deliveryCodeGapMin: 5 },
  };
  const timeouts = { remindMin: 3, alertOpsMin: 6, expireMin: 10 };

  it("stores only real differences and normalises phones", () => {
    const cfg = parseSmsConfigInput(good, timeouts);
    expect(cfg.templates).toEqual({ "accepted.customer": "Sawa {{vendor}} #{{code}}. {{when}}" }); // the default one is dropped
    expect(cfg.opsPhones).toEqual(["255712345678", "255787654321"]); // de-duplicated
    expect(cfg.vendorOverrides).toEqual({ v1: { phone: "255754000111" } });
    expect(cfg.extraReminders).toEqual([5]);
  });

  it("explains the first problem in plain words", () => {
    const bad = (patch: Doc) => () => parseSmsConfigInput({ ...good, ...patch }, timeouts);
    expect(bad({ routes: { "ghost.x": true } })).toThrow(/Unknown message/);
    expect(bad({ templates: { "vendor_remind.vendor": "no link" } })).toThrow(/Reminder to answer: It must include \{\{link\}\}/);
    expect(bad({ opsPhones: ["12345"] })).toThrow(/Tanzanian mobile/);
    expect(bad({ opsPhones: Array(6).fill("0712345678") })).toThrow(/up to 5/);
    expect(bad({ caps: { ...good.caps, vendor: 0 } })).toThrow(/Hourly limit for vendor/);
    expect(bad({ limits: { ...good.limits, deliveryCodeGapMin: 99 } })).toThrow(/gap/);
    expect(bad({ extraReminders: [2] })).toThrow(/after the first reminder/);
    expect(bad({ extraReminders: [10] })).toThrow(/before the order expires/);
    expect(bad({ extraReminders: [5, 4] })).toThrow(/increasing/);
    expect(bad({ extraReminders: [4, 5, 6] })).toThrow(/up to 2/);
    expect(bad({ paused: "no" })).toThrow(/paused/);
  });
});

describe("routing", () => {
  const names = new Map([["m1", "Chips Mayai"], ["m2", "Soda"]]);

  it("switches a message off, or sends ops to several people", () => {
    const off = composePlacedMessages(ORDER_ID, order, [vendor], names, links, cfgWith({ routes: { "placed.ops": false, "placed.customer.links": false } }));
    expect(off.map((m) => m.role)).toEqual(["vendor"]);
    const many = composePlacedMessages(ORDER_ID, order, [vendor], names, links, cfgWith({ opsPhones: ["255711111111", "255722222222"] }));
    expect(many.filter((m) => m.role === "admin").map((m) => m.to)).toEqual(["255711111111", "255722222222"]);
    expect(many.filter((m) => m.role === "admin" && m.bucket === "admin")).toHaveLength(2);
  });

  it("uses the owner's wording, with the same safe variables", () => {
    const cfg = cfgWith({ templates: { "placed.vendor.links": "ODA {{code}}: {{items}}. {{link}}" } });
    const v = composePlacedMessages(ORDER_ID, order, [vendor], names, links, cfg).find((m) => m.role === "vendor")!;
    expect(v.message).toBe(`ODA XDHDI: 2x Chips Mayai, 1x Soda 500ml. ${LINK}`);
  });

  it("mutes a vendor, or redirects them, and tells ops about a muted vendor", () => {
    const muted = composePlacedMessages(ORDER_ID, order, [vendor], names, links, cfgWith({ vendorOverrides: { v1: { mute: true } } }));
    expect(muted.some((m) => m.role === "vendor")).toBe(false);
    expect(muted[0].message).toContain(`HAKUNA SIMU: Mama Pilau. Jibu: ${LINK}`);
    const moved = composePlacedMessages(ORDER_ID, order, [vendor], names, links, cfgWith({ vendorOverrides: { v1: { phone: "255799999999" } } }));
    expect(moved.find((m) => m.role === "vendor")!.to).toBe("255799999999");
    expect(vendorTarget(DEFAULT_SMS_CONFIG, "v1", "0754000111")).toBe("255754000111");
    expect(vendorTarget(DEFAULT_SMS_CONFIG, "v1", "")).toBeNull();
  });

  it("falls back to the built-in ops number", () => {
    expect(opsRecipients(DEFAULT_SMS_CONFIG)).toEqual([ADMIN_OPS_PHONE]);
    expect(isEnabled(DEFAULT_SMS_CONFIG, "ready.customer")).toBe(false);
    expect(isEnabled(DEFAULT_SMS_CONFIG, "placed.ops")).toBe(true);
    expect(templateFor(DEFAULT_SMS_CONFIG, "placed.ops")).toBe(DEFAULT_TEMPLATES["placed.ops"]);
  });
});

describe("status-change SMS", () => {
  const base = { orderId: ORDER_ID, from: "preparing", actor: { kind: "admin", uid: "a" } as Actor, at: now };
  const on = (ids: string[]) => cfgWith({ routes: Object.fromEntries(ids.map((i) => [i, true])) });

  it("the newer customer updates are off until switched on", () => {
    for (const to of ["ready_for_pickup", "out_for_delivery", "delivered", "cancelled"] as OrderStatus[]) {
      expect(smsForTransition({ ...base, to, order }, 10)).toEqual([]);
    }
    const ready = smsForTransition({ ...base, to: "ready_for_pickup", order }, 10, on(["ready.customer"]));
    expect(ready).toEqual([{ key: "cust_ready", planned: [expect.objectContaining({ role: "customer", to: "255712345678" })] }]);
    expect(ready[0].planned[0].message).toBe("Sosika: oda yako #XDHDI kutoka Mama Pilau iko tayari. Itaelekea kwako hivi karibuni.");
    expect(smsForTransition({ ...base, to: "delivered", order }, 10, on(["delivered.customer"]))[0].key).toBe("cust_delivered");
    expect(smsForTransition({ ...base, to: "cancelled", order }, 10, on(["cancelled.customer"]))[0].planned[0].message).toContain("imefutwa");
  });

  it("can turn off an original message, and leaves them all out while vendor links are off", () => {
    const off = cfgWith({ routes: { "accepted.customer": false, "expired.ops": false } });
    expect(smsForTransition({ ...base, to: "preparing", order }, 10, off)[0].planned).toEqual([]);
    const exp = smsForTransition({ ...base, to: "expired", order }, 10, off);
    expect(exp.map((e) => [e.key, e.planned.length])).toEqual([["cust_expired", 1], ["ops_expired", 0]]);
    expect(smsForTransition({ ...base, to: "preparing", order }, 10, DEFAULT_SMS_CONFIG, false)).toEqual([]);
    // the newer ones don't depend on the vendor-links switch
    expect(smsForTransition({ ...base, to: "delivered", order }, 10, on(["delivered.customer"]), false)).toHaveLength(1);
  });

  it("sends the ops expiry notice to every ops number", () => {
    const exp = smsForTransition({ ...base, to: "expired", order }, 10, cfgWith({ opsPhones: ["255711111111", "255722222222"] }));
    expect(exp[1].planned.map((p) => p.to)).toEqual(["255711111111", "255722222222"]);
  });
});

describe("extra reminders", () => {
  const watched = (m: number, extraSent?: number) => ({ ...order, timestamp: minsAgo(m), sweepActive: true, sweepLevel: 1, ...(extraSent ? { extraReminders: extraSent } : {}) });
  it("sends each at its time, once, in order", () => {
    expect(nextExtraReminder(watched(4), now, [5, 8])).toBeNull();
    expect(nextExtraReminder(watched(5), now, [5, 8])).toBe(0);
    expect(nextExtraReminder(watched(6, 1), now, [5, 8])).toBeNull();
    expect(nextExtraReminder(watched(8, 1), now, [5, 8])).toBe(1);
    expect(nextExtraReminder(watched(9, 2), now, [5, 8])).toBeNull();
  });
  it("skips to the latest due one if the cron fell behind, and ignores unwatched orders", () => {
    expect(nextExtraReminder(watched(9), now, [5, 8])).toBe(1);
    expect(nextExtraReminder({ ...watched(6), status: "preparing" }, now, [5])).toBeNull();
    expect(nextExtraReminder({ ...watched(6), sweepActive: false }, now, [5])).toBeNull();
    expect(nextExtraReminder(watched(6), now, [])).toBeNull();
  });
});

describe("sending honours the console's switches", () => {
  const planned = [{ role: "customer" as const, to: "255712345678", bucket: "c_255712345678", message: "hello" }];
  const env = { SENDAFRICA_API_KEY: "key" } as Env;

  it("pause and dry run send nothing, and say why in the order's log", async () => {
    for (const [flag, error] of [["paused", "paused"], ["dryRun", "dry-run"]] as const) {
      invalidateSmsConfig();
      const db = fakeDb({ "admin_config/sms": { [flag]: true } });
      await sendOrderSmsOnce(env, db, "o1", "cust_accepted", planned, now);
      const entry = (db.store.get("order_notifications/o1")!.sms as Doc[])[0];
      expect(entry).toMatchObject({ ok: false, error, text: "hello" });
    }
    invalidateSmsConfig();
  });

  it("applies the owner's hourly limits, including a rider bucket", async () => {
    const tx = { get: async () => ({ count: 2 }), set: () => {} };
    const caps = { customer: 5, admin: 40, vendor: 20, rider: 2 };
    const out = await reserveRateSlots(tx, [{ role: "rider", to: "255700000000", bucket: "r_abc", message: "x" }], now, caps);
    expect(out).toEqual([]);
    expect(await reserveRateSlots(tx, [{ role: "rider", to: "255700000000", bucket: "r_abc", message: "x" }], now, { ...caps, rider: 3 })).toHaveLength(1);
  });
});

describe("audit summary", () => {
  it("lists what changed", () => {
    const after = parseSmsConfig({ paused: true, routes: { "placed.ops": false }, templates: { "accepted.customer": "Sawa {{vendor}} #{{code}}" } });
    expect(changedMessages(DEFAULT_SMS_CONFIG, after)).toEqual({ routes: ["placed.ops"], templates: ["accepted.customer"], other: ["paused"] });
  });
});
