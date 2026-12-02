/**
 * Admin activity monitoring. Attached to adminRoutes (admin-only).
 *
 *   POST /admin/accounts/activity {type, uid}  one account's recent history as a timeline
 *   POST /admin/activity/lastSeen {uids}       when each of up to 300 accounts was last seen
 *   POST /admin/activity/overview              vendors and riders at a glance, and who needs attention
 *
 * "Last seen" blends three signals because no single one covers everyone:
 * Firebase Auth's last token refresh (the app was open), the last authenticated
 * Worker request (user_presence, written by lib/presence.ts), and the account's
 * own sign-in time. Every read here is bounded (a few dozen docs per source).
 */
import type { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { invalidArgument } from "../lib/errors";
import { lookupUser, lookupUsers, UID_RE, type AuthUser } from "../lib/authAdmin";
import { addDays, eatDay, safeKey } from "../lib/metrics";
import { normalizePhone } from "../lib/phone";
import {
  auditEvents,
  buildAttention,
  lastSeenMs,
  linkEvents,
  mergeTimeline,
  orderEvents,
  reviewEvents,
  smsEvents,
  statusEvents,
  walletEvents,
  type RiderInput,
  type Row,
  type SeenInfo,
  type VendorInput,
  type VendorStats,
} from "../lib/activity";
import type { FirestoreClient } from "../lib/firestoreRest";

type Doc = Record<string, unknown>;
type App = Hono<{ Bindings: Env; Variables: Variables }>;

const body = async (c: { req: { json<T>(): Promise<T> } }) => (await c.req.json<Doc>().catch(() => ({}))) as Doc;
const MAX_UIDS = 300;
const PER_SOURCE = 40;

export function seenOf(auth: AuthUser | undefined, presence: Doc | null): SeenInfo {
  return { activeAt: auth?.lastActiveAt ?? null, signInAt: auth?.lastSignInAt ?? null, presenceAt: typeof presence?.lastSeenAt === "string" ? presence.lastSeenAt : null };
}

async function seenFor(env: Env, db: FirestoreClient, uids: string[]): Promise<Map<string, SeenInfo>> {
  const auth = await lookupUsers(env, uids);
  const presence: (Doc | null)[] = [];
  for (let i = 0; i < uids.length; i += 300) presence.push(...(await db.batchGet(uids.slice(i, i + 300).map((u) => `user_presence/${u}`))));
  return new Map(uids.map((u, i) => [u, seenOf(auth.get(u), presence[i])] as const));
}

const rows = (docs: { id: string; data: Doc }[]): Row[] => docs.map(({ id, data }) => ({ id, data }));
const q = (db: FirestoreClient, collection: string, field: string, op: "==" | "array-contains", value: unknown, limit = PER_SOURCE) =>
  db.runQuery(collection, { where: [{ field, op, value }], limit }).then(rows);

export function registerActivityRoutes(app: App): void {
  app.post("/admin/accounts/activity", async (c) => {
    const b = await body(c);
    const type = b.type;
    const uid = typeof b.uid === "string" && UID_RE.test(b.uid) ? b.uid : null;
    if ((type !== "customer" && type !== "vendor" && type !== "rider") || !uid) throw invalidArgument("A type and uid are required.");
    const db = dbFor(c.env);
    const [auth, presence] = await Promise.all([lookupUser(c.env, uid), db.getDoc(`user_presence/${uid}`)]);

    const lists: ReturnType<typeof mergeTimeline>[] = [];
    const targets = type === "customer" ? [`users/${uid}`] : type === "vendor" ? [`vendors/${uid}`, `users/${uid}`] : [`riders/${uid}`, `users/${uid}`];
    const audits = Promise.all(targets.map((t) => q(db, "admin_audit", "target", "==", t, 20))).then((r) => auditEvents(r.flat()));

    if (type === "customer") {
      const user = await db.getDoc(`users/${uid}`);
      const e164 = normalizePhone(String(user?.phone ?? auth?.phoneNumber ?? ""));
      const digits = e164.replace("+", "");
      const havePhone = /^255\d{9}$/.test(digits);
      const [byUser, byPhone, w1, w2] = await Promise.all([
        q(db, "orders", "userId", "==", uid),
        havePhone ? q(db, "orders", "phone", "==", digits) : Promise.resolve([] as Row[]),
        havePhone ? q(db, "wallet_transactions", "phone", "==", e164, 20) : Promise.resolve([] as Row[]),
        havePhone ? q(db, "wallet_transactions", "phone", "==", digits, 20) : Promise.resolve([] as Row[]),
      ]);
      const orders = [...new Map([...byUser, ...byPhone].map((o) => [o.id, o])).values()];
      lists.push(orderEvents(orders, "customer"), walletEvents([...w1, ...w2]));
    } else if (type === "vendor") {
      const [orders, moves, links, sms] = await Promise.all([
        q(db, "orders", "vendor_ids", "array-contains", uid),
        q(db, "order_events", "actor.uid", "==", uid),
        q(db, "vendor_links", "vendorId", "==", uid, 30),
        q(db, "sms_messages", "vendorId", "==", uid, 30),
      ]);
      lists.push(orderEvents(orders, "vendor"), statusEvents(moves), linkEvents(links), smsEvents(sms));
    } else {
      const [orders, review] = await Promise.all([q(db, "orders", "riderId", "==", uid), db.listCollection(`rider_review_logs/${uid}/events`)]);
      lists.push(orderEvents(orders, "rider"), reviewEvents(rows(review)));
    }
    lists.push(await audits);

    return c.json({
      seen: seenOf(auth ?? undefined, presence),
      account: auth ? { createdAt: auth.createdAt, disabled: auth.disabled } : null,
      lastPath: typeof presence?.lastPath === "string" ? presence.lastPath : null,
      events: mergeTimeline(lists),
    });
  });

  app.post("/admin/activity/lastSeen", async (c) => {
    const { uids } = await body(c);
    if (!Array.isArray(uids) || uids.length > MAX_UIDS || !uids.every((u) => typeof u === "string" && UID_RE.test(u))) throw invalidArgument(`Give up to ${MAX_UIDS} valid uids.`);
    const seen = await seenFor(c.env, dbFor(c.env), uids as string[]);
    return c.json({ seen: Object.fromEntries([...seen].map(([uid, s]) => [uid, { ...s, lastMs: lastSeenMs(s) }])) });
  });

  app.post("/admin/activity/overview", async (c) => {
    const db = dbFor(c.env);
    const now = Date.now();
    const today = eatDay(new Date(now));
    const days = Array.from({ length: 30 }, (_, k) => addDays(today, -k));

    const [vendorDocs, riderDocs, metrics] = await Promise.all([db.listCollection("vendors"), db.listCollection("riders"), db.batchGet(days.map((d) => `metrics_daily/${d}`))]);
    const vendors: VendorInput[] = vendorDocs.map(({ id, data }) => {
      const auth = (data.auth_info ?? {}) as Doc;
      return { id, name: String(data.name || (data.listing_data as Doc | undefined)?.name || "Unnamed vendor").slice(0, 60), approved: data.is_approved === true || auth.is_approved === true, hasLogin: false };
    });
    const riders: RiderInput[] = riderDocs.map(({ id, data }) => ({
      id,
      name: String(data.fullName || "Rider").slice(0, 60),
      status: String(data.verificationStatus ?? "draft"),
      suspended: data.isSuspended === true,
      submittedAt: typeof data.submittedAt === "string" ? data.submittedAt : null,
    }));

    const uids = [...vendors.map((v) => v.id), ...riders.map((r) => r.id)].filter((u) => UID_RE.test(u)).slice(0, 400);
    const authFound = await lookupUsers(c.env, uids);
    const seen = await seenFor(c.env, db, uids);
    for (const v of vendors) v.hasLogin = authFound.has(v.id);

    const vendorStats = new Map<string, VendorStats>();
    for (const m of metrics) {
      for (const [key, v] of Object.entries(((m?.vendors ?? {}) as Record<string, Doc>))) {
        const t = vendorStats.get(key) ?? { orders: 0, accepted: 0, declined: 0, expired: 0 };
        t.orders += Number(v.orders) || 0;
        t.accepted += Number(v.accepted) || 0;
        t.declined += Number(v.declined) || 0;
        t.expired += Number(v.expired) || 0;
        vendorStats.set(key, t);
      }
    }
    // vendor ids in metrics are stored through safeKey; map back to the real ids.
    const statsById = new Map(vendors.map((v) => [v.id, vendorStats.get(safeKey(v.id))] as const).filter((e): e is [string, VendorStats] => Boolean(e[1])));

    // Orders from the last two weeks that went wrong (timestamps are Firestore timestamps, or ISO strings on old orders).
    const since = new Date(now - 14 * 86_400_000);
    const [asTs, asStr] = await Promise.all([
      db.runQuery("orders", { where: [{ field: "timestamp", op: ">=", value: since }], select: ["phone", "status"], limit: 500 }),
      db.runQuery("orders", { where: [{ field: "timestamp", op: ">=", value: since.toISOString() }], select: ["phone", "status"], limit: 500 }),
    ]);
    const failedOrders = [...new Map([...asTs, ...asStr].map((o) => [o.id, o])).values()].map((o) => ({ phone: String(o.data.phone ?? ""), status: String(o.data.status ?? "") }));

    const attention = buildAttention({ now, vendors, riders, seen, vendorStats: statsById, failedOrders });
    const ms = (id: string) => lastSeenMs(seen.get(id));
    const iso = (n: number | null) => (n === null ? null : new Date(n).toISOString());
    return c.json({
      generatedAt: new Date(now).toISOString(),
      vendors: vendors.map((v) => ({ ...v, lastSeenAt: iso(ms(v.id)), orders30: statsById.get(v.id)?.orders ?? 0, expired30: statsById.get(v.id)?.expired ?? 0 })),
      riders: riders.map((r) => ({ ...r, lastSeenAt: iso(ms(r.id)) })),
      attention,
    });
  });
}
