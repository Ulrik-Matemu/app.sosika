/**
 * The console's sections: one list drives the sidebar, the routes and the
 * quick search. Add a section here and it appears everywhere.
 */
import { lazy, type ComponentType, type LazyExoticComponent } from "react";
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
      { path: "orders", label: "Orders", icon: Package, keywords: "order status customer", component: lazy(() => import("./sections/OrdersSection")) },
      { path: "map", label: "Map", icon: Map, keywords: "geo delivery areas location", component: lazy(() => import("./sections/MapSection")) },
    ],
  },
  {
    label: "Messaging",
    sections: [{ path: "push", label: "Push notifications", icon: Bell, keywords: "fcm notification broadcast", component: lazy(() => import("./sections/PushSection")) }],
  },
  {
    label: "People",
    sections: [{ path: "vendors", label: "Vendors", icon: Store, keywords: "merchant restaurant approve", component: lazy(() => import("./sections/VendorsSection")) }],
  },
  {
    label: "Catalog",
    sections: [
      { path: "menu", label: "Menu items", icon: UtensilsCrossed, keywords: "food price item", component: lazy(() => import("./sections/MenuSection")) },
      { path: "featured", label: "Featured", icon: Flame, keywords: "carousel picks", component: lazy(() => import("./sections/FeaturedSection")) },
      { path: "promotions", label: "Promotions", icon: Megaphone, keywords: "banner promo", component: lazy(() => import("./sections/PromotionsSection")) },
      { path: "recipes", label: "Recipes", icon: BookOpen, keywords: "recipe review ai", component: lazy(() => import("./sections/RecipesSection")) },
      { path: "photos", label: "Photo rewards", icon: Camera, keywords: "food photo moderation", component: lazy(() => import("./sections/PhotosSection")) },
    ],
  },
  {
    label: "Money",
    sections: [
      { path: "wallets", label: "Wallets", icon: Wallet, keywords: "sosika cash credit refund", component: lazy(() => import("./sections/WalletsSection")) },
      { path: "free-delivery", label: "Free delivery", icon: Gift, keywords: "pass", component: lazy(() => import("./sections/FreeDeliverySection")) },
      { path: "pricing", label: "Pricing", icon: DollarSign, keywords: "fees tariff delivery fee", component: lazy(() => import("./sections/PricingSection")) },
    ],
  },
];

export const ALL_SECTIONS = ADMIN_NAV.flatMap((g) => g.sections);
