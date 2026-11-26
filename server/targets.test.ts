import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Store } from './storage.ts'
import { Emulators, Games, type EmulatorProfile, type GameProfile, type TargetHost } from './targets.ts'
import type { Script } from './execution.ts'

const script: Script = { id: 'script', name: 'Example', adapter: 'maafw', adapterConfig: {} }
const emulator: EmulatorProfile = { id: 'vm', name: 'Fixture VM', enabled: true, address: 'emulator-5554', adbPath: 'test-adb', command: 'test-emulator', args: [], timeoutSeconds: 1 }
const game: GameProfile = { id: 'app', name: 'Fixture game', enabled: true, kind: 'adb', packageName: 'example.game', activity: '.MainActivity', timeoutSeconds: 1 }

async function fixtures() {
  const root = await mkdtemp(join(tmpdir(), 'mas-targets-'))
  const store = new Store(root)
  store.put('emulators', emulator)
  store.put('games', game)
  return { store, async cleanup() { store.close(); await rm(root, { recursive: true, force: true }) } }
}

function transport() {
  let emulatorRunning = false
  let gamePid = ''
  let startIdentity = '6789'
  const calls: string[] = []
  const host: TargetHost = {
    platform: process.platform,
    pause: async () => {},
    desktop: async () => [],
    async command(executable, args, signal) {
      signal.throwIfAborted()
      calls.push(`${executable} ${args.join(' ')}`)
      const command = args.slice(2).join(' ')
      if (command === 'get-state') return emulatorRunning ? { code: 0, stdout: 'device' } : { code: 1, stdout: '' }
      if (command === 'shell getprop sys.boot_completed') return { code: 0, stdout: '1' }
      if (command === 'shell am get-current-user') return { code: 0, stdout: '0' }
      if (command === 'shell pidof example.game') return { code: gamePid ? 0 : 1, stdout: gamePid }
      if (command.startsWith('shell cat /proc/')) return { code: 0, stdout: `${gamePid} (example.game) ${['S', ...Array(18).fill('0'), startIdentity].join(' ')}` }
      if (command === 'shell am start --user 0 -n example.game/.MainActivity') {
        gamePid = '123'
        return { code: 0, stdout: 'Starting: Intent { cmp=example.game/.MainActivity }' }
      }
      if (command === 'shell am force-stop --user 0 example.game') { gamePid = ''; return { code: 0, stdout: '' } }
      return { code: 0, stdout: '' }
    },
    async start(executable) {
      calls.push(`start ${executable}`)
      emulatorRunning = true
      return { pid: 99, exited: () => !emulatorRunning, async close() { calls.push(`close ${executable}`); emulatorRunning = false } }
    },
  }
  return { host, calls, borrow() { emulatorRunning = true; gamePid = '123' }, replaceProcess() { startIdentity = '9876' } }
}

test('prepares real profile stages, injects both adapter config forms and unwinds owned targets once', async () => {
  const { store, cleanup } = await fixtures()
  const runtime = transport()
  const games = new Games(store, new Emulators(store), runtime.host)
  const stages: string[] = []
  try {
    const input = { ...script, emulatorId: 'vm', gameId: 'app' }
    assert(games.resourceKeys(input).includes('adb:emulator-5554'))
    const prepared = await games.prepare(input, { signal: new AbortController().signal, log() {}, report: (stage, state) => stages.push(`${stage}:${state}`) })
    assert.equal(prepared.script.address, 'emulator-5554')
    assert.equal(prepared.script.adbPath, 'test-adb')
    assert.deepEqual(prepared.script.adapterConfig, { address: 'emulator-5554', adbPath: 'test-adb' })
    assert.deepEqual(stages, ['emulator:started', 'emulator:completed', 'game:started', 'game:completed'])
    await Promise.all([prepared.close(), prepared.close()])
    assert.deepEqual(runtime.calls.filter(call => call.startsWith('start ') || call.startsWith('close ') || call.includes('force-stop')), [
      'start test-emulator', 'test-adb -s emulator-5554 shell am force-stop --user 0 example.game', 'close test-emulator',
    ])
  } finally { await cleanup() }
})

test('borrows an existing emulator and game, honoring explicit adapter connection settings', async () => {
  const { store, cleanup } = await fixtures()
  const runtime = transport()
  runtime.borrow()
  const games = new Games(store, new Emulators(store), runtime.host)
  try {
    const input = { ...script, emulatorId: 'vm', gameId: 'app', adapterConfig: { address: 'emulator-5556', adbPath: 'explicit-adb' } }
    assert(games.resourceKeys(input).includes('adb:emulator-5556'))
    const prepared = await games.prepare(input, { signal: new AbortController().signal, log() {} })
    await prepared.close()
    assert.equal(prepared.script.address, 'emulator-5556')
    assert.equal(prepared.script.adbPath, 'explicit-adb')
    assert(runtime.calls.every(call => call.startsWith('explicit-adb -s emulator-5556 ')))
    assert(!runtime.calls.some(call => call.includes('am start') || call.includes('force-stop')))
  } finally { await cleanup() }
})

