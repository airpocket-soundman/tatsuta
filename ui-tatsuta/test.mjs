// node --test ui-tatsuta/test.mjs  (uses a fake upstream; the real Tatsuta is not touched)
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createUiServer } from './server.mjs';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

test('serves the UI and proxies only the allowed paths', async t => {
  const seen = [];
  const upstream = createServer((req, res) => { seen.push([req.url, req.headers.origin]); res.end('{"ok":true}'); });
  const ui = createUiServer(await listen(upstream));
  const base = await listen(ui);
  t.after(() => { ui.close(); upstream.close(); });

  assert.match(await (await fetch(base + '/')).text(), /Tatsuta Chat UI/);
  assert.deepEqual(await (await fetch(base + '/api/chat/context', { headers: { origin: base } })).json(), { ok: true });
  assert.equal((await fetch(base + '/api/chat/messages', { method: 'POST', headers: { origin: 'http://evil.example' }, body: '{}' })).status, 403);
  assert.equal((await fetch(base + '/api/terminal/open', { method: 'POST' })).status, 404);
  assert.equal((await fetch(base + '/api/mcp', { method: 'POST' })).status, 404);
  assert.equal((await fetch(base + '/api/defaults/design', { method: 'PUT', body: '{}' })).status, 404);
  assert.equal((await fetch(base + '/api/defaults/main', { method: 'PUT', headers: { origin: base }, body: '{}' })).status, 200);
  assert.deepEqual(seen, [['/api/chat/context', undefined], ['/api/defaults/main', undefined]]);
});

test('forwards the limits and shows unknown values as such', async t => {
  const upstream = createServer((req, res) => res.end(req.url));
  const ui = createUiServer(await listen(upstream));
  const base = await listen(ui);
  t.after(() => { ui.close(); upstream.close(); });
  assert.equal(await (await fetch(base + '/api/usage')).text(), '/api/usage');

  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./public/settings.js', import.meta.url), 'utf8');
  const { limitText } = await import('data:text/javascript,' + encodeURIComponent(source));
  assert.match(limitText({ fiveHour: { utilization: 41.6, resetsAt: null } }, 'fiveHour'), /^42% 使用・リセット時刻は未取得/);
  assert.equal(limitText({ sevenDay: null, message: '取得に失敗しました（HTTP 401）' }, 'sevenDay'), '未取得（取得に失敗しました（HTTP 401））');
  assert.equal(limitText(undefined, 'fiveHour'), '未取得（値がありません）');
});

test('reports an unreachable upstream', async t => {
  const ui = createUiServer('http://127.0.0.1:1');
  const base = await listen(ui);
  t.after(() => ui.close());
  assert.equal((await fetch(base + '/api/chat/queue')).status, 502);
});

test('serves the PWA files and video ranges locally', async t => {
  const ui = createUiServer('http://127.0.0.1:1');   // none of these may reach the upstream
  const base = await listen(ui);
  t.after(() => ui.close());
  const manifest = await (await fetch(base + '/manifest.webmanifest')).json();
  assert.equal(manifest.name, 'Tatsuta');
  assert.equal(manifest.display, 'standalone');
  for (const path of ['/sw.js', '/pwa.js', '/companion.js', '/mic.js', '/theme.js', '/settings.js']) assert.equal((await fetch(base + path)).status, 200);
  // The still avatar is bundled; the videos are optional (assets/README.md).
  assert.equal((await fetch(`${base}/media/tatsuta-avatar.jpg`)).status, 200);
  for (const name of ['idle', 'pc', 'making', 'celebrate']) {
    const part = await fetch(`${base}/media/tatsuta-${name}.mp4`, { headers: { range: 'bytes=0-1' } });
    if (part.status === 404) continue;
    assert.equal(part.status, 206);
    assert.match(part.headers.get('content-range'), /^bytes 0-1\/\d+$/);
    assert.equal((await part.arrayBuffer()).byteLength, 2);
  }
});

