// The shared Chromium. The person (Tatsuta's screen) and Tatsuta's AI (browser_* tools) use the same
// browser and hand its controls to each other. While the person holds them, the AI sees no page
// content. Chromium runs where TATSUTA_BROWSER_WS_ENDPOINT points (a Playwright server, e.g. a separate
// container), or is launched locally when it is installed (npm run browser:install).
import { randomUUID } from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

export type Actor = 'user' | 'agent';
type Pointer = {x:number;y:number} | null;
// Saved sign-ins (cookies, localStorage, IndexedDB), encrypted at rest. There is no export API:
// they stay on the server, outside tool responses.
class LoginStore {
  private directory: string;
  constructor(directory: string) { this.directory = directory; }
  private async key() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const file = join(this.directory, 'key');
    try { return await readFile(file); } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
    const key = randomBytes(32);
    try { await writeFile(file, key, { mode: 0o600, flag: 'wx' }); return key; }
    catch (error: any) { if (error.code !== 'EEXIST') throw error; return readFile(file); }
  }
  async load() {
    let data: Buffer;
    try { data = await readFile(join(this.directory, 'state')); }
    catch (error: any) { if (error.code === 'ENOENT') return undefined; throw Error('保存済みログイン状態を読み込めません'); }
    try {
      const decipher = createDecipheriv('aes-256-gcm', await this.key(), data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'));
    } catch { throw Error('保存済みログイン状態を復元できません。保存したログインを削除してください'); }
  }
  async save(state: unknown) {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', await this.key(), iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(state)), cipher.final()]);
    const file = join(this.directory, 'state');
    await writeFile(file + '.tmp', Buffer.concat([iv, cipher.getAuthTag(), ciphertext]), { mode: 0o600 });
    await rename(file + '.tmp', file);
  }
  async clear() { await rm(join(this.directory, 'state'), { force: true }); }
}

