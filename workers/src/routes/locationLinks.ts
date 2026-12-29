/**
 * The receiver link: the sender shares a one-time link, and the receiver puts
 * their own drop-off point on the map. Tokens and points travel in request
 * bodies only, never in an API URL.
 *
 *   POST /delivery/location-link         {senderName, itemType, lang, turnstileToken}  -> {token, senderKey}
 *   POST /delivery/location-link/open    {token, lang?}                                -> sender's first name, item type
 *   POST /delivery/location-link/answer  {token, lat, lng, source, landmark?, lang?}   once
 *   POST /delivery/location-link/status  {token, senderKey}                            has the receiver answered?
 *
 * The receiver learns nothing else: no phone, no pickup place. All four refuse
 * while the mode is OFF.
 */
import { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { fail } from "../lib/deliveryErrors";
import { body, hex, openConfig, random, sha256, type DeliveryCtx } from "../lib/deliveryHttp";
import { ITEM_TYPES, oneOf, parseLang, parsePlace, type Place } from "../lib/deliveryValidate";
import { findLink, linkPath, LINK_TTL_MS, TOKEN_RE } from "../lib/locationLinks";
import { verifyTurnstile } from "../lib/turnstile";
import { cleanLine } from "../lib/smsText";

export const locationLinkRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

const expired = (link: Record<string, unknown>, now: Date) => !(new Date(String(link.expiresAt)).getTime() > now.getTime());

function parseToken(v: unknown): string {
  if (typeof v !== "string" || !TOKEN_RE.test(v)) throw fail("link-not-found");
  return v;
}

/** The first word only, without digits, so a phone number typed as a name never reaches the receiver. */
function firstName(v: unknown): string {
  const name = cleanLine(v, 60).replace(/[0-9+]/g, "").trim().split(" ")[0].slice(0, 30);
  if (!name) throw fail("name-missing", "senderName");
  return name;
}

locationLinkRoutes.post("/delivery/location-link", async (c) => {
  await openConfig(c);
  const b = await body(c);
  const senderFirstName = firstName(b.senderName);
  const itemType = oneOf(b.itemType, ITEM_TYPES, "itemType");
  const senderLang = parseLang(b.lang);
  await verifyTurnstile(c.env, b.turnstileToken, c.req.header("cf-connecting-ip"));

  const token = hex(random(16));
  const senderKey = hex(random(16));
  const now = new Date();
  const expiresAt = new Date(now.getTime() + LINK_TTL_MS);
  const [collection, id] = (await linkPath(token)).split("/");
  await dbFor(c.env).createDoc(collection, { senderKeyHash: await sha256(senderKey), senderFirstName, itemType, senderLang, createdAt: now, expiresAt }, id);
  return c.json({ token, senderKey, expiresAt: expiresAt.toISOString() });
});

/** Opening and answering share their checks; both may record the receiver's language. */
async function withOpenLink(c: DeliveryCtx, b: Record<string, unknown>, write: (link: Record<string, unknown>, now: Date) => Record<string, unknown>) {
  const path = await linkPath(parseToken(b.token));
  const lang = b.lang === undefined ? null : parseLang(b.lang);
  const now = new Date();
  return dbFor(c.env).runTransaction(async (tx) => {
    const link = await tx.get(path);
    if (!link) throw fail("link-not-found");
    if (link.answeredAt) throw fail("link-used");
    if (expired(link, now)) throw fail("link-expired");
    const patch = { ...write(link, now), ...(lang ? { receiverLang: lang } : {}) };
    if (Object.keys(patch).length > 0) tx.set(path, patch);
    return link;
  });
}

locationLinkRoutes.post("/delivery/location-link/open", async (c) => {
  await openConfig(c);
  const link = await withOpenLink(c, await body(c), () => ({}));
  return c.json({ senderFirstName: link.senderFirstName, itemType: link.itemType });
});

locationLinkRoutes.post("/delivery/location-link/answer", async (c) => {
  await openConfig(c);
  const b = await body(c);
  const point = parsePlace(b, "location", ["current", "pin", "search"] as const);
  await withOpenLink(c, b, (_link, now) => ({ point, answeredAt: now }));
  return c.json({ success: true });
});

locationLinkRoutes.post("/delivery/location-link/status", async (c) => {
  await openConfig(c);
  const found = await findLink(dbFor(c.env), await body(c));
  if (!found?.ownedBySender) throw fail("link-not-found");
  const { doc } = found;
  if (!doc.answeredAt) return c.json({ status: expired(doc, new Date()) ? "expired" : "waiting" });
  const point = doc.point as Place;
  // Marked as coming from the link, ready to send back to /delivery/quote.
  return c.json({ status: "answered", point: { lat: point.lat, lng: point.lng, landmark: point.landmark, source: "receiver_link" } });
});
