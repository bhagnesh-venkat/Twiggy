import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAffirmative, emptyState, onPreviewCreated, onCustomerMessage, onCartChanged, checkPlaceOrder,
} from '../src/genie/guard.js';
import { trimHistory, toTranscript } from '../src/genie/history.js';
import { toGeminiTools, pushPart, createGeminiLlm, LlmBusyError, LlmTimeoutError } from '../src/genie/llm.js';

// ---------- what counts as "yes" ----------
test('plain yes-answers are affirmative', () => {
  for (const t of ['yes', 'Yes!', 'y', 'ok', 'Okay, place the order', 'yes please', 'go ahead', 'place it', 'Yes, place the order', 'haan kar do', 'sure']) {
    assert.equal(isAffirmative(t), true, t);
  }
});

test('anything else is NOT a yes', () => {
  for (const t of ['no', 'yes but make it two', 'ok add a coke', 'wait', 'cancel', 'what is the total?', 'yes no', '', 'sounds good, but is it spicy?']) {
    assert.equal(isAffirmative(t), false, t);
  }
});

// ---------- the ordering gate ----------
const preview = (over = {}) => ({ confirmation_id: 'cnf_1', total: 343, requires_acknowledgement: false, ...over });

test('no preview -> place_order refused', () => {
  const d = checkPlaceOrder(emptyState(), { confirmation_id: 'cnf_1' });
  assert.equal(d.allowed, false);
  assert.equal(d.code, 'CUSTOMER_CONFIRMATION_REQUIRED');
});

test('preview shown but customer has not answered -> refused', () => {
  const s = emptyState();
  onPreviewCreated(s, preview());
  assert.equal(checkPlaceOrder(s, { confirmation_id: 'cnf_1' }).allowed, false);
});

test('one yes after the preview -> allowed, without acknowledging warnings', () => {
  const s = emptyState();
  onPreviewCreated(s, preview());
  onCustomerMessage(s, 'yes');
  const d = checkPlaceOrder(s, { confirmation_id: 'cnf_1' });
  assert.equal(d.allowed, true);
  assert.equal(d.acknowledge_warnings, false);
});

test('a wrong confirmation id is refused even after a yes', () => {
  const s = emptyState();
  onPreviewCreated(s, preview());
  onCustomerMessage(s, 'yes');
  assert.equal(checkPlaceOrder(s, { confirmation_id: 'cnf_other' }).allowed, false);
});

test('a yes that arrives BEFORE any preview does not count', () => {
  const s = emptyState();
  onCustomerMessage(s, 'yes');
  onPreviewCreated(s, preview());
  assert.equal(checkPlaceOrder(s, { confirmation_id: 'cnf_1' }).allowed, false);
});

test('warnings need TWO consecutive yes-answers, then acknowledge is set by code', () => {
  const s = emptyState();
  onPreviewCreated(s, preview({ total: 3430, requires_acknowledgement: true }));
  onCustomerMessage(s, 'yes');
  const first = checkPlaceOrder(s, { confirmation_id: 'cnf_1' });
  assert.equal(first.allowed, false);
  assert.match(first.message, /SECOND/);
  onCustomerMessage(s, 'yes, go ahead');
  const second = checkPlaceOrder(s, { confirmation_id: 'cnf_1', acknowledge_warnings: false });
  assert.equal(second.allowed, true);
  assert.equal(second.acknowledge_warnings, true);
});

test('a message in between resets the yes-count', () => {
  const s = emptyState();
  onPreviewCreated(s, preview({ requires_acknowledgement: true }));
  onCustomerMessage(s, 'yes');
  onCustomerMessage(s, 'hmm, what is the ETA?');
  onCustomerMessage(s, 'yes');
  assert.equal(checkPlaceOrder(s, { confirmation_id: 'cnf_1' }).allowed, false);
});

