/**
 * Per-client-IP rate limiting using Cloudflare's Workers Rate Limiting
 * bindings ([[ratelimits]] in wrangler.toml). These counters are per-colo and
 * eventually consistent, so treat them as abuse brakes, not exact quotas.
 * Exact per-order and per-recipient caps live in Firestore (`sms_rate/*`).
 *
 * Many Tanzanian mobile users sit behind carrier NAT and share one IP, so the
 * limits in wrangler.toml are deliberately generous.
 *
 * When the binding is missing (unit tests, or an env that doesn't declare it),
 * requests pass through.
 */
import type { MiddlewareHandler } from "hono";
import type { Env, Variables } from "./env";

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

type LimiterName = "RL_EXPENSIVE" | "RL_NOTIFY";

export function rateLimit(
  binding: LimiterName,
  bucket: string
): MiddlewareHandler<{ Bindings: Env; Variables: Variables }> {
  return async (c, next) => {
    const limiter = c.env[binding] as RateLimitBinding | undefined;
    if (limiter) {
      const ip = c.req.header("cf-connecting-ip") ?? "unknown";
      const { success } = await limiter.limit({ key: `${bucket}:${ip}` });
      if (!success) {
        return c.json({ error: "resource-exhausted", message: "Too many requests. Try again in a minute." }, 429);
      }
    }
    await next();
  };
}
