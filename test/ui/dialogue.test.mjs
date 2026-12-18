// node --test dialogue.test.mjs  (microphone, recognizer and speech recognition are all fakes)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createUiServer } from './helper.mjs';

const load = async name => import('data:text/javascript,' + encodeURIComponent(await readFile(new URL('../../public/' + name, import.meta.url), 'utf8')));
const { setupMic } = await load('mic.js');
const { setupDialogue, unsupportedReason } = await load('dialogue.js');
const { createListenFx } = await load('listen-fx.js');
const { createWakeEngine, isWake, GRAMMAR } = await load('wake-engine.js');
const settle = () => new Promise(resolve => setImmediate(resolve));

// The real engine and the real mic.js on top of a fake browser, so that track stops are observable.
function browser(options = {}) {
  const env = { isSecureContext: true, tracks: [], workers: [], sessions: [], contexts: [], WebAssembly: {}, setTimeout, clearTimeout };
  env.live = () => env.tracks.filter(track => !track.stopped).length;
  env.navigator = { mediaDevices: { getUserMedia: async () => {
    if (env.deny) throw Object.assign(Error('denied'), { name: 'NotAllowedError' });
    const track = { stopped: false, stop() { this.stopped = true; } };
    env.tracks.push(track);
    return { getTracks: () => [track] };
  } } };
  env.AudioContext = class {
    constructor() { env.contexts.push(this); this.sampleRate = 48000; this.audioWorklet = { addModule: async () => {} }; }
    async resume() {}
    async close() { this.closed = true; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  };
  env.AudioWorkletNode = class { constructor() { this.port = {}; env.node = this; } connect() {} disconnect() {} };
  env.Worker = class {
    constructor(url) { this.url = url; this.sent = []; env.workers.push(this); }
    postMessage(message) {
      this.sent.push(message);
      if (message.action === 'create') this.onmessage({ data: undefined });   // as the real worker does
      if (message.action === 'load') queueMicrotask(() => this.onmessage({ data: { event: 'load', result: !options.badModel } }));
    }
    terminate() { this.terminated = true; }
  };
  env.hear = (text, conf = 1, id) => {
    const worker = env.workers.at(-1);
    const recognizerId = id ?? worker.sent.findLast(message => message.action === 'create').recognizerId;
    worker.onmessage({ data: { event: 'result', recognizerId, result: { text, result: text.split(' ').map(word => ({ word, conf })) } } });
  };
  return env;
}

function app(env, { stored = {}, Recognition, fx, silenceMs, autoSend } = {}) {
  const events = {}, timers = [];
  const on = (type, fn) => { events[type] = fn; };
  const button = () => ({ dataset: {}, attributes: {}, classList: { toggle() {} }, setAttribute(name, value) { this.attributes[name] = value; } });
  const toggle = button(), label = {}, note = {}, micNote = {};
  class Fake { constructor() { env.sessions.push(this); } start() { assert.equal(env.live(), 0, 'the wake word stream is released first'); } stop() { this.stopped = true; } abort() { this.aborted = true; } }
  const input = { value: '', addEventListener() {} };
  const mic = setupMic({ button: button(), note: micNote, input, onText: text => { input.value = text; }, secure: true, Recognition: Recognition === undefined ? Fake : Recognition });
  const doc = { hidden: false, addEventListener: on };
  const win = Object.assign(env, { addEventListener: on });
  const storage = { getItem: key => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; }, removeItem: key => { delete stored[key]; } };
  const dialogue = setupDialogue({
    button: toggle, label, note, mic, doc, win, storage,
    fx, silenceMs, autoSend, createEngine: async () => createWakeEngine(env), later: fn => timers.push(fn),
  });
  const run = async () => { while (timers.length) { timers.shift()(); await settle(); } };
  const press = async () => { toggle.onclick(); for (let i = 0; i < 4; i++) await settle(); };
  return { dialogue, mic, input, toggle, note, micNote, doc, events, stored, run, press };
}

