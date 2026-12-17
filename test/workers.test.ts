import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistry, videoProductionSteps } from '../src/workers.ts';

test('role defaults, project overrides and isolated plan snapshots survive restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xangi-workers-'));
  const path = join(dir, 'workers.sqlite');
  let registry = new WorkerRegistry(path);
  try {
    registry.setDefault('project', { backend: 'xangi', model: 'coordinator' });
    registry.setDefault('svg_authoring', { backend: 'xangi', model: 'svg-default' });
    const a = registry.createProject('A');
    const b = registry.createProject('B');
    registry.setOverride(a.id, 'svg_authoring', { backend: 'xangi', model: 'svg-specialist', reasoning: 'high' });
    assert.equal(registry.resolve(a.id, 'svg_authoring').source, 'project');
    assert.equal(registry.resolve(b.id, 'svg_authoring').config.model, 'svg-default');
    const plan = registry.plan(a.id, [{ id: 'svg', role: 'svg_authoring', description: '図解', dependsOn: [] }]);
    registry.clearOverride(a.id, 'svg_authoring');
    registry.close();
    registry = new WorkerRegistry(path);
    assert.equal(registry.getPlan(a.id, plan.id).steps[0].assignment.config.model, 'svg-specialist');
    assert.equal(registry.resolve(a.id, 'svg_authoring').config.model, 'svg-default');
    assert.throws(() => registry.getPlan(b.id, plan.id), /not found/);
  } finally { registry.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('unconfigured roles and invalid dependencies fail before persisting a plan', () => {
  const registry = new WorkerRegistry();
  try {
    assert.throws(() => registry.createProject('missing'), /coordinator/);
    const project = registry.createProject('A', { backend: 'xangi', model: 'project' });
    assert.throws(() => registry.resolve(project.id, 'image_generation'), /No model/);
    assert.throws(() => registry.setDefault('main', { backend: '', model: 'x' }), /required/);
    assert.throws(() => registry.plan(project.id, [{ id: 'a', role: 'project', description: 'a', dependsOn: ['a'] }]), /Dependencies/);
    assert.throws(() => registry.resolve(project.id, '__proto__' as never), /Unknown role/);
  } finally { registry.close(); }
});

test('video production separates assets, BGM and editing from optional generated clips', () => {
  const registry = new WorkerRegistry();
  try {
    const project = registry.createProject('Movie', { backend: 'xangi', model: 'pm' });
    for (const step of videoProductionSteps()) {
      registry.setDefault(step.role, { backend: step.role, model: `${step.role}-model` });
    }
    const plan = registry.plan(project.id, videoProductionSteps());
    assert.ok(!plan.steps.some(step => step.role === 'video_generation'));
    assert.ok(plan.steps.at(-1)!.dependsOn.includes('music'));
    assert.ok(plan.steps.at(-1)!.dependsOn.includes('graphics'));
    assert.throws(() => registry.plan(project.id, videoProductionSteps({ generatedClips: true })), /video_generation/);
    registry.setDefault('video_generation', { backend: 'media-provider', model: 'video-model' });
    const generated = registry.plan(project.id, videoProductionSteps({ generatedClips: true }));
    assert.ok(generated.steps.at(-1)!.dependsOn.includes('clips'));
  } finally { registry.close(); }
});
