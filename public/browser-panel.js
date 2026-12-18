// Overlay for the shared browser: shows its screen inside Tatsuta and lets the person take the
// controls (operate it themselves) or hand them back. All calls go to /api/browser/*, the person's
// side of Tatsuta's shared browser; Tatsuta's AI uses the browser_* tools.
export function setupBrowserPanel() {
  const $ = id => document.getElementById(id);
  const dialog = $('browser-panel');
  let state = null, polling = false, busy = false, connected = false, timer = null;
  // The AI's latest show request this screen has seen. The first read only records it, so a request
  // made before this screen opened is not shown again; later ones open the panel on every open screen.
  let presented;
  let queue = Promise.resolve(), queued = 0, userPointer = null, pointerPending = null, pointerTimer = null, pointerSending = false, pointerTask = Promise.resolve();

  async function request(path = '', body) {
    const response = await fetch('/api/browser' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    if (response.status === 401) location.assign('/login');
    const data = await response.json();
    if (!response.ok) throw Error(data?.error || 'ブラウザに接続できません');
    return data;
  }
  const error = e => { $('bp-error').textContent = e.message; };
  const identity = () => {
    if (!connected || !state) throw Error('ブラウザへ接続してください');
    return { id: state.id, version: state.version, tabId: state.activeTabId };
  };
  // The small window needs a picture too, so only skip it while nothing is running.
  // The server sends a picture only when it changed; the screen says which one it has.
  let picture = null, frame = null, changedAt = 0;
  const withPicture = data => {
    if (data?.unchanged && data.frame === frame) data.image = picture;
    else if (data?.image) { picture = data.image; frame = data.frame ?? null; changedAt = Date.now(); }
    return data;
  };
  const readState = async () => withPicture(await request(dialog.open || state
    ? (frame && picture ? '?have=' + encodeURIComponent(frame) : '')
    : '?image=false'));
  const W = () => state?.width || 1280, H = () => state?.height || 800;
  // A phone gets a phone-sized page; the extension applies it when it opens or resizes the browser.
  const viewportRequest = () => matchMedia('(max-width:700px)').matches ? { viewport: { mobile: true, width: 390, height: 780 } } : {};
  let sized = null;
  // Also applies to a browser the agent opened: the phone's first sight of it must already be phone-sized.
  function ensureSized() {
    const want = viewportRequest();
    if (want.viewport && state && !busy && sized !== state.id && state.width !== want.viewport.width) { sized = state.id; run(() => request('/open', want)); }
  }

  let hovering = false;
  // Fit the picture into the stage at the page's aspect ratio, so the panel never scrolls.
  function fit() {
    const stage = $('bp-stage').getBoundingClientRect();
    if (!stage.width || !stage.height) return;
    const scale = Math.min(stage.width / W(), stage.height / H());
    $('bp-frame').style.width = Math.floor(W() * scale) + 'px';
    $('bp-frame').style.height = Math.floor(H() * scale) + 'px';
  }
  new ResizeObserver(fit).observe($('bp-stage'));
  // The page's own scrollbar is not in the picture (headless Chromium hides it): draw one from its position.
  function renderScrollbar() {
    const s = state?.scroll, bar = $('bp-scrollbar');
    bar.hidden = !s || s.height <= s.viewport + 1 || $('bp-image').hidden;
    if (bar.hidden) return;
    bar.classList.toggle('owned', state.owner === 'user');
    $('bp-thumb').style.height = (s.viewport / s.height * 100) + '%';
    $('bp-thumb').style.top = (Math.min(s.y, s.height - s.viewport) / s.height * 100) + '%';
  }
  function renderPointers() {
    for (const actor of ['user', 'agent']) {
      const marker = $('bp-pointer-' + actor);
      const point = actor === 'user' ? (userPointer || state?.pointers?.user) : state?.pointers?.agent;
      // The person's own mouse is the normal arrow; their dot only shows where it is not (touch, away).
      marker.hidden = !state || !point || $('bp-image').hidden || (actor === 'user' && hovering);
      if (point) { marker.style.left = (point.x / W() * 100) + '%'; marker.style.top = (point.y / H() * 100) + '%'; }
    }
  }

  // Small in-chat window: live screen while the browser runs and the full panel is closed.
  function renderFloat(next) {
    const f = float;
    f.hidden = !next || dialog.open;
    if (next) follow(next);
    if (next && !f.hidden) place(false);
    // Never leave an old frame up: a state without a picture clears it instead of keeping the last one.
    if (next?.image && !dialog.open) $('browser-float-image').src = 'data:image/jpeg;base64,' + next.image;
    else if (!next?.image) $('browser-float-image').removeAttribute('src');
    $('browser-float-image').style.opacity = '';
    $('browser-float-label').textContent = (next?.owner === 'user' ? '手動操作中' : 'Tatsutaが操作中') + '（クリックで拡大）';
  }
  // The small window sits in the reply of the turn in which the browser was last used, so it scrolls
  // away with the conversation. That turn is remembered across reloads (per browser and page), and
  // only a change in the browser (another page, tab or owner) moves it to the latest turn.
  // Messages are re-rendered (nodes replaced), so re-attach it to its anchor after every render.
  const float = $('browser-float');   // keep the element: a replaced turn node takes it out of the document
  // Where it stays: the latest turn in which the AI used the browser, or the turn where the person
  // opened it themselves, whichever is later. Both are kept across reloads (the first from the turn's
  // own record, the second in this device's storage), so a reload does not move it to the bottom.
  const ANCHOR_KEY = 'tatsuta:browser-opened';
  const turnNodes = () => [...document.querySelectorAll('#messages>.turn[data-turn]')];
  let opened = null;
  try { opened = JSON.parse(localStorage.getItem(ANCHOR_KEY) || 'null'); } catch { /* ignore */ }
  function follow(next) {
    // A different browser than the one the person opened: their saved place no longer applies.
    if (opened && next?.id && opened.id && opened.id !== next.id && !opened.pending) opened = null;
    if (opened?.pending && next?.id) { opened = { id: next.id, turn: opened.turn }; save(); }
  }
  function save() { try { localStorage.setItem(ANCHOR_KEY, JSON.stringify(opened)); } catch { /* private mode */ } }
  function anchorTurn() {
    const nodes = turnNodes();
    const used = nodes.filter(n => n.hasAttribute('data-browser')).pop();
    const mine = opened?.turn && nodes.find(n => n.dataset.turn === opened.turn);
    if (used && mine) return nodes.indexOf(used) > nodes.indexOf(mine) ? used : mine;
    return used || mine || null;
  }
  function place(reanchor) {
    const f = float, nodes = turnNodes();
    // The person opened it here: remember this turn for the browser that is (or will be) running.
    if (reanchor && nodes.length) { opened = { id: state?.id ?? null, turn: nodes.at(-1).dataset.turn, pending: !state }; save(); }
    const turn = anchorTurn();
    // Its turn is not on screen (older history), or nothing ties it to a turn: leave it out.
    if (!turn) { if (nodes.length) { f.remove(); return; } }
    const host = turn?.querySelector('.reply') ?? $('messages');
    if (f.parentNode !== host || host.lastElementChild !== f) host.append(f);
  }
  document.addEventListener('tatsuta:messages-rendered', () => place(false));
  const expand = () => {
    if (!dialog.open) dialog.showModal();
    renderFloat(state); clearTimeout(timer); live();
    // On a phone, ask the extension for a mobile-sized page (once per browser session).
    ensureSized();
  };

  function render(next) {
    if (next && state && next.id === state.id && next.version < state.version) return;
    const shown = next?.presentation;
    if (presented === undefined) presented = shown?.requestId ?? null;
    else if (shown && shown.requestId !== presented) { presented = shown.requestId; queueMicrotask(() => { place(false); expand(); }); }
    if (state?.id !== next?.id || state?.activeTabId !== next?.activeTabId) { userPointer = null; pointerPending = null; }
    if (state?.version !== next?.version) pointerPending = null;
    state = next; connected = true;
    queueMicrotask(ensureSized);
    const active = !!next, own = active && next.owner === 'user';
    $('bp-toggle').textContent = own ? 'Tatsutaに渡す' : '操作する';
    $('bp-toggle').disabled = !active || busy;
    $('bp-forget').hidden = !next?.loginPersistence;
    $('bp-forget').disabled = !own || busy;
    $('bp-forget').title = own ? '保存したログイン情報を削除し、ブラウザを閉じます' : '削除するには先に「操作する」を押してください';
    for (const id of ['bp-back', 'bp-forward', 'bp-reload', 'bp-go', 'bp-up', 'bp-down']) $(id).disabled = !own || busy;
    // While the person holds the controls a swipe scrolls the page instead of the panel.
    $('bp-image').style.touchAction = own ? 'none' : '';
    if (document.activeElement !== $('bp-url')) $('bp-url').value = next?.url && next.url !== 'about:blank' ? next.url : '';
    $('bp-url').placeholder = own ? 'URL または検索語' : 'URL（操作するを押すと入力可）';
    $('bp-blank').hidden = !active || !(next.url === 'about:blank' || !next.url);
    renderFloat(next);
    if (next?.image && dialog.open) { $('bp-image').src = 'data:image/jpeg;base64,' + next.image; $('bp-image').hidden = false; }
    else { $('bp-image').hidden = true; $('bp-image').removeAttribute('src'); }
    fit(); renderScrollbar();
    renderPointers();
  }

  // A failed read means the picture may be old: say so instead of presenting it as live.
  function markStale() {
    if (!state) return;
    $('browser-float-image').style.opacity = '0.4';
    $('browser-float-label').textContent = '最新の画面を取得できません（再接続中）';
  }

  // While the panel is open, the next read starts shortly after the last one ends (no fixed 1.2s tick).
  async function live() {
    await poll();
    // Quick while the page is changing or the person is acting, slower once it has been still for a while.
    const still = Date.now() - Math.max(changedAt, actedAt) > 3000;
    if (dialog.open) timer = setTimeout(live, document.hidden ? 2000 : still ? 1000 : 300);
  }
  // Consecutive failed reads, e.g. while the browser engine cannot be reached.
  let failures = 0;
  async function poll() {
    if (polling || busy) return;
    polling = true;
    try { render(await readState()); $('bp-error').textContent = ''; failures = 0; }
    catch (e) { connected = false; error(e); markStale(); failures++; }
    finally { polling = false; }
  }

  let actedAt = 0;
  function run(fn) {
    queued++; busy = true; actedAt = Date.now();
    const work = queue.then(async () => {
      clearTimeout(pointerTimer); pointerTimer = null; await pointerTask;
      const last = pointerPending; pointerPending = null;
      if (last && last.id === state?.id && last.version === state?.version) await request('/pointer', last).catch(() => {});
      let answer;
      try { answer = await fn(); $('bp-error').textContent = ''; } catch (e) { error(e); }
      finally {
        queued--; busy = queued > 0;
        try { render(answer && 'image' in answer ? withPicture(answer) : await readState()); if (pointerPending && !busy && !pointerTimer) pointerTimer = setTimeout(flushPointer, 80); }
        catch (e) { connected = false; error(e); markStale(); }
      }
    });
    queue = work.catch(error); return work;
  }
  const action = args => { try { const captured = { ...identity(), ...args }; return run(() => request('/action', captured)); } catch (e) { error(e); } };

  async function flushPointer() {
    pointerTimer = null;
    if (busy || pointerSending || !pointerPending) return;
    const captured = pointerPending; pointerPending = null; pointerSending = true;
    pointerTask = request('/pointer', captured).catch(() => {});
    await pointerTask; pointerSending = false;
    if (pointerPending && !busy) pointerTimer = setTimeout(flushPointer, 80);
  }
  const pointAt = e => {
    const r = $('bp-image').getBoundingClientRect();
    return { x: Math.min(W() - 1, Math.max(0, (e.clientX - r.left) / r.width * W())), y: Math.min(H() - 1, Math.max(0, (e.clientY - r.top) / r.height * H())) };
  };
  $('bp-image').onpointerenter = e => { hovering = e.pointerType === 'mouse'; renderPointers(); };
  $('bp-image').onpointerleave = () => { hovering = false; renderPointers(); };
  $('bp-image').onpointermove = e => {
    if (!connected || !state) return;
    userPointer = pointAt(e); renderPointers(); pointerPending = { ...identity(), ...userPointer };
    if (!pointerTimer && !pointerSending) pointerTimer = setTimeout(flushPointer, 80);
  };
  $('bp-image').onclick = e => { if (swiped) { swiped = false; return; } if (!state || state.owner !== 'user') return; userPointer = pointAt(e); renderPointers(); action({ action: 'click', ...userPointer }); };
  $('bp-image').onkeydown = e => {
    if (!state || state.owner !== 'user' || e.isComposing) return;
    const key = (e.ctrlKey || e.metaKey) && e.key === 'a' ? 'ControlOrMeta+a' : e.key;
    if (['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'ControlOrMeta+a'].includes(key)) { e.preventDefault(); e.stopPropagation(); action({ action: 'key', key }); }
    else if (key.length === 1 && !e.ctrlKey && !e.metaKey) { e.preventDefault(); action({ action: 'type', text: key }); }
  };

  // Navigation: a bare word is searched, anything URL-like is opened.
  const toUrl = text => {
    const t = text.trim();
    if (!t) return '';
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return t;
    if (!/\s/.test(t) && /^[^\s/]+\.[a-z]{2,}(?::\d+)?([/?#].*)?$/i.test(t)) return 'https://' + t;
    return 'https://www.google.com/search?q=' + encodeURIComponent(t);
  };
  $('bp-nav').onsubmit = e => { e.preventDefault(); const url = toUrl($('bp-url').value); if (url) { $('bp-url').blur(); action({ action: 'navigate', url }); } };
  for (const name of ['back', 'forward', 'reload']) $('bp-' + name).onclick = () => action({ action: name });
  // The wheel and a swipe on the picture scroll the page while the person holds the controls. They
  // come in many small steps: add them up and send one scroll at a time.
  let scrollPending = 0, scrollTimer = null, swiped = false;
  const owned = () => state?.owner === 'user' && connected;
  function scrollBy(pixels) {
    scrollPending += pixels;
    if (scrollTimer) return;
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      const y = Math.max(-4000, Math.min(4000, Math.round(scrollPending)));
      scrollPending = 0;
      if (y && owned()) action({ action: 'scroll', y });
    }, 60);
  }
  // Screen pixels to page pixels (the picture is scaled to fit the panel).
  const toPage = pixels => pixels * H() / ($('bp-image').getBoundingClientRect().height || H());
  $('bp-frame').addEventListener('wheel', e => {
    if (!owned()) return;
    e.preventDefault();
    scrollBy(e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * H() : toPage(e.deltaY));
  }, { passive: false });
  let touchY = null;
  $('bp-image').addEventListener('touchstart', e => { touchY = e.touches.length === 1 ? e.touches[0].clientY : null; swiped = false; }, { passive: true });
  $('bp-image').addEventListener('touchmove', e => {
    if (touchY === null || e.touches.length !== 1 || !owned()) return;
    e.preventDefault();
    const y = e.touches[0].clientY, moved = touchY - y;
    if (!swiped && Math.abs(moved) < 8) return;
    swiped = true; touchY = y; scrollBy(toPage(moved));
  }, { passive: false });
  $('bp-image').addEventListener('touchend', () => { touchY = null; }, { passive: true });
  // Dragging the drawn scrollbar scrolls the page; a click on its track moves one screen.
  let dragY = null;
  $('bp-scrollbar').addEventListener('pointerdown', e => {
    const s = state?.scroll; if (!s || !owned()) return;
    e.preventDefault(); e.stopPropagation();
    if (e.target === $('bp-thumb')) { dragY = e.clientY; $('bp-scrollbar').setPointerCapture(e.pointerId); return; }
    const thumb = $('bp-thumb').getBoundingClientRect();
    scrollBy(e.clientY < thumb.top ? -s.viewport * 0.9 : s.viewport * 0.9);
  });
  $('bp-scrollbar').addEventListener('pointermove', e => {
    const s = state?.scroll; if (dragY === null || !s) return;
    const track = $('bp-scrollbar').getBoundingClientRect().height || 1;
    scrollBy((e.clientY - dragY) * s.height / track); dragY = e.clientY;
  });
  for (const end of ['pointerup', 'pointercancel']) $('bp-scrollbar').addEventListener(end, () => { dragY = null; });
  $('bp-up').onclick = () => action({ action: 'scroll', y: -500 });
  $('bp-down').onclick = () => action({ action: 'scroll', y: 500 });

  $('bp-forget').onclick = () => {
    if (!confirm('共有ブラウザに保存したログイン情報（Cookieなど）を削除し、ブラウザを閉じます。よろしいですか？')) return;
    run(() => request('/forget-login', {}));
  };
  $('bp-toggle').onclick = () => { try { const owner = state?.owner === 'user' ? 'agent' : 'user'; run(() => request('/control', { ...identity(), owner })); } catch (e) { error(e); } };

  const stop = () => { clearTimeout(timer); timer = null; render(state); };
  $('bp-close').onclick = () => dialog.close();
  dialog.addEventListener('close', stop);
  $('browser-float').onclick = expand;
  $('browser-float').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); expand(); } };
  $('open-browser').addEventListener('click', () => {
    // Nothing running yet: start one (phone-sized on a phone) so there is something to show.
    place(true);
    if (!state) run(() => request('/open', viewportRequest())).then(expand); else expand();
  });
  // Keep the small window live while the browser runs. While it cannot be reached, back off to one
  // check a minute instead of an error every two seconds.
  (function background() {
    if (!dialog.open && !document.hidden) poll();
    setTimeout(background, Math.min(60_000, 2000 * 2 ** Math.min(failures, 5)));
  })();
  // A backgrounded tab stops polling; catch up the moment it is seen again.
  const resume = () => { if (!document.hidden) poll(); };
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('focus', resume);
  window.addEventListener('pageshow', resume);
  poll();
}
