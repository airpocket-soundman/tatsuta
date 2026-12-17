// Notices Tatsuta raises on its own. The checks only read local state and xangi's usage API,
// so running them costs no model call. Screens poll GET /api/proactive; nothing is pushed to a closed app.
import type { DatabaseSync } from 'node:sqlite';
import { localTime } from './reminders.ts';
import type { Limits } from './usage.ts';

/** `key` identifies one occurrence: the same key is announced once while it lasts. */
export type Finding = { key: string; title: string; body: string };
export type Notice = Finding & { id: number; createdAt: string; source: string };
export type Check = { name: string; run: () => Finding[] | Promise<Finding[]> };

const DAY = 86_400_000;

export class Proactive {
  private db: DatabaseSync;
  private checks: Check[];
  private clock: () => number;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(db: DatabaseSync, checks: Check[], clock: () => number = Date.now) {
    this.db = db;
    this.checks = checks;
    this.clock = clock;
    db.exec(`CREATE TABLE IF NOT EXISTS proactive_notices (
      id INTEGER PRIMARY KEY AUTOINCREMENT, check_name TEXT NOT NULL, key TEXT NOT NULL,
      title TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0, dismissed INTEGER NOT NULL DEFAULT 0
    )`);
  }

  /** Runs every check once. A call made while one is running joins it. */
  check() {
    return this.running ??= this.runAll().finally(() => { this.running = undefined; });
  }

  private async runAll() {
    for (const check of this.checks) {
      // A check that fails keeps its notices: "could not look" is not "resolved".
      try { this.record(check.name, await check.run()); }
      catch (error) { console.error(`Proactive ${check.name}:`, String(error)); }
    }
    this.db.prepare('DELETE FROM proactive_notices WHERE resolved=1 AND created_at<?').run(new Date(this.clock() - 30 * DAY).toISOString());
  }

  private record(name: string, findings: Finding[]) {
    const open = this.db.prepare('SELECT id,key FROM proactive_notices WHERE check_name=? AND resolved=0').all(name);
    const current = new Set(findings.map(finding => finding.key));
    for (const row of open) if (!current.has(row.key as string)) this.db.prepare('UPDATE proactive_notices SET resolved=1 WHERE id=?').run(row.id);
    const known = new Set(open.map(row => row.key));
    for (const { key, title, body } of findings) {
      if (known.has(key)) continue;
      this.db.prepare('INSERT INTO proactive_notices (check_name,key,title,body,created_at) VALUES (?,?,?,?,?)')
        .run(name, key, title, body.slice(0, 500), new Date(this.clock()).toISOString());
      known.add(key);
    }
  }

  list(): Notice[] {
    return this.db.prepare('SELECT id,key,title,body,created_at AS createdAt,check_name AS source FROM proactive_notices WHERE resolved=0 AND dismissed=0 ORDER BY id DESC LIMIT 20')
      .all() as unknown as Notice[];
  }

  dismiss(id: number) { return Number(this.db.prepare('UPDATE proactive_notices SET dismissed=1 WHERE id=?').run(id).changes) > 0; }

  start(everyMs = 60_000) {
    this.stop();
    const run = () => void this.check().catch(error => console.error('Proactive:', String(error)));
    run();
    this.timer = setInterval(run, everyMs);
    this.timer.unref();
  }

  stop() { clearInterval(this.timer); this.timer = undefined; }
}

type Turn = { id: string; message: string; status: string; uncertain: boolean; active: boolean; error: string };
type Sources = {
  db: DatabaseSync;
  turns: () => Turn[];
  queue: () => { held: boolean; waiting: number };
  usage: () => Promise<{ claude: Limits; codex: Limits } | null>;
  mainBackend: () => string | undefined;
  /** Standing model suggestions (read from storage; no model call here). */
  suggestions?: () => Finding[];
  /** HH:MM in the reminder time zone for the daily summary; anything else turns it off. */
  digestAt?: string;
  clock?: () => number;
};

const short = (text: string) => text.length > 60 ? text.slice(0, 60) + '…' : text;

