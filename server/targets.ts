import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { readdir, readlink } from 'node:fs/promises'
import { basename, isAbsolute, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from 'cordis'
import { optionalText, textList } from './adapters.ts'
import { stopProcess, type Script } from './execution.ts'
import type { Feature } from './features.ts'
import type { Row, Store } from './storage.ts'
import type { Component, Field, Input, UiRegistry } from './ui.ts'

type Program = { command?: string; args?: string[]; cwd?: string }
type Profile = Row & Program & { name: string; enabled: boolean; timeoutSeconds: number; address?: string; adbPath?: string }
export type EmulatorProfile = Profile & { address: string; kind?: 'adb' | 'mumu'; instanceIndex?: number }
export type GameProfile = Profile & { kind: 'adb' | 'desktop'; packageName?: string; activity?: string; waitForWindow?: boolean }
type Stage = 'emulator' | 'game'
type State = 'started' | 'completed' | 'failed' | 'skipped' | 'delegated' | 'cancelled'
type Cleanup = () => Promise<void>
type RunOptions = { signal: AbortSignal; log: (line: string) => void; report?: (stage: Stage, state: State, message?: string) => void }
type Process = { pid: number; exited(): boolean; close: Cleanup }
type DesktopProcess = { pid: number; windowHandle?: number }
type CommandResult = { code: number; stdout: string; stderr?: string }
type Connection = { address?: string; adbPath: string }

const launcherIntent = ['-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER']

export type TargetHost = {
  platform: NodeJS.Platform
  command(executable: string, args: string[], signal: AbortSignal): Promise<CommandResult>
  start(executable: string, args: string[], cwd: string | undefined, signal: AbortSignal): Promise<Process>
  desktop(executable: string, signal: AbortSignal): Promise<DesktopProcess[]>
  mumuAdbOwner?(address: string, signal: AbortSignal): Promise<number | undefined>
  pause(ms: number, signal: AbortSignal): Promise<void>
}

function record(value: unknown): Input {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Input : {}
}

function executablePath(path: string) {
  let canonical: string
  try { canonical = realpathSync.native(path) } catch { canonical = resolve(path) }
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
}

function exec(executable: string, args: string[], signal: AbortSignal, env = process.env): Promise<CommandResult> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    execFile(executable, args, { signal, windowsHide: true, shell: false, timeout: 8000, maxBuffer: 512 * 1024, env }, (error, stdout, stderr) => {
      if (signal.aborted) return reject(signal.reason)
      if (error && typeof error.code !== 'number') return reject(new Error('无法运行目标探测程序，或程序未在限定时间内退出'))
      resolve({ code: Number(error?.code ?? 0), stdout, stderr })
    })
  })
}

const host: TargetHost = {
  platform: process.platform,
  command: exec,
  pause: (ms, signal) => sleep(ms, undefined, { signal }),
  async mumuAdbOwner(address, signal) {
    const endpoint = /^(127\.0\.0\.1|\[::1\]):(\d{1,5})$/u.exec(address)
    if (process.platform !== 'win32' || !endpoint) return undefined
    const result = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
      '$owners = @(Get-NetTCPConnection -State Listen -LocalAddress $env:MAS_TARGET_VM_HOST -LocalPort ([int]$env:MAS_TARGET_VM_PORT) -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)',
      'if ($owners.Count -eq 1) {',
      '  $vm = Get-Process -Id $owners[0] -ErrorAction SilentlyContinue',
      '  if ($vm.ProcessName -ieq "MuMuVMMHeadless") { $vm.Id }',
      '}',
    ].join('\n')], signal, { ...process.env, MAS_TARGET_VM_HOST: endpoint[1].replace(/^\[|\]$/gu, ''), MAS_TARGET_VM_PORT: endpoint[2] }).catch(() => {
      signal.throwIfAborted()
      return undefined
    })
    const pid = Number(result?.stdout.trim())
    if (result?.code === 0 && Number.isSafeInteger(pid) && pid > 0) return pid
  },
  async start(executable, args, cwd, signal) {
    signal.throwIfAborted()
    const child = spawn(executable, args, { cwd, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: 'ignore' })
    const finished = new Promise<void>(resolve => child.once('close', () => resolve()))
    const acquired = await new Promise<boolean>(resolve => {
      child.once('spawn', () => resolve(true))
      child.once('error', () => resolve(false))
    })
    if (!acquired || !child.pid) throw new Error('无法启动目标进程，请检查前台可执行文件和工作目录')
    const close = async () => {
      stopProcess(child)
      const deadline = new AbortController()
      try {
        await Promise.race([finished, sleep(6500, undefined, { signal: deadline.signal }).then(() => { throw new Error('已请求停止目标进程，但未确认退出') })])
      } finally { deadline.abort() }
    }
    if (signal.aborted) {
      try { await close() } finally { signal.throwIfAborted() }
    }
    return { pid: child.pid, exited: () => child.exitCode !== null || child.signalCode !== null, close }
  },
  async desktop(executable, signal) {
    if (process.platform === 'win32') {
      const expected = executablePath(executable)
      const result = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
        '$ErrorActionPreference = "Stop"',
        '$wanted = $env:MAS_TARGET_IMAGE_NAME',
        '$rows = @(Get-Process | ForEach-Object { try { $image = $_.Path; if ($image) { $leaf = [IO.Path]::GetFileName($image); if ($leaf -ieq $wanted -or $leaf -match "~[0-9]+") { [pscustomobject]@{ pid = $_.Id; image = $image; windowHandle = [int64]$_.MainWindowHandle } } } } catch {} })',
        'ConvertTo-Json -InputObject $rows -Compress',
      ].join('\n')], signal, { ...process.env, MAS_TARGET_IMAGE_NAME: basename(expected) })
      if (result.code !== 0) throw new Error('无法检查 Windows 游戏进程')
      const rows = JSON.parse(result.stdout.replace(/^\uFEFF/, '')) as (DesktopProcess & { image: string })[]
      return rows.filter(item => Number.isSafeInteger(item.pid) && typeof item.image === 'string' && executablePath(item.image) === expected)
        .map(({ pid, windowHandle }) => ({ pid, windowHandle }))
    }
    if (process.platform !== 'linux') throw new Error('当前主机不支持桌面进程探测')
    const matches: DesktopProcess[] = []
    const expected = executablePath(executable)
    for (const pid of await readdir('/proc')) {
      signal.throwIfAborted()
      if (!/^\d+$/.test(pid)) continue
      const path = await readlink(`/proc/${pid}/exe`).catch(() => undefined)
      if (path === expected) matches.push({ pid: Number(pid) })
    }
    return matches
  },
}

