/**
 * Server-side analytics events. Properties are fixed by the caller: never a
 * phone, name, place, coordinate, id, code or token. Every event gets a random
 * distinct id and no person profile. Does nothing without POSTHOG_PROJECT_KEY,
 * and never throws.
 */
import type { Env } from "./env";

export async function capture(env: Env, event: string, properties: Record<string, string | number>): Promise<void> {
  if (!env.POSTHOG_PROJECT_KEY) return;
  try {
    await fetch(`${env.POSTHOG_INGEST_HOST || "https://us.i.posthog.com"}/i/v0/e/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: env.POSTHOG_PROJECT_KEY,
        event,
        distinct_id: crypto.randomUUID(),
        // Without $geoip_disable PostHog would record where this Worker ran.
        properties: { ...properties, $process_person_profile: false, $geoip_disable: true },
      }),
    });
  } catch (e) {
    console.warn(`[posthog] ${event} not recorded:`, e);
  }
}
