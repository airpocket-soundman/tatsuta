import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createApp } from '../src/server.ts';

test('terminal tabs stay hidden for work, show on request, and show a new private login tab once',async()=>{
  const app=createApp(':memory:','http://127.0.0.1:1');app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base=`http://127.0.0.1:${(app.server.address() as any).port}`;
  const browser=await chromium.launch(),page=await browser.newPage({viewport:{width:1440,height:1000}});
  const errors:string[]=[],outputReads:string[]=[];
  let trackHidden=true;
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(trackHidden&&new URL(r.url()).pathname==='/api/terminal')outputReads.push(r.url());});
  const tool=async(name:string,args={})=>{
    const response=await fetch(base+'/api/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    const result=(await response.json()).result;assert.equal(result.isError,undefined,JSON.stringify(result));return JSON.parse(result.content[0].text);
  };
  try{
    await page.goto(base+'/');
    const one=await tool('terminal_open',{title:'作業1'});
    const two=await tool('terminal_open',{newTab:true,title:'作業2'});
    await tool('terminal_write',{id:one.id,version:one.version,data:process.platform==='win32'?"Write-Output ('hidden-'+'work')\r":"printf 'hidden-%s\\n' work\r"});
    await page.waitForFunction(()=>document.querySelector('#show-terminal')!.textContent!.includes('2'));
    assert.equal(await page.locator('#terminal-pane').isVisible(),false);assert.deepEqual(outputReads,[]);
    trackHidden=false;
    await page.locator('#show-terminal').click();
    await page.getByRole('tab',{name:'作業1（Tatsuta）',exact:true}).click();
    assert.equal(app.terminal.agentRead()!.id,two.id);
    await page.locator('#terminal-hide').click();
    await page.locator('#show-browser').click();assert.equal(await page.locator('#browser-pane').isVisible(),true);
    const login=await tool('terminal_login',{title:'ログイン',reason:'認証情報をこのタブへ入力してください',command:process.platform==='win32'?"Write-Output ('login-'+'ready')":"printf 'login-%s\\n' ready"});
    await page.locator('#terminal-pane').waitFor({state:'visible'});
    await page.waitForFunction(()=>document.querySelector('#terminal-status')!.textContent!.includes('認証情報'));
    assert.equal(await page.locator('#browser-pane').isVisible(),false);
    assert.equal(app.terminal.agentRead()!.id,two.id);assert.equal(login.owner,'user');
    assert.equal((await tool('terminal_read',{id:login.id})).output,'');
    await page.screenshot({path:join(tmpdir(),'tatsuta-terminal-tabs.png')});
    await page.locator('#terminal-hide').click();
    // A metadata poll after dismissal must not reopen the same presentation.
    await page.waitForTimeout(1300);assert.equal(await page.locator('#terminal-pane').isVisible(),false);
    await tool('terminal_show',{id:one.id,version:one.version});
    await page.locator('#terminal-pane').waitFor({state:'visible'});
    await page.waitForFunction(()=>document.querySelector('#terminal-status')!.textContent!.includes('作業1'));
    await page.locator('#terminal-close').click();
    await page.waitForFunction(()=>document.querySelectorAll('#terminal-tabs [role="tab"]').length===2);
    assert.equal(app.terminal.view('agent',two.id)!.exited,false);assert.equal(app.terminal.view('user',login.id)!.exited,false);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();await new Promise<void>(r=>app.server.close(()=>r()));app.registry.close()}
});
