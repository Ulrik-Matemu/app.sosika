/**
 * The admin console's Sign-ups section, run from walk.mjs: real sign-ins against
 * the Auth emulator for each role, every state, the filters, and screenshots at
 * phone and desktop width. Every person here is made up.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const PASSWORD = "walk-password-1";
const PHONE = /(?:255|0)7\d{8}/;

export async function signups({ newPage, check, put, wipe, sleep, failWith, list, API, PROJECT, OUT }) {
  const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`;
  const post = async (path, body) => {
    const r = await fetch(`${AUTH}${path}`, { method: "POST", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`auth ${path}: ${r.status} ${await r.text()}`);
    return r.json();
  };

  await wipe();
  await fetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" });
  for (const role of ["owner", "support", "viewer"]) {
    const { localId } = await post("/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake", { email: `${role}@example.com`, password: PASSWORD });
    await post(`/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:update`, { localId, customAttributes: JSON.stringify({ admin: true, adminRole: role }) });
  }

  const at = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600e3);
  const rider = (id, name, phone, town, hasMotorcycle, hasLicence, lang, hours) =>
    put(`rider_interest/${id}`, { name, phone, town, townKey: town.toLowerCase(), hasMotorcycle, hasLicence, lang, createdAt: at(hours), updatedAt: at(hours) });
  const seed = async () => {
    await rider("r1", "Juma Mfano", "255700000101", "Kahama", true, true, "sw", 1);
    await rider("r2", "Neema Jaribio", "255700000102", "kahama", true, false, "en", 2);
    await rider("r3", "Baraka Mtihani", "255700000103", "Moshi", false, false, "sw", 30);
    await rider("r4", "Asha Sampuli", "255700000104", "Moshi", true, true, "sw", 50);
    await put("delivery_interest/i1", { name: "Rehema Mfano", phone: "255700000201", townName: null, lang: "sw", createdAt: at(3) });
    await put("delivery_interest/i2", { name: "Daudi Jaribio", phone: "255700000202", townName: "Dodoma", lang: "en", createdAt: at(5) });
    await put("deliveries/d1", { status: "interest", sender: { name: "Zawadi Sampuli", phone: "255700000203" }, item: { type: "documents" }, fee: 3400, townName: "Arusha", lang: "sw", createdAt: at(1) });
  };
  await seed();

  const open = async (role) => {
    const page = await newPage({ lang: "en", theme: "light" });
    await page.go("/admin");
    for (const [type, value] of [["email", `${role}@example.com`], ["password", PASSWORD]]) {
      await page.run(`document.querySelector('input[type="${type}"]').focus()`);
      await page.s("Input.insertText", { text: value });
    }
    await page.run(`document.querySelector('form button[type="submit"]').click()`);
    await page.until(`!!document.querySelector("aside nav a")`, `${role} signed in`, 30_000);
    // The body of every overview answer, to see what actually reached the browser.
    page.answers = [];
    page.hooks.push(async ({ url, atResponse }) => {
      if (atResponse) page.answers.push(url.pathname);
      return false;
    });
    return page;
  };
  const visible = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((e) => e.offsetParent !== null)`;
  const names = (page) => page.run(`${visible("main tbody td:first-child p.font-medium")}.map((p) => p.innerText)`);
  const counts = (page) => page.run(`${visible('[data-testid="town-counts"] tbody tr')}.map((tr) => [...tr.cells].map((c) => c.innerText))`);
  const tab = async (page, label) => {
    await page.click(label, '[role="tab"]');
    await page.until(`${visible('main [aria-busy="true"]')}.length === 0`, `${label} loaded`);
    await sleep(300);
  };
  const choose = async (page, label, value) => {
    await page.run(`(() => { const s = ${visible(`select[aria-label="${label}"]`)}[0]; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await sleep(200);
  };
  const audits = async () => (await list("admin_audit")).filter((d) => d.fields.action?.stringValue === "view_contacts").length;
  const capture = async (page, name) => {
    for (const [suffix, width, mobile] of [["phone", 390, true], ["desktop", 1280, false]]) {
      await page.s("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 2, mobile });
      await sleep(400);
      const height = Math.max(844, await page.run(`document.documentElement.scrollHeight`));
      await page.s("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile });
      await sleep(300);
      const { data } = await page.s("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(OUT, `${name}-${suffix}.png`), Buffer.from(data, "base64"));
    }
    await page.s("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await sleep(300);
  };
  /** Nothing on a 390px screen should need sideways scrolling, the table included. */
  const fits = (page) =>
    page.run(`(() => { const t = ${visible("main table")}.filter((t) => t.parentElement.scrollWidth > t.parentElement.clientWidth + 1).map((t) => t.parentElement.scrollWidth); return { page: document.documentElement.scrollWidth, tables: t }; })()`);

  // ---- owner: loading, rows, counts, filters, links, privacy
  const owner = await open("owner");
  let release;
  const held = new Promise((ok) => (release = ok));
  const hold = async ({ url, request, atResponse }) => {
    if (!atResponse && url.origin === API && url.pathname.endsWith("rider-interest-overview") && request.method === "POST") await held;
    return false;
  };
  owner.hooks.unshift(hold);
  await owner.front();
  await owner.s("Page.navigate", { url: `http://localhost:5197/admin/signups` });
  await owner.until(`!!document.querySelector('[aria-label="Loading sign-ups"]')`, "loading state", 30_000);
  check(true, "sign-ups: shows that it is loading");
  release();
  await owner.see("Juma Mfano");
  owner.hooks.splice(owner.hooks.indexOf(hold), 1);
  check((await audits()) === 1, "sign-ups: opening the riders tab writes one audit entry", await audits());
  check(JSON.stringify(await counts(owner)) === JSON.stringify([["Kahama", "2", "2", "1"], ["Moshi", "2", "1", "1"]]), "sign-ups: rider counts by town", await counts(owner));
  check((await names(owner)).length === 4, "sign-ups: owner sees every rider", await names(owner));
  let wide = await fits(owner);
  check(wide.page <= 390 && wide.tables.length === 0, "sign-ups riders: fits 390px", wide);
  const links = await owner.run(`${visible("main tbody a")}.slice(0, 2).map((a) => [a.getAttribute("href"), a.getBoundingClientRect().height])`);
  check(links[0][0] === "tel:+255700000101" && links[1][0] === "https://wa.me/255700000101" && links.every((l) => l[1] >= 44), "sign-ups: a number can be called or opened in WhatsApp", links);
  await capture(owner, "admin-signups-riders");

  await choose(owner, "Filter by town", "kahama");
  check((await names(owner)).join() === "Juma Mfano,Neema Jaribio", "sign-ups: town filter ignores how the town was typed", await names(owner));
  await owner.run(`${visible('main input[type="checkbox"]')}[0].click()`);
  await sleep(200);
  check((await names(owner)).join() === "Juma Mfano", "sign-ups: motorcycle and licence filter", await names(owner));
  await choose(owner, "Filter by town", "*");
  check((await names(owner)).join() === "Juma Mfano,Asha Sampuli", "sign-ups: the filters work together", await names(owner));

  await tab(owner, "Senders");
  await owner.see("Zawadi Sampuli");
  check((await audits()) === 2, "sign-ups: opening the senders tab writes one more", await audits());
  check((await names(owner)).join() === "Zawadi Sampuli,Rehema Mfano,Daudi Jaribio", "sign-ups: senders, newest first", await names(owner));
  wide = await fits(owner);
  check(wide.page <= 390 && wide.tables.length === 0, "sign-ups senders: fits 390px", wide);
  await capture(owner, "admin-signups-senders");
  await choose(owner, "Filter by town", "");
  check((await names(owner)).join() === "Rehema Mfano", "sign-ups: senders outside every town", await names(owner));
  await choose(owner, "Filter by town", "*");
  await choose(owner, "Filter by what they did", "request");
  check((await names(owner)).join() === "Zawadi Sampuli", "sign-ups: senders by what they did", await names(owner));
  await choose(owner, "Filter by what they did", "interest");
  await choose(owner, "Filter by town", "arusha");
  await owner.see("No one matches these filters");
  check(true, "sign-ups: says when the filters match no one");

  await tab(owner, "Riders");
  check((await names(owner)).join() === "Juma Mfano,Asha Sampuli" && (await audits()) === 2, "sign-ups: switching tabs keeps the filters and reads nothing again", await audits());
  const kept = await owner.run(`location.href + JSON.stringify([sessionStorage, localStorage])`);
  check(!PHONE.test(kept) && !kept.includes("Juma"), "sign-ups: no names or numbers in the URL or storage");
  check(!(await owner.run(`[...document.querySelectorAll("main button")].some((b) => /export|copy|download/i.test(b.innerText))`)), "sign-ups: no export or copy button");

  // ---- error, then retry
  const mend = failWith(owner, "/admin/delivery/rider-interest-overview", "internal", 500);
  await owner.click("Refresh", "button");
  await owner.see("Couldn't load the sign-ups");
  check(true, "sign-ups: shows an error");
  mend();
  await owner.click("Try again", "button");
  await owner.see("Juma Mfano");
  check(true, "sign-ups: recovers on Try again");

  // ---- support sees the same as the owner
  const support = await open("support");
  await support.go("/admin/signups");
  await support.see("Juma Mfano");
  check((await support.run("document.body.innerText")).includes("255700000101"), "sign-ups: support sees names and numbers");

  // ---- viewer: counts only, in the page and on the wire, and nothing audited
  const before = await audits();
  const viewer = await open("viewer");
  await viewer.go("/admin/signups");
  await viewer.see("Your access level shows counts only");
  check(JSON.stringify(await counts(viewer)) === JSON.stringify([["Kahama", "2", "2", "1"], ["Moshi", "2", "1", "1"]]), "sign-ups: viewer sees the counts");
  await tab(viewer, "Senders");
  await viewer.see("Outside listed towns");
  const shown = await viewer.run("document.body.innerHTML");
  check(!PHONE.test(shown) && !/Juma|Zawadi|Rehema/.test(shown), "sign-ups: viewer sees no name or number on either tab");
  check((await audits()) === before, "sign-ups: a viewer's read isn't a contact view", await audits());
  const token = await viewer.run(`new Promise((ok) => { const r = indexedDB.open("firebaseLocalStorageDb"); r.onsuccess = () => { const all = r.result.transaction("firebaseLocalStorage").objectStore("firebaseLocalStorage").getAll(); all.onsuccess = () => ok(all.result.find((x) => x.value?.stsTokenManager)?.value.stsTokenManager.accessToken); }; })`);
  for (const path of ["rider-interest-overview", "interest-overview"]) {
    const raw = await (await fetch(`${API}/admin/delivery/${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: "{}" })).text();
    check(raw.includes('"byTown"') && !PHONE.test(raw) && !raw.includes('"rows"'), `sign-ups: the Worker sends a viewer no rows (${path})`, raw.slice(0, 200));
  }

  // ---- only the newest 500
  for (let i = 0; i < 500; i += 25) {
    await Promise.all(Array.from({ length: 25 }, (_, k) => rider(`bulk${i + k}`, `Mfano ${i + k}`, `25570001${String(i + k).padStart(4, "0")}`, "Kahama", false, false, "sw", 100 + i + k)));
  }
  await owner.click("Refresh", "button");
  await owner.see("Only the newest 500 of 504 are shown");
  check(true, "sign-ups: says when only the newest are shown");

  // ---- more records than the Worker reads (5,000): answered for it
  const huge = async ({ url, request, atResponse, answer }) => {
    if (atResponse || url.origin !== API || !url.pathname.endsWith("rider-interest-overview") || request.method !== "POST") return false;
    await answer(200, JSON.stringify({ people: 5000, truncated: true, total: 5000, byTown: [{ town: "Kahama", people: 5000, withMotorcycle: 1, withLicence: 1 }], rows: [] }));
    return true;
  };
  owner.hooks.push(huge);
  await owner.click("Refresh", "button");
  await owner.see("counts cover the newest only");
  check(true, "sign-ups: says when the counts are partial");
  owner.hooks.splice(owner.hooks.indexOf(huge), 1);

  // ---- empty
  await wipe();
  await owner.click("Refresh", "button");
  await owner.see("No riders have signed up yet");
  await tab(owner, "Senders");
  await owner.click("Refresh", "button");
  await owner.see("No senders have signed up yet");
  check(true, "sign-ups: empty states on both tabs");
}
