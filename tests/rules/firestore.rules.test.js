/**
 * Firestore security-rules tests (security/critical-fixes). Run against the
 * local emulator only — never a real project:
 *
 *   npm --prefix tests/rules run test:emulator
 *
 * The project id is a `demo-` id, which the emulator treats as offline-only.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  setLogLevel,
  updateDoc,
  where,
} from "firebase/firestore";

let env;

beforeAll(async () => {
  setLogLevel("silent"); // expected denials otherwise log a PERMISSION_DENIED line each
  env = await initializeTestEnvironment({
    projectId: "demo-sosika-rules",
    // RULES_FILE lets you point the suite at another rules file, e.g. the
    // pre-fix version, to confirm the tests catch the original holes.
    firestore: { rules: readFileSync(process.env.RULES_FILE || resolve(__dirname, "../../firestore.rules"), "utf8") },
  });
});

afterAll(async () => env?.cleanup());

const seed = (data) =>
  env.withSecurityRulesDisabled(async (ctx) => {
    for (const [path, value] of Object.entries(data)) await setDoc(doc(ctx.firestore(), path), value);
  });

beforeEach(async () => {
  await env.clearFirestore();
  await seed({
    "vendors/v1": { name: "Mama Pilau", is_open: true },
    "vendors/vendorUid": { name: "Self-onboarded", is_open: true },
  });
});

const anon = () => env.unauthenticatedContext().firestore();
const as = (uid, claims = {}) => env.authenticatedContext(uid, claims).firestore();
const admin = () => as("adminUid", { admin: true });

/** Exactly what src/hooks/useCart.ts writes for a cash bodaboda order. */
function cartOrder(id, overrides = {}) {
  return {
    userId: "guest",
    phone: "255712345678",
    cart: [{ id: "m1", name: "Pilau", price: "8000", quantity: 1, vendor_id: "v1" }],
    subtotal: 8000,
    deliveryFee: 2500,
    serviceFee: 1000,
    totalAmount: 11500,
    orderId: id,
    displayLocation: "Njiro, Arusha",
    locationCoords: "-3.38,36.68",
    rawCoordinates: '{"lat":-3.38,"lng":36.68}',
    timestamp: serverTimestamp(),
    status: "pending",
    riderId: null,
    assignedAt: null,
    pickedUpAt: null,
    deliveredAt: null,
    paymentStatus: "unpaid",
    paymentMethod: "cash_on_delivery",
    walletDiscount: 0,
    cashPayable: 11500,
    deliveryOption: "bodaboda",
    vendor_name: "Mama Pilau",
    vendor_ids: ["v1"],
    customerKeyHash: "a".repeat(64),
    pushToken: "fcm-token-abc",
    ...overrides,
  };
}

/** Exactly what src/pages/biryani/BiryaniPage.tsx writes. */
function biryaniOrder(id) {
  const { customerKeyHash, pushToken, walletDiscount, ...base } = cartOrder(id);
  return {
    ...base,
    customerKeyHash,
    walletDiscount,
    paymentMethod: "lipa_namba",
    isFridayPreOrder: true,
    scheduledForDate: "2026-11-27",
    customInstructions: "Extra kachumbari",
  };
}

const createOrder = (db, id, data) => setDoc(doc(db, "orders", id), data);

describe("orders: create (C2 interim allowlist and bounds)", () => {
  it("accepts the real checkout shapes", async () => {
    await assertSucceeds(createOrder(anon(), "o1", cartOrder("o1")));
    await assertSucceeds(createOrder(anon(), "o2", biryaniOrder("o2")));
  });

  it("accepts an order from an old client without the new optional fields", async () => {
    const { customerKeyHash, pushToken, ...legacy } = cartOrder("o3");
    await assertSucceeds(createOrder(anon(), "o3", legacy));
  });

  const bad = {
    "an unknown field": { isAdmin: true },
    "a non-pending status": { status: "delivered" },
    "a paid status": { paymentStatus: "paid_via_wallet" },
    "a pre-assigned rider": { riderId: "riderX" },
    "a total that doesn't add up": { totalAmount: 100, cashPayable: 100 },
    "cash payable below the total": { cashPayable: 0 },
    "a negative delivery fee": { deliveryFee: -2500, totalAmount: 6500, cashPayable: 6500 },
    "a huge subtotal": { subtotal: 5000000, totalAmount: 5003500, cashPayable: 5003500 },
    "a zero subtotal": { subtotal: 0, totalAmount: 3500, cashPayable: 3500 },
    "wallet payment (disabled)": { paymentMethod: "sosika_cash" },
    "a wallet discount": { walletDiscount: 500 },
    "the free delivery option (disabled)": { deliveryOption: "free" },
    "a non-Tanzanian phone": { phone: "14155550100" },
    "a phone in the wrong shape": { phone: "+255712345678" },
    "an empty cart": { cart: [] },
    "an unknown vendor": { vendor_ids: ["noSuchVendor"] },
    "a client-chosen timestamp": { timestamp: new Date("2020-01-01") },
    "a mismatched orderId": { orderId: "other" },
    "a malformed key hash": { customerKeyHash: "not-hex" },
    "an oversized location": { displayLocation: "x".repeat(501) },
  };
  for (const [what, overrides] of Object.entries(bad)) {
    it(`rejects ${what}`, async () => {
      await assertFails(createOrder(anon(), "oBad", cartOrder("oBad", overrides)));
    });
  }

  it("rejects a missing required field", async () => {
    const { vendor_ids, ...noVendors } = cartOrder("o4");
    await assertFails(createOrder(anon(), "o4", noVendors));
  });
});

