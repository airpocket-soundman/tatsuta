import test from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createApp } from '../src/server.ts';

const listen = async (server: Server) => {
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
};
const form = (fields: Record<string, string>) => ({ method: 'POST', redirect: 'manual' as const,
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });

test('an empty token asks for a password on first access and never leaves Tatsuta open', async () => {
  const app = createApp(':memory:', 'http://127.0.0.1:1', { password: '' });
  const base = await listen(app.server);
  const password = 'correct horse battery';
  try {
    assert.equal((await fetch(base + '/health')).status, 200);
    // Nothing is usable before the setup, whatever is sent.
    for (const path of ['/api/chat/messages', '/api/terminal', '/api/mcp']) assert.equal((await fetch(base + path)).status, 401);
    assert.equal((await fetch(base + '/api/terminal/open', { method: 'POST', body: '{}' })).status, 401);
    assert.equal((await fetch(base + '/api/chat/messages', { headers: { Authorization: 'Bearer ' } })).status, 401);
    const first = await fetch(base + '/');
    assert.equal(first.status, 401);
    assert.match(await first.text(), /初回パスワード設定/);
    const setupHtml = await (await fetch(base + '/login')).text();
    assert.match(setupHtml, /name="confirm"[^>]*autocomplete="new-password"/);
    assert.match(setupHtml, /name="password"[^>]*autocomplete="new-password"/);
    assert.match(setupHtml, /autocomplete="username"/);
    assert.doesNotMatch(setupHtml, /onpaste|onpaste|autocomplete="off"/i);

    for (const fields of [{ password: '', confirm: '' }, { password: 'short', confirm: 'short' },
      { password: ' '.repeat(16), confirm: ' '.repeat(16) }, { password, confirm: password + 'x' }]) {
      assert.equal((await fetch(base + '/login', form(fields))).status, 400);
    }
    assert.equal(app.auth!.needsSetup, true);
    assert.equal((await fetch(base + '/login', { ...form({ password, confirm: password }), headers: { Origin: 'https://evil.example', 'Content-Type': 'application/x-www-form-urlencoded' } })).status, 403);

    // Simultaneous setups: exactly one wins.
    const both = await Promise.all([password, 'another password!'].map(p => fetch(base + '/login', form({ password: p, confirm: p }))));
    assert.deepEqual(both.map(r => r.status).sort(), [303, 409]);
    const winner = both[0].status === 303 ? password : 'another password!';
    const cookie = both.find(r => r.status === 303)!.headers.get('set-cookie')!.split(';')[0];
    const row = app.registry.db.prepare('SELECT * FROM auth_password').get() as Record<string, string>;
    assert.ok(!Object.values(row).some(value => String(value).includes(winner)));

    assert.equal((await fetch(base + '/api/chat/messages', { headers: { cookie } })).status, 200);
    assert.equal((await fetch(base + '/api/chat/messages', { headers: { Authorization: 'Bearer ' + winner } })).status, 200);
    assert.equal((await fetch(base + '/api/chat/messages', { headers: { Authorization: 'Bearer wrong password' } })).status, 401);
    assert.equal((await fetch(base + '/api/chat/messages')).status, 401);
    assert.doesNotMatch(await (await fetch(base + '/login')).text(), /name="confirm"/);
    assert.equal((await fetch(base + '/login', form({ password: 'hijack attempt', confirm: 'hijack attempt' }))).status, 401);
    assert.equal((await fetch(base + '/login', form({ password: winner }))).status, 303);

    // Deleting the row (forgotten password) ends every session and returns to the setup.
    app.registry.db.exec('DELETE FROM auth_password');
    assert.equal((await fetch(base + '/api/chat/messages', { headers: { cookie } })).status, 401);
    assert.equal((await fetch(base + '/api/chat/messages', { headers: { Authorization: 'Bearer ' + winner } })).status, 401);
    assert.equal(app.auth!.needsSetup, true);
  } finally { await new Promise(done => { app.server.closeAllConnections(); app.server.close(done); }); app.registry.db.close(); }
});
