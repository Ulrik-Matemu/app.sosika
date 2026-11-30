/**
 * Bounded order reads for the console. Every listener here has a limit, so
 * the admin never streams the whole `orders` collection (it used to, three
 * times over).
 */
import { useEffect, useState } from "react";
import { collection, limit, onSnapshot, orderBy, query, Timestamp, where, type QueryConstraint } from "firebase/firestore";
import { db } from "../../../firebase";
import { ACTIVE_STATUSES } from "../ui/status";
import type { DateRangeValue } from "../ui/DateRange";

export interface AdminOrder {
  id: string;
  status: string;
  timestamp?: unknown;
  phone?: string;
  userId?: string;
  vendor_ids?: string[];
  vendor_name?: string;
  cart?: { id?: string; name?: string; price?: number; quantity?: number; vendor_id?: string }[];
  subtotal?: number;
  deliveryFee?: number;
  serviceFee?: number;
  totalAmount?: number;
  cashPayable?: number;
  walletDiscount?: number;
  deliveryOption?: string;
  paymentMethod?: string;
  displayLocation?: string;
  locationCoords?: { lat?: number; lng?: number } | null;
  scheduledForDate?: string;
  acceptedAt?: unknown;
  acceptedBy?: string;
  readyBy?: unknown;
  prepMinutes?: number;
  declineReason?: string;
  sweepLevel?: number;
  sweepActive?: boolean;
  vendorDeadlineAt?: unknown;
  riderId?: string | null;
  [key: string]: unknown;
}

export const ORDER_LIMIT = 500;

function useOrdersQuery(constraints: QueryConstraint[] | null, deps: unknown[]) {
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (!constraints) return;
    setLoading(true);
    const unsub = onSnapshot(
      query(collection(db, "orders"), ...constraints),
      (snap) => {
        setOrders(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AdminOrder, "id">) }) as AdminOrder));
        setError(null);
        setLoading(false);
      },
      (e) => {
        setError(e);
        setLoading(false);
      }
    );
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { orders, loading, error };
}

/** Orders placed in the range, newest first, at most ORDER_LIMIT (live). */
export function useOrdersInRange(range: DateRangeValue, max = ORDER_LIMIT) {
  const startMs = range.start?.getTime() ?? null;
  const endMs = range.end.getTime();
  const result = useOrdersQuery(
    [
      ...(startMs !== null ? [where("timestamp", ">=", Timestamp.fromMillis(startMs))] : []),
      where("timestamp", "<=", Timestamp.fromMillis(endMs)),
      orderBy("timestamp", "desc"),
      limit(max),
    ],
    [startMs, endMs, max]
  );
  return { ...result, capped: result.orders.length >= max };
}

/** Orders still moving (pending -> on the way), newest first (live). */
export function useActiveOrders(max = 200) {
  return useOrdersQuery([where("status", "in", [...ACTIVE_STATUSES]), orderBy("timestamp", "desc"), limit(max)], [max]);
}
