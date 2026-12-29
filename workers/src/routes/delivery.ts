/**
 * Public item-delivery routes. All three refuse, and write nothing, while the
 * mode is OFF (the default).
 *
 *   POST /delivery/quote    {pickup, dropoff}  price for a trip, held 15 minutes
 *   POST /delivery/request  {quoteId, idempotencyKey, sender, receiver, item,
 *                            feePayer, acceptedBannedItems, turnstileToken}
 *   POST /delivery/interest {name?, phone, pickup, turnstileToken}  "tell me when you launch here"
 *
 * The browser never touches the delivery collections (firestore.rules), and the
 * price and places of a request are only ever read from its stored quote.
 */
import { Hono, type Context } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { HttpError, failedPrecondition, notFound, permissionDenied, unauthenticated } from "../lib/errors";
import { limitFor, loadDeliveryConfig, type DeliveryConfig } from "../lib/deliveryConfig";
import { eatDay } from "../lib/metrics";
import { fuelFor, priceForRoadKm, straightKm } from "../lib/deliveryPricing";
import { resolveTrip, townsAt } from "../lib/towns";
import { parsePerson, parsePlace, parseRequest, type Place } from "../lib/deliveryValidate";
import { verifyTurnstile } from "../lib/turnstile";
import { verifyFirebaseIdToken } from "../lib/verifyIdToken";
import { capture } from "../lib/posthogCapture";

type App = { Bindings: Env; Variables: Variables };
type Ctx = Context<App>;
type Doc = Record<string, unknown>;

export const QUOTE_TTL_MS = 15 * 60_000;
/** No 0/O or 1/I: people read these out on the phone. */
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export const deliveryRoutes = new Hono<App>();

const body = async (c: Ctx) => (await c.req.json<Doc>().catch(() => ({}))) as Doc;

async function openConfig(c: Ctx): Promise<DeliveryConfig> {
  const config = await loadDeliveryConfig(dbFor(c.env));
  if (config.mode === "OFF") throw failedPrecondition("Item delivery isn't available yet.");
  return config;
}

const hex = (bytes: ArrayBuffer | Uint8Array) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const randomCode = () => [...random(6)].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
/** 4 digits, without the bias of a plain modulo. */
function randomPin(): string {
  const [n] = crypto.getRandomValues(new Uint32Array(1));
  return n >= 4_294_960_000 ? randomPin() : String(n % 10_000).padStart(4, "0");
}

deliveryRoutes.post("/delivery/quote", async (c) => {
  const config = await openConfig(c);
  const b = await body(c);
  const pickup = parsePlace(b.pickup, "Pickup");
  const dropoff = parsePlace(b.dropoff, "Drop-off");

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

/** In LIVE the sender must have proved the phone number. One-time codes arrive in phase 8. */
async function requireVerifiedPhone(c: Ctx, phone: string): Promise<void> {
  const authz = c.req.header("Authorization") || "";
  if (!authz.startsWith("Bearer ")) throw unauthenticated("Sign in with your phone number to send an item.");
  const user = await verifyFirebaseIdToken(authz.slice(7), c.env.FIREBASE_PROJECT_ID, c.env.FIREBASE_AUTH_EMULATOR_HOST).catch(() => {
    throw unauthenticated("Your sign-in has expired. Sign in again.");
  });
  if (user.imp) throw permissionDenied("That isn't available while you're logged in as someone else.");
  if (user.phone !== `+${phone}`) throw permissionDenied("Sign in with the same number you give as the sender.");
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

  const result = await db.runTransaction(async (tx) => {
    const existing = await tx.get(`deliveries/${id}`);
    if (existing) return { delivery: existing, created: false };

    const quote = await tx.get(`delivery_quotes/${input.quoteId}`);
    if (!quote) throw notFound("That price is no longer available. Get a new one.");
    if (quote.usedBy) throw failedPrecondition("That price has already been used. Get a new one.");
    if (!(new Date(String(quote.expiresAt)).getTime() > now.getTime())) throw failedPrecondition("That price has expired. Get a new one.");
    // The price stands, but a town closed since the quote takes no new trips.
    if (!config.towns.some((t) => t.id === quote.townId && t.status === "open")) throw failedPrecondition("We're not taking requests in this town right now.");

    const sentToday = Number((await tx.get(ratePath))?.count) || 0;
    const limit = limitFor(config.dailyRequestLimit, await tx.get(`delivery_trusted/${input.sender.phone}`));
    if (sentToday >= limit) throw new HttpError(429, "resource-exhausted", "That's the limit for today. Call us if you need more.");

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
      ...(input.receiver ? { receiver: input.receiver } : {}),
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
  const person = parsePerson({ name: b.name, phone: b.phone }, "Your");
  const pickup = parsePlace(b.pickup, "Pickup");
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
    pickup,
    createdAt: now,
  });
  return c.json({ saved: true, town: town ? { id: town.id, name: town.name } : null });
});
