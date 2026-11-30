/**
 * Text helpers for SMS. SendAfrica bills one credit per segment: 160 GSM-7 characters for a
 * single SMS, 153 per part once it is split. One non-GSM character (an emoji,
 * "·", a curly quote) switches the whole message to UCS-2, where a segment is
 * only 70 characters, so everything that reaches an SMS goes through toGsm().
 */

const GSM7_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_EXTENDED = "^{}\\[~]|€"; // each costs two characters
const GSM7 = new Set([...GSM7_BASIC, ...GSM7_EXTENDED]);

export function isGsm7(s: string): boolean {
  for (const ch of s) if (!GSM7.has(ch)) return false;
  return true;
}

/** Strips accents and replaces anything outside GSM-7 so a message stays in the cheap encoding. */
export function toGsm(s: string): string {
  const swaps: Record<string, string> = { "’": "'", "‘": "'", "“": '"', "”": '"', "–": "-", "—": "-", "·": "-", "…": "...", "×": "x" };
  let out = "";
  for (const ch of s.normalize("NFD").replace(/[̀-ͯ]/g, "")) {
    if (GSM7.has(ch)) out += ch;
    else if (swaps[ch]) out += swaps[ch];
    else if (/\s/.test(ch)) out += " ";
    // anything else (emoji, other scripts) is dropped
  }
  return out;
}

/** Segments (credits) SendAfrica will bill for this text. */
export function smsSegments(s: string): number {
  if (!s) return 0;
  if (isGsm7(s)) {
    const len = [...s].reduce((n, ch) => n + (GSM7_EXTENDED.includes(ch) ? 2 : 1), 0);
    return len <= 160 ? 1 : Math.ceil(len / 153);
  }
  const len = [...s].length;
  return len <= 70 ? 1 : Math.ceil(len / 67);
}

/** Single line, trimmed, capped, GSM-safe. For any client- or vendor-written text. */
export function cleanLine(s: unknown, max: number): string {
  return toGsm(String(s ?? ""))
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim()
    .slice(0, max);
}

export const tzs = (n: unknown) => `TZS ${Math.round(Number(n) || 0).toLocaleString("en-US")}`;

/** The code customers, vendors and ops all quote: last 5 chars of the order id, upper-cased. */
export function shortCode(orderId: string): string {
  return orderId.slice(-5).toUpperCase();
}

/** 255712345678 / +255712345678 -> 0712345678 (what people dial locally). */
export function localPhone(phone: string): string {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.startsWith("255") && digits.length === 12 ? `0${digits.slice(3)}` : digits;
}

/** "2x Pilau, 1x Soda +2 zaidi" within `max` characters. */
export function itemsLine(items: { name: string; qty: number }[], max: number): string {
  const parts = items.map((i) => `${i.qty}x ${cleanLine(i.name, 40)}`);
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    const next = out ? `${out}, ${parts[i]}` : parts[i];
    const rest = parts.length - i - 1;
    const suffix = rest > 0 ? ` +${rest} zaidi` : "";
    if (next.length + suffix.length > max) {
      const left = parts.length - i;
      return out ? `${out} +${left} zaidi` : `${parts[0].slice(0, Math.max(0, max - 10))} +${left - 1} zaidi`;
    }
    out = next;
  }
  return out;
}

/** HH:MM in East Africa Time (UTC+3, no DST). */
export function eatTime(d: Date): string {
  return new Date(d.getTime() + 3 * 3600_000).toISOString().slice(11, 16);
}
