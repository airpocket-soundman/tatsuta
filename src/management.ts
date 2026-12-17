import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { WorkerRegistry } from './workers.ts';

const skillDescriptions = {
  'behavior-guidelines': ['タツタ行動指針', 'メインチャットで常に守る基本姿勢、記憶、安全、通知の指針。'],
  'main-project-manager': ['プロジェクト管理', '既存・新規の判断、ローカル／Git管理、作成後の報告とGitHub作成確認。'],
  'context-retrieval': ['過去のコンテクスト検索', '日本語の全文索引から短い抜粋を探し、必要な原文だけ取得。'],
  'worker-routing': ['専門ワーカーへの依頼', '役割ごとの設定確認と、依存関係のある作業計画の作成・実行。'],
};
export const mcpDescriptions = {
  projects: ['プロジェクト管理MCP', 'プロジェクト・進捗・ワーカー・作業計画をDBで管理。リポジトリ作成の承認操作はモデルに公開しません。'],
  context: ['コンテクスト検索MCP', 'SQLite FTS5のtrigram索引を使う日本語検索。短い語は補完検索し、本文は必要な範囲だけ取得。'],
};
const now = () => new Date().toISOString();
function text(value: unknown, field: string, max = 1000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${field}が不正です`);
  return value.trim();
}
function escapeLike(value: string) { return value.replace(/[!%_]/g, '!$&'); }

export class Management {
  readonly registry: WorkerRegistry;
  constructor(registry: WorkerRegistry) {
    this.registry = registry;
    const db = registry.db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_details (
        project_id TEXT PRIMARY KEY REFERENCES worker_projects(id),
        kind TEXT NOT NULL CHECK(kind IN ('local','git')), purpose TEXT NOT NULL,
        development INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active', next_action TEXT NOT NULL DEFAULT '',
        repository TEXT UNIQUE, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS github_repositories (
        id INTEGER PRIMARY KEY, full_name TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        url TEXT NOT NULL, private INTEGER NOT NULL, description TEXT NOT NULL, archived INTEGER NOT NULL,
        synced_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS github_syncs (id INTEGER PRIMARY KEY CHECK(id=1), synced_at TEXT NOT NULL, count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS github_repository_access (repo_id INTEGER PRIMARY KEY REFERENCES github_repositories(id), available INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS repository_requests (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES worker_projects(id),
        turn_id TEXT, status TEXT NOT NULL DEFAULT 'waiting', name TEXT NOT NULL DEFAULT '',
        owner TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '',
        UNIQUE(project_id)
      );
      CREATE TABLE IF NOT EXISTS repository_decisions (
        id TEXT PRIMARY KEY, request_id TEXT NOT NULL, decision TEXT NOT NULL,
        owner TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS main_capabilities (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL,
        content TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tool_receipts (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, arguments TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chat_finalizations (turn_id TEXT PRIMARY KEY, raw_output TEXT NOT NULL, response TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS context_documents (
        id INTEGER PRIMARY KEY, project_id TEXT REFERENCES worker_projects(id), source TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS context_scope_date ON context_documents(project_id, id DESC);
      CREATE TABLE IF NOT EXISTS context_tombstones (source TEXT PRIMARY KEY, removed_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS management_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS project_details_status ON project_details(status, kind);
      CREATE VIRTUAL TABLE IF NOT EXISTS context_fts USING fts5(title, body, content='context_documents', content_rowid='id', tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS context_insert AFTER INSERT ON context_documents BEGIN
        INSERT INTO context_fts(rowid,title,body) VALUES(new.id,new.title,new.body);
      END;
      CREATE TRIGGER IF NOT EXISTS context_delete AFTER DELETE ON context_documents BEGIN
        INSERT INTO context_fts(context_fts,rowid,title,body) VALUES('delete',old.id,old.title,old.body);
      END;
      CREATE TRIGGER IF NOT EXISTS context_update AFTER UPDATE ON context_documents BEGIN
        INSERT INTO context_fts(context_fts,rowid,title,body) VALUES('delete',old.id,old.title,old.body);
        INSERT INTO context_fts(rowid,title,body) VALUES(new.id,new.title,new.body);
      END;
    `);
    for (const [id, [name, description]] of Object.entries(skillDescriptions)) {
      const content = readFileSync(new URL(`../skills/${id}/SKILL.md`, import.meta.url), 'utf8');
      db.prepare('INSERT OR IGNORE INTO main_capabilities VALUES (?,?,?,?,?,1,1,?)').run(id, 'skill', name, description, content, now());
    }
    for (const [id, [name, description]] of Object.entries(mcpDescriptions)) {
      db.prepare('INSERT OR IGNORE INTO main_capabilities VALUES (?,?,?,?,?,1,1,?)').run(id, 'mcp', name, description, '', now());
    }
    registry.onPlanSaved = plan => {
      for (const step of plan.steps) {
        if(step.role==='main'||!['succeeded','failed'].includes(step.status)) continue;
        this.contextSave({projectId:plan.projectId,source:`task:${plan.id}:${step.id}`,title:`${step.role}: ${step.id}`,
          body:`依頼：${step.description}\n状態：${step.status}\n結果：${step.result??step.error??''}`.slice(0,100_000)},true);
      }
    };
    if(!db.prepare('SELECT id FROM management_migrations WHERE id=?').get('context-backfill-v1')){
      db.exec('SAVEPOINT backfill_context');
      try{
        for(const turn of db.prepare('SELECT t.id,t.message,f.response FROM chat_turns t LEFT JOIN chat_finalizations f ON f.turn_id=t.id').all()){
          for(const [kind,body] of [['user',turn.message],['assistant',turn.response]]){
            if(!body)continue;
            const source=`chat:${turn.id}:${kind}`;
            if(!db.prepare('SELECT id FROM context_documents WHERE source=?').get(source))this.contextSave({title:kind==='user'?'ユーザーの発言':'Tatsutaの応答',body,source},true);
          }
        }
        for(const row of db.prepare('SELECT body FROM worker_plans').all())registry.onPlanSaved(JSON.parse(row.body as string));
        db.prepare('INSERT INTO management_migrations VALUES (?,?)').run('context-backfill-v1',now());
        db.exec('RELEASE backfill_context');
      }catch(error){db.exec('ROLLBACK TO backfill_context; RELEASE backfill_context');throw error}
    }
  }
  capabilities() {
    return this.registry.db.prepare('SELECT * FROM main_capabilities ORDER BY kind,id').all().map(row=>({
      ...row, effective:row.enabled===1 && (row.kind!=='skill'||row.id==='behavior-guidelines'||this.enabled(row.id==='context-retrieval'?'context':'projects')),
    }));
  }
  enabled(id: string) { return this.registry.db.prepare('SELECT enabled FROM main_capabilities WHERE id=?').get(id)?.enabled === 1; }
  updateCapability(id: string, input: { enabled: boolean; content?: string; version: number }) {
    const db = this.registry.db;
    const row = db.prepare('SELECT * FROM main_capabilities WHERE id=?').get(id);
    if (!row) throw new Error('機能が見つかりません');
    if (typeof input.enabled !== 'boolean' || !Number.isInteger(input.version)) throw new Error('有効状態とバージョンが必要です');
    let content = row.content as string;
    if (input.content !== undefined) {
      if (row.kind !== 'skill') throw new Error('MCPの本文は変更できません');
      content = text(input.content, 'スキル本文', 20_000);
      if (!/^---\r?\nname: [a-z0-9-]+\r?\ndescription: [^\r\n]+\r?\n---\r?\n/.test(content)) throw new Error('スキルにはnameとdescriptionのfrontmatterが必要です');
      if (!content.startsWith(`---\nname: ${id}\n`) && !content.startsWith(`---\r\nname: ${id}\r\n`)) throw new Error('スキルIDは変更できません');
    }
    const description = row.kind==='skill' ? (content.match(/^description: (.+)$/m)?.[1]??row.description) : row.description;
    const result = db.prepare('UPDATE main_capabilities SET enabled=?,content=?,description=?,version=version+1,updated_at=? WHERE id=? AND version=?')
      .run(input.enabled ? 1 : 0, content, description, now(), id, input.version);
    if (!result.changes) throw new Error('別の画面で更新されました。再読み込みしてください');
  }
  skillInstructions() {
    return this.capabilities().filter(row => row.kind === 'skill' && row.effective)
      .map(row => row.content).join('\n\n');
  }
  projects(query = '') {
    const pattern = `%${escapeLike(query)}%`;
    return this.registry.db.prepare(`SELECT p.id,p.name,COALESCE(d.kind,'local') AS kind,
      COALESCE(d.purpose,'') AS purpose,COALESCE(d.status,'active') AS status,
      COALESCE(d.next_action,'') AS nextAction,d.repository,d.development
      FROM worker_projects p LEFT JOIN project_details d ON d.project_id=p.id
      WHERE p.id NOT IN (SELECT project_id FROM chat_state) AND
      (p.name LIKE ? ESCAPE '!' OR d.purpose LIKE ? ESCAPE '!' OR d.repository LIKE ? ESCAPE '!')
      ORDER BY p.rowid DESC LIMIT 100`).all(pattern, pattern, pattern);
  }
  project(id: string) {
    const project = this.projects().find(p => p.id === id);
    // Fetch by ID separately so projects beyond the first page remain addressable.
    if (project) return project;
    const row = this.registry.db.prepare(`SELECT p.id,p.name,d.kind,d.purpose,d.status,d.next_action AS nextAction,d.repository,d.development
      FROM worker_projects p LEFT JOIN project_details d ON d.project_id=p.id
      WHERE p.id=? AND p.id NOT IN (SELECT project_id FROM chat_state)`).get(id);
    if (!row) throw new Error('プロジェクトが見つかりません');
    return row;
  }
  createProject(input: any, turnId?: string) {
    const name = text(input.name, 'プロジェクト名', 200);
    const purpose = text(input.purpose, '目的', 2000);
    if (!['local', 'git'].includes(input.kind) || typeof input.development !== 'boolean') throw new Error('管理方式と開発テーマの指定が必要です');
    const normalized = name.normalize('NFKC').toLocaleLowerCase();
    const all = this.registry.db.prepare('SELECT id,name FROM worker_projects WHERE id NOT IN (SELECT project_id FROM chat_state)').all();
    const duplicate = all.find(p => (p.name as string).normalize('NFKC').toLocaleLowerCase() === normalized);
    if (duplicate) return { project: this.project(duplicate.id as string), created: false, report: `既存の「${duplicate.name}」を使います。` };
    let repository: string | null = null;
    if (input.kind === 'git') {
      repository = text(input.repository, 'リポジトリ', 300);
      if (!this.repositories(repository).some(r => r.full_name === repository)) throw new Error('先にGitHub一覧を同期し、存在するリポジトリを指定してください');
      const linked = this.registry.db.prepare('SELECT project_id FROM project_details WHERE repository=?').get(repository);
      if (linked) return { project: this.project(linked.project_id as string), created: false, report: 'このリポジトリに紐づく既存プロジェクトを使います。' };
    }
    const db = this.registry.db;
    db.exec('SAVEPOINT managed_project');
    try {
      const project = this.registry.createProject(name);
      // Pin the coordinator configuration at project creation.
      this.registry.setOverride(project.id, 'project', project.coordinator.config);
      db.prepare('INSERT INTO project_details VALUES (?,?,?,?,?,?,?,?)')
        .run(project.id, input.kind, purpose, input.development ? 1 : 0, 'active', '', repository, now());
      if (input.development && !repository) this.requestRepository(project.id, turnId);
      db.exec('RELEASE managed_project');
      return { project: this.project(project.id), created: true, autoConfigured:project.autoConfigured,
        report: `「${name}」というプロジェクトを立ち上げました。\n目的：${purpose}\n管理方式：${input.kind === 'git' ? 'Git管理' : 'ローカル管理'}${project.autoConfigured?'\nプロジェクト担当はメインと同じモデルで自動設定しました。':''}${input.development && !repository ? '\nGitHubリポジトリも作成するか、確認してください。' : ''}` };
    } catch (error) { db.exec('ROLLBACK TO managed_project; RELEASE managed_project'); throw error; }
  }
  updateProject(id: string, input: any) {
    const p = this.project(id);
    const status = input.status ?? p.status ?? 'active';
    if (!['active', 'paused', 'completed'].includes(status)) throw new Error('状態が不正です');
    const next = input.nextAction === undefined ? (p.nextAction ?? '') : text(input.nextAction, '次の作業', 2000);
    const purpose = input.purpose === undefined ? (p.purpose ?? '') : text(input.purpose, '目的', 2000);
    this.registry.db.prepare(`INSERT INTO project_details VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(project_id) DO UPDATE SET purpose=excluded.purpose,status=excluded.status,next_action=excluded.next_action,updated_at=excluded.updated_at`)
      .run(id, p.kind ?? 'local', purpose, p.development ?? 0, status, next, p.repository ?? null, now());
    return this.project(id);
  }
  requestRepository(projectId: string, turnId?: string) {
    const p = this.project(projectId);
    if (p.repository) throw new Error('すでにリポジトリがあります');
    const slug = (p.name as string).normalize('NFKC').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
    this.registry.db.prepare('INSERT OR IGNORE INTO repository_requests(id,project_id,turn_id,name) VALUES (?,?,?,?)')
      .run(randomUUID(), projectId, turnId ?? null, slug);
    this.registry.db.prepare("UPDATE repository_requests SET id=?,status='waiting',turn_id=? WHERE project_id=? AND status='declined'")
      .run(randomUUID(),turnId??null,projectId);
    return this.registry.db.prepare('SELECT * FROM repository_requests WHERE project_id=?').get(projectId)!;
  }
  repositories(query = '') {
    return this.registry.db.prepare("SELECT r.* FROM github_repositories r LEFT JOIN github_repository_access a ON a.repo_id=r.id WHERE coalesce(a.available,1)=1 AND full_name LIKE ? ESCAPE '!' ORDER BY full_name LIMIT 100")
      .all(`%${escapeLike(query)}%`);
  }
  syncRepositories(repos: any[], snapshot = true) {
    const db = this.registry.db;
    db.exec('SAVEPOINT sync_repositories');
    try {
      const stamp = now();
      if(snapshot) db.prepare('INSERT INTO github_repository_access SELECT id,0 FROM github_repositories WHERE true ON CONFLICT(repo_id) DO UPDATE SET available=0').run();
      for (const repo of repos) {
        if (!Number.isSafeInteger(repo.id) || typeof repo.full_name !== 'string' || !/^https:\/\/github\.com\//.test(repo.html_url)) throw new Error('GitHubの応答が不正です');
        db.prepare(`INSERT INTO github_repositories VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
          full_name=excluded.full_name,name=excluded.name,url=excluded.url,private=excluded.private,
          description=excluded.description,archived=excluded.archived,synced_at=excluded.synced_at`)
          .run(repo.id, repo.full_name, repo.name, repo.html_url, repo.private ? 1 : 0, repo.description ?? '', repo.archived ? 1 : 0, stamp);
        db.prepare('INSERT INTO github_repository_access VALUES (?,1) ON CONFLICT(repo_id) DO UPDATE SET available=1').run(repo.id);
      }
      if(snapshot) db.prepare('INSERT INTO github_syncs VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET synced_at=excluded.synced_at,count=excluded.count').run(stamp, repos.length);
      db.exec('RELEASE sync_repositories');
      return { count: repos.length, syncedAt: stamp };
    } catch (error) { db.exec('ROLLBACK TO sync_repositories; RELEASE sync_repositories'); throw error; }
  }
  contextSave(input: any, automatic = false) {
    const title = text(input.title, 'タイトル', 300);
    const body = text(input.body, '本文', 100_000);
    const source = text(input.source, '出典', 500);
    if (this.registry.db.prepare('SELECT source FROM context_tombstones WHERE source=?').get(source)) {
      if (automatic) return null;
      throw new Error('削除された出典を自動で復元できません');
    }
    const projectId = input.projectId ?? null;
    if (projectId !== null) this.project(projectId);
    const old = this.registry.db.prepare('SELECT project_id FROM context_documents WHERE source=?').get(source);
    if (old && old.project_id !== projectId) throw new Error('出典のプロジェクト範囲は変更できません');
    return this.registry.db.prepare(`INSERT INTO context_documents(project_id,source,title,body,created_at,updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(source) DO UPDATE SET title=excluded.title,body=excluded.body,updated_at=excluded.updated_at RETURNING id`)
      .get(projectId, source, title, body, now(), now());
  }
  contextSearch(input: any) {
    const query = text(input.query, '検索語', 200).normalize('NFKC');
    const limit = Math.min(20, Math.max(1, Number(input.limit) || 8));
    const scope = input.allProjects === true ? '1=1' : input.projectId ? 'd.project_id=?' : 'd.project_id IS NULL';
    if (input.projectId) this.project(input.projectId);
    // Internal only (not in the tool schema): limits the search to one kind of source.
    const prefix = input.sourcePrefix ? `${escapeLike(input.sourcePrefix)}%` : null;
    const where = prefix ? `${scope} AND d.source LIKE ? ESCAPE '!'` : scope;
    const args = input.allProjects === true || !input.projectId ? [] : [input.projectId];
    if (prefix) args.push(prefix);
    if ([...query].length >= 3) {
      return this.registry.db.prepare(`SELECT d.id,d.project_id AS projectId,d.title,d.source,d.updated_at AS updatedAt,
        snippet(context_fts,1,'','', '…',32) AS excerpt FROM context_fts
        JOIN context_documents d ON d.id=context_fts.rowid WHERE context_fts MATCH ? AND ${where}
        ORDER BY bm25(context_fts),d.id DESC LIMIT ?`).all(`"${query.replaceAll('"','""')}"`, ...args, limit);
    }
    return this.registry.db.prepare(`SELECT d.id,d.project_id AS projectId,d.title,d.source,d.updated_at AS updatedAt,
      substr(d.body,max(1,instr(d.body,?)-50),220) AS excerpt FROM context_documents d WHERE ${where}
      AND (d.body LIKE ? ESCAPE '!' OR d.title LIKE ? ESCAPE '!') ORDER BY d.id DESC LIMIT ?`)
      .all(query, ...args, `%${escapeLike(query)}%`, `%${escapeLike(query)}%`, limit);
  }
  contextGet(input: any) {
    const row = this.registry.db.prepare('SELECT * FROM context_documents WHERE id=?').get(input.id);
    if (!row || (input.allProjects !== true && row.project_id !== (input.projectId ?? null))) throw new Error('本文が見つからないか、範囲が一致しません');
    const offset = Math.max(0, Math.trunc(Number(input.offset) || 0));
    const length = Math.max(1, Math.min(8000, Math.trunc(Number(input.length) || 4000)));
    return { ...row, body: (row.body as string).slice(offset, offset + length), offset, totalLength: (row.body as string).length };
  }
  contextRemove(input: any) {
    const document=this.contextGet(input);
    const db=this.registry.db;
    db.exec('SAVEPOINT remove_context');
    try {
      db.prepare('INSERT OR REPLACE INTO context_tombstones VALUES (?,?)').run(document.source,now());
      db.prepare('DELETE FROM context_documents WHERE id=?').run(input.id);
      db.exec('RELEASE remove_context');
    } catch(error){db.exec('ROLLBACK TO remove_context; RELEASE remove_context');throw error}
    return { removed: true };
  }
  contextStats() {
    return { ...this.registry.db.prepare('SELECT count(*) AS documents,coalesce(sum(length(body)),0) AS characters FROM context_documents').get(),
      index: 'FTS5 trigram', shortQueries: 'LIKE fallback', pageSize: 20 };
  }
}
