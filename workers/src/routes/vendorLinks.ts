/**
 * The page a vendor opens from the order SMS: app.sosika.co.tz/v/{token}
 * (Netlify proxies /v/* to this Worker, see public/_redirects).
 *
 *  - GET  /v/:token   show the order and the buttons. Never changes anything:
 *                     SMS apps and WhatsApp fetch links for previews.
 *  - POST /v/:token   action=accept|decline|ready (+ prepMinutes / reason),
 *                     then redirect back to the GET (post/redirect/get).
 *  - GET  /v/:token/o.gif  1x1 image the page embeds. Browsers load it, link
 *                     preview bots (which fetch only the HTML) don't, so it
 *                     marks a real open on the link doc (admin link metrics).
 *
 * Plain HTML forms, inline CSS, no JavaScript: it must work in Opera Mini on
 * a cheap phone over 3G. Swahili first. No login: the token is the key, it
 * only works for its one order and vendor, and it expires after 24 h.
 */
import { Hono, type Context } from "hono";
import type { Env, Variables } from "../lib/env";
import { dbFor } from "../lib/db";
import { HttpError } from "../lib/errors";
import { linkProblem, TOKEN_RE } from "../lib/vendorLinks";
import { transitionOrder, DECLINE_REASONS, type OrderStatus } from "../lib/orderMachine";
import { runSideEffects } from "../lib/orderSideEffects";
import { loadOrderSettings } from "../lib/orderSettings";
import { recordError } from "../lib/health";
import { foodSubtotal, vendorLines, type MenuInfo, type VendorLine } from "../lib/orderMessages";
import { eatTime, localPhone, shortCode, tzs } from "../lib/smsText";

type Doc = Record<string, unknown>;
type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

export const SUPPORT_PHONE = "0778 903 468";
export const PREP_CHOICES = [10, 20, 30] as const;

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

const toDate = (v: unknown): Date | null => {
  if (v instanceof Date) return v;
  const d = new Date(String(v ?? ""));
  return Number.isNaN(d.getTime()) ? null : d;
};

export interface PageView {
  token: string;
  orderId: string;
  status: string;
  vendorName: string;
  lines: VendorLine[];
  pickup: boolean;
  area: string;
  customerPhone: string;
  placedAt: Date | null;
  deadline: Date | null;
  readyBy: Date | null;
  declineReason: string;
  now: Date;
  /** One-off message after an action (from the redirect's ?m=). */
  flash?: string;
}

export const FLASH: Record<string, string> = {
  accepted: "Umekubali oda. Mteja ameambiwa. Ahsante!",
  declined: "Umekataa oda. Mteja ameambiwa.",
  ready: "Umeweka oda kuwa tayari.",
  moved: "Oda hii imeshabadilika (labda imejibiwa tayari au muda umekwisha).",
  invalid: "Chaguo si sahihi. Jaribu tena.",
  error: "Imeshindikana. Jaribu tena baada ya muda mfupi.",
};

const STYLE = `*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Roboto,Arial,sans-serif;background:#f6f6f4;color:#1a1a1a;line-height:1.4}
main{max-width:480px;margin:0 auto;padding:16px}h1{font-size:20px;margin:0 0 4px}.muted{color:#666;font-size:14px}
.card{background:#fff;border:1px solid #e4e4e0;border-radius:12px;padding:14px;margin:12px 0}
table{width:100%;border-collapse:collapse;font-size:15px}td{padding:4px 0;vertical-align:top}td.r{text-align:right;white-space:nowrap}
tr.t td{border-top:1px solid #e4e4e0;font-weight:700;padding-top:8px}
.btn{display:block;width:100%;padding:14px;margin:8px 0;border:0;border-radius:10px;font-size:17px;font-weight:700;cursor:pointer}
.ok{background:#1f7a3f;color:#fff}.no{background:#fff;color:#b42318;border:2px solid #b42318}.go{background:#1a1a1a;color:#fff}
.flash{background:#eaf5ee;border:1px solid #1f7a3f;border-radius:10px;padding:10px;margin:12px 0}
.warn{background:#fdf0ee;border-color:#b42318}.pill{display:inline-block;padding:2px 10px;border-radius:99px;font-size:13px;font-weight:700;background:#eee}
a{color:#1a56db}details summary{cursor:pointer;font-weight:700;color:#b42318;padding:8px 0}form{margin:0}`;

