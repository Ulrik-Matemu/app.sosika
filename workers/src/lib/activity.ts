/**
 * Pure helpers behind the admin Activity page and the per-account activity tab:
 * turning scattered records (orders, status events, SMS, vendor links, audit,
 * review logs, wallet) into one timeline, and working out which accounts need a
 * human. No I/O, so it's all tested directly (test/activity.test.ts).
 */
import { CATALOG } from "./smsCatalog";
import { shortCode } from "./smsText";

type Doc = Record<string, unknown>;
export interface Row {
  id: string;
  data: Doc;
}

export interface TimelineEvent {
  /** ISO time. */
  at: string;
  kind: "order" | "status" | "sms" | "link" | "audit" | "review" | "wallet";
  title: string;
  detail?: string;
}

/** Firestore timestamps arrive as ISO strings; older docs may hold a Date or an ISO string already. */
export function isoOf(v: unknown): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === "string" && v) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

const STATUS_WORDS: Record<string, string> = {
  pending: "waiting for the vendor",
  preparing: "being prepared",
  ready_for_pickup: "ready",
  out_for_delivery: "out for delivery",
  delivered: "delivered",
  declined: "declined",
  expired: "expired (no reply)",
  cancelled: "cancelled",
};
const FAILED = new Set(["declined", "expired", "cancelled"]);
const tzs = (n: unknown) => `TZS ${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
const ev = (at: unknown, kind: TimelineEvent["kind"], title: string, detail?: string): TimelineEvent[] => {
  const iso = isoOf(at);
  return iso ? [{ at: iso, kind, title, ...(detail ? { detail } : {}) }] : [];
};

/** "Placed order #A7K2Q" at placement, plus where it ended up. */
export function orderEvents(orders: Row[], who: "customer" | "vendor" | "rider"): TimelineEvent[] {
  return orders.flatMap(({ id, data }) => {
    const code = `#${shortCode(id)}`;
    const status = String(data.status ?? "");
    const placed = who === "customer" ? `Placed order ${code}` : who === "vendor" ? `Received order ${code}` : `Order ${code} assigned`;
    const out = ev(data.timestamp, "order", placed, `${tzs(data.totalAmount)}${data.vendor_name ? ` · ${String(data.vendor_name).slice(0, 40)}` : ""}`);
    const last = isoOf(data.lastTransitionAt);
    if (last && status && status !== "pending") out.push(...ev(last, "status", `Order ${code} ${STATUS_WORDS[status] ?? status}`));
    return out;
  });
}

/** order_events: who moved an order, and an admin acting as them is called out. */
export function statusEvents(docs: Row[]): TimelineEvent[] {
  return docs.flatMap(({ data }) => {
    const actor = (data.actor ?? {}) as Doc;
    const via = typeof actor.via === "string" ? " (an admin, logged in as them)" : "";
    const by = actor.kind === "vendor_link" ? "via the SMS link" : actor.kind === "system" ? "automatically" : actor.kind === "admin" ? "by an admin" : "";
    return ev(data.at ?? data.timestamp, "status", `Moved order #${shortCode(String(data.orderId ?? ""))} to ${STATUS_WORDS[String(data.to)] ?? String(data.to)}${via}`, by);
  });
}

export function linkEvents(docs: Row[]): TimelineEvent[] {
  return docs.flatMap(({ data }) => {
    const code = `#${shortCode(String(data.orderId ?? ""))}`;
    return [
      ...ev(data.firstOpenedAt, "link", `Opened the reply link for ${code}`, Number(data.opens) > 1 ? `${Number(data.opens)} times` : undefined),
      ...ev(data.actedAt, "link", `Answered ${code} from the link`, data.action ? String(data.action).replace(/_/g, " ") : undefined),
    ];
  });
}

const smsLabel = (key: string, role: string): string => {
  const wantRole = role === "admin" ? "ops" : role;
  return (CATALOG.find((e) => e.key === key && e.role === wantRole) ?? CATALOG.find((e) => e.key === key))?.label ?? key.replace(/_/g, " ");
};

