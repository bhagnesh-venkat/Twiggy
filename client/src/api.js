// Everything that talks to the server lives here.

const TOKEN_KEY = 'twiggy_token';

// The login token is kept in the browser so a page reload keeps you logged in.
export const getToken = () => {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
};
export const setToken = (token) => {
  try { token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ }
};

export class ApiError extends Error {
  constructor(message, status, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const headers = (token, hasBody) => ({
  ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

// A normal request that returns JSON.
export async function api(path, { method = 'GET', body, token = getToken() } = {}) {
  const res = await fetch(path, {
    method,
    headers: headers(token, body !== undefined),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data.details);
  return data;
}

// ---- Server-sent events ----
// The server streams text like:   event: text\ndata: {"delta":"Hi"}\n\n
// Data arrives in arbitrary pieces, so we buffer until a blank line completes an event.
export function createSseParser(onEvent) {
  let buffer = '';
  return {
    push(chunk) {
      buffer += chunk.replace(/\r\n/g, '\n');
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.*)$/m.exec(block);
        const data = /^data: (.*)$/m.exec(block);
        if (event && data) {
          try { onEvent(event[1], JSON.parse(data[1])); } catch { /* ignore a broken event */ }
        }
      }
    },
  };
}

// Send one chat message and call onEvent(name, data) for every streamed event.
export async function streamChat({ sessionId, message, token = getToken() }, onEvent) {
  const res = await fetch('/api/genie/chat', {
    method: 'POST',
    headers: headers(token, true),
    body: JSON.stringify({ session_id: sessionId || undefined, message }),
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data.details);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser(onEvent);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parser.push(decoder.decode(value, { stream: true }));
  }
}
