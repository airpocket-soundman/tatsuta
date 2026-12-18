import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

// Password gate for the standalone service. The password is TATSUTA_AUTH_TOKEN when set; otherwise it is
// chosen on the first visit and only its scrypt hash is stored. There is no unauthenticated mode.
// xangi's Web Chat has no login of its own, so this does not
// replace its network restrictions; it keeps other devices, containers and agent runs out of Tatsuta.
const COOKIE = 'tatsuta_session';
const LIFETIME = 30 * 24 * 60 * 60;
// The only paths served without a login: probes, the login form, the OAuth return (guarded by its state) and icons.
const open = /^\/(health|login|logout|api\/google\/callback|favicon\.(svg|ico)|apple-touch-icon\.png)$/;

export const MIN_PASSWORD = 12;
const MAX_PASSWORD = 200;
// Password hashing is slow on purpose, so only a few checks may wait at once.
const MAX_PENDING = 5;
const derive = promisify(scrypt) as (password: string, salt: string, length: number) => Promise<Buffer>;
type Stored = { salt: string; hash: string; secret: string };

const equal = (a: string, b: string) => {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
const escape = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
// Only a path on this server: never another host.
const safeNext = (value: string | null) => value && /^\/(?![/\\])[\w\-./?=&%]*$/.test(value) ? value : '/';

function formPage(title: string, next: string, message: string, fields: string) {
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tatsuta ${title}</title><style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;background:#faf7f0;color:#222}
form{display:grid;gap:12px;width:min(320px,86vw)}input.user{position:absolute;width:1px;height:1px;opacity:0;padding:0;border:0;overflow:hidden}input,button{font:inherit;padding:12px;border-radius:10px;border:1px solid #bbb}
button{background:#3f6049;color:#fff;border:0}p{margin:0}p[role=alert]{color:#b00}@media(prefers-color-scheme:dark){body{background:#1f1d1a;color:#eee}p[role=alert]{color:#f88}}</style>
<form method="post" action="/login" id="login-form" autocomplete="on"><h1>Tatsuta</h1>${message ? `<p role="alert">${escape(message)}</p>` : ''}
<input type="hidden" name="next" value="${escape(next)}">
${fields}</form></html>`;
}
const loginPage = (next: string, message = '') => formPage('ログイン', next, message,
  `<input class="user" type="text" name="username" id="username" value="tatsuta" autocomplete="username" tabindex="-1" aria-hidden="true" readonly>
<label for="password">パスワード</label><input id="password" type="password" name="password" autocomplete="current-password" required autofocus>
<button>ログイン</button>`);
const setupPage = (next: string, message = '') => formPage('初回パスワード設定', next, message,
  `<p>最初にパスワードを設定してください（${MIN_PASSWORD}文字以上）。設定後は、このパスワードでのログインが必要です。</p>
<input class="user" type="text" name="username" id="username" value="tatsuta" autocomplete="username" tabindex="-1" aria-hidden="true" readonly>
<label for="password">新しいパスワード</label><input id="password" type="password" name="password" autocomplete="new-password" autocapitalize="none" spellcheck="false" passwordrules="minlength: 12; maxlength: 200;" minlength="${MIN_PASSWORD}" maxlength="${MAX_PASSWORD}" required autofocus>
<label for="confirm">確認のためもう一度</label><input id="confirm" type="password" name="confirm" autocomplete="new-password" autocapitalize="none" spellcheck="false" minlength="${MIN_PASSWORD}" maxlength="${MAX_PASSWORD}" required>
<button>設定して開始</button>`);

export class Auth {
  private token: string;
  private db: DatabaseSync;
  private pending = 0;
  private verified = '';
  constructor(token: string, db: DatabaseSync) {
    this.token = token.trim() ? token : '';
    if (this.token && this.token.length < 24) throw new Error('TATSUTA_AUTH_TOKENは24文字以上にしてください（例：openssl rand -hex 24）');
    this.db = db;
    db.exec('CREATE TABLE IF NOT EXISTS auth_password(id INTEGER PRIMARY KEY CHECK(id=1),salt TEXT NOT NULL,hash TEXT NOT NULL,secret TEXT NOT NULL)');
  }
  // Read every time, so deleting the row (forgotten password) takes effect without a restart.
  private stored() { return this.db.prepare('SELECT salt,hash,secret FROM auth_password WHERE id=1').get() as Stored | undefined; }
  get needsSetup() { return !this.token && !this.stored(); }
  private sign(expires: number, key: string) { return createHmac('sha256', key).update('session:' + expires).digest('base64url'); }
  /** 'busy' when too many password checks are already waiting. */
  private async check(password: string): Promise<boolean | 'busy'> {
    if (this.token) return equal(password, this.token);
    const stored = this.stored();
    if (!stored || password.length > MAX_PASSWORD) return false;
    // Remember the last good password, so API clients that send it each time do not pay for scrypt again.
    const digest = createHash('sha256').update(stored.secret + password).digest('base64');
    if (equal(digest, this.verified)) return true;
    if (this.pending >= MAX_PENDING) return 'busy';
    this.pending++;
    try {
      const good = equal((await derive(password, stored.salt, 64)).toString('base64'), stored.hash);
      if (good) this.verified = digest;
      else await new Promise(resolve => setTimeout(resolve, 500));
      return good;
    } finally { this.pending--; }
  }
  /** A signed-in screen (the login cookie). A Bearer client, such as the MCP server, is not one. */
  session(req: IncomingMessage) {
    const key = this.token || this.stored()?.secret;
    if (!key) return false;
    for (const part of (req.headers.cookie ?? '').split(';')) {
      const [name, value] = part.trim().split('=');
      if (name !== COOKIE || !value) continue;
      const [expires, signature] = value.split('.');
      if (Number(expires) > Date.now() / 1000 && signature && equal(signature, this.sign(Number(expires), key))) return true;
    }
    return false;
  }
  async authorized(req: IncomingMessage) {
    if (this.session(req)) return true;
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    return bearer ? await this.check(bearer) === true : false;
  }
  /** Returns true when the request has been answered. */
  async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
    const page = (status: number, html: string) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'" });
      res.end(html);
    };
    const redirect = (location: string, cookie: string) => {
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.writeHead(303, { Location: location, 'Set-Cookie': `${cookie}; Path=/; HttpOnly; SameSite=Lax${secure}`, 'Cache-Control': 'no-store' });
      res.end();
    };
    if (url.pathname === '/login' && req.method === 'GET') {
      page(200, (this.needsSetup ? setupPage : loginPage)(safeNext(url.searchParams.get('next'))));
      return true;
    }
    if (url.pathname === '/login' && req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 4096) { page(413, loginPage('/', '入力が大きすぎます')); return true; }
      }
      const form = new URLSearchParams(raw), next = safeNext(form.get('next')), password = form.get('password') ?? '';
      if (this.needsSetup) {
        const problem = password.length < MIN_PASSWORD || password.length > MAX_PASSWORD ? `パスワードは${MIN_PASSWORD}〜${MAX_PASSWORD}文字にしてください`
          : !password.trim() ? '空白だけのパスワードは使えません'
          : password !== form.get('confirm') ? '確認用の入力が一致しません' : '';
        if (problem) { page(400, setupPage(next, problem)); return true; }
        const salt = randomBytes(16).toString('base64');
        const hash = (await derive(password, salt, 64)).toString('base64');
        // Only the first of simultaneous setups wins.
        const saved = this.db.prepare('INSERT OR IGNORE INTO auth_password(id,salt,hash,secret) VALUES(1,?,?,?)').run(salt, hash, randomBytes(32).toString('base64'));
        if (!saved.changes) { page(409, loginPage(next, 'パスワードはすでに設定されています')); return true; }
      } else {
        const good = await this.check(password);
        if (good === 'busy') { page(429, loginPage(next, '試行が多すぎます。少し待ってください')); return true; }
        if (!good) {
          if (this.token) await new Promise(resolve => setTimeout(resolve, 500));
          page(401, loginPage(next, 'パスワードが違います'));
          return true;
        }
      }
      const expires = Math.floor(Date.now() / 1000) + LIFETIME;
      redirect(next, `${COOKIE}=${expires}.${this.sign(expires, this.token || this.stored()!.secret)}; Max-Age=${LIFETIME}`);
      return true;
    }
    if (url.pathname === '/logout' && req.method === 'POST') { redirect('/login', `${COOKIE}=; Max-Age=0`); return true; }
    if (open.test(url.pathname) || await this.authorized(req)) return false;
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) { page(401, (this.needsSetup ? setupPage : loginPage)(safeNext(url.pathname + url.search))); return true; }
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: this.needsSetup ? '初回パスワードが未設定です。画面を開いて設定してください' : 'ログインが必要です。画面を再読み込みしてください' }));
    return true;
  }
}
