// Helpers for the saved conversation (Gemini "contents" format). Pure functions.

const isUserText = (c) =>
  c.role === 'user' && c.parts?.some((p) => typeof p.text === 'string') && !c.parts.some((p) => p.functionResponse);

// Keep only the most recent customer turns, always starting at a customer message so a
// function call is never separated from its response.
export function trimHistory(contents, maxUserTurns = 12) {
  const starts = contents.reduce((acc, c, i) => (isUserText(c) ? [...acc, i] : acc), []);
  if (starts.length <= maxUserTurns) return contents;
  return contents.slice(starts[starts.length - maxUserTurns]);
}

// Turn the raw conversation into something a web page can display.
export function toTranscript(contents) {
  const out = [];
  let assistant = null;
  const pending = new Map(); // functionCall id/name -> trace entry

  for (const c of contents) {
    if (isUserText(c)) {
      out.push({ role: 'user', text: c.parts.map((p) => p.text ?? '').join('') });
      assistant = null;
    } else if (c.role === 'model') {
      if (!assistant) {
        assistant = { role: 'assistant', text: '', tools: [] };
        out.push(assistant);
      }
      for (const p of c.parts ?? []) {
        if (typeof p.text === 'string') assistant.text += p.text;
        if (p.functionCall) {
          const entry = { name: p.functionCall.name, args: p.functionCall.args ?? {}, ok: null, summary: '' };
          assistant.tools.push(entry);
          pending.set(p.functionCall.id ?? p.functionCall.name, entry);
        }
      }
    } else if (c.role === 'user') {
      for (const p of c.parts ?? []) {
        const fr = p.functionResponse;
        if (!fr) continue;
        const entry = pending.get(fr.id ?? fr.name);
        if (entry) {
          entry.ok = fr.response?.error === undefined;
          entry.summary = fr.response?.summary ?? '';
        }
      }
    }
  }
  return out;
}