function checkedAdb(address: string) {
  if (!/^[\w.:\[\]-]{1,256}$/.test(address) || address.startsWith('-')) throw new Error('请输入有效的 ADB 设备序列号或地址')
  return address
}

function isTcp(address: string) {
  return /^(?:[\w.-]+|\[[\dA-Fa-f:]+\]):\d{1,5}$/.test(address)
}

function timed(signal: AbortSignal, seconds: number) {
  return AbortSignal.any([signal, AbortSignal.timeout((Number.isInteger(seconds) && seconds > 0 ? Math.min(seconds, 300) : 90) * 1000)])
}

function explicit(script: Script, key: 'address' | 'adbPath' | 'windowHandle') {
  return record(script.adapterConfig)[key] || script[key]
}

function connection(script: Script, emulator?: EmulatorProfile, game?: GameProfile): Connection {
  const android = game?.kind === 'adb' ? game : undefined
  return { address: optionalText(explicit(script, 'address')) || emulator?.address || android?.address,
    adbPath: optionalText(explicit(script, 'adbPath')) || emulator?.adbPath || android?.adbPath || 'adb' }
}

function selectedScript(script: Script, connection: Connection, useAdb: boolean, windowHandle?: number): Script {
  const properties: Input = {}
  if (useAdb) {
    const top = optionalText(script.address)
    const nested = optionalText(record(script.adapterConfig).address)
    const topAdb = optionalText(script.adbPath)
    const nestedAdb = optionalText(record(script.adapterConfig).adbPath)
    if (top && nested && top !== nested || topAdb && nestedAdb && topAdb !== nestedAdb) throw new Error('托管与专项配置中的 ADB 设置冲突，请保留同一目标')
    Object.assign(properties, connection)
  }
  if (windowHandle && !explicit(script, 'windowHandle')) properties.windowHandle = windowHandle
  if (!Object.keys(properties).length) return script
  return { ...script, ...properties, ...(script.adapterConfig ? { adapterConfig: { ...record(script.adapterConfig), ...properties } } : {}) }
}

class Android {
  readonly address: string
  private readonly adbPath: string
  private readonly runtime: TargetHost

  constructor(target: Connection, runtime: TargetHost) {
    if (!target.address) throw new Error('请选择模拟器或为安卓游戏配置唯一 ADB 地址')
    this.address = checkedAdb(target.address)
    this.adbPath = target.adbPath
    this.runtime = runtime
  }

  run(args: string[], signal: AbortSignal) { return this.runtime.command(this.adbPath, ['-s', this.address, ...args], signal) }

  async status(signal: AbortSignal) {
    const result = await this.run(['get-state'], signal)
    const state = `${result.stdout}\n${result.stderr ?? ''}`
    if (result.code || result.stdout.trim() !== 'device') return /offline|unauthorized/i.test(state) ? 'present' : 'absent'
    const boot = await this.run(['shell', 'getprop', 'sys.boot_completed'], signal)
    return boot.code === 0 && boot.stdout.trim() === '1' ? 'ready' : 'present'
  }

