import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import en from "../../src/i18n/en.ts";
import sw from "../../src/i18n/sw.ts";
import { errorText, fill, initialLang, LANG_KEY, saveLang } from "../../src/lib/delivery/lang.ts";

const flat = (o: object, prefix = ""): [string, string][] =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === "string" ? [[prefix + k, v] as [string, string]] : flat(v, `${prefix}${k}.`)));

test("both languages have the same keys, none empty, with the same {marks}", () => {
  const e = new Map(flat(en));
  const s = new Map(flat(sw));
  assert.deepEqual([...s.keys()].sort(), [...e.keys()].sort());
  const marks = (v: string) => (v.match(/\{\w+\}/g) ?? []).sort().join();
  for (const [key, value] of e) {
    assert.ok(value.trim() && s.get(key)!.trim(), key);
    assert.equal(marks(s.get(key)!), marks(value), key);
  }
});

test("every error the server can send has words in both languages", () => {
  const source = readFileSync(new URL("../../workers/src/lib/deliveryErrors.ts", import.meta.url), "utf8");
  const codes = [...source.matchAll(/^\s+"?([a-z][a-z-]*)"?: \[\d{3},/gm)].map((m) => m[1]);
  assert.ok(codes.length >= 25, `found only ${codes.length}`);
  for (const code of [...codes, "resource-exhausted", "internal", "offline", "network"]) {
    for (const words of [en, sw]) assert.notEqual(errorText(words.errors, code), words.errors.unknown, code);
  }
});

test("an unknown code falls back to the general message", () => {
  for (const code of ["brand-new", "", "toString", "__proto__"]) assert.equal(errorText(sw.errors, code), sw.errors.unknown);
});

const store = (values: Record<string, string> = {}) => ({ getItem: (k: string) => values[k] ?? null, setItem: (k: string, v: string) => void (values[k] = v) });

test("first visit follows the phone, Swahili when it is neither", () => {
  for (const [phone, lang] of [["en-US", "en"], ["en", "en"], ["sw-TZ", "sw"], ["fr-FR", "sw"], [undefined, "sw"]] as const) {
    assert.equal(initialLang(store(), phone), lang, String(phone));
  }
});

test("the choice is remembered, and blocked storage doesn't break", () => {
  const values: Record<string, string> = {};
  saveLang(store(values), "en");
  assert.equal(values[LANG_KEY], "en");
  assert.equal(initialLang(store(values), "sw-TZ"), "en");
  const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.equal(initialLang(blocked, "en-GB"), "en");
  saveLang(blocked, "sw");
});

test("fills marks", () => assert.equal(fill("{a} and {b} {c}", { a: 1, b: "x" }), "1 and x {c}"));
