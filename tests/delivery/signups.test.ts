import test from "node:test";
import assert from "node:assert/strict";
import { callUrl, cappedAt, chatUrl, filterRiders, filterSenders, townKey, type RiderRow, type SenderRow } from "../../src/pages/admin/lib/signups.ts";

const rider = (name: string, town: string, hasMotorcycle: boolean, hasLicence: boolean): RiderRow => ({ name, town, hasMotorcycle, hasLicence, phone: "255700000000" });
const riders = [rider("a", "Kahama", true, true), rider("b", " kahama", true, false), rider("c", "Moshi", false, true), rider("d", "Moshi", true, true)];
const names = (rows: { name: string }[]) => rows.map((r) => r.name).join("");

test("riders filter by town however it was typed, and by having both", () => {
  assert.equal(names(filterRiders(riders, { town: null, ready: false })), "abcd");
  assert.equal(names(filterRiders(riders, { town: townKey("KAHAMA"), ready: false })), "ab");
  assert.equal(names(filterRiders(riders, { town: null, ready: true })), "ad");
  assert.equal(names(filterRiders(riders, { town: "moshi", ready: true })), "d");
});

test("senders filter by town, including outside every town, and by kind", () => {
  const sender = (name: string, town: string | null, kind: SenderRow["kind"]): SenderRow => ({ name, town, kind, phone: "255700000000" });
  const rows = [sender("a", null, "interest"), sender("b", "Arusha", "request"), sender("c", "Arusha", "interest")];
  assert.equal(names(filterSenders(rows, { town: null, kind: "" })), "abc");
  assert.equal(names(filterSenders(rows, { town: "", kind: "" })), "a");
  assert.equal(names(filterSenders(rows, { town: "arusha", kind: "interest" })), "c");
});

test("knows when the Worker sent only some rows", () => {
  assert.equal(cappedAt({ total: 2, rows: [1, 2] }), null);
  assert.equal(cappedAt({ total: 900, rows: [1, 2] }), 2);
  assert.equal(cappedAt({ total: 900 }), null);
});

test("call and WhatsApp links carry the country code however the number is written", () => {
  for (const phone of ["255700000101", "+255 700 000 101", "0700000101"]) {
    assert.equal(chatUrl(phone), "https://wa.me/255700000101");
    assert.equal(callUrl(phone), "tel:+255700000101");
  }
});
