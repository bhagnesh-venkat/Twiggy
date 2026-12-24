import { GoogleGenAI } from '@google/genai';

export class LlmBusyError extends Error {}

// ---- MCP tool definitions -> Gemini function declarations ----
// Gemini accepts only a subset of JSON Schema, so keep the safe keys and drop the rest.
const KEEP = new Set(['type', 'description', 'enum', 'items', 'properties', 'required', 'minimum', 'maximum', 'minItems', 'maxItems', 'format']);

function cleanSchema(schema) {
  if (Array.isArray(schema)) return schema.map(cleanSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'properties') {
      out.properties = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanSchema(v)]));
    } else if (key === 'type' && Array.isArray(value)) {
      out.type = value.find((t) => t !== 'null') ?? 'string';
      if (value.includes('null')) out.nullable = true;
    } else if (KEEP.has(key)) {
      out[key] = key === 'items' ? cleanSchema(value) : value;
    }
  }
  return out;
}

export function toGeminiTools(mcpTools) {
  return mcpTools.map((t) => {
    const params = cleanSchema(t.inputSchema ?? {});
    const hasParams = params.properties && Object.keys(params.properties).length > 0;
    return {
      name: t.name,
      description: t.description ?? '',
      ...(hasParams ? { parameters: { type: 'object', ...params } } : {}),
    };
  });
}

// ---- Keep the model's parts exactly as received (thought signatures must survive) ----
const textOnly = (p) => typeof p.text === 'string' && Object.keys(p).every((k) => k === 'text');
export function pushPart(parts, part) {
  const last = parts[parts.length - 1];
  if (last && textOnly(last) && textOnly(part)) last.text += part.text;
  else parts.push({ ...part });
}

// ---- Rate limits: wait a little and retry, then give up politely ----
function retryDelayMs(err, attempt) {
  const match = String(err?.message ?? '').match(/retry(?:Delay)?\D{0,12}(\d+(?:\.\d+)?)\s*s/i);
  const seconds = match ? Number(match[1]) : 2 * (attempt + 1);
  return Math.min(seconds, 20) * 1000;
}

async function withRetry(call, { retries = 2, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      const busy = err?.status === 429 || err?.status === 503;
      if (!busy) throw err;
      if (attempt >= retries) throw new LlmBusyError('The AI model is busy or rate-limited right now. Please try again in a minute.');
      await sleep(retryDelayMs(err, attempt));
    }
  }
}

export const DEFAULT_MODEL = 'gemini-3.1-flash-lite';

export function createGeminiLlm({ apiKey, model = DEFAULT_MODEL, ai = new GoogleGenAI({ apiKey }), sleep } = {}) {
  return {
    model,
    // Streams one model turn. Returns the raw parts (to save in history) and any tool calls.
    async generate({ system, contents, tools, onText }) {
      const stream = await withRetry(
        () => ai.models.generateContentStream({
          model,
          contents,
          config: { systemInstruction: system, tools: tools.length ? [{ functionDeclarations: tools }] : undefined },
        }),
        { sleep }
      );
      const parts = [];
      const functionCalls = [];
      for await (const chunk of stream) {
        for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
          if (part.thought) continue; // internal reasoning is never shown
          if (typeof part.text === 'string' && part.text) onText?.(part.text);
          pushPart(parts, part);
          if (part.functionCall) {
            functionCalls.push({
              id: part.functionCall.id,
              name: part.functionCall.name,
              args: part.functionCall.args ?? {},
            });
          }
        }
      }
      return { parts, functionCalls };
    },
  };
}
