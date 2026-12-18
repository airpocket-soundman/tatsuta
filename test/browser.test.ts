import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.ts';
import { BrowserService } from '../src/browser.ts';

const listen = async (server: ReturnType<typeof createServer>) => {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as any).port}`;
};
process.env.PROACTIVE = 'off';

test('the person and Tatsuta share one browser, and a browser the person holds stays private', async t => {
  const site = createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<title>Shared</title><p>secret page text</p><button>Send</button><div style="height:5000px"></div>'); });
  const siteUrl = await listen(site);
  const app = createApp(':memory:', 'http://127.0.0.1:1');
  const base = await listen(app.server);
  t.after(async () => { await app.browser.close(); app.server.close(); site.close(); });
  const post = async (path: string, body: unknown) => { const r = await fetch(base + '/api/browser/' + path, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, value: await r.json() as any }; };
  const tool = (name: string, args: unknown = {}) => (app as any).chat.tools.call(name, args);

  assert.equal(await (await fetch(base + '/api/browser?image=false')).json(), null);
  // A new browser belongs to Tatsuta, whoever opened it.
  const opened = (await post('open', {})).value;
  assert.equal(opened.owner, 'agent');
  let state = await tool('browser_read');
  state = await tool('browser_action', { id: state.id, version: state.version, tabId: state.activeTabId, action: 'navigate', url: siteUrl + '/page?code=1' });
  assert.equal(state.tabs[0].title, 'Shared');   // the action result already carries the page title
  const read = await tool('browser_read');
  assert.match(read.text, /secret page text/);
  assert.equal(read.url, siteUrl + '/page');   // the AI sees no query string
  assert.ok(read.elements.some((e: any) => e.label === 'Send'));
  assert.equal(read.image, undefined);

  // The screen sees the picture and the full URL.
  const user = await (await fetch(base + '/api/browser')).json() as any;
  assert.ok(user.image.length > 100);
  // The same picture is not sent again.
  const again = await (await fetch(base + '/api/browser?have=' + user.frame)).json() as any;
  assert.equal(again.unchanged, true);
  assert.equal(again.image, undefined);
  assert.equal(again.frame, user.frame);
  assert.equal(user.url, siteUrl + '/page?code=1');

  // The person takes the controls: the AI gets nothing and cannot act.
  const taken = (await post('control', { id: user.id, version: user.version, owner: 'user' })).value;
  assert.equal(taken.owner, 'user');
  // Scrolling works before the person has put a pointer on the page (it used to scroll off the page).
  const scrolled = (await post('action', { id: taken.id, version: taken.version, tabId: taken.activeTabId, action: 'scroll', y: 300 })).value;
  assert.equal(scrolled.pointers.user, null);
  await new Promise(r => setTimeout(r, 300));
  assert.equal(await (app.browser.browser as any).tabs.get(scrolled.activeTabId).page.evaluate(() => scrollY), 300);
  const latest = await (await fetch(base + '/api/browser?image=false')).json() as any;
  Object.assign(taken, { version: latest.version });
  const hidden = await tool('browser_read');
  assert.equal(hidden.private, true);
  assert.equal(hidden.text, undefined);
  assert.equal(hidden.url, undefined);
  await assert.rejects(tool('browser_action', { id: taken.id, version: taken.version, tabId: taken.activeTabId, action: 'reload' }), /操作権限/);
  await assert.rejects(tool('browser_close', { id: taken.id, version: taken.version }), /操作権限/);

  // Handed back, the AI can ask the open screens to show it.
  const back = (await post('control', { id: taken.id, version: taken.version, owner: 'agent' })).value;
  assert.equal(back.owner, 'agent');
  assert.equal((await (await fetch(base + '/api/browser?image=false')).json() as any).presentation, null);
  // The AI learns whether an open screen picked the request up.
  const showing = tool('browser_show', { id: back.id, version: back.version, reason: '確認してください' });
  await new Promise(r => setTimeout(r, 100));
  const shown = (await (await fetch(base + '/api/browser?image=false')).json() as any).presentation;
  assert.equal(shown.reason, '確認してください');
  assert.deepEqual(await showing, { shown: true });
  // Stopping the reply returns the browser to the person.
  await (app as any).chat.tools.stopWork();
  assert.equal((await (await fetch(base + '/api/browser?image=false')).json() as any).owner, 'user');
});

test('the AI gets browser tools and is told to use them', async t => {
  const app = createApp(':memory:', 'http://127.0.0.1:1');
  const base = await listen(app.server);
  t.after(() => { app.server.close(); });
  const { tools } = await (await fetch(base + '/api/main/capabilities')).json() as any;
  for (const name of ['browser_open', 'browser_read', 'browser_action', 'browser_show', 'browser_yield', 'browser_close'])
    assert.ok(tools.some((tool: any) => tool.name === name), name);
  const prompt = app.chat.prompt();
  assert.match(prompt, /browser_open/);
  assert.doesNotMatch(prompt, /extension_request --id xangi-browser/);
});

test('an unreachable browser engine is reported, and nothing else is affected', async t => {
  const browser = new BrowserService({ wsEndpoint: 'ws://127.0.0.1:9/' });
  const app = createApp(':memory:', 'http://127.0.0.1:1', { browser });
  const base = await listen(app.server);
  t.after(() => { app.server.close(); });
  const response = await fetch(base + '/api/browser/open', { method: 'POST', body: '{}' });
  assert.equal(response.status, 400);
  assert.match((await response.json() as any).error, /TATSUTA_BROWSER_WS_ENDPOINT/);
  assert.equal((await fetch(base + '/api/main/capabilities')).status, 200);
});

test('inside xangi, the person\'s controls need the screen cookie that only the screen gets', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tatsuta-screen-'));
  const app = createApp(join(dir, 'db.sqlite'), 'http://127.0.0.1:1', { authToken: 'x'.repeat(32), extension: true });
  const base = await listen(app.server);
  t.after(() => { app.server.close(); app.registry.db.close(); rmSync(dir, { recursive: true, force: true }); });
  const headers = { Authorization: 'Bearer ' + 'x'.repeat(32) };
  // Like `xangi tool extension_request`: xangi's token only.
  for (const [path, method] of [['/api/browser', 'GET'], ['/api/browser/control', 'POST'], ['/api/terminal/tabs', 'GET'], ['/api/terminal/control', 'POST']]) {
    const r = await fetch(base + path, { method, headers, body: method === 'POST' ? '{}' : undefined });
    assert.equal(r.status, 403, path);
  }
  assert.equal((await fetch(base + '/api/main/capabilities', { headers })).status, 200);
  // The screen page sets it; xangi relays it back from the browser only.
  const page = await fetch(base + '/', { headers: { ...headers, Accept: 'text/html' } });
  const cookie = page.headers.get('set-cookie')!;
  assert.match(cookie, /^tatsuta_view=[\w-]+; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Strict$/);
  const viewed = { ...headers, Cookie: cookie.split(';')[0] };
  assert.equal((await fetch(base + '/api/browser?image=false', { headers: viewed })).status, 200);
  assert.equal((await fetch(base + '/api/terminal/tabs', { headers: viewed })).status, 200);
  assert.equal((await fetch(base + '/api/browser', { headers: { ...headers, Cookie: 'tatsuta_view=wrong' } })).status, 403);
  // An API call without the cookie does not get one.
  assert.equal((await fetch(base + '/api/main/capabilities', { headers })).headers.get('set-cookie'), null);
});

test('standalone, a Bearer client such as the MCP server cannot take the person\'s controls', async t => {
  const password = 'p'.repeat(32);
  const app = createApp(':memory:', 'http://127.0.0.1:1', { password });
  const base = await listen(app.server);
  t.after(() => { app.server.close(); });
  const headers = { Authorization: 'Bearer ' + password };
  assert.equal((await fetch(base + '/api/main/capabilities', { headers })).status, 200);
  assert.equal((await fetch(base + '/api/browser', { headers })).status, 403);
  assert.equal((await fetch(base + '/api/terminal/tabs', { headers })).status, 403);
});

test('showing the browser with no screen open is reported as not shown', async t => {
  const browser = new BrowserService();
  t.after(async () => { await browser.close(); });
  const opened: any = await browser.browser.open('agent');
  const result: any = await browser.show('agent', opened.id, opened.version, '', 50);
  assert.equal(result.shown, false);
  assert.match(result.note, /画面がありません/);
});
