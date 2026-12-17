import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';

export const repeats = ['none', 'daily', 'weekly'] as const;
export type Repeat = typeof repeats[number];
export type Reminder = { id: string; text: string; due_at: string; repeat: Repeat; done: boolean; created_at: string };
export type ReminderEvent = { seq: number; reminder_id: string; text: string; due_at: string; repeat: Repeat; fired_at: string };

const DAY = 86_400_000;
// Fixed intervals. Zones with daylight saving time would drift by the offset change; Japan has none.
const intervals: Record<Repeat, number> = { none: 0, daily: DAY, weekly: 7 * DAY };

export const timeZone = () => process.env.REMINDER_TIMEZONE || 'Asia/Tokyo';

/** ISO 8601 in the reminder time zone with its offset, e.g. 2026-12-17T09:00:00+09:00 */
export function localTime(at: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone(), hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'longOffset',
  }).formatToParts(at).map(part => [part.type, part.value]));
  const offset = parts.timeZoneName.replace('GMT', '') || '+00:00';
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}

// An offset is mandatory: a bare local time would silently be read in the server's zone (UTC in Docker).
function parseDue(value: unknown) {
  const match = typeof value === 'string'
    && /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (match) {
    const [, year, month, day] = match.map(Number);
    const calendar = new Date(Date.UTC(year, month - 1, day));
    const time = Date.parse(value as string);
    if (calendar.getUTCMonth() === month - 1 && calendar.getUTCDate() === day && Number.isFinite(time)) return time;
  }
  throw new Error('due_atはタイムゾーン付きのISO 8601で指定してください（例：2026-12-17T09:00:00+09:00）');
}

const nextAfter = (due: number, interval: number, now: number) => due + (Math.floor((now - due) / interval) + 1) * interval;
const toReminder = (row: any): Reminder => ({ ...row, done: row.done === 1 });

export class Reminders {
  private db: DatabaseSync;
  private clock: () => number;
  private clients = new Set<{ res: ServerResponse; last: number }>();
  private timer?: NodeJS.Timeout;
  private beat = 0;

  constructor(db: DatabaseSync, clock: () => number = Date.now) {
    this.db = db;
    this.clock = clock;
    db.exec(`CREATE TABLE IF NOT EXISTS reminders (
        id TEXT PRIMARY KEY, text TEXT NOT NULL, due_at TEXT NOT NULL,
        repeat TEXT NOT NULL DEFAULT 'none' CHECK(repeat IN ('none','daily','weekly')),
        done INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS reminders_due ON reminders(done, due_at);
      CREATE TABLE IF NOT EXISTS reminder_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, reminder_id TEXT NOT NULL, text TEXT NOT NULL,
        due_at TEXT NOT NULL, repeat TEXT NOT NULL, fired_at TEXT NOT NULL
      );`);
  }

  create(input: { text?: unknown; due_at?: unknown; repeat?: unknown }): Reminder {
    const text = typeof input?.text === 'string' ? input.text.trim() : '';
    if (!text || text.length > 500) throw new Error('textは1〜500文字で指定してください');
    const repeat = (input.repeat ?? 'none') as Repeat;
    if (!repeats.includes(repeat)) throw new Error('repeatはnone・daily・weeklyのいずれかです');
    const now = this.clock();
    let due = parseDue(input.due_at);
    if (due <= now) {
      if (repeat === 'none') throw new Error(`due_atが過去の日時です（現在：${localTime(new Date(now))}）`);
      due = nextAfter(due, intervals[repeat], now);
    }
    const reminder: Reminder = { id: randomUUID(), text, due_at: new Date(due).toISOString(), repeat, done: false, created_at: new Date(now).toISOString() };
    this.db.prepare('INSERT INTO reminders (id,text,due_at,repeat,done,created_at) VALUES (?,?,?,?,0,?)')
      .run(reminder.id, reminder.text, reminder.due_at, repeat, reminder.created_at);
    return reminder;
  }

  list(includeDone = false): Reminder[] {
    return this.db.prepare(`SELECT * FROM reminders ${includeDone ? '' : 'WHERE done=0'} ORDER BY done, due_at LIMIT 200`)
      .all().map(toReminder);
  }

  remove(id: string) { return Number(this.db.prepare('DELETE FROM reminders WHERE id=?').run(id).changes) > 0; }

  events(after = 0): ReminderEvent[] {
    const since = new Date(this.clock() - 7 * DAY).toISOString();
    return this.db.prepare('SELECT * FROM (SELECT * FROM reminder_events WHERE seq>? AND fired_at>=? ORDER BY seq DESC LIMIT 50) ORDER BY seq')
      .all(after, since) as unknown as ReminderEvent[];
  }

  /** Records an event for each due reminder. Occurrences missed while stopped are reported once. */
  fire() {
    const now = this.clock(), firedAt = new Date(now).toISOString();
    const due = this.db.prepare('SELECT * FROM reminders WHERE done=0 AND due_at<=? ORDER BY due_at').all(firedAt).map(toReminder);
    if (!due.length) return 0;
    this.db.exec('SAVEPOINT fire_reminders');
    try {
      for (const r of due) {
        this.db.prepare('INSERT INTO reminder_events (reminder_id,text,due_at,repeat,fired_at) VALUES (?,?,?,?,?)')
          .run(r.id, r.text, r.due_at, r.repeat, firedAt);
        if (r.repeat === 'none') this.db.prepare('UPDATE reminders SET done=1 WHERE id=?').run(r.id);
        else this.db.prepare('UPDATE reminders SET due_at=? WHERE id=?')
          .run(new Date(nextAfter(Date.parse(r.due_at), intervals[r.repeat], now)).toISOString(), r.id);
      }
      this.db.prepare('DELETE FROM reminder_events WHERE fired_at<?').run(new Date(now - 30 * DAY).toISOString());
      this.db.exec('RELEASE fire_reminders');
    } catch (error) { this.db.exec('ROLLBACK TO fire_reminders; RELEASE fire_reminders'); throw error; }
    return due.length;
  }

  private send(client: { res: ServerResponse; last: number }) {
    for (const event of this.events(client.last)) {
      client.res.write(`id: ${event.seq}\nevent: reminder\ndata: ${JSON.stringify(event)}\n\n`);
      client.last = event.seq;
    }
  }

  /** Server-Sent Events. EventSource sends Last-Event-ID on reconnect, so nothing is repeated or lost. */
  stream(req: IncomingMessage, res: ServerResponse) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n');
    const last = Number(req.headers['last-event-id']);
    const client = { res, last: Number.isSafeInteger(last) && last > 0 ? last : 0 };
    this.clients.add(client);
    res.on('close', () => this.clients.delete(client));
    this.send(client);
  }

  tick() {
    this.fire();
    // A comment line every 20 seconds keeps proxies from dropping an idle stream.
    const heartbeat = this.clock() - this.beat >= 20_000;
    if (heartbeat) this.beat = this.clock();
    for (const client of this.clients) {
      this.send(client);
      if (heartbeat) client.res.write(': keep-alive\n\n');
    }
  }

  start(everyMs = 1000) {
    const run = () => { try { this.tick(); } catch (error) { console.error('Reminders:', String(error)); } };
    this.stop();
    run();
    this.timer = setInterval(run, everyMs);
    this.timer.unref();
  }

  stop() { clearInterval(this.timer); this.timer = undefined; }
}
