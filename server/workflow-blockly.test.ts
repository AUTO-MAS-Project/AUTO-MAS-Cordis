import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from './app.ts'
import { blocklyDraftCollection, publishedNodeCollection } from './blockly.ts'
import type { Run } from './execution.ts'
import type { RunStageEvent } from './run-lifecycle.ts'
import type { Workflow, WorkflowNode, WorkflowRun } from './workflow-model.ts'

type Draft = { id: string; name: string; revision: number; workspace: object; versions: number[] }
type Release = { id: string; name: string; version: number }
type Sources = { published: { id: string; name: string; versions: number[] }[] }

async function serve(t: TestContext) {
  const base = await realpath(tmpdir())
  const dataDir = await mkdtemp(join(base, 'masc-workflow-blockly-'))
  let app: Awaited<ReturnType<typeof createApp>> | undefined
  t.after(async () => {
    try { await app?.close() } finally {
      const target = await realpath(dataDir)
      const local = relative(base, target)
      assert(local.startsWith('masc-workflow-blockly-') && !local.includes(sep))
      await rm(target, { force: true, recursive: true })
    }
  })
  app = await createApp({ dataDir })
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  const bound = app.server.address()
  assert(bound && typeof bound !== 'string')
  const api = `http://127.0.0.1:${bound.port}/api/ui/v1`

  async function request<T>(method: 'query' | 'actions', id: string, input: object = {}, expected = 200): Promise<T> {
    const response = await fetch(`${api}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, input }),
    })
    const result = await response.json()
    assert.equal(response.status, expected, `${id}: ${JSON.stringify(result)}`)
    return result.data
  }
  return {
    api, dataDir,
    act: <T>(id: string, input: object = {}) => request<T>('actions', id, input),
    query: <T>(id: string, input: object = {}, status = 200) => request<T>('query', id, input, status),
  }
}

function returnWorkspace(value: object) {
  return { blocks: { languageVersion: 0, blocks: [{ type: 'mas_return', inputs: { VALUE: { block: value } } }] } }
}

const literal = (value: unknown) => ({ type: 'mas_json', fields: { JSON: JSON.stringify(value) } })
const position = (x: number) => ({ x, y: 60 })

function publishedStep(id: string, release: Release, x: number, input: WorkflowNode['input'], success?: string, failure?: string): WorkflowNode {
  return { id, kind: 'published', label: id, position: position(x), nodeId: release.id, version: release.version, input, success, failure }
}

async function finished(host: Awaited<ReturnType<typeof serve>>, workflow: Workflow) {
  const { id } = await host.act<{ id: string }>('workflows.start', { id: workflow.id })
  const deadline = Date.now() + 7000
  do {
    const run = await host.query<WorkflowRun>('workflows.run', { id })
    if (run.status !== 'running') return run
    await delay(25)
  } while (Date.now() < deadline)
  assert.fail(`工作流 ${id} 未在预期时间内完成`)
}

test('published Blockly nodes keep their workflow versions, data flow, and backed-up drafts', { timeout: 25_000 }, async t => {
  const host = await serve(t)
  await host.act('plugins.toggle', { id: 'blockly', enabled: true })
  const original = { 'a/b': { '~false': false, '~null': null } }
  const producer = await host.act<Draft>('blockly.save', { name: '生产数据', workspace: returnWorkspace(literal(original)) })
  const producerV1 = await host.act<Release>('blockly.publish', { id: producer.id, revision: producer.revision })
  const echo = await host.act<Draft>('blockly.save', { name: '原样回显', workspace: returnWorkspace({ type: 'mas_input' }) })
  const echoV1 = await host.act<Release>('blockly.publish', { id: echo.id, revision: echo.revision })

  const modulePath = join(host.dataDir, 'fallback.mjs')
  await writeFile(modulePath, `export default ({ input, log }) => { log('原托管参数'); return input }`)
  const savedInput = { source: '保存的托管配置' }
  const script = await host.act<{ id: string }>('scripts.create', { adapter: 'node-module', name: '原托管', modulePath, nodeInput: JSON.stringify(savedInput) })
  const account = await host.act<{ id: string }>('accounts.create', { scriptId: script.id, name: '指定账号', enabled: true })
  const source = (pointer: string) => ({ kind: 'output' as const, nodeId: 'produce', pointer })

  const workflow = await host.act<Workflow>('workflows.save', { workflow: { name: 'Blockly 数据流联调', revision: 0, entry: 'produce', nodes: [
    publishedStep('produce', producerV1, 0, undefined, 'false-value'),
    publishedStep('false-value', echoV1, 200, source('/a~1b/~0false'), 'null-value'),
    publishedStep('null-value', echoV1, 400, source('/a~1b/~0null'), 'missing-value'),
    publishedStep('missing-value', echoV1, 600, source('/a~1b/missing'), 'unexpected', 'fallback'),
    publishedStep('unexpected', echoV1, 800, { kind: 'literal', value: '不应执行' }),
    { id: 'fallback', kind: 'script', label: '使用保存的托管', position: position(800), scriptId: script.id, accountId: account.id },
  ] } })

  async function verifyRun(instance: Awaited<ReturnType<typeof serve>>) {
    const run = await finished(instance, workflow)
    assert.equal(run.status, 'success', JSON.stringify(run.steps))
    assert.equal(run.revision, workflow.revision)
    assert.equal(run.definition.nodes.find(node => node.id === 'produce')?.version, 1)
    assert.deepEqual(run.steps.map(step => [step.nodeId, step.status]), [
      ['produce', 'success'], ['false-value', 'success'], ['null-value', 'success'], ['missing-value', 'error'],
      ['fallback', 'success'], ['unexpected', 'skipped'],
    ])
    const [produced, falsy, empty, missing, fallback] = run.steps
    assert.deepEqual(produced.output, original)
    assert.equal(falsy.input, false)
    assert.equal(falsy.output, false)
    assert.equal(empty.input, null)
    assert.equal(empty.output, null)
    assert.match(missing.error ?? '', /找不到路径.*missing/u)
    assert.equal(missing.runId, undefined)
    assert.deepEqual(fallback.input, savedInput)
    assert.deepEqual(fallback.output, savedInput)
    assert(fallback.runId)
    const [child] = await instance.query<Run[]>('history.list', { id: fallback.runId })
    assert.equal(child.name, '原托管 · 指定账号')
    const timeline = await instance.query<RunStageEvent[]>('runs.timeline', { id: fallback.runId })
    assert(timeline.some(event => event.stage === 'complete-script' && event.status === 'completed'))
    assert(timeline.every(event => event.workflow?.workflowRunId === run.id && event.workflow.workflowNodeId === 'fallback'))
    return run
  }

  const first = await verifyRun(host)
  const newer = await host.act<Draft>('blockly.save', { id: producer.id, revision: producer.revision, name: '新版数据',
    workspace: returnWorkspace(literal({ 'a/b': { '~false': true, '~null': '新版', missing: '已出现' } })),
  })
  assert.equal((await host.act<Release>('blockly.publish', { id: newer.id, revision: newer.revision })).version, 2)
  await host.act('plugins.toggle', { id: 'blockly', enabled: false })
  await host.query('blockly.projects', {}, 404)
  assert.deepEqual((await host.query<Sources>('workflows.sources')).published.find(node => node.id === producer.id)?.versions, [1, 2])
  await verifyRun(host)

  const response = await fetch(`${host.api}/download/backup`)
  assert.equal(response.status, 200)
  const restored = await serve(t)
  const backup = await response.text()
  const result = await restored.act<{ inserted: Record<string, number> }>('backup.restore', { file: backup, confirmed: true })
  assert.equal(result.inserted[blocklyDraftCollection], 2)
  assert.equal(result.inserted[publishedNodeCollection], 3)
  await restored.act('plugins.toggle', { id: 'blockly', enabled: true })
  assert.deepEqual(await restored.query<Draft>('blockly.project', { id: producer.id }), { ...newer, versions: [1, 2] })
  assert.equal((await restored.query<WorkflowRun>('workflows.run', { id: first.id })).status, 'success')
  await assert.rejects(readdir(join(restored.dataDir, 'blockly-artifacts')), { code: 'ENOENT' })
  await restored.act('scripts.toggle', { id: script.id })
  await restored.act('accounts.toggle', { id: account.id, enabled: true })
  await restored.act('plugins.toggle', { id: 'blockly', enabled: false })
  await verifyRun(restored)
  const rebuilt = await readdir(join(restored.dataDir, 'blockly-artifacts'))
  assert.equal(rebuilt.filter(name => name.endsWith('.mjs')).length, 2)
})
