// Dictation into the composer with the Web Speech API. Nothing is sent automatically.
const ERRORS = {
  'not-allowed': 'マイクの使用が許可されていません。ブラウザの設定で許可してください。',
  'service-not-allowed': 'この端末では音声認識が許可されていません。端末の音声入力の設定を確認してください。',
  'audio-capture': 'マイクが見つかりません。',
  'network': '音声認識サービスに接続できません。',
  'no-speech': '音声が聞き取れませんでした。',
  'language-not-supported': 'この端末は日本語の音声認識に対応していません。',
};

export function setupMic({ button, note, input, onText, Recognition, secure, maxLength = 20000 }) {
  let active = null, quiet = null;
  const clearQuiet = () => { clearTimeout(quiet); quiet = null; };
  const listeners = [];   // dialogue mode releases the microphone while dictation runs
  const notify = (running, code = '', message = '', info = {}) => { for (const listener of listeners) listener(running, code, message, info); };
  const subscribe = listener => { listeners.push(listener); };

  const say = (text, listening = false) => {
    note.textContent = text;
    note.hidden = !text;
    button.classList.toggle('listening', listening);
    button.setAttribute('aria-pressed', String(listening));
    button.setAttribute('aria-label', listening ? '音声入力を停止' : '音声入力');
  };

  // Drops the session at once, so that a late result cannot refill a composer that was just sent.
  function cancel() {
    const recognition = active;
    if (!recognition) return;
    active = null;
    clearQuiet();
    recognition.abort();
    say('');
    notify(false);
  }

  const reason = !secure ? '音声入力はHTTPS（またはlocalhost）で開いたときに使えます。'
    : !Recognition ? 'このブラウザは音声入力に対応していません。' : '';
  if (reason) {
    button.disabled = true;
    button.title = reason;
    say(reason);
    return { cancel, subscribe, reason, start() {}, stop() {}, get active() { return false; } };
  }

  // options: silenceMs = stop this long after the last words (end of utterance); a number, or a function of the
  // recognised text returning ms (context-aware end-of-utterance, see endpoint.js), idleMs = give up when nothing was said,
  // onHeard(text, final) = every interim/final transcript as it arrives.
  function start({ silenceMs = 0, idleMs = 7000, onHeard } = {}) {
    const recognition = new Recognition();
    recognition.lang = 'ja-JP';
    recognition.interimResults = true;
    recognition.continuous = false;   // ends at a pause; continuous mode duplicates text on Android
    const before = input.value;
    let failure = '', code = '', spoken = '';
    const arm = ms => {
      clearQuiet();
      if (silenceMs) quiet = setTimeout(() => { if (active === recognition) stop(); }, ms);
    };
    recognition.onresult = event => {
      if (active !== recognition) return;
      const heard = Array.from(event.results, result => result[0].transcript).join('');
      spoken = heard;
      onHeard?.(heard, Array.from(event.results).every(result => result.isFinal));
      if (heard.trim()) arm(typeof silenceMs === 'function' ? silenceMs(heard) : silenceMs);   // each new words restart the silence countdown
      onText((before + heard).slice(0, maxLength));
    };
    recognition.onerror = event => {
      code = event.error;
      failure = event.error === 'aborted' ? '' : ERRORS[event.error] ?? `音声認識に失敗しました（${event.error}）`;
    };
    recognition.onend = () => {
      if (active !== recognition) return;
      active = null;
      clearQuiet();
      say(failure);
      notify(false, code, failure, { heard: spoken, auto: Boolean(silenceMs) });
    };
    try {
      active = recognition;
      notify(true);   // first, so that the wake word stream is released before recognition opens the microphone
      recognition.start();
      arm(idleMs);
      say('聞き取り中…（もう一度押すと停止）', true);
    } catch (error) {
      active = null;
      clearQuiet();
      const message = '音声入力を開始できませんでした。' + error.message;
      say(message);
      notify(false, error.name === 'NotAllowedError' ? 'not-allowed' : 'start-failed', message);
    }
  }

  function stop() {
    if (!active) return;
    active.stop();   // keeps the words still being recognised; onend resets the button
    say('認識を終えています…', true);
  }

  button.onclick = () => active ? stop() : start();
  input.addEventListener('input', cancel);   // typing wins over dictation
  return { cancel, subscribe, reason: '', start: options => { if (!active) start(options); }, stop, get active() { return Boolean(active); } };
}
