import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/lib/env";

type Doc = Record<string, unknown>;

const store = new Map<string, Doc>();
const copy = (d: Doc) => JSON.parse(JSON.stringify(d)) as Doc;
const merge = (path: string, data: Doc) => store.set(path, { ...(store.get(path) || {}), ...copy(data) });
const under = (c: string) => [...store.entries()].filter(([p]) => p.startsWith(`${c}/`)).map(([path, data]) => ({ path, id: path.split("/")[1], data }));
const fakeDb = {
  getDoc: async (p: string) => (store.has(p) ? copy(store.get(p)!) : null),
  patchDoc: async (p: string, d: Doc) => void merge(p, d),
  createDoc: async (c: string, d: Doc, id?: string) => {
    merge(`${c}/${id ?? `auto${store.size}`}`, d);
    return id;
  },
  deleteDoc: async (p: string) => void store.delete(p),
  runQuery: async (c: string, o: { where?: { field: string; op: string; value: unknown }[]; limit: number }) =>
    under(c)
      .filter(({ data }) => (o.where ?? []).every((w) => (w.op === "<" ? String(data[w.field]) < (w.value as Date).toISOString() : data[w.field] === w.value)))
      .slice(0, o.limit),
  runTransaction: async <T>(fn: (tx: { get(p: string): Promise<Doc | null>; set(p: string, d: Doc): void }) => Promise<T>) => {
    const writes: [string, Doc][] = [];
    const result = await fn({ get: fakeDb.getDoc, set: (p, d) => writes.push([p, d]) });
    for (const [p, d] of writes) merge(p, d);
    return result;
  },
};
vi.mock("../src/lib/db", () => ({ dbFor: () => fakeDb }));

let signedIn: Doc | null = null;
vi.mock("../src/lib/verifyIdToken", () => ({
  verifyFirebaseIdToken: async () => {
    if (!signedIn) throw new Error("bad token");
    return signedIn;
  },
}));

import worker from "../src/index";
import { DELIVERY_ERRORS } from "../src/lib/deliveryErrors";
import { cleanupDeliveries, deleteOldInterest } from "../src/scheduled/cleanupDeliveries";

const env = { FIREBASE_PROJECT_ID: "demo", TURNSTILE_SECRET: "s" } as unknown as Env;
const NOW = new Date("2026-12-10T09:00:00Z");
const CENTRE = { lat: -3.3731, lng: 36.6942 };
let botCheckPasses = true;

const settings = (patch: Doc) => merge("system_settings/delivery", patch);

beforeEach(() => {
  store.clear();
  settings({ mode: "INTEREST_ONLY", riderInterestOpen: true, pricing: { base: 1234 }, dailyRequestLimit: 7 });
  const town = (name: string, status: string) => ({ name, region: name, centre: CENTRE, radiusKm: 10, status, fuel: { "2026-12": 3700 } });
  store.set("system_settings/delivery_towns", { towns: { a: town("Moshi", "open"), b: town("Arusha", "open"), c: town("Dodoma", "interest") } });
  merge("delivery_trusted/255712345678", { dailyLimit: 99 });
  signedIn = null;
  botCheckPasses = true;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ success: botCheckPasses })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function call(path: string, body?: Doc, headers: Record<string, string> = {}) {
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const init = body ? { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) } : {};
  const res = await worker.fetch(new Request(`https://api.test${path}`, init), env, ctx);
  return { status: res.status, body: (await res.json()) as any };
}

const newLink = (patch: Doc = {}) => call("/delivery/location-link", { senderName: "Asha Mushi", itemType: "parcel", turnstileToken: "ok", ...patch });
const open = (token: unknown, patch: Doc = {}) => call("/delivery/location-link/open", { token, ...patch });
const answer = (token: unknown, patch: Doc = {}) => call("/delivery/location-link/answer", { token, lat: -3.39, lng: 36.69, source: "current", landmark: "Green door", ...patch });
const status = (link: Doc) => call("/delivery/location-link/status", { token: link.token, senderKey: link.senderKey });

