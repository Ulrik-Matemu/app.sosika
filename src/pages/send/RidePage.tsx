/** /ride: riders asking to work with us. Works whatever the delivery mode, when the owner opens the form. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Blank, Field, Problem, Question, Screen, Success, Title, primaryClass, secondaryClass } from "../../components/delivery/ui";
import { EMPTY_RIDE, loadDraft, rideProblems, saveDraft, type RideDraft } from "../../lib/delivery/forms";
import { errorText, fill } from "../../lib/delivery/lang";
import { useConfig } from "../../lib/delivery/useConfig";
import { useI18n } from "../../lib/delivery/useI18n";
import { useTurnstile } from "../../lib/delivery/useTurnstile";
import { codeOf, sendRiderInterest } from "../../services/deliveryApi";

const KEY = "sosika_ride_draft";

export default function RidePage() {
  const { lang, t, toggle } = useI18n();
  const { config, failed, retry } = useConfig();
  const bot = useTurnstile();
  const [draft, setDraft] = useState<RideDraft>(() => loadDraft(sessionStorage, KEY, EMPTY_RIDE));
  const [checked, setChecked] = useState(false);
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const [sentTown, setSentTown] = useState("");

  // Kept for going back or reloading; dropped, phone and all, once sent.
  useEffect(() => saveDraft(sessionStorage, KEY, state === "sent" || draft === EMPTY_RIDE ? null : draft), [draft, state]);

  if (!t || (!config && !failed)) return <Blank />;

  const set = (patch: Partial<RideDraft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setError(null);
  };
  const problems = checked ? rideProblems(draft) : {};
  const say = (code?: string) => code && errorText(t.errors, code);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setChecked(true);
    if (busy.current || state === "sent" || Object.keys(rideProblems(draft)).length > 0) return;
    busy.current = true;
    setState("sending");
    setError(null);
    try {
      await sendRiderInterest({
        name: draft.name,
        phone: draft.phone,
        town: draft.town,
        hasMotorcycle: draft.motorcycle,
        hasLicence: draft.licence,
        lang,
        turnstileToken: await bot.token(),
      });
      setSentTown(draft.town.trim());
      setState("sent");
      setDraft(EMPTY_RIDE);
      setChecked(false);
    } catch (err) {
      setState("idle");
      setError(codeOf(err));
    } finally {
      busy.current = false;
    }
  }

  return (
    <Screen t={t} onToggle={toggle} back="/">
      {state !== "sent" && (
        <Title size={35} className="mt-3 mb-2.5">
          {t.ride.title}
        </Title>
      )}
      {state === "sent" ? (
        <Success title={t.ride.doneTitle} body={fill(t.ride.doneBody, { town: sentTown })}>
          <Link to="/" className={primaryClass}>
            {t.common.backHome}
          </Link>
        </Success>
      ) : failed ? (
        <Problem action={t.common.retry} onAction={retry}>
          {navigator.onLine ? t.errors.network : t.errors.offline}
        </Problem>
      ) : !config?.riderForm ? (
        <>
          <Problem>{t.ride.closed}</Problem>
          <Link to="/" className={`${secondaryClass} mt-4`}>
            {t.common.backHome}
          </Link>
        </>
      ) : (
        <form onSubmit={submit} noValidate className="flex flex-col flex-1">
          <p className="text-[0.9375rem] leading-relaxed text-content-secondary">{t.ride.intro}</p>
          <Field label={t.ride.name} autoComplete="name" value={draft.name} onChange={(e) => set({ name: e.target.value })} error={say(problems.name)} />
          <Field label={t.ride.phone} type="tel" inputMode="tel" autoComplete="tel" placeholder="07" value={draft.phone} onChange={(e) => set({ phone: e.target.value })} error={say(problems.phone)} />
          <Field label={t.ride.town} placeholder={t.ride.townExample} value={draft.town} onChange={(e) => set({ town: e.target.value })} error={say(problems.town)} />
          <div className="mt-3.5">
            {(["motorcycle", "licence"] as const).map((key) => (
              <Question
                key={key}
                label={t.ride[key]}
                value={draft[key]}
                options={[
                  { value: true, label: t.common.yes },
                  { value: false, label: t.common.no },
                ]}
                onPick={(v) => set({ [key]: v })}
                error={problems[key] && t.ride.chooseYesNo}
              />
            ))}
          </div>
          <div className="mt-auto pt-6">
            <p className="mb-3 text-[0.8125rem] leading-relaxed text-content-tertiary">{t.ride.keep}</p>
            {error && <Problem>{errorText(t.errors, error)}</Problem>}
            <div ref={bot.ref} />
            <button type="submit" disabled={state === "sending"} className={`${primaryClass} mt-3`}>
              <span role="status">{state === "sending" ? t.ride.sending : t.ride.send}</span>
            </button>
          </div>
        </form>
      )}
    </Screen>
  );
}
