// Reads Tatsuta's answers aloud with the browser's SpeechSynthesis (no server, nothing is sent anywhere by this code).
// While speaking, `subscribe` listeners get true/false so that dialogue mode can stop listening (the wake word
// engine would otherwise hear the voice coming out of the speaker).
export const MAX_CHARS = 1500;   // longer answers are read up to here
const CHUNK = 110;               // Chrome stops long utterances after ~15 s, so each sentence group is spoken on its own

// Markdown and links are not meant to be heard.
export function speakable(text) {
  let out = String(text ?? '')
    .replace(/```[\s\S]*?(```|$)/g, '。コードは省略します。')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'リンク')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~|]{1,3}/g, '')
    .replace(/[ \t　]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
  if (out.length > MAX_CHARS) out = out.slice(0, MAX_CHARS).replace(/[^。！？!?\n]*$/, '') || out.slice(0, MAX_CHARS);
  return out;
}

export function chunks(text, size = CHUNK) {
  const parts = text.split(/(?<=[。！？!?\n])/).map(s => s.trim()).filter(Boolean);
  const out = [];
  for (let part of parts) {
    while (part.length > size) {   // a very long sentence: cut at a comma if there is one
      const at = part.lastIndexOf('、', size);
      const cut = at > 20 ? at + 1 : size;
      out.push(part.slice(0, cut)); part = part.slice(cut);
    }
    if (out.length && out.at(-1).length + part.length <= size) out[out.length - 1] += part; else out.push(part);
  }
  return out;
}

// Japanese voices only; an explicit choice wins, otherwise the most natural-sounding one.
export function japaneseVoices(voices) {
  return Array.from(voices ?? []).filter(v => /^ja([-_]|$)/i.test(v.lang));
}
export function pickVoice(voices, wanted = '') {
  const list = japaneseVoices(voices);
  const chosen = wanted && list.find(v => v.voiceURI === wanted);
  if (chosen) return chosen;
  const score = v => (/^ja[-_]JP$/i.test(v.lang) ? 2 : 0) + (/natural|neural|online|google|kyoko|nanami|haruka|otoya|siri/i.test(v.name) ? 1 : 0) + (v.localService ? 0.5 : 0);
  return [...list].sort((a, b) => score(b) - score(a))[0] ?? null;
}

export function createTts({ synth = globalThis.speechSynthesis, Utterance = globalThis.SpeechSynthesisUtterance, prefs = () => ({}) } = {}) {
  const listeners = new Set();
  let speaking = false, token = 0;
  const supported = Boolean(synth && Utterance);
  const set = value => { if (speaking !== value) { speaking = value; for (const fn of listeners) fn(value); } };

  function speak(text) {
    if (!supported) return false;
    const parts = chunks(speakable(text));
    cancel();
    if (!parts.length) return false;
    const mine = ++token;
    const { ttsVoice = '', ttsRate = 1 } = prefs();
    const voice = pickVoice(synth.getVoices?.(), ttsVoice);
    let left = parts.length;
    set(true);
    for (const part of parts) {
      const utterance = new Utterance(part);
      utterance.lang = voice?.lang || 'ja-JP';   // the language is set even without a voice, so a Japanese one is chosen
      if (voice) utterance.voice = voice;
      utterance.rate = Math.min(2, Math.max(0.5, Number(ttsRate) || 1));
      const done = () => { if (mine === token && --left === 0) set(false); };
      utterance.onend = done;
      utterance.onerror = () => { if (mine === token) { token++; synth.cancel(); set(false); } };
      synth.speak(utterance);
    }
    return true;
  }

  function cancel() {
    if (!supported) return;
    token++;
    synth.cancel();
    set(false);
  }

  // iOS only lets speech start from a press; speaking nothing audible during one unlocks it.
  function prime() {
    if (!supported || speaking) return;
    try { const u = new Utterance(' '); u.volume = 0; synth.speak(u); } catch { /* ignore */ }
  }

  return {
    supported, speak, cancel, prime,
    get speaking() { return speaking; },
    subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    voices: () => japaneseVoices(synth?.getVoices?.()),
    onVoices: fn => synth?.addEventListener?.('voiceschanged', fn),
  };
}
