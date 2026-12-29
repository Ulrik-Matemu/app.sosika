/**
 * Proves that no phone number, address, coordinate, e-mail or query string leaves
 * the browser for PostHog or Google Analytics.
 *
 *   npm run test:privacy:browser
 *
 * Runs the real app in headless Chrome with fake ("canary") personal data in the
 * URL, storage, page text, links, events and an error. Every analytics request is
 * answered locally and inspected: nothing is sent to PostHog or Google, and the
 * Firebase project is a fake one. Needs Google Chrome and Node 22+.
 *
 * GA_ID=G-XXXX uses your real measurement id, so Google's script applies your
 * property's enhanced-measurement settings. Hits are still blocked and inspected.
 */
import { createServer } from "vite";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const PORT = 5199;
const GA_ID = process.env.GA_ID || "G-PIICHECK00";
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PH_HOST = "https://ph.pii-check.invalid";

// Fake personal data. If any of these shows up in an analytics request, it leaked.
const CANARIES = {
  "phone (local)": /0712[\s-]?000[\s-]?111/,
  "phone (255)": /255[\s-]?712[\s-]?000[\s-]?111/,
  address: /Canary(\s|%20|\+)+Street/i,
  latitude: /-?3\.3869123/,
  longitude: /36\.6829456/,
  email: /canary(@|%40)example\.com/i,
  "query string": /qs_canary/,
  "url fragment": /hash_canary/,
  "order id": /OrderCanary123|SHRT5/,
  "receiver link token": /c0ffee00c0ffee|LinkCanary/i,
};

Object.assign(process.env, {
  VITE_FIREBASE_API_KEY: "AIzaFakeKeyForPiiCheck000000000000000",
  VITE_FIREBASE_AUTH_DOMAIN: "demo-pii.firebaseapp.com",
  VITE_FIREBASE_PROJECT_ID: "demo-pii",
  VITE_FIREBASE_STORAGE_BUCKET: "demo-pii.appspot.com",
  VITE_FIREBASE_MESSAGING_SENDER_ID: "100000000000",
  VITE_FIREBASE_APP_ID: "1:100000000000:web:0000000000000000000000",
  VITE_FIREBASE_MEASUREMENT_ID: GA_ID,
  VITE_PUBLIC_POSTHOG_PROJECT_TOKEN: "phc_piicheck",
  VITE_PUBLIC_POSTHOG_HOST: PH_HOST,
  VITE_WORKER_URL: "https://worker.pii-check.invalid",
});

const REMOTE_CONFIG = JSON.stringify({
  autocapture_opt_out: false, autocaptureExceptions: true, capturePerformance: { web_vitals: true }, captureDeadClicks: true, heatmaps: true,
  sessionRecording: { endpoint: "/s/", recorderVersion: "v2" }, featureFlags: {},
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hits = []; // { to: "posthog" | "google", url, body }

const server = await createServer({ mode: "pii-check", logLevel: "silent", server: { port: PORT, strictPort: true, hmr: false } });
await server.listen();

const profile = mkdtempSync(join(tmpdir(), "pii-chrome-"));
const chrome = spawn(CHROME, [
  "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--window-size=420,900",
  // Second lock: even a request that escaped interception could not reach these.
  "--host-resolver-rules=MAP *.google-analytics.com 127.0.0.1:9, MAP *.analytics.google.com 127.0.0.1:9, MAP analytics.google.com 127.0.0.1:9, MAP *.doubleclick.net 127.0.0.1:9, MAP *.posthog.com 127.0.0.1:9, MAP firestore.googleapis.com 127.0.0.1:9",
  "about:blank",
], { stdio: "ignore" });

let ws;
let nextId = 0;
const pending = new Map();
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

const decode = (buf) => {
  if (!buf.length) return "";
  if (buf[0] === 0x1f && buf[1] === 0x8b) return gunzipSync(buf).toString();
  const text = buf.toString();
  const b64 = /^data=([^&]+)/.exec(text);
  return b64 ? Buffer.from(decodeURIComponent(b64[1]), "base64").toString() : text;
};

async function onPaused({ requestId, request }, sessionId) {
  const url = new URL(request.url);
  const reply = (body, type = "application/json") =>
    send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: type }, { name: "Access-Control-Allow-Origin", value: `http://localhost:${PORT}` }, { name: "Access-Control-Allow-Credentials", value: "true" }, { name: "Access-Control-Allow-Headers", value: "*" }], body: Buffer.from(body).toString("base64") }, sessionId);
  const isPosthog = url.origin === PH_HOST;
  const isGoogle = /(^|\.)(google-analytics\.com|analytics\.google\.com|doubleclick\.net)$/.test(url.hostname) || /\/g\/collect/.test(url.pathname);
  if (!isPosthog && !isGoogle) return send("Fetch.continueRequest", { requestId }, sessionId);

  if (isPosthog && url.pathname.endsWith(".js")) {
    // PostHog loads its extensions (errors, web vitals) from the API host.
    const file = join("node_modules/posthog-js/dist", url.pathname.split("/").pop().split("?")[0]);
    return reply(existsSync(file) ? readFileSync(file) : "", "application/javascript");
  }
  let raw = Buffer.alloc(0);
  if (request.postDataEntries?.length) raw = Buffer.concat(request.postDataEntries.map((e) => Buffer.from(e.bytes || "", "base64")));
  else if (request.postData) raw = Buffer.from(request.postData);
  if (request.method !== "OPTIONS") {
    hits.push({ to: isPosthog ? "posthog" : "google", url: request.url, body: decode(raw), referer: request.headers.Referer || "" });
  }
  // Worst case: the PostHog project has every capture feature switched on.
  return reply(isPosthog && /\/(array\/.*config|flags)/.test(url.pathname) ? REMOTE_CONFIG : "{}");
}

