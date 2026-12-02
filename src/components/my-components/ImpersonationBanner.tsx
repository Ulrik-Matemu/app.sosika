import { useCallback, useEffect, useState } from "react";
import { signOut } from "firebase/auth";
import { ShieldAlert } from "lucide-react";
import { auth, customerAuth } from "../../firebase";
import { endImpersonation, readImpersonation } from "../../lib/impersonation";

const BAR_HEIGHT = 40;

/**
 * Always-visible strip while an admin is logged in as a user: who, how long is
 * left, and a way out. It also ends the session when the time is up (the Worker
 * stops accepting the token at the same moment).
 */
export default function ImpersonationBanner() {
  const [session] = useState(() => readImpersonation());
  const [now, setNow] = useState(() => Date.now());

  const exit = useCallback(async () => {
    endImpersonation();
    await Promise.allSettled([signOut(auth), signOut(customerAuth)]);
    window.close(); // works for the tab the console opened
    window.setTimeout(() => window.location.assign("/admin"), 200);
  }, []);

  useEffect(() => {
    if (!session) return;
    document.body.style.paddingTop = `${BAR_HEIGHT}px`;
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      window.clearInterval(t);
      document.body.style.paddingTop = "";
    };
  }, [session]);

  const left = session ? Math.max(0, Math.ceil((session.startedAt + session.sessionSeconds * 1000 - now) / 60000)) : 0;
  useEffect(() => {
    if (session && left === 0) exit();
  }, [session, left, exit]);

  if (!session) return null;
  return (
    <div role="status" className="fixed inset-x-0 top-0 z-[100] flex items-center justify-between gap-3 bg-red-600 px-3 text-sm text-white shadow" style={{ height: BAR_HEIGHT }}>
      <span className="flex min-w-0 items-center gap-2">
        <ShieldAlert className="h-4 w-4 shrink-0" />
        <span className="truncate">
          Logged in as <strong>{session.name}</strong> ({session.type}). What you do here is real, and recorded.
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-3">
        <span className="hidden text-white/80 sm:inline">{left} min left</span>
        <button type="button" onClick={exit} className="rounded-md bg-white px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-white/90">
          Exit
        </button>
      </span>
    </div>
  );
}
