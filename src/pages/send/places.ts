import { isPlace, type Place } from "../../lib/delivery/sendDraft";

const KEY = "sosika_send_places";

/** The last few places searched or pinned on this device. */
export function recentPlaces(): Place[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown[];
    return saved.filter(isPlace).slice(0, 3);
  } catch {
    return [];
  }
}

export function remember(place: Place) {
  if (place.source !== "search" && place.source !== "pin") return;
  try {
    const rest = recentPlaces().filter((p) => p.lat !== place.lat || p.lng !== place.lng);
    localStorage.setItem(KEY, JSON.stringify([place, ...rest].slice(0, 3)));
  } catch {
    /* storage blocked */
  }
}

/** Resolves with the phone's position; rejects "denied" or "failed". */
export const currentPosition = () =>
  new Promise<{ lat: number; lng: number }>((resolve, reject) => {
    if (!navigator.geolocation) return reject("failed");
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      (e) => reject(e.code === e.PERMISSION_DENIED ? "denied" : "failed"),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 30_000 }
    );
  });
