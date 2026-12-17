import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Proactive, standardChecks } from '../src/proactive.ts';
import { createApp } from '../src/server.ts';

const limits = (utilization: number, message?: string) => ({ fiveHour: { utilization, resetsAt: '2026-12-17T05:00:00Z' }, sevenDay: null, fetchedAt: null, message });

function setup() {
  const app = createApp(':memory:', 'http://127.0.0.1:1');
  return { app, db: app.registry.db };
}

test('announces a finding once, resolves it, and announces it again when it returns', async () => {
  const { db } = setup();
  let found = [{ key: 'a', title: 't', body: 'b' }], broken = false;
  const proactive = new Proactive(db, [{ name: 'x', run: () => { if (broken) throw Error('down'); return found; } }]);
  await proactive.check(); await proactive.check();
  assert.equal(proactive.list().length, 1);
  broken = true; await proactive.check();
  assert.equal(proactive.list().length, 1);          // a failed check resolves nothing
  broken = false;
  assert.equal(proactive.dismiss(proactive.list()[0].id), true);
  await proactive.check();
  assert.equal(proactive.list().length, 0);          // dismissed stays dismissed while it lasts
  found = []; await proactive.check();
  found = [{ key: 'a', title: 't', body: 'b' }]; await proactive.check();
  assert.equal(proactive.list().length, 1);
});

test('reports stopped replies, a held queue, new plan failures, usage and the daily summary', async () => {
  const { app, db } = setup();
  const project = app.registry.createProject('案件', { backend: 'codex', model: 'm', workspaceId: 'w' });
  const old = app.registry.plan(project.id, [{ id: 's', role: 'implementation', dependsOn: [], description: '古い作業' }] as any);
  app.registry.savePlan({ ...old, status: 'failed' });
  db.exec('DELETE FROM proactive_state');            // as on the first start after an update
  let now = Date.parse('2026-12-16T23:00:00Z');       // 08:00 in Tokyo
  const checks = standardChecks({ db, clock: () => now, digestAt: '09:00',
    turns: () => [{ id: 't', message: '依頼', status: 'paused', uncertain: false, active: false, error: '' }],
    queue: () => ({ held: true, waiting: 2 }), mainBackend: () => 'codex',
    usage: async () => ({ codex: limits(95), claude: limits(99) }) });
  const fresh = app.registry.plan(project.id, [{ id: 's', role: 'implementation', dependsOn: [], description: '新しい作業' }] as any);
  app.registry.savePlan({ ...fresh, status: 'failed' });
  app.reminders.create({ text: '会議', due_at: '2099-01-01T00:00:00Z' });
  db.prepare('UPDATE reminders SET due_at=?').run('2026-12-17T01:00:00.000Z');
  const proactive = new Proactive(db, checks, () => now);
  await proactive.check();
  assert.deepEqual(proactive.list().map(n => n.title).sort(), ['Codexの5時間枠が残りわずかです', '「案件」の作業が失敗しました', '待機列が保留中です', '返信が止まっています'].sort());
  assert.ok(proactive.list().some(n => n.body.includes('新しい作業')));
  now += 3_600_000;                                    // 09:00
  await proactive.check();
  assert.match(proactive.list().find(n => n.title === '今日のまとめ')!.body, /予定 10:00 会議/);
});

test('lists and dismisses notices over the API', async t => {
  const { app, db } = setup();
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => { app.server.close(); });
  const base = `http://127.0.0.1:${(app.server.address() as any).port}`;
  await app.proactive.check();
  db.prepare("INSERT INTO proactive_notices (check_name,key,title,body,created_at) VALUES ('manual','k','題','本文',?)").run(new Date().toISOString());
  const [notice] = await (await fetch(base + '/api/proactive')).json() as any[];
  assert.equal(notice.title, '題');
  assert.equal((await fetch(`${base}/api/proactive/${notice.id}`, { method: 'DELETE' })).status, 200);
  assert.deepEqual(await (await fetch(base + '/api/proactive')).json(), []);
  assert.equal((await fetch(base + '/api/proactive/999', { method: 'DELETE' })).status, 404);
});