  async connect(signal: AbortSignal) {
    if (isTcp(this.address)) await this.runtime.command(this.adbPath, ['connect', this.address], signal)
  }

  async pids(pkg: string, signal: AbortSignal) {
    const result = await this.run(['shell', 'pidof', pkg], signal)
    const values = result.stdout.trim().split(/\s+/).filter(pid => /^[1-9]\d{0,9}$/.test(pid))
    return result.code === 0 ? [...new Set(values)].sort() : []
  }

  async currentUser(signal: AbortSignal) {
    const result = await this.run(['shell', 'am', 'get-current-user'], signal)
    const user = result.stdout.trim()
    return result.code === 0 && /^\d{1,6}$/.test(user) ? user : undefined
  }

  async launcherActivity(pkg: string, user: string, signal: AbortSignal) {
    // Launcher activities can omit CATEGORY_DEFAULT, so Activity Manager needs an explicit component.
    const result = await this.run(['shell', 'cmd', 'package', 'resolve-activity', '--brief', '--user', user, ...launcherIntent, '-p', pkg], signal)
    const activity = result.stdout.split(/\r?\n/).map(line => line.trim()).find(line => line.startsWith(`${pkg}/`))?.slice(pkg.length + 1)
    if (result.code || !activity) throw new Error(`无法找到 ${pkg} 的启动入口，请确认当前安卓用户已安装游戏或填写启动活动`)
    return androidActivity(activity)
  }

  async identity(pids: string[], signal: AbortSignal) {
    const ids: string[] = []
    for (const pid of pids) {
      const result = await this.run(['shell', 'cat', `/proc/${pid}/stat`], signal)
      const at = result.stdout.lastIndexOf(')')
      const started = result.stdout.slice(at + 1).trim().split(/\s+/)[19]
      if (result.code || at < 0 || !/^\d+$/.test(started ?? '')) return ''
      ids.push(`${pid}:${started}`)
    }
    return ids.join(',')
  }
}

async function waitReady<T>(read: () => Promise<T | undefined>, signal: AbortSignal, runtime: TargetHost, owned?: Process): Promise<T> {
  for (;;) {
    signal.throwIfAborted()
    if (owned?.exited()) throw new Error('启动程序提前退出，请直接配置可跟踪的前台可执行文件')
    const result = await read()
    signal.throwIfAborted()
    if (result !== undefined) return result
    await runtime.pause(500, signal)
  }
}

function mumuIndex(value: unknown) {
  const index = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 2147483647) throw new Error('请输入有效的 MuMu 实例编号（从 0 开始）')
  return String(index)
}

function mumuCommand(command: string | undefined) {
  if (!command || !isAbsolute(command) || basename(command).toLowerCase() !== 'mumumanager.exe') throw new Error('请选择 MuMuManager.exe 的绝对路径')
  return command
}

function mumuVmPid(info: Input): number | undefined {
  // `pid` is the player window, which can appear before the VM or change independently.
  const pid = Number(info.headless_pid)
  if (Number.isSafeInteger(pid) && pid > 0) return pid
}

function mumuAdbAddress(info: Input): string | undefined {
  const host = optionalText(info.adb_host_ip) || optionalText(info.adb_host)
  const port = Number(info.adb_port)
  if (host && Number.isInteger(port) && port > 0 && port <= 65535) {
    return `${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`
  }
}

function mumuRunning(info: Input) {
  return info.is_process_started === true || info.is_android_started === true
}

