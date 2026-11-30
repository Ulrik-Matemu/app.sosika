/**
 * Order display helpers shared by the vendor dashboard and customer pages.
 * The short code matches workers/src/lib/smsText.ts shortCode, so the code
 * in the SMS, the dashboard and the customer's app is the same.
 */

/** "#A7K2Q": last 5 characters of the order id, upper-cased. */
export function shortOrderCode(orderId: string | undefined): string {
  return orderId ? `#${orderId.slice(-5).toUpperCase()}` : "#-----";
}

const LABELS: Record<string, string> = {
  pending: "Awaiting your reply",
  preparing: "Preparing",
  ready_for_pickup: "Ready",
  out_for_delivery: "On the way",
  delivered: "Delivered",
  declined: "Declined",
  expired: "Expired (no reply)",
  cancelled: "Cancelled",
};

/** Vendor-facing status label. */
export function statusLabel(status: string | undefined): string {
  return LABELS[status ?? ""] ?? status ?? "";
}

/** Firestore Timestamp, {seconds}, ISO string or Date -> Date (or null). */
export function toDateLoose(v: unknown): Date | null {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v === "object") {
    const o = v as { toDate?: () => Date; seconds?: number };
    if (typeof o.toDate === "function") return o.toDate();
    if (typeof o.seconds === "number") return new Date(o.seconds * 1000);
    return null;
  }
  const d = new Date(v as string | number);
  return Number.isNaN(d.getTime()) ? null : d;
}
