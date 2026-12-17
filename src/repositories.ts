import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, rename } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import type { Management } from './management.ts';
import type { XangiClient } from './executor.ts';

export function runGit(args:string[],cwd?:string):Promise<string>{
  return new Promise((yes,no)=>{
    execFile('git',args,{cwd,timeout:180_000,maxBuffer:2*1024*1024,windowsHide:true,
      env:{...process.env,GIT_TERMINAL_PROMPT:'0',GH_PROMPT_DISABLED:'1'}},(error,stdout)=>{
      if(error)return no(new Error(`Git操作に失敗しました（${error.code??'unknown'}）。認証・接続・作業場所を確認してください。`));
      yes(stdout.trim());
    });
  });
}
async function exists(path:string){try{return await lstat(path)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error}}
async function rejectSymlinks(path:string){
  let current=parse(path).root;
  for(const segment of relative(current,path).split(/[\\/]/).filter(Boolean)){
    current=join(current,segment);const entry=await exists(current);
    if(!entry)return;
    if(entry.isSymbolicLink())throw new Error('クローン先にシンボリックリンクを使えません');
    if(!entry.isDirectory())throw new Error('クローン先の親がフォルダではありません');
  }
}
function originName(value:string){
  const match=value.trim().match(/^(?:https:\/\/github\.com\/|git@github\.com:)([^/]+\/[^/]+?)\/?$/);
  return match?.[1].replace(/\.git$/,'').toLowerCase();
}

