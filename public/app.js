import { extractChoices } from './choices.js';
import { clipFor, showClip } from './companion.js';
import { setupMic } from './mic.js';
import { createTts } from './tts.js';
import { setupDialogue } from './dialogue.js';
import { createListenFx } from './listen-fx.js';
import { endpointDelay, contextualEndpoint, asksQuestion, WAIT } from './endpoint.js';
import { setupConversation } from './conversation.js';
import { setupSettings } from './settings.js';
import { setupReminders } from './reminders.js';
import { setupProactive } from './proactive.js';
import { setupMemory } from './memory.js';
import { setupBrowserPanel } from './browser-panel.js';
import { setupTerminalPanel } from './terminal-panel.js';
import { setupAvatars } from './avatars.js';

const $ = id => document.getElementById(id);
const PENDING = ['planned', 'running', 'paused', 'stopping', 'stop_failed'];
const nodes = new Map();      // turn id -> {node, key}
const waiting = new Set();    // turns seen unfinished, so their answer is revealed gradually
let turns = [], queue = { messages: [], held: false };
let optimistic = null;        // {id, message, known}: shown before the server has the turn
let pendingSend = null;       // reuses the request ID when a failed send is retried
let files = [], uploading = 0, uploadConfig, sending = false, loaded = false;
let avatarName = 'Tatsuta', viewTitle = '';
let view = 'main', threadKey = '', generation = null, mood = 'idle', moodTimer, online = true;

// What went wrong, what to do, and the head of the raw reply for checking.
function diagnosisCard(d, error) {
  const card = el('div', undefined, 'diagnosis ' + d.kind);
  card.append(el('strong', d.title));
  const list = el('ul');
  for (const line of d.advice ?? []) list.append(el('li', line));
  card.append(list);
  const details = el('details');
  details.append(el('summary', '応答の冒頭・詳細'));
  const raw = el('pre', d.raw || '（応答なし）');
  raw.className = 'raw';
  details.append(raw);
  if (error && error !== d.raw) details.append(el('div', error, 'state'));
  card.append(details);
  return card;
}

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

function button(label, action, cls) {
  const node = el('button', label, cls);
  node.type = 'button';
  node.onclick = async () => {
    node.disabled = true;
    try { $('error').textContent = ''; await action(); } catch (error) { $('error').textContent = error.message; }
    node.disabled = false;
  };
  return node;
}

async function api(path, method = 'GET', body) {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // Not signed in, or the session expired.
  if (response.status === 401) location.assign('/login');
  const data = await response.json();
  if (!response.ok) throw Error(data.error || response.statusText);
  return data;
}

// crypto.randomUUID is unavailable over plain HTTP on a LAN address.
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

/* ---------- companion ---------- */
function setStatus(state, text) {
  $('status').textContent = text;
  if (mood !== state) { mood = state; $('companion').dataset.state = state; }
  showClip(clipFor(state, text));
}

function updateCompanion(justFinished) {
  if (!online) return setStatus('error', '接続を確認しています…');
  const active = turns.find(t => t.active || ['planned', 'running', 'stopping'].includes(t.status));
  if (optimistic || active) {
    clearTimeout(moodTimer); moodTimer = undefined;
    const last = active?.progress?.at(-1)?.message;
    return setStatus('working', last || '考えています…');
  }
  if (justFinished) {
    setStatus(justFinished.status === 'succeeded' ? 'done' : 'error', justFinished.status === 'succeeded' ? 'できました！' : 'うまくいきませんでした');
    clearTimeout(moodTimer);
    moodTimer = setTimeout(() => { moodTimer = undefined; setStatus('idle', '待機中'); }, 2500);
  } else if (!moodTimer) setStatus('idle', queue.held ? '待機列は保留中です' : '待機中');
}

/* ---------- messages ---------- */
function richText(target, text) {
  target.replaceChildren();
  if (typeof renderMarkdown === 'function') target.append(renderMarkdown(text));
  else target.append(document.createTextNode(text));
}