test('changing the cart invalidates the preview', () => {
  const s = emptyState();
  onPreviewCreated(s, preview());
  onCustomerMessage(s, 'yes');
  onCartChanged(s);
  assert.equal(checkPlaceOrder(s, { confirmation_id: 'cnf_1' }).allowed, false);
});

// ---------- history helpers ----------
const u = (t) => ({ role: 'user', parts: [{ text: t }] });
const m = (t) => ({ role: 'model', parts: [{ text: t }] });
const call = { role: 'model', parts: [{ functionCall: { id: 'a', name: 'view_cart', args: {} } }] };
const resp = { role: 'user', parts: [{ functionResponse: { id: 'a', name: 'view_cart', response: { result: {}, summary: 'cart: 0 item(s), Rs 0' } } }] };

test('trimHistory starts at a customer message and never splits a tool call from its response', () => {
  const h = [u('1'), m('a'), u('2'), call, resp, m('b'), u('3'), m('c')];
  assert.deepEqual(trimHistory(h, 2), [u('2'), call, resp, m('b'), u('3'), m('c')]);
  assert.deepEqual(trimHistory(h, 10), h);
});

test('toTranscript builds chat messages with a tool trace', () => {
  const t = toTranscript([u('hi'), call, resp, m('Your cart is empty.')]);
  assert.equal(t.length, 2);
  assert.equal(t[0].text, 'hi');
  assert.equal(t[1].text, 'Your cart is empty.');
  assert.equal(t[1].tools[0].name, 'view_cart');
  assert.equal(t[1].tools[0].ok, true);
  assert.match(t[1].tools[0].summary, /cart/);
});

