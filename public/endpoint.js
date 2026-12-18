// Context-aware end-of-utterance wait. The Web Speech API gives us text only (no audio), so the wait after the last
// recognised words is chosen from how the text ends: a finished sentence is sent sooner, a trailing particle,
// conjunction or filler ("で", "けど", "えーと") means the speaker is probably still thinking, so wait longer.
export const WAIT = { short: 900, normal: 1600, long: 2800, min: 700, max: 3500 };

// Hesitation / continuation: the sentence is clearly not finished.
const CONTINUING = [
  /(えーと|ええと|えっと|えー|あのー?|うーん?|そのー?|まあ|なんか|なんだろう|ていうか|というか)$/,
  /(けど|けれど|けれども|だけど|ですが|ですけど|ですけれど|から|ので|のに|ものの|ながら|たり|ても|でも|が|し|て|で|に|を|は|も|と|の|へ|や|か)$/,
  /(それで|そして|あと|あとは|それから|でも|だって|なので|だから|ただ|ちなみに)$/,
  /[、,…ー〜]$/,
];
// Sentence-final forms: request, question, polite ending, plain ending.
const FINISHED = [
  /[?？。.!！]$/,
  /(ください|下さい|くださいませ|お願いします|お願い|頼む|頼みます|ほしい|欲しい)$/,
  /(ですか|ますか|でしょうか|ますでしょうか|かな|かね|だろうか|ですよね|ますよね|ませんか|でしょう)$/,
  /(してね|してよ|して|ちょうだい|なさい|みて|見て|教えて|やって|かして|貸して)$/,
  /(です|ます|でした|ました|ません|ですね|ますね|ですよ|ますよ|だよ|だね|だよね|ている|てる|ない|たい|する|った|いた|れる|える)$/,
  /(ありがとう|ありがとうございます|おはよう|こんにちは|こんばんは|おやすみ|OK|オーケー)$/i,
];

// Returns the wait in ms after `text` was last extended.
// ctx (optional, context-aware): { question: true } when Tatsuta's last message asked something (a short answer is then
// complete), { ms } how long the user has been talking (a long run-on gets cut sooner), { quote: true } for open brackets.
export function endpointDelay(text, wait = WAIT, ctx = {}) {
  const t = String(text ?? '').replace(/\s+/g, '').trim();
  if (!t) return wait.normal;
  const open = (t.match(/[「『（(]/g) ?? []).length > (t.match(/[」』）)]/g) ?? []).length;
  if (open) return wait.long;   // inside a quotation: not finished
  // A bare numeral / unit / list item that cannot end a sentence ("三時に" is handled by the particle rule).
  if (/[0-9０-９一二三四五六七八九十百千万]$/.test(t) && !ctx.question) return wait.long;
  // Tatsuta asked something and the answer is a short, self-contained reply.
  if (ctx.question && t.length <= 14 && /^(はい|うん|ええ|いいえ|いや|お願い|大丈夫|そうして|それで|やって|いいよ|だめ|結構|OK|オーケー|うーん)/i.test(t)
      && !CONTINUING.some(re => re.test(t))) return wait.min;
  // Check "continuing" first for long fillers, but a request such as "〜して" must beat the bare "て" particle.
  const finished = FINISHED.some(re => re.test(t));
  const continuing = CONTINUING.some(re => re.test(t));
  // Someone who has been talking for a long time has most likely made their point.
  const spent = ctx.ms > 20000 ? 0.6 : 1;
  if (finished && !(CONTINUING[0].test(t) || /[、,…ー〜]$/.test(t))) return Math.max(wait.min, Math.round(wait.short * spent));
  if (continuing) return Math.round(wait.long * spent);
  // Very short utterances (single word) are likelier to be followed by more.
  if (t.length <= 3) return Math.min(wait.max, wait.normal + 400);
  return Math.round(wait.normal * spent);
}

// Binds the conversation context so that mic.js can call it with just the text.
export function contextualEndpoint(getContext = () => ({})) {
  return text => endpointDelay(text, WAIT, getContext() ?? {});
}

// Did Tatsuta's last message end with a question to the user?
export const asksQuestion = text => /([?？]|ですか|ますか|でしょうか|ませんか|ですかね|かな|いかがですか|よろしいですか|しますか)[\s。.!！」)）]*$/.test(String(text ?? '').trim());

