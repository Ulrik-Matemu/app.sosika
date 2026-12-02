/**
 * Admin rider review. Attached to adminRoutes (admin-only).
 *
 *   POST /admin/riders/documents {uid, reveal?}  a rider's submitted documents and review history.
 *                                                 The NIDA number is masked unless `reveal` is true,
 *                                                 and revealing it is audited.
 *   POST /admin/riders/review {uid, action, note}  approve | reject | needs_resubmission | suspend | unsuspend
 *
 * Document images are returned as `images: [{key, label, url}]` so the console
 * never depends on where they live: today they are public Cloudinary links, and
 * moving them to private Storage (rider_kyc/) later only changes what this
 * route returns. Anything that isn't an https URL is dropped, since the rider
 * wrote it.
 *
 * A review writes the rider's status, appends to rider_review_logs, audits,
 * and tells the rider by SMS (messages are editable under SMS → Messages) and push.
 */
import type { Hono } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { audit } from "../lib/audit";
import { failedPrecondition, invalidArgument, notFound, permissionDenied } from "../lib/errors";
import { atLeast } from "../lib/roles";
import { manageableUser, UID_RE } from "../lib/authAdmin";
import { sendToTokens, type PushNotification } from "../lib/fcm";
import { sendSystemSms } from "../lib/orderSms";
import { CATALOG_BY_ID, renderTemplate } from "../lib/smsCatalog";
import { isEnabled, loadSmsConfig, templateFor } from "../lib/smsConfig";
import { cleanLine } from "../lib/smsText";
import { normalizePhone } from "../lib/phone";
import type { FirestoreClient } from "../lib/firestoreRest";

type Doc = Record<string, unknown>;
type App = Hono<{ Bindings: Env; Variables: Variables }>;

const body = async (c: { req: { json<T>(): Promise<T> } }) => (await c.req.json<Doc>().catch(() => ({}))) as Doc;

export type ReviewAction = "approve" | "reject" | "needs_resubmission" | "suspend" | "unsuspend";

/** What each action does, who it applies to, and whether it needs a note for the rider. */
const ACTIONS: Record<ReviewAction, { from: string[] | "any" | "suspended"; noteRequired: boolean }> = {
  approve: { from: ["submitted", "needs_resubmission", "rejected"], noteRequired: false },
  reject: { from: ["submitted", "needs_resubmission"], noteRequired: true },
  needs_resubmission: { from: ["submitted", "approved"], noteRequired: true },
  suspend: { from: "any", noteRequired: true },
  unsuspend: { from: "suspended", noteRequired: false },
};

export interface ReviewPlan {
  patch: Doc;
  logAction: ReviewAction;
  note: string;
  /** Catalog id of the SMS to send, if any. */
  sms: string | null;
  push: PushNotification | null;
}

/**
 * Validates a review request against the rider's current state and works out
 * what to write and send. Pure; exported for tests.
 */
export function planReview(rider: Doc, hasDocuments: boolean, action: unknown, noteIn: unknown, now: Date): ReviewPlan {
  if (typeof action !== "string" || !(action in ACTIONS)) throw invalidArgument("Unknown review action.");
  const a = action as ReviewAction;
  const rule = ACTIONS[a];
  const note = String(noteIn ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 500);
  if (rule.noteRequired && note.length < 3) throw invalidArgument("Add a short note: the rider is told why.");

  const status = String(rider.verificationStatus ?? "draft");
  const suspended = rider.isSuspended === true;
  if (a === "unsuspend") {
    if (!suspended) throw failedPrecondition("This rider isn't suspended.");
  } else if (a === "suspend") {
    if (suspended) throw failedPrecondition("This rider is already suspended.");
  } else {
    if (status === "draft") throw failedPrecondition("This rider hasn't submitted their application yet.");
    if (!(rule.from as string[]).includes(status)) throw failedPrecondition(`A rider who is "${status.replace(/_/g, " ")}" can't be ${a === "approve" ? "approved" : a === "reject" ? "rejected" : "sent back for changes"}.`);
    if (a === "approve" && !hasDocuments) throw failedPrecondition("There are no documents on file to approve.");
  }

  const reviewed = { reviewNotes: note, reviewedAt: now, updatedAt: now };
  switch (a) {
    case "approve":
      return { patch: { verificationStatus: "approved", ...reviewed }, logAction: a, note, sms: "rider_approved.rider", push: { title: "You're approved!", body: "Go online in the Sosika Rider app to start receiving jobs.", url: "/rider/app" } };
    case "reject":
      return { patch: { verificationStatus: "rejected", ...reviewed }, logAction: a, note, sms: "rider_rejected.rider", push: { title: "Application update", body: "Your rider application was not approved. Tap for details.", url: "/rider/app" } };
    case "needs_resubmission":
      return { patch: { verificationStatus: "needs_resubmission", ...reviewed }, logAction: a, note, sms: "rider_resubmit.rider", push: { title: "Action needed", body: "Please update your rider documents.", url: "/rider/app" } };
    case "suspend":
      return { patch: { isSuspended: true, suspensionReason: note, availabilityState: "offline", updatedAt: now }, logAction: a, note, sms: null, push: null };
    default:
      return { patch: { isSuspended: false, suspensionReason: "", updatedAt: now }, logAction: a, note, sms: null, push: null };
  }
}

const https = (v: unknown): string | null => (typeof v === "string" && /^https:\/\/[^\s]+$/.test(v) && v.length <= 600 ? v : null);

