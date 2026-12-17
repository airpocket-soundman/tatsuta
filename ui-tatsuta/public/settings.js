// Settings dialog. Screen preferences stay in this browser; the model is saved in Tatsuta (/api/defaults/main).
export const DEFAULTS = { theme: 'auto', notify: false, quiet: false, quietFrom: '22:00', quietTo: '07:00', avatar: true, context: true, proactive: false, tts: false, ttsVoice: '', ttsRate: 1, name: 'Tatsuta', avatarId: 'default' };
const KEY = 'tatsuta-settings';
const LABELS = { codex: 'Codex', 'claude-code': 'Claude Code', claude: 'Claude（保存済み）' };

// A range such as 22:00–07:00 crosses midnight. Equal ends mean no quiet time.
export function inQuiet({ quiet, quietFrom, quietTo }, now = new Date()) {
  if (!quiet) return false;
  const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  const from = minutes(quietFrom), to = minutes(quietTo), at = now.getHours() * 60 + now.getMinutes();
  return from <= to ? at >= from && at < to : at >= from || at < to;
}

// How many messages this chat sent recently. It is not the provider's quota.
export function sentSince(turns, hours, now = Date.now()) {
  const count = turns.filter(turn => Date.parse(turn.createdAt) >= now - hours * 3_600_000).length;
  return count === 200 ? '200件以上' : `${count}件`;   // the history is capped at 200
}

// One subscription window as reported by the provider; anything missing is shown as unknown.
export function limitText(limits, key) {
  const window = limits?.[key];
  if (!window) return `未取得（${limits?.message ?? '値がありません'}）`;
  const time = value => new Date(value).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return `${Math.round(window.utilization)}% 使用・` + (window.resetsAt ? `${time(window.resetsAt)} にリセット` : 'リセット時刻は未取得')
    + (limits.fetchedAt ? `（${time(limits.fetchedAt)} 時点）` : '');
}

// The avatar's name; anything blank or broken falls back to the default.
export const cleanName = value => (typeof value === 'string' && value.trim().slice(0, 30).trim()) || DEFAULTS.name;

export function loadPrefs() {
  try {
    const prefs = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY)) };
    return { ...prefs, name: cleanName(prefs.name) };
  } catch { return { ...DEFAULTS }; }
}

