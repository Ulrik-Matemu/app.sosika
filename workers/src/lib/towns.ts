/**
 * Towns Sosika works in (`system_settings/delivery_towns`, edited by the owner).
 * A trip is priced only when both ends are inside the same open town.
 */
import { straightKm, type Point } from "./deliveryPricing";

export type TownStatus = "closed" | "interest" | "open";

export interface Town {
  id: string;
  name: string;
  region: string;
  centre: Point;
  radiusKm: number;
  status: TownStatus;
  /** Petrol price per litre by effective month, see fuelFor(). */
  fuel: unknown;
}

export function parseTowns(doc: Record<string, unknown> | null): Town[] {
  const towns = (doc?.towns && typeof doc.towns === "object" ? doc.towns : {}) as Record<string, Record<string, unknown>>;
  return Object.entries(towns).flatMap(([id, t]) => {
    const c = (t?.centre || {}) as Record<string, unknown>;
    const radiusKm = Number(t?.radiusKm);
    if (!t || typeof c.lat !== "number" || typeof c.lng !== "number" || !(radiusKm > 0 && radiusKm <= 100)) return [];
    // Anything unrecognised is closed: a typo must never open a town.
    const status: TownStatus = t.status === "open" || t.status === "interest" ? t.status : "closed";
    return [{ id, name: String(t.name || id), region: String(t.region || ""), centre: { lat: c.lat, lng: c.lng }, radiusKm, status, fuel: t.fuel }];
  });
}

/** Towns containing the point: open ones first, then by nearest centre. */
export function townsAt(point: Point, towns: Town[]): Town[] {
  return towns
    .filter((t) => straightKm(point, t.centre) <= t.radiusKm)
    .sort((a, b) => Number(b.status === "open") - Number(a.status === "open") || straightKm(point, a.centre) - straightKm(point, b.centre));
}

export type TripTown =
  | { ok: true; town: Town }
  | { ok: false; reason: "outside-towns" | "town-not-open" | "different-towns"; town: Town | null };

export function resolveTrip(pickup: Point, dropoff: Point, towns: Town[]): TripTown {
  const from = townsAt(pickup, towns);
  const to = townsAt(dropoff, towns);
  const both = from.filter((t) => to.some((u) => u.id === t.id));
  if (both[0]?.status === "open") return { ok: true, town: both[0] };
  if (both[0]) return { ok: false, reason: "town-not-open", town: both[0] };
  if (from[0] && from[0].status !== "open") return { ok: false, reason: "town-not-open", town: from[0] };
  if (from[0] && to[0]) return { ok: false, reason: "different-towns", town: from[0] };
  return { ok: false, reason: "outside-towns", town: from[0] ?? null };
}
