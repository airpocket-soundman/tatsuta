import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/server.ts';
import { Outputs } from '../src/outputs.ts';
import { XangiSchedules } from '../src/schedules.ts';
import { XangiClient } from '../src/executor.ts';
import { createUiServer } from '../ui-tatsuta/server.mjs';

const password = 'test-password-0123456789abcdef';
async function listen(server: any) { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return `http://127.0.0.1:${server.address().port}`; }
const close = (server: any) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
const form = (value: Record<string, string>) => ({ method: 'POST', redirect: 'manual' as const, body: new URLSearchParams(value) });

test('a password protects 3080 and, through it, 3081', async () => {
  const app = createApp(':memory:', 'http://127.0.0.1:1', { password });
  const base = await listen(app.server);
  const ui = createUiServer(base), uiBase = await listen(ui);
  try {
    for (const url of [base, uiBase]) {
      assert.equal((await fetch(url + '/api/chat/messages')).status, 401);
      assert.equal((await fetch(url + '/api/chat/messages', { method: 'POST', body: '{}' })).status, 401);
      assert.match(await (await fetch(url + '/login')).text(), /action="\/login"/);
      assert.equal((await fetch(url + '/health')).status, 200);
      assert.equal((await fetch(url + '/login', form({ password: 'wrong' }))).status, 401);
    }
    const page = await fetch(base + '/');
    assert.equal(page.status, 401);
    assert.match(await page.text(), /action="\/login"/);
    // The 3081 shell carries no data; its script moves to the login page when the API answers 401.
    assert.match(await (await fetch(uiBase + '/app.js')).text(), /status === 401\) location\.assign\('\/login'\)/);
    for (const path of ['/api/mcp', '/api/github/requests/x', '/api/terminal/open'])
      assert.equal((await fetch(base + path, { method: 'POST', body: '{}' })).status, 401);
    const login = await fetch(uiBase + '/login', form({ password, next: '//evil.example' }));
    assert.equal(login.status, 303);
    assert.equal(login.headers.get('location'), '/');
    const cookie = login.headers.get('set-cookie')!;
    assert.match(cookie, /HttpOnly; SameSite=Lax/);
    assert.ok(!cookie.includes(password));
    const headers = { cookie: cookie.split(';')[0] };
    assert.equal((await fetch(base + '/api/chat/messages', { headers })).status, 200);
    assert.equal((await fetch(uiBase + '/api/chat/messages', { headers })).status, 200);
    assert.equal((await fetch(base + '/api/chat/messages', { headers: { Authorization: 'Bearer ' + password } })).status, 200);
    // A tampered or expired cookie is refused.
    assert.equal((await fetch(base + '/api/chat/messages', { headers: { cookie: headers.cookie + 'x' } })).status, 401);
    assert.equal((await fetch(base + '/api/chat/messages', { headers: { cookie: 'tatsuta_session=1.abc' } })).status, 401);
    const logout = await fetch(base + '/logout', { method: 'POST', redirect: 'manual', headers });
    assert.match(logout.headers.get('set-cookie')!, /Max-Age=0/);
  } finally { await close(ui); await close(app.server); app.registry.db.close(); }
  assert.throws(() => createApp(':memory:', 'http://127.0.0.1:1', { password: 'short' }), /24文字以上/);
});

test('MEDIA lines become downloads that xangi serves from the workspace of the run', async () => {
  const seen: string[] = [];
  const xangi = createServer((req, res) => { seen.push(req.url!); res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<b>file</b>'); });
  const outputs = new Outputs(new DatabaseSync(':memory:'), await listen(xangi));
  const server = createServer(async (req, res) => { if (!await outputs.handle(req, res, req.url!.split('?')[0])) res.end(); });
  const base = await listen(server);
  try {
    assert.equal(outputs.take('t', 'できました\nMEDIA:/workspace/a b.html\n```\nMEDIA:/workspace/code\n```', 'ws'), 'できました\n```\nMEDIA:/workspace/code\n```');
    assert.equal(outputs.take('empty', 'MEDIA:/workspace/x.png', 'ws'), 'ファイルを用意しました。');
    assert.equal(outputs.take('none', 'MEDIA:relative.png', 'ws'), 'MEDIA:relative.png');
    const [file] = outputs.list('t');
    assert.equal(file.name, 'a b.html');
    const response = await fetch(base + '/api/chat/outputs/' + file.id);
    assert.equal(await response.text(), '<b>file</b>');
    assert.match(response.headers.get('content-disposition')!, /^attachment/);
    assert.match(response.headers.get('content-security-policy')!, /sandbox/);
    assert.equal(seen[0], '/api/workspace-file?path=%2Fworkspace%2Fa+b.html&workspaceId=ws');
    assert.equal((await fetch(base + '/api/chat/outputs/unknown')).status, 404);
  } finally { await close(server); await close(xangi); }
});

test('schedules use xangi, and only the ones registered here are listed or removed', async () => {
  const items: any[] = [{ id: 'mine-in-xangi' }];
  const xangi = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    if (req.method === 'POST') { items.push({ id: 's1', ...JSON.parse(raw) }); return res.end(JSON.stringify({ schedule: items.at(-1) })); }
    if (req.method === 'DELETE') { items.splice(items.findIndex(item => req.url!.endsWith(item.id)), 1); return res.end('{"ok":true}'); }
    res.end(JSON.stringify({ schedules: items }));
  });
  const schedules = new XangiSchedules(new DatabaseSync(':memory:'), new XangiClient(await listen(xangi)));
  try {
    await assert.rejects(schedules.create({ type: 'once', message: 'x', run_at: '2026-12-18T09:00' }), /タイムゾーン/);
    await assert.rejects(schedules.create({ type: 'cron', message: 'x', expression: '* *' }), /5項目/);
    const created = await schedules.create({ type: 'cron', message: '調査', expression: '0 0 * * *' });
    assert.equal(created.platform, 'web');
    assert.equal(created.timeZone, 'UTC');
    assert.deepEqual((await schedules.list()).schedules.map((s: any) => s.id), ['s1']);
    await assert.rejects(schedules.remove('mine-in-xangi'), /Tatsutaが登録した/);
    await schedules.remove('s1');
    assert.deepEqual(items.map(s => s.id), ['mine-in-xangi']);
  } finally { await close(xangi); }
});

test('the prompt defers to xangi and offers files and schedules', async () => {
  const app = createApp(':memory:', 'http://127.0.0.1:1');
  try {
    const prompt = app.chat.prompt();
    assert.match(prompt, /食い違う場合はそちらを優先/);
    assert.match(prompt, /MEDIA:\/絶対パス/);
    for (const name of ['schedule_create', 'schedule_list', 'schedule_delete']) assert.ok(prompt.includes(name));
    assert.ok(!prompt.includes('schedule_*は'));
  } finally { await new Promise(resolve => setImmediate(resolve)); app.registry.db.close(); }
});
