/** Checks and saved drafts for the delivery forms. No imports, so tests can run it directly. */

/** A Tanzanian mobile number in any usual spelling (the server checks again). */
export function validPhone(raw: string): boolean {
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("0")) digits = "255" + digits.slice(1);
  else if (/^[67]/.test(digits)) digits = "255" + digits;
  return /^255[67]\d{8}$/.test(digits);
}

/** Whole shillings from what was typed ("20,000"); null if it isn't a number. */
export function parseShillings(raw: string): number | null {
  const digits = raw.replace(/[\s,]/g, "");
  return /^\d{1,9}$/.test(digits) ? Number(digits) : null;
}

export interface RideDraft {
  name: string;
  phone: string;
  town: string;
  motorcycle: boolean | null;
  licence: boolean | null;
}

export const EMPTY_RIDE: RideDraft = { name: "", phone: "", town: "", motorcycle: null, licence: null };

/** Which fields are wrong, as server error codes. */
export function rideProblems(d: RideDraft): Partial<Record<keyof RideDraft, "name-missing" | "phone-invalid" | "town-missing" | "invalid-field">> {
  return {
    ...(d.name.trim() ? {} : { name: "name-missing" as const }),
    ...(validPhone(d.phone) ? {} : { phone: "phone-invalid" as const }),
    ...(d.town.trim() ? {} : { town: "town-missing" as const }),
    ...(d.motorcycle === null ? { motorcycle: "invalid-field" as const } : {}),
    ...(d.licence === null ? { licence: "invalid-field" as const } : {}),
  };
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** A saved draft, with anything missing or of the wrong type taken from `empty`. */
export function loadDraft<T extends object>(store: Store | null, key: string, empty: T): T {
  try {
    const saved = JSON.parse(store?.getItem(key) ?? "null") as Record<string, unknown> | null;
    if (!saved || typeof saved !== "object") return { ...empty };
    const out = { ...empty } as Record<string, unknown>;
    for (const [k, fallback] of Object.entries(empty)) {
      const v = saved[k];
      if (v !== undefined && (fallback === null || typeof v === typeof fallback)) out[k] = v;
    }
    return out as T;
  } catch {
    return { ...empty };
  }
}

export function saveDraft(store: Store | null, key: string, draft: object | null): void {
  try {
    if (draft) store?.setItem(key, JSON.stringify(draft));
    else store?.removeItem(key);
  } catch {
    /* storage blocked: the form still works, it just won't survive a reload */
  }
}
