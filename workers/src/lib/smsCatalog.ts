/**
 * Every SMS Sosika can send, as data: who gets it, when, which `{{variables}}`
 * its text may use, and the default text. The admin console edits routing and
 * wording on top of this (lib/smsConfig.ts); this file is the single source of
 * truth for what exists, so the UI never mirrors it by hand.
 *
 * Defaults reproduce the previous hardcoded messages byte for byte
 * (lib/orderMessages.ts and routes/orderNotifications.ts build the variable
 * values with the same helpers as before; tests pin the output).
 *
 * Safety: an admin-edited template is still composed on the server. Variables
 * are filled from order data by the code that calls renderTemplate (client text
 * is cleaned there), templates may only use their entry's listed variables,
 * and the stored text must be GSM-7 (billing: 160 chars per segment).
 */
import { isGsm7, smsSegments } from "./smsText";

/** ops maps to the legacy "admin" role/bucket in sms_messages, so history doesn't split. */
export type SmsRole = "customer" | "vendor" | "ops" | "rider";

export interface CatalogVar {
  name: string;
  hint: string;
  /** Example value for previews and test sends. */
  sample: string;
}

export interface CatalogEntry {
  /** Stable id, `<event>.<role>[.<variant>]`. Config is keyed by it. */
  id: string;
  event: string;
  role: SmsRole;
  label: string;
  /** When it goes out, in plain words, shown in the console. */
  trigger: string;
  /** Idempotency / metrics key (unchanged from before the catalog). */
  key: string;
  vars: CatalogVar[];
  /** Variables the text must contain (e.g. the reply link vendors need). */
  required: string[];
  default: string;
  /** New events ship off, so nothing changes until the owner turns them on. */
  defaultEnabled: boolean;
  /** false = no send site yet (rider dispatch isn't merged). Editable, test-sendable, inert. */
  wired: boolean;
  /** Aim for this many segments; the editor warns above it. */
  targetSegments: number;
}

const v = (name: string, hint: string, sample: string): CatalogVar => ({ name, hint, sample });

const CODE = v("code", "Short order code, e.g. A7K2Q", "A7K2Q");
const VENDOR = v("vendor", "Vendor name", "Mama Pilau");
const TOTAL = v("total", "Order total", "TZS 11,500");
const ORDER_ID = v("orderId", "Full order id", "kT3xP9qL2aB7");
const AREA = v("area", "Delivery area", "Njiro, Arusha");
const CUSTOMER_PHONE = v("customerPhone", "Customer phone", "0712345678");
const LINK = v("link", "The vendor's reply link", "https://app.sosika.co.tz/v/Xk3fP9qL2a");
const MINUTES = v("minutes", "Minutes waited", "6");

const entry = (e: Omit<CatalogEntry, "required" | "defaultEnabled" | "wired" | "targetSegments"> & Partial<CatalogEntry>): CatalogEntry => ({
  required: [],
  defaultEnabled: true,
  wired: true,
  targetSegments: 1,
  ...e,
});

