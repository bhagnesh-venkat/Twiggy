import { GoogleGenAI } from '@google/genai';

export class LlmBusyError extends Error {}
export class LlmTimeoutError extends LlmBusyError {}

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

async function withRetry(call, { retries = 2, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onRetry } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      const busy = err?.status === 429 || err?.status === 503;
      if (!busy) throw err;
      if (attempt >= retries) throw new LlmBusyError('The AI model is busy or rate-limited right now. Please try again in a minute.');
      const delay = retryDelayMs(err, attempt);
      onRetry?.(delay);
      await sleep(delay);
    }
  }
}

// Run something with a hard time limit. If it stalls, abort the request and give up politely.
async function withTimeout(work, ms, controller) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new LlmTimeoutError('The AI model took too long to answer. Please try again.'));
    }, ms);
  });
  const job = work();
  job.catch(() => {}); // if the deadline wins, ignore the late failure of the abandoned job
  try {
    return await Promise.race([job, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export const DEFAULT_MODEL = 'gemini-3.1-flash-lite';

export function createGeminiLlm({
  apiKey,
  model = DEFAULT_MODEL,
  ai = new GoogleGenAI({ apiKey }),
  sleep,
  thinking,
  // A normal model call takes 1 to 6 seconds, so 12 is generous.
  timeoutMs = Number(process.env.GEMINI_TIMEOUT_MS) || 12000,
  // Our replies are short. A cap stops a runaway answer (a repetition loop) from streaming for minutes.
  maxOutputTokens = Number(process.env.GEMINI_MAX_OUTPUT_TOKENS) || 1500,
} = {}) {
  // "thinking" is how long the model reasons before answering: minimal | low | medium | high.
  // Less thinking = faster replies. If a model rejects the setting, we drop it and carry on.
  let thinkingAllowed = true;
  const thinkingLevel = () =>
    thinking && thinking !== 'default' && thinkingAllowed ? String(thinking).toUpperCase() : undefined;

  // One try at asking the model. Throws LlmTimeoutError (with details) if it stalls.
  async function attempt({ system, contents, tools, onText, onStatus }) {
    const controller = new AbortController();
    const seen = { chunks: 0, chars: 0 };
    const parts = [];
    const functionCalls = [];
    let usage = {};
    let finishReason;

    // Each request gets its own time limit; waiting out a rate limit does not count against it.
    const request = () =>
      withTimeout(() => ai.models.generateContentStream({
        model,
        contents,
        config: {
          abortSignal: controller.signal,
          maxOutputTokens,
          systemInstruction: system,
          ...(tools.length ? { tools: [{ functionDeclarations: tools }] } : {}),
          ...(thinkingLevel() ? { thinkingConfig: { thinkingLevel: thinkingLevel() } } : {}),
        },
      }), timeoutMs, controller);
    const retryOptions = {
      sleep,
      onRetry: (ms) => onStatus?.(`The AI model is rate-limited. Retrying in ${Math.ceil(ms / 1000)} s…`),
    };

    try {
      let stream;
      try {
        stream = await withRetry(request, retryOptions);
      } catch (err) {
        if (thinkingLevel() && err?.status === 400 && /thinking/i.test(String(err.message))) {
          thinkingAllowed = false; // this model does not accept the setting: stop sending it
          stream = await withRetry(request, retryOptions);
        } else {
          throw err;
        }
      }

      await withTimeout(async () => {
        for await (const chunk of stream) {
          seen.chunks += 1;
          if (chunk.usageMetadata) {
            usage = {
              promptTokens: chunk.usageMetadata.promptTokenCount,
              outputTokens: chunk.usageMetadata.candidatesTokenCount,
              thoughtsTokens: chunk.usageMetadata.thoughtsTokenCount,
            };
          }
          finishReason = chunk.candidates?.[0]?.finishReason ?? finishReason;
          for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
            if (part.thought) continue; // internal reasoning is never shown
            if (typeof part.text === 'string' && part.text) {
              seen.chars += part.text.length;
              onText?.(part.text);
            }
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
      }, timeoutMs, controller);
    } catch (err) {
      if (err instanceof LlmTimeoutError) {
        // Was it silent (no data at all) or flowing but never finishing (a runaway answer)?
        err.emitted = seen.chars > 0 || parts.length > 0;
        console.warn(`[genie] model call timed out after ${timeoutMs} ms (${seen.chunks} chunks, ${seen.chars} characters received)`);
      }
      throw err;
    }
    if (finishReason === 'MAX_TOKENS') console.warn('[genie] model reply was cut off at the output-token cap');
    return { parts, functionCalls, usage };
  }

  return {
    model,
    thinking: thinking ?? 'default',
    // Streams one model turn. Returns the raw parts (to save in history), tool calls and token usage.
    async generate(args) {
      try {
        return await attempt(args);
      } catch (err) {
        // A call that stalled BEFORE sending anything is safe to repeat once; one that stalled half-way is not
        // (the customer has already seen part of the answer).
        if (err instanceof LlmTimeoutError && !err.emitted) {
          args.onStatus?.('The AI model did not respond. Trying once more…');
          return attempt(args);
        }
        throw err;
      }
    },
  };
}
