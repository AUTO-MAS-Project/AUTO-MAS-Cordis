import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from 'cordis'
import type { Adapter, Script } from './execution.ts'
import { createMaaUpdateFeature } from './maa-updates.ts'
import type { RunStage, RunStageStatus } from './run-lifecycle.ts'

const script: Script = {
  id: 'daily', name: '明日方舟 · 备用账号', adapter: 'maa', accountId: 'second', cwd: 'game-directory',
  adapterConfig: { command: 'custom-maa', configRoot: 'custom-config', task: 'daily', profile: 'first' },
  accountConfig: { profile: 'second', task: 'alternate' },
}

async function fixture(config: object = {}, execute?: Adapter) {
  const ctx = new Context()
  const feature = createMaaUpdateFeature(execute)
  await ctx.plugin(feature.component, config).await()
  const logs: string[] = []
  const stages: { stage: RunStage; status: RunStageStatus; message?: string }[] = []
  const abort = new AbortController()
  const options = { signal: abort.signal, log: (line: string) => logs.push(line),
    report: (stage: RunStage, status: RunStageStatus, message?: string) => { stages.push({ stage, status, message }) } }
  return { ctx, abort, options, logs, stages }
}

test('MAA core updates are opt-in and never apply to other adapters', async () => {
  const execute: Adapter = async () => { assert.fail('unexpected update') }
  const defaults = await fixture({}, execute)
  await defaults.ctx.serial('mas/before-script', script, defaults.options)
  await defaults.ctx.serial('mas/after-script', script, defaults.options, 'success')
  const enabled = await fixture({ before: true, after: true }, execute)
  await enabled.ctx.serial('mas/before-script', { ...script, adapter: 'm9a' }, enabled.options)
  await enabled.ctx.serial('mas/after-script', { ...script, adapter: 'mss' }, enabled.options, 'success')
  const keys = new Set<string>()
  defaults.ctx.emit('mas/script-resource-keys', script, keys)
  enabled.ctx.emit('mas/script-resource-keys', { ...script, adapter: 'm9a' }, keys)
  assert.equal(keys.size, 0)
  enabled.ctx.emit('mas/script-resource-keys', script, keys)
  assert.deepEqual([...keys], ['maa:shared-runtime'])
})

test('selected timings use the same executable, working directory and CLI config as the task', async () => {
  const commands: Script[] = []
  const { ctx, options, logs, stages } = await fixture({ before: true, after: true }, async (command, io) => {
    commands.push(command)
    io.log('update output')
  })
  await ctx.serial('mas/before-script', script, options)
  await ctx.serial('mas/after-script', script, options, 'success')
  assert.equal(commands.length, 2)
  for (const command of commands) {
    assert.equal(command.command, 'custom-maa')
    assert.equal(command.cwd, script.cwd)
    assert.deepEqual(command.args, ['update', '--batch'])
    assert.deepEqual(command.env, { MAA_CONFIG_DIR: 'custom-config' })
  }
  assert.equal(logs.filter(line => line.includes('update output')).length, 2)
  assert.deepEqual(stages.map(event => [event.stage, event.status]), [
    ['script-update', 'started'], ['script-update', 'completed'], ['script-update', 'started'], ['script-update', 'completed'],
  ])
  assert.match(stages[0].message ?? '', /运行前/u)
  assert.match(stages[2].message ?? '', /运行后/u)
  assert.deepEqual(script.accountConfig, { profile: 'second', task: 'alternate' })
})

test('after skips cancelled runs, and process cancellation keeps the original reason', async () => {
  const { ctx, options, abort, stages } = await fixture({ after: true }, async () => { assert.fail('unexpected update') })
  await ctx.serial('mas/after-script', script, options, 'cancelled')
  assert.equal(stages[0].status, 'skipped')
  const error = new Error('用户停止任务')
  abort.abort(error)
  await ctx.serial('mas/after-script', script, options, 'error')

  const before = await fixture({ before: true }, async (_command, io) => {
    before.abort.abort(error)
    io.signal.throwIfAborted()
  })
  await assert.rejects(before.ctx.serial('mas/before-script', script, before.options), cause => cause === error)
  assert.equal(before.stages.at(-1)?.status, 'cancelled')
})

test('update errors follow the configured failure policy', async () => {
  const execute: Adapter = async () => { throw new Error('test download failed') }
  const warning = await fixture({ before: true }, execute)
  await warning.ctx.serial('mas/before-script', script, warning.options)
  assert.match(warning.logs.join('\n'), /test download failed/u)
  assert.equal(warning.stages.at(-1)?.status, 'failed')

  const fail = await fixture({ after: true, failurePolicy: 'fail' }, execute)
  await assert.rejects(fail.ctx.serial('mas/after-script', script, fail.options, 'success'), /test download failed/u)
})

test('updates have their own timeout and use the configured failure policy', async () => {
  const { ctx, options, logs } = await fixture({ before: true, timeoutSeconds: 1 }, async (_command, { signal }) => {
    await new Promise<void>((resolve, reject) => {
      // AbortSignal.timeout does not keep the test process alive by itself.
      const watchdog = setTimeout(resolve, 2000)
      signal.addEventListener('abort', () => { clearTimeout(watchdog); reject(signal.reason) }, { once: true })
    })
  })
  await ctx.serial('mas/before-script', script, options)
  assert.match(logs.join('\n'), /超时.*1/u)
  assert.equal(options.signal.aborted, false)
})
