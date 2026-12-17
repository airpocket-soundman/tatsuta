import type { WorkerRegistry, WorkPlan } from './workers.ts';

export const CLAUDE_CODE_MODELS = ['sonnet', 'opus', 'haiku', 'fable'];
/** The saved settings cannot run. Raised before anything is dispatched, so retrying the same plan is useless. */
export class ConfigError extends Error {}

export class XangiClient {
  private base: string;
  constructor(base: string) { this.base = base; }
  async request(path: string, body?: unknown, timeoutMs = 30_000, method = body === undefined ? 'GET' : 'POST'): Promise<any> {
    const response = await fetch(new URL(path, this.base), {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`xangi ${response.status}: ${(await response.text()).slice(0, 500)}`);
    return response.json();
  }
  async start(step: WorkPlan['steps'][number], context: unknown) {
    const config = step.assignment.config;
    if (!config.workspaceId) throw new Error('xangiの作業場所IDを設定してください');
    const data = await this.request('/api/agent-runs', {
      backend: config.backend, model: config.model, effort: config.reasoning,
      workspaceId: config.workspaceId,
      task: step.role === 'main' ? `${config.instructions ?? ''}\n${step.description}`
        : `${config.instructions ?? ''}\n${step.description}\n依存工程の成果物と結果:\n${JSON.stringify(context)}\n成果物のパスと検証結果を報告してください。`,
      title: `${step.assignment.projectId}/${step.id}`,
    });
    if (typeof data.run?.id !== 'string') throw new Error('Invalid xangi run response');
    return data.run.id as string;
  }
  async cancel(id:string) {
    const run=await this.get(id);
    if(['succeeded','failed'].includes(run.status))return;
    if(typeof run.appSessionId!=='string')throw Error('実行先のセッションを特定できません。停止結果は未確認です');
    const result=await this.request('/api/sessions/'+encodeURIComponent(run.appSessionId)+'/stop',{});
    if(result.stopped!==true)throw Error('実行先の停止を確認できません。手動確認が必要です');
  }
  /** Model discovery. xangi may list nothing (or reject the request) for claude-code, so fall back to the CLI aliases. */
  async models(backend: string, timeoutMs?: number): Promise<any> {
    let discovery: any;
    try { discovery = await this.request(`/api/models?backend=${encodeURIComponent(backend)}`, undefined, timeoutMs); }
    catch (error) { if (backend !== 'claude-code') throw error; discovery = {}; }
    if (backend !== 'claude-code' || (Array.isArray(discovery.models) && discovery.models.length)) return discovery;
    return { ...discovery, static: true,
      models: CLAUDE_CODE_MODELS.map(id => ({ id, name: id })),
      supportedEfforts: Array.isArray(discovery.supportedEfforts) ? discovery.supportedEfforts : [] };
  }
  async validate(plan: WorkPlan) {
    const { workspaces } = await this.request('/api/workspaces');
    const checked = new Set<string>();
    for (const step of plan.steps) {
      const c = step.assignment.config;
      if (!Array.isArray(workspaces) || !workspaces.some(w => w.id === c.workspaceId)) throw new ConfigError(`${step.role}: 作業場所が見つかりません`);
      const key = JSON.stringify([c.backend, c.model, c.reasoning]);
      if (checked.has(key)) continue;
      const discovery = await this.models(c.backend);
      const staticModels = c.backend === 'claude-code' ? CLAUDE_CODE_MODELS : [];
      if (!Array.isArray(discovery.models) || !(discovery.models.some(m => m.id === c.model) || staticModels.includes(c.model))) throw new ConfigError(`${step.role}: モデルが利用候補にありません`);
      if (c.reasoning && (!Array.isArray(discovery.supportedEfforts) || !discovery.supportedEfforts.includes(c.reasoning))) throw new ConfigError(`${step.role}: 未対応の推論強度です`);
      checked.add(key);
    }
  }
  async get(id: string) {
    const { run } = await this.request(`/api/agent-runs/${encodeURIComponent(id)}`);
    if (!run || run.id !== id || !['queued', 'running', 'succeeded', 'failed'].includes(run.status)) throw new Error('Invalid xangi run response');
    return run;
  }
}

export class Executor {
  private controls=new Map<string,{controller:AbortController,done:Promise<void>,finish:()=>void}>();
  async stopAll() {
    const active=[...this.controls.values()];
    if(!active.length)return;
    for(const c of active)c.controller.abort();
    await Promise.all(active.map(c=>c.done));
    if(this.stopError)throw Error(this.stopError);
  }
  async stopPlan(projectId:string,planId:string) {
    const plan=this.registry.getPlan(projectId,planId);let failure='';
    for(const step of plan.steps.filter(s=>s.status!=='succeeded'&&s.status!=='failed')) {
      if(step.runId) {
        try{await this.client.cancel(step.runId);step.status='failed';step.error='ユーザーが停止しました'}
        catch(error){step.status='unknown';step.error=String(error);failure=String(error)}
      } else if(step.status==='unknown'||step.status==='dispatching')failure='受付結果が不明なため実行先の停止を確認できません';
    }
    this.registry.savePlan(plan);if(failure)throw Error(failure);
  }
  private stopError="";
  private activity?: {message:string;checkedAt:string;role?:string;runId?:string};
  private busy = new Set<string>();
  private registry: WorkerRegistry;
  private client: XangiClient;
  constructor(registry: WorkerRegistry, client: XangiClient) { this.registry = registry; this.client = client; }
  isBusy() { return this.busy.size > 0; }
  getActivity() { return this.isBusy()?this.activity:undefined; }
  async run(projectId: string, planId: string, onProgress: (message:string)=>void = ()=>{}) {
    if (this.busy.size) throw new Error('別の作業を実行中です');
    const plan = this.registry.getPlan(projectId, planId);
    if (plan.status === 'succeeded') return;
    if (plan.steps.some(step => step.status === 'unknown')) throw new Error('受付結果が不明な工程があります。xangiで実行状況を照合してください');
    if (plan.steps.some(step => step.status === 'failed')) throw new Error('失敗した計画です。結果を確認して新しい計画を作成してください');
    for (const step of plan.steps) if (!step.assignment.config.workspaceId) throw new Error(`${step.role}: 作業場所IDが必要です`);
    this.busy.add(planId);
    const progress=(message:string,role?:string,runId?:string)=>{this.activity={message,checkedAt:new Date().toISOString(),role,runId};onProgress(message)};
    const controller=new AbortController();let finish!:()=>void;
    const done=new Promise<void>(resolve=>{finish=resolve});
    this.controls.set(planId,{controller,done,finish});this.stopError='';
    const check=()=>{if(controller.signal.aborted)throw Error('ユーザーが停止しました')};
    try {
      progress('実行環境を確認しています');
      await this.client.validate(plan);
      check();
      plan.status = 'running'; this.registry.savePlan(plan);
      for (const step of plan.steps) {
        check();
        if (step.status === 'succeeded') continue;
        if (!step.dependsOn.every(id => plan.steps.find(s => s.id === id)?.status === 'succeeded')) throw new Error('依存工程が未完了です');
        if (!step.runId) {
          progress('AIに処理を依頼しています',step.role);
          step.status = 'dispatching'; this.registry.savePlan(plan);
          try {
            step.runId = await this.client.start(step, plan.steps.filter(s => step.dependsOn.includes(s.id)).map(s => ({ id: s.id, result: s.result })));
          } catch (error) {
            step.status = 'unknown'; step.error = String(error); throw error;
          }
          step.status = 'running'; this.registry.savePlan(plan);
        }
        while (true) {
          check();
          const run = await this.client.get(step.runId);
          progress(run.status==='queued'?'AIの実行待ちです':run.status==='running'?'AIが処理を実行しています':run.status==='succeeded'?'AIの応答を受信しました':'AIの処理が失敗しました',step.role,step.runId);
          check();
          if (run.status === 'succeeded' || run.status === 'failed') {
            step.status = run.status; step.result = run.result; step.error = run.error;
            this.registry.savePlan(plan);
            if (run.status === 'failed') throw new Error(run.error ?? '工程が失敗しました');
            break;
          }
          await new Promise<void>(resolve=>{const timer=setTimeout(finish,2000);function finish(){clearTimeout(timer);controller.signal.removeEventListener('abort',finish);resolve()}controller.signal.addEventListener('abort',finish,{once:true});if(controller.signal.aborted)finish()});
        }
      }
      plan.status = 'succeeded';
    } catch (error) {
      if(controller.signal.aborted) {
        if(plan.steps.some(s=>s.status==='unknown'&&!s.runId))this.stopError='受付結果が不明なため実行先の停止を確認できません';
        for(const step of plan.steps.filter(s=>s.runId&&s.status!=='succeeded'&&s.status!=='failed')) {
          try{await this.client.cancel(step.runId!);step.status='failed';step.error='ユーザーが停止しました'}
          catch(cancelError){step.status='unknown';step.error=String(cancelError);this.stopError=String(cancelError)}
        }
      }
      const pending = plan.steps.find(s => s.status !== 'succeeded' && s.status !== 'failed');
      if (pending && pending.status!=='unknown') pending.error = String(error);
      plan.status = plan.steps.some(s => s.status === 'failed') ? 'failed' : 'paused';
      throw error;
    } finally { this.registry.savePlan(plan); this.busy.delete(planId);this.controls.delete(planId);finish(); }
  }
}