export const CATALOG: CatalogEntry[] = [
  // ---- order placed ------------------------------------------------------
  entry({
    id: "placed.ops",
    event: "placed",
    role: "ops",
    label: "New order notice",
    trigger: "Every new order.",
    key: "placed",
    targetSegments: 3,
    vars: [
      v("title", "Heading (changes for Friday Biryani)", "New Sosika Order!"),
      v("orderRef", "Order id, with the short code when vendor links are on", "kT3xP9qL2aB7 (#A7K2Q)"),
      v("vendors", "Vendor name(s)", "Mama Pilau"),
      v("items", "Items ordered", "2x Chips Mayai, 1x Soda"),
      TOTAL,
      CUSTOMER_PHONE,
      AREA,
      v("extra", "Warning lines (e.g. a vendor with no phone); empty normally", ""),
    ],
    default:
      "{{title}}\nOrder ID: {{orderRef}}\nVendor: {{vendors}}\nItems: {{items}}\nTotal: {{total}}\nCustomer: +{{customerPhone}}\nLocation: {{area}}{{extra}}",
  }),
  entry({
    id: "placed.customer.links",
    event: "placed",
    role: "customer",
    label: "Order sent (vendor links on)",
    trigger: "Right after checkout, when vendor links are on.",
    key: "placed",
    vars: [CODE, v("vendors", "Vendor name(s)", "Mama Pilau"), TOTAL],
    default: "Habari! Oda yako ya Sosika #{{code}} imetumwa kwa {{vendors}}.\nJumla: {{total}}\nTutakujulisha kwa SMS wakiithibitisha. Ahsante!",
  }),
  entry({
    id: "placed.customer.legacy",
    event: "placed",
    role: "customer",
    label: "Order received (vendor links off)",
    trigger: "Right after checkout, when vendor links are off.",
    key: "placed",
    targetSegments: 2,
    vars: [ORDER_ID, TOTAL],
    default: "Habari! Oda yako ya Sosika imepokelewa kwa ufanisi.\nOda ID: {{orderId}}\nJumla: {{total}}\nTunakujulisha punde itakapothibitishwa. Ahsante!",
  }),
  entry({
    id: "placed.customer.biryani",
    event: "placed",
    role: "customer",
    label: "Friday Biryani order received",
    trigger: "Right after a Friday Biryani order.",
    key: "placed",
    targetSegments: 2,
    vars: [ORDER_ID, TOTAL],
    default: "Habari! Oda yako ya Friday Biryani imepokelewa kwa ufanisi.\nOda ID: {{orderId}}\nJumla: {{total}}\nTunaiandaa sasa hivi. Ahsante!",
  }),
  entry({
    id: "placed.customer.biryani_pre",
    event: "placed",
    role: "customer",
    label: "Friday Biryani pre-order received",
    trigger: "Right after a Friday Biryani pre-order.",
    key: "placed",
    targetSegments: 2,
    vars: [ORDER_ID, TOTAL, v("date", "Delivery date", "2026-12-04")],
    default: "Habari! Pre-order yako ya Friday Biryani imepokelewa kwa ufanisi.\nOda ID: {{orderId}}\nJumla: {{total}}\nSiku ya Delivery: Ijumaa ({{date}}). Ahsante!",
  }),
  entry({
    id: "placed.vendor.links",
    event: "placed",
    role: "vendor",
    label: "New order with reply link",
    trigger: "Every new order, to each vendor on it, when vendor links are on.",
    key: "placed",
    required: ["link"],
    vars: [CODE, v("items", "This vendor's items", "2x Chips Mayai, 1x Soda"), v("food", "Food subtotal for this vendor", "TZS 9,000"), v("mode", "Delivery or pickup", "Delivery"), CUSTOMER_PHONE, LINK],
    default: "Oda mpya #{{code}}\n{{items}}\nChakula {{food}}, {{mode}}\nMteja {{customerPhone}}\nJibu: {{link}}",
  }),
  entry({
    id: "placed.vendor.legacy",
    event: "placed",
    role: "vendor",
    label: "New order (vendor links off)",
    trigger: "Every new order, to premium / SMS-plan vendors, when vendor links are off.",
    key: "placed",
    targetSegments: 3,
    vars: [VENDOR, ORDER_ID, v("items", "This vendor's items", "2x Chips Mayai"), TOTAL, CUSTOMER_PHONE, AREA],
    default: "Sosika: {{vendor}} unayo Oda Mpya!\nOda: {{orderId}}\nBidhaa: {{items}}\nJumla: {{total}}\nMteja: +{{customerPhone}}\nMahali: {{area}}\nFungua Sosika Console kuthibitisha.",
  }),

  // ---- vendor chase ------------------------------------------------------
  entry({
    id: "vendor_remind.vendor",
    event: "vendor_remind",
    role: "vendor",
    label: "Reminder to answer",
    trigger: "The vendor hasn't answered after the reminder time(s) set under Timing.",
    key: "vendor_remind",
    required: ["link"],
    vars: [CODE, LINK],
    default: "Ukumbusho: oda #{{code}} bado inasubiri jibu lako.\nJibu: {{link}}",
  }),
  entry({
    id: "ops_alert.ops",
    event: "ops_alert",
    role: "ops",
    label: "Vendor not answering",
    trigger: "The vendor still hasn't answered at the ops-alert time.",
    key: "ops_alert",
    targetSegments: 2,
    required: ["link"],
    vars: [CODE, VENDOR, MINUTES, v("phone", "Vendor phone line (or a no-phone warning)", "Simu 0712345678"), LINK],
    default: "#{{code}}: {{vendor}} hajajibu dk {{minutes}}. {{phone}}.\nJibu kwa niaba: {{link}}",
  }),
  entry({
    id: "vendor_sms_failed.ops",
    event: "vendor_sms_failed",
    role: "ops",
    label: "Vendor SMS not delivered",
    trigger: "SendAfrica reports the vendor's new-order SMS as undelivered and the order is still pending.",
    key: "ops_vsms_failed",
    targetSegments: 2,
    vars: [CODE, VENDOR, v("phone", "Vendor phone line (or a no-phone warning)", "Piga 0712345678"), v("reply", "Reply-for-vendor line with link, or empty", "\nJibu kwa niaba: https://app.sosika.co.tz/v/Xk3fP9qL2a")],
    default: "#{{code}}: SMS kwa {{vendor}} HAIKUFIKA. {{phone}}.{{reply}}",
  }),

  // ---- order status, to the customer -------------------------------------
  entry({
    id: "accepted.customer",
    event: "accepted",
    role: "customer",
    label: "Vendor accepted",
    trigger: "The vendor accepts the order (vendor links on).",
    key: "cust_accepted",
    vars: [VENDOR, CODE, v("when", "Prep-time sentence (pickup or delivery wording)", "Itakuwa tayari baada ya dk ~20.")],
    default: "Sosika: {{vendor}} amethibitisha oda yako #{{code}}. {{when}} Ahsante!",
  }),
  entry({
    id: "declined.customer",
    event: "declined",
    role: "customer",
    label: "Vendor declined",
    trigger: "The vendor declines the order (vendor links on).",
    key: "cust_declined",
    targetSegments: 2,
    vars: [VENDOR, CODE, v("why", "Reason in brackets, or empty", " (chakula kimeisha)")],
    default: "Samahani, {{vendor}} hawezi kupokea oda yako #{{code}}{{why}}. Hutatozwa chochote. Jaribu mgahawa mwingine kwenye Sosika.",
  }),
  entry({
    id: "expired.customer",
    event: "expired",
    role: "customer",
    label: "Vendor didn't answer (expired)",
    trigger: "The order expires because the vendor never answered (vendor links on).",
    key: "cust_expired",
    targetSegments: 2,
    vars: [VENDOR, CODE],
    default: "Samahani, {{vendor}} hakujibu kwa wakati, oda yako #{{code}} imefutwa. Hutatozwa chochote. Jaribu tena kwenye Sosika.",
  }),
  entry({
    id: "expired.ops",
    event: "expired",
    role: "ops",
    label: "Order expired",
    trigger: "The order expires because the vendor never answered (vendor links on).",
    key: "ops_expired",
    vars: [CODE, VENDOR, MINUTES, CUSTOMER_PHONE],
    default: "#{{code}} imefutwa: {{vendor}} hakujibu dk {{minutes}}. Mteja {{customerPhone}} ameambiwa.",
  }),
  entry({
    id: "ready.customer",
    event: "ready",
    role: "customer",
    label: "Order ready",
    trigger: "The order is marked ready.",
    key: "cust_ready",
    defaultEnabled: false,
    vars: [CODE, VENDOR, v("next", "Pickup or delivery sentence", "Itaelekea kwako hivi karibuni.")],
    default: "Sosika: oda yako #{{code}} kutoka {{vendor}} iko tayari. {{next}}",
  }),
  entry({
    id: "out_for_delivery.customer",
    event: "out_for_delivery",
    role: "customer",
    label: "On the way",
    trigger: "A rider picks up the order and heads to the customer.",
    key: "cust_out",
    defaultEnabled: false,
    vars: [CODE],
    default: "Sosika: oda yako #{{code}} iko njiani kuja kwako. Jiandae kuipokea.",
  }),
  entry({
    id: "delivered.customer",
    event: "delivered",
    role: "customer",
    label: "Delivered",
    trigger: "The order is marked delivered.",
    key: "cust_delivered",
    defaultEnabled: false,
    vars: [CODE],
    default: "Sosika: oda yako #{{code}} imefika. Ahsante kwa kuagiza, karibu tena!",
  }),
  entry({
    id: "cancelled.customer",
    event: "cancelled",
    role: "customer",
    label: "Cancelled by Sosika",
    trigger: "An admin cancels the order.",
    key: "cust_cancelled",
    defaultEnabled: false,
    targetSegments: 2,
    vars: [CODE],
    default: "Samahani, oda yako #{{code}} imefutwa. Hutatozwa chochote. Tupigie ukihitaji msaada.",
  }),
  entry({
    id: "delivery_code.customer",
    event: "delivery_code",
    role: "customer",
    label: "Handover code",
    trigger: "The customer taps 'send me my code' during a delivery.",
    key: "delivery_code",
    targetSegments: 2,
    required: ["deliveryCode"],
    vars: [v("deliveryCode", "The handover code", "4821"), v("orderRef", "Last 6 characters of the order id", "9qL2aB")],
    default: "Sosika: Namba ya kuthibitisha oda yako ni {{deliveryCode}}. Mpe rider wako AKIFIKA tu. Oda: {{orderRef}}",
  }),

  // ---- system ------------------------------------------------------------
  entry({
    id: "low_balance.ops",
    event: "low_balance",
    role: "ops",
    label: "SMS balance low",
    trigger: "Once a day when the SendAfrica balance is under the alert threshold.",
    key: "low_balance",
    targetSegments: 2,
    vars: [v("balance", "Current balance", "120"), v("min", "Alert threshold", "200")],
    default: "Sosika: salio la SMS (SendAfrica) ni {{balance}}, chini ya {{min}}. Ongeza salio ili SMS za oda ziendelee.",
  }),

  // ---- riders (inert until rider dispatch is merged) ---------------------
  entry({
    id: "rider_job_available.rider",
    event: "rider_job_available",
    role: "rider",
    label: "Job available nearby",
    trigger: "A new order is waiting for a rider (approved, online riders near the vendor).",
    key: "rider_job",
    defaultEnabled: false,
    wired: false,
    vars: [CODE, VENDOR, AREA],
    default: "Sosika: oda mpya #{{code}} kutoka {{vendor}} hadi {{area}}. Fungua app kuikubali.",
  }),
  entry({
    id: "rider_assigned.rider",
    event: "rider_assigned",
    role: "rider",
    label: "Order assigned",
    trigger: "A rider is given an order.",
    key: "rider_assigned",
    defaultEnabled: false,
    wired: false,
    vars: [CODE, VENDOR, AREA],
    default: "Sosika: umepewa oda #{{code}} kutoka {{vendor}}. Eneo: {{area}}.",
  }),
  entry({
    id: "rider_approved.rider",
    event: "rider_approved",
    role: "rider",
    label: "Application approved",
    trigger: "An admin approves a rider's application.",
    key: "rider_approved",
    vars: [],
    default: "Sosika: akaunti yako ya rider imekubaliwa. Karibu! Fungua app uanze kazi.",
  }),
  entry({
    id: "rider_rejected.rider",
    event: "rider_rejected",
    role: "rider",
    label: "Application not approved",
    trigger: "An admin rejects a rider's application.",
    key: "rider_rejected",
    targetSegments: 2,
    vars: [v("reason", "The admin's note in brackets, or empty", " (picha ya NIDA haisomeki)")],
    default: "Sosika: ombi lako la rider halikukubaliwa{{reason}}. Wasiliana nasi kwa msaada.",
  }),
  entry({
    id: "rider_resubmit.rider",
    event: "rider_resubmit",
    role: "rider",
    label: "Asked to resubmit documents",
    trigger: "An admin asks a rider to fix or re-upload their documents.",
    key: "rider_resubmit",
    targetSegments: 2,
    vars: [v("reason", "The admin's note in brackets, or empty", " (picha ya NIDA haisomeki)")],
    default: "Sosika: tafadhali tuma tena nyaraka zako za rider{{reason}}. Fungua app kuendelea.",
  }),
];

