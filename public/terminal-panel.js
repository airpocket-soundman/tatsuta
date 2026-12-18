// Overlay for the shared terminal: shows the tabs Tatsuta works in, lets the person take the controls
// (for a login, say) and hand them back. Calls go to /api/terminal/*; ownership rules stay on the server.
// While the overlay is closed only the tab list is polled, so a show request from Tatsuta opens it.
const XTERM = ['/vendor/xterm.css', '/vendor/xterm.js', '/vendor/fit.js'];

function load(path) {
  return new Promise((resolve, reject) => {
    const node = path.endsWith('.css')
      ? Object.assign(document.createElement('link'), { rel: 'stylesheet', href: path })
      : Object.assign(document.createElement('script'), { src: path });
    node.onload = resolve;
    node.onerror = () => reject(Error('ターミナルの部品を読み込めません'));
    document.head.append(node);
  });
}

export function setupTerminalPanel({ presented = sessionStorage.getItem('tatsuta:terminal-presentation') } = {}) {
  const $ = id => document.getElementById(id);
  const dialog = $('terminal-panel');
  let term = null, fit = null, ready = null;
  let state = null, connected = false, cursor = 0, polling = false, selectedId = null, inputQueue = Promise.resolve();
  let terminalId = null, controlVersion = null;

  async function request(path, body) {
    const response = await fetch('/api/terminal' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 401) location.assign('/login');
    const data = await response.json();
    if (!response.ok) throw Error(data?.error || 'ターミナルに接続できません');
    return data;
  }
  const error = e => { $('tp-error').textContent = e.message; };

  // xterm is only fetched the first time the overlay opens.
  function prepare() {
    ready ??= (async () => {
      for (const path of XTERM) await load(path);
      term = new window.Terminal({ cursorBlink: true, fontSize: 13, scrollback: 2000, theme: { background: '#111827' } });
      fit = new window.FitAddon.FitAddon();
      term.loadAddon(fit);
      term.open($('tp-screen'));
      term.onData(data => {
        if (!connected || !state || state.owner !== 'user' || state.exited) return;
        const captured = { id: state.id, version: state.version, data };
        inputQueue = inputQueue.then(async () => {
          if (!connected || state?.id !== captured.id || state?.version !== captured.version) return;
          try { await request('/input', captured); } catch (e) { connected = false; term.options.disableStdin = true; error(e); }
        });
      });
      new ResizeObserver(() => { clearTimeout(resize.timer); resize.timer = setTimeout(resize, 150); }).observe($('tp-screen'));
    })();
    ready.catch(() => { ready = null; });
    return ready;
  }

  async function open() {
    document.getElementById('browser-panel')?.close?.();
    if (!dialog.open) dialog.showModal();
    try { await prepare(); connected = false; cursor = 0; state = null; terminalId = null; await poll(); setTimeout(resize, 0); }
    catch (e) { error(e); }
  }
  function close() { dialog.close(); }
  dialog.addEventListener('close', () => { connected = false; if (term) term.options.disableStdin = true; });

  function render(next) {
    state = next; connected = true;
    const buttons = ['tp-close-tab', 'tp-take', 'tp-give'];
    if (!next) {
      term.reset(); cursor = 0; terminalId = null; controlVersion = null;
      $('tp-status').textContent = 'ターミナルはまだありません。「＋ 新しいタブ」で開けます';
      term.options.disableStdin = true;
      for (const id of buttons) $(id).disabled = true;
      return;
    }
    if (terminalId !== next.id || controlVersion !== next.version || next.reset) term.reset();
    if (next.output) term.write(next.output);
    cursor = next.cursor; terminalId = next.id; controlVersion = next.version;
    term.options.disableStdin = next.owner !== 'user' || next.exited;
    $('tp-status').textContent = next.title + ' ／ ' + (next.exited ? '終了しました'
      : next.owner === 'user' ? '操作者：あなた（Tatsutaには出力を見せていません）' : '操作者：Tatsuta') + (next.reason ? ' ／ ' + next.reason : '');
    $('tp-take').disabled = next.exited || next.owner === 'user';
    $('tp-give').disabled = next.exited || next.owner !== 'user';
    $('tp-close-tab').disabled = false;
  }

  function renderTabs(metadata) {
    $('open-terminal').textContent = '⌨ ターミナル' + (metadata.tabs.length ? `（${metadata.tabs.length}）` : '');
    const signature = JSON.stringify([metadata.tabs, selectedId]);
    const list = $('tp-tabs');
    if (list.dataset.signature === signature) return;
    list.dataset.signature = signature;
    list.replaceChildren(...metadata.tabs.map(tab => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(tab.id === selectedId));
      button.textContent = button.title = tab.title + (tab.exited ? '（終了）' : tab.owner === 'user' ? '（あなた）' : '（Tatsuta）');
      button.onclick = async () => {
        try { await request('/select', { id: tab.id }); selectedId = tab.id; connected = false; cursor = 0; state = null; term?.reset(); await poll(); }
        catch (e) { error(e); }
      };
      return button;
    }));
  }

  let firstPoll = true;
  const STALE_MS = 60_000;
  async function poll() {
    if (polling) return;
    polling = true;
    try {
      const metadata = await request('/tabs');
      const presentation = metadata.presentation;
      // A request older than this page (made while no screen was open) does not pop the overlay
      // open on every later visit; the tab count on the menu button still shows it.
      if (presentation && presentation.requestId !== presented && firstPoll && presentation.ageMs > STALE_MS) {
        presented = presentation.requestId;
        sessionStorage.setItem('tatsuta:terminal-presentation', presented);
      }
      firstPoll = false;
      if (presentation && presentation.requestId !== presented) {
        presented = presentation.requestId;
        sessionStorage.setItem('tatsuta:terminal-presentation', presented);
        selectedId = presentation.id;
        polling = false;
        return open();
      }
      if (!metadata.tabs.some(tab => tab.id === selectedId)) selectedId = metadata.selectedId || metadata.tabs[0]?.id || null;
      renderTabs(metadata);
      if (!dialog.open || !term) { connected = false; return; }
      if (!selectedId) { render(null); return; }
      const target = selectedId;
      const next = await request('?' + new URLSearchParams({ cursor, tabId: target, id: state?.id || '', version: state?.version || 0 }));
      if (selectedId === target && dialog.open) render(next);
      $('tp-error').textContent = '';
    } catch (e) {
      connected = false;
      if (term) term.options.disableStdin = true;
      if (dialog.open) { $('tp-status').textContent = '接続が途切れています。操作を止めています'; error(e); }
    } finally { polling = false; }
  }

  async function resize() {
    if (!dialog.open || !fit) return;
    fit.fit();
    if (connected && state && !state.exited) try { await request('/resize', { id: state.id, version: state.version, cols: term.cols, rows: term.rows }); } catch (e) { error(e); }
  }

  async function control(owner) {
    if (!connected || !state) return;
    const captured = { id: state.id, version: state.version, owner };
    connected = false;
    term.options.disableStdin = true;
    try { await request('/control', captured); await poll(); term.focus(); } catch (e) { error(e); await poll(); }
  }

  $('open-terminal').addEventListener('click', open);
  $('tp-hide').addEventListener('click', close);
  $('tp-new').addEventListener('click', async () => {
    try {
      await prepare();
      const next = await request('/open', { owner: 'user', newTab: true });
      selectedId = next.id; cursor = 0; state = null;
      await poll(); resize(); term.focus();
    } catch (e) { error(e); }
  });
  $('tp-take').addEventListener('click', () => control('user'));
  $('tp-give').addEventListener('click', () => control('agent'));
  $('tp-close-tab').addEventListener('click', async () => {
    if (!state) return;
    try { await request('/close', { id: state.id, version: state.version }); selectedId = null; render(null); await poll(); }
    catch (e) { error(e); }
  });
  setInterval(poll, 1000);
  poll();
  return { open, close };
}
