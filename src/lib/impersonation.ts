/**
 * "Log in as": an admin signs into a user's account in a separate browser tab
 * (src/pages/ImpersonatePage.tsx), to see and do what the user sees.
 *
 * The tab's sign-in must not touch the admin's own session, which lives in the
 * browser's shared storage. So in an impersonation tab both Firebase Auth
 * instances keep their session in sessionStorage, which belongs to that tab
 * alone (src/firebase.ts reads impersonationBoot()). The admin's other tabs
 * never notice.
 *
 * This file must not import firebase.ts (firebase.ts imports it).
 */
export const IMPERSONATE_PATH = "/impersonate";
const KEY = "sosika_imp";

export type ImpersonatedType = "customer" | "vendor" | "rider";

export interface ImpersonationSession {
  uid: string;
  name: string;
  type: ImpersonatedType;
  /** ms since epoch when the log-in happened. */
  startedAt: number;
  /** How long the session may last, in seconds (the Worker enforces the same limit). */
  sessionSeconds: number;
}

const valid = (s: unknown): s is ImpersonationSession => {
  const x = s as Partial<ImpersonationSession> | null;
  return Boolean(x && typeof x.uid === "string" && typeof x.name === "string" && ["customer", "vendor", "rider"].includes(String(x.type)) && typeof x.startedAt === "number" && typeof x.sessionSeconds === "number");
};

export function readImpersonation(): ImpersonationSession | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const s: unknown = JSON.parse(raw);
    if (!valid(s)) return null;
    return Date.now() - s.startedAt > s.sessionSeconds * 1000 ? null : s;
  } catch {
    return null;
  }
}

export const isImpersonating = () => readImpersonation() !== null;

export function startImpersonation(s: ImpersonationSession): void {
  sessionStorage.setItem(KEY, JSON.stringify(s));
}

export function endImpersonation(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* storage blocked: nothing to clear */
  }
}

/** True in an impersonation tab, including the first load of the sign-in page itself. */
export const impersonationBoot = () => (typeof window !== "undefined" && window.location.pathname === IMPERSONATE_PATH) || isImpersonating();

/** The link the console opens: the token travels in the URL fragment, which is never sent to a server and is wiped on arrival. */
export function impersonationUrl(origin: string, p: { token: string; type: ImpersonatedType; uid: string; name: string; sessionSeconds: number }): string {
  const q = new URLSearchParams({ token: p.token, type: p.type, uid: p.uid, name: p.name, session: String(p.sessionSeconds) });
  return `${origin}${IMPERSONATE_PATH}#${q.toString()}`;
}
