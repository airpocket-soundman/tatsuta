import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistry } from '../src/workers.ts';
import { Management } from '../src/management.ts';
import { Compaction, estimateTokens } from '../src/compaction.ts';
import { Chat } from '../src/chat.ts';
import { createApp } from '../src/server.ts';

type Options = { budgetTokens?: number; summaryTokens?: number };
function setup(options: Options, path?: string) {
  const registry = new WorkerRegistry(path);
  registry.setDefault('main', { backend: 'codex', model: 'model', workspaceId: 'ws' });
  const store = new Management(registry);
  return { registry, store, compaction: new Compaction(store, options) };
}
type Fixture = ReturnType<typeof setup>;
/** One finished turn, saved the way Chat saves it: checkpoint check, turn, then both originals in the memory DB. */
function complete({ registry, store, compaction }: Fixture, id: string, message: string, response: string) {
  const epoch = compaction.prepare(message, '');
  const plan = registry.chatTurn(id, message, '', [], epoch);
  plan.status = 'succeeded'; plan.steps[0].status = 'succeeded'; plan.steps[0].result = response; registry.savePlan(plan);
  store.contextSave({ title: 'ユーザーの発言', body: message, source: `chat:${id}:user` });
  store.contextSave({ title: 'Tatsutaの応答', body: response, source: `chat:${id}:assistant` });
  return { epoch, prompt: plan.steps[0].description };
}
// About 300 estimated tokens per turn: 1355 with four earlier turns, 1668 with five, 1981 with six.
const question = (n: number) => `質問${n}` + 'あ'.repeat(97);
const answer = (n: number) => `回答${n}` + 'い'.repeat(197);
const checkpoints = (f: Fixture) => f.registry.db.prepare('SELECT * FROM checkpoints ORDER BY generation').all();
const wait = () => new Promise(resolve => setTimeout(resolve, 10));
async function until(check: () => boolean) { for (let i = 0; i < 500; i++) { if (check()) return; await wait(); } throw Error('condition timeout'); }

test('token estimate is conservative for Japanese and counts ASCII in thirds', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('abc'), 1);
  assert.equal(estimateTokens('abcd'), 2);
  assert.equal(estimateTokens('あいう'), 3);
});

test('70% prepares a checkpoint, 85% switches the generation, and the originals stay in the memory DB', () => {
  // 70% = 1498 and 85% = 1819 estimated tokens.
  const f = setup({ budgetTokens: 2140, summaryTokens: 600 });
  try {
    for (let n = 1; n <= 5; n++) assert.equal(complete(f, `t${n}`, question(n), answer(n)).epoch.switched, false);
    assert.equal(checkpoints(f).length, 0);

    const sixth = complete(f, 't6', question(6), answer(6));
    assert.equal(sixth.epoch.generation, 1); assert.equal(sixth.epoch.switched, false);
    assert.ok(sixth.epoch.usedTokens > 2140 * 0.7 && sixth.epoch.usedTokens <= 2140 * 0.85);
    let [saved] = checkpoints(f);
    assert.equal(saved.status, 'prepared'); assert.equal(saved.last_sequence, 5); assert.equal(saved.new_session, null);
    assert.equal(saved.tokens_estimated, 1); assert.equal(saved.budget_tokens, 2140);
    assert.ok((saved.summary_tokens as number) <= 600); assert.match(saved.summary as string, /回答5/);
    assert.ok(sixth.prompt.includes(question(1))); assert.ok(!sixth.prompt.includes('引き継ぎ要約'));

    const seventh = complete(f, 't7', question(7), answer(7));
    assert.equal(seventh.epoch.switched, true); assert.equal(seventh.epoch.generation, 2); assert.equal(seventh.epoch.since, 6);
    assert.ok(seventh.epoch.usedTokens <= 2140 * 0.7);
    [saved] = checkpoints(f);
    assert.equal(checkpoints(f).length, 1); assert.equal(saved.status, 'committed'); assert.equal(saved.last_sequence, 6);
    assert.equal(saved.new_session, seventh.epoch.sessionId); assert.equal(saved.old_session, sixth.epoch.sessionId);
    assert.notEqual(saved.old_session, saved.new_session);
    assert.ok(estimateTokens(seventh.epoch.handoff) <= 600);
    // The new generation gets the summary instead of the old transcript.
    assert.ok(seventh.prompt.includes('以前の会話の引き継ぎ要約')); assert.ok(seventh.prompt.includes('回答6'));
    assert.ok(!seventh.prompt.includes(question(1))); assert.ok(seventh.prompt.includes('直近の会話（参照データ）:\n[]'));
    // The summary cites the memory ID of the original, and old turns remain searchable and visible.
    const cited = Number(/記憶ID:(\d+)\] 回答6/.exec(seventh.epoch.handoff)![1]);
    assert.equal(f.store.contextGet({ id: cited }).body, answer(6));
    assert.equal(f.store.contextSearch({ query: '質問1ああ' }).length, 1);
    assert.equal(f.registry.chatHistory().length, 7);
    assert.equal(f.registry.db.prepare('SELECT count(*) AS n FROM conversation_epochs').get()!.n, 2);
    const status = f.compaction.status();
    assert.equal(status.generation, 2); assert.equal(status.estimated, true); assert.equal(status.lastCheckpoint!.status, 'committed');
  } finally { f.registry.close(); }
});

