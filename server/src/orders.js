import crypto from 'node:crypto';
import { query, withTransaction } from './db.js';
import { dishBlockReason } from './rules.js';
import { distanceKm, travelMinutes } from './geo.js';
import { CommerceError } from './errors.js';
import { loadCart } from './cart.js';
import {
  CONFIRMATION_TTL_MINUTES,
  warningsFor,
  cartSignature,
  orderStatus,
  isCancellable,
} from './logic.js';

const newConfirmationId = () => `cnf_${crypto.randomBytes(16).toString('hex')}`;
const newOrderId = () => `TW-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

// Make sure the cart can still be ordered by THIS user right now.
function assertOrderable(user, cart) {
  if (cart.lines.length === 0) {
    throw new CommerceError('CART_EMPTY', 'The cart is empty. Add dishes first.', 409);
  }
  if (!cart.restaurant.is_open) {
    throw new CommerceError('RESTAURANT_CLOSED', `${cart.restaurant.name} is closed and cannot take orders.`, 409);
  }
  // Re-check every dish: the customer's profile may have changed since it was added.
  for (const line of cart.lines) {
    const reason = dishBlockReason(user, line);
    if (reason) {
      throw new CommerceError('DISH_BLOCKED', `${line.name} cannot be ordered: ${reason}.`, 422);
    }
  }
}

// ---------- preview_order ----------
// Shows the customer exactly what they would get and hands back a confirmation id.
export async function previewOrder(user) {
  return withTransaction(async (db) => {
    const cart = await loadCart(db, user.id);
    assertOrderable(user, cart);

    const total = cart.lines.reduce((sum, l) => sum + l.price * l.quantity, 0);
    const travel = travelMinutes(distanceKm(user.lat, user.lng, cart.restaurant.lat, cart.restaurant.lng));
    const eta = Math.max(...cart.lines.map((l) => l.prep_minutes)) + travel;

    // A frozen copy of what the customer is about to approve.
    const items = cart.lines.map((l) => ({
      dish_id: l.dish_id,
      name: l.name,
      price: l.price,
      quantity: l.quantity,
    }));

    const id = newConfirmationId();
    const { rows } = await db.query(
      `INSERT INTO confirmations (id, user_id, restaurant_id, items, total, eta_minutes, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7))
       RETURNING expires_at`,
      [id, user.id, cart.restaurant.id, JSON.stringify(items), total, eta, CONFIRMATION_TTL_MINUTES]
    );

    const warnings = warningsFor(total, user.budget);
    return {
      confirmation_id: id,
      expires_at: rows[0].expires_at,
      expires_in_minutes: CONFIRMATION_TTL_MINUTES,
      restaurant: { id: cart.restaurant.id, name: cart.restaurant.name },
      items: items.map((i) => ({ ...i, line_total: i.price * i.quantity })),
      total,
      eta_minutes: eta,
      delivery_address: user.address,
      warnings,
      requires_acknowledgement: warnings.length > 0,
      next_step:
        'Show this summary to the customer and wait for their explicit "yes" before calling place_order.' +
        (warnings.length > 0 ? ' Warnings apply: ask about them and pass acknowledge_warnings=true only if the customer agrees.' : ''),
    };
  });
}

// ---------- place_order ----------
export async function placeOrder(user, confirmationId, { acknowledge_warnings = false } = {}) {
  const orderId = await withTransaction(async (db) => {
    // FOR UPDATE locks this row until we finish, so two simultaneous calls cannot both succeed.
    await db.query('SELECT id FROM carts WHERE user_id = $1 FOR UPDATE', [user.id]);
    const { rows } = await db.query(
      `SELECT *, (expires_at <= now()) AS expired
       FROM confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [confirmationId, user.id]
    );
    const conf = rows[0];
    // Same answer whether the id never existed or belongs to someone else.
    if (!conf) {
      throw new CommerceError('INVALID_CONFIRMATION', 'Unknown confirmation id. Call preview_order first and use the id it returns.', 400);
    }
    if (conf.used_at) {
      throw new CommerceError('CONFIRMATION_USED', 'This confirmation was already used. Call preview_order again for a new order.', 409);
    }
    if (conf.expired) {
      throw new CommerceError('CONFIRMATION_EXPIRED', 'This confirmation has expired. Call preview_order again.', 410);
    }

    // The order must be exactly what the customer saw.
    const cart = await loadCart(db, user.id);
    if (cartSignature(cart.lines) !== cartSignature(conf.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity })))) {
      throw new CommerceError('CART_CHANGED', 'The cart changed after the preview. Call preview_order again.', 409);
    }
    assertOrderable(user, cart);

    const warnings = warningsFor(conf.total, user.budget);
    if (warnings.length > 0 && !acknowledge_warnings) {
      throw new CommerceError(
        'ACKNOWLEDGEMENT_REQUIRED',
        `${warnings.map((w) => w.message).join(' ')} Ask the customer to confirm explicitly, then call place_order again with acknowledge_warnings=true.`,
        409
      );
    }

    const id = newOrderId();
    await db.query(
      `INSERT INTO orders (id, user_id, restaurant_id, total, eta_minutes, delivery_address)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, user.id, conf.restaurant_id, conf.total, conf.eta_minutes, user.address]
    );
    for (const item of conf.items) {
      await db.query(
        `INSERT INTO order_items (order_id, dish_id, name, price, quantity) VALUES ($1, $2, $3, $4, $5)`,
        [id, item.dish_id, item.name, item.price, item.quantity]
      );
    }
    await db.query('UPDATE confirmations SET used_at = now() WHERE id = $1', [conf.id]);
    await db.query(
      `DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE user_id = $1)`,
      [user.id]
    );
    await db.query('UPDATE carts SET restaurant_id = NULL WHERE user_id = $1', [user.id]);
    return id;
  });

  return trackOrder(user, orderId);
}

// ---------- track_order ----------
// With no id, returns the customer's most recent order.
export async function trackOrder(user, orderId) {
  const wanted = orderId ? String(orderId).trim().toUpperCase() : null;
  const { rows } = await query(
    `SELECT o.*, r.name AS restaurant_name,
            EXTRACT(EPOCH FROM (now() - o.placed_at)) / 60 AS elapsed_minutes
     FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND ($2::text IS NULL OR o.id = $2)
     ORDER BY o.placed_at DESC LIMIT 1`,
    [user.id, wanted]
  );
  const o = rows[0];
  if (!o) throw new CommerceError('ORDER_NOT_FOUND', 'Order not found.', 404);
  const items = (await query('SELECT dish_id, name, price, quantity FROM order_items WHERE order_id = $1 ORDER BY dish_id', [o.id])).rows;
  return shapeOrder(o, items);
}

export async function listOrders(user) {
  const { rows } = await query(
    `SELECT o.*, r.name AS restaurant_name,
            EXTRACT(EPOCH FROM (now() - o.placed_at)) / 60 AS elapsed_minutes
     FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 ORDER BY o.placed_at DESC LIMIT 20`,
    [user.id]
  );
  return rows.map((o) => shapeOrder(o, undefined));
}

function shapeOrder(o, items) {
  const { status, minutesRemaining } = orderStatus({
    etaMinutes: o.eta_minutes,
    elapsedMinutes: Number(o.elapsed_minutes),
    cancelled: o.cancelled_at !== null,
  });
  return {
    order_id: o.id,
    status,
    restaurant: { id: o.restaurant_id, name: o.restaurant_name },
    items,
    total: o.total,
    eta_minutes: o.eta_minutes,
    minutes_remaining: minutesRemaining,
    placed_at: o.placed_at,
    delivery_address: o.delivery_address,
    can_cancel: isCancellable(status),
  };
}

// ---------- cancel_order ----------
export async function cancelOrder(user, orderId) {
  const current = await trackOrder(user, orderId);
  if (current.status === 'CANCELLED') {
    throw new CommerceError('ALREADY_CANCELLED', `Order ${current.order_id} is already cancelled.`, 409);
  }
  if (!isCancellable(current.status)) {
    throw new CommerceError(
      'CANNOT_CANCEL',
      `Order ${current.order_id} is ${current.status} and can no longer be cancelled. Orders can only be cancelled while PLACED or ACCEPTED.`,
      409
    );
  }
  await query(
    'UPDATE orders SET cancelled_at = now() WHERE id = $1 AND user_id = $2 AND cancelled_at IS NULL',
    [current.order_id, user.id]
  );
  return trackOrder(user, current.order_id);
}
