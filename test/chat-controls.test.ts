import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatQueue } from '../src/chat-queue.ts';
import { WorkerRegistry } from '../src/workers.ts';
import { Executor, XangiClient } from '../src/executor.ts';
import { createApp } from '../src/server.ts';
import { SharedTerminal } from '../src/terminal.ts';

const config={backend:'codex',model:'model',workspaceId:'ws'};
const wait=()=>new Promise(r=>setTimeout(r,20));
async function until(fn:()=>boolean){for(let i=0;i<100;i++){if(fn())return;await wait()}throw Error('condition timeout')}

test('persistent queue: chronological attachments, idempotency, edit/delete and stop hold survive reopening',()=>{
  const dir=mkdtempSync(join(tmpdir(),'tatsuta-queue-')),path=join(dir,'state.sqlite');let r=new WorkerRegistry(path);
  try{
    let q=new ChatQueue(r.db);const files=[{id:'image',name:'image.png',path:'/uploads/image.png'}];
    q.add('a','first',files);q.add('b','second',[]);q.add('a','first',files);
    assert.deepEqual(q.list().map(m=>m.id),['a','b']);assert.throws(()=>q.add('a','different',[]));
    q.edit('a','edited',files);q.remove('b');q.stop('running');r.close();r=new WorkerRegistry(path);q=new ChatQueue(r.db);
    assert.equal(q.held,true);assert.equal(q.stopped('running'),true);assert.equal(q.list()[0].message,'edited');assert.deepEqual(q.list()[0].attachments,files);
    q.sent('a');assert.equal(q.list().length,0);q.add('b','second',[]);assert.equal(q.list().length,0);
  }finally{r.close();rmSync(dir,{recursive:true,force:true})}
});

test('stop during dispatch waits for the returned Run ID, cancels it and never dispatches a dependent step',async()=>{
  const r=new WorkerRegistry();let release!:(id:string)=>void;const dispatched=new Promise<string>(resolve=>release=resolve);let cancelled='';let calls=0;
  const executor=new Executor(r,{validate:async()=>{},start:async()=>{calls++;return dispatched},cancel:async(id:string)=>{cancelled=id},get:async()=>{throw Error('should not poll')}} as any);
  try{const p=r.createProject('stop',config),plan=r.plan(p.id,[{id:'one',role:'project',description:'one',dependsOn:[]},{id:'two',role:'project',description:'two',dependsOn:['one']}]);
    const running=executor.run(p.id,plan.id);const rejected=assert.rejects(running,/停止/);await until(()=>calls===1);const stopping=executor.stopAll();release('real-run');await stopping;await rejected;
    assert.equal(cancelled,'real-run');assert.equal(calls,1);assert.equal(r.getPlan(p.id,plan.id).steps[0].status,'failed');
  }finally{r.close()}
});

test('failed remote cancellation is persisted as unknown and reported to the caller',async()=>{
  const r=new WorkerRegistry();let queried=false;
  const executor=new Executor(r,{validate:async()=>{},start:async()=> 'run',get:async()=>{queried=true;return {status:'running'}},cancel:async()=>{throw Error('remote stop unconfirmed')}} as any);
  try{const p=r.createProject('stop',config),plan=r.plan(p.id,[{id:'one',role:'project',description:'one',dependsOn:[]}]);const running=executor.run(p.id,plan.id);const rejected=assert.rejects(running,/停止/);await until(()=>queried);await assert.rejects(executor.stopAll(),/unconfirmed/);await rejected;assert.equal(r.getPlan(p.id,plan.id).steps[0].status,'unknown')}
  finally{r.close()}
});

test('chat API queues while busy, preserves attachments and holds queued messages after stop/restart',async()=>{
  const app=createApp(':memory:','http://127.0.0.1:1');const {server,registry:r,chat}=app;r.setDefault('main',config);
  // Simulate a saved paused conversation; queueing must not dispatch it.
  const first=r.chatTurn('active','working');first.status='paused';r.savePlan(first);
  r.db.prepare('INSERT INTO chat_uploads VALUES (?,?,?)').run('image','image.png','/uploads/image.png');
  server.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+(server.address() as any).port;
  const request=async(path:string,method='GET',body?:unknown)=>{const res=await fetch(base+'/api/chat/'+path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:res.status,data:await res.json() as any}};
  try{
    assert.equal((await request('messages','POST',{id:'next',message:'queued',attachments:['image']})).status,202);
    assert.equal((await request('queue')).data.messages[0].attachments[0].path,'/uploads/image.png');assert.equal(chat.history().length,1);
    assert.equal((await request('messages/active/stop','POST',{})).data.stopped,true);assert.equal(chat.history()[0].status,'stopped');assert.equal((await request('queue')).data.held,true);
    assert.equal((await request('queue/next','PUT',{message:'edited',attachments:['image']})).status,200);
    assert.equal((await request('messages/active/resume','POST',{})).status,400);await wait();assert.equal(chat.history()[0].status,'stopped');assert.equal(chat.queue.list().length,1);
    await request('queue/next','DELETE');assert.equal(chat.queue.list().length,0);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));r.close()}
});

