/**
 * SMS templates for the vendor-link order flow (V1). Pure functions; every
 * output is GSM-7 so it bills at 160 characters per segment (see smsText.ts).
 *
 * Item names and prices come from menuItems docs (`menu`), never the client's
 * cart copy, so no client-chosen text reaches a vendor's phone except the
 * capped delivery-area label and the vendor name the order carries.
 */
import { cleanLine, itemsLine, localPhone, shortCode, tzs } from "./smsText";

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

/**
 * Vendor, new order. Aim: one segment.
 *   Oda mpya #A7K2Q
 *   2x Chips Mayai, 1x Soda
 *   Chakula TZS 9,000, Delivery
 *   Mteja 0712345678
 *   Jibu: https://app.sosika.co.tz/v/Xk3fP9qL2a
 */
export function vendorPlacedSms(orderId: string, order: Doc, lines: VendorLine[], link: string): string {
  const mode = isPickup(order) ? "Mteja atachukua" : "Delivery";
  return [
    `Oda mpya #${shortCode(orderId)}`,
    itemsLine(lines, 45),
    `Chakula ${tzs(foodSubtotal(lines))}, ${mode}`,
    `Mteja ${customerLocal(order)}`,
    `Jibu: ${link}`,
  ].join("\n");
}

export function vendorReminderSms(orderId: string, link: string): string {
  return `Ukumbusho: oda #${shortCode(orderId)} bado inasubiri jibu lako.\nJibu: ${link}`;
}

/** Ops, vendor hasn't answered after N minutes. */
export function opsAlertSms(orderId: string, order: Doc, vendorPhone: string, minutes: number, link: string): string {
  const phone = vendorPhone ? `Simu ${localPhone(vendorPhone)}` : "HAKUNA SIMU YA VENDOR";
  return `#${shortCode(orderId)}: ${vendorName(order, "Vendor")} hajajibu dk ${minutes}. ${phone}.\nJibu kwa niaba: ${link}`;
}

/** Ops line appended to the placed notice for a vendor with no phone on file. */
export function opsNoPhoneLine(vendor: string, link: string): string {
  return `HAKUNA SIMU: ${cleanLine(vendor, 40)}. Jibu: ${link}`;
}

export function customerAcceptedSms(orderId: string, order: Doc, prepMinutes: number): string {
  const when = isPickup(order) ? `Unaweza kuichukua baada ya dk ~${prepMinutes}.` : `Itakuwa tayari baada ya dk ~${prepMinutes}.`;
  return `Sosika: ${vendorName(order)} amethibitisha oda yako #${shortCode(orderId)}. ${when} Ahsante!`;
}

const REASON_SW: Record<string, string> = { sold_out: "chakula kimeisha", closed: "wamefunga kwa sasa" };

export function customerDeclinedSms(orderId: string, order: Doc, reason: string): string {
  const why = REASON_SW[reason] ? ` (${REASON_SW[reason]})` : "";
  return `Samahani, ${vendorName(order)} hawezi kupokea oda yako #${shortCode(orderId)}${why}. Hutatozwa chochote. Jaribu mgahawa mwingine kwenye Sosika.`;
}

export function customerExpiredSms(orderId: string, order: Doc): string {
  return `Samahani, ${vendorName(order)} hakujibu kwa wakati, oda yako #${shortCode(orderId)} imefutwa. Hutatozwa chochote. Jaribu tena kwenye Sosika.`;
}

export function opsExpiredSms(orderId: string, order: Doc, minutes: number): string {
  return `#${shortCode(orderId)} imefutwa: ${vendorName(order, "Vendor")} hakujibu dk ${minutes}. Mteja ${customerLocal(order)} ameambiwa.`;
}

/** Ops, SendAfrica reported the vendor's new-order SMS as not delivered. */
export function opsVendorSmsFailedSms(orderId: string, order: Doc, vendorPhone: string, link: string): string {
  const phone = vendorPhone ? `Piga ${localPhone(vendorPhone)}` : "HAKUNA SIMU YA VENDOR";
  return `#${shortCode(orderId)}: SMS kwa ${vendorName(order, "Vendor")} HAIKUFIKA. ${phone}.${link ? `\nJibu kwa niaba: ${link}` : ""}`;
}
