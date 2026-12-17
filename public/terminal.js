(() => {
  const $=id=>document.getElementById(id);
  const term=new Terminal({cursorBlink:true,fontSize:13,scrollback:2000,theme:{background:'#111827'}});
  const fit=new FitAddon.FitAddon();term.loadAddon(fit);term.open($('terminal-screen'));
  let state=null,connected=false,cursor=0,terminalId=null,controlVersion=null,polling=false,inputQueue=Promise.resolve(),selectedId=null,handledPresentation=sessionStorage.getItem('tatsuta:terminal-presentation');
  const error=e=>{$('terminal-error').textContent=e.message};
  async function request(path,body){const r=await fetch('/api/terminal'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000)});const data=await r.json();if(!r.ok)throw Error(data.error||'接続できません');return data}
  function show(){window.dispatchEvent(new Event('tatsuta:terminal-shown'));const first=!document.body.classList.contains('split');document.body.classList.add('split');$('show-terminal').setAttribute('aria-expanded','true');if(first)$('chat-pane').scrollTop=$('chat-pane').scrollHeight;setTimeout(resize,0)}
  function hide(focus=true){document.body.classList.remove('split');$('show-terminal').setAttribute('aria-expanded','false');connected=false;term.options.disableStdin=true;if(focus)$('show-terminal').focus()}
  window.addEventListener('tatsuta:browser-shown',()=>hide(false));
  function render(next){
    state=next;connected=true;
    if(!next){term.reset();cursor=0;terminalId=null;controlVersion=null;$('terminal-status').textContent='ターミナルを起動してください';term.options.disableStdin=true;$('terminal-close').disabled=true;$('terminal-take').disabled=true;$('terminal-give').disabled=true;return}
    if(terminalId!==next.id||controlVersion!==next.version||next.reset)term.reset();
    if(next.output)term.write(next.output);cursor=next.cursor;terminalId=next.id;controlVersion=next.version;
    term.options.disableStdin=next.owner!=='user'||next.exited;
    $('terminal-status').textContent=next.title+' ／ '+(next.exited?'終了しました':next.owner==='user'?'操作者：ユーザー（Tatsutaへの出力共有は停止中）':'操作者：Tatsuta')+(next.reason?' ／ '+next.reason:'');
    $('terminal-take').disabled=next.exited||next.owner==='user';$('terminal-give').disabled=next.exited||next.owner!=='user';$('terminal-close').disabled=false;
  }
  function renderTabs(metadata){
    $('show-terminal').textContent=metadata.tabs.length?'ターミナル（'+metadata.tabs.length+'）':'ターミナル';
    const signature=JSON.stringify([metadata.tabs,selectedId]);if($('terminal-tabs').dataset.signature===signature)return;
    $('terminal-tabs').dataset.signature=signature;
    $('terminal-tabs').replaceChildren(...metadata.tabs.map(tab=>{
      const button=document.createElement('button');button.type='button';button.setAttribute('role','tab');button.setAttribute('aria-selected',String(tab.id===selectedId));button.textContent=tab.title+(tab.exited?'（終了）':tab.owner==='user'?'（あなた）':'（Tatsuta）');button.title=button.textContent;
      button.onclick=async()=>{try{await request('/select',{id:tab.id});selectedId=tab.id;connected=false;cursor=0;state=null;term.reset();await poll();}catch(e){error(e)}};return button;
    }));
  }
  async function poll(){
    if(polling)return;polling=true;
    try{
      const metadata=await request('/tabs');
      const presentation=metadata.presentation;
      if(presentation&&presentation.requestId!==handledPresentation){
        handledPresentation=presentation.requestId;sessionStorage.setItem('tatsuta:terminal-presentation',handledPresentation);selectedId=presentation.id;show();
      }
      if(!metadata.tabs.some(tab=>tab.id===selectedId))selectedId=metadata.selectedId||metadata.tabs[0]?.id||null;
      renderTabs(metadata);
      if(!document.body.classList.contains('split')){connected=false;term.options.disableStdin=true;return;}
      if(!selectedId){render(null);return;}
      const target=selectedId;
      const next=await request('?'+new URLSearchParams({cursor,tabId:target,id:state?.id||'',version:state?.version||0}));
      if(selectedId===target&&document.body.classList.contains('split'))render(next);
      $('terminal-error').textContent='';
    }catch(e){connected=false;term.options.disableStdin=true;$('terminal-status').textContent='接続が途切れています。操作を停止しています';error(e)}finally{polling=false}
  }
  async function resize(){if(!document.body.classList.contains('split'))return;fit.fit();if(connected&&state&&!state.exited)try{await request('/resize',{id:state.id,version:state.version,cols:term.cols,rows:term.rows})}catch(e){error(e)}}
  new ResizeObserver(()=>{clearTimeout(resize.timer);resize.timer=setTimeout(resize,150)}).observe($('terminal-screen'));
  term.onData(data=>{
    if(!connected||!state||state.owner!=='user'||state.exited)return;
    const captured={id:state.id,version:state.version,data};
    inputQueue=inputQueue.then(async()=>{
      if(!connected||state?.id!==captured.id||state?.version!==captured.version)return;
      try{await request('/input',captured)}catch(e){connected=false;term.options.disableStdin=true;error(e)}
    });
  });
  $('show-terminal').onclick=()=>{if(document.body.classList.contains('split'))hide();else{show();poll()}};
  $('terminal-open').onclick=async()=>{try{const next=await request('/open',{owner:'user',newTab:true});selectedId=next.id;cursor=0;state=null;await poll();resize();term.focus()}catch(e){error(e)}};
  async function control(owner){if(!connected||!state)return;const captured={id:state.id,version:state.version,owner};connected=false;term.options.disableStdin=true;try{await request('/control',captured);await poll();term.focus()}catch(e){error(e);await poll()}}
  $('terminal-take').onclick=()=>control('user');$('terminal-give').onclick=()=>control('agent');
  $('terminal-layout').onclick=()=>{const vertical=document.body.classList.toggle('vertical');$('terminal-layout').textContent=vertical?'左右に分割':'上下に分割';resize()};
  $('terminal-hide').onclick=()=>hide();
  $('terminal-close').onclick=async()=>{if(!state)return;try{await request('/close',{id:state.id,version:state.version});selectedId=null;render(null);await poll()}catch(e){error(e)}};
  const divider=$('terminal-divider'),workspace=$('workspace');
  const stacked=()=>document.body.classList.contains('vertical')||matchMedia('(max-width:700px)').matches;
  let ratio=50,dragging=false;
  function setRatio(value){ratio=Math.max(15,Math.min(85,value));workspace.style.setProperty('--chat-size',ratio+'fr');workspace.style.setProperty('--terminal-size',(100-ratio)+'fr');divider.setAttribute('aria-valuenow',String(Math.round(ratio)));divider.setAttribute('aria-orientation',stacked()?'horizontal':'vertical')}
  divider.addEventListener('pointerdown',e=>{if(e.button!==0)return;dragging=true;divider.setPointerCapture(e.pointerId);document.body.classList.add('terminal-resizing');e.preventDefault()});
  divider.addEventListener('pointermove',e=>{if(!dragging)return;const r=workspace.getBoundingClientRect();setRatio(stacked()?(e.clientY-r.top)/r.height*100:(e.clientX-r.left)/r.width*100)});
  function stopDrag(){dragging=false;document.body.classList.remove('terminal-resizing');resize()}
  divider.addEventListener('pointerup',stopDrag);divider.addEventListener('pointercancel',stopDrag);divider.addEventListener('lostpointercapture',()=>{if(dragging)stopDrag()});
  divider.addEventListener('keydown',e=>{const back=stacked()?'ArrowUp':'ArrowLeft',forward=stacked()?'ArrowDown':'ArrowRight';if(![back,forward,'Home','End'].includes(e.key))return;e.preventDefault();setRatio(e.key==='Home'?15:e.key==='End'?85:ratio+(e.key===back?-5:5));resize()});
  divider.addEventListener('dblclick',()=>{setRatio(50);resize()});
  window.addEventListener('resize',()=>setRatio(ratio));new MutationObserver(()=>setRatio(ratio)).observe(document.body,{attributes:true,attributeFilter:['class']});setRatio(50);
  setInterval(poll,1000);poll();
})();
