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
