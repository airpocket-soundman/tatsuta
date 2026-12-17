import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { XangiClient } from './executor.ts';

// Never render uploaded or generated active content as a document on our origin.
export async function relayFile(req: IncomingMessage, res: ServerResponse, response: Response, name: string) {
  const type=response.headers.get('content-type') || 'application/octet-stream';
  const inline=/^image\/(png|jpeg|gif|webp|bmp|avif)$/.test(type)&&!req.url?.includes('download=1');
  res.writeHead(response.status,{'Content-Type':type,'Content-Disposition':(inline?'inline':'attachment')+"; filename*=UTF-8''"+encodeURIComponent(name),'Content-Security-Policy':"sandbox; default-src 'none'",'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
  for await (const chunk of response.body!) res.write(chunk);
  res.end();
}

// Keep bytes and format validation in xangi's existing upload endpoint.
export class Attachments {
  private db: DatabaseSync;
  private base: string;
  constructor(db: DatabaseSync, base: string) {
    this.db=db; this.base=base;
    db.exec('CREATE TABLE IF NOT EXISTS chat_uploads (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL);');
  }
  resolve(ids: unknown) {
    if (!Array.isArray(ids) || ids.length > 10 || ids.some(id => typeof id !== 'string')) throw Error('ファイルは最大10件まで添付できます');
    return ids.map(id => {
      const row = this.db.prepare('SELECT * FROM chat_uploads WHERE id=?').get(id);
      if (!row) throw Error('添付ファイルが見つかりません。もう一度追加してください');
      return { id: row.id as string, name: row.name as string, path: row.path as string };
    });
  }
  async handle(req: IncomingMessage, res: ServerResponse, path: string) {
    const send = (status: number, body: unknown) => { res.writeHead(status, {'Content-Type':'application/json', 'Cache-Control':'no-store'}); res.end(JSON.stringify(body)); };
    if (path === '/api/chat/upload-config' && req.method === 'GET') {
      const config = await new XangiClient(this.base).request('/api/config', undefined, 5000);
      send(200, {uploadAccept:config.uploadAccept, uploadMaxBytes:config.uploadMaxBytes}); return true;
    }
    if (path === '/api/chat/uploads' && req.method === 'POST') {
      const config = await new XangiClient(this.base).request('/api/config', undefined, 5000);
      if (!Number.isSafeInteger(config.uploadMaxBytes) || config.uploadMaxBytes <= 0) throw Error('アップロード上限を確認できません');
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > config.uploadMaxBytes) { req.resume(); send(413,{error:'ファイルのサイズがアップロード上限を超えています'}); return true; }
        chunks.push(chunk);
      }
      const response = await fetch(new URL('/api/upload',this.base), {method:'POST',headers:{'Content-Type':req.headers['content-type'] || ''},body:Buffer.concat(chunks),signal:AbortSignal.timeout(60_000)});
      const data = await response.json() as any;
      if (!response.ok) { send(response.status,data); return true; }
      if(!Array.isArray(data.files)||data.files.length>10||data.files.some((file:any)=>typeof file.name!=='string'||typeof file.path!=='string'||!file.path.startsWith('/')||file.path.includes('\0')))throw Error('アップロード結果が不正です');
      const files = data.files.map((file: any) => {
        const id = randomUUID();
        this.db.prepare('INSERT INTO chat_uploads VALUES (?,?,?)').run(id,file.name,file.path);
        return {id,name:file.name};
      });
      send(200,{files,rejected:data.rejected || []}); return true;
    }
    const match = /^\/api\/chat\/uploads\/([^/]+)$/.exec(path);
    if (match && req.method === 'GET') {
      const [file] = this.resolve([match[1]]);
      const response = await fetch(new URL('/api/files/'+encodeURIComponent(file.path.split('/').at(-1)!),this.base),{signal:AbortSignal.timeout(30_000)});
      await relayFile(req,res,response,file.name); return true;
    }
    return false;
  }
}
