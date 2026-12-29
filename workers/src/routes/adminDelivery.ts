/**
 * Admin view of delivery pricing. Attached to adminRoutes (admin-only).
 *
 *   POST /admin/delivery/pricing-status  mode, and each town's petrol price with warnings
 *
 *   POST /admin/delivery/interest-overview        people wanting to send, by town
 *   POST /admin/delivery/rider-interest-overview  people wanting to ride, by town
 *
 * Viewers get counts. Support and owners also get the latest entries with
 * names and phone numbers, and each such look is audited.
 *
 * The console's Sign-ups section shows both. Editing towns there comes in phase 10.
 */
import type { Context, Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { loadDeliveryConfig } from "../lib/deliveryConfig";
import { fuelFor } from "../lib/deliveryPricing";
import { atLeast } from "../lib/roles";
import { audit } from "../lib/audit";

/** Most records read for the counts, and most rows returned. */
const SCAN = 5000;
const ROWS = 500;

type Doc = Record<string, unknown>;

async function reply(c: Context<{ Bindings: Env; Variables: Variables }>, target: string, counts: Doc, rows: Doc[]) {
  const user = c.get("user");
  if (!user?.role || !atLeast(user.role, "support")) return c.json(counts);
  await audit(dbFor(c.env), user, "view_contacts", target, { rows: Math.min(rows.length, ROWS) });
  // `total` lets the console say when it is showing only the newest rows.
  return c.json({ ...counts, total: rows.length, rows: rows.slice(0, ROWS) });
}

type App = Hono<{ Bindings: Env; Variables: Variables }>;

export function registerDeliveryAdminRoutes(app: App): void {
  app.post("/admin/delivery/pricing-status", async (c) => {
    const config = await loadDeliveryConfig(dbFor(c.env));
    const now = new Date();
    const towns = config.towns.map((t) => {
      const fuel = fuelFor(t.fuel, now);
      return {
        id: t.id,
        name: t.name,
        status: t.status,
        petrolPrice: fuel?.pricePerLitre ?? null,
        petrolMonth: fuel?.month ?? null,
        warnings: fuel ? fuel.warnings : ["fuel-none"],
      };
    });
    return c.json({ mode: config.mode, pricing: config.pricing, warnings: config.warnings, towns });
  });

  app.post("/admin/delivery/interest-overview", async (c) => {
    const db = dbFor(c.env);
    const newest = { orderBy: [{ field: "createdAt", direction: "desc" as const }], limit: SCAN };
    const [outside, requests] = await Promise.all([
      db.runQuery("delivery_interest", newest),
      db.runQuery("deliveries", { ...newest, where: [{ field: "status", op: "==", value: "interest" }] }),
    ]);
    const rows = [
      ...outside.map(({ data: d }) => ({ kind: "interest", name: d.name, phone: d.phone, town: d.townName ?? null, lang: d.lang ?? "sw", createdAt: d.createdAt })),
      ...requests.map(({ data: d }) => {
        const sender = d.sender as Doc;
        const item = d.item as Doc;
        return { kind: "request", name: sender.name, phone: sender.phone, town: d.townName ?? null, lang: d.lang ?? "sw", createdAt: d.createdAt, itemType: item.type, fee: d.fee };
      }),
    ].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

    // People, not entries: one person asking on two days counts once. Town null = outside every listed town.
    const towns = new Map<string | null, Set<unknown>>();
    for (const r of rows) {
      const town = r.town as string | null;
      towns.set(town, (towns.get(town) ?? new Set()).add(r.phone));
    }
    const byTown = [...towns].map(([town, phones]) => ({ town, people: phones.size })).sort((a, b) => b.people - a.people);
    const counts = { people: new Set(rows.map((r) => r.phone)).size, byTown, truncated: outside.length === SCAN || requests.length === SCAN };
    return reply(c, "delivery_interest", counts, rows);
  });

  app.post("/admin/delivery/rider-interest-overview", async (c) => {
    const found = await dbFor(c.env).runQuery("rider_interest", { orderBy: [{ field: "updatedAt", direction: "desc" }], limit: SCAN });
    const towns = new Map<string, { town: string; people: number; withMotorcycle: number; withLicence: number }>();
    for (const { data: d } of found) {
      const t = towns.get(String(d.townKey)) ?? { town: String(d.town), people: 0, withMotorcycle: 0, withLicence: 0 };
      t.people += 1;
      if (d.hasMotorcycle) t.withMotorcycle += 1;
      if (d.hasLicence) t.withLicence += 1;
      towns.set(String(d.townKey), t);
    }
    const rows = found.map(({ data: d }) => ({ name: d.name, phone: d.phone, town: d.town, hasMotorcycle: d.hasMotorcycle, hasLicence: d.hasLicence, lang: d.lang, updatedAt: d.updatedAt }));
    const counts = { people: found.length, byTown: [...towns.values()].sort((a, b) => b.people - a.people), truncated: found.length === SCAN };
    return reply(c, "rider_interest", counts, rows);
  });
}
