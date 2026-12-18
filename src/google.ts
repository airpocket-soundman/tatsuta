// Gmail / Google Calendar connector.
// In Compose it runs as its own `google` service: only it mounts the token volume, so neither the wrapper
// nor its shared terminal can read a token. Without GOOGLE_URL (extension mode, tests) it runs in-process.
// Tokens and the client secret are never returned by any method, put in an error or logged.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const CALENDAR = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const scope = (name: string) => 'https://www.googleapis.com/auth/' + name;
const SCOPES = {
  read: [scope('gmail.readonly'), scope('calendar.readonly')],
  write: [scope('gmail.readonly'), scope('calendar.readonly'), scope('gmail.compose'), scope('calendar.events')],
};
// Which granted scope each tool needs. The user may untick scopes on Google's consent screen.
export const TOOL_SCOPES: Record<string, string[]> = {
  gmail_search: [scope('gmail.readonly')],
  gmail_read: [scope('gmail.readonly')],
  gmail_create_draft: [scope('gmail.compose')],
  calendar_events: [scope('calendar.readonly'), scope('calendar.events')],
  calendar_create_event: [scope('calendar.events')],
};
export const availableTools = (scopes: string[]) =>
  Object.keys(TOOL_SCOPES).filter(name => TOOL_SCOPES[name].some(needed => scopes.includes(needed)));

type State = {
  client?: { id: string; secret: string };
  tokens?: { refresh: string; access: string; expiresAt: number; scopes: string[]; email: string };
  error?: string;
};

// One AES-256-GCM encrypted file. The key is GOOGLE_TOKEN_KEY, or a 0600 file created beside it.
export class GoogleStore {
  private dir: string;
  private file: string;
  private secretKey?: string;
  private cached?: Buffer;
  constructor(dir: string, secretKey?: string) { this.dir = dir; this.file = join(dir, 'google.enc'); this.secretKey = secretKey; }
  // The directory and key file appear only once there is something to keep.
  private key() {
    if (this.cached) return this.cached;
    if (this.secretKey) return this.cached = createHash('sha256').update(this.secretKey).digest();
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const path = join(this.dir, 'google.key');
    try { writeFileSync(path, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
    catch (error: any) { if (error.code !== 'EEXIST') throw error; }
    chmodSync(path, 0o600);
    return this.cached = readFileSync(path);
  }
  load(): State {
    let raw: Buffer;
    try { raw = readFileSync(this.file); }
    catch (error: any) { if (error.code === 'ENOENT') return {}; throw Error('Googleの接続情報を読めません'); }
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key(), raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
    } catch { return { error: '保存した接続情報を復号できません。もう一度設定してください' }; }
  }
  save(state: State) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(state), 'utf8'), cipher.final()]);
    writeFileSync(this.file + '.tmp', Buffer.concat([iv, cipher.getAuthTag(), body]), { mode: 0o600 });
    renameSync(this.file + '.tmp', this.file);
  }
  clear() { rmSync(this.file, { force: true }); }
}

const clip = (value: unknown, length: number) => String(value ?? '').slice(0, length);
const decode = (data: string) => Buffer.from(data, 'base64url').toString('utf8');
const header = (message: any, name: string) =>
  clip(message.payload?.headers?.find((h: any) => h.name.toLowerCase() === name)?.value, 500);

function plainText(html: string) {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" };
  return html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<(br|\/p|\/div|\/tr|\/li)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_, name) => entities[name]).replace(/\n\s*\n\s*\n+/g, '\n\n');
}

function parts(payload: any, found = { text: '', html: '', attachments: [] as string[] }) {
  if (!payload) return found;
  if (payload.filename) found.attachments.push(clip(payload.filename, 200));
  else if (payload.body?.data && payload.mimeType === 'text/plain') found.text += decode(payload.body.data);
  else if (payload.body?.data && payload.mimeType === 'text/html') found.html += decode(payload.body.data);
  for (const part of payload.parts ?? []) parts(part, found);
  return found;
}

