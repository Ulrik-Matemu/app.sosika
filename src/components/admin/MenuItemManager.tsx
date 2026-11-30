import { notify } from "./ui";
import { useState, useEffect, useMemo } from "react";
import { db } from "../../firebase";
import {
  collection,
  getDocs,
  doc,
  updateDoc,
  writeBatch,
  arrayUnion
} from "firebase/firestore";
import { Vendor, MenuItem } from "../../pages/mood/types/types";


import {
  UtensilsCrossed,
  Search,
  Edit2,
  Check,
  X,
  History,
  TrendingUp,
  CheckSquare,
  Square,
  AlertTriangle,
  RefreshCw,
  Eye,
  Store
} from "lucide-react";

import { EditMenuItemModal } from "./menu/EditMenuItemModal";
import { PriceHistoryModal } from "./menu/PriceHistoryModal";
export interface MenuItemWithHistory extends MenuItem {
  price_history?: Array<{
    old_price: number;
    new_price: number;
    changed_at: any;
    change_type: string;
  }>;
}

export default function MenuItemManager() {
  // Master Data
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItemWithHistory[]>([]);
  const [loading, setLoading] = useState(true);

  // Sub-Tab Navigation
  const [activeTab, setActiveTab] = useState<"directory" | "bulk">("directory");

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState("");
  // /admin/menu?vendor=<id> opens the catalog filtered to one vendor (from the vendor sheet).
  const [selectedVendorId, setSelectedVendorId] = useState<string>(() => new URLSearchParams(window.location.search).get("vendor") || "all");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [availabilityFilter, setAvailabilityFilter] = useState<"all" | "available" | "unavailable">("all");

  // Selection for Bulk Actions
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());

  // Edit Modal/Drawer State
  const [editingItem, setEditingItem] = useState<MenuItemWithHistory | null>(null);

  // History Modal State
  const [historyItem, setHistoryItem] = useState<MenuItemWithHistory | null>(null);

  // Bulk Adjustment Form State
  const [bulkAdjustmentType, setBulkAdjustmentType] = useState<"percent_increase" | "percent_decrease" | "fixed_increase" | "fixed_decrease" | "exact">("percent_increase");
  const [bulkValue, setBulkValue] = useState<string>("10");
  const [showBulkPreview, setShowBulkPreview] = useState(false);
  const [applyingBulk, setApplyingBulk] = useState(false);
  const [bulkSuccessMessage, setBulkSuccessMessage] = useState("");

  // Fetch Master Data
  const fetchData = async () => {
    setLoading(true);
    try {
      // 1. Fetch Vendors
      const vendorSnap = await getDocs(collection(db, "vendors"));
      const vendorList = vendorSnap.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      })) as Vendor[];
      setVendors(vendorList);

      // 2. Fetch Menu Items
      const itemSnap = await getDocs(collection(db, "menuItems"));
      const itemList = itemSnap.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      })) as MenuItemWithHistory[];
      setMenuItems(itemList);
    } catch (err) {
      console.error("Error fetching menu items:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  // Vendor Map for quick lookup
  const vendorMap = useMemo(() => {
    const map = new Map<string, string>();
    vendors.forEach((v) => map.set(v.id, v.name));
    return map;
  }, [vendors]);

  // Categories present in dataset
  const categoriesList = useMemo(() => {
    const set = new Set<string>();
    menuItems.forEach((i) => {
      if (i.category) set.add(i.category);
    });
    return Array.from(set);
  }, [menuItems]);

  // Filtered Menu Items
  const filteredItems = useMemo(() => {
    return menuItems.filter((item) => {
      // Search
      const query = searchQuery.toLowerCase().trim();
      const nameMatch = item.name?.toLowerCase().includes(query) || item.description?.toLowerCase().includes(query);
      if (query && !nameMatch) return false;

      // Vendor Filter
      if (selectedVendorId !== "all" && item.vendor_id !== selectedVendorId) return false;

      // Category Filter
      if (selectedCategory !== "all" && item.category !== selectedCategory) return false;

      // Availability Filter
      if (availabilityFilter === "available" && !item.is_available) return false;
      if (availabilityFilter === "unavailable" && item.is_available) return false;

      return true;
    });
  }, [menuItems, searchQuery, selectedVendorId, selectedCategory, availabilityFilter]);

  // Handle Select All / Deselect All
  const handleToggleSelectAll = () => {
    if (selectedItemIds.size === filteredItems.length && filteredItems.length > 0) {
      setSelectedItemIds(new Set());
    } else {
      const newSet = new Set<string>();
      filteredItems.forEach((i) => newSet.add(i.id));
      setSelectedItemIds(newSet);
    }
  };

  const handleToggleSelectItem = (id: string) => {
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Open Single Item Edit Modal
  const handleOpenEdit = (item: MenuItemWithHistory) => setEditingItem(item);

  // Upload image to Cloudinary


  // Save Single Item Edit with Price History Tracking


  // Quick Toggle Availability
  const handleToggleAvailability = async (item: MenuItemWithHistory) => {
    try {
      await updateDoc(doc(db, "menuItems", item.id), {
        is_available: !item.is_available,
      });
      fetchData();
    } catch (err) {
      console.error("Error toggling availability:", err);
    }
  };

  // Compute Bulk Adjustment New Price Preview
  const computeNewPrice = (oldPrice: number): number => {
    const val = parseFloat(bulkValue) || 0;
    let newP = oldPrice;
    if (bulkAdjustmentType === "percent_increase") {
      newP = oldPrice * (1 + val / 100);
    } else if (bulkAdjustmentType === "percent_decrease") {
      newP = oldPrice * (1 - val / 100);
    } else if (bulkAdjustmentType === "fixed_increase") {
      newP = oldPrice + val;
    } else if (bulkAdjustmentType === "fixed_decrease") {
      newP = oldPrice - val;
    } else if (bulkAdjustmentType === "exact") {
      newP = val;
    }
    // Round to nearest 50 TZS for clean financial formatting
    return Math.max(0, Math.round(newP / 50) * 50);
  };

  // Items targeted for bulk operation
  const targetedItems = useMemo(() => {
    return menuItems.filter((i) => selectedItemIds.has(i.id));
  }, [menuItems, selectedItemIds]);

  // Apply Bulk Price Adjustments with Price History Tracking
  const handleApplyBulkAdjustment = async () => {
    if (targetedItems.length === 0) return;
    setApplyingBulk(true);
    setBulkSuccessMessage("");

    try {
      const batch = writeBatch(db);
      const timestampIso = new Date().toISOString();

      targetedItems.forEach((item) => {
        const oldPriceNum = parseFloat(String(item.price)) || 0;
        const newPriceNum = computeNewPrice(oldPriceNum);
        const itemRef = doc(db, "menuItems", item.id);

        const historyEntry = {
          old_price: oldPriceNum,
          new_price: newPriceNum,
          changed_at: timestampIso,
          change_type: `bulk_${bulkAdjustmentType}`,
        };

        batch.update(itemRef, {
          price: newPriceNum,
          price_history: arrayUnion(historyEntry),
          updated_at: new Date(),
        });
      });

      await batch.commit();

      setBulkSuccessMessage(`Successfully updated prices for ${targetedItems.length} menu items!`);
      setShowBulkPreview(false);
      setSelectedItemIds(new Set());
      fetchData();
      setTimeout(() => setBulkSuccessMessage(""), 4000);
    } catch (err) {
      console.error("Error applying bulk price adjustment:", err);
      notify.error("Failed to apply bulk price adjustments.");
    } finally {
      setApplyingBulk(false);
    }
  };

  return (
    <div className="space-y-6 font-sans pb-16">
      {/* Header Banner */}
      <div className="bg-surface-1 border border-edge-2 p-6 rounded-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-violet-600/10 border border-violet-500/20 text-violet-ink flex items-center justify-center font-bold">
              <UtensilsCrossed size={20} />
            </div>
            <h2 className="text-lg font-semibold text-content tracking-tight">Merchant Menu Item Manager</h2>
          </div>
          <p className="text-xs text-content-tertiary mt-1 max-w-xl">
            Browse food offerings across all vendor spots, edit descriptions & pricing, toggle item availability, and apply bulk price adjustments with full price history tracking.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={fetchData}
            className="bg-surface-2 border border-edge-2 hover:bg-surface-3 text-xs px-3.5 py-2 rounded-lg text-content-secondary transition-all flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            <span>Refresh Catalog</span>
          </button>
        </div>
      </div>

      {bulkSuccessMessage && (
        <div className="p-4 bg-emerald-500/10 border border-emerald-500/20 text-emerald-ink rounded-xl text-xs font-bold flex items-center gap-2">
          <Check size={16} />
          <span>{bulkSuccessMessage}</span>
        </div>
      )}

      {/* Main Mode Sub-Tabs */}
      <div className="flex items-center gap-2 bg-surface-1 border border-edge-2 p-1.5 rounded-xl">
        <button
          onClick={() => setActiveTab("directory")}
          className={`px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
            activeTab === "directory"
              ? "bg-sosika-cyan text-on-accent "
              : "text-content-tertiary hover:text-content"
          }`}
        >
          Catalog Directory ({filteredItems.length})
        </button>
        <button
          onClick={() => setActiveTab("bulk")}
          className={`px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
            activeTab === "bulk"
              ? "bg-violet-600 text-on-accent "
              : "text-content-tertiary hover:text-content"
          }`}
        >
          <TrendingUp size={14} />
          <span>Bulk Price Adjuster ({selectedItemIds.size} Selected)</span>
        </button>
      </div>

      {/* Filter & Search Bar */}
      <div className="bg-surface-1 border border-edge-2 p-4 rounded-xl space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
          {/* Search Box */}
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-content-muted" />
            <input
              type="text"
              placeholder="Search dish name or description..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-surface-2 border border-edge-2 rounded-lg py-2 pl-9 pr-3 text-content placeholder:text-content-faint outline-none focus:border-sosika-cyan"
            />
          </div>

          {/* Vendor Filter */}
          <select
            value={selectedVendorId}
            onChange={(e) => setSelectedVendorId(e.target.value)}
            className="bg-surface-2 border border-edge-2 rounded-lg p-2 text-content outline-none focus:border-sosika-cyan"
          >
            <option value="all" className="bg-elevated">All Vendors ({vendors.length})</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id} className="bg-elevated">
                {v.name}
              </option>
            ))}
          </select>

          {/* Category Filter */}
          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            className="bg-surface-2 border border-edge-2 rounded-lg p-2 text-content outline-none focus:border-sosika-cyan capitalize"
          >
            <option value="all" className="bg-elevated">All Categories ({categoriesList.length})</option>
            {categoriesList.map((cat) => (
              <option key={cat} value={cat} className="bg-elevated capitalize">
                {cat}
              </option>
            ))}
          </select>

          {/* Availability Filter */}
          <select
            value={availabilityFilter}
            onChange={(e) => setAvailabilityFilter(e.target.value as any)}
            className="bg-surface-2 border border-edge-2 rounded-lg p-2 text-content outline-none focus:border-sosika-cyan"
          >
            <option value="all" className="bg-elevated">All Availability</option>
            <option value="available" className="bg-elevated">Available Only</option>
            <option value="unavailable" className="bg-elevated">Unavailable / Out of Stock</option>
          </select>
        </div>

        {/* Selection Stats Bar */}
        <div className="flex items-center justify-between text-xs pt-2 border-t border-edge-2">
          <div className="flex items-center gap-3">
            <button
              onClick={handleToggleSelectAll}
              className="text-accent-ink hover:underline font-bold flex items-center gap-1.5 cursor-pointer"
            >
              {selectedItemIds.size === filteredItems.length && filteredItems.length > 0 ? (
                <CheckSquare size={14} />
              ) : (
                <Square size={14} />
              )}
              <span>
                {selectedItemIds.size === filteredItems.length && filteredItems.length > 0
                  ? "Deselect All"
                  : `Select All Filtered (${filteredItems.length})`}
              </span>
            </button>

            {selectedItemIds.size > 0 && (
              <span className="bg-violet-600/10 text-violet-ink px-2.5 py-0.5 rounded-full border border-violet-500/20 font-bold text-[11px]">
                {selectedItemIds.size} items ready for bulk action
              </span>
            )}
          </div>

          <span className="text-content-muted text-[11px]">
            Showing {filteredItems.length} of {menuItems.length} total catalog items
          </span>
        </div>
      </div>

      {/* Directory View */}
      {activeTab === "directory" && (
        <div className="bg-surface-1 border border-edge-2 rounded-xl overflow-hidden">
          {loading ? (
            <div className="p-12 text-center text-content-muted text-xs">Loading food menu catalog...</div>
          ) : filteredItems.length === 0 ? (
            <div className="p-12 text-center text-content-muted text-xs">No menu items match your search filters.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-surface-1 border-b border-edge-2 text-content-tertiary font-bold uppercase text-[11px] tracking-wider">
                  <tr>
                    <th className="p-4 w-10">Select</th>
                    <th className="p-4">Item & Description</th>
                    <th className="p-4">Vendor Spot</th>
                    <th className="p-4">Category</th>
                    <th className="p-4 text-right">Price (TZS)</th>
                    <th className="p-4 text-center">Status</th>
                    <th className="p-4 text-center">Price History</th>
                    <th className="p-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-edge-1">
                  {filteredItems.map((item) => {
                    const isSelected = selectedItemIds.has(item.id);
                    const vendorName = vendorMap.get(item.vendor_id) || item.vendor_id;

                    return (
                      <tr
                        key={item.id}
                        className={`hover:bg-surface-1 transition-all ${
                          isSelected ? "bg-violet-600/[0.05]" : ""
                        }`}
                      >
                        {/* Checkbox */}
                        <td className="p-4">
                          <button
                            onClick={() => handleToggleSelectItem(item.id)}
                            className="text-content-tertiary hover:text-content cursor-pointer"
                          >
                            {isSelected ? (
                              <CheckSquare size={16} className="text-violet-ink" />
                            ) : (
                              <Square size={16} />
                            )}
                          </button>
                        </td>

                        {/* Image & Name */}
                        <td className="p-4">
                          <div className="flex items-center gap-3 min-w-[200px]">
                            {item.image_url ? (
                              <img
                                src={item.image_url}
                                alt={item.name}
                                className="w-10 h-10 rounded-lg object-cover border border-edge-3 shrink-0"
                              />
                            ) : (
                              <div className="w-10 h-10 rounded-lg bg-surface-2 border border-edge-2 flex items-center justify-center text-content-faint shrink-0">
                                <UtensilsCrossed size={16} />
                              </div>
                            )}
                            <div>
                              <div className="font-semibold text-content">{item.name}</div>
                              {item.description && (
                                <p className="text-[11px] text-content-tertiary line-clamp-1 max-w-xs">
                                  {item.description}
                                </p>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* Vendor */}
                        <td className="p-4 text-content-secondary font-medium">
                          <div className="flex items-center gap-1.5">
                            <Store size={12} className="text-content-muted shrink-0" />
                            <span className="truncate max-w-[140px]">{vendorName}</span>
                          </div>
                        </td>

                        {/* Category */}
                        <td className="p-4">
                          <span className="bg-surface-2 border border-edge-2 text-content-secondary px-2.5 py-1 rounded-lg text-[11px] font-mono capitalize">
                            {item.category || "uncategorized"}
                          </span>
                        </td>

                        {/* Price */}
                        <td className="p-4 text-right font-mono font-semibold text-content">
                          {Number(item.price).toLocaleString()} TZS
                        </td>

                        {/* Status Toggle */}
                        <td className="p-4 text-center">
                          <button
                            onClick={() => handleToggleAvailability(item)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-bold uppercase transition-all cursor-pointer border ${
                              item.is_available !== false
                                ? "bg-emerald-500/10 text-emerald-ink border-emerald-500/20"
                                : "bg-red-500/10 text-danger-ink border-red-500/20"
                            }`}
                          >
                            {item.is_available !== false ? "Available" : "Out of Stock"}
                          </button>
                        </td>

                        {/* Price History Log button */}
                        <td className="p-4 text-center">
                          {item.price_history && item.price_history.length > 0 ? (
                            <button
                              onClick={() => setHistoryItem(item)}
                              className="text-xs text-accent-ink hover:underline flex items-center justify-center gap-1 mx-auto font-mono"
                            >
                              <History size={13} />
                              <span>{item.price_history.length} changes</span>
                            </button>
                          ) : (
                            <span className="text-[11px] text-content-faint font-mono">No history</span>
                          )}
                        </td>

                        {/* Edit Button */}
                        <td className="p-4 text-right">
                          <button
                            onClick={() => handleOpenEdit(item)}
                            className="bg-surface-2 border border-edge-2 hover:bg-sosika-cyan hover:text-on-accent hover:border-sosika-cyan text-content-secondary p-2 rounded-lg transition-all cursor-pointer"
                            title="Edit menu item"
                          >
                            <Edit2 size={14} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Bulk Price Adjuster Tab */}
      {activeTab === "bulk" && (
        <div className="bg-surface-1 border border-edge-2 p-6 rounded-xl space-y-6">
          <div>
            <h3 className="text-base font-semibold text-content flex items-center gap-2">
              <TrendingUp size={20} className="text-violet-ink" />
              <span>Bulk Price Adjustment Engine</span>
            </h3>
            <p className="text-xs text-content-tertiary mt-1 max-w-2xl">
              Modify menu item prices in bulk across all selected vendor dishes. All price adjustments are automatically tracked in each item's price history audit log.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            {/* Adjustment Type */}
            <div className="space-y-1.5">
              <label className="text-content-secondary font-bold block">Adjustment Type</label>
              <select
                value={bulkAdjustmentType}
                onChange={(e) => setBulkAdjustmentType(e.target.value as any)}
                className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-violet-500"
              >
                <option value="percent_increase" className="bg-elevated">Increase by Percentage (%)</option>
                <option value="percent_decrease" className="bg-elevated">Decrease by Percentage (%)</option>
                <option value="fixed_increase" className="bg-elevated">Increase by Fixed Amount (TZS)</option>
                <option value="fixed_decrease" className="bg-elevated">Decrease by Fixed Amount (TZS)</option>
                <option value="exact" className="bg-elevated">Set Uniform Price (TZS)</option>
              </select>
            </div>

            {/* Adjustment Value */}
            <div className="space-y-1.5">
              <label className="text-content-secondary font-bold block">
                {bulkAdjustmentType.startsWith("percent") ? "Percentage Rate (%)" : "Amount in TZS"}
              </label>
              <input
                type="number"
                step="any"
                value={bulkValue}
                onChange={(e) => setBulkValue(e.target.value)}
                className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-violet-500 font-mono text-sm"
              />
            </div>

            {/* Target Summary */}
            <div className="space-y-1.5 bg-violet-600/10 border border-violet-500/20 p-3.5 rounded-xl flex flex-col justify-between">
              <span className="text-[11px] text-violet-ink font-bold uppercase tracking-wider block">
                Target Selected Scope
              </span>
              <div className="text-sm font-semibold text-content">
                {targetedItems.length} Items Selected
              </div>
              <p className="text-[11px] text-content-tertiary">
                {targetedItems.length === 0
                  ? "Select items from the directory tab or click 'Select All Filtered' above."
                  : "Click preview below to review new price computations before committing."}
              </p>
            </div>
          </div>

          <div className="pt-2 flex items-center justify-between">
            <button
              onClick={() => setShowBulkPreview(true)}
              disabled={targetedItems.length === 0}
              className="bg-violet-600 hover:brightness-95 text-on-accent font-semibold px-6 py-3 rounded-lg text-xs transition-all cursor-pointer disabled:opacity-50 flex items-center gap-2"
            >
              <Eye size={15} />
              <span>Preview New Prices for {targetedItems.length} Items</span>
            </button>
          </div>

          {/* Bulk Preview List */}
          {showBulkPreview && (
            <div className="bg-surface-1 border border-violet-500/30 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-edge-2">
                <h4 className="font-semibold text-sm text-content flex items-center gap-2">
                  <AlertTriangle size={16} className="text-amber-ink" />
                  <span>Bulk Price Update Preview</span>
                </h4>
                <button
                  onClick={() => setShowBulkPreview(false)}
                  className="text-content-muted hover:text-content"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="max-h-64 overflow-y-auto divide-y divide-edge-1 text-xs">
                {targetedItems.map((item) => {
                  const oldP = parseFloat(String(item.price)) || 0;
                  const newP = computeNewPrice(oldP);
                  const diff = newP - oldP;

                  return (
                    <div key={item.id} className="py-2.5 flex items-center justify-between gap-4">
                      <div>
                        <div className="font-bold text-content">{item.name}</div>
                        <div className="text-[11px] text-content-tertiary">{vendorMap.get(item.vendor_id)}</div>
                      </div>

                      <div className="flex items-center gap-3 font-mono">
                        <span className="text-content-tertiary line-through">{oldP.toLocaleString()} TZS</span>
                        <span className="text-content-muted">→</span>
                        <span className="text-emerald-ink font-semibold">{newP.toLocaleString()} TZS</span>
                        <span
                          className={`text-[11px] px-2 py-0.5 rounded-full font-bold ${
                            diff >= 0
                              ? "bg-emerald-500/10 text-emerald-ink"
                              : "bg-red-500/10 text-danger-ink"
                          }`}
                        >
                          {diff >= 0 ? `+${diff.toLocaleString()}` : diff.toLocaleString()} TZS
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="pt-3 border-t border-edge-2 flex items-center justify-between">
                <span className="text-xs text-content-tertiary">
                  This action will update {targetedItems.length} records in Firestore and append price history logs.
                </span>

                <button
                  onClick={handleApplyBulkAdjustment}
                  disabled={applyingBulk}
                  className="bg-emerald-500 hover:bg-emerald-400 text-on-accent font-semibold px-6 py-3 rounded-lg text-xs transition-all cursor-pointer disabled:opacity-50 flex items-center gap-2"
                >
                  <Check size={16} />
                  <span>{applyingBulk ? "Committing Updates..." : "Confirm & Update All Prices"}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SINGLE ITEM EDIT MODAL */}
      {editingItem && <EditMenuItemModal key={editingItem.id} item={editingItem} onClose={() => setEditingItem(null)} onSaved={() => { setEditingItem(null); fetchData(); }} />}

      {/* PRICE HISTORY AUDIT LOG MODAL */}
      {historyItem && <PriceHistoryModal item={historyItem} onClose={() => setHistoryItem(null)} />}
    </div>
  );
}
