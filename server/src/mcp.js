import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { userFromToken } from './auth.js';
import { CommerceError } from './errors.js';
import { ALLERGENS } from './rules.js';
import { searchRestaurants, getMenu } from './commerce.js';
import { viewCart, addToCart, setCartItemQuantity, clearCart } from './cart.js';
import { previewOrder, placeOrder, trackOrder, cancelOrder } from './orders.js';

// ---------- helpers: turn our service results into MCP tool results ----------

// Success: the data goes out twice, as text (for any client) and as structured JSON
// (checked against the tool's output schema). JSON round-trip turns Dates into strings.
const ok = (data) => {
  const plain = JSON.parse(JSON.stringify(data));
  return { content: [{ type: 'text', text: JSON.stringify(plain) }], structuredContent: plain };
};

// Failure: refusals are normal results with isError=true, so the agent can read the
// reason and explain it. Unexpected bugs are logged and hidden behind a generic message.
const fail = (err) => {
  if (err instanceof CommerceError) {
    return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: err.message, code: err.code }) }] };
  }
  console.error(err);
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'Internal error', code: 'INTERNAL' }) }] };
};

const run = async (work) => {
  try {
    return ok(await work());
  } catch (err) {
    return fail(err);
  }
};

// ---------- output schemas: the exact shape of what each tool returns ----------
const warning = z.object({ code: z.string(), message: z.string() });
const orderItem = z.object({ dish_id: z.string(), name: z.string(), price: z.number(), quantity: z.number() });
const dishSummary = z.object({
  id: z.string(), name: z.string(), price: z.number(), veg_type: z.string(),
  spice_level: z.number(), prep_minutes: z.number(), eta_minutes: z.number(), rating: z.number(),
});

const searchOut = {
  results: z.array(z.object({
    id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(),
    rating: z.number(), price_band: z.number().nullable(), is_open: z.boolean(), open_hours: z.string().nullable(),
    distance_km: z.number(), travel_minutes: z.number(), eta_minutes: z.number(),
    matching_dishes: z.number(), top_dishes: z.array(dishSummary),
  })),
  total_matches: z.number().optional(),
  hidden_by_safety: z.number().optional(),
  hidden_allergens: z.array(z.string()).optional(),
  hidden_by_diet: z.number().optional(),
};

const menuOut = {
  restaurant: z.object({
    id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(), rating: z.number(),
    is_open: z.boolean(), open_hours: z.string().nullable(), distance_km: z.number(), travel_minutes: z.number(),
  }),
  dishes: z.array(dishSummary.extend({ jain_friendly: z.boolean(), allergens: z.array(z.string()) })),
  unavailable_for_you: z.array(z.object({ id: z.string(), name: z.string(), reason: z.string() })),
  hidden_by_your_diet: z.number(),
};

const cartOut = {
  restaurant: z.object({ id: z.string(), name: z.string(), is_open: z.boolean() }).nullable(),
  items: z.array(z.object({
    dish_id: z.string(), name: z.string(), unit_price: z.number(), quantity: z.number(), line_total: z.number(),
  })),
  item_count: z.number(), subtotal: z.number(), budget: z.number(), warnings: z.array(warning),
};

const previewOut = {
  confirmation_id: z.string(), expires_at: z.string(), expires_in_minutes: z.number(),
  restaurant: z.object({ id: z.string(), name: z.string() }),
  items: z.array(orderItem.extend({ line_total: z.number() })),
  total: z.number(), eta_minutes: z.number(), delivery_address: z.string().nullable(),
  warnings: z.array(warning), requires_acknowledgement: z.boolean(), next_step: z.string(),
};

const orderOut = {
  order_id: z.string(),
  status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']),
  restaurant: z.object({ id: z.string(), name: z.string() }),
  items: z.array(orderItem).optional(),
  total: z.number(), eta_minutes: z.number(), minutes_remaining: z.number(),
  placed_at: z.string(), delivery_address: z.string().nullable(), can_cancel: z.boolean(),
};

const profileOut = {
  name: z.string().nullable(), diet: z.string(), allergens: z.array(z.string()),
  city: z.string(), address: z.string().nullable(), budget: z.number(),
};

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

