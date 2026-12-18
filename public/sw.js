// Caches the static shell only. API responses and uploads are never cached.
const CACHE = 'tatsuta-ui-v32';   // bump to discard cached videos and icons
// The screen's own path: / when served alone, the extension's path under xangi.
const ROOT = new URL('./', self.location).pathname;
const SHELL = [ROOT, '/style.css', '/app.js', '/markdown.js', '/choices.js', '/companion.js', '/avatars.js', '/mic.js', '/tts.js', '/dialogue.js', '/listen-fx.js', '/endpoint.js', '/conversation.js', '/vad.js', '/wake-engine.js', '/wake-audio.js', '/pwa.js', '/theme.js', '/viewport.js', '/settings.js', '/reminders.js', '/proactive.js', '/memory.js', '/google.js', '/browser-panel.js', '/terminal-panel.js', '/manifest.webmanifest'];

// Tapping a reply notification brings the app forward.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then(open => open[0]?.focus() ?? self.clients.openWindow(ROOT)));
});
const MEDIA = [
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png', '/icons/apple-touch-icon.png', '/icons/favicon-64.png', '/media/tatsuta-avatar.jpg',
  '/media/tatsuta-idle.mp4', '/media/tatsuta-pc.mp4', '/media/tatsuta-making.mp4', '/media/tatsuta-celebrate.mp4',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(async cache => {
    await cache.addAll(SHELL);
    await Promise.allSettled(MEDIA.map(path => cache.add(path)));
  }).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

// Network first, so a rebuilt UI shows up at once; the cache is the offline fallback.
async function shell(request, path) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) { await cache.put(path, response.clone()); return response; }
    if (response.status < 500) return response;
    return (await cache.match(path)) ?? response;
  } catch (error) {
    const cached = await cache.match(path);
    if (cached) return cached;
    throw error;
  }
}

// Cache first. Safari plays video only through Range requests, so slice the cached file.
async function media(request, path) {
  const cache = await caches.open(CACHE);
  let response = await cache.match(path);
  if (!response) {
    response = await fetch(path);   // without Range: the whole file
    if (response.status !== 200) return response;
    await cache.put(path, response.clone());
  }
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') ?? '');
  if (!range) return response;
  const blob = await response.blob();
  const start = Number(range[1]);
  const end = Math.min(range[2] ? Number(range[2]) : blob.size - 1, blob.size - 1);
  if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${blob.size}` } });
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': response.headers.get('content-type'),
      'Content-Range': `bytes ${start}-${end}/${blob.size}`,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    },
  });
}

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (SHELL.includes(url.pathname)) return event.respondWith(shell(request, url.pathname));
  if (MEDIA.includes(url.pathname)) return event.respondWith(media(request, url.pathname));
});
