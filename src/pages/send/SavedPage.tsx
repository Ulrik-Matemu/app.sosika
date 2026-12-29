/** After saving. While only collecting interest, it says plainly that nobody is coming. */
import { Link, Navigate } from "react-router-dom";
import { Screen, Title, primaryClass, secondaryClass } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import { fill } from "../../lib/delivery/lang";
import { readDone } from "./done";

export default function SavedPage({ t, onToggle }: { t: Dictionary; onToggle: () => void }) {
  const done = readDone();
  if (!done) return <Navigate to="/send" replace />;
  const interest = done.status === "interest";
  return (
    <Screen t={t} onToggle={onToggle}>
      <div role="status" className="flex-1 flex flex-col justify-center">
        <Title>{interest ? t.saved.soonTitle : t.saved.sentTitle}</Title>
        {interest ? (
          <>
            <p className="text-[1.0625rem] font-bold">{t.saved.noRider}</p>
            <p className="mt-3 text-content-secondary">{fill(t.saved.body, { town: done.town })}</p>
          </>
        ) : (
          <p>{fill(t.saved.sentBody, { code: done.code })}</p>
        )}
      </div>
      <Link to="/" className={primaryClass}>
        {t.common.orderFood}
      </Link>
      <Link to="/" className={`${secondaryClass} mt-3`}>
        {t.common.backHome}
      </Link>
    </Screen>
  );
}
