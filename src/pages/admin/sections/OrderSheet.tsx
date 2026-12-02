import { useState } from "react";
import { MessageSquare, Phone } from "lucide-react";
import { Badge, Button, DetailList, Field, Select, Sheet, ADMIN_MOVES, DECLINE_REASONS, dateTime, orderCode, statusMeta, tzs, useConfirm, notify } from "../../../components/admin/ui";
import type { AdminOrder } from "../../../components/admin/data/orders";
import { useAdminSession } from "../../../components/my-components/adminSession";
import { can } from "../../../lib/adminRole";
import { adminTransitionOrder, type AdminOrderTarget } from "../../../services/workerApi";
import { whatsappUrl } from "../lib/contact";

const PAYMENT: Record<string, string> = {
  sosika_cash: "Sosika Cash wallet",
  hybrid_wallet_cash: "Wallet + cash on delivery",
  cash_on_delivery: "Cash on delivery",
};

const MOVE_LABEL: Record<string, string> = {
  preparing: "Accept for vendor",
  ready_for_pickup: "Mark ready",
  out_for_delivery: "Mark on the way",
  delivered: "Mark delivered",
  declined: "Decline",
  cancelled: "Cancel order",
};

export function OrderSheet({ order, onClose }: { order: AdminOrder | null; onClose: () => void }) {
  const confirm = useConfirm();
  const { role } = useAdminSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [prep, setPrep] = useState(20);
  const [reason, setReason] = useState("other");
  if (!order) return <Sheet open={false} onOpenChange={() => onClose()} title="" children={null} />;

  const meta = statusMeta(order.status);
  // Viewers can look at an order but not move it (the Worker refuses too).
  const moves = can(role, "orders") ? ADMIN_MOVES[order.status] || [] : [];

  const move = async (to: string) => {
    const destructive = to === "cancelled" || to === "declined";
    const ok = await confirm({
      title: `${MOVE_LABEL[to] || to} ${orderCode(order.id)}?`,
      description: destructive
        ? "The customer is told by push (and SMS when vendor links are on). This can't be undone."
        : "The customer gets a push notification.",
      confirmLabel: MOVE_LABEL[to] || "Confirm",
      tone: destructive ? "danger" : "primary",
    });
    if (!ok) return;
    setBusy(to);
    try {
      await adminTransitionOrder({
        orderId: order.id,
        to: to as AdminOrderTarget,
        ...(to === "preparing" ? { prepMinutes: prep } : {}),
        ...(to === "declined" ? { reason } : {}),
        ...(to === "cancelled" ? { reason: "admin" } : {}),
      });
      notify.success(`${orderCode(order.id)} → ${statusMeta(to).label}`);
    } catch (e) {
      notify.error("Couldn't change the status", e);
    } finally {
      setBusy(null);
    }
  };

  const items = order.cart || [];
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        <span className="flex items-center gap-2">
          {orderCode(order.id)} <Badge tone={meta.tone}>{meta.label}</Badge>
        </span>
      }
      description={`${order.vendor_name || "Vendor"} · placed ${dateTime(order.timestamp)}`}
    >
      <div className="space-y-5">
        <div className="flex flex-wrap gap-2">
          {order.phone && (
            <>
              <a href={`tel:${order.phone}`} className="inline-flex">
                <Button size="sm">
                  <Phone className="h-3.5 w-3.5" /> Call customer
                </Button>
              </a>
              <a href={whatsappUrl(order.phone, order.id)} target="_blank" rel="noopener noreferrer" className="inline-flex">
                <Button size="sm" variant="success">
                  <MessageSquare className="h-3.5 w-3.5" /> WhatsApp
                </Button>
              </a>
            </>
          )}
        </div>

        <section>
          <h4 className="mb-2 text-xs font-medium text-content-muted">Items</h4>
          <div className="divide-y divide-edge-1 rounded-lg border border-edge-2">
            {items.length === 0 && <p className="px-3 py-2 text-sm text-content-muted">No items recorded.</p>}
            {items.map((it, i) => (
              <div key={i} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="text-content-secondary">
                  {it.quantity}× {it.name || it.id}
                </span>
                <span className="tabular-nums text-content-tertiary">{tzs((Number(it.price) || 0) * (Number(it.quantity) || 1))}</span>
              </div>
            ))}
          </div>
        </section>

        <DetailList
          items={[
            { label: "Customer", value: order.phone || "—" },
            { label: "Food", value: tzs(order.subtotal) },
            { label: "Delivery fee", value: tzs(order.deliveryFee) },
            { label: "Service fee", value: tzs(order.serviceFee) },
            ...(order.walletDiscount ? [{ label: "Wallet used", value: `− ${tzs(order.walletDiscount)}` }] : []),
            { label: "Total", value: <span className="font-semibold text-content">{tzs(order.totalAmount)}</span> },
            { label: "Payment", value: PAYMENT[String(order.paymentMethod)] || String(order.paymentMethod || "—") },
            { label: "Delivery", value: order.deliveryOption === "pickup" ? "Customer pickup" : order.displayLocation || String(order.deliveryOption || "—") },
            ...(order.scheduledForDate ? [{ label: "Scheduled for", value: String(order.scheduledForDate) }] : []),
          ]}
        />

        <DetailList
          items={[
            { label: "Placed", value: dateTime(order.timestamp) },
            ...(order.acceptedAt ? [{ label: "Accepted", value: `${dateTime(order.acceptedAt)}${order.acceptedBy ? ` · via ${String(order.acceptedBy).replace("_", " ")}` : ""}` }] : []),
            ...(order.readyBy ? [{ label: "Ready by", value: dateTime(order.readyBy) }] : []),
            ...(order.readyAt ? [{ label: "Ready", value: dateTime(order.readyAt) }] : []),
            ...(order.deliveredAt ? [{ label: "Delivered", value: dateTime(order.deliveredAt) }] : []),
            ...(order.declineReason ? [{ label: "Decline reason", value: DECLINE_REASONS[order.declineReason] || order.declineReason }] : []),
            ...(order.status === "pending" && typeof order.sweepLevel === "number"
              ? [{ label: "Follow-up", value: ["Waiting", "Vendor reminded", "Ops alerted", "Expired"][order.sweepLevel] || "—" }]
              : []),
          ]}
        />

        {moves.length > 0 && (
          <section className="space-y-3">
            <h4 className="text-xs font-medium text-content-muted">Change status</h4>
            {moves.includes("preparing") && (
              <Field label="Ready in (minutes)">
                <Select value={prep} onChange={(e) => setPrep(Number(e.target.value))} className="w-32">
                  {[10, 20, 30, 45, 60].map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {moves.includes("declined") && (
              <Field label="Decline reason">
                <Select value={reason} onChange={(e) => setReason(e.target.value)} className="w-40">
                  {Object.entries(DECLINE_REASONS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <div className="flex flex-wrap gap-2">
              {moves.map((to) => (
                <Button
                  key={to}
                  size="sm"
                  variant={to === "cancelled" || to === "declined" ? "danger" : to === "delivered" ? "success" : "secondary"}
                  loading={busy === to}
                  disabled={Boolean(busy)}
                  onClick={() => move(to)}
                >
                  {MOVE_LABEL[to] || to}
                </Button>
              ))}
            </div>
            <p className="text-xs text-content-muted">Changes go through the server state machine and are recorded in the order's audit log.</p>
          </section>
        )}
      </div>
    </Sheet>
  );
}
