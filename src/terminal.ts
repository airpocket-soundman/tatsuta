import { randomUUID } from 'node:crypto';
import { spawn, type IPty } from 'node-pty';

type Owner = 'user' | 'agent';
type Session = {id:string;title:string; owner:Owner; version:number; pty:IPty; output:string; revision:number; exited:boolean; reason:string; seen:number;end:number;agentCursor:number;windowStart:number;windowBytes:number;exit:Promise<void>};

/** Independent PTY tabs; agent work does not require a visible viewer. */
const PRESENT_TTL_MS=10*60_000;
export class SharedTerminal {
  private sessions=new Map<string,Session>();
  private agentId?:string;
  private userId?:string;
  private presentation?:{sequence:number;requestId:string;id:string;reason:string;at:number};
  private sequence=0;
  private current(actor:Owner,id?:string){return id?this.get(id):this.sessions.get((actor==='agent'?this.agentId:this.userId)??'');}
  list(actor:Owner='agent'){
    return {tabs:[...this.sessions.values()].map(s=>({id:s.id,title:s.title,owner:s.owner,version:s.version,exited:s.exited,reason:s.reason})),selectedId:actor==='agent'?this.agentId:this.userId,...(actor==='user'?{presentation:this.pending()}: {})};
  }
  // A show request is delivered once: the first screen that opens it acknowledges it, and one
  // nobody saw within PRESENT_TTL_MS lapses (the tab itself stays and is listed as usual).
  private pending(){
    if(this.presentation&&Date.now()-this.presentation.at>PRESENT_TTL_MS)this.presentation=undefined;
    if(!this.presentation)return undefined;
    const {at,...rest}=this.presentation;return rest;
  }
  presented(requestId:unknown){
    if(typeof requestId==='string'&&this.presentation?.requestId===requestId)this.presentation=undefined;
    return {ok:true};
  }
  select(actor:Owner,id:string){const s=this.get(id);if(actor==='agent'&&s.owner!=='agent')throw Error('ユーザーからの操作権限の返却を待ってください');if(actor==='user')this.userId=id;else this.agentId=id;return this.view(actor,id);}
  show(id:string,version:number,reason=''){
    const s=this.get(id);if(s.version!==version||s.exited)throw Error('状態が変わりました。再確認してください');
    this.userId=id;this.presentation={id,requestId:randomUUID(),sequence:++this.sequence,reason:String(reason).slice(0,1000),at:Date.now()};
    return {id,shown:true};
  }
  login(reason:string,command?:string,title='ログイン'){
    if(typeof reason!=='string'||!reason.trim()||reason.length>1000)throw Error('ログインの理由を指定してください');
    if(command!==undefined&&(typeof command!=='string'||!command.trim()||command.length>8192||command.includes('\x03')))throw Error('ログインコマンドが不正です');
    const state=this.open('user',{newTab:true,title})!;const s=this.get(state.id);
    s.reason=reason;
    // Start only the supplied login command. All output is user-private from birth.
    if(command)s.pty.write(command.endsWith('\n')||command.endsWith('\r')?command:command+'\r');
    this.show(s.id,s.version,reason);
    return this.view('agent',s.id);
  }
  open(owner: Owner = 'agent', options:{newTab?:boolean;title?:string}={}) {
    const existing=this.current(owner);
    if(!options.newTab&&existing&&!existing.exited)return this.view(owner,existing.id);
    if(this.sessions.size>=12)throw Error('ターミナルは最大12タブです。不要なタブを終了してください');
    const title=options.title??(owner==='agent'?'Tatsutaの作業':'ターミナル');
    if(typeof title!=='string'||!title.trim()||title.length>100)throw Error('タブ名は1〜100文字で指定してください');
    const windows=process.platform==='win32';
    // Do not expose wrapper/GitHub API credentials to a shell.
    const env: Record<string,string> = {};
    for(const key of ['PATH','HOME','USER','USERNAME','USERPROFILE','SystemRoot','COMSPEC','TMP','TEMP','LANG'])if(process.env[key])env[key]=process.env[key]!;
    env.TERM='xterm-256color';env.LANG=env.LANG||'C.UTF-8';env.HISTFILE=windows?'NUL':'/dev/null';
    const pty=spawn(windows?'powershell.exe':'/bin/bash',windows?['-NoLogo','-NoProfile','-NoExit','-Command','if (Get-Module -ListAvailable PSReadLine) { Import-Module PSReadLine; Set-PSReadLineOption -HistorySaveStyle SaveNothing }']:['--noprofile','--norc'],{
      name:'xterm-256color',cols:100,rows:28,cwd:process.env.TERMINAL_CWD||process.env.REPOSITORY_ROOT||process.cwd(),env,
    });
    let exited!:()=>void;const exit=new Promise<void>(resolve=>{exited=resolve});
    const s:Session={id:randomUUID(),title,owner,version:1,pty,output:'',revision:0,exited:false,reason:'',seen:0,end:0,agentCursor:0,windowStart:Date.now(),windowBytes:0,exit};this.sessions.set(s.id,s);if(owner==='agent')this.agentId=s.id;else this.userId=s.id;if(!this.userId||this.sessions.get(this.userId)?.exited)this.userId=s.id;
    pty.onData(data=>{
      if(s.exited)return;
      if(Date.now()-s.windowStart>5000){s.windowStart=Date.now();s.windowBytes=0}
      s.windowBytes+=Buffer.byteLength(data);
      if(s.windowBytes>1024*1024){s.reason='出力量の上限を超えたため停止しました';s.exited=true;s.version++;s.pty.kill();return}
      s.end+=data.length;s.output=(s.output+data).slice(-100_000);s.revision++;
    });
    pty.onExit(()=>{s.exited=true;s.version++;s.revision++;exited()});
    return this.view(owner,s.id);
  }
  private get(id:string) {
    const s=this.sessions.get(id);if(!s)throw Error('ターミナルが見つかりません。接続状態を再確認してください');
    return s;
  }
  view(actor:Owner,id?:string) {
    const s=this.current(actor,id);if(!s)return null;
    if(actor==='user')s.seen=Date.now();
    const state={id:s.id,title:s.title,owner:s.owner,version:s.version,exited:s.exited,reason:s.reason};
    if(actor==='agent'){
      if(s.owner==='user')return {...state,output:'ユーザーが操作中です。入力と出力は非公開です。'};
      const plain=s.output.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
      return {...state,output:plain.slice(-8000),truncated:plain.length>8000};
    }
    return {...state,revision:s.revision,output:s.output};
  }
  read(cursor=0,actor:Owner='user',id?:string) {
    const s=this.current(actor,id);if(!s)return null;
    if(actor==='user')s.seen=Date.now();
    const state={id:s.id,title:s.title,owner:s.owner,version:s.version,exited:s.exited,reason:s.reason};
    if(actor==='agent'&&s.owner==='user')return {...state,output:'',cursor:s.end,reset:true};
    const start=s.end-s.output.length,offset=Number.isSafeInteger(cursor)?Math.max(start,Math.min(cursor,s.end)):start;
    const from=Math.max(offset,s.end-(actor==='agent'?8000:16384));
    let output=s.output.slice(from-start);
    if(actor==='agent')output=output.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
    return {...state,output,cursor:s.end,reset:cursor<start||cursor>s.end||from>offset};
  }
  agentRead(id?:string){const s=this.current('agent',id);if(!s)return null;const next=this.read(s.agentCursor,'agent',s.id)!;s.agentCursor=next.cursor;return next}
  input(body:any,actor:Owner='user'){return this.write(actor,body.id,body.version,body.data)}
  write(actor:Owner,id:string,version:number,data:string) {
    const s=this.get(id);
    if(s.exited)throw Error('ターミナルは終了しています');
    if(s.owner!==actor||s.version!==version)throw Error('操作権限が変わりました。状態を再確認してください');
    if(actor==='user'&&Date.now()-s.seen>15_000)throw Error('共有画面の接続が確認できないため入力を停止しました');
    if(typeof data!=='string'||!data.length||data.length>8192)throw Error('入力は1〜8192文字で指定してください');
    if(data.includes('\x03')&&data.length>1)throw Error('Ctrl+Cは単独で送信し、出力を確認してから次のコマンドを送ってください');
    s.pty.write(data);return {accepted:true};
  }
  control(actor:Owner|{id:string;version:number;owner:Owner;reason?:string},id?:string,version?:number,owner?:Owner,reason='') {
    if(typeof actor==='object'){const body=actor;return this.control('user',body.id,body.version,body.owner,body.reason||'')}
    const s=this.get(id!);
    if(s.version!==version||s.exited)throw Error('状態が変わりました。再確認してください');
    if(owner!=='user'&&owner!=='agent')throw Error('操作者が不正です');
    if(actor==='agent'&&(s.owner!=='agent'||owner!=='user'))throw Error('ユーザーからの操作権限の返却を待ってください');
    if(typeof reason!=='string'||reason.length>1000)throw Error('引き継ぎ理由が不正です');
    // Discard all user-mode output before making observation available again.
    s.output='';s.agentCursor=s.end;s.revision++;s.version++;s.owner=owner;s.reason=reason;
    return {...this.view(actor,s.id)!,cursor:s.end,reset:true};
  }
  resize(id:string|{id:string;version:number;cols:number;rows:number},version?:number,cols?:number,rows?:number) {
    if(typeof id==='object'){const body=id;return this.resize(body.id,body.version,body.cols,body.rows)}
    const s=this.get(id);
    if(s.version!==version)throw Error('操作権限が変わりました');
    if(!Number.isInteger(cols)||!Number.isInteger(rows)||cols<20||cols>300||rows<5||rows>100)throw Error('画面サイズが不正です');
    s.pty.resize(cols!,rows!);return {ok:true};
  }
  end(id:string,version:number,actor:Owner='user'){
    const s=this.get(id);if(s.version!==version)throw Error('状態が変わりました。再確認してください');
    if(actor==='agent'&&s.owner!=='agent')throw Error('ユーザーからの操作権限の返却を待ってください');
    if(!s.exited)s.pty.kill();this.sessions.delete(id);
    if(this.agentId===id)this.agentId=[...this.sessions.values()].find(s=>s.owner==='agent'&&!s.exited)?.id;
    if(this.userId===id)this.userId=[...this.sessions.keys()].at(-1);
    if(this.presentation?.id===id)this.presentation=undefined;
  }
  close(body?:{id:string;version:number}){
    if(body){this.end(body.id,body.version);return {ok:true};}
    for(const s of this.sessions.values())if(!s.exited)s.pty.kill();this.sessions.clear();this.agentId=undefined;this.userId=undefined;this.presentation=undefined;
  }
  dispose(){this.close()}
  async stopAgentWork(){
    await Promise.all([...this.sessions.values()].filter(s=>s.owner==='agent'&&!s.exited).map(async s=>{
      if(process.platform==='win32')s.pty.kill();else s.pty.kill('SIGHUP');let timer:ReturnType<typeof setTimeout>|undefined;
      try{await Promise.race([s.exit,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('共有ターミナルの停止を確認できません')),5000)})])}
      finally{clearTimeout(timer)}
    }));
  }
}
