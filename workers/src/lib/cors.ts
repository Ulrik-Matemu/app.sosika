/**
 * CORS allowlist. ALLOWED_ORIGINS is a comma-separated list in wrangler.toml
 * [vars]. Unset or empty means "allow any origin" (the previous behaviour),
 * so a missing var can never take the app down.
 *
 * CORS only limits which web pages can call the Worker from a browser. Scripts
 * and curl ignore it, so abuse protection comes from the rate limits and
 * server-side checks.
 */
import { cors } from "hono/cors";
import type { MiddlewareHandler } from "hono";
import type { Env, Variables } from "./env";

export function parseAllowedOrigins(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

export function isOriginAllowed(origin: string, allowed: string[]): boolean {
  if (allowed.length === 0) return true;
  return allowed.includes(origin.replace(/\/+$/, ""));
}

export function corsFromEnv(): MiddlewareHandler<{ Bindings: Env; Variables: Variables }> {
  return async (c, next) => {
    const allowed = parseAllowedOrigins(c.env.ALLOWED_ORIGINS);
    const mw = cors({
      origin: (origin) => (isOriginAllowed(origin, allowed) ? origin || "*" : null),
    });
    return mw(c, next);
  };
}
