/**
 * Walks every item-delivery screen in headless Chrome at phone size, in both
 * languages, against a local Worker and the Firestore emulator. Saves
 * screenshots to docs/service-change/screens/ and checks behaviour on the way.
 *
 *   firebase emulators:exec --only firestore,auth --project demo-sosika-rules "npm run test:screens"
 *
 * Nothing real is used or reached: a fake Firebase project, fake people and
 * places, a stand-in for Google Maps and Turnstile's widget, and every request
 * to an outside host is blocked (fonts excepted). The local Worker does ask
 * Cloudflare to verify Turnstile's public test token.
 *
 * MAIN_DIR=<checkout of main> also checks that home is unchanged when the
 * config can't be read. Needs Google Chrome and Node 22+.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { signups } from "./signups.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const OUT = join(ROOT, "docs/service-change/screens");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const [APP_PORT, MAIN_PORT, API_PORT] = [5197, 5198, 8795];
const APP = `http://localhost:${APP_PORT}`;
const API = `http://localhost:${API_PORT}`;
const PROJECT = "demo-sosika-rules";
const EMULATOR = process.env.FIRESTORE_EMULATOR_HOST;
const AUTH_EMULATOR = process.env.FIREBASE_AUTH_EMULATOR_HOST;
if (!EMULATOR || !AUTH_EMULATOR) throw new Error("Run inside `firebase emulators:exec --only firestore,auth`.");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, what, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${ok || detail === undefined ? "" : "  " + JSON.stringify(detail).slice(0, 400)}`);
  if (!ok) failures++;
};

// ------------------------------------------------------------------ database
const DB = `http://${EMULATOR}/v1/projects/${PROJECT}/databases/(default)/documents`;
const OWNER = { Authorization: "Bearer owner", "Content-Type": "application/json" };
const enc = (v) =>
  v === null
    ? { nullValue: null }
    : v instanceof Date
      ? { timestampValue: v.toISOString() }
    : typeof v === "string"
      ? { stringValue: v }
      : typeof v === "boolean"
        ? { booleanValue: v }
        : typeof v === "number"
          ? Number.isInteger(v)
            ? { integerValue: String(v) }
            : { doubleValue: v }
          : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
const put = async (path, data) => {
  const r = await fetch(`${DB}/${path}`, { method: "PATCH", headers: OWNER, body: JSON.stringify({ fields: enc(data).mapValue.fields }) });
  if (!r.ok) throw new Error(`seed ${path}: ${r.status}`);
};
const list = async (collection) => ((await (await fetch(`${DB}/${collection}?pageSize=300`, { headers: OWNER })).json()).documents ?? []).map((d) => d);
const wipe = () => fetch(`http://${EMULATOR}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });

const ARUSHA = { lat: -3.3731, lng: 36.6942 };
const month = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 7);
const town = (name, centre, radiusKm, status) => ({ name, region: name, centre, radiusKm, status, fuel: { [month]: 3700 } });
const settings = (patch = {}) => put("system_settings/delivery", { mode: "INTEREST_ONLY", riderInterestOpen: true, ...patch });

// ------------------------------------------------------------------- servers
const children = [];
const start = (cmd, args, options) => {
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], detached: true, ...options });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  child.log = () => log;
  children.push(child);
  return child;
};
const up = async (url, child) => {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not yet */
    }
    await sleep(500);
  }
  throw new Error(`${url} did not start\n${child.log().slice(-2000)}`);
};

const viteEnv = {
  ...process.env,
  VITE_FIREBASE_API_KEY: "AIzaFakeKeyForScreenWalk0000000000000",
  VITE_FIREBASE_AUTH_DOMAIN: `${PROJECT}.firebaseapp.com`,
  VITE_FIREBASE_PROJECT_ID: PROJECT,
  VITE_FIREBASE_STORAGE_BUCKET: `${PROJECT}.appspot.com`,
  VITE_FIREBASE_MESSAGING_SENDER_ID: "100000000000",
  VITE_FIREBASE_APP_ID: "1:100000000000:web:0000000000000000000000",
  VITE_FIREBASE_MEASUREMENT_ID: "G-SCREENWALK",
  VITE_PUBLIC_POSTHOG_PROJECT_TOKEN: "",
  VITE_GOOGLE_MAPS_API_KEY: "fake-maps-key",
  VITE_WORKER_API_URL: API,
  VITE_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  VITE_USE_EMULATORS: "1",
};
const vite = (dir, port) => start("node", [join(ROOT, "node_modules/vite/bin/vite.js"), "--mode", "emulators", "--port", String(port), "--strictPort"], { cwd: dir, env: viteEnv });

