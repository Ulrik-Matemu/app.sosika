/** Which language the new screens use. No imports, so tests can run it directly. */
export type Lang = "sw" | "en";

export const LANG_KEY = "sosika_lang";

type Store = Pick<Storage, "getItem" | "setItem">;

/** The saved choice, else the phone's language; anything but English is Swahili. */
export function initialLang(store: Store | null, phoneLanguage: string | undefined): Lang {
  try {
    const saved = store?.getItem(LANG_KEY);
    if (saved === "sw" || saved === "en") return saved;
  } catch {
    /* storage blocked */
  }
  return /^en\b/i.test(phoneLanguage ?? "") ? "en" : "sw";
}

export function saveLang(store: Store | null, lang: Lang): void {
  try {
    store?.setItem(LANG_KEY, lang);
  } catch {
    /* storage blocked: the choice lasts this visit */
  }
}

/** Fills {name} marks. */
export const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (all, key) => String(values[key] ?? all));

/** The message for a server error code, or the general one for a code we don't know. */
export function errorText(errors: Record<string, string>, code: string): string {
  return Object.prototype.hasOwnProperty.call(errors, code) ? errors[code] : errors.unknown;
}
