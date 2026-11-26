import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AdapterCatalog } from './adapters.ts'
import { Runner } from './execution.ts'
import { Scheduler } from './scheduler.ts'
import { ScriptManager } from './script-manager.ts'
import { Store } from './storage.ts'

test('scheduled wall-clock slot is deduplicated across restarts and the plan reaches the account', async () => {
  const path = await mkdtemp(join(tmpdir(), 'mas-scheduler-'))
  const now = new Date(2026, 10, 25, 12, 0)
  let store = new Store(path)
  try {
    store.put('scripts', { id: 'general', name: 'Test', adapter: 'general' })
    store.put('accounts', { id: 'account', scriptId: 'general', name: 'Primary', enabled: true, planId: 'plan' })
    store.put('plans', { id: 'plan', tasks: ['daily'] })
    store.put('queues', { id: 'schedule', name: 'Schedule', mode: 'daily', time: '12:00', scriptIds: ['general'] })
    const records: unknown[] = []
    const runner = new Runner(store, () => {})
    runner.register('general', async script => { records.push({ account: script.accountId, tasks: script.tasks }) })
    const scheduler = new Scheduler(store, runner)
    scheduler.tick(now)
    while (scheduler.busy()) await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(records, [{ account: 'account', tasks: ['daily'] }])
    store.close()
    store = new Store(path)
    const next = new Scheduler(store, new Runner(store, () => {}))
    next.tick(now)
    assert.equal(next.busy(), false)
    assert.equal(store.list('runs').length, 1)
  } finally {
    store.close()
    await rm(path, { force: true, recursive: true })
  }
})

test('multiple daily times run independently and remember earlier slots for the day', async () => {
  const path = await mkdtemp(join(tmpdir(), 'mas-daily-times-'))
  const morning = new Date(2026, 10, 25, 9)
  const evening = new Date(2026, 10, 25, 21)
  let store = new Store(path)
  try {
    store.put('scripts', { id: 'script', name: 'Daily', adapter: 'example' })
    store.put('queues', { id: 'schedule', name: 'Schedule', mode: 'daily', time: '21:00', times: ['21:00', '09:00'], scriptIds: ['script'] })
    const runner = new Runner(store, () => {})
    let count = 0
    runner.register('example', async () => { count++ })
    const scheduler = new Scheduler(store, runner)
    for (const slot of [morning, morning, evening]) {
      scheduler.tick(slot)
      while (scheduler.busy()) await new Promise(resolve => setImmediate(resolve))
    }
    assert.equal(count, 2)
    store.close()
    store = new Store(path)
    const restarted = new Runner(store, () => {})
    restarted.register('example', async () => { count++ })
    const next = new Scheduler(store, restarted)
    next.tick(morning)
    next.tick(evening)
    assert.equal(next.busy(), false)
    assert.equal(store.list('runs').length, 2)
  } finally {
    store.close()
    await rm(path, { force: true, recursive: true })
  }
})

test('one-off queue starts at the requested entry and cannot run a different script’s account', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-scope-'))
  const store = new Store(root)
  try {
    for (const id of ['first', 'second', 'third']) {
      store.put('scripts', { id, name: id, adapter: 'general', command: process.execPath })
      store.put('accounts', { id: `${id}-account`, scriptId: id, enabled: true, name: id })
    }
    const recorded: unknown[] = []
    const runner = new Runner(store, () => {})
    runner.register('general', async (script) => { recorded.push(script.accountId) })
    const scheduler = new Scheduler(store, runner, { scripts: new ScriptManager(store, new AdapterCatalog()) })
    const queue = { id: 'queue', name: 'Queue', mode: 'manual' as const, scriptIds: ['first', 'second', 'third'] }
    assert.throws(() => scheduler.run(queue, { startAt: 'second', accounts: new Map([['second', ['first-account']]]) }), /账号范围/)
    assert.equal(store.list('runs').length, 0)
    scheduler.run(queue, { startAt: 'second', scriptIds: ['third', 'first', 'second'], accounts: new Map([['third', []]]) })
    while (scheduler.busy()) await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(recorded, ['second-account'])
  } finally { store.close(); await rm(root, { recursive: true, force: true }) }
})

test('queue results retain the failed stage and continue with later selected tasks', async () => {
  const path = await mkdtemp(join(tmpdir(), 'mas-scheduler-result-'))
  const store = new Store(path)
  try {
    store.put('scripts', { id: 'first', name: 'First', adapter: 'example' })
    store.put('scripts', { id: 'second', name: 'Second', adapter: 'example' })
    const runner = new Runner(store, () => {})
    runner.register('example', async script => {
      if (script.id === 'first') throw new Error('脚本拒绝启动')
    })
    const scheduler = new Scheduler(store, runner)
    const queue = { id: 'queue', name: 'Queue', mode: 'manual' as const, scriptIds: ['first', 'second'] }
    await scheduler.start(queue)
    while (scheduler.busy()) await new Promise(resolve => setImmediate(resolve))
    const result = store.get('queue-results', queue.id)
    assert(Array.isArray(result?.results))
    assert.deepEqual(result.results.map(({ scriptId, status, stage, error }) => ({ scriptId, status, stage, error })), [
      { scriptId: 'first', status: 'error', stage: 'start-script', error: '脚本拒绝启动' },
      { scriptId: 'second', status: 'success', stage: undefined, error: undefined },
    ])
  } finally {
    store.close()
    await rm(path, { force: true, recursive: true })
  }
})

test('live queue progress identifies the running account and records pending accounts on cancellation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-queue-progress-'))
  const store = new Store(root)
  const runner = new Runner(store, () => {})
  const scheduler = new Scheduler(store, runner)
  try {
    store.put('scripts', { id: 'script', name: 'Example', adapter: 'example' })
    for (const id of ['first', 'second']) store.put('accounts', { id, scriptId: 'script', name: id, enabled: true })
    const entered = Promise.withResolvers<void>()
    runner.register('example', async (_, { signal, started }) => {
      started?.()
      entered.resolve()
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    })
    const queue = { id: 'queue', name: 'Queue', mode: 'manual' as const, scriptIds: ['script'] }
    await scheduler.start(queue)
    await entered.promise
    const live = scheduler.progress(queue.id)
    assert.deepEqual(scheduler.activeIds(), [queue.id])
    assert(live.running)
    assert.deepEqual(live.rows.map(({ accountId, status, stage }) => ({ accountId, status, stage })), [
      { accountId: 'first', status: 'running', stage: 'complete-script' },
      { accountId: 'second', status: 'pending', stage: undefined },
    ])
    assert(live.rows[0].id)
    scheduler.stop(queue.id)
    assert(scheduler.progress(queue.id).stopping)
    await scheduler.close()
    const complete = scheduler.progress(queue.id)
    assert(complete.finished)
    assert.equal(complete.running, false)
    assert.deepEqual(complete.rows.map(row => [row.status, row.id]), [['cancelled', live.rows[0].id], ['cancelled', undefined]])
  } finally {
    await scheduler.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})
