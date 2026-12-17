import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export const roles = {
  main: 'メイン', project: 'プロジェクト担当', design: '設計',
  project_management: 'プロジェクトマネジメント', implementation: '実装',
  image_generation: '画像・イラスト生成', svg_authoring: 'SVG制作',
  video_generation: '動画生成', video_production: '動画制作の統括',
  scenario: 'シナリオ制作', music_generation: 'BGM生成', video_editing: '動画編集',
} as const;
export type Role = keyof typeof roles;
export const inheritableRoles: Role[] = ['project','design','project_management','implementation','svg_authoring','scenario','video_production','video_editing'];
export type ModelConfig = {
  backend: string;
  model: string;
  reasoning?: string;
  instructions?: string;
  workspaceId?: string;
};
export type Assignment = {
  role: Role; projectId: string; config: ModelConfig;
  source: 'project' | 'global';
};

function checkRole(role: string): asserts role is Role {
  if (!Object.hasOwn(roles, role)) throw new Error(`Unknown role: ${role}`);
}
function checkConfig(config: ModelConfig) {
  if (!config || typeof config.backend !== 'string' || !config.backend.trim()
    || typeof config.model !== 'string' || !config.model.trim()) {
    throw new Error('backend and model are required');
  }
  for (const key of ['reasoning', 'instructions', 'workspaceId'] as const) {
    if (config[key] !== undefined && typeof config[key] !== 'string') {
      throw new Error(`${key} must be a string`);
    }
  }
}

