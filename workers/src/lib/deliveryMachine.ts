/**
 * Which status moves are allowed. Only the table: nothing moves a delivery yet
 * (manual assignment is phase 10). Each move will write the delivery and an
 * event in one transaction.
 */
export const DELIVERY_STATUSES = ["interest", "requested", "searching", "no_rider", "assigned", "picked_up", "delivered", "failed", "cancelled"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

const NEXT: Record<DeliveryStatus, readonly DeliveryStatus[]> = {
  interest: [], // saved while we're not live; never dispatched
  requested: ["searching", "assigned", "cancelled"],
  searching: ["assigned", "no_rider", "cancelled"],
  no_rider: ["searching", "assigned", "cancelled"],
  // Back to searching or requested when a rider is released, before pickup only.
  assigned: ["picked_up", "searching", "requested", "cancelled"],
  picked_up: ["delivered", "failed"],
  delivered: [],
  failed: [],
  cancelled: [],
};

export const canMove = (from: DeliveryStatus, to: DeliveryStatus): boolean => NEXT[from]?.includes(to) ?? false;