/** A shared context; saved authentication is never part of the agent API. */
export class SharedBrowser {
  private readonly wsEndpoint?: string;
  private readonly loginStore?: LoginStore;
  private saveTimer?: ReturnType<typeof setInterval>;
  private saveFailed = false;
  constructor(options: { wsEndpoint?: string; loginDirectory?: string } = {}) {
    this.wsEndpoint = options.wsEndpoint;
    if (options.loginDirectory) this.loginStore = new LoginStore(options.loginDirectory);
    if (this.wsEndpoint) {
      const url = new URL(this.wsEndpoint);
      if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password) throw Error('Invalid browser WebSocket endpoint');
    }
  }
  private browser?: Browser;
  private context?: BrowserContext;
  private tabs=new Map<string,{page:Page;title:string;pointers:Record<Actor,Pointer>}>();
  private activeTabId='';
  private get page(){return this.tabs.get(this.activeTabId)?.page;}
  private get pointers(){return this.tabs.get(this.activeTabId)?.pointers??{user:null,agent:null};}
  private id = '';
  private version = 0;
  private owner: Actor = 'user';
  private reason = '';
  private pending: Promise<unknown> = Promise.resolve();
  private async saveLogin() {
    if(!this.loginStore||!this.context)return;
    try { await this.loginStore.save(await this.context.storageState({indexedDB:true}));this.saveFailed=false; }
    catch { this.saveFailed=true;throw Error('ログイン状態の保存に失敗しました'); }
  }
  async forgetLogin(actor:Actor) {
    return this.serial(async()=>{
      if(actor!=='user')throw Error('ユーザーだけが保存状態を削除できます');
      if(this.context&&this.owner!=='user')throw Error('自分で操作に戻してから削除してください');
      await this.dispose(false);await this.loginStore?.clear();this.saveFailed=false;return {ok:true};
    });
  }
  // Serialize actions, snapshots and handoffs so no old operation crosses a handoff.
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.pending.then(fn); this.pending = task.catch(() => {}); return task;
  }
  private registerPage(page:Page) {
    if([...this.tabs.values()].some(tab=>tab.page===page))return;
    if(this.tabs.size>=20){void page.close().catch(()=>{});return;}
    const tabId=randomUUID();
    this.tabs.set(tabId,{page,title:'',pointers:{user:null,agent:null}});
    if(!this.activeTabId)this.activeTabId=tabId;
    this.version++;
    page.setDefaultTimeout(5000);
    page.on('dialog',dialog=>void dialog.dismiss().catch(()=>{}));
    page.on('close',()=>{
      if(!this.tabs.delete(tabId))return;
      if(this.activeTabId===tabId)this.activeTabId=[...this.tabs.keys()].at(-1)??'';
      this.version++;
    });
  }
  private async selectTab(tabId:string) {
    const tab=this.tabs.get(tabId);
    if(!tab||tab.page.isClosed())throw Error('タブが見つかりません。再取得してください');
    this.activeTabId=tabId;this.version++;
    await tab.page.bringToFront();
    await this.restorePointer(this.owner);
  }
  private vp={width:1280,height:800,mobile:false};
  private viewportFrom(v:unknown) {
    const o=v as {mobile?:unknown;width?:unknown;height?:unknown}|undefined;
    if(!o||typeof o!=='object')return undefined;
    const n=(x:unknown,lo:number,hi:number)=>typeof x==='number'&&Number.isFinite(x)?Math.min(hi,Math.max(lo,Math.round(x))):undefined;
    const width=n(o.width,240,1920),height=n(o.height,240,1920);
    return width&&height?{width,height,mobile:o.mobile===true}:undefined;
  }
  async open(actor: Actor = 'user', initialOwner: Actor = 'agent', viewport?: unknown) {
    return this.serial(async () => {
      const requested=this.viewportFrom(viewport);
      if(requested&&!this.context)this.vp=requested;
      if(!this.context) {
        const saved=await this.loginStore?.load();
        const env: Record<string,string> = {};
        for (const key of ['PATH','HOME','USERPROFILE','SystemRoot','TMP','TEMP','LANG','DISPLAY']) if(process.env[key])env[key]=process.env[key]!;
        const browser=await (this.wsEndpoint ? chromium.connect(this.wsEndpoint, { timeout: 15000 }) : chromium.launch({headless:true,env})).catch((error:Error)=>{
          throw Error('共有ブラウザを起動できません。TATSUTA_BROWSER_WS_ENDPOINTでブラウザエンジンを指定するか、npm run browser:install でChromiumを用意してください（'+error.message.split('\n')[0].slice(0,200)+'）');
        });this.browser=browser;
        try {
          this.context=await browser.newContext({viewport:{width:this.vp.width,height:this.vp.height},...(this.vp.mobile?{isMobile:true,hasTouch:true}:{}),acceptDownloads:false,serviceWorkers:'block',storageState:saved});
          if(!this.context)throw Error('Chrome context is unavailable');
          this.id=randomUUID();this.version++;this.owner=initialOwner;this.reason='';this.tabs.clear();this.activeTabId='';
          this.context.on('page',page=>this.registerPage(page));
          browser.on('disconnected',()=>{if(this.browser===browser){this.browser=undefined;this.context=undefined;this.tabs.clear();this.activeTabId='';this.version++;}});
          for(const page of this.context.pages()){await page.setViewportSize({width:this.vp.width,height:this.vp.height});this.registerPage(page);}
          if(!this.page)await this.context.newPage();
          if(this.loginStore&&!this.saveTimer){this.saveTimer=setInterval(()=>{void this.serial(()=>this.saveLogin()).catch(()=>{});},15000);this.saveTimer.unref?.();}
        }catch(error){await browser.close();this.context=undefined;throw error;}
      }else{
        // Already running: a differently sized client (phone vs desktop) resizes the existing pages.
        if(requested&&(requested.width!==this.vp.width||requested.height!==this.vp.height)){
          this.vp={...this.vp,width:requested.width,height:requested.height};this.version++;
          for(const tab of this.tabs.values())await tab.page.setViewportSize({width:this.vp.width,height:this.vp.height}).catch(()=>{});
        }
        if(!this.page)await this.context.newPage();
      }
      return this.state(actor);
    });
  }
  private state(actor: Actor) {
    if(!this.page || this.page.isClosed())return null;
    const state={id:this.id,version:this.version,owner:this.owner,reason:this.reason,width:this.vp.width,height:this.vp.height,mobile:this.vp.mobile,pointers:structuredClone(actor==='user'?this.pointers:{agent:this.pointers.agent})};
    const url=(value:string)=>{if(actor==='user')return value;try{const u=new URL(value);return u.origin==='null'?value:u.origin+u.pathname;}catch{return '';}};
    return actor==='agent'&&this.owner==='user'?{...state,private:true}:{...state,...(actor==='user'?{loginPersistence:!!this.loginStore,loginSaveFailed:this.saveFailed}:{}),activeTabId:this.activeTabId,tabs:[...this.tabs].map(([id,tab])=>({id,title:tab.title,url:url(tab.page.url()),active:id===this.activeTabId})),url:url(this.page.url())};
  }
  private check(actor:Actor,id:string,version:number) {
    if(!this.page||this.page.isClosed()||id!==this.id||version!==this.version)throw Error('ブラウザの状態が変わりました。再取得してください');
    if(this.owner!==actor)throw Error('ブラウザの操作権限がありません');
    return this.page;
  }
  private position(x:unknown,y:unknown) {
    if(typeof x!=='number'||typeof y!=='number'||!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>=this.vp.width||y<0||y>=this.vp.height)throw Error('座標が不正です');
    return {x,y};
  }
  private async restorePointer(actor:Actor) {
    const pointer=this.pointers[actor];
    await this.page!.mouse.move(pointer?.x??-1,pointer?.y??-1);
  }
  async pointer(actor:Actor,id:string,version:number,x:unknown,y:unknown) {
    return this.serial(async()=>{

      if(!this.page||this.page.isClosed()||id!==this.id||version!==this.version)throw Error('ブラウザの状態が変わりました');
      if(actor==='agent')this.check(actor,id,version);
      const pointer=this.position(x,y);
      // An observing user may move their marker, but must not alter page hover.
      if(this.owner===actor)await this.page.mouse.move(pointer.x,pointer.y);
      this.pointers[actor]=pointer;
      return this.state(actor);
    });
  }
  private async pageContent(page:Page) {
    let text='';
    const elements:{tag:string;label:string;x:number;y:number;visible:boolean}[]=[];
    for(const frame of page.frames()) {
      if(text.length<12000){
        const content=await frame.evaluate(()=>document.body?.innerText||'').catch(()=>'');
        if(content)text=(text+'\n'+content).trim().slice(0,12000);
      }
      if(elements.length>=150)continue;
      let origin={x:0,y:0,scaleX:1,scaleY:1};
      if(frame!==page.mainFrame()){
        const container=await frame.frameElement().catch(()=>null);if(!container)continue;
        try{
          const box=await container.boundingBox();if(!box)continue;
          const size=await container.evaluate(node=>({width:(node as HTMLElement).offsetWidth,height:(node as HTMLElement).offsetHeight,left:node.clientLeft,top:node.clientTop}));
          const scaleX=box.width/(size.width||box.width),scaleY=box.height/(size.height||box.height);
          origin={x:box.x+size.left*scaleX,y:box.y+size.top*scaleY,scaleX,scaleY};
        }catch{continue;}finally{await container.dispose();}
      }
      const local=await frame.locator('a,button,input,textarea,select,[role="button"]').evaluateAll(nodes=>nodes.slice(0,1500).map(node=>{
        const r=node.getBoundingClientRect(),el=node as HTMLElement;
        return {tag:node.tagName,label:(node.getAttribute('aria-label')||node.getAttribute('placeholder')||el.innerText||'').slice(0,160),x:r.x+r.width/2,y:r.y+r.height/2,visible:r.width>0&&r.height>0&&r.y<innerHeight&&r.bottom>0&&r.x<innerWidth&&r.right>0};
      }).filter(el=>el.visible).slice(0,150)).catch(()=>[]);
      for(const item of local){
        const x=Math.round(origin.x+item.x*origin.scaleX),y=Math.round(origin.y+item.y*origin.scaleY);
        if(x>=0&&x<this.vp.width&&y>=0&&y<this.vp.height)elements.push({...item,x,y});
        if(elements.length>=150)break;
      }
    }
    return {text,elements};
  }
  async read(actor:Actor, options: {image?:boolean;have?:string} = {}) {
    return this.serial(async()=>{

      const initial=this.state(actor);if(!initial||('private' in initial))return initial;
      await Promise.all([...this.tabs.values()].map(async tab=>{tab.title=await tab.page.title().catch(()=>'');}));
      const state=this.state(actor);if(!state||('private' in state))return state;
      const page=this.page!;
      const title=await page.title();
      // Where the page is scrolled to: the screen draws its own scrollbar (headless Chromium hides it).
      const scroll=await page.evaluate(()=>{const e=document.scrollingElement||document.documentElement;return {y:Math.round(e.scrollTop),height:e.scrollHeight,viewport:innerHeight};}).catch(()=>undefined);
      const content=actor==='agent'?await this.pageContent(page):undefined;
      const text=content?.text,elements=content?.elements;
      // The screen says which picture it already has; an unchanged picture is not sent again.
      const shot=actor==='user'&&options.image!==false?await page.screenshot({type:'jpeg',quality:50,timeout:5000}):undefined;
      const frame=shot&&createHash('sha1').update(shot).digest('base64url').slice(0,16);
      const image=shot&&frame!==options.have?shot.toString('base64'):undefined;
      return {...state,title,scroll,text,elements,...(frame?{frame}:{}),...(image?{image}:frame?{unchanged:true}:{})};
    });
  }
  async control(actor:Actor,id:string,version:number,owner:Actor,reason='') {
    return this.serial(async()=>{
      // The user can always take control; the agent can only yield its own session.
      if(actor==='user') {if(!this.page||id!==this.id||version!==this.version)throw Error('ブラウザの状態が変わりました');}
      else {this.check(actor,id,version);if(owner!=='user')throw Error('ユーザーへの引き渡しだけが可能です');}
      if(!['user','agent'].includes(owner))throw Error('操作権限が不正です');
      if(owner==='agent')await this.saveLogin();
      if(owner==='user'&&this.owner==='agent')await Promise.all([...this.tabs.values()].map(tab=>tab.page.evaluate(()=>window.stop()).catch(()=>{})));
      await this.restorePointer(owner);
      this.owner=owner;this.reason=String(reason).slice(0,1000);this.version++;
      return this.state(actor);
    });
  }
  async action(actor:Actor,args:any) {
    return this.serial(async()=>{

      const page=this.check(actor,args.id,args.version);
      if(args.tabId!==undefined&&args.action!=='switch_tab'&&args.action!=='close_tab'&&args.tabId!==this.activeTabId)throw Error('操作対象のタブが変わりました');
      const number=(v:unknown,min:number,max:number)=>{if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max)throw Error('座標が不正です');return v};
      const navigationUrl=()=>{
        if(typeof args.url!=='string'||args.url.length>8000)throw Error('URLが不正です');
        const url=new URL(args.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('HTTP/HTTPSのURLを指定してください');
        return url.href;
      };
      switch(args.action) {
        case 'new_tab': {
          const url=args.url===undefined?undefined:navigationUrl();
          if(this.tabs.size>=20)throw Error('タブは最大20件です');
          const next=await this.context!.newPage();
          const tabId=[...this.tabs].find(([,tab])=>tab.page===next)![0];
          await this.selectTab(tabId);
          if(url)await next.goto(url,{waitUntil:'domcontentloaded',timeout:15000});break;
        }
        case 'switch_tab':await this.selectTab(args.tabId);break;
        case 'close_tab': {
          const tabId=args.tabId??this.activeTabId,tab=this.tabs.get(tabId);
          if(!tab)throw Error('タブが見つかりません。再取得してください');
          await tab.page.close();
          if(!this.page)await this.context!.newPage();
          await this.selectTab(this.activeTabId);break;
        }
        case 'navigate': {
          await page.goto(navigationUrl(),{waitUntil:'domcontentloaded',timeout:15000});break;
        }
        case 'back':await page.goBack({waitUntil:'domcontentloaded',timeout:15000});break;
        case 'forward':await page.goForward({waitUntil:'domcontentloaded',timeout:15000});break;
        case 'reload':await page.reload({waitUntil:'domcontentloaded',timeout:15000});break;
        case 'move':case 'click': {
          const pointer=this.position(args.x,args.y);
          if(args.action==='click')await page.mouse.click(pointer.x,pointer.y);else await page.mouse.move(pointer.x,pointer.y);
          this.pointers[actor]=pointer;break;
        }
        case 'scroll': {
          // The wheel scrolls what is under the mouse. Before any pointer is placed it would be off the
          // page (nothing scrolls), so use the middle of the page then.
          const pointer=this.pointers[actor];
          await page.mouse.move(pointer?.x??this.vp.width/2,pointer?.y??this.vp.height/2);
          await page.mouse.wheel(number(args.x??0,-4000,4000),number(args.y,-4000,4000));
          if(!pointer)await page.mouse.move(-1,-1);
          // The wheel lands a moment later; wait for it so the next picture shows where it stopped.
          for(let i=0,last=-1;i<8;i++){const y=await page.evaluate(()=>scrollY).catch(()=>last);if(i>1&&y===last)break;last=y;await page.waitForTimeout(40);}
          break;
        }
        case 'type':if(typeof args.text!=='string'||args.text.length>20000)throw Error('入力が大きすぎます');await page.keyboard.insertText(args.text);break;
        case 'key':if(!['Enter','Tab','Shift+Tab','Backspace','Delete','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','ControlOrMeta+a','Space','Home','End'].includes(args.key))throw Error('未対応のキーです');await page.keyboard.press(args.key);break;
        default:throw Error('未対応のブラウザ操作です');
      }
      // Report the page title with the result, so a finished load is visible to the caller.
      const active=this.tabs.get(this.activeTabId);
      if(active)active.title=await active.page.title().catch(()=>active.title);
      return this.state(actor);
    });
  }
  async stopAgentWork() {
    return this.serial(async()=>{
      if(this.page&&!this.page.isClosed()&&this.owner==='agent') {
        await Promise.all([...this.tabs.values()].map(tab=>tab.page.evaluate(()=>window.stop()).catch(()=>{})));
        await this.restorePointer('user');
        this.owner='user';this.version++;this.reason='エージェントの処理を停止しました';
      }
    });
  }
  async end(id:string,version:number,actor:Actor='user') {
    return this.serial(async()=>{if(id!==this.id||version!==this.version)throw Error('ブラウザの状態が変わりました');if(actor==='agent')this.check(actor,id,version);await this.dispose();return {ok:true};});
  }
  private async dispose(save=true){if(save)await this.saveLogin();if(this.saveTimer){clearInterval(this.saveTimer);this.saveTimer=undefined;}await this.browser?.close();this.browser=undefined;this.context=undefined;this.tabs.clear();this.activeTabId='';this.version++;}
  async close(){return this.serial(()=>this.dispose());}
}

