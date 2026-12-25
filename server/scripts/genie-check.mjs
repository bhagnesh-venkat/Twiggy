// Checks that your Gemini key works with Genie's tools.   Run:  npm run genie:check
import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildMcpServer } from '../src/mcp.js';
import { createGeminiLlm, toGeminiTools, DEFAULT_MODEL } from '../src/genie/llm.js';
import { buildSystemPrompt } from '../src/genie/prompt.js';

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error('GEMINI_API_KEY is missing. Add it to server/.env');
  process.exit(1);
}
const model = process.env.GEMINI_MODEL || DEFAULT_MODEL;

// 1. Which chat models can this key use?
console.log('1. Chat models available to your key (set GEMINI_MODEL in .env to choose one):');
try {
  const ai = new GoogleGenAI({ apiKey });
  const names = [];
  for await (const m of await ai.models.list({ config: { pageSize: 100 } })) {
    if ((m.supportedActions ?? []).includes('generateContent') && /gemini/.test(m.name ?? '')) {
      names.push(m.name.replace('models/', ''));
    }
  }
  const chat = names.filter((n) => !/image|tts|live|audio|embedding|robotics|computer|gemma|vision/.test(n));
  console.log((chat.length ? chat : names).map((n) => `   ${n}${n === model ? '   <- currently selected' : ''}`).join('\n') || '   (none found)');
} catch (err) {
  console.log('   Could not list models:', String(err.message).slice(0, 200));
}

// 2. Does the selected model accept OUR tool definitions and ask for a tool call?
console.log(`\n2. Tool-calling test with model "${model}" ...`);
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
const server = buildMcpServer({ id: 0, name: 'check', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', address: 'x', lat: 12.97, lng: 77.59, budget: 500 });
await server.connect(serverSide);
const client = new Client({ name: 'check', version: '1' });
await client.connect(clientSide);
const tools = toGeminiTools((await client.listTools()).tools);

const llm = createGeminiLlm({ apiKey, model });
const started = Date.now();
try {
  const out = await llm.generate({
    system: 'You are a food ordering assistant. Always use the tools.',
    contents: [{ role: 'user', parts: [{ text: 'Find me spicy vegetarian dishes under 300 rupees' }] }],
    tools,
  });
  const call = out.functionCalls[0];
  if (call) {
    console.log(`   OK: the model asked to call ${call.name} with ${JSON.stringify(call.args)}  (${Date.now() - started} ms)`);
  } else {
    console.log('   The model answered without calling a tool:', JSON.stringify(out.parts).slice(0, 300));
  }
} catch (err) {
  console.log('   FAILED:', err.status ?? '', String(err.message).slice(0, 500));
  process.exitCode = 1;
}
// 3. How fast is each "thinking" setting? (Less thinking = quicker answers.)
console.log('\n3. Speed test: the same realistic request with different thinking settings');
const fakeUser = { name: 'Check', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', address: 'Bengaluru city centre', budget: 500 };
const results = [];
for (const thinking of ['default', 'minimal', 'low', 'medium']) {
  const test = createGeminiLlm({ apiKey, model, thinking });
  const began = Date.now();
  try {
    const out = await test.generate({
      system: buildSystemPrompt(fakeUser),
      contents: [{ role: 'user', parts: [{ text: 'something spicy under 300 that arrives in 30 minutes, no peanuts' }] }],
      tools,
    });
    const ms = Date.now() - began;
    const picked = out.functionCalls[0]?.name ?? 'no tool call';
    console.log(`   ${thinking.padEnd(8)} ${String(ms).padStart(5)} ms   thinking tokens: ${out.usage?.thoughtsTokens ?? 0}   first action: ${picked}`);
    results.push({ thinking, ms, ok: Boolean(out.functionCalls[0]) });
  } catch (err) {
    console.log(`   ${thinking.padEnd(8)} FAILED: ${err.status ?? ''} ${String(err.message).slice(0, 160)}`);
  }
  await new Promise((r) => setTimeout(r, 2500)); // be gentle with the free-tier rate limit
}
const good = results.filter((r) => r.ok).sort((a, b) => a.ms - b.ms)[0];
if (good) console.log(`\n   Fastest setting that works: ${good.thinking}. Set GEMINI_THINKING=${good.thinking} in server/.env (and on Vercel) to use it.`);

await client.close();
await server.close();
process.exit(process.exitCode ?? 0);