async function prepareMumu(
  emulator: EmulatorProfile, android: Android, runtime: TargetHost, signal: AbortSignal, undo: Cleanup[], log: RunOptions['log'],
) {
  if (runtime.platform !== 'win32') throw new Error('MuMu 模拟器管理仅适用于 Windows')
  if (!isTcp(emulator.address) || android.address !== emulator.address) throw new Error('MuMu 实例与托管的 ADB 地址必须一致')
  const command = mumuCommand(emulator.command)
  const index = mumuIndex(emulator.instanceIndex)
  async function inspect(request: AbortSignal) {
    const response = await runtime.command(command, ['info', '-v', index], request)
    if (response.code) throw new Error('无法查询 MuMu 实例，请核对实例编号和管理程序')
    let info: Input
    try { info = record(JSON.parse(response.stdout.replace(/^\uFEFF/, ''))) }
    catch { throw new Error('MuMu 管理程序未返回有效的实例状态') }
    if (String(info.index) !== index || typeof info.is_process_started !== 'boolean' || typeof info.is_android_started !== 'boolean') {
      throw new Error('MuMu 管理程序未返回所选实例的状态')
    }
    return info
  }

  async function vmPid(info: Input, request: AbortSignal) {
    const managerPid = mumuVmPid(info)
    if (managerPid !== undefined) return managerPid
    if (info.is_android_started === true && mumuAdbAddress(info)?.toLowerCase() === android.address.toLowerCase()) {
      return runtime.mumuAdbOwner?.(android.address, request)
    }
  }

  const initial = await inspect(signal)
  const borrowed = mumuRunning(initial)
  let ownedPid: number | undefined
  if (borrowed) {
    log(`正在使用现有 MuMu 实例 ${index} · ${emulator.name}`)
  } else {
    await android.connect(signal)
    if (await android.status(signal) === 'ready') throw new Error('MuMu 尚未启动，但配置的 ADB 地址已被其他设备使用')
    signal.throwIfAborted()
    // Launch is acknowledged by the manager, which exits separately from the VM.
    const launched = await runtime.command(command, ['control', '-v', index, 'launch'], AbortSignal.timeout(8000))
    if (launched.code) throw new Error(`MuMu 实例 ${index} 启动命令失败`)
    undo.push(async () => {
      const cleanup = AbortSignal.timeout(15000)
      const current = await inspect(cleanup)
      if (!mumuRunning(current)) return
      if (!ownedPid || await vmPid(current, cleanup) !== ownedPid) {
        log(`未确认 MuMu 实例 ${index} 属于本轮运行，已保留现有实例`)
        return
      }
      const stopped = await runtime.command(command, ['control', '-v', index, 'shutdown'], cleanup)
      if (stopped.code) throw new Error(`无法关闭本轮启动的 MuMu 实例 ${index}`)
      await waitReady(async () => {
        const state = await inspect(cleanup)
        const pid = await vmPid(state, cleanup)
        return !mumuRunning(state) || pid !== undefined && pid !== ownedPid ? true : undefined
      }, cleanup, runtime)
      log(`已关闭本轮启动的 MuMu 实例 ${index} · ${emulator.name}`)
    })
    const acknowledged = await inspect(AbortSignal.timeout(4500))
    if (mumuRunning(acknowledged)) ownedPid = mumuVmPid(acknowledged)
    log(`已请求启动 MuMu 实例 ${index} · ${emulator.name}`)
  }

  await waitReady(async () => {
    const current = await inspect(signal)
    if (!mumuRunning(current)) return undefined
    const pid = borrowed ? undefined : await vmPid(current, signal)
    if (!borrowed && ownedPid !== undefined && pid !== undefined && pid !== ownedPid) {
      throw new Error(`本轮启动的 MuMu 实例 ${index} 已退出或被替换`)
    }
    if (!borrowed) ownedPid ??= pid
    if (Number(current.launch_err_code)) throw new Error(`MuMu 实例 ${index} 启动失败`)
    if (current.is_android_started !== true || (!borrowed && ownedPid !== undefined && pid === undefined)) return undefined
    const reported = mumuAdbAddress(current)
    if (reported && reported.toLowerCase() !== android.address.toLowerCase()) throw new Error('MuMu 实例报告的 ADB 地址与配置不一致，请核对实例编号和端口')
    await android.connect(signal)
    return await android.status(signal) === 'ready' ? true : undefined
  }, signal, runtime)
}

