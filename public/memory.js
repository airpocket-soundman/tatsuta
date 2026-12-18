// Long-term memory dialog: list what Tatsuta extracted from the conversation, and delete it.
const KINDS = { preference: '好み', decision: '決定', person: '人物', promise: '約束', correction: '訂正' };
const ACTIONS = { add: '追加', merge: '再確認', update: '訂正' };

export function describeSource(source) {
  const at = new Date(source.createdAt).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return `${at} ${ACTIONS[source.action] ?? source.action}「${source.quote}」` + (source.previous ? `（訂正前：${source.previous}）` : '');
}

export function extractionNote({ enabled, pending, lastError }) {
  if (!enabled) return '自動抽出は停止中です。';
  if (pending) return `抽出中の会話が${pending}件あります。`;
  return lastError ? `直近の抽出に失敗しました（保存していません）：${lastError}` : '';
}

export function setupMemory({ api }) {
  const $ = id => document.getElementById(id);
  let memories = [], note = '';

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }

  function render() {
    const query = $('memory-query').value.trim().toLowerCase();
    const shown = memories.filter(m => !query || `${KINDS[m.kind]} ${m.subject} ${m.content}`.toLowerCase().includes(query));
    $('memory-list').replaceChildren(...shown.map(memory => {
      const item = el('li'), text = el('div'), remove = el('button', '削除');
      const details = el('details', undefined, 'state');
      details.append(el('summary', `出典（${memory.sources.length}件）`),
        ...memory.sources.map(source => { const row = el('div', describeSource(source)); row.title = '会話ID：' + source.turnId; return row; }));
      text.append(el('small', `${KINDS[memory.kind] ?? memory.kind}・${memory.subject}${memory.always ? '・常に適用' : ''}`, 'state'), el('div', memory.content), details);
      remove.type = 'button';
      remove.onclick = async () => {
        if (!confirm(`この記憶を削除しますか？\n${memory.content}`)) return;
        remove.disabled = true;
        try { await api('/api/memories/' + memory.id, 'DELETE'); await refresh(); }
        catch (error) { $('memory-status').textContent = error.message; remove.disabled = false; }
      };
      item.append(text, remove);
      return item;
    }));
    $('memory-status').textContent = [shown.length ? '' : memories.length ? '一致する記憶はありません。' : 'まだ記憶はありません。', note].filter(Boolean).join(' ');
  }

  async function refresh() {
    try {
      const data = await api('/api/memories');
      memories = data.memories;
      note = extractionNote(data.extraction);
      render();
    } catch (error) { $('memory-status').textContent = '読み込めません：' + error.message; }
  }

  $('memory-query').oninput = render;
  $('open-memories').onclick = () => { $('memories').showModal(); refresh(); };
}
