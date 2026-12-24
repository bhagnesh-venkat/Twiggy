import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import { z } from 'zod';
import { query } from './db.js';
import { CITY_CENTRES, normalizeCity } from './cities.js';
import { searchSchema, searchRestaurants, getMenu, bool } from './commerce.js';
import { viewCart, addToCart, setCartItemQuantity, clearCart } from './cart.js';
import { previewOrder, placeOrder, trackOrder, listOrders, cancelOrder } from './orders.js';
import { CommerceError } from './errors.js';
import { ALLERGENS } from './rules.js';
import { handleMcp } from './mcp.js';
import { HOME_HTML } from './home.js';
import { CLIENT_HTML } from './client-html.js';
import { createGenieRouter } from './genie/routes.js';
import { hashPassword, checkPassword, signToken, publicUser, requireAuth } from './auth.js';

const app = express();
app.use(cors());
app.use(express.json());

// ---------- Validation rules (zod) ----------

// "Peanuts" -> "peanut", "tree nut" -> "tree_nut"
const allergen = z.preprocess(
  (v) => {
    if (typeof v !== 'string') return v;
    const s = v.trim().toLowerCase().replace(/[\s-]+/g, '_');
    return ALLERGENS.includes(s.replace(/s$/, '')) ? s.replace(/s$/, '') : s;
  },
  z.enum(ALLERGENS)
);

const city = z
  .string()
  .transform((v) => normalizeCity(v))
  .refine((v) => v !== null, {
    message: `city must be one of: ${Object.keys(CITY_CENTRES).join(', ')}`,
  });

const diet = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
const budget = z.number().int().positive().max(100000);

const profileFields = {
  name: z.string().trim().min(1).max(100).optional(),
  diet,
  allergens: z.array(allergen).default([]),
  city,
  address: z.string().trim().max(300).optional(),
  budget: budget.default(500),
};

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(8).max(100),
  ...profileFields,
});
const loginSchema = z.object({
  email: z.string().trim().toLowerCase(),
  password: z.string(),
});
const evalSchema = z.object({
  diet,
  allergens: profileFields.allergens,
  city,
  budget: budget.default(500),
});
// For updates, a field the caller did not send must stay untouched, so no defaults here.
const updateSchema = z
  .object({ ...profileFields, allergens: z.array(allergen), budget })
  .partial();