test('the header and the seamless idle loop', async t => {
  const ui = createUiServer('http://127.0.0.1:1');
  const base = await listen(ui);
  t.after(() => ui.close());
  const html = await (await fetch(base + '/')).text();
  assert.doesNotMatch(html, /float-settings/);   // settings are opened from the menu only
  assert.match(html, /id="open-settings"/);
  assert.match(html, /id="pref-name"/);
  const css = await (await fetch(base + '/style.css')).text();
  assert.match(css, /header\{[^}]*background:var\(--shade\);pointer-events:none/);
  assert.equal(css.match(/--shade:linear-gradient/g).length, 2);   // light and dark
  assert.match(html, /data-clip="idle"/);
  const { readFile } = await import('node:fs/promises');
  // The repository ships only a still avatar; the videos are optional (see assets/README.md).
  const loop = await readFile(new URL('./assets/tatsuta-idle-loop.mp4', import.meta.url)).catch(() => null);
  const served = await fetch(base + '/media/tatsuta-idle.mp4');
  if (loop) assert.ok(loop.equals(Buffer.from(await served.arrayBuffer())));
  else assert.equal(served.status, 404);
});

test('quiet hours and the send count', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./public/settings.js', import.meta.url), 'utf8');
  const { inQuiet, sentSince } = await import('data:text/javascript,' + encodeURIComponent(source));
  const night = { quiet: true, quietFrom: '22:00', quietTo: '07:00' };
  const at = (hour, minute = 0) => new Date(2026, 0, 1, hour, minute);
  assert.deepEqual([at(21, 59), at(22), at(3), at(6, 59), at(7)].map(time => inQuiet(night, time)), [false, true, true, true, false]);
  assert.equal(inQuiet({ ...night, quiet: false }, at(3)), false);
  assert.equal(inQuiet({ quiet: true, quietFrom: '12:00', quietTo: '13:00' }, at(12, 30)), true);
  const now = Date.parse('2026-01-02T00:00:00Z');
  assert.equal(sentSince([{ createdAt: '2026-01-01T23:00:00Z' }, { createdAt: '2026-01-01T10:00:00Z' }], 5, now), '1件');
});

test('one-tap choices', async () => {
  // choices.js is a browser ES module; load it without requiring a package.json here.
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./public/choices.js', import.meta.url), 'utf8');
  const { extractChoices } = await import('data:text/javascript,' + encodeURIComponent(source));
  assert.deepEqual(extractChoices('どれにしますか？\n- 設計\n- 実装'), ['設計', '実装']);
  assert.deepEqual(extractChoices('案です。\n\n1. A案\n2. B案\n\nどちらがよいですか？'), ['A案', 'B案']);
  assert.deepEqual(extractChoices('このまま進めますか？'), ['はい', 'いいえ']);
  assert.deepEqual(extractChoices('何を作りますか？'), []);
  assert.deepEqual(extractChoices('完了しました。\n- a.js\n- b.js'), []);
});

