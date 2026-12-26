// Genie's ordering guard. Pure functions, no AI, no database.
// The AI may WANT to place an order at any time; this code decides whether it MAY.

// ---- Did the customer say a plain "yes"? ----
const YES_WORDS = new Set([
  'yes', 'y', 'yeah', 'yep', 'yup', 'ok', 'okay', 'sure', 'confirm', 'confirmed',
  // Hinglish (Hindi in English letters)
  'haan', 'han', 'ha', 'haanji', 'bilkul', 'pakka', 'theek', 'thik', 'sahi',
  // Hindi (Devanagari), which is what speech recognition returns for Hindi
  'हां', 'हाँ', 'हा', 'ठीक', 'ओके', 'बिल्कुल', 'पक्का',
]);
const FILLER_WORDS = new Set([
  'please', 'pls', 'now', 'thanks', 'thank', 'you', 'place', 'the', 'it', 'my', 'order', 'go', 'ahead', 'do', 'for', 'me',
  'kar', 'karo', 'kardo', 'de', 'dijiye', 'kijiye', 'laga', 'lagao', 'hai', 'ji', 'na', 'yaar', 'bhai',
  'है', 'कर', 'करो', 'दो', 'दीजिए', 'कीजिए', 'दीजिये', 'कीजिये', 'ऑर्डर', 'प्लीज', 'लगा', 'जी',
]);
const YES_PHRASES = /^(go ahead|place( the| my)?( order| it)?|do it|order it|(order )?(kar|karo|kardo|laga|lagao)( do| de| dijiye| kijiye)?|कर दो|कर दीजिए|ऑर्डर कर दो)$/;

// "yes", "Yes, place the order", "ok please", "haan kar do", "theek hai", "हाँ कर दो" -> true.
// "yes but make it two", "ok add a coke", "no", "haan lekin do kar do" -> false. Every word must be a yes-word or filler.
export function isAffirmative(text) {
  const clean = String(text ?? '').toLowerCase().replace(/[^\p{L}\p{M}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  const words = clean.split(' ');
  if (words.length > 8) return false;
  if (YES_PHRASES.test(clean)) return true;
  return words.every((w) => YES_WORDS.has(w) || FILLER_WORDS.has(w)) && words.some((w) => YES_WORDS.has(w));
}

// ---- The confirmation state machine ----
// state.preview is null until preview_order succeeds. After that, place_order is allowed only
// once the customer has answered "yes" (twice, if the preview carried warnings).

export const emptyState = () => ({ preview: null });

export function onPreviewCreated(state, preview) {
  state.preview = {
    confirmation_id: preview.confirmation_id,
    total: preview.total,
    requires_ack: Boolean(preview.requires_acknowledgement),
    yes_needed: preview.requires_acknowledgement ? 2 : 1,
    yes_seen: 0,
  };
}

// Called once for every new customer message.
export function onCustomerMessage(state, text) {
  if (!state.preview) return;
  // Only CONSECUTIVE plain yes-answers count. Any other message starts over.
  state.preview.yes_seen = isAffirmative(text) ? state.preview.yes_seen + 1 : 0;
}

// Cart changed, or the order was placed: any earlier preview is no longer valid.
export const onCartChanged = (state) => { state.preview = null; };

// Decide whether place_order may run right now.
export function checkPlaceOrder(state, args) {
  const p = state.preview;
  if (!p) {
    return refuse('No order preview has been shown yet. Call preview_order, show the summary to the customer and wait for their explicit "yes".');
  }
  if (args?.confirmation_id !== p.confirmation_id) {
    return refuse(`That is not the confirmation id of the latest preview. Use ${p.confirmation_id}, and only after the customer says yes.`);
  }
  if (p.yes_seen < p.yes_needed) {
    if (p.requires_ack && p.yes_seen >= 1) {
      return refuse(`The total of Rs ${p.total} needs a SECOND, explicit confirmation (it is over budget or above Rs 2,000). Ask the customer once more, stating the total, and wait for their yes.`);
    }
    return refuse('The customer has not said yes to the preview yet. Show the summary, ask "Shall I place this order?" and wait for their answer.');
  }
  // Allowed. The code, not the model, decides about acknowledging warnings.
  return { allowed: true, acknowledge_warnings: p.requires_ack };
}

const refuse = (message) => ({ allowed: false, code: 'CUSTOMER_CONFIRMATION_REQUIRED', message });
