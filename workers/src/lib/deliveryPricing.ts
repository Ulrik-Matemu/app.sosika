/**
 * The delivery fee. Server only: nothing here ever takes a price, distance or
 * share from the client.
 *
 *   roadKm    = straight-line km x roadFactor
 *   fuel      = (roadKm + pickupKm) x petrolPrice / kmPerLitre
 *   riderCost = base + perKm x roadKm + fuel
 *   fee       = riderCost / (1 - sosikaShare), rounded UP to 100 TZS
 *
 * Sosika keeps fee x sosikaShare (rounded down to a whole shilling) and the
 * rider gets the rest, so rounding never costs the rider.
 */
export interface PricingConfig {
  base: number;
  perKm: number;
  pickupKm: number;
  kmPerLitre: number;
  sosikaShare: number;
  roadFactor: number;
  /** Longest trip, measured as roadKm. */
  maxTripKm: number;
}

export const DEFAULT_PRICING: PricingConfig = { base: 1000, perKm: 350, pickupKm: 1, kmPerLitre: 40, sosikaShare: 0.15, roadFactor: 1.3, maxTripKm: 20 };

/** Allowed ranges for the owner's edits. Outside them the default is used and admin is warned. */
const RANGES: Record<keyof PricingConfig, [number, number]> = {
  base: [0, 100_000],
  perKm: [0, 10_000],
  pickupKm: [0, 20],
  kmPerLitre: [5, 150],
  sosikaShare: [0, 0.5],
  roadFactor: [1, 3],
  maxTripKm: [1, 200],
};

export function parsePricing(raw: unknown): { pricing: PricingConfig; warnings: string[] } {
  const given = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pricing = { ...DEFAULT_PRICING };
  const warnings: string[] = [];
  for (const key of Object.keys(RANGES) as (keyof PricingConfig)[]) {
    if (given[key] === undefined) continue;
    const v = given[key];
    const [min, max] = RANGES[key];
    if (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max) pricing[key] = v;
    else warnings.push(`pricing-invalid:${key}`);
  }
  return { pricing, warnings };
}

export interface Point {
  lat: number;
  lng: number;
}

export function straightKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export interface Price {
  fee: number;
  sosikaFee: number;
  riderFee: number;
}

export function priceForRoadKm(roadKm: number, petrolPrice: number, p: PricingConfig): Price {
  const fuel = ((roadKm + p.pickupKm) * petrolPrice) / p.kmPerLitre;
  const riderCost = p.base + p.perKm * roadKm + fuel;
  // Trim floating-point dust first, so an exact 2400 stays 2400.
  const gross = Math.round((riderCost / (1 - p.sosikaShare)) * 1000) / 1000;
  const fee = Math.ceil(gross / 100) * 100;
  const sosikaFee = Math.floor(fee * p.sosikaShare + 1e-6);
  return { fee, sosikaFee, riderFee: fee - sosikaFee };
}

const PETROL_RANGE: [number, number] = [500, 20_000];
export const FUEL_STALE_DAYS = 35;

export interface Fuel {
  pricePerLitre: number;
  /** The "YYYY-MM" the price took effect. */
  month: string;
  warnings: string[];
}

/** "YYYY-MM" in Tanzania (UTC+3, no daylight saving). */
export const eatMonth = (now: Date) => new Date(now.getTime() + 3 * 3600_000).toISOString().slice(0, 7);

/**
 * The petrol price in force from a town's history (`{"2026-12": 3700}`): the
 * latest month that has started. Null if the town has never had a price.
 */
export function fuelFor(history: unknown, now: Date): Fuel | null {
  const current = eatMonth(now);
  const entries = Object.entries((history && typeof history === "object" ? history : {}) as Record<string, unknown>)
    .filter((e): e is [string, number] => /^\d{4}-(0[1-9]|1[0-2])$/.test(e[0]) && e[0] <= current && Number.isInteger(e[1]) && (e[1] as number) >= PETROL_RANGE[0] && (e[1] as number) <= PETROL_RANGE[1])
    .sort(([a], [b]) => a.localeCompare(b));
  const last = entries.at(-1);
  if (!last) return null;
  const [month, pricePerLitre] = last;
  const warnings: string[] = [];
  if (month < current) warnings.push("fuel-missing-this-month");
  const effective = Date.parse(`${month}-01T00:00:00+03:00`);
  if (now.getTime() - effective > FUEL_STALE_DAYS * 86_400_000) warnings.push("fuel-stale");
  return { pricePerLitre, month, warnings };
}
