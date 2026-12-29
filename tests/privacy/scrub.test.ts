/** npm run test:privacy (Node 22.18+; no dependencies). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { cleanPath, cleanUrl, randomRef, scrub } from "../../src/lib/analyticsPrivacy.ts";

test("phone numbers in any usual form are removed", () => {
  for (const p of ["0712000111", "0712 000 111", "0612-000-111", "255712000111", "+255 712 000 111", "(0712) 000111"]) {
    const out = scrub(`call ${p} now`);
    assert.ok(!/\d{3}[\s-]?\d{3}/.test(out), `${p} -> ${out}`);
  }
});

test("e-mails and coordinate pairs are removed", () => {
  assert.equal(scrub("a.b@example.co.tz at -3.3869123, 36.6829456"), "[redacted] at [redacted]");
});

test("ids, prices and counts survive", () => {
  for (const s of ["01a2c179-fa5a-7c01-9146-d975e643a460", "TZS 12,500", "vendor_0712000111abc", "5199", "Chips Mayai x2"]) {
    assert.equal(scrub(s), s);
  }
  assert.deepEqual(scrub({ total_amount: 255712, itemCount: 2, ok: true, none: null }), { total_amount: 255712, itemCount: 2, ok: true, none: null });
});

test("URLs keep the path and campaign tags only", () => {
  assert.equal(
    cleanUrl("https://app.sosika.co.tz/vendor/abc/menu?utm_source=website&phone=0712000111&q=x#frag"),
    "https://app.sosika.co.tz/vendor/abc/menu?utm_source=website"
  );
  assert.equal(cleanUrl("https://www.google.com/maps?q=-3.3869,36.6829"), "https://www.google.com/maps");
  assert.equal(cleanUrl("https://wa.me/255712000111?text=hello"), "https://wa.me/[redacted]");
  assert.equal(cleanUrl("tel:+255712000111"), "tel:[redacted]");
});

test("order ids and link tokens leave the path", () => {
  assert.equal(cleanPath("/track/OrderCanary123"), "/track/:id");
  assert.equal(cleanPath("/t/abcDEF"), "/t/:id");
  assert.equal(cleanPath("/vendor/abc/menu"), "/vendor/abc/menu");
});

test("personal property names are dropped at any depth, including in keys", () => {
  const out = scrub({
    address: "Canary Street", lat: -3.38, lng: 36.68, phone: "0712000111", email: "x@y.tz",
    $set_once: { $initial_current_url: "https://a.tz/?phone=0712000111" },
    $elements: [{ tag_name: "a", $el_text: "Canary", attr__title: "Canary", attr__href: "tel:+255712000111" }],
    $heatmap_data: { "https://a.tz/?q=1": [1], "https://a.tz/?q=2": [2] },
    $current_url: "https://a.tz/track/abc?x=1",
  });
  assert.deepEqual(out, {
    $set_once: { $initial_current_url: "https://a.tz/" },
    $elements: [{ tag_name: "a", attr__href: "tel:[redacted]" }],
    $heatmap_data: { "https://a.tz/": [1, 2] },
    $current_url: "https://a.tz/track/:id",
  });
});

test("order ids are removed from properties, paths, links and messages", () => {
  const id = "aB3dE6gH9jK2mN5pQ8sT"; // the shape of a Firestore id
  const out = scrub({
    orderId: id, order_id: id, orderIds: [id], trackingToken: id,
    $current_url: `https://app.sosika.co.tz/track/${id}`,
    $pathname: `/track/${id}`,
    $elements_chain: `a:attr__href="/track/${id}"`,
    message: `No permission for orders/${id}.`,
    $external_click_url: `https://wa.me/255760000000?text=ID%3A%20${id}`,
  });
  assert.ok(!JSON.stringify(out).includes(id), JSON.stringify(out));
});

test("source file names in stack traces survive", () => {
  const frame = "https://app.sosika.co.tz/src/pages/orders/TrackOrderPage.tsx";
  assert.equal(cleanUrl(frame), frame);
});

test("randomRef differs each time", () => {
  assert.equal(new Set(Array.from({ length: 500 }, randomRef)).size, 500);
});

test("Dates are left alone", () => {
  const d = new Date(0);
  assert.equal(scrub({ timestamp: d }).timestamp, d);
});

// The filter can't recognise a street name in free text, so call sites must not pass one.
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(p) ? [p] : [];
  });

test("no capture or logEvent call names personal data", () => {
  const forbidden = /\b(phone\w*|formattedPhone|guestPhone|email|address|displayLocation|lat|lng|latitude|longitude|coords|locationCoords|rawCoordinates|href|orderIds?|order_ids?|docRef|generatedOrderId)\b/i;
  const bad: string[] = [];
  for (const file of sources("src")) {
    const code = readFileSync(file, "utf8");
    for (const m of code.matchAll(/\b(posthog\??\.(capture|identify|register\w*|group|setPersonProperties)|logEvent|setUserProperties|setUserId)\s*\(([\s\S]*?)\);/g)) {
      if (/const logEvent|analytics\.ts/.test(m[0])) continue;
      if (file.endsWith("referral.tsx") && m[1] === "setUserId") continue; // React state, not analytics
      const args = m[3].replace(/landing_url: cleanUrl\(url\.href\)/, "");
      if (forbidden.test(args)) bad.push(`${file}: ${m[0].replace(/\s+/g, " ").slice(0, 120)}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("Firebase events only go through the filtered logEvent", () => {
  const direct = sources("src").filter((f) => !f.endsWith("src/firebase.ts") && /from ["']firebase\/analytics["']/.test(readFileSync(f, "utf8")));
  assert.deepEqual(direct, []);
});

// Google can record the address of a clicked link, so links built from data are buttons.
test("no customer link puts data in its address", () => {
  const bad = sources("src")
    .filter((f) => !/[\\/](admin|vendor-portal)[\\/]/.test(f))
    .filter((f) => !f.endsWith("referral.tsx")) // imported by nothing
    .flatMap((f) => [...readFileSync(f, "utf8").matchAll(/href=\{(get\w*Url\(|`(tel|mailto):\$\{(order|phone)|`https:\/\/wa\.me\/[^`]*\?text=\$\{)/g)].map((m) => `${f}: ${m[0]}`));
  assert.deepEqual(bad, []);
});

test("a receiver link's token is never kept", () => {
  const token = "c0ffee00c0ffee00c0ffee00c0ffee00";
  const out = JSON.stringify(
    scrub({
      $current_url: `https://app.sosika.co.tz/l/${token}`,
      $referrer: `https://app.sosika.co.tz/l/${token}?x=1`,
      $pathname: `/l/${token}`,
      message: `failed on /l/${token}`,
      record: `delivery_location_links/${token}`,
    })
  );
  assert.ok(!out.includes(token), out);
  assert.match(out, /\/l\/:id/);
});
