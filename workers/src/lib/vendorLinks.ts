/**
 * Vendor order links: short random tokens in `vendor_links/{token}` that let
 * a vendor act on one order from an SMS, without logging in.
 *
 * Why stored tokens rather than signed (HMAC) URLs: a stored token is 10
 * characters, which keeps the vendor SMS to one segment, and it can be
 * revoked by deleting the doc. 10 base62 characters is ~59 bits; together
 * with the 24 h expiry and rate limiting that is not guessable.
 *
 * The token is never written onto the order (orders are publicly gettable by
 * id); the order -> token map lives in server-only `order_notifications`.
 */
import type { Env } from "./env";

type Doc = Record<string, unknown>;

export const LINK_TTL_HOURS = 24;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export const TOKEN_RE = /^[A-Za-z0-9]{10}$/;

export function newToken(): string {
  // 62 doesn't divide 256, so reject bytes >= 248 (4 * 62) to keep it uniform.
  const out: string[] = [];
  while (out.length < 10) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 248 && out.length < 10) out.push(ALPHABET[b % 62]);
    }
  }
  return out.join("");
}

export interface VendorLink {
  orderId: string;
  vendorId: string;
  createdAt: Date | string;
  expiresAt: Date | string;
}

export function linkDoc(orderId: string, vendorId: string, now: Date): VendorLink {
  return { orderId, vendorId, createdAt: now, expiresAt: new Date(now.getTime() + LINK_TTL_HOURS * 3600_000) };
}

/** Null when the link is unusable, with the reason for the page. */
export function linkProblem(link: Doc | null, now: Date): "not-found" | "expired" | null {
  if (!link || typeof link.orderId !== "string" || typeof link.vendorId !== "string") return "not-found";
  const exp = new Date(String(link.expiresAt ?? ""));
  if (Number.isNaN(exp.getTime()) || exp.getTime() < now.getTime()) return "expired";
  return null;
}

export function linkUrl(env: Env, token: string): string {
  const base = (env.PUBLIC_APP_URL || "https://app.sosika.co.tz").replace(/\/+$/, "");
  return `${base}/v/${token}`;
}
