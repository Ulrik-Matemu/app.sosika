import type { Tone } from "./Badge";

/** One place for how every order status reads and looks in the console. */
export const ORDER_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "Awaiting vendor", tone: "warning" },
  preparing: { label: "Preparing", tone: "accent" },
  ready_for_pickup: { label: "Ready", tone: "violet" },
  out_for_delivery: { label: "On the way", tone: "violet" },
  delivered: { label: "Delivered", tone: "success" },
  declined: { label: "Declined", tone: "danger" },
  expired: { label: "No reply", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

export const statusMeta = (s: unknown) => ORDER_STATUS[String(s)] || { label: String(s || "unknown"), tone: "neutral" as Tone };

/** Statuses an order is still moving through. */
export const ACTIVE_STATUSES = ["pending", "preparing", "ready_for_pickup", "out_for_delivery"] as const;
/** Orders that never happened: excluded from money. */
export const LOST_STATUSES = new Set(["declined", "expired", "cancelled"]);

/** Admin moves, mirroring workers/src/lib/orderMachine.ts TRANSITIONS for the admin actor. */
export const ADMIN_MOVES: Record<string, string[]> = {
  pending: ["preparing", "declined", "cancelled"],
  preparing: ["ready_for_pickup", "declined", "cancelled"],
  ready_for_pickup: ["out_for_delivery", "delivered", "cancelled"],
  out_for_delivery: ["delivered", "cancelled"],
};

export const DECLINE_REASONS: Record<string, string> = { sold_out: "Sold out", closed: "Closed", other: "Other" };
