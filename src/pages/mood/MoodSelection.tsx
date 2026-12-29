import { useState, useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { useMood } from "../../hooks/useMood";
import { useDropCountdown } from "../../hooks/useDropCountdown";
import { useLocationStorage } from "../../hooks/useLocationStorage";
import posthog from "./../../lib/posthog";
import { ArrowRight, Search, Settings as SettingsIcon } from "lucide-react";
import { LangButton } from "../../components/delivery/ui";
import { Route } from "../../components/delivery/Route";
import { fill } from "../../lib/delivery/lang";
import DropCard from "../../components/my-components/DropCard";
import Navbar from "../../components/my-components/navbar";
import { useConfig } from "../../lib/delivery/useConfig";
import { useI18n } from "../../lib/delivery/useI18n";

const allMealTypes = [
  { name: "Breakfast", icon: "/icons/categories/breakfast.png", timeRange: [5, 11] as const },
  { name: "Lunch", icon: "/icons/categories/lunch.png", timeRange: [11, 16] as const },
  { name: "Dinner", icon: "/icons/categories/dinner2.png", timeRange: [16, 23] as const },
  { name: "Drink", icon: "/icons/categories/drinks.png", timeRange: null },
  { name: "Snack", icon: "/icons/categories/snacks.png", timeRange: null },
  { name: "Nearby", icon: "/icons/categories/nearby.png", timeRange: null }
];

const getMealTypeByTime = (): string => {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 11) return "Breakfast";
  if (hour >= 11 && hour < 16) return "Lunch";
  return "Dinner";
};

const getGreeting = (): string => {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  if (hour >= 17 && hour < 21) return "Good evening";
  return "Late night cravings?";
};

