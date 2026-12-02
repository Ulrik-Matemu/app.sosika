/**
 * Daily business metrics for the admin console. One pure function,
 * computeDay(), turns one EAT day's orders, SMS records and vendor links into
 * a `metrics_daily/{YYYY-MM-DD}` document. The nightly rollup
 * (scheduled/rollupMetrics.ts) writes it; the admin "today" view computes the
 * same thing live without writing.
 *
 * Days are East Africa Time (UTC+3, no DST), the day Sosika's customers and
 * vendors live in.
 */

type Doc = Record<string, unknown>;

const EAT_OFFSET_MS = 3 * 3600_000;

/** "2026-11-30" for the EAT calendar day containing `d`. */
export function eatDay(d: Date): string {
  return new Date(d.getTime() + EAT_OFFSET_MS).toISOString().slice(0, 10);
}

/** [start, end) of an EAT day, as UTC instants. */
export function eatDayRange(day: string): { start: Date; end: Date } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`bad day ${day}`);
  const start = new Date(Date.parse(`${day}T00:00:00Z`) - EAT_OFFSET_MS);
  return { start, end: new Date(start.getTime() + 24 * 3600_000) };
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 24 * 3600_000).toISOString().slice(0, 10);
}

/** Hour 0-23 in EAT. */
const eatHour = (d: Date) => new Date(d.getTime() + EAT_OFFSET_MS).getUTCHours();

