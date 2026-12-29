/** Delivery settings: `system_settings/delivery` and `system_settings/delivery_towns`. */
import type { FirestoreClient } from "./firestoreRest";
import { parsePricing, type PricingConfig } from "./deliveryPricing";
import { parseTowns, type Town } from "./towns";

export type DeliveryMode = "OFF" | "INTEREST_ONLY" | "LIVE";

export const DEFAULT_MAX_VALUE_TZS = 200_000;

export const DEFAULT_DAILY_REQUEST_LIMIT = 5;
/** For a number listed in `delivery_trusted` without its own limit. */
export const DEFAULT_TRUSTED_LIMIT = 30;

const wholeBetween = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/**
 * Requests a day for one sender. Trusted senders (`delivery_trusted/{255...}`,
 * server only) get their own limit, never lower than everyone's.
 */
export function limitFor(dailyRequestLimit: number, trusted: Record<string, unknown> | null): number {
  if (!trusted) return dailyRequestLimit;
  const own = wholeBetween(trusted.dailyLimit, 1, 500) ? trusted.dailyLimit : DEFAULT_TRUSTED_LIMIT;
  return Math.max(own, dailyRequestLimit);
}

export interface DeliveryConfig {
  dailyRequestLimit: number;
  mode: DeliveryMode;
  maxValueTzs: number;
  /** The rider interest form has its own switch: it works while the mode is OFF. */
  riderInterestOpen: boolean;
  pricing: PricingConfig;
  towns: Town[];
  warnings: string[];
}

export async function loadDeliveryConfig(db: Pick<FirestoreClient, "getDoc">): Promise<DeliveryConfig> {
  const [settings, towns] = await Promise.all([db.getDoc("system_settings/delivery"), db.getDoc("system_settings/delivery_towns")]);
  const { pricing, warnings } = parsePricing(settings?.pricing);
  const max = settings?.maxValueTzs;
  const daily = settings?.dailyRequestLimit;
  if (daily !== undefined && !wholeBetween(daily, 1, 50)) warnings.push("dailyRequestLimit-invalid");
  return {
    dailyRequestLimit: wholeBetween(daily, 1, 50) ? daily : DEFAULT_DAILY_REQUEST_LIMIT,
    // Missing document, missing field or a typo all mean OFF.
    mode: settings?.mode === "LIVE" || settings?.mode === "INTEREST_ONLY" ? settings.mode : "OFF",
    maxValueTzs: typeof max === "number" && Number.isInteger(max) && max > 0 ? max : DEFAULT_MAX_VALUE_TZS,
    riderInterestOpen: settings?.riderInterestOpen === true,
    pricing,
    towns: parseTowns(towns),
    warnings,
  };
}
