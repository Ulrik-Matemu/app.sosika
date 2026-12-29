/** Creating a receiver link, sharing it, and waiting for the answer. */
import { useEffect, useRef, useState } from "react";
import { MapPin } from "lucide-react";
import { Field, Primary, Problem, Secondary } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import { errorText, fill, type Lang } from "../../lib/delivery/lang";
import { useTurnstile } from "../../lib/delivery/useTurnstile";
import { openPrivately } from "../../lib/openPrivately";
import { codeOf, createLink, linkStatus } from "../../services/deliveryApi";
import { useDraft } from "./draftStore";

const POLL_MS = 5000;

export default function AskReceiver({ t, lang, onAnswered }: { t: Dictionary; lang: Lang; onAnswered: () => void }) {
  const { draft, update, setPlace } = useDraft();
  const bot = useTurnstile();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const waiting = !!draft.linkToken && draft.dropoff?.source !== "receiver_link";
  const answered = !!draft.linkToken && draft.dropoff?.source === "receiver_link";

  useEffect(() => {
    if (!waiting || expired) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (document.visibilityState === "visible") {
        try {
          const found = await linkStatus(draft.linkToken, draft.linkKey);
          if (!current) return;
          if (found.status === "expired") return setExpired(true);
          if (found.status === "answered") {
            const { lat, lng, landmark } = found.point;
            setPlace("dropoff", { lat, lng, source: "receiver_link", name: landmark || t.places.fromReceiver });
            if (landmark) update({ dropoffLandmark: landmark });
            return;
          }
          setError(null);
        } catch (e) {
          if (!current) return;
          const code = codeOf(e);
          if (code === "link-not-found") return update({ linkToken: "", linkKey: "" });
          setError(code); // keep waiting: the connection may come back
        }
      }
      timer = setTimeout(check, POLL_MS);
    };
    timer = setTimeout(check, 1000);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [waiting, expired, draft.linkToken, draft.linkKey, setPlace, update, t]);

  async function create() {
    if (lock.current) return;
    if (!draft.senderName.trim()) return setError("name-missing");
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      const made = await createLink({ senderName: draft.senderName, itemType: draft.itemType, lang, turnstileToken: await bot.token() });
      setExpired(false);
      setCopied(false);
      // A spot from an earlier link doesn't count as this one's answer.
      update({ linkToken: made.token, linkKey: made.senderKey, ...(draft.dropoff?.source === "receiver_link" ? { dropoff: null } : {}) });
    } catch (e) {
      setError(codeOf(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const url = `${window.location.origin}/l/${draft.linkToken}`;
  const message = fill(t.link.message, { name: draft.senderName.trim(), url });
  const problem = error && <Problem>{errorText(t.errors, error)}</Problem>;

  if (answered) {
    return (
      <div role="status" className="mt-4 rounded-2xl border border-sosika-emerald/40 bg-sosika-emerald/10 p-4">
        <p className="mb-3 font-bold">{t.link.answered}</p>
        <Primary onClick={onAnswered}>{t.places.bringHere}</Primary>
      </div>
    );
  }

  return (
    <div className={`mt-4 ${!open && !waiting ? "" : "rounded-2xl border border-edge-3 bg-surface-1 p-4"}`}>
      {!open && !waiting ? (
        <button type="button" onClick={() => setOpen(true)} className="w-full flex items-center gap-4 p-[1.125rem] text-left rounded-[6px_22px_22px_22px] bg-sosika-cyan text-on-accent">
          <MapPin className="w-8 h-8 flex-none" strokeWidth={2.5} aria-hidden />
          <span>
            <span className="block text-[1.0625rem] leading-tight font-extrabold">{t.link.askTitle}</span>
            <span className="block mt-0.5 text-[0.875rem] leading-snug font-semibold">{t.link.askHelp}</span>
          </span>
        </button>
      ) : waiting && !expired ? (
        <>
          <p role="status" className="font-bold">
            {t.link.waiting}
          </p>
          <p className="mt-1 mb-3 text-[0.8125rem] text-content-tertiary">{t.link.waitingHelp}</p>
          <Primary onClick={() => openPrivately(`https://wa.me/?text=${encodeURIComponent(message)}`)}>{t.link.share}</Primary>
          <div className="mt-2">
            <Secondary
              onClick={() =>
                navigator.clipboard?.writeText(url).then(
                  () => setCopied(true),
                  () => {}
                )
              }
            >
              {copied ? t.link.copied : t.link.copy}
            </Secondary>
          </div>
          {problem}
        </>
      ) : (
        <>
          <p className="font-bold">{expired ? t.errors["link-expired"] : t.link.askTitle}</p>
          <Field label={t.link.yourName} autoComplete="given-name" maxLength={60} value={draft.senderName} onChange={(e) => update({ senderName: e.target.value })} />
          {problem}
          <div ref={bot.ref} />
          <div className="mt-3">
            <Primary onClick={create} disabled={busy}>
              {expired ? t.link.newLink : t.link.create}
            </Primary>
          </div>
        </>
      )}
    </div>
  );
}