test('compensates a started emulator on cancellation and classifies opt-out targets', async () => {
  const { store, cleanup } = await fixtures()
  const runtime = transport()
  const controller = new AbortController()
  const base = runtime.host.command
  runtime.host.command = (executable, args, signal) => {
    if (args.includes('pidof')) { controller.abort(new Error('用户停止任务')); signal.throwIfAborted() }
    return base(executable, args, signal)
  }
  const stages: string[] = []
  const games = new Games(store, new Emulators(store), runtime.host)
  try {
    await assert.rejects(games.prepare({ ...script, emulatorId: 'vm', gameId: 'app' }, {
      signal: controller.signal, log() {}, report: (stage, state) => stages.push(`${stage}:${state}`),
    }), /用户停止任务/)
    assert.equal(stages.at(-1), 'game:cancelled')
    assert(runtime.calls.includes('close test-emulator'))
    stages.length = 0
    for (const adapter of ['general', 'node-module', 'maafw']) {
      const noTargets = { ...script, adapter }
      const prepared = await games.prepare(noTargets, { signal: new AbortController().signal, log() {}, report: (stage, state) => stages.push(`${stage}:${state}`) })
      assert.equal(prepared.script, noTargets)
      await prepared.close()
    }
    assert.deepEqual(stages, ['emulator:skipped', 'game:skipped', 'emulator:skipped', 'game:skipped', 'emulator:delegated', 'game:delegated'])
  } finally { await cleanup() }
})

test('does not stop a replacement Android process after a managed game run', async () => {
  const { store, cleanup } = await fixtures()
  const runtime = transport()
  try {
    const games = new Games(store, new Emulators(store), runtime.host)
    const prepared = await games.prepare({ ...script, emulatorId: 'vm', gameId: 'app' }, { signal: new AbortController().signal, log() {} })
    runtime.replaceProcess()
    await prepared.close()
    assert(!runtime.calls.some(call => call.includes('force-stop')))
    assert(runtime.calls.includes('close test-emulator'))
  } finally { await cleanup() }
})

test('locks and runs against the selected profile snapshot after its saved configuration changes', async () => {
  const { store, cleanup } = await fixtures()
  const runtime = transport()
  runtime.borrow()
  try {
    const games = new Games(store, new Emulators(store), runtime.host)
    store.put<EmulatorProfile>('emulators', { ...emulator, address: 'emulator-5558', adbPath: 'other-adb' })
    store.put<GameProfile>('games', { ...game, enabled: false })
    const input = { ...script, emulatorId: 'vm', gameId: 'app', emulator, game }
    assert(games.resourceKeys(input).includes('adb:emulator-5554'))
    const prepared = await games.prepare(input, { signal: new AbortController().signal, log() {} })
    await prepared.close()
    assert.equal(prepared.script.address, 'emulator-5554')
    assert(runtime.calls.every(call => call.startsWith('test-adb -s emulator-5554 ')))
  } finally { await cleanup() }
})

test('reports a failed game stage and releases the already prepared emulator', async () => {
  const { store, cleanup } = await fixtures()
  const runtime = transport()
  const stages: string[] = []
  const logs: string[] = []
  try {
    store.put<GameProfile>('games', { ...game, packageName: 'incorrect package' })
    const games = new Games(store, new Emulators(store), runtime.host)
    await assert.rejects(games.prepare({ ...script, emulatorId: 'vm', gameId: 'app' }, {
      signal: new AbortController().signal, log: line => logs.push(line), report: (stage, state) => stages.push(`${stage}:${state}`),
    }), /包名/)
    assert.deepEqual(stages, ['emulator:started', 'emulator:completed', 'game:started', 'game:failed'])
    assert(logs.some(line => line.includes('游戏') && line.includes('包名')))
    assert(runtime.calls.includes('close test-emulator'))
  } finally { await cleanup() }
})

