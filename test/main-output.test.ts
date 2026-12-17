import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMainOutput } from '../src/chat.ts';

test('pure and fenced JSON', () => {
  assert.equal(parseMainOutput('{"message":"hi","toolCalls":[]}').message, 'hi');
  assert.equal(parseMainOutput('```json\n{"message":"hi","toolCalls":[]}\n```').message, 'hi');
});
test('JSON embedded in prose', () => {
  const r = parseMainOutput('結果です。\n{"message":"a } b","toolCalls":[]}\n以上');
  assert.equal(r.message, 'a } b');
});
test('plain text becomes the reply', () => {
  const r = parseMainOutput('山田さんの最新ポストは「こんにちは」です。');
  assert.deepEqual(r, { message: '山田さんの最新ポストは「こんにちは」です。', toolCalls: [] });
});
test('raw newlines inside message are rescued', () => {
  const r = parseMainOutput('{"message":"1行目\n2行目\tタブ","toolCalls":[]}');
  assert.equal(r.message, '1行目\n2行目\tタブ');
  assert.deepEqual(r.toolCalls, []);
});
test('unescaped quotes inside message are rescued', () => {
  const r = parseMainOutput('{"message":"彼は"はい"と言った","toolCalls":[]}');
  assert.equal(r.message, '彼は"はい"と言った');
});
test('fenced broken JSON keeps message', () => {
  const r = parseMainOutput('```json\n{"message":"a\nb "q" c","toolCalls":[]}\n```');
  assert.equal(r.message, 'a\nb "q" c');
});
test('truncated JSON still surfaces the message', () => {
  assert.equal(parseMainOutput('{"message":"x","toolCalls":[').message, 'x');
  assert.equal(parseMainOutput('{"message":"途中で切れた\n文章').message, '途中で切れた\n文章');
});
test('broken JSON without message still errors', () => {
  assert.throws(() => parseMainOutput('{"foo":"x","toolCalls":['), /JSONが壊れています/);
});
