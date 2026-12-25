import { createGeminiLlm, DEFAULT_MODEL } from './llm.js';

let override = null;
export const setLlmForTests = (llm) => { override = llm; };

let cached = null;
// Returns null when no API key is configured, so the route can answer "not configured".
export function getLlm() {
  if (override) return override;
  if (!process.env.GEMINI_API_KEY) return null;
  cached ??= createGeminiLlm({
    apiKey: process.env.GEMINI_API_KEY,
    model: process.env.GEMINI_MODEL || DEFAULT_MODEL,
    // 'low' = quick, tool-friendly reasoning. Set GEMINI_THINKING=default to use the model's own default.
    thinking: process.env.GEMINI_THINKING || 'low',
  });
  return cached;
}