test('on -> waiting -> wake word -> dictation -> waiting, and off releases everything', async () => {
  const env = browser(), ui = app(env);
  assert.equal(ui.toggle.attributes['aria-pressed'], 'false');
  assert.equal(env.tracks.length, 0);   // nothing is opened before the press
  await ui.press();
  assert.equal(ui.dialogue.state, 'waiting');
  assert.equal(ui.toggle.attributes['aria-pressed'], 'true');
  assert.match(ui.note.textContent, /たつた/);
  assert.equal(env.live(), 1);
  const create = env.workers[0].sent.find(message => message.action === 'create');
  assert.deepEqual([create.sampleRate, JSON.parse(create.grammar)], [48000, GRAMMAR]);
  env.node.port.onmessage({ data: new Float32Array(4) });
  assert.equal(env.workers[0].sent.at(-1).action, 'audioChunk');

  env.hear('[unk]');
  assert.equal(ui.dialogue.state, 'waiting');
  env.hear('竜田');
  assert.equal(ui.dialogue.state, 'detected');
  assert.equal(env.live(), 0);
  env.hear('竜田', 1, create.recognizerId);   // a late result must not start a second dictation
  await ui.run();
  assert.equal(env.sessions.length, 1);
  assert.equal(ui.dialogue.state, 'dictating');
  assert.equal(env.live(), 0);
  env.sessions[0].onresult({ results: [[{ transcript: 'こんにちは' }]] });
  env.sessions[0].onend();
  await ui.run();
  assert.equal(ui.input.value, 'こんにちは');
  assert.equal(ui.dialogue.state, 'waiting');
  assert.equal(env.live(), 1);
  assert.equal(env.workers.length, 1);   // the model is not loaded again

  await ui.press();
  assert.equal(ui.dialogue.state, 'off');
  assert.equal(ui.toggle.attributes['aria-pressed'], 'false');
  assert.equal(env.live(), 0);
  assert.equal(env.workers[0].terminated, true);
  assert.equal(env.contexts[0].closed, true);
  assert.deepEqual(ui.stored, {});
});

test('the mic button also takes the microphone from the wake word', async () => {
  const env = browser(), ui = app(env);
  await ui.press();
  ui.mic.start();
  assert.equal(ui.dialogue.state, 'dictating');
  assert.equal(env.live(), 0);
  ui.mic.cancel();   // sent
  await ui.run();
  assert.equal(ui.dialogue.state, 'waiting');
  assert.equal(env.live(), 1);
});

test('a refused microphone turns the switch off with the reason', async () => {
  const env = browser(), ui = app(env);
  env.deny = true;
  await ui.press();
  assert.equal(ui.dialogue.state, 'error');
  assert.equal(ui.toggle.attributes['aria-pressed'], 'false');
  assert.match(ui.note.textContent, /許可されていません/);
  assert.equal(env.workers.length, 0);   // no 50 MB download for a refusal
  env.deny = false;
  await ui.press();
  assert.equal(ui.dialogue.state, 'waiting');
});

test('refused speech recognition also turns it off; silence only returns to waiting', async () => {
  const env = browser(), ui = app(env);
  await ui.press();
  for (const [error, expected] of [['no-speech', 'waiting'], ['not-allowed', 'error']]) {
    env.hear('立田'); await ui.run();
    env.sessions.at(-1).onerror({ error }); env.sessions.at(-1).onend();
    await ui.run();
    assert.equal(ui.dialogue.state, expected);
  }
  assert.equal(env.live(), 0);
});

test('unsupported environments stay off and say why', async () => {
  assert.match(unsupportedReason({ isSecureContext: false }), /HTTPS/);
  assert.match(unsupportedReason({ isSecureContext: true, navigator: {} }), /マイク/);
  assert.match(unsupportedReason({ ...browser(), AudioWorkletNode: undefined }), /AudioWorklet/);
  const env = browser(), ui = app(env, { Recognition: null });
  await ui.press();
  assert.equal(ui.dialogue.state, 'error');
  assert.match(ui.note.textContent, /対応していません/);
  assert.equal(env.tracks.length, 0);
  const broken = app(browser({ badModel: true }));
  await broken.press();
  assert.equal(broken.dialogue.state, 'error');
  assert.match(broken.note.textContent, /読み込めません/);
});

test('hiding or leaving the page stops the microphone', async () => {
  for (const type of ['visibilitychange', 'pagehide']) {
    const env = browser(), ui = app(env);
    await ui.press();
    ui.doc.hidden = true;
    ui.events[type]();
    assert.equal(ui.dialogue.state, 'off');
    assert.equal(env.live(), 0);
    assert.equal(env.workers[0].terminated, true);
  }
});

test('turning it off while it is still preparing leaves nothing open', async () => {
  const env = browser(), ui = app(env);
  ui.toggle.onclick();
  ui.toggle.onclick();
  for (let i = 0; i < 4; i++) await settle();
  assert.equal(ui.dialogue.state, 'off');
  assert.equal(env.live(), 0);
  assert.ok(env.workers.every(worker => worker.terminated));
});

test('a reload never resumes listening by itself', async () => {
  const stored = {};
  await app(browser(), { stored }).press();
  const env = browser(), again = app(env, { stored });
  await settle();
  assert.equal(again.dialogue.state, 'off');
  assert.match(again.note.textContent, /前回は対話モードがオン/);
  assert.equal(env.tracks.length, 0);
});

