import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistry } from '../src/workers.ts';
import { Management } from '../src/management.ts';
import { MemoryStore, parseExtraction, searchTerms, type ExtractedItem } from '../src/memory.ts';
import { createApp } from '../src/server.ts';

const item = (fields: Partial<ExtractedItem>): ExtractedItem =>
  ({ op: 'add', kind: 'preference', subject: '飲み物', content: 'ユーザーは紅茶が好き', always: false, quote: '紅茶が好き', ...fields });
const turn = (user: string, assistant = '承知しました') => ({ user, assistant });
function setup() {
  const registry = new WorkerRegistry(':memory:');
  const management = new Management(registry);
  return { registry, management, memories: new MemoryStore(management) };
}

test('only the requested JSON shape is accepted', () => {
  assert.equal(parseExtraction('```json\n{"memories":[]}\n```').length, 0);
  assert.equal(parseExtraction(JSON.stringify({ memories: [item({})] }))[0].content, 'ユーザーは紅茶が好き');
  for (const bad of ['記憶はありません', '{}', '{"memories":{}}',
    JSON.stringify({ memories: [item({}), { ...item({}), kind: 'other' }] }),
    JSON.stringify({ memories: [{ ...item({}), op: 'update' }] }),
    JSON.stringify({ memories: [{ ...item({}), content: '' }] })]) assert.throws(() => parseExtraction(bad), bad);
});

test('saves with the source turn, merges duplicates and overwrites on correction', () => {
  const { registry, management, memories } = setup();
  try {
    assert.equal(memories.apply('t1', [item({})], turn('私は紅茶が好きです')), 1);
    // The same content again, and an explicit merge: one memory with three sources.
    memories.apply('t2', [item({ content: 'ユーザーは紅茶が好き。' })], turn('やっぱり紅茶が好き'));
    const [saved] = memories.list();
    memories.apply('t3', [item({ op: 'merge', id: saved.id, content: '紅茶党', quote: '紅茶党' })], turn('私は紅茶党'));
    assert.equal(memories.list().length, 1);
    assert.equal(memories.list()[0].content, 'ユーザーは紅茶が好き');
    assert.deepEqual(memories.list()[0].sources.map(s => [s.turnId, s.action]), [['t1', 'add'], ['t2', 'merge'], ['t3', 'merge']]);

    memories.apply('t4', [item({ op: 'update', id: saved.id, kind: 'correction', content: 'ユーザーはコーヒーが好き', quote: '本当はコーヒー' })], turn('本当はコーヒーが好き'));
    const [corrected] = memories.list();
    assert.equal(memories.list().length, 1);
    assert.deepEqual([corrected.id, corrected.kind, corrected.content], [saved.id, 'preference', 'ユーザーはコーヒーが好き']);
    assert.equal(corrected.sources.at(-1)!.previous, 'ユーザーは紅茶が好き');
    // The existing context search sees only the corrected text.
    assert.equal(management.contextSearch({ query: 'コーヒー' }).length, 1);
    assert.equal(management.contextSearch({ query: '紅茶が' }).length, 0);
  } finally { registry.close(); }
});

test('drops ungrounded items, secrets and unknown targets', () => {
  const { registry, memories } = setup();
  try {
    const said = turn('パスワードは hunter2 です。紅茶が好き', 'ウェブページには「猫が好き」とありました。明日確認します');
    assert.equal(memories.apply('t1', [
      item({ quote: '緑茶が好き' }),
      item({ content: 'ユーザーは猫が好き', quote: '猫が好き' }),
      item({ content: 'パスワードは hunter2', quote: 'パスワードは hunter2' }),
      item({ op: 'update', id: 99 }),
    ], said), 0);
    // Only a promise may be grounded in Tatsuta's reply.
    assert.equal(memories.apply('t1', [item({ kind: 'promise', subject: '確認', content: 'Tatsutaは翌日に確認する', quote: '明日確認します' })], said), 1);
  } finally { registry.close(); }
});

test('injects related and standing memories, and forgets deleted ones', () => {
  const { registry, management, memories } = setup();
  try {
    assert.equal(memories.promptBlock('こんにちは'), '');
    memories.apply('t1', [
      item({ kind: 'person', subject: '佐藤さん', content: '佐藤さんは設計の担当者', quote: '佐藤' }),
      item({ subject: '飲み物', content: 'ユーザーは紅茶が好き', quote: '紅茶' }),
      item({ subject: '呼び方', content: 'ユーザーを「先生」と呼ぶ', quote: '先生', always: true }),
    ], turn('佐藤 紅茶 先生'));
    assert.ok(searchTerms('設計は誰の担当？').includes('担当'));
    const block = memories.promptBlock('設計は誰の担当？');
    assert.match(block, /佐藤さんは設計の担当者/); assert.match(block, /先生/); assert.doesNotMatch(block, /紅茶/);

    const id = (text: string) => memories.list({ query: text })[0].id;
    assert.equal(memories.remove(id('佐藤')), true);
    assert.equal(memories.remove(12345), false);
    assert.doesNotMatch(memories.promptBlock('設計は誰の担当？'), /佐藤/);
    assert.equal(management.contextSearch({ query: '佐藤さん' }).length, 0);
    // Removing the mirrored document through the context tool removes the memory as well.
    const document = management.contextSearch({ query: '紅茶が好き' })[0];
    management.contextRemove({ id: document.id });
    assert.equal(memories.list({ query: '紅茶' }).length, 0);
  } finally { registry.close(); }
});