describe("orders: reads", () => {
  beforeEach(() => seed({ "orders/o1": { status: "pending", vendor_ids: ["vendorUid"], phone: "255712345678" } }));

  it("anyone can get an order by id (tracking link)", async () => {
    await assertSucceeds(getDoc(doc(anon(), "orders/o1")));
  });
  it("nobody but admins and owning vendors can list orders", async () => {
    await assertFails(getDocs(collection(anon(), "orders")));
    await assertFails(getDocs(collection(as("someone"), "orders")));
    await assertSucceeds(getDocs(collection(admin(), "orders")));
    await assertSucceeds(getDocs(query(collection(as("vendorUid"), "orders"), where("vendor_ids", "array-contains", "vendorUid"))));
  });
});

describe("orders: vendor transitions (C5 partial)", () => {
  const order = (status) => ({ status, vendor_ids: ["vendorUid"], totalAmount: 11500, riderId: null });
  const move = (db, id, data) => updateDoc(doc(db, "orders", id), data);

  beforeEach(() =>
    seed({
      "orders/pending": order("pending"),
      "orders/preparing": order("preparing"),
      "orders/ready": order("ready_for_pickup"),
      "orders/outForDelivery": order("out_for_delivery"),
    })
  );

  it("allows accept, decline and ready", async () => {
    const v = as("vendorUid");
    await assertSucceeds(move(v, "pending", { status: "preparing", acceptedAt: serverTimestamp() }));
    await assertSucceeds(move(v, "preparing", { status: "ready_for_pickup", readyAt: serverTimestamp() }));
    await seed({ "orders/pending": order("pending") });
    await assertSucceeds(move(v, "pending", { status: "declined", declinedAt: serverTimestamp() }));
  });

  it("blocks vendor writes to rider statuses", async () => {
    const v = as("vendorUid");
    for (const id of ["pending", "preparing", "ready"]) {
      await assertFails(move(v, id, { status: "delivered" }));
      await assertFails(move(v, id, { status: "out_for_delivery" }));
    }
  });

  it("blocks skipping steps, going backwards, and touching a rider-owned order", async () => {
    const v = as("vendorUid");
    await assertFails(move(v, "pending", { status: "ready_for_pickup" }));
    await assertFails(move(v, "ready", { status: "pending" }));
    await assertFails(move(v, "outForDelivery", { status: "declined" }));
  });

  it("blocks vendors from writing rider timestamps or money fields", async () => {
    const v = as("vendorUid");
    await assertFails(move(v, "preparing", { status: "ready_for_pickup", deliveredAt: serverTimestamp() }));
    await assertFails(move(v, "pending", { status: "preparing", pickedUpAt: serverTimestamp() }));
    await assertFails(move(v, "pending", { status: "preparing", totalAmount: 1 }));
  });

  it("still accepts a stale dashboard's ready write (pickedUpAt) during rollout", async () => {
    await assertSucceeds(move(as("vendorUid"), "preparing", { status: "ready_for_pickup", pickedUpAt: serverTimestamp() }));
  });

  it("blocks anyone not on the order; admins may still override", async () => {
    await assertFails(move(as("otherVendor"), "pending", { status: "preparing" }));
    await assertFails(move(anon(), "pending", { status: "preparing" }));
    await assertSucceeds(move(admin(), "pending", { status: "delivered" }));
  });
});