export function standardChecks({ db, turns, queue, usage, mainBackend, suggestions, digestAt = '09:00', clock = Date.now }: Sources): Check[] {
  // Failures older than this feature are history, not news.
  db.exec('CREATE TABLE IF NOT EXISTS proactive_state (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.prepare("INSERT OR IGNORE INTO proactive_state SELECT 'plans_after', COALESCE(MAX(rowid),0) FROM worker_plans").run();
  const plansAfter = Number(db.prepare("SELECT value FROM proactive_state WHERE name='plans_after'").get()!.value);

  return [
    ...(suggestions ? [{ name: 'suggest', run: suggestions }] : []),
    { name: 'chat', run() {
      const found: Finding[] = turns().filter(turn => !turn.active && ['paused', 'stop_failed'].includes(turn.status))
        .map(turn => ({ key: `${turn.id}:${turn.status}`, title: '返信が止まっています',
          body: `「${short(turn.message)}」への返信が止まっていて、後のメッセージも進みません。画面で再開か停止を選んでください。` }));
      const { held, waiting } = queue();
      if (held && waiting) found.push({ key: 'queue-held', title: '待機列が保留中です', body: `${waiting}件のメッセージが送られずに待っています。「待機列の処理を開始」で再開できます。` });
      return found;
    } },
    { name: 'plans', run() {
      // Chat replies are plans too; their failures are already shown in the conversation.
      return db.prepare(`SELECT w.id, w.body, p.name FROM worker_plans w JOIN worker_projects p ON p.id=w.project_id
          WHERE w.rowid>? AND w.project_id NOT IN (SELECT project_id FROM chat_state) ORDER BY w.rowid DESC LIMIT 100`).all(plansAfter)
        .flatMap(row => {
          const plan = JSON.parse(row.body as string);
          if (!['failed', 'paused'].includes(plan.status)) return [];
          const step = plan.steps.find((s: any) => ['failed', 'unknown'].includes(s.status));
          return [{ key: `${row.id}:${plan.status}`, title: `「${short(row.name as string)}」の作業が${plan.status === 'failed' ? '失敗しました' : '中断しています'}`,
            body: short(step?.error || step?.description || plan.steps.at(-1)?.description || '') }];
        });
    } },
    { name: 'usage', async run() {
      const limits = await usage();
      if (!limits) return [];
      // Only the account the main chat is using is worth interrupting for.
      const provider = mainBackend() === 'codex' ? 'codex' : mainBackend() === 'claude-code' ? 'claude' : null;
      if (!provider) return [];
      const mine = limits[provider], label = provider === 'codex' ? 'Codex' : 'Claude';
      const found: Finding[] = [];
      for (const [field, name] of [['fiveHour', '5時間枠'], ['sevenDay', '週間枠']] as const) {
        const window = mine[field];
        if (window && window.utilization >= 90) found.push({ key: `${provider}:${field}:${window.resetsAt?.slice(0, 13)}`, title: `${label}の${name}が残りわずかです`,
          body: `${Math.round(window.utilization)}% 使用` + (window.resetsAt ? `。リセットは ${localTime(new Date(window.resetsAt)).slice(5, 16).replace('T', ' ')}` : '') });
      }
      return found;
    } },
    { name: 'digest', run() {
      const now = localTime(new Date(clock())), today = now.slice(0, 10);
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(digestAt) || now.slice(11, 16) < digestAt) return [];
      const due = db.prepare('SELECT text,due_at FROM reminders WHERE done=0 ORDER BY due_at').all()
        .map(row => ({ text: row.text as string, at: localTime(new Date(row.due_at as string)) }))
        .filter(row => row.at.startsWith(today));
      const next = db.prepare(`SELECT p.name, d.next_action AS action FROM project_details d JOIN worker_projects p ON p.id=d.project_id
          WHERE d.status='active' AND d.next_action<>'' ORDER BY d.updated_at DESC LIMIT 3`).all();
      const lines = [...due.map(row => `予定 ${row.at.slice(11, 16)} ${short(row.text)}`), ...next.map(row => `${row.name}：${short(row.action as string)}`)];
      return lines.length ? [{ key: today, title: '今日のまとめ', body: lines.join('\n') }] : [];
    } },
  ];
}
