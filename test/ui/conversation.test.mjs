// node --test conversation.test.mjs  (conversation mode, barge-in VAD and context-aware end of utterance; all browser parts are fakes)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const load = async name => import('data:text/javascript,' + encodeURIComponent(await readFile(new URL('../../public/' + name, import.meta.url), 'utf8')));
const { setupMic } = await load('mic.js');
const { endpointDelay, WAIT, asksQuestion, contextualEndpoint } = await load('endpoint.js');
const settle = () => new Promise(resolve => setImmediate(resolve));
// conversation.js imports ./vad.js: serve it through a data URL too
const vadSource = await readFile(new URL('../../public/vad.js', import.meta.url), 'utf8');
const convSource = (await readFile(new URL('../../public/conversation.js', import.meta.url), 'utf8'))
  .replace("from './vad.js'", `from ${JSON.stringify('data:text/javascript,' + encodeURIComponent(vadSource))}`);
const { setupConversation } = await import('data:text/javascript,' + encodeURIComponent(convSource));
const { createVad } = await import('data:text/javascript,' + encodeURIComponent(vadSource));

// ---- end of utterance ----
test('context: a short answer to a question is complete at once; numerals and open quotes are not', () => {
  assert.equal(endpointDelay('はい', WAIT, { question: true }), WAIT.min);
  assert.equal(endpointDelay('お願いします', WAIT, { question: true }), WAIT.min);
  assert.ok(endpointDelay('はい', WAIT, {}) > WAIT.min, 'without a question it waits longer');
  assert.equal(endpointDelay('はい、それと', WAIT, { question: true }), WAIT.long);
  assert.equal(endpointDelay('明日の会議は午後3', WAIT), WAIT.long);
  assert.equal(endpointDelay('彼は「明日行く', WAIT), WAIT.long);
  assert.equal(endpointDelay('明日の天気を教えてください', WAIT), WAIT.short);
});
test('context: a long monologue is cut sooner; always inside bounds', () => {
  assert.ok(endpointDelay('それで予定なんだけど', WAIT, { ms: 30000 }) < WAIT.long);
  for (const t of ['', 'あ', 'はい', '今日は3', 'えーと、', '明日の天気を教えてください']) for (const ctx of [{}, { question: true }, { ms: 40000 }]) {
    const ms = endpointDelay(t, WAIT, ctx);
    assert.ok(ms >= WAIT.min && ms <= WAIT.max, `${t} ${JSON.stringify(ctx)} ${ms}`);
  }
});
test('asksQuestion and contextualEndpoint', () => {
  assert.ok(asksQuestion('予定を入れますか？'));
  assert.ok(asksQuestion('どちらにしますか。'));
  assert.ok(!asksQuestion('登録しました。'));
  let q = true;
  const fn = contextualEndpoint(() => ({ question: q }));
  assert.equal(fn('はい'), WAIT.min);
  q = false;
  assert.ok(fn('はい') > WAIT.min);
});

// ---- voice activity ----
test('vad: learns the floor, ignores clicks and steady echo, fires once on a sustained voice', () => {
  const vad = createVad();
  let t = 0, fired = 0;
  const run = (level, ms) => { for (const end = t + ms; t < end; t += 40) if (vad.feed(level, t)) fired++; };
  run(0.02, 500);      // echo residue / room noise: learnt as the floor
  run(0.02, 2000);     // steady: never fires
  assert.equal(fired, 0);
  run(0.2, 80); run(0.02, 400); run(0.2, 80); run(0.02, 400);   // two clicks
  assert.equal(fired, 0);
  run(0.2, 600);       // voice
  assert.equal(fired, 1);
  run(0.2, 600);
  assert.equal(fired, 1, 'fires once');
});
test('vad: a loud steady speaker echo that is part of the floor does not fire', () => {
  const vad = createVad();
  let fired = 0;
  for (let t = 0; t < 4000; t += 40) if (vad.feed(0.06, t)) fired++;
  assert.equal(fired, 0);
});

