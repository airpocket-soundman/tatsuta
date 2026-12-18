// What the user sees and hears around dialogue-mode listening: a chime (WebAudio, no files), a flash around the
// screen, the words as they are recognised, and a short countdown before the message is sent.
export const SILENCE_MS = 1600;   // quiet this long after the last words = the utterance is over
export const SEND_DELAY = 3;      // seconds the user has to cancel before an auto send

const TONES = {
  start: [[880, 0, 0.12], [1319, 0.1, 0.2]],   // rising two-note chime
  end: [[1175, 0, 0.1], [784, 0.09, 0.16]],    // falling, softer
};

export function createListenFx({ doc = document, win = window, input, send, delay = SEND_DELAY, tick = (fn, ms) => setInterval(fn, ms) }) {
  const $ = id => doc.getElementById(id);
  let context, timer = null;

  // Created from a button press so that iOS lets it play later.
  function prime() {
    try {
      context ||= new (win.AudioContext || win.webkitAudioContext)();
      context.resume?.()?.catch?.(() => {});
    } catch { /* no audio: the visual cue still works */ }
  }

  function cue(kind = 'start') {
    try {
      prime();
      if (!context) return;
      const t0 = context.currentTime + 0.01;
      for (const [freq, at, length] of TONES[kind]) {
        const osc = context.createOscillator(), gain = context.createGain();
        osc.type = 'sine'; osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t0 + at);
        gain.gain.exponentialRampToValueAtTime(kind === 'start' ? 0.25 : 0.15, t0 + at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + length + 0.1);
        osc.connect(gain); gain.connect(context.destination);
        osc.start(t0 + at); osc.stop(t0 + at + length + 0.15);
      }
    } catch { /* ignore */ }
  }

  function flash() {
    const el = $('listen-flash');
    if (!el) return;
    el.classList.remove('on');
    void el.offsetWidth;   // restart the animation
    el.classList.add('on');
  }

  function live(text, final = false) {
    const el = $('listen-live');
    if (!el) return;
    el.hidden = false;
    el.dataset.final = String(final);
    el.textContent = text || '聞き取り中…';
  }

  function cancelSend() {
    if (timer) { clearInterval(timer); timer = null; }
    const box = $('listen-confirm');
    if (box) box.hidden = true;
  }

  // Ends listening: hides the live line and offers to send what was heard.
  function finish(text, { immediate = false } = {}) {
    const el = $('listen-live');
    if (el) { el.hidden = true; el.textContent = ''; }
    cancelSend();
    const box = $('listen-confirm');
    if (!text?.trim() || !box) return false;
    if (immediate) { send(); return true; }   // wake word input mode: sent as an ordinary chat message
    let left = delay;
    const render = () => { $('listen-count').textContent = `${left}秒後に送信します`; };
    box.hidden = false; render();
    $('listen-send').onclick = () => { cancelSend(); send(); };
    $('listen-cancel').onclick = cancelSend;
    timer = tick(() => { if (--left <= 0) { cancelSend(); send(); } else render(); }, 1000);
    return true;
  }

  // Typing in the composer means the user is taking over.
  input?.addEventListener('input', cancelSend);
  return { prime, cue, flash, live, finish, cancelSend };
}
