// node --test tts.test.mjs  (speechSynthesis and the wake engine are fakes)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const load = async name => import('data:text/javascript,' + encodeURIComponent(await readFile(new URL('../../public/' + name, import.meta.url), 'utf8')));
const { createTts, speakable, chunks, pickVoice } = await load('tts.js');
const { setupDialogue } = await load('dialogue.js');
const settle = () => new Promise(resolve => setImmediate(resolve));

const voices = [
  { name: 'English', lang: 'en-US', voiceURI: 'en' },
  { name: 'Kyoko', lang: 'ja-JP', voiceURI: 'kyoko', localService: true },
  { name: 'Other ja', lang: 'ja_JP', voiceURI: 'plain' },
];
function fakeSynth() {
  const synth = { spoken: [], cancels: 0, getVoices: () => voices,
    speak(u) { this.spoken.push(u); }, cancel() { this.cancels++; this.spoken = []; } };
  return synth;
}
class Utt { constructor(text) { this.text = text; } }

test('markdown, code and links are not read out; long text is capped', () => {
  assert.equal(speakable('## 見出し\n- **太字**です\n```js\nconst a=1\n```\n詳細は https://example.com/x を見て'), '見出し\n太字です\n。コードは省略します。\n詳細は リンク を見て');
  assert.ok(speakable('あ。'.repeat(2000)).length <= 1500);
  assert.equal(speakable(''), '');
});

test('chunks keep sentences together and respect the size', () => {
  const parts = chunks('一つ目です。二つ目です。' + 'あ'.repeat(250), 50);
  assert.ok(parts.every(p => p.length <= 50));
  assert.equal(parts.join(''), '一つ目です。二つ目です。' + 'あ'.repeat(250));
});

test('a Japanese voice is chosen: the wanted one, else the best; never an English one', () => {
  assert.equal(pickVoice(voices).voiceURI, 'kyoko');
  assert.equal(pickVoice(voices, 'plain').voiceURI, 'plain');
  assert.equal(pickVoice(voices, 'en').voiceURI, 'kyoko');
  assert.equal(pickVoice([voices[0]]), null);
});

test('speak sets voice, rate and language; speaking flips when the last chunk ends', () => {
  const synth = fakeSynth();
  const tts = createTts({ synth, Utterance: Utt, prefs: () => ({ ttsVoice: '', ttsRate: 1.25 }) });
  const seen = [];
  tts.subscribe(v => seen.push(v));
  assert.equal(tts.speak('こんにちは。' + 'い'.repeat(300)), true);
  assert.ok(synth.spoken.length >= 2);
  assert.deepEqual([synth.spoken[0].voice.voiceURI, synth.spoken[0].rate, synth.spoken[0].lang], ['kyoko', 1.25, 'ja-JP']);
  assert.equal(tts.speaking, true);
  const all = [...synth.spoken];
  all.slice(0, -1).forEach(u => u.onend());
  assert.equal(tts.speaking, true);
  all.at(-1).onend();
  assert.equal(tts.speaking, false);
  assert.deepEqual(seen, [true, false]);
});

test('cancel and error stop speaking; stale ends are ignored', () => {
  const synth = fakeSynth(), tts = createTts({ synth, Utterance: Utt });
  tts.speak('はじめ。');
  const old = synth.spoken[0];
  tts.speak('つぎ。');   // replaces
  old.onend();           // late event from the cancelled one
  assert.equal(tts.speaking, true);
  tts.cancel();
  assert.equal(tts.speaking, false);
  tts.speak('エラー。');
  synth.spoken[0].onerror({});
  assert.equal(tts.speaking, false);
  assert.equal(createTts({ synth: undefined, Utterance: undefined }).speak('x'), false);
});

// Dialogue mode against a fake engine: it must not listen while speech plays.
function dialogue() {
  const synth = fakeSynth(), tts = createTts({ synth, Utterance: Utt });
  const engine = { log: [], async open() {}, async load() {}, close() { this.log.push('close'); }, pause() { this.log.push('pause'); },
    async listen(onWake) { this.log.push('listen'); this.wake = onWake; } };
  const button = { dataset: {}, setAttribute() {} }, label = {}, note = {};
  const timers = [];
  const mic = { active: false, reason: '', subscribe() {}, start() {}, stop() {}, cancel() {} };
  const events = {};
  const d = setupDialogue({
    button, label, note, mic, speech: tts, problem: () => '', later: fn => timers.push(fn),
    createEngine: async () => engine, doc: { hidden: false, addEventListener() {} }, win: { addEventListener() {} },
    storage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  const run = async () => { while (timers.length) { timers.shift()(); await settle(); } };
  return { d, engine, tts, synth, button, run };
}

test('dialogue mode stops listening while speaking and resumes afterwards; wake is ignored meanwhile', async () => {
  const { d, engine, tts, synth, button, run } = dialogue();
  button.onclick(); for (let i = 0; i < 4; i++) await settle();
  assert.equal(d.state, 'waiting');
  tts.speak('お答えです。');
  assert.equal(d.state, 'speaking');
  assert.equal(engine.log.at(-1), 'pause');
  engine.wake();   // the voice was mistaken for the wake word
  assert.equal(d.state, 'speaking');
  const listens = engine.log.filter(x => x === 'listen').length;
  synth.spoken[0].onend();
  assert.equal(d.state, 'speaking');   // not at once: a short gap lets the echo die out
  await run();
  assert.equal(d.state, 'waiting');
  assert.equal(engine.log.filter(x => x === 'listen').length, listens + 1);
});

test('turning dialogue off stops the voice', async () => {
  const { d, tts, button } = dialogue();
  button.onclick(); for (let i = 0; i < 4; i++) await settle();
  tts.speak('お答えです。');
  button.onclick();
  assert.equal(d.state, 'off');
  assert.equal(tts.speaking, false);
});
