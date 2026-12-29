/**
 * "Where should we deliver?" links (`delivery_location_links`, server only).
 * The document id is a hash of the link's token and the sender's key is stored
 * hashed, so neither can be read back out of the database.
 */
import type { FirestoreClient } from "./firestoreRest";
import { sha256 } from "./deliveryHttp";

export const LINK_TTL_MS = 60 * 60_000;
export const TOKEN_RE = /^[a-f0-9]{32}$/;

export const linkPath = async (token: string) => `delivery_location_links/${await sha256(token)}`;

/** The link named by `{token, senderKey?}`, and whether the key is its sender's. */
export async function findLink(db: Pick<FirestoreClient, "getDoc">, ref: unknown) {
  const { token, senderKey } = (ref && typeof ref === "object" ? ref : {}) as Record<string, unknown>;
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const doc = await db.getDoc(await linkPath(token));
  if (!doc) return null;
  const ownedBySender = typeof senderKey === "string" && TOKEN_RE.test(senderKey) && (await sha256(senderKey)) === doc.senderKeyHash;
  return { doc, ownedBySender };
}