test('dictation', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./public/mic.js', import.meta.url), 'utf8');
  const { setupMic } = await import('data:text/javascript,' + encodeURIComponent(source));
  const make = options => {
    const listeners = {};
    const button = { classList: { toggle: (name, on) => { button.listening = on; } }, setAttribute() {} };
    const note = {}, input = { value: '前: ', addEventListener: (type, fn) => { listeners[type] = fn; } };
    const mic = setupMic({ button, note, input, onText: text => { input.value = text; }, secure: true, ...options });
    return { mic, button, note, input, listeners };
  };

  const unsupported = make({ Recognition: undefined });
  assert.equal(unsupported.button.disabled, true);
  assert.match(unsupported.note.textContent, /対応していません/);
  const insecure = make({ Recognition: class {}, secure: false });
  assert.equal(insecure.button.disabled, true);
  assert.match(insecure.note.textContent, /HTTPS/);

  let session;
  class Recognition { constructor() { session = this; } start() {} stop() { this.stopped = true; } abort() { this.aborted = true; } }
  const ui = make({ Recognition });
  const hear = text => session.onresult({ results: [[{ transcript: text }]] });
  ui.button.onclick();
  assert.equal(session.lang, 'ja-JP');
  assert.equal(ui.button.listening, true);
  assert.match(ui.note.textContent, /聞き取り中/);
  hear('こん'); hear('こんにちは');
  assert.equal(ui.input.value, '前: こんにちは');
  ui.button.onclick();
  assert.equal(session.stopped, true);
  session.onend();
  assert.equal(ui.button.listening, false);
  assert.equal(ui.note.hidden, true);

  ui.button.onclick();
  session.onerror({ error: 'not-allowed' }); session.onend();
  assert.match(ui.note.textContent, /許可されていません/);
  assert.equal(ui.button.disabled, undefined);   // can be retried

  ui.button.onclick();
  ui.input.value = '';
  ui.mic.cancel();   // sent
  hear('遅れて届いた結果');
  assert.equal(session.aborted, true);
  assert.equal(ui.input.value, '');

  ui.button.onclick();
  session.aborted = false;
  ui.listeners.input();   // typing
  assert.equal(session.aborted, true);
  assert.equal(ui.button.listening, false);
});

test('forwards reminders and closes the upstream event stream with the browser', async t => {
  let upstreamClosed;
  const closed = new Promise(resolve => { upstreamClosed = resolve; });
  const upstream = createServer((req, res) => {
    res.on('close', upstreamClosed);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('retry: 3000\n\n');
  });
  const ui = createUiServer(await listen(upstream));
  const base = await listen(ui);
  t.after(() => { ui.closeAllConnections(); upstream.closeAllConnections(); ui.close(); upstream.close(); });
  assert.equal((await fetch(base + '/reminders.js')).status, 200);
  const abort = new AbortController();
  const stream = await fetch(base + '/api/reminders/events', { signal: abort.signal });
  await stream.body.getReader().read();
  abort.abort();
  await closed;
}, { timeout: 5000 });

test('serves the memory screen and forwards its API', async t => {
  const seen = [];
  const upstream = createServer((req, res) => { seen.push([req.method, req.url]); res.end('{"ok":true}'); });
  const ui = createUiServer(await listen(upstream));
  const base = await listen(ui);
  t.after(() => { ui.close(); upstream.close(); });
  assert.equal((await fetch(base + '/memory.js')).status, 200);
  assert.match(await (await fetch(base + '/')).text(), /id="memory-list"/);
  await fetch(base + '/api/memories');
  await fetch(base + '/api/memories/3', { method: 'DELETE', headers: { origin: base } });
  assert.deepEqual(seen, [['GET', '/api/memories'], ['DELETE', '/api/memories/3']]);

  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./public/memory.js', import.meta.url), 'utf8');
  const { extractionNote, describeSource } = await import('data:text/javascript,' + encodeURIComponent(source));
  assert.match(extractionNote({ enabled: true, pending: 0, lastError: 'x' }), /失敗/);
  assert.equal(extractionNote({ enabled: true, pending: 0, lastError: '' }), '');
  assert.match(describeSource({ createdAt: '2026-12-16T00:00:00Z', action: 'update', quote: 'q', previous: 'p' }), /訂正「q」（訂正前：p）/);
});

