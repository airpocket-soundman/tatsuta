import type { DatabaseSync } from 'node:sqlite';

export class ChatQueue {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db=db;
    db.exec(`CREATE TABLE IF NOT EXISTS chat_queue (id TEXT PRIMARY KEY, message TEXT NOT NULL, attachments TEXT NOT NULL, created_at TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'waiting');
      CREATE TABLE IF NOT EXISTS chat_queue_control (id INTEGER PRIMARY KEY CHECK(id=1), held INTEGER NOT NULL);
      INSERT OR IGNORE INTO chat_queue_control VALUES (1,0);
      CREATE TABLE IF NOT EXISTS chat_stops (id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS chat_stop_results (id TEXT PRIMARY KEY, status TEXT NOT NULL, error TEXT NOT NULL);`);
  }
  get held() { return Boolean(this.db.prepare('SELECT held FROM chat_queue_control WHERE id=1').get()!.held); }
  hold(value=true) { this.db.prepare('UPDATE chat_queue_control SET held=? WHERE id=1').run(Number(value)); }
  list() { return this.db.prepare("SELECT * FROM chat_queue WHERE state='waiting' ORDER BY rowid").all().map(r=>({id:r.id as string,message:r.message as string,attachments:JSON.parse(r.attachments as string),createdAt:r.created_at})); }
  add(id: string,message: string,attachments: unknown[]) {
    if(typeof id!=='string'||!id.trim()||id.length>128||typeof message!=='string'||message.length>20000||(!message.trim()&&!attachments.length))throw Error('メッセージまたは添付と有効なIDが必要です');
    const old=this.db.prepare('SELECT * FROM chat_queue WHERE id=?').get(id);
    if(old) {if(old.message!==message||old.attachments!==JSON.stringify(attachments))throw Error('同じIDで内容を変更できません');return;}
    if(this.list().length>=100)throw Error('待機メッセージは最大100件です');
    this.db.prepare('INSERT INTO chat_queue(id,message,attachments,created_at) VALUES (?,?,?,?)').run(id,message,JSON.stringify(attachments),new Date().toISOString());
  }
  remove(id:string) { if(!this.db.prepare("UPDATE chat_queue SET state='deleted' WHERE id=? AND state='waiting'").run(id).changes)throw Error('待機メッセージが見つかりません'); }
  edit(id:string,message:string,attachments:unknown[]) {
    if(typeof message!=='string'||message.length>20000||(!message.trim()&&!attachments.length))throw Error('本文または添付が必要です');
    if(!this.db.prepare("UPDATE chat_queue SET message=?,attachments=? WHERE id=? AND state='waiting'").run(message,JSON.stringify(attachments),id).changes)throw Error('待機メッセージが見つかりません');
  }
  sent(id:string) {this.db.prepare("UPDATE chat_queue SET state='sent' WHERE id=? AND state='waiting'").run(id);}
  stopped(id:string) {return Boolean(this.db.prepare('SELECT id FROM chat_stops WHERE id=?').get(id));}
  stopResult(id:string) {return this.db.prepare('SELECT status,error FROM chat_stop_results WHERE id=?').get(id);}
  setStopResult(id:string,status:string,error='') {this.db.prepare('INSERT OR REPLACE INTO chat_stop_results VALUES (?,?,?)').run(id,status,error)}
  stop(id:string) {this.hold();this.db.prepare('INSERT OR IGNORE INTO chat_stops VALUES (?)').run(id);}
}
