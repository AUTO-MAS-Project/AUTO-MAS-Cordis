import { join } from 'node:path'
import type { AdapterSpec } from '../adapters.ts'
import type { Input } from '../ui.ts'
import { configName, executableField, existingPath, nativeAdapter, optionalText, prepareExecutable, requiredText, windowsOnly } from './native.ts'

export async function blueArchiveLaunch(config: Input, account: Input) {
  const command = requiredText(config, 'command', 'BAAH.exe')
  const cwd = requiredText(config, 'installRoot', 'BAAH 安装目录')
  const profile = configName((optionalText(account, 'profile') || optionalText(config, 'profile')).replace(/\.json$/iu, ''), 'BAAH 配置')
  const filename = `${profile}.json`
  await existingPath(join(cwd, 'BAAH_CONFIGS', filename), 'BAAH 配置文件')
  return { command, cwd, args: [filename], logs: {
    directory: join(cwd, 'DATA', 'LOGS'), filenames: /^log_\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.txt$/u,
    success: /所有任务结束|All tasks are finished/u, failure: /运行出错:|Error occurred:/u, successClearsFailure: true,
  } }
}

export const baah: AdapterSpec = {
  id: 'baah', title: '蔚蓝档案 · BAAH 原生配置', group: '游戏专项', supports: windowsOnly,
  description: '运行 BAAH_CONFIGS 内的配置。用 BAAH 设置模拟器、任务和结束后自动退出。',
  scriptFields: [executableField('BAAH.exe'), { key: 'profile', label: '默认配置名称', required: true }],
  accountFields: [{ key: 'profile', label: 'BAAH 配置名称覆盖（可选）' }],
  prepare: async input => {
    const paths = await prepareExecutable(input, 'BAAH.exe', ['baah.exe'])
    const config = { ...paths, profile: requiredText(input, 'profile', 'BAAH 配置名称') }
    await blueArchiveLaunch(config, {})
    return config
  },
  run: nativeAdapter(blueArchiveLaunch),
}
