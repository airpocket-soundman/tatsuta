import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { relayFile } from './attachments.ts';

// Files a reply hands over with xangi's `MEDIA:/absolute/path` lines. xangi serves the bytes and
// refuses anything outside the workspace of the run, so no path is read here.
export class Outputs {
  private db: DatabaseSync;
  private base: string;
  constructor(db: DatabaseSync, base: string) {
    this.db=db; this.base=base;
    db.exec('CREATE TABLE IF NOT EXISTS chat_outputs (id TEXT PRIMARY KEY, turn_id TEXT NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL, workspace_id TEXT NOT NULL)');
  }
  /** Records the marked files and returns the text without the marker lines. Code blocks are left alone. */
  take(turnId: string, message: string, workspaceId: string) {
    const paths: string[] = [], kept: string[] = [];
    let fenced = false;
    for (const line of message.split('\n')) {
      if (line.trim().startsWith('```')) fenced = !fenced;
      const match = fenced ? null : /^\s*MEDIA:\s*(\/[^\0]+?)\s*$/.exec(line);
      if (match) paths.push(match[1]); else kept.push(line);
    }
    if (!paths.length) return message;
    for (const path of [...new Set(paths)].slice(0, 10)) {
      this.db.prepare('INSERT INTO chat_outputs VALUES (?,?,?,?,?)').run(randomUUID(), turnId, path.split('/').at(-1) || 'file', path, workspaceId);
    }
    return kept.join('\n').trim() || 'ファイルを用意しました。';
  }
  list(turnId: string) {
    return this.db.prepare('SELECT id,name FROM chat_outputs WHERE turn_id=? ORDER BY rowid').all(turnId).map(row => ({ id: row.id as string, name: row.name as string }));
  }
  async handle(req: IncomingMessage, res: ServerResponse, path: string) {
    const match = /^\/api\/chat\/outputs\/([^/]+)$/.exec(path);
    if (!match || req.method !== 'GET') return false;
    const fail = (status: number, error: string) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ error })); };
    const row = this.db.prepare('SELECT * FROM chat_outputs WHERE id=?').get(match[1]);
    if (!row) { fail(404, 'ファイルが見つかりません'); return true; }
    const query = new URLSearchParams({ path: row.path as string, workspaceId: row.workspace_id as string });
    const response = await fetch(new URL('/api/workspace-file?' + query, this.base), { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) { fail(response.status, 'xangiからファイルを取得できません（削除されたか、作業フォルダの外にあります）'); return true; }
    await relayFile(req, res, response, row.name as string);
    return true;
  }
}
