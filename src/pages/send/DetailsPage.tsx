/** /send/details: the price, a few details, and save (or send). */
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Route } from "../../components/delivery/Route";
import { Choice, Field, NotLive, Problem, Screen, Title, primaryClass, secondaryClass } from "../../components/delivery/ui";
import type { Dictionary } from "../../i18n/en";
import { parseShillings, validPhone } from "../../lib/delivery/forms";
import { errorText, fill, type Lang } from "../../lib/delivery/lang";
import { requestBody } from "../../lib/delivery/sendDraft";
import { useTurnstile } from "../../lib/delivery/useTurnstile";
import posthog from "../../lib/posthog";
import { codeOf, getQuote, sendRequest, type DeliveryConfig, type Quote } from "../../services/deliveryApi";
import { useDraft } from "./draftStore";
import { saveDone } from "./done";

/** The server holds a price for 15 minutes. Counted from when it arrived, so a wrong phone clock doesn't matter. */
const QUOTE_MS = 15 * 60_000;
/** Errors that a fresh price fixes. */
const STALE = ["quote-expired", "quote-used", "quote-not-found", "town-closed"];

type Priced = Extract<Quote, { serviceable: true }>;
type PriceState = { status: "loading" } | { status: "ok"; quote: Priced; at: number } | { status: "problem"; text: string; retry: boolean };

