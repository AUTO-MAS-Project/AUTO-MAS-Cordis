import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, win32 } from 'node:path'
import type { EmulatorProfile, TargetHost, EmulatorDiscoveryRules } from './targets.ts'

type Kind = NonNullable<EmulatorProfile['kind']>
type Installation = { path: string; source: string }
export type DiscoveredEmulator = {
  id: string
  name: string
  kind: Kind
  command?: string
  address?: string
  instanceIndex?: number
  source: string
  version?: string
  status: string
}

type Drivers = (kind: Exclude<Kind, 'adb'>, command: string, signal: AbortSignal) => Promise<Omit<DiscoveredEmulator, 'id' | 'kind' | 'command' | 'source'>[] | null>

export function emulatorIdentity(profile: Pick<EmulatorProfile, 'kind' | 'command' | 'address' | 'instanceIndex'>) {
  const kind = profile.kind ?? 'adb'
  if (kind === 'adb') return `adb:${profile.address?.toLowerCase()}`
  const command = profile.command ? win32.normalize(profile.command).toLowerCase().replace(/dnconsole\.exe$/u, 'ldconsole.exe') : ''
  return `${kind}:${command}:${profile.instanceIndex ?? '*'}`
}

function candidate(profile: Omit<DiscoveredEmulator, 'id'>): DiscoveredEmulator {
  return { id: createHash('sha256').update(emulatorIdentity(profile)).digest('hex'), ...profile }
}

const knownCommands = {
  mumu: ['MuMuManager.exe', 'nx_main/MuMuManager.exe', 'shell/MuMuManager.exe'],
  ldplayer: ['ldconsole.exe', 'dnconsole.exe', 'LDPlayer9/ldconsole.exe', 'LDPlayer64/ldconsole.exe'],
  modavd: ['tools/modavd.exe'],
} as const

const collectLocations = [
  '$ErrorActionPreference = "SilentlyContinue"',
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  '$rows = [Collections.Generic.List[object]]::new()',
  'foreach ($root in @("HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall")) {',
  '  foreach ($entry in (Get-ItemProperty "$root\\*")) {',
  '    if ($entry.DisplayName -notmatch "MuMu|LDPlayer|雷电|ModAVD") { continue }',
  '    if ($entry.InstallLocation) { $rows.Add(@{path=$entry.InstallLocation;source="Windows 安装记录"}) }',
  '    if ($entry.DisplayIcon -match "^\\x22?([^\\x22]+?\\.exe)(?:\\x22|,|$)") { $rows.Add(@{path=[IO.Path]::GetDirectoryName($Matches[1]);source="Windows 安装记录"}) }',
  '  }',
  '}',
  'foreach ($item in (Get-Process | Where-Object ProcessName -Match "MuMu|LDPlayer|dnplayer|ldconsole|ModAVD")) {',
  '  if ($item.Path) { $rows.Add(@{path=[IO.Path]::GetDirectoryName($item.Path);source="运行进程"}) }',
  '}',
  'foreach ($command in (Get-Command MuMuManager.exe,ldconsole.exe,dnconsole.exe,modavd.exe -ErrorAction SilentlyContinue)) {',
  '  if ($command.Source) { $rows.Add(@{path=[IO.Path]::GetDirectoryName($command.Source);source="PATH"}) }',
  '}',
  'ConvertTo-Json -InputObject @($rows.ToArray()) -Compress',
].join('\n')

async function file(path: string) {
  try { return (await stat(path)).isFile() ? await realpath(path) : undefined }
  catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
  }
}

