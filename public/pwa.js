// Service worker registration and the "add to home screen" banner.
// Both need a secure context: HTTPS, or http://localhost.
const banner = document.getElementById('install');
const text = document.getElementById('install-text');
const add = document.getElementById('install-add');
const KEY = 'tatsuta-install-dismissed';
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const dismissed = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
let prompt = null;

// Inside xangi (framed) the screen is part of xangi, not an installable app: no offline cache, which
// could keep serving old files after the extension is updated, and no install banner.
const framed = window.self !== window.top;
if ('serviceWorker' in navigator && !framed) {
  navigator.serviceWorker.register('/sw.js').catch(error => console.warn('Service worker:', error));
} else if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then(list => list.forEach(r => r.unregister())).catch(() => {});
}

function show(message, canInstall) {
  if (standalone || framed || dismissed()) return;
  text.textContent = message;
  add.hidden = !canInstall;
  banner.hidden = false;
}

addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  prompt = event;
  show('Tatsutaをホーム画面に追加すると、アプリのように使えます。', true);
});
addEventListener('appinstalled', () => { banner.hidden = true; });

add.onclick = async () => {
  if (!prompt) return;
  banner.hidden = true;
  await prompt.prompt();
  prompt = null;
};
document.getElementById('install-close').onclick = () => {
  banner.hidden = true;
  try { localStorage.setItem(KEY, '1'); } catch { /* private mode */ }
};

// iOS has no beforeinstallprompt. iPadOS reports itself as a Mac with a touch screen.
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (ios) show('ホーム画面に追加：共有ボタン（□↑）を押して「ホーム画面に追加」を選んでください。', false);
