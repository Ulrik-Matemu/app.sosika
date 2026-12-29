/** Cloudflare Turnstile: the free bot check on the public delivery forms. */
import type { Env } from "./env";
import { HttpError, permissionDenied } from "./errors";

export async function verifyTurnstile(env: Env, token: unknown, ip: string | undefined): Promise<void> {
  // Fails closed: without the secret nothing public can be submitted.
  if (!env.TURNSTILE_SECRET) throw new HttpError(503, "not-configured", "Delivery requests aren't available right now.");
  if (typeof token !== "string" || !token || token.length > 2048) throw permissionDenied("Please complete the security check.");
  const form = new FormData();
  form.set("secret", env.TURNSTILE_SECRET);
  form.set("response", token);
  if (ip) form.set("remoteip", ip);
  const resp = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
  const result = (await resp.json().catch(() => ({}))) as { success?: boolean };
  if (!result.success) throw permissionDenied("The security check failed. Please try again.");
}
