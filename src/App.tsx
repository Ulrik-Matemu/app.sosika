import { BrowserRouter as Router, Routes, Route } from "react-router-dom";
import { MapProvider } from "./services/map-provider";
import { lazy, Suspense, useEffect } from "react";
import "./App.css";
import { TooltipProvider } from "./components/ui/tooltip";
import { analytics, logEvent } from "./firebase";
import { CartProvider } from "./context/cartContext";
import { OrdersProvider } from "./context/OrdersContext";
import { WalletProvider } from "./context/WalletContext";
import { HelmetProvider } from "react-helmet-async";
import PageWrapper from "./services/page-transition";
// import { AuthRedirect } from "./pages/AuthRedirects";
// import VendorPage from "./pages/vendor";
// import Waitlist from "./pages/waitlist";
// import Browser from "./pages/browse";
// import VendorRegistration from "./pages/vendorRegistration";
// import VendorProfile from "./pages/vendor/profile";
// import VendorCatalogPage from "./pages/vendor/menuItems";
// import VendorOrders from "./pages/vendor/orders";
// import MenuItemScreen from "./pages/menuItemScreen";
// import { LocationSetup } from "./pages/LocationSetup";
// import { SavedLocation } from "./hooks/useLocationStorage";
// import { SavedLocationsModal } from "./components/my-components/SavedLocationsModal";
// import { Maintenance } from "./pages/maintenance";
import MoodSelection from "./pages/mood/MoodSelection";
import LocationSelection from "./pages/mood/LocationSelection";
import ResultsPage from "./pages/mood/ResultsPage";
import SearchPage from "./pages/search/SearchPage";
import VendorMenuPage from "./pages/vendor/MenuPage";
import AppEntryTracker from "./components/my-components/AppEntryTracker";
import VendorOnboarding from "./pages/vendor-portal/vendor-onboarding";
import VendorAuthPortal from "./pages/vendor-portal/auth";
import VendorDashboard from "./pages/vendor-portal/dashboard";
import VendorAuthGuard from "./components/my-components/VendorAuthGuard";
import OrdersPage from "./pages/orders/OrdersPage";
import TrackOrderPage from "./pages/orders/TrackOrderPage";
import BiryaniPage from "./pages/biryani/BiryaniPage";
import SosikaCashPage from "./pages/wallet/SosikaCashPage";
import RecipesHub from "./pages/recipes/RecipesHub";
import RecipeCountryPage from "./pages/recipes/RecipeCountryPage";
import RecipeSubcategoryPage from "./pages/recipes/RecipeSubcategoryPage";
import RecipeDetailPage from "./pages/recipes/RecipeDetailPage";
import RecipeSubmitPage from "./pages/recipes/RecipeSubmitPage";
import NotificationHandler from "./components/my-components/notification-handler";
import ImpersonationBanner from "./components/my-components/ImpersonationBanner";
import { useNotifications } from "./hooks/useNotifications";
import ScrollToTop from "./components/my-components/ScrollToTop";
import { AnimatePresence } from "framer-motion";
import { useLocation } from "react-router-dom";
import { AuthProvider } from "./context/AuthContext";
import SettingsPage from "./pages/settings/SettingsPage";
import PreferencesSync from "./components/PreferencesSync";

// The admin console is its own chunk: customers never download it.
const AdminApp = lazy(() => import("./pages/admin/AdminApp"));
// "Log in as" landing page (admin console -> a user's account in a new tab).
const ImpersonatePage = lazy(() => import("./pages/ImpersonatePage"));
// Item delivery: downloaded only when opened.
const RidePage = lazy(() => import("./pages/send/RidePage"));
const SendFlow = lazy(() => import("./pages/send/SendFlow"));
const ReceiverPage = lazy(() => import("./pages/send/ReceiverPage"));

const later = (page: React.ReactNode) => <Suspense fallback={<div className="min-h-screen bg-ground" />}>{page}</Suspense>;

function AnimatedRoutes() {
  const location = useLocation();

  if (location.pathname === "/impersonate") {
    return (
      <Suspense fallback={<div className="min-h-screen bg-ground" />}>
        <ImpersonatePage />
      </Suspense>
    );
  }

  // Admin has its own nested routes; keying it by pathname (as below) would
  // remount the whole console on every section change.
  if (location.pathname === "/admin" || location.pathname.startsWith("/admin/")) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-ground" />}>
        <Routes>
          <Route path="/admin/*" element={<AdminApp />} />
        </Routes>
      </Suspense>
    );
  }

  // One screen with steps inside it: not remounted on each step like the pages below.
  if (location.pathname === "/send" || location.pathname.startsWith("/send/")) {
    return later(
      <Routes>
        <Route path="/send/*" element={<SendFlow />} />
      </Routes>
    );
  }

  return (
    <AnimatePresence mode="wait">
      <PageWrapper key={location.pathname}>
        <Routes location={location} key={location.pathname}>
          <Route path="/" element={<MoodSelection />} />
          <Route path="/mood" element={<MoodSelection />} />
          {/* Google Maps is loaded by the screens that use it, not by every page. */}
          <Route path="/mood/location" element={<MapProvider><LocationSelection /></MapProvider>} />
          <Route path="/mood/results" element={<ResultsPage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/ride" element={later(<RidePage />)} />
          <Route path="/l/:token" element={later(<ReceiverPage />)} />
          <Route path="/vendor/:vendorId/menu" element={<VendorMenuPage />} />
          <Route path="/vendor-onboarding" element={<MapProvider><VendorOnboarding /></MapProvider>} />
          <Route path="/vendor-auth" element={<VendorAuthPortal />} />
          <Route path="/orders" element={<OrdersPage />} />
      <Route path="/settings" element={<SettingsPage />} />
          <Route path="/track/:orderId" element={<TrackOrderPage />} />
          <Route path="/biryani" element={<BiryaniPage />} />
          <Route path="/sosika-cash" element={<SosikaCashPage />} />

          {/* Recipes Module Routes */}
          <Route path="/recipes" element={<RecipesHub />} />
          <Route path="/recipes/submit" element={<RecipeSubmitPage />} />
          <Route path="/recipes/:country" element={<RecipeCountryPage />} />
          <Route path="/recipes/:country/:subcategory" element={<RecipeSubcategoryPage />} />
          <Route path="/recipes/:country/:subcategory/:slug" element={<RecipeDetailPage />} />

          {/* Protected Vendor Routes */}
          <Route element={<VendorAuthGuard />}>
            <Route path="/vendor-dashboard" element={<MapProvider><VendorDashboard /></MapProvider>} />
          </Route>
        </Routes>
      </PageWrapper>
    </AnimatePresence>
  );
}

function App() {
  useNotifications();

  useEffect(() => {
    const sessionStart = Date.now();

    const handleBeforeUnload = () => {
      const sessionEnd = Date.now();
      const durationMs = sessionEnd - sessionStart;

      logEvent(analytics, "session_duration", {
        duration_seconds: Math.floor(durationMs / 1000),
      });
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, []);

  return (
    <>
      <AppEntryTracker />
      <ImpersonationBanner />
      <NotificationHandler />
      <HelmetProvider>
          <CartProvider>
            <AuthProvider>
              <OrdersProvider>
                <PreferencesSync />
              <WalletProvider>
                <Router>
                  <ScrollToTop />
                  <TooltipProvider>
                    <AnimatedRoutes />
                  </TooltipProvider>
                </Router>
              </WalletProvider>
            </OrdersProvider>
            </AuthProvider>
          </CartProvider>
      </HelmetProvider>
    </>
  );
}

export default App;
