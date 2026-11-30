import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { collection, getAggregateFromServer, getCountFromServer, getDocs, query, sum, where } from "firebase/firestore";
import { db } from "../../../firebase";
import { DateRangePicker, PageHeader, Panel, PanelBody, PanelHeader, StatTile, LOST_STATUSES, int, pct, tzs, useDateRange } from "../../../components/admin/ui";
import { useActiveOrders, useOrdersInRange } from "../../../components/admin/data/orders";

interface Totals {
  vendors: number;
  approvedVendors: number;
  walletLiability: number;
  photos: { total: number; approved: number; pending: number; paid: number };
}

/** Counts and sums the server does for us: no collection is downloaded to count it. */
function usePlatformTotals() {
  const [totals, setTotals] = useState<Totals | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      const subs = collection(db, "food_photo_submissions");
      const [vendorsSnap, wallets, total, approved, pending, paid] = await Promise.all([
        getDocs(collection(db, "vendors")), // a few dozen docs; is_approved lives in two places
        getAggregateFromServer(collection(db, "wallets"), { balance: sum("balance") }),
        getCountFromServer(subs),
        getCountFromServer(query(subs, where("status", "==", "approved"))),
        getCountFromServer(query(subs, where("status", "==", "pending"))),
        getAggregateFromServer(query(collection(db, "wallet_transactions"), where("type", "==", "photo_reward")), { amount: sum("amount") }),
      ]);
      if (!alive) return;
      const vendors = vendorsSnap.docs.map((d) => d.data());
      setTotals({
        vendors: vendors.length,
        approvedVendors: vendors.filter((v) => v.is_approved || v.auth_info?.is_approved).length,
        walletLiability: wallets.data().balance || 0,
        photos: { total: total.data().count, approved: approved.data().count, pending: pending.data().count, paid: paid.data().amount || 0 },
      });
    })().catch((e) => console.warn("[admin overview] totals failed:", e));
    return () => {
      alive = false;
    };
  }, []);
  return totals;
}

export default function OverviewSection() {
  const dr = useDateRange("30d");
  const { orders, loading, capped } = useOrdersInRange(dr.range);
  const active = useActiveOrders();
  const totals = usePlatformTotals();

  const m = useMemo(() => {
    const kept = orders.filter((o) => !LOST_STATUSES.has(o.status));
    const s = (f: (o: (typeof kept)[number]) => unknown) => kept.reduce((n, o) => n + (Number(f(o)) || 0), 0);
    const gmv = s((o) => o.totalAmount);
    return {
      orders: orders.length,
      kept: kept.length,
      gmv,
      food: s((o) => o.subtotal),
      delivery: s((o) => o.deliveryFee),
      service: s((o) => o.serviceFee),
      aov: kept.length ? Math.round(gmv / kept.length) : 0,
      lost: orders.length - kept.length,
    };
  }, [orders]);

  const dash = (v: string) => (loading ? "…" : v);

  return (
    <>
      <PageHeader title="Overview" description="How Sosika is doing in the selected range." actions={<DateRangePicker {...dr} />} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Order value (GMV)" value={dash(tzs(m.gmv))} hint={`${int(m.kept)} completed or in progress`} />
        <StatTile label="Vendor food sales" value={dash(tzs(m.food))} hint="paid out to vendors" />
        <StatTile label="Delivery fees" value={dash(tzs(m.delivery))} />
        <StatTile label="Service fees" value={dash(tzs(m.service))} hint="Sosika's revenue" />
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Orders" value={dash(int(m.orders))} hint={`${pct(m.lost, m.orders)} lost (declined, no reply, cancelled)`} />
        <StatTile label="Average order" value={dash(tzs(m.aov))} />
        <StatTile label="In progress now" value={active.loading ? "…" : int(active.orders.length)} hint={<Link to="/admin/orders" className="hover:text-content">Open orders →</Link>} />
        <StatTile label="Approved vendors" value={totals ? `${totals.approvedVendors} / ${totals.vendors}` : "…"} />
      </div>
      {capped && <p className="mt-2 text-xs text-content-muted">Figures cover the latest 500 orders in this range; pick a shorter range for exact totals.</p>}

      <div className="mt-5 grid gap-3 lg:grid-cols-2">
        <Panel>
          <PanelHeader title="Sosika Cash" description="What customers hold in wallets: money Sosika owes as future orders." />
          <PanelBody>
            <div className="text-2xl font-semibold tabular-nums text-content">{totals ? tzs(totals.walletLiability) : "…"}</div>
            <Link to="/admin/wallets" className="mt-2 inline-block text-xs text-content-muted hover:text-content">
              Manage wallets →
            </Link>
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHeader title="Food photo rewards" description="Customer photos of their food, paid in Sosika Cash when approved." />
          <PanelBody>
            <div className="grid grid-cols-4 gap-3 text-sm">
              {[
                ["Uploads", totals?.photos.total],
                ["Approved", totals?.photos.approved],
                ["Waiting", totals?.photos.pending],
              ].map(([label, v]) => (
                <div key={String(label)}>
                  <div className="text-xs text-content-muted">{label}</div>
                  <div className="mt-1 text-lg font-semibold tabular-nums text-content">{totals ? int(v) : "…"}</div>
                </div>
              ))}
              <div>
                <div className="text-xs text-content-muted">Paid</div>
                <div className="mt-1 text-lg font-semibold tabular-nums text-content">{totals ? tzs(totals.photos.paid) : "…"}</div>
              </div>
            </div>
            {totals && totals.photos.pending > 0 && (
              <Link to="/admin/photos" className="mt-3 inline-block text-xs text-accent-ink hover:underline">
                Review {totals.photos.pending} waiting →
              </Link>
            )}
          </PanelBody>
        </Panel>
      </div>
    </>
  );
}