export default function MoodSelection() {
  const [customMood, setCustomMood] = useState("");
  const [selectedMood, setSelectedMood] = useState<string>("");
  const { setMood } = useMood();
  const navigate = useNavigate();
  const dropCountdown = useDropCountdown();
  const { locations } = useLocationStorage();
  const currentLocationLabel = locations[0]?.address?.split(",")[0]?.trim() || "Set location";

  // Item delivery. Until the config is read, when it can't be, and while it has
  // nothing to offer, this page is exactly the food home, in English.
  const { config } = useConfig();
  const offering = !!config && (config.sendItemCard || config.riderForm);
  const { t, toggle } = useI18n(offering);
  const h = offering ? t?.home : undefined;
  const mealName = (name: string) => h?.[name.toLowerCase() as "breakfast" | "lunch" | "dinner" | "drink" | "snack" | "nearby"] ?? name;
  const greeting = () => {
    if (!h) return `${getGreeting()}`;
    const words = { "Good morning": h.morning, "Good afternoon": h.afternoon, "Good evening": h.evening, "Late night cravings?": h.lateNight };
    return words[getGreeting() as keyof typeof words];
  };

  const currentMealType = useMemo(() => getMealTypeByTime(), []);

  const smartMoods = useMemo(() => {
    const mealOption = allMealTypes.find(m => m.name === currentMealType);
    const drink = allMealTypes.find(m => m.name === "Drink");
    const snack = allMealTypes.find(m => m.name === "Snack");
    const nearby = allMealTypes.find(m => m.name === "Nearby");
    return [mealOption, drink, snack, nearby].filter(Boolean) as typeof allMealTypes;
  }, [currentMealType]);

  const handleSelect = (mood: string) => {
    setMood(mood);
    setSelectedMood(mood);
    posthog.capture("mood_selected", { mood: mood });
    setTimeout(() => {
      navigate("/mood/results");
    }, 200);
  };

  const containerVariants = {
    hidden: { opacity: 0 },
    visible: {
      opacity: 1,
      transition: { staggerChildren: 0.08, delayChildren: 0.1 },
    },
  };

  const itemVariants = {
    hidden: { y: 24, opacity: 0 },
    visible: {
      y: 0,
      opacity: 1,
      transition: ({ duration: 0.4, ease: 'easeOut' } as unknown) as any
    },
  };

  return (
    <div className="min-h-screen bg-ground text-content pb-28">
      <motion.div
        className="max-w-md mx-auto px-5 pt-6"
        variants={containerVariants}
        initial="hidden"
        animate="visible"
      >
        {/* Header: wordmark + editable location chip */}
        <motion.div variants={itemVariants} className="flex items-center justify-between mb-8">
          <h1 className="text-accent-ink font-brand font-black text-[19px] tracking-[-0.02em]">
            Sosika
          </h1>
          <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate("/mood/location")}
            className="flex items-center gap-[7px] bg-surface-2 border border-edge-2 rounded-full px-3 py-[7px]"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-sosika-cyan" />
            <span className="text-xs font-semibold text-content-secondary">{locations[0]?.address ? currentLocationLabel : (h?.setLocation ?? currentLocationLabel)}</span>
            <span className="text-[11px] text-content-muted">{h ? t!.common.change : "Change"}</span>
          </button>
          {h && <LangButton t={t!} onToggle={toggle} />}
          <button
            type="button"
            onClick={() => navigate("/settings")}
            aria-label={h?.settings ?? "Settings"}
            className="w-9 h-9 flex-none flex items-center justify-center rounded-full bg-surface-2 border border-edge-2 text-content-tertiary"
          >
            <SettingsIcon className="w-[15px] h-[15px]" />
          </button>
          </div>
        </motion.div>

        {h && config?.sendItemCard && (
          <Link to="/send" className="mb-7 flex items-center justify-between gap-[12px] rounded-[6px_22px_22px_22px] bg-content text-ground py-[20px] pr-[20px] pl-[18px] break-words">
            <Route
              className="min-w-0 flex-1"
              gap="pb-3"
              stops={[
                {
                  key: "what",
                  content: (
                    <>
                      <span className="block text-[1.4375rem] leading-tight font-extrabold tracking-tight">{h.sendTitle}</span>
                      <span className="block mt-1 text-[0.875rem] opacity-75">{h.sendKinds}</span>
                    </>
                  ),
                },
                { key: "when", content: <span className="block min-h-[1.5rem] text-[0.875rem] leading-relaxed font-bold">{config.mode === "LIVE" ? h.sendLive : h.sendSoon}</span> },
              ]}
            />
            <ArrowRight className="w-[26px] h-[26px] flex-none" strokeWidth={3} aria-hidden />
          </Link>
        )}

        {/* Greeting */}
        <motion.div variants={itemVariants} className="mb-6">
          <h2 className="text-[30px] font-bold text-content leading-[1.1] tracking-tight">
            {h ? greeting() : <>{getGreeting()}.</>}
          </h2>
          <p className="text-content-muted text-base font-normal mt-1.5">
            {h?.mood ?? "What are you in the mood for?"}
          </p>
        </motion.div>

        {/* Mood grid */}
        <motion.div
          className="grid grid-cols-2 gap-2.5"
          variants={containerVariants}
        >
          {smartMoods.map((mood) => {
            const isSelected = selectedMood === mood.name.toLowerCase();
            const isNow = mood.name === currentMealType;
            return (
              <motion.button
                key={mood.name}
                onClick={() => handleSelect(mood.name.toLowerCase())}
                whileTap={{ scale: 0.97 }}
                variants={itemVariants}
                className={`relative rounded-[18px] p-4 border flex flex-col gap-[22px] text-left min-h-[96px] transition-colors ${
                  isSelected
                    ? "bg-sosika-cyan/[0.09] border-sosika-cyan/35"
                    : "bg-surface-1 border-edge-2"
                }`}
              >
                <img
                  src={mood.icon}
                  alt=""
                  aria-hidden
                  className={`w-[18px] h-[18px] object-contain ${isSelected ? "opacity-100" : "opacity-80"}`}
                />
                <span
                  className={`text-[15px] tracking-[-0.01em] ${
                    isSelected ? "font-bold text-content" : "font-semibold text-content-tertiary"
                  }`}
                >
                  {mealName(mood.name)}
                  {isNow && (
                    <span className="block text-[11px] font-medium text-accent-ink mt-[3px]">
                      {h?.now ?? "Right now"}
                    </span>
                  )}
                </span>
                <AnimatePresence>
                  {isSelected && (
                    <motion.div
                      className="absolute inset-0 rounded-[18px] border-2 border-sosika-cyan/40 pointer-events-none"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.15 }}
                    />
                  )}
                </AnimatePresence>
              </motion.button>
            );
          })}
        </motion.div>

        {/* Custom mood search */}
        <motion.div variants={itemVariants} className="mt-4">
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-content-faint pointer-events-none" />
            <input
              type="text"
              placeholder={h?.search ?? "Search biryani, pizza, coffee…"}
              value={customMood}
              onChange={(e) => setCustomMood(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSelect(customMood || "any")}
              className="w-full bg-surface-2 border border-edge-2 rounded-2xl pl-10 pr-4 py-3.5 text-content text-sm placeholder-content-faint focus:outline-none focus:border-sosika-cyan/35 transition-colors"
            />
          </div>
        </motion.div>

        {/* Primary CTA */}
        <motion.div variants={itemVariants} className="mt-3.5">
          <button
            type="button"
            onClick={() => handleSelect(customMood || currentMealType.toLowerCase())}
            className="w-full bg-sosika-cyan text-on-accent rounded-2xl py-[17px] font-bold text-[15px] tracking-[-0.01em] active:opacity-90 transition-opacity"
          >
            {customMood.trim()
              ? (h?.findFood ?? "Find food")
              : (h?.[`see${currentMealType}` as "seeBreakfast" | "seeLunch" | "seeDinner"] ?? `See ${currentMealType.toLowerCase()} near you`)}
          </button>
        </motion.div>

        {/* Friday Biryani drop teaser */}
        <motion.div variants={itemVariants} className="mt-5">
          <DropCard
            eyebrow={h?.dropEyebrow ?? "Drop · closes fri 11:00"}
            title={h?.dropTitle ?? "Friday Biryani pre-order"}
            words={h && { liveNow: h.liveNow, countdown: (days, hours) => fill(h.countdown, { days, hours }) }}
            countdown={dropCountdown}
            onClick={() => navigate("/biryani")}
          />
        </motion.div>

        {/* Recipes — the cook-it-yourself half of the app */}
        <motion.div variants={itemVariants} className="mt-3">
          <DropCard
            tone="neutral"
            eyebrow={h?.recipes ?? "Recipes"}
            title={h?.cook ?? "Cook it yourself tonight"}
            meta={h?.daily ?? "Tanzanian recipes, updated daily"}
            onClick={() => navigate("/recipes")}
          />
        </motion.div>

        {/* Footer: with the rider form open, the two ways to work with us side by side. */}
        {h && config?.riderForm ? (
          <div className="mt-3 grid grid-cols-2 text-center text-[0.875rem] font-semibold text-content-secondary">
            <a className="min-h-[3rem] flex items-center justify-center" href="/vendor-onboarding">{h.sell}</a>
            <Link className="min-h-[3rem] flex items-center justify-center" to="/ride">{h.ride}</Link>
          </div>
        ) : (
          <motion.p
            variants={itemVariants}
            className="text-center text-content-faint text-xs mt-6 font-medium"
          >
            {h?.footer ?? "Your next favorite meal is just a tap away."}{" "}
            <a className="underline font-semibold" href="/vendor-onboarding">{h?.sell ?? "Sell on Sosika"}</a>
          </motion.p>
        )}
      </motion.div>

      <Navbar labels={h && { Home: h.navHome, Search: h.navSearch, Orders: h.navOrders, Cart: h.navCart }} />
    </div>
  );
}
