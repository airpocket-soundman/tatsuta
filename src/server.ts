import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { browserPaths, xangiBrowser } from './xangi-browser.ts';
import { xangiUsage } from './usage.ts';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WorkerRegistry, roles, videoProductionSteps } from './workers.ts';
import { Executor, XangiClient } from './executor.ts';
import { Management } from './management.ts';
import { GithubClient } from './github.ts';
import { MainTools } from './main-tools.ts';
import { Attachments } from './attachments.ts';
import { Chat } from './chat.ts';
import { handleMcp } from './mcp.ts';
import { RepositoryCloner } from './repositories.ts';
import { SharedTerminal } from './terminal.ts';
import { Reminders } from './reminders.ts';
import { Proactive, standardChecks } from './proactive.ts';
import { Suggestions } from './suggestions.ts';
import { MemoryExtractor, MemoryStore } from './memory.ts';
import { connectorFromEnv, GoogleLink } from './google.ts';
import { Auth } from './auth.ts';
import { Outputs } from './outputs.ts';
import { XangiSchedules } from './schedules.ts';

export function createApp(dbPath: string, xangiUrl: string, options: {authToken?:string;password?:string;extension?:boolean;memory?:boolean|{timeoutMs?:number;pollMs?:number};suggestions?:{timeoutMs?:number;pollMs?:number;clock?:()=>number}} = {}) {
  const prefix=options.extension?'/api/extensions/tatsuta/service':'';
  const render=(source:string)=>prefix?source.replace(/(["'`])\/(api|settings|assets|vendor|favicon|apple-touch-icon|terminal\.js|browser\.js)/g, '$1'+prefix+'/$2').replace(/(href=["'])\/(["'])/g,'$1'+prefix+'/$2'):source;
  const registry = new WorkerRegistry(dbPath);
  // In extension mode the host authenticates every request with its own bearer token.
  // An empty `password` asks for one on first access; only omitting it (embedding, tests) leaves login off.
  const auth=options.password!==undefined&&!options.authToken?new Auth(options.password,registry.db):undefined;
  // Reattach acknowledged runs after an update; never dispatch a second run.
  const interrupted=registry.db.prepare('SELECT body FROM worker_plans').all().map(row=>JSON.parse(row.body as string))
    .filter(plan=>plan.status==='running'&&plan.steps.some(step=>step.role!=='main'&&step.status==='running'&&step.runId)
      &&!plan.steps.some(step=>['unknown','dispatching','failed'].includes(step.status)));
  const interruptedChats=new Set(registry.chatHistory().filter(turn=>turn.status==='running'&&!turn.uncertain).map(turn=>turn.id));
  registry.recover();
  const client = new XangiClient(xangiUrl);
  const executor = new Executor(registry, client);
  const management = new Management(registry);
  registry.db.prepare("UPDATE repository_requests SET status='unknown' WHERE status='creating'").run();
  const github = new GithubClient();
  const cloner = new RepositoryCloner(management,client);
  cloner.recover();
  const terminal = new SharedTerminal();
  const reminders = new Reminders(registry.db);
  // The `google` service holds the tokens; without it (extension mode) they are kept beside the database.
  const google = new GoogleLink(process.env.GOOGLE_URL || connectorFromEnv(join(dirname(dbPath), 'google')));
  const schedules = new XangiSchedules(registry.db, client);
  const outputs = new Outputs(registry.db, xangiUrl);
  const tools = new MainTools(management, executor, github, cloner, terminal, reminders, google, schedules);
  const attachments = new Attachments(registry.db, xangiUrl);
  // Stored memories are always listed and used; `memory` turns on extraction, which costs one model call per reply.
  const memories = new MemoryStore(management);
  const extractor = options.memory ? new MemoryExtractor(management, memories, { client,
    backend: process.env.MEMORY_EXTRACTION_BACKEND, model: process.env.MEMORY_EXTRACTION_MODEL,
    reasoning: process.env.MEMORY_EXTRACTION_REASONING, ...(typeof options.memory==='object'?options.memory:{}) }) : undefined;
  const chat = new Chat(management, tools, executor, {}, { store: memories, extractor }, outputs);
  const readUsage = xangiUsage(xangiUrl);
  const suggestions = new Suggestions(management, { client, usage: readUsage, busy: () => chat.history().some(t => t.active || ['planned','running','paused','stopping','stop_failed'].includes(t.status)) || chat.queue.list().length > 0,
    backend: process.env.PROACTIVE_BACKEND || undefined, model: process.env.PROACTIVE_MODEL || undefined, ...(options.suggestions ?? {}), onChange: () => void proactive.check() });
  const proactive: Proactive = new Proactive(registry.db, standardChecks({ db: registry.db, suggestions: () => suggestions.settings().enabled ? suggestions.current() : [], turns: () => chat.history(),
    queue: () => ({ held: chat.queue.held, waiting: chat.queue.list().length }), usage: readUsage,
    mainBackend: () => (registry.defaults().main as any)?.backend, digestAt: process.env.PROACTIVE_DIGEST_TIME || undefined }));
  queueMicrotask(()=>{
    void (async()=>{for(const plan of interrupted){try{await executor.run(plan.projectId,plan.id)}catch(error){console.error('Run recovery:',String(error))}}})().catch(error=>console.error('Recovery:',String(error)));
    for (const turn of registry.chatHistory()) {
      if (!chat.queue.stopped(turn.id) && (['planned','succeeded'].includes(turn.status)||interruptedChats.has(turn.id)) && !registry.db.prepare('SELECT turn_id FROM chat_finalizations WHERE turn_id=?').get(turn.id))chat.background(turn.id);
    }
    void chat.drain().catch(error=>console.error('Queue recovery:',String(error)));
    extractor?.kick();
  });
  const server = createServer(async (req, res) => {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    try {
      if(options.authToken) {
        const expected=Buffer.from('Bearer '+options.authToken),actual=Buffer.from(req.headers.authorization||'');
        if(expected.length!==actual.length||!timingSafeEqual(expected,actual))return send(401,{error:'Unauthorized'});
      }
      const url = new URL(req.url!, 'http://localhost');
      res.setHeader('X-Content-Type-Options','nosniff');
      if(req.method==='GET'&&url.pathname==='/health')return send(200,{schemaVersion:2,id:'tatsuta',ready:true});
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(403, { error: '別サイトからの操作は許可されません' });
      if (auth && await auth.handle(req,res,url)) return;
      if (await outputs.handle(req,res,url.pathname)) return;
      if (await attachments.handle(req,res,url.pathname)) return;
      let body: any = {};
      if (req.method === 'POST' || req.method === 'PUT') {
        const chunks: Buffer[] = []; let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 1_000_000) return send(413, { error: '入力が大きすぎます' });
          chunks.push(chunk);
        }
        const raw = Buffer.concat(chunks).toString('utf8');
        body = raw ? JSON.parse(raw) : {};
      }
      if(url.pathname==='/api/browser'&&req.method==='GET'){
        const found=await xangiBrowser(xangiUrl,'read?image='+(url.searchParams.get('image')!=='false'));
        return send(found.status,found.value);
      }
      if(req.method==='POST'&&browserPaths.some(name=>url.pathname==='/api/browser/'+name)){
        const found=await xangiBrowser(xangiUrl,url.pathname.slice('/api/browser/'.length),body);
        return send(found.status,found.value);
      }
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      const vendor:Record<string,string>={
        '/vendor/xterm.js':'@xterm/xterm/lib/xterm.js','/vendor/xterm.css':'@xterm/xterm/css/xterm.css',
        '/vendor/fit.js':'@xterm/addon-fit/lib/addon-fit.js',
      };
      if(req.method==='GET'&&url.pathname==='/markdown.js'){
        res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'});
        return res.end(readFileSync(new URL('../public/markdown.js',import.meta.url),'utf8'));
      }
      if(req.method==='GET'&&(Object.hasOwn(vendor,url.pathname)||['/terminal.js','/browser.js'].includes(url.pathname))){
        res.writeHead(200,{'Content-Type':url.pathname.endsWith('.css')?'text/css':'text/javascript','Cache-Control':'no-store'});
        const controller=['/terminal.js','/browser.js'].includes(url.pathname);
        const source=readFileSync(new URL(controller?'../public'+url.pathname:'../node_modules/'+vendor[url.pathname],import.meta.url),'utf8');
        return res.end(controller?render(source):source);
      }
      if(url.pathname==='/api/terminal/tabs'&&req.method==='GET')return send(200,terminal.list('user'));
      if(url.pathname==='/api/terminal/select'&&req.method==='POST')return send(200,terminal.select('user',body.id));
      if(url.pathname==='/api/terminal'&&req.method==='GET'){
        const state=terminal.view('user',url.searchParams.get('tabId')||undefined);
        if(url.searchParams.has('cursor'))return send(200,terminal.read(state?.id===url.searchParams.get('id')&&String(state?.version)===url.searchParams.get('version')?Number(url.searchParams.get('cursor')):0,'user',state?.id));
        const unchanged=state && url.searchParams.get('id')===state.id&&url.searchParams.get('version')===String(state.version)&&url.searchParams.get('revision')===String(state.revision);
        return send(200,unchanged?{...state,output:undefined,unchanged:true}:state);
      }
      if(url.pathname==='/api/terminal/open'&&req.method==='POST')return send(200,terminal.open(body.owner==='user'?'user':'agent',{newTab:body.newTab===true,title:body.title}));
      if(url.pathname==='/api/terminal/input'&&req.method==='POST')return send(200,terminal.write('user',body.id,body.version,body.data));
      if(url.pathname==='/api/terminal/control'&&req.method==='POST')return send(200,terminal.control('user',body.id,body.version,body.owner));
      if(url.pathname==='/api/terminal/resize'&&req.method==='POST')return send(200,terminal.resize(body.id,body.version,body.cols,body.rows));
      if(url.pathname==='/api/terminal/close'&&req.method==='POST'){terminal.end(body.id,body.version);return send(200,{ok:true})}
      const icons: Record<string,string> = {'/favicon.svg':'image/svg+xml','/favicon.ico':'image/x-icon','/apple-touch-icon.png':'image/png'};
      if(req.method==='GET'&&Object.hasOwn(icons,url.pathname)){
        res.writeHead(200,{'Content-Type':icons[url.pathname],'Cache-Control':'public,max-age=3600'});
        return res.end(readFileSync(new URL('../public'+url.pathname,import.meta.url)));
      }
      if(req.method==='GET'&&['/assets/tatsuta.png','/assets/tatsuta-wave.png'].includes(url.pathname)){
        res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'public,max-age=3600'});
        return res.end(readFileSync(new URL('../public'+url.pathname,import.meta.url)));
      }
      if(url.pathname==='/api/reminders'&&req.method==='GET')return send(200,reminders.list(url.searchParams.get('all')==='true'));
      if(url.pathname==='/api/reminders'&&req.method==='POST')return send(201,reminders.create(body));
      if(url.pathname==='/api/reminders/events'&&req.method==='GET')return reminders.stream(req,res);
      if(req.method==='DELETE'&&parts.length===3&&parts[0]==='api'&&parts[1]==='reminders')
        return reminders.remove(parts[2])?send(200,{ok:true}):send(404,{error:'リマインダーが見つかりません'});
      if(url.pathname==='/api/proactive'&&req.method==='GET')return send(200,proactive.list());
      if(url.pathname==='/api/proactive/settings'&&req.method==='GET')return send(200,suggestions.state());
      if(url.pathname==='/api/proactive/settings'&&req.method==='PUT'){try{suggestions.save(body)}catch(error){return send(400,{error:(error as Error).message})}return send(200,suggestions.state())}
      if(url.pathname==='/api/proactive/suggest'&&req.method==='POST'){try{const result=await suggestions.tick(true);return send(200,{...result,...suggestions.state()})}catch(error){return send(502,{error:String(error)})}}
      if(req.method==='DELETE'&&parts.length===3&&parts[0]==='api'&&parts[1]==='proactive')
        return proactive.dismiss(Number(parts[2]))?send(200,{ok:true}):send(404,{error:'お知らせが見つかりません'});
      if(url.pathname==='/api/memories'&&req.method==='GET')return send(200,{
        memories:memories.list({query:url.searchParams.get('q')??'',kind:url.searchParams.get('kind')??''}),
        extraction:{enabled:Boolean(extractor),...(extractor?.status()??{pending:0,failed:0,lastError:''})}});
      if(req.method==='DELETE'&&parts.length===3&&parts[0]==='api'&&parts[1]==='memories')
        return memories.remove(Number(parts[2]))?send(200,{ok:true}):send(404,{error:'記憶が見つかりません'});
      if(url.pathname==='/api/chat/context'&&req.method==='GET')return send(200,chat.contextStatus());
      if(url.pathname==='/api/chat/queue'&&req.method==='GET')return send(200,{messages:chat.queue.list(),held:chat.queue.held});
      if(url.pathname==='/api/chat/queue/hold'&&req.method==='POST'){chat.queue.hold();return send(200,{ok:true})}
      if(url.pathname==='/api/chat/queue/release'&&req.method==='POST'){await chat.drain(true);return send(200,{ok:true})}
      if(parts[1]==='chat'&&parts[2]==='queue'&&parts.length===4) {
        if(req.method==='DELETE'){chat.queue.remove(parts[3]);return send(200,{ok:true})}
        if(req.method==='PUT'){chat.queue.edit(parts[3],body.message,attachments.resolve(body.attachments||[]));return send(200,{ok:true})}
      }
      if(req.method==='POST'&&parts.length===5&&parts[1]==='chat'&&parts[2]==='messages'&&parts[4]==='stop')return send(200,await chat.stop(parts[3]));
      if(parts[0]!=='api'&&!['/','/settings','/settings/main','/settings/projects'].includes(url.pathname)) return send(404,{error:'Not found'});
      if(url.pathname==='/api/google/callback'&&req.method==='GET'){
        // Redirect at once so the authorization code does not stay in the address bar.
        let outcome='connected';
        try{await google.request('callback',Object.fromEntries(['code','state','error'].map(k=>[k,url.searchParams.get(k)??''])))}
        catch{outcome='error'}
        res.writeHead(302,{Location:prefix+'/?google='+outcome,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
        return res.end();
      }
      if(url.pathname==='/api/google/status'&&req.method==='GET')return send(200,await google.request('status'));
      // `tool` is deliberately absent: mail and events are reachable only through the tools.
      if(req.method==='POST'&&parts.length===3&&parts[1]==='google'&&['client','connect','callback','disconnect'].includes(parts[2]))
        return send(200,await google.request(parts[2],body));
      if (url.pathname==='/api/mcp') {
        if(req.method!=='POST'){res.writeHead(405,{Allow:'POST'});return res.end()}
        const result=await handleMcp(body,management,tools);
        if(result===null){res.writeHead(202);return res.end()}
        return send(200,result);
      }
      if (req.method==='GET'&&url.pathname==='/api/main/capabilities') return send(200,{capabilities:management.capabilities(),tools:tools.list(),context:management.contextStats(),github:github.settings()});
      if (req.method==='PUT'&&parts.length===4&&parts[1]==='main'&&parts[2]==='capabilities') {management.updateCapability(parts[3],body);return send(200,{ok:true})}
      if(req.method==='GET'&&url.pathname==='/api/github/repositories')return send(200,{repositories:management.repositories(url.searchParams.get('query')??''),sync:registry.db.prepare('SELECT * FROM github_syncs WHERE id=1').get()??null});
      if(req.method==='POST'&&url.pathname==='/api/github/sync')return send(200,await github.sync(management));
      if(req.method==='GET'&&url.pathname==='/api/github/requests')return send(200,registry.db.prepare('SELECT r.*,p.name AS projectName FROM repository_requests r JOIN worker_projects p ON p.id=r.project_id ORDER BY r.rowid DESC LIMIT 100').all());
      if(req.method==='GET'&&url.pathname==='/api/context/search')return send(200,management.contextSearch({query:url.searchParams.get('query'),projectId:url.searchParams.get('projectId')||undefined,allProjects:url.searchParams.get('allProjects')==='true'}));
      if(req.method==='GET'&&parts.length===3&&parts[1]==='context')return send(200,management.contextGet({id:Number(parts[2]),projectId:url.searchParams.get('projectId')||undefined,allProjects:url.searchParams.get('allProjects')==='true',offset:Number(url.searchParams.get('offset')||0)}));
      if (req.method === 'GET' && ['/', '/settings','/settings/main','/settings/projects'].includes(url.pathname)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; frame-ancestors ${options.extension ? "'self'" : "'none'"}` });
        return res.end(render(readFileSync(new URL(url.pathname === '/' ? '../public/index.html' : url.pathname==='/settings' ? '../public/settings.html' : '../public/management.html', import.meta.url),'utf8')));
      }
      if (req.method === 'GET' && url.pathname === '/api/chat/messages') return send(200, chat.history());
      if (req.method === 'POST' && url.pathname === '/api/chat/messages') {
        return send(202, chat.submit(body.id,body.message,attachments.resolve(body.attachments ?? [])));
      }
      if (req.method === 'POST' && parts.length === 5 && parts[1] === 'chat' && parts[2] === 'messages' && parts[4] === 'resume') {
        const pending = chat.run(parts[3]);
        await Promise.race([pending, new Promise(resolve => setTimeout(resolve, 0))]);
        void pending.catch(error => console.error('Chat:', String(error)));
        return send(202, { id: parts[3] });
      }
      if(req.method==='POST'&&parts.length===5&&parts[1]==='chat'&&parts[2]==='messages'&&parts[4]==='repository'){
        const row=registry.db.prepare('SELECT id FROM repository_requests WHERE turn_id=?').get(parts[3]);
        if(!row)throw Error('GitHub作成確認が見つかりません');
        return send(200,await github.decide(management,row.id as string,body.decision,body.name,body.owner));
      }
      if(req.method==='POST'&&parts.length===4&&parts[1]==='github'&&parts[2]==='requests')return send(200,await github.decide(management,parts[3],body.decision,body.name,body.owner));
      if (req.method === 'GET' && url.pathname === '/api/settings') return send(200, { roles, defaults: registry.defaults() });
      if (parts[0] !== 'api') return send(404, { error: 'Not found' });
      if (url.pathname === '/api/usage' && req.method === 'GET') {
        const found = await readUsage();
        if (found) return send(200, found);
        const unknown = { fiveHour: null, sevenDay: null, fetchedAt: null, message: 'xangiから利用枠を取得できません' };
        return send(200, { claude: unknown, codex: unknown });
      }
      if (parts[1] === 'defaults' && parts.length === 3 && req.method === 'PUT') {
        registry.setDefault(parts[2] as any, body); return send(200, { ok: true });
      }
      if (url.pathname === '/api/xangi/backends' && req.method === 'GET') {
        try {
          const config = await client.request('/api/config',undefined,5000);
          if(!Array.isArray(config.allowedBackends)||!config.allowedBackends.every(id=>typeof id==='string'))throw Error('Invalid backend list');
          return send(200,{backends:config.allowedBackends,connected:true});
        } catch {
          return send(200,{backends:[...new Set(['codex','claude-code',...Object.values(registry.defaults()).map((c:any)=>c.backend)])],connected:false,
            message:'xangiに接続できません。表示中のバックエンドは候補であり、利用可否は未確認です。'});
        }
      }
      if (parts[1] === 'xangi' && parts[2] === 'workspaces' && req.method === 'GET') return send(200, await client.request('/api/workspaces',undefined,5000));
      if (parts[1] === 'xangi' && parts[2] === 'models' && req.method === 'GET') return send(200, await client.models(url.searchParams.get('backend') ?? 'codex', 5000));
      if (parts[1] === 'projects') {
        if (parts.length === 2 && req.method === 'GET') return send(200, management.projects());
        if (parts.length === 2 && req.method === 'POST') return send(201, body.kind ? management.createProject(body) : registry.createProject(body.name, body.coordinator));
        const projectId = parts[2];
        if (parts[3] === 'workers') {
          if (parts.length === 4 && req.method === 'GET') return send(200, registry.assignments(projectId));
          if (parts.length === 5 && req.method === 'PUT') { registry.setOverride(projectId, parts[4] as any, body); return send(200, { ok: true }); }
          if (parts.length === 5 && req.method === 'DELETE') { registry.clearOverride(projectId, parts[4] as any); return send(200, { ok: true }); }
        }
        if (parts[3] === 'plans') {
          if (parts.length === 4 && req.method === 'GET') return send(200, registry.listPlans(projectId));
          if (parts.length === 4 && req.method === 'POST') return send(201, registry.plan(projectId,
            body.kind === 'video_production' ? videoProductionSteps({ generatedClips: body.generatedClips === true }).map(step => ({ ...step, description: `${body.brief ?? ''}\n${step.description}` })) : body.steps));
          if (parts.length === 5 && req.method === 'GET') return send(200, registry.getPlan(projectId, parts[4]));
          if (parts.length === 6 && parts[5] === 'run' && req.method === 'POST') {
            // Await the first validation before returning; errors after dispatch remain persisted.
            const pending = executor.run(projectId, parts[4]);
            await Promise.race([pending, new Promise(resolve => setTimeout(resolve, 0))]);
            void pending.catch(error => console.error('Plan execution:', String(error)));
            return send(202, registry.getPlan(projectId, parts[4]));
          }
        }
      }
      send(404, { error: 'Not found' });
    } catch (error) { send(400, { error: error instanceof Error ? error.message : String(error) }); }
  });
  server.on('listening',()=>{google.start();reminders.start();if(process.env.PROACTIVE!=='off'){proactive.start();suggestions.start()}});
  server.on('close',()=>{google.stop();extractor?.stop();reminders.stop();proactive.stop();suggestions.stop();terminal.close();});
  return { server, auth, registry, terminal, chat, reminders, proactive, suggestions, memories, extractor };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.env.DB_PATH ?? 'data/workers.sqlite';
  mkdirSync(dirname(path), { recursive: true });
  const { server, auth } = createApp(path, process.env.XANGI_URL ?? 'http://127.0.0.1:18888', { memory: process.env.MEMORY_EXTRACTION !== 'off', password: process.env.TATSUTA_AUTH_TOKEN ?? '' });
  if (auth?.needsSetup) console.warn('No password yet: open Tatsuta and set one now. Whoever opens it first chooses the password.');
  server.listen(Number(process.env.PORT ?? 3080), process.env.HOST ?? '127.0.0.1', () => console.log('Wrapper ready'));
}
