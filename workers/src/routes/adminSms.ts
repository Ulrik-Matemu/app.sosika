/**
 * Admin routes for the SMS control plane (see lib/smsConfig.ts). Attached to
 * adminRoutes, so they sit behind requireAuth + requireAdmin.
 *
 *   POST /admin/sms/config            catalog + current settings (+ order timeouts for context)
 *   POST /admin/sms/save {config}     validate and store the whole config (audited, history kept)
 *   POST /admin/sms/preview {id, template}  validate a draft and render it with sample values
 *   POST /admin/sms/test {id, to, template?}  send one real SMS with sample values (10 per hour per admin)
 *
 * Config lives in admin_config/sms (admin-read, server-write only); every save
 * also writes admin_config_history/{auto} so a change can be rolled back.
 */
import type { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { audit } from "../lib/audit";
import { invalidArgument, notFound } from "../lib/errors";
import { CATALOG, CATALOG_BY_ID, DEFAULT_TEMPLATES, renderTemplate, validateTemplate } from "../lib/smsCatalog";
import { DEFAULT_CAPS, DEFAULT_LIMITS, invalidateSmsConfig, parseSmsConfig, parseSmsConfigInput, type SmsConfig } from "../lib/smsConfig";
import { loadOrderSettings } from "../lib/orderSettings";
import { reserveRateSlots, smsRecord } from "../lib/orderSms";
import { sendSms, smsConfigured } from "../lib/sms";
import { normalizePhone } from "../lib/phone";

type Doc = Record<string, unknown>;
type App = Hono<{ Bindings: Env; Variables: Variables }>;

const body = async (c: { req: { json<T>(): Promise<T> } }) => (await c.req.json<Doc>().catch(() => ({}))) as Doc;

const TEST_SMS_PER_HOUR = 10;

/** Ids whose route or text differs between two configs, for the audit summary. Pure. */
export function changedMessages(before: SmsConfig, after: SmsConfig): { routes: string[]; templates: string[]; other: string[] } {
  const ids = new Set([...Object.keys(before.routes), ...Object.keys(after.routes), ...Object.keys(before.templates), ...Object.keys(after.templates)]);
  const routes = [...ids].filter((id) => before.routes[id] !== after.routes[id]);
  const templates = [...ids].filter((id) => before.templates[id] !== after.templates[id]);
  const other = (["paused", "dryRun", "opsPhones", "vendorOverrides", "caps", "extraReminders", "limits"] as const).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  return { routes, templates, other };
}

export function registerSmsAdminRoutes(app: App): void {
  app.post("/admin/sms/config", async (c) => {
    const db = dbFor(c.env);
    const [stored, settings] = await Promise.all([db.getDoc("admin_config/sms"), loadOrderSettings(db)]);
    return c.json({
      catalog: CATALOG,
      config: parseSmsConfig(stored),
      defaults: { caps: DEFAULT_CAPS, limits: DEFAULT_LIMITS },
      timeouts: settings.timeouts,
      linksEnabled: settings.linksEnabled,
      smsConfigured: smsConfigured(c.env),
    });
  });

  app.post("/admin/sms/save", async (c) => {
    const input = (await body(c)).config as Doc | undefined;
    if (!input || typeof input !== "object") throw invalidArgument("config is required.");
    const db = dbFor(c.env);
    const [stored, settings] = await Promise.all([db.getDoc("admin_config/sms"), loadOrderSettings(db)]);
    const before = parseSmsConfig(stored);
    const next = parseSmsConfigInput(input, settings.timeouts);
    const user = c.get("user");
    const now = new Date();
    // Top-level keys replace whole maps, so removed overrides really disappear.
    await db.patchDoc("admin_config/sms", { ...next, updatedAt: now, updatedBy: user?.email ?? user?.uid ?? null });
    await db.createDoc("admin_config_history", { at: now, uid: user?.uid ?? null, email: user?.email ?? null, before, after: next }).catch((e) => console.warn("[adminSms] history not recorded:", e));
    invalidateSmsConfig();
    const changed = changedMessages(before, next);
    await audit(db, user, "update_sms_config", "admin_config/sms", { changed });
    return c.json({ success: true, config: next, changed });
  });

  app.post("/admin/sms/preview", async (c) => {
    const { id, template } = await body(c);
    const entry = typeof id === "string" ? CATALOG_BY_ID.get(id) : undefined;
    if (!entry) throw notFound("Unknown message.");
    if (typeof template !== "string") throw invalidArgument("template must be text.");
    return c.json(validateTemplate(entry, template));
  });

  app.post("/admin/sms/test", async (c) => {
    const { id, to, template } = await body(c);
    const entry = typeof id === "string" ? CATALOG_BY_ID.get(id) : undefined;
    if (!entry) throw notFound("Unknown message.");
    const digits = normalizePhone(String(to ?? "")).replace("+", "");
    if (!/^255\d{9}$/.test(digits)) throw invalidArgument("Enter a Tanzanian mobile number, e.g. 0712345678.");
    const text = typeof template === "string" ? template : DEFAULT_TEMPLATES[entry.id];
    const check = validateTemplate(entry, text);
    if (!check.ok) throw invalidArgument(check.errors[0]);
    if (!smsConfigured(c.env)) return c.json({ success: false, reason: "no-api-key", preview: check.preview });

    const db = dbFor(c.env);
    const user = c.get("user");
    const now = new Date();
    const bucket = `t_${(user?.uid ?? "admin").slice(0, 40)}`;
    // An hourly brake on test sends, using the same sms_rate counters as everything else.
    const allowed = await db.runTransaction((tx) => reserveRateSlots(tx, [{ role: "admin", to: digits, bucket, message: check.preview }], now, { ...DEFAULT_CAPS, customer: TEST_SMS_PER_HOUR }));
    if (allowed.length === 0) return c.json({ success: false, reason: "rate-capped", preview: check.preview });

    const message = renderTemplate(text, Object.fromEntries(entry.vars.map((x) => [x.name, x.sample])));
    const r = await sendSms(c.env, digits, message);
    const [path, record] = smsRecord(null, "admin_test", { role: "admin", to: digits, bucket, message }, r, now);
    await db.createDoc("sms_messages", record, path.split("/")[1]).catch((e) => console.warn("[adminSms] test record failed:", e));
    await audit(db, user, "test_sms", `sms/${entry.id}`, { ok: r.ok, error: r.error ?? null }, now);
    return c.json({ success: r.ok, error: r.error ?? null, preview: message });
  });
}