function shell(title: string, body: string, refreshSeconds?: number): string {
  return `<!doctype html><html lang="sw"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">${refreshSeconds ? `<meta http-equiv="refresh" content="${refreshSeconds}">` : ""}
<title>${esc(title)}</title><style>${STYLE}</style></head><body><main>${body}
<p class="muted">Msaada: <a href="tel:${SUPPORT_PHONE.replace(/\s/g, "")}">${SUPPORT_PHONE}</a> &middot; Sosika</p></main></body></html>`;
}

const STATUS_SW: Record<string, string> = {
  pending: "Inasubiri jibu lako",
  preparing: "Unaandaa",
  ready_for_pickup: "Iko tayari",
  out_for_delivery: "Iko njiani",
  delivered: "Imefika",
  declined: "Umekataa",
  expired: "Muda umekwisha",
  cancelled: "Imefutwa",
};

const REASON_LABEL: Record<string, string> = { sold_out: "Chakula kimeisha", closed: "Tumefunga", other: "Sababu nyingine" };

export function renderOrderPage(v: PageView): string {
  const code = shortCode(v.orderId);
  const minsAgo = v.placedAt ? Math.max(0, Math.round((v.now.getTime() - v.placedAt.getTime()) / 60000)) : null;
  const minsLeft = v.deadline ? Math.max(0, Math.ceil((v.deadline.getTime() - v.now.getTime()) / 60000)) : null;
  const action = `/v/${esc(v.token)}`;

  const rows = v.lines
    .map((l) => `<tr><td>${l.qty}&times; ${esc(l.name)}</td><td class="r">${esc(tzs(l.qty * l.price))}</td></tr>`)
    .join("");

  let actions = "";
  if (v.status === "pending") {
    actions = `<div class="card"><strong>Kubali oda</strong><div class="muted">Itakuwa tayari baada ya:</div>
${PREP_CHOICES.map(
  (m) => `<form method="post" action="${action}"><input type="hidden" name="action" value="accept"><input type="hidden" name="prepMinutes" value="${m}"><button class="btn ok" type="submit">Kubali &middot; dakika ${m}</button></form>`
).join("")}
<details><summary>Kataa oda</summary>
${DECLINE_REASONS.map(
  (r) => `<form method="post" action="${action}"><input type="hidden" name="action" value="decline"><input type="hidden" name="reason" value="${r}"><button class="btn no" type="submit">${esc(REASON_LABEL[r])}</button></form>`
).join("")}
</details></div>`;
  } else if (v.status === "preparing") {
    actions = `<div class="card">Umekubali.${v.readyBy ? ` Iwe tayari kabla ya <strong>${eatTime(v.readyBy)}</strong>.` : ""}
<form method="post" action="${action}"><input type="hidden" name="action" value="ready"><button class="btn go" type="submit">Chakula kiko tayari</button></form></div>`;
  } else if (v.status === "expired") {
    actions = `<div class="flash warn">Muda wa kujibu umekwisha, oda imefutwa na mteja ameambiwa. Ukihitaji msaada piga ${SUPPORT_PHONE}.</div>`;
  } else if (v.status === "declined" && v.declineReason) {
    actions = `<div class="card muted">Sababu: ${esc(REASON_LABEL[v.declineReason] || v.declineReason)}</div>`;
  }

  const body = `<h1>Oda #${esc(code)}</h1>
<div class="muted">${esc(v.vendorName)}${minsAgo !== null ? ` &middot; dakika ${minsAgo} zilizopita` : ""}</div>
${v.flash ? `<div class="flash">${esc(v.flash)}</div>` : ""}
<p><span class="pill">${esc(STATUS_SW[v.status] || v.status)}</span>${
    v.status === "pending" && minsLeft !== null ? ` <strong>Jibu ndani ya dakika ${minsLeft}</strong>` : ""
  }</p>
<div class="card"><table>${rows}<tr class="t"><td>Chakula</td><td class="r">${esc(tzs(foodSubtotal(v.lines)))}</td></tr></table></div>
<div class="card">${v.pickup ? "Mteja atakuja kuchukua" : `Delivery${v.area ? `: ${esc(v.area)}` : ""}`}<br>
Mteja: <a href="tel:${esc(v.customerPhone)}">${esc(v.customerPhone)}</a></div>
${actions}
<img src="/v/${esc(v.token)}/o.gif" width="1" height="1" alt="">`;
  return shell(`Oda #${code}`, body, v.status === "pending" ? 60 : undefined);
}

