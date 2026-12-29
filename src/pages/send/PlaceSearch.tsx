/**
 * Place search, Tanzania only. Google Maps is downloaded the first time the box
 * is used, not before. Each search session has one token, so Google bills the
 * typing and the chosen place together; only the location field is asked for.
 */
import { useEffect, useRef, useState } from "react";
import { MapProvider, useMapLoader } from "../../services/map-provider";
import { Field, Problem } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import type { Place } from "../../lib/delivery/sendDraft";

interface Props {
  t: Dictionary;
  label: string;
  onPick: (place: Place) => void;
  placeholder: string;
  quiet?: boolean;
  accent?: boolean;
}

export default function PlaceSearch({ t, label, onPick, placeholder, quiet, accent }: Props) {
  const [query, setQuery] = useState("");
  const [used, setUsed] = useState(false);
  return (
    <div>
      <Field label={label} quiet={quiet} accent={accent} placeholder={placeholder} value={query} autoComplete="off" onFocus={() => setUsed(true)} onChange={(e) => {
        setQuery(e.target.value);
        setUsed(true);
      }} />
      {used && (
        <MapProvider>
          <Results t={t} query={query.trim()} onPick={onPick} />
        </MapProvider>
      )}
    </div>
  );
}

type State = { status: "idle" | "searching" | "none" | "failed" } | { status: "found"; list: google.maps.places.AutocompletePrediction[] };

function Results({ t, query, onPick }: { t: Dictionary; query: string; onPick: (place: Place) => void }) {
  const { isLoaded, loadError } = useMapLoader();
  const session = useRef<google.maps.places.AutocompleteSessionToken | null>(null);
  const [state, setState] = useState<State>({ status: "idle" });

  useEffect(() => {
    if (!isLoaded || query.length < 3) return setState({ status: "idle" });
    let current = true;
    setState({ status: "searching" });
    const timer = setTimeout(() => {
      try {
        session.current ??= new google.maps.places.AutocompleteSessionToken();
        new google.maps.places.AutocompleteService().getPlacePredictions(
          { input: query, sessionToken: session.current, componentRestrictions: { country: "tz" } },
          (list, status) => {
            if (!current) return;
            if (status === "OK" && list?.length) setState({ status: "found", list });
            else setState({ status: status === "ZERO_RESULTS" || status === "OK" ? "none" : "failed" });
          }
        );
      } catch {
        setState({ status: "failed" });
      }
    }, 350);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [isLoaded, query]);

  function choose(p: google.maps.places.AutocompletePrediction) {
    setState({ status: "searching" });
    new google.maps.places.PlacesService(document.createElement("div")).getDetails(
      { placeId: p.place_id, fields: ["geometry.location"], sessionToken: session.current ?? undefined },
      (found) => {
        session.current = null; // the session ends with the chosen place
        const at = found?.geometry?.location;
        if (!at) return setState({ status: "failed" });
        onPick({ lat: at.lat(), lng: at.lng(), source: "search", name: p.structured_formatting?.main_text || p.description, detail: p.structured_formatting?.secondary_text });
      }
    );
  }

  if (loadError) return <Problem>{t.places.searchFailed}</Problem>;
  return (
    <div aria-live="polite">
      {state.status === "searching" && <p className="mt-2 text-[0.875rem] text-content-tertiary">{t.places.searching}</p>}
      {state.status === "none" && <Problem>{t.places.noResults}</Problem>}
      {state.status === "failed" && <Problem>{navigator.onLine ? t.places.searchFailed : t.errors.offline}</Problem>}
      {state.status === "found" && (
        <ul className="mt-2 divide-y divide-edge-2">
          {state.list.map((p) => (
            <li key={p.place_id}>
              <button type="button" onClick={() => choose(p)} className="w-full min-h-[3rem] py-2 text-left">
                <span className="block text-[0.9375rem] font-semibold">{p.structured_formatting?.main_text || p.description}</span>
                <span className="block text-[0.8125rem] text-content-tertiary">{p.structured_formatting?.secondary_text}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