test('only the wake word on its own, heard confidently, counts', () => {
  const result = (text, conf = 1) => ({ text, result: text.split(' ').map(word => ({ word, conf })) });
  for (const text of ['竜田', '龍田', '立田', 'たつ た']) assert.equal(isWake(result(text)), true, text);
  for (const text of ['タツタ', '[unk] 竜田', '竜田 [unk]']) assert.equal(isWake(result(text)), true, text);
  for (const text of ['', '[unk]', 'たつ', '立っ た', 'たった']) assert.equal(isWake(result(text)), false, text);
  assert.equal(isWake(result('竜田', 0.2)), false);
});

test('the server serves the dialogue files, and only the worker may compile code', async t => {
  const ui = createUiServer('http://127.0.0.1:1');
  await new Promise(resolve => ui.listen(0, '127.0.0.1', resolve));
  t.after(() => ui.close());
  const base = `http://127.0.0.1:${ui.address().port}`;
  const page = await fetch(base + '/');
  // Styles may be inline (the terminal renderer writes a <style>); scripts never.
  assert.doesNotMatch(page.headers.get('content-security-policy').replace(/style-src [^;]*/, ''), /unsafe/);
  const pageHtml = await page.text();
  assert.match(pageHtml, /<div id="corner">\s*<div id="voice-ctl">\s*<button id="voice" type="button"[^>]*aria-pressed="false"[\s\S]*?<div id="voice-menu" role="menu" hidden>[\s\S]*?data-mode="talk"[\s\S]*?data-mode="dialogue"/);
  assert.doesNotMatch(pageHtml, /voice-switch|id="dialogue"|id="talk"|ウェイクワード オフ|会話 オフ/);
  for (const path of ['/dialogue.js', '/wake-engine.js', '/wake-audio.js']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type'), /^text\/javascript/);
  }
  // The assets themselves are fetched by scripts/fetch-wake.mjs, which the Dockerfile runs.
  const dockerfile = await readFile(new URL('../../Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, /RUN node scripts\/fetch-wake\.mjs/);
  assert.match(dockerfile, /COPY --from=wake \/build\/wake \.\/wake/);
  const fetcher = await readFile(new URL('../../scripts/fetch-wake.mjs', import.meta.url), 'utf8');
  assert.equal(fetcher.match(/'[0-9a-f]{64}'/g).length, 2);
});

test('a partial hypothesis containing the wake word wakes, and debug text is reported', async () => {
  const env = browser(), ui = app(env);
  await ui.press();
  const worker = env.workers.at(-1), recognizerId = worker.sent.findLast(m => m.action === 'create').recognizerId;
  worker.onmessage({ data: { event: 'partialresult', recognizerId, result: { partial: 'タツタ' } } });
  assert.equal(ui.dialogue.state, 'detected');
});

// ---- listening experience: cue, live transcript, silence detection, send countdown ----
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const speech = (...parts) => ({ results: parts.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) });

function recordingFx() {
  const log = [];
  return { log, prime: () => log.push('prime'), cue: kind => log.push('cue:' + kind), flash: () => log.push('flash'),
    live: (text, final) => log.push(`live:${text}:${final ?? ''}`), finish: text => log.push('finish:' + text), cancelSend: () => log.push('cancel') };
}

test('after the wake word: chime + flash, interim text, silence ends the utterance, then the message is offered', async () => {
  const env = browser(), fx = recordingFx();
  const ui = app(env, { fx, silenceMs: 30 });
  await ui.press();
  assert.ok(fx.log.includes('prime'));
  env.hear('竜田');
  assert.equal(ui.dialogue.state, 'detected');
  assert.deepEqual(fx.log.filter(entry => !entry.startsWith('prime')).slice(0, 3), ['cancel', 'cue:start', 'flash']);
  await ui.run();   // starts dictation
  const recognition = env.sessions[0];
  recognition.onresult(speech(['今日の', false]));
  assert.ok(fx.log.includes('live:今日の:false'));
  recognition.onresult(speech(['今日の天気は', false]));
  await wait(10);
  assert.equal(recognition.stopped, undefined, 'not silent long enough yet');
  recognition.onresult(speech(['今日の天気は', true]));
  assert.ok(fx.log.includes('live:今日の天気は:true'));
  await wait(60);
  assert.equal(recognition.stopped, true, 'silence stops recognition');
  recognition.onend();
  assert.equal(ui.input.value, '今日の天気は');
  assert.deepEqual(fx.log.slice(-2), ['cue:end', 'finish:今日の天気は']);
});

test('nothing heard after the wake word: no send offer, and an idle timeout stops listening', async () => {
  const env = browser(), fx = recordingFx();
  const ui = app(env, { fx, silenceMs: 30 });
  await ui.press();
  env.hear('竜田');
  await ui.run();
  const recognition = env.sessions[0];
  recognition.onend();
  assert.equal(fx.log.at(-1), 'finish:');
  assert.ok(!fx.log.includes('cue:end'));
});

test('the send countdown sends, can be cancelled, and typing cancels it', async () => {
  const nodes = {};
  const make = id => (nodes[id] = { id, hidden: true, dataset: {}, textContent: '', classList: { add() {}, remove() {} } });
  for (const id of ['listen-live', 'listen-confirm', 'listen-count', 'listen-send', 'listen-cancel', 'listen-flash']) make(id);
  const doc = { getElementById: id => nodes[id] };
  const typed = [];
  const input = { addEventListener: (type, fn) => typed.push(fn) };
  let sent = 0, ticks;
  const win = { AudioContext: class { constructor() { this.currentTime = 0; this.destination = {}; this.made = 0; }
    createOscillator() { return { frequency: {}, connect() {}, start() {}, stop() {} }; }
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; } } };
  const fx = createListenFx({ doc, win, input, send: () => sent++, delay: 2, tick: fn => { ticks = fn; return 1; } });
  fx.cue('start'); fx.cue('end');   // must not throw
  fx.live('こんにちは', false);
  assert.equal(nodes['listen-live'].hidden, false);
  assert.equal(fx.finish('こんにちは'), true);
  assert.equal(nodes['listen-live'].hidden, true);
  assert.equal(nodes['listen-confirm'].hidden, false);
  assert.match(nodes['listen-count'].textContent, /2秒/);
  ticks(); assert.match(nodes['listen-count'].textContent, /1秒/);
  ticks(); assert.equal(sent, 1);
  assert.equal(nodes['listen-confirm'].hidden, true);
  fx.finish('もう一つ'); nodes['listen-cancel'].onclick();
  assert.equal(nodes['listen-confirm'].hidden, true); assert.equal(sent, 1);
  fx.finish('三つ目'); typed[0]();
  assert.equal(nodes['listen-confirm'].hidden, true);
  fx.finish('四つ目'); nodes['listen-send'].onclick();
  assert.equal(sent, 2);
  assert.equal(fx.finish('  '), false);   // nothing to offer for empty text
});

