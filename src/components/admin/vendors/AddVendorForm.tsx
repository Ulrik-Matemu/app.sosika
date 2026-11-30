import { uploadToCloudinary } from "../../../services/cloudinary";

import React, { useState } from "react";
import { db } from "../../../firebase";
import {
  collection,
  addDoc
} from "firebase/firestore";

import {
  Store
} from "lucide-react";

export const AddVendorForm = ({ onVendorAdded }: { onVendorAdded: () => void }) => {
  const [name, setName] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [collegeId, setCollegeId] = useState("");
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [coverImageFile, setCoverImageFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  // Shared uploader (services/cloudinary.ts).
  const uploadImage = uploadToCloudinary;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name || !ownerName || !lat || !lng || !coverImageFile) {
      setError("Please fill all required fields and select a cover image.");
      return;
    }

    setSubmitting(true);
    setError("");
    setSuccess("");

    try {
      const coverImageUrl = await uploadImage(coverImageFile);

      await addDoc(collection(db, "vendors"), {
        name,
        owner_name: ownerName,
        college_id: Number(collegeId) || 1,
        geolocation: {
          lat: parseFloat(lat),
          lng: parseFloat(lng),
        },
        is_open: true,
        is_approved: true,
        cover_image_url: coverImageUrl,
        created_at: new Date(),
      });

      setSuccess("Vendor registered and approved successfully!");
      setName("");
      setOwnerName("");
      setCollegeId("");
      setLat("");
      setLng("");
      setCoverImageFile(null);
      onVendorAdded();
    } catch (err: any) {
      setError("Failed to register vendor.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-xl bg-surface-1 border border-edge-2 p-6 rounded-xl space-y-4">
      <h3 className="text-base font-semibold text-content flex items-center gap-2">
        <Store size={18} className="text-accent-ink" />
        <span>Register New Merchant Spot</span>
      </h3>

      <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
        <input
          type="text"
          placeholder="Vendor Spot Name (e.g. Mama Ntilie Royal)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan"
        />

        <div className="grid grid-cols-2 gap-3">
          <input
            type="text"
            placeholder="Owner Name"
            value={ownerName}
            onChange={(e) => setOwnerName(e.target.value)}
            className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan"
          />
          <input
            type="number"
            placeholder="College/Campus ID"
            value={collegeId}
            onChange={(e) => setCollegeId(e.target.value)}
            className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <input
            type="number"
            step="any"
            placeholder="Latitude (e.g. -3.37)"
            value={lat}
            onChange={(e) => setLat(e.target.value)}
            className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan font-mono"
          />
          <input
            type="number"
            step="any"
            placeholder="Longitude (e.g. 36.7)"
            value={lng}
            onChange={(e) => setLng(e.target.value)}
            className="w-full bg-surface-2 border border-edge-2 rounded-lg p-3 text-content outline-none focus:border-sosika-cyan font-mono"
          />
        </div>

        <div>
          <label className="text-content-tertiary block mb-1">Cover Image</label>
          <input
            type="file"
            accept="image/*"
            onChange={(e) => setCoverImageFile(e.target.files ? e.target.files[0] : null)}
            className="w-full bg-surface-2 border border-edge-2 rounded-lg p-2 text-content-secondary"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full bg-sosika-cyan hover:brightness-95 text-on-accent font-semibold py-3 rounded-lg transition-all cursor-pointer disabled:opacity-50"
        >
          {submitting ? "Registering Vendor..." : "Register & Approve Vendor"}
        </button>

        {error && <p className="text-danger-ink text-xs">{error}</p>}
        {success && <p className="text-emerald-ink text-xs">{success}</p>}
      </form>
    </div>
  );
};

/* --- ADD MENU ITEM FORM --- */
