/**
 * Reads the Worker's daily metrics (workers/src/lib/metrics.ts):
 * `metrics_daily/{YYYY-MM-DD}` for finished days (admin-readable), plus
 * today computed live by POST /admin/metrics/today. Days are EAT (UTC+3).
 */
import { useCallback, useEffect, useState } from "react";
import { collection, documentId, getDocs, query, where } from "firebase/firestore";
import { db } from "../../../firebase";
import { adminMetricsToday } from "../../../services/workerApi";

export interface SmsBucket {
  sent: number;
  accepted: number;
  delivered: number;
  failed: number;
  send_failed: number;
  credits: number;
}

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

export interface DayMetricsDoc {
  day: string;
  final: boolean;
  orders: { placed: number; byStatus: Record<string, number>; byOption: Record<string, number>; kept: number };
  money: { gmv: number; food: number; delivery: number; service: number; aov: number };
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
  sms: SmsBucket & { byRole: Record<string, SmsBucket>; byKey: Record<string, SmsBucket>; deliveryP50Sec: number | null; errors: Record<string, number> };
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

const EAT_MS = 3 * 3600_000;
export const eatDay = (d = new Date()) => new Date(d.getTime() + EAT_MS).toISOString().slice(0, 10);
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
export function dayList(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
/** "Mon 1 Dec" for an EAT day string. */
export const dayLabel = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** Finished days in [from, to] (missing days simply aren't in the map). */
export function useMetricsDays(from: string, to: string) {
  const [days, setDays] = useState<Map<string, DayMetricsDoc>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    getDocs(query(collection(db, "metrics_daily"), where(documentId(), ">=", from), where(documentId(), "<=", to)))
      .then((snap) => {
        if (!alive) return;
        setDays(new Map(snap.docs.map((d) => [d.id, d.data() as DayMetricsDoc])));
        setError(null);
      })
      .catch((e) => alive && setError(e))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [from, to, tick]);
  return { days, loading, error, reload: useCallback(() => setTick((t) => t + 1), []) };
}

/** Today so far, computed live by the Worker (cached there for 60 s). */
export function useTodayMetrics() {
  const [today, setToday] = useState<DayMetricsDoc | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const load = useCallback((fresh = false) => {
    setLoading(true);
    adminMetricsToday(fresh)
      .then((r) => {
        setToday(r.metrics);
        setError(null);
      })
      .catch((e) => setError(e))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => load(), [load]);
  return { today, loading, error, refresh: () => load(true) };
}

/** The last `n` days including today: finished days from Firestore + today live. */
export function useRecentDays(n: number) {
  const today = eatDay();
  const from = addDays(today, -(n - 1));
  const hist = useMetricsDays(from, addDays(today, -1));
  const live = useTodayMetrics();
  const all = new Map(hist.days);
  if (live.today) all.set(today, live.today);
  return {
    days: dayList(from, today).map((d) => ({ day: d, m: all.get(d) || null })),
    loading: hist.loading || live.loading,
    error: hist.error || live.error,
    today: live.today,
    refresh: () => {
      hist.reload();
      live.refresh();
    },
    missingDays: dayList(from, addDays(today, -1)).filter((d) => !hist.days.has(d)),
  };
}

/** Sum a number across days (missing days count as 0). */
export const sumOf = (days: { m: DayMetricsDoc | null }[], f: (m: DayMetricsDoc) => number) => days.reduce((n, d) => n + (d.m ? Number(f(d.m)) || 0 : 0), 0);

/** Median of all values (e.g. accept latencies across days). */
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.ceil(s.length / 2) - 1];
}

/** Per-vendor totals across days. */
export function mergeVendors(days: { m: DayMetricsDoc | null }[]): Map<string, VendorDay> {
  const out = new Map<string, VendorDay>();
  for (const { m } of days) {
    for (const [id, v] of Object.entries(m?.vendors || {})) {
      const t = out.get(id) || { orders: 0, accepted: 0, declined: 0, expired: 0, gmv: 0, acceptSecs: [], declineReasons: {}, linksCreated: 0, linksOpened: 0, linksActed: 0 };
      t.orders += v.orders || 0;
      t.accepted += v.accepted || 0;
      t.declined += v.declined || 0;
      t.expired += v.expired || 0;
      t.gmv += v.gmv || 0;
      t.acceptSecs.push(...(v.acceptSecs || []));
      for (const [r, n] of Object.entries(v.declineReasons || {})) t.declineReasons[r] = (t.declineReasons[r] || 0) + n;
      t.linksCreated += v.linksCreated || 0;
      t.linksOpened += v.linksOpened || 0;
      t.linksActed += v.linksActed || 0;
      out.set(id, t);
    }
  }
  return out;
}
