/**
 * The two sign-up lists (workers/src/routes/adminDelivery.ts). Viewers get the
 * counts only; support and owners also get `rows`, and the Worker audits that
 * read. No imports here, so the filters can be tested on their own.
 */
export interface RiderRow {
  name: string;
  phone: string;
  town: string;
  hasMotorcycle: boolean;
  hasLicence: boolean;
  lang?: string;
  updatedAt?: string;
}
export interface SenderRow {
  kind: "interest" | "request";
  name: string;
  phone: string;
  /** Null = outside every listed town. */
  town: string | null;
  lang?: string;
  createdAt?: string;
  itemType?: string;
  fee?: number;
}
export interface RiderTown {
  town: string;
  people: number;
  withMotorcycle: number;
  withLicence: number;
}
export interface SenderTown {
  town: string | null;
  people: number;
}
export interface Overview<Row, Town> {
  people: number;
  byTown: Town[];
  /** The Worker read as many records as it will, so the counts may miss older ones. */
  truncated: boolean;
  total?: number;
  rows?: Row[];
}

export const OUTSIDE = "Outside listed towns";

/** One key per town however it was typed; "" for a sender outside every town. */
export const townKey = (town: string | null) => (town ?? "").trim().toLowerCase();

export const filterRiders = (rows: RiderRow[], f: { town: string | null; ready: boolean }) =>
  rows.filter((r) => (f.town === null || townKey(r.town) === f.town) && (!f.ready || (r.hasMotorcycle && r.hasLicence)));

export const filterSenders = (rows: SenderRow[], f: { town: string | null; kind: SenderRow["kind"] | "" }) =>
  rows.filter((r) => (f.town === null || townKey(r.town) === f.town) && (!f.kind || r.kind === f.kind));

/** How many rows are shown, when the Worker has more than it sent; otherwise null. */
export const cappedAt = (data: { total?: number; rows?: unknown[] }) => (data.rows && (data.total ?? 0) > data.rows.length ? data.rows.length : null);

/** wa.me wants the number with its country code and no "+". */
export function chatUrl(phone: string) {
  const digits = phone.replace(/\D/g, "");
  return `https://wa.me/${digits.startsWith("255") ? digits : `255${digits.replace(/^0/, "")}`}`;
}
export const callUrl = (phone: string) => `tel:+${chatUrl(phone).split("/").pop()}`;
