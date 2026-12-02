import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { collection, getDocs, limit, orderBy, query, where } from "firebase/firestore";
import { Pencil, Phone, Search, UtensilsCrossed } from "lucide-react";
import { db } from "../../../firebase";
import { useAdminSession } from "../../../components/my-components/adminSession";
import { can } from "../../../lib/adminRole";
import { adminUpdateVendor } from "../../../services/workerApi";
import { Badge, Button, DataTable, DetailList, Input, PageHeader, Panel, Sheet, Switch, Tabs, duration, int, orderCode, pct, statusMeta, tzs, dateTime, notify, useConfirm, type Column, DECLINE_REASONS } from "../../../components/admin/ui";
import { median, mergeVendors, useRecentDays, type VendorDay } from "../../../components/admin/data/metrics";
import { useVendors, type VendorLite } from "../../../components/admin/data/vendors";
import type { AdminOrder } from "../../../components/admin/data/orders";
import EditVendorModal from "../../../components/admin/EditVendorModal";
import { AddVendorForm } from "../../../components/admin/vendors/AddVendorForm";
import { AddMenuItemForm } from "../../../components/admin/vendors/AddMenuItemForm";
import { AddMenuItemsInBulkForm } from "../../../components/admin/vendors/AddMenuItemsInBulkForm";
import type { Vendor } from "../../../pages/mood/types/types";

type Row = VendorLite & { stats: VendorDay | null };

const acceptRate = (s: VendorDay | null) => (s ? pct(s.accepted, s.accepted + s.declined + s.expired) : "—");

