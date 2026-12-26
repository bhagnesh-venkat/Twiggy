import crypto from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { query } from '../db.js';
import { buildMcpServer } from '../mcp.js';
import { CommerceError } from '../errors.js';
import { LlmBusyError, toGeminiTools } from './llm.js';
import { buildSystemPrompt } from './prompt.js';
import { trimHistory } from './history.js';
import * as guard from './guard.js';

const MAX_STEPS = 6; // tool-calling rounds per customer message
// After this long we stop starting new model calls (Vercel also limits how long a request may run).
const turnBudgetMs = () => Number(process.env.GENIE_TURN_BUDGET_MS) || 35000;
const SAVED_USER_TURNS = 30;

// ---------- sessions (the conversation is kept on the server, per user) ----------
export async function loadSession(user, sessionId) {
  const started = Date.now();
  const session = await loadSessionRow(user, sessionId);
  session.loadMs = Date.now() - started;
  return session;
}

async function loadSessionRow(user, sessionId) {
  if (sessionId) {
    const { rows } = await query('SELECT * FROM genie_sessions WHERE id = $1 AND user_id = $2', [sessionId, user.id]);
    if (!rows[0]) throw new CommerceError('SESSION_NOT_FOUND', 'Conversation not found.', 404);
    return { id: rows[0].id, contents: rows[0].contents, state: rows[0].state?.preview !== undefined ? rows[0].state : guard.emptyState() };
  }
  const id = `gs_${crypto.randomBytes(8).toString('hex')}`;
  await query('INSERT INTO genie_sessions (id, user_id) VALUES ($1, $2)', [id, user.id]);
  return { id, contents: [], state: guard.emptyState() };
}

async function saveSession(session) {
  await query(
    'UPDATE genie_sessions SET contents = $2::jsonb, state = $3::jsonb, updated_at = now() WHERE id = $1',
    [session.id, JSON.stringify(trimHistory(session.contents, SAVED_USER_TURNS)), JSON.stringify(session.state)]
  );
}

// ---------- the tools, reached through a real (in-process) MCP connection ----------
async function openToolbox(user) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = buildMcpServer(user); // the very same server that /mcp serves
  await server.connect(serverSide);
  const client = new Client({ name: 'genie', version: '1.0.0' });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  return { client, tools, close: async () => { await client.close(); await server.close(); } };
}

const parseResult = (res) => {
  if (res.structuredContent) return res.structuredContent;
  try { return JSON.parse(res.content?.[0]?.text ?? '{}'); } catch { return { error: 'Unreadable tool result', code: 'BAD_RESULT' }; }
};

function summarize(name, ok, d) {
  if (!ok) return `${d.code ?? 'ERROR'}: ${d.error}`;
  switch (name) {
    case 'search_restaurants': return `${d.total_matches ?? d.results.length} restaurant(s)` + (d.hidden_by_safety ? `, ${d.hidden_by_safety} hidden for safety${d.hidden_allergens ? ` (${d.hidden_allergens.join(', ')})` : ''}` : '');
    case 'get_menu': return `${d.dishes.length} dishes at ${d.restaurant.name}`;
    case 'add_to_cart': case 'update_cart_item': case 'clear_cart': case 'view_cart':
      return `cart: ${d.item_count} item(s), Rs ${d.subtotal}`;
    case 'preview_order': return `preview: Rs ${d.total}, ETA ${d.eta_minutes} min` + (d.warnings.length ? `, ${d.warnings.length} warning(s)` : '');
    case 'place_order': return `order ${d.order_id} ${d.status}`;
    case 'track_order': case 'cancel_order': return `order ${d.order_id}: ${d.status}`;
    case 'get_profile': return `${d.diet}, budget Rs ${d.budget}`;
    default: return 'ok';
  }
}

// Keep what we stream to the browser small.
const clip = (data) => { const s = JSON.stringify(data); return s.length > 4000 ? { truncated: true } : data; };

async function executeTool(ctx, call) {
  const { client, state } = ctx;
  let args = call.args ?? {};

  if (call.name === 'place_order') {
    // THE gate. The model may want to order; only this code decides whether it may.
    const decision = guard.checkPlaceOrder(state, args);
    if (!decision.allowed) return { ok: false, data: { error: decision.message, code: decision.code } };
    args = { confirmation_id: args.confirmation_id, acknowledge_warnings: decision.acknowledge_warnings };
  }

  let res;
  try {
    res = await client.callTool({ name: call.name, arguments: args });
  } catch (err) {
    return { ok: false, data: { error: String(err.message).slice(0, 300), code: 'INVALID_TOOL_CALL' } };
  }
  const data = parseResult(res);
  const ok = !res.isError;

  if (ok) {
    if (['add_to_cart', 'update_cart_item', 'clear_cart', 'place_order'].includes(call.name)) guard.onCartChanged(state);
    if (call.name === 'preview_order') guard.onPreviewCreated(state, data);
  }
  return { ok, data };
}

