import { useEffect, useMemo, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { AlertTriangle, ExternalLink, MessageSquareText, Phone } from "lucide-react";
import { db } from "../../../firebase";
import { Badge, Button, EmptyState, PageHeader, Panel, PanelHeader, StatTile, orderCode, statusMeta, toDate, int, notify } from "../../../components/admin/ui";
import { useActiveOrders, useOrdersInRange, type AdminOrder } from "../../../components/admin/data/orders";
import { useOrderFlowSettings } from "../../../components/admin/data/settings";
import { rangeFor } from "../../../components/admin/ui/DateRange";
import { useAdminSession } from "../../../components/my-components/adminSession";
import { can } from "../../../lib/adminRole";
import { adminResendVendorSms } from "../../../services/workerApi";
import { OrderSheet } from "./OrderSheet";
import { attentionReason, minsSince } from "../lib/attention";

const STEP_LABEL = ["Waiting for vendor", "Vendor reminded", "Ops alerted", "Expired"];

async function openVendorLink(o: AdminOrder) {
  const notif = await getDoc(doc(db, "order_notifications", o.id));
  const links = (notif.data()?.links || {}) as Record<string, string>;
  const token = links[String(o.vendor_ids?.[0] || "")] || Object.values(links)[0];
  if (!token) {
    notify.info("No vendor link for this order", "It was placed before vendor links were switched on.");
    return;
  }
  window.open(`/v/${token}`, "_blank", "noopener,noreferrer");
}

function OrderCard({ o, now, timeouts, onOpen }: { o: AdminOrder; now: number; timeouts: ReturnType<typeof useOrderFlowSettings>["timeouts"]; onOpen: () => void }) {
  const [sending, setSending] = useState(false);
  const age = minsSince(o.timestamp, now);
  const reason = attentionReason(o, now, timeouts);
  const meta = statusMeta(o.status);
  const deadline = toDate(o.vendorDeadlineAt)?.getTime() ?? (toDate(o.timestamp)?.getTime() ?? now) + timeouts.expireMin * 60000;
  const left = Math.ceil((deadline - now) / 60000);

  const { role } = useAdminSession();
  const resend = async () => {
    setSending(true);
    try {
      const r = await adminResendVendorSms(o.id);
      if (r.success) notify.success(`Re-sent the link SMS for ${orderCode(o.id)}`);
      else notify.info("Already re-sent in the last 2 minutes");
    } catch (e) {
      notify.error("Couldn't re-send", e);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 border-b border-edge-1 px-4 py-3 last:border-0 sm:flex-row sm:items-center sm:justify-between">
      <button type="button" onClick={onOpen} className="min-w-0 text-left">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[13px] text-content">{orderCode(o.id)}</span>
          <Badge tone={meta.tone}>{meta.label}</Badge>
          {reason && (
            <Badge tone="danger">
              <AlertTriangle className="h-3 w-3" /> {reason}
            </Badge>
          )}
        </div>
        <div className="mt-1 text-xs text-content-muted">
          {o.vendor_name || "Vendor"} · {age !== null ? `${age} min ago` : "—"} · {o.deliveryOption === "pickup" ? "Pickup" : o.displayLocation || "Delivery"}
          {o.status === "pending" && (
            <>
              {" · "}
              {STEP_LABEL[o.sweepLevel ?? 0] || "Waiting"}
              {left > 0 ? `, expires in ${left} min` : ""}
            </>
          )}
          {o.status === "preparing" && o.readyBy ? ` · ready by ${toDate(o.readyBy)?.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : ""}
        </div>
      </button>
      <div className="flex flex-wrap gap-1.5">
        {o.status === "pending" && (
          <>
            <Button size="sm" onClick={() => void openVendorLink(o)} title="Open the vendor's link page to accept or decline for them">
              <ExternalLink className="h-3.5 w-3.5" /> Act for vendor
            </Button>
            <Button size="sm" loading={sending} onClick={resend} disabled={!can(role, "orders")} title={can(role, "orders") ? undefined : "Needs support access"}>
              <MessageSquareText className="h-3.5 w-3.5" /> Re-send SMS
            </Button>
          </>
        )}
        {o.phone && (
          <a href={`tel:${o.phone}`}>
            <Button size="sm" variant="ghost" title="Call customer">
              <Phone className="h-3.5 w-3.5" />
            </Button>
          </a>
        )}
      </div>
    </div>
  );
}

export default function LiveSection() {
  const { orders, loading } = useActiveOrders();
  const settings = useOrderFlowSettings();
  const today = useMemo(() => rangeFor("today"), []);
  const todays = useOrdersInRange(today);
  const [now, setNow] = useState(Date.now());
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  const attention = orders.filter((o) => attentionReason(o, now, settings.timeouts));
  const pending = orders.filter((o) => o.status === "pending" && !attention.includes(o));
  const preparing = orders.filter((o) => o.status === "preparing" && !attention.includes(o));
  const onward = orders.filter((o) => o.status === "ready_for_pickup" || o.status === "out_for_delivery");
  const expiredToday = todays.orders.filter((o) => o.status === "expired").length;
  const current = [...orders, ...todays.orders].find((o) => o.id === selected) || null;

  const group = (title: string, list: AdminOrder[], description?: string) =>
    list.length > 0 && (
      <Panel>
        <PanelHeader title={`${title} · ${list.length}`} description={description} />
        <div className="border-t border-edge-2">
          {list.map((o) => (
            <OrderCard key={o.id} o={o} now={now} timeouts={settings.timeouts} onOpen={() => setSelected(o.id)} />
          ))}
        </div>
      </Panel>
    );

  return (
    <>
      <PageHeader
        title="Live"
        description={`Orders still moving, updated live. Vendors are reminded at ${settings.timeouts.remindMin} min, ops alerted at ${settings.timeouts.alertOpsMin}, orders expire at ${settings.timeouts.expireMin}.`}
      />
      {!settings.linksEnabled && settings.loaded && (
        <p className="mb-4 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-ink">
          Vendor links are off, so nobody is reminded and nothing expires on its own. Switch them on in Settings.
        </p>
      )}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Needs attention" value={int(attention.length)} />
        <StatTile label="Awaiting vendor" value={int(orders.filter((o) => o.status === "pending").length)} />
        <StatTile label="Preparing" value={int(orders.filter((o) => o.status === "preparing").length)} />
        <StatTile label="Expired today" value={int(expiredToday)} hint="vendor never replied" />
      </div>
      <div className="space-y-4">
        {group("Needs attention", attention, "Waiting too long, or past the vendor's ready time.")}
        {group("Awaiting vendor", pending)}
        {group("Preparing", preparing)}
        {group("Ready and on the way", onward)}
        {!loading && orders.length === 0 && (
          <Panel>
            <EmptyState title="Nothing in progress" description="New orders appear here the moment they're placed." />
          </Panel>
        )}
      </div>
      <OrderSheet order={current} onClose={() => setSelected(null)} />
    </>
  );
}
