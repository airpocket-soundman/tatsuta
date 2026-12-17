// Notices Tatsuta raised by itself: a banner in the page and an opt-in device notification.
// They are polled, so nothing arrives while this app is closed.
import { inQuiet } from './settings.js';

const KEY = 'tatsuta-proactive-notified';

export function setupProactive({ api, prefs }) {
  const box = document.getElementById('proactive');
  let notified = [], shown = '';
  try { notified = JSON.parse(localStorage.getItem(KEY)) ?? []; } catch { /* start empty */ }

  async function notify(notice) {
    if (!prefs.proactive || !('Notification' in window) || Notification.permission !== 'granted') return;
    // Not marked during quiet hours, so it is announced afterwards if it still applies.
    if (inQuiet(prefs) || notified.includes(notice.createdAt + notice.id)) return;
    notified = [...notified, notice.createdAt + notice.id].slice(-100);
    try { localStorage.setItem(KEY, JSON.stringify(notified)); } catch { /* lasts until reload */ }
    const options = { body: notice.body.slice(0, 200), icon: '/icons/icon-192.png', tag: 'tatsuta-proactive-' + notice.id };
    // Android Chrome only allows notifications through the service worker.
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) await registration.showNotification(notice.title, options);
    else new Notification(notice.title, options);
  }

  function render(notices) {
    const key = JSON.stringify(notices);
    if (key === shown) return;
    shown = key;
    box.replaceChildren(...notices.map(notice => {
      const row = document.createElement('div'), text = document.createElement('span'), close = document.createElement('button');
      text.textContent = `${notice.source === 'suggest' ? '' : '🐔 '}${notice.title}\n${notice.body}`;
      close.type = 'button';
      close.textContent = '確認';
      close.onclick = async () => {
        close.disabled = true;
        try { await api('/api/proactive/' + notice.id, 'DELETE'); await refresh(); }
        catch { close.disabled = false; }
      };
      row.append(text, close);
      return row;
    }));
    box.hidden = !notices.length;
  }

  async function refresh() {
    const notices = await api('/api/proactive');
    render(notices);
    for (const notice of notices) notify(notice).catch(error => console.warn('Notification:', error));
  }

  function poll() {
    refresh().catch(() => {}).finally(() => setTimeout(poll, 30_000));
  }
  // Frequency and quiet hours are kept in Tatsuta, because the server decides when to look.
  const $ = id => document.getElementById(id);
  const timeText = value => value ? new Date(value).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'まだありません';
  const RESULTS = { generated: '提案を作成しました', unchanged: '状況が変わっていないため、モデルは呼びませんでした', 'no-suggestion': '提案する内容はありませんでした' };
  function fill(state) {
    $('sg-enabled').checked = state.enabled;
    $('sg-interval').value = String(state.intervalMinutes);
    $('sg-quiet').checked = state.quiet;
    $('sg-quiet-from').value = state.quietFrom;
    $('sg-quiet-to').value = state.quietTo;
    const result = state.lastResult?.startsWith('failed') ? '失敗：' + state.lastResult.slice(8) : RESULTS[state.lastResult] ?? '';
    $('sg-status').textContent = `前回の確認：${timeText(state.lastRunAt)}${result ? '（' + result + '）' : ''}`;
  }
  const save = async patch => {
    try { fill(await api('/api/proactive/settings', 'PUT', patch)); }
    catch (error) { $('sg-status').textContent = '保存できませんでした：' + error.message; }
  };
  $('sg-enabled').onchange = () => save({ enabled: $('sg-enabled').checked }).then(refresh).catch(() => {});
  $('sg-interval').onchange = () => save({ intervalMinutes: Number($('sg-interval').value) });
  $('sg-quiet').onchange = () => save({ quiet: $('sg-quiet').checked });
  for (const [id, key] of [['sg-quiet-from', 'quietFrom'], ['sg-quiet-to', 'quietTo']]) $(id).onchange = () => { if ($(id).value) save({ [key]: $(id).value }); };
  $('sg-now').onclick = async () => {
    $('sg-now').disabled = true;
    $('sg-status').textContent = '確認しています…';
    try { fill(await api('/api/proactive/suggest', 'POST', {})); await refresh(); }
    catch (error) { $('sg-status').textContent = '確認できませんでした：' + error.message; }
    $('sg-now').disabled = false;
  };
  const load = () => api('/api/proactive/settings').then(fill).catch(() => {});
  load();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh().catch(() => {}); });
  poll();
}
