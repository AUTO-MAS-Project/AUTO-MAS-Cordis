import { join } from 'node:path'
import type { AdapterSpec } from '../adapters.ts'
import type { Input } from '../ui.ts'
import { executableField, existingPath, nativeAdapter, prepareExecutable, requiredText, windowsOnly } from './native.ts'
import { nativeConfigurationComponents, type NativeConfigurationSource } from './native-config.ts'

async function oknteLaunch(config: Input) {
  const command = requiredText(config, 'command', 'OK-NTE 独立本体')
  const cwd = requiredText(config, 'installRoot', 'OK-NTE 独立本体目录')
  await existingPath(join(cwd, '_internal'), 'OK-NTE 独立本体的 _internal 目录', true)
  return { command, cwd, args: ['-t', '2', '-e'], logs: {
    directory: join(cwd, 'logs'), filenames: /^ok-script\.log$/u,
    success: /Successfully Executed Task, Exiting Game and App!/u,
    failure: /Start task failed:|(?:\b\w+:)?info_set 错误(?=\s|$)/u,
  } }
}

export async function oknteNativeConfiguration(input: Input): Promise<NativeConfigurationSource> {
  const { command, installRoot } = await prepareExecutable(input, 'OK-NTE 独立本体', ['ok-nte.exe'])
  await oknteLaunch({ command, installRoot })
  // Standalone config_folder is relative to the same directory as its direct entry.
  return { root: installRoot, directory: join(installRoot, 'configs'), command }
}

export const oknte: AdapterSpec = {
  id: 'oknte', title: '异环 · OK-NTE 独立本体日常 CLI', group: '游戏专项', supports: windowsOnly,
  description: '用官方 standalone body 的日常入口运行。客户端和日常任务沿用 OK-NTE 配置。',
  scriptFields: [executableField('独立本体 ok-nte.exe（同目录有 _internal）')],
  detailComponents: script => nativeConfigurationComponents('oknte', script),
  prepare: async input => {
    const config = await prepareExecutable(input, 'OK-NTE 独立本体', ['ok-nte.exe'])
    await oknteLaunch(config)
    return config
  },
  run: nativeAdapter(oknteLaunch),
}
