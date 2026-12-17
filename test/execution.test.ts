import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { WorkerRegistry } from '../src/workers.ts';
import { Executor, XangiClient } from '../src/executor.ts';
import { createApp } from '../src/server.ts';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('server restart reattaches an acknowledged worker without creating a duplicate run',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'tatsuta-reattach-'));const path=join(dir,'state.sqlite');let posts=0;
  const backend=createServer((req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.method==='POST'){posts++;return res.end(JSON.stringify({run:{id:'unexpected'}}))}
    if(req.url==='/api/workspaces')return res.end(JSON.stringify({workspaces:[{id:'ws'}]}));
    if(req.url?.startsWith('/api/models'))return res.end(JSON.stringify({models:[{id:'model'}]}));
    res.end(JSON.stringify({run:{id:'saved-run',status:'succeeded',result:'recovered result'}}));
  });backend.listen(0,'127.0.0.1');await once(backend,'listening');
  let registry=new WorkerRegistry(path);const p=registry.createProject('recover',{backend:'codex',model:'model',workspaceId:'ws'});
  const plan=registry.plan(p.id,[{id:'work',role:'implementation',description:'work',dependsOn:[]}]);plan.status='running';plan.steps[0].status='running';plan.steps[0].runId='saved-run';registry.savePlan(plan);registry.close();
  const app=createApp(path,`http://127.0.0.1:${(backend.address() as any).port}`);
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  try{
    for(let i=0;i<100&&app.registry.getPlan(p.id,plan.id).status!=='succeeded';i++)await new Promise(r=>setTimeout(r,20));
    const restored=app.registry.getPlan(p.id,plan.id);assert.equal(restored.status,'succeeded');assert.equal(restored.steps[0].result,'recovered result');assert.equal(posts,0);
  }finally{await new Promise<void>(r=>app.server.close(()=>r()));app.registry.close();await new Promise<void>(r=>backend.close(()=>r()));rmSync(dir,{recursive:true,force:true})}
});

test('xangi contract: models, workspace, sequential dispatch and dependency results', async () => {
  const inputs: any[] = [];
  const backend = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/workspaces') return res.end(JSON.stringify({ workspaces: [{ id: 'ws' }] }));
    if (req.url?.startsWith('/api/models')) return res.end(JSON.stringify({ models: [{ id: 'model' }], supportedEfforts: ['high'] }));
    if (req.method === 'POST') {
      let raw = ''; for await (const chunk of req) raw += chunk;
      inputs.push(JSON.parse(raw));
      return res.end(JSON.stringify({ run: { id: String(inputs.length) } }));
    }
    res.end(JSON.stringify({ run: { id: req.url?.split('/').at(-1), status: 'succeeded', result: '/workspace/output.svg' } }));
  });
  backend.listen(0, '127.0.0.1'); await once(backend, 'listening');
  const registry = new WorkerRegistry();
  try {
    const project = registry.createProject('A', { backend: 'codex', model: 'model', workspaceId: 'ws', reasoning: 'high' });
    const plan = registry.plan(project.id, [
      { id: 'a', role: 'project', description: 'first', dependsOn: [] },
      { id: 'b', role: 'project', description: 'second', dependsOn: ['a'] },
    ]);
    const executor = new Executor(registry, new XangiClient(`http://127.0.0.1:${(backend.address() as any).port}`));
    const progress: string[] = [];
    await executor.run(project.id, plan.id, message=>progress.push(message));
    assert.ok(progress.includes('実行環境を確認しています'));
    assert.ok(progress.includes('AIに処理を依頼しています'));
    assert.ok(progress.includes('AIの応答を受信しました'));
    assert.equal(registry.getPlan(project.id, plan.id).status, 'succeeded');
    assert.equal(inputs.length, 2);
    assert.equal(inputs[0].backend, 'codex');
    assert.equal(inputs[0].effort, 'high');
    assert.ok(inputs[1].task.includes('/workspace/output.svg'));
    await executor.run(project.id, plan.id);
    assert.equal(inputs.length, 2);
  } finally { registry.close(); await new Promise<void>(resolve => backend.close(() => resolve())); }
});