type Presentation = { requestId: string; id: string; reason: string; delivered?: boolean } | null;
/** The browser plus what Tatsuta adds around it: the AI's request to show it on the open screens. */
export class BrowserService {
  readonly browser: SharedBrowser;
  // The latest show request. Screens open at that moment show the browser; later ones ignore it.
  private presentation: Presentation = null;
  private waiting = new Set<() => void>();
  constructor(options: { wsEndpoint?: string; loginDirectory?: string } = {}) { this.browser = new SharedBrowser(options); }
  async read(actor: Actor, image = true, have?: string) {
    const state = await this.browser.read(actor, { image: actor === 'user' && image, have });
    if (!state || actor !== 'user') return state;
    const presentation = this.presentation;
    if (presentation && !presentation.delivered) { presentation.delivered = true; for (const done of this.waiting) done(); }
    return { ...state, presentation: presentation && { requestId: presentation.requestId, id: presentation.id, reason: presentation.reason } };
  }
  // Waits briefly for an open screen to pick the request up, so the AI can say whether it was shown.
  private async present(id: string, reason: string, waitMs: number) {
    const presentation = this.presentation = { requestId: randomUUID(), id, reason: String(reason).slice(0, 1000) };
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); this.waiting.delete(done); resolve(); };
      const timer = setTimeout(done, waitMs);
      this.waiting.add(done);
    });
    return presentation.delivered === true;
  }
  async show(actor: Actor, id: string, version: number, reason = '', waitMs = 4000) {
    const state: any = await this.browser.read(actor, { image: false });
    if (!state || state.id !== id || state.version !== version) throw Error('ブラウザの状態が変わりました。browser_readで読み直してください');
    const delivered = await this.present(id, reason, waitMs);
    return delivered ? { shown: true } : { shown: false, note: '開いているTatsutaの画面がありません。ユーザーが画面を開けば「ブラウザ」から見られます' };
  }
  async yield(id: string, version: number, reason = '', waitMs = 4000) {
    const state: any = await this.browser.control('agent', id, version, 'user', reason);
    const delivered = await this.present(state.id, reason, waitMs);
    return { ...state, shown: delivered };
  }
  async end(id: string, version: number, actor: Actor) { const result = await this.browser.end(id, version, actor); this.presentation = null; return result; }
  close() { return this.browser.close(); }
}
