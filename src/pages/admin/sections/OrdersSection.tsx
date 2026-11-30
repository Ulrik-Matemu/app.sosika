import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Search } from "lucide-react";
import {
  Badge,
  DataTable,
  DateRangePicker,
  Input,
  PageHeader,
  Panel,
  StatTile,
  Tabs,
  LOST_STATUSES,
  dateTime,
  int,
  orderCode,
  statusMeta,
  toDate,
  tzs,
  useDateRange,
  type Column,
} from "../../../components/admin/ui";
import { useOrdersInRange, ORDER_LIMIT, type AdminOrder } from "../../../components/admin/data/orders";
import { OrderSheet } from "./OrderSheet";

const STATUS_TABS = ["all", "pending", "preparing", "ready_for_pickup", "out_for_delivery", "delivered", "declined", "expired", "cancelled"] as const;
type StatusTab = (typeof STATUS_TABS)[number];

export default function OrdersSection() {
  const dr = useDateRange("7d");
  const { orders, loading, error, capped } = useOrdersInRange(dr.range);
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState<StatusTab>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const q = params.get("q") || "";

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: orders.length };
    for (const o of orders) c[o.status] = (c[o.status] || 0) + 1;
    return c;
  }, [orders]);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase().replace(/^#/, "");
    const digits = term.replace(/\D/g, "");
    return orders.filter((o) => {
      if (status !== "all" && o.status !== status) return false;
      if (!term) return true;
      return (
        o.id.toLowerCase().includes(term) ||
        (digits.length >= 4 && String(o.phone || "").replace(/\D/g, "").includes(digits.replace(/^0/, ""))) ||
        String(o.vendor_name || "").toLowerCase().includes(term)
      );
    });
  }, [orders, status, q]);

  const kept = orders.filter((o) => !LOST_STATUSES.has(o.status));
  const active = orders.filter((o) => ["pending", "preparing", "ready_for_pickup", "out_for_delivery"].includes(o.status)).length;
  const lost = orders.length - kept.length;
  const volume = kept.reduce((n, o) => n + (Number(o.totalAmount) || 0), 0);

  const columns: Column<AdminOrder>[] = [
    { key: "code", header: "Order", cell: (o) => <span className="font-mono text-[13px] text-content">{orderCode(o.id)}</span> },
    { key: "placed", header: "Placed", cell: (o) => dateTime(o.timestamp), sortValue: (o) => toDate(o.timestamp)?.getTime() ?? 0 },
    { key: "vendor", header: "Vendor", cell: (o) => o.vendor_name || "—", sortValue: (o) => String(o.vendor_name || ""), hideOnMobile: true },
    { key: "phone", header: "Customer", cell: (o) => <span className="font-mono text-[13px]">{o.phone || "—"}</span>, hideOnMobile: true },
    { key: "option", header: "Type", cell: (o) => (o.deliveryOption === "pickup" ? "Pickup" : "Delivery"), hideOnMobile: true },
    { key: "total", header: "Total", align: "right", cell: (o) => tzs(o.totalAmount), sortValue: (o) => Number(o.totalAmount) || 0 },
    {
      key: "status",
      header: "Status",
      cell: (o) => {
        const m = statusMeta(o.status);
        return <Badge tone={m.tone}>{m.label}</Badge>;
      },
      sortValue: (o) => o.status,
    },
  ];

  const current = orders.find((o) => o.id === selected) || null;

  return (
    <>
      <PageHeader title="Orders" description="Every order in the range, live. Open one to see details or change its status." actions={<DateRangePicker {...dr} />} />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Orders" value={int(orders.length)} hint={dr.range.label} />
        <StatTile label="In progress" value={int(active)} hint="awaiting vendor → on the way" />
        <StatTile label="Lost" value={int(lost)} hint="declined, no reply, cancelled" />
        <StatTile label="Order value" value={tzs(volume)} hint="excluding lost orders" />
      </div>

      <Panel>
        <div className="flex flex-col gap-3 border-b border-edge-2 p-3 lg:flex-row lg:items-center lg:justify-between">
          <Tabs
            value={status}
            onChange={setStatus}
            items={STATUS_TABS.map((s) => ({ key: s, label: s === "all" ? "All" : statusMeta(s).label, count: counts[s] || 0 }))}
          />
          <div className="relative w-full lg:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-content-faint" />
            <Input
              value={q}
              onChange={(e) => {
                const next = new URLSearchParams(params);
                if (e.target.value) next.set("q", e.target.value);
                else next.delete("q");
                setParams(next, { replace: true });
              }}
              placeholder="Order id, code, phone or vendor"
              className="pl-8"
            />
          </div>
        </div>
        {error && <p className="px-4 py-3 text-sm text-danger-ink">Couldn't load orders: {error.message}</p>}
        <DataTable
          rows={filtered}
          columns={columns}
          rowKey={(o) => o.id}
          loading={loading}
          onRowClick={(o) => setSelected(o.id)}
          initialSort={{ key: "placed", dir: "desc" }}
        />
        {capped && <p className="border-t border-edge-1 px-4 py-2.5 text-xs text-content-muted">Showing the latest {ORDER_LIMIT} orders in this range. Narrow the range to see older ones.</p>}
      </Panel>

      <OrderSheet order={current} onClose={() => setSelected(null)} />
    </>
  );
}
