import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import type { Script } from '../execution.ts'
import { validateZenlessRun, zenless, zenlessLaunch } from './zenless.ts'

const accounts = [
  'instance_list:',
  '  - idx: 1',
  '    active: true',
  '    active_in_od: true',
  '  - idx: 2',
  '    active: false',
  '    active_in_od: false',
].join('\n')

async function install() {
  const root = await mkdtemp(join(tmpdir(), 'mas-zenless-'))
  const command = join(root, 'OneDragon-RuntimeLauncher.exe')
  const yaml = join(root, 'config', 'one_dragon.yml')
  await mkdir(dirname(yaml))
  await writeFile(command, '')
  await writeFile(yaml, accounts)
  return { root, command, yaml, async close() {
    const resolved = await realpath(root)
    assert.equal(dirname(resolved), await realpath(tmpdir()))
    assert.match(basename(resolved), /^mas-zenless-/u)
    await rm(resolved, { recursive: true })
  } }
}

test('Zenless verifies a named instance and follows only its one-dragon completion log', async t => {
  const app = await install()
  t.after(app.close)
  const saved = await zenless.prepare!({ command: app.command, instance: 1 })
  const launch = await zenlessLaunch(saved, {})
  assert.deepEqual(launch.args, ['-o', '-c', '-i', '1'])
  assert.deepEqual((await zenlessLaunch(saved, { instance: 2 })).args, ['-o', '-c', '-i', '2'])
  assert.equal(launch.cwd, await realpath(app.root))
  assert.equal(launch.logs.directory, join(launch.cwd, '.log'))
  assert(launch.logs.filenames.test('log.txt'))
  assert(launch.logs.success.test('[ 一条龙 ] 执行成功 返回状态 全部结束'))
  assert(!launch.logs.success.test('[ 运行应用组 ] 执行成功 返回状态 全部结束'))
  await assert.rejects(() => zenlessLaunch(saved, { instance: 3 }), /实例 3 不存在/)
  await assert.rejects(() => zenlessLaunch(saved, { instance: '1,2' }), /实例编号/)
})

test('Zenless prevents launcher fallback when the installation only runs its active instance', async t => {
  const app = await install()
  t.after(app.close)
  await writeFile(app.yaml, `${accounts}\ninstance_run: 仅运行当前\n`)
  assert.deepEqual((await zenlessLaunch({ command: app.command, instance: 1 }, {})).args, ['-o', '-c', '-i', '1'])
  await assert.rejects(() => zenlessLaunch({ command: app.command, instance: 2 }, {}), /仅运行当前/)
})

test('Zenless preflight detects a detached UAC launcher without starting any process', async t => {
  const app = await install()
  t.after(app.close)
  const script: Script = { id: 'zenless', name: '示例', adapter: 'zenless', adapterConfig: { command: app.command, instance: 1 } }
  const { signal } = new AbortController()
  await assert.rejects(() => validateZenlessRun(script, signal, async probeSignal => {
    assert.equal(probeSignal, signal)
    return false
  }), /管理员权限/)
  await validateZenlessRun(script, signal, async () => true)
})
