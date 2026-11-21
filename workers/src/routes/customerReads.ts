/**
 * Narrow read endpoints that replace client-side `list` queries on
 * collections whose `list` permission was removed in firestore.rules
 * (a public `list` let anyone dump every customer's phone and balance).
 *
 * Each answers only for the exact phone / order the caller already names,
 * which is no more than a direct `get` on wallets/{phone} already exposes.
 * Phase 3's phone verification tightens these to the verified owner.
 */
import { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { normalizePhone } from "../lib/phone";
import { invalidArgument } from "../lib/errors";

export const customerReadRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

const TX_FIELDS = ["phone", "amount", "type", "description", "referenceId", "timestamp"] as const;

customerReadRoutes.post("/walletTransactions", async (c) => {
  const { phone } = await c.req.json<{ phone?: string }>();
  const e164 = normalizePhone(phone || "");
  if (!/^\+255\d{9}$/.test(e164)) throw invalidArgument("A valid Tanzanian phone is required.");

  const db = dbFor(c.env);
  // Both shapes have been written historically (see src/lib/phone.ts).
  const [a, b] = await Promise.all([
    db.queryEquals("wallet_transactions", [{ field: "phone", value: e164 }]),
    db.queryEquals("wallet_transactions", [{ field: "phone", value: e164.slice(1) }]),
  ]);
  const transactions = [...a, ...b]
    .map(({ id, data }) => ({ id, ...(Object.fromEntries(TX_FIELDS.map((k) => [k, data[k] ?? null])) as Record<(typeof TX_FIELDS)[number], unknown>) }))
    .sort((x, y) => String(y.timestamp ?? "").localeCompare(String(x.timestamp ?? "")))
    .slice(0, 50);
  return c.json({ success: true, transactions });
});

/**
 * Which (orderId, menuItemId) pairs already have a photo submission. Checks
 * both the deterministic id new submissions use and legacy random-id docs
 * (by orderId), so a customer can't resubmit an item submitted before the
 * id scheme changed.
 */
customerReadRoutes.post("/photoSubmissionStatus", async (c) => {
  const { orderIds } = await c.req.json<{ orderIds?: string[] }>();
  if (!Array.isArray(orderIds) || orderIds.length === 0) return c.json({ success: true, submitted: [] });
  const ids = [...new Set(orderIds.filter((id) => typeof id === "string" && /^[A-Za-z0-9]{10,40}$/.test(id)))].slice(0, 30);

  const db = dbFor(c.env);
  const rows = await Promise.all(ids.map((orderId) => db.queryEquals<{ menuItemId?: string }>("food_photo_submissions", [{ field: "orderId", value: orderId }])));
  const submitted = rows.flatMap((docs, i) => docs.map((d) => `${ids[i]}_${d.data.menuItemId ?? ""}`));
  return c.json({ success: true, submitted: [...new Set(submitted)] });
});
