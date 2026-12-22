// Centre point of each city. New users get this as their delivery location,
// so we can work out how far a restaurant is from them.
export const CITY_CENTRES = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

// "bengaluru", "BENGALURU " -> "Bengaluru". Returns null if unknown.
export function normalizeCity(input) {
  const wanted = String(input ?? '').trim().toLowerCase();
  return Object.keys(CITY_CENTRES).find((c) => c.toLowerCase() === wanted) ?? null;
}