// ---------- one customer message -> one streamed answer ----------
export async function runTurn({ user, session, text, llm, emit }) {
  const turnStart = Date.now();
  const timing = { llm_ms: 0, tool_ms: 0, llm_calls: 0, tool_calls: 0, prompt_tokens: 0, output_tokens: 0, thoughts_tokens: 0 };
  const { contents, state } = session;
  emit('session', { session_id: session.id });

  guard.onCustomerMessage(state, text);
  contents.push({ role: 'user', parts: [{ text }] });
  let committed = contents.length; // everything before this index is a complete, valid exchange

  const toolbox = await openToolbox(user);
  const say = (message) => {
    emit('text', { delta: message });
    contents.push({ role: 'model', parts: [{ text: message }] });
  };

  try {
    const tools = toGeminiTools(toolbox.tools);
    const system = buildSystemPrompt(user);
    let finished = false;

    for (let step = 0; step < MAX_STEPS && !finished; step++) {
      if (Date.now() - turnStart > turnBudgetMs()) {
        say('That is taking longer than it should, so I stopped. Your cart is safe. Tell me how you would like to continue.');
        finished = true;
        break;
      }
      const llmStart = Date.now();
      const result = await llm.generate({
        system,
        contents: trimHistory(contents),
        tools,
        onText: (delta) => emit('text', { delta }),
        onStatus: (message) => emit('status', { message }),
      });
      timing.llm_ms += Date.now() - llmStart;
      timing.llm_calls += 1;
      timing.prompt_tokens += result.usage?.promptTokens ?? 0;
      timing.output_tokens += result.usage?.outputTokens ?? 0;
      timing.thoughts_tokens += result.usage?.thoughtsTokens ?? 0;

      if (result.parts.length === 0) {
        say("Sorry, I could not come up with an answer. Could you rephrase that?");
        finished = true;
        break;
      }
      contents.push({ role: 'model', parts: result.parts });
      if (result.functionCalls.length === 0) { finished = true; break; }

      const responseParts = [];
      for (const call of result.functionCalls) {
        emit('tool_call', { name: call.name, args: call.args });
        const toolStart = Date.now();
        const { ok, data } = await executeTool({ client: toolbox.client, state }, call);
        const ms = Date.now() - toolStart;
        timing.tool_ms += ms;
        timing.tool_calls += 1;
        const summary = summarize(call.name, ok, data);
        emit('tool_result', { name: call.name, ok, summary, ms, data: clip(data) });
        if (ok && call.name === 'preview_order') emit('preview', data);
        if (ok && call.name === 'place_order') emit('order', data);
        if (ok && ['add_to_cart', 'update_cart_item', 'clear_cart'].includes(call.name)) emit('cart', data);
        responseParts.push({
          functionResponse: {
            ...(call.id ? { id: call.id } : {}),
            name: call.name,
            response: ok ? { result: data, summary } : { error: data.error, code: data.code, summary },
          },
        });
      }
      contents.push({ role: 'user', parts: responseParts });
      committed = contents.length;
    }

    if (!finished) say('That took more steps than I can handle in one go. Tell me what to do next and I will continue.');
    emit('cart', parseResult(await toolbox.client.callTool({ name: 'view_cart', arguments: {} })));
  } catch (err) {
    contents.length = committed; // drop any half-finished model/tool messages
    const friendly = err instanceof LlmBusyError ? err.message : 'Something went wrong on my side. Your cart is unchanged by this failure; please try again.';
    if (!(err instanceof LlmBusyError)) console.error(err);
    emit('error', { message: friendly });
    contents.push({ role: 'model', parts: [{ text: `(I could not finish that request: ${friendly})` }] });
  } finally {
    await toolbox.close().catch(() => {});
    const saveStart = Date.now();
    await saveSession(session);
    // Where did the time go? Shown under each reply and written to the server log.
    const report = { ...timing, db_ms: (session.loadMs ?? 0) + (Date.now() - saveStart), total_ms: Date.now() - turnStart + (session.loadMs ?? 0), model: llm.model, thinking: llm.thinking };
    console.log('[genie] turn', JSON.stringify(report));
    emit('timing', report);
  }
}
