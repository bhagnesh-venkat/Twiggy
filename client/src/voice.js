// Voice ordering helpers. Everything here uses the browser's built-in Web Speech API,
// so there is no server code and no extra cost.
//   - Speech in:  SpeechRecognition (Chrome, Edge, Safari). Firefox does not have it.
//   - Speech out: speechSynthesis (all major browsers).

export const getRecognitionClass = () =>
  typeof window === 'undefined' ? null : window.SpeechRecognition || window.webkitSpeechRecognition || null;

export const canSpeak = () =>
  typeof window !== 'undefined' && Boolean(window.speechSynthesis) && typeof window.SpeechSynthesisUtterance === 'function';

// What to tell the customer when the microphone fails.
export const VOICE_ERRORS = {
  'not-allowed': 'Microphone access was blocked. Allow the microphone for this site in your browser, or type instead.',
  'service-not-allowed': 'Voice input is not allowed in this browser. You can type instead.',
  'no-speech': "I didn't hear anything. Tap the microphone and try again.",
  'audio-capture': 'No microphone was found.',
  network: 'Voice input needs an internet connection.',
};

// Make a reply sound natural when read aloud: no markdown, "₹300" -> "300 rupees", no symbols, not too long.
export function stripForSpeech(text, maxChars = 500) {
  let t = String(text ?? '')
    .replace(/[\u200d\ufe0e\ufe0f]/g, '') // invisible emoji joiners and variation selectors
    .replace(/\*\*/g, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/₹\s?(\d[\d,]*)/g, '$1 rupees')
    .replace(/\bRs\.?\s?(\d[\d,]*)/gi, '$1 rupees')
    .replace(/[^\p{L}\p{M}\p{N}\s.,!?'’:;()-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > maxChars) {
    const cut = t.slice(0, maxChars);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
    t = (end > 80 ? cut.slice(0, end + 1) : cut).trim();
  }
  return t;
}

export function stopSpeaking() {
  try { window.speechSynthesis?.cancel?.(); } catch { /* ignore */ }
}

export function speak(text, lang = 'en-IN') {
  if (!canSpeak()) return;
  const clean = stripForSpeech(text);
  if (!clean) return;
  stopSpeaking();
  const utterance = new window.SpeechSynthesisUtterance(clean);
  utterance.lang = lang;
  window.speechSynthesis.speak(utterance);
}

// Remember the customer's voice settings between visits.
export const loadSetting = (key, fallback) => {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
};
export const saveSetting = (key, value) => {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
};
