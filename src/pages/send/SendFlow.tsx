/**
 * /send/*: item, pickup, drop-off, details and price, saved. Downloaded only
 * when opened. The form lives in this tab's storage, so going back or reloading
 * keeps it; phone numbers are dropped once it is sent.
 */
import { useEffect } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Blank, Problem, Screen, Title, secondaryClass } from "../../components/delivery/ui";
import { useConfig } from "../../lib/delivery/useConfig";
import { useI18n } from "../../lib/delivery/useI18n";
import posthog from "../../lib/posthog";
import DetailsPage from "./DetailsPage";
import { DraftProvider } from "./draftStore";
import MapPage from "./MapPage";
import NotOpenPage from "./NotOpenPage";
import PlacePage from "./PlacePage";
import SavedPage from "./SavedPage";
import StartPage from "./StartPage";

export default function SendFlow() {
  const { lang, t, toggle } = useI18n();
  const { config, failed, retry } = useConfig();
  const { pathname } = useLocation();

  useEffect(() => {
    window.scrollTo(0, 0); // braces matter: newer browsers return a promise here
  }, [pathname]);
  const mode = config?.mode;
  useEffect(() => {
    if (mode && mode !== "OFF") posthog.capture("delivery_opened", { source: "public", mode });
  }, [mode]);

  if (!t || (!config && !failed)) return <Blank />;

  if (!config || !config.sendItemCard) {
    return (
      <Screen t={t} onToggle={toggle} back="/">
        <Title>{t.home.sendTitle}</Title>
        {failed ? (
          <Problem action={t.common.retry} onAction={retry}>
            {navigator.onLine ? t.errors.network : t.errors.offline}
          </Problem>
        ) : (
          <Problem>{t.send.closed}</Problem>
        )}
        <Link to="/" className={`${secondaryClass} mt-4`}>
          {t.common.backHome}
        </Link>
      </Screen>
    );
  }

  const shared = { t, onToggle: toggle };
  return (
    <DraftProvider>
      <Routes>
        <Route index element={<StartPage {...shared} config={config} />} />
        <Route path="pickup" element={<PlacePage key="pickup" {...shared} lang={lang} side="pickup" live={config.mode === "LIVE"} />} />
        <Route path="dropoff" element={<PlacePage key="dropoff" {...shared} lang={lang} side="dropoff" live={config.mode === "LIVE"} />} />
        <Route path="map/:side" element={<MapPage t={t} live={config.mode === "LIVE"} />} />
        <Route path="details" element={<DetailsPage {...shared} lang={lang} config={config} />} />
        <Route path="not-open" element={<NotOpenPage {...shared} lang={lang} config={config} />} />
        <Route path="saved" element={<SavedPage {...shared} />} />
        <Route path="*" element={<Navigate to="/send" replace />} />
      </Routes>
    </DraftProvider>
  );
}