test('the launch colours follow the theme, and notices are forwarded', async t => {
  const upstream = createServer((req, res) => res.end(req.url));
  const ui = createUiServer(await listen(upstream));
  const base = await listen(ui);
  t.after(() => { ui.close(); upstream.close(); });
  const colours = async query => { const m = await (await fetch(base + '/manifest.webmanifest' + query)).json(); return [m.background_color, m.theme_color, m.color_scheme_dark.theme_color]; };
  assert.deepEqual(await colours('?theme=dark'), ['#1f1d1a', undefined, '#1f1d1a']);
  assert.deepEqual(await colours('?theme=light'), ['#faf9f5', undefined, '#1f1d1a']);
  assert.equal((await fetch(base + '/proactive.js')).status, 200);
  assert.equal(await (await fetch(base + '/api/proactive')).text(), '/api/proactive');

  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./public/theme.js', import.meta.url), 'utf8');
  const run = (stored, systemDark, installed, saved) => {
    const root = { dataset: {}, style: {} }, link = { getAttribute: () => null, setAttribute: (name, value) => { link[name] = value; } };
    const store = new Map([['tatsuta-settings', JSON.stringify({ theme: stored })]]);
    if (saved) store.set('tatsuta-launch-theme', saved);
    new Function('matchMedia', 'document', 'localStorage', 'addEventListener', 'window', source)(
      query => ({ matches: query.includes('standalone') ? installed : systemDark }),
      { documentElement: root, querySelector: selector => selector.startsWith('link') ? link : null, querySelectorAll: () => [] },
      { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }, () => {}, {});
    return { painted: root.style.backgroundColor, href: link.href, saved: store.get('tatsuta-launch-theme') };
  };
  const check = (args, page, launch) => assert.deepEqual(run(...args), {
    painted: page === 'dark' ? '#1f1d1a' : '#faf9f5', href: '/manifest.webmanifest?theme=' + launch, saved: launch,
  }, args.join());
  // In a browser tab the manifest follows the theme shown, which is what an install picks up.
  for (const [stored, systemDark, expected] of [['auto', true, 'dark'], ['auto', false, 'light'], ['dark', false, 'dark'], ['light', true, 'light']]) {
    check([stored, systemDark, false, 'light'], expected, expected);
  }
  // Installed: "auto" keeps the installed colour while the page still follows the device.
  check(['auto', true, true, 'light'], 'dark', 'light');
  check(['auto', false, true, 'dark'], 'light', 'dark');
  check(['auto', true, true, null], 'dark', 'dark');
  check(['dark', false, true, 'light'], 'dark', 'dark');
  check(['light', true, true, 'dark'], 'light', 'light');
});

test('the avatar name is kept, and blank falls back to Tatsuta', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./public/settings.js', import.meta.url), 'utf8');
  const { cleanName, loadPrefs } = await import('data:text/javascript,' + encodeURIComponent(source));
  assert.deepEqual(['  たつた  ', '', '   ', undefined, 5].map(cleanName), ['たつた', 'Tatsuta', 'Tatsuta', 'Tatsuta', 'Tatsuta']);
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const load = stored => {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => stored } });
    return loadPrefs().name;
  };
  try {
    assert.deepEqual([null, '{"name":"ハル"}', '{"name":""}', '{broken'].map(load), ['Tatsuta', 'ハル', 'Tatsuta', 'Tatsuta']);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original); else delete globalThis.localStorage;
  }
});

test('the tab and app icons come from this server, never from the upstream', async t => {
  const upstream = createServer((req, res) => res.end('upstream'));
  const ui = createUiServer(await listen(upstream));
  const base = await listen(ui);
  t.after(() => { ui.close(); upstream.close(); });
  const html = await (await fetch(base + '/')).text();
  assert.match(html, /rel="icon" href="\/icons\/favicon-64\.png\?v=2"/);
  assert.match(html, /rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png\?v=3"/);
  assert.doesNotMatch(html, /favicon\.svg/);
  // The files are generated by the Dockerfile, so here they may be missing; they must not be proxied.
  for (const path of ['/favicon.ico', '/apple-touch-icon.png', '/favicon.svg']) {
    assert.notEqual(await (await fetch(base + path)).text(), 'upstream', path);
  }
});

test('message colours: blue for the user, the former user colour for Tatsuta', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('./public/style.css', import.meta.url), 'utf8');
  const themes = [/^:root\{(.*)\}$/m, /^:root\[data-theme="dark"\]\{(.*)\}$/m].map(pattern =>
    Object.fromEntries(css.match(pattern)[1].split(';').map(pair => pair.split(':'))));
  const luminance = hex => {
    const full = hex.length === 4 ? '#' + [...hex.slice(1)].map(c => c + c).join('') : hex;
    const [r, g, b] = [1, 3, 5].map(i => parseInt(full.slice(i, i + 2), 16) / 255)
      .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
  assert.deepEqual(themes.map(t => [t['--user'], t['--reply']]), [['#d6eaf8', '#ede9de'], ['#0064e0', '#35322c']]);
  for (const theme of themes) {
    for (const [ink, back] of [['--user-ink', '--user'], ['--ink', '--reply'], ['--reply-muted', '--reply']]) {
      assert.ok(contrast(theme[ink], theme[back]) >= 4.5, `${ink} on ${back}`);
    }
  }
  assert.match(css, /\.turn>\.user\{[^}]*background:var\(--user\);color:var\(--user-ink\)/);
  assert.match(css, /\.turn>\.reply \.bubble\{[^}]*background:var\(--reply\)/);
});

