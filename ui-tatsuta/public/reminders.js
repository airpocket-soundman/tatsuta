// Reminder list, the in-page banner for due reminders and the opt-in device notification.
// Events arrive over /api/reminders/events. Nothing is delivered while this page is closed.
import { inQuiet } from './settings.js';

const KEY = 'tatsuta-reminders';
const REPEATS = { none: '', daily: '毎日', weekly: '毎週' };
export const eventKey = event => `${event.seq}:${event.fired_at}`;

export function describe(reminder) {
  const at = new Date(reminder.due_at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
  return [at, REPEATS[reminder.repeat]].filter(Boolean).join(' · ');
}

export function setupReminders({ api, prefs }) {
  const $ = id => document.getElementById(id);
  const notifiable = 'Notification' in window && window.isSecureContext;
  // The server replays recent events on every load, so remember what was notified and closed.
  let state = { notify: false, notified: [], closed: [] };
  try { state = { ...state, ...JSON.parse(localStorage.getItem(KEY)) }; } catch { /* keep the defaults */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* lasts until reload */ } };
  const remember = (name, key) => { state[name] = [...state[name], key].slice(-100); save(); };
  const granted = () => notifiable && Notification.permission === 'granted';

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }

  async function refresh() {
    try {
      const rows = (await api('/api/reminders')).map(reminder => {
        const item = el('li'), text = el('div'), remove = el('button', '削除');
        text.append(el('div', reminder.text), el('small', describe(reminder), 'state'));
        remove.type = 'button';
        remove.onclick = async () => {
          remove.disabled = true;
          try { await api('/api/reminders/' + encodeURIComponent(reminder.id), 'DELETE'); await refresh(); }
          catch (error) { $('reminder-status').textContent = error.message; remove.disabled = false; }
        };
        item.append(text, remove);
        return item;
      });
      $('reminder-list').replaceChildren(...rows);
      $('reminder-status').textContent = rows.length ? '' : '予定はありません。';
    } catch (error) { $('reminder-status').textContent = '読み込めません：' + error.message; }
  }

  function permission() {
    $('reminder-notify').checked = state.notify && granted();
    $('reminder-notify').disabled = !notifiable;
    $('reminder-notify-status').textContent = !notifiable ? 'このブラウザ（またはHTTP接続）では通知を使えません。画面内の表示だけになります。'
      : Notification.permission === 'denied' ? 'ブラウザの設定で通知が拒否されています。'
      : 'この画面を閉じている間は届きません。次に開いたときに画面内へ表示します。静かな時間帯は端末へ通知しません。';
  }
  $('reminder-notify').onchange = async () => {
    state.notify = $('reminder-notify').checked && await Notification.requestPermission() === 'granted';
    save();
    permission();
  };
  $('open-reminders').onclick = () => { permission(); $('reminders').showModal(); refresh(); };

  async function notify(event) {
    const key = eventKey(event);
    if (!state.notify || !granted() || inQuiet(prefs) || state.notified.includes(key)) return;
    remember('notified', key);
    const options = { body: event.text.slice(0, 120), icon: '/icons/icon-192.png', tag: 'tatsuta-reminder-' + event.seq };
    // Android Chrome only allows notifications through the service worker.
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) await registration.showNotification('Tatsutaのリマインダー', options);
    else new Notification('Tatsutaのリマインダー', options);
  }

  const shown = new Set();
  function banner(event) {
    const key = eventKey(event);
    if (shown.has(key)) return;
    shown.add(key);
    const row = el('div'), close = el('button', '確認');
    close.type = 'button';
    close.onclick = () => { remember('closed', key); row.remove(); $('due').hidden = !$('due').children.length; };
    row.append(el('span', `⏰ ${event.text}（${describe(event)}）`), close);
    $('due').append(row);
    $('due').hidden = false;
  }

  // EventSource reconnects by itself and resumes after the last event it received.
  new EventSource('/api/reminders/events').addEventListener('reminder', message => {
    const event = JSON.parse(message.data);
    if (state.closed.includes(eventKey(event))) return;
    banner(event);
    notify(event).catch(error => console.warn('Notification:', error));
    if ($('reminders').open) refresh();
  });
}
