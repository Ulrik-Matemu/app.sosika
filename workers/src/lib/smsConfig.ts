/**
 * Admin-controlled SMS settings: `admin_config/sms`. Server-written only (the
 * console saves through POST /admin/sms/config, which validates and audits),
 * and admin-read only: unlike system_settings/global it is NOT publicly
 * readable, because it holds ops phone numbers.
 *
 * What the owner controls here:
 *   routes          per template id: send it or not (default: the catalog's)
 *   templates       per template id: replacement text (default: the catalog's)
 *   opsPhones       who counts as "ops" (default: the built-in ops number)
 *   vendorOverrides per vendor: mute their SMS, or send to a different phone
 *   caps            max SMS per recipient per hour, by role
 *   extraReminders  more "please answer" reminders, minutes after the order
 *   limits          placed-notice max age; delivery-code resend limits
 *   paused          send nothing at all (logged as "paused")
 *   dryRun          log what would go out, send nothing
 *
 * Unreadable / invalid stored values fall back to the defaults field by field,
 * so a bad edit can never stop order SMS. The order timeouts and the vendor
 * links launch switch stay in system_settings/global (lib/orderSettings.ts).
 */
import { ADMIN_OPS_PHONE } from "./opsPhone";
import { CATALOG_BY_ID, validateTemplate, DEFAULT_TEMPLATES } from "./smsCatalog";
import { invalidArgument } from "./errors";
import { normalizePhone } from "./phone";

type Doc = Record<string, unknown>;

export interface SmsCaps {
  customer: number;
  /** ops */
  admin: number;
  vendor: number;
  rider: number;
}

export interface SmsLimits {
  /** An order older than this can't trigger its "placed" SMS. */
  placedMaxAgeMin: number;
  deliveryCodeMax: number;
  deliveryCodeGapMin: number;
}

export interface VendorOverride {
  mute?: boolean;
  /** 255XXXXXXXXX */
  phone?: string;
}

export interface SmsConfig {
  paused: boolean;
  dryRun: boolean;
  routes: Record<string, boolean>;
  templates: Record<string, string>;
  opsPhones: string[];
  vendorOverrides: Record<string, VendorOverride>;
  caps: SmsCaps;
  extraReminders: number[];
  limits: SmsLimits;
}

export const DEFAULT_CAPS: SmsCaps = { customer: 5, admin: 40, vendor: 20, rider: 20 };
export const DEFAULT_LIMITS: SmsLimits = { placedMaxAgeMin: 15, deliveryCodeMax: 2, deliveryCodeGapMin: 5 };

export const DEFAULT_SMS_CONFIG: SmsConfig = {
  paused: false,
  dryRun: false,
  routes: {},
  templates: {},
  opsPhones: [],
  vendorOverrides: {},
  caps: DEFAULT_CAPS,
  extraReminders: [],
  limits: DEFAULT_LIMITS,
};

const VENDOR_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_OPS_PHONES = 5;
const MAX_OVERRIDES = 300;

const intIn = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const asDoc = (v: unknown): Doc => (v && typeof v === "object" && !Array.isArray(v) ? (v as Doc) : {});

const tzDigits = (v: unknown): string | null => {
  const d = normalizePhone(String(v ?? "")).replace("+", "");
  return /^255\d{9}$/.test(d) ? d : null;
};

