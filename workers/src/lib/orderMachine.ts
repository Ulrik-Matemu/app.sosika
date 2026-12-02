/**
 * The order state machine: the single place that changes an order's status
 * on the server. Every move is checked against TRANSITIONS (who may move an
 * order from which status to which), applied in one Firestore transaction
 * that re-reads the order, and recorded in `order_events`.
 *
 * Callers: the vendor SMS link page (routes/vendorLinks.ts), the vendor
 * dashboard (POST /transitionOrder), and the pending-order sweep
 * (scheduled/sweepOrders.ts). Side effects (customer push/SMS) run after the
 * commit; see lib/orderSideEffects.ts.
 *
 * Firestore rules still let a vendor's browser write the same vendor moves
 * directly (dashboards cached before this change). M2 closes that.
 */
import { failedPrecondition, invalidArgument, permissionDenied } from "./errors";

type Doc = Record<string, unknown>;

export type OrderStatus =
  | "pending"
  | "preparing"
  | "ready_for_pickup"
  | "out_for_delivery"
  | "delivered"
  | "declined"
  | "expired"
  | "cancelled";

export type Actor =
  /** `via` = the admin who was logged in as this vendor (so the event log can tell). */
  | { kind: "vendor"; uid: string; via?: string }
  | { kind: "vendor_link"; vendorId: string }
  | { kind: "admin"; uid: string }
  | { kind: "system"; reason: string };

type ActorKind = Actor["kind"];

/** from -> to -> actors allowed to make that move. */
export const TRANSITIONS: Record<string, Partial<Record<OrderStatus, ActorKind[]>>> = {
  pending: {
    preparing: ["vendor", "vendor_link", "admin"],
    declined: ["vendor", "vendor_link", "admin"],
    expired: ["system"],
    cancelled: ["admin"],
  },
  preparing: {
    ready_for_pickup: ["vendor", "vendor_link", "admin"],
    declined: ["vendor", "admin"],
    cancelled: ["admin"],
  },
  // Delivery steps are admin-only until riders launch (Track C adds `rider`).
  ready_for_pickup: {
    out_for_delivery: ["admin"],
    delivered: ["admin"],
    cancelled: ["admin"],
  },
  out_for_delivery: {
    delivered: ["admin"],
    cancelled: ["admin"],
  },
};

export const DECLINE_REASONS = ["sold_out", "closed", "other"] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];

export const PREP_MINUTES_MIN = 5;
export const PREP_MINUTES_MAX = 120;
export const PREP_MINUTES_DEFAULT = 20;

export interface TransitionInput {
  prepMinutes?: number;
  reason?: string;
}

export interface TransitionResult {
  orderId: string;
  from: string;
  to: OrderStatus;
  actor: Actor;
  at: Date;
  /** The order as it is after the move (pre-move fields plus the update). */
  order: Doc;
}

export function canTransition(from: string, to: string, actor: ActorKind): boolean {
  return (TRANSITIONS[from]?.[to as OrderStatus] ?? []).includes(actor);
}

/** Vendors (dashboard or link) may only touch orders they are on. */
export function actorOwnsOrder(actor: Actor, order: Doc): boolean {
  const vendorIds = Array.isArray(order.vendor_ids) ? (order.vendor_ids as unknown[]).map(String) : [];
  if (actor.kind === "vendor") return vendorIds.includes(actor.uid);
  if (actor.kind === "vendor_link") return vendorIds.includes(actor.vendorId);
  return true;
}

/**
 * The fields a move writes onto the order. Pure; exported for tests.
 * Throws invalid-argument for bad prep times or decline reasons.
 */
export function transitionFields(to: OrderStatus, actor: Actor, input: TransitionInput, now: Date): Doc {
  const fields: Doc = { status: to, lastTransitionAt: now, lastTransitionBy: actor.kind, sweepActive: false };
  switch (to) {
    case "preparing": {
      const prep = input.prepMinutes ?? PREP_MINUTES_DEFAULT;
      if (!Number.isInteger(prep) || prep < PREP_MINUTES_MIN || prep > PREP_MINUTES_MAX) {
        throw invalidArgument(`prepMinutes must be a whole number from ${PREP_MINUTES_MIN} to ${PREP_MINUTES_MAX}.`);
      }
      fields.acceptedAt = now;
      fields.acceptedBy = actor.kind; // metrics: link vs dashboard vs admin
      fields.prepMinutes = prep;
      fields.readyBy = new Date(now.getTime() + prep * 60_000);
      break;
    }
    case "declined": {
      const reason = input.reason ?? "other";
      if (!(DECLINE_REASONS as readonly string[]).includes(reason)) {
        throw invalidArgument(`reason must be one of ${DECLINE_REASONS.join(", ")}.`);
      }
      fields.declinedAt = now;
      fields.declinedBy = actor.kind;
      fields.declineReason = reason;
      break;
    }
    case "ready_for_pickup":
      fields.readyAt = now;
      break;
    case "out_for_delivery":
      fields.outForDeliveryAt = now;
      break;
    case "delivered":
      fields.deliveredAt = now;
      break;
    case "expired":
      fields.expiredAt = now;
      break;
    case "cancelled":
      fields.cancelledAt = now;
      fields.cancelReason = String(input.reason ?? "admin").slice(0, 200);
      break;
  }
  return fields;
}

function actorRecord(actor: Actor): Doc {
  switch (actor.kind) {
    case "vendor":
      return { kind: actor.kind, uid: actor.uid, ...(actor.via ? { via: actor.via } : {}) };
    case "admin":
      return { kind: actor.kind, uid: actor.uid };
    case "vendor_link":
      return { kind: actor.kind, vendorId: actor.vendorId };
    case "system":
      return { kind: actor.kind, reason: actor.reason };
  }
}

export interface TxDb {
  runTransaction<T>(fn: (tx: { get(path: string): Promise<Doc | null>; set(path: string, data: Doc): void }) => Promise<T>): Promise<T>;
}

/**
 * Moves an order to `to`, or throws:
 *  - not-found / failed-precondition (409) if the order is missing or has moved on,
 *  - permission-denied if this actor may not make the move or isn't on the order,
 *  - invalid-argument for bad input.
 * `extra` is merged into the order write (e.g. the sweep's `sweepLevel`).
 */
export async function transitionOrder(
  db: TxDb,
  orderId: string,
  to: OrderStatus,
  actor: Actor,
  input: TransitionInput = {},
  now = new Date(),
  extra: Doc = {}
): Promise<TransitionResult> {
  return db.runTransaction(async (tx) => {
    const order = await tx.get(`orders/${orderId}`);
    if (!order) throw failedPrecondition("Order not found.");
    const from = String(order.status ?? "");
    if (from === to) throw failedPrecondition(`Order is already ${to}.`);
    if (!TRANSITIONS[from]?.[to]) throw failedPrecondition(`Order is ${from}; it can't become ${to}.`);
    if (!canTransition(from, to, actor.kind)) throw permissionDenied(`A ${actor.kind} can't move an order from ${from} to ${to}.`);
    if (!actorOwnsOrder(actor, order)) throw permissionDenied("This order belongs to another vendor.");

    const fields = { ...transitionFields(to, actor, input, now), ...extra };
    tx.set(`orders/${orderId}`, fields);
    tx.set(`order_events/${orderId}_${now.getTime()}_${to}`, {
      orderId,
      from,
      to,
      actor: actorRecord(actor),
      at: now,
      input: { prepMinutes: input.prepMinutes ?? null, reason: input.reason ?? null },
    });
    return { orderId, from, to, actor, at: now, order: { ...order, ...fields } };
  });
}
