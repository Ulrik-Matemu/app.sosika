/** What the "saved" screen shows. No phone numbers or people's names. */
export interface Done {
  town: string;
  code: string;
  status: string;
  pickup: string;
  dropoff: string;
  item: string;
  size: string;
  fee: number;
}
const KEY = "sosika_send_done";

export const saveDone = (done: Done) => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(done));
  } catch {
    /* storage blocked */
  }
  last = done;
};

let last: Done | null = null;

export function readDone(): Done | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Done | null;
    return saved && typeof saved.town === "string" ? saved : last;
  } catch {
    return last;
  }
}
