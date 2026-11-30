

import React, { useState, useEffect } from "react";
import { db } from "../../../firebase";
import {
  collection,
  writeBatch,
  doc
} from "firebase/firestore";
import { Vendor } from "../../../pages/mood/types/types";

import {
  FileJson,
  Download
} from "lucide-react";

export const AddMenuItemsInBulkForm = ({ vendors }: { vendors: Vendor[] }) => {
  const [vendorId, setVendorId] = useState("");
  const [jsonFile, setJsonFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  useEffect(() => {
    if (vendors.length > 0 && !vendorId) {
      setVendorId(vendors[0].id);
    }
  }, [vendors, vendorId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vendorId || !jsonFile) {
      setError("Please select vendor and a valid JSON file.");
      return;
    }

    setSubmitting(true);
    setError("");
    setSuccess("");

    try {
      const text = await jsonFile.text();
      const items = JSON.parse(text);

      if (!Array.isArray(items)) throw new Error("JSON file must be an array of items.");

      const batch = writeBatch(db);
      const collectionRef = collection(db, "menuItems");
      let count = 0;

      for (const item of items) {
        if (!item.name || !item.price) continue;
        const newRef = doc(collectionRef);
        batch.set(newRef, {
          vendor_id: vendorId,
          name: item.name,
          description: item.description || "",
          category: item.category || "lunch",
          price: parseFloat(item.price),
          is_available: item.is_available !== false,
          image_url: item.image_url || "",
          created_at: new Date(),
        });
        count++;
      }

      await batch.commit();
      setSuccess(`Imported ${count} menu items in bulk!`);
      setJsonFile(null);
    } catch (err: any) {
      setError(err.message || "Failed to parse JSON file.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-xl bg-surface-1 border border-edge-2 p-6 rounded-xl space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold text-content flex items-center gap-2">
          <FileJson size={18} className="text-violet-ink" />
          <span>Bulk JSON Catalog Import</span>
        </h3>

        <a
          href="https://firebasestorage.googleapis.com/v0/b/sosika-a4328.appspot.com/o/misc%2FmenuItems-template.json?alt=media&token=33b68758-f8a3-482f-a39e-969895832b8f"
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-accent-ink hover:underline flex items-center gap-1 font-bold"
        >
          <Download size={13} />
          <span>Template .json</span>
        </a>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
        <div>
          <label className="text-content-tertiary block mb-1">Target Vendor Spot</label>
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

        <div>
          <label className="text-content-tertiary block mb-1">Select JSON File</label>
          <input
            type="file"
            accept=".json"
            onChange={(e) => setJsonFile(e.target.files ? e.target.files[0] : null)}
            className="w-full bg-surface-2 border border-edge-2 rounded-lg p-2 text-content-secondary"
          />
        </div>

        <button
          type="submit"
          disabled={submitting || !jsonFile}
          className="w-full bg-violet-600 hover:brightness-95 text-on-accent font-semibold py-3 rounded-lg transition-all cursor-pointer disabled:opacity-50"
        >
          {submitting ? "Processing Bulk Batch..." : "Import Bulk Catalog Batch"}
        </button>

        {error && <p className="text-danger-ink text-xs">{error}</p>}
        {success && <p className="text-emerald-ink text-xs">{success}</p>}
      </form>
    </div>
  );
};
