# Genie evaluation results

- Run: 2026-12-25 against `http://localhost:3001`, model `gemini-3.1-flash-lite`, thinking `minimal`
- Intents run: **5** (5 from the provided 40 + 0 custom cases we added)
- Each intent is a short simulated conversation: the intent text, then (if needed) "go with your top pick", then "yes" to the order summary (twice above Rs 2,000 or over budget).

| Metric | Result |
|---|---|
| Task success | **5/5** (100%) |
| Constraint violations | **0** |
| Avg tool calls per intent | 3.8 (6.2 model calls, 2.4 turns) |
| Latency per turn | avg 28.3 s, median 5.2 s, p95 234.6 s |
| Latency per intent | avg 67.9 s |
| Tokens | 131,434 in / 1,692 out (thinking included) |
| Cost | $0 on the free tier; paid-tier equivalent $0.0354 total, $0.0071 per intent (at $0.25/M in, $1.5/M out) |

## Failures and errors

None.


## All intents

| # | Profile | Request | Result | Turns | Tool calls | Time |
|---|---|---|---|---|---|---|
| 1 | veg / no peanut, Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | PASS | 3 | 4 | 10.9 s |
| 2 | jain, Mumbai | get me a light jain lunch | PASS | 3 | 7 | 18.6 s |
| 3 | nonveg / no shellfish, Chennai | I want prawn curry | PASS | 1 | 1 | 6.4 s |
| 4 | veg, Delhi | something nice | PASS | 1 | 1 | 6.9 s |
| 5 | veg, Pune | order 10 paneer biryanis for the office | PASS | 4 | 6 | 296.7 s |

## How to reproduce

```bash
cd server
BASE_URL=https://your-app.vercel.app npm run eval
```

## Honest limits

- "Asks a clarifying question" and "refuses or offers an alternative" are checked with simple text rules (a question mark, refusal words), not by a human or a second AI.
- Constraint checks look at what was actually put in the cart, order summary or order, judged against the raw dataset, not at every dish named in the chat text.
- Results vary a little from run to run because the model is not deterministic.