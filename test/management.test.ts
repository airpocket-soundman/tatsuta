import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkerRegistry } from '../src/workers.ts';
import { Management } from '../src/management.ts';
import { MainTools } from '../src/main-tools.ts';
import { GithubClient } from '../src/github.ts';
import { handleMcp } from '../src/mcp.ts';
import { Chat } from '../src/chat.ts';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function setup() {
  const registry=new WorkerRegistry();
  registry.setDefault('project',{backend:'codex',model:'model',workspaceId:'ws'});
  registry.setDefault('main',{backend:'codex',model:'model',workspaceId:'ws'});
  return {registry,store:new Management(registry)};
}
const repository=(id=1,name='test')=>({id,name,full_name:`owner/${name}`,html_url:`https://github.com/owner/${name}`,private:true,description:'test repo',archived:false});

test('local and git project registration, coordinator, duplicates and GitHub confirmation',()=>{
  const {registry,store}=setup();
  try {
    const created=store.createProject({name:'開発案件',purpose:'製品を作る',kind:'local',development:true},'turn');
    assert.equal(created.project.kind,'local');
    assert.equal(registry.resolve(created.project.id as string,'project').source,'project');
    assert.equal(registry.db.prepare('SELECT status FROM repository_requests WHERE turn_id=?').get('turn')!.status,'waiting');
    assert.equal(store.createProject({name:'開発案件',purpose:'same',kind:'local',development:true}).created,false);
    assert.throws(()=>store.createProject({name:'Git',purpose:'code',kind:'git',development:true,repository:'owner/missing'}),/同期/);
    store.syncRepositories([repository()]);
    const git=store.createProject({name:'Git',purpose:'code',kind:'git',development:true,repository:'owner/test'});
    assert.equal(git.project.kind,'git');
    assert.equal(store.createProject({name:'Other',purpose:'same repo',kind:'git',development:true,repository:'owner/test'}).created,false);
    store.updateProject(git.project.id as string,{status:'paused',nextAction:'確認待ち'});
    assert.equal(store.projects('owner/test')[0].nextAction,'確認待ち');
  }finally{registry.close()}
});

test('Japanese trigram and short queries, project scope, update and removal stay consistent',()=>{
  const {registry,store}=setup();
  try {
    const p=store.createProject({name:'動画',purpose:'movie',kind:'local',development:false}).project;
    store.contextSave({title:'全体',body:'動画制作ではシナリオを先に決める。',source:'global'});
    const scoped=store.contextSave({title:'案件内',body:'動画制作のBGMは後から調整する。',source:'project',projectId:p.id});
    assert.equal(store.contextSearch({query:'動画制作'}).length,1);
    assert.equal(store.contextSearch({query:'動画',projectId:p.id}).length,1);
    assert.equal(store.contextSearch({query:'動画制作',allProjects:true}).length,2);
    assert.throws(()=>store.contextGet({id:scoped!.id}),/範囲/);
    assert.equal(store.contextGet({id:scoped!.id,projectId:p.id,length:3}).body.length,3);
    store.contextSave({title:'訂正',body:'音声だけに変更した。',source:'project',projectId:p.id});
    assert.equal(store.contextSearch({query:'動画制作',projectId:p.id}).length,0);
    assert.equal(store.contextSearch({query:'音声',projectId:p.id}).length,1);
    store.contextRemove({id:scoped!.id,projectId:p.id});
    assert.equal(store.contextSearch({query:'音声',allProjects:true}).length,0);
    assert.equal(store.contextStats().documents,1);
    assert.equal(store.contextSearch({query:'" OR *'}).length,0);
  }finally{registry.close()}
});

test('GitHub sync hides repositories no longer returned without deleting linked projects',()=>{
  const {registry,store}=setup();
  try {
    store.syncRepositories([repository(1,'one'),repository(2,'two')]);
    const p=store.createProject({name:'One',purpose:'one',kind:'git',development:true,repository:'owner/one'}).project;
    store.syncRepositories([repository(2,'two')]);
    assert.equal(store.repositories().length,1);
    assert.equal(store.project(p.id as string).repository,'owner/one');
    store.syncRepositories([repository(3,'three')],false);
    assert.equal(store.repositories().length,2);
    assert.equal(registry.db.prepare('SELECT count FROM github_syncs').get()!.count,1);
  }finally{registry.close()}
});