async function main() {
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  const [port, path] = readFileSync(portFile, "utf8").trim().split("\n");
  ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      return msg.error ? p?.reject(new Error(msg.error.message)) : p?.resolve(msg.result);
    }
    if (msg.method === "Fetch.requestPaused") onPaused(msg.params, msg.sessionId).catch(() => {});
  };

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const s = (method, params) => send(method, params, sessionId);
  await s("Page.enable");
  await s("Network.enable", { maxPostDataSize: 1_000_000 });
  await s("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  // PostHog drops events from automated browsers unless this looks like a normal one.
  await s("Network.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36" });
  await s("Page.addScriptToEvaluateOnNewDocument", {
    source: `Object.defineProperty(navigator, "webdriver", { get: () => false });
      localStorage.setItem("guestPhone", "255712000111");
      localStorage.setItem("sosika_locations", JSON.stringify([{ address: "Canary Street 42", lat: -3.3869123, lng: 36.6829456 }]));`,
  });

  const run = async (expression) => {
    const r = await s("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  const origin = `http://localhost:${PORT}`;
  // A receiver opens their link first: the automatic page view and, after they
  // move on, the referrer and "first page seen" must not carry the token.
  await s("Page.navigate", { url: `${origin}/l/c0ffee00c0ffee00c0ffee00c0ffee00` });
  await sleep(6000);
  await run(`history.pushState({}, "", "/recipes"); dispatchEvent(new PopStateEvent("popstate"));`).catch(() => {});
  await sleep(1500);
  await s("Page.navigate", { url: `${origin}/?utm_source=piicheck&utm_campaign=spring&phone=0712000111&q=qs_canary&lat=-3.3869123#hash_canary` });
  await sleep(6000);

  // Events shaped like the app's own, plus the worst a future caller could pass.
  await run(`(async () => {
    const { default: posthog } = await import("/src/lib/posthog.ts");
    const { analytics, logEvent } = await import("/src/firebase.ts");
    posthog.capture("location_selected", { address: "Canary Street 42", lat: -3.3869123, lng: 36.6829456 });
    posthog.capture("search_submitted", { query: "chips 0712 000 111 canary@example.com -3.3869123, 36.6829456" });
    logEvent(analytics, "reached_checkout", { userId: null, phone: "255712000111" });
    // Order ids, as a careless caller might pass them. An id opens the order.
    posthog.capture("order_placed", { orderId: "OrderCanary123", order_id: "OrderCanary123", note: "saved orders/OrderCanary123", total: 1 });
    logEvent(analytics, "probe_ids", { orderId: "OrderCanary123", order_id: "OrderCanary123", link: "/track/OrderCanary123" });
  })()`);

  // Autocapture: personal data in text, attributes and links, then clicks.
  await run(`(() => {
    const box = document.createElement("div");
    box.innerHTML = '<button id="a" title="Canary Street 42" aria-label="Call 0712000111" data-phone="0712000111">Deliver to Canary Street 42, 0712 000 111</button>' +
      '<a id="b" href="https://wa.me/255712000111?text=qs_canary">WhatsApp</a>' +
      '<a id="c" href="tel:+255712000111">+255 712 000 111</a>' +
      '<a id="d" href="https://www.google.com/maps?q=-3.3869123,36.6829456">Canary Street 42</a>' +
      '<a id="e" href="https://wa.me/255760000000?text=Order%20SHRT5%20(ID%3A%20OrderCanary123)">Support</a>' +
      '<a id="f" href="/track/OrderCanary123">Track</a>';
    document.body.prepend(box);
    // Cancel navigation last, so Google's own link listener sees a normal click.
    window.addEventListener("click", (e) => e.preventDefault());
    for (const id of ["a", "b", "c", "d", "e", "f"]) document.getElementById(id).click();
    setTimeout(() => { throw new Error("Could not notify 255712000111 at canary@example.com"); }, 0);
    setTimeout(() => { throw new Error("No permission for orders/OrderCanary123"); }, 0);
  })()`);
  await sleep(1500);

  // Sends an event from the current route, to see which page address travels with it.
  const probe = (name) => run(`(async () => {
    const { analytics, logEvent } = await import("/src/firebase.ts");
    logEvent(analytics, "${name}");
  })()`);

  // Route changes, including an order page (its id opens the order).
  await run(`history.pushState({}, "", "/track/OrderCanary123?phone=0712000111"); dispatchEvent(new PopStateEvent("popstate"));`);
  await probe("probe_order");
  await sleep(6000);
  await run(`history.pushState({}, "", "/settings?address=Canary%20Street%2042#hash_canary"); dispatchEvent(new PopStateEvent("popstate"));`);
  await probe("probe_settings");
  await sleep(6000);
  // A receiver link reached inside the app, with events fired while on it.
  await run(`history.pushState({}, "", "/l/LinkCanary000000000000"); dispatchEvent(new PopStateEvent("popstate"));`);
  await probe("probe_link");
  await run(`(async () => { const { default: posthog } = await import("/src/lib/posthog.ts"); posthog.capture("probe_on_link"); })()`);
  await sleep(2000);
  // A staff screen: Google Analytics must stay silent about it.
  await run(`history.pushState({}, "", "/admin/customers"); dispatchEvent(new PopStateEvent("popstate"));`);
  await sleep(1500);
  await run(`history.pushState({}, "", "/recipes"); dispatchEvent(new PopStateEvent("popstate"));`);
  await sleep(1000);
  // Leaving the page flushes both SDKs' queues.
  await s("Page.navigate", { url: `${origin}/recipes` });
  await sleep(9000);
}

let failure;
try {
  await main();
} catch (e) {
  failure = e;
}
chrome.kill();
await server.close();
await sleep(500);
rmSync(profile, { recursive: true, force: true });
if (failure) throw failure;

const found = new Map();
for (const h of hits) {
  let url = h.url;
  try { url = decodeURIComponent(h.url); } catch { /* keep raw */ }
  let body = h.body;
  const hay = `${url}\n${body}\n${h.referer}`;
  for (const [name, re] of Object.entries(CANARIES)) {
    const m = re.exec(hay);
    if (!m) continue;
    const key = `${h.to}: ${name}`;
    if (!found.has(key)) found.set(key, hay.slice(Math.max(0, m.index - 70), m.index + 40).replace(/\s+/g, " "));
  }
}

// The check is only meaningful if the events really were sent.
const all = (to) => hits.filter((h) => h.to === to).map((h) => `${h.url}\n${h.body}`).join("\n");
const expected = {
  posthog: ["app_opened", "$pageview", "location_selected", "search_submitted", "$autocapture", "$exception"],
  google: ["en=app_open", "en=page_view", "en=reached_checkout"],
};
const missing = Object.entries(expected).flatMap(([to, names]) => names.filter((n) => !all(to).includes(n.startsWith("en=") ? n : `"${n}"`)).map((n) => `${to}: ${n}`));

if (hits.some((h) => h.to === "posthog" && (/\/s\/(\?|$)/.test(h.url) || h.body.includes('"$snapshot"')))) found.set("posthog: session replay uploaded", "a recording of the screen was sent");
// Charts still need to know which page was seen, and which campaign brought the visitor.
// Each hit has shared parameters in the URL and one event per body line.
const googleEvents = hits.filter((h) => h.to === "google").flatMap((h) => {
  const shared = new URLSearchParams(h.url.split("?")[1] || "");
  return (h.body ? h.body.split("\n") : [""]).map((line) => {
    const own = new URLSearchParams(line);
    const get = (k) => own.get(k) ?? shared.get(k) ?? "";
    return { name: get("en"), page: get("dl") };
  });
});
const googlePages = googleEvents.map((e) => e.page).filter(Boolean);
const pageOf = (name) => googleEvents.find((e) => e.name === name)?.page || "";
if (process.env.DEBUG_HITS) console.log(googleEvents);
for (const [what, ok] of [
  ["google: campaign tags on the landing page", googlePages.some((u) => u.includes("utm_source=piicheck"))],
  ["google: event on an order page reported as /track/:id", pageOf("probe_order").endsWith("/track/:id")],
  ["google: event after a route change reported as /settings", pageOf("probe_settings").endsWith("/settings")],
  ["posthog: order page reported as /track/:id", all("posthog").includes("/track/:id")],
  ["posthog: utm_source", all("posthog").includes(`"utm_source":"piicheck"`)],
]) if (!ok) missing.push(what);
if (googlePages.some((u) => /\/l(\/|$)/.test(new URL(u).pathname))) found.set("google: receiver link tracked", "a page_location under /l");
if (all("google").includes("en=probe_link") || all("posthog").includes("probe_on_link")) found.set("an event was sent from a receiver link page", "probe");
if (googlePages.some((u) => u.includes("/admin"))) found.set("google: staff screen tracked", "a page_location under /admin");

const count = (to) => hits.filter((h) => h.to === to).length;
console.log(`Inspected ${count("posthog")} PostHog and ${count("google")} Google Analytics requests (measurement id ${GA_ID === "G-PIICHECK00" ? "fake" : "real"}).`);
console.log(missing.length ? `MISSING expected events:\n  ${missing.join("\n  ")}` : "All expected events were sent, with their usual names.");
if (found.size) {
  console.log(`LEAKS (${found.size}):`);
  for (const [k, v] of found) console.log(`  ${k}\n      …${v}…`);
} else console.log("No personal data found.");
process.exit(found.size || missing.length ? 1 : 0);
