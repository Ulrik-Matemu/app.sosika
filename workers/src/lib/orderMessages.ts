/**
 * SMS texts for the vendor-link order flow (V1). Pure functions; every
 * output is GSM-7 so it bills at 160 characters per segment (see smsText.ts).
 * The wording lives in lib/smsCatalog.ts (default templates); each function
 * here builds the variable values and renders, with an optional `tpl` the admin
 * console can override (lib/smsConfig.ts). Variable values never take text from
 * the client except through cleanLine.
 *
 * Item names and prices come from menuItems docs (`menu`), never the client's
 * cart copy, so no client-chosen text reaches a vendor's phone except the
 * capped delivery-area label and the vendor name the order carries.
 */
import { cleanLine, itemsLine, localPhone, shortCode, tzs } from "./smsText";
import { DEFAULT_TEMPLATES, renderTemplate } from "./smsCatalog";

type Doc = Record<string, unknown>;

export interface MenuInfo {
  name: string;
  price: number;
}

export interface VendorLine {
  name: string;
  qty: number;
  price: number;
}

/** This vendor's lines of the order, named and priced from the menu (cart price as fallback). */
export function vendorLines(order: Doc, vendorId: string, menu: Map<string, MenuInfo>): VendorLine[] {
  const cart = (Array.isArray(order.cart) ? order.cart : []) as Doc[];
  const vendorIds = Array.isArray(order.vendor_ids) ? (order.vendor_ids as unknown[]).map(String) : [];
  const own = cart.filter((i) => String(i.vendor_id ?? "") === vendorId);
  // Older single-vendor orders may lack vendor_id on items; then the whole cart is theirs.
  const lines = own.length > 0 ? own : vendorIds.length === 1 && vendorIds[0] === vendorId ? cart : [];
  return lines.map((i) => {
    const m = menu.get(String(i.id ?? ""));
    const qty = Math.min(99, Math.max(1, Math.round(Number(i.quantity) || 1)));
    const price = m && m.price > 0 ? m.price : Math.max(0, Number(i.price) || 0);
    return { name: m?.name || "item", qty, price };
  });
}

export const foodSubtotal = (lines: VendorLine[]) => lines.reduce((n, l) => n + l.qty * l.price, 0);

export const isPickup = (order: Doc) => order.deliveryOption === "pickup";

const customerLocal = (order: Doc) => localPhone(String(order.phone ?? ""));

const vendorName = (order: Doc, fallback = "Mgahawa") => cleanLine(order.vendor_name, 40) || fallback;

const render = (id: string, vars: Record<string, string | number>, tpl?: string) => renderTemplate(tpl ?? DEFAULT_TEMPLATES[id], vars);

/**
 * Vendor, new order. Aim: one segment.
 *   Oda mpya #A7K2Q
 *   2x Chips Mayai, 1x Soda
 *   Chakula TZS 9,000, Delivery
 *   Mteja 0712345678
 *   Jibu: https://app.sosika.co.tz/v/Xk3fP9qL2a
 */
export function vendorPlacedSms(orderId: string, order: Doc, lines: VendorLine[], link: string, tpl?: string): string {
  return render(
    "placed.vendor.links",
    {
      code: shortCode(orderId),
      items: itemsLine(lines, 45),
      food: tzs(foodSubtotal(lines)),
      mode: isPickup(order) ? "Mteja atachukua" : "Delivery",
      customerPhone: customerLocal(order),
      link,
    },
    tpl
  );
}

export function vendorReminderSms(orderId: string, link: string, tpl?: string): string {
  return render("vendor_remind.vendor", { code: shortCode(orderId), link }, tpl);
}

/** Ops, vendor hasn't answered after N minutes. */
export function opsAlertSms(orderId: string, order: Doc, vendorPhone: string, minutes: number, link: string, tpl?: string): string {
  const phone = vendorPhone ? `Simu ${localPhone(vendorPhone)}` : "HAKUNA SIMU YA VENDOR";
  return render("ops_alert.ops", { code: shortCode(orderId), vendor: vendorName(order, "Vendor"), minutes, phone, link }, tpl);
}

/** Ops line appended to the placed notice for a vendor with no phone on file. */
export function opsNoPhoneLine(vendor: string, link: string): string {
  return `HAKUNA SIMU: ${cleanLine(vendor, 40)}. Jibu: ${link}`;
}

export function customerAcceptedSms(orderId: string, order: Doc, prepMinutes: number, tpl?: string): string {
  const when = isPickup(order) ? `Unaweza kuichukua baada ya dk ~${prepMinutes}.` : `Itakuwa tayari baada ya dk ~${prepMinutes}.`;
  return render("accepted.customer", { vendor: vendorName(order), code: shortCode(orderId), when }, tpl);
}

const REASON_SW: Record<string, string> = { sold_out: "chakula kimeisha", closed: "wamefunga kwa sasa" };

export function customerDeclinedSms(orderId: string, order: Doc, reason: string, tpl?: string): string {
  const why = REASON_SW[reason] ? ` (${REASON_SW[reason]})` : "";
  return render("declined.customer", { vendor: vendorName(order), code: shortCode(orderId), why }, tpl);
}

export function customerExpiredSms(orderId: string, order: Doc, tpl?: string): string {
  return render("expired.customer", { vendor: vendorName(order), code: shortCode(orderId) }, tpl);
}

export function opsExpiredSms(orderId: string, order: Doc, minutes: number, tpl?: string): string {
  return render("expired.ops", { code: shortCode(orderId), vendor: vendorName(order, "Vendor"), minutes, customerPhone: customerLocal(order) }, tpl);
}

/** Ops, SendAfrica reported the vendor's new-order SMS as not delivered. */
export function opsVendorSmsFailedSms(orderId: string, order: Doc, vendorPhone: string, link: string, tpl?: string): string {
  const phone = vendorPhone ? `Piga ${localPhone(vendorPhone)}` : "HAKUNA SIMU YA VENDOR";
  return render("vendor_sms_failed.ops", { code: shortCode(orderId), vendor: vendorName(order, "Vendor"), phone, reply: link ? `\nJibu kwa niaba: ${link}` : "" }, tpl);
}

// Customer status updates that had no SMS before (off until the owner turns them on).

export function customerReadySms(orderId: string, order: Doc, tpl?: string): string {
  const next = isPickup(order) ? "Unaweza kuichukua sasa." : "Itaelekea kwako hivi karibuni.";
  return render("ready.customer", { code: shortCode(orderId), vendor: vendorName(order), next }, tpl);
}

export function customerOutSms(orderId: string, tpl?: string): string {
  return render("out_for_delivery.customer", { code: shortCode(orderId) }, tpl);
}

export function customerDeliveredSms(orderId: string, tpl?: string): string {
  return render("delivered.customer", { code: shortCode(orderId) }, tpl);
}

export function customerCancelledSms(orderId: string, tpl?: string): string {
  return render("cancelled.customer", { code: shortCode(orderId) }, tpl);
}
