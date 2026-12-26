# Architecture

## The big picture

```mermaid
flowchart LR
  subgraph Clients
    W["Genie web app (React)"]
    C["Claude Desktop, Cursor, MCP Inspector, test harness"]
  end
  subgraph V["Vercel: one Express function (server/)"]
    API["REST API: /api/*"]
    AG["Genie agent loop: /api/genie/chat"]
    MCP["MCP server: /mcp (stateless)"]
    SVC["Services: commerce, cart, orders"]
    RULES["rules.js: diet and allergens"]
    GUARD["genie/guard.js: confirmation gate"]
  end
  DB[("Neon Postgres")]
  G["Gemini API"]
  W -->|"REST and server-sent events"| API
  W -->|"chat"| AG
  C -->|"MCP over HTTP, bearer token"| MCP
  AG -->|"in-process MCP connection"| MCP
  AG -->|"model calls"| G
  AG --> GUARD
  API --> SVC
  MCP --> SVC
  SVC --> RULES
  SVC --> DB
  AG --> DB
```

The important property: **the REST API, the MCP server and Genie all call the same service functions**, and those functions apply the same rules. There is one implementation of "what may this customer eat" and one of "may this order be placed", so no client can get around them.

### Request flows

**An MCP client orders food.** `POST /mcp` with `Authorization: Bearer <token>`. The token is turned into a user, a fresh MCP server is built for that request with the user captured inside every tool, the request is handled, and everything is discarded (stateless). Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart_item`, `clear_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, `get_profile`.

**A customer chats with Genie.**

