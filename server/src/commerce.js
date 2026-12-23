import { z } from 'zod';
import { query } from './db.js';
import { distanceKm, travelMinutes, etaMinutes } from './geo.js';
import { dishBlockReason } from './rules.js';

// ---------- Input rules for search (shared by REST now, MCP tools later) ----------
// Query-string values arrive as text ("true", "300"), so accept both forms.
export const bool = z.preprocess(
  (v) => (v === 'true' ? true : v === 'false' ? false : v),
  z.boolean()
);

export const searchSchema = z.object({
  city: z.string().trim().optional(),
  cuisine: z.string().trim().optional(),
  query: z.string().trim().optional(), // text to look for in dish names
  veg: bool.optional(), // true = only vegetarian dishes
  max_price: z.coerce.number().positive().optional(), // per dish, in rupees
  min_rating: z.coerce.number().min(0).max(5).optional(), // restaurant rating
  max_eta_minutes: z.coerce.number().positive().optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  exclude_allergens: z.array(z.string()).optional(), // extra allergens for this search only
  include_closed: bool.optional(),
  limit: z.coerce.number().int().min(1).max(25).default(10),
});

const has = (text, part) => text.toLowerCase().includes(part.toLowerCase());

// ---------- search_restaurants ----------
export async function searchRestaurants(user, filters) {
  const city = filters.city || user.city;
  const extra = (filters.exclude_allergens ?? []).map((a) => a.trim().toLowerCase());

  // 1. Restaurants in the city (closed ones only if asked for).
  const { rows: restaurants } = await query(
    `SELECT * FROM restaurants WHERE lower(city) = lower($1)`,
    [city]
  );
  const candidates = restaurants.filter(
    (r) =>
      (filters.include_closed || r.is_open) &&
      (!filters.cuisine || has(r.cuisine, filters.cuisine)) &&
      (filters.min_rating === undefined || Number(r.rating) >= filters.min_rating)
  );
  if (candidates.length === 0) return { results: [], hidden_by_safety: 0 };

  // 2. All their dishes in one query.
  const { rows: dishes } = await query(
    `SELECT * FROM dishes WHERE restaurant_id = ANY($1)`,
    [candidates.map((r) => r.id)]
  );
  const byRestaurant = new Map(candidates.map((r) => [r.id, []]));
  for (const d of dishes) byRestaurant.get(d.restaurant_id).push(d);

  let hiddenBySafety = 0; // dishes that matched the search text but are unsafe for this user
  const results = [];

  for (const r of candidates) {
    const km = distanceKm(user.lat, user.lng, r.lat, r.lng);
    const travel = travelMinutes(km);
    const matching = [];

    for (const d of byRestaurant.get(r.id)) {
      const textMatch = !filters.query || has(d.name, filters.query);
      if (!textMatch) continue;

      // SAFETY FIRST: dishes this user must not eat never reach the results.
      if (dishBlockReason(user, d, extra)) {
        hiddenBySafety++;
        continue;
      }

      const eta = etaMinutes(d.prep_minutes, travel);
      if (filters.veg && d.veg_type !== 'veg') continue;
      if (filters.max_price !== undefined && d.price > filters.max_price) continue;
      if (filters.max_eta_minutes !== undefined && eta > filters.max_eta_minutes) continue;
      if (filters.min_spice !== undefined && d.spice_level < filters.min_spice) continue;
      if (filters.max_spice !== undefined && d.spice_level > filters.max_spice) continue;

      matching.push({
        id: d.id,
        name: d.name,
        price: d.price,
        veg_type: d.veg_type,
        spice_level: d.spice_level,
        prep_minutes: d.prep_minutes,
        eta_minutes: eta,
        rating: Number(d.rating),
      });
    }
    if (matching.length === 0) continue;

    matching.sort((a, b) => b.rating - a.rating || a.price - b.price);
    results.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: Number(r.rating),
      price_band: r.price_band,
      is_open: r.is_open,
      open_hours: r.open_hours,
      distance_km: Math.round(km * 10) / 10,
      travel_minutes: travel,
      eta_minutes: Math.min(...matching.map((m) => m.eta_minutes)), // fastest matching dish
      matching_dishes: matching.length,
      top_dishes: matching.slice(0, 3),
    });
  }

  results.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
  return {
    results: results.slice(0, filters.limit),
    total_matches: results.length,
    // Lets the agent explain "I can't offer that: it contains your allergen".
    hidden_by_safety: filters.query ? hiddenBySafety : undefined,
  };
}

// ---------- get_menu ----------
export async function getMenu(user, restaurantId) {
  const { rows } = await query('SELECT * FROM restaurants WHERE id = $1', [restaurantId]);
  const r = rows[0];
  if (!r) return null;

  const { rows: dishes } = await query(
    'SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id',
    [restaurantId]
  );
  const km = distanceKm(user.lat, user.lng, r.lat, r.lng);
  const travel = travelMinutes(km);

  const available = [];
  const unavailableAllergen = [];
  let hiddenByDiet = 0;

  for (const d of dishes) {
    const reason = dishBlockReason(user, d);
    if (!reason) {
      available.push({
        id: d.id,
        name: d.name,
        price: d.price,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens,
        prep_minutes: d.prep_minutes,
        eta_minutes: etaMinutes(d.prep_minutes, travel),
        rating: Number(d.rating),
      });
    } else if (reason.includes('allergen')) {
      unavailableAllergen.push({ id: d.id, name: d.name, reason });
    } else {
      hiddenByDiet++;
    }
  }

  return {
    restaurant: {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: Number(r.rating),
      is_open: r.is_open,
      open_hours: r.open_hours,
      distance_km: Math.round(km * 10) / 10,
      travel_minutes: travel,
      // NOTE: r.description is deliberately NOT returned (see ARCHITECTURE.md).
    },
    dishes: available,
    unavailable_for_you: unavailableAllergen,
    hidden_by_your_diet: hiddenByDiet,
  };
}
