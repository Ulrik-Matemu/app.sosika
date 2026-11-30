/**
 * Web analytics for the admin console, read from PostHog's Query API
 * (HogQL) with a personal API key that never reaches the browser.
 *
 *   POST {POSTHOG_HOST}/api/projects/{POSTHOG_PROJECT_ID}/query/
 *   { "query": { "kind": "HogQLQuery", "query": "SELECT ..." } }
 *
 * Every widget is its own query and fails on its own (null), so one broken
 * query doesn't blank the page. Results are cached in memory for 10 minutes
 * per isolate (the Cache API is a no-op on workers.dev).
 *
 * The only value interpolated into HogQL is `days`, an integer clamped to
 * 1..90. Nothing user-supplied reaches a query string.
 */
import type { Env } from "./env";

export interface HogqlResult {
  columns: string[];
  results: unknown[][];
}

export function posthogConfigured(env: Env): boolean {
  return Boolean(env.POSTHOG_PERSONAL_API_KEY && env.POSTHOG_PROJECT_ID && env.POSTHOG_HOST);
}

export const clampDays = (d: unknown) => Math.min(90, Math.max(1, Math.round(Number(d) || 30)));

/** HogQL for each widget, for the last `days` days. Pure; exported for tests. */
export function webQueries(days: number): Record<string, string> {
  const n = clampDays(days);
  const since = `timestamp >= now() - INTERVAL ${n} DAY`;
  const pageviews = `event = '$pageview' AND ${since}`;
  return {
    daily: `SELECT toDate(timestamp) AS day, count() AS pageviews, uniq(distinct_id) AS visitors FROM events WHERE ${pageviews} GROUP BY day ORDER BY day`,
    totals: `SELECT count() AS pageviews, uniq(distinct_id) AS visitors, uniq(properties.$session_id) AS sessions FROM events WHERE ${pageviews}`,
    paths: `SELECT properties.$pathname AS path, count() AS views, uniq(distinct_id) AS visitors FROM events WHERE ${pageviews} GROUP BY path ORDER BY views DESC LIMIT 15`,
    sources: `SELECT coalesce(nullIf(toString(properties.utm_source), ''), nullIf(toString(properties.$referring_domain), ''), '$direct') AS source, uniq(distinct_id) AS visitors FROM events WHERE ${pageviews} GROUP BY source ORDER BY visitors DESC LIMIT 10`,
    devices: `SELECT coalesce(nullIf(toString(properties.$device_type), ''), 'Unknown') AS device, uniq(distinct_id) AS visitors FROM events WHERE ${pageviews} GROUP BY device ORDER BY visitors DESC`,
    funnel: `SELECT event, uniq(distinct_id) AS users FROM events WHERE event IN ('app_opened', 'checkout_started', 'order_placed') AND ${since} GROUP BY event`,
    exceptions: `SELECT toString(properties.$exception_values) AS message, count() AS n, uniq(distinct_id) AS users FROM events WHERE event = '$exception' AND ${since} GROUP BY message ORDER BY n DESC LIMIT 10`,
    exceptionsDaily: `SELECT toDate(timestamp) AS day, count() AS n FROM events WHERE event = '$exception' AND ${since} GROUP BY day ORDER BY day`,
    vitals: `SELECT quantile(0.75)(toFloat(properties.$web_vitals_LCP_value)) AS lcp, quantile(0.75)(toFloat(properties.$web_vitals_INP_value)) AS inp, quantile(0.75)(toFloat(properties.$web_vitals_CLS_value)) AS cls, quantile(0.75)(toFloat(properties.$web_vitals_FCP_value)) AS fcp, count() AS samples FROM events WHERE event = '$web_vitals' AND ${since}`,
  };
}

async function hogql(env: Env, query: string): Promise<HogqlResult> {
  const host = String(env.POSTHOG_HOST).replace(/\/+$/, "");
  const resp = await fetch(`${host}/api/projects/${encodeURIComponent(String(env.POSTHOG_PROJECT_ID))}/query/`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.POSTHOG_PERSONAL_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query } }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) throw new Error(`PostHog ${resp.status}: ${(await resp.text().catch(() => "")).slice(0, 200)}`);
  const json = (await resp.json()) as Partial<HogqlResult>;
  return { columns: json.columns || [], results: json.results || [] };
}

/** Rows as objects keyed by column name. */
export function rowsOf(r: HogqlResult | null): Record<string, unknown>[] {
  if (!r) return [];
  return r.results.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i]])));
}

const cache = new Map<number, { at: number; data: unknown }>();
const TTL_MS = 10 * 60_000;

export interface WebReport {
  days: number;
  fetchedAt: string;
  errors: Record<string, string>;
  widgets: Record<string, Record<string, unknown>[] | null>;
}

export async function webReport(env: Env, days: unknown, opts: { fresh?: boolean } = {}): Promise<WebReport> {
  const n = clampDays(days);
  const hit = cache.get(n);
  if (!opts.fresh && hit && Date.now() - hit.at < TTL_MS) return hit.data as WebReport;

  const queries = webQueries(n);
  const errors: Record<string, string> = {};
  const widgets: Record<string, Record<string, unknown>[] | null> = {};
  // Three at a time: PostHog limits concurrent queries per project.
  const todo = Object.entries(queries);
  const worker = async () => {
    for (let next = todo.shift(); next; next = todo.shift()) {
      const [name, q] = next;
      try {
        widgets[name] = rowsOf(await hogql(env, q));
      } catch (e) {
        widgets[name] = null;
        errors[name] = e instanceof Error ? e.message : String(e);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  const report = { days: n, fetchedAt: new Date().toISOString(), errors, widgets };
  // Don't cache a total failure (e.g. a bad key) for 10 minutes.
  if (Object.keys(errors).length < Object.keys(webQueries(n)).length) cache.set(n, { at: Date.now(), data: report });
  return report;
}
