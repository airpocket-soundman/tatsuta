import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGoogleServer, GoogleConnector, GoogleLink, GoogleStore, redirectUri } from '../src/google.ts';
import { createApp } from '../src/server.ts';
import { describe, parseClient, redirectOrigin } from '../public/google.js';

const dir = () => mkdtempSync(join(tmpdir(), 'google-'));
const ID = '123-abc.apps.googleusercontent.com', SECRET = 'client-secret-value';
const SECRETS = /client-secret-value|access-token|refresh-token/;
const scopes = (...names: string[]) => names.map(name => 'https://www.googleapis.com/auth/' + name).join(' ');
const READ = scopes('gmail.readonly', 'calendar.readonly');
const listen = (server: any) => new Promise<string>(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

function fake(granted = READ) {
  const calls: { url: string; method: string; body: any }[] = [];
  const control = { refreshError: '', apiStatus: 200 };
  const fetcher = (async (input: any, init: any = {}) => {
    const url = String(input), body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method: init.method ?? 'GET', body });
    if (url.includes('/token')) {
      if (body.grant_type === 'refresh_token' && control.refreshError) return Response.json({ error: control.refreshError }, { status: 400 });
      return Response.json({ access_token: 'access-token', refresh_token: 'refresh-token', expires_in: 3600, scope: granted });
    }
    if (url.includes('/revoke')) return new Response('');
    assert.equal(init.headers.Authorization, 'Bearer access-token');
    if (control.apiStatus !== 200) return Response.json({ error: { message: 'bad access-token' } }, { status: control.apiStatus });
    if (url.endsWith('/profile')) return Response.json({ emailAddress: 'me@example.com' });
    if (url.includes('/messages?')) return Response.json({ messages: [{ id: 'm1' }] });
    if (url.includes('/messages/m1')) return Response.json({ snippet: 'hi', labelIds: ['UNREAD'], payload: {
      headers: [{ name: 'Subject', value: '件名' }, { name: 'From', value: 'a@example.com' }],
      parts: [{ mimeType: 'text/html', body: { data: Buffer.from('<style>x</style><p>本文</p>').toString('base64url') } }, { filename: 'a.pdf', body: {} }] } });
    if (url.includes('/drafts')) return Response.json({ id: 'd1' });
    if (url.includes('/events')) return Response.json(init.method === 'POST' ? { id: body.id, summary: body.summary, start: body.start, end: body.end }
      : { timeZone: 'Asia/Tokyo', items: [{ id: 'e1', summary: '会議', start: { dateTime: '2026-12-18T10:00:00+09:00' }, end: { dateTime: '2026-12-18T11:00:00+09:00' } }] });
    throw Error('unexpected ' + url);
  }) as typeof fetch;
  return { fetcher, calls, control };
}

async function connected(google = fake(), options: { now?: () => number } = {}) {
  const path = dir(), connector = new GoogleConnector(new GoogleStore(path), { fetcher: google.fetcher, ...options });
  connector.saveClient(ID, SECRET);
  const { url } = connector.connect('http://127.0.0.1:3081', 'read');
  await connector.complete({ code: 'the-code', state: new URL(url).searchParams.get('state') });
  return { connector, path, google };
}

