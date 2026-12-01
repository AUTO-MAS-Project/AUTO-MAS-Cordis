import { join } from 'node:path'
import { parse } from 'yaml'
import type { AdapterSpec } from '../adapters.ts'
import type { Input } from '../ui.ts'
import { assertWindowsProgramIdle, executableField, prepareExecutable, runObservedProcess, windowsOnly, type NativeObservation } from './native.ts'
import { nativeConfigurationComponents, readNativeConfigurationFile, type NativeConfigurationSource } from './native-config.ts'
import { srcSettingsFields } from './src-settings.ts'

export const srcProgram = (input: Input) => prepareExecutable(input, 'SRC Windows 发行版', ['src.exe'])

export async function srcNativeConfiguration(input: Input): Promise<NativeConfigurationSource> {
  const { command, installRoot: root } = await srcProgram(input)
  return { root, directory: join(root, 'config'), file: 'src.json', files: ['src.json', 'deploy.yaml'], command, open: false }
}

function object(value: unknown): Input {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Input : {}
}

function startupLists(value: unknown, depth = 0): unknown[] {
  if (depth > 4) return []
  const entries = Object.entries(object(value))
  return entries.flatMap(([name, child]) => name === 'Run' ? [child] : startupLists(child, depth + 1))
}

export async function srcSettings(root: string) {
  let native: Input
  let startup: unknown[]
  try {
    const directory = join(root, 'config')
    const [profile, deployment] = await Promise.all([
      readNativeConfigurationFile({ root, directory, file: 'src.json' }),
      readNativeConfigurationFile({ root, directory, file: 'deploy.yaml' }),
    ])
    native = object(JSON.parse(profile.replace(/^\uFEFF/u, '')))
    startup = startupLists(parse(deployment, { maxAliasCount: 25 }))
  } catch (error) { throw new Error('无法读取 SRC 原生配置。请先初始化 SRC 并保存配置。', { cause: error }) }
  if (startup.length !== 1 || !Array.isArray(startup[0]) || startup[0].length !== 1 || startup[0][0] !== 'src') {
    throw new Error('请在 SRC 中将启动时自动运行的配置设为 src，且只自动启动这一个配置')
  }
  const alas = object(native.Alas)
  if (object(alas.Optimization).WhenTaskQueueEmpty !== 'close_game') {
    throw new Error('请在 SRC 的优化设置中将任务队列为空时的操作设为关闭游戏')
  }
  const serial = object(alas.Emulator).Serial
  if (typeof serial !== 'string' || !serial.trim() || /^auto$/iu.test(serial)) throw new Error('请在 SRC 中设置明确的 ADB 设备地址')
  return { serial: serial.trim() }
}

export async function srcNativePreview(input: Input) {
  const { installRoot } = await srcProgram(input)
  const { serial } = await srcSettings(installRoot)
  return [
    { label: '原生配置', value: 'src' },
    { label: 'ADB 设备', value: /^[a-z0-9_.:\[\]%-]{1,160}$/iu.test(serial) ? serial : '请在 SRC 中核对设备' },
    { label: '程序启动', value: '自动运行 src' },
    { label: '任务队列为空', value: '关闭游戏' },
  ]
}

export function srcObservation(log: (line: string) => void): NativeObservation {
  let waiting = false
  let started = false
  let failure: string | undefined
  return {
    consume(line, source) {
      if (source !== 'file' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{1,6} /u.test(line)) return
      if (/Request human takeover/iu.test(line)) failure ??= 'SRC 需要用户接管'
      else if (/\bCRITICAL\b|Please switch to a supported page before starting SRC|\[src\] exited/iu.test(line)) failure ??= line.slice(0, 400)
      if (/Scheduler:\s*Start task\s/iu.test(line)) started = true
      if (/\bClose game during wait\s*$/iu.test(line)) waiting = true
    },
    get complete() { return waiting || failure !== undefined },
    finish(processError) {
      if (failure) throw new Error(failure)
      if (processError) throw processError
      if (!waiting) throw new Error('SRC 退出前未报告本轮队列进入等待')
      log(started ? 'SRC 本轮已到达原生队列等待' : 'SRC 本轮无到期任务')
    },
  }
}

async function srcLaunch(config: Input, target?: unknown) {
  const program = await srcProgram(config)
  const settings = await srcSettings(program.installRoot)
  if (typeof target === 'string' && target && target.toLowerCase() !== settings.serial.toLowerCase()) {
    throw new Error('托管关联的 ADB 地址和 SRC 原生配置不同，请选择同一个设备')
  }
  return { ...program, ...settings }
}

export const src: AdapterSpec = {
  id: 'src', title: '崩坏：星穹铁道 · StarRailCopilot', group: '游戏专项', supports: windowsOnly,
  description: '运行 SRC 的原生 src 配置，在其队列进入等待后结束本轮。任务、游戏和账号在 SRC 原生界面配置。',
  scriptFields: [executableField('Windows 安装目录中的 src.exe')],
  detailComponents: script => [{
    type: 'metrics', title: 'SRC 原生运行配置', query: 'src.native.preview', queryInput: { scriptId: script.id },
  }, {
    type: 'form', title: '编辑 SRC 原生任务配置', action: 'src.native.edit', fixed: { scriptId: script.id },
    fields: [...srcSettingsFields,
      { key: 'confirmed', label: '确认修改当前 SRC 原生档案', kind: 'boolean', hint: '使用此安装的账号下次运行时会采用保存的设置。' }],
    submitLabel: '保存 SRC 原生配置',
  }, ...nativeConfigurationComponents('src', script, { open: false })],
  prepare: async input => {
    const program = await srcLaunch(input)
    return { command: program.command, installRoot: program.installRoot, address: program.serial }
  },
  async validateRun(script) {
    const config = script.adapterConfig as Input
    await srcLaunch(config, script.address ?? config?.address)
  },
  async run(script, options) {
    const config = script.adapterConfig as Input
    const { command, installRoot: cwd } = await srcLaunch(config, script.address ?? config?.address)
    await assertWindowsProgramIdle(command, options.signal)
    const files = { directory: join(cwd, 'log'), filenames: /^\d{4}-\d{2}-\d{2}_src\.txt$/u }
    await runObservedProcess({ ...script, command, cwd, args: [] }, options, files, srcObservation(options.log), true)
  },
}
