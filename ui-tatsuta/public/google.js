// Google (Gmail / Calendar) section of the settings dialog. Tokens stay on the server; this page never sees them.
export function describe(status) {
  if (status.connected) {
    const can = [['gmail_search', 'メールの検索・閲覧'], ['gmail_create_draft', '下書き作成'], ['calendar_events', '予定の確認'], ['calendar_create_event', '予定の登録']]
      .filter(([tool]) => status.tools.includes(tool)).map(([, label]) => label);
    return `接続中${status.email ? '：' + status.email : ''}\nできること：${can.join('・')}`;
  }
  return (status.error ? status.error + '\n' : '') + (status.configured ? '未接続です。' : '未設定です。まずOAuthクライアントを設定してください。');
}

// The JSON file downloaded from Google Cloud holds the values under "installed" (desktop) or "web".
export function parseClient(text) {
  try {
    const found = JSON.parse(text), value = found.installed ?? found.web;
    if (value?.client_id && value?.client_secret) return { clientId: value.client_id, clientSecret: value.client_secret };
  } catch { /* reported below */ }
  throw Error('OAuthクライアントのJSONではありません。');
}

// Google returns only to https or loopback. Elsewhere the user pastes the address of the failed page.
export function redirectOrigin({ protocol, hostname, origin, port }) {
  return protocol === 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(hostname) ? origin : 'http://127.0.0.1:' + (port || 3081);
}

function setup() {
  const $ = id => document.getElementById(id);
  const say = text => { $('google-status').textContent = text; };
  async function api(path, body) {
    const response = await fetch('/api/google/' + path, body === undefined ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const found = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(found.error || `HTTP ${response.status}`);
    return found;
  }
  // Set when Google's redirect could not be completed; some failures leave no message on the server.
  let failed = new URLSearchParams(location.search).get('google') === 'error';
  function show(status) {
    say((failed && !status.connected && !status.error ? '接続できませんでした。もう一度「Googleに接続」を押してください。\n' : '') + describe(status));
    $('google-setup').hidden = status.clientSource === 'env';
    $('google-client-id').value = status.clientId;
    $('google-client-secret').placeholder = status.configured ? '保存済み（変える場合だけ入力）' : '';
    $('google-connect').disabled = !status.configured;
    $('google-connect').textContent = status.connected ? '権限を変えて再接続' : 'Googleに接続';
    $('google-disconnect').hidden = !status.connected;
    $('google-write').checked = status.tools.includes('calendar_create_event') || status.tools.includes('gmail_create_draft');
    if (status.connected) $('google-paste').hidden = true;
  }
  const load = () => api('status').then(show).catch(error => {
    say('Google連携の状態を取得できません：' + error.message);
    $('google-connect').disabled = true;
    $('google-disconnect').hidden = true;
  });
  // A button stays disabled while its request runs, and errors are shown instead of thrown.
  const act = (id, work) => {
    $(id).onclick = async () => {
      $(id).disabled = true;
      try { await work(); $(id).disabled = false; }
      catch (error) { $(id).disabled = false; say(error.message); }
    };
  };
  $('google-json').onchange = async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const value = parseClient(await file.text());
      $('google-client-id').value = value.clientId;
      $('google-client-secret').value = value.clientSecret;
      say('読み込みました。「保存」を押してください。');
    } catch (error) { say(error.message); }
  };
  act('google-client-save', async () => {
    const status = await api('client', { clientId: $('google-client-id').value, clientSecret: $('google-client-secret').value });
    $('google-client-secret').value = '';
    $('google-setup').open = false;
    show(status);
  });
  act('google-connect', async () => {
    failed = false;
    const origin = redirectOrigin(location);
    const { url } = await api('connect', { origin, access: $('google-write').checked ? 'write' : 'read' });
    if (origin === location.origin) return location.assign(url);
    // This address cannot receive the redirect: open Google separately and keep this screen for pasting.
    $('google-paste').hidden = false;
    const link = Object.assign(document.createElement('a'), { href: url, target: '_blank', rel: 'noreferrer', textContent: 'Googleの画面を開く' });
    $('google-status').replaceChildren(link);
  });
  act('google-complete', async () => {
    const status = await api('callback', { url: $('google-url').value });
    $('google-url').value = '';
    show(status);
  });
  act('google-disconnect', async () => {
    if (!confirm('Googleとの接続を解除しますか？')) return;
    const status = await api('disconnect', {});
    show(status);
    if (!status.revoked) say('接続情報は削除しました。Google側の解除は確認できないため、Googleアカウントの「サードパーティ接続」も確認してください。');
  });

  $('open-settings').addEventListener('click', load);
  // Back from Google's consent screen.
  if (new URLSearchParams(location.search).has('google')) {
    history.replaceState(null, '', location.pathname);
    // app.js attaches the dialog's own handler; open it once the page has loaded.
    addEventListener('load', () => { $('open-settings').click(); $('google').scrollIntoView(); }, { once: true });
  }
}

if (typeof document !== 'undefined') setup();
