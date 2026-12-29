/**
 * Errors a customer can see. The app translates `error` (and `field`, when
 * set) into Swahili or English; the English message here is only a fallback.
 * A code, once shipped, keeps its meaning.
 */
import { HttpError } from "./errors";

export const DELIVERY_ERRORS = {
  "delivery-closed": [409, "Item delivery isn't available yet."],
  "rider-form-closed": [409, "We aren't taking rider sign-ups right now."],
  "missing-field": [400, "Something is missing."],
  "invalid-field": [400, "Something isn't filled in correctly."],
  "location-missing": [400, "Choose a location on the map."],
  "location-outside-tanzania": [400, "That location isn't in Tanzania."],
  "phone-invalid": [400, "Enter a Tanzanian mobile number, e.g. 0712 345 678."],
  "name-missing": [400, "Enter a name."],
  "town-missing": [400, "Enter your town."],
  "value-invalid": [400, "The item's value must be a whole number of shillings."],
  "value-too-high": [400, "That item is worth more than we can carry."],
  "banned-items-not-confirmed": [400, "Please confirm the item is not on the banned list."],
  "quote-only-fields": [400, "Price and places come from the quote."],
  "quote-not-found": [404, "That price is no longer available. Get a new one."],
  "quote-used": [409, "That price has already been used. Get a new one."],
  "quote-expired": [409, "That price has expired. Get a new one."],
  "town-closed": [409, "We're not taking requests in this town right now."],
  "daily-limit": [429, "That's the limit for today. Call us if you need more."],
  "bot-check-required": [403, "Please complete the security check."],
  "bot-check-failed": [403, "The security check failed. Please try again."],
  "not-configured": [503, "This isn't available right now."],
  "sign-in-required": [401, "Sign in with your phone number to send an item."],
  "sign-in-expired": [401, "Your sign-in has expired. Sign in again."],
  "phone-mismatch": [403, "Sign in with the same number you give as the sender."],
  "impersonating": [403, "That isn't available while you're logged in as someone else."],
  "link-not-found": [404, "This link doesn't work."],
  "link-expired": [409, "This link has expired. Ask the sender for a new one."],
  "link-used": [409, "This link has already been used."],
} as const satisfies Record<string, readonly [number, string]>;

export type DeliveryErrorCode = keyof typeof DELIVERY_ERRORS;

/** `field` says which input, e.g. "receiver" or "pickup". */
export function fail(code: DeliveryErrorCode, field?: string): HttpError {
  const [status, message] = DELIVERY_ERRORS[code];
  return Object.assign(new HttpError(status, code, message), field ? { field } : {});
}
