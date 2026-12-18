// node --test test/ui/avatars.test.mjs  (a temporary directory; the login is the main server's)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUiServer } from './helper.mjs';
import { sniff } from '../../src/avatars.mjs';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12)]);
const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(8)]);
const png = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(8)]);

async function start(t) {
  const dir = await mkdtemp(join(tmpdir(), 'avatars-'));
  const password = 'avatar-test-password-0123456789';
  const ui = createUiServer(null, { avatarDir: dir, password });
  const base = await listen(ui);
  t.after(async () => { ui.closeAllConnections(); ui.close(); await rm(dir, { recursive: true, force: true }); });
  const login = await fetch(base + '/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const call = (path, method = 'GET', body, headers = {}) =>
    fetch(base + path, { method, body, headers: { cookie, ...headers } });
  return { base, dir, call };
}

test('content decides the file type', () => {
  assert.deepEqual([mp4, webm, png, Buffer.from('<svg/>')].map(sniff), ['mp4', 'webm', 'png', null]);
});

test('add, upload, serve, replace and remove an avatar', async t => {
  const { dir, call } = await start(t);
  const created = await call('/api/avatars', 'POST', JSON.stringify({ name: ' ねこ ' }));
  assert.equal(created.status, 201);
  const { id, name, scenes } = await created.json();
  assert.equal(name, 'ねこ');
  assert.deepEqual(scenes, {});

  const uploaded = await (await call(`/api/avatars/${id}/files/idle`, 'PUT', mp4)).json();
  assert.match(uploaded.scenes.idle, new RegExp(`^/media/avatars/${id}/idle\\.mp4\\?v=\\d+$`));
  const part = await call(uploaded.scenes.idle, 'GET', undefined, { range: 'bytes=0-1' });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-type'), 'video/mp4');

  const replaced = await (await call(`/api/avatars/${id}/files/idle`, 'PUT', webm)).json();
  assert.match(replaced.scenes.idle, /idle\.webm/);
  assert.deepEqual((await readdir(join(dir, id))).sort(), ['avatar.json', 'idle.webm']);
  assert.match((await (await call(`/api/avatars/${id}/files/poster`, 'PUT', png)).json()).poster, /poster\.png/);

  const patched = await (await call(`/api/avatars/${id}`, 'PATCH', JSON.stringify({ bust: true }))).json();
  assert.deepEqual([patched.name, patched.bust], ['ねこ', true]);
  assert.equal((await (await call(`/api/avatars/${id}/files/idle`, 'DELETE')).json()).scenes.idle, undefined);
  assert.equal((await call(`/api/avatars/${id}`, 'DELETE')).status, 200);
  assert.deepEqual((await (await call('/api/avatars')).json()).avatars, []);
});

test('refuses bad input, other sites and signed-out browsers', async t => {
  const { base, dir, call } = await start(t);
  const { id } = await (await call('/api/avatars', 'POST', JSON.stringify({ name: 'a' }))).json();
  assert.equal((await call('/api/avatars', 'POST', '{"name":" "}')).status, 400);
  assert.equal((await call('/api/avatars', 'POST', '{broken')).status, 400);
  assert.equal((await call(`/api/avatars/${id}/files/idle`, 'PUT', png)).status, 415);
  assert.equal((await call(`/api/avatars/${id}/files/poster`, 'PUT', mp4)).status, 415);
  assert.equal((await call(`/api/avatars/${id}/files/avatar.json`, 'PUT', mp4)).status, 404);
  assert.equal((await call(`/api/avatars/${id}/files/poster`, 'PUT', Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)]))).status, 413);
  assert.equal((await call('/api/avatars/..%2f..', 'DELETE')).status, 404);
  assert.equal((await call(`/media/avatars/${id}/avatar.json`)).status, 404);
  assert.equal((await call(`/api/avatars/${id}`, 'DELETE', undefined, { origin: 'http://evil.example' })).status, 403);
  for (const [path, method] of [['/api/avatars', 'GET'], [`/api/avatars/${id}`, 'DELETE'], [`/media/avatars/${id}/idle.mp4`, 'GET']]) {
    assert.equal((await fetch(base + path, { method })).status, 401, path);
  }
  assert.deepEqual(await readdir(dir), [id]);
});

test('lists a hand-placed directory without avatar.json', async t => {
  const { dir, call } = await start(t);
  await mkdir(join(dir, 'my-cat'));
  await writeFile(join(dir, 'my-cat', 'idle.mp4'), mp4);
  await mkdir(join(dir, 'Bad Name'));
  const { avatars } = await (await call('/api/avatars')).json();
  assert.deepEqual(avatars.map(a => [a.id, a.name, Object.keys(a.scenes)]), [['my-cat', 'my-cat', ['idle']]]);
});

test('scenes, fallbacks and the built-in fallback', async () => {
  // The browser modules touch the page on load, so give them an empty one.
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.document = { querySelectorAll: () => [], addEventListener() {} };
  {
    const source = await readFile(new URL('../../public/companion.js', import.meta.url), 'utf8');
    const { clipFor, sceneSource } = await import('data:text/javascript,' + encodeURIComponent(source));
    assert.deepEqual([['working', '考えています…'], ['working', 'ファイルを読んでいます'], ['working', 'テスト中'], ['done'], ['error'], ['idle']]
      .map(args => clipFor(...args)), ['thinking', 'pc', 'making', 'celebrate', 'error', 'idle']);
    const only = { idle: 'i' };
    for (const name of ['thinking', 'pc', 'making', 'celebrate', 'error']) assert.deepEqual(sceneSource(only, name), { clip: 'idle', src: 'i' });
    assert.deepEqual(sceneSource({ idle: 'i', pc: 'p' }, 'making'), { clip: 'pc', src: 'p' });
  }
});
