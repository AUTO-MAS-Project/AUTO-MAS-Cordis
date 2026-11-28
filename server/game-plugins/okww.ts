import { join } from 'node:path'
import type { AdapterSpec } from '../adapters.ts'
import type { Input } from '../ui.ts'
import { directoryField, executableField, existingPath, nativeAdapter, prepareExecutable, requiredText, windowsOnly } from './native.ts'
import { nativeConfigurationComponents, type NativeConfigurationSource } from './native-config.ts'

async function okwwLaunch(config: Input) {
  const cwd = requiredText(config, 'installRoot', 'OK-WW 源码目录')
  const command = requiredText(config, 'command', 'OK-WW 环境的 Python 可执行文件')
  const main = await existingPath(join(cwd, 'main.py'), 'OK-WW 的 main.py')
  return { command, cwd, args: [main, '-t', 'DailyTask', '-e'], logs: {
    directory: join(cwd, 'logs'), filenames: /^ok-script\.log$/u,
    success: /Successfully Executed Task, Exiting Game and App!|Daily Task Completed/u,
    failure: /Start task failed:|(?:\b\w+:)?info_set 错误(?=\s|$)/u,
  } }
}

export async function okwwNativeConfiguration(input: Input): Promise<NativeConfigurationSource> {
  const { command } = await prepareExecutable(input, 'OK-WW 虚拟环境的 python.exe', ['python.exe'])
  const root = await existingPath(requiredText(input, 'installRoot', 'OK-WW 源码目录'), 'OK-WW 源码目录', true)
  const launch = await okwwLaunch({ command, installRoot: root })
  // The source entry uses the upstream config_folder from the working directory.
  return { root, directory: join(root, 'configs'), command, args: [launch.args[0]] }
}

export const okww: AdapterSpec = {
  id: 'okww', title: '鸣潮 · OK-WW 源码日常 CLI', group: '游戏专项', supports: windowsOnly,
  description: '用源码版和已安装依赖的 Python 运行 DailyTask。客户端与任务选项沿用 OK-WW 配置。',
  scriptFields: [directoryField('installRoot', 'OK-WW 源码目录'), executableField('OK-WW 虚拟环境的 python.exe')],
  detailComponents: script => nativeConfigurationComponents('okww', script),
  prepare: async input => {
    const { command } = await prepareExecutable(input, 'OK-WW 虚拟环境的 python.exe', ['python.exe'])
    const installRoot = await existingPath(requiredText(input, 'installRoot', 'OK-WW 源码目录'), 'OK-WW 源码目录', true)
    const config = { command, installRoot }
    await okwwLaunch(config)
    return config
  },
  run: nativeAdapter(okwwLaunch),
}
