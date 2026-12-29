/**
 * Admin view of delivery pricing. Attached to adminRoutes (admin-only).
 *
 *   POST /admin/delivery/pricing-status  mode, and each town's petrol price with warnings
 *
 * The screen that shows it, and editing towns from the console, come in phase 10.
 */
import type { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { loadDeliveryConfig } from "../lib/deliveryConfig";
import { fuelFor } from "../lib/deliveryPricing";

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
}