test('repeated switches keep the newest turn verbatim, stay within the limits and never lose the originals', () => {
  const f = setup({ budgetTokens: 1000, summaryTokens: 400 });
  const reply = (n: number) => `決定${n}:` + 'い'.repeat(30);
  try {
    let generation = 1, switches = 0;
    for (let n = 1; n <= 40; n++) {
      const { epoch, prompt } = complete(f, `t${n}`, `依頼${n}:` + 'あ'.repeat(20), reply(n));
      if (epoch.switched) {
        switches++; assert.equal(epoch.generation, generation + 1);
        assert.ok(epoch.usedTokens <= 1000 * 0.85);
        // The summary ends before the kept turn, which is passed in full.
        assert.ok(prompt.split('直近の会話（参照データ）:')[1].includes(reply(n - 1)));
        assert.ok(!epoch.handoff.includes(reply(n - 1)));
        assert.ok(epoch.handoff.includes(`決定${n - 2}:`));
      } else assert.equal(epoch.generation, generation);
      generation = epoch.generation;
    }
    assert.ok(switches >= 3, `switches: ${switches}`);
    const saved = checkpoints(f);
    assert.equal(saved.filter(row => row.status === 'committed').length, switches);
    assert.ok(saved.every(row => (row.summary_tokens as number) <= 400 && estimateTokens(row.summary as string) === row.summary_tokens));
    assert.equal(f.registry.db.prepare('SELECT count(*) AS n FROM conversation_epochs').get()!.n, switches + 1);
    assert.equal(f.registry.chatHistory().length, 40);
    assert.equal(f.store.contextSearch({ query: '決定3:い' }).length, 1);
  } finally { f.registry.close(); }
});

