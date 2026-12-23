import test from 'node:test';
import assert from 'node:assert/strict';
import { warningsFor, cartSignature, orderStatus, isCancellable, HIGH_VALUE_LIMIT } from '../src/logic.js';

test('no warnings for a normal order', () => {
  assert.deepEqual(warningsFor(300, 500), []);
});

test('over-budget warning', () => {
  const w = warningsFor(686, 500);
  assert.equal(w.length, 1);
  assert.equal(w[0].code, 'OVER_BUDGET');
});

test('exactly 2000 is NOT high value; above 2000 is', () => {
  assert.equal(warningsFor(HIGH_VALUE_LIMIT, 5000).length, 0);
  const w = warningsFor(HIGH_VALUE_LIMIT + 1, 5000);
  assert.deepEqual(w.map((x) => x.code), ['HIGH_VALUE']);
});

test('a big order can trigger both warnings', () => {
  assert.deepEqual(warningsFor(3430, 400).map((x) => x.code), ['OVER_BUDGET', 'HIGH_VALUE']);
});

test('cart signature ignores order but not quantity', () => {
  const a = cartSignature([{ dish_id: 'D2', quantity: 1 }, { dish_id: 'D1', quantity: 2 }]);
  const b = cartSignature([{ dish_id: 'D1', quantity: 2 }, { dish_id: 'D2', quantity: 1 }]);
  const c = cartSignature([{ dish_id: 'D1', quantity: 3 }, { dish_id: 'D2', quantity: 1 }]);
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('order lifecycle follows the clock', () => {
  const at = (fraction) =>
    orderStatus({ etaMinutes: 30, elapsedMinutes: (30 * fraction) / 5, cancelled: false }, 5).status;
  assert.equal(at(0), 'PLACED');
  assert.equal(at(0.15), 'ACCEPTED');
  assert.equal(at(0.4), 'PREPARING');
  assert.equal(at(0.8), 'OUT_FOR_DELIVERY');
  assert.equal(at(1), 'DELIVERED');
  assert.equal(at(3), 'DELIVERED');
});

test('cancelled beats everything', () => {
  assert.equal(orderStatus({ etaMinutes: 30, elapsedMinutes: 99, cancelled: true }, 5).status, 'CANCELLED');
});

test('only PLACED and ACCEPTED orders can be cancelled', () => {
  assert.equal(isCancellable('PLACED'), true);
  assert.equal(isCancellable('ACCEPTED'), true);
  for (const s of ['PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']) {
    assert.equal(isCancellable(s), false);
  }
});