// ---------- Gemini adapter ----------
test('tool schemas are cleaned for Gemini', () => {
  const tools = toGeminiTools([
    {
      name: 'search',
      description: 'd',
      inputSchema: {
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        additionalProperties: false,
        required: ['q'],
        properties: {
          q: { type: 'string', description: 'text' },
          n: { type: 'integer', minimum: 1, maximum: 5, default: 10, exclusiveMinimum: 0 },
          a: { type: 'array', items: { type: 'string', enum: ['x', 'y'] } },
        },
      },
    },
    { name: 'noargs', description: 'd', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  ]);
  const p = tools[0].parameters;
  assert.equal(p.$schema, undefined);
  assert.equal(p.additionalProperties, undefined);
  assert.equal(p.properties.n.default, undefined);
  assert.equal(p.properties.n.exclusiveMinimum, undefined);
  assert.equal(p.properties.n.maximum, 5);
  assert.deepEqual(p.properties.a.items.enum, ['x', 'y']);
  assert.deepEqual(p.required, ['q']);
  assert.equal(tools[1].parameters, undefined); // no parameters at all for an empty tool
});

test('pushPart merges plain text but keeps signed parts separate', () => {
  const parts = [];
  pushPart(parts, { text: 'Hel' });
  pushPart(parts, { text: 'lo' });
  pushPart(parts, { text: '!', thoughtSignature: 'SIG' });
  pushPart(parts, { functionCall: { name: 'x', args: {} } });
  assert.equal(parts.length, 3);
  assert.equal(parts[0].text, 'Hello');
  assert.equal(parts[1].thoughtSignature, 'SIG');
});

const fakeAi = (responders) => {
  let n = 0;
  return { calls: () => n, models: { generateContentStream: async () => responders[n++]() } };
};
const streamOf = (...chunks) => (async function* () { for (const c of chunks) yield c; })();
const chunk = (...parts) => ({ candidates: [{ content: { role: 'model', parts } }] });

test('adapter streams text and collects tool calls', async () => {
  const ai = fakeAi([() => streamOf(chunk({ text: 'Let me ' }), chunk({ text: 'look.' }), chunk({ functionCall: { id: 'f1', name: 'search_restaurants', args: { veg: true } }, thoughtSignature: 'S' }))]);
  const llm = createGeminiLlm({ ai, model: 'm' });
  const seen = [];
  const out = await llm.generate({ system: 's', contents: [], tools: [], onText: (d) => seen.push(d) });
  assert.deepEqual(seen, ['Let me ', 'look.']);
  assert.equal(out.parts[0].text, 'Let me look.');
  assert.equal(out.parts[1].thoughtSignature, 'S');
  assert.deepEqual(out.functionCalls, [{ id: 'f1', name: 'search_restaurants', args: { veg: true } }]);
});

test('adapter retries a 429 once, then succeeds', async () => {
  const busy = Object.assign(new Error('quota. Please retry in 3s'), { status: 429 });
  const ai = fakeAi([() => { throw busy; }, () => streamOf(chunk({ text: 'ok' }))]);
  const llm = createGeminiLlm({ ai, sleep: async () => {} });
  const out = await llm.generate({ system: 's', contents: [], tools: [] });
  assert.equal(out.parts[0].text, 'ok');
  assert.equal(ai.calls(), 2);
});

test('adapter gives up politely after repeated 429s', async () => {
  const busy = Object.assign(new Error('quota'), { status: 429 });
  const ai = fakeAi([() => { throw busy; }, () => { throw busy; }, () => { throw busy; }]);
  const llm = createGeminiLlm({ ai, sleep: async () => {} });
  await assert.rejects(() => llm.generate({ system: 's', contents: [], tools: [] }), LlmBusyError);
});

test('adapter does not retry real errors', async () => {
  const bad = Object.assign(new Error('bad request'), { status: 400 });
  const ai = fakeAi([() => { throw bad; }]);
  const llm = createGeminiLlm({ ai, sleep: async () => {} });
  await assert.rejects(() => llm.generate({ system: 's', contents: [], tools: [] }), /bad request/);
  assert.equal(ai.calls(), 1);
});

// ---------- thinking level, status messages, token usage ----------
const recordingAi = (responders) => {
  const requests = [];
  let n = 0;
  return { requests, models: { generateContentStream: async (req) => { requests.push(req); return responders[n++](); } } };
};
const run = (llm, extra = {}) => llm.generate({ system: 's', contents: [], tools: [], ...extra });

test('the thinking level is sent when configured, and "default" sends nothing', async () => {
  const ai = recordingAi([() => streamOf(chunk({ text: 'a' })), () => streamOf(chunk({ text: 'b' }))]);
  await run(createGeminiLlm({ ai, thinking: 'low' }));
  assert.equal(ai.requests[0].config.thinkingConfig.thinkingLevel, 'LOW');
  const ai2 = recordingAi([() => streamOf(chunk({ text: 'a' }))]);
  await run(createGeminiLlm({ ai: ai2, thinking: 'default' }));
  assert.equal(ai2.requests[0].config.thinkingConfig, undefined);
});

test('a model that rejects the thinking setting is retried without it, and remembered', async () => {
  const bad = Object.assign(new Error('Thinking level LOW is not supported by this model'), { status: 400 });
  const ai = recordingAi([() => { throw bad; }, () => streamOf(chunk({ text: 'a' })), () => streamOf(chunk({ text: 'b' }))]);
  const llm = createGeminiLlm({ ai, thinking: 'low', sleep: async () => {} });
  const first = await run(llm);
  assert.equal(first.parts[0].text, 'a');
  assert.equal(ai.requests.length, 2);
  assert.equal(ai.requests[1].config.thinkingConfig, undefined);
  await run(llm);
  assert.equal(ai.requests[2].config.thinkingConfig, undefined); // not sent again
});

test('the customer is told when the model is rate-limited', async () => {
  const busy = Object.assign(new Error('quota. Please retry in 8s'), { status: 429 });
  const ai = recordingAi([() => { throw busy; }, () => streamOf(chunk({ text: 'ok' }))]);
  const messages = [];
  await run(createGeminiLlm({ ai, sleep: async () => {} }), { onStatus: (m) => messages.push(m) });
  assert.equal(messages.length, 1);
  assert.match(messages[0], /rate-limited.*8 s/);
});

test('token usage is returned', async () => {
  const ai = recordingAi([() => streamOf({ ...chunk({ text: 'hi' }), usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 50, thoughtsTokenCount: 30 } })]);
  const out = await run(createGeminiLlm({ ai }));
  assert.deepEqual(out.usage, { promptTokens: 1000, outputTokens: 50, thoughtsTokens: 30 });
});

