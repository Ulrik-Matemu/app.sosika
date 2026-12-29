/** The /send form, as kept on the device for this tab. No imports, so tests can run it directly. */
export interface Place {
  lat: number;
  lng: number;
  source: "search" | "pin" | "current" | "receiver_link";
  /** What the sender sees. Never sent to the server. */
  name: string;
  /** The line under the name, from search. Never sent either. */
  detail?: string;
}

export type Side = "pickup" | "dropoff";

export interface SendDraft {
  itemType: string;
  pickup: Place | null;
  dropoff: Place | null;
  pickupLandmark: string;
  dropoffLandmark: string;
  size: string;
  payer: string;
  value: string;
  senderPhone: string;
  receiverPhone: string;
  /** Makes a retry of the same request count once. Empty until first sent. */
  key: string;
  /** The receiver link being waited on, if any. */
  senderName: string;
  linkToken: string;
  linkKey: string;
  /** Name of the town that isn't open, for the "not open yet" screen. */
  notOpenTown: string;
}

export const EMPTY_SEND: SendDraft = {
  itemType: "documents",
  pickup: null,
  dropoff: null,
  pickupLandmark: "",
  dropoffLandmark: "",
  size: "small",
  payer: "sender",
  value: "",
  senderPhone: "",
  receiverPhone: "",
  key: "",
  senderName: "",
  linkToken: "",
  linkKey: "",
  notOpenTown: "",
};

export function isPlace(v: unknown): v is Place {
  const p = v as Place | null;
  return !!p && typeof p.lat === "number" && typeof p.lng === "number" && typeof p.source === "string" && typeof p.name === "string";
}

/** A changed place makes it a different request: new key, and an old receiver link no longer applies. */
export function withPlace(d: SendDraft, side: Side, place: Place): SendDraft {
  const next = { ...d, [side]: place, key: "" };
  return side === "dropoff" && place.source !== "receiver_link" ? { ...next, linkToken: "", linkKey: "" } : next;
}

/** The body of POST /delivery/request. Price and places come from the quote. */
export function requestBody(d: SendDraft, o: { quoteId: string; live: boolean; lang: string; value: number; turnstileToken: string }) {
  return {
    quoteId: o.quoteId,
    idempotencyKey: d.key,
    lang: o.lang,
    sender: { phone: d.senderPhone },
    // Nothing is delivered while only collecting interest, so nobody else's number is sent.
    ...(o.live ? { receiver: { phone: d.receiverPhone } } : {}),
    item: { type: d.itemType, size: d.size, declaredValue: o.value },
    feePayer: d.payer,
    acceptedBannedItems: true,
    pickup: { landmark: d.pickupLandmark },
    dropoff: { landmark: d.dropoffLandmark },
    ...(d.linkToken ? { locationLink: { token: d.linkToken, senderKey: d.linkKey } } : {}),
    turnstileToken: o.turnstileToken,
  };
}
