/** Formatting shared across the console. All money is TZS. */

export const tzs = (n: unknown) => `TZS ${Math.round(Number(n) || 0).toLocaleString("en-US")}`;

/** 1.2k, 34k, 1.5M: for tight tiles. */
export function compact(n: unknown): string {
  const v = Number(n) || 0;
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(v);
}

export const int = (n: unknown) => Math.round(Number(n) || 0).toLocaleString("en-US");

export const pct = (part: number, whole: number, digits = 0) => (whole > 0 ? `${((part / whole) * 100).toFixed(digits)}%` : "—");

/** Firestore Timestamp | Date | ISO string | millis -> Date. */
export function toDate(v: unknown): Date | null {
  if (!v) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === "object" && v !== null && "toDate" in v && typeof (v as { toDate: unknown }).toDate === "function") {
    return (v as { toDate: () => Date }).toDate();
  }
  if (typeof v === "object" && v !== null && "seconds" in v) return new Date(Number((v as { seconds: number }).seconds) * 1000);
  const d = new Date(v as string | number);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function dateTime(v: unknown): string {
  const d = toDate(v);
  return d ? d.toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
}

export function dateOnly(v: unknown): string {
  const d = toDate(v);
  return d ? d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—";
}

export function timeAgo(v: unknown, now = Date.now()): string {
  const d = toDate(v);
  if (!d) return "—";
  const s = Math.round((now - d.getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** 95 -> "1m 35s", 4000 -> "1h 7m". */
export function duration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** The order code everyone quotes: last 5 chars, upper-case (matches the Worker's shortCode). */
export const orderCode = (id: string) => `#${String(id).slice(-5).toUpperCase()}`;