// ---- conversation mode ----
const created = [];
after(() => created.forEach(u => u.talk.stop()));   // recognition timers must not keep the runner alive
function setup({ Recognition, canOpenVoice = true } = {}) {
  const timers = new Map(); let nextTimer = 1, clock = 100000;
  const later = (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, at: clock + ms }); return id; };
  const cancelLater = id => timers.delete(id);
  const advance = async ms => {
    const end = clock + ms;
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); clock = Math.max(clock, due[1].at); due[1].fn(); await settle();
    }
    clock = end;
  };
  const recs = [];
  class Rec { constructor() { recs.push(this); } start() { this.running = true; } stop() { this.onend?.(); } abort() { this.running = false; } }
  const btn = () => ({ dataset: {}, attributes: {}, classList: { toggle() {} }, setAttribute(n, v) { this.attributes[n] = v; }, disabled: false });
  const input = { value: '', addEventListener() {} };
  const mic = setupMic({ button: btn(), note: {}, input, onText: t => { input.value = t; }, secure: true, Recognition: Recognition ?? Rec, maxLength: 20000 });
  const speechListeners = [];
  const speech = { speaking: false, cancels: 0, subscribe: fn => speechListeners.push(fn), cancel() { this.cancels++; this.set(false); }, prime() {},
    set(v) { if (this.speaking !== v) { this.speaking = v; speechListeners.forEach(fn => fn(v)); } } };
  const sent = [], voices = [];
  const button = btn(), label = {}, note = {}, events = {};
  const talk = setupConversation({
    button, label, note, mic, speech, input, later, cancelLater, now: () => clock,
    send: () => { sent.push(input.value); input.value = ''; },
    openVoice: async opts => {
      if (!canOpenVoice) throw new Error('no mic');
      const v = { opts, closed: false, close() { this.closed = true; } };
      voices.push(v); return v;
    },
    endpoint: (text, extra) => endpointDelay(text, WAIT, extra),
    doc: { hidden: false, addEventListener: (t, f) => { events[t] = f; } }, win: { isSecureContext: true, addEventListener: (t, f) => { events[t] = f; } },
    restartDelay: 10, resumeDelay: 500,
  });
  const say = (text, final = false) => { const r = recs.at(-1); r.onresult({ results: [Object.assign([{ transcript: text }], { isFinal: final })] }); };
  created.push({ talk });
  return { talk, mic, input, speech, sent, voices, recs, button, label, note, advance, say, events, press: async () => { button.onclick(); await settle(); } };
}

test('no wake word: one press starts listening, speech is sent when the sentence ends, then listening continues', async () => {
  const u = setup();
  assert.equal(u.recs.length, 0);
  await u.press();
  assert.equal(u.talk.state, 'listening');
  assert.equal(u.recs.length, 1);
  u.say('明日の天気を教えてください');
  assert.equal(u.talk.state, 'hearing');
  await u.advance(WAIT.short + 50);        // the silence passes (mic.js would stop the run now)
  u.mic.stop();
  await u.advance(1000);
  assert.deepEqual(u.sent, ['明日の天気を教えてください']);
  assert.ok(u.recs.length >= 2, 'listening again');
  assert.ok(u.recs.at(-1).running);
  assert.equal(u.talk.state, 'listening');
});

test('a breath mid-sentence does not split the message: the recognizer restarts and the words are joined', async () => {
  const u = setup();
  await u.press();
  u.say('明日の予定なんだけど');           // ends in "けど": the speaker is not finished
  u.recs.at(-1).onend();                    // the browser stopped at the pause
  await u.advance(300);
  assert.deepEqual(u.sent, [], 'not sent yet');
  assert.equal(u.recs.length, 2, 'continues listening');
  u.say('午後三時から会議を入れてください。');
  await u.advance(WAIT.short + 100);
  u.mic.stop();
  await u.advance(1000);
  assert.equal(u.sent.length, 1);
  assert.match(u.sent[0], /^明日の予定なんだけど午後三時から会議を入れてください。$/);
});

