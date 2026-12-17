// Derives one-tap replies from the end of an answer. The backend sends plain text only.
const ITEM = /^\s*(?:[-*]\s|[・•]|\d{1,2}[.)．）](?!\d)|[①-⑨]|[A-Da-d][.)．）]\s)\s*(.+?)\s*$/;
const ASKS = /[?？]|どれ|どちら|選んで|選択|お選び|教えてください/;
const OPEN_QUESTION = /どれ|どの|どちら|どう|何|いつ|どこ|誰|なぜ|いくつ|いかが/;

export function extractChoices(text) {
  const lines = String(text ?? '').trimEnd().split('\n');
  if (!lines.at(-1)) return [];
  if ((String(text).match(/```/g) ?? []).length && lines.at(-1).startsWith('```')) return [];

  // A list at the end, optionally followed by one closing question.
  let end = lines.length;
  let closing = '';
  if (!ITEM.test(lines[end - 1])) {
    closing = lines[end - 1];
    end--;
    while (end && !lines[end - 1].trim()) end--;
  }
  let start = end;
  const items = [];
  while (start && ITEM.test(lines[start - 1])) {
    items.unshift(ITEM.exec(lines[start - 1])[1].replace(/\*\*/g, ''));
    start--;
  }
  while (start && !lines[start - 1].trim()) start--;
  const lead = start ? lines[start - 1] : '';
  if (items.length >= 2 && items.length <= 5 && items.every(item => item.length <= 60) && ASKS.test(lead + closing)) return items;

  const sentence = lines.at(-1).split(/(?<=[。！!])/).at(-1).trim();
  if (/(ます|です|でしょう|ません)か[?？]$/.test(sentence) && !OPEN_QUESTION.test(sentence)) return ['はい', 'いいえ'];
  return [];
}