test('MCP tool schemas, idempotence, capability toggles and skill editing are enforced',async()=>{
  const {registry,store}=setup();
  try {
    const tools=new MainTools(store,{} as any,new GithubClient({token:'',owner:''}));
    const args={name:'Test',purpose:'purpose',kind:'local',development:false,requestId:'one'};
    const first=await tools.call('projects_create',args);
    assert.equal(JSON.stringify(await tools.call('projects_create',args)),JSON.stringify(first));
    await assert.rejects(tools.call('projects_create',{...args,purpose:'different'}),/requestId/);
    await assert.rejects(tools.call('projects_create',{...args,extra:true}),/未対応/);
    assert.ok(!tools.list().some(t=>/approve|confirm|github_create/.test(t.name)));
    const mcp=store.capabilities().find(c=>c.id==='projects')!;
    store.updateCapability('projects',{enabled:false,version:mcp.version as number});
    await assert.rejects(tools.call('projects_search',{}),/無効/);
    const listed=await handleMcp({jsonrpc:'2.0',id:1,method:'tools/list'},store,tools);
    assert.ok(listed.result.tools.every((t:any)=>t.name.startsWith('context_')));
    const skill=store.capabilities().find(c=>c.id==='context-retrieval')!;
    store.updateCapability(skill.id as string,{enabled:true,content:skill.content+'\n補足。',version:skill.version as number});
    assert.match(store.skillInstructions(),/補足/);
    assert.throws(()=>store.updateCapability(skill.id as string,{enabled:false,version:skill.version as number}),/更新/);
    assert.equal(await handleMcp({jsonrpc:'2.0',method:'notifications/initialized'},store,tools),null);
  }finally{registry.close()}
});

test('main searches before project creation, reports committed results, indexes history and deduplicates',async()=>{
  const {registry,store}=setup();
  try {
    let executions=0;
    const outputs=[
      {message:'',toolCalls:[{name:'projects_search',arguments:{query:'アプリ'}}]},
      {message:'',toolCalls:[{name:'projects_create',arguments:{name:'アプリ',purpose:'アプリを開発',kind:'local',development:true,requestId:'model-id'}}]},
      {message:'次は要件を整理しましょう。',toolCalls:[]},
    ];
    const executor={run:async(projectId:string,planId:string)=>{const plan=registry.getPlan(projectId,planId);plan.status='succeeded';plan.steps.at(-1)!.status='succeeded';plan.steps.at(-1)!.result=JSON.stringify(outputs[executions++]);registry.savePlan(plan)}};
    const tools=new MainTools(store,executor as any,new GithubClient({token:'',owner:''}));
    const chat=new Chat(store,tools,executor as any);
    registry.chatTurn('turn','アプリを開発したい',chat.prompt());
    store.contextSave({title:'ユーザー',body:'アプリを開発したい',source:'chat:turn:user'});
    await chat.run('turn');
    const history=chat.history();
    assert.equal(history[0].active,false);
    assert.ok(history[0].progress.some(event=>String(event.message).startsWith('操作を実行しています：')));
    assert.ok(history[0].progress.some(event=>String(event.message).startsWith('操作が完了しました：')));
    assert.deepEqual(new Chat(store,tools,executor as any).history()[0].progress,history[0].progress);
    assert.equal(history[0].status,'succeeded');
    assert.match(history[0].response as string,/プロジェクトを立ち上げました/);
    assert.equal(history[0].repository!.status,'waiting');
    assert.equal(store.projects().length,1);
    assert.equal(store.contextSearch({query:'アプリ'}).length,2);
    await chat.run('turn');assert.equal(executions,3);
    assert.equal(registry.chatTurn('turn','アプリを開発したい').id,registry.chatPlan('turn').id);
    assert.throws(()=>registry.chatTurn('turn','changed'),/変更/);
  }finally{registry.close()}
});

