// Conversation mode: no wake word. The microphone is listened to continuously, speech is picked up as soon as it starts,
// answers are read aloud, and the user may talk over Tatsuta (barge-in) or keep talking while Tatsuta is still working.
// It is not strictly turn-based: listening continues while a message is being answered, words that come soon after one
// another are joined into one message, and a new voice during a reply cuts the reply short and is heard at once.
//
// states: off -> starting -> listening <-> hearing -> (send) -> listening ... ; speaking (reply being read, barge-in armed)
import { openBargeIn } from './vad.js';

const LABELS = {
  off: ['会話 オフ', 'オフ'], starting: ['準備中…', '準備中'], listening: ['会話中', '聞き取り中（常時）'],
  hearing: ['話し中', '話を聞いています'], speaking: ['読み上げ中', '読み上げ中（話しかけると止まります）'], error: ['会話 エラー', 'エラーのためオフ'],
};
const NOTES = {
  starting: '会話モードを準備しています…',
  listening: '話しかけてください。呼びかけの語は不要です。返事の途中でも話しかけられます。',
  hearing: '',
  speaking: '読み上げ中です。話しかけると止まって聞き取ります。',
};
const FATAL = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'];

export function setupConversation({
  button, label, note, mic, speech, fx, input, send, endpoint = () => 1600,
  problem = (win) => (!win.isSecureContext ? '会話モードはHTTPS（またはlocalhost）で開いたときに使えます。' : ''),
  openVoice = options => openBargeIn(options), doc = document, win = window,
  later = (fn, ms) => setTimeout(fn, ms), cancelLater = id => clearTimeout(id), now = () => Date.now(),
  resumeDelay = 500, restartDelay = 150, maxFailures = 3, onState,
}) {
  let state = 'off', session = 0, voice = null, sendTimer = null, restartTimer = null;
  let lastHeardAt = 0, startedAt = 0, failures = 0, interrupted = false, retries = 0;

  function show(next, text = NOTES[next] ?? '') {
    state = next;
    const on = !['off', 'error'].includes(next);
    button.dataset.state = next;
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', `会話モード：${LABELS[next][1]}`);
    label.textContent = LABELS[next][0];
    note.textContent = text;
    note.hidden = !text;
    onState?.(next);
  }
  const isOn = () => !['off', 'error'].includes(state);
  const clearTimers = () => { cancelLater(sendTimer); cancelLater(restartTimer); sendTimer = restartTimer = null; };
  const closeVoice = () => { const v = voice; voice = null; v?.close(); };

  function off(text = '', failed = false) {
    session++;
    clearTimers();
    closeVoice();
    const was = state;
    show(failed ? 'error' : 'off', text);
    speech?.cancel();
    mic.cancel();
    fx?.finish('');
    return was;
  }
  const fail = text => off(text, true);

  function schedule(mine, ms = restartDelay) {
    cancelLater(restartTimer);
    restartTimer = later(() => { restartTimer = null; if (mine === session) listen(mine); }, ms);
  }

  // Starts one recognition run. The composer keeps the words of earlier runs, so that a pause in the middle of a
  // sentence does not split it: the run that follows simply continues the same message.
  function listen(mine) {
    if (mine !== session || !isOn() || mic.active) return;
    if (speech?.speaking) return enterSpeaking(mine);
    show(input.value.trim() ? 'hearing' : 'listening');
    mic.start({
      silenceMs: text => endpoint(text, { ms: now() - startedAt }),
      idleMs: 20000,
      onHeard: (text, final) => {
        if (mine !== session) return;
        if (!startedAt || now() - lastHeardAt > 30000) startedAt = now();
        lastHeardAt = now();
        failures = 0;
        cancelLater(sendTimer); sendTimer = null;   // more words: the earlier decision to send is void
        if (state !== 'hearing') show('hearing');
        fx?.live(text, final);
      },
    });
    if (!mic.active && mine === session && isOn() && state !== 'error') {
      if (++failures >= maxFailures) fail('音声認識を開始できませんでした。マイクの許可と接続を確認してください。');
      else schedule(mine, 800);
    }
  }

  function submit(mine) {
    sendTimer = null;
    if (mine !== session || !isOn()) return;
    if (!input.value.trim()) { startedAt = 0; return schedule(mine); }
    fx?.finish('');
    fx?.cue('end');
    startedAt = 0;
    send();
    // send() is ignored while another message is still on its way; try again shortly, composer text is never lost.
    cancelLater(restartTimer);
    restartTimer = later(() => {
      restartTimer = null;
      if (mine !== session) return;
      if (input.value.trim() && !mic.active && now() - lastHeardAt > 800 && retries++ < 5) { send(); schedule(mine, 1000); return; }
      retries = 0;
      listen(mine);
    }, 400);
  }

  mic.subscribe((running, code, message, info = {}) => {
    if (!isOn() || running) return;
    const mine = session;
    if (!info.auto) return;   // ended by cancel(): whoever cancelled decides what comes next
    if (FATAL.includes(code)) return fail(message);
    const text = input.value.trim();
    if (code && code !== 'no-speech' && code !== 'aborted' && !info.heard?.trim()) {
      if (++failures >= maxFailures) return fail(message || '音声認識に失敗しました。');
      return schedule(mine, 800 * failures);
    }
    if (info.heard?.trim()) {
      // The utterance may be over, or the recognizer may just have stopped at a breath: let the sentence decide.
      const wait = endpoint(text, { ms: now() - startedAt });
      const left = wait - (now() - lastHeardAt);
      cancelLater(sendTimer);
      if (left <= 60) return submit(mine);
      sendTimer = later(() => submit(mine), left);
      return schedule(mine);   // keep listening for the rest of the sentence meanwhile
    }
    if (text) { if (!sendTimer) sendTimer = later(() => submit(mine), 400); }
    else show('listening');
    schedule(mine);
  });

  // ---- reply being read: the recognizer would hear Tatsuta, so it stops; the loudness of an echo-cancelled stream
  // is watched instead, and a voice that stays above the noise floor interrupts the reading.
  async function enterSpeaking(mine) {
    cancelLater(restartTimer); restartTimer = null;
    interrupted = false;
    mic.cancel();
    show('speaking');
    closeVoice();
    try {
      const opened = await openVoice({
        onVoice: () => { if (mine === session && state === 'speaking') { interrupted = true; speech.cancel(); } },
      });
      if (mine !== session || state !== 'speaking' || !speech.speaking) opened.close();
      else voice = opened;
    } catch {
      if (mine === session && state === 'speaking') show('speaking', '読み上げ中です（割り込みの検出は使えません。止めるには「読み上げを止める」を押してください）。');
    }
  }

  speech?.subscribe(speaking => {
    if (!isOn()) return;
    const mine = session;
    if (speaking) { if (state !== 'starting') enterSpeaking(mine); return; }
    if (state !== 'speaking') return;
    closeVoice();
    // After an interruption the user is already talking: listen at once. After the end of a reply, a moment of quiet
    // keeps the tail of Tatsuta's own voice out of the recognizer.
    schedule(mine, interrupted ? 0 : resumeDelay);
  });

  // True when a reply may be read now: the user is not in the middle of saying something.
  function canSpeak() {
    return isOn() && state !== 'starting' && now() - lastHeardAt > 2500 && !input.value.trim();
  }

  function leave() {
    if (!isOn()) return;
    off('画面を離れたため、会話モードをオフにしました。続けるには「会話」を押してください。');
  }
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) leave(); });
  win.addEventListener('pagehide', leave);

  button.onclick = () => {
    fx?.prime();
    speech?.prime();
    if (isOn()) return void off();
    const reason = problem(win) || mic.reason;
    if (reason) return show('error', reason);
    session++;
    failures = 0; retries = 0; startedAt = 0; lastHeardAt = 0;
    show('starting');
    listen(session);
  };

  show('off', '');
  return { get state() { return state; }, get on() { return isOn(); }, canSpeak, stop: () => { if (isOn()) off(); } };
}
