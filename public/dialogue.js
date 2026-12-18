// Dialogue mode: while on, waits for the wake word and starts the ordinary dictation (mic.js).
// states: off -> starting -> waiting -> detected -> dictating -> waiting ... ; error is "off, with a reason".
const WAS_ON = 'tatsuta-dialogue-was-on';
const LABELS = {
  off: ['ウェイクワード オフ', 'オフ'], starting: ['準備中…', '準備中'], waiting: ['待ち受け中', '待ち受け中'],
  detected: ['呼ばれました', 'ウェイクワードを検出'], dictating: ['聞き取り中', '音声入力中'], speaking: ['読み上げ中', '読み上げ中'], error: ['ウェイクワード エラー', 'エラーのためオフ'],
};
const NOTES = {
  starting: '対話モードを準備しています…（初回は認識モデル約52MBを読み込みます）',
  waiting: '「たつた」と呼んでください。待ち受け音声は端末内で処理します（オンの間は電池を使います）。',
  detected: '聞き取りを始めます…',
  dictating: '',   // mic.js shows its own line
  speaking: '読み上げ中は聞き取りを止めています。',
};
const FATAL = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'];

export function unsupportedReason(env = globalThis) {
  if (!env.isSecureContext) return '対話モードはHTTPS（またはlocalhost）で開いたときに使えます。';
  if (!env.navigator?.mediaDevices?.getUserMedia) return 'このブラウザではマイクを使えないため、対話モードに対応していません。';
  if (!(env.AudioContext || env.webkitAudioContext) || !env.AudioWorkletNode || !env.Worker || !env.WebAssembly) {
    return 'このブラウザは対話モードに必要な機能（WebAssembly・AudioWorklet）に対応していません。';
  }
  return '';
}