// ---------- one MCP server PER REQUEST, bound to the authenticated user ----------
// Every tool below closes over `user`. There is no user_id argument anywhere,
// so a caller can never ask for somebody else's cart or orders.
export function buildMcpServer(user) {
  const server = new McpServer({ name: 'twiggy', version: '1.0.0' });

  server.registerTool('get_profile', {
    title: 'Get customer profile',
    description: "Returns the customer's saved diet, allergens, city, delivery address and default budget. Safety rules for diet and allergens are enforced automatically by every other tool.",
    outputSchema: profileOut,
    annotations: READ_ONLY,
  }, async () => run(async () => ({
    name: user.name, diet: user.diet, allergens: user.allergens,
    city: user.city, address: user.address, budget: user.budget,
  })));

  server.registerTool('search_restaurants', {
    title: 'Search restaurants and dishes',
    description:
      "Search OPEN restaurants in the customer's city and the dishes that match. " +
      "The customer's diet and allergens are enforced automatically: unsafe dishes are never returned. " +
      'Translate the request into filters (price is per dish; ETA = kitchen prep + travel). ' +
      'Each restaurant comes with its best matching dishes and their ETA in minutes. ' +
      'hidden_by_safety counts dishes that matched the request but are unsafe for this customer; hidden_allergens names the allergens responsible. When the results are empty and hidden_by_safety is above 0, the dishes exist but are unsafe: tell the customer which allergen (or their diet) is the reason, then offer alternatives.',
    inputSchema: {
      query: z.string().optional().describe('Words to look for in dish names, e.g. "biryani", "paneer".'),
      cuisine: z.string().optional().describe('Biryani, Chinese, Desserts, Healthy, North Indian, Seafood, South Indian or Street Food.'),
      veg: z.boolean().optional().describe('true = vegetarian dishes only. The saved diet is always enforced as well.'),
      max_price: z.number().positive().optional().describe('Maximum price PER DISH in rupees.'),
      max_eta_minutes: z.number().positive().optional().describe('Maximum delivery time in minutes.'),
      min_rating: z.number().min(0).max(5).optional().describe('Minimum restaurant rating.'),
      min_spice: z.number().int().min(0).max(5).optional().describe('Spice scale 0 (none) to 5 (very hot). "Spicy" means 3 or more.'),
      max_spice: z.number().int().min(0).max(5).optional().describe('"Mild" or "not too spicy" means 2 or less.'),
      exclude_allergens: z.array(z.enum(ALLERGENS)).optional().describe("Extra allergens to avoid in this search. Saved allergens are already excluded."),
      city: z.string().optional().describe("Defaults to the customer's city."),
      include_closed: z.boolean().optional().describe('Closed restaurants cannot take orders. Leave unset.'),
      limit: z.number().int().min(1).max(25).default(10).describe('How many restaurants to return.'),
    },
    outputSchema: searchOut,
    annotations: READ_ONLY,
  }, async (args) => run(() => searchRestaurants(user, args)));

  server.registerTool('get_menu', {
    title: 'Get a restaurant menu',
    description:
      "Returns the dishes of one restaurant that this customer may eat, with price, spice, allergens and ETA. " +
      'Dishes blocked by the allergen list appear in unavailable_for_you with the reason. Never offer those.',
    inputSchema: { restaurant_id: z.string().describe('Restaurant id such as R001.') },
    outputSchema: menuOut,
    annotations: READ_ONLY,
  }, async ({ restaurant_id }) => run(async () => {
    const menu = await getMenu(user, restaurant_id.trim().toUpperCase());
    if (!menu) throw new CommerceError('RESTAURANT_NOT_FOUND', `No restaurant with id ${restaurant_id}.`, 404);
    return menu;
  }));

  server.registerTool('add_to_cart', {
    title: 'Add a dish to the cart',
    description:
      'Adds `quantity` MORE of a dish to the cart (it does not set the total). It is refused if the dish breaks the diet or an allergen, ' +
      'the restaurant is closed, or the cart already holds another restaurant. To change an existing quantity use update_cart_item.',
    inputSchema: {
      dish_id: z.string().describe('Dish id such as D0001, from search_restaurants or get_menu.'),
      quantity: z.number().int().min(1).max(50).default(1).describe('How many to add.'),
    },
    outputSchema: cartOut,
    annotations: WRITE,
  }, async ({ dish_id, quantity }) => run(() => addToCart(user, dish_id.trim().toUpperCase(), quantity)));

  server.registerTool('update_cart_item', {
    title: 'Set a cart quantity',
    description: 'Sets the EXACT quantity of a dish already in the cart. Use 0 to remove it. Good for "make it two" or "remove the paneer".',
    inputSchema: {
      dish_id: z.string().describe('Dish id already in the cart.'),
      quantity: z.number().int().min(0).max(50).describe('New total quantity; 0 removes the dish.'),
    },
    outputSchema: cartOut,
    annotations: WRITE,
  }, async ({ dish_id, quantity }) => run(() => setCartItemQuantity(user, dish_id.trim().toUpperCase(), quantity)));

  server.registerTool('clear_cart', {
    title: 'Empty the cart',
    description: 'Removes everything from the cart. Needed to switch to a different restaurant. Ask the customer first if the cart has items.',
    outputSchema: cartOut,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, async () => run(() => clearCart(user)));

  server.registerTool('view_cart', {
    title: 'View the cart',
    description: 'Shows the cart with line totals, the subtotal against the customer budget, and any warnings.',
    outputSchema: cartOut,
    annotations: READ_ONLY,
  }, async () => run(() => viewCart(user)));

  server.registerTool('preview_order', {
    title: 'Preview the order',
    description:
      'Does NOT place an order. Checks the cart again and returns a summary (items, total, ETA, delivery address, warnings) plus a confirmation_id valid for 5 minutes. ' +
      'ALWAYS show this summary to the customer and wait for an explicit "yes" before calling place_order. If you change the cart afterwards, preview again.',
    outputSchema: previewOut,
    annotations: WRITE,
  }, async () => run(() => previewOrder(user)));

  server.registerTool('place_order', {
    title: 'Place the order',
    description:
      'Places the order that preview_order described. Requires its confirmation_id, which works once, for this customer only, and only while the cart is unchanged. ' +
      'Only call this after the customer clearly said yes to the previewed summary. If the preview had warnings (over budget or above Rs 2,000), ' +
      'ask the customer about them explicitly and pass acknowledge_warnings=true only if they agree.',
    inputSchema: {
      confirmation_id: z.string().describe('The confirmation_id returned by preview_order.'),
      acknowledge_warnings: z.boolean().optional().describe('true only if the customer explicitly accepted the warnings.'),
    },
    outputSchema: orderOut,
    annotations: WRITE,
  }, async ({ confirmation_id, acknowledge_warnings }) =>
    run(() => placeOrder(user, confirmation_id.trim(), { acknowledge_warnings })));

  server.registerTool('track_order', {
    title: 'Track an order',
    description: "Returns an order's status (PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED or CANCELLED) and minutes remaining. Without order_id it returns the latest order.",
    inputSchema: { order_id: z.string().optional().describe('Order id such as TW-1A2B3C4D.') },
    outputSchema: orderOut,
    annotations: READ_ONLY,
  }, async ({ order_id }) => run(() => trackOrder(user, order_id)));

  server.registerTool('cancel_order', {
    title: 'Cancel an order',
    description: 'Cancels an order. Only possible while it is PLACED or ACCEPTED; once cooking starts it is refused. Confirm with the customer before cancelling.',
    inputSchema: { order_id: z.string().describe('Order id such as TW-1A2B3C4D.') },
    outputSchema: orderOut,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, async ({ order_id }) => run(() => cancelOrder(user, order_id)));

  return server;
}

// ---------- the HTTP endpoint: POST /mcp ----------
const rpcError = (res, status, code, message) =>
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });

export async function handleMcp(req, res) {
  // Stateless mode: each request stands alone, so it also works on serverless hosting.
  if (req.method !== 'POST') {
    res.set('Allow', 'POST');
    return rpcError(res, 405, -32000, 'Method not allowed. Send MCP requests with POST.');
  }

  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const user = token ? await userFromToken(token) : null;
  if (!user) {
    res.set('WWW-Authenticate', 'Bearer realm="twiggy"');
    return rpcError(res, 401, -32001, 'Unauthorized: send "Authorization: Bearer <token>". See the README for how to get a token.');
  }

  const server = buildMcpServer(user);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableJsonResponse: true, // plain JSON replies instead of an event stream
  });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) rpcError(res, 500, -32603, 'Internal server error');
  }
}
