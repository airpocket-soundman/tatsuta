import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.ts';
import { Management } from '../src/management.ts';
import { Suggestions, cleanSettings, inQuietHours, parseSuggestions } from '../src/suggestions.ts';

function setup(reply = '{"suggestions":[{"title":"会議資料を整える","body":"10時の会議に向けて"}]}') {
  const app = createApp(':memory:', 'http://127.0.0.1:1');
  const calls: string[] = [];
  const client: any = { start: async (step: any) => { calls.push(step.description); return 'r' + calls.length; },
    get: async () => ({ status: 'succeeded', result: reply }), cancel: async () => {} };
  app.registry.setDefault?.('main', { backend: 'codex', model: 'm', workspaceId: 'w' });
  let now = Date.parse('2026-12-17T03:00:00Z');   // 12:00 in Tokyo
  const s = new Suggestions(new Management(app.registry), { client, usage: async () => null, busy: () => false, clock: () => now, pollMs: 1 });
  return { app, s, calls, advance: (ms: number) => { now += ms; } };
}

test('settings are validated and quiet hours cross midnight', () => {
  assert.throws(() => cleanSettings({ intervalMinutes: 5 }));
  assert.throws(() => cleanSettings({ quietFrom: '25:00' }));
  const q = { ...cleanSettings({}), quiet: true };
  assert.equal(inQuietHours(q, '23:30'), true);
  assert.equal(inQuietHours(q, '06:59'), true);
  assert.equal(inQuietHours(q, '12:00'), false);
  assert.equal(inQuietHours({ ...q, quiet: false }, '23:30'), false);
});

test('parses at most three well-formed suggestions', () => {
  const text = 'x' + JSON.stringify({ suggestions: [1, 2, 3, 4].map(i => ({ title: 't' + i, body: 'b' })).concat([{ title: '', body: 'b' } as any]) });
  assert.equal(parseSuggestions(text).length, 3);
  assert.throws(() => parseSuggestions('なし'));
});

test('does not call the model when there is nothing, nothing changed, or it is quiet or disabled', async () => {
  const { app, s, calls, advance } = setup();
  app.registry.db.exec('DELETE FROM reminders');
  assert.equal((await s.tick()).status, 'nothing-to-look-at');
  app.reminders.create({ text: '会議', due_at: '2099-01-01T01:00:00Z' });
  assert.equal((await s.tick()).status, 'generated');
  assert.equal(calls.length, 1);
  assert.equal(s.current().length, 1);
  assert.equal((await s.tick()).status, 'not-due');
  advance(4 * 3_600_000);
  assert.equal((await s.tick()).status, 'unchanged');   // due again, but the situation is the same
  assert.equal(calls.length, 1);
  app.reminders.create({ text: '歯医者', due_at: '2099-01-02T01:00:00Z' });
  advance(4 * 3_600_000);
  s.save({ quiet: true, quietFrom: '12:00', quietTo: '23:00' });
  assert.equal((await s.tick()).status, 'quiet');
  s.save({ quiet: false });
  assert.equal((await s.tick()).status, 'generated');
  assert.equal(calls.length, 2);
  s.save({ enabled: false }); advance(5 * 3_600_000);
  assert.equal((await s.tick()).status, 'disabled');
  assert.equal(calls.length, 2);
  assert.ok(!calls[1].includes('Z'), 'no clock in the snapshot');
});

test('records a failed call and shows no suggestion', async () => {
  const { app, s, calls } = setup('壊れた応答');
  app.reminders.create({ text: '会議', due_at: '2099-01-01T01:00:00Z' });
  await assert.rejects(() => s.tick());
  assert.equal(s.current().length, 0);
  assert.match(s.state().lastResult, /^failed/);
});

test('settings and notices work over the API', async t => {
  const app = createApp(':memory:', 'http://127.0.0.1:1');
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => { app.server.close(); });
  const base = `http://127.0.0.1:${(app.server.address() as any).port}`;
  const headers = { 'Content-Type': 'application/json' };
  const put = (body: unknown) => fetch(base + '/api/proactive/settings', { method: 'PUT', headers, body: JSON.stringify(body) });
  assert.equal((await put({ intervalMinutes: 1 })).status, 400);
  const saved = await (await put({ intervalMinutes: 60, quietFrom: '23:00' })).json();
  assert.equal(saved.intervalMinutes, 60);
  assert.equal((await (await fetch(base + '/api/proactive/settings')).json()).quietFrom, '23:00');
});
