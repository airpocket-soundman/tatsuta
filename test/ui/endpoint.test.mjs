// node --test endpoint.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setupMic } from '../../public/mic.js';

const { endpointDelay, WAIT } = await import('data:text/javascript,' + encodeURIComponent(await readFile(new URL('../../public/endpoint.js', import.meta.url), 'utf8')));

test('finished sentence endings wait the short time', () => {
  for (const t of ['明日の天気を教えてください', '今何時ですか', 'メールを確認して', 'ありがとうございます', 'これは何？', '予定を入れたい']) {
    assert.equal(endpointDelay(t), WAIT.short, t);
  }
});
test('connectives and fillers wait the long time', () => {
  for (const t of ['明日の予定なんだけど', 'えーと', '天気を調べたくて', 'あのー', '昨日さ、', '会議があるので', 'それで']) {
    assert.equal(endpointDelay(t), WAIT.long, t);
  }
});
test('ambiguous or empty text uses the normal wait; always within bounds', () => {
  assert.equal(endpointDelay(''), WAIT.normal);
  assert.equal(endpointDelay('明日の天気予報'), WAIT.normal);
  for (const t of ['', 'あ', 'えーと、', '東京タワーの高さ']) {
    const ms = endpointDelay(t);
    assert.ok(ms >= WAIT.min && ms <= WAIT.max);
  }
});
test('mic.js: a function silenceMs is evaluated per result, and numbers still work', async () => {
  const seen = [];
  let rec;
  class R { constructor() { rec = this; } start() {} stop() { this.onend?.(); } abort() {} }
  const el = () => ({ classList: { toggle() {} }, setAttribute() {}, addEventListener() {}, textContent: '', hidden: false, value: '' });
  const mic = setupMic({ button: el(), note: el(), input: el(), onText() {}, Recognition: R, secure: true });
  mic.start({ silenceMs: t => (seen.push(t), 20), onHeard() {} });
  rec.onresult({ results: [[{ transcript: 'えーと' }]] });
  assert.deepEqual(seen, ['えーと']);
  await new Promise(r => setTimeout(r, 60));
  assert.equal(mic.active, false);   // auto stop fired after the computed wait
});
