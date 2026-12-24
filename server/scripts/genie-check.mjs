// Checks that your Gemini key works with Genie's tools.   Run:  npm run genie:check
import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildMcpServer } from '../src/mcp.js';
import { createGeminiLlm, toGeminiTools, DEFAULT_MODEL } from '../src/genie/llm.js';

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
await client.close();
await server.close();
process.exit(process.exitCode ?? 0);