describe("server-only order collections", () => {
  beforeEach(() =>
    seed({
      "order_secrets/o1": { deliveryCode: "1234" },
      "order_notifications/o1": { smsSent: 2 },
      "sms_rate/admin_2026112110": { count: 3 },
      "vendor_links/Xk3fP9qL2a": { orderId: "o1", vendorId: "vendorUid" },
      "order_events/o1_1_preparing": { from: "pending", to: "preparing" },
    })
  );

  it("nobody but the server reads or writes delivery codes (C4)", async () => {
    for (const db of [anon(), as("riderUid"), as("vendorUid"), admin()]) {
      await assertFails(getDoc(doc(db, "order_secrets/o1")));
      await assertFails(setDoc(doc(db, "order_secrets/o2"), { deliveryCode: "0000" }));
    }
  });

  it("SMS markers and rate counters are server-written", async () => {
    await assertFails(setDoc(doc(anon(), "order_notifications/o9"), { placedNoticeAt: new Date() }));
    await assertFails(setDoc(doc(anon(), "sms_rate/admin_2026112110"), { count: 0 }));
    await assertFails(getDoc(doc(anon(), "order_notifications/o1")));
    await assertSucceeds(getDoc(doc(admin(), "order_notifications/o1")));
  });

  it("vendor link tokens: admins read, nobody else does, nobody writes", async () => {
    for (const db of [anon(), as("vendorUid")]) {
      await assertFails(getDoc(doc(db, "vendor_links/Xk3fP9qL2a")));
    }
    await assertSucceeds(getDoc(doc(admin(), "vendor_links/Xk3fP9qL2a")));
    for (const db of [anon(), as("vendorUid"), admin()]) {
      await assertFails(setDoc(doc(db, "vendor_links/AAAAAAAAAA"), { orderId: "o1", vendorId: "vendorUid" }));
    }
  });

  it("admin telemetry is admin-read and server-written", async () => {
    const paths = [
      "sms_messages/msg_1",
      "metrics_daily/2026-11-30",
      "customer_stats/abc",
      "system_health/worker",
      "health_daily/2026-11-30",
      "admin_audit/a1",
      "admin_config/sms",
      "admin_config_history/h1",
      "user_presence/u1",
    ];
    await seed(Object.fromEntries(paths.map((p) => [p, { x: 1 }])));
    for (const p of paths) {
      await assertSucceeds(getDoc(doc(admin(), p)));
      for (const db of [anon(), as("vendorUid"), as("riderUid")]) await assertFails(getDoc(doc(db, p)));
      for (const db of [anon(), as("vendorUid"), admin()]) await assertFails(setDoc(doc(db, p), { x: 2 }));
    }
  }, 30_000);

  it("the order event log is admin-read, server-written", async () => {
    await assertFails(getDoc(doc(anon(), "order_events/o1_1_preparing")));
    await assertFails(getDoc(doc(as("vendorUid"), "order_events/o1_1_preparing")));
    await assertSucceeds(getDoc(doc(admin(), "order_events/o1_1_preparing")));
    await assertFails(setDoc(doc(admin(), "order_events/o1_2_ready"), { to: "ready_for_pickup" }));
  });
});

describe("customer PII collections (C3)", () => {
  beforeEach(() =>
    seed({
      "wallets/+255712345678": { balance: 5000 },
      "wallet_transactions/t1": { phone: "+255712345678", amount: 1000 },
      "freeDeliveryPass/255712345678": { usesLeft: 2 },
      "food_photo_submissions/o1_m1": { phone: "255712345678", orderId: "o1", menuItemId: "m1", status: "pending" },
    })
  );

  it("keeps get-by-id where the app needs it", async () => {
    await assertSucceeds(getDoc(doc(anon(), "wallets/+255712345678")));
    await assertSucceeds(getDoc(doc(anon(), "freeDeliveryPass/255712345678")));
    await assertSucceeds(getDoc(doc(anon(), "food_photo_submissions/o1_m1")));
  });

  it("no longer lets anyone list them", async () => {
    for (const c of ["wallets", "wallet_transactions", "freeDeliveryPass", "food_photo_submissions"]) {
      await assertFails(getDocs(collection(anon(), c)));
      await assertFails(getDocs(collection(as("someone"), c)));
    }
    await assertFails(getDocs(query(collection(anon(), "wallet_transactions"), where("phone", "==", "+255712345678"))));
  });

  it("wallet transactions aren't client-readable at all", async () => {
    await assertFails(getDoc(doc(anon(), "wallet_transactions/t1")));
  });

  it("admins can still list everything", async () => {
    for (const c of ["wallets", "wallet_transactions", "freeDeliveryPass", "food_photo_submissions"]) {
      await assertSucceeds(getDocs(collection(admin(), c)));
    }
  });
});

