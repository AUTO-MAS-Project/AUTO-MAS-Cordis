import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, extname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { parse as parseYaml } from 'yaml'
import type { AdapterSpec } from '../adapters.ts'
import { runProcess, type Script } from '../execution.ts'
import type { RunOptions } from '../run-lifecycle.ts'
import type { Input } from '../ui.ts'
import { configName, existingPath, optionalText } from './native.ts'
import { profileOption, profilesIn } from './profile-options.ts'
import { applyMaaOverrides, describeMaaTasks } from './maa-task-settings.ts'

const fileExtensions = ['.json', '.toml', '.yaml', '.yml']
const executableNames = ['maa', 'maa.exe', 'maa-cli', 'maa-cli.exe']
const coreLibrary = process.platform === 'win32' ? 'MaaCore.dll' : process.platform === 'darwin' ? 'libMaaCore.dylib' : 'libMaaCore.so'
const exec = promisify(execFile)

export function maaLaunch(config: Input, account: Input) {
  const command = optionalText(config, 'command') || 'maa'
  const task = configName(optionalText(account, 'task') || optionalText(config, 'task'), '任务')
  const profile = optionalText(account, 'profile') || optionalText(config, 'profile')
  const args = ['run', task, '--batch']
  if (profile) args.push('--profile', configName(profile, '设备配置'))
  const address = optionalText(config, 'address')
  if (address) {
    if (!/^[\w.:[\]-]{1,256}$/u.test(address) || address.startsWith('-')) throw new Error('MAA 的 ADB 设备地址或序列号无效')
    args.push('--addr', address)
  }
  const configRoot = optionalText(config, 'configRoot')
  const dataRoot = optionalText(config, 'dataRoot')
  const env = {
    ...(configRoot ? { MAA_CONFIG_DIR: configRoot } : {}),
    ...(dataRoot ? { MAA_DATA_DIR: dataRoot, MAA_STATE_DIR: join(dataRoot, 'state'), MAA_CACHE_DIR: join(dataRoot, 'cache') } : {}),
  }
  return { command, args, env: configRoot || dataRoot ? env : undefined }
}

async function isFile(path: string) {
  return (await stat(path).catch(error => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
    throw error
  }))?.isFile() === true
}

async function commandPath(value: string) {
  if (!isAbsolute(value) && !executableNames.includes(value.toLowerCase())) throw new Error('请选择 maa-cli 的可执行文件')
  const names = value === 'maa' ? ['maa', 'maa-cli'] : [value]
  const paths = isAbsolute(value) ? [value] : (process.env.PATH ?? '').split(delimiter).flatMap(directory => {
    if (!isAbsolute(directory)) return []
    return names.map(name => join(directory, process.platform === 'win32' && !extname(name) ? `${name}.exe` : name))
  })
  let gui = false
  for (const candidate of paths) {
    if (!await isFile(candidate)) continue
    if (basename(candidate).toLowerCase() === 'maa.exe' && await isFile(join(dirname(candidate), 'MAA.deps.json')) && await isFile(join(dirname(candidate), 'MAA.dll'))) {
      gui = true
      continue
    }
    if (await access(candidate, constants.X_OK).then(() => true, () => false)) return candidate
  }
  if (gui) throw new Error('当前路径是 Windows 图形版 MAA.exe，请选择独立的 maa-cli 可执行文件')
  throw new Error('找不到 maa-cli 可执行文件，请设置路径或将 maa/maa-cli 加入 PATH')
}

export async function maaProfiles(input: Input, type: 'tasks' | 'profiles') {
  const configured = optionalText(input, 'configRoot')
  const command = configured ? '' : await commandPath(optionalText(input, 'command') || 'maa')
  const base = configured || (await exec(command, ['dir', 'config'], { windowsHide: true, timeout: 8000 })).stdout.trim()
  return profilesIn(join(await existingPath(base, 'maa-cli 配置目录', true), type), fileExtensions)
}

async function findConfig(directory: string, name: string, label: string, required = true) {
  const files = await Promise.all(fileExtensions.map(async ext => {
    const path = join(directory, `${name}${ext}`)
    return await isFile(path) ? path : undefined
  }))
  const matches = files.filter(path => path !== undefined)
  if (required && !matches.length) throw new Error(`${label}不存在，请检查名称和 maa-cli 配置目录`)
  if (matches.length > 1) throw new Error(`${label}有多个同名文件，请为各配置使用不同名称`)
  return matches[0]
}

function record(value: unknown): Input | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Input : undefined
}