test('OAuth uses PKCE and a one-time state; tokens are encrypted and never returned', async () => {
  const google = fake(), path = dir(), connector = new GoogleConnector(new GoogleStore(path), { fetcher: google.fetcher });
  assert.equal(connector.status().configured, false);
  assert.throws(() => connector.connect('http://127.0.0.1:3081', 'read'), /クライアント/);
  assert.throws(() => connector.saveClient('nope', SECRET), /形式/);
  connector.saveClient(ID, SECRET);
  const { url, redirectUri: redirect } = connector.connect('http://127.0.0.1:3081', 'read');
  const query = new URL(url).searchParams;
  assert.equal(redirect, 'http://127.0.0.1:3081/api/google/callback');
  assert.equal(query.get('access_type'), 'offline');
  assert.equal(query.get('scope'), READ);
  assert.doesNotMatch(url, SECRETS);
  await assert.rejects(connector.complete({ code: 'x', state: 'forged' }), /無効/);
  await connector.complete({ url: `${redirect}?code=the-code&state=${query.get('state')}` });
  const exchange = google.calls.find(call => call.url.includes('/token'))!.body;
  assert.equal(createHash('sha256').update(exchange.code_verifier).digest('base64url'), query.get('code_challenge'));
  await assert.rejects(connector.complete({ code: 'the-code', state: query.get('state') }), /無効/);

  const status = connector.status();
  assert.equal(status.email, 'me@example.com');
  assert.deepEqual(status.tools, ['gmail_search', 'gmail_read', 'calendar_events']);
  assert.doesNotMatch(JSON.stringify(status), SECRETS);
  assert.doesNotMatch(readFileSync(join(path, 'google.enc')).toString('latin1'), /client-secret-value|access-token|refresh-token|me@example/);
  for (const name of ['google.enc', 'google.key']) assert.equal(statSync(join(path, name)).mode & 0o777, 0o600);
  // Survives a restart; a different key reads nothing.
  assert.equal(new GoogleConnector(new GoogleStore(path)).status().connected, true);
  const wrong = new GoogleConnector(new GoogleStore(path, 'another key')).status();
  assert.equal(wrong.connected, false);
  assert.match(wrong.error, /復号/);
});

test('redirects are limited to https and loopback', () => {
  assert.equal(redirectUri('https://tatsuta.example/x'), 'https://tatsuta.example/api/google/callback');
  for (const bad of ['http://100.64.0.1:3081', 'javascript:alert(1)', 'x']) assert.throws(() => redirectUri(bad));
  // Under xangi the callback lives below the extension's path.
  assert.equal(redirectUri('https://xangi.example', '/api/extensions/tatsuta/service'), 'https://xangi.example/api/extensions/tatsuta/service/api/google/callback');
  assert.throws(() => redirectUri('https://xangi.example', '//evil.example'));
  assert.equal(redirectOrigin({ protocol: 'http:', hostname: '100.1.1.1', origin: 'http://100.1.1.1:3081', port: '3081' }), 'http://127.0.0.1:3081');
});

test('tools return compact results, drafts are not sent, and errors hide the token', async () => {
  const { connector, google } = await connected(fake(scopes('gmail.readonly', 'gmail.compose', 'calendar.events')));
  const [found] = (await connector.tool('gmail_search', { query: 'is:unread' })).messages;
  assert.deepEqual([found.subject, found.unread], ['件名', true]);
  const mail = await connector.tool('gmail_read', { id: 'm1' });
  assert.equal(mail.body.trim(), '本文');
  assert.deepEqual(mail.attachments, ['a.pdf']);
  assert.equal((await connector.tool('calendar_events', {})).events[0].summary, '会議');

  assert.equal((await connector.tool('gmail_create_draft', { to: 'b@example.com', subject: 'こんにちは', body: '本文' })).sent, false);
  assert.ok(google.calls.every(call => !call.url.includes('/send')));
  await assert.rejects(connector.tool('gmail_create_draft', { to: 'b@example.com\r\nBcc: c@example.com', subject: 's', body: 'b' }), /改行/);

  const event = { summary: '打合せ', start: '2026-12-18T10:00+09:00', end: '2026-12-18T11:00+09:00', requestId: 'r1' };
  const first = await connector.tool('calendar_create_event', event);
  assert.equal(first.start, '2026-12-18T10:00:00+09:00');
  assert.equal((await connector.tool('calendar_create_event', event)).id, first.id);
  assert.match(google.calls.at(-1)!.url, /sendUpdates=none/);
  assert.equal((await connector.tool('calendar_create_event', { summary: '休み', start: '2026-12-20', end: '2026-12-20' })).end, '2026-12-21');
  await assert.rejects(connector.tool('calendar_create_event', { ...event, start: '2026-12-18T10:00' }), /タイムゾーン/);

  google.control.apiStatus = 403;
  await assert.rejects(connector.tool('gmail_search', {}), (error: Error) => /403/.test(error.message) && !SECRETS.test(error.message));
});

