import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gameAdapters } from './index.ts'
import { nativeAdapter } from './native.ts'
import { blueArchiveLaunch } from './baah.ts'
import { betterGiLaunch } from './bettergi.ts'
import { maa, maaLaunch } from './maa.ts'

async function workspace(callback: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'cordis-mas-game-'))
  try { await callback(root) } finally { await rm(root, { recursive: true, force: true }) }
}

test('game adapter entries use unique ids and distinct upstream options', () => {
  assert.equal(new Set(gameAdapters.map(adapter => adapter.id)).size, gameAdapters.length)
  assert.ok(gameAdapters.length >= 5)
  assert.deepEqual(maaLaunch({ command: 'maa', installRoot: 'config-root', task: 'daily' }, { profile: 'alt' }).args,
    ['run', 'daily', '--batch', '--profile', 'alt'])
})

test('the optional MAA executable round-trips through its editor as a blank path', async () => {
  const config = await maa.prepare!({ task: 'daily' })
  assert.equal(config.command, '')
  assert.equal(maaLaunch(config, {}).command, 'maa')
  assert.deepEqual(await maa.prepare!(config), config)
})

test('native profile selection verifies account overrides without falling back', async () => {
  await workspace(async root => {
    await mkdir(join(root, 'User', 'OneDragon'), { recursive: true })
    await writeFile(join(root, 'User', 'OneDragon', 'Daily Run.json'), '{}')
    await mkdir(join(root, 'BAAH_CONFIGS'))
    await writeFile(join(root, 'BAAH_CONFIGS', 'second.json'), '{}')
    assert.deepEqual((await betterGiLaunch({ installRoot: root, command: 'BetterGI.exe' }, { profile: 'Daily Run' })).args,
      ['startOneDragon', 'Daily Run'])
    assert.deepEqual((await blueArchiveLaunch({ installRoot: root, command: 'BAAH.exe' }, { profile: 'second.json' })).args,
      ['second.json'])
    await assert.rejects(() => betterGiLaunch({ installRoot: root, command: 'BetterGI.exe' }, { profile: 'missing' }), /不存在/)
    await assert.rejects(() => blueArchiveLaunch({ installRoot: root, command: 'BAAH.exe' }, { profile: '../other' }), /配置名称/)
  })
})

test('a GUI launcher must emit a fresh completion record even when it exits with code zero', async () => {
  await workspace(async root => {
    const path = join(root, 'task.log')
    await writeFile(path, 'DONE\n')
    let extra = ''
    const adapter = nativeAdapter(() => ({
      command: process.execPath,
      cwd: root,
      args: ['-e', `require('node:fs').appendFileSync(process.argv[1], ${JSON.stringify(extra)})`, path],
      logs: { directory: root, filenames: /^task\.log$/u, success: /DONE/u, failure: /FAILED/u },
    }))
    const lines: string[] = []
    const script = { id: 'test', name: 'test', adapter: 'test' }
    const options = { signal: new AbortController().signal, log: (line: string) => lines.push(line) }
    await assert.rejects(() => adapter(script, options), /未报告完成/)
    await appendFile(path, 'DONE\n')
    extra = 'FAILED\nDONE\n'
    await assert.rejects(() => adapter(script, options), /FAILED/)
    extra = '启动任务\nDONE\n'
    await adapter(script, options)
    assert.ok(lines.includes('启动任务'))
  })
})

test('a native process can report recovery after retrying its own task', async () => {
  await workspace(async root => {
    const path = join(root, 'task.log')
    const adapter = nativeAdapter(() => ({
      command: process.execPath,
      cwd: root,
      args: ['-e', `require('node:fs').writeFileSync(process.argv[1], 'FAILED\\nDONE\\n')`, path],
      logs: { directory: root, filenames: /^task\.log$/u, success: /DONE/u, failure: /FAILED/u, successClearsFailure: true },
    }))
    await adapter({ id: 'test', name: 'test', adapter: 'test' }, { signal: new AbortController().signal, log: () => {} })
  })
})

test('a native launcher that stays open is stopped after its fresh completion log', async () => {
  await workspace(async root => {
    const adapter = nativeAdapter(() => ({
      command: process.execPath,
      cwd: root,
      args: ['-e', "require('node:fs').writeFileSync('task.log', 'DONE\\n'); setInterval(() => {}, 1000)"],
      logs: { directory: root, filenames: /^task\.log$/u, success: /DONE/u, closeOnCompletion: true },
    }))
    await adapter({ id: 'test', name: 'test', adapter: 'test' }, { signal: AbortSignal.timeout(7000), log: () => {} })
  })
})
