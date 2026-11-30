/**
 * Server-only Meseji SMS sender. There is deliberately no HTTP route that
 * relays caller-supplied text: every SMS Sosika sends is composed here on the
 * server from a fixed template (see routes/orderNotifications.ts), so the
 * SOSIKA-D sender ID can't be used to message arbitrary people.
 */
import type { Env } from "./env";

const MESEJI_API_URL = "https://meseji.co.tz/api/v1/sms/send";
const MESEJI_SENDER_ID = "SOSIKA-D";
export const MAX_SMS_LENGTH = 640;

export interface SmsResult {
  ok: boolean;
  error?: string;
}

/** `to` is any phone shape; Meseji wants bare digits with the 255 prefix. */
export async function sendSms(env: Env, to: string, message: string): Promise<SmsResult> {
  const contacts = to.replace(/\D/g, "");
  if (!contacts) return { ok: false, error: "no-recipient" };
  // No key configured (dev / tests): don't call Meseji at all. The caller logs
  // the text instead (lib/orderSms.ts), so nothing reaches a real phone.
  if (!env.MESEJI_API_KEY) return { ok: false, error: "no-api-key" };
  try {
    const resp = await fetch(MESEJI_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": env.MESEJI_API_KEY },
      body: JSON.stringify({ sender_id: MESEJI_SENDER_ID, message: message.slice(0, MAX_SMS_LENGTH), contacts }),
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      console.warn(`[meseji] rejected (${resp.status}) to ${contacts}: ${body}`);
      return { ok: false, error: `http-${resp.status}` };
    }
    return { ok: true };
  } catch (e) {
    console.warn(`[meseji] send failed to ${contacts}:`, e);
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
