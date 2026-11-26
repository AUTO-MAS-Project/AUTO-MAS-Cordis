import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AdapterCatalog, runtimeAdapters } from './adapters.ts'
import { createApp } from './app.ts'
import type { Run } from './execution.ts'
import { nodeModule } from './node-module.ts'
import { ScriptManager } from './script-manager.ts'
import { Store } from './storage.ts'
import type { Page } from './ui.ts'

test('one-off overrides are validated and leave saved script and account unchanged', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-script-manager-'))
  const store = new Store(root)
  try {
    const adapters = new AdapterCatalog()
    adapters.register(runtimeAdapters[0])
    const scripts = new ScriptManager(store, adapters)
    const saved = await scripts.save({ name: 'Daily', command: process.execPath, args: ['saved'] })
    const account = scripts.listAccounts(saved.id)[0]
    scripts.saveAccount({ id: account.id, scriptId: saved.id, name: account.name, args: ['account'] })

    const once = await scripts.snapshot(saved.id, { accountId: account.id, config: { args: ['once'] }, params: { timeoutSeconds: 12 } })
    assert.equal(once.id, saved.id)
    assert.equal(once.adapter, saved.adapter)
    assert.equal(once.accountId, account.id)
    assert.equal(once.name, 'Daily · 默认账号')
    assert.equal(once.command, process.execPath)
    assert.deepEqual(once.args, ['once', 'account'])
    assert.equal(once.timeoutSeconds, 12)
    assert.deepEqual(scripts.get(saved.id)?.args, ['saved'])
    assert.deepEqual(scripts.listAccounts(saved.id)[0].args, ['account'])
    assert.equal(scripts.get(saved.id)?.timeoutSeconds, undefined)

    await assert.rejects(scripts.snapshot(saved.id, { config: { name: 'Another' } }), /临时覆盖/)
    await assert.rejects(scripts.snapshot(saved.id, { config: { command: 'another.exe' } }), /临时覆盖/)
    await assert.rejects(scripts.snapshot(saved.id, { params: { env: {} } }), /临时执行参数/)
    await assert.rejects(scripts.snapshot(saved.id, { params: { args: ['a', 3] } }), /启动参数/)
    await assert.rejects(scripts.snapshot(saved.id, { accountId: 'unrelated' }), /账号/)
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('optional association managers do not gate reads or unlinking stored scripts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-script-association-'))
  const store = new Store(root)
  try {
    const adapters = new AdapterCatalog()
    adapters.register(runtimeAdapters[0])
    const profile = { id: 'device', name: 'Emulator', enabled: true }
    let available = true
    const scripts = new ScriptManager(store, adapters, {
      emulators: () => available ? { get: id => id === profile.id ? profile : undefined } : undefined,
    })

    store.put('scripts', { id: 'old', name: 'Old script', adapter: 'general', command: process.execPath })
    const previous = scripts.get('old')!
    assert.notEqual(scripts.prepareRun(previous), previous)
    const input = { id: previous.id, name: previous.name, command: previous.command }
    await assert.rejects(scripts.save({ ...input, emulatorId: 'unknown' }), /模拟器/)
    const linked = await scripts.save({ ...input, emulatorId: profile.id })
    const snapshot = scripts.prepareRun(linked)
    assert.deepEqual(snapshot.emulator, profile)
    assert.notEqual(snapshot.emulator, profile)
    assert.equal(store.get('scripts', linked.id)?.emulator, undefined)

    available = false
    assert.equal(scripts.list()[0].emulatorId, profile.id)
    assert.equal((await scripts.save(input)).emulatorId, profile.id)
    assert.equal((await scripts.save({ ...input, emulatorId: '' })).emulatorId, undefined)
    assert.equal(store.get('scripts', linked.id)?.emulatorId, undefined)
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('a one-off Node module launch can override its input with structured JSON', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-script-node-input-'))
  const store = new Store(root)
  try {
    const adapters = new AdapterCatalog()
    adapters.register(nodeModule)
    const scripts = new ScriptManager(store, adapters)
    const modulePath = join(root, 'workflow.mjs')
    await writeFile(modulePath, 'export default ({ input }) => input')
    const saved = await scripts.save({ name: 'Workflow', adapter: 'node-module', modulePath, nodeInput: '{"saved":true}' })
    const snapshot = await scripts.snapshot(saved.id, { config: { nodeInput: { values: [1, true] } } })
    assert.deepEqual(snapshot.adapterConfig, { modulePath: saved.adapterConfig?.modulePath, nodeInput: { values: [1, true] } })
    assert.deepEqual(scripts.get(saved.id)?.adapterConfig?.nodeInput, { saved: true })
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('the existing browser API uses declared association options and one-off launch overrides', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-script-api-'))
  let app: Awaited<ReturnType<typeof createApp>> | undefined
  try {
    app = await createApp({ dataDir: root })
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const address = app.server.address()
    assert(address && typeof address === 'object')
    const api = `http://127.0.0.1:${address.port}/api/ui/v1`

    const page = await fetch(`${api}/page?path=/scripts/new/general`)
    assert.equal(page.status, 200)
    const descriptor = (await page.json()).page as Page
    const fields = descriptor.components[0].fields ?? []
    assert.equal(fields.find(field => field.key === 'emulatorId')?.source, 'emulators.options')
    assert.equal(fields.find(field => field.key === 'gameId')?.source, 'games.options')

    const call = async <T>(kind: 'actions' | 'query', id: string, input: unknown): Promise<T> => {
      const response = await fetch(`${api}/${kind}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, input }) })
      const result = await response.json()
      assert.equal(response.status, 200, JSON.stringify(result))
      return result.data
    }
    const args = (label: string) => ['-e', `console.log(${JSON.stringify(label)})`]
    const { id } = await call<{ id: string }>('actions', 'scripts.create', { name: 'API test', command: process.execPath, args: args('saved') })

    async function launch(input: unknown) {
      const started = await call<Run>('actions', 'scripts.run', input)
      assert.equal(started.scriptId, id)
      for (let attempt = 0; attempt < 100; attempt++) {
        const [run] = await call<Run[]>('query', 'history.list', { id: started.id })
        if (run && run.status !== 'running') {
          assert.equal(run.status, 'success', run.error)
          return call<string[]>('query', 'runs.logs', { id: started.id })
        }
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      assert.fail('任务未在测试时限内结束')
    }

    assert((await launch({ id, overrides: { params: { args: args('once') } } })).includes('once'))
    assert((await launch({ id })).includes('saved'))
  } finally {
    await app?.close()
    await rm(root, { recursive: true, force: true })
  }
})
