import { useEffect, useMemo, useState } from "react";
import { collection, limit, onSnapshot, orderBy, query } from "firebase/firestore";
import { db } from "../../../firebase";
import { Badge, DataTable, PageHeader, Panel, PanelBody, PanelHeader, StatTile, Tabs, dateTime, duration, int, orderCode, pct, timeAgo, type Column } from "../../../components/admin/ui";
import { Funnel } from "../../../components/admin/charts";
import { median, mergeVendors, sumOf, useRecentDays, type VendorDay } from "../../../components/admin/data/metrics";
import { useVendors } from "../../../components/admin/data/vendors";
import { useAdminStatus } from "../lib/useStatus";

interface LinkDoc {
  id: string;
  orderId?: string;
  vendorId?: string;
  createdAt?: unknown;
  firstOpenedAt?: unknown;
  opens?: number;
  actedAt?: unknown;
  action?: string;
}

const ACTION_LABEL: Record<string, string> = { preparing: "Accepted", declined: "Declined", ready_for_pickup: "Marked ready" };

function useRecentLinks() {
  const [rows, setRows] = useState<LinkDoc[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, "vendor_links"), orderBy("createdAt", "desc"), limit(40)),
        (s) => {
          setRows(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<LinkDoc, "id">) })));
          setLoading(false);
        },
        () => setLoading(false)
      ),
    []
  );
  return { rows, loading };
}

export default function LinksSection() {
  const [span, setSpan] = useState<"7" | "30" | "90">("30");
  const { days, loading } = useRecentDays(Number(span));
  const { byId } = useVendors();
  const recent = useRecentLinks();
  const status = useAdminStatus();

  const t = {
    created: sumOf(days, (m) => m.links?.created),
    delivered: sumOf(days, (m) => m.links?.smsDelivered),
    opened: sumOf(days, (m) => m.links?.opened),
    acted: sumOf(days, (m) => m.links?.acted),
    dashboard: sumOf(days, (m) => m.links?.actedViaDashboard),
    expiredUnopened: sumOf(days, (m) => m.links?.expiredUnopened),
  };
  const p50 = (f: (d: (typeof days)[number]) => number | null | undefined) => median(days.map(f).filter((n): n is number => typeof n === "number"));
  const openP50 = p50((d) => d.m?.links?.openP50Sec);
  const actP50 = p50((d) => d.m?.links?.actP50Sec);

  const vendorRows = useMemo(
    () =>
      [...mergeVendors(days).entries()]
        .filter(([, v]) => v.linksCreated > 0)
        .map(([id, v]) => ({ id, name: byId.get(id)?.name || id, ...v })),
    [days, byId]
  );

  const vendorCols: Column<VendorDay & { id: string; name: string }>[] = [
    {
      key: "name",
      header: "Vendor",
      cell: (r) => (
        <span className="flex items-center gap-2 text-content">
          {r.name}
          {r.linksOpened === 0 && <Badge tone="danger">never opens</Badge>}
        </span>
      ),
      sortValue: (r) => r.name,
    },
    { key: "links", header: "Links", align: "right", cell: (r) => int(r.linksCreated), sortValue: (r) => r.linksCreated },
    { key: "open", header: "Opened", align: "right", cell: (r) => pct(r.linksOpened, r.linksCreated), sortValue: (r) => r.linksOpened / Math.max(1, r.linksCreated) },
    { key: "acted", header: "Answered by link", align: "right", cell: (r) => pct(r.linksActed, r.linksCreated), sortValue: (r) => r.linksActed / Math.max(1, r.linksCreated) },
    { key: "exp", header: "Expired", align: "right", cell: (r) => int(r.expired), sortValue: (r) => r.expired, hideOnMobile: true },
  ];

  const recentCols: Column<LinkDoc>[] = [
    { key: "order", header: "Order", cell: (r) => <span className="font-mono text-[13px]">{r.orderId ? orderCode(r.orderId) : "—"}</span> },
    { key: "vendor", header: "Vendor", cell: (r) => byId.get(String(r.vendorId))?.name || r.vendorId || "—", hideOnMobile: true },
    { key: "sent", header: "Sent", cell: (r) => dateTime(r.createdAt) },
    {
      key: "opened",
      header: "Opened",
      cell: (r) => (r.firstOpenedAt ? <span>{timeAgo(r.firstOpenedAt)}{(r.opens || 0) > 1 ? ` · ${r.opens}×` : ""}</span> : <span className="text-content-faint">not yet</span>),
    },
    { key: "acted", header: "Result", cell: (r) => (r.action ? <Badge tone={r.action === "declined" ? "danger" : "success"}>{ACTION_LABEL[r.action] || r.action}</Badge> : <span className="text-content-faint">—</span>) },
  ];

  return (
    <>
      <PageHeader
        title="Vendor links"
        description="The link in each vendor's order SMS: did they open it, and did they answer through it?"
        actions={<Tabs value={span} onChange={setSpan} items={[{ key: "7", label: "7 days" }, { key: "30", label: "30 days" }, { key: "90", label: "90 days" }]} />}
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Opened" value={loading ? "…" : pct(t.opened, t.created)} hint={`${int(t.opened)} of ${int(t.created)} links`} />
        <StatTile label="Answered by link" value={loading ? "…" : pct(t.acted, t.created)} hint={`${int(t.dashboard)} more answered in the dashboard`} />
        <StatTile label="Time to open" value={duration(openP50)} hint="typical, after the SMS was sent" />
        <StatTile label="Time to answer" value={duration(actP50)} hint={`${int(t.expiredUnopened)} expired without being opened`} />
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-5">
        <Panel className="lg:col-span-2 lg:self-start">
          <PanelHeader title="Funnel" description="Opens count only real browsers; SMS-app link previews don't." />
          <PanelBody>
            <Funnel
              steps={[
                { label: "Links sent", value: t.created },
                ...(status?.deliveryReportsConfigured ? [{ label: "SMS delivered", value: t.delivered }] : []),
                { label: "Opened", value: t.opened },
                { label: "Answered by link", value: t.acted },
              ]}
            />
          </PanelBody>
        </Panel>
        <Panel className="lg:col-span-3">
          <PanelHeader title="By vendor" description="Vendors who never open their links need a call, or a different channel." />
          <DataTable rows={vendorRows} rowKey={(r) => r.id} columns={vendorCols} pageSize={10} initialSort={{ key: "links", dir: "desc" }} />
        </Panel>
      </div>

      <Panel>
        <PanelHeader title="Recent links" description="The latest 40, live." />
        <DataTable rows={recent.rows} rowKey={(r) => r.id} columns={recentCols} loading={recent.loading} pageSize={20} />
      </Panel>
    </>
  );
}
