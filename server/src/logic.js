// Pure business rules for carts and orders (no database), so they are easy to test.

export const MAX_QTY_PER_DISH = 50;
export const HIGH_VALUE_LIMIT = 2000; // rupees: orders ABOVE this need explicit extra confirmation
export const CONFIRMATION_TTL_MINUTES = 5;

// How many "order minutes" pass per real minute. 5 means a 30-minute delivery
// finishes in 6 real minutes, so the lifecycle is easy to watch in a demo.
export const simulationSpeed = () => Number(process.env.SIMULATION_SPEED) || 5;

// Reasons to slow down before placing an order.
export function warningsFor(total, budget) {
  const warnings = [];
  if (total > budget) {
    warnings.push({
      code: 'OVER_BUDGET',
      message: `Total ₹${total} is above the customer's budget of ₹${budget}.`,
    });
  }
  if (total > HIGH_VALUE_LIMIT) {
    warnings.push({
      code: 'HIGH_VALUE',
      message: `Total ₹${total} is above ₹${HIGH_VALUE_LIMIT}; the customer must confirm this explicitly.`,
    });
  }
  return warnings;
}

// A fingerprint of a cart, e.g. "D0001x2,D0007x1". Used to prove the cart did not
// change between preview_order and place_order.
export const cartSignature = (lines) =>
  lines.map((l) => `${l.dish_id}x${l.quantity}`).sort().join(',');

// The order lifecycle is a pure function of time: no background jobs needed.
//   0-10% of the ETA PLACED | -25% ACCEPTED | -60% PREPARING | -100% OUT_FOR_DELIVERY | then DELIVERED
export function orderStatus({ etaMinutes, elapsedMinutes, cancelled }, speed = simulationSpeed()) {
  if (cancelled) return { status: 'CANCELLED', minutesRemaining: 0 };
  const simulated = elapsedMinutes * speed;
  const fraction = simulated / etaMinutes;
  let status = 'DELIVERED';
  if (fraction < 0.1) status = 'PLACED';
  else if (fraction < 0.25) status = 'ACCEPTED';
  else if (fraction < 0.6) status = 'PREPARING';
  else if (fraction < 1) status = 'OUT_FOR_DELIVERY';
  return { status, minutesRemaining: Math.max(0, Math.ceil(etaMinutes - simulated)) };
}

// An order can be cancelled only before the kitchen starts cooking.
export const isCancellable = (status) => status === 'PLACED' || status === 'ACCEPTED';
