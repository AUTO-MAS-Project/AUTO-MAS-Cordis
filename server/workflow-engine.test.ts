import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from 'cordis'
import { createApp } from './app.ts'
import { restoreBackup } from './backup.ts'
import { Runner } from './execution.ts'
import { AdapterCatalog } from './adapters.ts'
import { ScriptManager } from './script-manager.ts'
import { Store } from './storage.ts'
import { WorkflowEngine } from './workflow-engine.ts'
import type { RunStageEvent } from './run-lifecycle.ts'

test('workflow snapshots a graph, resolves JSON outputs and chooses the actual branch', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'mas-flow-engine-'))
  let app: Awaited<ReturnType<typeof createApp>> | undefined
  t.after(async () => {
    try { await app?.close() } finally { await rm(dataDir, { recursive: true, force: true }) }
  })
  const modulePath = join(dataDir, 'fixture.mjs')
  await writeFile(modulePath, `export default async ({ input, log }) => {
    if (input?.fail) throw new Error('fixture failure')
    log('fixture node executed')
    return input
  }`)
  const store = new Store(dataDir)
  store.put('scripts', { id: 'worker', name: 'Fixture node', adapter: 'node-module', enabled: true, adapterConfig: { modulePath } })
  store.close()
  app = await createApp({ dataDir })
  const server = app.server
  const url = await new Promise<string>(resolve => server.listen(0, '127.0.0.1', () => {
    const bound = server.address()
    assert(bound && typeof bound === 'object')
    resolve(`http://127.0.0.1:${bound.port}/api/ui/v1`)
  }))
  const call = async (kind: 'query' | 'actions', id: string, input: object, expected = 200) => {
    const response = await fetch(`${url}/${kind}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, input }) })
    const result = await response.json()
    assert.equal(response.status, expected, JSON.stringify(result))
    return result
  }
  const node = (id: string, extra: object) => ({ id, label: id, position: { x: 0, y: 0 }, kind: 'script', scriptId: 'worker', ...extra })
  const graph = { id: '', revision: 0, name: 'Workflow', entry: 'first', nodes: [
    node('first', { success: 'second', failure: 'fallback', input: { kind: 'literal', value: { count: 0 } } }),
    node('second', { input: { kind: 'output', nodeId: 'first', pointer: '/count' } }),
    node('fallback', { input: { kind: 'literal', value: { recovered: true } } }),
  ] }
  const invalid = await call('actions', 'workflows.save', { workflow: { ...graph, nodes: [...graph.nodes.slice(0, 1), { ...graph.nodes[1], success: 'first' }, graph.nodes[2]] } }, 400)
  assert.match(invalid.error, /环路/u)
  const first = (await call('actions', 'workflows.save', { workflow: graph })).data
  const runId = (await call('actions', 'workflows.start', { id: first.id })).data.id
  const latest = await call('actions', 'workflows.save', { workflow: { ...first, nodes: [
    { ...first.nodes[0], input: { kind: 'literal', value: { fail: true } } }, ...first.nodes.slice(1),
  ] } })
  assert.equal(latest.data.revision, 2)
  const poll = async (id: string) => {
    for (let i = 0; i < 100; i++) {
      const run = (await call('query', 'workflows.run', { id })).data
      if (run.status !== 'running') return run
      await delay(25)
    }
    assert.fail('workflow did not reach a terminal state')
  }
  const result = await poll(runId)
  assert.equal(result.revision, 1)
  assert.deepEqual(result.steps.map((step: { status: string }) => step.status), ['success', 'success', 'skipped'])
  assert.equal(result.steps[1].input, 0)
  assert.equal(result.steps[1].output, 0)
  assert.deepEqual((await call('query', 'runs.logs', { id: result.steps[1].runId })).data.slice(-1), ['fixture node executed'])
  const failure = await poll((await call('actions', 'workflows.start', { id: first.id })).data.id)
  assert.equal(failure.status, 'success')
  assert.deepEqual(failure.steps.map((step: { status: string }) => step.status), ['error', 'success', 'skipped'])
  assert.match(failure.steps[0].error, /fixture failure/u)
  assert.deepEqual(failure.steps[1].output, { recovered: true })
})

test('workflow schedules once, honours cancellation and recovers interrupted attempts', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'mas-flow-schedule-'))
  const store = new Store(dataDir)
  const ctx = new Context()
  const tracking: string[] = []
  const events: RunStageEvent[] = []
  ctx.on('mas/run-stage', event => { events.push(event) })
  ctx.on('mas/after-script', async script => {
    assert.equal(script.workflow?.workflowNodeId, 'first')
    await delay(10)
    tracking.push('after-script')
  })
  const runner = new Runner(store, () => {}, () => {}, {}, {
    stage: event => { ctx.emit('mas/run-stage', event) },
    prepare: async script => ({ script, close: async () => { tracking.push('cleanup') } }),
    after: (script, options, outcome) => ctx.serial('mas/after-script', script, options, outcome),
  })
  let open!: () => void
  const entered = new Promise<void>(resolve => { open = resolve })
  runner.register('fixture', async (script, { started, signal }) => {
    assert.equal(script.loginAccount, 'keep-out-of-history')
    started?.()
    open()
    await delay(5000, undefined, { signal })
  })
  const scripts = new ScriptManager(store, new AdapterCatalog())
  store.put('scripts', { id: 'fixture', name: '托管', adapter: 'fixture', enabled: true })
  store.put('accounts', { id: 'account', scriptId: 'fixture', name: '测试账号', enabled: true, loginAccount: 'keep-out-of-history' })
  const warnings: unknown[] = []
  const options = { changed: () => {}, warn: (error: unknown) => { warnings.push(error) } }
  const engine = new WorkflowEngine(store, runner, scripts, options)
  t.after(async () => {
    await engine.close()
    await runner.close()
    await ctx.fiber.dispose()
    store.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  const step = { label: '托管', position: { x: 0, y: 0 }, kind: 'script', scriptId: 'fixture', accountId: 'account' }
  const workflow = await engine.save({ id: '', revision: 0, name: '定时测试', entry: 'first', schedule: { times: ['08:10', '08:11'], weekdays: [1] }, nodes: [
    { ...step, id: 'first', failure: 'fallback' }, { ...step, id: 'fallback', label: '失败处理' },
  ] })
  engine.tick(new Date(2026, 0, 4, 8, 10))
  assert.equal(engine.runs().length, 0)
  const due = new Date(2026, 0, 5, 8, 10)
  engine.tick(due)
  engine.tick(due)
  await entered
  assert.equal(engine.runs().length, 1)
  const id = engine.runs()[0].id
  assert.equal(engine.run(id).trigger, 'daily')
  await assert.rejects(engine.start(workflow.id), /正在运行/u)
  store.put('workflow-runs', { ...engine.run(id), id: 'stale' })
  assert.throws(() => engine.stop('stale'), /当前未在运行/u)
  store.remove('workflow-runs', 'stale')
  engine.tick(new Date(2026, 0, 5, 8, 11))
  assert.equal(engine.runs()[0].status, 'skipped')
  engine.stop(id)
  await engine.close()
  const stopped = engine.run(id)
  assert.equal(stopped.status, 'cancelled')
  assert.deepEqual(stopped.steps.map(step => step.status), ['cancelled', 'skipped'])
  assert.doesNotMatch(JSON.stringify(stopped), /keep-out-of-history/u)
  assert.deepEqual(tracking, ['after-script', 'cleanup'])
  assert(events.every(event => event.workflow?.workflowRunId === id))
  const previous = runner.get(stopped.steps[0].runId!)!
  assert.equal(previous.workflow?.workflowId, workflow.id)
  store.put('workflow-runs', { ...stopped, id: 'unfinished', status: 'running', steps: [{ ...stopped.steps[0], status: 'running' }, stopped.steps[1]] })
  const recovered = new WorkflowEngine(store, runner, scripts, options)
  recovered.tick(due)
  assert.equal(recovered.runs().length, 3)
  assert.equal(recovered.run('unfinished').status, 'interrupted')
  assert.equal(recovered.run('unfinished').steps[0].status, 'interrupted')
  restoreBackup(store, JSON.stringify({ format: 'cordis-mas-backup', version: 1, data: {
    workflows: [{ ...workflow, id: 'restored-workflow' }],
    'workflow-runs': [{ ...stopped, id: 'restored-running', status: 'running', steps: [{ ...stopped.steps[0], status: 'running' }] }],
  } }))
  recovered.tick(due)
  assert.equal(recovered.runs().length, 4)
  assert.deepEqual(recovered.get('restored-workflow').schedule, { ...workflow.schedule, enabled: false })
  assert.equal(recovered.run('restored-running').status, 'interrupted')
  assert.equal(recovered.run('restored-running').steps[0].status, 'interrupted')
  assert.deepEqual(warnings, [])
  await recovered.close()
})
