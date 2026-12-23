// Smoke test: talks to a running Twiggy server like a real MCP client would.
//   node scripts/smoke.mjs                       (tests http://localhost:3001)
//   BASE_URL=https://your-app.vercel.app node scripts/smoke.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE = (process.env.BASE_URL || 'http://localhost:3001').replace(/\/$/, '');
let failures = 0;
const check = (name, condition, detail = '') => {
  if (!condition) failures++;
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : '  ' + JSON.stringify(detail).slice(0, 300)}`);
};

// 1. Get a fresh test user and token, exactly like the organisers' tests do.
const res = await fetch(`${BASE}/api/eval/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
});
const { token } = await res.json();
check('POST /api/eval/token returns a token', typeof token === 'string' && token.length > 20, res.status);

// 2. Connect to /mcp with that token as the bearer token.
const client = new Client({ name: 'twiggy-smoke', version: '1.0.0' });
await client.connect(
  new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  })
);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { error: r.isError === true, data: r.structuredContent ?? JSON.parse(r.content[0].text) };
};

const required = ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'];
const names = (await client.listTools()).tools.map((t) => t.name);
check('all 8 required tools are listed', required.every((n) => names.includes(n)), names);

// 3. A normal ordering flow.
let r = await call('search_restaurants', { veg: true, max_price: 300, min_spice: 3, max_eta_minutes: 30 });
check('search_restaurants returns results', !r.error && r.data.results.length > 0, r.data);
r = await call('get_menu', { restaurant_id: 'R001' });
check('get_menu R001', !r.error && r.data.dishes.length > 0, r.data);
r = await call('add_to_cart', { dish_id: 'D0001', quantity: 1 });
check('add_to_cart D0001', !r.error && r.data.items.length === 1, r.data);
r = await call('add_to_cart', { dish_id: 'D0002' });
check('non-veg dish is refused for a vegetarian', r.error && r.data.code === 'DISH_BLOCKED', r.data);
r = await call('place_order', { confirmation_id: 'cnf_not_real' });
check('place_order refuses an unknown confirmation id', r.error && r.data.code === 'INVALID_CONFIRMATION', r.data);

const preview = await call('preview_order');
check('preview_order returns a confirmation id', !preview.error && preview.data.confirmation_id, preview.data);
const placed = await call('place_order', { confirmation_id: preview.data.confirmation_id });
check('place_order succeeds with that id', !placed.error && placed.data.status === 'PLACED', placed.data);
r = await call('place_order', { confirmation_id: preview.data.confirmation_id });
check('the same id cannot be used twice', r.error && r.data.code === 'CONFIRMATION_USED', r.data);
r = await call('track_order', { order_id: placed.data.order_id });
check('track_order shows the order', !r.error && r.data.order_id === placed.data.order_id, r.data);
r = await call('cancel_order', { order_id: placed.data.order_id });
check('cancel_order cancels it', !r.error && r.data.status === 'CANCELLED', r.data);

await client.close();
console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