test('resolves launcher-only Android activities and launches the matching component explicitly', async () => {
  const { store, cleanup } = await fixtures()
  const runtime = transport()
  const base = runtime.host.command
  const launchIntent = '-a android.intent.action.MAIN -c android.intent.category.LAUNCHER'
  runtime.host.command = (executable, args, signal) => {
    const command = args.slice(2).join(' ')
    if (command === `shell cmd package resolve-activity --brief --user 0 ${launchIntent} -p example.game`) {
      return Promise.resolve({ code: 0, stdout: 'priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=false\r\nexample.game/.MainActivity\r\n' })
    }
    if (command === `shell am start --user 0 ${launchIntent} -n example.game/.MainActivity`) {
      return base(executable, [...args.slice(0, 7), '-n', 'example.game/.MainActivity'], signal)
    }
    if (args.includes('start')) {
      return Promise.resolve({ code: 0, stdout: 'Error: Activity not started, unable to resolve Intent' })
    }
    return base(executable, args, signal)
  }
  try {
    store.put<GameProfile>('games', { ...game, activity: '' })
    const games = new Games(store, new Emulators(store), runtime.host)
    const logs: string[] = []
    const prepared = await games.prepare({ ...script, emulatorId: 'vm', gameId: 'app' }, {
      signal: new AbortController().signal, log: line => logs.push(line),
    })
    await prepared.close()
    assert(logs.some(line => line.includes('游戏已就绪') && line.includes(game.name)))
    assert(runtime.calls.some(call => call.includes('am force-stop')))
  } finally { await cleanup() }
})

test('does not start a different emulator to satisfy an offline explicit ADB selection', async () => {
  const { store, cleanup } = await fixtures()
  const runtime = transport()
  const stages: string[] = []
  try {
    const games = new Games(store, new Emulators(store), runtime.host)
    await assert.rejects(games.prepare({ ...script, emulatorId: 'vm', gameId: 'app', address: 'emulator-5556' }, {
      signal: new AbortController().signal, log() {}, report: (stage, state) => stages.push(`${stage}:${state}`),
    }), /不在线/)
    assert.deepEqual(stages, ['emulator:started', 'emulator:failed', 'game:skipped'])
    assert(!runtime.calls.some(call => call.startsWith('start ')))
  } finally { await cleanup() }
})

const mumuManager = join(tmpdir(), 'MuMuManager.exe')
const mumuAddress = '127.0.0.1:16384'

function mumuTransport(initialPid?: number, onLaunch?: () => void) {
  let pid = initialPid
  const calls: string[] = []
  const host: TargetHost = {
    platform: 'win32',
    pause: async () => {},
    desktop: async () => [],
    start: async () => assert.fail('MuMuManager is a command, not the emulator process'),
    async command(executable, args, signal) {
      signal.throwIfAborted()
      calls.push(args.join(' '))
      if (executable === mumuManager) {
        assert.equal(args[1], '-v')
        assert.equal(args[2], '0')
        if (args[0] === 'info') return { code: 0, stdout: JSON.stringify({
          index: '0', is_process_started: !!pid, is_android_started: !!pid,
          ...(pid ? { headless_pid: pid, adb_host_ip: '127.0.0.1', adb_port: 16384 } : {}),
        }) }
        if (args[3] === 'launch') { pid = 42; onLaunch?.() }
        else if (args[3] === 'shutdown') pid = undefined
        else assert.fail('Unexpected manager command')
        return { code: 0, stdout: '' }
      }
      assert.equal(executable, 'test-adb')
      if (args[2] === 'get-state') return pid ? { code: 0, stdout: 'device' } : { code: 1, stdout: '' }
      if (args[2] === 'shell') return { code: 0, stdout: '1' }
      return { code: 0, stdout: '' }
    },
  }
  return { host, calls, replace() { pid = 77 } }
}

test('MuMu is started using instance zero and shut down only while the owned process remains', async () => {
  const { store, cleanup } = await fixtures()
  try {
    store.put('emulators', { ...emulator, kind: 'mumu', command: mumuManager, instanceIndex: 0, address: mumuAddress })
    const runtime = mumuTransport()
    const games = new Games(store, new Emulators(store), runtime.host)
    const input = { ...script, emulatorId: 'vm' }
    assert(games.resourceKeys(input).some(key => key.startsWith('target:mumu:') && key.endsWith(':0')))
    const prepared = await games.prepare(input, { signal: new AbortController().signal, log() {} })
    assert.equal(prepared.script.address, mumuAddress)
    assert(runtime.calls.includes('control -v 0 launch'))
    await Promise.all([prepared.close(), prepared.close()])
    assert.equal(runtime.calls.filter(call => call === 'control -v 0 shutdown').length, 1)

    const replacement = await games.prepare(input, { signal: new AbortController().signal, log() {} })
    runtime.replace()
    await replacement.close()
    assert.equal(runtime.calls.filter(call => call === 'control -v 0 shutdown').length, 1)
  } finally { await cleanup() }
})

test('MuMu refuses an ADB port reported for a different instance', async () => {
  const { store, cleanup } = await fixtures()
  try {
    store.put('emulators', { ...emulator, kind: 'mumu', command: mumuManager, instanceIndex: 0, address: '127.0.0.1:16416' })
    const runtime = mumuTransport()
    const games = new Games(store, new Emulators(store), runtime.host)
    await assert.rejects(
      games.prepare({ ...script, emulatorId: 'vm' }, { signal: new AbortController().signal, log() {} }),
      /报告的 ADB 地址与配置不一致/,
    )
    assert(runtime.calls.includes('control -v 0 shutdown'))
    assert(!runtime.calls.some(call => call.includes('sys.boot_completed')))
  } finally { await cleanup() }
})

