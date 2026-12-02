import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CheckCircle2, RefreshCw } from "lucide-react";
import { Badge, Button, DataTable, EmptyState, PageHeader, Panel, PanelBody, PanelHeader, StatTile, Tabs, int, notify, pct, timeAgo, type Column, type Tone } from "../../../components/admin/ui";
import { adminActivityOverview, type ActivityOverview, type AttentionItem } from "../../../services/workerApi";
import { LastSeen } from "./accounts/lastSeen";

const SEVERITY: Record<AttentionItem["severity"], { label: string; tone: Tone }> = {
  high: { label: "Act now", tone: "danger" },
  medium: { label: "Soon", tone: "warning" },
  low: { label: "Keep an eye", tone: "neutral" },
};
const ONLINE_MS = 15 * 60_000;
const DAY_MS = 86_400_000;

type Vendor = ActivityOverview["vendors"][number];
type Rider = ActivityOverview["riders"][number];
const ms = (iso: string | null) => (iso ? new Date(iso).getTime() : null);

export default function ActivitySection() {
  const [data, setData] = useState<ActivityOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"vendors" | "riders">("vendors");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await adminActivityOverview());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const stats = useMemo(() => {
    const now = Date.now();
    const within = (iso: string | null, span: number) => {
      const t = ms(iso);
      return t !== null && now - t < span;
    };
    const v = (data?.vendors ?? []).filter((x) => x.hasLogin);
    return {
      vendorsOnline: v.filter((x) => within(x.lastSeenAt, ONLINE_MS)).length,
      vendorsToday: v.filter((x) => within(x.lastSeenAt, DAY_MS)).length,
      vendorsWithLogin: v.length,
      ridersOnline: (data?.riders ?? []).filter((x) => within(x.lastSeenAt, ONLINE_MS)).length,
      ridersApproved: (data?.riders ?? []).filter((x) => x.status === "approved" && !x.suspended).length,
    };
  }, [data]);

  const vendorCols: Column<Vendor>[] = [
    { key: "name", header: "Vendor", cell: (v) => <span className="text-content">{v.name}</span>, sortValue: (v) => v.name.toLowerCase() },
    { key: "seen", header: "Last seen", cell: (v) => (v.hasLogin ? <LastSeen ms={ms(v.lastSeenAt)} /> : <span className="text-content-muted">No login</span>), sortValue: (v) => ms(v.lastSeenAt) ?? 0 },
    { key: "orders", header: "Orders (30 d)", align: "right", cell: (v) => int(v.orders30), sortValue: (v) => v.orders30 },
    { key: "expired", header: "No reply", align: "right", cell: (v) => (v.orders30 > 0 ? pct(v.expired30, v.orders30) : "—"), sortValue: (v) => (v.orders30 ? v.expired30 / v.orders30 : 0) },
    { key: "status", header: "Status", cell: (v) => <Badge tone={v.approved ? "success" : "warning"}>{v.approved ? "Approved" : "Not approved"}</Badge>, hideOnMobile: true },
  ];
  const riderCols: Column<Rider>[] = [
    { key: "name", header: "Rider", cell: (r) => <span className="text-content">{r.name}</span>, sortValue: (r) => r.name.toLowerCase() },
    { key: "seen", header: "Last seen", cell: (r) => <LastSeen ms={ms(r.lastSeenAt)} />, sortValue: (r) => ms(r.lastSeenAt) ?? 0 },
    { key: "status", header: "Status", cell: (r) => <Badge tone={r.suspended ? "danger" : r.status === "approved" ? "success" : r.status === "submitted" ? "warning" : "neutral"}>{r.suspended ? "Suspended" : r.status.replace(/_/g, " ")}</Badge> },
    { key: "waiting", header: "Waiting", cell: (r) => (r.status === "submitted" && r.submittedAt ? timeAgo(r.submittedAt) : "—"), hideOnMobile: true },
  ];

  return (
    <>
      <PageHeader
        title="Activity"
        description="Who's active, who's gone quiet, and who needs a hand. Last seen blends sign-ins, the app being open and requests to Sosika."
        actions={
          <Button onClick={() => load().then(() => notify.info("Refreshed"))} loading={loading}>
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </Button>
        }
      />
      {error && <p className="mb-4 text-sm text-danger-ink">Couldn't load activity: {error}</p>}

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Vendors online now" value={data ? int(stats.vendorsOnline) : "…"} hint={`of ${stats.vendorsWithLogin} with a login`} />
        <StatTile label="Vendors seen today" value={data ? int(stats.vendorsToday) : "…"} hint="in the last 24 hours" />
        <StatTile label="Riders online now" value={data ? int(stats.ridersOnline) : "…"} hint={`${stats.ridersApproved} approved`} />
        <StatTile label="Needs attention" value={data ? int(data.attention.length) : "…"} hint={data?.attention.some((a) => a.severity === "high") ? "something is urgent" : "nothing urgent"} />
      </div>

      <Panel className="mb-5">
        <PanelHeader title="Needs attention" description="Applications waiting, vendors whose orders keep expiring or who have gone quiet, and customers whose orders keep failing." />
        <PanelBody>
          {data && data.attention.length === 0 && (
            <div className="flex items-center gap-2 text-sm text-content-secondary">
              <CheckCircle2 className="h-4 w-4 text-emerald-ink" /> All clear.
            </div>
          )}
          <ul className="divide-y divide-edge-1">
            {(data?.attention ?? []).map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-medium text-content">
                    <Badge tone={SEVERITY[a.severity].tone}>{SEVERITY[a.severity].label}</Badge>
                    {a.title}
                  </p>
                  <p className="mt-0.5 text-xs text-content-muted">{a.detail}</p>
                </div>
                <Link to={`/admin/accounts?type=${a.type}&q=${encodeURIComponent(a.query)}`} className="shrink-0 text-xs text-accent-ink hover:underline">
                  Open in Accounts →
                </Link>
              </li>
            ))}
          </ul>
        </PanelBody>
      </Panel>

      <div className="mb-3">
        <Tabs value={tab} onChange={setTab} items={[{ key: "vendors", label: "Vendors", count: data?.vendors.length }, { key: "riders", label: "Riders", count: data?.riders.length }]} />
      </div>
      <Panel>
        {tab === "vendors" ? (
          <DataTable rows={data?.vendors ?? []} columns={vendorCols} rowKey={(v) => v.id} loading={loading && !data} initialSort={{ key: "seen", dir: "desc" }} empty={<EmptyState title="No vendors" />} />
        ) : (
          <DataTable rows={data?.riders ?? []} columns={riderCols} rowKey={(r) => r.id} loading={loading && !data} initialSort={{ key: "seen", dir: "desc" }} empty={<EmptyState title="No riders yet" />} />
        )}
      </Panel>
    </>
  );
}
