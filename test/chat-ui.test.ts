import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('terminal renderer and styles load before the terminal controller',()=>{
  const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.ok(html.includes('href="/vendor/xterm.css"'));
  for(const script of ['/vendor/xterm.js','/vendor/fit.js'])assert.ok(html.indexOf('src="'+script+'"')>=0&&html.indexOf('src="'+script+'"')<html.indexOf('src="/terminal.js"'));
});

test('chat accepts mixed file paste and drop, preserves text and prevents file navigation',async()=>{
  const nodes=new Map<string,any>(),listeners=new Map<string,Function>();
  function node(){return {value:'',children:[],classList:{add(){},remove(){},contains(){return false}},append(...items:any[]){this.children.push(...items)},replaceChildren(...items:any[]){this.children=items},setAttribute(){},setRangeText(text:string){this.value+=text},scrollTo(){}}}
  const document={body:{scrollHeight:0,classList:{contains:()=>false}},getElementById(id:string){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id)},createElement:node,addEventListener(name:string,fn:Function){listeners.set(name,fn)}};
  let uploads=0;
  const context=vm.createContext({document,innerHeight:800,scrollY:0,scrollTo(){},setInterval(){},requestAnimationFrame(fn:Function){fn()},crypto,FormData,Blob,console,
    fetch:async(path:string,options:any)=>{
      let data:any=path==='/api/chat/queue'?{messages:[],held:false}:[];
      if(path==='/api/chat/upload-config')data={uploadMaxBytes:4096,uploadAccept:null};
      if(path==='/api/chat/uploads'){
        const file=options.body.get('file');uploads++;data={files:[{id:String(uploads),name:file.name}],rejected:[]};
      }
      return {ok:true,json:async()=>data};
    }});
  const source=readFileSync(new URL('../public/index.html',import.meta.url),'utf8').match(/<script>([\s\S]*?)<\/script>/)![1];
  vm.runInContext(source,context);await new Promise(r=>setImmediate(r));
  const textFile=new File(['hello'],'report.txt',{type:'text/plain'});
  let prevented=false;
  nodes.get('message').onpaste({preventDefault(){prevented=true},clipboardData:{items:[{kind:'file',type:'text/plain',getAsFile:()=>textFile}],getData:()=> '本文'}});
  await vm.runInContext('uploads',context);
  assert.equal(prevented,true);assert.equal(nodes.get('message').value,'本文');assert.equal(uploads,1);
  prevented=false;
  listeners.get('drop')!({preventDefault(){prevented=true},dataTransfer:{types:['Files'],files:[new File(['png'],'image.png',{type:'image/png'}),textFile]}});
  await vm.runInContext('uploads',context);
  assert.equal(prevented,true);assert.equal(uploads,3);
  assert.equal(vm.runInContext('files.length',context),3);
  assert.equal(nodes.get('previews').children.length,3);
  const remove=nodes.get('previews').children[0].children.at(-1);remove.onclick();
  assert.equal(vm.runInContext('files.length',context),2);
  prevented=false;
  nodes.get('message').onpaste({preventDefault(){prevented=true},clipboardData:{items:[{kind:'string',type:'text/plain'}]}});
  assert.equal(prevented,false);
});
