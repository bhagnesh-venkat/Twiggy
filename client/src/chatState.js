// Pure functions that turn server events into chat messages (easy to test).

// Tools that change the cart. When one succeeds, an earlier order preview is stale.
export const CART_TOOLS = new Set(['add_to_cart', 'update_cart_item', 'clear_cart']);

let counter = 0;
export const uid = () => `m${Date.now().toString(36)}${(counter++).toString(36)}`;

// One assistant message is built up step by step as events stream in.
export function applyEvent(msg, event, data) {
  switch (event) {
    case 'text':
      return { ...msg, text: msg.text + data.delta, status: '' };
    case 'tool_call':
      return { ...msg, status: '', tools: [...msg.tools, { name: data.name, args: data.args, ok: null, summary: '' }] };
    case 'tool_result': {
      const tools = [...msg.tools];
      for (let i = tools.length - 1; i >= 0; i--) {
        if (tools[i].name === data.name && tools[i].ok === null) {
          tools[i] = { ...tools[i], ok: data.ok, summary: data.summary, ms: data.ms };
          break;
        }
      }
      return { ...msg, tools };
    }
    case 'status':
      return { ...msg, status: data.message };
    case 'timing':
      return { ...msg, timing: data };
    case 'preview':
      return { ...msg, preview: data };
    case 'order':
      return { ...msg, order: data };
    case 'error':
      return { ...msg, error: data.message };
    default:
      return msg;
  }
}

// The server's saved transcript -> messages for the screen.
export const fromTranscript = (list) =>
  list.map((m) => ({
    id: uid(),
    role: m.role,
    text: m.text,
    tools: (m.tools ?? []).map((t) => ({ ...t })),
  }));

export const TERMINAL = new Set(['DELIVERED', 'CANCELLED']);
export const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
