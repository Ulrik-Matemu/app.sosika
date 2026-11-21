/**
 * Per-order customer key: a random secret generated at checkout and kept only
 * on the ordering device. The order stores just its SHA-256 hash
 * (`customerKeyHash`), so the device can later prove it placed the order —
 * e.g. to see the delivery handover code — while a rider who can read the
 * order document by id cannot.
 */
const STORAGE_KEY = "sosika_order_keys";

const toHex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function newCustomerKey(): Promise<{ key: string; hash: string }> {
  const key = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const hash = toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))));
  return { key, hash };
}

function readAll(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

export function saveOrderKey(orderId: string, key: string): void {
  try {
    const all = readAll();
    all[orderId] = key;
    // Keep the newest 50 so this never grows without bound.
    const trimmed = Object.fromEntries(Object.entries(all).slice(-50));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    /* storage unavailable: the customer can still get the code by SMS */
  }
}

export function getOrderKey(orderId: string): string | null {
  return readAll()[orderId] ?? null;
}

/** This device's FCM token, if push was enabled (set by services/push-notifications.tsx). */
export function currentPushToken(): string | null {
  try {
    return localStorage.getItem("fcmToken");
  } catch {
    return null;
  }
}
