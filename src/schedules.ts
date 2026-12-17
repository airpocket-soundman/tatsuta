import type { DatabaseSync } from 'node:sqlite';
import type { XangiClient } from './executor.ts';

// Timed agent work is xangi's scheduler. Only the schedules registered here can be listed or removed,
// so the ones the user made in xangi stay untouched.
export const scheduleTimeZone = () => process.env.XANGI_SCHEDULE_TIMEZONE || 'UTC';

export class XangiSchedules {
  private db: DatabaseSync;
  private client: XangiClient;
  constructor(db: DatabaseSync, client: XangiClient) {
    this.db=db; this.client=client;
    db.exec('CREATE TABLE IF NOT EXISTS xangi_schedules (id TEXT PRIMARY KEY, created_at TEXT NOT NULL)');
  }
  async create(input: {type:'once'|'cron';message:string;run_at?:string;expression?:string;label?:string}) {
    if (input.type === 'once' && !/T.*(Z|[+-]\d{2}:\d{2})$/.test(input.run_at ?? '')) throw new Error('run_atはタイムゾーン付きのISO 8601で指定してください');
    if (input.type === 'cron' && (input.expression ?? '').trim().split(/\s+/).length !== 5) throw new Error('expressionは5項目のcron式で指定してください');
    const { schedule } = await this.client.request('/api/schedules', { platform: 'web', type: input.type, message: input.message,
      runAt: input.run_at, expression: input.expression, label: input.label });
    if (typeof schedule?.id !== 'string') throw new Error('xangiの予定登録を確認できません');
    this.db.prepare('INSERT OR REPLACE INTO xangi_schedules VALUES (?,?)').run(schedule.id, new Date().toISOString());
    return { ...schedule, timeZone: scheduleTimeZone() };
  }
  async list() {
    const own = new Set(this.db.prepare('SELECT id FROM xangi_schedules').all().map(row => row.id as string));
    const { schedules } = await this.client.request('/api/schedules');
    return { timeZone: scheduleTimeZone(), schedules: (schedules as any[]).filter(item => own.has(item.id)) };
  }
  async remove(id: string) {
    if (!this.db.prepare('SELECT id FROM xangi_schedules WHERE id=?').get(id)) throw new Error('Tatsutaが登録した予定ではありません');
    await this.client.request('/api/schedules/' + encodeURIComponent(id), undefined, 30_000, 'DELETE');
    this.db.prepare('DELETE FROM xangi_schedules WHERE id=?').run(id);
    return { removed: true };
  }
}