describe("food photo submissions: create", () => {
  const submission = (overrides = {}) => ({
    submissionKey: "o2_m1",
    orderId: "o2",
    phone: "255712345678",
    vendorId: "v1",
    vendorName: "Mama Pilau",
    menuItemId: "m1",
    menuItemName: "Pilau",
    imageUrl: "https://res.cloudinary.com/demo/image/upload/x.jpg",
    status: "pending",
    createdAt: serverTimestamp(),
    ...overrides,
  });

  it("accepts the modal's submission at its deterministic id", async () => {
    await assertSucceeds(setDoc(doc(anon(), "food_photo_submissions/o2_m1"), submission()));
  });

  it("rejects a random id, a self-set reward, a non-pending status, a foreign image host", async () => {
    await assertFails(setDoc(doc(anon(), "food_photo_submissions/random123"), submission()));
    await assertFails(setDoc(doc(anon(), "food_photo_submissions/o2_m1"), submission({ rewardAmount: 99999 })));
    await assertFails(setDoc(doc(anon(), "food_photo_submissions/o2_m1"), submission({ status: "approved" })));
    await assertFails(setDoc(doc(anon(), "food_photo_submissions/o2_m1"), submission({ imageUrl: "https://evil.example/x.jpg" })));
  });

  it("rejects a second submission for the same item", async () => {
    await assertSucceeds(setDoc(doc(anon(), "food_photo_submissions/o2_m1"), submission()));
    await assertFails(setDoc(doc(anon(), "food_photo_submissions/o2_m1"), submission()));
  });
});

describe("fcm_tokens (C6)", () => {
  const tokenDoc = (token, overrides = {}) => ({
    token,
    userId: "guest",
    updatedAt: serverTimestamp(),
    platform: "web",
    userAgent: "test",
    ...overrides,
  });
  const phoneUser = (phone) => env.authenticatedContext("custUid", { phone_number: phone }).firestore();

  it("lets a guest device register its own token without a phone", async () => {
    await assertSucceeds(setDoc(doc(anon(), "fcm_tokens/tokA"), tokenDoc("tokA")));
  });

  it("rejects claiming a phone number (the old hijack)", async () => {
    await assertFails(setDoc(doc(anon(), "fcm_tokens/tokB"), tokenDoc("tokB", { phone: "255712345678" })));
    await assertFails(setDoc(doc(anon(), "fcm_tokens/tokB"), tokenDoc("tokB", { verifiedPhone: "+255712345678" })));
    await assertFails(
      setDoc(doc(phoneUser("+255799999999"), "fcm_tokens/tokB"), tokenDoc("tokB", { verifiedPhone: "+255712345678" }))
    );
  });

  it("accepts a verifiedPhone that matches the phone-auth session", async () => {
    await assertSucceeds(
      setDoc(doc(phoneUser("+255712345678"), "fcm_tokens/tokC"), tokenDoc("tokC", { verifiedPhone: "+255712345678" }))
    );
  });

  it("rejects a doc id that isn't the token, and unknown fields", async () => {
    await assertFails(setDoc(doc(anon(), "fcm_tokens/someoneElse"), tokenDoc("tokD")));
    await assertFails(setDoc(doc(anon(), "fcm_tokens/tokE"), tokenDoc("tokE", { admin: true })));
  });

  it("lets a legacy doc (with the old phone field) be refreshed and lose its verified phone", async () => {
    await seed({ "fcm_tokens/tokF": { token: "tokF", phone: "255712345678", verifiedPhone: "+255712345678", userId: "guest" } });
    await assertSucceeds(
      setDoc(doc(anon(), "fcm_tokens/tokF"), tokenDoc("tokF", { verifiedPhone: deleteField() }), { merge: true })
    );
  });

  it("never lets clients read tokens", async () => {
    await seed({ "fcm_tokens/tokG": { token: "tokG" } });
    await assertFails(getDoc(doc(anon(), "fcm_tokens/tokG")));
    await assertSucceeds(getDoc(doc(admin(), "fcm_tokens/tokG")));
  });
});