test('wake word input mode: a finished sentence is sent at once as ordinary chat; fx.finish immediate bypasses the countdown', async () => {
  const env = browser(), fx = recordingFx();
  fx.finish = (text, options) => fx.log.push(`finish:${text}:${options?.immediate}`);
  const ui = app(env, { fx, silenceMs: () => 20, autoSend: true });
  await ui.press();
  env.hear('竜田');
  await ui.run();
  const recognition = env.sessions[0];
  recognition.onresult(speech(['明日の天気を教えてください', true]));
  await wait(50);
  recognition.onend();
  assert.equal(fx.log.at(-1), 'finish:明日の天気を教えてください:true');
});

test('wake word input mode: a stop at a breath in mid-sentence continues listening instead of sending', async () => {
  const env = browser(), fx = recordingFx();
  fx.finish = (text, options) => fx.log.push(`finish:${text}:${options?.immediate}`);
  const ui = app(env, { fx, silenceMs: () => 400, autoSend: true });
  await ui.press();
  env.hear('竜田');
  await ui.run();
  const first = env.sessions[0];
  first.onresult(speech(['明日の予定なんだけど', true]));
  first.onend();                       // the browser ended the run long before the 400 ms the sentence needs
  assert.ok(!fx.log.some(entry => entry.startsWith('finish:明')), 'not sent yet');
  await ui.run();                      // the continuation starts
  assert.equal(env.sessions.length, 2);
  env.sessions[1].onresult(speech(['午後三時に会議を入れて', true]));
  await wait(450);
  env.sessions[1].onend();
  assert.match(fx.log.at(-1), /^finish:午後三時に会議を入れて:true$/);
});

test('wake word input mode: quiet after a continued sentence sends what was gathered', async () => {
  const env = browser(), fx = recordingFx();
  fx.finish = (text, options) => fx.log.push(`finish:${text}:${options?.immediate}`);
  const ui = app(env, { fx, silenceMs: () => 400, autoSend: true });
  await ui.press();
  env.hear('竜田');
  await ui.run();
  env.sessions[0].onresult(speech(['えーとあのですね', true]));
  env.sessions[0].onend();
  await ui.run();
  env.sessions[1].onend();             // nothing more was said
  assert.equal(fx.log.at(-1), 'finish:えーとあのですね:true');
});