test('MuMu borrows a running instance and compensates a launch acknowledged during cancellation', async () => {
  const { store, cleanup } = await fixtures()
  const input = { ...script, emulatorId: 'vm' }
  try {
    store.put('emulators', { ...emulator, kind: 'mumu', command: mumuManager, instanceIndex: 0, address: mumuAddress })
    const borrowed = mumuTransport(31)
    const games = new Games(store, new Emulators(store), borrowed.host)
    const prepared = await games.prepare(input, { signal: new AbortController().signal, log() {} })
    await prepared.close()
    assert(!borrowed.calls.some(call => call.startsWith('control')))

    const abort = new AbortController()
    const launched = mumuTransport(undefined, () => abort.abort(new Error('用户停止任务')))
    const interrupted = new Games(store, new Emulators(store), launched.host)
    await assert.rejects(interrupted.prepare(input, { signal: abort.signal, log() {} }), /用户停止任务/)
    assert(launched.calls.includes('control -v 0 shutdown'))
  } finally { await cleanup() }
})

test('MuMu waits through startup PID changes and closes only the confirmed VM process', async () => {
  const { store, cleanup } = await fixtures()
  try {
    store.put('emulators', { ...emulator, kind: 'mumu', command: mumuManager, instanceIndex: 1, address: '127.0.0.1:16416' })
    const offline = { is_process_started: false, is_android_started: false }
    const starting = { is_process_started: true, is_android_started: false }
    const ready = { is_process_started: true, is_android_started: true, pid: 32, headless_pid: 84, adb_host_ip: '127.0.0.1', adb_port: 16416 }
    const states = [offline, { ...starting, pid: 31, headless_pid: 0 }, starting,
      { ...starting, pid: 32, headless_pid: 84 }, { ...starting, pid: 32 }, ready, ready]
    const calls: string[] = []
    let stopped = false
    const runtime: TargetHost = {
      ...mumuTransport().host,
      async command(executable, args, signal) {
        signal.throwIfAborted()
        calls.push(args.join(' '))
        if (executable === mumuManager) {
          if (args[0] === 'info') return { code: 0, stdout: JSON.stringify({ index: 1, ...(stopped ? offline : states.shift() ?? ready) }) }
          if (args[3] === 'shutdown') stopped = true
          return { code: 0, stdout: '' }
        }
        if (args[2] === 'get-state') return states.length > 1 ? { code: 1, stdout: '' } : { code: 0, stdout: 'device' }
        return { code: 0, stdout: args[2] === 'shell' ? '1' : '' }
      },
    }
    const games = new Games(store, new Emulators(store), runtime)
    const prepared = await games.prepare({ ...script, emulatorId: 'vm' }, { signal: AbortSignal.timeout(1000), log() {} })
    assert.equal(prepared.script.address, '127.0.0.1:16416')
    await prepared.close()
    assert.equal(calls.filter(call => call === 'control -v 1 launch').length, 1)
    assert.equal(calls.filter(call => call === 'control -v 1 shutdown').length, 1)
  } finally { await cleanup() }
})

test('MuMu can confirm its VM from the local ADB listener when Manager omits the VM PID', async () => {
  const { store, cleanup } = await fixtures()
  try {
    store.put('emulators', { ...emulator, kind: 'mumu', command: mumuManager, instanceIndex: 0, address: mumuAddress })
    const runtime = mumuTransport()
    let listenerPid = 42
    const host: TargetHost = {
      ...runtime.host,
      async command(executable, args, signal) {
        const result = await runtime.host.command(executable, args, signal)
        if (executable !== mumuManager || args[0] !== 'info') return result
        const state = JSON.parse(result.stdout)
        return { ...result, stdout: JSON.stringify({ ...state, headless_pid: null, pid: 17 }) }
      },
      async mumuAdbOwner(address) {
        assert.equal(address, mumuAddress)
        return listenerPid
      },
    }
    const games = new Games(store, new Emulators(store), host)
    const input = { ...script, emulatorId: 'vm' }
    const first = await games.prepare(input, { signal: new AbortController().signal, log() {} })
    await first.close()
    assert.equal(runtime.calls.filter(call => call === 'control -v 0 shutdown').length, 1)
    const next = await games.prepare(input, { signal: new AbortController().signal, log() {} })
    listenerPid = 84
    await next.close()
    assert.equal(runtime.calls.filter(call => call === 'control -v 0 shutdown').length, 1)
  } finally { await cleanup() }
})
