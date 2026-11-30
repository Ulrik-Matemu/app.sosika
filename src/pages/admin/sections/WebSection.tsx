import { useCallback, useEffect, useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import { Badge, Button, EmptyState, PageHeader, Panel, PanelBody, PanelHeader, StatTile, Tabs, int, pct, timeAgo, type Tone } from "../../../components/admin/ui";
import { BarList, Funnel, TrendChart } from "../../../components/admin/charts";
import { adminWebReport, type WebReport } from "../../../services/workerApi";
import { useAdminStatus } from "../lib/useStatus";

type Row = Record<string, unknown>;
const n = (v: unknown) => Number(v) || 0;

/** Core Web Vitals thresholds (good / needs improvement), p75. */
const VITALS: { key: string; label: string; unit: string; good: number; poor: number; fmt: (v: number) => string }[] = [
  { key: "lcp", label: "Largest paint (LCP)", unit: "s", good: 2500, poor: 4000, fmt: (v) => `${(v / 1000).toFixed(1)} s` },
  { key: "inp", label: "Response to taps (INP)", unit: "ms", good: 200, poor: 500, fmt: (v) => `${Math.round(v)} ms` },
  { key: "cls", label: "Layout shift (CLS)", unit: "", good: 0.1, poor: 0.25, fmt: (v) => v.toFixed(2) },
  { key: "fcp", label: "First paint (FCP)", unit: "s", good: 1800, poor: 3000, fmt: (v) => `${(v / 1000).toFixed(1)} s` },
];

const vitalTone = (v: number, good: number, poor: number): { tone: Tone; label: string } =>
  v <= good ? { tone: "success", label: "Good" } : v <= poor ? { tone: "warning", label: "Needs work" } : { tone: "danger", label: "Poor" };

/** "$exception_values" arrives as a JSON array string; show its first message. */
function exceptionText(raw: unknown): string {
  try {
    const arr = JSON.parse(String(raw));
    if (Array.isArray(arr) && arr.length) return String(arr[0]);
  } catch {
    /* plain text */
  }
  return String(raw || "Unknown error");
}

export default function WebSection() {
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const [report, setReport] = useState<WebReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const status = useAdminStatus();

  const load = useCallback(
    (fresh = false) => {
      setLoading(true);
      adminWebReport(Number(days), fresh)
        .then((r) => {
          setReport(r);
          setError(null);
        })
        .catch((e) => setError(e instanceof Error ? e.message : String(e)))
        .finally(() => setLoading(false));
    },
    [days]
  );
  useEffect(() => load(), [load]);

  const w = (name: string): Row[] => report?.widgets?.[name] || [];
  const totals = w("totals")[0] || {};
  const funnel = new Map(w("funnel").map((r) => [String(r.event), n(r.users)]));
  const vitals = w("vitals")[0] || {};
  const errorsTotal = w("exceptionsDaily").reduce((s, r) => s + n(r.n), 0);
  const failed = Object.keys(report?.errors || {});

  const header = (
    <PageHeader
      title="Web"
      description="Visitors and their experience in the customer app (from PostHog; admin and vendor-link pages excluded)."
      actions={
        <>
          <Tabs value={days} onChange={setDays} items={[{ key: "7", label: "7 days" }, { key: "30", label: "30 days" }, { key: "90", label: "90 days" }]} />
          <Button size="sm" onClick={() => load(true)} loading={loading} title="Fetch fresh numbers (otherwise cached 10 min)">
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
          {status?.posthogUrl && (
            <a href={`${status.posthogUrl}/web`} target="_blank" rel="noopener noreferrer">
              <Button size="sm">
                PostHog <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            </a>
          )}
        </>
      }
    />
  );

  if (report && !report.configured) {
    return (
      <>
        {header}
        <Panel>
          <EmptyState
            title="PostHog isn't connected to the Worker yet"
            description="Add a PostHog personal API key (query read) as the Worker secret POSTHOG_PERSONAL_API_KEY, and set POSTHOG_HOST and POSTHOG_PROJECT_ID in wrangler.toml. Steps: docs/infrastructure-plan.md, A1 → PostHog."
          />
        </Panel>
      </>
    );
  }

  return (
    <>
      {header}
      {error && <p className="mb-4 text-sm text-danger-ink">Couldn't load web analytics: {error}</p>}
      {failed.length > 0 && (
        <p className="mb-4 text-xs text-content-muted">
          Some widgets couldn't load ({failed.join(", ")}). {report?.errors?.[failed[0]]}
        </p>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Visitors" value={loading && !report ? "…" : int(totals.visitors)} hint={`${days} days`} />
        <StatTile label="Page views" value={loading && !report ? "…" : int(totals.pageviews)} hint={`${int(totals.sessions)} sessions`} />
        <StatTile label="Placed an order" value={pct(funnel.get("order_placed") || 0, funnel.get("app_opened") || 0, 1)} hint="of visitors who opened the app" />
        <StatTile label="JavaScript errors" value={int(errorsTotal)} hint={report?.fetchedAt ? `updated ${timeAgo(report.fetchedAt)}` : undefined} />
      </div>

      <Panel className="mb-4">
        <PanelHeader title="Visitors per day" />
        <PanelBody>
          <TrendChart data={w("daily").map((r) => ({ day: String(r.day).slice(5), visitors: n(r.visitors) }))} x="day" y="visitors" label="Visitors" />
        </PanelBody>
      </Panel>

      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Panel>
          <PanelHeader title="Top pages" />
          <PanelBody>
            <BarList rows={w("paths").map((r) => ({ label: String(r.path || "/"), value: n(r.views) }))} />
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHeader title="Where visitors come from" description="UTM source, else the referring site." />
          <PanelBody>
            <BarList rows={w("sources").map((r) => ({ label: String(r.source) === "$direct" ? "Direct / app" : String(r.source), value: n(r.visitors) }))} />
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHeader title="Devices" />
          <PanelBody>
            <BarList rows={w("devices").map((r) => ({ label: String(r.device), value: n(r.visitors) }))} />
          </PanelBody>
        </Panel>
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHeader title="From visit to order" description="People who reached each step (not a strict sequence)." />
          <PanelBody>
            <Funnel
              steps={[
                { label: "Opened the app", value: funnel.get("app_opened") || 0 },
                { label: "Started checkout", value: funnel.get("checkout_started") || 0 },
                { label: "Placed an order", value: funnel.get("order_placed") || 0 },
              ]}
            />
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHeader title="Speed" description={`What 75% of visits experience (${int(vitals.samples)} samples).`} />
          <PanelBody>
            <ul className="divide-y divide-edge-1 text-sm">
              {VITALS.map((v) => {
                const val = vitals[v.key];
                const num = typeof val === "number" && Number.isFinite(val) ? val : null;
                const t = num !== null ? vitalTone(num, v.good, v.poor) : null;
                return (
                  <li key={v.key} className="flex items-center justify-between gap-3 py-2">
                    <span className="text-content-secondary">{v.label}</span>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums text-content">{num !== null ? v.fmt(num) : "—"}</span>
                      {t && <Badge tone={t.tone}>{t.label}</Badge>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </PanelBody>
        </Panel>
      </div>

      <Panel>
        <PanelHeader title="Top JavaScript errors" description="Errors customers hit in the app." />
        <PanelBody>
          <BarList
            empty="No errors recorded in this period."
            rows={w("exceptions").map((r) => ({ label: exceptionText(r.message), value: n(r.n), hint: `${int(r.users)} people` }))}
          />
        </PanelBody>
      </Panel>
    </>
  );
}
