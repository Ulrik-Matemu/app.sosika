import { notify } from "../ui";
import React, { useState } from "react";
import { db } from "../../../firebase";
import {
  doc,
  updateDoc,
  arrayUnion
} from "firebase/firestore";
import { uploadToCloudinary } from "../../../services/cloudinary";
import { triggerReembed } from "../../../services/reembedMenuItem";
import {
  Edit2,
  X,
  Upload,
  Image as ImageIcon,
  Loader2
} from "lucide-react";

import type { MenuItemWithHistory } from "../MenuItemManager";

/** Edit one menu item: name, price (with price history), photo, availability. */
export function EditMenuItemModal({ item, onClose, onSaved }: { item: MenuItemWithHistory; onClose: () => void; onSaved: () => void }) {
  const [editName, setEditName] = useState(item.name);
  const [editDescription, setEditDescription] = useState(item.description || "");
  const [editCategory, setEditCategory] = useState<any>(item.category || "lunch");
  const [editPrice, setEditPrice] = useState(String(item.price));
  const [editImageUrl, setEditImageUrl] = useState(item.image_url || (item as any).imageUrl || "");
  const [editAvailable, setEditAvailable] = useState(item.is_available !== false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadingImage(true);
    try {
      const url = await uploadToCloudinary(file);
      setEditImageUrl(url);
    } catch (err: any) {
      notify.error("Failed to upload image to Cloudinary.", err);
    } finally {
      setUploadingImage(false);
    }
  };
  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    setSavingEdit(true);

    const oldPriceNum = parseFloat(String(item.price)) || 0;
    const newPriceNum = parseFloat(editPrice) || 0;
    const priceChanged = Math.abs(oldPriceNum - newPriceNum) > 0.01;

    try {
      const docRef = doc(db, "menuItems", item.id);
      const updatePayload: any = {
        name: editName,
        description: editDescription,
        category: editCategory,
        price: newPriceNum,
        image_url: editImageUrl,
        is_available: editAvailable,
        updated_at: new Date(),
      };

      if (priceChanged) {
        const historyEntry = {
          old_price: oldPriceNum,
          new_price: newPriceNum,
          changed_at: new Date().toISOString(),
          change_type: "manual_edit",
        };
        updatePayload.price_history = arrayUnion(historyEntry);
      }

      await updateDoc(docRef, updatePayload);
      triggerReembed(item.id);

      onSaved();
    } catch (err) {
      console.error("Error saving menu item edit:", err);
      notify.error("Failed to save menu item changes.");
    } finally {
      setSavingEdit(false);
    }
  };
  return (
        <div className="fixed inset-0 z-50 bg-scrim backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-elevated border border-edge-3 w-full max-w-lg rounded-xl p-6 space-y-5 ">
            <div className="flex items-center justify-between pb-3 border-b border-edge-2">
              <h3 className="font-semibold text-base text-content flex items-center gap-2">
                <Edit2 size={18} className="text-accent-ink" />
                <span>Edit Menu Item</span>
              </h3>
              <button
                onClick={() => onClose()}
                className="text-content-muted hover:text-content"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4 text-xs">
              <div>
                <label className="text-content-secondary font-bold block mb-1">Item Dish Name</label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan"
                  required
                />
              </div>

              <div>
                <label className="text-content-secondary font-bold block mb-1">Description</label>
                <textarea
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan h-20"
                />
              </div>

              {/* Dish Image Upload (Cloudinary Integration) */}
              <div className="space-y-2 bg-surface-1 border border-edge-2 p-3 rounded-xl">
                <label className="text-content-secondary font-bold block flex items-center gap-1.5">
                  <ImageIcon size={14} className="text-accent-ink" />
                  <span>Dish Image (Cloudinary)</span>
                </label>

                <div className="flex items-center gap-3">
                  {editImageUrl ? (
                    <div className="relative w-14 h-14 rounded-lg overflow-hidden border border-edge-3 shrink-0">
                      <img src={editImageUrl} alt="Dish preview" className="w-full h-full object-cover" />
                    </div>
                  ) : (
                    <div className="w-14 h-14 rounded-lg bg-surface-2 border border-dashed border-edge-3 flex items-center justify-center text-content-muted shrink-0">
                      <ImageIcon size={20} />
                    </div>
                  )}

                  <div className="flex-1 space-y-1.5">
                    <input
                      type="file"
                      ref={fileInputRef}
                      onChange={handleFileSelect}
                      accept="image/*"
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploadingImage}
                      className="w-full py-2 px-3 rounded-lg bg-surface-3 hover:bg-surface-3 border border-edge-3 text-xs font-bold text-content flex items-center justify-center gap-2 transition-all disabled:opacity-50"
                    >
                      {uploadingImage ? (
                        <>
                          <Loader2 size={13} className="animate-spin text-accent-ink" />
                          <span>Uploading to Cloudinary...</span>
                        </>
                      ) : (
                        <>
                          <Upload size={13} className="text-accent-ink" />
                          <span>{editImageUrl ? "Change Image" : "Upload Image to Cloudinary"}</span>
                        </>
                      )}
                    </button>
                    <input
                      type="text"
                      placeholder="Or paste direct image URL (https://...)"
                      value={editImageUrl}
                      onChange={(e) => setEditImageUrl(e.target.value)}
                      className="w-full bg-surface-2 border border-edge-2 rounded-lg p-2 text-[11px] text-content-secondary outline-none focus:border-sosika-cyan"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-content-secondary font-bold block mb-1">Category</label>
                  <input
                    type="text"
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
                    className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan capitalize"
                  />
                </div>

                <div>
                  <label className="text-content-secondary font-bold block mb-1">Price (TZS)</label>
                  <input
                    type="number"
                    step="50"
                    value={editPrice}
                    onChange={(e) => setEditPrice(e.target.value)}
                    className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan font-mono text-sm"
                    required
                  />
                </div>
              </div>

              <div className="flex items-center justify-between p-3 rounded-xl bg-surface-1 border border-edge-2">
                <span className="text-content-secondary font-bold">Item Availability Status</span>
                <button
                  type="button"
                  onClick={() => setEditAvailable(!editAvailable)}
                  className={`px-3 py-1 rounded-full text-xs font-bold uppercase transition-all border ${
                    editAvailable
                      ? "bg-emerald-500/10 text-emerald-ink border-emerald-500/20"
                      : "bg-red-500/10 text-danger-ink border-red-500/20"
                  }`}
                >
                  {editAvailable ? "Available" : "Out of Stock"}
                </button>
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => onClose()}
                  className="px-4 py-2.5 rounded-lg border border-edge-2 text-content-tertiary hover:text-content"
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  disabled={savingEdit}
                  className="bg-sosika-cyan hover:brightness-95 text-on-accent font-semibold px-5 py-2.5 rounded-lg transition-all cursor-pointer disabled:opacity-50"
                >
                  {savingEdit ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
  );
}