describe("receiver link", () => {
  it("shows the receiver a first name and item type, and nothing else", async () => {
    const link = (await newLink({ senderName: "0712345678 Asha Mushi" })).body;
    expect((await open(link.token)).body).toEqual({ senderFirstName: "Asha", itemType: "parcel" });
    expect(JSON.stringify([...store])).not.toContain(link.token);
    expect(JSON.stringify([...store])).not.toContain(link.senderKey);
  });

  it("tells only the sender whether the receiver has answered", async () => {
    const link = (await newLink()).body;
    expect((await status(link)).body).toEqual({ status: "waiting" });
    expect((await answer(link.token)).body).toEqual({ success: true });
    expect((await status(link)).body).toEqual({ status: "answered", point: { lat: -3.39, lng: 36.69, landmark: "Green door", source: "receiver_link" } });
    for (const senderKey of [undefined, "0".repeat(32), link.token]) {
      expect((await status({ token: link.token, senderKey })).body.error).toBe("link-not-found");
    }
  });

  it("works once", async () => {
    const link = (await newLink()).body;
    await answer(link.token);
    expect((await answer(link.token, { lat: -3.5 })).body.error).toBe("link-used");
    expect((await open(link.token)).body.error).toBe("link-used");
    expect((await status(link)).body.point.lat).toBe(-3.39);
  });

  it("expires after an hour, and is deleted a day later", async () => {
    const link = (await newLink()).body;
    vi.setSystemTime(new Date(NOW.getTime() + 3600_000));
    expect((await open(link.token)).body.error).toBe("link-expired");
    expect((await answer(link.token)).body.error).toBe("link-expired");
    expect((await status(link)).body).toEqual({ status: "expired" });
    expect(await cleanupDeliveries(env, new Date(NOW.getTime() + 26 * 3600_000))).toBe(1);
    expect(under("delivery_location_links")).toHaveLength(0);
  });

  it("refuses bad input, bad tokens and failed bot checks", async () => {
    expect((await newLink({ senderName: "0712 345 678" })).body.error).toBe("name-missing");
    expect((await newLink({ itemType: "weapon" })).body).toMatchObject({ error: "invalid-field", field: "itemType" });
    const link = (await newLink()).body;
    expect((await open("../x")).status).toBe(404);
    expect((await open("0".repeat(32))).status).toBe(404);
    expect((await answer(link.token, { source: "receiver_link" })).status).toBe(400);
    expect((await answer(link.token, { lat: 51 })).body.error).toBe("location-outside-tanzania");
    botCheckPasses = false;
    expect((await newLink()).body.error).toBe("bot-check-failed");
  });

  it("is closed while the mode is OFF", async () => {
    const link = (await newLink()).body;
    settings({ mode: "OFF" });
    const before = JSON.stringify([...store]);
    for (const r of [await newLink(), await open(link.token), await answer(link.token), await status(link)]) expect(r.body.error).toBe("delivery-closed");
    expect(JSON.stringify([...store])).toBe(before);
  });
});

describe("rider interest", () => {
  const send = (patch: Doc = {}) => call("/rider-interest", { name: "Juma", phone: "0754 000 111", town: "  Kahama ", hasMotorcycle: true, hasLicence: false, turnstileToken: "ok", ...patch });

  it("is closed unless the owner opens it, whatever the mode", async () => {
    settings({ riderInterestOpen: false });
    expect((await send()).body.error).toBe("rider-form-closed");
    settings({ riderInterestOpen: "yes" });
    expect((await send()).status).toBe(409);
    expect(under("rider_interest")).toHaveLength(0);
    settings({ riderInterestOpen: true, mode: "OFF" });
    expect((await send()).body).toEqual({ saved: true });
  });

  it("keeps one record per phone and updates it", async () => {
    expect((await send()).body).toEqual({ saved: true });
    vi.setSystemTime(new Date(NOW.getTime() + 86_400_000));
    expect((await send({ phone: "+255754000111", town: "Geita", hasLicence: true, lang: "en" })).body).toEqual({ saved: true });
    const [r, ...rest] = under("rider_interest");
    expect(rest).toHaveLength(0);
    expect(r.data).toMatchObject({ town: "Geita", townKey: "geita", hasLicence: true, lang: "en", createdAt: NOW.toISOString() });
  });

  it("checks every field and the bot check", async () => {
    for (const patch of [{ name: "" }, { town: " " }, { phone: "123" }, { hasMotorcycle: "yes" }, { hasLicence: undefined }, { lang: "fr" }]) {
      expect((await send(patch)).status).toBe(400);
    }
    botCheckPasses = false;
    expect((await send()).status).toBe(403);
    expect(under("rider_interest")).toHaveLength(0);
  });
});

