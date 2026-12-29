/** /send/pickup and /send/dropoff. No prices here: the price appears once both points are set. */
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { LocateFixed } from "lucide-react";
import { NotLive, Problem, Screen, Title, linkClass } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import type { Lang } from "../../lib/delivery/lang";
import type { Place, Side } from "../../lib/delivery/sendDraft";
import AskReceiver from "./AskReceiver";
import { useDraft } from "./draftStore";
import PlaceSearch from "./PlaceSearch";
import { currentPosition, recentPlaces, remember } from "./places";

export default function PlacePage({ t, lang, onToggle, side, live }: { t: Dictionary; lang: Lang; onToggle: () => void; side: Side; live: boolean }) {
  const { draft, setPlace } = useDraft();
  const navigate = useNavigate();
  const [problem, setProblem] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [recent] = useState(recentPlaces);
  const lock = useRef(false);

  const onward = () => navigate(side === "dropoff" && draft.pickup ? "/send/details" : "/send");
  function pick(place: Place) {
    setPlace(side, place);
    remember(place);
    onward();
  }

  async function here() {
    if (lock.current) return;
    lock.current = true;
    setLocating(true);
    setProblem(null);
    try {
      pick({ ...(await currentPosition()), source: "current", name: t.places.myLocation });
    } catch (why) {
      setProblem(why === "denied" ? t.places.denied : t.places.locationFailed);
    } finally {
      lock.current = false;
      setLocating(false);
    }
  }

  return (
    <Screen t={t} onToggle={onToggle} back="/send">
      <Title size={side === "pickup" ? 35 : 30}>{side === "pickup" ? t.places.pickupTitle : t.places.dropoffTitle}</Title>
      {!live && <NotLive>{t.send.notLive}</NotLive>}
      {side === "pickup" && (
        <>
          <button type="button" onClick={here} disabled={locating} className="mt-2 mb-3 w-full min-h-[5.25rem] px-[1.375rem] py-3 flex items-center justify-between gap-3 text-left rounded-[6px_22px_22px_22px] bg-sosika-cyan text-on-accent text-[1.25rem] font-extrabold disabled:opacity-60">
            <span>{locating ? t.places.locating : t.places.here}</span>
            <LocateFixed className="w-[1.875rem] h-[1.875rem] flex-none" strokeWidth={2.5} aria-hidden />
          </button>
          {problem && <Problem>{problem}</Problem>}
        </>
      )}
      {side === "pickup" ? (
        <PlaceSearch t={t} label={t.places.searchPickup} placeholder={t.places.searchDropoff} onPick={pick} />
      ) : (
        <PlaceSearch t={t} label={t.places.searchDropoff} placeholder={t.places.searchExample} onPick={pick} quiet accent />
      )}
      {side === "dropoff" && <AskReceiver t={t} lang={lang} onAnswered={onward} />}
      <Link to={`/send/map/${side}`} className={`${linkClass} mt-1 ${side === "pickup" ? "!justify-start" : ""}`}>
        {t.places.map}
      </Link>
      {recent.length > 0 && (
        <>
          <h2 className="mt-3 text-[0.875rem] font-semibold text-content-tertiary">{t.places.recent}</h2>
          <ul>
            {recent.map((p) => (
              <li key={`${p.lat},${p.lng}`} className="border-b border-edge-2">
                <button type="button" onClick={() => pick(p)} className="w-full min-h-[4.125rem] py-2 text-left">
                  <span className="block font-bold">{p.name}</span>
                  {p.detail && <span className="block text-[0.875rem] text-content-tertiary">{p.detail}</span>}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="mt-auto pt-6 text-[0.875rem] leading-relaxed text-content-tertiary">{t.places.why}</p>
    </Screen>
  );
}