function androidPackage(value: unknown) {
  const name = optionalText(value)
  if (!/^[A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+$/.test(name)) throw new Error('请输入有效的安卓应用包名')
  return name
}

function androidActivity(value: unknown) {
  const name = optionalText(value)
  if (name && !/^\.?[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*$/.test(name)) throw new Error('请输入有效的安卓启动活动名称')
  return name
}

export class Emulators {
  private readonly store: Store
  constructor(store: Store) { this.store = store }
  get(id: string) { return this.store.get<EmulatorProfile>('emulators', id) }
  list() { return this.store.list<EmulatorProfile>('emulators') }
}

export class Games {
  private readonly store: Store
  private readonly emulators: Emulators
  private readonly runtime: TargetHost

  constructor(store: Store, emulators = new Emulators(store), runtime = host) {
    this.store = store
    this.emulators = emulators
    this.runtime = runtime
  }

  get(id: string) { return this.store.get<GameProfile>('games', id) }
  list() { return this.store.list<GameProfile>('games') }

  private selection(script: Script) {
    const emulatorId = optionalText(script.emulatorId)
    const gameId = optionalText(script.gameId)
    const emulatorSnapshot = record(script.emulator)
    const gameSnapshot = record(script.game)
    const emulator = !emulatorId ? undefined : emulatorSnapshot.id === emulatorId ? emulatorSnapshot as EmulatorProfile : this.emulators.get(emulatorId)
    const game = !gameId ? undefined : gameSnapshot.id === gameId ? gameSnapshot as GameProfile : this.get(gameId)
    return { emulatorId, gameId, emulator, game }
  }

  resourceKeys(script: Script): string[] {
    const { emulatorId, gameId, emulator, game } = this.selection(script)
    if (!emulatorId && !gameId) return []
    const address = connection(script, emulator, game).address
    return [emulatorId && `target:emulator:${emulatorId}`, gameId && `target:game:${gameId}`,
      emulator?.kind === 'mumu' && emulator.command && `target:mumu:${executablePath(emulator.command)}:${emulator.instanceIndex}`,
      address && `adb:${address.toLowerCase()}`, game?.kind === 'desktop' && game.command && `target:desktop:${executablePath(game.command)}`]
      .filter((key): key is string => Boolean(key))
  }

  async prepare(script: Script, options: RunOptions): Promise<{ script: Script; close: Cleanup }> {
    const { emulatorId, gameId, emulator, game } = this.selection(script)
    const target = connection(script, emulator, game)
    const runtime = this.runtime
    const undo: Cleanup[] = []
    let reachedGame = false
    let release: Promise<void> | undefined
    const close = () => release ??= (async () => {
      const errors: unknown[] = []
      for (const cleanup of undo.reverse()) {
        try { await cleanup() } catch (error) { errors.push(error) }
      }
      if (errors.length) throw new Error(errors.map(error => error instanceof Error ? error.message : String(error)).join('；'))
    })()
    async function stage<T>(name: Stage, id: string, seconds: number, operation: (signal: AbortSignal) => Promise<T>) {
      if (!id) {
        const skipped = ['general', 'node-module', 'workflow', 'flow', 'flow-step'].includes(script.adapter)
        options.report?.(name, skipped ? 'skipped' : 'delegated', skipped ? '未选择托管目标' : '沿用执行器原有的设备或游戏管理方式')
        return undefined
      }
      options.report?.(name, 'started')
      const label = name === 'emulator' ? '模拟器' : '游戏'
      const targetName = (name === 'emulator' ? emulator?.name : game?.name) ?? id
      const signal = timed(options.signal, seconds)
      try {
        signal.throwIfAborted()
        const result = await operation(signal)
        signal.throwIfAborted()
        options.log(`${label}已就绪 · ${targetName}`)
        options.report?.(name, 'completed')
        return result
      } catch (error) {
        const cause = options.signal.aborted ? options.signal.reason : signal.aborted ? new Error(`${label}就绪超时`) : error
        const message = cause instanceof Error ? cause.message : String(cause)
        options.log(`${label}${options.signal.aborted ? '已取消' : '准备失败'} · ${targetName}：${message}`)
        options.report?.(name, options.signal.aborted ? 'cancelled' : 'failed', message)
        throw cause
      }
    }
    try {
      const useAdb = Boolean(emulatorId || game?.kind === 'adb')
      await stage('emulator', emulatorId, emulator?.timeoutSeconds ?? 90, async signal => {
        if (!emulator || emulator.enabled === false) throw new Error('所选模拟器不存在或已停用')
        selectedScript(script, target, true)
        const android = new Android(target, runtime)
        if (emulator.kind === 'mumu') {
          await prepareMumu(emulator, android, runtime, signal, undo, options.log)
          return
        }
        await android.connect(signal)
        const initial = await android.status(signal)
        let process: Process | undefined
        if (initial === 'absent' && android.address === emulator.address && emulator.command) {
          process = await runtime.start(emulator.command, emulator.args ?? [], emulator.cwd, signal)
          undo.push(process.close)
          options.log(`已启动模拟器 ${emulator.name}`)
        } else if (initial !== 'absent') options.log(`正在使用现有模拟器 ${emulator.name}`)
        else throw new Error('ADB 目标当前不在线，请启动设备或为此地址配置模拟器前台程序')
        if (initial !== 'ready') await waitReady(async () => {
          await android.connect(signal)
          return await android.status(signal) === 'ready' ? true : undefined
        }, signal, runtime, process)
      })
      reachedGame = true
      const window = await stage('game', gameId, game?.timeoutSeconds ?? 90, async signal => {
        if (!game || game.enabled === false) throw new Error('所选游戏不存在或已停用')
        if (game.kind === 'adb') {
          selectedScript(script, target, true)
          const android = new Android(target, runtime)
          const pkg = androidPackage(game.packageName)
          const activity = androidActivity(game.activity)
          if (!emulatorId) {
            await android.connect(signal)
            if (await android.status(signal) !== 'ready') throw new Error('游戏的 ADB 设备尚未就绪')
          }
          if ((await android.pids(pkg, signal)).length) {
            options.log(`正在使用现有游戏 ${game.name}`)
            return undefined
          }
          const user = await android.currentUser(signal)
          const launchUser = user ?? 'current'
          const component = `${pkg}/${activity || await android.launcherActivity(pkg, launchUser, signal)}`
          signal.throwIfAborted()
          // Acknowledge the launch separately from process readiness, which can take longer on a cold boot.
          const launch = await android.run(['shell', 'am', 'start', '--user', launchUser,
            ...(activity ? [] : launcherIntent), '-n', component], AbortSignal.timeout(8000))
          const output = `${launch.stdout}\n${launch.stderr ?? ''}`
          const diagnostic = /^[ \t]*(?:error\b|exception\b|security exception\b|adb:)[^\r\n]*/im.exec(output)?.[0]
          if (launch.code || diagnostic || !/^Starting: Intent\b/im.test(output)) {
            throw new Error(diagnostic ? `安卓游戏启动失败：${diagnostic.trim().slice(0, 240)}` : `安卓游戏启动失败，请核对启动活动 ${component}`)
          }
          const borrowed = /Activity not started/i.test(output)
          options.log(`${borrowed ? '正在使用现有游戏' : '已请求启动游戏'} ${game.name}`)
          let ownedIdentity = ''
          if (!borrowed) undo.push(async () => {
            if (!user || !ownedIdentity) return
            const cleanup = AbortSignal.timeout(8000)
            const pids = await android.pids(pkg, cleanup)
            if (await android.identity(pids, cleanup) !== ownedIdentity) return
            const result = await android.run(['shell', 'am', 'force-stop', '--user', user, pkg], cleanup)
            if (result.code) throw new Error('无法停止本轮启动的安卓游戏')
          })
          const immediate = borrowed ? [] : await android.pids(pkg, AbortSignal.timeout(4500))
          if (immediate.length) ownedIdentity = await android.identity(immediate, AbortSignal.timeout(4500))
          const pids = immediate.length ? immediate : await waitReady(async () => {
            const values = await android.pids(pkg, signal)
            return values.length ? values : undefined
          }, signal, runtime)
          if (!borrowed && !immediate.length) {
            ownedIdentity = await android.identity(pids, AbortSignal.timeout(5000))
          }
          if (!borrowed && (!user || !ownedIdentity)) options.log('设备未提供可核验的游戏进程或用户标识，收尾时将保留该进程')
          return undefined
        }
        if (!game.command || !isAbsolute(game.command)) throw new Error('请为桌面游戏选择绝对可执行文件路径')
        if (!['win32', 'linux'].includes(runtime.platform)) throw new Error('当前主机不支持受管桌面游戏')
        if (game.waitForWindow && runtime.platform !== 'win32') throw new Error('窗口就绪检查仅适用于 Windows')
        const available = await runtime.desktop(game.command, signal)
        const visible = available.filter(item => item.windowHandle)
        if (visible.length > 1 || visible.length === 0 && available.length > 1) throw new Error('找到多个同路径的游戏进程，无法确定要借用的实例')
        const existing = visible[0] ?? available[0]
        if (existing) {
          options.log(`正在使用现有游戏 ${game.name}`)
          if (!game.waitForWindow || existing.windowHandle) return existing.windowHandle
          return waitReady(async () => (await runtime.desktop(game.command!, signal)).find(item => item.pid === existing.pid)?.windowHandle || undefined, signal, runtime)
        }
        const process = await runtime.start(game.command, game.args ?? [], game.cwd, signal)
        undo.push(process.close)
        options.log(`已启动桌面游戏 ${game.name}`)
        if (game.waitForWindow) return waitReady(async () => (await runtime.desktop(game.command!, signal)).find(item => item.pid === process.pid)?.windowHandle || undefined, signal, runtime, process)
        await runtime.pause(300, signal)
        if (process.exited()) throw new Error('桌面游戏启动程序提前退出，请配置可跟踪的前台程序')
        return undefined
      })
      return { script: selectedScript(script, target, useAdb, window), close }
    } catch (error) {
      try { await close() } catch (cleanup) { options.log(`目标清理失败：${cleanup instanceof Error ? cleanup.message : String(cleanup)}`) }
      if (!reachedGame) options.report?.('game', 'skipped', '模拟器准备未完成')
      throw error
    }
  }
}

const makeField = (key: string, label: string, extra: Partial<Field> = {}): Field => ({ key, label, ...extra })
const adbOnly = { visibleWhen: { key: 'kind', equals: 'adb' } } as const
const desktopOnly = { visibleWhen: { key: 'kind', equals: 'desktop' } } as const
const mumuOnly = { visibleWhen: { key: 'kind', equals: 'mumu' } } as const
const genericEmulatorOnly = { visibleWhen: { key: 'kind', equals: 'adb' } } as const
const basics = [makeField('name', '配置名称', { required: true })]
const connectionFields = [makeField('address', 'ADB 设备地址', {
  hint: '支持 ADB 参数的专项会继承此地址。使用上游设备配置的启动器需要选择同一设备。',
}), makeField('adbPath', 'ADB 可执行文件（可使用 PATH）', { kind: 'hostpath' })]
const programFields = [
  makeField('command', '前台可执行文件', { kind: 'hostpath', hint: '进程需要保持运行，供本轮确认和收尾。' }),
  makeField('args', '启动参数（JSON 数组）', { kind: 'textarea' }), makeField('cwd', '工作目录', { kind: 'hostpath', directory: true }),
]
const timeout = makeField('timeoutSeconds', '就绪超时（秒）', { kind: 'number', default: 90 })

function profile(input: Input, existing?: Profile): Profile {
  const name = optionalText(input.name)
  if (!name || name.length > 100) throw new Error('请输入 1 至 100 字符的配置名称')
  const seconds = Number(input.timeoutSeconds ?? 90)
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 300) throw new Error('就绪超时必须介于 1 至 300 秒')
  const address = optionalText(input.address)
  const command = optionalText(input.command)
  const cwd = optionalText(input.cwd)
  if (command && !isAbsolute(command) || cwd && !isAbsolute(cwd)) throw new Error('请选择主机上的绝对可执行文件和工作目录')
  return { id: existing?.id ?? randomUUID(), name, enabled: existing?.enabled !== false, timeoutSeconds: seconds,
    address: address ? checkedAdb(address) : undefined, adbPath: optionalText(input.adbPath) || undefined,
    command: command || undefined, args: textList(input.args), cwd: cwd || undefined }
}

function profilePanel(ctx: Context, id: 'emulators' | 'games', fields: Field[], store: Store, save: (input: Input, current?: Profile) => Profile) {
  const ui = ctx.get('mas.ui') as UiRegistry
  const name = id === 'emulators' ? '模拟器' : '游戏'
  const defaultName = `新${name}配置`
  const chosen = (input: Input) => {
    const idValue = optionalText(input.id)
    const current = store.get<Profile>(id, idValue)
    if (!current) throw new Error(`${name}配置不存在`)
    return current
  }
  const rows = () => store.list<Profile>(id)
  const components: Component[] = [
    { type: 'table', title: `${name}配置列表`, query: `${id}.list`, columns: [
      { key: 'name', label: '配置' }, { key: 'target', label: '目标' }, { key: 'enabled', label: '启用', toggle: `${id}.toggle` }, { key: 'id', label: '配置 ID' },
    ], rowActions: [{ href: `/${id}/{id}/edit`, label: '编辑' }, { id: `${id}.toggle`, label: '切换启用' }] },
    { type: 'form', title: `保存${name}配置`, action: `${id}.save`, fields, initial: { name: defaultName } },
    { type: 'form', title: `删除${name}配置`, action: `${id}.remove`, fields: [
      makeField('id', '配置 ID', { required: true }), makeField('confirmed', '确认删除', { kind: 'boolean' }),
    ] },
  ]
  ui.scope(ctx, {
    id, path: `/${id}`, view: `builtin:${id}`, title: `${name}管理`, icon: id,
    description: id === 'emulators' ? '管理 ADB 设备和模拟器的启动配置。' : '管理安卓应用和桌面游戏的启动配置。',
    links: [{ label: `新建${name}配置`, href: `/${id}/new`, primary: true }],
    components,
  })
  const editorPath = new RegExp(`^/${id}/([^/]+)/edit$`)
  ui.pageRoutes(ctx, path => {
    if (path === `/${id}/new`) {
      const title = `新建${name}配置`
      return { id: `${id}-new`, path, parent: `/${id}`, nav: false, title, icon: id,
        components: [{ type: 'form', title, action: `${id}.save`, fields, initial: { name: defaultName }, submitLabel: '保存配置', successHref: `/${id}` }] }
    }
    const match = editorPath.exec(path)
    if (!match) return undefined
    let profileId: string
    try { profileId = decodeURIComponent(match[1]) } catch { return undefined }
    const current = store.get<Profile>(id, profileId)
    if (!current) return undefined
    const initial = Object.fromEntries(fields.map(field => [field.key, field.key === 'args' ? JSON.stringify(current.args ?? []) : current[field.key] ?? field.default]))
    const title = `编辑${name}配置`
    return {
      id: `${id}-edit`, path, parent: `/${id}`, nav: false, title, icon: id, description: current.name,
      components: [{ type: 'form', title, action: `${id}.save`, fields, initial, fixed: { id: current.id },
        submitLabel: '保存配置', successHref: `/${id}` }],
    }
  })
  ui.panel(ctx, id, components, {
    [`${id}.list`]: () => rows().map(({ id, name, enabled, kind, address, packageName, command, instanceIndex }) =>
      ({ id, name, enabled: enabled !== false, kind, address, packageName, command, instanceIndex, target: address || packageName || command })),
    [`${id}.options`]: () => rows().filter(row => row.enabled !== false).map(row => ({ label: row.name, value: row.id })),
  }, {
    [`${id}.save`]: input => {
      const current = optionalText(input.id) ? chosen(input) : undefined
      const result = store.put(id, { ...current, ...save(input, current) })
      return { id: result.id, name: result.name }
    },
    [`${id}.toggle`]: input => {
      const current = chosen(input)
      const { value } = input
      if (value !== undefined && typeof value !== 'boolean') throw new Error('启用状态必须为布尔值')
      return { enabled: store.put(id, { ...current, enabled: value ?? (current.enabled === false) }).enabled }
    },
    [`${id}.remove`]: input => {
      if (input.confirmed !== true) throw new Error(`请确认删除${name}配置`)
      const current = chosen(input)
      const key = id === 'emulators' ? 'emulatorId' : 'gameId'
      if (store.list<Script>('scripts').some(script => script[key] === current.id)) throw new Error('此配置仍关联到托管，请先解除关联')
      store.remove(id, current.id)
    },
  })
}

export function targetFeatures(): Feature[] {
  return [
    { id: 'emulators', name: '模拟器管理', description: '配置 ADB 模拟器、就绪检查和进程管理', required: true, component: {
      inject: ['mas.store', 'mas.ui'], provide: ['mas.emulators'], apply(ctx: Context) {
        const store = ctx.get('mas.store') as Store
        ctx.provide('mas.emulators', new Emulators(store))
        profilePanel(ctx, 'emulators', [...basics, makeField('kind', '管理方式', { kind: 'select', default: 'adb', options: [
          { label: 'ADB / 前台可执行程序', value: 'adb' }, { label: 'MuMuManager 实例', value: 'mumu' },
        ] }), { ...connectionFields[0], required: true }, connectionFields[1],
        makeField('command', '启动程序', { kind: 'hostpath', hint: 'MuMu 实例使用 MuMuManager.exe，普通模式可选择保持运行的前台程序。' }),
        makeField('instanceIndex', 'MuMu 实例编号', { ...mumuOnly, kind: 'number', required: true }),
        ...programFields.slice(1).map(field => ({ ...field, ...genericEmulatorOnly })), timeout], store, (input, current) => {
          const config = profile(input, current)
          if (!config.address) throw new Error('请输入模拟器的唯一 ADB 地址')
          const kind = input.kind ?? current?.kind ?? 'adb'
          if (kind === 'mumu') {
            if (process.platform !== 'win32') throw new Error('MuMu 模拟器管理仅适用于 Windows')
            if (!isTcp(config.address)) throw new Error('MuMu 需要配置实例的 ADB 主机和端口')
            return { ...config, kind, command: mumuCommand(config.command), instanceIndex: Number(mumuIndex(input.instanceIndex ?? current?.instanceIndex)), args: [], cwd: undefined }
          }
          if (kind !== 'adb') throw new Error('请选择模拟器管理方式')
          return { ...config, kind, instanceIndex: undefined }
        })
      },
    } },
    { id: 'games', name: '游戏管理', description: '配置安卓和桌面游戏及运行前后的生命周期', required: true, component: {
      inject: ['mas.store', 'mas.ui', 'mas.emulators'], provide: ['mas.games'], apply(ctx: Context) {
        const store = ctx.get('mas.store') as Store
        ctx.provide('mas.games', new Games(store, ctx.get('mas.emulators') as Emulators))
        profilePanel(ctx, 'games', [...basics, makeField('kind', '平台', { kind: 'select', default: 'adb', options: [
          { label: '安卓（ADB）', value: 'adb' }, { label: '桌面（Windows / Linux）', value: 'desktop' },
        ] }), ...connectionFields.map(field => ({ ...field, ...adbOnly })),
        makeField('packageName', '安卓应用包名', { ...adbOnly, required: true }), makeField('activity', '安卓启动活动（可选）', adbOnly),
        ...programFields.map(field => ({ ...field, ...desktopOnly, required: field.key === 'command' })),
        makeField('waitForWindow', '等待 Windows 主窗口', { ...desktopOnly, kind: 'boolean' }), timeout], store, (input, current) => {
          const config = profile(input, current)
          if (input.kind === 'desktop') {
            if (!config.command) throw new Error('请选择桌面游戏的前台可执行文件')
            return { ...config, kind: 'desktop', packageName: undefined, activity: undefined, waitForWindow: input.waitForWindow === true }
          }
          if (input.kind !== 'adb') throw new Error('请选择游戏平台')
          return { ...config, kind: 'adb', packageName: androidPackage(input.packageName), activity: androidActivity(input.activity), waitForWindow: undefined }
        })
      },
    } },
  ]
}
