import { describe, expect, it } from "vitest";
import { canMove, DELIVERY_STATUSES } from "../src/lib/deliveryMachine";

const allowed = DELIVERY_STATUSES.flatMap((from) => DELIVERY_STATUSES.filter((to) => canMove(from, to)).map((to) => `${from}>${to}`));

describe("delivery status moves", () => {
  it("are exactly these", () => {
    expect(allowed.sort()).toEqual(
      [
        "requested>searching", "requested>assigned", "requested>cancelled",
        "searching>assigned", "searching>no_rider", "searching>cancelled",
        "no_rider>searching", "no_rider>assigned", "no_rider>cancelled",
        "assigned>picked_up", "assigned>searching", "assigned>requested", "assigned>cancelled",
        "picked_up>delivered", "picked_up>failed",
      ].sort()
    );
  });
});
