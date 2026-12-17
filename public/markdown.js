// Minimal, XSS-safe Markdown renderer. Parses to an AST and builds DOM nodes
// with createElement/textContent only. Raw HTML is never interpreted.
(function(root){
const SAFE=/^(https?:|mailto:)/i;
function safeUrl(u){u=String(u).trim();if(/[\u0000-\u001f\s]/.test(u))return null;if(SAFE.test(u))return u;if(/^(\/(?!\/)|#)/.test(u))return u;return null}
function inline(s){
  const out=[];let buf='';const flush=()=>{if(buf){out.push({t:'text',v:buf});buf=''}};
  for(let i=0;i<s.length;){
    const c=s[i],rest=s.slice(i);let m;
    if(c==='\\'&&i+1<s.length&&/[\\`*_{}\[\]()#+\-.!~|>]/.test(s[i+1])){buf+=s[i+1];i+=2;continue}
    if(c==='`'&&(m=/^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest))){flush();out.push({t:'code',v:m[2].replace(/^ (.*) $/,'$1')});i+=m[0].length;continue}
    if(c==='['&&(m=/^\[((?:[^\[\]\\]|\\.)*)\]\(\s*<?([^\s)>]*)>?(?:\s+"[^"]*")?\s*\)/.exec(rest))){const href=safeUrl(m[2]);flush();if(href)out.push({t:'link',href,c:inline(m[1])});else out.push(...inline(m[1]));i+=m[0].length;continue}
    if(c==='h'&&(m=/^https?:\/\/[^\s<>"'`]+/.exec(rest))&&!/[\w]$/.test(buf.slice(-1))){let url=m[0].replace(/[.,;:!?)\]、。」』）]+$/,'');const href=safeUrl(url);if(href){flush();out.push({t:'link',href,c:[{t:'text',v:url}]});i+=url.length;continue}}
    if((c==='*'||c==='_')&&(m=new RegExp('^(\\'+c+'{1,2})(?=\\S)([\\s\\S]*?\\S)\\1').exec(rest))&&(c==='*'||!/\w/.test(buf.slice(-1)))){flush();out.push({t:m[1].length===2?'strong':'em',c:inline(m[2])});i+=m[0].length;continue}
    if(c==='~'&&(m=/^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))){flush();out.push({t:'del',c:inline(m[1])});i+=m[0].length;continue}
    if(c==='\n'){flush();out.push({t:'br'});i++;continue}
    buf+=c;i++;
  }
  flush();return out;
}
const isRow=l=>/^\s*\|?.*\|.*$/.test(l);
const splitRow=l=>{l=l.trim().replace(/^\|/,'').replace(/(?<!\\)\|$/,'');return l.split(/(?<!\\)\|/).map(x=>x.replace(/\\\|/g,'|').trim())};
const isSep=l=>/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l)&&l.includes('-')&&(l.includes('|')||false);
const LIST=/^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
function blocks(lines,depth=0){
  const out=[];let i=0;
  while(i<lines.length){
    const line=lines[i];let m;
    if(!line.trim()){i++;continue}
    if((m=/^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/.exec(line))){
      const fence=m[1],code=[];i++;
      while(i<lines.length&&!new RegExp('^\\s{0,3}'+fence[0]+'{'+fence.length+',}\\s*$').test(lines[i]))code.push(lines[i++]);
      i++;out.push({t:'pre',lang:m[2],v:code.join('\n')});continue;
    }
    if((m=/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))){out.push({t:'h',n:m[1].length,c:inline(m[2])});i++;continue}
    if(/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)){out.push({t:'hr'});i++;continue}
    if(/^\s{0,3}>/.test(line)){const q=[];while(i<lines.length&&/^\s{0,3}>/.test(lines[i]))q.push(lines[i++].replace(/^\s{0,3}>\s?/,''));out.push({t:'quote',c:depth>8?[{t:'p',c:inline(q.join('\n'))}]:blocks(q,depth+1)});continue}
    if(i+1<lines.length&&line.includes('|')&&isSep(lines[i+1])){
      const head=splitRow(line),al=splitRow(lines[i+1]).map(x=>/^:-+:$/.test(x)?'center':/-:$/.test(x)?'right':/^:-/.test(x)?'left':'');
      i+=2;const rows=[];while(i<lines.length&&lines[i].trim()&&lines[i].includes('|'))rows.push(splitRow(lines[i++]));
      out.push({t:'table',al,head:head.map(inline),rows:rows.map(r=>head.map((_,k)=>inline(r[k]||'')))});continue;
    }
    if((m=LIST.exec(line))){
      const base=m[1].length,ordered=/\d/.test(m[2][0]),items=[];
      while(i<lines.length){
        const mm=LIST.exec(lines[i]);if(!mm||mm[1].length!==base||/\d/.test(mm[2][0])!==ordered)break;
        const body=[mm[3]];i++;
        while(i<lines.length&&lines[i].trim()&&(LIST.exec(lines[i])?LIST.exec(lines[i])[1].length>base:/^\s+\S/.test(lines[i]))){body.push(lines[i].replace(/^\s{0,4}/,'').length<lines[i].length&&!LIST.exec(lines[i])?lines[i].trim():lines[i]);i++}
        const first=body.shift(),nested=body.length&&depth<8?blocks(dedent(body),depth+1):[];
        items.push([{t:'p',c:inline(first)},...nested]);
        if(i<lines.length&&!lines[i].trim()&&i+1<lines.length){const n=LIST.exec(lines[i+1]);if(n&&n[1].length===base)i++}
      }
      out.push({t:ordered?'ol':'ul',items});continue;
    }
    const p=[];while(i<lines.length&&lines[i].trim()&&!/^\s{0,3}(`{3,}|~{3,}|#{1,6}\s|>)/.test(lines[i])&&!(p.length&&LIST.test(lines[i]))&&!(p.length&&lines[i].includes('|')&&i+1<lines.length&&isSep(lines[i+1])))p.push(lines[i++].trim());
    if(!p.length){p.push(lines[i++])}
    out.push({t:'p',c:inline(p.join('\n'))});
  }
  return out;
}
function dedent(ls){const n=Math.min(...ls.filter(l=>l.trim()).map(l=>/^\s*/.exec(l)[0].length));return ls.map(l=>l.slice(Math.min(n,/^\s*/.exec(l)[0].length)))}
function parseMarkdown(text){return blocks(String(text??'').replace(/\r\n?/g,'\n').split('\n'))}
function build(node,doc){
  const el=(tag,kids)=>{const n=doc.createElement(tag);for(const k of kids||[])n.append(k);return n};
  const inl=list=>list.map(n=>{
    switch(n.t){
      case 'text':return doc.createTextNode(n.v);
      case 'br':return doc.createElement('br');
      case 'code':{const c=el('code');c.textContent=n.v;return c}
      case 'strong':return el('strong',inl(n.c));
      case 'em':return el('em',inl(n.c));
      case 'del':return el('del',inl(n.c));
      case 'link':{const a=el('a',inl(n.c));a.setAttribute('href',n.href);if(!n.href.startsWith('#')&&!n.href.startsWith('/')){a.target='_blank'}a.rel='noopener noreferrer';return a}
    }
  });
  const blk=list=>list.map(n=>{
    switch(n.t){
      case 'p':return el('p',inl(n.c));
      case 'h':return el('h'+Math.min(6,n.n+2>6?6:n.n+2),inl(n.c));
      case 'hr':return doc.createElement('hr');
      case 'quote':return el('blockquote',blk(n.c));
      case 'pre':{const pre=el('pre'),code=el('code');code.textContent=n.v;pre.append(code);return pre}
      case 'ul':case 'ol':return el(n.t,n.items.map(it=>el('li',blk(it))));
      case 'table':{const th=el('tr',n.head.map((h,k)=>{const c=el('th',inl(h));if(n.al[k])c.style.textAlign=n.al[k];return c}));
        const rows=n.rows.map(r=>el('tr',r.map((cell,k)=>{const c=el('td',inl(cell));if(n.al[k])c.style.textAlign=n.al[k];return c})));
        const wrap=el('div',[el('table',[el('thead',[th]),el('tbody',rows)])]);wrap.className='md-table';return wrap}
    }
  });
  return blk(node);
}
function renderMarkdown(text,doc=root.document){const box=doc.createElement('div');box.className='md';for(const n of build(parseMarkdown(text),doc))box.append(n);return box}
root.parseMarkdown=parseMarkdown;root.renderMarkdown=renderMarkdown;root.safeMarkdownUrl=safeUrl;
})(typeof window!=='undefined'?window:globalThis);
