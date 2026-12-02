import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env, Variables } from "../src/lib/env";

type Doc = Record<string, unknown>;

const store = new Map<string, Doc>();
const fakeDb = {
  getDoc: async (p: string) => (store.has(p) ? structuredClone(store.get(p)!) : null),
  patchDoc: async (p: string, d: Doc) => store.set(p, { ...(store.get(p) || {}), ...d }),
  createDoc: async (c: string, d: Doc, id?: string) => {
    const docId = id || `auto${store.size}`;
    store.set(`${c}/${docId}`, d);
    return docId;
  },
  listCollection: async (c: string) => [...store.entries()].filter(([k]) => k.startsWith(`${c}/`)).map(([k, data]) => ({ id: k.slice(c.length + 1), data })),
  queryEquals: async () => [] as { id: string; data: Doc }[],
  runTransaction: async <T>(fn: (tx: { get(p: string): Promise<Doc | null>; set(p: string, d: Doc): void }) => Promise<T>) => {
    const writes: [string, Doc][] = [];
    const r = await fn({ get: async (p) => (store.has(p) ? structuredClone(store.get(p)!) : null), set: (p, d) => writes.push([p, d]) });
    for (const [p, d] of writes) store.set(p, { ...(store.get(p) || {}), ...d });
    return r;
  },
};
vi.mock("../src/lib/db", () => ({ dbFor: () => fakeDb }));

import { documentView, maskNida, planReview, registerRiderAdminRoutes } from "../src/routes/adminRiders";
import { HttpError } from "../src/lib/errors";
import { invalidateSmsConfig } from "../src/lib/smsConfig";

