// Assumption (documented in ARCHITECTURE.md): average delivery speed in city traffic.
export const AVG_SPEED_KMH = 30;

const toRad = (deg) => (deg * Math.PI) / 180;

// Haversine formula: straight-line distance in km between two lat/lng points.
export function distanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371; // Earth's radius in km
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Minutes the rider needs to cover that distance (rounded up).
export const travelMinutes = (km) => Math.ceil((km / AVG_SPEED_KMH) * 60);

// Delivery ETA = kitchen time + travel time.
export const etaMinutes = (prepMinutes, travelMin) => prepMinutes + travelMin;