function reveal(target, text) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden) return richText(target, text);
  const step = Math.max(2, Math.ceil(text.length / 90));
  let length = 0;
  target.classList.add('typing');
  const tick = () => {
    if (!target.isConnected) return;
    const stick = nearBottom();
    length += step;
    richText(target, text.slice(0, length));
    if (stick) scrollDown();
    if (length < text.length) return setTimeout(tick, 25);
    target.classList.remove('typing');
    target.dispatchEvent(new Event('revealed'));
  };
  tick();
}

function attachmentCard(file, kind = 'uploads') {
  const card = el('span', undefined, 'attachment');
  const url = `/api/chat/${kind}/` + encodeURIComponent(file.id);
  if (/\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(file.name)) {
    const image = el('img'); image.src = url; image.alt = ''; card.append(image);
  }
  const link = el('a', file.name); link.href = url + '?download=1'; link.download = file.name;
  card.append(link);
  return card;
}

function repositoryCard(request) {
  if (request.status === 'created') {
    const link = el('a', 'GitHubリポジトリを開く');
    if (/^https:\/\//.test(request.url)) link.href = request.url;
    link.target = '_blank'; link.rel = 'noopener noreferrer';
    return link;
  }
  if (request.status !== 'waiting') {
    return el('p', request.status === 'declined' ? 'リポジトリの作成は見送りました。'
      : request.status === 'unknown' ? '作成結果を確認できませんでした。重複を避けるためGitHubで確認してください。'
      : 'リポジトリを作成しています…', 'state');
  }
  const card = el('div', undefined, 'card');
  const name = el('input'); name.value = request.name || ''; name.placeholder = 'リポジトリ名（半角英数字・ハイフン）'; name.setAttribute('aria-label', 'リポジトリ名');
  const actions = el('div', undefined, 'actions');
  for (const [decision, label] of [['create', '作成する'], ['skip', '今回は作らない']]) {
    actions.append(button(label, async () => {
      await api('/api/github/requests/' + request.id, 'POST', { decision, name: name.value, owner: request.owner });
      await refresh();
    }));
  }
  card.append(el('div', '開発用のGitHubリポジトリも作成しますか？'), el('small', `所有者：${request.owner || '未設定'} ／ 非公開で作成`), name, actions);
  return card;
}

function renderTurn(turn, latest, animate) {
  const node = el('article', undefined, 'turn');
  node.dataset.turn = turn.id;
  // The turn where the AI used the shared browser: its small window stays here.
  if ((turn.progress ?? []).some(event => /：browser_/.test(event.message))) node.dataset.browser = '';
  for (const event of turn.progress ?? []) {
    if (/世代へ切り替えました|圧縮/.test(event.message)) node.append(el('div', '🗜 ' + event.message, 'divider'));
  }
  const user = el('div', undefined, 'user');
  user.append(el('div', turn.message, 'bubble'), ...(turn.attachments ?? []).map(file => attachmentCard(file)));
  const reply = el('div', undefined, 'reply');
  const body = el('div');
  reply.append(body);
  node.append(user, reply);

  if (turn.status === 'succeeded') {
    const text = el('div', undefined, 'bubble');
    body.append(text, ...(turn.files ?? []).map(file => attachmentCard(file, 'outputs')));
    for (const request of turn.repositories ?? []) body.append(repositoryCard(request));
    const choices = latest ? extractChoices(turn.response) : [];
    const list = el('div', undefined, 'choices');
    for (const choice of choices) list.append(button(choice, () => send(choice, [], false)));
    body.append(list);
    if (animate) {
      list.hidden = true;
      text.addEventListener('revealed', () => { const stick = nearBottom(); list.hidden = false; if (stick) scrollDown(); });
      queueMicrotask(() => reveal(text, turn.response));
    } else richText(text, turn.response);
  } else {
    const labels = { stop_failed: '停止を確認できません。実行先の確認が必要です。', stopping: '停止しています', stopped: '処理を停止しました。待機列は保留中です。', failed: '返信できませんでした。', paused: '返信が停止しています。' };
    const status = el('div', undefined, 'bubble');
    status.append(el('div', labels[turn.status] ?? '考えています', 'state' + (labels[turn.status] ? '' : ' dots')));
    if (turn.diagnosis) status.append(diagnosisCard(turn.diagnosis, turn.error));
    else if (turn.error) status.append(el('div', turn.error, 'state'));
    body.append(status);
  }
  const actions = el('div', undefined, 'actions');
  if (['planned', 'paused'].includes(turn.status) && !turn.uncertain && !turn.active) {
    actions.append(button('返信を再開', async () => { await api(`/api/chat/messages/${encodeURIComponent(turn.id)}/resume`, 'POST', {}); await refresh(); }));
  }
  if (turn.status !== 'succeeded' && (turn.active || PENDING.includes(turn.status))) {
    actions.append(button('処理を停止', async () => { await api(`/api/chat/messages/${encodeURIComponent(turn.id)}/stop`, 'POST', {}); await refresh(); }));
  }
  body.append(actions);
  if (turn.progress?.length && turn.status !== 'succeeded') {
    const details = el('details', undefined, 'progress');
    details.open = true;
    details.append(el('summary', '処理の経過'), ...turn.progress.slice(-6).map(event =>
      el('div', new Date(event.created_at).toLocaleTimeString('ja-JP') + ' ' + event.message)));
    body.append(details);
  }
  return node;
}

const nearBottom = () => $('scroller').scrollHeight - $('scroller').scrollTop - $('scroller').clientHeight < 140;
const scrollDown = () => { $('scroller').scrollTop = $('scroller').scrollHeight; };

function renderMessages() {
  if (view !== 'main') return;
  const stick = !loaded || nearBottom();
  if (optimistic && (turns.some(t => t.id === optimistic.id) || queue.messages.some(m => m.id === optimistic.id))) optimistic = null;
  const ids = new Set(turns.map(t => t.id));
  for (const [id, entry] of nodes) if (!ids.has(id)) { entry.node.remove(); nodes.delete(id); }
  turns.forEach((turn, index) => {
    const latest = index === turns.length - 1 && !optimistic && !queue.messages.length;
    // A finished answer must not be rebuilt by late flag changes, which would cut off its reveal.
    const key = JSON.stringify(turn.status === 'succeeded' ? [turn.response, turn.repositories, latest] : [{ ...turn, checkedAt: undefined }, latest]);
    const old = nodes.get(turn.id);
    if (old?.key === key) return;
    const animate = turn.status === 'succeeded' && waiting.delete(turn.id);
    if (turn.status !== 'succeeded') waiting.add(turn.id);
    const node = renderTurn(turn, latest, animate);
    if (old) old.node.replaceWith(node); else $('messages').append(node);
    nodes.set(turn.id, { node, key });
  });
  document.querySelector('#messages>.optimistic')?.remove();
  if (optimistic) {
    const node = el('article', undefined, 'turn optimistic');
    const user = el('div', undefined, 'user'); user.append(el('div', optimistic.message || '添付ファイル', 'bubble'));
    const reply = el('div', undefined, 'reply'); reply.append(el('div', '送信しています', 'bubble state dots'));
    node.append(user, reply);
    $('messages').append(node);
  }
  $('empty').hidden = !loaded || turns.length > 0 || Boolean(optimistic);
  document.dispatchEvent(new CustomEvent('tatsuta:messages-rendered'));
  if (stick) scrollDown();
}

/* ---------- queue ---------- */
function renderQueue() {
  const show = queue.messages.length > 0 || queue.held;
  $('queue').hidden = !show;
  // A paused reply also blocks the queue; releasing resumes it first.
  const blocked = queue.held || turns.some(t => t.status === 'paused' && !t.uncertain && !t.active);
  const key = JSON.stringify([queue, blocked]);
  if ($('queue').dataset.key === key) return;
  $('queue').dataset.key = key;
  const rows = queue.messages.map(message => {
    const row = el('div', undefined, 'queued');
    row.append(el('span', '⏳ ' + (message.message || '添付ファイル')), button('削除', async () => {
      await api('/api/chat/queue/' + encodeURIComponent(message.id), 'DELETE'); await refresh();
    }));
    return row;
  });
  const head = el('div', queue.held ? '待機メッセージ（保留中）' : '待機メッセージ', 'state');
  const release = blocked ? [button('待機列の処理を開始', async () => { await api('/api/chat/queue/release', 'POST', {}); await refresh(); })] : [];
  $('queue').replaceChildren(head, ...rows, ...release);
}

/* ---------- context gauge and notices ---------- */
function notice(text) {
  $('notice').querySelector('span').textContent = text;
  $('notice').hidden = false;
}
$('notice').querySelector('button').onclick = () => { $('notice').hidden = true; };

async function refreshContext() {
  const context = await api('/api/chat/context');
  const percent = Math.round(context.ratio * 100);
  const format = n => n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
  $('context-label').textContent = `約${percent}%`;
  $('context-bar').value = Math.min(percent, 100);
  $('context').title = `推定 ${format(context.usedTokens)} / ${format(context.budgetTokens)} トークン（70%で圧縮準備、85%で会話を切り替え）`;
  $('context').className = percent >= 85 ? 'high' : percent >= 70 ? 'warn' : '';
  const checkpoint = context.lastCheckpoint;
  if (generation !== null && context.generation > generation) {
    notice(`🗜 会話を圧縮して切り替えました。以前の内容は引き継ぎ要約から参照します。`);
  } else if (checkpoint?.status === 'prepared') {
    const key = 'tatsuta-checkpoint-' + checkpoint.id;
    if (!sessionStorage.getItem(key)) { sessionStorage.setItem(key, '1'); notice('🗜 会話が長くなってきたため、圧縮の準備（引き継ぎ要約の保存）ができました。'); }
  }
  generation = context.generation;
}

/* ---------- read aloud ---------- */
const prefsNow = () => settings?.prefs ?? {};
const tts = createTts({ prefs: prefsNow });
let dialogueMode, talkMode;
// Dialogue mode always reads answers; otherwise the setting decides.
function readAloud(turn) {
  if (turn.status !== 'succeeded' || !turn.response) return;
  const voiceOn = Boolean(dialogueMode?.on || talkMode?.on);
  if (!voiceOn && !prefsNow().tts) return;
  if (talkMode?.on) { if (!talkMode.canSpeak()) return; }   // conversation mode listens all the time: only skip while the user is talking
  else if (mic.active) return;   // the user is already talking
  tts.speak(turn.response);
}
tts.subscribe(speaking => { $('tts-stop').hidden = !speaking; });
$('tts-stop').onclick = () => tts.cancel();

/* ---------- polling ---------- */
async function load() {
  const [history, queued] = await Promise.all([api('/api/chat/messages'), api('/api/chat/queue')]);
  const unfinished = new Set(turns.filter(t => PENDING.includes(t.status)).map(t => t.id));
  if (optimistic) unfinished.add(optimistic.id);
  turns = history; queue = queued; online = true;
  const finished = loaded ? turns.find(t => !PENDING.includes(t.status) && (unfinished.has(t.id) || (optimistic?.id === t.id))) : undefined;
  renderMessages();
  renderQueue();
  loaded = true;
  $('empty').hidden = view !== 'main' || turns.length > 0 || Boolean(optimistic);
  updateCompanion(finished);
  if (finished) {
    readAloud(finished);
    refreshContext().catch(() => {});
    settings.notify(finished).catch(error => console.warn('Notification:', error));
  }
}

let loading = Promise.resolve();
const refresh = () => (loading = loading.catch(() => {}).then(load));

function poll() {
  refresh().catch(() => { online = false; updateCompanion(); })
    .finally(() => setTimeout(poll, document.hidden ? 10_000 : turns.some(t => PENDING.includes(t.status)) ? 1200 : 3000));
}

/* ---------- sending ---------- */
async function send(message, attachments, fromComposer) {
  if (sending || uploading) return;
  tts.cancel();   // a new message cuts the old answer short
  tts.prime();
  if (fromComposer) mic.cancel();
  const content = JSON.stringify([message, attachments]);
  if (pendingSend?.content !== content) pendingSend = { content, id: newId() };
  sending = true; updateComposer(); $('error').textContent = '';
  showMain();
  optimistic = { id: pendingSend.id, message };
  waiting.add(pendingSend.id);
  if (fromComposer) { $('message').value = ''; resize(); }
  renderMessages(); scrollDown(); updateCompanion();
  try {
    await api('/api/chat/messages', 'POST', { id: pendingSend.id, message, attachments });
    pendingSend = null;
    if (fromComposer) files = [];
  } catch (error) {
    optimistic = null;
    if (fromComposer && !$('message').value) { $('message').value = message; resize(); }
    $('error').textContent = error.message;
    renderMessages(); updateCompanion();
  } finally { sending = false; updateComposer(); }
  await refresh().catch(() => {});
}

function updateComposer() {
  $('send').disabled = sending || uploading > 0;
  $('attach').disabled = sending;
  $('previews').replaceChildren(...files.map(file => {
    const card = el('span', undefined, 'attachment');
    card.append(el('span', '📎 ' + file.name), button('×', () => { files = files.filter(f => f !== file); updateComposer(); }));
    return card;
  }));
}

async function addFiles(incoming) {
  uploading++; updateComposer(); $('error').textContent = '';
  const errors = [];
  try {
    uploadConfig ||= await api('/api/chat/upload-config');
    for (const file of incoming) {
      if (files.length >= 10) { errors.push('ファイルは最大10件まで添付できます'); break; }
      if (file.size > uploadConfig.uploadMaxBytes) { errors.push(file.name + ': サイズが上限を超えています'); continue; }
      const body = new FormData(); body.append('file', file);
      const response = await fetch('/api/chat/uploads', { method: 'POST', body });
      const data = await response.json();
      if (!response.ok) errors.push(file.name + ': ' + (data.error || 'アップロードできませんでした'));
      else files.push(...data.files);
      for (const rejected of data.rejected ?? []) errors.push(rejected.name + ': ' + rejected.reason);
    }
  } catch (error) { errors.push(error.message); }
  uploading--; updateComposer();
  $('error').textContent = errors.join('\n');
}
// Serialised so parallel paste/drop cannot exceed the attachment limit.
let uploads = Promise.resolve();
const queueFiles = incoming => { uploads = uploads.then(() => addFiles(incoming)); };

function resize() {
  const input = $('message');
  input.style.height = 'auto';
  input.style.height = input.scrollHeight + 'px';
}

$('message').oninput = resize;
const mic = setupMic({
  button: $('mic'), note: $('mic-note'), input: $('message'),
  onText: text => { $('message').value = text; resize(); },
  Recognition: window.SpeechRecognition || window.webkitSpeechRecognition,
  secure: window.isSecureContext,
});
const fx = createListenFx({ input: $('message'), send: () => $('composer').requestSubmit() });
// Context for the end-of-utterance decision: did Tatsuta's last message ask something?
const lastReply = () => turns.findLast(t => t.status === 'succeeded' && t.response)?.response ?? '';
const endpointContext = () => ({ question: asksQuestion(lastReply()) });
// The two voice modes are exclusive: turning one on turns the other off.
const exclusive = other => state => { if (!['off', 'error'].includes(state)) other()?.stop(); };
// Mode state holders: detached elements (not in the page) that carry each mode's state for the single voice icon.
const stateEl = () => Object.assign(document.createElement('button'), { type: 'button' });
const dialogueBtn = stateEl(), dialogueLabel = document.createElement('span');
const talkBtn = stateEl(), talkLabel = document.createElement('span');
dialogueMode = setupDialogue({
  fx, speech: tts, button: dialogueBtn, label: dialogueLabel, note: $('dialogue-note'), debug: $('dialogue-debug'), mic,
  // The recognizer and its model are fetched only when the mode is first turned on.
  createEngine: async () => (await import('./wake-engine.js')).createWakeEngine(),
  silenceMs: contextualEndpoint(endpointContext),   // context-aware end of utterance (endpoint.js)
  autoSend: true,   // wake word input mode: sent as an ordinary chat message once the sentence is judged finished
  onState: exclusive(() => talkMode),
});
talkMode = setupConversation({
  fx, speech: tts, button: talkBtn, label: talkLabel, note: $('talk-note'), mic, input: $('message'),
  send: () => $('composer').requestSubmit(),
  endpoint: (text, extra) => endpointDelay(text, WAIT, { ...endpointContext(), ...extra }),
  onState: exclusive(() => dialogueMode),
});
// One voice icon: off -> pick a mode from the menu; on -> turn the active mode off.
{
  const voice = $('voice'), menuEl = $('voice-menu');
  const modes = { talk: [() => talkMode, talkBtn], dialogue: [() => dialogueMode, dialogueBtn] };
  const active = () => Object.values(modes).find(([get]) => get()?.on);
  const showMenu = open => { menuEl.hidden = !open; voice.setAttribute('aria-expanded', String(open)); };
  const sync = () => {
    const a = active(), src = a?.[1] ?? (modes.talk[1].dataset.state === 'error' ? modes.talk[1] : modes.dialogue[1]);
    voice.setAttribute('aria-pressed', String(Boolean(a)));
    voice.dataset.state = a ? src.dataset.state : (src.dataset.state === 'error' ? 'error' : 'off');
    const name = a ? (a === modes.talk ? '対話モード' : 'ウェイクワードモード') : '';
    // Icon changes while a mode is on: the icon itself is the off button.
    $('voice-icon').innerHTML = a ? '<rect x="7" y="7" width="10" height="10" rx="2"/>' : '<path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"/>';
    voice.title = a ? `${name}中：押すとオフ` : '音声モード：押すと対話モード／ウェイクワードモードを選べます。';
    voice.setAttribute('aria-label', a ? `音声モード：${name}（押すとオフ）` : '音声モード：オフ（押すとモードを選択）');
    if (a) showMenu(false);
  };
  const observer = new MutationObserver(sync);
  for (const [, el] of Object.values(modes)) observer.observe(el, { attributes: true, attributeFilter: ['aria-pressed', 'data-state'] });
  voice.onclick = () => {
    const a = active();
    if (a) { a[0]().stop(); showMenu(false); sync(); } else showMenu(menuEl.hidden);
  };
  menuEl.onclick = event => {
    const mode = event.target.closest('[data-mode]')?.dataset.mode;
    if (!mode) return;
    showMenu(false);
    modes[mode][1].click();   // reuse each mode's own start-up path (permission prompts, notes)
  };
  document.addEventListener('click', event => { if (!menuEl.hidden && !event.target.closest('#voice-ctl')) showMenu(false); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') showMenu(false); });
  sync();
}
$('message').onkeydown = event => {
  // On touch keyboards Enter inserts a newline; the button sends.
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !matchMedia('(pointer: coarse)').matches) {
    event.preventDefault(); $('composer').requestSubmit();
  }
};
$('message').onpaste = event => {
  const pasted = [...event.clipboardData.files];
  if (pasted.length) { event.preventDefault(); queueFiles(pasted); }
};
$('composer').onsubmit = event => {
  event.preventDefault();
  const message = $('message').value.trim();
  if (message || files.length) send(message, files.map(f => f.id), true);
};
$('attach').onclick = () => $('files').click();
$('files').onchange = event => { queueFiles([...event.target.files]); event.target.value = ''; };
for (const type of ['dragover', 'drop']) document.addEventListener(type, event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  $('composer').classList.toggle('dragging', type === 'dragover');
  if (type === 'drop') queueFiles([...event.dataTransfer.files]);
});
document.addEventListener('dragleave', event => { if (!event.relatedTarget) $('composer').classList.remove('dragging'); });

/* ---------- sidebar and project threads ---------- */
function menu(open) {
  document.body.classList.toggle('menu-open', open);
  $('menu').setAttribute('aria-expanded', String(open));
  $('scrim').hidden = !open;
}
$('menu').onclick = () => menu(true);
$('scrim').onclick = () => menu(false);
document.addEventListener('keydown', event => { if (event.key === 'Escape') menu(false); });

// Under the avatar: its name in the main chat, the project's name in a project thread.
function showTitle() {
  $('title').textContent = view === 'main' ? avatarName : viewTitle;
  for (const video of document.querySelectorAll('video.avatar')) video.setAttribute('aria-label', avatarName);
}
function select(id, title) {
  view = id; threadKey = ''; viewTitle = title ?? '';
  showTitle();
  for (const node of document.querySelectorAll('.thread')) node.removeAttribute('aria-current');
  (id === 'main' ? $('nav-main') : document.querySelector(`[data-project="${CSS.escape(id)}"]`))?.setAttribute('aria-current', 'page');
  $('messages').hidden = id !== 'main';
  $('thread-view').hidden = id === 'main';
  $('empty').hidden = id !== 'main' || !loaded || turns.length > 0;
  menu(false);
}
function showMain() { if (view !== 'main') { select('main'); renderMessages(); scrollDown(); } }
$('nav-main').onclick = () => { select('main'); renderMessages(); scrollDown(); };

let projects = [];
async function refreshProjects() {
  projects = await api('/api/projects');
  const list = projects.map(project => {
    const item = el('button', '↳ ' + project.name, 'thread sub');
    item.type = 'button';
    item.dataset.project = project.id;
    if (view === project.id) item.setAttribute('aria-current', 'page');
    item.onclick = () => { select(project.id, project.name); $('thread-view').replaceChildren(el('p', '読み込んでいます…', 'state')); refreshThread().catch(e => { $('error').textContent = e.message; }); };
    return item;
  });
  $('threads').replaceChildren(...(list.length ? list : [el('div', 'まだありません', 'state sub')]));
}

async function refreshThread() {
  const id = view;
  if (id === 'main') return;
  const plans = await api(`/api/projects/${encodeURIComponent(id)}/plans`);
  const project = projects.find(p => p.id === id);
  const key = JSON.stringify([plans, project]);
  if (view !== id || key === threadKey) return;
  threadKey = key;
  const head = el('div', undefined, 'card');
  head.append(el('strong', project?.name ?? 'プロジェクト'), el('div', project?.purpose ?? '', 'bubble'));
  if (project?.nextAction) head.append(el('div', '次の作業：' + project.nextAction, 'state'));
  head.append(button('メインチャットで相談する', () => {
    showMain();
    mic.cancel();
    $('message').value = `プロジェクト「${project?.name ?? ''}」について：`;
    resize(); $('message').focus();
  }));
  const cards = [...plans].reverse().flatMap(plan => plan.steps.map(step => {
    const card = el('div', undefined, 'card');
    card.append(el('div', `${step.role} · ${step.status}`, 'state'), el('div', step.description, 'bubble'));
    if (step.result || step.error) {
      const details = el('details');
      const text = el('div', undefined, 'bubble');
      richText(text, step.error || step.result);
      details.append(el('summary', step.error ? 'エラー' : '結果'), text);
      card.append(details);
    }
    return card;
  }));
  $('thread-view').replaceChildren(head, ...(cards.length ? cards : [el('p', '作業の記録はまだありません。', 'state')]));
}

async function refreshModels() {
  const { roles, defaults } = await api('/api/settings');
  $('model-list').replaceChildren(...Object.entries(defaults).flatMap(([role, config]) =>
    [el('dt', roles[role] ?? role), el('dd', [config.backend, config.model, config.reasoning].filter(Boolean).join(' / '))]));
}
$('models').ontoggle = () => { if ($('models').open) refreshModels().catch(e => { $('error').textContent = e.message; }); };

function pollSlow() {
  Promise.allSettled([refreshContext(), refreshProjects().then(refreshThread)])
    .finally(() => setTimeout(pollSlow, document.hidden ? 30_000 : 8000));
}

const settings = setupSettings({ api, tts, turns: () => turns, onChange: prefs => { avatarName = prefs.name; showTitle(); showClip(clipFor(mood, $('status').textContent)); } });
$('open-settings').addEventListener('click', () => menu(false));
setupAvatars({ prefs: settings.prefs, save: settings.save });
setupReminders({ api, prefs: settings.prefs });
setupProactive({ api, prefs: settings.prefs });
$('open-reminders').addEventListener('click', () => menu(false));
setupMemory({ api });
$('open-memories').addEventListener('click', () => menu(false));
setupBrowserPanel({ api });
setupTerminalPanel();
$('open-browser').addEventListener('click', () => menu(false));

updateComposer();
poll();
pollSlow();