test('lost dispatch response becomes unknown and is never automatically dispatched again', async () => {
  const registry = new WorkerRegistry();
  try {
    const p = registry.createProject('A', { backend: 'codex', model: 'model', workspaceId: 'ws' });
    const plan = registry.plan(p.id, [{ id: 'a', role: 'project', description: 'work', dependsOn: [] }]);
    let calls = 0;
    const executor = new Executor(registry, {
      validate: async () => {},
      start: async () => { calls++; throw Error('connection lost'); },
    } as any);
    await assert.rejects(executor.run(p.id, plan.id), /connection lost/);
    assert.equal(registry.getPlan(p.id, plan.id).steps[0].status, 'unknown');
    await assert.rejects(executor.run(p.id, plan.id), /不明/);
    assert.equal(calls, 1);
  } finally { registry.close(); }
});

test('HTTP settings and plans, validation failures, and cross-origin protection', async () => {
  const { server, registry } = createApp(':memory:', 'http://127.0.0.1:1');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const request = (path: string, method = 'GET', body?: unknown, headers = {}) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    assert.equal((await request('/')).status, 200);
    assert.equal((await request('/api/defaults/project', 'PUT', { backend: 'codex', model: 'model' })).status, 200);
    const p = await (await request('/api/projects', 'POST', { name: 'Test' })).json();
    assert.ok(p.id);
    assert.equal((await request('/api/projects', 'POST', { name: 'Forbidden' }, { Origin: 'https://elsewhere.example' })).status, 403);
    const r = await request(`/api/projects/${p.id}/plans`, 'POST', { steps: [{ id: 'a', role: 'project', description: 'Work', dependsOn: [] }] });
    assert.equal(r.status, 201);
    const plan = await r.json();
    assert.equal((await request(`/api/projects/${p.id}/plans/${plan.id}/run`, 'POST', {})).status, 400);
    assert.equal((await request('/api/defaults/unknown', 'PUT', { backend: 'codex', model: 'model' })).status, 400);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); registry.close(); }
});

test('recovery preserves acknowledged run IDs and marks interrupted dispatch as unknown', () => {
  const registry = new WorkerRegistry();
  try {
    const p = registry.createProject('A', { backend: 'codex', model: 'model', workspaceId: 'ws' });
    const plan = registry.plan(p.id, [
      { id: 'a', role: 'project', description: 'a', dependsOn: [] },
      { id: 'b', role: 'project', description: 'b', dependsOn: ['a'] },
    ]);
    plan.status = 'running';
    plan.steps[0].status = 'running'; plan.steps[0].runId = 'existing-run';
    plan.steps[1].status = 'dispatching';
    registry.savePlan(plan); registry.recover();
    const recovered = registry.getPlan(p.id, plan.id);
    assert.equal(recovered.status, 'paused');
    assert.equal(recovered.steps[0].runId, 'existing-run');
    assert.equal(recovered.steps[1].status, 'unknown');
  } finally { registry.close(); }
});

