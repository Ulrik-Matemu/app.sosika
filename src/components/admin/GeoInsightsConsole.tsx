import { useState, useEffect } from "react";
import { db } from "../../firebase";
import { collection, getDocs } from "firebase/firestore";
import { useOrdersInRange } from "./data/orders";
import { DateRangePicker, PageHeader, StatTile, useDateRange } from "./ui";
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Polyline,
  useMap
} from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  MapPin,
  TrendingUp,
  Eye,
  Bike
} from "lucide-react";


// Custom Leaflet Vendor Marker
const createVendorIcon = (isOpen: boolean) =>
  L.divIcon({
    className: "custom-vendor-marker",
    html: `
      <div style="
        background: ${isOpen ? '#a855f7' : '#6b7280'};
        width: 32px;
        height: 32px;
        border-radius: 10px;
        border: 2px solid white;
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 4px 12px rgba(0,0,0,0.4);
      ">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2">
          <path d="m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7"/>
          <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/>
          <path d="M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4"/>
        </svg>
      </div>
    `,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    popupAnchor: [0, -16]
  });

// Custom Leaflet Order Marker
const createOrderIcon = (status: string) => {
  const bgColor =
    status === "delivered"
      ? "#10b981"
      : status === "ready_for_pickup"
      ? "#00bfff"
      : "#f59e0b";

  return L.divIcon({
    className: "custom-order-marker",
    html: `
      <div style="
        background: ${bgColor};
        width: 26px;
        height: 26px;
        border-radius: 50%;
        border: 2px solid white;
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 3px 10px rgba(0,0,0,0.4);
      ">
        <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2.5">
          <path d="m5 11 4-7"/>
          <path d="M19 11 15 4"/>
          <path d="M2 11h20"/>
          <path d="m3.5 11 1.6 7.4a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 2-1.6l1.6-7.4"/>
        </svg>
      </div>
    `,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    popupAnchor: [0, -13]
  });
};

