/**
 * Worker health for the admin Health page.
 *
 *   system_health/worker   heartbeats: sweepAt (every minute), rollupAt,
 *                          balanceAt + smsBalance, lastError
 *   health_daily/{day}     errors.{tag}: error counts per EAT day
 *
 * Error counts are throttled per isolate (one write per tag per 10 s, with
 * the errors in between added on), so an error storm can't become a write
 * storm. Nothing here throws: monitoring must never break the thing it watches.
 */
import type { Env } from "./env";
import { dbFor } from "./db";
import { eatDay } from "./metrics";
import { fetchSmsBalance, type SmsBalance } from "./sms";
import { sendSystemSms } from "./orderSms";
import { isEnabled, loadSmsConfig, opsRecipients, templateFor } from "./smsConfig";
import { renderTemplate } from "./smsCatalog";

type Doc = Record<string, unknown>;

export const HEALTH_DOC = "system_health/worker";
export const DEFAULT_SMS_BALANCE_MIN = 200;

export async function heartbeat(env: Env, fields: Doc): Promise<void> {
  await dbFor(env)
    .patchDoc(HEALTH_DOC, fields)
    .catch((e) => console.warn("[health] heartbeat failed:", e));
}

const ERROR_FLUSH_MS = 10_000;
const pending = new Map<string, { count: number; lastFlush: number }>();

/** Error tags become field names: keep them short identifiers. */
const safeTag = (tag: string) => tag.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 40) || "unknown";

export async function recordError(env: Env, tag: string, n = 1, now = new Date()): Promise<void> {
  const t = safeTag(tag);
  const p = pending.get(t) || { count: 0, lastFlush: 0 };
  p.count += n;
  pending.set(t, p);
  if (now.getTime() - p.lastFlush < ERROR_FLUSH_MS) return;
  const count = p.count;
  p.count = 0;
  p.lastFlush = now.getTime();
  try {
    const db = dbFor(env);
    const day = eatDay(now);
    await db.runTransaction(async (tx) => {
      const path = `health_daily/${day}`;
      const doc = await tx.get(path);
      const errors = { ...((doc?.errors as Record<string, number>) || {}) };
      errors[t] = (Number(errors[t]) || 0) + count;
      tx.set(path, { day, errors, updatedAt: now });
    });
    await db.patchDoc(HEALTH_DOC, { lastError: { tag: t, at: now } });
  } catch (e) {
    console.warn("[health] error count write failed:", e);
  }
}

/**
 * Daily: read the SendAfrica balance, store it, and SMS ops once a day when
 * it's below system_settings/global.alerts.smsBalanceMin (default 200).
 */
export async function checkSmsBalance(env: Env, now = new Date(), opts: { alert?: boolean } = {}): Promise<SmsBalance> {
  const db = dbFor(env);
  const result = await fetchSmsBalance(env);
  try {
    const [health, settings] = await db.batchGet([HEALTH_DOC, "system_settings/global"]);
    const min = Number(((settings?.alerts as Doc) || {}).smsBalanceMin) || DEFAULT_SMS_BALANCE_MIN;
    const today = eatDay(now);
    const fields: Doc = { balanceAt: now, smsBalance: result.balance, smsBalanceRaw: result.raw, smsBalanceError: result.error ?? null };
    if (opts.alert !== false && result.balance !== null && result.balance < min && health?.lowBalanceAlertDay !== today) {
      const cfg = await loadSmsConfig(db);
      if (isEnabled(cfg, "low_balance.ops")) {
        const message = renderTemplate(templateFor(cfg, "low_balance.ops"), { balance: result.balance, min });
        for (const to of opsRecipients(cfg)) await sendSystemSms(env, db, "low_balance", { role: "admin", to, bucket: "admin", message });
      }
      fields.lowBalanceAlertDay = today;
    }
    await db.patchDoc(HEALTH_DOC, fields);
  } catch (e) {
    console.warn("[health] balance store failed:", e);
  }
  return result;
}