export default function DetailsPage({ t, lang, onToggle, config }: { t: Dictionary; lang: Lang; onToggle: () => void; config: DeliveryConfig }) {
  const { draft, update, clear } = useDraft();
  const { pickup, dropoff } = draft;
  const navigate = useNavigate();
  const bot = useTurnstile();
  const [price, setPrice] = useState<PriceState>({ status: "loading" });
  const [checked, setChecked] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshed, setRefreshed] = useState(false);
  const lock = useRef(false);
  const asked = useRef(0);
  const sent = useRef(false);
  // Once the price at the top has scrolled away, it moves beside the button.
  const [priceAway, setPriceAway] = useState(false);
  const watcher = useRef<IntersectionObserver | null>(null);
  const priceBox = useCallback((node: HTMLDivElement | null) => {
    watcher.current?.disconnect();
    if (!node) return;
    watcher.current = new IntersectionObserver(([entry]) => setPriceAway(!entry.isIntersecting));
    watcher.current.observe(node);
  }, []);
  const live = config.mode === "LIVE";

  const fetchPrice = useCallback(async () => {
    if (!pickup || !dropoff) return;
    const mine = ++asked.current;
    setPrice({ status: "loading" });
    const point = (p: typeof pickup) => ({ lat: p.lat, lng: p.lng, source: p.source });
    try {
      const quote = await getQuote(point(pickup), point(dropoff));
      if (mine !== asked.current) return;
      if (quote.serviceable) {
        setPrice({ status: "ok", quote, at: Date.now() });
        posthog.capture("delivery_price_seen", { source: "public", mode: config.mode, town: quote.town.name, fee: quote.fee });
        return;
      }
      const openTown = quote.town && config.towns.includes(quote.town.name);
      if (quote.reason === "town-not-open" || (quote.reason === "outside-towns" && !openTown)) {
        update({ notOpenTown: quote.town?.name ?? "" });
        navigate("/send/not-open", { replace: true });
      } else if (quote.reason === "price-unavailable") {
        setPrice({ status: "problem", text: t.details.priceFailed, retry: true });
      } else {
        const text = quote.reason === "trip-too-long" ? t.details.tripTooLong : t.details.differentTowns;
        setPrice({ status: "problem", text, retry: false });
      }
    } catch (e) {
      if (mine === asked.current) setPrice({ status: "problem", text: errorText(t.errors, codeOf(e)), retry: true });
    }
    // The places are compared by value: a new price only when a point really moves.
  }, [pickup?.lat, pickup?.lng, dropoff?.lat, dropoff?.lng, config.mode, t]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void fetchPrice();
  }, [fetchPrice]);

  if (sent.current) return null;
  if (!pickup || !dropoff) return <Navigate to="/send" replace />;

  const value = parseShillings(draft.value);
  const max = config.maxItemValueTzs ?? 0;
  const problems = checked
    ? {
        sender: validPhone(draft.senderPhone) ? undefined : t.errors["phone-invalid"],
        receiver: !live || validPhone(draft.receiverPhone) ? undefined : t.errors["phone-invalid"],
        value: value === null ? t.errors["value-invalid"] : value > max ? t.errors["value-too-high"] : undefined,
      }
    : {};

  async function submit(e: FormEvent) {
    e.preventDefault();
    setChecked(true);
    setRefreshed(false);
    setError(null);
    if (lock.current || price.status !== "ok") return;
    if (!validPhone(draft.senderPhone) || (live && !validPhone(draft.receiverPhone)) || value === null || value > max) return;
    if (Date.now() - price.at >= QUOTE_MS) {
      setRefreshed(true);
      return void fetchPrice();
    }
    lock.current = true;
    setSending(true);
    try {
      // The same key on every retry, so a lost reply can't make a second request.
      const key = draft.key || crypto.randomUUID();
      if (!draft.key) update({ key });
      const result = await sendRequest(requestBody({ ...draft, key }, { quoteId: price.quote.quoteId, live, lang, value, turnstileToken: await bot.token() }));
      sent.current = true;
      saveDone({ town: price.quote.town.name, code: result.code, status: result.status, pickup: pickup!.name, dropoff: dropoff!.name, item: draft.itemType, size: draft.size, fee: price.quote.fee });
      clear(); // phone numbers don't stay on the device once sent
      navigate("/send/saved", { replace: true });
    } catch (err) {
      const code = codeOf(err);
      if (STALE.includes(code)) {
        setRefreshed(code !== "town-closed");
        void fetchPrice();
      } else setError(code);
    } finally {
      lock.current = false;
      setSending(false);
    }
  }

  const fee = price.status === "ok" ? `TZS ${price.quote.fee.toLocaleString("en-US")}` : null;
  /** A trip that can't be priced shows why, and no form. */
  const blocked = price.status === "problem";
  const stop = (key: "pickupLandmark" | "dropoffLandmark", label: string, place: string) => (
    <>
      <p className="leading-snug font-bold break-words">{place}</p>
      {!blocked && <Field label={label} hideLabel placeholder={label} maxLength={120} value={draft[key]} onChange={(e) => update({ [key]: e.target.value })} />}
    </>
  );

  return (
    <Screen t={t} onToggle={onToggle} back="/send/dropoff">
      <Title className="mt-2.5 mb-5">{live ? t.details.title : t.details.titleInterest}</Title>
      <Route
        gap="pb-3.5"
        stops={[
          { key: "from", content: stop("pickupLandmark", t.details.pickupLandmark, pickup.name) },
          { key: "to", content: stop("dropoffLandmark", t.details.dropoffLandmark, dropoff.name) },
        ]}
      />

      <div ref={priceBox} data-price aria-live="polite" className="mt-4">
        {price.status === "loading" && <p className="min-h-[3.5rem] flex items-center text-content-tertiary">{t.details.gettingPrice}</p>}
        {price.status === "problem" && (
          <>
            <Problem action={price.retry ? t.common.retry : undefined} onAction={() => void fetchPrice()}>
              {price.text}
            </Problem>
            {!price.retry && (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Link to="/send/pickup" className={secondaryClass}>
                  {t.send.from}
                </Link>
                <Link to="/send/dropoff" className={secondaryClass}>
                  {t.send.to}
                </Link>
              </div>
            )}
          </>
        )}
        {price.status === "ok" && (
          <div className="flex flex-wrap items-end justify-between gap-x-3">
            <p className="font-mono text-[1.875rem] leading-none font-extrabold tracking-tight">{fee}</p>
            <p className="text-[0.875rem] font-semibold text-content-tertiary">
              {fill(t.details.distance, { km: price.quote.distanceKm })}
              {live && ` · ${draft.payer === "sender" ? t.details.payAtPickup : t.details.payAtDropoff}`}
            </p>
          </div>
        )}
      </div>
      {!live && <NotLive>{t.send.notLive}</NotLive>}

      {!blocked && (
        <form onSubmit={submit} noValidate className="flex flex-col flex-1">
          <Choice
            stacked
            label={t.details.size}
            value={draft.size}
            options={[
              { value: "small", label: t.details.small, hint: t.details.smallHint },
              { value: "medium", label: t.details.medium, hint: t.details.mediumHint },
            ]}
            onPick={(size) => update({ size })}
          />
          <div className={`mt-3 ${live ? "grid grid-cols-2 gap-3 items-end" : ""}`}>
            <Field label={t.details.yourPhone} type="tel" inputMode="tel" autoComplete="tel" placeholder="07" value={draft.senderPhone} onChange={(e) => update({ senderPhone: e.target.value })} error={problems.sender} />
            {live && <Field label={t.details.theirPhone} type="tel" inputMode="tel" autoComplete="off" placeholder="07" value={draft.receiverPhone} onChange={(e) => update({ receiverPhone: e.target.value })} error={problems.receiver} />}
          </div>
          <Choice
            stacked
            label={t.details.payer}
            value={draft.payer}
            options={[
              { value: "sender", label: t.details.iPay },
              { value: "receiver", label: t.details.theyPay },
            ]}
            onPick={(payer) => update({ payer })}
          />
          <div className="mt-2">
            <Field label={t.details.worth} inputMode="numeric" placeholder={fill(t.details.worthExample, { max: max.toLocaleString("en-US") })} value={draft.value} onChange={(e) => update({ value: e.target.value })} error={problems.value} />
          </div>

          <div data-savebar className="sticky bottom-0 z-10 -mx-6 mt-5 border-t border-edge-2 bg-ground px-6 py-3">
            {refreshed && <Problem>{t.details.priceRefreshed}</Problem>}
            {error && <Problem>{errorText(t.errors, error)}</Problem>}
            <div ref={bot.ref} />
            <div className={`flex flex-wrap items-center gap-3 ${refreshed || error ? "mt-3" : ""}`}>
              {priceAway && fee && <p className="font-mono text-[1.25rem] font-extrabold whitespace-nowrap">{fee}</p>}
              <button type="submit" disabled={sending || price.status !== "ok"} className={`${primaryClass} !w-auto flex-1 min-w-[min(11rem,100%)]`}>
                {sending ? t.details.saving : live ? t.details.send : t.details.save}
              </button>
            </div>
          </div>
          <p className="text-[0.8125rem] leading-relaxed text-content-tertiary">
            {live ? t.details.banned : t.details.bannedInterest} {!live && t.details.keep}
          </p>
        </form>
      )}
    </Screen>
  );
}
