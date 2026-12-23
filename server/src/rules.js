// The safety rules. Pure functions: no database, no AI, easy to test.
// Every part of Twiggy (REST API, MCP tools, cart, orders) uses THESE functions.

// The allergens that exist in our data.
export const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];

// Which dish types does each diet allow?
const DIET_ALLOWS = {
  veg: ['veg'],
  jain: ['veg'], // plus the jain_friendly flag, checked below
  eggetarian: ['veg', 'egg'],
  nonveg: ['veg', 'egg', 'nonveg'],
};

// Returns null if the dish is fine for this user, or a short reason if it is not.
export function dishBlockReason(user, dish, extraAllergens = []) {
  const allowedTypes = DIET_ALLOWS[user.diet];
  if (!allowedTypes || !allowedTypes.includes(dish.veg_type)) {
    return `not ${user.diet} (this dish is ${dish.veg_type})`;
  }
  if (user.diet === 'jain' && !dish.jain_friendly) {
    return 'not Jain-friendly';
  }
  const avoid = new Set([...(user.allergens ?? []), ...extraAllergens]);
  const hits = (dish.allergens ?? []).filter((a) => avoid.has(a));
  if (hits.length > 0) {
    return `contains ${hits.join(', ')} (allergen)`;
  }
  return null;
}

export const isDishAllowed = (user, dish, extraAllergens = []) =>
  dishBlockReason(user, dish, extraAllergens) === null;
