/** Input checks for the public delivery routes. Each throws invalid-argument. */
import { invalidArgument } from "./errors";
import { normalizePhone } from "./phone";
import { cleanLine } from "./smsText";

type Body = Record<string, unknown>;

/** Mainland and the islands, with a small margin. */
const TANZANIA = { lat: [-11.8, -0.9], lng: [29.3, 40.6] } as const;

export const LOCATION_SOURCES = ["search", "pin", "current", "receiver_link"] as const;
export const ITEM_TYPES = ["documents", "parcel", "food", "clothing", "electronics", "other"] as const;
export const ITEM_SIZES = ["small", "medium"] as const;

export interface Place {
  lat: number;
  lng: number;
  source: (typeof LOCATION_SOURCES)[number];
  landmark: string;
}

const object = (v: unknown, what: string): Body => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw invalidArgument(`${what} is missing.`);
  return v as Body;
};

const oneOf = <T extends string>(v: unknown, allowed: readonly T[], what: string): T => {
  if (!allowed.includes(v as T)) throw invalidArgument(`${what} must be one of: ${allowed.join(", ")}.`);
  return v as T;
};

export function parsePlace(v: unknown, what: string): Place {
  const p = object(v, what);
  const { lat, lng } = p;
  if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw invalidArgument(`${what} needs a location on the map.`);
  }
  if (lat < TANZANIA.lat[0] || lat > TANZANIA.lat[1] || lng < TANZANIA.lng[0] || lng > TANZANIA.lng[1]) {
    throw invalidArgument(`${what} must be in Tanzania.`);
  }
  return { lat, lng, source: oneOf(p.source, LOCATION_SOURCES, `${what} source`), landmark: cleanLine(p.landmark, 120) };
}

export function parsePhone(v: unknown, what: string): string {
  const digits = typeof v === "string" ? normalizePhone(v).replace("+", "") : "";
  if (!/^255[67]\d{8}$/.test(digits)) throw invalidArgument(`${what}: enter a Tanzanian mobile number, e.g. 0712 345 678.`);
  return digits;
}

export function parsePerson(v: unknown, what: string): { name: string; phone: string } {
  const p = object(v, what);
  return { name: cleanLine(p.name, 60), phone: parsePhone(p.phone, `${what} phone`) };
}

export function parseKey(v: unknown): string {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(v)) throw invalidArgument("idempotencyKey must be 16 to 64 letters, digits, - or _.");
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
  if (sent.length > 0) throw invalidArgument(`These come from the quote and can't be sent: ${sent.join(", ")}.`);

  if (typeof body.quoteId !== "string" || !/^[a-f0-9]{32}$/.test(body.quoteId)) throw invalidArgument("A valid quoteId is required.");
  const item = object(body.item, "item");
  const declaredValue = item.declaredValue;
  if (typeof declaredValue !== "number" || !Number.isInteger(declaredValue) || declaredValue < 0) {
    throw invalidArgument("The item's value must be a whole number of shillings.");
  }
  if (declaredValue > maxValueTzs) throw invalidArgument(`We can't carry items worth more than TZS ${maxValueTzs.toLocaleString("en-US")}.`);
  if (body.acceptedBannedItems !== true) throw invalidArgument("Please confirm the item is not on the banned list.");

  const landmark = (side: string) => cleanLine((body[side] as Body | undefined)?.landmark, 120);
  return {
    quoteId: body.quoteId,
    idempotencyKey: parseKey(body.idempotencyKey),
    sender: parsePerson(body.sender, "Sender"),
    receiver: live ? parsePerson(body.receiver, "Receiver") : null,
    item: {
      type: oneOf(item.type, ITEM_TYPES, "Item type"),
      size: oneOf(item.size, ITEM_SIZES, "Item size"),
      declaredValue,
      note: cleanLine(item.note, 200),
    },
    feePayer: oneOf(body.feePayer, ["sender", "receiver"] as const, "Who pays"),
    landmarks: { pickup: landmark("pickup"), dropoff: landmark("dropoff") },
  };
}