describe("vendors: admin-only approval and featuring (admin/c1-foundations)", () => {
  const vendorDoc = (overrides = {}) => ({
    name: "New Spot",
    is_open: false,
    is_featured: false,
    featured_rank: 0,
    auth_info: { email: "v@example.com", phone_number: "0712345678", is_approved: false },
    subscription: { tier: "free", status: "active" },
    ...overrides,
  });

  it("lets a vendor self-onboard unapproved and unfeatured", async () => {
    await assertSucceeds(setDoc(doc(as("newVendor"), "vendors/newVendor"), vendorDoc()));
  });

  it("rejects self-onboarding with root approval or featuring set", async () => {
    await assertFails(setDoc(doc(as("newVendor"), "vendors/newVendor"), vendorDoc({ is_approved: true })));
    await assertFails(setDoc(doc(as("newVendor"), "vendors/newVendor"), vendorDoc({ is_featured: true })));
    await assertFails(setDoc(doc(as("newVendor"), "vendors/newVendor"), vendorDoc({ featured_rank: 1 })));
  });

  it("still rejects self-approval through auth_info and self-upgrade", async () => {
    await assertFails(updateDoc(doc(as("vendorUid"), "vendors/vendorUid"), { "auth_info.is_approved": true }));
    await assertFails(updateDoc(doc(as("vendorUid"), "vendors/vendorUid"), { "subscription.tier": "premium" }));
  });

  it("rejects a vendor setting root is_approved / is_featured / featured_rank on itself", async () => {
    await assertFails(updateDoc(doc(as("vendorUid"), "vendors/vendorUid"), { is_approved: true }));
    await assertFails(updateDoc(doc(as("vendorUid"), "vendors/vendorUid"), { is_featured: true }));
    await assertFails(updateDoc(doc(as("vendorUid"), "vendors/vendorUid"), { featured_rank: 1 }));
  });

  it("still lets a vendor run their storefront (the fields dashboard.tsx writes)", async () => {
    await assertSucceeds(
      updateDoc(doc(as("vendorUid"), "vendors/vendorUid"), { is_open: false, "listing_data.is_open": false })
    );
    await assertSucceeds(
      updateDoc(doc(as("vendorUid"), "vendors/vendorUid"), { name: "Renamed", address: "Njiro", opening_hours: "8-5", "listing_data.name": "Renamed" })
    );
  });

  it("rejects another vendor and anonymous writes; admin may approve and feature", async () => {
    await assertFails(updateDoc(doc(as("someoneElse"), "vendors/vendorUid"), { is_open: false }));
    await assertFails(updateDoc(doc(anon(), "vendors/vendorUid"), { is_open: false }));
    await assertSucceeds(updateDoc(doc(admin(), "vendors/vendorUid"), { is_approved: true, "auth_info.is_approved": true, is_featured: true, featured_rank: 2 }));
  });
});

