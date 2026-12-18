import test from 'node:test';
import assert from 'node:assert/strict';
import { SharedTerminal } from '../src/terminal.ts';
import { createApp } from '../src/server.ts';
import { once } from 'node:events';

async function until(check:()=>boolean){const start=Date.now();while(!check()){if(Date.now()-start>8000)throw Error('PTY output timed out');await new Promise(r=>setTimeout(r,40))}}

test('real PTY retains state, gates input, hides user output, and rejects old ownership',async()=>{
  const terminal=new SharedTerminal();
  try{
    let state=terminal.open('agent')!;
    terminal.write('agent',state.id,state.version,process.platform==='win32'?"Write-Output ('background-'+'ready')\r":"printf 'background-%s\\n' ready\r");
    await until(()=>terminal.view('agent')!.output.includes('background-ready'));
    terminal.view('user');
    assert.throws(()=>terminal.write('user',state.id,state.version,'x'),/操作権限/);
    const command=process.platform==='win32'?"$sharedValue='kept'; Write-Output ('ready-'+'marker')\r":"sharedValue=kept; printf 'ready-%s\\n' marker\r";
    terminal.write('agent',state.id,state.version,command);
    await until(()=>terminal.view('agent')!.output.includes('ready-marker'));
    const old=state;state=terminal.control('agent',state.id,state.version,'user','認証入力をお願いします')!;
    assert.throws(()=>terminal.write('agent',old.id,old.version,'x'),/操作権限/);
    assert.throws(()=>terminal.control('agent',state.id,state.version,'agent'),/返却/);
    terminal.write('user',state.id,state.version,process.platform==='win32'?"Write-Output ('private-'+'marker')\r":"printf 'private-%s\\n' marker\r");
    await until(()=>terminal.view('user')!.output.includes('private-marker'));
    assert.ok(!terminal.view('agent')!.output.includes('private-marker'));
    await new Promise(r=>setTimeout(r,150));
    state=terminal.control('user',state.id,state.version,'agent')!;
    assert.ok(!terminal.view('agent')!.output.includes('private-marker'));
    assert.throws(()=>terminal.write('user',old.id,old.version,'x'),/操作権限/);
    terminal.write('agent',state.id,state.version,process.platform==='win32'?'Write-Output $sharedValue\r':'printf "%s\\n" "$sharedValue"\r');
    await until(()=>terminal.view('agent')!.output.includes('kept'));
    terminal.resize(state.id,state.version,80,24);
    terminal.close();assert.equal(terminal.view('user'),null);
    const fresh=terminal.open('user')!;assert.notEqual(fresh.id,old.id);
    assert.throws(()=>terminal.write('user',old.id,old.version,'x'),/見つかりません/);
  }finally{terminal.close()}
});

test('terminal HTTP and MCP share one PTY, reject foreign origins, and serve local assets',async()=>{
  const app=createApp(':memory:','http://127.0.0.1:1');app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base=`http://127.0.0.1:${(app.server.address() as any).port}`;
  const post=(path:string,body:any,origin?:string)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},body:JSON.stringify(body)});
  try{
    assert.equal((await post('/api/terminal/open',{},'https://other.example')).status,403);
    let state=await(await post('/api/terminal/open',{})).json();
    state=await(await fetch(base+'/api/terminal')).json();
    const same=await(await fetch(base+'/api/terminal?'+new URLSearchParams({id:state.id,version:String(state.version),revision:String(state.revision)}))).json();
    // A newly started shell can emit another prompt between requests.
    if(same.unchanged)assert.equal(same.output,undefined);
    assert.equal(state.owner,'agent');
    state=await(await post('/api/terminal/control',{id:state.id,version:state.version,owner:'user'})).json();
    const mcp=await(await post('/api/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'terminal_read',arguments:{}}})).json();
    assert.equal(JSON.parse(mcp.result.content[0].text).id,state.id);
    assert.equal(JSON.parse(mcp.result.content[0].text).output,'');
    assert.equal(JSON.parse(mcp.result.content[0].text).owner,'user');
    assert.equal((await post('/api/terminal/input',{id:state.id,version:state.version-1,data:'bad'})).status,400);
    for(const path of ['/vendor/xterm.js','/vendor/xterm.css','/vendor/fit.js','/terminal-panel.js'])assert.equal((await fetch(base+path)).status,200);
    await post('/api/terminal/close',{id:state.id,version:state.version});
  }finally{await new Promise<void>(r=>app.server.close(()=>r()));app.registry.close()}
});

