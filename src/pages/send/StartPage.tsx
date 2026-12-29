/** /send: what, from where, to where. */
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import Navbar from "../../components/my-components/navbar";
import { Choice, Problem, Screen, Title, primaryClass } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import type { DeliveryConfig } from "../../services/deliveryApi";
import { useDraft } from "./draftStore";

const ITEMS = ["documents", "clothing", "parcel", "electronics", "other"] as const;

export default function StartPage({ t, onToggle, config }: { t: Dictionary; onToggle: () => void; config: DeliveryConfig }) {
  const { draft, update } = useDraft();
  const { pickup, dropoff } = draft;
  const row = "w-full min-h-[3rem] flex items-center justify-between gap-3 text-left";

  return (
    <Screen t={t} onToggle={onToggle}>
      <Title>{t.send.heading}</Title>
      {config.mode !== "LIVE" && <Problem>{t.send.notLive}</Problem>}
      <Choice label={t.send.item} value={draft.itemType} options={ITEMS.map((value) => ({ value, label: t.items[value] }))} onPick={(itemType) => update({ itemType, key: "" })} />

      <p className="mt-6 text-[0.875rem] font-semibold text-content-secondary">{t.send.from}</p>
      <Link to="/send/pickup" className={row}>
        <span className="font-bold break-words min-w-0">{pickup?.name ?? t.send.choose}</span>
        {pickup && <span className="text-[0.875rem] text-accent-ink font-semibold">{t.common.change}</span>}
      </Link>

      <Link to="/send/dropoff" className="mt-3 min-h-[5.25rem] flex items-center justify-between gap-3 px-5 py-3 rounded-[6px_26px_26px_26px] bg-sosika-cyan text-on-accent">
        <span className="min-w-0 break-words">
          <span className="block text-[1.25rem] font-extrabold">{t.send.to}</span>
          {dropoff && <span className="block text-[0.875rem] font-semibold">{dropoff.name}</span>}
        </span>
        <ArrowRight className="w-5 h-5 flex-none" aria-hidden />
      </Link>

      {pickup && dropoff && (
        <Link to="/send/details" className={`${primaryClass} mt-3`}>
          {t.send.continue}
        </Link>
      )}
      <p className="mt-4 text-[0.875rem] text-content-tertiary">{t.send.note}</p>
      <Link to="/" className="mt-2 mb-24 min-h-[2.75rem] flex items-center font-bold underline">
        {t.send.orderInstead}
      </Link>
      <Navbar labels={{ Home: t.home.navHome, Search: t.home.navSearch, Orders: t.home.navOrders, Cart: t.home.navCart }} />
    </Screen>
  );
}
