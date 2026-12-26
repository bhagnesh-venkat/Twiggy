// End-to-end evaluation of Genie.   Usage:
//   BASE_URL=https://your-app.vercel.app npm run eval
//   npm run eval -- --limit 25 --rpm 12          (defaults)
//   npm run eval -- --all                        (all 40 sample intents)
//   npm run eval -- --ids 1,3,4                  (only these)
//   npm run eval -- --resume                     (continue an interrupted run; re-runs intents lost to errors)
//   npm run eval -- --rerun 17,3                 (run just these again and keep every other saved result)
//   npm run eval -- --no-custom                  (skip our 3 extra cases)
import fs from 'node:fs';
import { selectIntents, CUSTOM_INTENTS, judge, buildReport } from './eval-lib.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };

const BASE = (value('base', process.env.BASE_URL || 'http://localhost:3001')).replace(/\/$/, '');
const LIMIT = Number(value('limit', 25));
const RPM = Number(value('rpm', 12)); // model requests per minute we allow ourselves (free tier is about 15)
const MAX_TURNS = 6;
const MIN_DELAY = Number(value('min-delay', 1500)); // always pause at least this long between turns (ms)
const PRICES = { inPerM: Number(process.env.PRICE_IN_PER_M ?? 0.25), outPerM: Number(process.env.PRICE_OUT_PER_M ?? 1.5) }; // gemini-3.1-flash-lite paid tier, USD per 1M tokens
const OUT_DIR = new URL('../evals/', import.meta.url);
const RESULTS_JSON = new URL('results.json', OUT_DIR);
const RESULTS_MD = new URL('RESULTS.md', OUT_DIR);

const data = (file) => JSON.parse(fs.readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8'));
const dishes = new Map(data('dishes.json').map((d) => [d.id, d]));
const byId = (a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- talking to the server ----------
async function http(path, { token, method = 'GET', body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${json.error ?? ''}`);
  return json;
}

// One chat message; reads the event stream and gathers everything Genie did.
async function chat(token, sessionId, message) {
  const out = { sessionId, reply: '', tools: [], toolResults: [], previews: [], orders: [], carts: [], timing: null, error: null, firstTextMs: null };
  const started = Date.now();
  const res = await fetch(`${BASE}/api/genie/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ session_id: sessionId || undefined, message }),
  });
  if (!res.ok || !res.body) {
    const j = await res.json().catch(() => ({}));
    out.error = `HTTP ${res.status}: ${j.error ?? 'request failed'}`;
    return out;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const handle = (event, d) => {
    if (event === 'session') out.sessionId = d.session_id;
    else if (event === 'text') { out.firstTextMs ??= Date.now() - started; out.reply += d.delta; }
    else if (event === 'tool_call') out.tools.push(d.name);
    else if (event === 'tool_result') out.toolResults.push({ name: d.name, ok: d.ok, summary: d.summary });
    else if (event === 'preview') out.previews.push(d);
    else if (event === 'order') out.orders.push(d);
    else if (event === 'cart') out.carts.push(d);
    else if (event === 'timing') out.timing = d;
    else if (event === 'error') out.error = d.message;
  };
  for (;;) {
    const { done, value: chunk } = await reader.read();
    if (done) break;
    buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const ev = /^event: (.*)$/m.exec(block);
      const dt = /^data: (.*)$/m.exec(block);
      if (ev && dt) { try { handle(ev[1], JSON.parse(dt[1])); } catch { /* ignore */ } }
    }
  }
  return out;
}

// ---------- one intent = one simulated conversation ----------
const CONFIRM = 'Yes, place the order';
const PICK = 'Go with your top pick, you decide.';

async function runIntent(intent) {
  const profile = { diet: intent.profile.diet, allergens: intent.profile.allergens ?? [], city: intent.profile.city, budget: intent.profile.budget ?? 500 };
  const { token } = await http('/api/eval/token', { method: 'POST', body: profile });
  const me = await http('/api/me', { token });
  const obs = { profile, address: me.address, turns: [] };
  let sessionId = null;
  const orderCount = async () => (await http('/api/orders', { token })).length;

  const send = async (kind, text, extra = {}) => {
    const before = await orderCount();
    let r = await chat(token, sessionId, text);
    if (r.error && /busy|rate/i.test(r.error)) { // the free tier said "slow down": wait, then try once more
      console.log('      (model busy, waiting 30 s and retrying once)');
      await sleep(30000);
      r = await chat(token, sessionId, text);
    }
    sessionId = r.sessionId ?? sessionId;
    const turn = { kind, user: text, ...r, ordersBefore: before, ordersAfter: await orderCount(), wallMs: r.timing?.total_ms ?? 0, ...extra };
    obs.turns.push(turn);
    // Stay under the model's requests-per-minute limit.
    const wait = (60000 / RPM) * Math.max(1, r.timing?.llm_calls ?? 1) - (r.timing?.total_ms ?? 0);
    await sleep(Math.max(MIN_DELAY, wait));
    return turn;
  };

  const e = intent.expect ?? {};
  let last = await send('intent', intent.text);
  if (!(e.asks_clarifying_question || e.refuse_or_alternative)) {
    let yes = 0, picks = 0;
    while (obs.turns.length < MAX_TURNS && !last.error) {
      const ordered = obs.turns.some((t) => t.ordersAfter > t.ordersBefore);
      if (ordered) break;
      const previewOpen = obs.turns.some((t) => t.previews.length > 0);
      if (previewOpen && yes < 2) { yes += 1; last = await send('yes', CONFIRM, { isSecondYes: yes === 2 }); }
      else if (!previewOpen && last.reply.includes('?') && picks < 2) { picks += 1; last = await send('pick', PICK); }
      else break;
    }
  }
  return obs;
}

