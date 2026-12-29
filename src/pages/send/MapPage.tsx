/** /send/map/:side */
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { NotLive } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import type { Side } from "../../lib/delivery/sendDraft";
import { useDraft } from "./draftStore";
import MapView from "./MapView";
import { recentPlaces, remember } from "./places";

export default function MapPage({ t, live }: { t: Dictionary; live: boolean }) {
  const { side } = useParams();
  if (side !== "pickup" && side !== "dropoff") return <Navigate to="/send" replace />;
  return <Picker key={side} t={t} side={side} live={live} />;
}

function Picker({ t, side, live }: { t: Dictionary; side: Side; live: boolean }) {
  const { draft, setPlace, update } = useDraft();
  const navigate = useNavigate();
  const landmarkKey = side === "pickup" ? "pickupLandmark" : "dropoffLandmark";

  return (
    <MapView
      t={t}
      start={draft[side] ?? draft[side === "pickup" ? "dropoff" : "pickup"] ?? recentPlaces()[0] ?? null}
      landmark={draft[landmarkKey]}
      onLandmark={(text) => update({ [landmarkKey]: text })}
      confirmLabel={side === "pickup" ? t.places.pickHere : t.places.bringHere}
      onBack={() => navigate(`/send/${side}`)}
      onConfirm={(point) => {
        const place = { ...point, name: draft[landmarkKey].trim() || t.places.pinned };
        setPlace(side, place);
        remember(place);
        navigate(side === "dropoff" && draft.pickup ? "/send/details" : "/send");
      }}
    >
      {!live && <NotLive>{t.send.notLive}</NotLive>}
    </MapView>
  );
}
