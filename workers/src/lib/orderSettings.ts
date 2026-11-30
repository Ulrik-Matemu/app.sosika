/**
 * Order-flow switches and timings from `system_settings/global` (editable in
 * the Firebase console, no deploy needed):
 *
 *   vendorLinks.enabled      false = behave exactly as before V1 (launch switch)
 *   orderTimeouts.remindMin  resend the vendor SMS        (default 3)
 *   orderTimeouts.alertOpsMin  SMS ops                    (default 6)
 *   orderTimeouts.expireMin  auto-expire + tell customer  (default 10)
 */
type Doc = Record<string, unknown>;

export interface OrderTimeouts {
  remindMin: number;
  alertOpsMin: number;
  expireMin: number;
}

export interface OrderSettings {
  linksEnabled: boolean;
  timeouts: OrderTimeouts;
}

export const DEFAULT_TIMEOUTS: OrderTimeouts = { remindMin: 3, alertOpsMin: 6, expireMin: 10 };

const num = (v: unknown, fallback: number) => (typeof v === "number" && v > 0 && v < 24 * 60 ? v : fallback);

export function parseOrderSettings(global: Doc | null): OrderSettings {
  const links = (global?.vendorLinks || {}) as Doc;
  const t = (global?.orderTimeouts || {}) as Doc;
  const timeouts = {
    remindMin: num(t.remindMin, DEFAULT_TIMEOUTS.remindMin),
    alertOpsMin: num(t.alertOpsMin, DEFAULT_TIMEOUTS.alertOpsMin),
    expireMin: num(t.expireMin, DEFAULT_TIMEOUTS.expireMin),
  };
  // Keep the ladder in order even if someone mistypes a value.
  if (!(timeouts.remindMin < timeouts.alertOpsMin && timeouts.alertOpsMin < timeouts.expireMin)) {
    return { linksEnabled: links.enabled === true, timeouts: DEFAULT_TIMEOUTS };
  }
  return { linksEnabled: links.enabled === true, timeouts };
}

export async function loadOrderSettings(db: { getDoc(path: string): Promise<Doc | null> }): Promise<OrderSettings> {
  return parseOrderSettings(await db.getDoc("system_settings/global"));
}
