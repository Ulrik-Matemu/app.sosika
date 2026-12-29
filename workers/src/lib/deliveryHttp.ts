/** Small helpers shared by the public delivery routes. */
import type { Context } from "hono";
import type { Env, Variables } from "./env";
import { dbFor } from "./db";
import { fail } from "./deliveryErrors";
import { loadDeliveryConfig, type DeliveryConfig } from "./deliveryConfig";

export type DeliveryCtx = Context<{ Bindings: Env; Variables: Variables }>;
type Doc = Record<string, unknown>;

export const body = async (c: DeliveryCtx) => (await c.req.json<Doc>().catch(() => ({}))) as Doc;

/** The settings, or a refusal while item delivery is OFF. */
export async function openConfig(c: DeliveryCtx): Promise<DeliveryConfig> {
  const config = await loadDeliveryConfig(dbFor(c.env));
  if (config.mode === "OFF") throw fail("delivery-closed");
  return config;
}

export const hex = (bytes: ArrayBuffer | Uint8Array) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
export const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
export const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