export function toDate(v: unknown): Date | null {
  if (v instanceof Date) return v;
  if (typeof v !== "string" && typeof v !== "number") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const secondsBetween = (a: unknown, b: unknown): number | null => {
  const da = toDate(a);
  const db = toDate(b);
  if (!da || !db) return null;
  const s = (db.getTime() - da.getTime()) / 1000;
  return s >= 0 ? Math.round(s) : null;
};

/** Nearest-rank percentile; null for no data. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

const inc = (m: Record<string, number>, k: string, by = 1) => {
  m[k] = (m[k] || 0) + by;
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);

/** The vendor's new-order SMS (the one carrying the link): key "placed", role "vendor". */
export const isVendorPlacedSms = (m: Doc) => m.role === "vendor" && m.key === "placed";

/** Orders that didn't happen: no money counted. */
export const LOST_STATUSES = new Set(["declined", "expired", "cancelled"]);

export interface DayInput {
  day: string;
  final: boolean;
  now: Date;
  /** Orders placed on `day`, each with a stable customer key (hash of the phone) or null. */
  orders: { id: string; data: Doc; customerKey: string | null }[];
  /** `sms_messages` sent on `day`. */
  sms: Doc[];
  /** `vendor_links` created on `day`. */
  links: { id: string; data: Doc }[];
  /** For each customer key: the first day they ordered before `day`, or null for first-timers. */
  priorFirstDay: Map<string, string | null>;
}

interface SmsBucket {
  sent: number;
  accepted: number;
  delivered: number;
  failed: number;
  send_failed: number;
  credits: number;
}

const smsBucket = (): SmsBucket => ({ sent: 0, accepted: 0, delivered: 0, failed: 0, send_failed: 0, credits: 0 });

export interface VendorDay {
  orders: number;
  accepted: number;
  declined: number;
  expired: number;
  gmv: number;
  acceptSecs: number[];
  declineReasons: Record<string, number>;
  linksCreated: number;
  linksOpened: number;
  linksActed: number;
}

const vendorDay = (): VendorDay => ({
  orders: 0,
  accepted: 0,
  declined: 0,
  expired: 0,
  gmv: 0,
  acceptSecs: [],
  declineReasons: {},
  linksCreated: 0,
  linksOpened: 0,
  linksActed: 0,
});

export interface DayMetrics {
  day: string;
  final: boolean;
  computedAt: Date;
  orders: { placed: number; byStatus: Record<string, number>; byOption: Record<string, number>; kept: number };
  money: { gmv: number; food: number; delivery: number; service: number; aov: number };
  /** Orders placed per EAT hour, 0-23. */
  hours: number[];
  response: {
    accepted: number;
    declined: number;
    expired: number;
    cancelled: number;
    acceptP50Sec: number | null;
    acceptP90Sec: number | null;
    declineReasons: Record<string, number>;
    acceptedBy: Record<string, number>;
  };
  sms: SmsBucket & {
    byRole: Record<string, SmsBucket>;
    byKey: Record<string, SmsBucket>;
    deliveryP50Sec: number | null;
    errors: Record<string, number>;
  };
  links: {
    created: number;
    smsDelivered: number;
    opened: number;
    acted: number;
    actedViaDashboard: number;
    expiredUnopened: number;
    openP50Sec: number | null;
    actP50Sec: number | null;
  };
  vendors: Record<string, VendorDay>;
  items: Record<string, { name: string; qty: number; revenue: number }>;
  customers: { unique: number; new: number; returning: number };
}

const MAX_LATENCIES = 200;
const MAX_ITEMS = 100;
const MAX_ERRORS = 10;

/** Firestore map keys can't contain "/" etc. well in paths; keep ids tame. */
export const safeKey = (s: unknown) => String(s ?? "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100) || "unknown";

export function computeDay(input: DayInput): DayMetrics {
  const byStatus: Record<string, number> = {};
  const byOption: Record<string, number> = {};
  const hours = new Array<number>(24).fill(0);
  const money = { gmv: 0, food: 0, delivery: 0, service: 0, aov: 0 };
  const declineReasons: Record<string, number> = {};
  const acceptedBy: Record<string, number> = {};
  const acceptSecs: number[] = [];
  const vendors: Record<string, VendorDay> = {};
  const items: Record<string, { name: string; qty: number; revenue: number }> = {};
  const customerKeys = new Set<string>();
  let kept = 0;
  const vd = (id: string) => (vendors[safeKey(id)] ||= vendorDay());
  const ordersById = new Map(input.orders.map((o) => [o.id, o.data]));

  for (const { data: o, customerKey } of input.orders) {
    const status = String(o.status || "unknown");
    inc(byStatus, status);
    inc(byOption, String(o.deliveryOption || "unknown"));
    const placed = toDate(o.timestamp);
    if (placed) hours[eatHour(placed)]++;
    if (customerKey) customerKeys.add(customerKey);

    const vendorIds = (Array.isArray(o.vendor_ids) ? o.vendor_ids : []).map(String);
    const lost = LOST_STATUSES.has(status);
    const total = num(o.totalAmount);
    if (!lost) {
      kept++;
      money.gmv += total;
      money.food += num(o.subtotal);
      money.delivery += num(o.deliveryFee);
      money.service += num(o.serviceFee);
      for (const it of (Array.isArray(o.cart) ? o.cart : []) as Doc[]) {
        const key = safeKey(it.id);
        const qty = Math.max(1, Math.round(num(it.quantity) || 1));
        const row = (items[key] ||= { name: String(it.name ?? "").slice(0, 40), qty: 0, revenue: 0 });
        row.qty += qty;
        row.revenue += qty * num(it.price);
      }
    }

    const accepted = Boolean(o.acceptedAt);
    const latency = accepted ? secondsBetween(o.timestamp, o.acceptedAt) : null;
    if (accepted) {
      // Older orders predate acceptedBy; lastTransitionBy is right for them until they move on.
      inc(acceptedBy, String(o.acceptedBy || (status === "preparing" ? o.lastTransitionBy : "") || "unknown"));
      if (latency !== null) acceptSecs.push(latency);
    }
    if (status === "declined") inc(declineReasons, String(o.declineReason || "unknown"));

    for (const vid of vendorIds) {
      const v = vd(vid);
      v.orders++;
      if (!lost) v.gmv += vendorIds.length === 1 ? total : 0;
      if (accepted) {
        v.accepted++;
        if (latency !== null && v.acceptSecs.length < MAX_LATENCIES) v.acceptSecs.push(latency);
      }
      if (status === "declined") {
        v.declined++;
        inc(v.declineReasons, String(o.declineReason || "unknown"));
      }
      if (status === "expired") v.expired++;
    }
  }
  money.aov = kept > 0 ? Math.round(money.gmv / kept) : 0;

  // SMS
  const sms = { ...smsBucket(), byRole: {} as Record<string, SmsBucket>, byKey: {} as Record<string, SmsBucket>, deliveryP50Sec: null as number | null, errors: {} as Record<string, number> };
  const deliverySecs: number[] = [];
  const deliveredVendorSms = new Set<string>(); // `${orderId}|${vendorId}`
  for (const m of input.sms) {
    const status = String(m.status || "accepted") as keyof SmsBucket;
    const credits = num(m.credits);
    for (const b of [sms, (sms.byRole[safeKey(m.role)] ||= smsBucket()), (sms.byKey[safeKey(m.key)] ||= smsBucket())]) {
      b.sent++;
      if (status === "accepted" || status === "delivered" || status === "failed" || status === "send_failed") b[status]++;
      b.credits += credits;
    }
    if (m.error && status !== "delivered") inc(sms.errors, String(m.error).slice(0, 60));
    if (status === "delivered") {
      const s = secondsBetween(m.sentAt, m.deliveredAt);
      if (s !== null) deliverySecs.push(s);
      if (isVendorPlacedSms(m)) deliveredVendorSms.add(`${m.orderId}|${m.vendorId}`);
    }
  }
  sms.deliveryP50Sec = percentile(deliverySecs, 50);
  sms.errors = Object.fromEntries(Object.entries(sms.errors).sort((a, b) => b[1] - a[1]).slice(0, MAX_ERRORS));

  // Vendor links
  const links = { created: 0, smsDelivered: 0, opened: 0, acted: 0, actedViaDashboard: 0, expiredUnopened: 0, openP50Sec: null as number | null, actP50Sec: null as number | null };
  const openSecs: number[] = [];
  const actSecs: number[] = [];
  for (const { data: l } of input.links) {
    links.created++;
    const vid = String(l.vendorId || "");
    const v = vid ? vd(vid) : null;
    if (v) v.linksCreated++;
    const order = ordersById.get(String(l.orderId || ""));
    if (deliveredVendorSms.has(`${l.orderId}|${vid}`)) links.smsDelivered++;
    const opened = Boolean(l.firstOpenedAt);
    if (opened) {
      links.opened++;
      if (v) v.linksOpened++;
      const s = secondsBetween(l.createdAt, l.firstOpenedAt);
      if (s !== null) openSecs.push(s);
    }
    const acted = Boolean(l.actedAt) || order?.acceptedBy === "vendor_link" || order?.declinedBy === "vendor_link";
    if (acted) {
      links.acted++;
      if (v) v.linksActed++;
      const s = secondsBetween(l.createdAt, l.actedAt);
      if (s !== null) actSecs.push(s);
    } else if (order && (order.acceptedBy === "vendor" || order.declinedBy === "vendor")) {
      links.actedViaDashboard++;
    }
    if (!opened && order?.status === "expired") links.expiredUnopened++;
  }
  links.openP50Sec = percentile(openSecs, 50);
  links.actP50Sec = percentile(actSecs, 50);

  // Customers: new = no order before this day.
  let newCustomers = 0;
  for (const k of customerKeys) {
    const prior = input.priorFirstDay.get(k);
    if (!prior || prior >= input.day) newCustomers++;
  }

  const topItems = Object.entries(items)
    .sort((a, b) => b[1].revenue - a[1].revenue || b[1].qty - a[1].qty)
    .slice(0, MAX_ITEMS);

  return {
    day: input.day,
    final: input.final,
    computedAt: input.now,
    orders: { placed: input.orders.length, byStatus, byOption, kept },
    money,
    hours,
    response: {
      accepted: Object.values(acceptedBy).reduce((a, b) => a + b, 0),
      declined: byStatus.declined || 0,
      expired: byStatus.expired || 0,
      cancelled: byStatus.cancelled || 0,
      acceptP50Sec: percentile(acceptSecs, 50),
      acceptP90Sec: percentile(acceptSecs, 90),
      declineReasons,
      acceptedBy,
    },
    sms,
    links,
    vendors,
    items: Object.fromEntries(topItems),
    customers: { unique: customerKeys.size, new: newCustomers, returning: customerKeys.size - newCustomers },
  };
}
