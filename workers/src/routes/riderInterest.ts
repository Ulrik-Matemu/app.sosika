/**
 * POST /rider-interest  {name, phone, town, hasMotorcycle, hasLicence, lang, turnstileToken}
 *
 * Riders asking to work with us, from any town (free text). One record per
 * phone number: sending again updates it. Open only when the owner sets
 * `riderInterestOpen`, whatever the delivery mode.
 */
import { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { fail } from "../lib/deliveryErrors";
import { body, sha256 } from "../lib/deliveryHttp";
import { loadDeliveryConfig } from "../lib/deliveryConfig";
import { parseLang, parsePhone } from "../lib/deliveryValidate";
import { verifyTurnstile } from "../lib/turnstile";
import { cleanLine } from "../lib/smsText";

export const riderInterestRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

const yesNo = (v: unknown, field: string): boolean => {
  if (typeof v !== "boolean") throw fail("invalid-field", field);
  return v;
};

riderInterestRoutes.post("/rider-interest", async (c) => {
  if (!(await loadDeliveryConfig(dbFor(c.env))).riderInterestOpen) throw fail("rider-form-closed");
  const b = await body(c);
  const name = cleanLine(b.name, 60);
  if (!name) throw fail("name-missing", "name");
  const phone = parsePhone(b.phone, "phone");
  const town = cleanLine(b.town, 60);
  if (!town) throw fail("town-missing", "town");
  const record = {
    name,
    phone,
    town,
    townKey: town.toLowerCase(),
    hasMotorcycle: yesNo(b.hasMotorcycle, "hasMotorcycle"),
    hasLicence: yesNo(b.hasLicence, "hasLicence"),
    lang: parseLang(b.lang),
  };
  await verifyTurnstile(c.env, b.turnstileToken, c.req.header("cf-connecting-ip"));

  const path = `rider_interest/${(await sha256(phone)).slice(0, 40)}`;
  const now = new Date();
  await dbFor(c.env).runTransaction(async (tx) => {
    const existing = await tx.get(path);
    tx.set(path, { ...record, createdAt: existing?.createdAt ? new Date(String(existing.createdAt)) : now, updatedAt: now });
  });
  // The same answer for a new or an updated record: it doesn't reveal who has applied.
  return c.json({ saved: true });
});
