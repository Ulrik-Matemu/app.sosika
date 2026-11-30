import { toDate } from "../../../components/admin/ui/format";
import type { AdminOrder } from "../../../components/admin/data/orders";

export const minsSince = (v: unknown, now: number) => {
  const d = toDate(v);
  return d ? Math.max(0, Math.floor((now - d.getTime()) / 60000)) : null;
};

/** What needs a human now, and why. Exported for reuse on the Overview. */
export function attentionReason(o: AdminOrder, now: number, t: { remindMin: number; alertOpsMin: number }): string | null {
  if (o.status === "pending") {
    const age = minsSince(o.timestamp, now);
    if ((o.sweepLevel ?? 0) >= 2 || (age !== null && age >= t.alertOpsMin)) return `No reply for ${age} min`;
    if ((o.sweepLevel ?? 0) >= 1 || (age !== null && age >= t.remindMin)) return `Waiting ${age} min`;
    return null;
  }
  if (o.status === "preparing") {
    const late = minsSince(o.readyBy, now);
    if (late !== null && late > 0) return `${late} min past ready time`;
  }
  return null;
}