const env = { FIREBASE_PROJECT_ID: "demo", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" } as unknown as Env;
const now = new Date("2026-12-02T10:00:00Z");

describe("planReview (what a review may do)", () => {
  const submitted = { verificationStatus: "submitted", isSuspended: false };

  it("approve / reject / ask for changes from the right states", () => {
    expect(planReview(submitted, true, "approve", "", now)).toMatchObject({ patch: { verificationStatus: "approved" }, sms: "rider_approved.rider" });
    expect(planReview(submitted, true, "reject", "Picha ya NIDA haisomeki", now)).toMatchObject({ patch: { verificationStatus: "rejected", reviewNotes: "Picha ya NIDA haisomeki" }, sms: "rider_rejected.rider" });
    expect(planReview(submitted, true, "needs_resubmission", "Selfie is blurry", now)).toMatchObject({ patch: { verificationStatus: "needs_resubmission" }, sms: "rider_resubmit.rider" });
    expect(planReview({ verificationStatus: "rejected" }, true, "approve", "", now).patch.verificationStatus).toBe("approved"); // a second chance
    expect(planReview({ verificationStatus: "approved" }, true, "needs_resubmission", "Licence expired", now).patch.verificationStatus).toBe("needs_resubmission");
  });

  it("won't review someone who hasn't applied, or approve with nothing on file", () => {
    expect(() => planReview({ verificationStatus: "draft" }, true, "approve", "", now)).toThrow(/hasn't submitted/);
    expect(() => planReview(submitted, false, "approve", "", now)).toThrow(/no documents/);
    expect(() => planReview({ verificationStatus: "approved" }, true, "approve", "", now)).toThrow(/can't be approved/);
    expect(() => planReview({ verificationStatus: "approved" }, true, "reject", "no", now)).toThrow();
  });

  it("makes the admin say why when the rider will be told no", () => {
    for (const a of ["reject", "needs_resubmission", "suspend"]) expect(() => planReview({ ...submitted }, true, a, "  ", now)).toThrow(/short note/);
    expect(() => planReview(submitted, true, "dance", "x", now)).toThrow(/Unknown/);
  });

  it("suspend takes them offline; unsuspend only works on a suspended rider", () => {
    expect(planReview({ verificationStatus: "approved" }, true, "suspend", "Complaints", now).patch).toMatchObject({ isSuspended: true, suspensionReason: "Complaints", availabilityState: "offline" });
    expect(() => planReview({ isSuspended: true }, true, "suspend", "again", now)).toThrow(/already/);
    expect(planReview({ isSuspended: true }, true, "unsuspend", "", now).patch).toMatchObject({ isSuspended: false });
    expect(() => planReview({ isSuspended: false }, true, "unsuspend", "", now)).toThrow(/isn't suspended/);
  });
});

describe("documentView", () => {
  const raw = { nidaNumber: "19900101123456789", plateNumber: "MC 123 ABC", vehicleType: "bodaboda", nidaImage: "https://res.cloudinary.com/x/nida.jpg", licenseImage: "javascript:alert(1)", selfieImage: "http://insecure/x.jpg", resubmissionCount: 1 };
  it("masks the NIDA number unless revealed", () => {
    expect(documentView(raw, false)!.nidaNumber).toBe("•••• 6789");
    expect(documentView(raw, true)!.nidaNumber).toBe("19900101123456789");
    expect(maskNida(null)).toBeNull();
    expect(documentView(null, false)).toBeNull();
  });
  it("only passes on https image links (the rider wrote them)", () => {
    expect(documentView(raw, false)!.images).toEqual([{ key: "nida", label: "NIDA (ID card)", url: "https://res.cloudinary.com/x/nida.jpg" }]);
  });
});

// ---- routes, with an in-memory Firestore and Auth ---------------------------------------------

let authUsers: Map<string, Doc>;
beforeEach(() => {
  store.clear();
  invalidateSmsConfig();
  authUsers = new Map([["adminUid", { localId: "adminUid", customAttributes: '{"admin":true}' }], ["r1", { localId: "r1" }]]);
  vi.stubGlobal("fetch", async (_u: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Doc;
    const u = authUsers.get(String((body.localId as string[] | string | undefined)?.[0] ?? body.localId));
    return new Response(JSON.stringify({ users: u ? [u] : [] }));
  });
});
afterEach(() => vi.unstubAllGlobals());

let currentRole: "owner" | "support" | "viewer" = "owner";
const app = new Hono<{ Bindings: Env; Variables: Variables }>();
app.use("*", async (c, next) => {
  c.set("user", { uid: "adminUid", admin: true, email: "boss@sosika.co.tz", role: currentRole });
  await next();
});
app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.code, message: err.message }, err.status as 400) : c.json({ error: "internal", message: String(err) }, 500)));
registerRiderAdminRoutes(app);
const call = async (path: string, body: Doc) => {
  const r = await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env);
  return { status: r.status, json: (await r.json()) as Doc };
};
const audits = () => [...store.entries()].filter(([k]) => k.startsWith("admin_audit/")).map(([, v]) => v);
const seedRider = (over: Doc = {}) => {
  store.set("riders/r1", { uid: "r1", fullName: "Juma Ali", phoneNumber: "+255787654321", verificationStatus: "submitted", isSuspended: false, ...over });
  store.set("rider_documents/r1", { nidaNumber: "19900101123456789", nidaImage: "https://img.example/nida.jpg", plateNumber: "MC 1" });
};