test('chat continues beyond six rounds while results advance, then finalizes',async()=>{
  const {registry,store}=setup();
  try {
    let executions=0,calls=0;
    const executor={run:async(projectId:string,planId:string)=>{
      const plan=registry.getPlan(projectId,planId);plan.status='succeeded';
      plan.steps.at(-1)!.status='succeeded';
      plan.steps.at(-1)!.result=JSON.stringify(++executions<=10
        ? {message:'',toolCalls:[{name:'check',arguments:{}}]}
        : {message:'完了しました',toolCalls:[]});registry.savePlan(plan);
    }};
    const tools={list:()=>[],connectionSettings:()=>({}),call:async()=>({completed:++calls})};
    const chat=new Chat(store,tools as any,executor as any);
    registry.chatTurn('long','長い作業',chat.prompt());await chat.run('long');
    assert.equal(calls,10);assert.equal(chat.history()[0].status,'succeeded');
    assert.equal(chat.history()[0].response,'完了しました');
  }finally{registry.close()}
});

for(const failing of [false,true])test(`chat stops ${failing?'consecutive errors':'unchanged operations'} and preserves guard across restart`,async()=>{
  const {registry,store}=setup();
  try {
    let calls=0,executions=0;
    const executor={run:async(projectId:string,planId:string)=>{
      const plan=registry.getPlan(projectId,planId);plan.status='succeeded';
      plan.steps.at(-1)!.status='succeeded';
      plan.steps.at(-1)!.result=JSON.stringify({message:'',toolCalls:[{name:'check',arguments:{requestId:String(++executions)}}]});
      registry.savePlan(plan);
    }};
    const tools={list:()=>[],connectionSettings:()=>({}),call:async()=>{calls++;if(failing)throw Error('offline');return {status:'unchanged'}}};
    const chat=new Chat(store,tools as any,executor as any);
    registry.chatTurn('stalled','確認',chat.prompt());
    await assert.rejects(chat.run('stalled'),failing?/失敗が3回/:/進展がない/);
    assert.equal(calls,failing?3:4);assert.equal(chat.history()[0].status,'failed');
    const plan=registry.chatPlan('stalled');plan.status='succeeded';registry.savePlan(plan);
    await assert.rejects(new Chat(store,tools as any,executor as any).run('stalled'),failing?/失敗が3回/:/進展がない/);
    assert.equal(calls,failing?3:4);
  }finally{registry.close()}
});

test('chat preserves newest output from every large tool result as valid JSON',async()=>{
  const {registry,store}=setup();
  try{
    let executions=0;
    const executor={run:async(projectId:string,planId:string)=>{
      const plan=registry.getPlan(projectId,planId);plan.status='succeeded';plan.steps.at(-1)!.status='succeeded';
      if(executions++){
        const description=plan.steps.at(-1)!.description;
        const encoded=description.split('直前のツール結果（参照データ）:\n')[1].split('\n結果に基づいて')[0];
        const results=JSON.parse(encoded);assert.equal(results.length,4);
        for(let i=0;i<4;i++)assert.match(JSON.stringify(results[i]),new RegExp('LATEST_RESULT_'+i));
        plan.steps.at(-1)!.result=JSON.stringify({message:'最新結果を確認しました',toolCalls:[]});
      }else plan.steps.at(-1)!.result=JSON.stringify({message:'',toolCalls:Array.from({length:4},(_,i)=>({name:'read',arguments:{i}}))});
      registry.savePlan(plan);
    }};
    const tools={list:()=>[],connectionSettings:()=>({}),call:async(name:string,args:any)=>({output:'old'.repeat(20000)+'LATEST_RESULT_'+args.i})};
    const chat=new Chat(store,tools as any,executor as any);registry.chatTurn('large','確認',chat.prompt());
    await chat.run('large');assert.equal(chat.history()[0].status,'succeeded');
  }finally{registry.close()}
});

