import { orderCode } from "../../../components/admin/ui/format";

/** WhatsApp chat with a customer about an order, pre-filled in Swahili. */
export function whatsappUrl(phone: string, orderId: string) {
  const digits = String(phone || "").replace(/\D/g, "");
  const intl = digits.startsWith("255") ? digits : `255${digits.replace(/^0/, "")}`;
  const text = `Habari! Msaada kutoka Sosika kuhusu oda yako ${orderCode(orderId)}.`;
  return `https://wa.me/${intl}?text=${encodeURIComponent(text)}`;
}