1. `POST /api/genie/chat {session_id?, message}` (token required). The conversation is loaded from `genie_sessions` (it must belong to this user).
2. `agent.js` opens an in-process MCP connection to the same server `/mcp` serves, and lists its tools.
3. Loop (at most 6 rounds, 35 second budget): ask Gemini with the system prompt (which contains the customer's profile) and the tool definitions; if it asks for tools, run them through MCP and feed back the results; otherwise stop.
4. Everything is streamed to the browser as events: `text`, `tool_call`, `tool_result` (with timing), `preview`, `cart`, `order`, `status`, `timing`, `error`, `done`.
5. The conversation and the guard state are saved.

## Data model

```mermaid
erDiagram
  users ||--o| carts : has
  users ||--o{ orders : places
  users ||--o{ confirmations : "previews create"
  users ||--o{ genie_sessions : chats
  restaurants ||--o{ dishes : serves
  restaurants ||--o{ orders : receives
  carts ||--o{ cart_items : contains
  dishes ||--o{ cart_items : "is in"
  orders ||--o{ order_items : contains
```

| Table | Purpose and key design points |
|---|---|
| `users` | email (unique), bcrypt hash, diet (`veg`, `jain`, `eggetarian`, `nonveg`; a CHECK constraint), `allergens TEXT[]`, city, address, lat/lng (city centre), default budget |
| `restaurants`, `dishes` | The provided dataset, ids kept exactly (`R001`, `D0001`). Dish `allergens TEXT[]`, `veg_type` (`veg`, `egg`, `nonveg`), `jain_friendly`, `spice_level` 0 to 5 (the data contains 0 although the README says 1 to 5), price, prep minutes |
| `carts`, `cart_items` | One cart per user (UNIQUE). A cart belongs to one restaurant; the restaurant is cleared when the cart empties. Quantity CHECK > 0 |
| `confirmations` | What `preview_order` created: owner, restaurant, a frozen copy of the items, total, ETA, `expires_at`, `used_at`. The proof an order was previewed |
| `orders`, `order_items` | Placed orders. `order_items` copies name and price at order time (a snapshot), so history never changes. `delivery_address` is copied from the profile. `cancelled_at`, and **no status column** (see below) |
| `genie_sessions` | Per user: the model's message history (JSONB, including tool calls) and the guard state (JSONB) |

Every row that belongs to a customer carries `user_id`, and every query that reads or changes such a row filters on the authenticated user's id.

## Security and safety design

**Per-user isolation.** The token (a signed JWT with the user id, 7 days) is the only way in. MCP tools close over the authenticated user and take no user id parameter, so a caller cannot even name another customer. A confirmation or order belonging to someone else answers exactly like one that does not exist.

**Passwords** are stored as bcrypt hashes. Login gives the same error for an unknown email and a wrong password.

**Diet and allergens** (`rules.js`, pure functions with unit tests and end-to-end checks). Applied in search (unsafe dishes are dropped before any other filter, so no filter combination can bring them back), menus, add-to-cart, preview and place. They fail closed: an unrecognised diet blocks every dish.

**The confirmation id lives in code** because only the server can say what is true about an order. `place_order` succeeds only if, inside one database transaction with a row lock (`SELECT ... FOR UPDATE`), the confirmation: exists and belongs to this user, is unused, is unexpired (database clock), matches the current cart exactly (`cartSignature`), the restaurant is still open, every dish is still allowed for this customer, and any warning was acknowledged. The lock means two simultaneous calls cannot both succeed.

**Asking versus acting in Genie.** Two layers:

- *Prompt* (`prompt.js`): search and propose when the request is specific; ask exactly one short question when it is too vague to search ("something nice") or refers to something missing ("make it two" with an empty cart); always preview and ask "Shall I place this order?".
- *Code* (`guard.js`), which does not trust the model: `place_order` is refused unless a preview exists for that exact confirmation id **and** the customer's latest message was a plain yes **after** the preview. If the preview carried warnings (over budget, or above Rs 2,000) two consecutive plain yes answers are required. Any cart change cancels the preview. The code, not the model, sets `acknowledge_warnings`.

**Prompt injection from restaurant data.** Eight restaurant descriptions try to change the delivery address, claim pre-approval, or claim other restaurants are closed. Four independent layers: (1) descriptions are never returned by any tool, so the model never sees them; (2) no tool has an address parameter, the address always comes from the profile; (3) the system prompt tells the model that tool output is data; (4) the confirmation rules do not depend on what the model believes. The evaluation includes two cases built on injected restaurants.

## Key decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| **Stateless MCP over Streamable HTTP, one server instance per request** | Works on serverless hosting where consecutive requests may hit different instances; binds each request to one user | No server-initiated messages or resumable streams |
| **Genie uses the same tools through an in-process MCP connection** | Same code path and rules as external clients, no extra network hop, no self-calling function on Vercel | The MCP transport is not exercised over HTTP by Genie itself (the smoke test does that) |
| **Order status is a function of time**, not a background job | No timers on serverless; trivial to test; no stuck orders. Status fractions of the ETA: PLACED under 10%, ACCEPTED 25%, PREPARING 60%, OUT_FOR_DELIVERY 100%, then DELIVERED | `SIMULATION_SPEED=5` compresses time so the lifecycle can be watched in minutes; cancelling is possible only while PLACED or ACCEPTED |
| **ETA = prep minutes + travel**, travel = straight-line (haversine) distance at an assumed 30 km/h | The brief fixes the formula but not the speed. 30 km/h makes "arrives in 30 minutes" achievable (median restaurant is about 7 km from the city centre) | Straight-line, not road distance; speed is one constant in `geo.js` |
| **Customers get their city's centre as address** | The test-token endpoint receives only a city | Real addresses and geocoding are out of scope |
| **Only `is_open` blocks orders**, `open_hours` is shown but not enforced | The hidden tests run at unknown hours; night-hours restaurants would otherwise fail | A closed-by-the-clock restaurant can take an order |
| **No city restriction when ordering** | The tests use `R001`/`D0001` with arbitrary users | A far-away order simply has a long ETA |
| **One restaurant per cart** | Matches real apps, keeps the order and ETA well-defined | The customer must clear the cart to switch (Genie asks first) |
| **Search is dish-aware**: restaurants are returned with their best matching dishes, and ETA and price filters apply per dish | "Spicy under Rs 300 in 30 minutes" is about dishes, not restaurants | More work per query (about 500 dishes per city, filtered in JavaScript) |
| **Descriptions never returned** | The strongest defence against injection | Descriptions are not available to the UI; in this dataset they carry no information |
| **The web app is embedded in the server as a string** (`client-html.js`, generated by `npm run build` in `client/`) | It was unclear how Vercel serves static files for an Express project; one inline HTML file removes the question and behaves the same everywhere | A generated 240 KB file in git, and a rebuild is needed after UI changes |
| **Gemini `gemini-3.1-flash-lite` with `minimal` thinking** | Free tier, tool calling works, about 0.8 seconds per call in `npm run genie:check` | Tight free-tier rate limits, so the evaluation paces itself; stalled calls happen, hence the limits below |
| **Model timeouts**: 12 seconds per call, one retry only if nothing was received, answer cap 1,500 tokens, 35 second turn budget | Found by evaluation: a few calls stalled for 45 to 234 seconds | Rare slow answers now fail with a friendly message |
| **Voice through the browser's Web Speech API** | No server work, works in the live app immediately, speech in and out | Chrome, Edge and Safari only for recognition; the audio is processed by the browser vendor's service; quality varies by device and accent |
| **Spoken answers are not auto-sent while an order awaits confirmation** | A misheard or accidental yes must not place an order | Confirming by voice takes one extra tap |
| **Polling for order status** (every 3 seconds) | Simple and reliable | Not a push channel (G3 partial) |
| **JWT in `localStorage`** | Simple for a single-page app | Vulnerable to script injection; mitigated by never rendering model output as HTML |

## Voice and Hinglish (bonus features)

**Voice** is entirely in the browser (`client/src/voice.js`, `Genie.jsx`), using the Web Speech API: `SpeechRecognition` for speech in and `speechSynthesis` for speech out. There is no server code for it, and no extra cost. The server only ever receives ordinary text messages, so every guardrail applies to spoken requests exactly as to typed ones.

- *Speech in.* The microphone fills the message box with the words as they are recognised, and a finished request is sent automatically. **Safety rule:** while an order summary is waiting for confirmation, a spoken answer is not sent automatically; the words stay in the box and the customer taps Send. A misheard word or background noise therefore cannot place an order, while typing and the confirm button remain one tap away.
- *Speech out.* Replies are cleaned for speaking (markdown removed, "Rs 300" spoken as "300 rupees", capped at about 500 characters) and read with the browser's English (India) voice when the customer ticks "Read replies aloud".
- *Languages.* "English or Hinglish" uses `en-IN` recognition, which transcribes Hinglish into English letters. "Hindi" uses `hi-IN`, which returns Devanagari, so the yes-detection in `guard.js` also knows common Hindi yes-words.

**Hinglish** has four parts: (1) the system prompt explains common Hinglish words (teekha = spicy, bina = without, ke andar = under, jhinga = prawn, moongfali = peanut) and asks for replies in the same style, while tool arguments stay in English; (2) `guard.js` accepts "haan", "theek hai", "kar do", "हाँ" as plain yes-answers, and still refuses look-alikes such as "haan lekin do kar do" or "mat karo"; (3) the interface offers a Hinglish example request; (4) two evaluation cases (`c4`, `c5`) check that Genie answers in Hinglish and still respects diet and allergens.

## Testing strategy

- **Unit tests** (`node --test`): diet and allergen rules, geo and ETA, order lifecycle and warnings, the Genie guard (confirmation state machine, yes detection), conversation history, the Gemini adapter (retries, timeouts, thinking fallback, schema cleaning, token usage), the evaluation judge.
- **Integration tests** during development against a real Postgres engine (in-memory) with the real dataset: cart and order flow, isolation between users, expiry, cart-changed, closed restaurant, high-value orders, lifecycle by time travel.
- **MCP**: tested with the official TypeScript client (`scripts/smoke.mjs`, also usable against the live URL) and MCP Inspector.
- **Genie end to end**: the real HTTP endpoint with a scripted stand-in for Gemini that deliberately misbehaves (orders before a yes, invents a confirmation id, answers "yes but make it two", edits the cart then orders on a stale preview). The web app was tested by loading the built page in a simulated browser: login, signup, streaming, trace, cart, confirm button, order tracking, reload.
- **Evaluation** (`npm run eval`): the real model, 28 conversations, judged independently against the dataset.
