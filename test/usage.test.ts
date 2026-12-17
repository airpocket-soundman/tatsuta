import { test } from 'node:test';
import assert from 'node:assert/strict';
import { xangiUsage } from '../src/usage.ts';

const window = (label: string, usedPercent: number, windowDurationMins: number, resetsAt?: number) => ({ label, usedPercent, windowDurationMins, resetsAt });
const answer = { providers: [
  { id: 'codex', sourceUpdatedAt: '2026-12-17T00:00:00Z', groups: [{ id: 'codex', windows: [window('5時間', 1, 300, 1_797_470_244), window('週次', 31, 10080)] }] },
  { id: 'claude-code', sourceUpdatedAt: '2026-12-17T00:00:01Z', groups: [{ id: 'claude', windows: [window('週次', 51, 10080), window('Fable週次', 76, 10080)] }] },
] };

test('limits come from xangi, the account-wide window wins and missing values stay unknown', async () => {
  let at = 1_000, calls = 0;
  const read = xangiUsage('http://xangi:18888', { now: () => at, fetcher: (async (url: any) => {
    calls++;
    assert.equal(String(url), 'http://xangi:18888/api/usage');
    return Response.json(answer);
  }) as typeof fetch });
  const found = (await read())!;
  assert.deepEqual(found.codex.fiveHour, { utilization: 1, resetsAt: new Date(1_797_470_244_000).toISOString() });
  assert.deepEqual(found.codex.sevenDay, { utilization: 31, resetsAt: null });
  assert.equal(found.claude.fiveHour, null);
  assert.equal(found.claude.sevenDay?.utilization, 51);
  assert.equal(found.claude.fetchedAt, '2026-12-17T00:00:01Z');
  at += 179_000; await read(); assert.equal(calls, 1);
  at += 1_000; await read(); assert.equal(calls, 2);
});

test('an account xangi does not report says so, and an unreachable xangi is null', async () => {
  const partial = await xangiUsage('http://x', { fetcher: (async () => Response.json({ providers: [] })) as typeof fetch })();
  assert.match(partial!.claude.message!, /取得できません/);
  assert.equal(await xangiUsage('http://x', { fetcher: (async () => new Response('', { status: 503 })) as typeof fetch })(), null);
  assert.equal(await xangiUsage('http://127.0.0.1:1')(), null);
});