// ---------- time limits ----------
const never = () => new Promise(() => {}); // a call that never answers

test('a model call that never starts answering is abandoned with a friendly error (after one more try)', async () => {
  const ai = recordingAi([never, never]);
  const llm = createGeminiLlm({ ai, timeoutMs: 40 });
  await assert.rejects(() => run(llm), (err) => err instanceof LlmTimeoutError && err instanceof LlmBusyError && /too long/.test(err.message));
  assert.equal(ai.requests.length, 2);
  assert.ok(ai.requests[0].config.abortSignal.aborted); // and the request itself was cancelled
});

test('a silent stall is retried once and can succeed', async () => {
  const ai = recordingAi([never, () => streamOf(chunk({ text: 'Hello' }))]);
  const messages = [];
  const out = await run(createGeminiLlm({ ai, timeoutMs: 40 }), { onStatus: (m) => messages.push(m) });
  assert.equal(out.parts[0].text, 'Hello');
  assert.equal(ai.requests.length, 2);
  assert.match(messages[0], /Trying once more/);
});

test('a runaway answer is capped by the output-token limit', async () => {
  const ai = recordingAi([() => streamOf(chunk({ text: 'ok' }))]);
  await run(createGeminiLlm({ ai, maxOutputTokens: 777 }));
  assert.equal(ai.requests[0].config.maxOutputTokens, 777);
});

test('a stream that stalls half-way is abandoned too', async () => {
  const stalled = (async function* () { yield chunk({ text: 'Let me ' }); await never(); })();
  const ai = recordingAi([() => stalled, () => streamOf(chunk({ text: 'should never be asked' }))]);
  const llm = createGeminiLlm({ ai, timeoutMs: 40 });
  const seen = [];
  await assert.rejects(() => run(llm, { onText: (d) => seen.push(d) }), (err) => err instanceof LlmTimeoutError && err.emitted === true);
  assert.deepEqual(seen, ['Let me ']);
  assert.equal(ai.requests.length, 1); // no retry: the customer already saw part of the answer
});

test('time spent waiting out a rate limit does not count against the time limit', async () => {
  const busy = Object.assign(new Error('quota. Please retry in 1s'), { status: 429 });
  const ai = recordingAi([() => { throw busy; }, () => streamOf(chunk({ text: 'ok' }))]);
  const llm = createGeminiLlm({ ai, timeoutMs: 40, sleep: () => new Promise((r) => setTimeout(r, 120)) });
  const out = await run(llm);
  assert.equal(out.parts[0].text, 'ok');
});

// ---------- Hinglish and Hindi ----------
test('Hinglish and Hindi yes-answers are affirmative', () => {
  for (const x of ['haan', 'Haan ji', 'haan kar do', 'Haan, order kar do', 'theek hai', 'bilkul', 'ok kar do', 'laga do', 'kar do', 'pakka', 'हाँ', 'हां कर दो', 'जी हाँ', 'ठीक है']) {
    assert.equal(isAffirmative(x), true, x);
  }
});

test('Hinglish look-alikes that are not a plain yes are refused', () => {
  for (const x of ['nahi', 'haan lekin do kar do', 'ruko', 'mat karo', 'haan but make it two', 'nahi chahiye', 'kar do cancel', 'ji', 'हाँ लेकिन दो कर दो']) {
    assert.equal(isAffirmative(x), false, x);
  }
});
