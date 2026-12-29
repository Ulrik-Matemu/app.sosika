/** After saving. While only collecting interest, it says plainly that nobody is coming. */
import { Link, Navigate } from "react-router-dom";
import { Route } from "../../components/delivery/Route";
import { Screen, Title, primaryClass } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import { fill } from "../../lib/delivery/lang";
import { readDone } from "./done";

export default function SavedPage({ t, onToggle }: { t: Dictionary; onToggle: () => void }) {
  const done = readDone();
  if (!done) return <Navigate to="/send" replace />;
  const interest = done.status === "interest";
  const item = (t.items as Record<string, string>)[done.item] ?? t.items.other;
  const size = done.size === "medium" ? t.details.medium : t.details.small;
  const fee = done.fee.toLocaleString("en-US");
  const stop = (name: string, sub: string) => (
    <>
      <p className="font-bold leading-snug break-words">{name}</p>
      <p className="text-[0.875rem] text-content-tertiary">{sub}</p>
    </>
  );
  return (
    <Screen t={t} onToggle={onToggle}>
      <div role="status">
        <Title size={42} className="mt-11 mb-3.5">
          {interest ? t.saved.soonTitle : t.saved.sentTitle}
        </Title>
        {interest ? (
          <>
            <p data-notice="not-live" className="text-[1.0625rem] font-bold">
              {t.saved.noRider}
            </p>
            <p className="mt-1.5 leading-relaxed text-content-secondary">{fill(t.saved.body, { town: done.town })}</p>
          </>
        ) : (
          <p>{fill(t.saved.sentBody, { code: done.code })}</p>
        )}
      </div>
      <Route
        className="mt-8"
        stops={[
          { key: "from", content: stop(done.pickup, fill(t.saved.itemLine, { item, size })) },
          { key: "to", content: stop(done.dropoff, interest ? fill(t.saved.priceLater, { fee }) : `TZS ${fee}`) },
        ]}
      />
      <Link to="/" className={`${primaryClass} mt-auto`}>
        {t.common.orderFood}
      </Link>
      <Link to="/" className="mt-1.5 min-h-[3rem] flex items-center justify-center font-bold">
        {t.common.backHome}
      </Link>
    </Screen>
  );
}
