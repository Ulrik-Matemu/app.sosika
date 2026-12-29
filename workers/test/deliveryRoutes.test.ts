import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/lib/env";

type Doc = Record<string, unknown>;

// In-memory Firestore. Values round-trip through JSON, so dates come back as strings, as from the real one.
const store = new Map<string, Doc>();
const copy = (d: Doc) => JSON.parse(JSON.stringify(d)) as Doc;
const merge = (path: string, data: Doc) => store.set(path, { ...(store.get(path) || {}), ...copy(data) });
const fakeDb = {
  getDoc: async (p: string) => (store.has(p) ? copy(store.get(p)!) : null),
  patchDoc: async (p: string, d: Doc) => void merge(p, d),
  createDoc: async (c: string, d: Doc, id: string) => {
    merge(`${c}/${id}`, d);
    return id;
  },
  deleteDoc: async (p: string) => void store.delete(p),
  // Only what the cleanup asks for: `field < date`, with a limit.
  runQuery: async (c: string, o: { where: { field: string; value: Date }[]; limit: number }) =>
    [...store.entries()]
      .filter(([p, d]) => p.startsWith(`${c}/`) && String(d[o.where[0].field]) < o.where[0].value.toISOString())
      .slice(0, o.limit)
      .map(([path, data]) => ({ path, id: path.split("/")[1], data })),
  runTransaction: async <T>(fn: (tx: { get(p: string): Promise<Doc | null>; set(p: string, d: Doc): void }) => Promise<T>) => {
    const writes: [string, Doc][] = [];
    const result = await fn({ get: fakeDb.getDoc, set: (p, d) => writes.push([p, d]) });
    for (const [p, d] of writes) merge(p, d);
    return result;
  },
};
vi.mock("../src/lib/db", () => ({ dbFor: () => fakeDb }));

let signedIn: { uid: string; phone?: string; imp?: string } | null = null;
vi.mock("../src/lib/verifyIdToken", () => ({
  verifyFirebaseIdToken: async () => {
    if (!signedIn) throw new Error("bad token");
    return { admin: false, ...signedIn };
  },
}));

import worker from "../src/index";
import { cleanupDeliveries } from "../src/scheduled/cleanupDeliveries";

const env = { FIREBASE_PROJECT_ID: "demo", TURNSTILE_SECRET: "s" } as unknown as Env;

let botCheckPasses = true;
let outside: string[] = [];
const NOW = new Date("2026-12-10T09:00:00Z");

/** A point `roadKm` by road due south of the town centre (road factor 1.3). */
const CENTRE = { lat: -3.3731, lng: 36.6942 };
const south = (roadKm: number) => ({ lat: CENTRE.lat - roadKm / 1.3 / 111.19493, lng: CENTRE.lng, source: "pin" });
const centre = { ...CENTRE, source: "search", landmark: "Blue gate" };

const setMode = (mode: string) => merge("system_settings/delivery", { mode });
const setTown = (patch: Doc = {}) =>
  store.set("system_settings/delivery_towns", {
    towns: { arusha: { name: "Arusha", region: "Arusha", centre: CENTRE, radiusKm: 30, status: "open", fuel: { "2026-12": 3700 }, ...patch } },
  });

