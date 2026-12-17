import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createApp } from '../src/server.ts';

test('claude-code gets static models; a model error does not block the queue; release resumes a paused reply', async () => {
  const backend = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/workspaces') return res.end(JSON.stringify({ workspaces: [{ id: 'ws' }] }));
    if (req.url?.startsWith('/api/models')) return res.end(JSON.stringify({ unsupported: true, models: [] }));
    if (req.method === 'POST') return res.end(JSON.stringify({ run: { id: 'run' } }));
    res.end(JSON.stringify({ run: { id: 'run', status: 'succeeded', result: JSON.stringify({ message: '返信です', toolCalls: [] }) } }));
  });
  backend.listen(0, '127.0.0.1'); await once(backend, 'listening');
  const { server, registry, chat } = createApp(':memory:', `http://127.0.0.1:${(backend.address() as any).port}`);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const statuses = () => chat.history().map(t => t.status).join();
  const until = async (expected: string) => {
    for (let i = 0; i < 100 && statuses() !== expected; i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(statuses(), expected);
  };
  try {
    const found: any = await (await fetch(base + '/api/xangi/models?backend=claude-code')).json();
    assert.deepEqual(found.models.map((m: any) => m.id), ['sonnet', 'opus', 'haiku', 'fable']);
    assert.equal(found.static, true);

    const main = { backend: 'claude-code', workspaceId: 'ws' };
    registry.setDefault('main', { ...main, model: 'no-such-model' });
    chat.submit('bad', '一通目');
    await until('failed');
    registry.setDefault('main', { ...main, model: 'sonnet' });
    chat.submit('good', '二通目');
    await until('failed,succeeded');
    assert.equal(chat.history()[1].response, '返信です');

    // A reply left paused (as by the old behaviour) with a message waiting behind it.
    const paused = registry.chatTurn('stuck', '三通目'); paused.status = 'paused'; registry.savePlan(paused);
    chat.submit('next', '四通目');
    assert.equal(chat.queue.list().length, 1);
    await fetch(base + '/api/chat/queue/release', { method: 'POST' });
    await until('failed,succeeded,succeeded,succeeded');
    assert.equal(chat.queue.list().length, 0);
  } finally {
    await new Promise<void>(r => server.close(() => r())); registry.close(); await new Promise<void>(r => backend.close(() => r()));
  }
});