describe("riders: signup, submission and review (admin/c4-rider-review)", () => {
  // Exactly what the rider app writes at signup (RiderJoin.tsx profileFor), minus server timestamps.
  const profile = (uid, over = {}) => ({
    uid,
    phoneNumber: "+255787654321",
    pinEmail: "r255787654321@riders.sosika.app",
    fullName: "Juma Ali",
    role: "rider",
    verificationStatus: "draft",
    onboardingStep: "personal_info",
    profileCompletionPercent: 25,
    isSuspended: false,
    availabilityState: "offline",
    ...over,
  });

  it("lets a rider create their own draft profile, including pinEmail and vehicleType", async () => {
    await assertSucceeds(setDoc(doc(as("r1"), "riders/r1"), profile("r1")));
    await assertSucceeds(setDoc(doc(as("r2"), "riders/r2"), profile("r2", { vehicleType: "bodaboda" })));
  });

  it("rejects approving themselves at signup, someone else's profile, and server-only fields", async () => {
    await assertFails(setDoc(doc(as("r1"), "riders/r1"), profile("r1", { verificationStatus: "approved" })));
    await assertFails(setDoc(doc(as("r1"), "riders/r1"), profile("r1", { isSuspended: true })));
    await assertFails(setDoc(doc(as("r1"), "riders/r9"), profile("r9")));
    await assertFails(setDoc(doc(anon(), "riders/r1"), profile("r1")));
    await assertFails(setDoc(doc(as("r1"), "riders/r1"), { ...profile("r1"), ledger: { owedSosika: 0 } }));
    await assertFails(setDoc(doc(as("r1"), "riders/r1"), { ...profile("r1"), role: "admin" }));
  });

  it("a draft can be edited, including the vehicle, but status and approval fields can't be", async () => {
    await seed({ "riders/r1": profile("r1") });
    await assertSucceeds(updateDoc(doc(as("r1"), "riders/r1"), { vehicleType: "bajaji", fullName: "Juma A. Ali", onboardingStep: "vehicle", profileCompletionPercent: 50 }));
    await assertFails(updateDoc(doc(as("r1"), "riders/r1"), { verificationStatus: "approved" }));
    await assertFails(updateDoc(doc(as("r1"), "riders/r1"), { isSuspended: false, reviewNotes: "fine" }));
    await assertFails(updateDoc(doc(as("r1"), "riders/r1"), { phoneNumber: "+255700000000" }));
    await assertFails(updateDoc(doc(as("r2"), "riders/r1"), { fullName: "Hijack" }));
  });

  it("submitting needs a finished profile, and only from draft, needs_resubmission or rejected", async () => {
    await seed({ "riders/r1": profile("r1"), "riders/r2": profile("r2", { verificationStatus: "approved" }) });
    const submit = { verificationStatus: "submitted", onboardingStep: "review", profileCompletionPercent: 100 };
    await assertSucceeds(updateDoc(doc(as("r1"), "riders/r1"), submit));
    await assertFails(updateDoc(doc(as("r2"), "riders/r2"), submit)); // already approved
    await seed({ "riders/r3": profile("r3") });
    await assertFails(updateDoc(doc(as("r3"), "riders/r3"), { ...submit, profileCompletionPercent: 60 }));
  });

  it("going online needs approval and no suspension", async () => {
    await seed({
      "riders/ok": profile("ok", { verificationStatus: "approved" }),
      "riders/pending": profile("pending", { verificationStatus: "submitted" }),
      "riders/susp": profile("susp", { verificationStatus: "approved", isSuspended: true }),
    });
    await assertSucceeds(updateDoc(doc(as("ok"), "riders/ok"), { availabilityState: "online" }));
    await assertFails(updateDoc(doc(as("pending"), "riders/pending"), { availabilityState: "online" }));
    await assertFails(updateDoc(doc(as("susp"), "riders/susp"), { availabilityState: "online" }));
  });

  it("only the rider and admins read a profile; nobody deletes", async () => {
    await seed({ "riders/r1": profile("r1") });
    await assertSucceeds(getDoc(doc(as("r1"), "riders/r1")));
    await assertSucceeds(getDoc(doc(admin(), "riders/r1")));
    await assertFails(getDoc(doc(as("r2"), "riders/r1")));
    await assertFails(getDoc(doc(as("vendorUid"), "riders/r1")));
    await assertFails(getDoc(doc(anon(), "riders/r1")));
    await assertFails(deleteDoc(doc(as("r1"), "riders/r1")));
    await assertFails(deleteDoc(doc(admin(), "riders/r1")));
  });

  it("documents: the rider writes their own, others can't read them, admins can", async () => {
    const docs = { uid: "r1", nidaNumber: "19900101123456789", plateNumber: "MC 1", vehicleType: "bodaboda", nidaImage: "https://img/x.jpg" };
    await assertSucceeds(setDoc(doc(as("r1"), "rider_documents/r1"), docs));
    await assertFails(setDoc(doc(as("r2"), "rider_documents/r1"), docs));
    await assertFails(setDoc(doc(as("r1"), "rider_documents/r1x"), { ...docs, uid: "r1" })); // not their own id
    await assertFails(setDoc(doc(as("r1"), "rider_documents/r1"), { ...docs, approved: true }));
    await assertSucceeds(getDoc(doc(as("r1"), "rider_documents/r1")));
    await assertSucceeds(getDoc(doc(admin(), "rider_documents/r1")));
    for (const db of [as("r2"), as("vendorUid"), anon()]) await assertFails(getDoc(doc(db, "rider_documents/r1")));
    await assertFails(deleteDoc(doc(as("r1"), "rider_documents/r1")));
  });

  it("review log: a rider can log their own submission but never an approval", async () => {
    const ev = (action, uid = "r1", type = "rider") => ({ action, actor: { type, uid }, note: "", timestamp: new Date() });
    await assertSucceeds(setDoc(doc(as("r1"), "rider_review_logs/r1/events/e1"), ev("submitted")));
    await assertFails(setDoc(doc(as("r1"), "rider_review_logs/r1/events/e2"), ev("approve")));
    await assertFails(setDoc(doc(as("r1"), "rider_review_logs/r1/events/e3"), ev("submitted", "r1", "admin")));
    await assertFails(setDoc(doc(as("r2"), "rider_review_logs/r1/events/e4"), ev("submitted")));
    await assertSucceeds(getDoc(doc(as("r1"), "rider_review_logs/r1/events/e1")));
    await assertFails(getDoc(doc(as("r2"), "rider_review_logs/r1/events/e1")));
  });
});

