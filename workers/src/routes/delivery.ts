/**
 * Public item-delivery routes. The POSTs refuse, and write nothing, while the
 * mode is OFF (the default).
 *
 *   GET  /delivery/config   mode, whether to show "Send an item", maximum value, open towns
 *   POST /delivery/quote    {pickup, dropoff}  price for a trip, held 15 minutes
 *   POST /delivery/request  {quoteId, idempotencyKey, sender, receiver, item,
 *                            feePayer, acceptedBannedItems, turnstileToken}
 *   POST /delivery/interest {name?, phone, pickup, turnstileToken}  "tell me when you launch here"
 *
 * The browser never touches the delivery collections (firestore.rules), and the
 * price and places of a request are only ever read from its stored quote.
 */
import { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { fail } from "../lib/deliveryErrors";
import { body, hex, openConfig, random, sha256, type DeliveryCtx } from "../lib/deliveryHttp";
import { limitFor, loadDeliveryConfig } from "../lib/deliveryConfig";
import { eatDay } from "../lib/metrics";
import { fuelFor, priceForRoadKm, straightKm } from "../lib/deliveryPricing";
import { resolveTrip, townsAt } from "../lib/towns";
import { parseLang, parsePerson, parsePlace, parseRequest, type Lang, type Place } from "../lib/deliveryValidate";
import { verifyTurnstile } from "../lib/turnstile";
import { verifyFirebaseIdToken } from "../lib/verifyIdToken";
import { capture } from "../lib/posthogCapture";
import { findLink } from "../lib/locationLinks";

type App = { Bindings: Env; Variables: Variables };
type Doc = Record<string, unknown>;

export const QUOTE_TTL_MS = 15 * 60_000;
/** No 0/O or 1/I: people read these out on the phone. */
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export const deliveryRoutes = new Hono<App>();

const randomCode = () => [...random(6)].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
/** 4 digits, without the bias of a plain modulo. */
function randomPin(): string {
  const [n] = crypto.getRandomValues(new Uint32Array(1));
  return n >= 4_294_960_000 ? randomPin() : String(n % 10_000).padStart(4, "0");
}

/** What the app needs to draw its screens. No prices, limits or numbers. */
deliveryRoutes.get("/delivery/config", async (c) => {
  const config = await loadDeliveryConfig(dbFor(c.env));
  const open = config.mode !== "OFF";
  return c.json({
    mode: config.mode,
    sendItemCard: open,
    maxItemValueTzs: open ? config.maxValueTzs : null,
    towns: open ? config.towns.filter((t) => t.status === "open").map((t) => t.name).sort() : [],
    riderForm: config.riderInterestOpen,
  });
});

deliveryRoutes.post("/delivery/quote", async (c) => {
  const config = await openConfig(c);
  const b = await body(c);
  const pickup = parsePlace(b.pickup, "pickup");
  const dropoff = parsePlace(b.dropoff, "dropoff");

  const trip = resolveTrip(pickup, dropoff, config.towns);
  const no = (reason: string, town: { id: string; name: string } | null) => c.json({ serviceable: false, reason, town: town && { id: town.id, name: town.name } });
  if (!trip.ok) return no(trip.reason, trip.town);

  const { pricing } = config;
  const straight = straightKm(pickup, dropoff);
  const roadKm = straight * pricing.roadFactor;
  if (roadKm > pricing.maxTripKm) return no("trip-too-long", trip.town);

  const now = new Date();
  const fuel = fuelFor(trip.town.fuel, now);
  if (!fuel) return no("price-unavailable", trip.town);

  const price = priceForRoadKm(roadKm, fuel.pricePerLitre, pricing);
  const quoteId = hex(random(16));
  const expiresAt = new Date(now.getTime() + QUOTE_TTL_MS);
  await dbFor(c.env).createDoc(
    "delivery_quotes",
    {
      townId: trip.town.id,
      townName: trip.town.name,
      pickup,
      dropoff,
      // Every input, so the price can be recomputed and explained later.
      pricing: { ...pricing, petrolPrice: fuel.pricePerLitre, petrolMonth: fuel.month, straightKm: straight, roadKm },
      warnings: [...config.warnings, ...fuel.warnings],
      ...price,
      createdAt: now,
      expiresAt,
    },
    quoteId
  );
  return c.json({
    serviceable: true,
    quoteId,
    fee: price.fee,
    distanceKm: Math.round(roadKm * 10) / 10,
    town: { id: trip.town.id, name: trip.town.name },
    expiresAt: expiresAt.toISOString(),
  });
});

/** The language the receiver used on the sender's location link, if there was one. */
async function receiverLanguage(c: DeliveryCtx, link: unknown): Promise<Lang | null> {
  const found = await findLink(dbFor(c.env), link);
  return found?.ownedBySender ? ((found.doc.receiverLang as Lang | undefined) ?? null) : null;
}

/** In LIVE the sender must have proved the phone number. One-time codes arrive in phase 8. */
async function requireVerifiedPhone(c: DeliveryCtx, phone: string): Promise<void> {
  const authz = c.req.header("Authorization") || "";
  if (!authz.startsWith("Bearer ")) throw fail("sign-in-required");
  const user = await verifyFirebaseIdToken(authz.slice(7), c.env.FIREBASE_PROJECT_ID, c.env.FIREBASE_AUTH_EMULATOR_HOST).catch(() => {
    throw fail("sign-in-expired");
  });
  if (user.imp) throw fail("impersonating");
  if (user.phone !== `+${phone}`) throw fail("phone-mismatch");
}

const reply = (d: Doc) => ({ success: true, code: String(d.code), status: String(d.status), fee: Number(d.fee) });

deliveryRoutes.post("/delivery/request", async (c) => {
  const config = await openConfig(c);
  const b = await body(c);
  const input = parseRequest(b, config.maxValueTzs, config.mode === "LIVE");
  const db = dbFor(c.env);

  // The id covers the key and the phone, so a retry finds its own delivery and nobody else's.
  const id = (await sha256(`${input.idempotencyKey}|${input.sender.phone}`)).slice(0, 40);
  const repeat = await db.getDoc(`deliveries/${id}`);
  // Answered before the bot check: its token works once, and a retry has already used it.
  if (repeat) return c.json(reply(repeat));

  const live = config.mode === "LIVE";
  if (live) await requireVerifiedPhone(c, input.sender.phone);
  await verifyTurnstile(c.env, b.turnstileToken, c.req.header("cf-connecting-ip"));

  const now = new Date();
  const senderKey = (await sha256(input.sender.phone)).slice(0, 32);
  const ratePath = `delivery_rate/r_${senderKey}_${eatDay(now)}`;
  const token = hex(random(16));
  const receiverLang = live ? ((await receiverLanguage(c, b.locationLink)) ?? input.lang) : null;

  const result = await db.runTransaction(async (tx) => {
    const existing = await tx.get(`deliveries/${id}`);
    if (existing) return { delivery: existing, created: false };

    const quote = await tx.get(`delivery_quotes/${input.quoteId}`);
    if (!quote) throw fail("quote-not-found");
    if (quote.usedBy) throw fail("quote-used");
    if (!(new Date(String(quote.expiresAt)).getTime() > now.getTime())) throw fail("quote-expired");
    // The price stands, but a town closed since the quote takes no new trips.
    if (!config.towns.some((t) => t.id === quote.townId && t.status === "open")) throw fail("town-closed");

    const sentToday = Number((await tx.get(ratePath))?.count) || 0;
    const limit = limitFor(config.dailyRequestLimit, await tx.get(`delivery_trusted/${input.sender.phone}`));
    if (sentToday >= limit) throw fail("daily-limit");

    const status = live ? "requested" : "interest";
    const delivery = {
      code: randomCode(),
      source: "public",
      status,
      townId: quote.townId,
      townName: quote.townName,
      pickup: { ...(quote.pickup as Place), landmark: input.landmarks.pickup || (quote.pickup as Place).landmark },
      dropoff: { ...(quote.dropoff as Place), landmark: input.landmarks.dropoff || (quote.dropoff as Place).landmark },
      sender: input.sender,
      lang: input.lang,
      ...(input.receiver ? { receiver: input.receiver, receiverLang } : {}),
      item: { ...input.item, hasPhoto: false },
      feePayer: input.feePayer,
      // Fixed here for good: nothing recalculates an accepted price.
      fee: quote.fee,
      sosikaFee: quote.sosikaFee,
      riderFee: quote.riderFee,
      pricing: quote.pricing,
      quoteId: input.quoteId,
      senderKey,
      createdAt: now,
    };
    tx.set(`deliveries/${id}`, delivery);
    tx.set(`delivery_quotes/${input.quoteId}`, { usedBy: id });
    tx.set(ratePath, { count: sentToday + 1, updatedAt: now });
    tx.set(`delivery_events/${id}_created`, { deliveryId: id, from: null, to: status, actor: { type: "sender" }, at: now });
    // Only a real request can be tracked or handed over.
    if (live) {
      tx.set(`delivery_secrets/${id}`, { pin: randomPin(), pinAttempts: 0, trackToken: token });
      tx.set(`delivery_links/${token}`, { deliveryId: id, createdAt: now, expiresAt: new Date(now.getTime() + 30 * 86_400_000) });
    }
    return { delivery, created: true };
  });

  if (result.created) {
    const event = capture(c.env, "delivery_requested", {
      source: "public",
      mode: config.mode,
      town: String(result.delivery.townName),
      fee: Number(result.delivery.fee),
      item_type: input.item.type,
      size: input.item.size,
    });
    try {
      c.executionCtx.waitUntil(event);
    } catch {
      await event; // no execution context (unit tests)
    }
  }
  return c.json(reply(result.delivery));
});

deliveryRoutes.post("/delivery/interest", async (c) => {
  const config = await openConfig(c);
  const b = await body(c);
  const person = parsePerson({ name: b.name, phone: b.phone }, "sender");
  const lang = parseLang(b.lang);
  const pickup = parsePlace(b.pickup, "pickup");
  await verifyTurnstile(c.env, b.turnstileToken, c.req.header("cf-connecting-ip"));

  const town = townsAt(pickup, config.towns)[0];
  const now = new Date();
  // One entry per number, town and day: asking again changes nothing new.
  const id = (await sha256(`${person.phone}|${town?.id ?? "none"}|${now.toISOString().slice(0, 10)}`)).slice(0, 40);
  await dbFor(c.env).patchDoc(`delivery_interest/${id}`, {
    name: person.name,
    phone: person.phone,
    townId: town?.id ?? null,
    townName: town?.name ?? null,
    lang,
    pickup,
    createdAt: now,
  });
  return c.json({ saved: true, town: town ? { id: town.id, name: town.name } : null });
});
