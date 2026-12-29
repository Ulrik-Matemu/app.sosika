#!/usr/bin/env node
/**
 * Seeds the sosika-dev Firebase project with realistic test data:
 *   - system_settings/global (delivery pricing, matching DEFAULT_PLATFORM_CONFIG)
 *   - 10 vendors named after vendors/*.json, approved and open, spread
 *     around central Arusha, each with its menu from that file
 *   - one extra "Sosika Test Kitchen" vendor with a 6-item menu, for flow tests
 *
 * SAFETY
 *   - Refuses to run against any project other than sosika-dev, whatever
 *     credentials you pass.
 *   - Dry run by default: prints what it would write. Pass --apply to write.
 *   - Uses fixed doc ids (seed_<slug>, seed_<slug>_<n>), so re-running
 *     overwrites the same docs instead of duplicating them.
 *
 * Usage:
 *   cd scripts && npm install   (once)
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/sosika-dev-service-account.json \
 *     node seed-dev.mjs            # dry run
 *   ... node seed-dev.mjs --apply  # write
 *
 * Against the local emulator instead (no credentials needed):
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node seed-dev.mjs --apply
 *
 * The admin user is not created here. Create it in the sosika-dev console
 * (Authentication -> Add user), then run set-admin-claim.mjs with the
 * sosika-dev service account.
 */

import admin from "firebase-admin";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED_PROJECT = "sosika-dev";
const apply = process.argv.includes("--apply");

const here = dirname(fileURLToPath(import.meta.url));
const vendorsDir = join(here, "..", "vendors");

// --- project guard ---------------------------------------------------------
let projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
if (!projectId && process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  projectId = JSON.parse(readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, "utf8")).project_id;
}
if (!projectId && process.env.FIRESTORE_EMULATOR_HOST) projectId = ALLOWED_PROJECT;
if (projectId !== ALLOWED_PROJECT) {
  console.error(`Refusing to seed project "${projectId ?? "(unknown)"}". This script only writes to ${ALLOWED_PROJECT}.`);
  process.exit(1);
}

// --- data ------------------------------------------------------------------
// Central Arusha (Clock Tower) and small offsets so distance-based delivery
// fees vary between vendors.
const ARUSHA = { lat: -3.3731, lng: 36.6942 };
const offset = (i) => ({
  lat: +(ARUSHA.lat + 0.006 * Math.cos(i * 0.9) * (1 + (i % 3))).toFixed(6),
  lng: +(ARUSHA.lng + 0.006 * Math.sin(i * 0.9) * (1 + (i % 3))).toFixed(6),
});

const titleCase = (slug) => slug.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");

function vendorDoc(slug, name, i, phone) {
  const now = new Date();
  return {
    name,
    owner_name: `${name} Owner`,
    slug,
    college_id: 1,
    geolocation: offset(i),
    service_area: ["Arusha"],
    is_open: true,
    is_approved: true,
    cover_image_url: "",
    short_description: `${name} (seed data)`,
    full_description: "",
    averageRating: 5,
    ratingCount: 0,
    is_featured: false,
    featured_rank: 0,
    auth_info: {
      owner_name: `${name} Owner`,
      email: "",
      // 2557000000xx are unallocated test numbers; never a real customer.
      phone_number: phone,
      is_approved: true,
      created_at: now,
    },
    subscription: {
      tier: "free",
      status: "active",
      expires_at: null,
      features_enabled: { analytics: false, recommendations: false, sms_notifications: false },
    },
    listing_data: { name, owner_name: `${name} Owner`, is_open: true, opening_hours: "06:00-22:00", ratingCount: 0 },
    created_at: now,
    seed: true,
  };
}

function menuDoc(vendorId, item) {
  return {
    vendor_id: vendorId,
    name: item.name,
    description: item.description || "",
    category: item.category || "lunch",
    price: Number.parseFloat(String(item.price).replace(/[^\d.]/g, "")) || 0,
    is_available: item.is_available !== false,
    image_url: item.image_url && item.image_url !== "/" ? item.image_url : "",
    created_at: new Date(),
    seed: true,
  };
}

const writes = []; // [path, data]

writes.push([
  "system_settings/global",
  {
    delivery: { pricePerKm: 1200, minBaseFee: 2000, nighttimeSurcharge: 2000, asapSurcharge: 2000, roundingUnit: 100 },
    serviceFee: 1000,
    freeDeliveryEnabled: true,
    featuredCarouselVisible: true,
    promotionsCarouselVisible: true,
  },
]);

// Item delivery: seeded OFF. Arusha is open with a placeholder petrol price for
// this month; in production the owner enters the real one from the EWURA notice.
const month = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 7);
writes.push(["system_settings/delivery", { mode: "OFF" }]);
writes.push([
  "system_settings/delivery_towns",
  { towns: { arusha: { name: "Arusha", region: "Arusha", centre: ARUSHA, radiusKm: 10, status: "open", fuel: { [month]: 3700 } } } },
]);

const files = readdirSync(vendorsDir).filter((f) => f.endsWith(".json")).sort();
files.forEach((file, i) => {
  const slug = basename(file, ".json");
  const vendorId = `seed_${slug.replace(/-/g, "_")}`;
  writes.push([`vendors/${vendorId}`, vendorDoc(slug, titleCase(slug), i, `2557000000${String(i).padStart(2, "0")}`)]);
  const items = JSON.parse(readFileSync(join(vendorsDir, file), "utf8"));
  items
    .filter((it) => it && it.name && it.price)
    .forEach((it, n) => writes.push([`menuItems/${vendorId}_${n}`, menuDoc(vendorId, it)]));
});

const TEST_ID = "seed_test_kitchen";
writes.push([`vendors/${TEST_ID}`, vendorDoc("test-kitchen", "Sosika Test Kitchen", files.length, "255700000099")]);
[
  ["Chips Mayai", 4000],
  ["Wali Maharage", 3500],
  ["Pilau Nyama", 6000],
  ["Chapati (2)", 1000],
  ["Soda 500ml", 1000],
  ["Juisi ya Embe", 2500],
].forEach(([name, price], n) =>
  writes.push([`menuItems/${TEST_ID}_${n}`, menuDoc(TEST_ID, { name, price, category: "lunch" })])
);

// --- run -------------------------------------------------------------------
const counts = writes.reduce((m, [p]) => ((m[p.split("/")[0]] = (m[p.split("/")[0]] || 0) + 1), m), {});
console.log(`${apply ? "WRITING" : "DRY RUN"} to ${projectId}${process.env.FIRESTORE_EMULATOR_HOST ? " (emulator)" : ""}:`, counts);

if (!apply) {
  for (const [p] of writes.slice(0, 8)) console.log("  would set", p);
  console.log(`  ... ${writes.length} docs in total. Re-run with --apply to write.`);
  process.exit(0);
}

admin.initializeApp({ projectId });
const db = admin.firestore();
for (let i = 0; i < writes.length; i += 400) {
  const batch = db.batch();
  for (const [p, data] of writes.slice(i, i + 400)) batch.set(db.doc(p), data);
  await batch.commit();
}
console.log(`Done: ${writes.length} docs written.`);