export function setupSettings({ api, turns, onChange, tts }) {
  const $ = id => document.getElementById(id);
  const prefs = loadPrefs();
  const notifiable = 'Notification' in window && window.isSecureContext;
  let generation = 0;

  function option(value, text) {
    const node = document.createElement('option');
    node.value = value;
    node.textContent = text;
    return node;
  }
  function choose(select, value, label) {
    if (value && !Array.from(select.options).some(o => o.value === value)) select.append(option(value, label ?? value + '（保存済み・候補未確認）'));
    select.value = value || '';
  }

  /* ---------- screen preferences ---------- */
  function apply() {
    window.applyTheme?.(prefs.theme);
    document.body.classList.toggle('no-avatar', !prefs.avatar);
    $('context').hidden = !prefs.context;
    onChange(prefs);
  }
  function store() {
    try { localStorage.setItem(KEY, JSON.stringify(prefs)); }
    catch { $('pref-status').textContent = 'このブラウザでは保存できないため、再読み込みで元に戻ります。'; }
    apply();
  }
  function notifyStatus() {
    $('notify-status').textContent = !notifiable ? 'このブラウザ（またはHTTP接続）では通知を使えません。HTTPSかlocalhostで開いてください。'
      : Notification.permission === 'denied' ? 'ブラウザの設定で通知が拒否されています。'
      : '画面を見ていないときに、返信の到着を通知します。この画面を閉じている間は届きません。';
  }
  function fillPrefs() {
    $('theme').value = prefs.theme;
    $('pref-name').value = prefs.name;
    $('notify').checked = prefs.notify && notifiable && Notification.permission === 'granted';
    $('notify').disabled = !notifiable;
    for (const key of ['quiet', 'avatar', 'context']) $('pref-' + key).checked = prefs[key];
    $('pref-proactive').checked = prefs.proactive && notifiable && Notification.permission === 'granted';
    $('pref-proactive').disabled = !notifiable;
    $('quiet-from').value = prefs.quietFrom;
    $('quiet-to').value = prefs.quietTo;
    notifyStatus();
    fillVoices();
  }
  // Read-aloud: Japanese voices only; the list can arrive after the page loads.
  function fillVoices() {
    if (!tts) return;
    const voices = tts.voices();
    $('pref-tts').checked = prefs.tts && tts.supported;
    $('pref-tts').disabled = !tts.supported;
    $('tts-voice').replaceChildren(option('', voices.length ? '自動（日本語の音声から選択）' : '日本語の音声が見つかりません'),
      ...voices.map(v => option(v.voiceURI, v.name)));
    $('tts-voice').value = voices.some(v => v.voiceURI === prefs.ttsVoice) ? prefs.ttsVoice : '';
    $('tts-rate').value = String(prefs.ttsRate);
    $('tts-status').textContent = !tts.supported ? 'このブラウザは読み上げに対応していません。'
      : voices.length ? '' : 'この端末に日本語の音声がないため、読み上げは既定の音声になります。端末の設定で日本語の音声を追加してください。';
  }
  tts?.onVoices(fillVoices);
  $('pref-tts').onchange = event => { prefs.tts = event.target.checked; if (!prefs.tts) tts?.cancel(); store(); };
  $('tts-voice').onchange = event => { prefs.ttsVoice = event.target.value; store(); };
  $('tts-rate').onchange = event => { prefs.ttsRate = Number(event.target.value) || 1; store(); };
  $('tts-test').onclick = () => { tts?.prime(); tts?.speak('こんにちは、タツタです。この声で読み上げます。'); };
  $('theme').onchange = () => { prefs.theme = $('theme').value; store(); };
  // Saved while typing, so closing the dialog cannot lose it; leaving the field shows what was kept.
  $('pref-name').oninput = () => { prefs.name = cleanName($('pref-name').value); store(); };
  $('pref-name').onchange = () => { $('pref-name').value = prefs.name; };
  for (const key of ['quiet', 'avatar', 'context']) $('pref-' + key).onchange = event => { prefs[key] = event.target.checked; store(); };
  for (const [id, key] of [['quiet-from', 'quietFrom'], ['quiet-to', 'quietTo']]) {
    $(id).onchange = event => { if (event.target.value) { prefs[key] = event.target.value; store(); } };
  }
  $('notify').onchange = async () => {
    prefs.notify = $('notify').checked && await Notification.requestPermission() === 'granted';
    $('notify').checked = prefs.notify;
    notifyStatus();
    store();
  };

  $('pref-proactive').onchange = async () => {
    prefs.proactive = $('pref-proactive').checked && await Notification.requestPermission() === 'granted';
    $('pref-proactive').checked = prefs.proactive;
    notifyStatus();
    store();
  };

  /* ---------- model ---------- */
  async function loadModels(backend, model = '', reasoning = '') {
    const token = ++generation;
    $('model').disabled = $('reasoning').disabled = $('model-save').disabled = true;
    $('model-status').textContent = 'モデル候補を取得しています…';
    let found = null, failure = '';
    try { if (backend) found = await api('/api/xangi/models?backend=' + encodeURIComponent(backend)); }
    catch (error) { failure = error.message; }
    if (token !== generation) return;
    const models = (found?.models ?? []).filter(m => typeof m.id === 'string');
    const efforts = found?.supportedEfforts ?? [];
    $('model').replaceChildren(option('', 'モデルを選択'), ...models.map(m => option(m.id, (m.name || m.label || m.id) + (m.isDefault ? '（既定）' : ''))));
    $('reasoning').replaceChildren(option('', efforts.length ? '指定しない' : '指定できません（未対応）'), ...efforts.map(e => option(e, e)));
    choose($('model'), model);
    if (efforts.includes(reasoning)) $('reasoning').value = reasoning;
    $('model').disabled = !backend;
    $('reasoning').disabled = !efforts.length;
    $('model-save').disabled = !backend;
    $('model-status').textContent = failure ? 'モデル候補を取得できません：' + failure
      : found?.static ? 'xangiが候補を返さないため、固定の候補を表示しています。'
      : models.length ? '' : backend ? 'モデル候補がありません。' : 'バックエンドを選択してください。';
    if (reasoning && !efforts.includes(reasoning)) $('model-status').textContent += `\n保存済みのreasoning「${reasoning}」は使えないため、保存すると外れます。`;
  }

  async function fillModel() {
    $('model-save').disabled = true;
    $('model-status').textContent = '読み込んでいます…';
    const [settings, backends, workspaces] = await Promise.all([
      api('/api/settings'), api('/api/xangi/backends'), api('/api/xangi/workspaces').catch(() => null),
    ]);
    const main = settings.defaults.main ?? {};
    $('backend').replaceChildren(option('', 'バックエンドを選択'), ...backends.backends.map(id => option(id, LABELS[id] ?? id)));
    choose($('backend'), main.backend);
    $('workspace').replaceChildren(option('', '作業場所を選択'), ...(workspaces?.workspaces ?? []).map(w => option(w.id, w.name || w.path || w.id)));
    choose($('workspace'), main.workspaceId);
    fillUsage(main);
    await loadModels(main.backend, main.model, main.reasoning);
    if (!backends.connected) $('model-status').textContent = backends.message;
  }

  $('backend').onchange = () => loadModels($('backend').value);
  $('model-save').onclick = async () => {
    $('model-save').disabled = true;
    try {
      const backend = $('backend').value, model = $('model').value, workspaceId = $('workspace').value;
      if (!backend || !model || !workspaceId) throw Error('バックエンド・モデル・作業場所を選択してください。');
      // Read again, so instructions edited elsewhere meanwhile are kept.
      const main = (await api('/api/settings')).defaults.main ?? {};
      const config = { ...main, backend, model, workspaceId };
      delete config.reasoning;
      if ($('reasoning').value) config.reasoning = $('reasoning').value;
      await api('/api/defaults/main', 'PUT', config);
      $('model-status').textContent = '保存しました。次に送るメッセージから使います。';
      fillUsage(config);
    } catch (error) { $('model-status').textContent = error.message; }
    $('model-save').disabled = false;
  };

  /* ---------- usage ---------- */
  async function fillUsage(main) {
    const rows = [
      ['バックエンド', main.backend ? `${LABELS[main.backend] ?? main.backend} / ${main.model}` : '未設定'],
      ['直近5時間の送信', sentSince(turns(), 5)],
      ['直近7日の送信', sentSince(turns(), 24 * 7)],
    ];
    const show = () => $('usage').replaceChildren(...rows.flatMap(([name, value]) => {
      const term = document.createElement('dt'), detail = document.createElement('dd');
      term.textContent = name;
      detail.textContent = value;
      return [term, detail];
    }));
    const limits = [['Claude 5時間枠', 'claude', 'fiveHour'], ['Claude 週間枠', 'claude', 'sevenDay'],
      ['Codex 5時間枠', 'codex', 'fiveHour'], ['Codex 週間枠', 'codex', 'sevenDay']];
    rows.splice(1, 0, ...limits.map(([name]) => [name, '取得しています…']));
    show();
    api('/api/usage').catch(() => null).then(usage => {
      limits.forEach(([, provider, key], i) => { rows[1 + i][1] = limitText(usage?.[provider], key); });
      show();
    });
    try {
      const context = await api('/api/chat/context');
      rows.push(['コンテキスト予算（推定）', `${context.usedTokens.toLocaleString()} / ${context.budgetTokens.toLocaleString()} トークン`]);
      show();
    } catch { /* the other rows stay */ }
  }

  $('open-settings').onclick = () => {
    fillPrefs();
    $('settings').showModal();
    fillModel().catch(error => { $('model-status').textContent = '設定を読み込めません：' + error.message; });
  };

  fillPrefs();
  apply();

  return {
    prefs,
    save: store,
    async notify(turn) {
      if (!prefs.notify || !notifiable || Notification.permission !== 'granted') return;
      if (inQuiet(prefs) || (!document.hidden && document.hasFocus())) return;
      const title = turn.status === 'succeeded' ? 'Tatsutaから返信が届きました' : 'Tatsutaが返信できませんでした';
      const options = { body: String(turn.response || turn.error || '').slice(0, 120), icon: '/icons/icon-192.png', tag: 'tatsuta-reply' };
      // Android Chrome only allows notifications through the service worker.
      const registration = await navigator.serviceWorker?.getRegistration();
      if (registration) await registration.showNotification(title, options);
      else new Notification(title, options);
    },
  };
}
