import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../src/server.ts';

test('managed extension entrypoint emits ready, requires auth, and exits when stdin closes',async()=>{
  const workspace=mkdtempSync(join(tmpdir(),'tatsuta-ext-'));
  const manifest=JSON.parse(readFileSync('xangi-extension.json','utf8'));
  assert.equal(manifest.schemaVersion,2);assert.equal(manifest.runtime.kind,'managed-http');
  const child=spawn(process.execPath,[manifest.entrypoint,'serve','--workspace',workspace],{env:{...process.env,XANGI_EXTENSION_AUTH_TOKEN:'test-secret',XANGI_EXTENSION_HOST_URL:'http://127.0.0.1:1',DB_PATH:join(workspace,'test.sqlite')},stdio:['pipe','pipe','pipe']});
  let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
  try {
    const ready=await new Promise<any>((resolve,reject)=>{
      let output='';const timer=setTimeout(()=>reject(Error('ready timed out '+stderr)),15000);
      child.once('exit',code=>{clearTimeout(timer);reject(Error(`exit ${code}: ${stderr}`));});
      child.stdout.on('data',chunk=>{output+=chunk;const line=output.split('\n')[0];if(output.includes('\n')){try{resolve(JSON.parse(line));clearTimeout(timer);}catch(e){reject(e);}}});
    });
    assert.equal(ready.id,manifest.id);assert.equal(ready.schemaVersion,2);assert.equal(ready.event,'ready');assert.equal(ready.workspace,workspace);assert.match(ready.baseUrl,/^http:\/\/127\.0\.0\.1:/);
    assert.equal((await fetch(ready.baseUrl+'/health')).status,401);
    assert.equal((await fetch(ready.baseUrl+'/api/settings',{headers:{Authorization:'Bearer wrong'}})).status,401);
    const headers={Authorization:'Bearer test-secret'};
    assert.equal((await(await fetch(ready.baseUrl+'/health',{headers})).json()).ready,true);
    const html=await(await fetch(ready.baseUrl+'/',{headers})).text();assert.ok(!html.includes('test-secret'));assert.match(html,/\/api\/extensions\/tatsuta\/service\/app.js/);assert.match(html,/href="\/api\/extensions\/tatsuta\/service\/manifest.webmanifest"/);
    assert.equal((await fetch(ready.baseUrl+'/api/settings',{headers})).status,200);
    assert.equal((await fetch(ready.baseUrl+'/api/browser/open',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{}'})).status,502);   // forwarded to xangi, which is not there
    const exit=once(child,'exit');child.stdin.end();assert.equal((await exit)[0],0);
  }finally{if(child.exitCode===null)child.kill();await new Promise(r=>setTimeout(r,100));rmSync(workspace,{recursive:true,force:true});}
});

test('all HTML screens and local controllers preserve the extension proxy prefix',async()=>{
  const app=createApp(':memory:','http://127.0.0.1:1',{authToken:'secret',extension:true});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base=`http://127.0.0.1:${(app.server.address() as any).port}`,headers={Authorization:'Bearer secret'};
  try{
    for(const path of ['/','/settings','/settings/main','/settings/projects','/app.js','/terminal-panel.js','/sw.js','/companion.js','/wake-engine.js','/pwa.js','/manifest.webmanifest']){
      const response=await fetch(base+path,{headers});assert.equal(response.status,200);
      const source=await response.text();assert.doesNotMatch(source.replaceAll('/api/extensions/tatsuta/service/','/scoped/'),/["'`]\/(api\/|settings|vendor|media\/|icons\/|wake\/|login|[\w-]+\.(js|css|webmanifest))/);
      if(path==='/')assert.match(response.headers.get('content-security-policy')!,/frame-ancestors 'self'/);
    }
    // xangi's ui entry allows inline code only: the entry page frames the screen from ./ and loads no files.
    const shell=await fetch(base+'/xangi-ui',{headers});assert.equal(shell.status,200);
    const html=await shell.text();assert.match(html,/<iframe src="\.\/"/);assert.doesNotMatch(html,/<script|<link|src="\//);
    const manifest=JSON.parse(readFileSync(new URL('../xangi-extension.json',import.meta.url),'utf8'));assert.equal(manifest.ui.path,'/xangi-ui');
  }finally{await new Promise<void>(r=>app.server.close(()=>r()));app.registry.db.close();}
});
