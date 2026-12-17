// The avatar section of the settings dialog. Added avatars are stored on the server and shared by every
// device; which one is shown is a preference of this browser. See docs/notes/AVATAR.md.
import { setAvatar } from './companion.js';

export const SCENE_LABELS = [
  ['idle', '待機（必須）'], ['thinking', '考え中'], ['pc', '処理中'], ['making', '制作中'],
  ['celebrate', '完了'], ['error', 'エラー・接続確認'],
];

// The built-in Tatsuta is used for "default", a removed avatar, or one that has no idle clip yet.
export const usable = (avatars, id) => avatars.find(a => a.id === id && a.scenes.idle) ?? null;

export function setupAvatars({ prefs, save }) {
  const $ = id => document.getElementById(id);
  let avatars = [];

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  const status = text => { $('avatar-status').textContent = text; };
  const selected = () => avatars.find(a => a.id === prefs.avatarId);

  async function request(path, method = 'GET', body) {
    const file = body instanceof Blob;
    const response = await fetch('/api/avatars' + path, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': file ? 'application/octet-stream' : 'application/json' },
      body: body === undefined || file ? body : JSON.stringify(body),
    });
    if (response.status === 401) location.assign('/login');
    const data = await response.json();
    if (!response.ok) throw Error(data.error || response.statusText);
    return data;
  }

  function render() {
    const current = selected();
    $('avatar-select').replaceChildren(...[{ id: 'default', name: 'Tatsuta（標準）' }, ...avatars].map(avatar => {
      const option = el('option', avatar.name + (avatar.scenes && !avatar.scenes.idle ? '（待機が未登録）' : ''));
      option.value = avatar.id;
      return option;
    }));
    $('avatar-select').value = current?.id ?? 'default';
    $('avatar-edit').hidden = !current;
    if (current) {
      $('avatar-rename').value = current.name;
      $('avatar-bust').checked = current.bust;
      $('avatar-scenes').replaceChildren(...[...SCENE_LABELS, ['poster', '静止画（任意）']].map(([slot, label]) => row(current, slot, label)));
    }
    setAvatar(usable(avatars, prefs.avatarId));
  }

  function row(avatar, slot, label) {
    const url = slot === 'poster' ? avatar.poster : avatar.scenes[slot];
    const item = el('li');
    const preview = el(url ? (slot === 'poster' ? 'img' : 'video') : 'span', undefined, 'thumb');
    if (url) {
      preview.src = url;
      if (slot === 'poster') preview.alt = '';
      else Object.assign(preview, { muted: true, loop: true, playsInline: true, autoplay: !matchMedia('(prefers-reduced-motion: reduce)').matches });
    }
    const text = el('div');
    text.append(el('strong', label), el('span', url ? '登録済み' : '未登録', 'state'));
    const input = el('input');
    input.type = 'file';
    input.hidden = true;
    input.accept = slot === 'poster' ? 'image/jpeg,image/png,image/webp' : 'video/mp4,video/webm';
    input.onchange = () => {
      const file = input.files[0];
      if (file) run(`${label}をアップロードしています…`, () => request(`/${avatar.id}/files/${slot}`, 'PUT', file), '保存しました。');
    };
    const pick = el('button', url ? '差し替え' : '選ぶ');
    pick.type = 'button';
    pick.setAttribute('aria-label', `${label}のファイルを${url ? '差し替える' : '選ぶ'}`);
    pick.onclick = () => input.click();
    item.append(preview, text, input, pick);
    if (url) {
      const remove = el('button', '削除');
      remove.type = 'button';
      remove.setAttribute('aria-label', `${label}のファイルを削除`);
      remove.onclick = () => run('削除しています…', () => request(`/${avatar.id}/files/${slot}`, 'DELETE'), '削除しました。');
      item.append(remove);
    }
    return item;
  }

  async function load() {
    avatars = (await request('')).avatars;
    render();
  }

  // One change at a time; the list is read again afterwards, so another device's edits show up too.
  async function run(working, action, done) {
    $('avatar-fields').disabled = true;
    status(working);
    let message = done;
    try { await action(); } catch (error) { message = error.message; }
    await load().catch(error => { message = error.message; });
    status(message);
    $('avatar-fields').disabled = false;
  }

  function select(id) { prefs.avatarId = id; save(); }

  $('avatar-select').onchange = () => { select($('avatar-select').value); status(''); render(); };
  $('avatar-add').onclick = () => {
    const name = $('avatar-new').value.trim();
    if (!name) return status('追加するアバターの名前を入力してください。');
    run('追加しています…', async () => {
      select((await request('', 'POST', { name })).id);
      $('avatar-new').value = '';
    }, '追加しました。待機の動画を登録すると表示に使います。');
  };
  $('avatar-rename').onchange = () => run('保存しています…', () => request('/' + prefs.avatarId, 'PATCH', { name: $('avatar-rename').value }), '保存しました。');
  $('avatar-bust').onchange = () => run('保存しています…', () => request('/' + prefs.avatarId, 'PATCH', { bust: $('avatar-bust').checked }), '保存しました。');
  $('avatar-delete').onclick = () => {
    const current = selected();
    if (!current || !confirm(`アバター「${current.name}」を削除します。元に戻せません。よろしいですか？`)) return;
    run('削除しています…', async () => { await request('/' + current.id, 'DELETE'); select('default'); }, '削除しました。');
  };

  const refresh = () => load().catch(error => status('アバターを読み込めません：' + error.message));
  $('open-settings').addEventListener('click', () => { status(''); refresh(); });
  refresh();
}