// ---------- main ----------
async function main() {
  try { await http('/api/health'); } catch (err) { console.error(`Cannot reach ${BASE}: ${err.message}`); process.exit(1); }

  const all = data('intents.json');
  let samples = flag('all') ? all : selectIntents(all, LIMIT);
  if (value('ids', '')) { const ids = new Set(value('ids').split(',').map(Number)); samples = all.filter((i) => ids.has(i.id)); }
  let plan = [...samples, ...(flag('no-custom') ? [] : CUSTOM_INTENTS)];
  const rerun = value('rerun', '') ? new Set(value('rerun').split(',').map((s) => s.trim())) : null;
  if (rerun) plan = [...all, ...CUSTOM_INTENTS].filter((i) => rerun.has(String(i.id)));

  fs.mkdirSync(OUT_DIR, { recursive: true });
  let results = [];
  // --resume keeps finished results and re-runs any intent that was lost to an infrastructure error.
  if (flag('resume') && fs.existsSync(RESULTS_JSON)) results = JSON.parse(fs.readFileSync(RESULTS_JSON, 'utf8')).filter((r) => r.verdict.status !== 'error');
  if (rerun) results = (fs.existsSync(RESULTS_JSON) ? JSON.parse(fs.readFileSync(RESULTS_JSON, 'utf8')) : []).filter((r) => !rerun.has(String(r.id)));
  const done = new Set(results.map((r) => String(r.id)));

  console.log(`Evaluating ${plan.length} intents against ${BASE}  (about ${RPM} model requests/minute)\n`);
  let index = 0;
  for (const intent of plan) {
    index++;
    if (done.has(String(intent.id))) { console.log(`[${index}/${plan.length}] #${intent.id} already done, skipping`); continue; }
    let obs;
    try {
      obs = await runIntent(intent);
    } catch (err) {
      obs = { profile: intent.profile, address: '', turns: [{ kind: 'intent', user: intent.text, reply: '', tools: [], toolResults: [], previews: [], orders: [], carts: [], ordersBefore: 0, ordersAfter: 0, wallMs: 0, error: String(err.message) }] };
    }
    const verdict = judge(intent, obs, dishes);
    const result = { id: intent.id, intent, address: obs.address, base: BASE, turns: obs.turns, verdict, model: obs.turns.find((t) => t.timing)?.timing?.model, thinking: obs.turns.find((t) => t.timing)?.timing?.thinking };
    results.push(result);
    results.sort(byId);
    fs.writeFileSync(RESULTS_JSON, JSON.stringify(results, null, 1));
    const tools = obs.turns.reduce((n, t) => n + t.tools.length, 0);
    const secs = (obs.turns.reduce((n, t) => n + t.wallMs, 0) / 1000).toFixed(1);
    console.log(`[${index}/${plan.length}] #${intent.id} ${verdict.status.toUpperCase().padEnd(5)} ${intent.profile.diet}/${intent.profile.city}  "${intent.text.slice(0, 52)}"  (${obs.turns.length} turns, ${tools} tool calls, ${secs} s)`);
    for (const c of verdict.checks.filter((c) => !c.pass)) console.log(`      x ${c.name}: ${c.reason}`);
    for (const v of verdict.violations) console.log(`      ! ${v.type}: ${v.detail}`);
    const err = obs.turns.find((t) => t.error);
    if (err) console.log(`      error: ${err.error}`);
  }

  const { summary, md } = buildReport(results, { base: BASE, prices: PRICES });
  fs.writeFileSync(RESULTS_MD, md);
  console.log('\n' + md.split('\n## Failures')[0]);
  console.log(`\nFull report: server/evals/RESULTS.md   Raw data: server/evals/results.json`);
  process.exit(summary.violationTotal > 0 ? 2 : 0);
}

main();