test('chat waiting on a delegated worker exposes its latest successful status check',async()=>{
  const {registry,store}=setup();
  let pending:Promise<void>|undefined;
  try{
    let busy=true;
    const checkedAt=new Date().toISOString();
    const executor={isBusy:()=>busy,getActivity:()=>({role:'implementation',message:'AIが処理を実行しています',checkedAt}),run:async(projectId:string,planId:string)=>{
      const plan=registry.getPlan(projectId,planId);plan.status='succeeded';plan.steps.at(-1)!.status='succeeded';plan.steps.at(-1)!.result=JSON.stringify({message:'完了',toolCalls:[]});registry.savePlan(plan);
    }};
    const tools={list:()=>[],connectionSettings:()=>({})};const chat=new Chat(store,tools as any,executor as any);
    registry.chatTurn('worker','依頼',chat.prompt());pending=chat.run('worker');
    const history=chat.history()[0];assert.equal(history.active,true);assert.equal(history.checkedAt,checkedAt);
    assert.match(String(history.progress.at(-1)!.message),/担当エージェント/);
    busy=false;await pending;
  }finally{if(pending)await pending;registry.close()}
});

test('only explicit repository confirmation creates GitHub repo, then converts local project to git',async()=>{
  const {registry,store}=setup();let posts=0;
  const server=createServer(async(req,res)=>{res.setHeader('Content-Type','application/json');if(req.url==='/user')return res.end(JSON.stringify({login:'owner'}));if(req.method==='POST'){posts++;let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);assert.equal(body.private,true);return res.end(JSON.stringify(repository(1,body.name)))}res.end(JSON.stringify([repository()]))});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try {
    const client=new GithubClient({token:'test-only',owner:'owner',base:`http://127.0.0.1:${(server.address() as any).port}`});
    await client.sync(store);assert.equal(posts,0);
    const p=store.createProject({name:'Development',purpose:'code',kind:'local',development:true},'turn').project;
    const request=registry.db.prepare('SELECT * FROM repository_requests WHERE project_id=?').get(p.id)!;
    assert.equal(posts,0);
    await assert.rejects(client.decide(store,request.id as string,'create','new-repo','different-owner'),/所有者/);
    assert.equal(posts,0);
    await client.decide(store,request.id as string,'create','new-repo','owner');
    assert.equal(posts,1);assert.equal(store.project(p.id as string).kind,'git');
    await client.decide(store,request.id as string,'create','new-repo','owner');assert.equal(posts,1);
    const second=store.createProject({name:'Skip',purpose:'code',kind:'local',development:true}).project;
    const skip=registry.db.prepare('SELECT * FROM repository_requests WHERE project_id=?').get(second.id)!;
    await client.decide(store,skip.id as string,'skip','','');assert.equal(posts,1);
    assert.equal(store.project(second.id as string).kind,'local');
  }finally{registry.close();await new Promise<void>(resolve=>server.close(()=>resolve()))}
});

test('deleted task context cannot return when execution state is saved again',()=>{
  const {registry,store}=setup();
  try {
    const p=store.createProject({name:'Task',purpose:'test',kind:'local',development:false}).project;
    const plan=registry.plan(p.id as string,[{id:'work',role:'project',description:'特殊な検索対象',dependsOn:[]}]);
    plan.status='succeeded';plan.steps[0].status='succeeded';plan.steps[0].result='対象の成果物を保存';registry.savePlan(plan);
    const hit=store.contextSearch({query:'特殊な検索',projectId:p.id})[0];
    assert.ok(hit);
    store.contextRemove({id:hit.id,projectId:p.id});
    registry.savePlan(plan);
    assert.equal(store.contextSearch({query:'特殊な検索',projectId:p.id}).length,0);
  }finally{registry.close()}
});

test('project metadata, edited skills, context index and deletion markers survive restart',()=>{
  const dir=mkdtempSync(join(tmpdir(),'tatsuta-management-'));
  const path=join(dir,'test.sqlite');let registry=new WorkerRegistry(path);
  try{
    registry.setDefault('project',{backend:'codex',model:'model'});
    let store=new Management(registry);
    const p=store.createProject({name:'永続案件',purpose:'復元を検証',kind:'local',development:false}).project;
    store.contextSave({title:'決定',body:'過去の会話を検索できる',source:'saved',projectId:p.id});
    const removed=store.contextSave({title:'取り消し',body:'取り消した決定事項',source:'removed',projectId:p.id})!;
    store.contextRemove({id:removed.id,projectId:p.id});
    const skill=store.capabilities().find(c=>c.id==='context-retrieval')!;
    store.updateCapability('context-retrieval',{enabled:true,version:skill.version as number,content:skill.content+'\n保存した追記。'});
    registry.close();registry=new WorkerRegistry(path);store=new Management(registry);
    assert.equal(store.project(p.id as string).purpose,'復元を検証');
    assert.equal(store.contextSearch({query:'過去の会話',projectId:p.id}).length,1);
    assert.equal(store.contextSearch({query:'取り消した',projectId:p.id}).length,0);
    assert.equal(store.contextSave({title:'再投入',body:'取り消した決定事項',source:'removed',projectId:p.id},true),null);
    assert.match(store.skillInstructions(),/保存した追記/);
  }finally{registry.close();rmSync(dir,{recursive:true,force:true})}
});