export function smsEvents(docs: Row[]): TimelineEvent[] {
  return docs.flatMap(({ data }) => {
    const status = String(data.status ?? "");
    const outcome = status === "delivered" ? "delivered" : status === "failed" ? "not delivered" : status === "send_failed" ? "not sent" : "sent";
    return ev(data.sentAt, "sms", `SMS ${outcome}: ${smsLabel(String(data.key ?? ""), String(data.role ?? ""))}`, data.error ? String(data.error) : undefined);
  });
}

const AUDIT_WORDS: Record<string, string> = {
  update_account: "Details changed by an admin",
  create_account: "Account created by an admin",
  reset_credential: "Sign-in reset by an admin",
  disable_user: "Sign-in blocked by an admin",
  enable_user: "Sign-in allowed again by an admin",
  revoke_sessions: "Signed out everywhere by an admin",
  impersonate_start: "An admin logged in as them",
  update_vendor: "Vendor status changed by an admin",
  rider_approve: "Rider approved",
  rider_reject: "Rider rejected",
  rider_needs_resubmission: "Rider asked to resubmit documents",
  rider_suspend: "Rider suspended",
  rider_unsuspend: "Rider suspension lifted",
  reveal_nida: "An admin viewed their NIDA number",
};
export function auditEvents(docs: Row[]): TimelineEvent[] {
  return docs.flatMap(({ data }) => {
    const action = String(data.action ?? "");
    const d = (data.details ?? {}) as Doc;
    const detail = [data.email ? `by ${String(data.email)}` : "", typeof d.reason === "string" && d.reason ? `“${d.reason}”` : "", typeof d.note === "string" && d.note ? `“${d.note}”` : ""].filter(Boolean).join(" ");
    return ev(data.at, "audit", AUDIT_WORDS[action] ?? action.replace(/_/g, " "), detail || undefined);
  });
}

const REVIEW_WORDS: Record<string, string> = { submitted: "Submitted their application", resubmitted: "Resubmitted documents", approve: "Approved", reject: "Rejected", needs_resubmission: "Asked to resubmit", suspend: "Suspended", unsuspend: "Suspension lifted" };
export function reviewEvents(docs: Row[]): TimelineEvent[] {
  return docs.flatMap(({ data }) => ev(data.timestamp, "review", REVIEW_WORDS[String(data.action)] ?? String(data.action ?? ""), typeof data.note === "string" && data.note ? data.note : undefined));
}

export function walletEvents(docs: Row[]): TimelineEvent[] {
  return docs.flatMap(({ data }) => ev(data.timestamp, "wallet", `Sosika Cash ${Number(data.amount) >= 0 ? "+" : ""}${tzs(data.amount)}`, String(data.description ?? data.type ?? "").slice(0, 80) || undefined));
}