/** NIDA numbers are shown as the last 4 digits unless an admin asks to reveal them. Pure. */
export const maskNida = (n: unknown) => (n ? `•••• ${String(n).slice(-4)}` : null);

/** A rider's documents in the shape the console shows. Pure; exported for tests. */
export function documentView(d: Doc | null, reveal: boolean) {
  if (!d) return null;
  const images = [
    { key: "nida", label: "NIDA (ID card)", url: https(d.nidaImage) },
    { key: "license", label: "Driving licence", url: https(d.licenseImage) },
    { key: "selfie", label: "Selfie", url: https(d.selfieImage) },
  ].filter((i) => i.url);
  return {
    vehicleType: d.vehicleType ?? null,
    plateNumber: d.plateNumber ?? null,
    nidaNumber: reveal ? (d.nidaNumber ? String(d.nidaNumber) : null) : maskNida(d.nidaNumber),
    resubmissionCount: Number(d.resubmissionCount) || 0,
    lastSubmittedAt: d.lastSubmittedAt ?? null,
    images,
  };
}

async function tellRider(env: Env, db: FirestoreClient, uid: string, rider: Doc, plan: ReviewPlan): Promise<{ sms: boolean; push: boolean }> {
  const out = { sms: false, push: false };
  if (plan.sms) {
    const cfg = await loadSmsConfig(db);
    const phone = normalizePhone(String(rider.phoneNumber ?? "")).replace("+", "");
    if (isEnabled(cfg, plan.sms) && /^255\d{9}$/.test(phone)) {
      const reason = plan.logAction !== "approve" && plan.note ? ` (${cleanLine(plan.note, 60)})` : "";
      const message = renderTemplate(templateFor(cfg, plan.sms), { reason });
      out.sms = await sendSystemSms(env, db, CATALOG_BY_ID.get(plan.sms)!.key, { role: "rider", to: phone, bucket: `r_${uid}`, message }).catch(() => false);
    }
  }
  if (plan.push) {
    const tokens = (await db.queryEquals<{ token?: string }>("rider_notification_tokens", [{ field: "uid", value: uid }])).map((d) => d.data.token).filter((t): t is string => Boolean(t));
    if (tokens.length > 0) out.push = (await sendToTokens(env, tokens, plan.push).catch(() => ({ success: 0 }))).success > 0;
  }
  return out;
}

export function registerRiderAdminRoutes(app: App): void {
  app.post("/admin/riders/documents", async (c) => {
    const b = await body(c);
    const uid = typeof b.uid === "string" && UID_RE.test(b.uid) ? b.uid : null;
    if (!uid) throw invalidArgument("A valid uid is required.");
    const reveal = b.reveal === true;
    if (reveal && !atLeast(c.get("user")?.role ?? "viewer", "support")) throw permissionDenied("Your access level (viewer) can't reveal ID numbers.");
    const db = dbFor(c.env);
    const [rider, docs, events] = await Promise.all([db.getDoc(`riders/${uid}`), db.getDoc(`rider_documents/${uid}`), db.listCollection(`rider_review_logs/${uid}/events`)]);
    if (!rider) throw notFound("Rider not found.");
    if (reveal) await audit(db, c.get("user"), "reveal_nida", `rider_documents/${uid}`, { rider: String(rider.fullName ?? "") });
    const history = events
      .map((e) => ({ id: e.id, action: String(e.data.action ?? ""), note: String(e.data.note ?? ""), by: (e.data.actor as Doc | undefined)?.type ?? null, at: e.data.timestamp ?? null }))
      .sort((x, y) => new Date(String(y.at)).getTime() - new Date(String(x.at)).getTime())
      .slice(0, 30);
    return c.json({ documents: documentView(docs, reveal), history, reviewNotes: rider.reviewNotes ?? null, suspensionReason: rider.suspensionReason ?? null });
  });

  app.post("/admin/riders/review", async (c) => {
    const b = await body(c);
    const uid = typeof b.uid === "string" && UID_RE.test(b.uid) ? b.uid : null;
    if (!uid) throw invalidArgument("A valid uid is required.");
    const db = dbFor(c.env);
    const [rider, docs] = await Promise.all([db.getDoc(`riders/${uid}`), db.getDoc(`rider_documents/${uid}`)]);
    if (!rider) throw notFound("Rider not found.");
    await manageableUser(c.env, c.get("user")?.uid, uid);

    const now = new Date();
    const plan = planReview(rider, docs !== null, b.action, b.note, now);
    const user = c.get("user");
    await db.patchDoc(`riders/${uid}`, { ...plan.patch, ...(plan.logAction === "suspend" || plan.logAction === "unsuspend" ? {} : { reviewedBy: user?.uid ?? null }) });
    await db.createDoc(`rider_review_logs/${uid}/events`, { action: plan.logAction, actor: { type: "admin", uid: user?.uid ?? null }, note: plan.note, timestamp: now });
    await audit(
      db,
      user,
      `rider_${plan.logAction}`,
      `riders/${uid}`,
      { before: { status: rider.verificationStatus ?? null, suspended: rider.isSuspended === true }, after: { status: plan.patch.verificationStatus ?? rider.verificationStatus ?? null, suspended: plan.patch.isSuspended ?? (rider.isSuspended === true) }, note: plan.note },
      now
    );
    const told = await tellRider(c.env, db, uid, rider, plan);
    return c.json({ success: true, told });
  });
}
