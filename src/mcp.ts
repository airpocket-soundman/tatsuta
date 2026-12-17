import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import type { Management } from './management.ts';
import type { MainTools } from './main-tools.ts';

export async function handleMcp(message: any, store: Management, tools: MainTools): Promise<any> {
  if (!message || message.jsonrpc!=='2.0' || typeof message.method!=='string') return {jsonrpc:'2.0',id:message?.id??null,error:{code:-32600,message:'Invalid Request'}};
  if (!Object.hasOwn(message,'id')) return null;
  const result=(value:unknown)=>({jsonrpc:'2.0',id:message.id,result:value});
  switch(message.method){
    case 'initialize':return result({protocolVersion:['2025-11-25','2025-06-18','2024-11-05'].includes(message.params?.protocolVersion)?message.params.protocolVersion:'2025-11-25',capabilities:{tools:{},resources:{}},serverInfo:{name:'tatsuta-main',version:'0.1.0'},instructions:'プロジェクト管理と索引検索。GitHub作成の承認はユーザー画面で行う。'});
    case 'ping':return result({});
    case 'tools/list':return result({tools:tools.list().map(({group,...tool})=>tool)});
    case 'tools/call':
      try{return result({content:[{type:'text',text:JSON.stringify(await tools.call(message.params?.name,message.params?.arguments??{}))}]})}
      catch(error){return result({isError:true,content:[{type:'text',text:String(error)}]})}
    case 'resources/list':return result({resources:store.capabilities().filter(c=>c.kind==='skill'&&c.effective).map(c=>({uri:`tatsuta://skills/${c.id}`,name:c.name,description:c.description,mimeType:'text/markdown'}))});
    case 'resources/read':{
      const skill=store.capabilities().find(c=>c.kind==='skill'&&c.effective&&`tatsuta://skills/${c.id}`===message.params?.uri);
      if(skill)return result({contents:[{uri:message.params.uri,mimeType:'text/markdown',text:skill.content}]});
      return {jsonrpc:'2.0',id:message.id,error:{code:-32002,message:'Resource not found'}};
    }
    default:return {jsonrpc:'2.0',id:message.id,error:{code:-32601,message:'Method not found'}};
  }
}

// stdio is a thin transport. The running wrapper owns SQLite and all dispatch.
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const base=process.env.TATSUTA_WRAPPER_URL??'http://127.0.0.1:3080';
  for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
    if(!line.trim())continue;
    let message:any;
    try{
      if(Buffer.byteLength(line)>1_000_000)throw Error('Message too large');
      message=JSON.parse(line);
      const response=await fetch(new URL('/api/mcp',base),{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',...(process.env.TATSUTA_AUTH_TOKEN?{Authorization:'Bearer '+process.env.TATSUTA_AUTH_TOKEN}:{})},body:line,signal:AbortSignal.timeout(60_000)});
      if(response.status===202)continue;
      if(!response.ok)throw Error(`Wrapper HTTP ${response.status}`);
      process.stdout.write(JSON.stringify(await response.json())+'\n');
    }catch(error){
      if(message && !Object.hasOwn(message,'id')){console.error(String(error));continue}
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:message?.id??null,error:{code:message?-32603:-32700,message:String(error)}})+'\n');
    }
  }
}
