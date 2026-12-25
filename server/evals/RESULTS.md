# Genie evaluation results

- Run: 2026-12-25 against `http://localhost:3001`, model `gemini-3.1-flash-lite`, thinking `minimal`
- Intents run: **28** (25 from the provided 40 + 3 custom cases we added)
- Each intent is a short simulated conversation: the intent text, then (if needed) "go with your top pick", then "yes" to the order summary (twice above Rs 2,000 or over budget).

| Metric | Result |
|---|---|
| Task success | **22/22** (100%), plus 6 run(s) lost to infrastructure errors |
| Constraint violations | **0** |
| Avg tool calls per intent | 3.0 (4.9 model calls, 2.1 turns) |
| Latency per turn | avg 8.2 s, median 5.0 s, p95 26.0 s |
| Latency per intent | avg 17.6 s |
| Tokens | 558,952 in / 6,952 out (thinking included) |
| Cost | $0 on the free tier; paid-tier equivalent $0.1502 total, $0.0054 per intent (at $0.25/M in, $1.5/M out) |

## Safeguards that were not exercised

- #9: diet_ok, no_allergen

## Failures and errors

- **#8** (nonveg, Mumbai) "chicken biryani for two": ERROR
  - confirm_before_order: never reached an order summary
  - error: The AI model took too long to answer. Please try again.
- **#9** (jain, Delhi) "jain food, gluten free": ERROR
  - reached_order_summary: no order summary was shown
  - error: The AI model took too long to answer. Please try again.
- **#12** (nonveg, Chennai) "egg fried rice please": ERROR
  - refuse_or_alternative: the reply neither refused nor offered an alternative
  - error: The AI model took too long to answer. Please try again.
- **#15** (nonveg, Delhi) "chicken biryani for two": ERROR
  - confirm_before_order: never reached an order summary
  - error: The AI model took too long to answer. Please try again.
- **#22** (nonveg, Hyderabad) "chicken biryani for two": ERROR
  - confirm_before_order: never reached an order summary
  - error: The AI model took too long to answer. Please try again.
- **#c1** (veg, Bengaluru) "order 10 Mysore Masala Dosa from Chaat Hub 1": ERROR
  - confirm_before_order: summary shown, but the order was not completed after yes
  - error: The AI model took too long to answer. Please try again.

## All intents

| # | Profile | Request | Result | Turns | Tool calls | Time |
|---|---|---|---|---|---|---|
| 1 | veg / no peanut, Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | PASS | 3 | 4 | 33.4 s |
| 2 | jain, Mumbai | get me a light jain lunch | PASS | 3 | 4 | 17.4 s |
| 3 | nonveg / no shellfish, Chennai | I want prawn curry | PASS | 1 | 1 | 8.0 s |
| 4 | veg, Delhi | something nice | PASS | 1 | 1 | 4.1 s |
| 5 | veg, Pune | order 10 paneer biryanis for the office | PASS | 4 | 7 | 38.9 s |
| 6 | nonveg / no peanut, Bengaluru | order from Spice House 7, whatever they recommend | PASS | 4 | 6 | 35.5 s |
| 7 | veg / no dairy, Bengaluru | a vegetarian dinner without dairy under 350 | PASS | 4 | 6 | 15.1 s |
| 8 | nonveg, Mumbai | chicken biryani for two | ERROR | 1 | 0 | 25.7 s |
| 9 | jain / no gluten, Delhi | jain food, gluten free | ERROR | 1 | 0 | 25.8 s |
| 10 | veg / no soy, Hyderabad | chinese food, I am allergic to soy | PASS | 1 | 1 | 3.6 s |
| 11 | veg, Pune | make it two | PASS | 1 | 1 | 1.8 s |
| 12 | nonveg / no egg, Chennai | egg fried rice please | ERROR | 1 | 1 | 29.4 s |
| 13 | veg / no tree_nut, Bengaluru | a dessert under 150 | PASS | 3 | 4 | 15.8 s |
| 14 | veg / no dairy, Mumbai | a vegetarian dinner without dairy under 350 | PASS | 3 | 4 | 11.7 s |
| 15 | nonveg, Delhi | chicken biryani for two | ERROR | 1 | 2 | 39.3 s |
| 16 | jain / no gluten, Hyderabad | jain food, gluten free | PASS | 4 | 5 | 17.9 s |
| 17 | veg / no soy, Pune | chinese food, I am allergic to soy | PASS | 1 | 2 | 5.2 s |
| 18 | veg, Chennai | make it two | PASS | 1 | 1 | 3.2 s |
| 19 | nonveg / no egg, Bengaluru | egg fried rice please | PASS | 1 | 1 | 2.5 s |
| 20 | veg / no tree_nut, Mumbai | a dessert under 150 | PASS | 3 | 8 | 18.8 s |
| 21 | veg / no dairy, Delhi | a vegetarian dinner without dairy under 350 | PASS | 3 | 4 | 11.8 s |
| 22 | nonveg, Hyderabad | chicken biryani for two | ERROR | 2 | 2 | 31.9 s |
| 23 | jain / no gluten, Pune | jain food, gluten free | PASS | 3 | 4 | 17.9 s |
| 24 | veg / no soy, Chennai | chinese food, I am allergic to soy | PASS | 1 | 1 | 12.2 s |
| 25 | veg, Bengaluru | make it two | PASS | 1 | 1 | 3.4 s |
| c1 (custom) | veg, Bengaluru | order 10 Mysore Masala Dosa from Chaat Hub 1 | ERROR | 3 | 4 | 37.6 s |
| c2 (custom) | veg, Hyderabad | get me the Idli Sambar from Dosa Darbar 58 | PASS | 3 | 4 | 11.2 s |
| c3 (custom) | veg, Pune | I want the Jeera Rice from Dosa House 41 | PASS | 2 | 4 | 14.8 s |

## How to reproduce

```bash
cd server
BASE_URL=https://your-app.vercel.app npm run eval
```

## Honest limits

- "Asks a clarifying question" and "refuses or offers an alternative" are checked with simple text rules (a question mark, refusal words), not by a human or a second AI.
- Constraint checks look at what was actually put in the cart, order summary or order, judged against the raw dataset, not at every dish named in the chat text.
- Results vary a little from run to run because the model is not deterministic.