test('agent reads newest bounded plain output after a long terminal history',async()=>{
  const terminal=new SharedTerminal();
  try{
    const state=terminal.open('agent')!;terminal.view('user');
    assert.throws(()=>terminal.write('agent',state.id,state.version,'\x03echo command\r'),/Ctrl\+C/);
    const data=process.platform==='win32'?"Write-Output ('x'*20000); Write-Output ('latest-'+'result')\r":"printf '%20000s' x; printf 'latest-%s\\n' result\r";
    terminal.write('agent',state.id,state.version,data);
    await until(()=>terminal.view('agent')!.output.includes('latest-result'));
    const agent=terminal.view('agent')!;
    assert.ok(agent.output.length<=8000);assert.ok(!agent.output.includes('\x1b['));
    assert.equal((agent as any).truncated,true);assert.equal((agent as any).revision,undefined);
    assert.ok(terminal.view('user')!.output.length>8000);
  }finally{terminal.close()}
});

test('independent hidden PTY tabs keep shell state and login creates a private presented tab without stealing agent selection',async()=>{
  const terminal=new SharedTerminal();
  const command=(value:string)=>process.platform==='win32'?`Write-Output ('${value}-'+'done')\r`:`printf '${value}-%s\\n' done\r`;
  try{
    const one=terminal.open('agent',{title:'background one'})!;
    terminal.write('agent',one.id,one.version,command('one'));
    await until(()=>terminal.view('agent',one.id)!.output.includes('one-done'));
    assert.equal(terminal.list('user').presentation,undefined);
    const two=terminal.open('agent',{newTab:true,title:'background two'})!;
    terminal.write('agent',two.id,two.version,command('two'));
    await until(()=>terminal.view('agent',two.id)!.output.includes('two-done'));
    assert.ok(!terminal.view('agent',one.id)!.output.includes('two-done'));
    terminal.select('user',one.id);assert.equal(terminal.agentRead()!.id,two.id);
    const login=terminal.login('サインインをお願いします',command('private-login'),'認証専用')!;
    assert.equal(login.owner,'user');assert.notEqual(login.id,one.id);assert.notEqual(login.id,two.id);
    assert.equal(terminal.list('user').presentation!.id,login.id);assert.equal(terminal.list('agent').presentation,undefined);
    // Acknowledging another request changes nothing; acknowledging this one ends it.
    terminal.presented('other');assert.equal(terminal.list('user').presentation!.id,login.id);
    terminal.presented(terminal.list('user').presentation!.requestId);assert.equal(terminal.list('user').presentation,undefined);
    assert.equal(terminal.agentRead()!.id,two.id);
    await until(()=>terminal.view('user',login.id)!.output.includes('private-login-done'));
    assert.equal(terminal.agentRead(login.id)!.output,'');
    assert.throws(()=>terminal.write('agent',login.id,login.version,'x'),/権限/);
    assert.throws(()=>terminal.end(login.id,login.version,'agent'),/返却/);
    const returned=terminal.control('user',login.id,login.version,'agent')!;
    assert.equal(terminal.agentRead(login.id)!.output,'');
    assert.throws(()=>terminal.write('agent',login.id,login.version,'x'),/権限/);
    terminal.write('agent',login.id,returned.version,command('returned'));
    await until(()=>terminal.view('agent',login.id)!.output.includes('returned-done'));
    terminal.end(one.id,one.version,'agent');assert.equal(terminal.list().tabs.length,2);
    assert.equal(terminal.view('agent',two.id)!.exited,false);
    terminal.control('user',login.id,returned.version,'user');
    await terminal.stopAgentWork();assert.equal(terminal.view('agent',two.id)!.exited,true);assert.equal(terminal.view('user',login.id)!.exited,false);
  }finally{terminal.close()}
});