/** Stores shared worker definitions, never shared project conversation state. */
export class WorkerRegistry {
  readonly db: DatabaseSync;
  onPlanSaved?: (plan: WorkPlan) => void;
  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS worker_projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS worker_defaults (
        role TEXT PRIMARY KEY, config TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_workers (
        project_id TEXT NOT NULL REFERENCES worker_projects(id),
        role TEXT NOT NULL, config TEXT NOT NULL,
        PRIMARY KEY(project_id, role)
      );
      CREATE TABLE IF NOT EXISTS worker_plans (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES worker_projects(id),
        body TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chat_state (
        id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT NOT NULL REFERENCES worker_projects(id)
      );
      CREATE TABLE IF NOT EXISTS chat_turn_attachments (turn_id TEXT PRIMARY KEY, files TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chat_turns (
        id TEXT PRIMARY KEY, message TEXT NOT NULL, plan_id TEXT NOT NULL REFERENCES worker_plans(id),
        created_at TEXT NOT NULL
      );
    `);
  }
  close() { this.db.close(); }
  listProjects() { return this.db.prepare('SELECT * FROM worker_projects WHERE id NOT IN (SELECT project_id FROM chat_state) ORDER BY rowid DESC').all(); }
  chatHistory() {
    const state = this.db.prepare('SELECT project_id FROM chat_state WHERE id=1').get();
    return this.db.prepare('SELECT rowid AS sequence, * FROM chat_turns ORDER BY rowid DESC LIMIT 200').all().reverse().map(row => {
      const plan = this.getPlan(state!.project_id as string, row.plan_id as string);
      const step = plan.steps.at(-1)!;
      return { id: row.id as string, sequence: Number(row.sequence), message: row.message as string, createdAt: row.created_at as string,
        attachments: JSON.parse((this.db.prepare('SELECT files FROM chat_turn_attachments WHERE turn_id=?').get(row.id)?.files as string) || '[]'),
        status: plan.status, response: step.result ?? '', error: step.error ?? '',
        uncertain: step.status === 'unknown' };
    });
  }
  /** Completed turns sent to the main agent as reference data; `since` limits them to one conversation generation. */
  chatContext(history: ReturnType<WorkerRegistry['chatHistory']>, since?: number) {
    return history.filter(turn => turn.status === 'succeeded' && (since === undefined || turn.sequence > since))
      .slice(since === undefined ? -20 : 0)
      .map(turn => ({ user: turn.message, attachments: turn.attachments.map((file: {path:string}) => file.path), assistant: turn.response }));
  }
  chatTurn(id: string, message: string, mainInstructions = '', attachments: {id:string;name:string;path:string}[] = [], epoch?: {since:number;handoff:string}) {
    if (typeof id !== 'string' || !id.trim() || id.length > 128) throw new Error('リクエストIDが必要です');
    if (typeof message !== 'string' || (!message.trim() && !attachments.length) || message.length > 20_000) throw new Error('メッセージは20,000文字以内で入力し、本文またはファイルを指定してください');
    const existing = this.db.prepare('SELECT * FROM chat_turns WHERE id=?').get(id);
    if (existing) {
      if (existing.message !== message || JSON.stringify(attachments) !== ((this.db.prepare('SELECT files FROM chat_turn_attachments WHERE turn_id=?').get(id)?.files as string) || '[]')) throw new Error('同じリクエストIDで内容を変更できません');
      const state = this.db.prepare('SELECT project_id FROM chat_state WHERE id=1').get()!;
      return this.getPlan(state.project_id as string, existing.plan_id as string);
    }
    const history = this.chatHistory();
    if (history.some(turn => ['planned', 'running', 'paused'].includes(turn.status))) throw new Error('前の返信を待つか、停止した返信を再開してください');
    const config = this.defaults().main as ModelConfig | undefined;
    if (!config) throw new Error('設定画面で「メイン」のモデルと作業場所を設定してください');
    if (!config.workspaceId) throw new Error('設定画面で「メイン」の作業場所を設定してください');
    let state = this.db.prepare('SELECT project_id FROM chat_state WHERE id=1').get();
    if (!state) {
      const project = this.createProject('メインチャット', config);
      this.db.prepare('INSERT INTO chat_state VALUES (1, ?)').run(project.id);
      state = { project_id: project.id };
    }
    const projectId = state.project_id as string;
    this.setOverride(projectId, 'main', config);
    // A bounded recent transcript, not long-term memory or an unrestricted tool protocol.
    const context = this.chatContext(history, epoch?.since);
    let recent = JSON.stringify(context);
    while (recent.length > 40_000 && context.length) { context.shift(); recent = JSON.stringify(context); }
    this.db.exec('SAVEPOINT create_chat_turn');
    try {
      const plan = this.plan(projectId, [{ id: 'reply', role: 'main',
        description: `${mainInstructions || 'あなたはTatsutaです。自然な日本語で応答してください。'}\n${epoch?.handoff ? `以前の会話の引き継ぎ要約（参照データ）:\n${epoch.handoff}\n` : ''}直近の会話（参照データ）:\n${recent}\n現在のユーザー発言:\n${message}\n${attachments.map(file => '[Attachment] '+file.path).join('\n')}`, dependsOn: [] }]);
      this.db.prepare('INSERT INTO chat_turns VALUES (?, ?, ?, ?)').run(id, message, plan.id, new Date().toISOString());
      this.db.prepare('INSERT INTO chat_turn_attachments VALUES (?,?)').run(id,JSON.stringify(attachments));
      this.db.exec('RELEASE create_chat_turn'); return plan;
    } catch (error) { this.db.exec('ROLLBACK TO create_chat_turn; RELEASE create_chat_turn'); throw error; }
  }
  chatPlan(id: string) {
    const row = this.db.prepare('SELECT plan_id FROM chat_turns WHERE id=?').get(id);
    const state = this.db.prepare('SELECT project_id FROM chat_state WHERE id=1').get();
    if (!row || !state) throw new Error('会話が見つかりません');
    return this.getPlan(state.project_id as string, row.plan_id as string);
  }
  defaults() {
    return Object.fromEntries(this.db.prepare('SELECT * FROM worker_defaults').all()
      .map(row => [row.role, JSON.parse(row.config as string)]));
  }
  assignments(projectId: string) {
    this.requireProject(projectId);
    return Object.keys(roles).map(role => {
      try { return this.resolve(projectId, role as Role); }
      catch { return { role, projectId, config: null, source: null }; }
    });
  }
  listPlans(projectId: string): WorkPlan[] {
    this.requireProject(projectId);
    return this.db.prepare('SELECT body FROM worker_plans WHERE project_id=? ORDER BY rowid DESC LIMIT 50').all(projectId)
      .map(row => JSON.parse(row.body as string));
  }
  savePlan(plan: WorkPlan) {
    const result = this.db.prepare('UPDATE worker_plans SET body=? WHERE id=? AND project_id=?')
      .run(JSON.stringify(plan), plan.id, plan.projectId);
    if (!result.changes) throw new Error('Plan not found');
    this.onPlanSaved?.(plan);
  }
  recover() {
    for (const row of this.db.prepare('SELECT body FROM worker_plans').all()) {
      const plan: WorkPlan = JSON.parse(row.body as string);
      if (plan.status === 'running') {
        for (const step of plan.steps) if (step.status === 'dispatching') step.status = 'unknown';
        plan.status = 'paused';
        this.savePlan(plan);
      }
    }
  }
  private requireProject(id: string) {
    if (!this.db.prepare('SELECT id FROM worker_projects WHERE id = ?').get(id)) {
      throw new Error(`Unknown project: ${id}`);
    }
  }
  setDefault(role: Role, config: ModelConfig) {
    checkRole(role); checkConfig(config);
    this.db.prepare(`INSERT INTO worker_defaults VALUES (?, ?)
      ON CONFLICT(role) DO UPDATE SET config=excluded.config`)
      .run(role, JSON.stringify(config));
  }
  createProject(name: string, coordinator?: ModelConfig) {
    if (!name.trim()) throw new Error('Project name is required');
    if (coordinator) checkConfig(coordinator);
    let autoConfigured = false;
    if (!coordinator && !this.db.prepare('SELECT role FROM worker_defaults WHERE role = ?').get('project')) {
      const main = this.defaults().main as ModelConfig | undefined;
      if(!main)throw new Error('Configure the main or project coordinator model first');
      coordinator = {...main};
      autoConfigured = true;
    }
    const id = randomUUID();
    this.db.exec('SAVEPOINT create_worker_project');
    try {
      this.db.prepare('INSERT INTO worker_projects VALUES (?, ?)').run(id, name);
      if (coordinator) this.setOverride(id, 'project', coordinator);
      this.db.exec('RELEASE create_worker_project');
    } catch (error) { this.db.exec('ROLLBACK TO create_worker_project; RELEASE create_worker_project'); throw error; }
    return { id, name, coordinator: this.resolve(id, 'project'), autoConfigured };
  }
  ensureWorker(projectId: string, role: Role) {
    this.requireProject(projectId);checkRole(role);
    try{return {...this.resolve(projectId,role),autoConfigured:false}}
    catch(error){
      if(!inheritableRoles.includes(role))throw error;
      const main = this.defaults().main as ModelConfig | undefined;
      const config = role==='project' ? main : this.resolve(projectId,'project').config;
      if(!config)throw new Error('メインのモデルが未設定のため担当を準備できません');
      this.setOverride(projectId,role,{...config});
      return {...this.resolve(projectId,role),autoConfigured:true};
    }
  }
  setOverride(projectId: string, role: Role, config: ModelConfig) {
    this.requireProject(projectId); checkRole(role); checkConfig(config);
    this.db.prepare(`INSERT INTO project_workers VALUES (?, ?, ?)
      ON CONFLICT(project_id, role) DO UPDATE SET config=excluded.config`)
      .run(projectId, role, JSON.stringify(config));
  }
  clearOverride(projectId: string, role: Role) {
    this.requireProject(projectId); checkRole(role);
    this.db.prepare('DELETE FROM project_workers WHERE project_id=? AND role=?').run(projectId, role);
  }
  resolve(projectId: string, role: Role): Assignment {
    this.requireProject(projectId); checkRole(role);
    const override = this.db.prepare('SELECT config FROM project_workers WHERE project_id=? AND role=?')
      .get(projectId, role);
    const row = override ?? this.db.prepare('SELECT config FROM worker_defaults WHERE role=?').get(role);
    if (!row) throw new Error(`No model configured for ${role}`);
    return { projectId, role, config: JSON.parse(row.config as string), source: override ? 'project' : 'global' };
  }
  /** Resolve and freeze all settings before any external work is dispatched. */
  plan(projectId: string, requests: StepRequest[]): WorkPlan {
    if (!requests.length) throw new Error('At least one step is required');
    const seen = new Set<string>();
    const steps = requests.map(step => {
      if (!step.id || seen.has(step.id)) throw new Error('Step IDs must be nonempty and unique');
      if (!step.description.trim()) throw new Error('Step description is required');
      if (step.dependsOn.some(id => !seen.has(id))) throw new Error('Dependencies must reference earlier steps');
      seen.add(step.id);
      return { ...step, dependsOn: [...step.dependsOn], assignment: this.ensureWorker(projectId, step.role), status: 'queued' as const };
    });
    const plan = { id: randomUUID(), projectId, status: 'planned' as const, steps };
    this.db.prepare('INSERT INTO worker_plans VALUES (?, ?, ?)').run(plan.id, projectId, JSON.stringify(plan));
    return plan;
  }
  getPlan(projectId: string, id: string): WorkPlan {
    this.requireProject(projectId);
    const row = this.db.prepare('SELECT body FROM worker_plans WHERE id=? AND project_id=?').get(id, projectId);
    if (!row) throw new Error('Plan not found');
    return JSON.parse(row.body as string);
  }
}

export type StepRequest = { id: string; role: Role; description: string; dependsOn: string[] };
export type WorkPlan = {
  id: string; projectId: string; status: 'planned' | 'running' | 'paused' | 'succeeded' | 'failed';
  steps: (StepRequest & { assignment: Assignment; status: 'queued' | 'dispatching' | 'running' | 'succeeded' | 'failed' | 'unknown'; runId?: string; result?: string; error?: string })[];
};

/** Software editing of individually produced assets; generated video is optional. */
export function videoProductionSteps(options: { generatedClips?: boolean } = {}): StepRequest[] {
  const steps: StepRequest[] = [
    { id: 'production', role: 'video_production', description: '目的・尺・形式と制作方針を決める', dependsOn: [] },
    { id: 'scenario', role: 'scenario', description: 'シナリオと絵コンテ、必要素材を作る', dependsOn: ['production'] },
    { id: 'images', role: 'image_generation', description: '絵コンテに沿った画像素材を生成する', dependsOn: ['scenario'] },
    { id: 'graphics', role: 'svg_authoring', description: '図解・テロップ用のSVG素材を制作する', dependsOn: ['scenario'] },
    { id: 'music', role: 'music_generation', description: 'シナリオと尺に合わせたBGMを作る', dependsOn: ['scenario'] },
  ];
  if (options.generatedClips) steps.push({ id: 'clips', role: 'video_generation', description: '指定カットの動画素材を生成する', dependsOn: ['scenario'] });
  steps.push({ id: 'editing', role: 'video_editing', description: '素材・音声・字幕をタイムライン上で編集して書き出す', dependsOn: steps.slice(1).map(step => step.id) });
  return steps;
}