// ------------------------------------------------------ Google Maps stand-in
const PLACES = [
  ["Clock Tower", "Arusha", -3.3731, 36.6942],
  ["Njiro Complex", "Arusha", -3.4005, 36.6942],
  ["Usa River Market", "Arusha", -3.3731, 36.868],
  ["Moshi Bus Stand", "Moshi", -3.35, 37.34],
  ["Moshi Market", "Moshi", -3.34, 37.343],
];
const FAKE_MAPS = `(() => {
  const P = ${JSON.stringify(PLACES)};
  const ll = (lat, lng) => ({ lat: () => lat, lng: () => lng });
  class Map {
    constructor(el) {
      this.center = { lat: 0, lng: 0 }; this.zoom = 6; this.on = {};
      el.style.background = "repeating-linear-gradient(0deg,#3f3f46 0 2px,transparent 2px 56px),repeating-linear-gradient(90deg,#3f3f46 0 2px,transparent 2px 56px),#27272a";
    }
    setCenter(c) { this.center = c; }
    panTo(c) { this.center = c; }
    setZoom(z) { this.zoom = z; (this.on.zoom_changed || []).forEach((f) => f()); }
    getCenter() { return ll(this.center.lat, this.center.lng); }
    getZoom() { return this.zoom; }
    setOptions() {} setTilt() {} setHeading() {} setStreetView() {} fitBounds() {}
    addListener(name, f) { (this.on[name] ||= []).push(f); return { remove() {} }; }
  }
  const event = { addListener: (o, n, f) => o.addListener(n, f), removeListener() {}, clearListeners() {}, clearInstanceListeners() {}, trigger() {} };
  class AutocompleteService {
    getPlacePredictions({ input }, done) {
      const found = P.filter((p) => p[0].toLowerCase().includes(input.toLowerCase()));
      setTimeout(() => done(found.map((p) => ({ place_id: p[0], description: p[0] + ", " + p[1], structured_formatting: { main_text: p[0], secondary_text: p[1] } })), found.length ? "OK" : "ZERO_RESULTS"), 50);
    }
  }
  class PlacesService {
    getDetails({ placeId }, done) { const p = P.find((x) => x[0] === placeId); setTimeout(() => done({ geometry: { location: ll(p[2], p[3]) } }, "OK"), 30); }
  }
  class AutocompleteSessionToken {}
  // Used by the food screens, which only have to render.
  class Thing {
    addListener() { return { remove() {} }; }
    setMap() {} setOptions() {} setPosition() {} setFields() {} setBounds() {} setComponentRestrictions() {} setTypes() {} getPlace() { return {}; } unbindAll() {}
  }
  class Geocoder { geocode(_q, done) { done?.([], "ZERO_RESULTS"); return Promise.resolve({ results: [] }); } }
  // Added to what the app's loader has already put there, not in place of it.
  const maps = ((window.google ||= {}).maps ||= {});
  const name = new URL(document.currentScript.src).searchParams.get("callback");
  const loaded = name && name.split(".").reduce((o, k) => o?.[k], window);
  Object.assign(maps, { Map, event, places: { AutocompleteService, PlacesService, AutocompleteSessionToken, Autocomplete: Thing }, Geocoder, Marker: Thing, marker: { AdvancedMarkerElement: Thing }, version: "fake", importLibrary: async (lib) => maps[lib] ?? maps });
  setTimeout(() => loaded?.(), 0);
})();`;

