/**
 * Cloudflare Turnstile, the bot check on the public forms. The script loads
 * only on screens that submit something. Each token works once.
 */
import { useCallback, useEffect, useRef } from "react";
import { DeliveryError } from "../../services/deliveryApi";

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface Turnstile {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  execute(id: string): void;
  reset(id: string): void;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let script: Promise<void> | null = null;
function loadScript() {
  if (window.turnstile) return Promise.resolve();
  script ??= new Promise<void>((resolve, reject) => {
    const el = document.createElement("script");
    el.src = SCRIPT;
    el.async = true;
    el.onload = () => resolve();
    el.onerror = () => {
      el.remove();
      script = null;
      reject(new Error("turnstile"));
    };
    document.head.appendChild(el);
  });
  return script;
}

/** Put `ref` on an empty div near the submit button; call `token()` when submitting. */
export function useTurnstile() {
  const ref = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const host = useRef<HTMLDivElement | null>(null);
  const waiting = useRef<{ resolve(t: string): void; reject(e: Error): void } | null>(null);

  useEffect(() => {
    if (SITE_KEY) void loadScript().catch(() => {});
    return () => {
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, []);

  const token = useCallback(async (): Promise<string> => {
    if (!SITE_KEY) throw new DeliveryError("not-configured");
    await loadScript().catch(() => {
      throw new DeliveryError(navigator.onLine ? "bot-check-failed" : "offline");
    });
    const turnstile = window.turnstile;
    if (!turnstile || !ref.current) throw new DeliveryError("bot-check-failed");
    // The div can be removed and drawn again; the widget has to follow it.
    if (widget.current && host.current !== ref.current) {
      turnstile.remove(widget.current);
      widget.current = null;
    }
    host.current = ref.current;
    widget.current ??= turnstile.render(ref.current, {
      sitekey: SITE_KEY,
      execution: "execute",
      appearance: "interaction-only",
      callback: (t: string) => waiting.current?.resolve(t),
      "error-callback": () => waiting.current?.reject(new DeliveryError("bot-check-failed")),
    });
    const id = widget.current;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new DeliveryError("bot-check-failed")), 30_000);
      waiting.current = {
        resolve: (t) => (clearTimeout(timer), resolve(t)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      };
      turnstile.reset(id);
      turnstile.execute(id);
    });
  }, []);

  return { ref, token };
}