function withLoginSelector(task: Input, loginAccount: string) {
  const tasks = Array.isArray(task.tasks) ? task.tasks : []
  const first = record(tasks[0])
  const params = record(first?.params)
  const conditional = first?.variants !== undefined && (!Array.isArray(first.variants) || first.variants.length > 0)
  const disabled = params?.enable !== undefined && params.enable !== true
  if (first?.type !== 'StartUp' || conditional || disabled) {
    throw new Error('已指定登录账号，请使用以启用且无条件的 StartUp 开头的 maa-cli 任务文件')
  }
  const patchParams = (entry: Input) => {
    const params = record(entry.params)
    if (entry.params !== undefined && !params) throw new Error('MAA StartUp 的 params 必须是对象')
    return { ...entry, params: { ...params, account_name: loginAccount } }
  }
  // Every later StartUp must use the same selector, including its variants.
  return { ...task, tasks: tasks.map(value => {
    const item = record(value)
    if (item?.type !== 'StartUp') return value
    const result = patchParams(item)
    if (item.variants !== undefined) {
      if (!Array.isArray(item.variants) || item.variants.some(variant => !record(variant))) throw new Error('MAA StartUp 的 variants 必须是对象列表')
      return { ...result, variants: item.variants.map(patchParams) }
    }
    return result
  }) }
}

async function maaTaskContext(script: Script, account: Input, forExecution: boolean, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const config = record(script.adapterConfig) ?? {}
  const launch = maaLaunch({ ...config, address: config.address || script.address }, account)
  const command = forExecution ? await commandPath(launch.command) : undefined
  const cwd = script.cwd ? await existingPath(script.cwd, 'MAA 工作目录', true) : undefined
  const env = launch.env
  if (forExecution && env?.MAA_DATA_DIR) {
    const data = await existingPath(env.MAA_DATA_DIR, 'MaaCore 数据目录', true)
    if (!await isFile(join(data, 'lib', coreLibrary))) throw new Error(`MaaCore 数据目录缺少 lib/${coreLibrary}`)
    await existingPath(join(data, 'resource'), 'MaaCore 资源目录', true)
  }
  const query = async (args: string[], label: string) => {
    const executable = command ?? await commandPath(launch.command)
    try {
      const { stdout } = await exec(executable, args, { cwd, env: { ...process.env, ...script.env, ...env }, signal, windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 })
      return stdout.trim()
    } catch {
      signal?.throwIfAborted()
      throw new Error(label)
    }
  }
  const root = await existingPath(env?.MAA_CONFIG_DIR || await query(['dir', 'config'], '无法查询 maa-cli 配置目录，请检查所选 CLI 或指定目录'), 'maa-cli 配置目录', true)
  const readConfig = async (path: string, label: string) => {
    try {
      const ext = extname(path)
      const content = ext === '.toml' ? await query(['convert', path, '-f', 'json'], `maa-cli 无法转换${label}`) : await readFile(path, { encoding: 'utf8', signal })
      const input = content.replace(/^\uFEFF/u, '')
      const value = record(ext === '.json' || ext === '.toml' ? JSON.parse(input) : parseYaml(input, { maxAliasCount: 25 }))
      if (!value) throw new Error('Invalid configuration object')
      return value
    } catch {
      signal?.throwIfAborted()
      throw new Error(`${label}内容无效，请检查文件格式`)
    }
  }
  const task = await readConfig(await findConfig(join(root, 'tasks'), launch.args[1], 'MAA 任务文件'), 'MAA 任务文件')
  if (!Array.isArray(task.tasks)) throw new Error('MAA 任务文件缺少 tasks 列表')
  return { launch, command, cwd, root, readConfig, task }
}

export async function maaTaskSettings(script: Script, selected?: unknown) {
  const { launch, task } = await maaTaskContext(script, { task: selected }, false)
  return describeMaaTasks(launch.args[1], task)
}

