import type { Management } from './management.ts';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';

export function ghApi(path: string, body?: unknown): Promise<any> {
  return new Promise((resolve,reject)=>{
    const args=['api','--hostname','github.com','--method',body===undefined?'GET':'POST',
      '-H','Accept: application/vnd.github+json','-H','X-GitHub-Api-Version: 2026-03-10',path];
    if(body!==undefined)args.push('--input','-');
    // Use gh's credential store directly; never extract or log its token.
    const child=execFile('gh',args,{timeout:30_000,maxBuffer:8*1024*1024,windowsHide:true,
      env:{...process.env,GH_PROMPT_DISABLED:'1',GH_PAGER:'cat'}},(error,stdout)=>{
      if(error)return reject(new Error('GitHub CLIで接続できません。認証ボリュームとアクセス権を確認してください。'));
      try{resolve(JSON.parse(stdout))}catch{reject(new Error('GitHub CLIの応答形式が不正です'))}
    });
    child.stdin?.on('error',()=>{});
    child.stdin?.end(body===undefined?undefined:JSON.stringify(body));
  });
}

export class GithubClient {
  private token: string;
  private owner: string;
  private ownerType: string;
  private base: string;
  private authMode: string;
  private cli: typeof ghApi;
  constructor(options: { token?: string; owner?: string; ownerType?: string; base?: string; authMode?: string; cli?: typeof ghApi } = {}) {
    this.token = options.token ?? process.env.GITHUB_TOKEN ?? '';
    this.owner = options.owner ?? process.env.GITHUB_OWNER ?? '';
    this.ownerType = options.ownerType ?? process.env.GITHUB_OWNER_TYPE ?? 'user';
    this.base = options.base ?? 'https://api.github.com';
    this.authMode = options.authMode ?? process.env.GITHUB_AUTH_MODE ?? 'token';
    this.cli = options.cli ?? ghApi;
  }
  settings() { return { configured: !!this.owner && (this.authMode==='gh'||(this.authMode==='token'&&!!this.token)), owner: this.owner, ownerType: this.ownerType, authMode: this.authMode, private: true }; }
  async status() {
    const settings=this.settings();
    if(!settings.configured)return {...settings,connected:false,error:'GitHub認証または所有者が未設定です'};
    try{
      const user=await this.request('/user');
      if(this.ownerType==='user'&&user.login?.toLowerCase()!==this.owner.toLowerCase())throw new Error('認証ユーザーと所有者が一致しません');
      if(this.ownerType==='org')await this.request(`/orgs/${encodeURIComponent(this.owner)}`);
      return {...settings,connected:true,account:user.login};
    }catch(error){return {...settings,connected:false,error:String(error)}}
  }
  async request(path: string, body?: unknown) {
    if (!this.owner) throw new Error('GitHubの所有者設定が必要です（GITHUB_OWNER）');
    if (this.authMode==='gh') return this.cli(path,body);
    if (this.authMode!=='token') throw new Error('GITHUB_AUTH_MODEはtokenまたはghを指定してください');
    if (!this.token) throw new Error('GitHub認証を設定してください（既存のGitHub CLI認証、またはGITHUB_TOKEN）');
    const response = await fetch(this.base + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2026-03-10', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`GitHubが要求を拒否しました（${response.status}）`);
    return response.json();
  }
  async verifyOwner() {
    if (this.ownerType === 'org') return;
    if (this.ownerType !== 'user') throw new Error('GITHUB_OWNER_TYPEはuserまたはorgです');
    const user = await this.request('/user');
    if (user.login?.toLowerCase() !== this.owner.toLowerCase()) throw new Error('設定した所有者とGitHubの認証ユーザーが一致しません');
  }
  async sync(store: Management) {
    await this.verifyOwner();
    const repositories: any[] = [];
    for (let page = 1; page <= 1000; page++) {
      const path = this.ownerType === 'org' ? `/orgs/${encodeURIComponent(this.owner)}/repos?type=all` : '/user/repos?affiliation=owner';
      const batch = await this.request(`${path}&per_page=100&page=${page}`);
      if (!Array.isArray(batch)) throw new Error('GitHub一覧の形式が不正です');
      repositories.push(...batch);
      if (batch.length < 100) return store.syncRepositories(repositories);
    }
    throw new Error('同期件数の上限を超えました。途中の一覧は保存していません');
  }
  async decide(store: Management, requestId: string, decision: string, name: string, owner: string) {
    const db = store.registry.db;
    const row = db.prepare('SELECT * FROM repository_requests WHERE id=?').get(requestId);
    if (!row) throw new Error('作成確認が見つかりません');
    if (!['create', 'skip'].includes(decision)) throw new Error('作成または見送りを選んでください');
    if (row.status !== 'waiting') return row;
    if (decision === 'skip') {
      db.prepare("UPDATE repository_requests SET status='declined' WHERE id=? AND status='waiting'").run(requestId);
      db.prepare('INSERT INTO repository_decisions VALUES (?,?,?,?,?,?)').run(randomUUID(),requestId,'skip','','',new Date().toISOString());
      return { ...row, status: 'declined' };
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(name) || name === '.' || name === '..') throw new Error('リポジトリ名は半角英数字・ハイフン等で指定してください');
    if (owner !== this.owner || !owner) throw new Error('確認した所有者と接続設定が一致しません');
    await this.verifyOwner();
    // Persist approval and reserve before POST. No MCP tool can invoke this method.
    const reserved = db.prepare("UPDATE repository_requests SET status='creating',name=?,owner=? WHERE id=? AND status='waiting'").run(name, owner, requestId);
    if (!reserved.changes) throw new Error('別の操作で処理済みです');
    db.prepare('INSERT INTO repository_decisions VALUES (?,?,?,?,?,?)').run(randomUUID(),requestId,'create',owner,name,new Date().toISOString());
    let acknowledged = false;
    try {
      const repo = await this.request(this.ownerType === 'org' ? `/orgs/${encodeURIComponent(this.owner)}/repos` : '/user/repos', { name, private: true, auto_init: true });
      acknowledged = true;
      if (repo.full_name?.toLowerCase() !== `${owner}/${name}`.toLowerCase() || !repo.private) throw new Error('作成結果が確認内容と一致しません');
      store.syncRepositories([repo],false);
      db.exec('SAVEPOINT link_repository');
      try {
        db.prepare("UPDATE project_details SET kind='git',repository=?,updated_at=? WHERE project_id=?").run(repo.full_name, new Date().toISOString(), row.project_id);
        db.prepare("UPDATE repository_requests SET status='created',url=? WHERE id=?").run(repo.html_url, requestId);
        db.exec('RELEASE link_repository');
      } catch (error) { db.exec('ROLLBACK TO link_repository; RELEASE link_repository'); throw error; }
      return { ...row, status: 'created', url: repo.html_url };
    } catch (error) {
      // Even an HTTP error may follow a successful external mutation. Never retry blindly.
      db.prepare("UPDATE repository_requests SET status='unknown',error=? WHERE id=?").run(acknowledged ? '作成後のDB保存または結果検証に失敗しました' : String(error), requestId);
      throw error;
    }
  }
}