/** Newest first, duplicates (same time and text) dropped, capped. */
export function mergeTimeline(lists: TimelineEvent[][], limit = 80): TimelineEvent[] {
  const seen = new Set<string>();
  return lists
    .flat()
    .sort((a, b) => b.at.localeCompare(a.at))
    .filter((e) => {
      const k = `${e.at}|${e.title}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, limit);
}

// ---- who needs attention ---------------------------------------------------

export interface SeenInfo {
  /** Firebase Auth's last token refresh (the app being open). */
  activeAt: string | null;
  signInAt: string | null;
  /** Last authenticated Worker request. */
  presenceAt: string | null;
}

/** The most recent sign of life, as ms (null = never seen). */
export function lastSeenMs(s: SeenInfo | undefined): number | null {
  if (!s) return null;
  const times = [s.activeAt, s.signInAt, s.presenceAt].map((t) => (t ? new Date(t).getTime() : NaN)).filter((n) => !Number.isNaN(n));
  return times.length ? Math.max(...times) : null;
}

export interface VendorInput {
  id: string;
  name: string;
  approved: boolean;
  hasLogin: boolean;
}
export interface RiderInput {
  id: string;
  name: string;
  status: string;
  suspended: boolean;
  submittedAt: string | null;
}
export interface VendorStats {
  orders: number;
  accepted: number;
  declined: number;
  expired: number;
}
export interface AttentionItem {
  id: string;
  kind: "rider_waiting" | "vendor_dormant" | "vendor_expiring" | "orders_failing";
  severity: "high" | "medium" | "low";
  type: "vendor" | "rider" | "customer";
  title: string;
  detail: string;
  /** What to search for in Accounts to find them. */
  query: string;
}

const DAY = 86_400_000;
const rank = { high: 0, medium: 1, low: 2 } as const;
const ago = (ms: number) => (ms >= DAY ? `${Math.floor(ms / DAY)} day${Math.floor(ms / DAY) === 1 ? "" : "s"}` : `${Math.max(1, Math.floor(ms / 3_600_000))} h`);

export function buildAttention(i: {
  now: number;
  vendors: VendorInput[];
  riders: RiderInput[];
  seen: Map<string, SeenInfo>;
  vendorStats: Map<string, VendorStats>;
  /** Recent orders that went wrong, one entry per order. */
  failedOrders: { phone: string; status: string }[];
}): AttentionItem[] {
  const out: AttentionItem[] = [];

  for (const r of i.riders) {
    if (r.status !== "submitted" || !r.submittedAt) continue;
    const waited = i.now - new Date(r.submittedAt).getTime();
    if (waited >= DAY) out.push({ id: `rider_waiting:${r.id}`, kind: "rider_waiting", severity: waited >= 3 * DAY ? "high" : "medium", type: "rider", title: `${r.name} has waited ${ago(waited)} for review`, detail: "Their application is still in the review queue.", query: r.name });
  }

  for (const v of i.vendors) {
    if (!v.approved) continue;
    const stats = i.vendorStats.get(v.id);
    if (stats && stats.orders >= 3 && stats.expired / stats.orders >= 0.3) {
      const pct = Math.round((stats.expired / stats.orders) * 100);
      out.push({ id: `vendor_expiring:${v.id}`, kind: "vendor_expiring", severity: pct >= 50 ? "high" : "medium", type: "vendor", title: `${v.name}: ${pct}% of orders expired`, detail: `${stats.expired} of ${stats.orders} orders in 30 days got no reply.`, query: v.name });
    }
    if (v.hasLogin) {
      const last = lastSeenMs(i.seen.get(v.id));
      const idle = last === null ? Infinity : i.now - last;
      if (idle >= 7 * DAY) {
        const quiet = !stats || stats.orders === 0;
        out.push({
          id: `vendor_dormant:${v.id}`,
          kind: "vendor_dormant",
          severity: idle >= 14 * DAY && quiet ? "medium" : "low",
          type: "vendor",
          title: `${v.name} hasn't been seen ${idle === Infinity ? "yet" : `for ${ago(idle)}`}`,
          detail: quiet ? "No orders in the last 30 days either." : `${stats!.orders} orders in 30 days, so they may be answering by SMS link.`,
          query: v.name,
        });
      }
    }
  }

  const byPhone = new Map<string, number>();
  for (const o of i.failedOrders) if (o.phone && FAILED.has(o.status)) byPhone.set(o.phone, (byPhone.get(o.phone) || 0) + 1);
  for (const [phone, n] of byPhone) {
    if (n >= 3) {
      const shown = phone.startsWith("255") ? `0${phone.slice(3)}` : phone;
      out.push({ id: `orders_failing:${phone}`, kind: "orders_failing", severity: n >= 5 ? "high" : "medium", type: "customer", title: `${n} orders for ${shown} didn't go through`, detail: "Declined, expired or cancelled in the last 14 days. They may need a call.", query: shown });
    }
  }

  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || a.title.localeCompare(b.title));
}