export const CATALOG_BY_ID = new Map(CATALOG.map((e) => [e.id, e] as const));

export const DEFAULT_TEMPLATES: Record<string, string> = Object.fromEntries(CATALOG.map((e) => [e.id, e.default]));

const VAR_RE = /\{\{(\w+)\}\}/g;
export const MAX_TEMPLATE_LENGTH = 600;

/** Fills `{{name}}` from `vars`; a missing variable renders as empty. Pure. */
export function renderTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(VAR_RE, (_, name: string) => (name in vars ? String(vars[name]) : ""));
}

export interface TemplateCheck {
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** Segments of the text rendered with the sample values (a typical message, not a promise). */
  segments: number;
  preview: string;
}

/** Checks an admin-written template against its catalog entry. Pure. */
export function validateTemplate(entry: CatalogEntry, text: string): TemplateCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const allowed = new Set(entry.vars.map((x) => x.name));
  const sample = Object.fromEntries(entry.vars.map((x) => [x.name, x.sample]));

  if (typeof text !== "string" || text.trim() === "") errors.push("The text can't be empty.");
  const t = typeof text === "string" ? text : "";
  if (t.length > MAX_TEMPLATE_LENGTH) errors.push(`Keep it under ${MAX_TEMPLATE_LENGTH} characters.`);

  const used = new Set<string>();
  for (const m of t.matchAll(VAR_RE)) used.add(m[1]);
  for (const name of used) if (!allowed.has(name)) errors.push(`{{${name}}} isn't available here. Use: ${[...allowed].map((n) => `{{${n}}}`).join(", ") || "no variables"}.`);
  const stray = t.replace(VAR_RE, "");
  if (stray.includes("{{") || stray.includes("}}")) errors.push("There's a broken {{variable}}: check the braces.");
  for (const name of entry.required) if (!used.has(name)) errors.push(`It must include {{${name}}}.`);

  const preview = renderTemplate(t, sample);
  if (!isGsm7(t)) errors.push("It contains characters outside the standard SMS alphabet (accents, emoji, curly quotes). They'd make each SMS cost far more.");
  const segments = smsSegments(preview);
  if (errors.length === 0 && segments > entry.targetSegments) warnings.push(`A typical message is ${segments} SMS parts; this one is meant to fit in ${entry.targetSegments}. Each part costs a credit.`);
  return { ok: errors.length === 0, errors, warnings, segments, preview };
}
