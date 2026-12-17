import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { Reminders } from '../src/reminders.ts';
import { WorkerRegistry } from '../src/workers.ts';
import { Management } from '../src/management.ts';
import { MainTools } from '../src/main-tools.ts';
import { createApp } from '../src/server.ts';

const START = Date.parse('2026-12-16T00:00:00Z');
const DAY = 86_400_000;
function setup() {
  const clock = { now: START };
  const db = new DatabaseSync(':memory:');
  return { db, clock, reminders: new Reminders(db, () => clock.now) };
}
const at = (offset: number) => new Date(START + offset).toISOString();

test('the table has the requested columns and input is validated', () => {
  const { db, reminders } = setup();
  assert.deepEqual(db.prepare('PRAGMA table_info(reminders)').all().map(c => c.name), ['id', 'text', 'due_at', 'repeat', 'done', 'created_at']);
  assert.equal(reminders.create({ text: ' 会議 ', due_at: '2026-12-17T09:00:00+09:00' }).due_at, '2026-12-17T00:00:00.000Z');
  for (const input of [{ text: '', due_at: at(1000) }, { text: 'a', due_at: '2026-12-17T09:00:00' },
    { text: 'a', due_at: '2027-02-30T09:00:00+09:00' }, { text: 'a', due_at: at(-1000) }, { text: 'a', due_at: at(1000), repeat: 'monthly' }])
    assert.throws(() => reminders.create(input), JSON.stringify(input));
  assert.equal(reminders.list().length, 1);
  assert.equal(reminders.create({ text: '過去開始', due_at: at(-1000), repeat: 'daily' }).due_at, at(DAY - 1000));
});

test('one-time reminders fire once; daily and weekly ones move to the next time', () => {
  const { clock, reminders } = setup();
  const single = reminders.create({ text: 'once', due_at: at(1000) });
  const daily = reminders.create({ text: 'daily', due_at: at(1000), repeat: 'daily' });
  const weekly = reminders.create({ text: 'weekly', due_at: at(1000), repeat: 'weekly' });
  assert.equal(reminders.fire(), 0);
  clock.now = START + 1000;
  assert.equal(reminders.fire(), 3);
  assert.equal(reminders.fire(), 0);
  const find = (id: string) => reminders.list(true).find(r => r.id === id)!;
  assert.equal(find(single.id).done, true);
  assert.equal(find(daily.id).due_at, at(DAY + 1000));
  assert.equal(find(weekly.id).due_at, at(7 * DAY + 1000));
  assert.equal(reminders.list().length, 2);
  assert.equal(reminders.events().length, 3);
  // Three days stopped: the daily one is reported once, not three times.
  clock.now = START + 4 * DAY + 5000;
  assert.equal(reminders.fire(), 1);
  assert.equal(find(daily.id).due_at, at(5 * DAY + 1000));
});

test('main tools register, list and delete; a repeated requestId does not duplicate', async () => {
  const registry = new WorkerRegistry();
  try {
    const reminders = new Reminders(registry.db);
    const tools = new MainTools(new Management(registry), {} as any, {} as any, undefined, undefined, reminders);
    const args = { text: '水やり', due_at: '2099-01-01T09:00:00+09:00', repeat: 'weekly', requestId: 'r1' };
    const created = await tools.call('reminder_create', args);
    assert.deepEqual(await tools.call('reminder_create', args), created);
    assert.equal((await tools.call('reminder_list', {}) as any[]).length, 1);
    await assert.rejects(tools.call('reminder_create', { ...args, requestId: 'r2', repeat: 'hourly' }), /選択肢/);
    assert.deepEqual(await tools.call('reminder_delete', { id: (created as any).id }), { removed: true });
    await assert.rejects(tools.call('reminder_delete', { id: (created as any).id }), /見つかりません/);
  } finally { registry.close(); }
});

test('HTTP API and the event stream', async t => {
  const app = createApp(':memory:', 'http://127.0.0.1:1');
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const abort = new AbortController();
  t.after(() => { abort.abort(); app.server.closeAllConnections(); app.server.close(); app.reminders.stop(); });
  const base = `http://127.0.0.1:${(app.server.address() as any).port}`;
  const post = (body: unknown) => fetch(base + '/api/reminders', { method: 'POST', body: JSON.stringify(body) });

  const response = await post({ text: '通知テスト', due_at: new Date(Date.now() + 500).toISOString() });
  assert.equal(response.status, 201);
  const reminder = await response.json() as any;
  assert.equal((await post({ text: 'x', due_at: 'tomorrow' })).status, 400);
  assert.equal((await (await fetch(base + '/api/reminders')).json() as any).length, 1);

  const stream = await fetch(base + '/api/reminders/events', { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]) });
  assert.match(stream.headers.get('content-type')!, /text\/event-stream/);
  let received = '';
  for await (const chunk of stream.body!) {
    received += Buffer.from(chunk).toString('utf8');
    if (/event: reminder\ndata: .*\n\n/.test(received)) break;
  }
  assert.match(received, /通知テスト/);

  assert.equal((await fetch(`${base}/api/reminders/${reminder.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(`${base}/api/reminders/${reminder.id}`, { method: 'DELETE' })).status, 404);
});
