import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnose } from '../src/diagnose.ts';

test('classifies failure causes and gives advice',()=>{
  const cases:[string,string,string][]=[
    ['Error: xangi 401: {"error":"Invalid API key"}','','auth'],
    ['メインの応答形式が不正です。JSON形式を返すモデル・指示を確認してください','Invalid API key · Please run /login','auth'],
    ['メインの応答形式が不正です。','5-hour usage limit reached. Resets at 3pm','quota'],
    ['Error: xangi 429: rate limit exceeded','','quota'],
    ['TypeError: fetch failed','','network'],
    ['Error: connect ECONNREFUSED 127.0.0.1:3000','','network'],
    ['Error: xangi 529: overloaded_error','','server'],
    ['メインの応答形式が不正です。','了解しました。作業を始めます','format'],
    ['メインの応答が空です','','format'],
    ['main: 作業場所が見つかりません','','config'],
    ['操作の失敗が3回続いたため停止しました。','','stalled'],
    ['ユーザーが停止しました','','stopped'],
    ['something odd','','unknown'],
  ];
  for(const [error,raw,kind] of cases){
    const d=diagnose(new Error(error),raw);
    assert.equal(d.kind,kind,error+' / '+raw);
    assert.ok(d.title&&d.advice.length&&d.raw);
  }
});

test('keeps only the head of a long raw reply',()=>{
  assert.equal(diagnose('メインの応答形式が不正です','x'.repeat(5000)).raw.length,600);
});

import { WorkerRegistry } from '../src/workers.ts';
import { Management } from '../src/management.ts';
import { MainTools } from '../src/main-tools.ts';
import { GithubClient } from '../src/github.ts';
import { Chat } from '../src/chat.ts';

function chatWith(run:(registry:WorkerRegistry,projectId:string,planId:string)=>void|Promise<void>) {
  const registry=new WorkerRegistry();
  registry.setDefault('project',{backend:'codex',model:'model',workspaceId:'ws'});
  registry.setDefault('main',{backend:'codex',model:'model',workspaceId:'ws'});
  const store=new Management(registry);
  const executor={run:async(projectId:string,planId:string)=>run(registry,projectId,planId)};
  const chat=new Chat(store,new MainTools(store,executor as any,new GithubClient({token:'',owner:''})),executor as any);
  return {registry,chat};
}

test('a failed turn carries a diagnosis in the chat history',async()=>{
  for(const [fail,kind] of [['xangi 401: Invalid API key','auth'],['xangi 429: usage limit reached','quota'],['fetch failed','network']] as const){
    const {registry,chat}=chatWith(()=>{throw new Error(fail)});
    try{
      registry.chatTurn('t','こんにちは',chat.prompt());
      await assert.rejects(chat.run('t'));
      const turn=chat.history()[0];
      assert.equal(turn.diagnosis.kind,kind);
      assert.ok(turn.diagnosis.advice.length>0);
      assert.match(turn.diagnosis.raw,new RegExp(fail.slice(-8)));
    }finally{registry.close()}
  }
});

test('broken JSON reply shows the head of the raw reply and its real cause',async()=>{
  const {registry,chat}=chatWith((r,projectId,planId)=>{const p=r.getPlan(projectId,planId);p.status='succeeded';p.steps[0].status='succeeded';p.steps[0].result='{"toolCalls":[{"name":';r.savePlan(p)});
  try{
    registry.chatTurn('t','こんにちは',chat.prompt());
    await assert.rejects(chat.run('t'));
    const d=chat.history()[0].diagnosis;
    assert.equal(d.kind,'format');
    assert.ok(d.raw.startsWith('{"toolCalls"'));
  }finally{registry.close()}
});

test('succeeded turns have no diagnosis',async()=>{
  const {registry,chat}=chatWith((r,projectId,planId)=>{const p=r.getPlan(projectId,planId);p.status='succeeded';p.steps[0].status='succeeded';p.steps[0].result='{"message":"はい","toolCalls":[]}';r.savePlan(p)});
  try{
    registry.chatTurn('t','こんにちは',chat.prompt());
    await chat.run('t');
    assert.equal(chat.history()[0].diagnosis,null);
  }finally{registry.close()}
});

function replying(results:string[]) {
  let calls=0;
  return {get calls(){return calls},fn:(r:WorkerRegistry,projectId:string,planId:string)=>{
    const p=r.getPlan(projectId,planId);const step=p.steps.at(-1)!;
    p.status='succeeded';step.status='succeeded';step.result=results[Math.min(calls++,results.length-1)];r.savePlan(p);
  }};
}

test('an empty main reply is retried automatically and then succeeds',async()=>{
  for(const first of ['','   ','{"message":"","toolCalls":[]}']){
    const rep=replying([first,'{"message":"はい","toolCalls":[]}']);
    const {registry,chat}=chatWith(rep.fn);
    try{
      registry.chatTurn('t','こんにちは',chat.prompt());
      await chat.run('t');
      assert.equal(rep.calls,2);
      assert.equal(chat.history()[0].status,'succeeded');
      assert.match(JSON.stringify(chat.history()[0]),/はい/);
    }finally{registry.close()}
  }
});

test('persistently empty main replies stop after the retry limit with an error',async()=>{
  const rep=replying(['']);
  const {registry,chat}=chatWith(rep.fn);
  try{
    registry.chatTurn('t','こんにちは',chat.prompt());
    await assert.rejects(chat.run('t'),/空/);
    assert.equal(rep.calls,3);
  }finally{registry.close()}
});
