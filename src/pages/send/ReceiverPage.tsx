/**
 * /l/{token}: the receiver says where to bring it. They see the sender's first
 * name and the item type, nothing else. No analytics run on this address.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { Check, LocateFixed, MapPinned } from "lucide-react";
import { Blank, Field, Problem, Screen, Secondary, Title, primaryClass } from "../../components/delivery/ui";
import { errorText, fill } from "../../lib/delivery/lang";
import { useConfig } from "../../lib/delivery/useConfig";
import { useI18n } from "../../lib/delivery/useI18n";
import { answerLink, codeOf, openLink } from "../../services/deliveryApi";
import MapView from "./MapView";
import PlaceSearch from "./PlaceSearch";
import { currentPosition } from "./places";

type Point = { lat: number; lng: number; source: "current" | "pin" | "search" };
/** Nothing will change these, so there is no point offering to try again. */
const FINAL = ["link-used", "link-expired", "link-not-found", "delivery-closed"];

export default function ReceiverPage() {
  const { token = "" } = useParams();
  const { lang, t, toggle } = useI18n();
  const { config } = useConfig();
  const [link, setLink] = useState<{ senderFirstName: string; itemType: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [point, setPoint] = useState<Point | null>(null);
  const [landmark, setLandmark] = useState("");
  const [elsewhere, setElsewhere] = useState(false);
  const [map, setMap] = useState(false);
  const [state, setState] = useState<"idle" | "locating" | "sending" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const language = useRef(lang);
  language.current = lang;

  const open = useCallback(() => {
    setFailure(null);
    openLink(token, language.current).then(setLink, (e) => setFailure(codeOf(e)));
  }, [token]);
  useEffect(open, [open]);

  if (!t || (!link && !failure)) return <Blank />;

  if (!link || (failure && FINAL.includes(failure))) {
    return (
      <Screen t={t} onToggle={toggle}>
        <Title>Sosika</Title>
        <Problem action={FINAL.includes(failure!) ? undefined : t.common.retry} onAction={open}>
          {errorText(t.errors, failure!)}
        </Problem>
      </Screen>
    );
  }

  const name = link.senderFirstName;
  const item = (t.items as Record<string, string>)[link.itemType] ?? t.items.other;

  if (state === "done") {
    return (
      <Screen t={t} onToggle={toggle}>
        <div role="status" className="flex-1 flex flex-col justify-center">
          <Title>{fill(t.link.thanks, { name })}</Title>
          {config?.mode !== "LIVE" && <p className="font-bold">{t.link.notLive}</p>}
        </div>
      </Screen>
    );
  }

  if (map) {
    return (
      <MapView
        t={t}
        start={point}
        landmark={landmark}
        onLandmark={setLandmark}
        confirmLabel={t.places.bringHere}
        onBack={() => setMap(false)}
        onConfirm={(p) => {
          setPoint(p);
          setMap(false);
        }}
      />
    );
  }

  async function here() {
    if (lock.current) return;
    lock.current = true;
    setState("locating");
    setError(null);
    try {
      setPoint({ ...(await currentPosition()), source: "current" });
    } catch (why) {
      setError(why === "denied" ? t!.places.denied : t!.places.locationFailed);
      setElsewhere(true);
    } finally {
      lock.current = false;
      setState("idle");
    }
  }

  async function confirm(e: FormEvent) {
    e.preventDefault();
    if (lock.current || !point) return;
    lock.current = true;
    setState("sending");
    setError(null);
    try {
      await answerLink({ token, lat: point.lat, lng: point.lng, source: point.source, landmark, lang });
      setState("done");
    } catch (err) {
      const code = codeOf(err);
      setState("idle");
      if (FINAL.includes(code)) setFailure(code);
      else setError(errorText(t!.errors, code));
    } finally {
      lock.current = false;
    }
  }

  return (
    <Screen t={t} onToggle={toggle}>
      <Title>{fill(t.link.title, { name })}</Title>
      <p className="text-content-secondary">{fill(t.link.body, { item })}</p>
      {config && config.mode !== "LIVE" && <Problem>{t.link.notLive}</Problem>}

      <button type="button" onClick={here} disabled={state !== "idle"} aria-pressed={point?.source === "current"} className={`${primaryClass} mt-5 gap-2`}>
        {point ? <Check className="w-5 h-5" aria-hidden /> : <LocateFixed className="w-5 h-5" aria-hidden />}
        {state === "locating" ? t.places.locating : point ? t.link.added : t.link.useHere}
      </button>
      <div className="mt-2">
        <Secondary onClick={() => setElsewhere(true)} aria-expanded={elsewhere}>
          {t.link.elsewhere}
        </Secondary>
      </div>
      {elsewhere && (
        <>
          <PlaceSearch t={t} label={t.places.searchDropoff} onPick={(p) => setPoint({ lat: p.lat, lng: p.lng, source: "search" })} />
          <div className="mt-3">
            <Secondary onClick={() => setMap(true)}>
              <MapPinned className="w-5 h-5" aria-hidden />
              {t.places.map}
            </Secondary>
          </div>
        </>
      )}

      <form onSubmit={confirm} noValidate className="flex flex-col flex-1">
        <Field label={t.places.landmarkLabel} placeholder={t.places.landmarkExample} maxLength={120} value={landmark} onChange={(e) => setLandmark(e.target.value)} />
        <p className="mt-4 text-[0.8125rem] text-content-tertiary">{t.link.privacy}</p>
        {error && <Problem>{error}</Problem>}
        <div className="mt-auto pt-5">
          <button type="submit" disabled={!point || state !== "idle"} className={primaryClass}>
            {state === "sending" ? t.details.saving : t.link.confirm}
          </button>
        </div>
      </form>
    </Screen>
  );
}