describe("POST /admin/riders/review", () => {
  it("approves: status, review log, audit, and an SMS to the rider", async () => {
    seedRider();
    const r = await call("/admin/riders/review", { uid: "r1", action: "approve" });
    expect(r.status).toBe(200);
    expect(store.get("riders/r1")).toMatchObject({ verificationStatus: "approved", reviewedBy: "adminUid" });
    const log = [...store.entries()].find(([k]) => k.startsWith("rider_review_logs/r1/events/"))![1];
    expect(log).toMatchObject({ action: "approve", actor: { type: "admin", uid: "adminUid" } });
    expect(audits()[0]).toMatchObject({ action: "rider_approve", target: "riders/r1", details: { before: { status: "submitted" }, after: { status: "approved" } } });
    const sms = [...store.entries()].find(([k]) => k.startsWith("sms_messages/"))![1];
    expect(sms).toMatchObject({ key: "rider_approved", role: "rider", toTail: "321" });
    expect(r.json.told).toMatchObject({ sms: false }); // no API key in tests: attempted and logged, not delivered
  });

  it("rejects with the admin's note in the SMS text and never texts if the message is switched off", async () => {
    seedRider();
    store.set("admin_config/sms", { routes: { "rider_rejected.rider": false } });
    await call("/admin/riders/review", { uid: "r1", action: "reject", note: "Picha ya NIDA haisomeki" });
    expect(store.get("riders/r1")).toMatchObject({ verificationStatus: "rejected", reviewNotes: "Picha ya NIDA haisomeki" });
    expect([...store.keys()].some((k) => k.startsWith("sms_messages/"))).toBe(false);
  });

  it("refuses bad requests with a reason, and leaves the rider unchanged", async () => {
    seedRider({ verificationStatus: "draft" });
    expect((await call("/admin/riders/review", { uid: "r1", action: "approve" })).status).toBe(409);
    expect((await call("/admin/riders/review", { uid: "r1", action: "reject" })).status).toBe(400);
    expect((await call("/admin/riders/review", { uid: "ghost", action: "approve" })).status).toBe(404);
    expect((await call("/admin/riders/review", { action: "approve" })).status).toBe(400);
    expect(store.get("riders/r1")!.verificationStatus).toBe("draft");
    expect(audits()).toHaveLength(0);
  });

  it("won't act on an admin's own rider profile", async () => {
    store.set("riders/adminUid", { verificationStatus: "submitted" });
    store.set("rider_documents/adminUid", { nidaNumber: "1" });
    expect((await call("/admin/riders/review", { uid: "adminUid", action: "approve" })).status).toBe(403);
  });
});

describe("POST /admin/riders/documents", () => {
  it("shows documents with the NIDA masked, newest history first, and audits only a reveal", async () => {
    seedRider();
    store.set("rider_review_logs/r1/events/a", { action: "submitted", actor: { type: "rider", uid: "r1" }, note: "", timestamp: "2026-12-01T10:00:00Z" });
    store.set("rider_review_logs/r1/events/b", { action: "needs_resubmission", actor: { type: "admin", uid: "adminUid" }, note: "Blurry", timestamp: "2026-12-01T12:00:00Z" });
    const r = await call("/admin/riders/documents", { uid: "r1" });
    const docs = r.json.documents as Doc;
    expect(docs.nidaNumber).toBe("•••• 6789");
    expect((r.json.history as Doc[]).map((h) => h.action)).toEqual(["needs_resubmission", "submitted"]);
    expect(audits()).toHaveLength(0);
    const shown = await call("/admin/riders/documents", { uid: "r1", reveal: true });
    expect((shown.json.documents as Doc).nidaNumber).toBe("19900101123456789");
    expect(audits()[0]).toMatchObject({ action: "reveal_nida", target: "rider_documents/r1" });
    expect(JSON.stringify(audits())).not.toContain("19900101123456789");
  });

  it("a viewer can see the documents but not reveal the NIDA number; support can", async () => {
    seedRider();
    currentRole = "viewer";
    expect((await call("/admin/riders/documents", { uid: "r1" })).status).toBe(200);
    expect((await call("/admin/riders/documents", { uid: "r1", reveal: true })).status).toBe(403);
    expect(audits()).toHaveLength(0);
    currentRole = "support";
    expect((await call("/admin/riders/documents", { uid: "r1", reveal: true })).status).toBe(200);
    currentRole = "owner";
  });

  it("404s for an unknown rider and returns null documents for one who hasn't uploaded", async () => {
    expect((await call("/admin/riders/documents", { uid: "ghost" })).status).toBe(404);
    store.set("riders/r2", { fullName: "No Docs" });
    expect((await call("/admin/riders/documents", { uid: "r2" })).json.documents).toBeNull();
  });
});
