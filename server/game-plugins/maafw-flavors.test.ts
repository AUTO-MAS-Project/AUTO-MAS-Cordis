import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadProject } from '../maa/project.ts'
import { gameAdapters } from './index.ts'
import { m9aInput } from './m9a.ts'
import { mssInput } from './mss.ts'

async function withProject(doc: Record<string, unknown>, callback: (path: string) => Promise<void>) {
  const path = await mkdtemp(join(tmpdir(), 'cordis-mas-flavor-'))
  try {
    await writeFile(join(path, 'interface.json'), JSON.stringify({ interface_version: 2, ...doc }))
    await callback(path)
  } finally {
    await rm(path, { recursive: true, force: true })
  }
}

test('M9A manages the supported login and lifecycle tasks around the selected queue', async () => {
  await withProject({ name: 'm9a', controller: [{ name: 'ADB', type: 'Adb' }],
    resource: [{ name: '官服', path: ['official'] }, { name: '国际服（EN）', path: ['global'] }],
    task: [
      { name: 'Boot', entry: 'StartUp', controller: ['ADB'] },
      { name: 'Shutdown', entry: 'Close1999', controller: ['ADB'] },
      { name: 'Switch', entry: 'SwitchAccount', resource: ['官服'], option: ['User'] },
      { name: 'Codes', entry: 'redeem_code', option: ['自定义兑换码'] },
      { name: 'Arcade', entry: '8bit' },
    ],
    option: {
      User: { type: 'input', inputs: [{ name: '账号', pipeline_type: 'string' }] },
      自定义兑换码: { type: 'input', inputs: [{ name: '兑换码', pipeline_type: 'string', default: '占位' }] },
    },
  }, async projectPath => {
    const project = await loadProject(projectPath)
    const input = { projectPath, tasks: ['Shutdown', 'Arcade', 'Codes', 'Boot'] }
    const prepared = m9aInput(project, input, { officialAccount: 'nickname' })
    assert.deepEqual(prepared.tasks, ['Boot', 'Switch', 'Codes', 'Shutdown'])
    assert.deepEqual(m9aInput(project, input, { officialAccount: 'nickname' }, true).tasks, ['Boot', 'Switch', 'Codes'])
    assert.deepEqual(prepared.options, { User: { 账号: 'nickname' }, 自定义兑换码: { 兑换码: '' } })
    assert.deepEqual(input.tasks, ['Shutdown', 'Arcade', 'Codes', 'Boot'])
    assert.throws(() => m9aInput(project, { ...input, resource: '国际服（EN）' }, { officialAccount: 'nickname' }), /官服/)
    assert.throws(() => m9aInput(project, { ...input, tasks: ['Arcade'] }, {}), /可执行任务/)
  })
})

test('MSS requires a desktop controller and places selected activity ahead of tribulation', async () => {
  await withProject({ name: 'MaaStellaSora-Personal', controller: [{ name: 'PC', type: 'Win32' }, { name: 'ADB', type: 'Adb' }],
    resource: [{ name: '官服', path: ['official'] }],
    task: [
      { name: 'Tower', entry: '星塔_入口_agent' },
      { name: 'Activity', entry: '活动快速战斗_入口' },
      { name: 'Bounty', entry: '战斗_入口', option: ['悬赏试炼关卡'] },
      { name: 'Gift', entry: 'Gift' },
    ],
    option: { 悬赏试炼关卡: { type: 'select', cases: [{ name: '基础试炼' }, { name: '技巧试炼' }] } },
  }, async projectPath => {
    const project = await loadProject(projectPath)
    const input = { projectPath, tasks: ['Tower', 'Gift', 'Activity'] }
    assert.throws(() => mssInput(project, { ...input, controller: 'ADB' }, {}), /Win32/)
    if (process.platform === 'win32') {
      const prepared = mssInput(project, input, { tribulationStage: '技巧试炼' })
      assert.deepEqual(prepared.tasks, ['Gift', 'Activity', 'Bounty', 'Tower'])
      assert.deepEqual(prepared.options, { 悬赏试炼关卡: '技巧试炼' })
      assert.throws(() => mssInput(project, input, { tribulationStage: 'unavailable' }), /悬赏试炼/)
    }
  })
})

test('both dedicated MaaFramework types participate in account queue plans', () => {
  for (const id of ['m9a', 'mss']) assert.equal(gameAdapters.find(adapter => adapter.id === id)?.usesPlan, true)
})