async function resolveMaaRun(script: Script, signal?: AbortSignal) {
  const account = record(script.accountConfig) ?? {}
  const { launch, cwd, root, readConfig, task, command } = await maaTaskContext(script, account, true, signal)
  const env = launch.env
  const profile = optionalText(account, 'profile') || optionalText(record(script.adapterConfig) ?? {}, 'profile')
  const profilePath = await findConfig(join(root, 'profiles'), profile || 'default', 'MAA 设备配置文件', !!profile)
    ?? await findConfig(root, 'asst', 'MAA 设备配置文件', false)
  if (profilePath) {
    const settings = await readConfig(profilePath, 'MAA 设备配置文件')
    if (settings.connection !== undefined && !record(settings.connection)) throw new Error('MAA 设备配置中的 connection 必须是对象')
    const path = optionalText(record(settings.connection) ?? {}, 'adb_path')
    if (path && isAbsolute(path) && !await isFile(path)) throw new Error('MAA 设备配置里的 ADB 程序不存在')
  }
  const loginAccount = optionalText(script, 'loginAccount')
  const edited = account.taskOverrides === undefined ? undefined : applyMaaOverrides(launch.args[1], task, account.taskOverrides)
  return { command, args: launch.args, cwd, env, loginAccount, task: loginAccount ? withLoginSelector(edited ?? task, loginAccount) : edited }
}

export async function validateMaaRun(script: Script, signal?: AbortSignal) {
  await resolveMaaRun(script, signal)
}

async function runMaa(script: Script, options: RunOptions) {
  const { loginAccount, task, ...run } = await resolveMaaRun(script, options.signal)
  // maa-cli emits task progress at Info, above its default Warn filter.
  const launch = { ...script, ...run, env: { ...script.env, ...run.env, MAA_LOG: 'info' } }
  if (!task) return runProcess(launch, options)
  const directory = await mkdtemp(join(tmpdir(), 'masc-maa-task-'))
  const path = join(directory, 'task.json')
  try {
    await writeFile(path, JSON.stringify(task), { mode: 0o600, signal: options.signal })
    const args = [...run.args]
    args[1] = path
    await runProcess({ ...launch, args }, loginAccount
      ? { ...options, log: line => options.log(line.replaceAll(loginAccount, '[已隐藏账号]')) }
      : options)
  } finally {
    await rm(path, { force: true })
    await rmdir(directory)
  }
}

export const maa: AdapterSpec = {
  id: 'maa', title: '明日方舟 · maa-cli', group: '游戏专项',
  description: '使用 maa-cli 和 MaaCore 运行上游任务文件或账号指定的设备配置。',
  scriptFields: [
    { key: 'command', label: 'maa-cli 可执行文件（可留空使用 PATH）', kind: 'hostpath' },
    { key: 'configRoot', label: 'maa-cli 配置目录（可选）', kind: 'hostpath', directory: true },
    { key: 'dataRoot', label: 'MaaCore 数据目录（可选）', kind: 'hostpath', directory: true, hint: '使用包含 lib 和 resource 的目录，独立保存运行状态和缓存。' },
    { key: 'task', label: '任务文件名（无扩展名）', required: true },
    { key: 'profile', label: '设备配置名（可选）' },
  ],
  accountFields: [
    { key: 'loginAccount', label: '登录账号', hint: '填写已登录账号的唯一识别值或尾号。调度时会为任务文件中的 StartUp 生成临时切号设置。' },
    { ...profileOption('task', '任务文件名覆盖（可选）', 'maa.tasks', 'scriptId'), hint: '需要切号时可为此账号选择对应的任务文件。' },
    profileOption('profile', '设备配置名覆盖（可选）', 'maa.profiles', 'scriptId'),
    { key: 'taskOverrides', label: 'MAA 任务配置', kind: 'maa-task-overrides' },
  ],
  prepare: async input => {
    const rawCommand = optionalText(input, 'command')
    const command = rawCommand ? await existingPath(rawCommand, 'maa-cli 可执行文件') : ''
    if (command) {
      if (!executableNames.includes(basename(command).toLowerCase())) throw new Error('请选择 maa-cli 的可执行文件')
      await commandPath(command)
    }
    const rawConfigRoot = optionalText(input, 'configRoot')
    const configRoot = rawConfigRoot ? await existingPath(rawConfigRoot, 'maa-cli 配置目录', true) : ''
    const rawDataRoot = optionalText(input, 'dataRoot')
    const dataRoot = rawDataRoot ? await existingPath(rawDataRoot, 'MaaCore 数据目录', true) : ''
    const task = configName(optionalText(input, 'task'), '任务')
    const profile = optionalText(input, 'profile')
    if (profile) configName(profile, '设备配置')
    return { command, configRoot, dataRoot, task, profile, installRoot: dataRoot || configRoot || (isAbsolute(command) ? dirname(command) : undefined) }
  },
  validateRun: validateMaaRun,
  validateAccount(script, account) {
    if (account.taskOverrides === undefined) return
    return maaTaskContext(script, account, false).then(({ launch, task }) => {
      applyMaaOverrides(launch.args[1], task, account.taskOverrides)
    })
  },
  run: runMaa,
}