export function renderProblemPage(kind: "not-found" | "expired" | "error"): string {
  const text = {
    "not-found": "Link hii haipo au si sahihi. Angalia SMS uliyopokea.",
    expired: "Link hii imeshapitwa na muda.",
    error: "Imeshindikana kufungua oda. Jaribu tena baada ya muda mfupi.",
  }[kind];
  return shell("Sosika", `<h1>Sosika</h1><div class="flash warn">${text}</div>`);
}

const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

function html(c: Ctx, body: string, status = 200) {
  return c.html(body, status as 200, SECURITY_HEADERS);
}

async function loadLink(c: Ctx, token: string) {
  // A malformed token never reaches Firestore.
  if (!TOKEN_RE.test(token)) return { db: null, link: null, problem: "not-found" as const };
  const db = dbFor(c.env);
  const link = await db.getDoc<Doc>(`vendor_links/${token}`);
  const problem = linkProblem(link, new Date());
  return { db, link: link as { orderId: string; vendorId: string; actedAt?: unknown } | null, problem };
}

type LinkTxDb = {
  runTransaction<T>(fn: (tx: { get(p: string): Promise<Doc | null>; set(p: string, d: Doc): void }) => Promise<T>): Promise<T>;
};

/**
 * Marks a real open of a link: firstOpenedAt (once), lastOpenedAt, opens.
 * At most one write a minute per link (auto-refresh on pending pages is
 * every 60 s). Returns whether it wrote. Exported for tests.
 */
export async function recordLinkOpen(db: LinkTxDb, token: string, now: Date): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const path = `vendor_links/${token}`;
    const link = await tx.get(path);
    if (!link) return false;
    const last = toDate(link.lastOpenedAt);
    if (last && now.getTime() - last.getTime() < 60_000) return false;
    tx.set(path, { lastOpenedAt: now, opens: (Number(link.opens) || 0) + 1, ...(link.firstOpenedAt ? {} : { firstOpenedAt: now }) });
    return true;
  });
}

// 1x1 transparent GIF.
const PIXEL = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"), (ch) => ch.charCodeAt(0));

export const vendorLinkRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