beforeEach(() => {
  store.clear();
  setMode("INTEREST_ONLY");
  setTown();
  signedIn = null;
  botCheckPasses = true;
  outside = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", async (url: string) => {
    outside.push(String(url));
    return new Response(JSON.stringify({ success: botCheckPasses }));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function post(path: string, body: Doc, headers: Record<string, string> = {}, e: Env = env) {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;
  const res = await worker.fetch(new Request(`https://api.test${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }), e, ctx);
  await Promise.all(pending);
  return { status: res.status, body: (await res.json()) as Doc };
}

const quote = (roadKm = 6) => post("/delivery/quote", { pickup: centre, dropoff: south(roadKm) });

const order = (quoteId: unknown, patch: Doc = {}) => ({
  quoteId,
  idempotencyKey: "key-0000000000000001",
  sender: { name: "Asha", phone: "0712 345 678" },
  receiver: { name: "Juma", phone: "0754 000 111" },
  item: { type: "parcel", size: "small", declaredValue: 20000, note: "Handle with care" },
  feePayer: "sender",
  acceptedBannedItems: true,
  turnstileToken: "ok",
  ...patch,
});

const docs = (collection: string) => [...store.entries()].filter(([p]) => p.startsWith(`${collection}/`)).map(([, d]) => d);
const quoted = async (roadKm = 6) => (await quote(roadKm)).body.quoteId as string;

describe("mode OFF", () => {
  const everything = async () => [
    await quote(),
    await post("/delivery/request", order("a".repeat(32))),
    await post("/delivery/interest", { phone: "0712345678", pickup: centre, turnstileToken: "ok" }),
  ];

  it.each([["set to OFF", () => setMode("OFF")], ["never set", () => store.delete("system_settings/delivery")], ["misspelt", () => setMode("live")]])(
    "refuses everything and writes nothing when %s",
    async (_name, arrange) => {
      arrange();
      const before = JSON.stringify([...store]);
      for (const r of await everything()) expect(r.status).toBe(409);
      expect(JSON.stringify([...store])).toBe(before);
      expect(outside).toEqual([]);
    }
  );
});

describe("quote", () => {
  it.each([
    [2, 2400],
    [6, 4500],
    [11, 7100],
  ])("%i km costs %i", async (km, fee) => {
    const r = await quote(km);
    expect(r.body).toMatchObject({ serviceable: true, fee, distanceKm: km, town: { id: "arusha" } });
    expect(r.body).not.toHaveProperty("sosikaFee");
  });

  it("stores every input and lasts 15 minutes", async () => {
    const r = await quote(6);
    const stored = store.get(`delivery_quotes/${r.body.quoteId}`)!;
    expect(stored.pricing).toMatchObject({ base: 1000, perKm: 350, pickupKm: 1, kmPerLitre: 40, sosikaShare: 0.15, roadFactor: 1.3, maxTripKm: 20, petrolPrice: 3700, petrolMonth: "2026-12" });
    expect((stored.pricing as Doc).roadKm).toBeCloseTo(6, 3);
    expect(stored).toMatchObject({ fee: 4500, sosikaFee: 675, riderFee: 3825, warnings: [], townId: "arusha" });
    expect(r.body.expiresAt).toBe("2026-12-10T09:15:00.000Z");
  });

  it("allows 20 km and refuses more", async () => {
    expect((await quote(19.999)).body.serviceable).toBe(true);
    expect((await quote(20.01)).body).toMatchObject({ serviceable: false, reason: "trip-too-long" });
    merge("system_settings/delivery", { pricing: { maxTripKm: 30 } });
    expect((await quote(20.01)).body.serviceable).toBe(true);
  });

  it("gives no price without any petrol price, and warns when using an old one", async () => {
    setTown({ fuel: {} });
    expect((await quote()).body).toMatchObject({ serviceable: false, reason: "price-unavailable" });
    expect(docs("delivery_quotes")).toHaveLength(0);
    setTown({ fuel: { "2026-10": 3700 } });
    const r = await quote();
    expect(r.body.fee).toBe(4500);
    expect(store.get(`delivery_quotes/${r.body.quoteId}`)!.warnings).toEqual(["fuel-missing-this-month", "fuel-stale"]);
  });

  it.each(["closed", "interest"])("says which town is %s, without a price", async (status) => {
    setTown({ status });
    const r = await quote();
    expect(r.body).toEqual({ serviceable: false, reason: "town-not-open", town: { id: "arusha", name: "Arusha" } });
    expect(docs("delivery_quotes")).toHaveLength(0);
  });

  it("refuses places without real coordinates or outside Tanzania", async () => {
    for (const bad of [{ lat: "-3.3", lng: 36.6, source: "pin" }, { lat: 51.5, lng: -0.1, source: "pin" }, { ...CENTRE }, { landmark: "Clock tower" }]) {
      expect((await post("/delivery/quote", { pickup: bad, dropoff: south(2) })).status).toBe(400);
    }
  });
});

describe("request", () => {
  it("creates an interest record at the quoted price, with no PIN", async () => {
    const r = await post("/delivery/request", order(await quoted()));
    expect(r).toMatchObject({ status: 200, body: { success: true, status: "interest", fee: 4500 } });
    expect(Object.keys(r.body).sort()).toEqual(["code", "fee", "status", "success"]);
    const [d] = docs("deliveries");
    expect(d).toMatchObject({ fee: 4500, sosikaFee: 675, riderFee: 3825, townId: "arusha", pickup: { landmark: "Blue gate" }, sender: { phone: "255712345678" } });
    expect(docs("delivery_secrets")).toHaveLength(0);
  });

  it("in LIVE needs a sign-in for the sender's own number, and creates a PIN and tracking token", async () => {
    setMode("LIVE");
    const id = await quoted();
    const auth = { Authorization: "Bearer t" };
    expect((await post("/delivery/request", order(id))).status).toBe(401);
    expect((await post("/delivery/request", order(id), auth)).status).toBe(401); // unreadable token
    signedIn = { uid: "u", phone: "+255700000000" };
    expect((await post("/delivery/request", order(id), auth)).status).toBe(403);
    signedIn = { uid: "u", phone: "+255712345678", imp: "admin" };
    expect((await post("/delivery/request", order(id), auth)).status).toBe(403);
    expect(docs("deliveries")).toHaveLength(0);

    signedIn = { uid: "u", phone: "+255712345678" };
    const r = await post("/delivery/request", order(id), auth);
    expect(r.body).toMatchObject({ status: "requested" });
    const [secret] = docs("delivery_secrets");
    expect(secret.pin).toMatch(/^\d{4}$/);
    expect(secret.trackToken).toMatch(/^[a-f0-9]{32}$/);
    expect(store.has(`delivery_links/${secret.trackToken}`)).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain(String(secret.trackToken));
  });

  it("repeating a request returns the same delivery, even after the price expired", async () => {
    const id = await quoted();
    const first = await post("/delivery/request", order(id));
    vi.setSystemTime(new Date(NOW.getTime() + 3600_000));
    const again = await post("/delivery/request", order(id, { turnstileToken: "" }));
    expect(again.body).toEqual(first.body);
    expect(docs("deliveries")).toHaveLength(1);
    expect(docs("delivery_events")).toHaveLength(1);
    expect(docs("delivery_rate")[0].count).toBe(1);
  });

  it("the same key from another phone is a different request, and can't reuse the price", async () => {
    const id = await quoted();
    await post("/delivery/request", order(id));
    const other = await post("/delivery/request", order(id, { sender: { phone: "0765 111 222" } }));
    expect(other.status).toBe(409);
    expect(docs("deliveries")).toHaveLength(1);
  });

  it("refuses an expired price", async () => {
    const id = await quoted();
    vi.setSystemTime(new Date(NOW.getTime() + 15 * 60_000));
    expect((await post("/delivery/request", order(id))).status).toBe(409);
    expect(docs("deliveries")).toHaveLength(0);
  });

  it("refuses an unknown price, and any attempt to send one", async () => {
    const id = await quoted();
    expect((await post("/delivery/request", order("0".repeat(32)))).status).toBe(404);
    expect((await post("/delivery/request", order("../x"))).status).toBe(400);
    for (const patch of [{ fee: 100 }, { riderFee: 1 }, { pricing: {} }, { townId: "x" }, { pickup: { lat: -3.37 } }, { dropoff: { lng: 36 } }]) {
      expect((await post("/delivery/request", order(id, patch))).status).toBe(400);
    }
    expect(docs("deliveries")).toHaveLength(0);
  });

  it("keeps the quoted price when settings change, but not when the town closes", async () => {
    const id = await quoted();
    merge("system_settings/delivery", { pricing: { base: 9000 } });
    setTown({ fuel: { "2026-12": 9000 } });
    expect((await post("/delivery/request", order(id))).body.fee).toBe(4500);

    const second = await quoted();
    setTown({ status: "closed" });
    expect((await post("/delivery/request", order(second, { idempotencyKey: "key-0000000000000002" }))).status).toBe(409);
  });

  it("checks value, size, phones, the banned-items box and the bot check", async () => {
    const id = await quoted();
    const item = { type: "parcel", size: "small", declaredValue: 200_001 };
    for (const patch of [{ item }, { item: { ...item, declaredValue: 10.5 } }, { item: { ...item, declaredValue: 1, size: "huge" } }, { acceptedBannedItems: false }, { sender: { phone: "12345" } }, { feePayer: "nobody" }, { idempotencyKey: "short" }]) {
      expect((await post("/delivery/request", order(id, patch))).status).toBe(400);
    }
    botCheckPasses = false;
    expect((await post("/delivery/request", order(id))).status).toBe(403);
    expect((await post("/delivery/request", order(id), {}, { ...env, TURNSTILE_SECRET: "" })).status).toBe(503);
    expect(docs("deliveries")).toHaveLength(0);
  });

  let sent = 0;
  const send = async (patch: Doc = {}) => post("/delivery/request", order(await quoted(), { idempotencyKey: `key-${String(++sent).padStart(16, "0")}`, ...patch }));
  const sendTimes = async (n: number) => {
    for (let i = 0; i < n; i++) expect((await send()).status).toBe(200);
  };

  it("caps one phone at five a day unless the owner says otherwise", async () => {
    await sendTimes(5);
    expect((await send()).status).toBe(429);
    merge("system_settings/delivery", { dailyRequestLimit: 7 });
    await sendTimes(2);
    expect((await send()).status).toBe(429);
  });

  it.each([0, 51, 2.5, "9"])("ignores a daily limit of %j", async (dailyRequestLimit) => {
    merge("system_settings/delivery", { dailyRequestLimit });
    await sendTimes(5);
    expect((await send()).status).toBe(429);
  });

  it("gives a trusted number its own limit, and nobody else", async () => {
    merge("delivery_trusted/255712345678", { dailyLimit: 8 });
    await sendTimes(8);
    expect((await send()).status).toBe(429);
    merge("delivery_trusted/255712345678", { dailyLimit: null });
    await sendTimes(1); // listed without a number: the trusted default
    store.delete("delivery_trusted/255712345678");
    expect((await send()).status).toBe(429);
    expect((await send({ sender: { phone: "0765111222" } })).status).toBe(200);
  });

  it("starts a new day at midnight in Tanzania, not UTC", async () => {
    vi.setSystemTime(new Date("2026-12-10T20:30:00Z"));
    await sendTimes(5);
    expect((await send()).status).toBe(429);
    vi.setSystemTime(new Date("2026-12-10T21:01:00Z"));
    expect((await send()).status).toBe(200);
  });

  it("keeps nothing about the receiver while only collecting interest", async () => {
    for (const receiver of [undefined, { name: "Juma", phone: "0754000111" }, { phone: "junk" }]) {
      expect((await send({ receiver })).status).toBe(200);
    }
    for (const d of docs("deliveries")) expect(d).not.toHaveProperty("receiver");
    expect(JSON.stringify(docs("deliveries"))).not.toMatch(/Juma|754000111/);
    setMode("LIVE");
    signedIn = { uid: "u", phone: "+255712345678" };
    const live = await post("/delivery/request", order(await quoted(), { idempotencyKey: "key-live-000000000", receiver: undefined }), { Authorization: "Bearer t" });
    expect(live.status).toBe(400);
  });

  it("sends an analytics event with no personal data or ids", async () => {
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).includes("posthog")) bodies.push(String(init?.body));
      return new Response('{"success":true}');
    });
    const id = await quoted();
    await post("/delivery/request", order(id), {}, { ...env, POSTHOG_PROJECT_KEY: "phc_test" });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain("delivery_requested");
    for (const secret of ["712345678", "754000111", "Asha", "Juma", "Blue gate", "-3.37", id, String(docs("deliveries")[0].code)]) {
      expect(bodies[0]).not.toContain(secret);
    }
  });
});

describe("quote cleanup", () => {
  it("deletes quotes a day after they expire, used or not, and keeps the delivery's copy", async () => {
    const used = await quoted();
    await post("/delivery/request", order(used));
    await quote();
    const later = (hours: number) => new Date(NOW.getTime() + 15 * 60_000 + hours * 3600_000);
    expect(await cleanupDeliveries(env, later(23.9))).toBe(0);
    expect(await cleanupDeliveries(env, later(24.1))).toBe(2);
    expect(docs("delivery_quotes")).toHaveLength(0);
    expect(docs("deliveries")[0]).toMatchObject({ fee: 4500, pricing: { petrolPrice: 3700 } });
  });

  it("takes a small batch at a time", async () => {
    for (let i = 0; i < 25; i++) merge(`delivery_quotes/q${i}`, { expiresAt: "2026-12-01T00:00:00.000Z" });
    expect(await cleanupDeliveries(env, NOW)).toBe(20);
    expect(await cleanupDeliveries(env, NOW)).toBe(5);
  });
});

describe("interest", () => {
  const send = (patch: Doc = {}) => post("/delivery/interest", { name: "Neema", phone: "0712345678", pickup: centre, turnstileToken: "ok", ...patch });

  it("saves it with the town, once a day per number", async () => {
    setTown({ status: "interest" });
    expect((await send()).body).toEqual({ saved: true, town: { id: "arusha", name: "Arusha" } });
    await send();
    expect(docs("delivery_interest")).toHaveLength(1);
    expect(docs("delivery_interest")[0]).toMatchObject({ townId: "arusha", phone: "255712345678" });
  });

  it("saves it with no town when outside all of them", async () => {
    expect((await send({ pickup: { lat: -8, lng: 36, source: "current" } })).body).toEqual({ saved: true, town: null });
  });
});

describe("admin pricing status", () => {
  it("needs a signed-in admin", async () => {
    expect((await post("/admin/delivery/pricing-status", {})).status).toBe(401);
    signedIn = { uid: "u" };
    expect((await post("/admin/delivery/pricing-status", {}, { Authorization: "Bearer t" })).status).toBe(403);
  });
});
