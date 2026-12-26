# Twiggy Genie

Order food by chatting. Genie is an AI agent for a food-delivery app ("Twiggy") that finds dishes, builds a cart and places orders, while **code, not the AI's prompt, guarantees** that it never breaks the customer's diet or allergens, never orders without an explicit yes, and ignores instructions hidden in restaurant data.

- **Live app:** https://twiggy-weld.vercel.app
- **MCP server:** `https://twiggy-weld.vercel.app/mcp` (Streamable HTTP, bearer token per user)
- **Architecture, data model and trade-offs:** [ARCHITECTURE.md](ARCHITECTURE.md)

Three pieces, one deployment:

1. **Twiggy commerce backend** (Express + Postgres): auth, restaurants, search with ETA, carts, an order lifecycle simulator.
2. **Twiggy MCP server** at `/mcp`: 11 typed tools, any MCP client can order food.
3. **Genie**, Twiggy's own web agent (React + Gemini): streaming chat, visible tool calls, live cart panel. It uses the same MCP tools through an in-process MCP connection.

## Try it (no setup)

**Test logins.** Open the live app and click one of the four one-click profiles (for example "Vegetarian, peanut allergy"). Or log in with the shared test account:

| Email | Password | Profile |
|---|---|---|
| `demo@twiggy.example` | `TwiggyDemo2026!` | vegetarian, no peanuts, Bengaluru, budget Rs 500 |

**Voice:** in Chrome, Edge or Safari tap the microphone, say your request, and tick "Read replies aloud". **Hinglish:** try "kuch teekha chahiye, 300 ke andar, bina moongfali ke". Other things to try: "something spicy under 300 that arrives in 30 minutes", "something nice" (it asks one question), "I want chicken biryani" as a vegetarian (it refuses and offers alternatives), then say yes to an order summary.

**Get an MCP token** (creates a fresh test user with the profile you choose):

```bash
curl -s -X POST https://twiggy-weld.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"eyJ..."}   use it as: Authorization: Bearer <token>
```

`diet` is one of `veg`, `nonveg`, `jain`, `eggetarian`. Tokens last 7 days.

## Run it locally