export function setupDialogue({
  button, label, note, debug, mic, createEngine, fx, speech,
  problem = unsupportedReason, doc = document, win = window, storage,
  later = (fn, ms) => setTimeout(fn, ms), resumeDelay = 600, startDelay = 450, silenceMs = 1600, autoSend = false, onState,
}) {
  let state = 'off', engine = null, session = 0;
  if (!storage) { try { storage = win.localStorage; } catch { /* blocked */ } }
  const remember = on => { try { on ? storage.setItem(WAS_ON, '1') : storage.removeItem(WAS_ON); } catch { /* private mode */ } };
  const wasOn = () => { try { return storage.getItem(WAS_ON) === '1'; } catch { return false; } };

  function show(next, text = NOTES[next] ?? '') {
    state = next;
    const on = !['off', 'error'].includes(next);
    button.dataset.state = next;
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', `ウェイクワード入力モード：${LABELS[next][1]}`);
    label.textContent = LABELS[next][0];
    note.textContent = text;
    note.hidden = !text;
    onState?.(next);
    if (debug && next !== 'waiting') { debug.textContent = ''; debug.hidden = true; }
  }

  // Ends the session and releases the microphone, including one still being opened.
  function off(text = '', failed = false) {
    const dictating = state === 'dictating';
    session++;
    speech?.cancel();
    engine?.close();
    engine = null;
    show(failed ? 'error' : 'off', text);
    if (dictating) mic.stop();   // keeps what was already said
  }

  const fail = text => { off(text, true); remember(false); };

  async function listen(mine) {
    if (mine !== session) return;
    if (mic.active) return show('dictating');
    if (speech?.speaking) return show('speaking');   // resumed when the voice ends
    try {
      await engine.listen(() => wake(mine), text => { if (mine === session) fail(text); }, info => {
        if (mine !== session || !debug) return;
        const bars = '▁▂▃▄▅▆▇█'[Math.min(7, Math.floor((info.level ?? 0) * 8))];
        debug.textContent = `音量${bars} ${info.kind === 'result' ? '確定' : '認識中'}：${info.text || '（無音）'}${info.hit ? ' ✓一致' : ''}`;
        debug.hidden = false;
      });
    } catch (error) {
      if (mine === session) fail(error.message);
      return;
    }
    if (mine !== session) return;
    if (mic.active) { engine.pause(); return show('dictating'); }   // the mic button was pressed meanwhile
    if (speech?.speaking) { engine.pause(); return show('speaking'); }   // speech began while the engine was opening
    show('waiting');
  }

  function wake(mine) {
    if (mine !== session || state !== 'waiting') return;
    engine.pause();   // one user of the microphone at a time
    show('detected');
    fx?.cancelSend();   // a new call takes over from a message still waiting to be sent
    fx?.cue('start'); fx?.flash(); fx?.live('');
    later(() => {
      if (mine === session && state === 'detected') { acc = ''; continuing = false; heardAt = Date.now(); mic.start({ silenceMs, onHeard }); }
    }, startDelay);
  }

  async function on() {
    const reason = problem(win) || mic.reason;
    if (reason) return show('error', reason);
    const mine = ++session;
    show('starting');
    try {
      const created = await createEngine();
      if (mine !== session) return created.close();
      engine = created;
      await created.open();
      if (mine !== session) return;
      await created.load();
    } catch (error) {
      if (mine === session) fail(error.message);
      return;
    }
    if (mine !== session) return;
    remember(true);
    if (mic.active) { engine.pause(); return show('dictating'); }
    if (speech?.speaking) { engine.pause(); return show('speaking'); }
    await listen(mine);
  }

  // Wake word input mode sends the message by itself, so "is the sentence over?" matters: when the recognizer stops at a
  // breath in the middle of a sentence, listening continues (the composer keeps the words) until the ending says it is over.
  let acc = '', heardAt = 0, continuing = false;
  const sentenceLeft = text => (typeof silenceMs === 'function' ? silenceMs(text) : silenceMs) - (Date.now() - heardAt);
  const onHeard = (text, final) => { heardAt = Date.now(); fx?.live(text, final); };

  mic.subscribe((running, code, message, info = {}) => {
    if (!engine) return;
    const mine = session;
    if (!running && info.auto) {   // listening that this mode started has ended
      let heard = info.heard;
      if (autoSend && !code && heard?.trim()) {
        acc = heard;
        const left = sentenceLeft(heard);
        if (left > 100) {
          continuing = true;
          later(() => { if (mine === session && state === 'dictating' && !mic.active) mic.start({ silenceMs, idleMs: Math.min(left + 400, 4000), onHeard }); }, 150);
          return;
        }
      } else if (autoSend && continuing && !heard?.trim()) heard = acc;   // quiet since the last words: the sentence is over
      continuing = false; acc = '';
      if (code || !heard?.trim()) fx?.finish('');
      else { fx?.cue('end'); fx?.finish(heard, { immediate: autoSend }); }
    }
    if (running) {
      speech?.cancel();
      engine.pause();
      if (state !== 'starting') show('dictating');
      return;
    }
    if (FATAL.includes(code)) return fail(message);
    if (state === 'starting') return;
    // A short gap lets the recognition service give the microphone back.
    later(() => { if (mine === session && !mic.active) listen(mine); }, resumeDelay);
  });

  // The voice must not reach the wake word engine: stop listening while speaking, and resume a moment after it ends.
  speech?.subscribe(speaking => {
    if (!engine) return;
    const mine = session;
    if (speaking) {
      if (state === 'waiting' || state === 'detected') { engine.pause(); show('speaking'); }
      return;
    }
    if (state === 'speaking') later(() => { if (mine === session && state === 'speaking' && !speech.speaking && !mic.active) listen(mine); }, resumeDelay);
  });

  function leave() {
    if (!engine && state !== 'starting') return;
    fx?.finish('');
    off('画面を離れたため、対話モードをオフにしました。続けるには「対話」を押してください。');
    mic.cancel();
  }
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) leave(); });
  win.addEventListener('pagehide', leave);

  button.onclick = () => {
    fx?.prime();
    speech?.prime();
    if (['off', 'error'].includes(state)) return on();
    remember(false);
    off();
  };

  // Never resumes by itself after a reload: opening the microphone needs a press.
  show('off', wasOn() ? '前回は対話モードがオンでした。再開するには右上の「対話」を押してください。' : '');
  return { get state() { return state; }, get on() { return !['off', 'error'].includes(state); }, stop: () => { if (!['off', 'error'].includes(state)) { remember(false); off(); } } };
}