test('shared PTY defaults to Tatsuta, preserves an explicit user owner, rejects stale input, hides private output and does not replay',async()=>{
  const t=new SharedTerminal();
  try{let state=t.open()!;assert.equal(state.owner,'agent');state=t.control({...state,owner:'user'})!;assert.equal(t.open()!.owner,'user');
    assert.throws(()=>t.input({...state,data:'echo denied\n'},'agent'),/権限/);
    t.input({...state,data:"printf 'PRIVATE_SENTINEL\\n'\n"});await until(()=>t.read()!.output.includes('PRIVATE_SENTINEL'));
    assert.equal(t.agentRead()!.output,'');const old=state;state=t.control({...state,owner:'agent'})!;
    assert.throws(()=>t.input({...old,data:'echo stale\n'}),/権限/);assert.equal(t.agentRead()!.output,'');
    t.input({...state,data:"printf 'VISIBLE_SENTINEL\\n'\n"},'agent');await until(()=>t.read()!.output.includes('VISIBLE_SENTINEL'));
    const read=t.read()!;assert.equal(t.read(read.cursor)!.output,'');const agent=t.agentRead()!;assert.ok(agent.output.includes('VISIBLE_SENTINEL'));assert.equal(t.agentRead()!.output,'');
    t.resize({...state,cols:100,rows:30});t.close(state);assert.equal(t.read(),null);
  }finally{t.dispose()}
});

test('PTY output flood is bounded and the producer is terminated instead of endlessly replaying output',async()=>{
  const t=new SharedTerminal();try{const state=t.open()!;t.read();t.input({...state,data:process.platform==='win32'?"while($true){Write-Output ('FLOOD'*1000)}\r":'yes FLOOD\n'},'agent');await until(()=>t.read()!.exited);const output=t.read()!;assert.ok(output.output.length<=16384);assert.match(output.reason,/上限/);assert.equal(t.read(output.cursor)!.output,'')}finally{t.dispose()}
});

test('remote cancellation uses the saved app session and requires confirmed process shutdown',async()=>{
  const client=new XangiClient('http://unused');const paths:any[]=[];client.request=async(path,body)=>{paths.push([path,body]);return path.includes('agent-runs')?{run:{id:'run',status:'running',appSessionId:'session'}}:{stopped:true}};
  await client.cancel('run');assert.equal(paths[1][0],'/api/sessions/session/stop');client.request=async path=>path.includes('agent-runs')?{run:{id:'run',status:'running',appSessionId:'session'}}:{stopped:false};await assert.rejects(client.cancel('run'),/確認できません/);
});

test('stopping a recovered paused plan cancels its saved remote run before marking the chat stopped',async()=>{
  const r=new WorkerRegistry();const p=r.createProject('recover',config),plan=r.plan(p.id,[{id:'one',role:'project',description:'one',dependsOn:[]}]);
  plan.status='paused';plan.steps[0].status='running';plan.steps[0].runId='saved-remote-run';r.savePlan(plan);let remote='';
  const executor=new Executor(r,{cancel:async(id:string)=>{remote=id}} as any);
  try{await executor.stopPlan(p.id,plan.id);assert.equal(remote,'saved-remote-run');assert.equal(r.getPlan(p.id,plan.id).steps[0].status,'failed')}finally{r.close()}
});

test('a dispatch whose acknowledgment was lost cannot be reported as successfully stopped',async()=>{
  const r=new WorkerRegistry();let release!:(value?:unknown)=>void;let entered=false;const blocked=new Promise(resolve=>release=resolve);
  const executor=new Executor(r,{validate:async()=>{},start:async()=>{entered=true;await blocked;throw Error('lost acknowledgment')}} as any);
  try{const p=r.createProject('unknown',config),plan=r.plan(p.id,[{id:'one',role:'project',description:'one',dependsOn:[]}]);const running=executor.run(p.id,plan.id);const rejected=assert.rejects(running,/acknowledgment/);await until(()=>entered);const stop=executor.stopAll();const stopRejected=assert.rejects(stop,/不明/);release();await rejected;await stopRejected;assert.equal(r.getPlan(p.id,plan.id).steps[0].status,'unknown')}
  finally{r.close()}
});

test('chat stop closes Tatsuta-owned PTY and its running shell job, while preserving an explicitly user-owned terminal',{skip:process.platform==='win32'},async()=>{
  const t=new SharedTerminal();
  try{const state=t.open()!;t.read();t.input({...state,data:'sleep 30 & echo CHILD_PID:$!\n'},'agent');let pid=0;
    await until(()=>{const m=t.read()!.output.match(/CHILD_PID:(\d+)/);if(m)pid=Number(m[1]);return Boolean(pid)});
    await t.stopAgentWork();assert.equal(t.read()!.exited,true);
    await until(()=>{try{return /\) Z /.test(readFileSync('/proc/'+pid+'/stat','utf8'))}catch{return true}});
    let user=t.open()!;user=t.control({...user,owner:'user'})!;await t.stopAgentWork();assert.equal(t.read()!.exited,false);assert.equal(t.read()!.owner,'user');
  }finally{t.dispose()}
});
