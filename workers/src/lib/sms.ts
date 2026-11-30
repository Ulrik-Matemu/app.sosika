/**
 * Server-only SMS sender (SendAfrica, https://docs.sendafrica.online/api/sms).
 * There is deliberately no HTTP route that relays caller-supplied text: every
 * SMS Sosika sends is composed here on the server from a fixed template (see
 * routes/orderNotifications.ts and lib/orderMessages.ts), so the sender ID
 * can't be used to message arbitrary people.
 *
 * Config:
 *   SENDAFRICA_API_KEY  secret. Empty (dev/tests) = never call the API; the
 *                       caller logs the text instead (lib/orderSms.ts).
 *   SMS_SENDER_ID       var. An approved SendAfrica sender ID (e.g. "SOSIKA").
 *                       Empty = SendAfrica's default sender ("SENDAFRICA").
 *
 * A successful send means SendAfrica accepted the message for the network,
 * not that the phone received it (that needs delivery webhooks).
 */
import type { Env } from "./env";

const SENDAFRICA_SEND_URL = "https://api.sendafrica.online/v1/sms/";
const SEND_TIMEOUT_MS = 10_000;
export const MAX_SMS_LENGTH = 640;

export interface SmsResult {
  ok: boolean;
  error?: string;
  /** SendAfrica's id for the message (for delivery reports and support). */
  messageId?: string;
  /** Credits SendAfrica charged (one per SMS part). */
  credits?: number;
}

export function smsConfigured(env: Env): boolean {
  return Boolean(env.SENDAFRICA_API_KEY);
}

type Body = Record<string, unknown> | null;

/** Best-effort error code from an error body; the docs only promise "a structured code". */
function errorCode(body: Body): string {
  if (!body) return "";
  const err = body.error;
  const code =
    typeof err === "string" ? err : err && typeof err === "object" ? (err as Record<string, unknown>).code : body.code;
  return typeof code === "string" ? code.replace(/[^\w.-]/g, "").slice(0, 60) : "";
}

/** `to` is any phone shape; we send bare digits with the 255 prefix (SendAfrica accepts that form). */
export async function sendSms(env: Env, to: string, message: string): Promise<SmsResult> {
  const digits = to.replace(/\D/g, "");
  if (!digits) return { ok: false, error: "no-recipient" };
  if (!smsConfigured(env)) return { ok: false, error: "no-api-key" };

  const payload: Record<string, string> = { to: digits, message: message.slice(0, MAX_SMS_LENGTH) };
  const sender = (env.SMS_SENDER_ID || "").trim();
  if (sender) payload.from = sender;

  try {
    const resp = await fetch(SENDAFRICA_SEND_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "X-API-Key": env.SENDAFRICA_API_KEY },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    const text = await resp.text().catch(() => "");
    let body: Body = null;
    try {
      body = JSON.parse(text) as Body;
    } catch {
      /* not JSON */
    }

    if (!resp.ok) {
      const code = errorCode(body);
      console.warn(`[sms] rejected (${resp.status}) to ${digits}: ${text.slice(0, 300)}`);
      return { ok: false, error: code ? `http-${resp.status}:${code}` : `http-${resp.status}` };
    }
    if (body?.success !== true) {
      console.warn(`[sms] unexpected response to ${digits}: ${text.slice(0, 300)}`);
      return { ok: false, error: errorCode(body) || "unexpected-response" };
    }
    const data = (body.data as Record<string, unknown>) || {};
    return {
      ok: true,
      ...(typeof data.message_id === "string" ? { messageId: data.message_id } : {}),
      ...(typeof data.credits_used === "number" ? { credits: data.credits_used } : {}),
    };
  } catch (e) {
    console.warn(`[sms] send failed to ${digits}:`, e);
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return { ok: false, error: timedOut ? "timeout" : e instanceof Error ? e.message.slice(0, 100) : String(e).slice(0, 100) };
  }
}

export interface SmsBalance {
  ok: boolean;
  /** Credits left, when the response had a recognisable number. */
  balance: number | null;
  /** First 300 chars of the response (the shape isn't documented yet). */
  raw: string;
  error?: string;
}

const SENDAFRICA_BALANCE_URL = "https://api.sendafrica.online/v1/credits/balance";

/** Finds the balance in a response whose shape SendAfrica doesn't document. Exported for tests. */
export function parseBalance(body: unknown): number | null {
  const candidates: unknown[] = [];
  const visit = (o: unknown) => {
    if (!o || typeof o !== "object") return;
    const r = o as Record<string, unknown>;
    for (const k of ["balance", "credits", "credit_balance", "available", "remaining"]) candidates.push(r[k]);
    if (r.data) visit(r.data);
  };
  visit(body);
  for (const c of candidates) {
    const n = typeof c === "number" ? c : typeof c === "string" && c.trim() !== "" ? Number(c) : NaN;
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export async function fetchSmsBalance(env: Env): Promise<SmsBalance> {
  if (!smsConfigured(env)) return { ok: false, balance: null, raw: "", error: "no-api-key" };
  try {
    const resp = await fetch(SENDAFRICA_BALANCE_URL, {
      headers: { Accept: "application/json", "X-API-Key": env.SENDAFRICA_API_KEY },
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    const raw = (await resp.text().catch(() => "")).slice(0, 300);
    if (!resp.ok) return { ok: false, balance: null, raw, error: `http-${resp.status}` };
    let body: unknown = null;
    try {
      body = JSON.parse(raw);
    } catch {
      /* not JSON */
    }
    return { ok: true, balance: parseBalance(body), raw };
  } catch (e) {
    return { ok: false, balance: null, raw: "", error: e instanceof Error ? e.message.slice(0, 100) : String(e).slice(0, 100) };
  }
}