/** Lenient: reads what's stored, replacing anything invalid with its default. Never throws. */
export function parseSmsConfig(raw: Doc | null): SmsConfig {
  const d = raw || {};
  const routes: Record<string, boolean> = {};
  for (const [id, on] of Object.entries(asDoc(d.routes))) if (CATALOG_BY_ID.has(id) && typeof on === "boolean") routes[id] = on;

  const templates: Record<string, string> = {};
  for (const [id, text] of Object.entries(asDoc(d.templates))) {
    const entry = CATALOG_BY_ID.get(id);
    if (entry && typeof text === "string" && validateTemplate(entry, text).ok) templates[id] = text;
  }

  const opsPhones = (Array.isArray(d.opsPhones) ? d.opsPhones : []).map(tzDigits).filter((p): p is string => p !== null);

  const vendorOverrides: Record<string, VendorOverride> = {};
  for (const [vid, o] of Object.entries(asDoc(d.vendorOverrides)).slice(0, MAX_OVERRIDES)) {
    if (!VENDOR_ID_RE.test(vid)) continue;
    const ov = asDoc(o);
    const out: VendorOverride = {};
    if (ov.mute === true) out.mute = true;
    const phone = ov.phone ? tzDigits(ov.phone) : null;
    if (phone) out.phone = phone;
    if (out.mute || out.phone) vendorOverrides[vid] = out;
  }

  const caps = asDoc(d.caps);
  const lim = asDoc(d.limits);
  const extra = (Array.isArray(d.extraReminders) ? d.extraReminders : []).filter((n): n is number => intIn(n, 1, 120)).slice(0, 2);

  return {
    paused: d.paused === true,
    dryRun: d.dryRun === true,
    routes,
    templates,
    opsPhones: [...new Set(opsPhones)].slice(0, MAX_OPS_PHONES),
    vendorOverrides,
    caps: {
      customer: intIn(caps.customer, 1, 500) ? caps.customer : DEFAULT_CAPS.customer,
      admin: intIn(caps.admin, 1, 500) ? caps.admin : DEFAULT_CAPS.admin,
      vendor: intIn(caps.vendor, 1, 500) ? caps.vendor : DEFAULT_CAPS.vendor,
      rider: intIn(caps.rider, 1, 500) ? caps.rider : DEFAULT_CAPS.rider,
    },
    extraReminders: extra.every((n, i) => i === 0 || n > extra[i - 1]) ? extra : [],
    limits: {
      placedMaxAgeMin: intIn(lim.placedMaxAgeMin, 1, 120) ? lim.placedMaxAgeMin : DEFAULT_LIMITS.placedMaxAgeMin,
      deliveryCodeMax: intIn(lim.deliveryCodeMax, 1, 10) ? lim.deliveryCodeMax : DEFAULT_LIMITS.deliveryCodeMax,
      deliveryCodeGapMin: intIn(lim.deliveryCodeGapMin, 1, 60) ? lim.deliveryCodeGapMin : DEFAULT_LIMITS.deliveryCodeGapMin,
    },
  };
}

/**
 * Strict: validates what the console submits and throws a readable error for
 * the first problem. Returns the config to store (templates equal to the
 * default are dropped, so "reset" is just deleting the override). Pure.
 */
export function parseSmsConfigInput(input: Doc, timeouts?: { remindMin: number; alertOpsMin: number; expireMin: number }): SmsConfig {
  for (const k of ["paused", "dryRun"] as const) if (typeof input[k] !== "boolean") throw invalidArgument(`${k} must be true or false.`);

  const routes: Record<string, boolean> = {};
  for (const [id, on] of Object.entries(asDoc(input.routes))) {
    if (!CATALOG_BY_ID.has(id)) throw invalidArgument(`Unknown message: ${id}.`);
    if (typeof on !== "boolean") throw invalidArgument(`${id}: on or off, please.`);
    routes[id] = on;
  }

  const templates: Record<string, string> = {};
  for (const [id, text] of Object.entries(asDoc(input.templates))) {
    const entry = CATALOG_BY_ID.get(id);
    if (!entry) throw invalidArgument(`Unknown message: ${id}.`);
    if (typeof text !== "string") throw invalidArgument(`${entry.label}: the text must be a string.`);
    if (text === DEFAULT_TEMPLATES[id]) continue;
    const check = validateTemplate(entry, text);
    if (!check.ok) throw invalidArgument(`${entry.label}: ${check.errors[0]}`);
    templates[id] = text;
  }

  const phonesIn = input.opsPhones;
  if (!Array.isArray(phonesIn) || phonesIn.length > MAX_OPS_PHONES) throw invalidArgument(`Ops phones: a list of up to ${MAX_OPS_PHONES} numbers.`);
  const opsPhones = phonesIn.map((p) => {
    const d = tzDigits(p);
    if (!d) throw invalidArgument(`"${String(p).slice(0, 20)}" isn't a Tanzanian mobile number (e.g. 0712345678).`);
    return d;
  });

  const overrides: Record<string, VendorOverride> = {};
  const ovIn = asDoc(input.vendorOverrides);
  if (Object.keys(ovIn).length > MAX_OVERRIDES) throw invalidArgument(`At most ${MAX_OVERRIDES} vendor overrides.`);
  for (const [vid, o] of Object.entries(ovIn)) {
    if (!VENDOR_ID_RE.test(vid)) throw invalidArgument("A vendor id looks wrong.");
    const ov = asDoc(o);
    const out: VendorOverride = {};
    if (ov.mute === true) out.mute = true;
    if (ov.phone) {
      const d = tzDigits(ov.phone);
      if (!d) throw invalidArgument(`Vendor ${vid}: the phone isn't a Tanzanian mobile number.`);
      out.phone = d;
    }
    if (out.mute || out.phone) overrides[vid] = out;
  }

  const capsIn = asDoc(input.caps);
  const caps = {} as SmsCaps;
  for (const k of ["customer", "admin", "vendor", "rider"] as const) {
    if (!intIn(capsIn[k], 1, 500)) throw invalidArgument(`Hourly limit for ${k === "admin" ? "ops" : k}: a whole number from 1 to 500.`);
    caps[k] = capsIn[k] as number;
  }

  const limIn = asDoc(input.limits);
  if (!intIn(limIn.placedMaxAgeMin, 1, 120)) throw invalidArgument("New-order SMS max age: 1 to 120 minutes.");
  if (!intIn(limIn.deliveryCodeMax, 1, 10)) throw invalidArgument("Delivery code: 1 to 10 sends per order.");
  if (!intIn(limIn.deliveryCodeGapMin, 1, 60)) throw invalidArgument("Delivery code gap: 1 to 60 minutes.");

  const extraIn = input.extraReminders;
  if (!Array.isArray(extraIn) || extraIn.length > 2 || !extraIn.every((n) => intIn(n, 1, 120))) throw invalidArgument("Extra reminders: up to 2 whole-minute values.");
  const extra = extraIn as number[];
  if (!extra.every((n, i) => i === 0 || n > extra[i - 1])) throw invalidArgument("Extra reminders must go in increasing order.");
  if (timeouts) {
    for (const n of extra) {
      if (n <= timeouts.remindMin) throw invalidArgument(`An extra reminder at ${n} min must come after the first reminder (${timeouts.remindMin} min).`);
      if (n >= timeouts.expireMin) throw invalidArgument(`An extra reminder at ${n} min must come before the order expires (${timeouts.expireMin} min).`);
    }
  }

  return {
    paused: input.paused as boolean,
    dryRun: input.dryRun as boolean,
    routes,
    templates,
    opsPhones: [...new Set(opsPhones)],
    vendorOverrides: overrides,
    caps,
    extraReminders: extra,
    limits: { placedMaxAgeMin: limIn.placedMaxAgeMin as number, deliveryCodeMax: limIn.deliveryCodeMax as number, deliveryCodeGapMin: limIn.deliveryCodeGapMin as number },
  };
}

