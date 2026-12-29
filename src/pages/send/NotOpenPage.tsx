/** No price for this place yet: leave a number and be told when the town opens. */
import { useRef, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router-dom";
import { Field, NotLive, Problem, Screen, Success, Title, primaryClass, secondaryClass } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import { validPhone } from "../../lib/delivery/forms";
import { errorText, fill, type Lang } from "../../lib/delivery/lang";
import { useTurnstile } from "../../lib/delivery/useTurnstile";
import { codeOf, saveInterest, type DeliveryConfig } from "../../services/deliveryApi";
import { useDraft } from "./draftStore";

export default function NotOpenPage({ t, lang, onToggle, config }: { t: Dictionary; lang: Lang; onToggle: () => void; config: DeliveryConfig }) {
  const { draft, update } = useDraft();
  const bot = useTurnstile();
  const [phone, setPhone] = useState(draft.senderPhone);
  const [checked, setChecked] = useState(false);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const { pickup, notOpenTown: town } = draft;

  if (!pickup) return <Navigate to="/send" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setChecked(true);
    if (lock.current || !validPhone(phone) || !pickup) return;
    lock.current = true;
    setState("saving");
    setError(null);
    try {
      await saveInterest({ phone, lang, pickup: { lat: pickup.lat, lng: pickup.lng, source: pickup.source }, turnstileToken: await bot.token() });
      setState("saved");
      setPhone("");
      update({ senderPhone: "" }); // not kept on the device once sent
    } catch (err) {
      setState("idle");
      setError(codeOf(err));
    } finally {
      lock.current = false;
    }
  }

  if (state === "saved") {
    return (
      <Screen t={t} onToggle={onToggle} back="/send">
        <Success title={t.notOpen.doneTitle} body={town ? fill(t.notOpen.doneBody, { town }) : t.notOpen.doneBodyUnknown}>
          {config.mode !== "LIVE" && <NotLive>{t.send.notLive}</NotLive>}
          <Link to="/" className={primaryClass}>
            {t.common.backHome}
          </Link>
        </Success>
      </Screen>
    );
  }

  return (
    <Screen t={t} onToggle={onToggle} back="/send">
      <Title size={40} className="mt-7 mb-3.5">
        {town ? fill(t.notOpen.title, { town }) : t.notOpen.titleUnknown}
      </Title>
      <p className="mb-5 leading-relaxed text-content-secondary">{t.notOpen.body}</p>
      <form onSubmit={submit} noValidate>
        <Field label={t.notOpen.phone} type="tel" inputMode="tel" autoComplete="tel" placeholder="07" value={phone} onChange={(e) => setPhone(e.target.value)} error={checked && !validPhone(phone) ? t.errors["phone-invalid"] : undefined} />
        {error && <Problem>{errorText(t.errors, error)}</Problem>}
        <div ref={bot.ref} />
        <button type="submit" disabled={state !== "idle"} className={`${primaryClass} mt-3.5`}>
          {state === "saving" ? t.details.saving : t.notOpen.cta}
        </button>
      </form>
      {/* Its first sentence says no rider is coming. */}
      <p data-notice={config.mode !== "LIVE" ? "not-live" : undefined} className="mt-3 text-[0.875rem] leading-relaxed text-content-tertiary">
        {t.notOpen.keep}
      </p>
      {config.riderForm && (
        <Link to="/ride" className="mt-auto mb-1 block rounded-[1.125rem] border border-edge-2 bg-surface-1 p-5">
          <span className="block text-[1.0625rem] font-extrabold">{t.notOpen.riderTitle}</span>
          <span className="block mt-1 text-[0.9375rem] leading-relaxed text-content-secondary">{town ? fill(t.notOpen.riderBody, { town }) : t.notOpen.riderBodyUnknown}</span>
        </Link>
      )}
      <Link to="/" className={`${secondaryClass} mt-4`}>
        {t.common.backHome}
      </Link>
    </Screen>
  );
}
