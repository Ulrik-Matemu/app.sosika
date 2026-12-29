/**
 * A full-screen map that moves under a fixed pin, used by the sender and the
 * receiver. Downloads Google Maps when it appears.
 */
import { useRef, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { GoogleMap } from "@react-google-maps/api";
import { MapProvider, useMapLoader } from "../../services/map-provider";
import { Field, Primary, Problem, Secondary } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import { currentPosition } from "./places";

const TANZANIA = { lat: -6.4, lng: 35 };
/** Close enough that the pin marks a building, not a neighbourhood. */
const MIN_ZOOM = 14;

interface Props {
  t: Dictionary;
  start: { lat: number; lng: number } | null;
  landmark: string;
  onLandmark: (text: string) => void;
  confirmLabel: string;
  onConfirm: (point: { lat: number; lng: number; source: "pin" | "current" }) => void;
  onBack: () => void;
  children?: ReactNode;
}

export default function MapView(props: Props) {
  return (
    <MapProvider>
      <Picker {...props} />
    </MapProvider>
  );
}

function Picker({ t, start: given, landmark, onLandmark, confirmLabel, onConfirm, onBack, children }: Props) {
  const { isLoaded, loadError } = useMapLoader();
  const map = useRef<google.maps.Map | null>(null);
  const [start] = useState(given);
  const [zoom, setZoom] = useState(start ? 16 : 6);
  const [problem, setProblem] = useState<string | null>(null);
  /** True from "Where I am" until the map is moved by hand. */
  const atMe = useRef(false);
  const usable = isLoaded && !loadError && navigator.onLine;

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
    if (at) onConfirm({ lat: at.lat(), lng: at.lng(), source: atMe.current ? "current" : "pin" });
  }

  return (
    <div className="h-[100dvh] flex flex-col bg-ground text-content">
      <div className="relative flex-1 min-h-[12rem]">
        {loadError || !navigator.onLine ? (
          <div className="p-6 pt-20">
            <Problem>{t.places.mapFailed}</Problem>
            <div className="mt-4">
              <Secondary onClick={onBack}>{t.common.back}</Secondary>
            </div>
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
            {/* The pin's foot marks the middle of the map. */}
            <svg aria-hidden width="56" height="74" viewBox="0 0 56 74" className="pointer-events-none absolute left-1/2 top-1/2 -ml-7 -mt-[68px] text-sosika-cyan">
              <ellipse cx="28" cy="69" rx="9" ry="3.5" fill="#000" opacity="0.6" />
              <path d="M28 48V68" stroke="currentColor" strokeWidth="5" strokeLinecap="round" />
              <circle cx="28" cy="26" r="24" fill="currentColor" />
              <circle cx="28" cy="26" r="8" className="fill-ground" />
            </svg>
          </>
        )}
        <button type="button" onClick={onBack} aria-label={t.common.back} className="absolute top-5 left-5 w-12 h-12 flex items-center justify-center rounded-full bg-ground border border-edge-3">
          <ArrowLeft className="w-5 h-5" aria-hidden />
        </button>
        {usable && (
          <button type="button" onClick={locate} className="absolute bottom-9 right-5 min-h-[3rem] px-[1.125rem] flex items-center rounded-full bg-ground border border-edge-3 text-[0.875rem] font-bold">
            {t.places.here}
          </button>
        )}
      </div>
      {usable && (
        <section className="relative -mt-[22px] rounded-t-[22px] border-t border-edge-2 bg-ground px-6 pt-[1.375rem] pb-6 max-w-md w-full mx-auto max-h-[60%] overflow-y-auto">
          <h1 className="text-[1.625rem] leading-tight font-extrabold tracking-tight">{t.places.mapTitle}</h1>
          <Field quiet label={t.places.landmarkLabel} placeholder={t.places.landmarkExample} maxLength={120} value={landmark} onChange={(e) => onLandmark(e.target.value)} />
          {problem && <Problem>{problem}</Problem>}
          {zoom < MIN_ZOOM && <p className="mt-2 text-[0.875rem] text-content-tertiary">{t.places.zoomIn}</p>}
          {children}
          <div className="mt-4">
            <Primary onClick={confirm} disabled={zoom < MIN_ZOOM}>
              {confirmLabel}
            </Primary>
          </div>
        </section>
      )}
    </div>
  );
}
