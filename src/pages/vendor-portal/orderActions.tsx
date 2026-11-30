/**
 * Vendor dashboard order-card components: the answer-by / ready-by timer and
 * the accept (ready time) / decline (reason) choice sheet. Plain helpers live
 * in ./orderCodes.ts.
 */
import { useEffect, useState } from "react";
import type { DeclineReason } from "../../services/workerApi";
import { shortOrderCode, toDateLoose } from "./orderCodes";

/** "Reply within 7 min" while pending (if the order has a deadline), "Ready by 12:24" while preparing. */
export function OrderTimer({ order }: { order: { status?: string; vendorDeadlineAt?: unknown; readyBy?: unknown } }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  if (order.status === "pending") {
    const deadline = toDateLoose(order.vendorDeadlineAt);
    if (!deadline) return null;
    const left = Math.ceil((deadline.getTime() - now) / 60000);
    return (
      <p className={`text-xs font-bold ${left <= 3 ? "text-red-600 dark:text-red-400" : "text-amber-600 dark:text-amber-400"}`}>
        {left > 0 ? `Reply within ${left} min or the order is cancelled` : "Time is up, this order is being cancelled"}
      </p>
    );
  }
  if (order.status === "preparing") {
    const readyBy = toDateLoose(order.readyBy);
    if (!readyBy) return null;
    return (
      <p className="text-xs font-bold text-blue-600 dark:text-blue-400">
        Ready by {readyBy.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
      </p>
    );
  }
  return null;
}

export type SheetState = { orderId: string; kind: "accept" | "decline" } | null;

const PREP_CHOICES = [10, 20, 30];
const REASONS: { value: DeclineReason; label: string }[] = [
  { value: "sold_out", label: "Sold out" },
  { value: "closed", label: "We're closed" },
  { value: "other", label: "Other reason" },
];

/** Bottom sheet: pick a ready time to accept, or a reason to decline. */
export function OrderActionSheet({
  sheet,
  busy,
  onClose,
  onAccept,
  onDecline,
}: {
  sheet: SheetState;
  busy: boolean;
  onClose: () => void;
  onAccept: (orderId: string, prepMinutes: number) => void;
  onDecline: (orderId: string, reason: DeclineReason) => void;
}) {
  if (!sheet) return null;
  const btn = "w-full h-14 rounded-xl font-black text-sm transition-all active:scale-[0.98] disabled:opacity-50 cursor-pointer";
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4" onClick={onClose} role="dialog" aria-modal="true">
      <div className="w-full max-w-sm bg-white dark:bg-[#0c0c0e] rounded-2xl p-5 space-y-3 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <p className="text-sm font-black text-zinc-900 dark:text-white">
          {sheet.kind === "accept" ? `Accept ${shortOrderCode(sheet.orderId)}: ready in…` : `Decline ${shortOrderCode(sheet.orderId)}: why?`}
        </p>
        {sheet.kind === "accept"
          ? PREP_CHOICES.map((m) => (
              <button key={m} disabled={busy} onClick={() => onAccept(sheet.orderId, m)} className={`${btn} bg-[#00bfff] text-black hover:bg-[#00a8e6]`}>
                {m} minutes
              </button>
            ))
          : REASONS.map((r) => (
              <button
                key={r.value}
                disabled={busy}
                onClick={() => onDecline(sheet.orderId, r.value)}
                className={`${btn} bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/20`}
              >
                {r.label}
              </button>
            ))}
        <button onClick={onClose} className="w-full h-11 text-sm font-bold text-zinc-500 cursor-pointer">
          Cancel
        </button>
      </div>
    </div>
  );
}