describe("users: profiles are self-written, admin changes go through the Worker (admin/c4-rider-review)", () => {
  it("a customer reads and writes only their own profile", async () => {
    await assertSucceeds(setDoc(doc(as("c1"), "users/c1"), { uid: "c1", displayName: "Asha" }));
    await assertSucceeds(updateDoc(doc(as("c1"), "users/c1"), { displayName: "Asha J" }));
    await assertFails(setDoc(doc(as("c1"), "users/c1"), { uid: "someone-else" }));
    await assertFails(setDoc(doc(as("c2"), "users/c1"), { uid: "c1", displayName: "Hijack" }));
    await assertFails(getDoc(doc(as("c2"), "users/c1")));
    await assertFails(getDoc(doc(anon(), "users/c1")));
  });

  it("admins can read profiles but not edit them from the browser (the console uses the Worker so every change is audited)", async () => {
    await seed({ "users/c1": { uid: "c1", displayName: "Asha" } });
    await assertSucceeds(getDoc(doc(admin(), "users/c1")));
    await assertFails(updateDoc(doc(admin(), "users/c1"), { displayName: "Edited" }));
  });
});

describe("log in as: an impersonated session can't take over push or location (admin/c5-impersonation)", () => {
  const imp = (uid, claims = {}) => as(uid, { imp: "adminUid", ...claims });
  const token = (t, over = {}) => ({ token: t, userId: "guest", updatedAt: serverTimestamp(), platform: "web", userAgent: "test", ...over });

  it("can't register the admin's device for the user's push notifications", async () => {
    await assertFails(setDoc(doc(imp("c1", { phone_number: "+255712345678" }), "fcm_tokens/tokI"), token("tokI", { verifiedPhone: "+255712345678" })));
    await assertFails(setDoc(doc(imp("c1"), "fcm_tokens/tokI"), token("tokI")));
    // the same writes from the real user, and from a signed-out guest, still work
    await assertSucceeds(setDoc(doc(as("c1", { phone_number: "+255712345678" }), "fcm_tokens/tokR"), token("tokR", { verifiedPhone: "+255712345678" })));
    await assertSucceeds(setDoc(doc(anon(), "fcm_tokens/tokG"), token("tokG")));
  });

  it("can't update an existing token either", async () => {
    await seed({ "fcm_tokens/tokU": { token: "tokU", userId: "guest", platform: "web" } });
    await assertFails(setDoc(doc(imp("c1"), "fcm_tokens/tokU"), token("tokU"), { merge: true }));
  });

  it("a rider session can't report location or presence", async () => {
    await seed({ "riders/r1": { uid: "r1", verificationStatus: "approved", isSuspended: false }, "rider_presence/r1": { uid: "r1", isOnline: false } });
    await assertFails(setDoc(doc(imp("r1"), "rider_presence/r2"), { uid: "r2" }));
    await assertFails(updateDoc(doc(imp("r1"), "rider_presence/r1"), { isOnline: false, lastSeenAt: new Date() }));
    await assertSucceeds(updateDoc(doc(as("r1"), "rider_presence/r1"), { isOnline: false, lastSeenAt: new Date() }));
  });

  it("is otherwise a normal session for that user (it can read and write their own data)", async () => {
    await assertSucceeds(setDoc(doc(imp("vendorUid"), "vendors/vendorUid"), { name: "Renamed by support", is_open: true }, { merge: true }));
    await assertFails(updateDoc(doc(imp("vendorUid"), "vendors/vendorUid"), { is_approved: true })); // still no self-approval
    await assertFails(getDoc(doc(imp("vendorUid"), "admin_audit/x"))); // and never admin
  });
});