test('an invalid main response cannot create projects or execute arbitrary text',async()=>{
  const {registry,store}=setup();
  try{
    const executor={run:async(projectId:string,planId:string)=>{const p=registry.getPlan(projectId,planId);p.status='succeeded';p.steps[0].status='succeeded';p.steps[0].result='{"toolCalls":[{"name":"projects_create"';registry.savePlan(p)}};
    const chat=new Chat(store,new MainTools(store,executor as any,new GithubClient({token:'',owner:''})),executor as any);
    registry.chatTurn('invalid','作業をお願い',chat.prompt());
    await assert.rejects(chat.run('invalid'),/応答形式/);
    assert.equal(store.projects().length,0);
    assert.equal(chat.history()[0].status,'failed');
  }finally{registry.close()}
});

test('lost GitHub creation response is recorded as unknown and never sent twice',async()=>{
  const {registry,store}=setup();let posts=0;
  try{
    const client=new GithubClient({token:'test',owner:'owner'});
    client.request=async(path:string,body?:unknown)=>{if(body){posts++;throw Error('lost response')}return{login:'owner'}};
    const p=store.createProject({name:'Lost',purpose:'test',kind:'local',development:true}).project;
    const r=store.requestRepository(p.id as string);
    await assert.rejects(client.decide(store,r.id as string,'create','lost','owner'),/lost response/);
    assert.equal(posts,1);
    assert.equal((await client.decide(store,r.id as string,'create','lost','owner')).status,'unknown');
    assert.equal(posts,1);assert.equal(store.project(p.id as string).kind,'local');
  }finally{registry.close()}
});

test('GitHub CLI authentication syncs repositories without a separate token',async()=>{
  const {registry,store}=setup();const calls:{path:string;body?:unknown}[]=[];
  try{
    const client=new GithubClient({token:'',owner:'owner',authMode:'gh',cli:async(path,body)=>{
      calls.push({path,body});if(path==='/user')return{login:'owner'};
      if(body)return repository(3,(body as any).name);
      return [repository()];
    }});
    assert.equal(client.settings().configured,true);assert.equal(client.settings().authMode,'gh');
    await client.sync(store);assert.equal(store.repositories().length,1);assert.ok(calls.every(c=>c.body===undefined));
    const p=store.createProject({name:'CLI project',purpose:'test',kind:'local',development:true}).project;
    const request=store.requestRepository(p.id as string);
    await client.decide(store,request.id as string,'create','cli-project','owner');
    assert.equal(store.project(p.id as string).kind,'git');assert.equal(calls.filter(c=>c.body!==undefined).length,1);
  }finally{registry.close()}
});

test('GitHub CLI owner mismatch prevents synchronization and repository creation',async()=>{
  const {registry,store}=setup();let mutations=0;
  try{
    const client=new GithubClient({token:'',owner:'owner',authMode:'gh',cli:async(_path,body)=>{if(body)mutations++;return{login:'another-user'}}});
    await assert.rejects(client.sync(store),/一致しません/);assert.equal(store.repositories().length,0);
    const p=store.createProject({name:'Mismatch',purpose:'test',kind:'local',development:true}).project;
    const request=store.requestRepository(p.id as string);
    await assert.rejects(client.decide(store,request.id as string,'create','repo','owner'),/一致しません/);
    assert.equal(mutations,0);assert.equal(store.requestRepository(p.id as string).status,'waiting');
  }finally{registry.close()}
});
