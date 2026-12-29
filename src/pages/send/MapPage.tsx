/** /send/map/:side */
import { Navigate, useNavigate, useParams } from "react-router-dom";
import type { Dictionary } from "../../i18n/en";
import type { Side } from "../../lib/delivery/sendDraft";
import { useDraft } from "./draftStore";
import MapView from "./MapView";
import { recentPlaces, remember } from "./places";

export default function MapPage({ t }: { t: Dictionary }) {
  const { side } = useParams();
  if (side !== "pickup" && side !== "dropoff") return <Navigate to="/send" replace />;
  return <Picker key={side} t={t} side={side} />;
}

function Picker({ t, side }: { t: Dictionary; side: Side }) {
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
    />
  );
}
