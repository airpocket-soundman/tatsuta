import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,existsSync } from 'node:fs';
import { mkdir,writeFile,readFile,symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve,sep } from 'node:path';
import { WorkerRegistry } from '../src/workers.ts';
import { Management } from '../src/management.ts';
import { RepositoryCloner } from '../src/repositories.ts';
import { MainTools } from '../src/main-tools.ts';
import { GithubClient } from '../src/github.ts';

function setup(){
  const dir=mkdtempSync(join(tmpdir(),'tatsuta-clone-'));const root=join(dir,'github');
  const registry=new WorkerRegistry();registry.setDefault('main',{backend:'codex',model:'main-model',workspaceId:'default'});
  const store=new Management(registry);
  store.syncRepositories([{id:1,name:'repo',full_name:'owner/repo',html_url:'https://github.com/owner/repo',private:true,description:'',archived:false}]);
  const workspaces:any[]=[];let registrations=0;let cloneCount=0;
  const client={request:async(_path:string,body?:any)=>{if(!body)return{workspaces};registrations++;const workspace={id:'cloned',...body};workspaces.push(workspace);return{workspace}}};
  const git=async(args:string[],cwd?:string)=>{
    if(args.includes('clone')){cloneCount++;await mkdir(args.at(-1)!,{recursive:true});await writeFile(join(args.at(-1)!,'README.md'),'cloned');return''}
    if(args[0]==='rev-parse')return cwd!;
    return 'https://github.com/owner/repo.git';
  };
  const cloner=new RepositoryCloner(store,client as any,{root,git});
  return {dir,root,registry,store,cloner,client,git,counts:()=>({registrations,cloneCount}),close:()=>{
    registry.close();assert.ok(resolve(dir).startsWith(resolve(tmpdir())+sep+'tatsuta-clone-'));rmSync(dir,{recursive:true,force:true});
  }};
}

test('missing project coordinator inherits main and clone prepares project, workspace and implementation worker',async()=>{
  const s=setup();
  try{
    const result=await s.cloner.clone({repository:'owner/repo',requestId:'one'});
    assert.equal(result.status,'ready');assert.equal(result.path,join(s.root,'owner','repo'));
    assert.equal(await readFile(join(result.path,'README.md'),'utf8'),'cloned');
    const coordinator=s.registry.resolve(result.projectId,'project').config;
    assert.equal(coordinator.model,'main-model');assert.equal(coordinator.workspaceId,'cloned');
    assert.equal(s.registry.resolve(result.projectId,'implementation').config.workspaceId,'cloned');
    assert.equal(s.registry.defaults().project,undefined);
    await writeFile(join(result.path,'README.md'),'local edit');
    const reused=await s.cloner.clone({repository:'owner/repo',requestId:'two'});
    assert.equal(reused.reused,true);assert.equal(s.counts().cloneCount,1);assert.equal(s.counts().registrations,1);
    assert.equal(await readFile(join(result.path,'README.md'),'utf8'),'local edit');
  }finally{s.close()}
});

test('explicit worker models are preserved and generators are never auto-substituted',()=>{
  const s=setup();
  try{
    s.registry.setDefault('project',{backend:'claude-code',model:'coordinator-model'});
    const p=s.store.createProject({name:'Configured',purpose:'test',kind:'local',development:false}).project;
    assert.equal(s.registry.resolve(p.id as string,'project').config.model,'coordinator-model');
    s.registry.setOverride(p.id as string,'implementation',{backend:'codex',model:'implementation-model'});
    assert.equal(s.registry.ensureWorker(p.id as string,'implementation').config.model,'implementation-model');
    assert.equal(s.registry.ensureWorker(p.id as string,'design').config.model,'coordinator-model');
    assert.throws(()=>s.registry.ensureWorker(p.id as string,'video_generation'),/No model/);
  }finally{s.close()}
});

test('unrelated existing folders and traversal paths are rejected without overwriting data',async()=>{
  const s=setup();
  try{
    const destination=join(s.root,'owner','repo');await mkdir(destination,{recursive:true});await writeFile(join(destination,'keep'),'original');
    const cloner=new RepositoryCloner(s.store,s.client as any,{root:s.root,git:async(args,cwd)=>args[0]==='rev-parse'?cwd!:'https://github.com/different/repo.git'});
    await assert.rejects(cloner.clone({repository:'owner/repo',requestId:'one'}),/一致しません/);
    assert.equal(await readFile(join(destination,'keep'),'utf8'),'original');
    await assert.rejects(cloner.clone({repository:'owner/../repo',requestId:'bad'}),/owner\/repository/);
    await assert.rejects(cloner.clone({repository:'owner/..',requestId:'bad'}),/owner\/repository/);
  }finally{s.close()}
});

test('failed clone keeps staging data and never reports a final checkout',async()=>{
  const s=setup();let count=0;
  try{
    const cloner=new RepositoryCloner(s.store,s.client as any,{root:s.root,git:async args=>{
      if(args.includes('clone')){count++;await mkdir(args.at(-1)!,{recursive:true});throw Error('network failed')}
      return'';
    }});
    await assert.rejects(cloner.clone({repository:'owner/repo',requestId:'one'}),/network failed/);
    assert.equal(existsSync(join(s.root,'owner','repo')),false);
    assert.equal(cloner.list()[0].status,'failed');assert.ok(existsSync(cloner.list()[0].staging_path as string));
    await assert.rejects(cloner.clone({repository:'owner/repo',requestId:'two'}),/未完了/);assert.equal(count,1);
  }finally{s.close()}
});

test('workspace registration failure can be resumed without cloning twice',async()=>{
  const s=setup();let available=false;
  try{
    const client={request:async(path:string,body?:unknown)=>{if(!available)throw Error('workspace offline');return s.client.request(path,body)}};
    const cloner=new RepositoryCloner(s.store,client as any,{root:s.root,git:s.git});
    await assert.rejects(cloner.clone({repository:'owner/repo',requestId:'one'}),/workspace offline/);
    assert.ok(existsSync(join(s.root,'owner','repo')));available=true;
    const result=await cloner.clone({repository:'owner/repo',requestId:'two'});
    assert.equal(result.reused,true);assert.equal(result.status,'ready');assert.equal(s.counts().cloneCount,1);
  }finally{s.close()}
});

test('clone MCP calls are idempotent and do not require configuring a coordinator first',async()=>{
  const s=setup();
  try{
    const tools=new MainTools(s.store,{} as any,new GithubClient({token:'',owner:''}),s.cloner);
    const args={repository:'owner/repo',requestId:'clone'};
    const first=await tools.call('repositories_clone',args);
    const second=await tools.call('repositories_clone',args);
    assert.equal(first.path,second.path);assert.equal(s.counts().cloneCount,1);
    await assert.rejects(tools.call('repositories_clone',{...args,repository:'owner/other'}),/requestId/);
  }finally{s.close()}
});

test('symbolic links cannot redirect clones outside the configured root',async()=>{
  const s=setup();
  try{
    const outside=join(s.dir,'outside');await mkdir(outside);await mkdir(s.root);
    await symlink(outside,join(s.root,'owner'),process.platform==='win32'?'junction':'dir');
    await assert.rejects(s.cloner.clone({repository:'owner/repo',requestId:'one'}),/シンボリックリンク/);
    assert.equal(s.counts().cloneCount,0);assert.equal(existsSync(join(outside,'repo')),false);
  }finally{s.close()}
});
