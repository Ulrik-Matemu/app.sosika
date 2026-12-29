import { describe, expect, it } from "vitest";
import { DEFAULT_PRICING, fuelFor, parsePricing, priceForRoadKm, straightKm } from "../src/lib/deliveryPricing";
import { parseTowns, resolveTrip } from "../src/lib/towns";

const price = (roadKm: number, petrol = 3700, p = DEFAULT_PRICING) => priceForRoadKm(roadKm, petrol, p);

describe("delivery fee", () => {
  it.each([
    [2, 2400],
    [6, 4500],
    [11, 7100],
  ])("petrol 3700, %i km by road costs %i", (km, fee) => {
    expect(price(km).fee).toBe(fee);
  });

  it("splits into whole shillings that add up, and never short-changes the rider on cost", () => {
    for (let km = 0; km <= 20; km += 0.37) {
      const p = price(km);
      expect(Number.isInteger(p.fee) && Number.isInteger(p.sosikaFee) && Number.isInteger(p.riderFee)).toBe(true);
      expect(p.fee % 100).toBe(0);
      expect(p.sosikaFee + p.riderFee).toBe(p.fee);
      const cost = 1000 + 350 * km + ((km + 1) * 3700) / 40;
      expect(p.riderFee).toBeGreaterThanOrEqual(cost - 0.01);
    }
  });

  it("rounds up, but leaves an exact hundred alone", () => {
    const flat = { ...DEFAULT_PRICING, base: 2400, perKm: 0, pickupKm: 0, sosikaShare: 0 };
    expect(priceForRoadKm(0, 3700, flat).fee).toBe(2400);
    expect(priceForRoadKm(0, 3700, { ...flat, base: 2401 }).fee).toBe(2500);
    // 2040 / 0.85 is 2400.0000000000005 in floating point.
    expect(priceForRoadKm(0, 3700, { ...flat, base: 2040, sosikaShare: 0.15 }).fee).toBe(2400);
  });

  it("uses the owner's numbers, and the default for a nonsense one, with a warning", () => {
    expect(parsePricing({ base: 1500 }).pricing.base).toBe(1500);
    const bad = parsePricing({ kmPerLitre: 0, sosikaShare: 1, perKm: "350", base: -1 });
    expect(bad.pricing).toEqual(DEFAULT_PRICING);
    expect(bad.warnings.sort()).toEqual(["pricing-invalid:base", "pricing-invalid:kmPerLitre", "pricing-invalid:perKm", "pricing-invalid:sosikaShare"]);
  });

  it("measures straight-line distance", () => {
    expect(straightKm({ lat: -3, lng: 36.7 }, { lat: -4, lng: 36.7 })).toBeCloseTo(111.19, 1);
  });
});

describe("petrol price by month", () => {
  const at = (iso: string) => new Date(iso);

  it("has none until the owner enters one", () => {
    expect(fuelFor(undefined, at("2026-12-10T09:00:00Z"))).toBeNull();
    expect(fuelFor({ "2026-12": 0, soon: 3700 }, at("2026-12-10T09:00:00Z"))).toBeNull();
  });

  it("uses this month's quietly", () => {
    expect(fuelFor({ "2026-11": 3500, "2026-12": 3700 }, at("2026-12-10T09:00:00Z"))).toEqual({ pricePerLitre: 3700, month: "2026-12", warnings: [] });
  });

  it("falls back to the last known price and warns", () => {
    expect(fuelFor({ "2026-11": 3500 }, at("2026-12-03T09:00:00Z"))).toEqual({ pricePerLitre: 3500, month: "2026-11", warnings: ["fuel-missing-this-month"] });
    expect(fuelFor({ "2026-11": 3500 }, at("2026-12-20T09:00:00Z"))!.warnings).toEqual(["fuel-missing-this-month", "fuel-stale"]);
  });

  it("is stale only after 35 days", () => {
    expect(fuelFor({ "2026-11": 3500 }, at("2026-12-05T20:00:00Z"))!.warnings).toEqual(["fuel-missing-this-month"]);
    expect(fuelFor({ "2026-11": 3500 }, at("2026-12-05T22:00:00Z"))!.warnings).toContain("fuel-stale");
  });

  it("ignores a month that hasn't started, by Tanzanian time", () => {
    expect(fuelFor({ "2026-12": 3700, "2027-01": 9000 }, at("2026-12-31T20:00:00Z"))!.pricePerLitre).toBe(3700);
    expect(fuelFor({ "2026-12": 3700, "2027-01": 4000 }, at("2026-12-31T22:00:00Z"))!.pricePerLitre).toBe(4000);
  });
});

describe("towns", () => {
  const town = (lat: number, status: string) => ({ name: "T", centre: { lat, lng: 36.7 }, radiusKm: 10, status });
  const towns = parseTowns({ towns: { open: town(-3.37, "open"), closed: town(-4.0, "closed"), soon: town(-5.0, "interest"), typo: town(-6.0, "Open"), broken: { status: "open" } } });
  const p = (lat: number) => ({ lat, lng: 36.7 });

  it("prices only inside one open town", () => {
    expect(resolveTrip(p(-3.37), p(-3.39), towns)).toMatchObject({ ok: true, town: { id: "open" } });
  });
  it.each([
    ["closed", -4.0, -4.01, "town-not-open"],
    ["interest", -5.0, -5.01, "town-not-open"],
    ["a misspelt status", -6.0, -6.01, "town-not-open"],
    ["two towns", -3.37, -4.0, "different-towns"],
    ["a drop-off outside", -3.37, -3.6, "outside-towns"],
    ["nowhere", -8.0, -8.01, "outside-towns"],
  ])("refuses %s", (_what, from, to, reason) => {
    expect(resolveTrip(p(from), p(to), towns)).toMatchObject({ ok: false, reason });
  });
  it("drops a town with no usable circle", () => {
    expect(towns.map((t) => t.id)).not.toContain("broken");
  });
});