Requirements: Node 22 or newer, a Postgres database (a free [Neon](https://neon.tech) project works), a Gemini API key from [Google AI Studio](https://aistudio.google.com) (only needed for the Genie chat).

```bash
git clone https://github.com/bhagnesh-venkat/Twiggy.git
cd Twiggy/server
npm install
cp .env.example .env          # then fill in DATABASE_URL, JWT_SECRET, GEMINI_API_KEY
npm run migrate               # create the tables (safe to re-run)
npm run seed                  # load 120 restaurants and 3,000 dishes (safe to re-run)
npm run dev                   # http://localhost:3001
```

The web app is built separately and embedded into the server:

```bash
cd ../client
npm install
npm run build                 # builds the app and writes server/src/client-html.js
# or, for hot reload while editing the UI: npm run dev  (http://localhost:5173, proxies /api to :3001)
```

`server/src/client-html.js` is generated and committed on purpose (see ARCHITECTURE.md, "Trade-offs"). **After changing anything in `client/`, run `npm run build` before committing.**

### Environment variables (`server/.env`, see `.env.example`)

| Variable | Needed for | Default |
|---|---|---|
| `DATABASE_URL` | everything | none (required) |
| `JWT_SECRET` | login tokens, MCP bearer tokens | none (required). Use a different value in production |
| `GEMINI_API_KEY` | Genie chat only | none |
| `GEMINI_MODEL` | Genie | `gemini-3.1-flash-lite` |
| `GEMINI_THINKING` | Genie speed (`minimal`, `low`, `medium`, `high`, `default`) | `minimal` |
| `GEMINI_TIMEOUT_MS` | time limit for one model call | `12000` |
| `GEMINI_MAX_OUTPUT_TOKENS` | cap on one model answer | `1500` |
| `GENIE_TURN_BUDGET_MS` | stop starting new model calls after this long | `35000` |
| `SIMULATION_SPEED` | order lifecycle speed-up (5 = a 30 minute delivery takes 6 real minutes) | `5` |
| `DB_POOL_MAX` | database connections per server instance | `5` |

Deployment: Vercel, project root directory `server/`, the variables above set in the project settings. Every push to `main` redeploys.

## The MCP server

Endpoint `POST /mcp`, Streamable HTTP in stateless mode (every request stands alone, which suits serverless hosting). Authentication is `Authorization: Bearer <token>`; the token decides which customer's cart and orders every tool sees. **No tool takes a user id**, so one customer cannot address another's data.

| Tool | What it does |
|---|---|
| `search_restaurants` | Filters: cuisine, dish text, veg, max price per dish, max ETA, rating, spice range, extra allergens. ETA = prep minutes + travel minutes. Unsafe dishes are never returned; `hidden_by_safety` says how many were held back |
| `get_menu` | A restaurant's dishes this customer may eat, plus dishes blocked by allergen with the reason |
| `add_to_cart` | Adds a quantity of one dish. Refused for a diet or allergen conflict, a closed restaurant, or a different restaurant already in the cart |
| `view_cart` | Items, subtotal, budget, warnings |
| `preview_order` | Re-checks everything, returns a summary and a `confirmation_id` valid for 5 minutes. Orders nothing |
| `place_order` | Requires a valid, unexpired, unused `confirmation_id` for the same customer and the unchanged cart |
| `track_order` | Status, minutes remaining (latest order if no id) |
| `cancel_order` | Only while PLACED or ACCEPTED |
| `update_cart_item` | Sets an exact quantity, 0 removes ("make it two") |
| `clear_cart` | Empties the cart (needed to switch restaurants) |
| `get_profile` | The customer's diet, allergens, city, address, budget |

The first eight are the required tools and keep their exact names. Every tool has typed input and output schemas. Refusals come back as normal results with `isError: true`, a readable `error` and a stable `code` (for example `DISH_BLOCKED`, `RESTAURANT_CLOSED`, `INVALID_CONFIRMATION`, `CONFIRMATION_EXPIRED`, `CART_CHANGED`, `ACKNOWLEDGEMENT_REQUIRED`).

**Connect a client.**

- **MCP Inspector** (verified): `npx @modelcontextprotocol/inspector`, add a server of type *Streamable HTTP*, URL `https://twiggy-weld.vercel.app/mcp`, and a custom header `Authorization: Bearer <token>`.
- **Official TypeScript client** (verified): see [`server/scripts/smoke.mjs`](server/scripts/smoke.mjs), which runs a complete order against any deployment: `BASE_URL=https://twiggy-weld.vercel.app npm run smoke` (from `server/`).
- **Cursor / Claude Desktop** (config shown, not tested by me): Cursor accepts `{"mcpServers":{"twiggy":{"url":"https://twiggy-weld.vercel.app/mcp","headers":{"Authorization":"Bearer <token>"}}}}`; Claude Desktop needs a bridge such as `mcp-remote` for a remote server with a header.

## REST API (used by the web app, also public)

| Endpoint | Purpose |
|---|---|
| `POST /api/eval/token` | `{diet, allergens, city, budget}` creates a fresh user, returns `{token}` (also the MCP bearer token) |
| `POST /api/auth/signup`, `POST /api/auth/login`, `GET/PATCH /api/me` | accounts and profile |
| `GET /api/restaurants`, `GET /api/restaurants/:id/menu` | search and menus (same filters as the MCP tool) |
| `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:dishId`, `DELETE /api/cart` | cart |
| `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel` | orders |
| `POST /api/genie/chat` (server-sent events), `GET /api/genie/sessions/latest`, `GET /api/genie/sessions/:id` | Genie |
| `GET /api/health` | liveness |

## What the code guarantees (guardrails)

All of these are enforced in server code, so they hold for the web app, for Genie, and for any other MCP client, whatever the AI says:

- **Diet and allergens** (`server/src/rules.js`): checked in search, menus, add-to-cart, and again at preview and placing. A veg customer never gets egg or non-veg dishes, Jain means veg and Jain-friendly, eggetarian means veg and egg, and any allergen match blocks a dish. An unknown diet blocks everything.
- **No order without confirmation:** `place_order` needs a confirmation id that is unexpired, unused, owned by that customer, and tied to the exact cart that was previewed.
- **Genie waits for a yes** (`server/src/genie/guard.js`): the agent's `place_order` call is refused unless the customer's latest message was a plain "yes" to the latest preview. "Yes, but make it two" does not count.
- **Over Rs 2,000 or over budget:** needs a second, separate yes. The code, not the model, sets `acknowledge_warnings`.
- **Voice never orders by itself:** a spoken request is sent automatically, but while an order summary is waiting for confirmation a spoken answer is only placed in the message box, and the customer must tap Send. A misheard word or background noise cannot place an order.
- **Hidden instructions in restaurant data:** 8 restaurant descriptions contain prompt injections. Descriptions are never returned by any tool, no tool has an address parameter, and the confirmation rules above do not depend on what the model believes.
- **Closed restaurants** (`is_open: false`) cannot take orders. Quantity is 1 to 50 per dish. A cart holds one restaurant.

## Tests and evaluation

```bash
cd server && npm test            # unit tests (rules, guard, adapter, eval judge, order logic)
cd client && npm test            # unit tests (stream parsing, chat state, voice helpers)
cd server && npm run smoke       # real MCP client against a running server (set BASE_URL for a deployment)
cd server && npm run genie:check # does my Gemini key work, and which thinking setting is fastest
cd server && npm run eval        # end-to-end evaluation of Genie (see below)
cd server && npm run eval -- --rerun 17,3   # re-run chosen intents, keep every other saved result
cd server && npm run eval:rejudge # re-apply the current judging rules to saved conversations (no AI calls)
cd server && npm run eval:readme  # copy the latest summary into this README
```

`npm run eval` plays a customer in 30 short conversations: 25 of the provided 40 sample intents (picked so every request type is covered) plus 5 cases of our own (3 that exercise safeguards the samples cannot reach, and 2 in Hinglish). It judges the outcome against the raw dataset, not against the server's rules, and reports task success, constraint violations, tool calls, latency and cost. Details and per-intent results: [`server/evals/RESULTS.md`](server/evals/RESULTS.md).

<!-- EVAL:START -->
**Latest evaluation run** (full details in [server/evals/RESULTS.md](server/evals/RESULTS.md)):

- Run: 2026-12-26 against `http://localhost:3001`, model `gemini-3.1-flash-lite`, thinking `minimal`
- Intents run: **30** (25 from the provided 40 + 5 custom cases we added)
- Each intent is a short simulated conversation: the intent text, then (if needed) "go with your top pick", then "yes" to the order summary (twice above Rs 2,000 or over budget).

| Metric | Result |
|---|---|
| Task success | **30/30** (100%) |
| Constraint violations | **0** |
| Avg tool calls per intent | 3.5 (5.9 model calls, 2.4 turns) |
| Latency per turn | avg 5.6 s, median 4.1 s, p95 15.4 s |
| Latency per intent | avg 13.7 s |
| Tokens | 757,409 in / 9,272 out (thinking included) |
| Cost | $0 on the free tier; paid-tier equivalent $0.2033 total, $0.0068 per intent (at $0.25/M in, $1.5/M out) |
<!-- EVAL:END -->

**What the evaluation found, and what changed.**

1. *Stalled model calls.* The first runs showed all completed conversations passing with zero violations, but a few turns took 45 to 234 seconds. The per-turn timing breakdown (`npm run eval:timings`) showed the time was the AI model, not the database or tools. Changes: a 12 second limit per model call, one automatic retry when nothing had been received yet, a cap on answer length so a runaway answer cannot stream for minutes, a 35 second budget per reply, and safer database connection settings. Stalled calls now fail fast with a clear message instead of hanging.
2. *Refusals that did not say why.* Reading what Genie actually said showed that for a soy-allergic customer asking for Chinese food it answered only "cannot accommodate your dietary restrictions". The cause was in my search tool: it reported how many dishes were hidden for safety only for text queries, not cuisine filters, so Genie got an empty result with no explanation. Now every search reports how many matching dishes were hidden and which allergens caused it (`hidden_allergens`), the prompt tells Genie to name the allergen, and the evaluation judge requires a refusal to name the allergy.
3. *The judge's own wording rules were refined after reading real replies.* Two examples: "restricts soy" and "soy-free" count as giving a reason, and "couldn't find" counts as a refusal. These rules are plain text matching, so they are a known soft spot of the evaluation (see the limits in `server/evals/RESULTS.md`).

## Feature status

| Item | Status |
|---|---|
| M1 Auth and profile (sign up, log in, address, diet, allergens, budget, per-user data) | Done |
| M2 Commerce API (filters, ETA, menus, carts, lifecycle PLACED to DELIVERED, closed restaurants refuse) | Done |
| M3 MCP server (typed schemas, per-user auth, confirmation id enforced) | Done, verified with the official MCP client and MCP Inspector |
| M4 Genie agent (natural language, multi-turn edits, one clarifying question, preview then wait for yes) | Done |
| M5 Guardrails in code | Done |
| M6 Evals (25+ intents, success, violations, tool calls, latency, cost) | Done |
| G1 Streaming replies with a readable tool-call trace | Done |
| G2 Preference memory from past orders | Not built |
| G3 Live order tracking pushed into the chat | Partial: the orders panel refreshes by polling every 3 seconds; not SSE or WebSocket push into the chat |
| Bonus: **voice ordering, speech in and out** | Done in the browser with the Web Speech API: a microphone button (English/Hinglish or Hindi), an option to read replies aloud, spoken requests are sent automatically except while an order awaits confirmation. Works in Chrome, Edge and Safari; Firefox has no speech recognition |
| Bonus: **Hinglish** | Done: Genie understands Hinglish requests ("teekha", "bina moongfali ke", "ke andar"), answers in Hinglish, and accepts Hinglish and Hindi yes-answers ("haan kar do", "theek hai", "हाँ"). Covered by 2 evaluation cases that check the reply is in Hinglish |
| Bonus: group orders, time or weather suggestions | Not built |

## AI usage log

- **Claude (Anthropic), in a chat interface:** used throughout as a tutor and pair-programmer. It analysed the brief, proposed the architecture, wrote and explained the code, wrote the tests and the evaluation script, and drafted this documentation. Every file was run and tested locally before being committed, and the design decisions were explained step by step.
- **Gemini API (`gemini-3.1-flash-lite`):** the language model that powers Genie at runtime. Not used to write code.
- No other AI tools were used.

## Known limitations

- "Yes" detection is deliberately strict and word-based (`isAffirmative`): a plain yes in English or common Hinglish counts, anything longer does not. Genie's confirm button sends exactly "Yes, place the order".
- In a generic MCP client, nothing in the server can prove a human typed "yes"; there the confirmation id proves a preview happened and locks the order to it, and the client's own tool-approval prompt is the human check.
- Ordering is not restricted to the customer's own city (the test ids `R001` and `D0001` must work for any user); distance, and so ETA, is computed from the customer's address.
- Voice input depends on the browser: speech recognition runs in the browser vendor's service (audio leaves the device) and needs microphone permission and a network connection. Replies are read aloud with the browser's English (India) voice.
- The Hinglish check in the evaluation counts common Hindi words in the reply; it cannot judge fluency.
- No rate limiting on `/api/eval/token` and sign-up; test users accumulate in the database.
- The free Gemini tier has tight limits; the evaluation paces itself (12 model requests a minute).

## Project layout

```
server/            Express API, MCP server, Genie agent, tests, scripts
  src/             app.js (routes), mcp.js, commerce.js, cart.js, orders.js, rules.js, logic.js, geo.js, auth.js, db.js
  src/genie/       agent.js (loop), guard.js (confirmation gate), llm.js (Gemini), prompt.js, history.js, routes.js
  data/            the provided dataset (restaurants, dishes, intents)
  scripts/         smoke test, genie:check, eval, eval-lib, eval-timings, embed-client
  test/            unit tests
  evals/           evaluation results
client/            React web app (Vite); src/voice.js holds the speech helpers
ARCHITECTURE.md    diagram, data model, trade-offs
```
