/**
 * Google Analytics reads the address bar by itself, on every event. This gives it
 * a cleaned address instead, and switches it off on staff screens, which list
 * customers' phones and map links, and on receiver links (/l/), whose address is a key.
 *
 * Must run BEFORE getAnalytics(): the values have to be queued ahead of Google's
 * own setup, and our history hook has to run before Google's.
 */
import { cleanUrl } from "./analyticsPrivacy";

const SILENT_PATHS = /^\/(admin|vendor-dashboard|impersonate|l)(\/|$)/;

type Win = Window & { dataLayer?: unknown[] } & Record<string, unknown>;

export function installGaPrivacy(measurementId: string | undefined): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as Win;
  const queue = (w.dataLayer = w.dataLayer || []);
  // gtag only understands the `arguments` object, not an array.
  const gtag = function () {
    // eslint-disable-next-line prefer-rest-params
    queue.push(arguments);
  } as (...args: unknown[]) => void;

  let current = "";
  const update = () => {
    if (measurementId) w[`ga-disable-${measurementId}`] = SILENT_PATHS.test(window.location.pathname);
    const next = cleanUrl(window.location.href);
    if (next === current) return;
    gtag("set", { page_location: next, page_referrer: current || (document.referrer ? cleanUrl(document.referrer) : "") });
    current = next;
  };

  update();
  for (const method of ["pushState", "replaceState"] as const) {
    const original = history[method].bind(history);
    history[method] = (...args: Parameters<History["pushState"]>) => {
      original(...args);
      update();
    };
  }
  window.addEventListener("popstate", update);
}