async function windowsLocations(host: TargetHost, signal: AbortSignal, roots: readonly string[]): Promise<Installation[]> {
  const result = await host.command('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', collectLocations], signal)
  if (result.code) throw new Error('无法读取 Windows 模拟器安装记录')
  const found: unknown = JSON.parse(result.stdout.replace(/^\uFEFF/u, ''))
  if (!Array.isArray(found)) throw new Error('Windows 未返回有效安装记录')
  const locations = found.filter((item): item is Installation => typeof item?.path === 'string' && typeof item?.source === 'string')
  const commonRoots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA, process.env.SystemDrive].filter(Boolean) as string[]
  for (const root of commonRoots) for (const name of roots) {
    locations.push({ path: join(root.endsWith(':') ? `${root}\\` : root, name), source: '常用安装位置' })
  }
  return locations
}

export async function discoverEmulators(host: TargetHost, drivers: Drivers, signal: AbortSignal,
  rules: Partial<Record<Exclude<Kind, 'adb'>, EmulatorDiscoveryRules | undefined>> = {}) {
  const rows = new Map<string, DiscoveredEmulator>()
  const warnings: string[] = []
  const installed = new Map<string, { kind: Exclude<Kind, 'adb'>; command: string; source: string }>()
  if (host.platform === 'win32') {
    try {
      const roots = new Set([
        ...rules.mumu?.roots ?? ['MuMuPlayer', 'Netease/MuMuPlayer-12.0'],
        ...rules.ldplayer?.roots ?? ['LDPlayer', 'leidian'], ...rules.modavd?.roots ?? ['ModAVD'],
      ])
      for (const location of await windowsLocations(host, signal, [...roots])) {
        const path = location.path.trim().replace(/^"|"$/gu, '')
        if (!isAbsolute(path)) continue
        for (const [kind, children] of Object.entries(knownCommands) as [Exclude<Kind, 'adb'>, readonly string[]][]) {
          const paths = kind === 'modavd' && win32.basename(path).toLowerCase() === 'tools' ? ['modavd.exe'] : rules[kind]?.commands ?? children
          for (const child of paths) {
            const command = await file(join(path, child))
            if (command) installed.set(emulatorIdentity({ kind, command }), { kind, command, source: location.source })
          }
        }
      }
    } catch (error) {
      signal.throwIfAborted()
      warnings.push(error instanceof Error ? error.message : String(error))
    }
  }
  await Promise.all([...installed.values()].slice(0, 40).map(async ({ kind, command, source }) => {
    try {
      const instances = await drivers(kind, command, signal)
      if (!instances) {
        const row = candidate({ kind, command, source, name: dirname(command), status: '需要启用插件' })
        rows.set(row.id, row)
        return
      }
      for (const instance of instances) {
        const row = candidate({ kind, command, source, ...instance })
        rows.set(row.id, row)
      }
      if (!instances.length) {
        const row = candidate({ kind, command, source, name: dirname(command), status: '已安装，无实例' })
        rows.set(row.id, row)
      }
    } catch (error) {
      signal.throwIfAborted()
      warnings.push(`${command}：${error instanceof Error ? error.message : String(error)}`)
    }
  }))
  try {
    const result = await host.command('adb', ['devices', '-l'], signal)
    if (result.code) throw new Error('ADB 设备列表读取失败')
    const managedAddresses = new Set([...rows.values()].map(row => row.address?.toLowerCase()))
    for (const line of result.stdout.split(/\r?\n/u)) {
      const match = /^([\w.:\[\]-]{1,256})\s+(device|offline|unauthorized)(?:\s|$)/u.exec(line)
      if (!match || match[1].startsWith('-') || managedAddresses.has(match[1].toLowerCase())) continue
      const row = candidate({ kind: 'adb', source: '本机 ADB', name: match[1], address: match[1],
        status: { device: '在线', offline: '离线', unauthorized: '未授权' }[match[2]]! })
      rows.set(row.id, row)
    }
  } catch (error) {
    signal.throwIfAborted()
    warnings.push(error instanceof Error ? error.message : 'ADB 设备列表读取失败')
  }
  return { rows: [...rows.values()].sort((left, right) => left.kind.localeCompare(right.kind) || left.name.localeCompare(right.name)), warnings }
}
