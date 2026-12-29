/**
 * The console's sections: one list drives the sidebar, the routes and the
 * quick search. Add a section here and it appears everywhere.
 */
import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import { atLeast, type AdminRole } from "../../lib/adminRole";
import {
  BookOpen,
  Camera,
  DollarSign,
  Flame,
  Gift,
  LayoutDashboard,
  Map,
  Megaphone,
  Bell,
  Package,
  Store,
  UtensilsCrossed,
  Wallet,
  Activity,
  MessageSquareText,
  Link2,
  Globe,
  Users,
  HeartPulse,
  ScrollText,
  Contact,
  Radar,
  ShieldCheck,
  Settings,
  UserRound,
  Bike,
  ClipboardList,
  type LucideIcon,
} from "lucide-react";

export interface AdminSection {
  /** URL under /admin ("" is the index). */
  path: string;
  label: string;
  icon: LucideIcon;
  /** Shown in quick search to help find it. */
  keywords?: string;
  component: LazyExoticComponent<ComponentType>;
  /** Lowest role that sees this section (default: everyone). The Worker and firestore.rules enforce the same. */
  minRole?: AdminRole;
}

export interface AdminGroup {
  label: string | null;
  sections: AdminSection[];
}

export const ADMIN_NAV: AdminGroup[] = [
  {
    label: null,
    sections: [{ path: "", label: "Overview", icon: LayoutDashboard, keywords: "home dashboard revenue gmv", component: lazy(() => import("./sections/OverviewSection")) }],
  },
  {
    label: "Operations",
    sections: [
      { path: "live", label: "Live", icon: Activity, keywords: "ops board pending attention now", component: lazy(() => import("./sections/LiveSection")) },
      { path: "orders", label: "Orders", icon: Package, keywords: "order status customer", component: lazy(() => import("./sections/OrdersSection")) },
      { path: "map", label: "Map", icon: Map, keywords: "geo delivery areas location", component: lazy(() => import("./sections/MapSection")) },
    ],
  },
  {
    label: "Messaging",
    sections: [
      { path: "sms", label: "SMS", icon: MessageSquareText, keywords: "sendafrica delivery credits balance", component: lazy(() => import("./sections/SmsSection")) },
      { path: "links", label: "Vendor links", icon: Link2, keywords: "open accept link funnel", component: lazy(() => import("./sections/LinksSection")) },
      { path: "push", label: "Push notifications", icon: Bell, keywords: "fcm notification broadcast", component: lazy(() => import("./sections/PushSection")), minRole: "owner" },
    ],
  },
  {
    label: "People",
    sections: [
      { path: "accounts", label: "Accounts", icon: Contact, keywords: "users create edit details reset password pin block customers vendors riders", component: lazy(() => import("./sections/AccountsSection")) },
      { path: "activity", label: "Activity", icon: Radar, keywords: "online last seen dormant inactive attention stuck waiting", component: lazy(() => import("./sections/ActivitySection")) },
      { path: "customers", label: "Customers", icon: UserRound, keywords: "users accounts block sign out", component: lazy(() => import("./sections/CustomersSection")) },
      { path: "vendors", label: "Vendors", icon: Store, keywords: "merchant restaurant approve scorecard", component: lazy(() => import("./sections/VendorsSection")) },
      { path: "riders", label: "Riders", icon: Bike, keywords: "rider kyc boda", component: lazy(() => import("./sections/RidersSection")) },
      { path: "signups", label: "Sign-ups", icon: ClipboardList, keywords: "rider sender interest ride delivery waiting list town", component: lazy(() => import("./sections/SignupsSection")) },
    ],
  },
  {
    label: "Catalog",
    sections: [
      { path: "menu", label: "Menu items", icon: UtensilsCrossed, keywords: "food price item", component: lazy(() => import("./sections/MenuSection")), minRole: "owner" },
      { path: "featured", label: "Featured", icon: Flame, keywords: "carousel picks", component: lazy(() => import("./sections/FeaturedSection")), minRole: "owner" },
      { path: "promotions", label: "Promotions", icon: Megaphone, keywords: "banner promo", component: lazy(() => import("./sections/PromotionsSection")), minRole: "owner" },
      { path: "recipes", label: "Recipes", icon: BookOpen, keywords: "recipe review ai", component: lazy(() => import("./sections/RecipesSection")), minRole: "owner" },
      { path: "photos", label: "Photo rewards", icon: Camera, keywords: "food photo moderation", component: lazy(() => import("./sections/PhotosSection")), minRole: "owner" },
    ],
  },
  {
    label: "Money",
    sections: [
      { path: "wallets", label: "Wallets", icon: Wallet, keywords: "sosika cash credit refund", component: lazy(() => import("./sections/WalletsSection")), minRole: "owner" },
      { path: "free-delivery", label: "Free delivery", icon: Gift, keywords: "pass", component: lazy(() => import("./sections/FreeDeliverySection")), minRole: "owner" },
      { path: "pricing", label: "Pricing", icon: DollarSign, keywords: "fees tariff delivery fee", component: lazy(() => import("./sections/PricingSection")), minRole: "owner" },
    ],
  },
  {
    label: "Growth",
    sections: [
      { path: "web", label: "Web", icon: Globe, keywords: "posthog visitors analytics pages speed errors", component: lazy(() => import("./sections/WebSection")) },
      { path: "customers-insights", label: "Customer insights", icon: Users, keywords: "repeat returning heatmap top items", component: lazy(() => import("./sections/CustomersInsightsSection")) },
    ],
  },
  {
    label: "System",
    sections: [
      { path: "health", label: "Health", icon: HeartPulse, keywords: "cron errors heartbeat rebuild audit", component: lazy(() => import("./sections/HealthSection")) },
      { path: "audit", label: "Audit log", icon: ScrollText, keywords: "who changed history admin actions", component: lazy(() => import("./sections/AuditSection")) },
      { path: "security", label: "Security", icon: ShieldCheck, keywords: "two-step mfa 2fa authenticator role access owner support viewer", component: lazy(() => import("./sections/SecuritySection")) },
      { path: "settings", label: "Settings", icon: Settings, keywords: "vendor links timeouts alerts", component: lazy(() => import("./sections/SettingsSection")), minRole: "owner" },
    ],
  },
];

export const ALL_SECTIONS = ADMIN_NAV.flatMap((g) => g.sections);

const visible = (s: AdminSection, role: AdminRole) => !s.minRole || atLeast(role, s.minRole);

/** The nav a role actually gets (groups left empty are dropped). */
export const navFor = (role: AdminRole): AdminGroup[] =>
  ADMIN_NAV.map((g) => ({ ...g, sections: g.sections.filter((s) => visible(s, role)) })).filter((g) => g.sections.length > 0);

export const sectionsFor = (role: AdminRole) => ALL_SECTIONS.filter((s) => visible(s, role));
