import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ctx:any = {};
vm.runInNewContext(readFileSync(new URL('../public/markdown.js', import.meta.url), 'utf8'), ctx);
const parse = (s:string):any[] => JSON.parse(JSON.stringify(ctx.parseMarkdown(s)));

// Minimal fake DOM to serialize output and check nothing is ever interpreted as HTML.
class N{tag:string;kids:any[]=[];attrs:Record<string,string>={};style:any={};className='';textContent:any;target='';rel='';constructor(t:string){this.tag=t}
  append(...k:any[]){this.kids.push(...k)}setAttribute(k:string,v:string){this.attrs[k]=v}
  html():string{if(this.textContent!==undefined)return `<${this.tag}>${esc(this.textContent)}</${this.tag}>`;
    const a=Object.entries(this.attrs).map(([k,v])=>` ${k}="${esc(v)}"`).join('');return `<${this.tag}${a}>${this.kids.map(k=>typeof k==='string'?esc(k):k.html?.()??'').join('')}</${this.tag}>`}}
const esc=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const doc={createElement:(t:string)=>new N(t),createTextNode:(v:string)=>({html:()=>esc(v)})};
const html=(s:string)=>ctx.renderMarkdown(s,doc).html();

test('renders headings, lists, code, tables, links', () => {
  const out = html('# Title\n\n- a\n- b\n\n1. x\n2. y\n\n```js\nconst a = "<b>";\n```\n\n| h1 | h2 |\n|---|---|\n| 1 | 2 |\n\n[site](https://example.com) **bold** `code`');
  assert.match(out, /<h3>Title<\/h3>/);
  assert.match(out, /<ul><li><p>a<\/p><\/li><li><p>b<\/p><\/li><\/ul>/);
  assert.match(out, /<ol>/);
  assert.match(out, /<pre><code>const a = &quot;&lt;b&gt;&quot;;<\/code><\/pre>/);
  assert.match(out, /<table><thead><tr><th>h1<\/th><th>h2<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td>/);
  assert.match(out, /<a href="https:\/\/example.com">site<\/a>/);
  assert.match(out, /<strong>bold<\/strong>/);
});

test('escapes raw HTML and never emits script/img/on* elements', () => {
  const out = html('<script>alert(1)</script> <img src=x onerror=alert(1)>\n\n`<b>`\n\n> <iframe>');
  assert.ok(!/<script|<img|<iframe|<b>/.test(out));
  assert.match(out, /&lt;script&gt;/);
});

test('blocks dangerous link schemes', () => {
  for (const u of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example', 'java\tscript:alert(1)']) {
    const out = html(`[x](${u})`);
    assert.ok(!/<a /.test(out), u);
  }
  assert.match(html('[x](/relative)'), /<a href="\/relative">/);
  assert.match(html('see https://example.com/a?b=1.'), /<a href="https:\/\/example.com\/a\?b=1">/);
});

test('handles nested lists, quotes, and plain text', () => {
  const ast = parse('- a\n  - b\n- c');
  assert.equal(ast[0].items.length, 2);
  assert.equal(ast[0].items[0][1].t, 'ul');
  assert.equal(parse('> q')[0].t, 'quote');
  assert.deepEqual(parse('hello')[0].c, [{ t: 'text', v: 'hello' }]);
  assert.deepEqual(parse(''), []);
});

test('index.html loads the renderer and uses it for replies', () => {
  const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(page, /\/markdown\.js/);
  assert.match(readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), /renderMarkdown/);
});
