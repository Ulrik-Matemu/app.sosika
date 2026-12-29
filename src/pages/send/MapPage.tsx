/** /send/map/:side — move the map under a fixed pin. */
import { useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, LocateFixed, MapPin } from "lucide-react";
import { GoogleMap } from "@react-google-maps/api";
import { MapProvider, useMapLoader } from "../../services/map-provider";
import { Field, Primary, Problem, secondaryClass } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import type { Side } from "../../lib/delivery/sendDraft";
import { useDraft } from "./draftStore";
import { currentPosition, recentPlaces, remember } from "./places";

const TANZANIA = { lat: -6.4, lng: 35 };
/** Close enough that the pin marks a building, not a neighbourhood. */
const MIN_ZOOM = 14;

export default function MapPage({ t }: { t: Dictionary }) {
  const { side } = useParams();
  if (side !== "pickup" && side !== "dropoff") return <Navigate to="/send" replace />;
  return (
    <MapProvider>
      <Picker t={t} side={side} />
    </MapProvider>
  );
}

function Picker({ t, side }: { t: Dictionary; side: Side }) {
  const { isLoaded, loadError } = useMapLoader();
  const { draft, setPlace, update } = useDraft();
  const navigate = useNavigate();
  const map = useRef<google.maps.Map | null>(null);
  const [start] = useState(() => draft[side] ?? draft[side === "pickup" ? "dropoff" : "pickup"] ?? recentPlaces()[0] ?? null);
  const [zoom, setZoom] = useState(start ? 16 : 6);
  const [problem, setProblem] = useState<string | null>(null);
  /** True from "Where I am" until the map is moved by hand. */
  const atMe = useRef(false);
  const landmarkKey = side === "pickup" ? "pickupLandmark" : "dropoffLandmark";
  const back = `/send/${side}`;

  async function locate() {
    setProblem(null);
    try {
      const at = await currentPosition();
      map.current?.panTo(at);
      map.current?.setZoom(17);
      atMe.current = true;
    } catch (why) {
      setProblem(why === "denied" ? t.places.denied : t.places.locationFailed);
    }
  }

  function confirm() {
    const at = map.current?.getCenter();
    if (!at) return;
    const source = atMe.current ? "current" : "pin";
    const place = { lat: at.lat(), lng: at.lng(), source, name: draft[landmarkKey].trim() || t.places.pinned } as const;
    setPlace(side, place);
    remember(place);
    navigate(side === "dropoff" && draft.pickup ? "/send/details" : "/send");
  }

  return (
    <div className="h-[100dvh] flex flex-col bg-ground text-content">
      <div className="relative flex-1 min-h-[12rem]">
        {loadError || !navigator.onLine ? (
          <div className="p-6 pt-20">
            <Problem>{t.places.mapFailed}</Problem>
            <Link to={back} className={`${secondaryClass} mt-4`}>
              {t.common.back}
            </Link>
          </div>
        ) : !isLoaded ? (
          <p className="p-6 pt-20 text-content-tertiary">{t.common.loading}</p>
        ) : (
          <>
            <GoogleMap
              mapContainerStyle={{ width: "100%", height: "100%" }}
              onLoad={(m) => {
                map.current = m;
                m.setCenter(start ?? TANZANIA);
                m.setZoom(start ? 16 : 6);
              }}
              onZoomChanged={() => setZoom(map.current?.getZoom() ?? 0)}
              onDragStart={() => (atMe.current = false)}
              options={{ streetViewControl: false, mapTypeControl: false, fullscreenControl: false, gestureHandling: "greedy", clickableIcons: false }}
            />
            <MapPin aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-full w-10 h-10 text-sosika-cyan drop-shadow-lg" />
          </>
        )}
        <Link to={back} aria-label={t.common.back} className="absolute top-3 left-3 w-11 h-11 flex items-center justify-center rounded-full bg-ground border border-edge-3">
          <ArrowLeft className="w-5 h-5" aria-hidden />
        </Link>
        {isLoaded && !loadError && (
          <button type="button" onClick={locate} className="absolute top-3 right-3 min-h-[2.75rem] px-4 flex items-center gap-2 rounded-full bg-ground border border-edge-3 text-[0.875rem] font-bold">
            <LocateFixed className="w-4 h-4" aria-hidden />
            {t.places.here}
          </button>
        )}
      </div>
      {isLoaded && !loadError && (
        <section className="px-6 pt-4 pb-6 max-w-md w-full mx-auto overflow-y-auto">
          <h1 className="text-[1.25rem] font-extrabold">{t.places.mapTitle}</h1>
          <Field label={t.places.landmarkLabel} placeholder={t.places.landmarkExample} maxLength={120} value={draft[landmarkKey]} onChange={(e) => update({ [landmarkKey]: e.target.value })} />
          {problem && <Problem>{problem}</Problem>}
          {zoom < MIN_ZOOM && <p className="mt-2 text-[0.875rem] text-content-tertiary">{t.places.zoomIn}</p>}
          <div className="mt-4">
            <Primary onClick={confirm} disabled={zoom < MIN_ZOOM}>
              {side === "pickup" ? t.places.pickHere : t.places.bringHere}
            </Primary>
          </div>
        </section>
      )}
    </div>
  );
}
