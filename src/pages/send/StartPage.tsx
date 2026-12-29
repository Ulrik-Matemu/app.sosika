/** /send: what, from where, to where. */
import { Link } from "react-router-dom";
import { ArrowRight, ChevronRight } from "lucide-react";
import Navbar from "../../components/my-components/navbar";
import { Route, type Stop } from "../../components/delivery/Route";
import { Choice, NotLive, Screen, Title, primaryClass } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import type { DeliveryConfig } from "../../services/deliveryApi";
import { useDraft } from "./draftStore";

const ITEMS = ["documents", "clothing", "parcel", "electronics", "other"] as const;

export default function StartPage({ t, onToggle, config }: { t: Dictionary; onToggle: () => void; config: DeliveryConfig }) {
  const { draft, update } = useDraft();
  const { pickup, dropoff } = draft;
  const both = !!pickup && !!dropoff;

  /** A chosen (or still empty) place: the whole row opens it, and says so in cyan. */
  const row = (to: string, label: string, name: string | undefined) => (
    <Link to={to} className="min-h-[3rem] block">
      <span className="block text-[0.875rem] font-semibold text-content-tertiary">{label}</span>
      <span className="flex items-center justify-between gap-3 min-h-[2.25rem] border-b border-edge-2 pb-1">
        <span className={`min-w-0 break-words text-[1.0625rem] font-bold ${name ? "" : "text-content-tertiary"}`}>{name ?? t.send.notChosen}</span>
        <span className="flex-none text-[0.875rem] font-bold text-accent-ink">{name ? t.common.change : t.send.choose}</span>
      </span>
    </Link>
  );

  const stops: Stop[] = [
    {
      key: "item",
      content: <Choice label={t.send.item} value={draft.itemType} options={ITEMS.map((value) => ({ value, label: t.items[value] }))} onPick={(itemType) => update({ itemType, key: "" })} />,
    },
    { key: "from", content: row("/send/pickup", t.send.from, pickup?.name) },
    both
      ? { key: "to", content: row("/send/dropoff", t.send.to, dropoff.name) }
      : {
          key: "to",
          bare: true,
          content: (
            <Link to="/send/dropoff" className="relative min-h-[5.25rem] flex items-center justify-between gap-3 px-[1.375rem] py-3 rounded-[6px_26px_26px_26px] bg-sosika-cyan text-on-accent">
              <span className="min-w-0 break-words">
                <span className="block text-[1.3125rem] leading-tight font-extrabold tracking-tight">{t.send.to}</span>
                {dropoff && <span className="block text-[0.875rem] font-semibold">{dropoff.name}</span>}
              </span>
              <ArrowRight className="w-7 h-7 flex-none" strokeWidth={3} aria-hidden />
            </Link>
          ),
        },
  ];

  return (
    <Screen t={t} onToggle={onToggle}>
      <Title size={42} className="mt-7 mb-3">
        {t.send.heading}
      </Title>
      {config.mode !== "LIVE" && <NotLive>{t.send.notLive}</NotLive>}
      {/* The item pills bring their own top margin; the marker sits level with their label. */}
      <Route stops={stops} className="[&_.mt-4]:mt-0" />
      {both && (
        <Link to="/send/details" className={`${primaryClass} mt-4`}>
          {t.send.continue}
        </Link>
      )}
      <p className="mt-3.5 text-[0.875rem] leading-snug text-content-tertiary">{t.send.note}</p>
      <Link to="/" className="mt-auto mb-24 min-h-[3.75rem] flex items-center justify-between gap-3 border-y border-edge-2 font-bold">
        {t.send.orderInstead}
        <ChevronRight className="w-5 h-5 text-content-tertiary" aria-hidden />
      </Link>
      <Navbar labels={{ Home: t.home.navHome, Search: t.home.navSearch, Orders: t.home.navOrders, Cart: t.home.navCart }} />
    </Screen>
  );
}
