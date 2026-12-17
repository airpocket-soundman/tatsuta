(() => {
  const $=id=>document.getElementById(id);
  const W=()=>state?.width||1280,H=()=>state?.height||800;
  let state=null,polling=false,busy=false,connected=false,queue=Promise.resolve(),queued=0,userPointer=null,pointerPending=null,pointerTimer=null,pointerSending=false,pointerTask=Promise.resolve();
  const show=()=>{window.dispatchEvent(new Event('tatsuta:browser-shown'));document.body.classList.remove('split');document.body.classList.add('browser-visible');$('show-browser').setAttribute('aria-expanded','true');};
  const hide=()=>{document.body.classList.remove('browser-visible','browser-stacked');$('show-browser').setAttribute('aria-expanded','false');$('browser-image').hidden=true;$('browser-image').removeAttribute('src');renderPointers();};
  const viewport=()=>{const w=Math.round(window.innerWidth),h=Math.round(window.innerHeight),mobile=w<=820||(matchMedia('(pointer:coarse)').matches&&w<=1024);return mobile?{mobile:true,width:Math.max(240,Math.min(w,820)),height:Math.max(240,Math.round(Math.min(w,820)*Math.max(1.2,Math.min(2,h/w))))}:{mobile:false,width:1280,height:800};};
  const error=e=>{$('browser-error').textContent=e.message;};
  async function request(path='',body){const r=await fetch('/api/browser'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(25000)});const data=await r.json();if(!r.ok)throw Error(data.error||'ブラウザに接続できません');return data;}
  const readState=()=>request(document.body.classList.contains('browser-visible')||state?'':'?image=false');
  function renderPointers(){
    for(const actor of ['user','agent']){
      const marker=$('browser-pointer-'+actor),point=actor==='user'?(userPointer||state?.pointers?.user):state?.pointers?.agent;
      marker.hidden=!state||!point||$('browser-image').hidden;
      if(point){marker.style.left=(point.x/W()*100)+'%';marker.style.top=(point.y/H()*100)+'%';}
      marker.dataset.active=String(state?.owner===actor);
    }
  }
  function render(next){if(next&&state&&next.id===state.id&&next.version<state.version)return;if(state?.id!==next?.id||state?.activeTabId!==next?.activeTabId){userPointer=null;pointerPending=null;}if(state?.version!==next?.version)pointerPending=null;state=next;connected=true;const active=!!next,own=active&&next.owner==='user';
    $('show-browser').textContent=next?'ブラウザ（'+(next.tabs?.length||0)+'）':'ブラウザ';
    $('show-browser').title=next?'表示・非表示を切り替える。非表示でも作業は継続します':'ブラウザを表示';
    renderTabs(next,own&&!busy);
    $('browser-status').textContent=next?(own?'操作者：ユーザー（ページ内容はTatsutaへ非公開）':'操作者：Tatsuta')+(next.reason?' ／ '+next.reason:''):'起動していません';
    for(const id of ['browser-go','browser-back','browser-forward','browser-reload','browser-type','browser-press','browser-up','browser-down','browser-new-tab'])$(id).disabled=!own||busy;
    $('browser-take').disabled=!active||own||busy;$('browser-give').disabled=!own||busy;$('browser-close').disabled=!active||busy;$('browser-open').disabled=busy;
    if(next?.image&&document.body.classList.contains('browser-visible')){$('browser-image').src='data:image/jpeg;base64,'+next.image;$('browser-image').hidden=false;}else{$('browser-image').hidden=true;$('browser-image').removeAttribute('src');}
    renderPointers();
    if(document.activeElement!==$('browser-url'))$('browser-url').value=next?.url||'';
  }
  async function poll(){if(polling||busy)return;polling=true;try{render(await readState());$('browser-error').textContent='';}catch(e){connected=false;error(e);}finally{polling=false;}}
  function run(fn){queued++;busy=true;const work=queue.then(async()=>{clearTimeout(pointerTimer);pointerTimer=null;await pointerTask;const lastPointer=pointerPending;pointerPending=null;if(lastPointer&&lastPointer.id===state?.id&&lastPointer.version===state?.version)await request('/pointer',lastPointer).catch(()=>{});try{await fn();$('browser-error').textContent='';}catch(e){error(e);}finally{queued--;busy=queued>0;try{render(await readState());if(pointerPending&&!busy&&!pointerTimer)pointerTimer=setTimeout(flushPointer,80);}catch(e){connected=false;error(e);}}});queue=work.catch(error);return work;}
  const identity=()=>{if(!connected||!state)throw Error('ブラウザへ接続してください');return {id:state.id,version:state.version,tabId:state.activeTabId};};
  const action=args=>{try{const captured={...identity(),...args};return run(()=>request('/action',captured));}catch(e){error(e);}};
  function renderTabs(next,enabled){
    const signature=JSON.stringify([next?.tabs,next?.activeTabId,enabled]);
    if($('browser-tabs').dataset.signature===signature)return;
    $('browser-tabs').dataset.signature=signature;
    $('browser-tabs').replaceChildren(...(next?.tabs||[]).map(tab=>{
      const group=document.createElement('div');group.className='browser-tab';
      const select=document.createElement('button');select.type='button';select.setAttribute('role','tab');select.setAttribute('aria-selected',String(tab.id===next.activeTabId));select.disabled=!enabled;
      select.textContent=tab.title||tab.url||'新しいタブ';select.title=tab.url;select.onclick=()=>action({action:'switch_tab',tabId:tab.id});
      const close=document.createElement('button');close.type='button';close.className='browser-tab-close';close.textContent='×';close.setAttribute('aria-label',(tab.title||'タブ')+'を閉じる');close.disabled=!enabled;close.onclick=()=>action({action:'close_tab',tabId:tab.id});
      group.append(select,close);return group;
    }));
  }
  $('browser-new-tab').onclick=()=>action({action:'new_tab'});
  $('show-browser').onclick=()=>{if(document.body.classList.contains('browser-visible'))hide();else{show();if(state)run(()=>request('/open',{viewport:viewport()}));else poll();}};
  $('show-terminal').addEventListener('click',hide);
  window.addEventListener('tatsuta:terminal-shown',hide);
  $('browser-hide').onclick=hide;
  $('browser-layout').onclick=()=>{$('browser-layout').textContent=document.body.classList.toggle('browser-stacked')?'左右に分割':'上下に分割';};
  $('browser-open').onclick=()=>run(()=>request('/open',{viewport:viewport()}));
  $('browser-go').onclick=()=>action({action:'navigate',url:$('browser-url').value});
  $('browser-url').onkeydown=e=>{if(e.key==='Enter'){$('browser-go').click();e.preventDefault();}};
  for(const a of ['back','forward','reload'])$('browser-'+a).onclick=()=>action({action:a});
  for(const [id,owner] of [['take','user'],['give','agent']])$('browser-'+id).onclick=()=>run(()=>request('/control',{...identity(),owner}));
  $('browser-close').onclick=()=>run(()=>request('/close',identity()));
  $('browser-type').onclick=()=>{const text=$('browser-text').value;$('browser-text').value='';void action({action:'type',text});};
  $('browser-press').onclick=()=>action({action:'key',key:$('browser-key').value});
  $('browser-up').onclick=()=>action({action:'scroll',y:-600});$('browser-down').onclick=()=>action({action:'scroll',y:600});
  async function flushPointer(){
    pointerTimer=null;if(busy||pointerSending||!pointerPending)return;
    const captured=pointerPending;pointerPending=null;pointerSending=true;
    pointerTask=request('/pointer',captured).catch(()=>{});
    await pointerTask;
    pointerSending=false;if(pointerPending&&!busy)pointerTimer=setTimeout(flushPointer,80);
  }
  const pointAt=e=>{const r=$('browser-image').getBoundingClientRect();return {x:Math.min(W()-1,Math.max(0,(e.clientX-r.left)/r.width*W())),y:Math.min(H()-1,Math.max(0,(e.clientY-r.top)/r.height*H()))};};
  $('browser-image').onpointermove=e=>{
    if(!connected||!state)return;
    userPointer=pointAt(e);renderPointers();pointerPending={...identity(),...userPointer};
    if(!pointerTimer&&!pointerSending)pointerTimer=setTimeout(flushPointer,80);
  };
  $('browser-image').onclick=e=>{if(!state||state.owner!=='user')return;userPointer=pointAt(e);renderPointers();action({action:'click',...userPointer});};
  $('browser-image').onkeydown=e=>{if(!state||state.owner!=='user'||e.isComposing)return;const key=(e.ctrlKey||e.metaKey)&&e.key==='a'?'ControlOrMeta+a':e.key;if(['Enter','Tab','Backspace','Delete','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','ControlOrMeta+a'].includes(key)){e.preventDefault();action({action:'key',key});}else if(key.length===1&&!e.ctrlKey&&!e.metaKey){e.preventDefault();action({action:'type',text:key});}};
  let resizeTimer=null,lastVp=JSON.stringify(viewport());
  window.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{const v=JSON.stringify(viewport());if(v===lastVp||!state||!document.body.classList.contains('browser-visible'))return;lastVp=v;run(()=>request('/open',{viewport:viewport()}));},400);});
  setInterval(poll,1200);
})();