// A date is an all-day event; anything else must carry its offset so it cannot land in the wrong time zone.
function eventTime(value: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return { date: value };
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw Error('日時はYYYY-MM-DD、またはタイムゾーン付きISO 8601で指定してください');
  }
  return { dateTime: value.replace(/(T\d{2}:\d{2})(?=Z|[+-])/, '$1:00') };
}

// Google sends authorization codes only to loopback over http, or to https.
// `prefix` is the path xangi mounts the extension under (set by the server, never by the page).
export function redirectUri(origin: unknown, prefix = '') {
  let url: URL;
  try { url = new URL(String(origin)); } catch { throw Error('接続元のURLが不正です'); }
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw Error('接続元はhttps、またはhttp://127.0.0.1（localhost）にしてください');
  }
  if (prefix && !/^(\/[\w.-]+)+$/.test(prefix)) throw Error('接続先のパスが不正です');
  return url.origin + prefix + '/api/google/callback';
}

export class GoogleConnector {
  private store: GoogleStore;
  private fetcher: typeof fetch;
  private now: () => number;
  private envClient?: { id: string; secret: string };
  private pending = new Map<string, { verifier: string; redirect: string; expiresAt: number; clientId: string }>();
  private refreshing?: Promise<string>;
  constructor(store: GoogleStore, options: { fetcher?: typeof fetch; now?: () => number; clientId?: string; clientSecret?: string } = {}) {
    this.store = store;
    this.fetcher = options.fetcher ?? fetch;
    this.now = options.now ?? Date.now;
    if (options.clientId && options.clientSecret) this.envClient = { id: options.clientId, secret: options.clientSecret };
  }
  private client(state = this.store.load()) { return this.envClient ?? state.client; }
  status() {
    const state = this.store.load(), client = this.client(state);
    return {
      configured: Boolean(client), clientSource: this.envClient ? 'env' : client ? 'screen' : null,
      // The client ID is public (it is part of the consent URL); the secret never leaves.
      clientId: client?.id ?? '',
      connected: Boolean(state.tokens), email: state.tokens?.email ?? '', scopes: state.tokens?.scopes ?? [],
      tools: availableTools(state.tokens?.scopes ?? []), error: state.error ?? '',
    };
  }
  saveClient(id: unknown, secret: unknown) {
    if (this.envClient) throw Error('クライアントIDは環境変数で設定されています');
    const value = { id: String(id ?? '').trim(), secret: String(secret ?? '').trim() };
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(value.id)) throw Error('クライアントIDは「….apps.googleusercontent.com」の形式です');
    if (!/^[\x21-\x7e]{8,200}$/.test(value.secret)) throw Error('クライアントシークレットを入力してください');
    this.pending.clear();
    this.store.save({ client: value });   // tokens belong to the previous client
    return this.status();
  }
  connect(origin: unknown, access: unknown, prefix = '') {
    const client = this.client();
    if (!client) throw Error('先にOAuthクライアントIDとシークレットを保存してください');
    const redirect = redirectUri(origin, prefix);
    for (const [key, value] of this.pending) if (value.expiresAt <= this.now()) this.pending.delete(key);
    if (this.pending.size >= 20) this.pending.clear();
    const state = randomBytes(24).toString('base64url'), verifier = randomBytes(48).toString('base64url');
    this.pending.set(state, { verifier, redirect, expiresAt: this.now() + 600_000, clientId: client.id });
    const url = new URL(AUTH_URL);
    url.search = String(new URLSearchParams({ client_id: client.id, redirect_uri: redirect, response_type: 'code',
      scope: SCOPES[access === 'write' ? 'write' : 'read'].join(' '), access_type: 'offline', prompt: 'consent', state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }));
    return { url: url.href, redirectUri: redirect };
  }
  // Takes the query of the redirect, or the whole redirected URL pasted by the user.
  async complete(input: { code?: unknown; state?: unknown; error?: unknown; url?: unknown }) {
    let { code, state, error } = input;
    if (input.url) {
      let query: URLSearchParams;
      try { query = new URL(String(input.url).trim()).searchParams; } catch { throw Error('移動先のURL全体を貼り付けてください'); }
      [code, state, error] = [query.get('code'), query.get('state'), query.get('error')];
    }
    const request = this.pending.get(String(state));
    const client = this.client();
    if (!request || request.expiresAt <= this.now() || client?.id !== request.clientId) throw Error('接続の有効期限が切れたか、無効です。もう一度「接続」を押してください');
    this.pending.delete(String(state));
    if (error) return this.fail('Googleで接続が許可されませんでした');
    if (typeof code !== 'string' || !code) return this.fail('認証コードがありません');
    let tokens: any, email = '';
    try {
      tokens = await this.token({ grant_type: 'authorization_code', code, redirect_uri: request.redirect, code_verifier: request.verifier }, client);
      if (!tokens.refresh_token) throw Error('更新トークンが返されませんでした。Googleアカウントの接続を解除してやり直してください');
      const scopes = String(tokens.scope ?? '').split(' ').filter(Boolean);
      if (!availableTools(scopes).length) throw Error('GmailとカレンダーのどちらのアクセスもGoogleの画面で許可されていません');
      if (scopes.includes(scope('gmail.readonly'))) {
        const profile = await this.fetcher(GMAIL + 'profile', { headers: { Authorization: 'Bearer ' + tokens.access_token }, signal: AbortSignal.timeout(20_000), redirect: 'error' });
        if (profile.ok) email = clip((await profile.json() as any).emailAddress, 200);
      }
      this.store.save({ ...this.store.load(), error: undefined,
        tokens: { refresh: tokens.refresh_token, access: tokens.access_token, expiresAt: this.now() + Number(tokens.expires_in) * 1000, scopes, email } });
    } catch (failure) { return this.fail(failure instanceof Error ? failure.message : '接続に失敗しました'); }
    return this.status();
  }
  private fail(message: string): never {
    this.store.save({ ...this.store.load(), error: message });
    throw Error(message);
  }
  private async token(params: Record<string, string>, client: { id: string; secret: string }) {
    let response: Response, body: any;
    try {
      response = await this.fetcher(TOKEN_URL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
        body: new URLSearchParams({ ...params, client_id: client.id, client_secret: client.secret }) });
      body = await response.json();
    } catch { throw Error('Googleの認証サーバーに接続できません'); }
    // Only the OAuth error code: descriptions may echo parts of the request.
    if (!response.ok) throw Object.assign(Error(`Googleの認証に失敗しました（${/^\w{1,40}$/.test(body?.error) ? body.error : response.status}）`), { code: body?.error });
    return body;
  }
  async disconnect() {
    const state = this.store.load();
    let revoked = !state.tokens;
    if (state.tokens) {
      try {
        revoked = (await this.fetcher(REVOKE_URL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
          body: new URLSearchParams({ token: state.tokens.refresh }) })).ok;
      } catch { /* the local copy is deleted either way */ }
    }
    this.pending.clear();
    if (state.client) this.store.save({ client: state.client }); else this.store.clear();
    return { ...this.status(), revoked };
  }
  private async access(): Promise<string> {
    const state = this.store.load(), client = this.client(state), tokens = state.tokens;
    if (!tokens || !client) throw Error('Googleに接続していません。設定画面の「Google連携」から接続してください');
    if (tokens.expiresAt > this.now() + 60_000) return tokens.access;
    this.refreshing ??= (async () => {
      try {
        const body = await this.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh }, client);
        const current = this.store.load();
        if (current.tokens?.refresh !== tokens.refresh) throw Error('接続が変更されました。もう一度実行してください');
        this.store.save({ ...current, tokens: { ...current.tokens, access: body.access_token, expiresAt: this.now() + Number(body.expires_in) * 1000 } });
        return body.access_token as string;
      } catch (error: any) {
        if (error.code !== 'invalid_grant') throw error;
        const message = 'Googleの接続が失効しました。設定画面から接続し直してください';
        this.store.save({ client: state.client, error: message });
        throw Error(message);
      } finally { this.refreshing = undefined; }
    })();
    return this.refreshing;
  }
  private async api(url: string, body?: unknown): Promise<any> {
    const token = await this.access();
    let response: Response;
    try {
      response = await this.fetcher(url, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined });
    } catch { throw Error('Google APIに接続できません'); }
    const found: any = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(Error(`Google API ${response.status}: ${clip(found?.error?.message, 300).replaceAll(token, '***')}`), { status: response.status });
    return found;
  }
  async tool(name: string, args: any): Promise<any> {
    if (!this.status().tools.includes(name)) throw Error('この操作は許可されていません。設定画面の「Google連携」で接続と権限を確認してください');
    if (name === 'gmail_search') {
      const query = new URLSearchParams({ maxResults: String(Math.min(args.max ?? 5, 10)), ...(args.query ? { q: args.query } : {}) });
      const list = await this.api(GMAIL + 'messages?' + query);
      const messages = await Promise.all((list.messages ?? []).map(async ({ id }: any) => {
        const found = await this.api(GMAIL + 'messages/' + encodeURIComponent(id) + '?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date');
        return { id, from: header(found, 'from'), subject: header(found, 'subject'), date: header(found, 'date'),
          snippet: clip(found.snippet, 200), unread: Boolean(found.labelIds?.includes('UNREAD')) };
      }));
      return { messages, hasMore: Boolean(list.nextPageToken) };
    }
    if (name === 'gmail_read') {
      const found = await this.api(GMAIL + 'messages/' + encodeURIComponent(args.id) + '?format=full');
      const { text, html, attachments } = parts(found.payload);
      const body = text || plainText(html);
      return { id: args.id, from: header(found, 'from'), to: header(found, 'to'), cc: header(found, 'cc'),
        subject: header(found, 'subject'), date: header(found, 'date'), attachments: attachments.slice(0, 20),
        body: body.slice(0, 6000), truncated: body.length > 6000 };
    }
    if (name === 'gmail_create_draft') {
      if (/[\r\n]/.test(args.to + args.subject)) throw Error('宛先と件名に改行は使えません');
      const encoded = /^[\x20-\x7e]*$/.test(args.subject) ? args.subject
        : [...args.subject.match(/[\s\S]{1,15}/gu)!].map(part => `=?UTF-8?B?${Buffer.from(part).toString('base64')}?=`).join('\r\n ');
      const mime = [`To: ${args.to}`, `Subject: ${encoded}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64', '', Buffer.from(args.body).toString('base64').replace(/.{76}/g, '$&\r\n')].join('\r\n');
      const draft = await this.api(GMAIL + 'drafts', { message: { raw: Buffer.from(mime).toString('base64url') } });
      return { draftId: draft.id, sent: false, note: '下書きを保存しました。送信はGmailでユーザーが行います' };
    }
    if (name === 'calendar_events') {
      const from = args.from ? Date.parse(args.from) : this.now();
      const to = args.to ? Date.parse(args.to) : from + 7 * 86_400_000;
      if (!(to > from)) throw Error('期間の指定が不正です');
      const query = new URLSearchParams({ timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(),
        singleEvents: 'true', orderBy: 'startTime', maxResults: String(Math.min(args.max ?? 15, 25)), ...(args.query ? { q: args.query } : {}) });
      const found = await this.api(CALENDAR + '?' + query);
      return { timeZone: found.timeZone, hasMore: Boolean(found.nextPageToken), events: (found.items ?? []).map((event: any) => ({
        id: event.id, summary: clip(event.summary, 200), start: event.start?.dateTime ?? event.start?.date, end: event.end?.dateTime ?? event.end?.date,
        location: clip(event.location, 200), description: clip(event.description, 200), attendees: event.attendees?.length ?? 0 })) };
    }
    if (name === 'calendar_create_event') {
      const start = eventTime(args.start), end = eventTime(args.end);
      if (Boolean(start.date) !== Boolean(end.date) || !(Date.parse(args.end) >= Date.parse(args.start))) throw Error('開始と終了の指定が不正です');
      if (end.date && end.date === start.date) end.date = new Date(Date.parse(start.date!) + 86_400_000).toISOString().slice(0, 10);
      // A fixed id per request makes a repeated call return the same event instead of adding another.
      const id = args.requestId ? createHash('sha256').update(args.requestId).digest('hex') : undefined;
      let event: any;
      try { event = await this.api(CALENDAR + '?sendUpdates=none', { id, summary: args.summary, description: args.description, location: args.location, start, end }); }
      catch (error: any) {
        if (error.status !== 409 || !id) throw error;
        event = await this.api(CALENDAR + '/' + id);
      }
      return { id: event.id, summary: event.summary, start: event.start?.dateTime ?? event.start?.date, end: event.end?.dateTime ?? event.end?.date, link: event.htmlLink };
    }
    throw Error('Unknown tool');
  }
  async handle(action: string, body: any = {}): Promise<any> {
    if (action === 'status') return this.status();
    if (action === 'client') return this.saveClient(body.clientId, body.clientSecret);
    if (action === 'connect') return this.connect(body.origin, body.access, typeof body.prefix === 'string' ? body.prefix : '');
    if (action === 'callback') return this.complete(body);
    if (action === 'disconnect') return this.disconnect();
    if (action === 'tool') return this.tool(body.name, body.args ?? {});
    throw Error('Not found');
  }
}

export const connectorFromEnv = (dir: string) => new GoogleConnector(new GoogleStore(dir, process.env.GOOGLE_TOKEN_KEY),
  { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET });

// What the wrapper holds: the connector itself or the `google` service, plus the list of usable tools
// (cached, because tool listing is synchronous; every change goes through here).
export class GoogleLink {
  private target: GoogleConnector | string;
  private usable: string[] = [];
  private timer?: ReturnType<typeof setInterval>;
  constructor(target: GoogleConnector | string) {
    this.target = target;
    if (typeof target !== 'string') this.usable = target.status().tools;
  }
  allows(name: string) { return this.usable.includes(name); }
  connected() { return this.usable.length > 0; }
  async refresh() {
    try { this.usable = (await this.send('status')).tools; }
    catch { /* keep the last known list */ }
  }
  start() { void this.refresh(); this.timer = setInterval(() => void this.refresh(), 30_000); this.timer.unref(); }
  stop() { clearInterval(this.timer); }
  private async send(action: string, body?: unknown): Promise<any> {
    if (typeof this.target !== 'string') return this.target.handle(action, body);
    let response: Response, found: any;
    try {
      response = await fetch(new URL('/google/' + action, this.target), { method: 'POST', signal: AbortSignal.timeout(60_000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      found = await response.json();
    } catch { throw Error('Google連携サービスに接続できません'); }
    if (!response.ok) throw Error(clip(found?.error, 500));
    return found;
  }
  async request(action: string, body?: unknown) {
    if (action === 'status') { const found = await this.send(action); this.usable = found.tools; return found; }
    try { return await this.send(action, body); }
    finally { await this.refresh(); }
  }
}

export function createGoogleServer(connector: GoogleConnector) {
  return createServer(async (req, res) => {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    const action = /^\/google\/([a-z]+)$/.exec(req.url ?? '')?.[1];
    // Only the wrapper calls this; a request from a web page carries an Origin.
    if (req.method !== 'POST' || !action || req.headers.origin || req.headers['content-type'] !== 'application/json') return send(404, { error: 'Not found' });
    try {
      let raw = '';
      for await (const chunk of req) { raw += chunk; if (raw.length > 1_000_000) return send(413, { error: '入力が大きすぎます' }); }
      let body: unknown;
      try { body = JSON.parse(raw); } catch { return send(400, { error: '入力が不正です' }); }
      send(200, await connector.handle(action, body));
    } catch (error) { send(400, { error: error instanceof Error ? error.message : 'エラー' }); }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createGoogleServer(connectorFromEnv(process.env.GOOGLE_DATA_DIR ?? 'data/google'))
    .listen(Number(process.env.PORT ?? 3091), process.env.HOST ?? '0.0.0.0', () => console.log('Google ready'));
}
