import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_RIDE, loadDraft, parseShillings, rideProblems, saveDraft, validPhone } from "../../src/lib/delivery/forms.ts";
import { EMPTY_SEND, requestBody, withPlace, type Place } from "../../src/lib/delivery/sendDraft.ts";

const memory = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
};
const place = (source: Place["source"]): Place => ({ lat: -3.37, lng: 36.69, source, name: "Somewhere" });

test("phone numbers and amounts", () => {
  for (const ok of ["0712 000 111", "+255 612 000 111", "255712000111"]) assert.ok(validPhone(ok), ok);
  for (const bad of ["", "12345", "0812000111"]) assert.ok(!validPhone(bad), bad);
  assert.equal(parseShillings("20,000"), 20000);
  for (const bad of ["", "abc", "-5", "1.5"]) assert.equal(parseShillings(bad), null, bad);
});

test("an empty rider form has a problem for every question", () => {
  assert.equal(Object.keys(rideProblems(EMPTY_RIDE)).length, Object.keys(EMPTY_RIDE).length);
});

test("a saved form comes back, and clearing it removes it", () => {
  const store = memory();
  saveDraft(store, "k", { ...EMPTY_SEND, value: "500" });
  assert.equal(loadDraft(store, "k", EMPTY_SEND).value, "500");
  saveDraft(store, "k", null);
  assert.equal(loadDraft(store, "k", EMPTY_SEND).value, "");
});

test("moving a point makes it a new request and drops an old receiver link", () => {
  const sent = { ...EMPTY_SEND, key: "abc", linkToken: "t", linkKey: "s" };
  assert.equal(withPlace(sent, "pickup", place("pin")).key, "");
  assert.equal(withPlace(sent, "pickup", place("pin")).linkToken, "t");
  assert.equal(withPlace(sent, "dropoff", place("pin")).linkToken, "");
  assert.equal(withPlace(sent, "dropoff", place("receiver_link")).linkToken, "t");
});

test("the receiver's number is sent only when deliveries are live, and place names never", () => {
  const draft = { ...EMPTY_SEND, key: "k", senderPhone: "0712000111", receiverPhone: "0712000222", pickup: place("search"), dropoff: place("pin") };
  const body = (live: boolean) => requestBody(draft, { quoteId: "q", live, lang: "sw", value: 100, turnstileToken: "x" });
  assert.ok(!("receiver" in body(false)));
  assert.ok(!JSON.stringify(body(false)).includes("0712000222"));
  assert.ok(JSON.stringify(body(true)).includes("0712000222"));
  assert.ok(!JSON.stringify(body(true)).includes("Somewhere"));
});
