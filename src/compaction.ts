import { randomUUID } from 'node:crypto';
import type { Management } from './management.ts';

const CONVERSATION = 'main';
const PREPARE_RATIO = 0.7;
const SWITCH_RATIO = 0.85;
// The newest turns stay verbatim in the next generation so a short follow-up keeps its referent.
const KEEP_TURNS = 2;
const KEEP_RATIO = 0.1;
const now = () => new Date().toISOString();
const positive = (value: unknown, fallback: number) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
};

/** No tokenizer covers every backend, so this is a conservative estimate and is recorded as one. */
export function estimateTokens(text: string) {
  let ascii = 0, other = 0;
  for (const character of text) { if (character.codePointAt(0)! < 128) ascii++; else other++; }
  return Math.ceil(ascii / 3 + other);
}

export type Epoch = { sessionId: string; generation: number; since: number; handoff: string; checkpointId: string | null };

/** Input budget, checkpoints and generation switching for the main conversation. */
export class Compaction {
  private store: Management;
  readonly budget: number;
  readonly summaryLimit: number;
  constructor(store: Management, options: { budgetTokens?: number; summaryTokens?: number } = {}) {
    this.store = store;
    this.budget = positive(options.budgetTokens ?? process.env.MAIN_CONTEXT_BUDGET_TOKENS, 24_000);
    this.summaryLimit = positive(options.summaryTokens ?? process.env.MAIN_HANDOFF_SUMMARY_TOKENS, 2_000);
    // Sequences are chat_turns rowids. A checkpoint summarises originals up to last_sequence;
    // the generation it opens sends only later turns verbatim.
    store.registry.db.exec(`
      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY, conversation TEXT NOT NULL, generation INTEGER NOT NULL,
        first_sequence INTEGER NOT NULL, last_sequence INTEGER NOT NULL,
        summary TEXT NOT NULL, summary_tokens INTEGER NOT NULL,
        used_tokens INTEGER NOT NULL, budget_tokens INTEGER NOT NULL, tokens_estimated INTEGER NOT NULL DEFAULT 1,
        old_session TEXT NOT NULL, new_session TEXT,
        status TEXT NOT NULL CHECK(status IN ('prepared','committed')),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, committed_at TEXT,
        UNIQUE(conversation, generation)
      );
      CREATE TABLE IF NOT EXISTS conversation_epochs (
        session_id TEXT PRIMARY KEY, conversation TEXT NOT NULL, generation INTEGER NOT NULL,
        from_sequence INTEGER NOT NULL, handoff_checkpoint TEXT REFERENCES checkpoints(id),
        created_at TEXT NOT NULL, UNIQUE(conversation, generation)
      );
      CREATE TABLE IF NOT EXISTS conversation_state (
        conversation TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES conversation_epochs(session_id)
      );
    `);
  }
  private atomic<T>(name: string, work: () => T): T {
    const db = this.store.registry.db;
    db.exec('SAVEPOINT ' + name);
    try { const result = work(); db.exec('RELEASE ' + name); return result; }
    catch (error) { db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`); throw error; }
  }
  /** The active generation. The first one covers the whole saved conversation. */
  current(): Epoch {
    const db = this.store.registry.db;
    const read = () => db.prepare(`SELECT e.session_id AS sessionId, e.generation, e.from_sequence AS since,
      e.handoff_checkpoint AS checkpointId, c.summary FROM conversation_state s
      JOIN conversation_epochs e ON e.session_id=s.session_id
      LEFT JOIN checkpoints c ON c.id=e.handoff_checkpoint WHERE s.conversation=?`).get(CONVERSATION);
    let row = read();
    if (!row) {
      this.atomic('context_first_epoch', () => {
        const session = randomUUID();
        db.prepare('INSERT INTO conversation_epochs VALUES (?,?,1,0,NULL,?)').run(session, CONVERSATION, now());
        db.prepare('INSERT INTO conversation_state VALUES (?,?)').run(CONVERSATION, session);
      });
      row = read()!;
    }
    return { sessionId: row.sessionId as string, generation: Number(row.generation), since: Number(row.since),
      handoff: (row.summary as string | null) ?? '', checkpointId: (row.checkpointId as string | null) ?? null };
  }
  /**
   * Builds the handoff from the original turns up to `last`, newest first, within the summary limit.
   * It never summarises an earlier summary, cites the memory IDs of the originals, and skips removed ones.
   */
  private summarize(last: number, generation: number) {
    const db = this.store.registry.db;
    const turns = this.store.registry.chatHistory().filter(turn => turn.status === 'succeeded' && turn.sequence <= last);
    const clip = (text: string, max: number) => {
      const flat = text.replace(/\s+/g, ' ').trim();
      return flat.length > max ? flat.slice(0, max) + '…' : flat;
    };
    const part = (label: string, title: string, source: string, body: string, max: number) => {
      if (!body.trim() || db.prepare('SELECT source FROM context_tombstones WHERE source=?').get(source)) return '';
      // The original must stay retrievable from the memory DB before the transcript leaves the prompt.
      const id = db.prepare('SELECT id FROM context_documents WHERE source=?').get(source)?.id
        ?? this.store.contextSave({ title, body: body.slice(0, 100_000), source }, true)?.id;
      return `[${label} 記憶ID:${id}] ${clip(body, max)}`;
    };
    const header = (omitted: number) => `第${generation}世代までの会話の原文から機械的に抜粋した引き継ぎ要約です（対象${turns.length}件、古い${omitted}件は省略）。`
      + '全文は長期記憶DBにあります。詳細が必要なら context_search で検索し、記憶IDを context_get に渡して原文を確認してください。\n';
    const lines: string[] = [];
    let used = estimateTokens(header(turns.length));
    for (let index = turns.length - 1; index >= 0; index--) {
      const turn = turns[index];
      const line = [part('ユーザー', 'ユーザーの発言', `chat:${turn.id}:user`, turn.message || '画像の添付', 160),
        part('Tatsuta', 'Tatsutaの応答', `chat:${turn.id}:assistant`, turn.response, 240)].filter(Boolean).join('\n  ');
      if (!line) continue;
      const cost = estimateTokens(`- ${line}\n`);
      if (used + cost > this.summaryLimit) break;
      lines.unshift(`- ${line}`); used += cost;
    }
    const summary = header(turns.length - lines.length) + lines.join('\n');
    const tokens = estimateTokens(summary);
    if (tokens > this.summaryLimit) throw new Error('引き継ぎ要約が上限を超えています');
    return { summary, tokens };
  }
  /** A removed memory must not return through a handoff: rebuild the summaries in use, blank the historical ones. */
  private purge(epoch: Epoch) {
    const db = this.store.registry.db;
    const stale = db.prepare(`SELECT id,generation,last_sequence,status FROM checkpoints c WHERE c.conversation=? AND c.summary<>''
      AND EXISTS (SELECT 1 FROM context_tombstones t WHERE t.source LIKE 'chat:%' AND t.removed_at>=c.updated_at)`).all(CONVERSATION);
    if (!stale.length) return;
    this.atomic('context_purge', () => {
      for (const row of stale) {
        const next = row.id === epoch.checkpointId || row.status === 'prepared'
          ? this.summarize(Number(row.last_sequence), Number(row.generation)) : { summary: '', tokens: 0 };
        db.prepare('UPDATE checkpoints SET summary=?,summary_tokens=?,updated_at=? WHERE id=?').run(next.summary, next.tokens, now(), row.id);
      }
    });
  }
  private measure(epoch: Epoch, input: string, instructions: string, history = this.store.registry.chatHistory()) {
    const registry = this.store.registry;
    return estimateTokens([registry.defaults().main?.instructions ?? '', instructions, epoch.handoff,
      JSON.stringify(registry.chatContext(history, epoch.since)), input].join('\n'));
  }
  /** Saves the memory backfill, the range and the summary in one transaction; the checkpoint is then `prepared`. */
  private checkpoint(epoch: Epoch, last: number, used: number) {
    const db = this.store.registry.db;
    const existing = db.prepare('SELECT id,last_sequence,status FROM checkpoints WHERE conversation=? AND generation=?').get(CONVERSATION, epoch.generation);
    if (existing?.status === 'committed') throw new Error('checkpointと有効な世代が一致しません');
    if (existing && Number(existing.last_sequence) === last) return existing.id as string;
    return this.atomic('context_checkpoint', () => {
      const { summary, tokens } = this.summarize(last, epoch.generation);
      const id = (existing?.id as string | undefined) ?? randomUUID();
      if (existing) db.prepare('UPDATE checkpoints SET last_sequence=?,summary=?,summary_tokens=?,used_tokens=?,budget_tokens=?,updated_at=? WHERE id=?')
        .run(last, summary, tokens, used, this.budget, now(), id);
      else db.prepare(`INSERT INTO checkpoints (id,conversation,generation,first_sequence,last_sequence,summary,summary_tokens,
        used_tokens,budget_tokens,tokens_estimated,old_session,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,'prepared',?,?)`)
        .run(id, CONVERSATION, epoch.generation, epoch.since, last, summary, tokens, used, this.budget, epoch.sessionId, now(), now());
      return id;
    });
  }
  /** Opens the next generation and moves the active session by compare-and-update; the old one stays as history. */
  private commit(epoch: Epoch, checkpointId: string, last: number) {
    const db = this.store.registry.db;
    this.atomic('context_switch', () => {
      const session = randomUUID(), stamp = now();
      db.prepare('INSERT INTO conversation_epochs VALUES (?,?,?,?,?,?)').run(session, CONVERSATION, epoch.generation + 1, last, checkpointId, stamp);
      const moved = db.prepare('UPDATE conversation_state SET session_id=? WHERE conversation=? AND session_id=?').run(session, CONVERSATION, epoch.sessionId);
      const closed = db.prepare("UPDATE checkpoints SET status='committed',new_session=?,committed_at=?,updated_at=? WHERE id=? AND status='prepared'")
        .run(session, stamp, stamp, checkpointId);
      if (Number(moved.changes) !== 1 || Number(closed.changes) !== 1) throw new Error('会話の世代が別の処理で更新されました');
    });
  }
  /**
   * Run before a normal chat turn is created. Above 70% of the budget a checkpoint is prepared;
   * above 85% the conversation moves to a new generation. Any failure leaves the current generation intact.
   */
  prepare(input: string, instructions: string) {
    this.purge(this.current());
    let epoch = this.current();
    const history = this.store.registry.chatHistory();
    let used = this.measure(epoch, input, instructions, history), switched = false;
    if (used > this.budget * PREPARE_RATIO) {
      const turns = history.filter(turn => turn.status === 'succeeded' && turn.sequence > epoch.since);
      let keep = 0, tail = 0;
      while (keep < Math.min(KEEP_TURNS, turns.length)) {
        const turn = turns[turns.length - 1 - keep];
        tail += estimateTokens(turn.message + turn.response);
        if (tail > this.budget * KEEP_RATIO) break;
        keep++;
      }
      // Nothing older than the kept turns means nothing to compact, however large the fixed prompt is.
      const last = turns[turns.length - 1 - keep]?.sequence;
      if (last !== undefined) {
        const checkpointId = this.checkpoint(epoch, last, used);
        if (used > this.budget * SWITCH_RATIO) {
          this.commit(epoch, checkpointId, last);
          epoch = this.current(); used = this.measure(epoch, input, instructions, history); switched = true;
        }
      }
    }
    return { ...epoch, usedTokens: used, budgetTokens: this.budget, estimated: true, switched };
  }
  status(instructions = '') {
    const epoch = this.current(), used = this.measure(epoch, '', instructions);
    const lastCheckpoint = this.store.registry.db.prepare(`SELECT id,generation,status,first_sequence AS firstSequence,last_sequence AS lastSequence,
      summary_tokens AS summaryTokens,used_tokens AS usedTokens,updated_at AS updatedAt,committed_at AS committedAt
      FROM checkpoints WHERE conversation=? ORDER BY generation DESC LIMIT 1`).get(CONVERSATION) ?? null;
    return { generation: epoch.generation, sessionId: epoch.sessionId, usedTokens: used, budgetTokens: this.budget,
      summaryLimitTokens: this.summaryLimit, ratio: used / this.budget, estimated: true, lastCheckpoint };
  }
}
