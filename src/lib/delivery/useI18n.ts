import { useEffect, useState, useSyncExternalStore } from "react";
import type { Dictionary } from "../../i18n/en";
import { initialLang, saveLang, type Lang } from "./lang";

const storage = () => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

let current: Lang | null = null;
const listeners = new Set<() => void>();
const read = () => (current ??= initialLang(storage(), navigator.language));

function set(lang: Lang) {
  current = lang;
  saveLang(storage(), lang);
  listeners.forEach((l) => l());
}

// Downloaded only when a screen needs words, so the food home doesn't carry them.
const loaders = { en: () => import("../../i18n/en"), sw: () => import("../../i18n/sw") };
const loaded: Partial<Record<Lang, Dictionary>> = {};

/** `t` is null until words have arrived, and while `enabled` is false. While switching, the old words stay. */
export function useI18n(enabled = true): { lang: Lang; t: Dictionary | null; toggle: () => void } {
  const lang = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read
  );
  const [, refresh] = useState(0);
  const t = enabled ? (loaded[lang] ?? loaded[lang === "sw" ? "en" : "sw"] ?? null) : null;

  useEffect(() => {
    if (!enabled) return;
    document.documentElement.lang = lang;
    if (loaded[lang]) return;
    loaders[lang]().then((m) => {
      loaded[lang] = m.default;
      refresh((n) => n + 1);
    }, () => {});
  }, [enabled, lang]);

  return { lang, t, toggle: () => set(lang === "sw" ? "en" : "sw") };
}