describe("public config", () => {
  it("gives the mode, card, maximum value and open town names, and nothing more", async () => {
    expect((await call("/delivery/config")).body).toEqual({ mode: "INTEREST_ONLY", sendItemCard: true, maxItemValueTzs: 200000, towns: ["Arusha", "Moshi"], riderForm: true });
  });

  it("hides everything while OFF, except the rider form's own switch", async () => {
    settings({ mode: "OFF" });
    expect((await call("/delivery/config")).body).toEqual({ mode: "OFF", sendItemCard: false, maxItemValueTzs: null, towns: [], riderForm: true });
  });
});

describe("language", () => {
  const point = { ...CENTRE, source: "pin" };
  const quote = async () => (await call("/delivery/quote", { pickup: point, dropoff: { ...point, lat: -3.39 } })).body.quoteId;
  const order = async (patch: Doc = {}, headers: Record<string, string> = {}) =>
    call("/delivery/request", { quoteId: await quote(), idempotencyKey: "key-0000000000000001", sender: { phone: "0712345678" }, receiver: { phone: "0754000111" }, item: { type: "parcel", size: "small", declaredValue: 1 }, feePayer: "sender", acceptedBannedItems: true, turnstileToken: "ok", ...patch }, headers);
  const delivery = () => under("deliveries")[0].data;

  it.each([
    [undefined, "sw"],
    ["en", "en"],
  ])("lang %s is stored as %s on a request and on interest", async (lang, stored) => {
    await order({ lang });
    await call("/delivery/interest", { phone: "0712345678", pickup: point, turnstileToken: "ok", lang });
    expect(delivery().lang).toBe(stored);
    expect(under("delivery_interest")[0].data.lang).toBe(stored);
  });

  it("refuses a language we don't have", async () => {
    expect((await order({ lang: "fr" })).body).toMatchObject({ error: "invalid-field", field: "lang" });
  });

  it("gives the receiver the language they used on the link, but only for the sender's own link", async () => {
    settings({ mode: "LIVE" });
    signedIn = { uid: "u", phone: "+255712345678" };
    const auth = { Authorization: "Bearer t" };
    const link = (await newLink({ lang: "sw" })).body;
    await open(link.token, { lang: "en" });
    await order({ locationLink: { token: link.token, senderKey: link.senderKey } }, auth);
    expect(delivery()).toMatchObject({ lang: "sw", receiverLang: "en" });
    store.delete(under("deliveries")[0].path);
    await order({ idempotencyKey: "key-0000000000000002", locationLink: { token: link.token, senderKey: "0".repeat(32) } }, auth);
    expect(delivery().receiverLang).toBe("sw");
  });

  it("answers errors with a code from the published list", async () => {
    const r = await order({ quoteId: "0".repeat(32) });
    expect(r.body.error).toBe("quote-not-found");
    expect(Object.keys(DELIVERY_ERRORS)).toContain(r.body.error);
    expect((await order({ sender: { phone: "1" } })).body).toMatchObject({ error: "phone-invalid", field: "sender" });
  });
});

