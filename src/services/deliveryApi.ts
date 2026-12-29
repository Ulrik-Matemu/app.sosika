/** Calls to the Worker's item-delivery routes. Failures carry the server's stable error code. */
import type { Lang } from "../lib/delivery/lang";

const BASE = import.meta.env.VITE_WORKER_API_URL as string;
const TIMEOUT_MS = 20_000;

export class DeliveryError extends Error {
  constructor(
    public code: string,
    public field?: string
  ) {
    super(code);
  }
}

export const codeOf = (e: unknown) => (e instanceof DeliveryError ? e.code : "unknown");

async function call<T>(path: string, body?: unknown): Promise<T> {
  let resp: Response;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    resp = await fetch(`${BASE}${path}`, {
      ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      signal: abort.signal,
    });
  } catch {
    throw new DeliveryError(navigator.onLine ? "network" : "offline");
  } finally {
    clearTimeout(timer);
  }
  const json = (await resp.json().catch(() => ({}))) as { error?: string; field?: string };
  if (!resp.ok) throw new DeliveryError(json.error ?? "unknown", json.field);
  return json as T;
}

export interface DeliveryConfig {
  mode: "OFF" | "INTEREST_ONLY" | "LIVE";
  sendItemCard: boolean;
  maxItemValueTzs: number | null;
  towns: string[];
  riderForm: boolean;
}

export const getConfig = () => call<DeliveryConfig>("/delivery/config");

export interface Point {
  lat: number;
  lng: number;
  source: "search" | "pin" | "current" | "receiver_link";
  landmark?: string;
}

type Town = { id: string; name: string } | null;
export type Quote =
  | { serviceable: true; quoteId: string; fee: number; distanceKm: number; town: { id: string; name: string }; expiresAt: string }
  | { serviceable: false; reason: "outside-towns" | "town-not-open" | "different-towns" | "trip-too-long" | "price-unavailable"; town: Town };

export const getQuote = (pickup: Point, dropoff: Point) => call<Quote>("/delivery/quote", { pickup, dropoff });

export const sendRequest = (body: Record<string, unknown>) => call<{ code: string; status: string; fee: number }>("/delivery/request", body);

export const saveInterest = (body: { phone: string; pickup: Point; lang: Lang; turnstileToken: string }) => call<{ saved: true; town: Town }>("/delivery/interest", body);

export const sendRiderInterest = (body: Record<string, unknown>) => call<{ saved: true }>("/rider-interest", body);

export const createLink = (body: { senderName: string; itemType: string; lang: Lang; turnstileToken: string }) =>
  call<{ token: string; senderKey: string; expiresAt: string }>("/delivery/location-link", body);

export const openLink = (token: string, lang: Lang) => call<{ senderFirstName: string; itemType: string }>("/delivery/location-link/open", { token, lang });

export const answerLink = (body: { token: string; lat: number; lng: number; source: "current" | "pin" | "search"; landmark: string; lang: Lang }) =>
  call<{ success: true }>("/delivery/location-link/answer", body);

export const linkStatus = (token: string, senderKey: string) =>
  call<{ status: "waiting" | "expired" } | { status: "answered"; point: Point }>("/delivery/location-link/status", { token, senderKey });
