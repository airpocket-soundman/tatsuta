import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
// @ts-ignore: plain JavaScript module
import { createAvatars } from './avatars.mjs';

// The main screen: chat with the avatar, voice, reminders, memories, the shared browser and settings (PWA).
// Every file is listed here; nothing else under public/ is served by this module.
const scripts = ['app', 'choices', 'companion', 'avatars', 'mic', 'tts', 'dialogue', 'listen-fx', 'endpoint', 'conversation', 'vad',
  'wake-engine', 'wake-audio', 'pwa', 'theme', 'viewport', 'settings', 'reminders', 'proactive', 'memory', 'google', 'browser-panel', 'terminal-panel', 'sw', 'markdown'];
const files: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/admin.css': ['admin.css', 'text/css'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  ...Object.fromEntries(scripts.map(name => [`/${name}.js`, [`${name}.js`, 'text/javascript']])),
};
type Binary = [URL, string, Record<string, string>?];
const at = (path: string) => new URL('../' + path, import.meta.url);
const immutable = { 'Cache-Control': 'public, max-age=31536000, immutable' };
const binaries: Record<string, Binary> = {
  // Optional animations (not bundled; see docs/avatars.md). Without them the still image is shown.
  ...Object.fromEntries(['pc', 'making', 'celebrate'].map(name => [`/media/tatsuta-${name}.mp4`, [at(`public/media/tatsuta-${name}.mp4`), 'video/mp4']])),
  // The idle source does not end where it starts, so the forward-and-back version is played to loop without a cut.
  '/media/tatsuta-idle.mp4': [at('public/media/tatsuta-idle-loop.mp4'), 'video/mp4'],
  '/media/tatsuta-avatar.jpg': [at('public/media/tatsuta-avatar.jpg'), 'image/jpeg'],
  ...Object.fromEntries(['icon-192', 'icon-512', 'maskable-512', 'apple-touch-icon', 'favicon-64'].map(name =>
    [`/icons/${name}.png`, [at(`public/icons/${name}.png`), 'image/png']])),
  // Wake word recognizer, fetched by the Dockerfile or `npm run wake:fetch` (not in the repository).
  // Only this worker may compile WASM and generate code (Emscripten needs both); the page keeps default-src 'self'.
  '/wake/vosk-worker-0.0.8.js': [at('wake/vosk-worker-0.0.8.js'), 'text/javascript; charset=utf-8', {
    ...immutable,
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; connect-src 'self' data:",
  }],
  '/wake/vosk-model-small-ja-0.22.tar.gz': [at('wake/vosk-model-small-ja-0.22.tar.gz'), 'application/gzip', immutable],
  '/wake/NOTICE.txt': [at('wake/NOTICE.txt'), 'text/plain; charset=utf-8'],
};
/** Served without a login: the browser fetches the manifest and its icons without cookies. */
export const openPaths = /^\/(manifest\.webmanifest|icons\/[\w-]+\.png|media\/tatsuta-avatar\.jpg)$/;

const sendJson = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
};

// Safari requires Range support to play video.
async function sendBinary(req: IncomingMessage, res: ServerResponse, [file, type, extra]: Binary) {
  let body: Buffer;
  try { body = await readFile(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return sendJson(res, 404, { error: 'Not found' });
    throw error;
  }
  const headers: Record<string, string | number> = { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff', ...extra };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let status = 200;
  if (range && (range[1] || range[2])) {
    const size = body.length;
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    body = body.subarray(start, end + 1);
  }
  headers['Content-Length'] = body.length;
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

/**
 * Serves the main screen and the avatars added from it. The caller has already checked the login.
 * `prefix` is the path xangi mounts the extension under; absolute paths in the files are moved below it.
 */
// xangi's recommended ui.path entry (as in xangi-avatar and xangi-terminal): move xangi's frame to
// ./service/, where this server serves the screen under its own CSP. xangi's /ui CSP allows inline
// code only, so the screen itself cannot be served there.
const XANGI_ENTRY = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>Tatsuta</title></head>'
  + '<body><p>Tatsutaへ接続中…</p><script>location.replace(new URL("./service/", location.href).href)</script></body></html>';

export function createUi({ avatarDir, prefix = '', frameAncestors = "'none'" }: { avatarDir: string; prefix?: string; frameAncestors?: string }) {
  const render = (source: string) => prefix
    ? source.replace(/(["'`])\/(?=(api|media|icons|wake|vendor|login|logout|settings|manifest\.webmanifest|[\w-]+\.(js|css))\b)/g, '$1' + prefix + '/')
    : source;
  const avatars = createAvatars({
    dir: avatarDir, authorize: () => 200, send: sendJson,
    sendFile: (req: IncomingMessage, res: ServerResponse, [href, type]: [string, string]) => sendBinary(req, res, [new URL(href), type]),
  });
  return async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const get = req.method === 'GET' || req.method === 'HEAD';
    if (get && url.pathname === '/ui') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': `default-src 'none'; script-src 'unsafe-inline'; frame-ancestors ${frameAncestors}`,
      });
      res.end(XANGI_ENTRY);
      return true;
    }
    if (get && Object.hasOwn(files, url.pathname)) {
      const [name, type] = files[url.pathname];
      let body = render(await readFile(at('public/' + name), 'utf8'));
      // A manifest cannot use media queries; theme.js asks for the launch colour it needs.
      // No top-level theme_color: Chrome on Android would keep that one colour for the installed
      // app's system bars even in dark mode. meta theme-color colours the running page.
      if (url.pathname === '/manifest.webmanifest' && url.searchParams.get('theme') === 'dark') {
        body = JSON.stringify({ ...JSON.parse(body), background_color: '#1f1d1a' });
      }
      res.writeHead(200, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors ${frameAncestors}`,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    }
    if (get && Object.hasOwn(binaries, url.pathname)) { await sendBinary(req, res, binaries[url.pathname]); return true; }
    return avatars(req, res, url.pathname);
  };
}
