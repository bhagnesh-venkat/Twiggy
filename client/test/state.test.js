import test from 'node:test';
import assert from 'node:assert/strict';
import { createSseParser } from '../src/api.js';
import { applyEvent, fromTranscript, CART_TOOLS } from '../src/chatState.js';

test('SSE parser handles events split across arbitrary chunks', () => {
  const seen = [];
  const p = createSseParser((e, d) => seen.push([e, d]));
  const stream = 'event: text\ndata: {"delta":"Hel"}\n\nevent: text\ndata: {"delta":"lo"}\n\nevent: done\ndata: {}\n\n';
  for (let i = 0; i < stream.length; i += 7) p.push(stream.slice(i, i + 7)); // 7 characters at a time
  assert.deepEqual(seen, [['text', { delta: 'Hel' }], ['text', { delta: 'lo' }], ['done', {}]]);
});

test('SSE parser copes with Windows line endings and junk', () => {
  const seen = [];
  const p = createSseParser((e, d) => seen.push(e));
  p.push('event: a\r\ndata: {"x":1}\r\n\r\nevent: b\ndata: not json\n\nevent: c\ndata: {}\n\n');
  assert.deepEqual(seen, ['a', 'c']);
});

const blank = { id: 'x', role: 'assistant', text: '', tools: [] };

test('text events build up the message', () => {
  let m = applyEvent(blank, 'text', { delta: 'Hi ' });
  m = applyEvent(m, 'text', { delta: 'there' });
  assert.equal(m.text, 'Hi there');
});

test('tool calls get their result attached, in order', () => {
  let m = applyEvent(blank, 'tool_call', { name: 'search_restaurants', args: { veg: true } });
  m = applyEvent(m, 'tool_call', { name: 'view_cart', args: {} });
  m = applyEvent(m, 'tool_result', { name: 'search_restaurants', ok: true, summary: '3 restaurant(s)' });
  assert.equal(m.tools[0].ok, true);
  assert.equal(m.tools[0].summary, '3 restaurant(s)');
  assert.equal(m.tools[1].ok, null);
  m = applyEvent(m, 'tool_result', { name: 'view_cart', ok: false, summary: 'X: failed' });
  assert.equal(m.tools[1].ok, false);
});

test('preview, order and error events are stored; unknown events are ignored', () => {
  let m = applyEvent(blank, 'preview', { total: 343 });
  m = applyEvent(m, 'order', { order_id: 'TW-1' });
  m = applyEvent(m, 'error', { message: 'busy' });
  assert.equal(m.preview.total, 343);
  assert.equal(m.order.order_id, 'TW-1');
  assert.equal(m.error, 'busy');
  assert.equal(applyEvent(blank, 'whatever', {}), blank);
});

test('transcript conversion keeps text and tool traces', () => {
  const out = fromTranscript([{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'yo', tools: [{ name: 'view_cart', ok: true, summary: 's', args: {} }] }]);
  assert.equal(out.length, 2);
  assert.equal(out[1].tools[0].name, 'view_cart');
  assert.deepEqual(out[0].tools, []);
});

test('cart tools are the ones that invalidate a preview', () => {
  assert.equal(CART_TOOLS.has('add_to_cart'), true);
  assert.equal(CART_TOOLS.has('place_order'), false);
});

test('status messages show while waiting and clear when real output arrives', () => {
  let m = applyEvent(blank, 'status', { message: 'The AI model is rate-limited. Retrying in 8 s…' });
  assert.match(m.status, /rate-limited/);
  m = applyEvent(m, 'text', { delta: 'Hi' });
  assert.equal(m.status, '');
});

test('timing is stored and tool durations are kept', () => {
  let m = applyEvent(blank, 'tool_call', { name: 'view_cart', args: {} });
  m = applyEvent(m, 'tool_result', { name: 'view_cart', ok: true, summary: 's', ms: 42 });
  m = applyEvent(m, 'timing', { total_ms: 3100, llm_ms: 2800, tool_ms: 42, llm_calls: 2 });
  assert.equal(m.tools[0].ms, 42);
  assert.equal(m.timing.total_ms, 3100);
});
