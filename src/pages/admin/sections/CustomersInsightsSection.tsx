import { useEffect, useMemo, useState } from "react";
import { collection, getDocs, limit, query, where } from "firebase/firestore";
import { db } from "../../../firebase";
import { PageHeader, Panel, PanelBody, PanelHeader, StatTile, Tabs, int, pct, tzs } from "../../../components/admin/ui";
import { BarList, Heatmap, StackedBars } from "../../../components/admin/charts";
import { addDays, dayLabel, eatDay, sumOf, useRecentDays } from "../../../components/admin/data/metrics";

interface CustomerStats {
  days?: Record<string, number>;
  firstDay?: string;
  lastDay?: string;
}

const dayKey = (day: string) => `d${day.replace(/-/g, "")}`;

/** Customers active since `from` (customer_stats, written by the nightly rollup). */
function useActiveCustomers(from: string) {
  const [docs, setDocs] = useState<CustomerStats[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    setLoading(true);
    getDocs(query(collection(db, "customer_stats"), where("lastDay", ">=", from), limit(5000)))
      .then((s) => setDocs(s.docs.map((d) => d.data() as CustomerStats)))
      .catch((e) => console.warn("[admin] customer_stats failed:", e))
      .finally(() => setLoading(false));
  }, [from]);
  return { docs, loading };
}

export default function CustomersInsightsSection() {
  const [span, setSpan] = useState<"30" | "90">("30");
  const n = Number(span);
  const { days, loading } = useRecentDays(n);
  const from = addDays(eatDay(), -(n - 1));
  const active = useActiveCustomers(from);

  const repeat = useMemo(() => {
    const fromKey = dayKey(from);
    let customers = 0;
    let repeaters = 0;
    let orders = 0;
    for (const c of active.docs) {
      const inWindow = Object.entries(c.days || {})
        .filter(([k]) => k >= fromKey)
        .reduce((s, [, v]) => s + (Number(v) || 0), 0);
      if (inWindow === 0) continue;
      customers++;
      orders += inWindow;
      if (inWindow >= 2) repeaters++;
    }
    return { customers, repeaters, orders };
  }, [active.docs, from]);

  const newC = sumOf(days, (m) => m.customers?.new);
  const returning = sumOf(days, (m) => m.customers?.returning);

  const cells = useMemo(() => {
    const grid = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
    for (const { day, m } of days) {
      if (!m?.hours) continue;
      const wd = (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7; // Mon = 0
      m.hours.forEach((v, h) => (grid[wd][h] += Number(v) || 0));
    }
    return grid;
  }, [days]);

  const items = useMemo(() => {
    const m = new Map<string, { name: string; qty: number; revenue: number }>();
    for (const d of days)
      for (const [id, it] of Object.entries(d.m?.items || {})) {
        const t = m.get(id) || { name: it.name || id, qty: 0, revenue: 0 };
        t.qty += it.qty || 0;
        t.revenue += it.revenue || 0;
        if (!t.name && it.name) t.name = it.name;
        m.set(id, t);
      }
    return [...m.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 10);
  }, [days]);

  const pickup = sumOf(days, (m) => m.orders?.byOption?.pickup);
  const placed = sumOf(days, (m) => m.orders?.placed);

  return (
    <>
      <PageHeader
        title="Customers"
        description="Who orders, how often, and when. Customers are counted by phone number (stored only as a hash)."
        actions={<Tabs value={span} onChange={setSpan} items={[{ key: "30", label: "30 days" }, { key: "90", label: "90 days" }]} />}
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Customers" value={active.loading ? "…" : int(repeat.customers)} hint="ordered at least once (finished days)" />
        <StatTile label="Came back" value={active.loading ? "…" : pct(repeat.repeaters, repeat.customers)} hint={`${int(repeat.repeaters)} ordered 2+ times`} />
        <StatTile label="Orders per customer" value={repeat.customers ? (repeat.orders / repeat.customers).toFixed(1) : "—"} />
        <StatTile label="First-time customers" value={loading ? "…" : pct(newC, newC + returning)} hint={`${int(newC)} new, ${int(returning)} returning (per day)`} />
      </div>

      <Panel className="mb-4">
        <PanelHeader title="New and returning customers per day" />
        <PanelBody>
          <StackedBars
            data={days.map((d) => ({ day: dayLabel(d.day), new: d.m?.customers?.new || 0, returning: d.m?.customers?.returning || 0 }))}
            x="day"
            series={[
              { key: "new", label: "First order", color: "var(--viz-1)" },
              { key: "returning", label: "Returning", color: "var(--viz-3)" },
            ]}
          />
        </PanelBody>
      </Panel>

      <div className="mb-4 grid gap-4 lg:grid-cols-5">
        <Panel className="lg:col-span-3">
          <PanelHeader title="When orders come in" description="Orders by weekday and hour, East Africa Time." />
          <PanelBody>
            <Heatmap cells={cells} />
          </PanelBody>
        </Panel>
        <Panel className="lg:col-span-2">
          <PanelHeader title="Delivery or pickup" />
          <PanelBody>
            <BarList
              rows={[
                { label: "Delivery", value: placed - pickup },
                { label: "Pickup", value: pickup },
              ]}
            />
            <p className="mt-2 text-xs text-content-muted">{pct(pickup, placed)} of orders are picked up.</p>
          </PanelBody>
        </Panel>
      </div>

      <Panel>
        <PanelHeader title="Top items" description="By order value, excluding orders that didn't happen." />
        <PanelBody>
          <BarList rows={items.map((i) => ({ label: i.name || "Item", value: i.revenue, hint: `${int(i.qty)} sold` }))} format={tzs} />
        </PanelBody>
      </Panel>
    </>
  );
}
