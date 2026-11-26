import assert from 'node:assert/strict'
import test from 'node:test'
import { runM7a, type M7aCommand } from './hsr.ts'

const runId = '20261125-124501-afe1'
const healthy = {
  first_run_completed: true, game_path_exists: true, cloud_game_enable: false,
  active_run: null, elevation: 'admin', runs_dir: process.cwd(),
}

test('M7A waits for a terminal record on a direct administrator run', async () => {
  const commands: string[][] = []
  const invoke: M7aCommand = async args => {
    commands.push(args)
    if (args[0] === '--status') return { code: 0, data: healthy }
    return { code: 0, data: { run_id: runId, status: 'success', exit_code: 0 } }
  }
  await runM7a(invoke, async () => {}, { task: 'daily' }, new AbortController().signal, () => {})
  assert.deepEqual(commands, [['--status'], ['daily', '--after-finish', 'None', '--non-interactive', '--json']])
})

test('M7A rejects interactive UAC before starting a task', async () => {
  let count = 0
  const invoke: M7aCommand = async () => {
    count++
    return { code: 0, data: { ...healthy, elevation: 'uac' } }
  }
  await assert.rejects(() => runM7a(invoke, async () => {}, { task: 'daily' }, new AbortController().signal, () => {}), /UAC/)
  assert.equal(count, 1)
})

test('M7A follows a detached run and reports its upstream result', async () => {
  const commands: string[][] = []
  const invoke: M7aCommand = async args => {
    commands.push(args)
    if (args[0] === '--status') return { code: 0, data: { ...healthy, elevation: 'task' } }
    if (args[0] === '--follow') return { code: 1, data: { run_id: runId, status: 'failed', exit_code: 1, reason: 'account_mismatch' } }
    return { code: 0, data: { run_id: runId, status: 'running' } }
  }
  await assert.rejects(() => runM7a(invoke, async id => assert.equal(id, runId), { task: 'daily' }, new AbortController().signal, () => {}), /account_mismatch/)
  assert.deepEqual(commands.at(-1), ['--follow', runId, '--json'])
})

test('M7A cancellation sends stop for the exact detached run and confirms its terminal record', async () => {
  const controller = new AbortController()
  const commands: string[][] = []
  let control = false
  const invoke: M7aCommand = async args => {
    commands.push(args)
    if (args[0] === '--status') return { code: 0, data: { ...healthy, elevation: 'task' } }
    if (args[0] === '--control') {
      control = true
      return { code: 0, data: { run_id: runId, status: 'stopped' } }
    }
    if (args[0] === '--follow') {
      assert.equal(control, true)
      return { code: 6, data: { run_id: runId, status: 'stopped', exit_code: 6 } }
    }
    controller.abort(new Error('用户停止任务'))
    return { code: 0, data: { run_id: runId, status: 'running' } }
  }
  await assert.rejects(() => runM7a(invoke, async () => {}, { task: 'daily' }, controller.signal, () => {}), /用户停止任务/)
  assert.deepEqual(commands.slice(-2), [['--control', runId, 'stop', '--json'], ['--follow', runId, '--json']])
})