export class RepositoryCloner {
  private store:Management;
  private client:XangiClient;
  private root:string;
  private git:typeof runGit;
  private busy=new Set<string>();
  constructor(store:Management,client:XangiClient,options:{root?:string;git?:typeof runGit}={}){
    this.store=store;this.client=client;
    this.root=resolve(options.root??process.env.REPOSITORY_ROOT??(process.platform==='win32'?'D:/github':'/workspace/github'));
    this.git=options.git??runGit;
    store.registry.db.exec(`CREATE TABLE IF NOT EXISTS repository_checkouts (
      project_id TEXT PRIMARY KEY REFERENCES worker_projects(id),repository TEXT NOT NULL UNIQUE,
      path TEXT NOT NULL UNIQUE,staging_path TEXT,status TEXT NOT NULL,workspace_id TEXT,error TEXT,updated_at TEXT NOT NULL
    )`);
  }
  recover(){this.store.registry.db.prepare("UPDATE repository_checkouts SET status='unknown' WHERE status='cloning'").run()}
  list(){return this.store.registry.db.prepare('SELECT * FROM repository_checkouts ORDER BY updated_at DESC LIMIT 100').all()}
  async clone(input:{repository:string;projectId?:string;requestId:string},turnId?:string){
    const fullName=input.repository;
    if(!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(fullName)||['.','..'].includes(fullName.split('/')[1]))throw new Error('GitHubのowner/repositoryを指定してください');
    const record=this.store.repositories(fullName).find(row=>(row.full_name as string).toLowerCase()===fullName.toLowerCase());
    if(!record)throw new Error('リポジトリ一覧を同期し、対象の正式なowner/repositoryを指定してください');
    const repository=record.full_name as string;
    if(this.busy.has(repository))throw new Error('このリポジトリはクローン中です');
    this.busy.add(repository);
    const db=this.store.registry.db;
    let projectId:string|undefined;
    try{
      if(input.projectId){
        const p=this.store.project(input.projectId);
        if(p.repository!==repository)throw new Error('プロジェクトに関連付けられたリポジトリと一致しません');
        projectId=input.projectId;
      }else{
        const linked=db.prepare('SELECT project_id FROM project_details WHERE repository=?').get(repository);
        projectId=linked?.project_id as string|undefined;
        if(!projectId){
          const created=this.store.createProject({name:repository,purpose:`${repository}のクローンと開発`,kind:'git',development:true,repository},turnId);
          if(created.project.repository!==repository)throw new Error('同名の別プロジェクトがあります。対象を確認してください');
          projectId=created.project.id as string;
        }
      }
      this.store.registry.ensureWorker(projectId,'project');
      const [owner,name]=repository.split('/');
      const destination=resolve(this.root,owner,name);
      const rel=relative(this.root,destination);
      if(rel.startsWith('..')||isAbsolute(rel))throw new Error('クローン先が保存ルートの外です');
      const saved=db.prepare('SELECT * FROM repository_checkouts WHERE repository=?').get(repository);
      if(saved?.status==='cloning')throw new Error('このリポジトリはすでにクローン中です');
      await rejectSymlinks(dirname(destination));
      await mkdir(dirname(destination),{recursive:true});
      const realParent=await realpath(dirname(destination));
      const realRoot=await realpath(this.root);
      const realRelative=relative(realRoot,realParent);
      if(realRelative.startsWith('..')||isAbsolute(realRelative))throw new Error('クローン先の実際のパスが保存ルートの外です');
      const entry=await exists(destination);
      let reused=false;
      if(entry){
        if(!entry.isDirectory()||entry.isSymbolicLink())throw new Error('既存のクローン先を上書きできません');
        const top=await this.git(['rev-parse','--show-toplevel'],destination);
        const remote=await this.git(['config','--get','remote.origin.url'],destination);
        if(await realpath(resolve(top))!==await realpath(destination)||originName(remote)!==repository.toLowerCase())throw new Error('既存フォルダのGitリポジトリが対象と一致しません');
        reused=true;
      }else{
        if(saved?.staging_path&&await exists(saved.staging_path as string))throw new Error('前回のクローンが未完了です。途中の作業フォルダを保持しています');
        const staging=join(dirname(destination),`.tatsuta-${name}-${randomUUID()}`);
        db.prepare(`INSERT INTO repository_checkouts VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(repository) DO UPDATE SET
          staging_path=excluded.staging_path,status=excluded.status,error=NULL,updated_at=excluded.updated_at`)
          .run(projectId,repository,destination,staging,'cloning',null,null,new Date().toISOString());
        // No model-authored shell commands and no credentials in URL/arguments.
        await this.git(['-c','credential.helper=','-c','credential.helper=!gh auth git-credential','clone','--',`https://github.com/${repository}.git`,staging]);
        const remote=await this.git(['config','--get','remote.origin.url'],staging);
        if(originName(remote)!==repository.toLowerCase())throw new Error('クローン結果のoriginが一致しません');
        if(await exists(destination))throw new Error('クローン中に保存先が作成されました。上書きはしません');
        await rename(staging,destination);
      }
      // The same path is shared with xangi by the optional workspace Compose file.
      const listing=await this.client.request('/api/workspaces');
      let workspace=listing.workspaces?.find((w:any)=>w.path===destination);
      if(!workspace)workspace=(await this.client.request('/api/workspaces',{name:repository,path:destination})).workspace;
      if(typeof workspace?.id!=='string'||workspace.path!==destination)throw new Error('クローン済みですがxangiの作業場所を確認できません');
      const coordinator=this.store.registry.resolve(projectId,'project').config;
      this.store.registry.setOverride(projectId,'project',{...coordinator,workspaceId:workspace.id});
      this.store.registry.ensureWorker(projectId,'implementation');
      db.prepare(`INSERT INTO repository_checkouts VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(repository) DO UPDATE SET
        staging_path=NULL,status='ready',workspace_id=excluded.workspace_id,error=NULL,updated_at=excluded.updated_at`)
        .run(projectId,repository,destination,null,'ready',workspace.id,null,new Date().toISOString());
      this.store.updateProject(projectId,{nextAction:`クローン済み：${destination}`});
      const result={projectId,repository,path:destination,workspaceId:workspace.id,reused,status:'ready',
        report:`${repository}を${reused?'既存のクローンから利用':'クローン'}しました。\n保存先：${destination}\n担当と作業場所を設定済みです。`};
      this.store.contextSave({projectId,source:`checkout:${repository}`,title:`${repository}のクローン`,body:JSON.stringify(result)},true);
      return result;
    }catch(error){
      if(projectId)db.prepare("UPDATE repository_checkouts SET status='failed',error=?,updated_at=? WHERE project_id=? AND status!='ready'")
        .run(String(error),new Date().toISOString(),projectId);
      throw error;
    }finally{this.busy.delete(repository)}
  }
}