// -------------------------------------------------------------------- Chrome
let ws;
let nextId = 0;
const pending = new Map();
const send = (method, params = {}, sessionId) =>
  new Promise((ok, no) => {
    const id = ++nextId;
    pending.set(id, { ok, no });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
const pages = new Map();

async function newPage({ lang = "sw", theme = "dark" } = {}) {
  const { browserContextId } = await send("Target.createBrowserContext");
  const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const s = (method, params) => send(method, params, sessionId);
  const page = { s, requests: [], errors: [], hooks: [], browserContextId };
  pages.set(sessionId, page);
  await s("Page.enable");
  await s("Runtime.enable");
  await s("Network.enable");
  await s("Emulation.setFocusEmulationEnabled", { enabled: true }); // so animations run in every tab
  await s("Fetch.enable", { patterns: [{ urlPattern: "*" }, { urlPattern: "*/delivery/request", requestStage: "Response" }] });
  await s("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await s("Page.addScriptToEvaluateOnNewDocument", {
    source: `try {
      if (!sessionStorage.getItem("walk-ready")) {
        localStorage.setItem("sosika_lang", ${JSON.stringify(lang)});
        localStorage.setItem("sosika_theme", ${JSON.stringify(theme)});
        localStorage.setItem("sosika_free_delivery_restored_notified", "true");
        sessionStorage.setItem("walk-ready", "1");
      }
    } catch {}
    // Headless Chrome answers no location request in a second tab, so this stands in.
    Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition: (ok, no) => setTimeout(() => window.__noLocation
      ? no({ code: 1, PERMISSION_DENIED: 1 })
      : ok({ coords: { latitude: -3.4005, longitude: 36.6942 } }), 60) } });
    window.turnstile = { render: (el, o) => ((window.__turnstile = o), "w"), execute: () => setTimeout(() => window.__turnstile.callback("XXXX.DUMMY.TOKEN.XXXX"), 30), reset() {}, remove() {} };`,
  });

  page.run = async (expression) => {
    const r = await s("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  page.text = () => page.run("document.body.innerText");
  page.until = async (expression, what, ms = 12_000) => {
    for (let i = 0; i < ms / 100; i++) {
      if (await page.run(expression).catch(() => false)) return true;
      await sleep(100);
    }
    throw new Error(`waited for ${what}: ${(await page.text()).slice(0, 600)}`);
  };
  page.see = (text) => page.until(`document.body.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`, `"${text}"`);
  // A hidden tab pauses polling, and headless Chrome doesn't always un-hide one.
  page.front = async () => {
    await s("Page.bringToFront");
    await s("Runtime.evaluate", { expression: `Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true })` });
  };
  page.go = async (path, origin = APP) => {
    await page.front();
    await s("Page.navigate", { url: origin + path });
    await sleep(350);
    await page.until(`document.readyState === "complete" && document.getElementById("root")?.children.length > 0 && !document.querySelector("[aria-busy]") && document.body.innerText.trim().length > 0`, `page ${path}`, 30_000);
  };
  const find = (text, selector) =>
    `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => (e.innerText || e.getAttribute("aria-label") || "").toLowerCase().includes(${JSON.stringify(text.toLowerCase())}))`;
  page.click = async (text, selector = "button, a") => {
    await page.until(`(() => { const e = ${find(text, selector)}; return !!e && !e.disabled; })()`, `button "${text}"`);
    await page.run(`${find(text, selector)}.click()`);
    await sleep(150);
  };
  page.type = async (label, value) => {
    const q = `[...document.querySelectorAll("input, textarea")].find((i) => (i.labels?.[0]?.innerText ?? "").trim().toLowerCase() === ${JSON.stringify(label.toLowerCase())})`;
    await page.until(`!!(${q})`, `field "${label}"`);
    await page.run(`(() => { const i = ${q}; i.focus(); i.select(); })()`);
    if (value) await s("Input.insertText", { text: value });
    else await page.run(`(() => { const i = ${q}; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i), "value").set.call(i, ""); i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await sleep(60);
  };
  page.shot = async (name) => {
    // Otherwise the wordmark is sometimes drawn in a stand-in font.
    const fonts = await page.run(`Promise.all(['900 23px "Titillium Web"', '800 30px "Plus Jakarta Sans"', '700 30px "JetBrains Mono"'].map((f) => document.fonts.load(f))).then((all) => document.fonts.ready.then(() => all.every((a) => a.length > 0)))`);
    if (!fonts) throw new Error(`fonts did not load for ${name}`);
    await sleep(500);
    const height = Math.max(844, Math.min(2600, await page.run(`Math.ceil(Math.max(document.documentElement.scrollHeight, document.querySelector("main")?.scrollHeight ?? 0))`)));
    await s("Emulation.setDeviceMetricsOverride", { width: 390, height, deviceScaleFactor: 2, mobile: true });
    await sleep(250);
    const { data } = await s("Page.captureScreenshot", { format: "png" });
    await s("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
  };
  page.posts = (path) => page.requests.filter((r) => r.method === "POST" && r.url === API + path).length;
  page.mapsLoads = () => page.requests.filter((r) => r.url.startsWith("https://maps.googleapis.com/")).length;
  return page;
}

async function paused(page, p) {
  const { requestId, request, responseStatusCode, responseErrorReason } = p;
  const url = new URL(request.url);
  const answer = (code, body, type = "application/json") =>
    page.s("Fetch.fulfillRequest", {
      requestId,
      responseCode: code,
      responseHeaders: [
        { name: "Content-Type", value: type },
        { name: "Access-Control-Allow-Origin", value: APP },
        { name: "Access-Control-Allow-Headers", value: "*" },
      ],
      body: Buffer.from(body).toString("base64"),
    });
  const atResponse = responseStatusCode !== undefined || responseErrorReason !== undefined;
  if (!atResponse) page.requests.push({ url: request.url, method: request.method });
  for (const hook of page.hooks) {
    if (await hook({ url, request, atResponse, answer, fail: () => page.s("Fetch.failRequest", { requestId, errorReason: "ConnectionFailed" }) })) return;
  }
  if (atResponse) return page.s("Fetch.continueResponse", { requestId });
  if (url.hostname === "maps.googleapis.com" && url.pathname === "/maps/api/js") return answer(200, FAKE_MAPS, "application/javascript");
  if (["localhost", "127.0.0.1", "fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname) || url.protocol === "data:") return page.s("Fetch.continueRequest", { requestId });
  return page.s("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
}

/** Answers POSTs to one Worker path with an error, until turned off. */
const failWith = (page, path, code, status) => {
  const hook = async ({ url, request, atResponse, answer }) => {
    if (atResponse || url.origin !== API || url.pathname !== path || request.method !== "POST") return false;
    await answer(status, JSON.stringify({ error: code }));
    return true;
  };
  page.hooks.push(hook);
  return () => page.hooks.splice(page.hooks.indexOf(hook), 1);
};

/** Small targets and unlabelled fields on the current screen (the shared bottom bar aside). */
const audit = (page) =>
  page.run(`(() => {
    const bad = [];
    for (const e of document.querySelectorAll("main button, main a, main input, main textarea")) {
      if (e.closest("nav")) continue;
      const r = e.getBoundingClientRect();
      if (r.width && r.height && r.height < 43.5 && !e.classList.contains("sr-only")) bad.push("small: " + (e.innerText || e.getAttribute("aria-label") || e.type).trim().slice(0, 30) + " " + Math.round(r.height));
      if (e.tagName !== "BUTTON" && e.tagName !== "A" && !e.labels?.length && !e.getAttribute("aria-label")) bad.push("no label: " + e.placeholder);
    }
    return bad;
  })()`);

/** Sideways overflow with the text size doubled. */
const largeText = async (page) => {
  await page.run(`document.documentElement.style.fontSize = "200%"`);
  await sleep(250);
  const wide = await page.run(`(() => { const out = [...document.querySelectorAll("main *")].filter((e) => !e.closest("nav") && !e.classList.contains("sr-only") && e.getBoundingClientRect().right > 391).map((e) => e.tagName + " " + (e.innerText || e.placeholder || "").slice(0, 25)); return { page: document.documentElement.scrollWidth, out: out.slice(0, 4) }; })()`);
  await page.run(`document.documentElement.style.fontSize = ""`);
  return wide.page <= 391 && wide.out.length === 0 ? null : wide;
};

const problems = { small: new Set(), overflow: [] };
/** Screenshot plus the accessibility checks. */
async function screen(page, name, { big = true } = {}) {
  await page.shot(name);
  for (const issue of await audit(page)) problems.small.add(`${name}: ${issue}`);
  if (big) {
    const wide = await largeText(page);
    if (wide) problems.overflow.push({ name, ...wide });
  }
}

/** While deliveries are not running, each send screen says so, once. */
const oneNotice = async (page, name) => {
  const n = await page.run(`document.querySelectorAll('[data-notice="not-live"]').length`);
  check(n === 1, `${name}: says once that no rider is coming`, n);
};
/** The success screen has the keyboard focus on its heading, described by its sentence. */
const success = async (page, name, title, sentence) => {
  await page.until(`document.activeElement?.tagName === "H1"`, `${name} heading focus`);
  const got = await page.run(`[document.activeElement.innerText, document.getElementById(document.activeElement.getAttribute("aria-describedby"))?.innerText, document.querySelectorAll("form").length]`);
  check(got[0] === title && got[1] === sentence && got[2] === 0, `${name}: a success screen replaces the form and takes focus`, got);
};

// ---------------------------------------------------------------------- walk
async function walk(lang, words) {
  const w = words;
  const shot = (name) => `${name}-${lang}-dark`;
  const phone = lang === "sw" ? "0712 000 111" : "0712 000 222";
  await settings();
  const page = await newPage({ lang });

  // Home
  await page.go("/");
  await page.see(w.home.sendTitle);
  await screen(page, shot("home"), { big: false });

  // Rider form
  await page.go("/ride");
  await screen(page, shot("ride"));
  await page.click(w.ride.send, "button");
  await page.see(w.errors["phone-invalid"]);
  await screen(page, shot("error-ride-fields"), { big: false });
  await page.type(w.ride.name, "Juma Mfano");
  await page.type(w.ride.phone, phone);
  await page.type(w.ride.town, "Kahama");
  await page.run(`[...document.querySelectorAll('[role="group"]')].forEach((g) => g.querySelector("button").click())`);
  await page.s("Page.reload");
  await sleep(1500);
  await page.see(w.ride.send);
  check((await page.run(`document.querySelector('input[autocomplete="tel"]').value`)) === phone, `${lang} ride: reload keeps the form`);
  await page.run(`(() => { const b = document.querySelector('button[type="submit"]'); b.click(); b.click(); })()`);
  await page.see(w.ride.doneTitle);
  await success(page, `${lang} ride`, w.ride.doneTitle, w.ride.doneBody.replace("{town}", "Kahama"));
  check(page.posts("/rider-interest") === 1, `${lang} ride: a double press sends once`, page.posts("/rider-interest"));
  check(!(await page.run(`JSON.stringify([sessionStorage, localStorage])`)).includes("0712"), `${lang} ride: phone not kept after sending`);
  await screen(page, shot("ride-sent"));
  check(page.mapsLoads() === 0, `${lang}: home and /ride load no Google Maps`, page.mapsLoads());

  // Send: start and pickup
  await page.go("/send");
  await page.see(w.send.notLive);
  await screen(page, shot("send-start"));
  await oneNotice(page, `${lang} send-start`);
  await page.click(w.send.from === "" ? "" : w.send.choose, "a");
  await page.see(w.places.pickupTitle);
  check(page.mapsLoads() === 0, `${lang}: no Google Maps before search or the map is opened`, page.mapsLoads());
  await screen(page, shot("send-pickup"));
  await oneNotice(page, `${lang} send-pickup`);

  await page.run("window.__noLocation = true");
  await page.click(w.places.here, "button");
  await page.see(w.places.denied);
  await screen(page, shot("error-location-denied"), { big: false });

  await page.type(w.places.searchPickup, "zzzz");
  await page.see(w.places.noResults);
  await screen(page, shot("error-no-results"), { big: false });
  check(page.mapsLoads() === 1, `${lang}: search loads Google Maps once`, page.mapsLoads());
  await page.type(w.places.searchPickup, "Clock");
  await page.click("Clock Tower", "li button");
  await page.see("Clock Tower");

  // Drop-off: search, map
  await page.click(w.send.to, "a");
  await page.see(w.link.askTitle);
  await screen(page, shot("send-dropoff"));
  await oneNotice(page, `${lang} send-dropoff`);
  await page.click(w.places.map, "a");
  await page.see(w.places.mapTitle);
  await page.type(w.places.landmarkLabel, "Geti la bluu");
  await screen(page, shot("send-map"), { big: false });
  await oneNotice(page, `${lang} send-map`);
  await page.run(`history.back()`);
  await sleep(500);

  // Trip problems, through search
  const dropoff = async (query, name) => {
    await page.go("/send/dropoff");
    await page.type(w.places.searchDropoff, query);
    await page.click(name, "li button");
  };
  await dropoff("Usa", "Usa River Market");
  await page.see(w.details.tripTooLong);
  await screen(page, shot("error-trip-too-long"), { big: false });
  check(await page.run(`!document.querySelector("form") && !document.querySelector("main input")`), `${lang} error-trip-too-long: no form for a trip that can't be priced`);
  await oneNotice(page, `${lang} error-trip-too-long`);
  await dropoff("Bus", "Moshi Bus Stand");
  await page.see(w.details.differentTowns);
  await screen(page, shot("error-two-towns"), { big: false });
  check(await page.run(`!document.querySelector("form") && !document.querySelector("main input")`), `${lang} error-two-towns: no form for a trip that can't be priced`);
  await oneNotice(page, `${lang} error-two-towns`);

  // Details and price
  await dropoff("Njiro", "Njiro Complex");
  await page.see("TZS ");
  await screen(page, shot("send-details"));
  await oneNotice(page, `${lang} send-details`);
  await page.go("/send");
  await screen(page, shot("send-start-chosen"));
  await oneNotice(page, `${lang} send-start-chosen`);
  await page.go("/send/details");
  await page.see("TZS ");
  await page.run("window.scrollTo(0, 0)");
  const top = await page.run(`(() => { const price = document.querySelector("[data-price]").getBoundingClientRect(); return { bottom: price.bottom, form: document.querySelector("form").getBoundingClientRect().top, beside: document.querySelector("[data-savebar]").innerText }; })()`);
  check(top.bottom < 500 && top.bottom <= top.form && !top.beside.includes("TZS"), `${lang} details: the price is at the top, above the form`, top);
  // A short screen, as with the keyboard open: the price leaves the top and joins the button.
  const viewport = (height) => page.s("Emulation.setDeviceMetricsOverride", { width: 390, height, deviceScaleFactor: 2, mobile: true });
  await viewport(520);
  await page.run("window.scrollTo(0, document.documentElement.scrollHeight)");
  await page.until(`document.querySelector("[data-savebar]").innerText.includes("TZS")`, "the price beside the button");
  check(await page.run(`(() => { const b = document.querySelector('button[type="submit"]').getBoundingClientRect(); return b.bottom <= innerHeight && b.top >= 0; })()`), `${lang} details: scrolled, the price sits beside the button`);
  const { data: scrolled } = await page.s("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `${shot("send-details-scrolled")}.png`), Buffer.from(scrolled, "base64"));
  await viewport(844);
  await page.run("window.scrollTo(0, 0)");
  await page.click(w.details.save, "button");
  await page.see(w.errors["phone-invalid"]);
  await screen(page, shot("error-details-fields"), { big: false });
  await page.type(w.details.yourPhone, phone);
  await page.type(w.details.worth, "20,000");
  await page.type(w.details.dropoffLandmark, "Geti la kijani");

  // getting price, price failed
  let held = [];
  const hold = async ({ url, request, atResponse, answer }) => {
    if (atResponse || url.pathname !== "/delivery/quote" || request.method !== "POST") return false;
    held.push(() => answer(500, JSON.stringify({ error: "internal" })));
    return true;
  };
  page.hooks.push(hold);
  await page.s("Page.reload");
  await sleep(1500);
  await page.see(w.details.gettingPrice);
  check((await page.run(`document.querySelector('input[autocomplete="tel"]').value`)) === phone, `${lang} send: reload keeps the form`);
  await screen(page, shot("error-getting-price"), { big: false });
  await sleep(300);
  held.forEach((release) => release());
  await page.see(w.errors.internal);
  await screen(page, shot("error-price-failed"), { big: false });
  page.hooks.splice(page.hooks.indexOf(hold), 1);
  await page.click(w.common.retry, "button");
  await page.see("TZS ");

  await page.run(`history.back()`);
  await sleep(500);
  await page.run(`history.forward()`);
  await page.see("TZS ");
  check((await page.run(`document.querySelector('input[autocomplete="tel"]').value`)) === phone, `${lang} send: going back keeps the form`);

  // price expired, too many tries, offline
  let off = failWith(page, "/delivery/request", "quote-expired", 409);
  await page.click(w.details.save, "button");
  await page.see(w.details.priceRefreshed);
  await screen(page, shot("error-price-expired"), { big: false });
  off();
  off = failWith(page, "/delivery/request", "resource-exhausted", 429);
  await page.see("TZS ");
  await page.click(w.details.save, "button");
  await page.see(w.errors["resource-exhausted"]);
  await screen(page, shot("error-too-many"), { big: false });
  off();
  await page.s("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await page.run(`window.dispatchEvent(new Event("offline"))`);
  await page.click(w.details.save, "button");
  await page.see(w.errors.offline);
  await screen(page, shot("error-offline"), { big: false });
  await page.s("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  // A lost reply, then a retry, then a double press: one request in the database.
  const before = (await list("deliveries")).length;
  let dropped = 0;
  const lose = async ({ url, request, atResponse, fail }) => {
    if (!atResponse || request.method !== "POST" || url.pathname !== "/delivery/request" || dropped) return false;
    dropped++;
    await fail();
    return true;
  };
  page.hooks.push(lose);
  await page.click(w.details.save, "button");
  await page.see(w.errors.network);
  check(dropped === 1 && (await list("deliveries")).length === before + 1, `${lang} send: the server saved it although the reply was lost`, dropped);
  const posted = page.posts("/delivery/request");
  await page.run(`(() => { const b = document.querySelector('button[type="submit"]'); b.click(); b.click(); })()`);
  await page.see(w.saved.soonTitle);
  check(page.posts("/delivery/request") === posted + 1, `${lang} send: a double press sends once`, page.posts("/delivery/request") - posted);
  const saved = (await list("deliveries")).length;
  check(saved === before + 1, `${lang} send: the retry made no second request`, saved - before);
  const stored = JSON.stringify(await list("deliveries"));
  check(!stored.includes('"receiver"'), `${lang} send: no receiver stored in interest mode`);
  check(!(await page.run(`JSON.stringify([sessionStorage, localStorage])`)).includes("0712"), `${lang} send: phone not kept after sending`);
  await screen(page, shot("send-saved"));
  await oneNotice(page, `${lang} send-saved`);
  await page.run(`history.back()`);
  await sleep(800);
  check(page.posts("/delivery/request") === posted + 1, `${lang} send: going back after saving sends nothing`);

  // Town not open
  await page.go("/send/pickup");
  await page.type(w.places.searchPickup, "Moshi Bus");
  await page.click("Moshi Bus Stand", "li button");
  await dropoff("Moshi Mar", "Moshi Market");
  await page.see("Moshi");
  await page.until(`location.pathname === "/send/not-open"`, "the not-open screen");
  await screen(page, shot("send-not-open"));
  await oneNotice(page, `${lang} send-not-open`);
  await page.type(w.notOpen.phone, phone);
  await page.run(`(() => { const b = document.querySelector('button[type="submit"]'); b.click(); b.click(); })()`);
  await page.see(w.notOpen.doneTitle);
  await success(page, `${lang} not open`, w.notOpen.doneTitle, w.notOpen.doneBody.replace("{town}", "Moshi"));
  await oneNotice(page, `${lang} send-not-open-saved`);
  check(page.posts("/delivery/interest") === 1, `${lang} not open: a double press sends once`, page.posts("/delivery/interest"));
  await screen(page, shot("send-not-open-saved"));

  // Receiver link: sender side
  await page.go("/send");
  await page.click(w.items.parcel, "button");
  await page.go("/send/pickup");
  await page.type(w.places.searchPickup, "Clock");
  await page.click("Clock Tower", "li button");
  await page.click(w.send.to, "a");
  await page.click(w.link.askTitle, "button");
  await page.type(w.link.yourName, "Neema Mfano");
  await screen(page, shot("link-create"), { big: false });
  await page.click(w.link.create, "button");
  await page.see(w.link.waiting);
  await screen(page, shot("link-waiting"));
  await page.run(`(window.__opened = [], window.open = (u) => window.__opened.push(u))`);
  await page.click(w.link.share, "button");
  const shared = await page.run(`window.__opened[0]`);
  const token = /%2Fl%2F([a-f0-9]{32})/.exec(shared ?? "")?.[1];
  check(!!token && shared.startsWith("https://wa.me/?text="), `${lang} link: shared on WhatsApp`, shared);
  check(!(await page.run(`[...document.querySelectorAll("a[href]")].some((a) => a.href.includes("/l/"))`)), `${lang} link: the token is in no <a href>`);

  // Receiver side, on their own phone
  const receiver = await newPage({ lang });
  await receiver.go(`/l/${token}`);
  await receiver.see("Neema");
  const seen = await receiver.text();
  check(!seen.includes("Clock Tower") && !seen.includes("Mfano") && !seen.includes("0712"), `${lang} link: receiver sees no pickup, surname or number`, seen);
  await receiver.see(w.link.notLive);
  await screen(receiver, shot("receiver"));
  await oneNotice(receiver, `${lang} receiver`);
  await receiver.click(w.link.elsewhere, "button");
  await receiver.see(w.places.map);
  await screen(receiver, shot("receiver-elsewhere"), { big: false });
  await receiver.click(w.link.useHere, "button");
  await receiver.see(w.link.added);
  await receiver.type(w.places.landmarkLabel, "Mlango mwekundu");
  await screen(receiver, shot("receiver-added"), { big: false });
  await receiver.run(`(() => { const b = document.querySelector('button[type="submit"]'); b.click(); b.click(); })()`);
  await receiver.see(w.link.thanks.replace("{name}", "Neema"));
  check(receiver.posts("/delivery/location-link/answer") === 1, `${lang} link: answered once`);
  await screen(receiver, shot("receiver-done"), { big: false });
  await oneNotice(receiver, `${lang} receiver-done`);

  await page.front();
  await page.until(`document.body.innerText.includes(${JSON.stringify(w.link.answered)})`, "the answer to reach the sender", 25_000).catch(async (e) => {
    console.log("STATE sender", await page.run("document.visibilityState"), JSON.stringify(page.requests.filter((r) => r.url.includes("location-link")).length));
    throw e;
  });
  await screen(page, shot("link-answered"), { big: false });
  await page.click(w.places.bringHere, "button");
  await page.see("TZS ");
  await page.see("Mlango mwekundu");

  await receiver.go(`/l/${token}`);
  await receiver.see(w.errors["link-used"]);
  await screen(receiver, shot("error-link-used"), { big: false });
  const off2 = failWith(receiver, "/delivery/location-link/open", "link-expired", 409);
  await receiver.go(`/l/${"0".repeat(32)}`);
  await receiver.see(w.errors["link-expired"]);
  await screen(receiver, shot("error-link-expired"), { big: false });
  off2();

  // Map that doesn't load
  const broken = await newPage({ lang });
  broken.hooks.push(async ({ url, atResponse, fail }) => !atResponse && url.hostname === "maps.googleapis.com" && (await fail(), true));
  await broken.go("/send/map/pickup");
  await broken.see(w.places.mapFailed);
  await screen(broken, shot("error-map-failed"), { big: false });

  // Light theme for home, /ride and details
  const light = await newPage({ lang, theme: "light" });
  await light.go("/");
  await light.see(w.home.sendTitle);
  await light.shot(`home-${lang}-light`);
  // The new things on home at double text size: the Send card and the countdown.
  await light.run(`document.documentElement.style.fontSize = "200%"`);
  await sleep(300);
  const wide = await light.run(`(() => { const card = document.querySelector('a[href="/send"]'); const drop = [...document.querySelectorAll("span, p")].filter((e) => /siku \\d|\\dd \\d/.test(e.textContent) && !e.children.length); return [card, ...card.querySelectorAll("*"), ...drop].filter((e) => e.getBoundingClientRect().right > 391 || e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0).map((e) => e.tagName + " " + e.textContent.slice(0, 30)); })()`);
  check(wide.length === 0, `${lang} home: the Send card and countdown fit at double text size`, wide);
  await light.run(`document.documentElement.style.fontSize = ""`);
  await light.go("/ride");
  await light.shot(`ride-${lang}-light`);
  await light.go("/send/pickup");
  await light.type(w.places.searchPickup, "Clock");
  await light.click("Clock Tower", "li button");
  await light.until(`location.pathname === "/send"`, "the pickup to be chosen");
  await light.go("/send/dropoff");
  await light.type(w.places.searchDropoff, "Njiro");
  await light.click("Njiro Complex", "li button");
  await light.see("TZS ");
  await light.shot(`send-details-${lang}-light`);

  for (const p of [page, receiver, broken, light]) {
    const real = p.errors.filter((e) => !e.includes("WebSocket closed")); // the dev server's reload channel
    if (real.length) check(false, `${lang}: uncaught errors`, real);
  }
}

/** Flags, language switch, keyboard, old links, and home without a config. */
async function extras(en, sw) {
  await settings({ mode: "OFF", riderInterestOpen: false });
  let page = await newPage({ lang: "sw" });
  await page.go("/");
  await sleep(1200);
  let text = await page.text();
  check(!text.includes(sw.home.sendTitle) && !text.includes(sw.home.ride) && text.includes("What are you in the mood for?"), "everything off: home is the English food home");
  await page.go("/send");
  await page.see(sw.send.closed);
  await page.go("/ride");
  await page.see(sw.ride.closed);

  await settings({ mode: "OFF", riderInterestOpen: true });
  page = await newPage({ lang: "sw" });
  await page.go("/");
  await page.see(sw.home.ride);
  text = await page.text();
  check(!text.includes(sw.home.sendTitle), "rider form alone: a link on home, no Send card");
  await page.shot("home-ride-only-sw-dark");
  await page.click("EN", `button[aria-label="${sw.common.switchTo}"]`);
  await page.see(en.home.ride);
  await page.go("/ride");
  await page.see(en.ride.title);
  check(true, "the SW/EN button switches and the choice is remembered");

  // Keyboard only: tab to each control, type, Space to choose, Enter to send.
  const key = async (k, code, vk, text) => {
    await page.s("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
    await page.s("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
    await sleep(40);
  };
  const tabTo = async (expression) => {
    for (let i = 0; i < 20; i++) {
      await key("Tab", "Tab", 9);
      if (await page.run(expression)) return;
    }
    throw new Error(`keyboard never reached ${expression}`);
  };
  for (const [field, value] of [["name", "Juma Mfano"], ["tel", "0712000333"]]) {
    await tabTo(`document.activeElement.autocomplete === "${field}"`);
    await page.s("Input.insertText", { text: value });
  }
  await tabTo(`document.activeElement.tagName === "INPUT"`);
  await page.s("Input.insertText", { text: "Geita" });
  for (let group = 0; group < 2; group++) {
    await tabTo(`!!document.activeElement.closest('[role="group"]') && !document.activeElement.closest('[role="group"]').querySelector('[aria-pressed="true"]')`);
    await key(" ", "Space", 32, " ");
  }
  await tabTo(`document.activeElement.type === "submit"`);
  await key("Enter", "Enter", 13, "\r");
  await page.see(en.ride.doneTitle);
  check(true, "the rider form works with a keyboard alone");

  // Old food links open their own screen, the same as on main.
  await settings();
  const links = ["/", "/mood", "/mood/location", "/mood/results", "/search", "/orders", "/settings", "/biryani", "/sosika-cash", "/recipes", "/recipes/submit", "/vendor-onboarding", "/vendor-auth"];
  const headings = async (origin) => {
    const p = await newPage({ lang: "en" });
    p.hooks.push(async ({ url, request, atResponse, fail }) => !atResponse && url.origin === API && url.pathname === "/delivery/config" && request.method === "GET" && (await fail(), true));
    const found = {};
    for (const path of links) {
      await p.go(path, origin);
      await sleep(900);
      found[path] = await p.run(`[location.pathname, ...[...document.querySelectorAll("h1, h2")].map((h) => h.innerText.trim())].join(" | ")`);
    }
    return { found, page: p };
  };
  const branch = await headings(APP);
  check(Object.values(branch.found).every((v) => v.length > 2) && branch.page.errors.every((e) => e.includes("WebSocket closed")), "old links all render", branch.page.errors.filter((e) => !e.includes("WebSocket closed")));
  if (process.env.MAIN_DIR) {
    const main = await headings(`http://localhost:${MAIN_PORT}`);
    const differ = links.filter((l) => main.found[l] !== branch.found[l]);
    check(differ.length === 0, `old links show the same screen as main (${links.length} checked)`, differ.map((l) => [l, main.found[l], branch.found[l]]));

    const shotOf = async (p, origin) => {
      await p.go("/", origin);
      await p.until(`[...document.querySelectorAll("h1, h2, input")].length > 0 && [...document.querySelectorAll("main *, #root *")].every((e) => getComputedStyle(e).opacity !== "0")`, "home to fade in").catch(() => {});
      await sleep(3000);
      const { data } = await p.s("Page.captureScreenshot", { format: "png" });
      return { data, page: p, text: await p.text() };
    };
    // A handful of pixels always differ (the pulsing location dot, smoothed
    // corners). Home fades in, so a capture that caught it moving is taken again.
    let a, b, differing;
    for (let attempt = 0; attempt < 4; attempt++) {
      a = await shotOf(main.page, `http://localhost:${MAIN_PORT}`);
      b = await shotOf(branch.page, APP);
      differing = await b.page.run(`(async () => {
      const load = async (d) => { const i = new Image(); i.src = "data:image/png;base64," + d; await i.decode(); const c = new OffscreenCanvas(i.width, i.height).getContext("2d"); c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height).data; };
      const [x, y] = [await load("${a.data}"), await load("${b.data}")];
      let n = x.length === y.length ? 0 : Infinity;
      for (let i = 0; i < x.length; i += 4) if (x[i] !== y[i] || x[i + 1] !== y[i + 1] || x[i + 2] !== y[i + 2]) n++;
      return n;
    })()`);
      if (differing < 130) break;
    }
    check(a.text === b.text, "config unreadable: home has the same words as main", [a.text.slice(0, 200), b.text.slice(0, 200)]);
    if (a.data !== b.data && process.env.SHOTS_DIR) for (const [n, x] of [["main", a], ["branch", b]]) writeFileSync(join(process.env.SHOTS_DIR, `home-${n}.png`), Buffer.from(x.data, "base64"));
    check(differing < 130, `config unreadable: home looks like main (${differing} of about 1.3 million pixels differ)`, differing);
  }
}

// ----------------------------------------------------------------------- main
let chrome;
let profile;
try {
  mkdirSync(OUT, { recursive: true });
  await wipe();
  await put("system_settings/delivery_towns", { towns: { arusha: town("Arusha", ARUSHA, 30, "open"), moshi: town("Moshi", { lat: -3.35, lng: 37.34 }, 10, "interest") } });
  await settings();

  const worker = start("npx", ["wrangler", "dev", "--env", "dev", "--port", String(API_PORT), "--var", `FIRESTORE_EMULATOR_HOST:${EMULATOR}`, "--var", `FIREBASE_AUTH_EMULATOR_HOST:${AUTH_EMULATOR}`, "--var", `FIREBASE_PROJECT_ID:${PROJECT}`, "--var", "TURNSTILE_SECRET:1x0000000000000000000000000000000AA", "--var", `ALLOWED_ORIGINS:${APP},http://localhost:${MAIN_PORT}`], { cwd: join(ROOT, "workers") });
  await up(`${API}/health`, worker);
  await up(APP, vite(ROOT, APP_PORT));
  if (process.env.MAIN_DIR) await up(`http://localhost:${MAIN_PORT}`, vite(process.env.MAIN_DIR, MAIN_PORT));

  profile = mkdtempSync(join(tmpdir(), "walk-chrome-"));
  chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  const [port, path] = readFileSync(portFile, "utf8").trim().split("\n");
  ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      return m.error ? p?.no(new Error(m.error.message)) : p?.ok(m.result);
    }
    const page = pages.get(m.sessionId);
    if (!page) return;
    if (process.env.DEBUG) {
      if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) console.log("Error: console", m.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300));
      if (m.method === "Network.responseReceived" && m.params.response.status >= 400) console.log("http", m.params.response.status, m.params.response.url.slice(0, 160));
    }
    if (m.method === "Fetch.requestPaused") paused(page, m.params).catch(() => {});
    if (m.method === "Runtime.exceptionThrown") page.errors.push((m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).split("\n")[0]);
  };

  // The dev server prepares dependencies the first time a screen is opened and then
  // wants a reload. Open each kind of screen once so that happens before the walk.
  const warm = await newPage();
  for (const path of ["/", "/ride", "/send", "/send/map/pickup", `/l/${"0".repeat(32)}`, "/"]) {
    await warm.s("Page.navigate", { url: APP + path });
    await sleep(5000);
  }

  const words = {};
  for (const lang of ["en", "sw"]) words[lang] = (await import(join(ROOT, `src/i18n/${lang}.ts`))).default;
  for (const lang of (process.env.LANGS ?? "sw,en").split(",")) await walk(lang, words[lang]);
  await extras(words.en, words.sw);
  await signups({ newPage, check, put, wipe, sleep, failWith, list, API, PROJECT, OUT });
  check(problems.small.size === 0, "new screens: targets at least 44px and every field labelled", [...problems.small]);
  check(problems.overflow.length === 0, "new screens: nothing runs off the side at double text size", problems.overflow);
} catch (e) {
  console.log(`FAIL  the walk stopped: ${e.message}`);
  for (const p of pages.values()) if (p.errors.length) console.log("Error: page", p.errors.slice(0, 3));
  if (process.env.DEBUG) {
    for (const p of pages.values()) {
      const state = await p.run(`JSON.stringify({ path: location.pathname, theme: localStorage.getItem("sosika_theme"), draft: sessionStorage.getItem("sosika_send_draft"), recent: localStorage.getItem("sosika_send_places") })`).catch(() => "?");
      console.log("STATE", state, p.mapsLoads());
    }
  }
  failures++;
} finally {
  chrome?.kill();
  for (const child of children) {
    try {
      process.kill(-child.pid);
    } catch {
      /* already gone */
    }
  }
  await sleep(500);
  if (profile) rmSync(profile, { recursive: true, force: true });
}
console.log(failures ? `${failures} FAILED` : "ALL PASSED");
process.exit(failures ? 1 : 0);