test('chat HTTP sends a main prompt, returns response, and MCP stdio uses the same DB',async()=>{
  let prompt='';
  const backend=createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url==='/api/workspaces')return res.end(JSON.stringify({workspaces:[{id:'ws'}]}));
    if(req.url?.startsWith('/api/models'))return res.end(JSON.stringify({models:[{id:'model'}],supportedEfforts:[]}));
    if(req.method==='POST'){let raw='';for await(const c of req)raw+=c;prompt=JSON.parse(raw).task;return res.end(JSON.stringify({run:{id:'run'}}))}
    res.end(JSON.stringify({run:{id:'run',status:'succeeded',result:JSON.stringify({message:'Tatsutaです。相談を進めましょう。',toolCalls:[]})}}));
  });
  backend.listen(0,'127.0.0.1');await once(backend,'listening');
  const {server,registry}=createApp(':memory:',`http://127.0.0.1:${(backend.address() as any).port}`);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base=`http://127.0.0.1:${(server.address() as any).port}`;
  try{
    const chatPage=await(await fetch(base)).text();
    assert.match(chatPage,/id="composer"/);assert.ok(!chatPage.includes('id="role"'));
    assert.match(await(await fetch(base+'/settings')).text(),/id="role"/);
    assert.match(await(await fetch(base+'/settings/main')).text(),/メインエージェントのMCP/);
    await fetch(base+'/api/defaults/main',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({backend:'codex',model:'model',workspaceId:'ws'})});
    const accepted=await fetch(base+'/api/chat/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:'hello',message:'こんにちは'})});
    assert.equal(accepted.status,202);
    let history:any[]=[];
    for(let i=0;i<50;i++){history=await(await fetch(base+'/api/chat/messages')).json();if(history[0]?.status==='succeeded')break;await new Promise(r=>setTimeout(r,20))}
    assert.equal(history[0].response,'Tatsutaです。相談を進めましょう。');
    assert.ok(prompt.includes('新規プロジェクト'));assert.ok(prompt.includes('context_search'));
    const child=spawn(process.execPath,[fileURLToPath(new URL('../src/mcp.ts',import.meta.url))],{env:{...process.env,TATSUTA_WRAPPER_URL:base},stdio:['pipe','pipe','pipe']});
    let output='';child.stdout.on('data',chunk=>output+=chunk);child.stderr.resume();
    child.stdin.end([
      {jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}},
      {jsonrpc:'2.0',method:'notifications/initialized'},
      {jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'context_search',arguments:{query:'こんにちは'}}},
    ].map(m=>JSON.stringify(m)).join('\n')+'\n');
    const [code]=await once(child,'exit');assert.equal(code,0);
    const messages=output.trim().split('\n').map(line=>JSON.parse(line));
    assert.equal(messages.length,2);assert.equal(messages[0].result.serverInfo.name,'tatsuta-main');
    assert.match(messages[1].result.content[0].text,/こんにちは/);
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()));registry.close();
    await new Promise<void>(resolve=>backend.close(()=>resolve()));
  }
});

test('settings offers backend choices from xangi, model efforts and workspace choices',async()=>{
  const backend=createServer((req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url==='/api/config')return res.end(JSON.stringify({allowedBackends:['codex','claude','local-llm']}));
    if(req.url?.startsWith('/api/models'))return res.end(JSON.stringify({models:[{id:'sample-model',name:'Sample Model'}],supportedEfforts:['low','high']}));
    res.end(JSON.stringify({workspaces:[{id:'work',name:'Work'}]}));
  });
  backend.listen(0,'127.0.0.1');await once(backend,'listening');
  const {server,registry}=createApp(':memory:',`http://127.0.0.1:${(backend.address() as any).port}`);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base=`http://127.0.0.1:${(server.address() as any).port}`;
  try{
    const options=await(await fetch(base+'/api/xangi/backends')).json();
    assert.equal(options.connected,true);assert.deepEqual(options.backends,['codex','claude','local-llm']);
    const models=await(await fetch(base+'/api/xangi/models?backend=codex')).json();
    assert.equal(models.models[0].id,'sample-model');assert.deepEqual(models.supportedEfforts,['low','high']);
    const ws=await(await fetch(base+'/api/xangi/workspaces')).json();assert.equal(ws.workspaces[0].id,'work');
  }finally{await new Promise<void>(r=>server.close(()=>r()));registry.close();await new Promise<void>(r=>backend.close(()=>r()))}
});

test('offline backend choices preserve configured providers without claiming availability',async()=>{
  const {server,registry}=createApp(':memory:','http://127.0.0.1:1');
  registry.setDefault('design',{backend:'custom-provider',model:'saved-model'});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const options=await(await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/xangi/backends`)).json();
    assert.equal(options.connected,false);assert.ok(options.backends.includes('custom-provider'));assert.match(options.message,/未確認/);
  }finally{await new Promise<void>(r=>server.close(()=>r()));registry.close()}
});
