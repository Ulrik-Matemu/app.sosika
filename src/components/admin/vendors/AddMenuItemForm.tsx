import { uploadToCloudinary } from "../../../services/cloudinary";

import React, { useState, useEffect } from "react";
import { db } from "../../../firebase";
import {
  collection,
  addDoc
} from "firebase/firestore";
import { Vendor } from "../../../pages/mood/types/types";
import { triggerReembed } from "../../../services/reembedMenuItem";

import {
  Plus
} from "lucide-react";

export const AddMenuItemForm = ({ vendors }: { vendors: Vendor[] }) => {
  const [vendorId, setVendorId] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("lunch");
  const [price, setPrice] = useState("");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  useEffect(() => {
    if (vendors.length > 0 && !vendorId) {
      setVendorId(vendors[0].id);
    }
  }, [vendors, vendorId]);

  // Shared uploader (services/cloudinary.ts).
  const uploadImage = uploadToCloudinary;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vendorId || !name || !price || !imageFile) {
      setError("Please fill all fields and upload an item image.");
      return;
    }

    setSubmitting(true);
    setError("");
    setSuccess("");

    try {
      const imageUrl = await uploadImage(imageFile);

      const newItemRef = await addDoc(collection(db, "menuItems"), {
        vendor_id: vendorId,
        name,
        description,
        category,
        price: parseFloat(price),
        is_available: true,
        image_url: imageUrl,
        created_at: new Date(),
      });
      triggerReembed(newItemRef.id);

      setSuccess("Menu item created successfully!");
      setName("");
      setDescription("");
      setPrice("");
      setImageFile(null);
    } catch (err: any) {
      setError("Failed to create menu item.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-xl bg-surface-1 border border-edge-2 p-6 rounded-xl space-y-4">
      <h3 className="text-base font-semibold text-content flex items-center gap-2">
        <Plus size={18} className="text-accent-ink" />
        <span>Add Single Menu Item</span>
      </h3>

      <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
        <div>
          <label className="text-content-tertiary block mb-1">Select Vendor Spot</label>
          <select
            value={vendorId}
            onChange={(e) => setVendorId(e.target.value)}
            className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan"
          >
            {vendors.map((v) => (
              <option key={v.id} value={v.id} className="bg-elevated">
                {v.name}
              </option>
            ))}
          </select>
        </div>

        <input
          type="text"
          placeholder="Item Name (e.g. Chips Mayai Special)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan"
        />

        <textarea
          placeholder="Description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan h-20"
        />

        <div className="grid grid-cols-2 gap-3">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan"
          >
            <option value="breakfast" className="bg-elevated">Breakfast</option>
            <option value="lunch" className="bg-elevated">Lunch</option>
            <option value="dinner" className="bg-elevated">Dinner</option>
            <option value="snacks" className="bg-elevated">Snacks</option>
            <option value="drinks" className="bg-elevated">Drinks</option>
          </select>

          <input
            type="number"
            placeholder="Price (TZS)"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            className="bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan font-mono"
          />
        </div>

        <div>
          <label className="text-content-tertiary block mb-1">Food Image</label>
          <input
            type="file"
            accept="image/*"
            onChange={(e) => setImageFile(e.target.files ? e.target.files[0] : null)}
            className="w-full bg-surface-2 border border-edge-2 rounded-lg p-2 text-content-secondary"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full bg-sosika-cyan hover:brightness-95 text-on-accent font-semibold py-3 rounded-lg transition-all cursor-pointer disabled:opacity-50"
        >
          {submitting ? "Uploading Item..." : "Save Menu Item"}
        </button>

        {error && <p className="text-danger-ink text-xs">{error}</p>}
        {success && <p className="text-emerald-ink text-xs">{success}</p>}
      </form>
    </div>
  );
};

/* --- BULK JSON IMPORT FORM --- */