test('barge-in: while a reply is read the recognizer is released, and a voice stops the reading and is heard at once', async () => {
  const u = setup();
  await u.press();
  u.speech.set(true);                       // a reply starts
  await settle(); await settle();
  assert.equal(u.talk.state, 'speaking');
  assert.equal(u.mic.active, false, 'the recognizer must not hear Tatsuta');
  assert.equal(u.voices.length, 1);
  const before = u.recs.length;
  u.voices[0].opts.onVoice();               // the user starts talking
  assert.equal(u.speech.cancels, 1);
  assert.equal(u.speech.speaking, false);
  await u.advance(50);
  assert.ok(u.recs.length > before, 'listening starts without waiting for the usual quiet gap');
  assert.equal(u.talk.state, 'listening');
});

test('when a reply ends by itself, listening resumes after a short quiet gap and the voice watcher is closed', async () => {
  const u = setup();
  await u.press();
  u.speech.set(true); await settle(); await settle();
  const before = u.recs.length;
  u.speech.set(false);
  assert.ok(u.voices[0].closed);
  await u.advance(300);
  assert.equal(u.recs.length, before, 'still quiet');
  await u.advance(400);
  assert.ok(u.recs.length > before);
});

test('replies are skipped only while the user is talking; keeps listening while a message is being answered', async () => {
  const u = setup();
  await u.press();
  assert.equal(u.talk.canSpeak(), true);
  u.say('ちょっと待って');
  assert.equal(u.talk.canSpeak(), false);
  await u.advance(WAIT.normal + 100);
  u.mic.stop();
  await u.advance(3000);
  assert.deepEqual(u.sent, ['ちょっと待って']);
  assert.equal(u.talk.canSpeak(), true, 'sent and quiet: a reply may be read');
});

test('without a microphone for barge-in, reading still works and says how to stop it', async () => {
  const u = setup({ canOpenVoice: false });
  await u.press();
  u.speech.set(true); await settle(); await settle();
  assert.equal(u.talk.state, 'speaking');
  assert.match(u.note.textContent, /割り込みの検出は使えません/);
});

test('off releases everything; a denied microphone ends in an error; leaving the page turns it off', async () => {
  const u = setup();
  await u.press();
  u.say('こんにちは');
  await u.press();                          // off
  assert.equal(u.talk.state, 'off');
  assert.equal(u.mic.active, false);
  assert.equal(u.button.attributes['aria-pressed'], 'false');

  const d = setup();
  await d.press();
  d.recs.at(-1).onerror({ error: 'not-allowed' });
  d.recs.at(-1).onend();
  assert.equal(d.talk.state, 'error');
  assert.match(d.note.textContent, /許可/);

  const l = setup();
  await l.press();
  l.events.pagehide();
  assert.equal(l.talk.state, 'off');
  assert.match(l.note.textContent, /画面を離れた/);
});

test('repeated recognition failures stop the mode instead of looping forever', async () => {
  const u = setup();
  await u.press();
  for (let i = 0; i < 4 && u.talk.on; i++) {
    u.recs.at(-1).onerror({ error: 'network' });
    u.recs.at(-1).onend();
    await u.advance(5000);
  }
  assert.equal(u.talk.state, 'error');
});

test('both modes are wired in the page and are exclusive', async () => {
  const html = await readFile(new URL('../../public/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /id="talk"|id="dialogue"|voice-switch|ウェイクワード オフ|会話 オフ/);   // old buttons are gone from the DOM
  const app = await readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /exclusive\(\(\) => talkMode\)/);
  assert.match(app, /exclusive\(\(\) => dialogueMode\)/);
  assert.match(app, /autoSend: true/);
});

test('the server serves the conversation files', async t => {
  const { createUiServer } = await import('./helper.mjs');
  const ui = createUiServer('http://127.0.0.1:1');
  await new Promise(resolve => ui.listen(0, '127.0.0.1', resolve));
  t.after(() => ui.close());
  for (const path of ['/conversation.js', '/vad.js', '/endpoint.js']) {
    const response = await fetch(`http://127.0.0.1:${ui.address().port}${path}`);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type'), /^text\/javascript/);
  }
});
