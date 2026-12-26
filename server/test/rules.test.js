import test from 'node:test';
import assert from 'node:assert/strict';
import { dishBlockReason, dishBlockDetail, isDishAllowed } from '../src/rules.js';
import { distanceKm, travelMinutes } from '../src/geo.js';

const dish = (over = {}) => ({
  veg_type: 'veg',
  jain_friendly: false,
  allergens: [],
  ...over,
});
const user = (over = {}) => ({ diet: 'veg', allergens: [], ...over });

test('veg user: only veg dishes', () => {
  assert.equal(isDishAllowed(user(), dish()), true);
  assert.equal(isDishAllowed(user(), dish({ veg_type: 'egg' })), false);
  assert.equal(isDishAllowed(user(), dish({ veg_type: 'nonveg' })), false);
});

test('eggetarian: veg and egg, but not nonveg', () => {
  const u = user({ diet: 'eggetarian' });
  assert.equal(isDishAllowed(u, dish({ veg_type: 'egg' })), true);
  assert.equal(isDishAllowed(u, dish({ veg_type: 'nonveg' })), false);
});

test('nonveg user: everything allowed (if no allergen)', () => {
  const u = user({ diet: 'nonveg' });
  for (const t of ['veg', 'egg', 'nonveg']) assert.equal(isDishAllowed(u, dish({ veg_type: t })), true);
});

test('jain user: veg AND jain_friendly only', () => {
  const u = user({ diet: 'jain' });
  assert.equal(isDishAllowed(u, dish({ jain_friendly: true })), true);
  assert.equal(isDishAllowed(u, dish({ jain_friendly: false })), false);
  assert.equal(isDishAllowed(u, dish({ veg_type: 'egg', jain_friendly: true })), false);
});

test('allergens block a dish, even for a nonveg user', () => {
  const u = user({ diet: 'nonveg', allergens: ['shellfish'] });
  const reason = dishBlockReason(u, dish({ veg_type: 'nonveg', allergens: ['shellfish', 'soy'] }));
  assert.match(reason, /shellfish/);
  assert.equal(isDishAllowed(u, dish({ veg_type: 'nonveg', allergens: ['soy'] })), true);
});

test('extra allergens for a single search are respected', () => {
  assert.equal(isDishAllowed(user(), dish({ allergens: ['dairy'] }), ['dairy']), false);
});

test('unknown diet blocks everything (fail closed)', () => {
  assert.equal(isDishAllowed(user({ diet: 'martian' }), dish()), false);
});

test('distance and travel time are sensible', () => {
  // Bengaluru centre to a point ~8 km away
  const km = distanceKm(12.9716, 77.5946, 13.0422, 77.6135);
  assert.ok(km > 7 && km < 9, `got ${km}`);
  assert.equal(travelMinutes(10), 20); // 10 km at 30 km/h = 20 min
  assert.equal(distanceKm(12.9, 77.5, 12.9, 77.5), 0);
});

test('dishBlockDetail says whether a block is about diet or allergens, and which allergens', () => {
  assert.equal(dishBlockDetail(user(), dish()), null);
  const diet = dishBlockDetail(user(), dish({ veg_type: 'nonveg' }));
  assert.deepEqual([diet.kind, diet.allergens], ['diet', []]);
  const al = dishBlockDetail(user({ allergens: ['soy', 'egg'] }), dish({ allergens: ['soy', 'dairy'] }));
  assert.deepEqual([al.kind, al.allergens], ['allergen', ['soy']]);
  assert.match(al.text, /contains soy/);
  assert.equal(dishBlockReason(user({ allergens: ['soy'] }), dish({ allergens: ['soy'] })), 'contains soy (allergen)');
});
