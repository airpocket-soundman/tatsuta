import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { WorkerRegistry } from '../src/workers.ts';
import { createApp } from '../src/server.ts';

test('image-only and multiple attachments persist, reach prompt and participate in request identity', () => {
  const registry = new WorkerRegistry();
  try {
    registry.setDefault('main',{backend:'codex',model:'model',workspaceId:'ws'});
    const files=[{id:'a',name:'a.png',path:'/workspace/tmp/web-uploads/a.png'},{id:'b',name:'b.jpg',path:'/workspace/tmp/web-uploads/b.jpg'}];
    const plan=registry.chatTurn('images','','instructions',files);
    assert.match(plan.steps[0].description,/\[Attachment\] \/workspace\/tmp\/web-uploads\/a.png/);
    assert.match(plan.steps[0].description,/\[Attachment\] \/workspace\/tmp\/web-uploads\/b.jpg/);
    assert.deepEqual(registry.chatHistory()[0].attachments,files);
    assert.equal(registry.chatTurn('images','','instructions',files).id,plan.id);
    assert.throws(()=>registry.chatTurn('images','','instructions',files.slice(1)),/同じリクエストID/);
    assert.throws(()=>registry.chatTurn('empty',''),/メッセージ/);
  } finally { registry.close(); }
});

test('existing xangi multipart upload, limits, preview and receipt validation are reused',async()=>{
  let uploads=0;
  const backend=createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url==='/api/config')return res.end(JSON.stringify({uploadMaxBytes:1024,uploadAccept:'.png'}));
    if(req.url==='/api/upload'){
      uploads++;let raw='';for await(const chunk of req)raw+=chunk;
      assert.match(req.headers['content-type']!,/multipart\/form-data/);assert.match(raw,/filename="test.png"/);
      if(uploads===2){res.statusCode=400;return res.end(JSON.stringify({error:'All files rejected',rejected:[{name:'test.png',reason:'format'}]}))}
      return res.end(JSON.stringify({files:[{name:'test.png',path:'/workspace/tmp/web-uploads/test.png'}],rejected:[]}));
    }
    if(req.url==='/api/files/test.png'){res.setHeader('Content-Type','image/png');return res.end('image bytes')}
    res.statusCode=404;res.end('{}');
  });
  backend.listen(0,'127.0.0.1');await once(backend,'listening');
  const app=createApp(':memory:',`http://127.0.0.1:${(backend.address() as any).port}`);
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base=`http://127.0.0.1:${(app.server.address() as any).port}`;
  try {
    const config=await (await fetch(base+'/api/chat/upload-config')).json();assert.equal(config.uploadMaxBytes,1024);
    const form=new FormData();form.append('file',new Blob(['png'],{type:'image/png'}),'test.png');
    const response=await fetch(base+'/api/chat/uploads',{method:'POST',body:form});assert.equal(response.status,200);
    const {files}=await response.json();assert.equal(files.length,1);assert.equal(files[0].name,'test.png');assert.equal(files[0].path,undefined);
    const preview=await fetch(base+'/api/chat/uploads/'+files[0].id);assert.equal(preview.headers.get('content-type'),'image/png');assert.equal(await preview.text(),'image bytes');
    const rejected=await fetch(base+'/api/chat/uploads',{method:'POST',body:form});assert.equal(rejected.status,400);assert.equal((await rejected.json()).rejected[0].reason,'format');
    const large=await fetch(base+'/api/chat/uploads',{method:'POST',body:'x'.repeat(1025)});assert.equal(large.status,413);assert.equal(uploads,2);
    for(const attachments of [['/etc/passwd'],Array(11).fill(files[0].id)]){
      const r=await fetch(base+'/api/chat/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:'bad',message:'',attachments})});assert.equal(r.status,400);
    }
    const cross=await fetch(base+'/api/chat/uploads',{method:'POST',headers:{Origin:'https://other.example'},body:form});assert.equal(cross.status,403);
  } finally {await new Promise<void>(resolve=>app.server.close(()=>resolve()));app.registry.close();await new Promise<void>(resolve=>backend.close(()=>resolve()));}
});

test('upload receipts and chat attachment records survive reopening the database', async()=>{
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {Attachments}=await import('../src/attachments.ts');
  const dir=mkdtempSync(join(tmpdir(),'tatsuta-attachments-'));
  let registry=new WorkerRegistry(join(dir,'test.sqlite'));
  try{
    new Attachments(registry.db,'http://unused');
    registry.setDefault('main',{backend:'codex',model:'model',workspaceId:'ws'});
    registry.db.prepare('INSERT INTO chat_uploads VALUES (?,?,?)').run('image','猫.png','/workspace/tmp/web-uploads/cat.png');
    const files=new Attachments(registry.db,'http://unused').resolve(['image']);
    registry.chatTurn('persist','見てください','instructions',files);
    registry.close();registry=new WorkerRegistry(join(dir,'test.sqlite'));
    assert.deepEqual(new Attachments(registry.db,'http://unused').resolve(['image']),files);
    assert.deepEqual(registry.chatHistory()[0].attachments,files);
    assert.match(registry.chatPlan('persist').steps[0].description,/cat.png/);
  }finally{registry.close();rmSync(dir,{recursive:true,force:true})}
});

test('non-image files upload, download safely and are passed to the model as attachments',async()=>{
  const backend=createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url==='/api/config')return res.end(JSON.stringify({uploadMaxBytes:4096,uploadAccept:null}));
    if(req.url==='/api/upload'){for await(const chunk of req){}return res.end(JSON.stringify({files:[{name:'資料.txt',path:'/workspace/tmp/web-uploads/doc.txt'}]}))}
    if(req.url==='/api/files/doc.txt'){res.setHeader('Content-Type','text/html');return res.end('<script>active</script>')}
    res.statusCode=404;res.end('{}');
  });backend.listen(0,'127.0.0.1');await once(backend,'listening');
  const app=createApp(':memory:',`http://127.0.0.1:${(backend.address() as any).port}`);app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base=`http://127.0.0.1:${(app.server.address() as any).port}`;
  try{
    const form=new FormData();form.append('file',new Blob(['document'],{type:'text/plain'}),'資料.txt');
    const uploaded=await(await fetch(base+'/api/chat/uploads',{method:'POST',body:form})).json();
    const response=await fetch(base+'/api/chat/uploads/'+uploaded.files[0].id);
    assert.match(response.headers.get('content-disposition')!,/^attachment/);assert.match(response.headers.get('content-security-policy')!,/sandbox/);
    const {Attachments}=await import('../src/attachments.ts');
    const files=new Attachments(app.registry.db,'http://unused').resolve([uploaded.files[0].id]);
    app.registry.setDefault('main',{backend:'codex',model:'model',workspaceId:'ws'});
    const plan=app.registry.chatTurn('file','','instructions',files);
    assert.match(plan.steps[0].description,/\[Attachment\].*doc.txt/);
    assert.equal(app.registry.chatHistory()[0].attachments[0].name,'資料.txt');
  }finally{await new Promise<void>(r=>app.server.close(()=>r()));app.registry.close();await new Promise<void>(r=>backend.close(()=>r()))}
});