vendorLinkRoutes.get("/v/:token/o.gif", async (c) => {
  const token = c.req.param("token");
  if (TOKEN_RE.test(token)) {
    await recordLinkOpen(dbFor(c.env), token, new Date()).catch((e) => console.warn("[vendorLink] open record failed:", e));
  }
  return new Response(PIXEL, {
    headers: { "Content-Type": "image/gif", "Cache-Control": "no-store, max-age=0", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" },
  });
});

vendorLinkRoutes.get("/v/:token", async (c) => {
  const token = c.req.param("token");
  try {
    const { db, link, problem } = await loadLink(c, token);
    if (problem) return html(c, renderProblemPage(problem), 404);

    const [order, vendor] = await db!.batchGet([`orders/${link!.orderId}`, `vendors/${link!.vendorId}`]);
    if (!order) return html(c, renderProblemPage("not-found"), 404);

    const cart = (Array.isArray(order.cart) ? order.cart : []) as Doc[];
    const itemIds = [...new Set(cart.map((i) => String(i.id || "")).filter((id) => /^[A-Za-z0-9_-]{1,100}$/.test(id)))];
    const items = await db!.batchGet(itemIds.map((id) => `menuItems/${id}`));
    const menu = new Map<string, MenuInfo>(itemIds.map((id, i) => [id, { name: String(items[i]?.name ?? "").slice(0, 60), price: Number(items[i]?.price) || 0 }]));

    const flashKey = c.req.query("m") || "";
    return html(
      c,
      renderOrderPage({
        token,
        orderId: link!.orderId,
        status: String(order.status ?? ""),
        vendorName: String(vendor?.name || order.vendor_name || "").slice(0, 60),
        lines: vendorLines(order, link!.vendorId, menu),
        pickup: order.deliveryOption === "pickup",
        area: String(order.displayLocation ?? "").slice(0, 80),
        customerPhone: localPhone(String(order.phone ?? "")),
        placedAt: toDate(order.timestamp),
        deadline: toDate(order.vendorDeadlineAt),
        readyBy: toDate(order.readyBy),
        declineReason: String(order.declineReason ?? ""),
        now: new Date(),
        flash: FLASH[flashKey],
      })
    );
  } catch (e) {
    console.error("[vendorLink] GET failed:", e);
    await recordError(c.env, "vendor_link_get");
    return html(c, renderProblemPage("error"), 500);
  }
});

/** Form action -> state-machine move. Exported for tests. */
export function parseAction(form: Record<string, unknown>): { to: OrderStatus; prepMinutes?: number; reason?: string; flash: string } | null {
  switch (form.action) {
    case "accept": {
      const prep = Number(form.prepMinutes);
      return (PREP_CHOICES as readonly number[]).includes(prep) ? { to: "preparing", prepMinutes: prep, flash: "accepted" } : null;
    }
    case "decline": {
      const reason = String(form.reason ?? "");
      return (DECLINE_REASONS as readonly string[]).includes(reason) ? { to: "declined", reason, flash: "declined" } : null;
    }
    case "ready":
      return { to: "ready_for_pickup", flash: "ready" };
    default:
      return null;
  }
}

vendorLinkRoutes.post("/v/:token", async (c) => {
  const token = c.req.param("token");
  const back = (m: string) => c.redirect(`/v/${encodeURIComponent(token)}?m=${m}`, 303);
  try {
    const { db, link, problem } = await loadLink(c, token);
    if (problem) return html(c, renderProblemPage(problem), 404);

    const parsed = parseAction(await c.req.parseBody());
    if (!parsed) return back("invalid");

    let result;
    try {
      result = await transitionOrder(
        db!,
        link!.orderId,
        parsed.to,
        { kind: "vendor_link", vendorId: link!.vendorId },
        { prepMinutes: parsed.prepMinutes, reason: parsed.reason }
      );
    } catch (e) {
      if (e instanceof HttpError && (e.status === 409 || e.status === 403)) return back("moved");
      throw e;
    }
    // Link metrics: when the vendor first acted through this link, and how.
    await db!
      .patchDoc(`vendor_links/${token}`, { lastActedAt: result.at, ...(link!.actedAt ? {} : { actedAt: result.at, action: parsed.to }) })
      .catch((e) => console.warn("[vendorLink] act record failed:", e));
    const settings = await loadOrderSettings(db!);
    c.executionCtx.waitUntil(runSideEffects(c.env, db!, result, { smsEnabled: settings.linksEnabled, expireMin: settings.timeouts.expireMin }));
    return back(parsed.flash);
  } catch (e) {
    console.error("[vendorLink] POST failed:", e);
    await recordError(c.env, "vendor_link_post");
    return back("error");
  }
});
