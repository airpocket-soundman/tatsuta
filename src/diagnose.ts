// Classifies a failed chat turn so the UI can say what went wrong and what to do about it.
export type DiagnosisKind = 'auth' | 'quota' | 'network' | 'server' | 'format' | 'config' | 'stalled' | 'stopped' | 'unknown';
export type Diagnosis = { kind: DiagnosisKind; title: string; advice: string[]; raw: string };

const INFO: Record<DiagnosisKind, { title: string; advice: string[] }> = {
  auth: { title: '認証が切れています', advice: [
    'xangiの画面のワークベンチにある共有ターミナルで、使用中のCLI（claude / codexなど）に再ログインしてください',
    'APIキーを使っている場合は、キーの有効期限と設定値（.env）を確認してください',
    'ログイン後に「返信を再開」ではなく、もう一度メッセージを送ってください'] },
  quota: { title: '利用枠を超えています', advice: [
    '利用枠のリセット時刻まで待ってから、もう一度送ってください（表示された時刻が原文にあれば確認できます）',
    '急ぐ場合は、設定画面でメインのモデルを別のもの（またはアカウント）に切り替えてください',
    '短時間に連続で送っていた場合は、数分あけると回復することがあります'] },
  network: { title: 'ネットワークに接続できません', advice: [
    'xangi（実行先）が起動しているか確認してください（docker compose ps / ログ）',
    'インターネット接続とDNS、プロキシ・VPNの状態を確認してください',
    '復旧後、もう一度メッセージを送ってください'] },
  server: { title: '接続先のサービスが混み合っている、または障害中です', advice: [
    '数分待ってからもう一度送ってください',
    '続く場合は、提供元のステータスページを確認するか、別のモデルに切り替えてください'] },
  format: { title: '応答の形式が不正です', advice: [
    'モデルがJSON形式で返せていません。下の「応答の冒頭」で、本来の応答かエラー文かを確認してください',
    'もう一度送ると直ることがあります。続く場合は、設定画面でメインのモデルを変更してください'] },
  config: { title: '設定に問題があります', advice: [
    '設定画面で、メインの作業場所とモデルが正しく選ばれているか確認してください',
    'xangi側で作業場所・モデルが有効か確認してください'] },
  stalled: { title: '同じ操作が進展せず停止しました', advice: [
    '完了済みの操作は保存されています。やりたいことを言い換えて、もう一度送ってください',
    '原因のツール（GitHub連携など）の設定を確認してください'] },
  stopped: { title: '処理を停止しました', advice: ['停止はユーザー操作によるものです。必要なら、もう一度メッセージを送ってください'] },
  unknown: { title: '原因を特定できませんでした', advice: [
    '下の「応答の冒頭」と詳細を確認してください',
    'もう一度送っても直らない場合は、ログ（docker compose logs）を確認してください'] },
};

const AUTH = /\b401\b|unauthori[sz]ed|not logged in|please (?:run )?\/?login|\/login|invalid (?:api[ -]?key|x-api-key|token|credentials)|authentication[_ ]?(?:error|failed|required)|token (?:has )?expired|oauth|credentials? (?:expired|missing)|permission_denied|\b403\b|認証|ログイン|ログアウト|トークン.{0,6}(?:切れ|期限)/i;
const QUOTA = /\b429\b|rate[ _-]?limit|usage limit|limit reached|quota|insufficient_quota|credit balance|too many requests|out of (?:credits|usage)|exceeded|resets? (?:at|in)|利用枠|上限|使用制限|レート制限/i;
const NETWORK = /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR|fetch failed|socket hang up|network|timed? ?out|timeout|connection (?:refused|reset|closed)|getaddrinfo|ネットワーク|接続できません|タイムアウト/i;
const SERVER = /\b(?:500|502|503|504|529)\b|overloaded|bad gateway|service unavailable|gateway time-?out|internal server error|capacity/i;
const CONFIG = /作業場所|モデルが利用候補|未対応の推論強度|設定してください|ConfigError|not configured/i;

function refine(text: string): DiagnosisKind | null {
  if (AUTH.test(text)) return 'auth';
  if (QUOTA.test(text)) return 'quota';
  if (SERVER.test(text)) return 'server';
  if (NETWORK.test(text)) return 'network';
  return null;
}

export function diagnose(error: unknown, rawHead = ''): Diagnosis {
  const text = String((error as any)?.message ?? error ?? '').replace(/^Error:\s*/, '');
  const raw = (rawHead || text).trim().slice(0, 600);
  let kind: DiagnosisKind;
  if (/ユーザーが停止/.test(text)) kind = 'stopped';
  else if (/応答形式が不正|操作要求が不正|応答が空/.test(text)) {
    // The model CLI often prints its own error ("Invalid API key", "usage limit reached") as the reply,
    // which then fails JSON parsing. Judge the raw reply so the real cause is shown.
    kind = refine(rawHead) ?? 'format';
  } else if (/進展がない|失敗が3回/.test(text)) kind = 'stalled';
  else if (CONFIG.test(text)) kind = 'config';
  else kind = refine(text) ?? 'unknown';
  return { kind, ...INFO[kind], raw };
}
