/** Delivery settings: `system_settings/delivery` and `system_settings/delivery_towns`. */
import type { FirestoreClient } from "./firestoreRest";
import { parsePricing, type PricingConfig } from "./deliveryPricing";
import { parseTowns, type Town } from "./towns";

export type DeliveryMode = "OFF" | "INTEREST_ONLY" | "LIVE";

export const DEFAULT_MAX_VALUE_TZS = 200_000;

export interface DeliveryConfig {
  mode: DeliveryMode;
  maxValueTzs: number;
  pricing: PricingConfig;
  towns: Town[];
  warnings: string[];
}

export async function loadDeliveryConfig(db: Pick<FirestoreClient, "getDoc">): Promise<DeliveryConfig> {
  const [settings, towns] = await Promise.all([db.getDoc("system_settings/delivery"), db.getDoc("system_settings/delivery_towns")]);
  const { pricing, warnings } = parsePricing(settings?.pricing);
  const max = settings?.maxValueTzs;
  return {
    // Missing document, missing field or a typo all mean OFF.
    mode: settings?.mode === "LIVE" || settings?.mode === "INTEREST_ONLY" ? settings.mode : "OFF",
    maxValueTzs: typeof max === "number" && Number.isInteger(max) && max > 0 ? max : DEFAULT_MAX_VALUE_TZS,
    pricing,
    towns: parseTowns(towns),
    warnings,
  };
}