function VendorSheet({ vendor, stats, onClose, onChanged }: { vendor: VendorLite; stats: VendorDay | null; onClose: () => void; onChanged: () => void }) {
  const confirm = useConfirm();
  const [orders, setOrders] = useState<AdminOrder[] | null>(null);
  const { role } = useAdminSession();
  const owner = can(role, "settingsWrite");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    getDocs(query(collection(db, "orders"), where("vendor_ids", "array-contains", vendor.id), orderBy("timestamp", "desc"), limit(15)))
      .then((s) => setOrders(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AdminOrder, "id">) }) as AdminOrder)))
      .catch(() => setOrders([]));
  }, [vendor.id]);

  const setField = async (what: "approved" | "open", value: boolean) => {
    if (what === "approved" && !value) {
      const ok = await confirm({ title: `Suspend ${vendor.name}?`, description: "They disappear from the customer app until approved again.", confirmLabel: "Suspend", tone: "danger" });
      if (!ok) return;
    }
    setBusy(what);
    try {
      await adminUpdateVendor(vendor.id, what === "approved" ? { approved: value } : { open: value });
      notify.success(what === "approved" ? (value ? "Approved" : "Suspended") : value ? "Marked open" : "Marked closed");
      onChanged();
    } catch (e) {
      notify.error("Couldn't update the vendor", e);
    } finally {
      setBusy(null);
    }
  };

  const reasons = Object.entries(stats?.declineReasons || {});
  return (
    <>
      <Sheet
        open
        onOpenChange={(o) => !o && onClose()}
        title={
          <span className="flex items-center gap-2">
            {vendor.name}
            <Badge tone={vendor.approved ? "success" : "warning"}>{vendor.approved ? "Approved" : "Not approved"}</Badge>
            {vendor.tier === "premium" && <Badge tone="violet">Premium</Badge>}
          </span>
        }
        description={vendor.phone ? `Phone ${vendor.phone}` : "No phone on file: no order SMS reach this vendor"}
        footer={
          <>
            <Link to={`/admin/menu?vendor=${encodeURIComponent(vendor.id)}`}>
              <Button size="sm">
                <UtensilsCrossed className="h-3.5 w-3.5" /> Menu
              </Button>
            </Link>
            {owner && (
              <Button size="sm" onClick={() => setEditing(true)}>
                <Pencil className="h-3.5 w-3.5" /> Edit profile
              </Button>
            )}
          </>
        }
      >
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-lg border border-edge-2 px-3 py-2.5 text-sm">
            <label className="flex items-center gap-2 text-content-secondary">
              <Switch checked={vendor.approved} disabled={busy === "approved" || !owner} onChange={(v) => void setField("approved", v)} label="Approved" /> Approved
            </label>
            <label className="flex items-center gap-2 text-content-secondary">
              <Switch checked={vendor.open} disabled={busy === "open" || !owner} onChange={(v) => void setField("open", v)} label="Open now" /> Open now
            </label>
            {vendor.phone && (
              <a href={`tel:${vendor.phone}`} className="ml-auto">
                <Button size="sm" variant="ghost">
                  <Phone className="h-3.5 w-3.5" /> Call
                </Button>
              </a>
            )}
          </div>

          <section>
            <h4 className="mb-2 text-xs font-medium text-content-muted">Last 30 days</h4>
            {stats ? (
              <DetailList
                items={[
                  { label: "Orders", value: int(stats.orders) },
                  { label: "Accepted", value: `${acceptRate(stats)} (${int(stats.accepted)})` },
                  { label: "Declined", value: int(stats.declined) },
                  { label: "No reply (expired)", value: int(stats.expired) },
                  { label: "Typical reply time", value: duration(median(stats.acceptSecs)) },
                  { label: "Opened their links", value: pct(stats.linksOpened, stats.linksCreated) },
                  { label: "Answered by link", value: pct(stats.linksActed, stats.linksCreated) },
                  { label: "Order value", value: tzs(stats.gmv) },
                  ...(reasons.length ? [{ label: "Decline reasons", value: reasons.map(([r, n]) => `${DECLINE_REASONS[r] || r} ${n}`).join(", ") }] : []),
                ]}
              />
            ) : (
              <p className="text-sm text-content-muted">No orders in the last 30 days (or the days haven't been rolled up yet).</p>
            )}
          </section>

          <section>
            <h4 className="mb-2 text-xs font-medium text-content-muted">Recent orders</h4>
            <div className="divide-y divide-edge-1 rounded-lg border border-edge-2">
              {orders?.length === 0 && <p className="px-3 py-2 text-sm text-content-muted">No orders yet.</p>}
              {(orders || []).map((o) => {
                const m = statusMeta(o.status);
                return (
                  <div key={o.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span className="font-mono text-[13px] text-content">{orderCode(o.id)}</span>
                    <span className="text-content-muted">{dateTime(o.timestamp)}</span>
                    <span className="tabular-nums text-content-secondary">{tzs(o.totalAmount)}</span>
                    <Badge tone={m.tone}>{m.label}</Badge>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </Sheet>
      {editing && (
        <EditVendorModal
          vendor={{ id: vendor.id, ...vendor.raw } as unknown as Vendor}
          onClose={() => setEditing(false)}
          onVendorUpdated={() => {
            setEditing(false);
            onChanged();
          }}
        />
      )}
    </>
  );
}

function Directory() {
  const { vendors, loading, reload } = useVendors();
  const { days } = useRecentDays(30);
  const stats = useMemo(() => mergeVendors(days), [days]);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "pending" | "no_phone" | "slow">("all");
  const [selected, setSelected] = useState<string | null>(null);

  const rows: Row[] = vendors.map((v) => ({ ...v, stats: stats.get(v.id) || null }));
  const isSlow = (r: Row) => Boolean(r.stats && r.stats.orders >= 3 && (r.stats.expired / r.stats.orders > 0.2 || (r.stats.linksCreated > 0 && r.stats.linksOpened === 0)));
  const filtered = rows.filter((r) => {
    if (q && !r.name.toLowerCase().includes(q.toLowerCase()) && !r.phone.includes(q)) return false;
    if (filter === "pending") return !r.approved;
    if (filter === "no_phone") return !r.phone;
    if (filter === "slow") return isSlow(r);
    return true;
  });

  const columns: Column<Row>[] = [
    {
      key: "name",
      header: "Vendor",
      cell: (r) => (
        <span className="flex flex-wrap items-center gap-1.5 text-content">
          {r.name}
          {!r.approved && <Badge tone="warning">pending</Badge>}
          {!r.phone && <Badge tone="danger">no phone</Badge>}
          {isSlow(r) && <Badge tone="danger">slow to reply</Badge>}
        </span>
      ),
      sortValue: (r) => r.name,
    },
    { key: "open", header: "Open", cell: (r) => (r.open ? <Badge tone="success" dot>Open</Badge> : <Badge>Closed</Badge>), sortValue: (r) => (r.open ? 1 : 0), hideOnMobile: true },
    { key: "orders", header: "Orders (30d)", align: "right", cell: (r) => int(r.stats?.orders), sortValue: (r) => r.stats?.orders || 0 },
    { key: "accept", header: "Accepted", align: "right", cell: (r) => acceptRate(r.stats), sortValue: (r) => (r.stats ? r.stats.accepted / Math.max(1, r.stats.accepted + r.stats.declined + r.stats.expired) : -1), hideOnMobile: true },
    { key: "reply", header: "Reply time", align: "right", cell: (r) => duration(median(r.stats?.acceptSecs || [])), sortValue: (r) => median(r.stats?.acceptSecs || []) ?? 1e9, hideOnMobile: true },
    { key: "links", header: "Opens links", align: "right", cell: (r) => (r.stats?.linksCreated ? pct(r.stats.linksOpened, r.stats.linksCreated) : "—"), hideOnMobile: true },
    { key: "login", header: "Login", cell: (r) => (r.hasLogin ? "Yes" : <span className="text-content-faint">No</span>), hideOnMobile: true },
  ];

  const current = rows.find((r) => r.id === selected) || null;
  return (
    <>
      <Panel>
        <div className="flex flex-col gap-3 border-b border-edge-2 p-3 lg:flex-row lg:items-center lg:justify-between">
          <Tabs
            value={filter}
            onChange={setFilter}
            items={[
              { key: "all", label: "All", count: rows.length },
              { key: "pending", label: "Not approved", count: rows.filter((r) => !r.approved).length },
              { key: "no_phone", label: "No phone", count: rows.filter((r) => !r.phone).length },
              { key: "slow", label: "Slow to reply", count: rows.filter(isSlow).length },
            ]}
          />
          <div className="relative w-full lg:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-content-faint" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or phone" className="pl-8" />
          </div>
        </div>
        <DataTable rows={filtered} columns={columns} rowKey={(r) => r.id} loading={loading} onRowClick={(r) => setSelected(r.id)} initialSort={{ key: "orders", dir: "desc" }} />
      </Panel>
      {current && <VendorSheet key={current.id} vendor={current} stats={current.stats} onClose={() => setSelected(null)} onChanged={reload} />}
    </>
  );
}

export default function VendorsSection() {
  const { role } = useAdminSession();
  const [tab, setTab] = useState<"directory" | "add_vendor" | "add_item" | "bulk">("directory");
  const { vendors, reload } = useVendors();
  const legacyVendors = vendors.map((v) => ({ id: v.id, ...v.raw }) as unknown as Vendor);
  return (
    <>
      <PageHeader
        title="Vendors"
        description="Who's live, who's slow to reply, and who's missing a phone. Open a vendor for their 30-day scorecard."
        actions={
          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { key: "directory", label: "Directory" },
              ...(can(role, "settingsWrite")
                ? [
                    { key: "add_vendor" as const, label: "Add vendor" },
                    { key: "add_item" as const, label: "Add item" },
                    { key: "bulk" as const, label: "Bulk import" },
                  ]
                : []),
            ]}
          />
        }
      />
      {tab === "directory" && <Directory />}
      {tab === "add_vendor" && <AddVendorForm onVendorAdded={reload} />}
      {tab === "add_item" && <AddMenuItemForm vendors={legacyVendors} />}
      {tab === "bulk" && <AddMenuItemsInBulkForm vendors={legacyVendors} />}
    </>
  );
}
