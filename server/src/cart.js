import { query, withTransaction } from './db.js';
import { dishBlockReason } from './rules.js';
import { CommerceError } from './errors.js';
import { MAX_QTY_PER_DISH, warningsFor } from './logic.js';

// Read a user's cart with full dish data. `db` is either the normal `{ query }`
// or a transaction client, so orders.js can reuse this inside its transactions.
export async function loadCart(db, userId) {
  const { rows } = await db.query(
    `SELECT c.restaurant_id AS cart_restaurant_id,
            r.name AS restaurant_name, r.is_open, r.lat, r.lng,
            ci.quantity,
            d.id AS dish_id, d.name, d.veg_type, d.jain_friendly,
            d.spice_level, d.allergens, d.price, d.prep_minutes
     FROM carts c
     JOIN restaurants r ON r.id = c.restaurant_id
     JOIN cart_items ci ON ci.cart_id = c.id
     JOIN dishes d ON d.id = ci.dish_id
     WHERE c.user_id = $1
     ORDER BY d.id`,
    [userId]
  );
  if (rows.length === 0) return { restaurant: null, lines: [] };
  return {
    restaurant: {
      id: rows[0].cart_restaurant_id,
      name: rows[0].restaurant_name,
      is_open: rows[0].is_open,
      lat: rows[0].lat,
      lng: rows[0].lng,
    },
    lines: rows.map((r) => ({
      dish_id: r.dish_id,
      name: r.name,
      veg_type: r.veg_type,
      jain_friendly: r.jain_friendly,
      spice_level: r.spice_level,
      allergens: r.allergens,
      price: r.price,
      prep_minutes: r.prep_minutes,
      quantity: r.quantity,
    })),
  };
}

// ---------- view_cart ----------
export async function viewCart(user, db = { query }) {
  const cart = await loadCart(db, user.id);
  const items = cart.lines.map((l) => ({
    dish_id: l.dish_id,
    name: l.name,
    unit_price: l.price,
    quantity: l.quantity,
    line_total: l.price * l.quantity,
  }));
  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  return {
    restaurant: cart.restaurant && {
      id: cart.restaurant.id,
      name: cart.restaurant.name,
      is_open: cart.restaurant.is_open,
    },
    items,
    item_count: items.reduce((sum, i) => sum + i.quantity, 0),
    subtotal,
    budget: user.budget,
    warnings: warningsFor(subtotal, user.budget),
  };
}

const checkQuantity = (q, min) => {
  if (!Number.isInteger(q) || q < min || q > MAX_QTY_PER_DISH) {
    throw new CommerceError('INVALID_QUANTITY', `Quantity must be a whole number from ${min} to ${MAX_QTY_PER_DISH}.`);
  }
};

// ---------- add_to_cart ----------
export async function addToCart(user, dishId, quantity = 1) {
  checkQuantity(quantity, 1);

  await withTransaction(async (db) => {
    const { rows } = await db.query(
      `SELECT d.*, r.name AS restaurant_name, r.is_open
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       WHERE d.id = $1`,
      [dishId]
    );
    const dish = rows[0];
    if (!dish) throw new CommerceError('DISH_NOT_FOUND', `No dish with id ${dishId}.`, 404);
    if (!dish.is_open) {
      throw new CommerceError('RESTAURANT_CLOSED', `${dish.restaurant_name} is closed and cannot take orders.`, 409);
    }

    // THE guardrail: the same rule used by search and menus.
    const reason = dishBlockReason(user, dish);
    if (reason) {
      throw new CommerceError('DISH_BLOCKED', `${dish.name} cannot be added: ${reason}.`, 422);
    }

    const cart = (
      await db.query(
        `INSERT INTO carts (user_id) VALUES ($1)
         ON CONFLICT (user_id) DO UPDATE SET updated_at = now()
         RETURNING id, restaurant_id`,
        [user.id]
      )
    ).rows[0];

    if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id) {
      const other = (await db.query('SELECT name FROM restaurants WHERE id = $1', [cart.restaurant_id])).rows[0];
      throw new CommerceError(
        'DIFFERENT_RESTAURANT',
        `The cart already has items from ${other.name}. A cart can hold one restaurant; clear the cart first to order from ${dish.restaurant_name}.`,
        409
      );
    }

    const existing = await db.query(
      'SELECT quantity FROM cart_items WHERE cart_id = $1 AND dish_id = $2',
      [cart.id, dishId]
    );
    const newQuantity = (existing.rows[0]?.quantity ?? 0) + quantity;
    checkQuantity(newQuantity, 1);

    await db.query('UPDATE carts SET restaurant_id = $1 WHERE id = $2', [dish.restaurant_id, cart.id]);
    await db.query(
      `INSERT INTO cart_items (cart_id, dish_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (cart_id, dish_id) DO UPDATE SET quantity = $3`,
      [cart.id, dishId, newQuantity]
    );
  });

  return viewCart(user);
}

// ---------- update quantity (0 removes the dish) ----------
export async function setCartItemQuantity(user, dishId, quantity) {
  checkQuantity(quantity, 0);

  await withTransaction(async (db) => {
    const { rows } = await db.query(
      `SELECT c.id FROM carts c JOIN cart_items ci ON ci.cart_id = c.id
       WHERE c.user_id = $1 AND ci.dish_id = $2`,
      [user.id, dishId]
    );
    if (!rows[0]) throw new CommerceError('NOT_IN_CART', `Dish ${dishId} is not in the cart.`, 404);
    const cartId = rows[0].id;

    if (quantity === 0) {
      await db.query('DELETE FROM cart_items WHERE cart_id = $1 AND dish_id = $2', [cartId, dishId]);
    } else {
      await db.query('UPDATE cart_items SET quantity = $1 WHERE cart_id = $2 AND dish_id = $3', [quantity, cartId, dishId]);
    }
    // An empty cart belongs to no restaurant, so the customer may start fresh.
    await db.query(
      `UPDATE carts SET restaurant_id = NULL
       WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM cart_items WHERE cart_id = $1)`,
      [cartId]
    );
  });

  return viewCart(user);
}

// ---------- clear the whole cart ----------
export async function clearCart(user) {
  await withTransaction(async (db) => {
    await db.query(
      `DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE user_id = $1)`,
      [user.id]
    );
    await db.query('UPDATE carts SET restaurant_id = NULL WHERE user_id = $1', [user.id]);
  });
  return viewCart(user);
}