test('read-only access cannot write, expired tokens refresh, revoked access asks to reconnect', async () => {
  let at = 1_000;
  const { connector, google } = await connected(fake(), { now: () => at });
  await assert.rejects(connector.tool('gmail_create_draft', { to: 'a', subject: 'b', body: 'c' }), /許可されていません/);
  at += 4_000_000;
  await connector.tool('calendar_events', {});
  assert.ok(google.calls.some(call => call.body?.grant_type === 'refresh_token'));
  at += 4_000_000;
  google.control.refreshError = 'invalid_grant';
  await assert.rejects(connector.tool('calendar_events', {}), /接続し直して/);
  const status = connector.status();
  assert.deepEqual([status.connected, status.configured, status.tools], [false, true, []]);
  assert.match(describe(status), /失効/);
});

test('the service and the wrapper API connect, list tools and disconnect without exposing secrets', async t => {
  const google = fake(), connector = new GoogleConnector(new GoogleStore(dir()), { fetcher: google.fetcher });
  const service = createGoogleServer(connector), serviceUrl = await listen(service);
  assert.equal((await fetch(serviceUrl + '/google/status', { method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{}' })).status, 404);
  process.env.GOOGLE_URL = serviceUrl;
  const app = createApp(join(dir(), 'db.sqlite'), 'http://127.0.0.1:1');
  delete process.env.GOOGLE_URL;
  const base = await listen(app.server);
  t.after(() => { app.server.close(); service.close(); });
  const call = async (path: string, body?: unknown) => {
    const res = await fetch(base + path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
    const text = await res.text();
    assert.doesNotMatch(text, SECRETS);
    return { status: res.status, body: JSON.parse(text) };
  };
  const names = async () => (await call('/api/main/capabilities')).body.tools.map((tool: any) => tool.name).filter((n: string) => /^(gmail|calendar)_/.test(n));

  assert.equal((await call('/api/google/status')).body.configured, false);
  assert.deepEqual(await names(), []);
  assert.match(app.chat.prompt(), /未接続/);
  assert.equal((await call('/api/google/client', { clientId: ID, clientSecret: SECRET })).body.configured, true);
  const { url } = (await call('/api/google/connect', { origin: base, access: 'read' })).body;
  const back = await fetch(`${base}/api/google/callback?code=c&state=${new URL(url).searchParams.get('state')}`, { redirect: 'manual' });
  assert.deepEqual([back.status, back.headers.get('location')], [302, '/?google=connected']);
  assert.deepEqual(await names(), ['gmail_search', 'gmail_read', 'calendar_events']);
  assert.equal((await call('/api/google/tool', { name: 'gmail_search' })).status, 404);
  const mcp = await call('/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'calendar_events', arguments: {} } });
  assert.match(mcp.body.result.content[0].text, /会議/);
  assert.equal((await call('/api/google/disconnect', {})).body.revoked, true);
  assert.deepEqual(await names(), []);
  const replay = await fetch(`${base}/api/google/callback?code=c&state=old`, { redirect: 'manual' });
  assert.equal(replay.headers.get('location'), '/?google=error');
});

test('an unavailable service leaves the app usable', async () => {
  const link = new GoogleLink('http://127.0.0.1:1');
  await link.refresh();
  assert.equal(link.connected(), false);
  await assert.rejects(link.request('status'), /接続できません/);
});

test('the client JSON from Google Cloud can be loaded', () => {
  assert.deepEqual(parseClient(JSON.stringify({ installed: { client_id: ID, client_secret: SECRET } })), { clientId: ID, clientSecret: SECRET });
  assert.throws(() => parseClient('{}'), /JSON/);
});