test('a failed switch keeps the generation and its transcript; the prepared checkpoint survives a restart and is then committed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tatsuta-compaction-')), path = join(dir, 'state.sqlite');
  let f = setup({ budgetTokens: 2140, summaryTokens: 600 }, path);
  try {
    for (let n = 1; n <= 6; n++) complete(f, `t${n}`, question(n), answer(n));
    const prepared = checkpoints(f)[0];
    f.registry.db.exec("CREATE TRIGGER fail_switch BEFORE INSERT ON conversation_epochs BEGIN SELECT RAISE(ABORT,'disk failure'); END");
    assert.throws(() => f.compaction.prepare(question(7), ''), /disk failure/);
    assert.equal(f.compaction.current().generation, 1); assert.equal(f.compaction.current().handoff, '');
    assert.equal(checkpoints(f)[0].status, 'prepared'); assert.equal(checkpoints(f)[0].last_sequence, 6);
    const kept = f.registry.chatTurn('t7', question(7), '', [], f.compaction.current()).steps[0].description;
    for (let n = 1; n <= 6; n++) assert.ok(kept.includes(question(n)));
    const plan = f.registry.chatPlan('t7');
    plan.status = 'succeeded'; plan.steps[0].status = 'succeeded'; plan.steps[0].result = answer(7); f.registry.savePlan(plan);

    f.registry.close(); f = setup({ budgetTokens: 2140, summaryTokens: 600 }, path);
    assert.equal(f.compaction.current().generation, 1); assert.equal(checkpoints(f)[0].status, 'prepared');
    f.registry.db.exec('DROP TRIGGER fail_switch');
    const epoch = f.compaction.prepare(question(8), '');
    assert.equal(epoch.switched, true); assert.equal(epoch.generation, 2); assert.equal(epoch.since, 7);
    assert.equal(checkpoints(f).length, 1); assert.equal(checkpoints(f)[0].id, prepared.id); assert.equal(checkpoints(f)[0].status, 'committed');
  } finally { f.registry.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('an invalid summary blocks the checkpoint instead of dropping context', () => {
  const f = setup({ budgetTokens: 2140, summaryTokens: 5 });
  try {
    for (let n = 1; n <= 5; n++) complete(f, `t${n}`, question(n), answer(n));
    assert.throws(() => f.compaction.prepare(question(6), ''), /上限/);
    assert.equal(checkpoints(f).length, 0); assert.equal(f.compaction.current().generation, 1);
  } finally { f.registry.close(); }
});

test('a removed memory does not return through the handoff summary', () => {
  const f = setup({ budgetTokens: 2140, summaryTokens: 600 });
  try {
    for (let n = 1; n <= 7; n++) complete(f, `t${n}`, question(n), answer(n));
    assert.match(f.compaction.current().handoff, /回答6/);
    const document = f.registry.db.prepare('SELECT id FROM context_documents WHERE source=?').get('chat:t6:assistant')!;
    f.store.contextRemove({ id: document.id });
    const epoch = f.compaction.prepare(question(8), '');
    assert.doesNotMatch(epoch.handoff, /回答6/); assert.match(epoch.handoff, /質問6/);
    assert.ok(estimateTokens(epoch.handoff) <= 600);
    assert.doesNotMatch(checkpoints(f).map(row => row.summary).join('\n'), /回答6/);
    assert.equal(f.registry.db.prepare('SELECT count(*) AS n FROM context_documents WHERE source=?').get('chat:t6:assistant')!.n, 0);
  } finally { f.registry.close(); }
});

test('chat switches before a normal turn, reports it, keeps the visible history and continues when a switch cannot be saved', async () => {
  const registry = new WorkerRegistry();
  registry.setDefault('main', { backend: 'codex', model: 'model', workspaceId: 'ws' });
  const store = new Management(registry);
  let turn = 0;
  const executor = { isBusy: () => false, getActivity: () => undefined, run: async (projectId: string, planId: string) => {
    const plan = registry.getPlan(projectId, planId), step = plan.steps.at(-1)!;
    step.status = 'succeeded'; step.result = JSON.stringify({ message: `決定${turn}:` + 'い'.repeat(300), toolCalls: [] });
    plan.status = 'succeeded'; registry.savePlan(plan);
  } };
  const tools = { list: () => [], connectionSettings: () => ({}) };
  // The fixed instructions take 60% of the budget, so a few turns reach both thresholds.
  const budgetTokens = Math.ceil(estimateTokens(new Chat(store, tools as any, executor as any).prompt()) / 0.6);
  const chat = new Chat(store, tools as any, executor as any, { budgetTokens });
  const prompt = (id: string) => registry.chatPlan(id).steps[0].description;
  const send = async () => {
    const id = `t${++turn}`;
    chat.submit(id, `依頼${turn}:` + 'あ'.repeat(300));
    await until(() => chat.history().at(-1)?.id === id && chat.history().at(-1)!.status === 'succeeded');
    return id;
  };
  const errors = console.error; const logged: string[] = [];
  try {
    while (chat.compaction.current().generation === 1) { assert.ok(turn < 40, 'no switch'); await send(); }
    const first = turn, switchedId = `t${first}`;
    assert.ok(chat.history().at(-1)!.progress.some(p => String(p.message).includes('第2世代')));
    assert.ok(prompt(switchedId).includes('以前の会話の引き継ぎ要約'));
    assert.ok(!prompt(switchedId).includes('依頼1:' + 'あ'.repeat(300)));
    assert.equal(chat.history().length, first);
    assert.equal(chat.history()[0].response, '決定1:' + 'い'.repeat(300));
    const status = chat.contextStatus();
    assert.equal(status.generation, 2); assert.equal(status.budgetTokens, budgetTokens); assert.equal(status.lastCheckpoint!.status, 'committed');

    console.error = (...values: unknown[]) => { logged.push(values.join(' ')); };
    registry.db.exec("CREATE TRIGGER fail_switch BEFORE INSERT ON conversation_epochs BEGIN SELECT RAISE(ABORT,'disk failure'); END");
    let last = '';
    for (let n = 0; n <= first; n++) last = await send();
    assert.ok(logged.some(line => line.includes('disk failure')));
    assert.equal(chat.compaction.current().generation, 2);
    assert.equal(registry.db.prepare('SELECT status FROM checkpoints WHERE generation=2').get()!.status, 'prepared');
    // Nothing was dropped: every turn of the current generation is still sent in full.
    for (let n = first; n < turn; n++) assert.ok(prompt(last).includes(`依頼${n}:` + 'あ'.repeat(300)), `turn ${n}`);

    registry.db.exec('DROP TRIGGER fail_switch');
    await send();
    assert.equal(chat.compaction.current().generation, 3);
    assert.equal(chat.history().length, turn);
  } finally { console.error = errors; registry.close(); }
});

test('context status endpoint reports estimated usage and the active generation', async () => {
  const { server, registry } = createApp(':memory:', 'http://127.0.0.1:1');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/chat/context`);
    assert.equal(response.status, 200);
    const status = await response.json() as any;
    assert.equal(status.generation, 1); assert.equal(status.estimated, true); assert.equal(status.lastCheckpoint, null);
    assert.ok(status.usedTokens > 0 && status.budgetTokens > 0 && status.summaryLimitTokens > 0);
    assert.equal(status.ratio, status.usedTokens / status.budgetTokens);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); registry.close(); }
});
