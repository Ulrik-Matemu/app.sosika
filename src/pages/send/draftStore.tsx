import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { loadDraft, saveDraft } from "../../lib/delivery/forms";
import { EMPTY_SEND, isPlace, withPlace, type Place, type SendDraft, type Side } from "../../lib/delivery/sendDraft";

const KEY = "sosika_send_draft";

function load(): SendDraft {
  const d = loadDraft(sessionStorage, KEY, EMPTY_SEND);
  return { ...d, pickup: isPlace(d.pickup) ? d.pickup : null, dropoff: isPlace(d.dropoff) ? d.dropoff : null };
}

interface Store {
  draft: SendDraft;
  update(patch: Partial<SendDraft>): void;
  setPlace(side: Side, place: Place): void;
  /** Drops everything, phone numbers included. */
  clear(): void;
}

const Context = createContext<Store | null>(null);

export function DraftProvider({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState(load);
  const change = useCallback((next: (d: SendDraft) => SendDraft) => {
    setDraft((d) => {
      const out = next(d);
      saveDraft(sessionStorage, KEY, out);
      return out;
    });
  }, []);
  const update = useCallback((patch: Partial<SendDraft>) => change((d) => ({ ...d, ...patch })), [change]);
  const setPlace = useCallback((side: Side, place: Place) => change((d) => withPlace(d, side, place)), [change]);
  const clear = useCallback(() => {
    saveDraft(sessionStorage, KEY, null);
    setDraft({ ...EMPTY_SEND });
  }, []);
  return <Context.Provider value={{ draft, update, setPlace, clear }}>{children}</Context.Provider>;
}

export function useDraft() {
  const store = useContext(Context);
  if (!store) throw new Error("useDraft needs DraftProvider");
  return store;
}