// ---- resolution ----------------------------------------------------------

/** Should this message be sent at all? */
export function isEnabled(cfg: SmsConfig, id: string): boolean {
  return cfg.routes[id] ?? CATALOG_BY_ID.get(id)?.defaultEnabled ?? false;
}

/** The text to render: the admin's, or the built-in default. */
export function templateFor(cfg: SmsConfig, id: string): string {
  return cfg.templates[id] ?? DEFAULT_TEMPLATES[id];
}

/** Digits of every ops recipient; falls back to the built-in ops number. */
export function opsRecipients(cfg: SmsConfig): string[] {
  return cfg.opsPhones.length > 0 ? cfg.opsPhones : [ADMIN_OPS_PHONE];
}

/** Where a vendor's SMS goes: null = muted, otherwise the digits (override first, then their own phone). */
export function vendorTarget(cfg: SmsConfig, vendorId: string, ownPhone: string): string | null {
  const ov = cfg.vendorOverrides[vendorId];
  if (ov?.mute) return null;
  if (ov?.phone) return ov.phone;
  const digits = ownPhone ? normalizePhone(ownPhone).replace("+", "") : "";
  return digits || null;
}

// ---- loading -------------------------------------------------------------

const CACHE_TTL_MS = 30_000;
let cache: { at: number; cfg: SmsConfig } | null = null;

export function invalidateSmsConfig(): void {
  cache = null;
}

/**
 * Reads admin_config/sms (cached 30 s per isolate, so a save reaches every
 * Worker within half a minute). A db without getDoc, or a failed read, means
 * the defaults: SMS must never depend on this doc being readable.
 */
export async function loadSmsConfig(db: { getDoc?: (path: string) => Promise<Doc | null> }, now = Date.now()): Promise<SmsConfig> {
  if (typeof db.getDoc !== "function") return DEFAULT_SMS_CONFIG;
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.cfg;
  try {
    const cfg = parseSmsConfig(await db.getDoc("admin_config/sms"));
    cache = { at: now, cfg };
    return cfg;
  } catch (e) {
    console.warn("[smsConfig] read failed, using defaults:", e);
    return cache?.cfg ?? DEFAULT_SMS_CONFIG;
  }
}
