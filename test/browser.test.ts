import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createApp } from '../src/server.ts';

const listen = async (server: ReturnType<typeof createServer>) => {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as any).port}`;
};

test('the browser panel is forwarded to the user API of the xangi browser extension', async t => {
  const seen: [string, string, unknown][] = [];
  const xangi = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    seen.push([req.method!, req.url!, raw ? JSON.parse(raw) : undefined]);
    if (req.url!.endsWith('/control')) { res.writeHead(400); return res.end(JSON.stringify({ error: 'ブラウザの状態が変わりました' })); }
    if (req.url!.endsWith('/close')) { res.writeHead(502); return res.end(JSON.stringify({ error: 'Extension is not running' })); }
    res.end(req.method === 'GET' ? 'null' : JSON.stringify({ id: 'b', version: 1, owner: 'agent' }));
  });
  process.env.PROACTIVE = 'off';   // its usage check would also call the fake xangi
  const app = createApp(':memory:', await listen(xangi));
  const base = await listen(app.server);
  t.after(() => { app.server.close(); xangi.close(); });
  const post = (path: string, body: unknown) => fetch(base + '/api/browser/' + path, { method: 'POST', body: JSON.stringify(body) });

  assert.equal(await (await fetch(base + '/api/browser?image=false')).json(), null);
  assert.equal((await (await post('open', {})).json() as any).id, 'b');
  await post('action', { id: 'b', version: 1, tabId: 't', action: 'reload' });
  assert.equal((await post('control', { id: 'b', version: 0, owner: 'user' })).status, 400);
  const down = await post('close', { id: 'b', version: 1 });
  assert.equal(down.status, 502);
  assert.match((await down.json() as any).error, /Xangi Browser/);
  const prefix = '/api/extensions/xangi-browser/service/api/user/';
  assert.deepEqual(seen.slice(0, 3), [
    ['GET', prefix + 'read?image=false', undefined],
    ['POST', prefix + 'open', {}],
    ['POST', prefix + 'action', { id: 'b', version: 1, tabId: 't', action: 'reload' }],
  ]);
  // Only the known user operations are forwarded, never an arbitrary extension path.
  assert.equal((await post('forget-login', {})).status, 404);
  assert.equal(seen.length, 5);
});

test('Tatsuta offers no browser tool of its own and tells the agent to use xangi', async t => {
  const app = createApp(':memory:', 'http://127.0.0.1:1');
  const base = await listen(app.server);
  t.after(() => { app.server.close(); });
  const { tools } = await (await fetch(base + '/api/main/capabilities')).json() as any;
  assert.ok(!tools.some((tool: any) => tool.name.startsWith('browser_')));
  assert.ok(tools.some((tool: any) => tool.name === 'terminal_login'));
  const prompt = app.chat.prompt();
  assert.match(prompt, /extension_request --id xangi-browser/);
  assert.match(prompt, /schedule_\*/);
});

test('the 3080 pane has no small window (it lives in ui-tatsuta) and forwards a viewport request untouched', async t => {
  const seen: unknown[] = [];
  const xangi = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    if (req.url!.endsWith('/open')) seen.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.end(JSON.stringify({ id: 'b', version: 1, owner: 'agent' }));
  });
  process.env.PROACTIVE = 'off';
  const app = createApp(':memory:', await listen(xangi));
  const base = await listen(app.server);
  t.after(() => { app.server.close(); xangi.close(); });
  assert.doesNotMatch(await (await fetch(base + '/')).text(), /id="browser-float"/);
  await fetch(base + '/api/browser/open', { method: 'POST', body: JSON.stringify({ viewport: { mobile: true, width: 390, height: 780 } }) });
  assert.deepEqual(seen, [{ viewport: { mobile: true, width: 390, height: 780 } }]);
});
