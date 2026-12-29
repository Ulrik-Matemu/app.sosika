/** Input checks for the public delivery routes. Errors are the stable codes in deliveryErrors.ts. */
import { fail } from "./deliveryErrors";
import { normalizePhone } from "./phone";
import { cleanLine } from "./smsText";

type Body = Record<string, unknown>;

/** Mainland and the islands, with a small margin. */
const TANZANIA = { lat: [-11.8, -0.9], lng: [29.3, 40.6] } as const;

export const LOCATION_SOURCES = ["search", "pin", "current", "receiver_link"] as const;
export const ITEM_TYPES = ["documents", "parcel", "food", "clothing", "electronics", "other"] as const;
export const ITEM_SIZES = ["small", "medium"] as const;
export const LANGS = ["sw", "en"] as const;
export type Lang = (typeof LANGS)[number];

export interface Place {
  lat: number;
  lng: number;
  source: (typeof LOCATION_SOURCES)[number];
  landmark: string;
}

const object = (v: unknown, field: string): Body => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw fail("missing-field", field);
  return v as Body;
};

export const oneOf = <T extends string>(v: unknown, allowed: readonly T[], field: string): T => {
  if (!allowed.includes(v as T)) throw fail("invalid-field", field);
  return v as T;
};

/** Swahili unless the app says otherwise. */
export const parseLang = (v: unknown): Lang => (v === undefined || v === null || v === "" ? "sw" : oneOf(v, LANGS, "lang"));

export function parsePlace(v: unknown, field: string, sources: readonly Place["source"][] = LOCATION_SOURCES): Place {
  const p = object(v, field);
  const { lat, lng } = p;
  if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw fail("location-missing", field);
  }
  if (lat < TANZANIA.lat[0] || lat > TANZANIA.lat[1] || lng < TANZANIA.lng[0] || lng > TANZANIA.lng[1]) {
    throw fail("location-outside-tanzania", field);
  }
  return { lat, lng, source: oneOf(p.source, sources, `${field}.source`), landmark: cleanLine(p.landmark, 120) };
}

export function parsePhone(v: unknown, field: string): string {
  const digits = typeof v === "string" ? normalizePhone(v).replace("+", "") : "";
  if (!/^255[67]\d{8}$/.test(digits)) throw fail("phone-invalid", field);
  return digits;
}

export function parsePerson(v: unknown, field: string): { name: string; phone: string } {
  const p = object(v, field);
  return { name: cleanLine(p.name, 60), phone: parsePhone(p.phone, field) };
}

export function parseKey(v: unknown): string {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(v)) throw fail("invalid-field", "idempotencyKey");
  return v;
}

/** Anything about price or place comes from the quote. A request that sends it is refused. */
const QUOTE_ONLY_FIELDS = ["fee", "price", "sosikaFee", "riderFee", "pricing", "distanceKm", "roadKm", "townId", "status"];

/** `live` false (INTEREST_ONLY): nothing gets delivered, so the receiver's details are neither needed nor kept. */
export function parseRequest(body: Body, maxValueTzs: number, live: boolean) {
  const sent = QUOTE_ONLY_FIELDS.filter((f) => f in body);
  for (const side of ["pickup", "dropoff"]) {
    const extra = body[side] === undefined ? [] : Object.keys(object(body[side], side)).filter((k) => k !== "landmark");
    sent.push(...extra.map((k) => `${side}.${k}`));
  }
  if (sent.length > 0) throw fail("quote-only-fields", sent.join(","));

  if (typeof body.quoteId !== "string" || !/^[a-f0-9]{32}$/.test(body.quoteId)) throw fail("invalid-field", "quoteId");
  const item = object(body.item, "item");
  const declaredValue = item.declaredValue;
  if (typeof declaredValue !== "number" || !Number.isInteger(declaredValue) || declaredValue < 0) throw fail("value-invalid", "item.declaredValue");
  if (declaredValue > maxValueTzs) throw fail("value-too-high", "item.declaredValue");
  if (body.acceptedBannedItems !== true) throw fail("banned-items-not-confirmed");

  const landmark = (side: string) => cleanLine((body[side] as Body | undefined)?.landmark, 120);
  return {
    quoteId: body.quoteId,
    idempotencyKey: parseKey(body.idempotencyKey),
    lang: parseLang(body.lang),
    sender: parsePerson(body.sender, "sender"),
    receiver: live ? parsePerson(body.receiver, "receiver") : null,
    item: {
      type: oneOf(item.type, ITEM_TYPES, "item.type"),
      size: oneOf(item.size, ITEM_SIZES, "item.size"),
      declaredValue,
      note: cleanLine(item.note, 200),
    },
    feePayer: oneOf(body.feePayer, ["sender", "receiver"] as const, "feePayer"),
    landmarks: { pickup: landmark("pickup"), dropoff: landmark("dropoff") },
  };
}