describe("twelve-month retention", () => {
  const old = "2025-12-10T08:59:00.000Z";
  const kept = "2025-12-10T09:01:00.000Z";

  it("deletes old interest of every kind, and nothing newer", async () => {
    for (const [name, at] of [["old", old], ["kept", kept]]) {
      merge(`rider_interest/${name}`, { createdAt: "2024-01-01T00:00:00.000Z", updatedAt: at });
      merge(`delivery_interest/${name}`, { createdAt: at });
      merge(`deliveries/${name}`, { status: "interest", createdAt: at });
      merge(`delivery_events/${name}_created`, { deliveryId: name });
    }
    expect(await deleteOldInterest(env, NOW)).toBe(3);
    for (const c of ["rider_interest", "delivery_interest", "deliveries", "delivery_events"]) {
      expect(under(c).map((d) => d.id.replace("_created", ""))).toEqual(["kept"]);
    }
  });

  it("never touches a real delivery, however old", async () => {
    for (const status of ["requested", "delivered", "cancelled", "failed"]) {
      merge(`deliveries/${status}`, { status, createdAt: "2020-01-01T00:00:00.000Z" });
      merge(`delivery_events/${status}_created`, { deliveryId: status });
    }
    expect(await deleteOldInterest(env, NOW)).toBe(0);
    expect(under("deliveries")).toHaveLength(4);
    expect(under("delivery_events")).toHaveLength(4);
  });

  it("works in small batches", async () => {
    for (let i = 0; i < 8; i++) merge(`delivery_interest/${i}`, { createdAt: old });
    expect(await deleteOldInterest(env, NOW)).toBe(5);
    expect(await deleteOldInterest(env, NOW)).toBe(3);
  });
});

describe("admin lists", () => {
  const interest = () => {
    merge("delivery_interest/1", { phone: "255700000001", townName: "Dodoma", createdAt: "2026-12-01T00:00:00Z", pickup: CENTRE });
    merge("delivery_interest/2", { phone: "255700000001", townName: "Dodoma", createdAt: "2026-12-02T00:00:00Z" });
    merge("delivery_interest/3", { phone: "255700000002", townName: null, createdAt: "2026-12-03T00:00:00Z" });
    merge("deliveries/1", { status: "interest", townName: "Arusha", sender: { name: "Asha", phone: "255700000003" }, item: { type: "food" }, fee: 2400, createdAt: "2026-12-04T00:00:00Z" });
    merge("deliveries/2", { status: "requested", townName: "Arusha", sender: { phone: "255700000009" }, item: {} });
    merge("rider_interest/1", { phone: "255700000004", town: "Kahama", townKey: "kahama", hasMotorcycle: true, hasLicence: false });
    merge("rider_interest/2", { phone: "255700000005", town: "KAHAMA", townKey: "kahama", hasMotorcycle: true, hasLicence: true });
  };
  const get = (path: string, role: string) => {
    signedIn = { uid: "a", admin: true, role };
    return call(path, {}, { Authorization: "Bearer t" });
  };

  it("gives a viewer counts only", async () => {
    interest();
    const items = (await get("/admin/delivery/interest-overview", "viewer")).body;
    expect(items).toEqual({ people: 3, truncated: false, byTown: expect.arrayContaining([{ town: "Dodoma", people: 1 }, { town: null, people: 1 }, { town: "Arusha", people: 1 }]) });
    const riders = (await get("/admin/delivery/rider-interest-overview", "viewer")).body;
    expect(riders).toEqual({ people: 2, truncated: false, byTown: [{ town: "Kahama", people: 2, withMotorcycle: 2, withLicence: 1 }] });
    expect(JSON.stringify([items, riders])).not.toContain("2557");
    expect(under("admin_audit")).toHaveLength(0);
  });

  it.each(["support", "owner"])("gives %s the numbers too, and records that they looked", async (role) => {
    interest();
    const items = (await get("/admin/delivery/interest-overview", role)).body;
    expect(items.rows.map((r: Doc) => r.phone)).toEqual(["255700000003", "255700000002", "255700000001", "255700000001"]);
    expect(items.total).toBe(4);
    expect(JSON.stringify(items.rows)).not.toContain("lat");
    expect((await get("/admin/delivery/rider-interest-overview", role)).body.rows).toHaveLength(2);
    expect(under("admin_audit")).toHaveLength(2);
  });

  it("is closed to everyone else", async () => {
    signedIn = { uid: "u", admin: false };
    for (const path of ["/admin/delivery/interest-overview", "/admin/delivery/rider-interest-overview"]) {
      expect((await call(path, {}, { Authorization: "Bearer t" })).status).toBe(403);
    }
  });
});