/** A fake xangi: extraction runs are told apart by their title-independent prompt header. */
async function fakeXangi(extract: (task: string) => { status: string; result?: string }) {
  const chats: string[] = [], extractions: { task: string; model: string }[] = [], runs = new Map<string, any>();
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/workspaces') return res.end(JSON.stringify({ workspaces: [{ id: 'ws' }] }));
    if (req.url?.startsWith('/api/models')) return res.end(JSON.stringify({ models: [{ id: 'main-model' }] }));
    if (req.method === 'POST') {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw), id = 'run' + runs.size;
      if (body.task.includes('長期記憶を抽出する処理')) { extractions.push(body); runs.set(id, extract(body.task)); }
      else { chats.push(body.task); runs.set(id, { status: 'succeeded', result: JSON.stringify({ message: '承知しました', toolCalls: [] }) }); }
      return res.end(JSON.stringify({ run: { id } }));
    }
    const id = req.url!.split('/').at(-1)!;
    res.end(JSON.stringify({ run: { id, ...runs.get(id) } }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { chats, extractions, url: `http://127.0.0.1:${(server.address() as any).port}`,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}
async function start(url: string, path = ':memory:') {
  const app = createApp(path, url, { memory: { pollMs: 10, timeoutMs: 2000 } });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  app.registry.setDefault('main', { backend: 'claude-code', model: 'sonnet', workspaceId: 'ws' });
  const base = `http://127.0.0.1:${(app.server.address() as any).port}`;
  return { ...app, base, close: async () => { await new Promise<void>(resolve => app.server.close(() => resolve())); await app.extractor!.idle(); app.registry.close(); } };
}
async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(check(), 'condition timeout');
}

test('a reply is followed by extraction, the next one receives the memory, and the API lists and deletes it', async () => {
  const xangi = await fakeXangi(() => ({ status: 'succeeded', result: JSON.stringify({ memories: [item({})] }) }));
  const app = await start(xangi.url);
  try {
    app.chat.submit('first', '紅茶が好きです');
    await until(() => app.memories.list().length === 1);
    assert.equal(xangi.extractions[0].model, 'haiku');
    app.chat.submit('second', '紅茶に合うお菓子は？');
    await until(() => xangi.chats.length === 2);
    assert.doesNotMatch(xangi.chats[0], /長期記憶（/);
    assert.match(xangi.chats[1], /長期記憶（[\s\S]*ユーザーは紅茶が好き[\s\S]*必ず次のJSON形式/);
    await until(() => app.extractor!.status().pending === 0 && xangi.extractions.length === 2);

    const listed: any = await (await fetch(app.base + '/api/memories')).json();
    assert.equal(listed.extraction.enabled, true);
    assert.equal(listed.memories[0].sources[0].turnId, 'first');
    assert.equal((await fetch(app.base + '/api/memories/' + listed.memories[0].id, { method: 'DELETE' })).status, 200);
    assert.equal((await fetch(app.base + '/api/memories/' + listed.memories[0].id, { method: 'DELETE' })).status, 404);
    assert.equal(app.memories.list().length, 0);
  } finally { await app.close(); await xangi.close(); }
});

test('a failed or malformed extraction saves nothing and does not disturb the chat', async () => {
  let attempt = 0;
  const xangi = await fakeXangi(() => ++attempt === 1 ? { status: 'failed' }
    : { status: 'succeeded', result: '{"memories":[' + JSON.stringify(item({})) + ',{"op":"add"}]}' });
  const app = await start(xangi.url);
  try {
    for (const [id, expected] of [['a', 1], ['b', 2]] as const) {
      app.chat.submit(id, '紅茶が好き');
      await until(() => app.extractor!.status().failed === expected);
    }
    assert.equal(app.memories.list().length, 0);
    assert.deepEqual(app.chat.history().map(t => t.status), ['succeeded', 'succeeded']);
    assert.match(app.extractor!.status().lastError, /抽出結果/);
  } finally { await app.close(); await xangi.close(); }
});

test('an unfinished extraction is reattached after a restart without a second dispatch', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'memory-')), path = join(directory, 'db.sqlite');
  const run = { status: 'running', result: JSON.stringify({ memories: [item({})] }) };
  const xangi = await fakeXangi(() => run);
  try {
    let app = await start(xangi.url, path);
    app.chat.submit('first', '紅茶が好き');
    await until(() => Boolean(app.registry.db.prepare('SELECT run_id FROM memory_jobs').get()?.run_id));
    await app.close();
    run.status = 'succeeded';
    app = await start(xangi.url, path);
    await until(() => app.memories.list().length === 1);
    assert.equal(xangi.extractions.length, 1);
    await app.close();
  } finally { await xangi.close(); rmSync(directory, { recursive: true, force: true }); }
});
