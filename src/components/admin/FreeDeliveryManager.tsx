import { notify } from "./ui";
import React, { useState, useEffect } from "react";
import { db } from "../../firebase";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { sendNotification as sendNotificationApi } from "../../services/workerApi";
import {
  Gift,
  Search,
  RefreshCw,
  Power,
  UserCheck
} from "lucide-react";

export default function FreeDeliveryManager() {
  // Global Toggle State
  const [globalEnabled, setGlobalEnabled] = useState(true);
  const [loadingGlobal, setLoadingGlobal] = useState(true);
  const [updatingGlobal, setUpdatingGlobal] = useState(false);

  // Per-User Lookup State
  const [searchPhone, setSearchPhone] = useState("");
  const [userPassData, setUserPassData] = useState<any | null>(null);
  const [loadingUser, setLoadingUser] = useState(false);
  const [updatingUser, setUpdatingUser] = useState(false);

  // 1. Fetch Global Settings
  const fetchGlobalSettings = async () => {
    setLoadingGlobal(true);
    try {
      const globalSnap = await getDoc(doc(db, "system_settings", "global"));
      if (globalSnap.exists()) {
        const data = globalSnap.data();
        setGlobalEnabled(data.freeDeliveryEnabled !== false);
      } else {
        setGlobalEnabled(true);
      }
    } catch (err) {
      console.error("Error fetching global settings:", err);
    } finally {
      setLoadingGlobal(false);
    }
  };

  useEffect(() => {
    fetchGlobalSettings();
  }, []);

  // 2. Toggle Global Free Delivery
  const handleToggleGlobal = async () => {
    setUpdatingGlobal(true);
    const nextState = !globalEnabled;
    try {
      await setDoc(
        doc(db, "system_settings", "global"),
        { freeDeliveryEnabled: nextState, updatedAt: new Date() },
        { merge: true }
      );
      setGlobalEnabled(nextState);

      // Only announce turning it ON — a "your free deliveries are gone" push
      // is not news anyone wants, and there's no urgency to tell them.
      if (nextState) {
        sendNotificationApi({
          title: "Free delivery is back!",
          body: "Free delivery is active platform-wide again — order now to use it.",
          targetType: "all",
        }).catch((err) => console.warn("Failed to broadcast free-delivery activation:", err));
      }
    } catch (err) {
      console.error("Error updating global free delivery setting:", err);
      notify.error("Failed to update global free delivery setting.");
    } finally {
      setUpdatingGlobal(false);
    }
  };

  // 3. Normalize Phone
  const normalizePhone = (raw: string) => {
    const digits = raw.replace(/\D/g, "").trim();
    if (!digits) return "";
    if (digits.startsWith("0")) return `255${digits.substring(1)}`;
    if (digits.startsWith("255")) return digits;
    return `255${digits}`;
  };

  // 4. Search User Free Delivery Pass
  const handleSearchUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchPhone) return;

    const formatted = normalizePhone(searchPhone);
    setLoadingUser(true);

    try {
      const passSnap = await getDoc(doc(db, "freeDeliveryPass", formatted));
      if (passSnap.exists()) {
        setUserPassData({ phone: formatted, ...passSnap.data() });
      } else {
        setUserPassData({
          phone: formatted,
          enabled: true,
          usesLeft: 3,
          isDefault: true,
        });
      }
    } catch (err) {
      console.error("User pass lookup error:", err);
    } finally {
      setLoadingUser(false);
    }
  };

  // 5. Toggle User Free Delivery Pass
  const handleToggleUserPass = async (newEnabledState: boolean) => {
    if (!userPassData) return;
    setUpdatingUser(true);

    try {
      const passRef = doc(db, "freeDeliveryPass", userPassData.phone);
      await setDoc(
        passRef,
        {
          enabled: newEnabledState,
          usesLeft: newEnabledState ? (typeof userPassData.usesLeft === "number" ? userPassData.usesLeft : 3) : 0,
          updatedAt: new Date(),
        },
        { merge: true }
      );

      setUserPassData((prev: any) => ({ ...prev, enabled: newEnabledState }));
    } catch (err) {
      console.error("User pass update error:", err);
      notify.error("Failed to update user pass.");
    } finally {
      setUpdatingUser(false);
    }
  };

  // 6. Reset User Uses to 3
  const handleResetUserUses = async () => {
    if (!userPassData) return;
    setUpdatingUser(true);

    try {
      const passRef = doc(db, "freeDeliveryPass", userPassData.phone);
      await setDoc(
        passRef,
        {
          enabled: true,
          usesLeft: 3,
          lastResetTimestamp: Date.now(),
          updatedAt: new Date(),
        },
        { merge: true }
      );

      setUserPassData((prev: any) => ({
        ...prev,
        enabled: true,
        usesLeft: 3,
        lastResetTimestamp: Date.now(),
      }));
      notify.success(`Free delivery pass for ${userPassData.phone} reset to 3 uses!`);
      sendNotificationApi({
        title: "Free deliveries restored!",
        body: "You've got 3 free deliveries again. Order now to use them.",
        targetType: "phone",
        targetValue: userPassData.phone,
      }).catch((err) => console.warn("Failed to push free-delivery reset notification:", err));
    } catch (err) {
      console.error("User pass reset error:", err);
      notify.error("Failed to reset user pass.");
    } finally {
      setUpdatingUser(false);
    }
  };

  return (
    <div className="space-y-6 font-sans">
      {/* Global Master Switch */}
      <div className="bg-surface-1 border border-edge-2 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Gift size={20} className="text-emerald-ink" />
              <h3 className="text-base font-semibold text-content">Global Free Delivery Feature Control</h3>
              <span
                className={`text-[11px] font-semibold uppercase px-2.5 py-0.5 rounded-full border ${
                  globalEnabled
                    ? "bg-emerald-500/10 text-emerald-ink border-emerald-500/20"
                    : "bg-red-500/10 text-danger-ink border-red-500/20"
                }`}
              >
                {globalEnabled ? "Active Platform-Wide" : "Disabled Platform-Wide"}
              </span>
            </div>
            <p className="text-xs text-content-tertiary mt-1 max-w-xl">
              Turn the 3 Free Deliveries per 2-week promotion ON or OFF for all users across the entire platform.
            </p>
          </div>

          <button
            onClick={handleToggleGlobal}
            disabled={loadingGlobal || updatingGlobal}
            className={`px-5 py-3 rounded-xl font-semibold text-xs flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50 shrink-0 ${
              globalEnabled
                ? "bg-red-500/10 hover:bg-red-500/20 text-danger-ink border border-red-500/20"
                : "bg-emerald-500 hover:bg-emerald-400 text-on-accent"
            }`}
          >
            <Power size={16} />
            <span>{globalEnabled ? "Turn OFF for Everyone" : "Turn ON for Everyone"}</span>
          </button>
        </div>
      </div>

      {/* Per-User Pass Control Panel */}
      <div className="bg-surface-1 border border-edge-2 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-edge-2">
          <div>
            <h3 className="text-sm font-semibold text-content flex items-center gap-2">
              <UserCheck size={18} className="text-accent-ink" />
              <span>Customer Specific Free Delivery Pass Override</span>
            </h3>
            <p className="text-xs text-content-tertiary mt-0.5">
              Enable, disable, or reset free delivery passes for specific customer phone numbers
            </p>
          </div>

          {/* Search Box */}
          <form onSubmit={handleSearchUser} className="flex items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-64">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-content-muted" />
              <input
                type="tel"
                placeholder="Search Phone (e.g. 0760...)"
                value={searchPhone}
                onChange={(e) => setSearchPhone(e.target.value)}
                className="w-full bg-surface-2 border border-edge-2 rounded-lg py-2 pl-9 pr-3 text-xs text-content placeholder:text-content-faint outline-none focus:border-sosika-cyan font-mono"
              />
            </div>
            <button
              type="submit"
              disabled={loadingUser || !searchPhone}
              className="bg-sosika-cyan hover:brightness-95 text-on-accent font-semibold px-4 py-2 rounded-lg text-xs transition-all cursor-pointer disabled:opacity-50"
            >
              {loadingUser ? "Searching..." : "Lookup Pass"}
            </button>
          </form>
        </div>

        {/* User Pass Details & Controls */}
        {userPassData && (
          <div className="bg-surface-1 border border-edge-2 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-[11px] font-bold text-content-tertiary uppercase tracking-wider block">
                  Target Account
                </span>
                <span className="font-mono font-semibold text-sm text-accent-ink">
                  +{userPassData.phone}
                </span>
              </div>

              <div className="flex items-center gap-3 text-xs">
                <div>
                  <span className="text-content-muted text-[11px] uppercase font-bold block">Status</span>
                  <span
                    className={`font-bold ${
                      userPassData.enabled !== false ? "text-emerald-ink" : "text-danger-ink"
                    }`}
                  >
                    {userPassData.enabled !== false ? "Pass Enabled" : "Pass Disabled"}
                  </span>
                </div>

                <div>
                  <span className="text-content-muted text-[11px] uppercase font-bold block">Uses Left</span>
                  <span className="font-mono font-semibold text-amber-ink text-sm">
                    {userPassData.usesLeft ?? 3} / 3
                  </span>
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="pt-3 border-t border-edge-2 flex items-center justify-between gap-3 text-xs">
              {userPassData.enabled !== false ? (
                <button
                  onClick={() => handleToggleUserPass(false)}
                  disabled={updatingUser}
                  className="flex-1 py-2.5 rounded-lg font-bold bg-red-500/10 hover:bg-red-500/20 text-danger-ink border border-red-500/20 transition-all cursor-pointer disabled:opacity-50"
                >
                  Disable Free Delivery for This User
                </button>
              ) : (
                <button
                  onClick={() => handleToggleUserPass(true)}
                  disabled={updatingUser}
                  className="flex-1 py-2.5 rounded-lg font-bold bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-ink border border-emerald-500/20 transition-all cursor-pointer disabled:opacity-50"
                >
                  Enable Free Delivery for This User
                </button>
              )}

              <button
                onClick={handleResetUserUses}
                disabled={updatingUser}
                className="py-2.5 px-4 rounded-lg font-semibold bg-sosika-cyan hover:brightness-95 text-on-accent transition-all cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
              >
                <RefreshCw size={14} />
                <span>Reset to 3 Uses</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
