/** /send/pickup and /send/dropoff. No prices here: the price appears once both points are set. */
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { LocateFixed, MapPinned } from "lucide-react";
import { Problem, Screen, Secondary, Title, secondaryClass } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import type { Lang } from "../../lib/delivery/lang";
import type { Place, Side } from "../../lib/delivery/sendDraft";
import AskReceiver from "./AskReceiver";
import { useDraft } from "./draftStore";
import PlaceSearch from "./PlaceSearch";
import { currentPosition, recentPlaces, remember } from "./places";

export default function PlacePage({ t, lang, onToggle, side }: { t: Dictionary; lang: Lang; onToggle: () => void; side: Side }) {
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
      <Title>{side === "pickup" ? t.places.pickupTitle : t.places.dropoffTitle}</Title>
      {side === "pickup" && (
        <>
          <Secondary onClick={here} disabled={locating}>
            <LocateFixed className="w-5 h-5" aria-hidden />
            {locating ? t.places.locating : t.places.here}
          </Secondary>
          {problem && <Problem>{problem}</Problem>}
        </>
      )}
      <PlaceSearch t={t} label={side === "pickup" ? t.places.searchPickup : t.places.searchDropoff} onPick={pick} />
      {side === "dropoff" && <AskReceiver t={t} lang={lang} onAnswered={onward} />}
      <Link to={`/send/map/${side}`} className={`${secondaryClass} mt-4`}>
        <MapPinned className="w-5 h-5" aria-hidden />
        {t.places.map}
      </Link>
      {recent.length > 0 && (
        <>
          <h2 className="mt-6 text-[0.875rem] font-bold text-content-secondary">{t.places.recent}</h2>
          <ul className="divide-y divide-edge-2">
            {recent.map((p) => (
              <li key={`${p.lat},${p.lng}`}>
                <button type="button" onClick={() => pick(p)} className="w-full min-h-[3rem] py-2 text-left font-semibold">
                  {p.name}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="mt-auto pt-6 text-[0.8125rem] text-content-tertiary">{t.places.why}</p>
    </Screen>
  );
}