// Haversine distance calculator in kilometers
const calculateHaversineDistance = (
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number => {
  const R = 6371; // Earth radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
};

// Map View Recenter Sub-component
const MapRecenter = ({ center }: { center: [number, number] }) => {
  const map = useMap();
  useEffect(() => {
    map.setView(center, map.getZoom());
  }, [center, map]);
  return null;
};

export default function GeoInsightsConsole() {
  const [vendors, setVendors] = useState<any[]>([]);
  const dr = useDateRange("30d");
  // Bounded: at most the latest 500 orders in the range (was the whole collection, live).
  const { orders, loading, capped } = useOrdersInRange(dr.range);

  // Layer Toggles
  const [showVendors, setShowVendors] = useState(true);
  const [showOrders, setShowOrders] = useState(true);
  const [showCorridors, setShowCorridors] = useState(true);
  const [orderStatusFilter, setOrderStatusFilter] = useState<"all" | "active" | "delivered">("all");

  useEffect(() => {
    // Vendors change rarely: one read, not a live listener.
    getDocs(collection(db, "vendors"))
      .then((snap) => setVendors(snap.docs.map((d) => ({ id: d.id, ...d.data() }))))
      .catch((e) => console.warn("[geo] vendors failed:", e));
  }, []);

  const filteredOrders = orders.filter((o) => !["declined", "expired", "cancelled"].includes(o.status));

  // Extract Vendor Map Pins
  const vendorPins = vendors
    .map((v) => {
      const geo = v.geolocation || v.listing_data?.geolocation;
      if (!geo || typeof geo.lat !== "number" || typeof geo.lng !== "number") return null;
      return {
        id: v.id,
        name: v.name,
        owner: v.owner_name,
        isOpen: v.is_open === true || v.listing_data?.is_open === true,
        lat: geo.lat,
        lng: geo.lng,
      };
    })
    .filter(Boolean) as any[];

  // Vendor Lookup Map by ID or Name
  const vendorGeoLookup = new Map<string, { lat: number; lng: number; name: string }>();
  vendors.forEach((v) => {
    const geo = v.geolocation || v.listing_data?.geolocation;
    if (geo && typeof geo.lat === "number" && typeof geo.lng === "number") {
      vendorGeoLookup.set(v.id, { lat: geo.lat, lng: geo.lng, name: v.name });
      if (v.name) vendorGeoLookup.set(v.name.toLowerCase().trim(), { lat: geo.lat, lng: geo.lng, name: v.name });
    }
  });

  // Default Map Center (Tanzania coordinates)
  const defaultCenter: [number, number] =
    vendorPins.length > 0 ? [vendorPins[0].lat, vendorPins[0].lng] : [-6.7924, 39.2083];

  // Extract Geocoded Order Pins & Delivery Corridors
  const orderPins: any[] = [];
  const deliveryCorridors: any[] = [];

  let unlocated = 0;
  filteredOrders.forEach((order: any) => {
    // Filter by orderStatusFilter
    if (orderStatusFilter === "active" && (order.status === "delivered" || order.status === "declined")) return;
    if (orderStatusFilter === "delivered" && order.status !== "delivered") return;

    // Resolve order delivery coordinates
    let orderLat: number | null = null;
    let orderLng: number | null = null;

    if (order.userLocation && typeof order.userLocation.lat === "number") {
      orderLat = order.userLocation.lat;
      orderLng = order.userLocation.lng;
    } else if (order.locationCoords && typeof order.locationCoords.lat === "number") {
      orderLat = order.locationCoords.lat;
      orderLng = order.locationCoords.lng;
    } else {
      // No location recorded: counted as "unlocated", never drawn at a made-up spot.
      unlocated++;
      return;
    }

    if (orderLat !== null && orderLng !== null) {
      orderPins.push({
        id: order.id,
        phone: order.phone,
        vendorName: order.vendor_name || "Sosika Kitchen",
        address: order.displayLocation || "No address",
        status: order.status || "pending",
        totalAmount: order.totalAmount || 0,
        lat: orderLat,
        lng: orderLng,
      });

      // Find matching vendor origin for corridor line
      const vendorId = order.vendor_id || (Array.isArray(order.vendor_ids) ? order.vendor_ids[0] : null);
      const origin = (vendorId && vendorGeoLookup.get(vendorId)) ||
        (order.vendor_name && vendorGeoLookup.get(order.vendor_name.toLowerCase().trim())) ||
        null;

      if (origin) {
        deliveryCorridors.push({
          id: order.id,
          status: order.status,
          positions: [
            [origin.lat, origin.lng],
            [orderLat, orderLng],
          ],
        });
      }
    }
  });

  // Aggregate Hotspot Delivery Locations
  const hotspotMap = new Map<string, { address: string; count: number; volume: number }>();
  filteredOrders.forEach((o) => {
    const addr = (o.displayLocation || (o.deliveryOption === "pickup" ? "Pickup" : "No address")).trim();
    const current = hotspotMap.get(addr) || { address: addr, count: 0, volume: 0 };
    hotspotMap.set(addr, {
      address: addr,
      count: current.count + 1,
      volume: current.volume + (o.totalAmount || 0),
    });
  });

  const sortedHotspots = Array.from(hotspotMap.values()).sort((a, b) => b.count - a.count);

  // Average vendor -> customer distance over orders with both points known.
  const distances = deliveryCorridors.map((c) => calculateHaversineDistance(c.positions[0][0], c.positions[0][1], c.positions[1][0], c.positions[1][1]));
  const avgDistanceKm = distances.length ? Math.round((distances.reduce((a, b) => a + b, 0) / distances.length) * 10) / 10 : null;

  return (
    <div className="space-y-6 font-sans">
      <PageHeader
        title="Map"
        description="Vendors, delivery destinations and routes for orders in the range."
        actions={<DateRangePicker {...dr} />}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatTile label="Vendors on the map" value={vendorPins.length} hint={`${vendorPins.filter((v) => v.isOpen).length} open now`} />
        <StatTile label="Orders with a location" value={orderPins.length} hint={`${unlocated} without a location${capped ? " · latest 500" : ""}`} />
        <StatTile label="Delivery areas" value={sortedHotspots.length} hint={avgDistanceKm !== null ? `avg ${avgDistanceKm} km from vendor` : "no routes yet"} />
        <StatTile label="Busiest area" value={<span className="text-base">{sortedHotspots[0]?.address || "—"}</span>} hint={`${sortedHotspots[0]?.count || 0} orders`} />
      </div>

      {/* Main Interactive Map & Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Leaflet Map Container */}
        <div className="lg:col-span-2 bg-surface-1 border border-edge-2 rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-edge-2">
            <div className="flex items-center gap-2">
              <MapPin size={18} className="text-accent-ink" />
              <h3 className="text-sm font-semibold text-content">Live Spatial Map</h3>
            </div>

            {/* Map Layer Toggle Buttons */}
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <button
                onClick={() => setShowVendors(!showVendors)}
                className={`px-2.5 py-1 rounded-lg font-bold border transition-all cursor-pointer flex items-center gap-1 ${
                  showVendors
                    ? "bg-violet-600/20 text-violet-ink border-violet-500/30"
                    : "bg-surface-1 text-content-muted border-edge-2"
                }`}
              >
                <Eye size={12} />
                <span>Vendors</span>
              </button>

              <button
                onClick={() => setShowOrders(!showOrders)}
                className={`px-2.5 py-1 rounded-lg font-bold border transition-all cursor-pointer flex items-center gap-1 ${
                  showOrders
                    ? "bg-sosika-cyan/20 text-accent-ink border-sosika-cyan/30"
                    : "bg-surface-1 text-content-muted border-edge-2"
                }`}
              >
                <Eye size={12} />
                <span>Orders</span>
              </button>

              <button
                onClick={() => setShowCorridors(!showCorridors)}
                className={`px-2.5 py-1 rounded-lg font-bold border transition-all cursor-pointer flex items-center gap-1 ${
                  showCorridors
                    ? "bg-amber-500/20 text-amber-ink border-amber-500/30"
                    : "bg-surface-1 text-content-muted border-edge-2"
                }`}
              >
                <Bike size={12} />
                <span>Routes</span>
              </button>

              {/* Status Selector */}
              <select
                value={orderStatusFilter}
                onChange={(e) => setOrderStatusFilter(e.target.value as any)}
                className="bg-surface-2 border border-edge-2 rounded-lg px-2 py-1 text-content-secondary text-xs outline-none focus:border-sosika-cyan"
              >
                <option value="all">All Orders</option>
                <option value="active">Active Only</option>
                <option value="delivered">Delivered Only</option>
              </select>
            </div>
          </div>

          {/* Map Layer Box */}
          <div className="h-[440px] w-full rounded-xl overflow-hidden border border-edge-3 relative z-10">
            {loading ? (
              <div className="h-full flex items-center justify-center text-content-muted text-xs font-mono">
                Loading spatial map layers...
              </div>
            ) : (
              <MapContainer
                center={defaultCenter}
                zoom={14}
                style={{ height: "100%", width: "100%" }}
                scrollWheelZoom={true}
              >
                <TileLayer
                  attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />

                <MapRecenter center={defaultCenter} />

                {/* 1. Vendor Pins */}
                {showVendors &&
                  vendorPins.map((v) => (
                    <Marker
                      key={v.id}
                      position={[v.lat, v.lng]}
                      icon={createVendorIcon(v.isOpen)}
                    >
                      <Popup className="font-sans text-xs">
                        <div className="p-1 space-y-1">
                          <strong className="text-sm font-semibold block text-purple-600">
                            {v.name}
                          </strong>
                          <p className="text-content-faint">Owner: {v.owner || "N/A"}</p>
                          <span
                            className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                              v.isOpen ? "bg-emerald-100 text-emerald-700" : "bg-zinc-200 text-content-faint"
                            }`}
                          >
                            {v.isOpen ? "Open Online" : "Offline"}
                          </span>
                        </div>
                      </Popup>
                    </Marker>
                  ))}

                {/* 2. Order Destination Pins */}
                {showOrders &&
                  orderPins.map((o) => (
                    <Marker
                      key={o.id}
                      position={[o.lat, o.lng]}
                      icon={createOrderIcon(o.status)}
                    >
                      <Popup className="font-sans text-xs">
                        <div className="p-1 space-y-1">
                          <span className="font-mono font-bold text-xs text-accent-ink block">
                            #{o.id.slice(-6)}
                          </span>
                          <strong className="text-sm font-semibold text-zinc-900 block">
                            {o.address}
                          </strong>
                          <p className="text-content-faint font-mono">Phone: {o.phone}</p>
                          <p className="text-content-faint">Merchant: {o.vendorName}</p>
                          <div className="flex items-center justify-between pt-1 border-t border-zinc-200 text-[11px]">
                            <span className="font-bold capitalize text-zinc-800">{o.status}</span>
                            <span className="font-mono font-semibold text-emerald-600">
                              {o.totalAmount.toLocaleString()} TZS
                            </span>
                          </div>
                        </div>
                      </Popup>
                    </Marker>
                  ))}

                {/* 3. Delivery Corridors (Polyline Routes) */}
                {showCorridors &&
                  deliveryCorridors.map((c, idx) => (
                    <Polyline
                      key={idx}
                      positions={c.positions}
                      pathOptions={{
                        color: c.status === "delivered" ? "#10b981" : "#00bfff",
                        weight: 2,
                        dashArray: c.status === "delivered" ? undefined : "4, 6",
                        opacity: 0.7,
                      }}
                    />
                  ))}
              </MapContainer>
            )}
          </div>
        </div>

        {/* Top Hotspot Destinations Table */}
        <div className="bg-surface-1 border border-edge-2 rounded-xl p-6 space-y-4">
          <div className="pb-3 border-b border-edge-2">
            <h3 className="text-sm font-semibold text-content flex items-center gap-2">
              <TrendingUp size={16} className="text-emerald-ink" />
              <span>Top Delivery Hotspots</span>
            </h3>
            <p className="text-xs text-content-tertiary mt-0.5">
              Ranked destination points by volume & revenue
            </p>
          </div>

          <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
            {sortedHotspots.length === 0 ? (
              <p className="text-xs text-content-muted text-center py-6">No order location data recorded.</p>
            ) : (
              sortedHotspots.map((spot, idx) => (
                <div
                  key={idx}
                  className="bg-surface-1 border border-edge-1 p-3 rounded-xl flex items-center justify-between text-xs"
                >
                  <div className="min-w-0 flex-1 pr-2">
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-sosika-cyan/10 text-accent-ink font-mono font-bold text-[11px] flex items-center justify-center shrink-0">
                        #{idx + 1}
                      </span>
                      <span className="font-bold text-content truncate block">
                        {spot.address}
                      </span>
                    </div>
                    <span className="text-content-muted text-[11px] block mt-0.5 pl-7">
                      {spot.count} order{spot.count > 1 ? "s" : ""} fulfilled
                    </span>
                  </div>

                  <span className="font-mono font-semibold text-emerald-ink shrink-0">
                    {spot.volume.toLocaleString()} TZS
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