describe("admin roles and two-step verification (admin/c7-levers)", () => {
  const owner = () => as("o1", { admin: true, adminRole: "owner" });
  const support = () => as("s1", { admin: true, adminRole: "support" });
  const viewer = () => as("w1", { admin: true, adminRole: "viewer" });
  const legacy = () => as("l1", { admin: true }); // an admin from before roles existed
  const bogus = () => as("b1", { admin: true, adminRole: "god" });
  const mfaOn = (second) => as("m1", { admin: true, mfa: true, ...(second ? { firebase: { sign_in_provider: "password", sign_in_second_factor: "totp" } } : {}) });

  beforeEach(async () => {
    await seed({ "system_settings/global": { delivery: { pricePerKm: 1200 } }, "users/c1": { uid: "c1" }, "menuItems/mi1": { name: "Pilau", vendor_id: "v1", price: 5000 } });
  });

  it("every role can read what an admin reads", async () => {
    for (const who of [owner(), support(), viewer(), legacy()]) {
      await assertSucceeds(getDoc(doc(who, "users/c1")));
      await assertSucceeds(getDoc(doc(who, "admin_audit/x")));
    }
  });

  it("only an owner can write from the browser", async () => {
    await assertSucceeds(updateDoc(doc(owner(), "system_settings/global"), { "delivery.pricePerKm": 1300 }));
    await assertSucceeds(updateDoc(doc(legacy(), "system_settings/global"), { "delivery.pricePerKm": 1400 })); // no role = owner
    for (const who of [support(), viewer(), bogus()]) {
      await assertFails(updateDoc(doc(who, "system_settings/global"), { "delivery.pricePerKm": 1 }));
      await assertFails(updateDoc(doc(who, "menuItems/mi1"), { price: 1 }));
      await assertFails(setDoc(doc(who, "vendors/new1"), { name: "x" }));
      await assertFails(updateDoc(doc(who, "riders/r1"), { verificationStatus: "approved" }));
    }
  });

  it("an unknown role can still read but is never an owner", async () => {
    await assertSucceeds(getDoc(doc(bogus(), "users/c1")));
  });

  it("once two-step verification is on, a session without the second factor is not an admin at all", async () => {
    await assertFails(getDoc(doc(mfaOn(false), "users/c1")));
    await assertFails(updateDoc(doc(mfaOn(false), "system_settings/global"), { "delivery.pricePerKm": 1 }));
    await assertSucceeds(getDoc(doc(mfaOn(true), "users/c1")));
    await assertSucceeds(updateDoc(doc(mfaOn(true), "system_settings/global"), { "delivery.pricePerKm": 1500 }));
  });

  it("an admin who hasn't switched it on is unaffected either way", async () => {
    await assertSucceeds(getDoc(doc(as("p1", { admin: true }), "users/c1")));
    await assertSucceeds(getDoc(doc(as("p2", { admin: true, firebase: { sign_in_second_factor: "totp" } }), "users/c1")));
  });

  it("ordinary users are unaffected: a customer still owns their profile, and can't use the claims", async () => {
    await assertSucceeds(getDoc(doc(as("c1"), "users/c1")));
    await assertFails(getDoc(doc(as("c2", { adminRole: "owner" }), "users/c1")));
    await assertFails(updateDoc(doc(as("c2", { adminRole: "owner" }), "system_settings/global"), { "delivery.pricePerKm": 1 }));
  });
});

describe("item delivery: every collection is closed to every browser (phase 5)", () => {
  const COLLECTIONS = ["deliveries", "delivery_quotes", "delivery_events", "delivery_secrets", "delivery_links", "delivery_interest", "delivery_rate", "delivery_trusted", "delivery_location_links", "rider_interest"];
  const clients = [
    ["a guest", anon],
    ["a signed-in customer", () => as("customerUid", { phone_number: "+255712345678" })],
    ["a rider", () => as("riderUid")],
    ["an owner admin", admin],
  ];

  for (const name of COLLECTIONS) {
    it.each(clients)(`%s can't read, list, create, change or delete ${name}`, async (_who, client) => {
      await seed({ [`${name}/x`]: { phone: "255712345678", sender: { phone: "255712345678" } } });
      const db = client();
      await assertFails(getDoc(doc(db, name, "x")));
      await assertFails(getDocs(collection(db, name)));
      await assertFails(setDoc(doc(db, name, "new"), { status: "requested" }));
      await assertFails(updateDoc(doc(db, name, "x"), { fee: 0 }));
      await assertFails(deleteDoc(doc(db, name, "x")));
    });
  }
});

describe("delivery settings are not public (phase 6)", () => {
  beforeEach(() => seed({ "system_settings/global": { a: 1 }, "system_settings/delivery": { mode: "OFF" }, "system_settings/delivery_towns": { towns: {} } }));

  it.each(["delivery", "delivery_towns"])("only admins read system_settings/%s; owners write it", async (id) => {
    for (const db of [anon(), as("customerUid")]) await assertFails(getDoc(doc(db, "system_settings", id)));
    await assertSucceeds(getDoc(doc(admin(), "system_settings", id)));
    await assertSucceeds(updateDoc(doc(admin(), "system_settings", id), { mode: "OFF" }));
    await assertFails(updateDoc(doc(as("customerUid"), "system_settings", id), { mode: "LIVE" }));
  });

  it("leaves the global settings public, and the collection can't be listed by strangers", async () => {
    await assertSucceeds(getDoc(doc(anon(), "system_settings", "global")));
    await assertFails(getDocs(collection(anon(), "system_settings")));
    await assertSucceeds(getDocs(collection(admin(), "system_settings")));
  });
});