test('the app icons are a T on a white, full-bleed ground, under new URLs', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = name => readFile(new URL(name, import.meta.url), 'utf8');
  const svg = await read('./icons-src/tatsuta-t.svg');
  assert.match(svg, /<rect width="512" height="512" fill="#FFFFFF"\/>/);
  assert.match(svg, /<g fill="#C5701F">/);
  assert.doesNotMatch(svg, /url\(#ground\)|rx=/);
  const { icons } = JSON.parse(await read('./public/manifest.webmanifest'));
  assert.ok(icons.every(icon => icon.src.endsWith('.png?v=3')));
});

test('the composer stays clear of the Android navigation bar', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = name => readFile(new URL(name, import.meta.url), 'utf8');
  const html = await read('./public/index.html');
  const css = await read('./public/style.css');
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /<script src="\/viewport\.js"><\/script>/);
  assert.match(css, /height:var\(--app-h,100dvh\)/);
  assert.match(css, /footer\{[^}]*env\(safe-area-inset-bottom\)/);
  assert.match(css, /:root\.android footer\{[^}]*padding-bottom/);
  assert.match(await read('./public/sw.js'), /'\/viewport\.js'/);
});

test('the shared browser panel is served and its API is forwarded to the upstream', async t => {
  const seen = [];
  const upstream = createServer((req, res) => { seen.push(req.method + ' ' + req.url); res.end('null'); });
  const ui = createUiServer(await listen(upstream));
  const base = await listen(ui);
  t.after(() => { ui.close(); upstream.close(); });
  const js = await fetch(base + '/browser-panel.js');
  assert.equal(js.status, 200);
  assert.match(await js.text(), /setupBrowserPanel/);
  const html = await (await fetch(base + '/')).text();
  assert.match(html, /id="browser-panel"/);
  assert.match(html, /id="browser-float"/);
  assert.match(html, /id="bp-close"[^>]*小窓に戻す/);
  const src = await (await fetch(base + '/browser-panel.js')).text();
  assert.match(src, /renderFloat/);
  assert.match(src, /tatsuta:messages-rendered/);
  assert.doesNotMatch(await (await fetch(base + '/style.css')).text(), /#browser-float\{position:fixed/);
  assert.match(src, /viewport: \{ mobile: true, width: 390/);
  assert.match(src, /ensureSized/);
  await fetch(base + '/api/browser?image=false');
  await fetch(base + '/api/browser/control', { method: 'POST', headers: { origin: base }, body: '{}' });
  assert.deepEqual(seen, ['GET /api/browser?image=false', 'POST /api/browser/control']);
});

test('markdown.js is served and wired into the shell and service worker', async () => {
  const ui = createUiServer('http://127.0.0.1:1');
  const base = await listen(ui);
  try {
    assert.equal((await fetch(base + '/markdown.js')).status, 200);
    assert.match(await (await fetch(base + '/')).text(), /<script src="\/markdown\.js">/);
  } finally { ui.close(); }
  assert.match(await readFile(new URL('./public/sw.js', import.meta.url), 'utf8'), /'\/markdown\.js'/);
});