// Run a schema; on failure send a clear 400 and return null.
function parse(schema, body, res) {
  const result = schema.safeParse(body);
  if (!result.success) {
    res.status(400).json({
      error: 'Invalid input',
      details: result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`),
    });
    return null;
  }
  return result.data;
}

async function createUser({ email, password, name, diet, allergens, city, address, budget }) {
  const centre = CITY_CENTRES[city];
  const { rows } = await query(
    `INSERT INTO users (email, password_hash, name, diet, allergens, city, address, lat, lng, budget)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [
      email,
      await hashPassword(password),
      name ?? null,
      diet,
      allergens,
      city,
      address ?? `${city} city centre`,
      centre.lat,
      centre.lng,
      budget,
    ]
  );
  return publicUser(rows[0]);
}

// ---------- Routes ----------
app.get('/api/health', (req, res) => res.json({ ok: true }));
// The web app (or the plain placeholder page if the app has not been built yet).
app.get('/', (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(CLIENT_HTML ?? HOME_HTML));

app.post('/api/auth/signup', async (req, res) => {
  const data = parse(signupSchema, req.body, res);
  if (!data) return;
  try {
    const user = await createUser(data);
    res.status(201).json({ token: signToken(user.id), user });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Email already registered' });
    throw err;
  }
});

app.post('/api/auth/login', async (req, res) => {
  const data = parse(loginSchema, req.body, res);
  if (!data) return;
  const { rows } = await query('SELECT * FROM users WHERE email = $1', [data.email]);
  const row = rows[0];
  // Same message for "no such user" and "wrong password" so attackers learn nothing.
  if (!row || !(await checkPassword(data.password, row.password_hash))) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  res.json({ token: signToken(row.id), user: publicUser(row) });
});

app.get('/api/me', requireAuth, (req, res) => res.json(req.user));

app.patch('/api/me', requireAuth, async (req, res) => {
  const data = parse(updateSchema, req.body, res);
  if (!data) return;
  const merged = { ...req.user, ...data };
  const centre = CITY_CENTRES[merged.city];
  const { rows } = await query(
    `UPDATE users SET name=$1, diet=$2, allergens=$3, city=$4, address=$5, lat=$6, lng=$7, budget=$8
     WHERE id=$9 RETURNING *`,
    [merged.name, merged.diet, merged.allergens, merged.city,
     data.address ?? (data.city ? `${merged.city} city centre` : merged.address),
     centre.lat, centre.lng, merged.budget, req.user.id]
  );
  res.json(publicUser(rows[0]));
});

// ---------- MCP endpoint (for Claude Desktop, Cursor, MCP Inspector, Genie...) ----------
app.all('/mcp', handleMcp);

// ---------- Genie: the chat agent ----------
app.use('/api/genie', createGenieRouter());

// ---------- Restaurants ----------
app.get('/api/restaurants', requireAuth, async (req, res) => {
  const filters = parse(searchSchema, req.query, res);
  if (!filters) return;
  res.json(await searchRestaurants(req.user, filters));
});

app.get('/api/restaurants/:id/menu', requireAuth, async (req, res) => {
  const menu = await getMenu(req.user, req.params.id);
  if (!menu) return res.status(404).json({ error: 'Restaurant not found' });
  res.json(menu);
});

// ---------- Cart ----------
const addItemSchema = z.object({
  dish_id: z.string().trim().min(1),
  quantity: z.number().int().default(1),
});
const quantitySchema = z.object({ quantity: z.number().int() });

app.get('/api/cart', requireAuth, async (req, res) => res.json(await viewCart(req.user)));

app.post('/api/cart/items', requireAuth, async (req, res) => {
  const data = parse(addItemSchema, req.body, res);
  if (!data) return;
  res.status(201).json(await addToCart(req.user, data.dish_id, data.quantity));
});

app.patch('/api/cart/items/:dishId', requireAuth, async (req, res) => {
  const data = parse(quantitySchema, req.body, res);
  if (!data) return;
  res.json(await setCartItemQuantity(req.user, req.params.dishId, data.quantity));
});

app.delete('/api/cart', requireAuth, async (req, res) => res.json(await clearCart(req.user)));

// ---------- Orders ----------
const placeSchema = z.object({
  confirmation_id: z.string().trim().min(1),
  acknowledge_warnings: bool.optional(),
});

app.post('/api/orders/preview', requireAuth, async (req, res) => res.json(await previewOrder(req.user)));

app.post('/api/orders', requireAuth, async (req, res) => {
  const data = parse(placeSchema, req.body, res);
  if (!data) return;
  res.status(201).json(
    await placeOrder(req.user, data.confirmation_id, { acknowledge_warnings: data.acknowledge_warnings })
  );
});

app.get('/api/orders', requireAuth, async (req, res) => res.json(await listOrders(req.user)));
app.get('/api/orders/:id', requireAuth, async (req, res) => res.json(await trackOrder(req.user, req.params.id)));
app.post('/api/orders/:id/cancel', requireAuth, async (req, res) => res.json(await cancelOrder(req.user, req.params.id)));

// Used by the organisers' automated tests: create a fresh user with the given
// profile and return a token that also works as the MCP bearer token.
app.post('/api/eval/token', async (req, res) => {
  const data = parse(evalSchema, req.body, res);
  if (!data) return;
  const user = await createUser({
    ...data,
    email: `eval-${crypto.randomUUID()}@twiggy.test`,
    password: crypto.randomBytes(24).toString('hex'),
    name: 'Eval User',
  });
  res.json({ token: signToken(user.id) });
});

// Catch-all for unexpected errors: log details, send a safe message.
app.use((err, req, res, next) => {
  // Expected refusals (blocked dish, closed restaurant, bad confirmation...) are not bugs.
  if (err instanceof CommerceError) {
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

export default app;
