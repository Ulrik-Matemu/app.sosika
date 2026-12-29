/**
 * What may leave the browser for PostHog and Google Analytics: never a phone
 * number, address, coordinate, e-mail, order id, or a URL's query string or fragment
 * (campaign tags excepted). Pure functions, so tests/privacy can run them.
 *
 * This is the safety net. Call sites must still not pass personal data: a
 * street name in free text can't be recognised here.
 */

/** Property names that are dropped whatever they hold. */
const DROPPED_KEYS = /^(phone|phone_?number|email|address|display_?location|lat|lng|latitude|longitude|coords?|coordinates|location_?coords|raw_?coordinates|order_?ids?|order_?ref_?code|order_?number|tracking_?token|\$el_text|attr__(?!href$).*)$/i;

/** Campaign tags both tools need for their source reports. Everything else in a query string goes. */
const CAMPAIGN_PARAMS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id", "gclid", "gbraid", "wbraid", "fbclid"];

const PHONE = /(?<![A-Za-z0-9])(?:\+?255|0)[\s().-]{0,2}[67]\d{2}[\s().-]{0,2}\d{3}[\s().-]{0,2}\d{3}(?![A-Za-z0-9])/g;
const EMAIL = /[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const COORDINATES = /-?\d{1,2}\.\d{4,}\s*(?:,|%2C)\s*-?\d{1,3}\.\d{4,}/gi;
const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>)\]]+/g;
// A record's id in a path ("/track/abc", "orders/abc"): whoever has it can open the record.
// The look-ahead leaves source file names in stack traces alone.
const RECORD_PATH = /\/(track|v|t|l)\/[A-Za-z0-9_-]+(?![A-Za-z0-9_.-])/g;
const RECORD_DOC = /\b(orders|order_secrets|order_events|order_notifications|vendor_links|deliveries|delivery_quotes|delivery_location_links)\/[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-]|\.[a-z])/g;
const REDACTED = "[redacted]";

const redact = (s: string) =>
  s.replace(RECORD_PATH, "/$1/:id").replace(RECORD_DOC, "$1/:id").replace(EMAIL, REDACTED).replace(COORDINATES, REDACTED).replace(PHONE, REDACTED);

/** A value for counting distinct events. Random, so it identifies no record. */
export const randomRef = () => Math.random().toString(36).slice(2, 12);

/** An order id or link token in the path opens the record, so it is personal data too. */
export const cleanPath = (path: string) => redact(path.replace(/^\/(track|v|t|l)\/[^/]+/, "/$1/:id"));

export function cleanUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return redact(value.split(/[?#]/)[0]);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return `${url.protocol}${REDACTED}`;
  const kept = new URLSearchParams();
  for (const name of CAMPAIGN_PARAMS) {
    const v = url.searchParams.get(name);
    if (v) kept.set(name, redact(v));
  }
  const query = kept.toString();
  return `${url.origin}${cleanPath(url.pathname)}${query ? `?${query}` : ""}`;
}

const cleanText = (s: string) => {
  // A whole value that is a URL, or a path, gets the URL rules; URLs inside prose too.
  if (/^(https?|tel|mailto|sms|whatsapp|geo):[^\s]*$/i.test(s)) return cleanUrl(s);
  if (/^\/(?!\/)[^\s]*$/.test(s)) return cleanPath(s.split(/[?#]/)[0]);
  return redact(s.replace(URL_IN_TEXT, cleanUrl));
};

/** Deep copy with dropped keys removed and every string cleaned. Dates and other objects pass through. */
export function scrub<T>(value: T): T {
  if (typeof value === "string") return cleanText(value) as T;
  if (Array.isArray(value)) return value.map((v) => scrub(v)) as T;
  if (value === null || typeof value !== "object") return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (DROPPED_KEYS.test(key)) continue;
    // Keys can be personal too: PostHog files heatmap points under the page URL.
    const name = cleanText(key);
    const cleaned = scrub(v);
    const earlier = out[name];
    out[name] = Array.isArray(earlier) && Array.isArray(cleaned) ? [...earlier, ...cleaned] : cleaned;
  }
  return out as T;
}
